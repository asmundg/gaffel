import type { Square } from 'chessops/types';
import { squareFile, squareRank } from 'chessops/util';

/** File and rank, counted from the centre of a1. */
export type Point = [x: number, y: number];
export type Arrow = { from: Square; to: Square };
export type Placed = { start: Point; end: Point };

const LANE = 0.26;
const START_GAP = 0.2;
const TIP_GAP = 0.1;
const SHARED_TIP_GAP = 0.3;

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : Math.abs(a));

/**
 * Places arrows so they stay apart: those that overlap along a line get parallel lanes, and those
 * that reach one square from several directions stop further from its centre.
 */
export function layOut(arrows: Arrow[]): Placed[] {
  const lines = arrows.map(({ from, to }) => {
    const [x, y] = [squareFile(from), squareRank(from)];
    let [dx, dy] = [squareFile(to) - x, squareRank(to) - y];
    const step = gcd(dx, dy);
    [dx, dy] = [dx / step, dy / step];
    // Opposite arrows count as one line, so that lanes are numbered from the same side.
    const sign = dx > 0 || (dx === 0 && dy > 0) ? 1 : -1;
    const [ux, uy] = [dx * sign, dy * sign];
    const at = x * ux + y * uy;
    const along = [at, at + sign * step * (ux * ux + uy * uy)].sort((a, b) => a - b);
    return { id: `${ux},${uy},${x * uy - y * ux}`, ux, uy, dx, dy, low: along[0], high: along[1] };
  });
  const overlap = (i: number, j: number) =>
    lines[i].id === lines[j].id && lines[i].low < lines[j].high && lines[j].low < lines[i].high;

  const lane = arrows.map(() => 0);
  const lanes = arrows.map(() => 1);
  const seen = new Set<number>();
  for (const first of arrows.keys()) {
    if (seen.has(first)) continue;
    const group = [first];
    seen.add(first);
    for (const i of group)
      for (const j of arrows.keys())
        if (!seen.has(j) && overlap(i, j)) {
          seen.add(j);
          group.push(j);
        }
    for (const [n, i] of group.entries()) {
      const taken = new Set(group.slice(0, n).flatMap((j) => (overlap(i, j) ? [lane[j]] : [])));
      while (taken.has(lane[i])) lane[i]++;
    }
    const count = Math.max(...group.map((i) => lane[i])) + 1;
    for (const i of group) lanes[i] = count;
  }

  return arrows.map(({ from, to }, i) => {
    const { id, ux, uy, dx, dy } = lines[i];
    const length = Math.hypot(ux, uy);
    const offset = (lane[i] - (lanes[i] - 1) / 2) * LANE;
    const [sideX, sideY] = [(uy / length) * offset, (-ux / length) * offset];
    const shared = arrows.some(
      (other, j) =>
        other.to === to && (lines[j].id !== id || lines[j].dx !== dx || lines[j].dy !== dy),
    );
    const tip = shared ? SHARED_TIP_GAP : TIP_GAP;
    const move = (square: Square, by: number): Point => [
      squareFile(square) + sideX + (dx / length) * by,
      squareRank(square) + sideY + (dy / length) * by,
    ];
    return { start: move(from, START_GAP), end: move(to, -tip) };
  });
}
