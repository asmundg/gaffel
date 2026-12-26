import { castlingSide, Chess } from 'chessops/chess';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import { parsePgn, startingPosition } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { isNormal, type NormalMove } from 'chessops/types';
import { kingCastlesTo, makeUci, parseSquare, parseUci } from 'chessops/util';

export const LAYERS = [
  'best',
  'threats',
  'tactics',
  'hanging',
  'counts',
  'values',
  'claude',
] as const;
export type Layer = (typeof LAYERS)[number];

/** Centipawns or moves to mate, from White's point of view. */
export type Score = { cp: number } | { mate: number };
export type Line = { score: Score; depth: number; pv: string[] };
export type Analysis = { fen: string; lines: Line[]; threat?: string };
export type Drawing = { orig: string; dest?: string; brush: string };

/**
 * Lines are separated by commas and hold space-separated UCI moves. The first is the main line. Side
 * lines repeat the moves they share with it, so each one is complete. `line` and `ply` say which
 * line is on the board and how many of its moves. Rooms made before side lines have no `line`.
 */
export type Game = { startFen: string; moves: string; line?: number; ply: number };

/**
 * What Claude wrote about a position: a comment on the move there, and answers to questions. The
 * arrows, such as `d8h4 h4e1`, go with whichever it wrote last.
 */
type Claude = { comment?: string; answers?: string; arrows?: string };

/** A comment or answer, and the arrows that show it. */
export type Written = { text: string; arrows: string };

/** The square someone clicked, and the position they clicked it in. */
export type Pointer = { fen: string; square: string };

/** The story of the annotated game, and the engine's facts about it that questions build on. */
export type Review = { facts: string; story: string };

/** Notes are stored by position, under `noteKey`. Drawings are a JSON array. */
export type StoredRoom = {
  game: Game;
  layers: Record<Layer, boolean>;
  notes?: Record<string, { text?: string; drawings?: string } & Claude>;
  review?: Review;
};

export type Note = { text: string; drawings: Drawing[] } & Claude;

/** `moves` is the line on the board. */
export type GameState = {
  startFen: string;
  lines: string[][];
  line: number;
  moves: string[];
  ply: number;
};

export type RoomState = GameState & {
  layers: Record<Layer, boolean>;
  notes: Record<string, Note>;
  review?: Review;
};

export const newRoom = (): StoredRoom => ({
  game: { startFen: INITIAL_FEN, moves: '', line: 0, ply: 0 },
  layers: {
    best: true,
    threats: true,
    tactics: true,
    hanging: true,
    counts: false,
    values: false,
    claude: true,
  },
});

export const parsePosition = (fen: string) => parseFen(fen).chain((s) => Chess.fromSetup(s));

export function positionAt(
  state: Pick<GameState, 'startFen' | 'moves' | 'ply'>,
  ply = state.ply,
): Chess {
  const pos = parsePosition(state.startFen).unwrap();
  for (const uci of state.moves.slice(0, ply)) pos.play(parseUci(uci)!);
  return pos;
}

export const fenOf = (pos: Chess) => makeFen(pos.toSetup());

/** Database keys can't hold a slash. */
export const noteKey = (fen: string) => fen.replaceAll('/', '_');

const isDrawing = (d: any): d is Drawing =>
  typeof d?.orig === 'string' &&
  parseSquare(d.orig) !== undefined &&
  (d.dest === undefined || (typeof d.dest === 'string' && parseSquare(d.dest) !== undefined)) &&
  ['green', 'red', 'blue', 'yellow'].includes(d.brush);

function parseJson(text: unknown): any {
  try {
    return typeof text === 'string' ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The legal part of a line. Database rules can't judge chess moves, so everything after the first
 * illegal move is ignored.
 */
function readLine(startFen: string, text: string): string[] {
  const pos = parsePosition(startFen).unwrap();
  const moves: string[] = [];
  for (const uci of text.split(' ').filter(Boolean)) {
    const move = parseUci(uci);
    if (!move || !isNormal(move) || !pos.isLegal(move)) break;
    pos.play(move);
    moves.push(uci);
  }
  return moves;
}

export function readGame({ startFen, moves, line = 0, ply }: Game): GameState {
  const lines = moves.split(',').map((text) => readLine(startFen, text));
  const at = lines[line] ? line : 0;
  return { startFen, lines, line: at, moves: lines[at], ply: Math.min(ply, lines[at].length) };
}

export function readRoom(stored: StoredRoom): RoomState {
  const notes = Object.entries(stored.notes ?? {}).map(
    ([key, { text = '', drawings, ...claude }]) => {
      const shapes = parseJson(drawings);
      const valid = Array.isArray(shapes) ? shapes.filter(isDrawing) : [];
      return [key, { text, drawings: valid, ...claude }];
    },
  );
  return {
    ...readGame(stored.game),
    // Rooms made before Claude drew arrows don't have its layer.
    layers: { ...stored.layers, claude: stored.layers.claude ?? true },
    notes: Object.fromEntries(notes),
    review: stored.review,
  };
}

const store = (startFen: string, lines: string[][], line: number, ply: number): Game => ({
  startFen,
  moves: lines.map((moves) => moves.join(' ')).join(','),
  line,
  ply,
});

/** Reads a move in SAN as UCI, with castling as the king's two squares, like Stockfish writes it. */
export function readSan(pos: Chess, san: string): string | undefined {
  const move = parseSan(pos, san) as NormalMove | undefined;
  const side = move && castlingSide(pos, move);
  return move && makeUci(side ? { from: move.from, to: kingCastlesTo(pos.turn, side) } : move);
}

/** The main line of the first game in a PGN. Throws when it can't be played. */
export function readPgn(text: string): Game {
  const [game] = parsePgn(text);
  const pos = game && startingPosition(game.headers).unwrap();
  if (pos && !(pos instanceof Chess)) throw new Error('Gaffel plays only standard chess');
  const moves: string[] = [];
  const startFen = pos ? fenOf(pos) : '';
  for (const { san } of game?.moves.mainline() ?? []) {
    const uci = readSan(pos, san);
    if (!uci) throw new Error(`${san} is not legal after ${moves.length} half-moves`);
    moves.push(uci);
    pos.play(parseUci(uci)!);
  }
  if (!moves.length) throw new Error('That PGN has no moves');
  return store(startFen, [moves], 0, 0);
}

type Place = Pick<RoomState, 'startFen' | 'lines' | 'moves' | 'ply'>;

/** Whether the room still has the moves that lead to `place`. */
export const stillHas = (room: Place, { startFen, moves, ply }: Place) =>
  room.startFen === startFen &&
  room.lines.some((line) => moves.slice(0, ply).every((move, i) => line[i] === move));

/** Whether someone just played a move, rather than stepping through the game or loading one. */
export const isNewMove = (before: Place, after: Place) =>
  after.startFen === before.startFen && after.ply === before.ply + 1 && !stillHas(before, after);

function sharedMoves(a: string[], b: string[]): number {
  const end = a.findIndex((uci, i) => uci !== b[i]);
  return end < 0 ? a.length : end;
}

/** For each line, the earlier line it leaves and after how many moves. The main line leaves nothing. */
export const branches = (lines: string[][]): { parent: number; ply: number }[] =>
  lines.map((moves, i) => {
    let best = { parent: 0, ply: 0 };
    for (let parent = 0; parent < i; parent++) {
      const ply = sharedMoves(lines[parent], moves);
      if (ply > best.ply) best = { parent, ply };
    }
    return best;
  });

/** Moves that a side line shares with another count as that other line's, so forward follows it. */
export function goto(game: Game, line: number, ply: number): Game {
  const { startFen, lines } = readGame(game);
  const left = branches(lines);
  while (line && ply <= left[line].ply) line = left[line].parent;
  return store(startFen, lines, line, ply);
}

/** The game after `uci`, or undefined when it is illegal or the board no longer shows `fen`. */
export function play(game: Game, uci: string, fen: string): Game | undefined {
  const { startFen, lines, line, moves, ply } = readGame(game);
  const pos = positionAt({ startFen, moves, ply });
  const move = parseUci(uci);
  if (fenOf(pos) !== fen || !move || !isNormal(move) || !pos.isLegal(move)) return;
  const path = [...moves.slice(0, ply), makeUci(move)];
  const known = lines.findIndex((other) => sharedMoves(path, other) === path.length);
  if (known >= 0) return goto(game, known, path.length);
  if (ply === moves.length) return store(startFen, lines.with(line, path), line, path.length);
  return store(startFen, [...lines, path], lines.length, path.length);
}

/** Removes the side line on the board and goes back to where it left. */
export function deleteLine(game: Game): Game | undefined {
  const { startFen, lines, line } = readGame(game);
  if (!line) return;
  const { parent, ply } = branches(lines)[line];
  return goto(store(startFen, lines.toSpliced(line, 1), parent, ply), parent, ply);
}

/** Swaps the side line on the board with the main line. */
export function makeMain(game: Game): Game | undefined {
  const { startFen, lines, line, ply } = readGame(game);
  if (!line) return;
  return store(startFen, lines.with(line, lines[0]).with(0, lines[line]), 0, ply);
}
