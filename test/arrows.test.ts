import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSquare } from 'chessops/util';
import { layOut, type Point } from '../src/arrows.ts';

const place = (...arrows: string[]) =>
  layOut(arrows.map((a) => ({ from: parseSquare(a.slice(0, 2))!, to: parseSquare(a.slice(2))! })));
const distance = ([ax, ay]: Point, [bx, by]: Point) => Math.hypot(ax - bx, ay - by);
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test('a lone arrow runs along the centre line', () => {
  const [a] = place('d1d5');
  near(a.start[0], 3);
  near(a.end[0], 3);
  assert.ok(a.start[1] > 0 && a.end[1] < 4 && a.end[1] > a.start[1]);
});

test('arrows on the same line get separate lanes', () => {
  for (const pair of [
    ['b5c6', 'b5e8'], // A capture along a pin.
    ['e1c1', 'a1d1'], // Castling against a rook move.
    ['d1d5', 'd5d1'], // Two pieces attacking each other.
    ['d1d5', 'd1d5'], // The same move twice.
    ['b1c3', 'c3b1'],
  ]) {
    const [a, b] = place(...pair);
    const [dx, dy] = [a.end[0] - a.start[0], a.end[1] - a.start[1]];
    const across = (p: Point) =>
      ((p[0] - a.start[0]) * dy - (p[1] - a.start[1]) * dx) / Math.hypot(dx, dy);
    assert.ok(Math.abs(across(b.start)) > 0.2, pair.join());
    near(across(b.start), across(b.end));
  }
});

test('arrows that only share a line or touch end to end stay centred', () => {
  for (const pair of [
    ['a1b1', 'd1f1'],
    ['a1c1', 'c1e1'],
    ['a1a4', 'b1b4'],
  ])
    for (const a of place(...pair)) near(a.start[0] % 1 && a.start[1] % 1, 0);
});

test('arrows meeting on a square keep their tips apart', () => {
  const [alone] = place('d1d5');
  const [a, b] = place('d1d5', 'c3d5');
  const d5: Point = [3, 4];
  assert.ok(distance(a.end, d5) > distance(alone.end, d5));
  assert.ok(distance(a.end, b.end) > 0.1);
});
