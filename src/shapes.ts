import type { DrawBrushes, DrawShape } from '@lichess-org/chessground/draw';
import type { Key } from '@lichess-org/chessground/types';
import type { Chess } from 'chessops/chess';
import type { Square } from 'chessops/types';
import { makeSquare, makeUci, opposite } from 'chessops/util';
import type { Analysis, Layer } from './room.ts';
import { attackersOf, findTactics, hangingPieces, threatenedTactics, VALUE } from './tactics.ts';

const brush = (key: string, color: string, opacity: number, lineWidth: number) => ({
  key,
  color,
  opacity,
  lineWidth,
});

export const BRUSHES: DrawBrushes = {
  green: brush('g', '#15781B', 0.9, 10),
  red: brush('r', '#882020', 0.9, 10),
  blue: brush('b', '#003088', 0.9, 10),
  yellow: brush('y', '#e68f00', 0.9, 10),
  best1: brush('b1', '#2b7fd9', 0.95, 10),
  best2: brush('b2', '#2b7fd9', 0.6, 8),
  best3: brush('b3', '#2b7fd9', 0.45, 6),
  threat: brush('th', '#d63031', 0.95, 9),
  fork: brush('fo', '#f08c00', 0.9, 8),
  pin: brush('pi', '#8e44ad', 0.9, 7),
  skewer: brush('sk', '#d6338a', 0.9, 7),
  attacker: brush('at', '#d63031', 0.7, 5),
  defender: brush('de', '#0b8f6a', 0.8, 5),
};

const key = (sq: Square) => makeSquare(sq) as Key;
const arrow = (from: Square, to: Square, brush: string): DrawShape => ({
  orig: key(from),
  dest: key(to),
  brush,
});
const uciArrow = (uci: string, brush: string): DrawShape => ({
  orig: uci.slice(0, 2) as Key,
  dest: uci.slice(2, 4) as Key,
  brush,
});

const pill = (x: number, y: number, width: number, fill: string, text: string) =>
  `<rect x="${x}" y="${y}" width="${width}" height="26" rx="13" fill="${fill}" stroke="#fff" stroke-width="2"/>` +
  `<text x="${x + width / 2}" y="${y + 19}" font-size="18" font-weight="700" font-family="sans-serif" fill="#fff" text-anchor="middle">${text}</text>`;

export function buildShapes(
  pos: Chess,
  analysis: Analysis | undefined,
  layers: Record<Layer, boolean>,
  inspected: Square | undefined,
): DrawShape[] {
  const { board } = pos;
  const shapes: DrawShape[] = [];
  const badges = new Map<Square, string>();
  const badge = (sq: Square, html: string) => badges.set(sq, (badges.get(sq) ?? '') + html);

  if (layers.best)
    analysis?.lines
      .map((line, i) => uciArrow(line.pv[0], `best${i + 1}`))
      .reverse()
      .forEach((s) => shapes.push(s));
  if (layers.threats) {
    const moves = new Set(threatenedTactics(pos).map((t) => makeUci(t.move)));
    if (analysis?.threat) moves.add(analysis.threat);
    for (const uci of moves) shapes.push(uciArrow(uci, 'threat'));
  }
  if (layers.tactics)
    for (const t of findTactics(board)) {
      // A pin or skewer is one line through both pieces. A fork fans out.
      const ends = t.kind === 'fork' ? t.targets : t.targets.slice(-1);
      for (const to of ends) shapes.push(arrow(t.by, to, t.kind));
    }
  if (layers.hanging)
    for (const sq of hangingPieces(board)) badge(sq, pill(72, 2, 26, '#d63031', '!'));
  for (const [sq, piece] of board) {
    if (layers.values && piece.role !== 'king')
      badge(sq, pill(2, 72, 26, '#444', String(VALUE[piece.role])));
    if (!layers.counts) continue;
    const attackers = attackersOf(board, sq, opposite(piece.color)).size();
    const defenders = attackersOf(board, sq, piece.color).size();
    if (attackers)
      badge(
        sq,
        pill(34, 72, 30, '#d63031', String(attackers)) +
          pill(66, 72, 30, '#0b8f6a', String(defenders)),
      );
  }
  if (layers.counts && inspected !== undefined) {
    const owner = board.getColor(inspected) ?? pos.turn;
    for (const from of attackersOf(board, inspected, opposite(owner)))
      shapes.push(arrow(from, inspected, 'attacker'));
    for (const from of attackersOf(board, inspected, owner))
      shapes.push(arrow(from, inspected, 'defender'));
  }
  for (const [sq, html] of badges)
    shapes.push({ orig: key(sq), customSvg: { html, center: 'orig' } });
  return shapes;
}
