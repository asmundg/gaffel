import type { Chess } from 'chessops/chess';
import { makeSan, makeSanVariation } from 'chessops/san';
import type { NormalMove } from 'chessops/types';
import { makeSquare, makeUci, parseUci, squareRank } from 'chessops/util';
import { clamp, materialLead } from './engine.ts';
import { fenOf, parsePosition, readSan, type Line, type Score } from './room.ts';
import { describe, tacticsCreatedBy } from './tactics.ts';

/** Finds the best `count` lines in `ms` milliseconds. Finished games have none. */
export type Search = (pos: Chess, count: number, ms: number) => Promise<Line[]>;

/** A move that loses this much, in centipawns, is explained in full. */
const MISTAKE = 80;

function verdict(score: Score): string {
  if ('mate' in score)
    return `${score.mate > 0 ? 'White' : 'Black'} forces mate in ${Math.abs(score.mate)}`;
  const pawns = Math.abs(score.cp) / 100;
  if (pawns < 0.3) return 'about equal';
  const lead = pawns < 0.8 ? 'slightly better' : pawns < 2 ? 'clearly better' : 'winning';
  return `${score.cp > 0 ? 'White' : 'Black'} is ${lead} (${pawns.toFixed(1)} pawns)`;
}

const label = (pos: Chess, uci: string) =>
  `${pos.fullmoves}${pos.turn === 'white' ? '.' : '...'} ${makeSan(pos, parseUci(uci)!)}`;

function after(pos: Chess, uci: string): Chess {
  const next = pos.clone();
  next.play(parseUci(uci)!);
  return next;
}

/** Every move of a game as Claude sees it, such as `24... Ng5`, with the positions around it. */
export function labelMoves(startFen: string, moves: string[]) {
  let pos = parsePosition(startFen).unwrap();
  return moves.map((uci) => {
    const before = pos;
    pos = after(before, uci);
    return { move: label(before, uci), uci, before, after: pos };
  });
}

/** Says what each move of a line does, so that Claude needn't work the board out itself. */
function walk(start: Chess, line: string[]): string {
  let pos = start;
  return line
    .map((uci) => {
      const move = parseUci(uci) as NormalMove;
      const next = after(pos, uci);
      const role = pos.board.getRole(move.from)!;
      const taken = pos.board.get(move.to);
      const what = [`${role} ${makeSquare(move.from)} to ${makeSquare(move.to)}`];
      if (taken && taken.color !== pos.turn) what.push(`captures the ${taken.role}`);
      if (role === 'pawn' && !taken && move.from % 8 !== move.to % 8)
        what.push('captures a pawn en passant');
      if (move.promotion) what.push(`promotes to a ${move.promotion}`);
      if (next.isCheckmate()) what.push('checkmate');
      else if (next.isCheck()) what.push('check');
      for (const tactic of tacticsCreatedBy(pos, move)) {
        const text = describe(next.board, tactic);
        what.push(text[0].toLowerCase() + text.slice(1));
      }
      const lead = materialLead(next, 'white');
      const material = lead
        ? `${lead > 0 ? 'White' : 'Black'} is ahead by ${Math.abs(lead)}`
        : 'material is even';
      const text = `  ${label(pos, uci)}: ${what.join('; ')}. Now ${material}.`;
      pos = next;
      return text;
    })
    .join('\n');
}

const ending = (pos: Chess) => (pos.isCheckmate() ? 'checkmate' : 'a draw');

/** Captures of the piece that just moved to `square`. */
const recaptures = (pos: Chess, square: number) =>
  [...pos.allDests()]
    .filter(([, dests]) => dests.has(square))
    .map(([from]) => {
      const promotes = pos.board.getRole(from) === 'pawn' && [0, 7].includes(squareRank(square));
      return makeUci({ from, to: square, promotion: promotes ? 'queen' : undefined });
    });

/** What Stockfish thinks of every move in a game, in words. */
export async function gameFacts(
  startFen: string,
  moves: string[],
  search: Search,
): Promise<string> {
  const plies = labelMoves(startFen, moves);
  const start = parsePosition(startFen).unwrap();
  const best = await Promise.all(
    [start, ...plies.map((p) => p.after)].map(async (pos) => (await search(pos, 1, 2000)).at(0)),
  );
  const sections = plies.map(async ({ move, uci, before, after: now }, i) => {
    const [had, has] = [best[i]!, best[i + 1]];
    const lines = [
      `## ${move}`,
      `Position after it: ${fenOf(now)}`,
      walk(before, [uci]).trim(),
      `After it: ${has ? verdict(has.score) : ending(now)}.`,
    ];
    if (!has) return lines.join('\n');
    const better = label(before, had.pv[0]);
    const lost = (clamp(had.score) - clamp(has.score)) * (before.turn === 'white' ? 1 : -1);
    if (had.pv[0] === uci) lines.push("The engine's first choice.");
    else if (lost < MISTAKE) lines.push(`The engine preferred ${better}: ${verdict(had.score)}.`);
    else
      lines.push(
        `This lost ground: before it, ${verdict(had.score)}.`,
        `Best play after ${move}:`,
        walk(now, has.pv.slice(0, 8)),
        `Better was ${better}:`,
        walk(before, had.pv.slice(0, 7)),
      );
    // Students ask why they can't just take, so say so when taking isn't the best reply.
    const takes = recaptures(now, (parseUci(uci) as NormalMove).to);
    if (takes.includes(has.pv[0])) return lines.join('\n');
    for (const take of takes) {
      const [reply] = await search(after(now, take), 1, 1000);
      if (!reply) continue;
      lines.push(
        `If ${label(now, take)} instead of the best reply: ${verdict(reply.score)}.`,
        walk(now, [take, ...reply.pv.slice(0, 5)]),
      );
    }
    return lines.join('\n');
  });
  const played = makeSanVariation(
    start,
    moves.map((uci) => parseUci(uci)!),
  );
  return [`Moves: ${played}`, ...(await Promise.all(sections))].join('\n\n');
}

/** What Stockfish thinks after `moves`, in SAN, from a position, and of the last one's alternatives. */
export async function lineFacts(fen: string, moves: string[], search: Search): Promise<string> {
  let pos = parsePosition(fen).unwrap(
    (valid) => valid,
    () => {
      throw new Error(`${fen} is not a valid position`);
    },
  );
  const start = pos;
  let before = pos;
  const line: string[] = [];
  for (const san of moves) {
    const uci = readSan(pos, san);
    if (!uci) throw new Error(`${san} is not legal in ${fenOf(pos)}`);
    before = pos;
    line.push(uci);
    pos = after(before, uci);
  }
  const [replies, choices] = await Promise.all([
    search(pos, 2, 3000),
    line.length ? search(before, 1, 2000) : [],
  ]);
  const played = makeSanVariation(
    start,
    line.map((uci) => parseUci(uci)!),
  );
  const facts = line.length ? [`Starting position: ${fen}`, walk(start, line)] : [];
  facts.push(`Position${line.length ? ` after ${played}` : ''}: ${fenOf(pos)}`);
  const where = line.length ? `After ${played}` : 'Now';
  if (!replies.length) return [...facts, `${where}: ${ending(pos)}.`].join('\n');
  facts.push(`${where}: ${verdict(replies[0].score)}. Best play:`, walk(pos, replies[0].pv));
  if (replies[1])
    facts.push(
      `The second-best move is ${label(pos, replies[1].pv[0])}: ${verdict(replies[1].score)}.`,
      walk(pos, replies[1].pv.slice(0, 6)),
    );
  if (choices[0] && choices[0].pv[0] !== line.at(-1))
    facts.push(
      `Instead of the last move, the strongest was ${label(before, choices[0].pv[0])}: ${verdict(choices[0].score)}.`,
      walk(before, choices[0].pv.slice(0, 7)),
    );
  return facts.join('\n');
}
