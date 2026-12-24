import { Chess } from 'chessops/chess';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import { isNormal } from 'chessops/types';
import { makeUci, parseSquare, parseUci } from 'chessops/util';

export const LAYERS = ['best', 'threats', 'tactics', 'hanging', 'counts', 'values'] as const;
export type Layer = (typeof LAYERS)[number];

/** Centipawns or moves to mate, from White's point of view. */
export type Score = { cp: number } | { mate: number };
export type Line = { score: Score; depth: number; pv: string[] };
export type Analysis = { fen: string; lines: Line[]; threat?: string };
export type Drawing = { orig: string; dest?: string; brush: string };

/** Moves are space-separated UCI. `ply` is how many of them are on the board. */
export type Game = { startFen: string; moves: string; ply: number };

/** A room as stored. Drawings are JSON that names the position they belong to. */
export type StoredRoom = {
  game: Game;
  layers: Record<Layer, boolean>;
  drawings?: string;
};

export type RoomState = {
  startFen: string;
  moves: string[];
  ply: number;
  layers: Record<Layer, boolean>;
  drawings: Drawing[];
};

export const newRoom = (): StoredRoom => ({
  game: { startFen: INITIAL_FEN, moves: '', ply: 0 },
  layers: {
    best: true,
    threats: true,
    tactics: true,
    hanging: true,
    counts: false,
    values: false,
  },
});

export const parsePosition = (fen: string) => parseFen(fen).chain((s) => Chess.fromSetup(s));

export function positionAt(
  state: Pick<RoomState, 'startFen' | 'moves' | 'ply'>,
  ply = state.ply,
): Chess {
  const pos = parsePosition(state.startFen).unwrap();
  for (const uci of state.moves.slice(0, ply)) pos.play(parseUci(uci)!);
  return pos;
}

export const fenOf = (pos: Chess) => makeFen(pos.toSetup());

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
 * The legal part of a stored game. Database rules can't judge chess moves, so everything after the first illegal move is ignored.
 */
export function readGame(game: Game): Pick<RoomState, 'startFen' | 'moves' | 'ply'> {
  const pos = parsePosition(game.startFen).unwrap();
  const moves: string[] = [];
  for (const uci of game.moves.split(' ').filter(Boolean)) {
    const move = parseUci(uci);
    if (!move || !isNormal(move) || !pos.isLegal(move)) break;
    pos.play(move);
    moves.push(uci);
  }
  return { startFen: game.startFen, moves, ply: Math.min(game.ply, moves.length) };
}

export function readRoom(stored: StoredRoom): RoomState {
  const game = readGame(stored.game);
  const fen = fenOf(positionAt(game));
  const drawings = parseJson(stored.drawings);
  return {
    ...game,
    layers: stored.layers,
    drawings: drawings?.fen === fen ? drawings.shapes.filter(isDrawing) : [],
  };
}

/** The game after `uci`, or undefined when it is illegal or the board has moved on from `ply`. */
export function play(game: Game, uci: string, ply: number): Game | undefined {
  const current = readGame(game);
  const move = parseUci(uci);
  if (current.ply !== ply || !move || !isNormal(move) || !positionAt(current).isLegal(move)) return;
  const moves = [...current.moves.slice(0, ply), makeUci(move)];
  return { startFen: game.startFen, moves: moves.join(' '), ply: ply + 1 };
}
