import { makeFen } from 'chessops/fen';
import { Chess } from 'chessops/chess';
import type { Color } from 'chessops/types';
import { opposite, parseUci } from 'chessops/util';
import { fenOf, parsePosition, type Analysis, type Line, type Score } from './room.ts';
import { VALUE } from './tactics.ts';

const LINES = 3;
/** A threat is worth an arrow when a free move would swing the game this much, in centipawns. */
const THREAT_SWING = 150;

/** The same position with the other side to move, or undefined when that is illegal. */
export function passed(pos: Chess): string | undefined {
  if (pos.isCheck()) return;
  const setup = { ...pos.toSetup(), turn: opposite(pos.turn), epSquare: undefined };
  return Chess.fromSetup(setup).unwrap(
    () => makeFen(setup),
    () => undefined,
  );
}

export function parseInfo(
  text: string,
  whiteToMove: boolean,
): { rank: number; line: Line } | undefined {
  const m = text.match(
    /^info depth (\d+) .*?multipv (\d+) score (cp|mate) (-?\d+) (?!lowerbound|upperbound).*? pv (.+)$/,
  );
  if (!m) return;
  const value = whiteToMove ? +m[4] : -m[4] || 0;
  const score: Score = m[3] === 'cp' ? { cp: value } : { mate: value };
  return { rank: +m[2], line: { score, depth: +m[1], pv: m[5].trim().split(' ').slice(0, 10) } };
}

/** Collects lines, and returns them each time all `count` lines of one depth are in. */
export function completeLines(count: number) {
  const latest: Line[] = [];
  return ({ rank, line }: { rank: number; line: Line }): Line[] | undefined => {
    latest[rank - 1] = line;
    for (let i = 0; i < count; i++) if (latest[i]?.depth !== line.depth) return;
    return [...latest];
  };
}

/** Clamped centipawns, so mates and won positions compare sensibly. */
export const clamp = (s: Score) =>
  'cp' in s ? Math.max(-1000, Math.min(1000, s.cp)) : s.mate > 0 ? 1500 : -1500;

/** White's winning chances in percent, on the curve Lichess uses. */
export const whiteShare = (s: Score) =>
  'mate' in s ? (s.mate > 0 ? 100 : 0) : 100 / (1 + Math.exp(-0.00368208 * s.cp));

/** A move is worth a comment when it costs this much of the mover's winning chances, in percent. */
const SWING = 15;

export const isSwing = (before: Score, after: Score, mover: Color) =>
  (whiteShare(before) - whiteShare(after)) * (mover === 'white' ? 1 : -1) >= SWING;

export function materialLead(pos: Chess, color: Color): number {
  let lead = 0;
  for (const [, piece] of pos.board)
    lead += piece.color === color ? VALUE[piece.role] : -VALUE[piece.role];
  return lead;
}

/**
 * Whether the free move starting `reply` is a threat: it mates, or it both swings the game and
 * wins material. The swing alone also fits a piece that merely runs away from capture.
 */
export function isThreat(now: Score, flippedFen: string, reply: Line): boolean {
  const pos = parsePosition(flippedFen).unwrap();
  const mover = pos.turn;
  const sign = mover === 'white' ? 1 : -1;
  if ('mate' in reply.score) return Math.sign(reply.score.mate) === sign;
  if (sign * (clamp(reply.score) - clamp(now)) < THREAT_SWING) return false;
  const lead = materialLead(pos, mover);
  // Stopping after an answer keeps a half-finished trade from looking like a win.
  const plies = Math.min(6, reply.pv.length & ~1) || 1;
  for (const uci of reply.pv.slice(0, plies)) pos.play(parseUci(uci)!);
  return materialLead(pos, mover) > lead;
}

const countMoves = (pos: Chess) =>
  [...pos.allDests().values()].reduce((n, dests) => n + dests.size(), 0);

/** Shares searches between `size` engines, for looking at many positions at once. */
export function enginePool(size: number, onFail: (message: string) => void) {
  const engines = Array.from({ length: size }, () => new Engine(onFail));
  let next = 0;
  return {
    search: (pos: Chess, count: number, ms: number) => engines[next++ % size].lines(pos, count, ms),
    stop: () => engines.forEach((engine) => engine.stop()),
  };
}

export class Engine {
  #worker = new Worker('/engine/stockfish-19-lite-single.js');
  #generation = 0;
  #idle: Promise<unknown> = Promise.resolve();
  #onLine: (text: string) => void = () => {};

  constructor(onFail: (message: string) => void) {
    this.#worker.onmessage = (e) => this.#onLine(String(e.data));
    this.#worker.onerror = (e) => onFail(e.message || 'Stockfish failed to load');
    this.#worker.postMessage('uci');
    this.#worker.postMessage('setoption name Hash value 64');
  }

  /** Analyses `pos`, abandoning any earlier position. Reports whenever something improves. */
  async analyse(pos: Chess, report: (analysis: Analysis) => void) {
    const mine = ++this.#generation;
    const current = () => mine === this.#generation;
    this.#worker.postMessage('stop');
    await this.#idle;
    if (!current() || pos.isEnd()) return;

    const fen = fenOf(pos);
    const white = pos.turn === 'white';
    const result: Analysis = { fen, lines: [] };
    const main = (ms: number) =>
      this.#search(fen, Math.min(LINES, countMoves(pos)), ms, white, (lines) => {
        if (!current()) return;
        result.lines = lines;
        report(result);
      });
    const run = async () => {
      await main(400);
      const flipped = passed(pos);
      if (flipped && current() && result.lines.length) {
        let reply: Line | undefined;
        await this.#search(flipped, 1, 300, !white, ([line]) => (reply = line));
        if (current() && reply && isThreat(result.lines[0].score, flipped, reply)) {
          result.threat = reply.pv[0];
          report(result);
        }
      }
      if (current()) await main(4000);
    };
    this.#idle = run();
  }

  /** The best `count` lines of `pos`. Searches wait for each other. */
  lines(pos: Chess, count: number, ms: number): Promise<Line[]> {
    const run = this.#idle.then(async () => {
      let found: Line[] = [];
      if (!pos.isEnd())
        await this.#search(
          fenOf(pos),
          Math.min(count, countMoves(pos)),
          ms,
          pos.turn === 'white',
          (lines) => (found = lines),
        );
      return found;
    });
    this.#idle = run;
    return run;
  }

  stop() {
    this.#worker.terminate();
  }

  #search(
    fen: string,
    multipv: number,
    ms: number,
    whiteToMove: boolean,
    onLines: (lines: Line[]) => void,
  ): Promise<void> {
    return new Promise((resolve) => {
      const add = completeLines(multipv);
      let lines: Line[] | undefined;
      let reported = 0;
      this.#onLine = (text) => {
        const finished = text.startsWith('bestmove');
        if (finished) resolve();
        const info = parseInfo(text, whiteToMove);
        const complete = info && add(info);
        lines = complete ?? lines;
        // Several depths a second would only flicker.
        if (lines && (finished || (complete && performance.now() - reported > 250))) {
          reported = performance.now();
          onLines(lines);
        }
      };
      this.#worker.postMessage(`setoption name MultiPV value ${multipv}`);
      this.#worker.postMessage(`position fen ${fen}`);
      this.#worker.postMessage(`go movetime ${ms}`);
    });
  }
}
