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

export type RoomState = {
  startFen: string;
  moves: string[];
  ply: number;
  studentsMove: boolean;
  layers: Record<Layer, boolean>;
  drawings: Drawing[];
  analysis?: Analysis;
};

export type ClientMessage =
  | { t: 'join'; room: string; key?: string }
  | { t: 'move'; uci: string; ply: number }
  | { t: 'goto'; ply: number }
  | { t: 'load'; fen: string }
  | { t: 'studentsMove'; on: boolean }
  | { t: 'layer'; layer: Layer; on: boolean }
  | { t: 'draw'; drawings: Drawing[] }
  | { t: 'analysis'; analysis: Analysis };

export type ServerMessage =
  | { t: 'state'; teacher: boolean; people: number; state: RoomState }
  | { t: 'error'; message: string };

export const newRoom = (): RoomState => ({
  startFen: INITIAL_FEN,
  moves: [],
  ply: 0,
  studentsMove: false,
  layers: {
    best: true,
    threats: true,
    tactics: true,
    hanging: true,
    counts: false,
    values: false,
  },
  drawings: [],
});

export const parsePosition = (fen: string) => parseFen(fen).chain((s) => Chess.fromSetup(s));

export function positionAt(state: RoomState, ply = state.ply): Chess {
  const pos = parsePosition(state.startFen).unwrap();
  for (const uci of state.moves.slice(0, ply)) pos.play(parseUci(uci)!);
  return pos;
}

export const fenOf = (pos: Chess) => makeFen(pos.toSetup());

const isPly = (n: unknown, state: RoomState): n is number =>
  Number.isInteger(n) && (n as number) >= 0 && (n as number) <= state.moves.length;

const isUci = (s: unknown): s is string => typeof s === 'string' && parseUci(s) !== undefined;

const isDrawing = (d: any): d is Drawing =>
  typeof d?.orig === 'string' &&
  parseSquare(d.orig) !== undefined &&
  (d.dest === undefined || (typeof d.dest === 'string' && parseSquare(d.dest) !== undefined)) &&
  ['green', 'red', 'blue', 'yellow'].includes(d.brush);

const isScore = (s: any): s is Score => Number.isFinite(s?.cp) || Number.isFinite(s?.mate);

const isAnalysis = (a: any): a is Analysis =>
  typeof a?.fen === 'string' &&
  (a.threat === undefined || isUci(a.threat)) &&
  Array.isArray(a.lines) &&
  a.lines.length <= 3 &&
  a.lines.every(
    (l: any) =>
      isScore(l?.score) && Number.isFinite(l.depth) && Array.isArray(l.pv) && l.pv.every(isUci),
  );

/** Applies a message to the room. Returns false when it is malformed, stale or not allowed. */
export function apply(state: RoomState, msg: ClientMessage, teacher: boolean): boolean {
  const show = (ply: number) => {
    state.ply = ply;
    state.drawings = [];
    state.analysis = undefined;
    return true;
  };
  if (msg.t === 'move') {
    if (!teacher && !state.studentsMove) return false;
    if (msg.ply !== state.ply || !isUci(msg.uci)) return false;
    const move = parseUci(msg.uci)!;
    if (!isNormal(move) || !positionAt(state).isLegal(move)) return false;
    state.moves = [...state.moves.slice(0, state.ply), makeUci(move)];
    return show(state.ply + 1);
  }
  if (!teacher) return false;
  switch (msg.t) {
    case 'goto':
      return isPly(msg.ply, state) && show(msg.ply);
    case 'load': {
      if (typeof msg.fen !== 'string') return false;
      const pos = parsePosition(msg.fen.trim());
      if (pos.isErr) return false;
      state.startFen = fenOf(pos.unwrap());
      state.moves = [];
      return show(0);
    }
    case 'studentsMove':
      if (typeof msg.on !== 'boolean') return false;
      state.studentsMove = msg.on;
      return true;
    case 'layer':
      if (!LAYERS.includes(msg.layer) || typeof msg.on !== 'boolean') return false;
      state.layers[msg.layer] = msg.on;
      return true;
    case 'draw':
      if (!Array.isArray(msg.drawings) || msg.drawings.length > 64) return false;
      if (!msg.drawings.every(isDrawing)) return false;
      state.drawings = msg.drawings.map(({ orig, dest, brush }) => ({ orig, dest, brush }));
      return true;
    case 'analysis':
      if (!isAnalysis(msg.analysis) || msg.analysis.fen !== fenOf(positionAt(state))) return false;
      state.analysis = msg.analysis;
      return true;
    default:
      return false;
  }
}
