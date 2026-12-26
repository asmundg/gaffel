import type { DrawShape } from '@lichess-org/chessground/draw';
import type { Chess } from 'chessops/chess';
import type { Color, Square } from 'chessops/types';
import { opposite, parseSquare, squareFile, squareRank } from 'chessops/util';
import { layOut, type Arrow, type Point } from './arrows.ts';
import type { Analysis, Layer } from './room.ts';
import { attackersOf, findTactics, hangingNow, threats, VALUE } from './tactics.ts';

type Style = { color: string; opacity: number; width: number };

/** Widths are in squares. */
const STYLES = {
  claude: { color: '#00a3a3', opacity: 0.95, width: 0.13 },
  best1: { color: '#2b7fd9', opacity: 0.92, width: 0.13 },
  best2: { color: '#2b7fd9', opacity: 0.65, width: 0.1 },
  best3: { color: '#2b7fd9', opacity: 0.45, width: 0.08 },
  threat: { color: '#d63031', opacity: 0.9, width: 0.12 },
  fork: { color: '#f08c00', opacity: 0.9, width: 0.1 },
  pin: { color: '#8e44ad', opacity: 0.9, width: 0.1 },
  skewer: { color: '#d6338a', opacity: 0.9, width: 0.1 },
  attacker: { color: '#d63031', opacity: 0.75, width: 0.07 },
  defender: { color: '#0b8f6a', opacity: 0.85, width: 0.07 },
} satisfies Record<string, Style>;

type StyledArrow = Arrow & { style: keyof typeof STYLES };

const uciArrow = (uci: string, style: StyledArrow['style']): StyledArrow => ({
  from: parseSquare(uci.slice(0, 2))!,
  to: parseSquare(uci.slice(2, 4))!,
  style,
});

/** An arrow as one outline, in hundredths of a square, so that its opacity is even. */
function arrowSvg([x1, y1]: Point, [x2, y2]: Point, { color, opacity, width }: Style): string {
  const length = Math.hypot(x2 - x1, y2 - y1);
  const [ux, uy] = [(x2 - x1) / length, (y2 - y1) / length];
  const half = width / 2;
  const wing = width * 1.25;
  const neck = length - Math.min(width * 2.1, length * 0.6);
  const points = [
    [0, half],
    [neck, half],
    [neck, wing],
    [length, 0],
    [neck, -wing],
    [neck, -half],
    [0, -half],
  ].map(([along, side]) =>
    [x1 + ux * along - uy * side, y1 + uy * along + ux * side]
      .map((n) => (n * 100).toFixed(1))
      .join(),
  );
  return `<polygon points="${points.join(' ')}" fill="${color}" stroke="#fff" stroke-width="1.5" stroke-linejoin="round" opacity="${opacity}"/>`;
}

const pill = (x: number, y: number, width: number, fill: string, text: string) =>
  `<rect x="${x}" y="${y}" width="${width}" height="26" rx="13" fill="${fill}" stroke="#fff" stroke-width="2"/>` +
  `<text x="${x + width / 2}" y="${y + 19}" font-size="18" font-weight="700" font-family="sans-serif" fill="#fff" text-anchor="middle">${text}</text>`;

export function buildShapes(
  pos: Chess,
  analysis: Analysis | undefined,
  layers: Record<Layer, boolean>,
  inspected: Square | undefined,
  orientation: Color,
  claude = '',
): DrawShape[] {
  const { board } = pos;
  // Later arrows are drawn on top.
  const arrows: StyledArrow[] = [];
  const badges = new Map<Square, string>();
  const badge = (sq: Square, html: string) => badges.set(sq, (badges.get(sq) ?? '') + html);

  if (layers.best)
    analysis?.lines
      .map((line, i) => uciArrow(line.pv[0], `best${i + 1}` as StyledArrow['style']))
      .reverse()
      .forEach((s) => arrows.push(s));
  if (layers.threats) {
    for (const { from, to } of threats(pos, analysis?.threat))
      arrows.push({ from, to, style: 'threat' });
    for (const from of pos.ctx().checkers)
      arrows.push({ from, to: board.kingOf(pos.turn)!, style: 'threat' });
  }
  if (layers.tactics)
    for (const t of findTactics(board)) {
      // A pin or skewer is one line through both pieces. A fork fans out.
      const ends = t.kind === 'fork' ? t.targets : t.targets.slice(-1);
      for (const to of ends) arrows.push({ from: t.by, to, style: t.kind });
    }
  if (layers.claude)
    for (const arrow of claude.split(' ').map((uci) => uciArrow(uci, 'claude')))
      if (arrow.from !== undefined && arrow.to !== undefined && arrow.from !== arrow.to)
        arrows.push(arrow);
  if (layers.hanging) for (const sq of hangingNow(pos)) badge(sq, pill(72, 2, 26, '#d63031', '!'));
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
      arrows.push({ from, to: inspected, style: 'attacker' });
    for (const from of attackersOf(board, inspected, owner))
      arrows.push({ from, to: inspected, style: 'defender' });
  }

  // Everything goes in one drawing, because the board adds new shapes on top of the ones it kept,
  // which would put fresh arrows over the badges. Its origin is the top left corner of a1.
  const view = orientation === 'white' ? 1 : -1;
  const toSvg = ([x, y]: Point): Point => [0.5 + view * x, 0.5 - view * y];
  const placed = layOut(arrows);
  const html = [
    ...arrows.map((a, i) =>
      arrowSvg(toSvg(placed[i].start), toSvg(placed[i].end), STYLES[a.style]),
    ),
    ...[...badges].map(([sq, badge]) => {
      const [x, y] = toSvg([squareFile(sq), squareRank(sq)]);
      return `<g transform="translate(${x * 100 - 50} ${y * 100 - 50})">${badge}</g>`;
    }),
  ].join('');
  return html ? [{ orig: 'a1', customSvg: { html, center: 'orig' } }] : [];
}
