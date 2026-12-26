import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completeLines, isThreat, parseInfo, passed, isSwing } from '../src/engine.ts';
import {
  branches,
  deleteLine,
  fenOf,
  goto,
  makeMain,
  newRoom,
  noteKey,
  parsePosition,
  play,
  positionAt,
  readGame,
  readPgn,
  isNewMove,
  readRoom,
  type Game,
  type Score,
} from '../src/room.ts';

const { game } = newRoom();
const START = game.startFen;
const fenIn = (g: Game) => fenOf(positionAt(readGame(g)));
const add = (g: Game, ...moves: string[]) =>
  moves.reduce<Game>((at, uci) => play(at, uci, fenIn(at))!, g);
const after = (...moves: string[]) => add(game, ...moves);

test('only legal moves from the current position are played', () => {
  assert.deepEqual(play(game, 'e2e4', START), { startFen: START, moves: 'e2e4', line: 0, ply: 1 });
  assert.equal(play(game, 'e2e5', START), undefined);
  assert.equal(play(game, 'e2e4', fenIn(after('d2d4'))), undefined);
  assert.equal(play(game, 'nonsense', START), undefined);
});

test('a different move starts a side line and keeps the game', () => {
  const main = after('e2e4', 'e7e5', 'g1f3');
  const side = add(goto(main, 0, 1), 'c7c5', 'g1f3');
  assert.deepEqual(side, {
    startFen: START,
    moves: 'e2e4 e7e5 g1f3,e2e4 c7c5 g1f3',
    line: 1,
    ply: 3,
  });
});

test('a move that is already in a line is followed, not added again', () => {
  const main = after('e2e4', 'e7e5', 'g1f3');
  const both = add(goto(main, 0, 1), 'c7c5');
  const again = add(goto(main, 0, 0), 'e2e4');
  assert.deepEqual([again.moves, again.line, again.ply], [main.moves, 0, 1]);
  const side = add(goto(both, 0, 1), 'c7c5');
  assert.deepEqual([side.moves, side.line, side.ply], [both.moves, 1, 2]);
  const back = add(goto(both, 1, 1), 'e7e5');
  assert.deepEqual([back.moves, back.line, back.ply], [both.moves, 0, 2]);
});

test('stepping back out of a side line returns to the line it left', () => {
  const both = add(goto(after('e2e4', 'e7e5'), 0, 1), 'c7c5');
  assert.deepEqual([goto(both, 1, 2).line, goto(both, 1, 1).line], [1, 0]);
});

test('side lines hang on the line they share most moves with', () => {
  const lines = ['a b c d', 'a b x y', 'a b x z', 'q'].map((l) => l.split(' '));
  assert.deepEqual(branches(lines), [
    { parent: 0, ply: 0 },
    { parent: 0, ply: 2 },
    { parent: 1, ply: 3 },
    { parent: 0, ply: 0 },
  ]);
});

test('a side line can be deleted or made the main line', () => {
  const both = add(goto(after('e2e4', 'e7e5'), 0, 1), 'c7c5', 'g1f3');
  assert.deepEqual(deleteLine(both), { startFen: START, moves: 'e2e4 e7e5', line: 0, ply: 1 });
  assert.deepEqual(makeMain(both), {
    startFen: START,
    moves: 'e2e4 c7c5 g1f3,e2e4 e7e5',
    line: 0,
    ply: 3,
  });
  assert.equal(deleteLine(after('e2e4')), undefined);
});

test('only a move that was not in the game before is new', () => {
  const at = (lines: string[], line: number, ply: number) => {
    const split = lines.map((l) => l.split(' ').filter(Boolean));
    return { startFen: START, lines: split, line, moves: split[line], ply };
  };
  const game = at(['e2e4 e7e5'], 0, 2);
  assert.ok(isNewMove(game, at(['e2e4 e7e5 g1f3'], 0, 3)));
  assert.ok(isNewMove(at(['e2e4 e7e5'], 0, 1), at(['e2e4 e7e5', 'e2e4 c7c5'], 1, 2)));
  assert.ok(!isNewMove(at(['e2e4 e7e5'], 0, 1), game), 'stepping forward');
  assert.ok(!isNewMove(game, at(['e2e4 e7e5'], 0, 1)), 'stepping back');
  assert.ok(!isNewMove(at([''], 0, 0), at(['e2e4 e7e5'], 0, 0)), 'loading a game');
  assert.ok(!isNewMove(game, { ...at(['e2e4 e7e5 g1f3'], 0, 3), startFen: 'other' }));
});

test('a PGN becomes the main line, with castling written as the board plays it', () => {
  const pgn = `[Event "x"]\n\n1. e4 {best} e5 2. Nf3 (2. f4 exf4) Nc6 3. Bc4 Bc5 4. O-O 1-0`;
  const loaded = readPgn(pgn);
  assert.equal(loaded.moves, 'e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 e1g1');
  assert.deepEqual([loaded.startFen, loaded.line, loaded.ply], [START, 0, 0]);
  const fen = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
  assert.equal(readPgn(`[FEN "${fen}"]\n\n1. e4 *`).startFen, fen);
});

test('a PGN that cannot be played is refused', () => {
  assert.throws(() => readPgn('1. e4 e5 2. Ke3'), /Ke3 is not legal/);
  assert.throws(() => readPgn('hello'), /no moves/);
  assert.throws(() => readPgn('[Variant "Atomic"]\n\n1. e4 *'), /only standard chess/i);
});

test('rooms from before side lines still open', () => {
  const state = readRoom({ ...newRoom(), game: { startFen: START, moves: 'e2e4 e7e5', ply: 1 } });
  assert.deepEqual([state.lines, state.line, state.ply], [[['e2e4', 'e7e5']], 0, 1]);
  const lost = readGame({ startFen: START, moves: 'e2e4', line: 7, ply: 1 });
  assert.deepEqual([lost.line, lost.ply], [0, 1]);
});

test("rooms from before Claude's arrows show them", () => {
  const { claude: _, ...layers } = newRoom().layers;
  assert.equal(readRoom({ ...newRoom(), layers: layers as any }).layers.claude, true);
});

test('a game with illegal moves is read up to the first one', () => {
  const state = readRoom({
    ...newRoom(),
    game: { startFen: START, moves: 'e2e4 e2e4 e7e5', ply: 3 },
  });
  assert.deepEqual([state.moves, state.ply], [['e2e4'], 1]);
});

test('notes belong to a position, whichever line reaches it', () => {
  const drawings = JSON.stringify([{ orig: 'e4', brush: 'green' }, { orig: 'z9' }]);
  const notes = { [noteKey(START)]: { text: 'Hello', drawings } };
  const room = { ...newRoom(), notes };
  const { notes: read } = readRoom(room);
  assert.deepEqual(read, {
    [noteKey(START)]: { text: 'Hello', drawings: [{ orig: 'e4', brush: 'green' }] },
  });
  assert.deepEqual(readRoom({ ...room, notes: { x: { drawings: '{oops' } } }).notes, {
    x: { text: '', drawings: [] },
  });
  assert.deepEqual(readRoom(newRoom()).notes, {});
  const claude = { comment: 'Takes the centre', answers: 'Why?\nSpace.', arrows: 'e2e4' };
  assert.deepEqual(readRoom({ ...room, notes: { x: claude } }).notes, {
    x: { text: '', drawings: [], ...claude },
  });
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

test('a swing is a real loss of winning chances for the side that moved', () => {
  assert.ok(isSwing({ cp: 0 }, { cp: -300 }, 'white'));
  assert.ok(isSwing({ cp: -400 }, { cp: 0 }, 'black'));
  assert.ok(isSwing({ cp: 20 }, { mate: -3 }, 'white'));
  assert.ok(!isSwing({ cp: 0 }, { cp: 300 }, 'white'), 'the engine only now sees a gain');
  assert.ok(!isSwing({ cp: 30 }, { cp: -30 }, 'white'));
  assert.ok(!isSwing({ cp: -900 }, { mate: -4 }, 'white'), 'already lost');
});
