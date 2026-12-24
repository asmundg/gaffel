import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completeLines, isThreat, parseInfo, passed } from '../src/engine.ts';
import { newRoom, parsePosition, play, readRoom, type Game, type Score } from '../src/room.ts';

const { game } = newRoom();
const START = game.startFen;
const after = (...moves: string[]) => moves.reduce<Game>((g, uci, ply) => play(g, uci, ply)!, game);

test('only legal moves from the current position are played', () => {
  assert.deepEqual(play(game, 'e2e4', 0), { startFen: START, moves: 'e2e4', ply: 1 });
  assert.equal(play(game, 'e2e5', 0), undefined);
  assert.equal(play(game, 'e2e4', 1), undefined);
  assert.equal(play(game, 'nonsense', 0), undefined);
});

test('moving from an earlier position replaces what followed', () => {
  const back = { ...after('e2e4', 'e7e5', 'g1f3'), ply: 1 };
  assert.equal(play(back, 'c7c5', 1)!.moves, 'e2e4 c7c5');
});

test('a game with illegal moves is read up to the first one', () => {
  const state = readRoom({
    ...newRoom(),
    game: { startFen: START, moves: 'e2e4 e2e4 e7e5', ply: 3 },
  });
  assert.deepEqual([state.moves, state.ply], [['e2e4'], 1]);
});

test('drawings show only on the position they belong to', () => {
  const drawings = JSON.stringify({
    fen: START,
    shapes: [{ orig: 'e4', brush: 'green' }, { orig: 'z9' }],
  });
  const room = { ...newRoom(), drawings };
  assert.equal(readRoom(room).drawings.length, 1);
  assert.deepEqual(readRoom({ ...room, game: after('e2e4') }).drawings, []);
  assert.deepEqual(readRoom({ ...room, drawings: '{oops' }).drawings, []);
});

test('engine output is read from the side of White', () => {
  const info = 'info depth 12 seldepth 18 multipv 2 score cp 35 nodes 1 nps 1 time 1 pv e7e5 g1f3';
  assert.deepEqual(parseInfo(info, false), {
    rank: 2,
    line: { score: { cp: -35 }, depth: 12, pv: ['e7e5', 'g1f3'] },
  });
  assert.equal(parseInfo(info.replace('cp 35', 'cp 35 lowerbound'), false), undefined);
  assert.equal(parseInfo('bestmove e2e4', true), undefined);
});

test('threats need a legal pass and a real swing', () => {
  const pos = (fen: string) => parsePosition(fen).unwrap();
  assert.equal(passed(pos('4k3/8/8/8/8/8/8/4R1K1 b - - 0 1')), undefined);
  assert.match(passed(pos(START))!, / b KQkq - /);
  const line = (score: Score, ...pv: string[]) => ({ score, depth: 10, pv });
  const fork = 'r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1';
  const wins = ['d5c7', 'e8d7', 'c7a8', 'd7c6'];
  assert.equal(isThreat({ cp: -200 }, fork, line({ cp: 500 }, ...wins)), true);
  assert.equal(isThreat({ cp: 450 }, fork, line({ cp: 500 }, ...wins)), false);
  assert.equal(isThreat({ cp: -200 }, fork, line({ cp: 500 }, 'd5c3', 'a8a1')), false);
  assert.equal(isThreat({ cp: 0 }, fork, line({ mate: 2 }, 'd5c3')), true);
  assert.equal(isThreat({ cp: 0 }, fork, line({ mate: -2 }, 'd5c3')), false);
});

test('engine lines are reported once every line of a depth is in', () => {
  const add = completeLines(2);
  const info = (rank: number, depth: number, pv: string) => ({
    rank,
    line: { score: { cp: 0 }, depth, pv: [pv] },
  });
  const moves = (lines?: { pv: string[] }[]) => lines?.map((l) => l.pv[0]);
  // The first line can be missing, because partial results are skipped.
  assert.equal(add(info(2, 1, 'd2d4')), undefined);
  assert.equal(add(info(1, 2, 'e2e4')), undefined);
  assert.deepEqual(moves(add(info(2, 2, 'd2d4'))), ['e2e4', 'd2d4']);
  // A new depth that swaps the moves must not list one of them twice.
  assert.equal(add(info(1, 3, 'd2d4')), undefined);
  assert.deepEqual(moves(add(info(2, 3, 'e2e4'))), ['d2d4', 'e2e4']);
});
