import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import type { NormalMove } from 'chessops/types';
import { makeSquare, makeUci, parseSquare, parseUci } from 'chessops/util';
import { newRoom } from '../src/room.ts';
import { buildShapes } from '../src/shapes.ts';
import {
  attackersOf,
  describe,
  exchange,
  findTactics,
  hangingNow,
  hangingPieces,
  movesOutOfTurn,
  threats,
  tacticsCreatedBy,
  threatenedTactics,
} from '../src/tactics.ts';

const position = (fen: string) => Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
const board = (fen: string) => parseFen(fen).unwrap().board;
const tactics = (fen: string) =>
  findTactics(board(fen))
    .map((t) => describe(board(fen), t))
    .sort();

const cases: [name: string, fen: string, expected: string[]][] = [
  ['start position', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', []],
  [
    'pin to the king already on the board',
    'r1bqkbnr/ppp2ppp/2np4/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
    ['Bishop b5 pins knight c6 to king e8'],
  ],
  [
    'pin to the queen',
    'rnbqkb1r/ppp2ppp/4pn2/3p2B1/3P4/2N5/PPP1PPPP/R2QKBNR b KQkq - 1 4',
    ['Bishop g5 pins knight f6 to queen d8'],
  ],
  [
    'pin to an undefended rook',
    '1r4k1/8/3n4/8/8/6B1/8/6K1 w - - 0 1',
    ['Bishop g3 pins knight d6 to rook b8'],
  ],
  ['bishop facing a bishop is a trade', '1r4k1/8/3b4/8/8/6B1/7P/6K1 w - - 0 1', []],
  ['pawn on the file is free to advance', '4k3/4p3/8/8/8/8/8/4R1K1 w - - 0 1', []],
  ['skewer', '8/8/8/R2k3q/8/8/8/6K1 b - - 0 1', ['Rook a5 skewers king d5, with queen h5 behind']],
  ['knight fork', 'r3k3/2N5/8/8/8/8/8/4K3 b - - 0 1', ['Knight c7 forks rook a8 and king e8']],
  ['capturable knight forks nothing', 'r2qk3/2N5/8/8/8/8/8/4K3 b - - 0 1', []],
  ['queen hitting defended pieces', '4k3/2p1p3/1n1n4/8/3Q4/8/8/4K3 b - - 0 1', []],
];
for (const [name, fen, expected] of cases)
  test(name, () => assert.deepEqual(tactics(fen), expected));

test('exchange counts recaptures, x-rays and pinned defenders', () => {
  const win = (fen: string, sq: string) => exchange(board(fen), parseSquare(sq)!, 'white');
  assert.equal(win('4k3/8/8/3n4/8/8/8/3RK3 w - - 0 1', 'd5'), 3);
  assert.equal(win('4k3/8/4p3/3n4/8/8/8/3RK3 w - - 0 1', 'd5'), 0);
  assert.equal(win('3rk3/8/8/3n4/8/8/3R4/3RK3 w - - 0 1', 'd5'), 3);
  // The e6 pawn is pinned by the e-file rook, so it can't recapture.
  assert.equal(win('4k3/8/4p3/3n4/8/8/4R3/3RK3 w - - 0 1', 'd5'), 3);
  // The king can't recapture into the second rook.
  assert.equal(win('8/8/3k4/3n4/8/8/3R4/3RK3 w - - 0 1', 'd5'), 3);
});

test('hanging pieces of both sides', () => {
  const b = board('4k3/8/8/3n4/8/6b1/7P/3RK3 w - - 0 1');
  assert.deepEqual(hangingPieces(b).map(makeSquare).sort(), ['d5', 'g3', 'h2']);
});

test('attackers and defenders', () => {
  const b = board('4k3/8/4p3/3n4/8/8/8/3RK3 w - - 0 1');
  const d5 = parseSquare('d5')!;
  assert.deepEqual([...attackersOf(b, d5, 'white')].map(makeSquare), ['d1']);
  assert.deepEqual([...attackersOf(b, d5, 'black')].map(makeSquare), ['e6']);
});

test('only tactics the move creates', () => {
  const created = (fen: string, uci: string) =>
    tacticsCreatedBy(position(fen), parseUci(uci) as NormalMove).map((t) => t.kind);
  assert.deepEqual(created('r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1', 'd5c7'), ['fork']);
  const pinned = 'r1bqkbnr/ppp2ppp/2np4/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4';
  assert.deepEqual(created(pinned, 'e1h1'), []);
  assert.deepEqual(created(pinned, 'b5a4'), []);
});

test('forks the opponent could play next', () => {
  const threats = (fen: string) => threatenedTactics(position(fen)).map((t) => makeUci(t.move));
  assert.deepEqual(threats('r3k2r/ppp2ppp/8/8/1n6/8/PP3PPP/R3K2R w KQkq - 0 1'), ['b4c2']);
  // The queen guards c2, so the fork just loses a knight.
  assert.deepEqual(threats('r3k2r/ppp2ppp/8/8/1n6/8/PP3PPP/R2QK2R w KQkq - 0 1'), []);
  assert.deepEqual(threats('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'), []);
  // In check there is no free move to imagine.
  assert.deepEqual(threats('4k3/8/8/8/8/8/2n5/R3K3 w - - 0 1'), []);
});

test('captures the opponent could win material with next', () => {
  const found = (fen: string, engine?: string) =>
    threats(position(fen), engine).map(makeUci).sort();
  // 1. e4 e5 2. Nf3 attacks the pawn, and 2... Nc6 guards it.
  const attacked = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
  assert.deepEqual(found(attacked), ['f3e5']);
  assert.deepEqual(found(attacked, 'f3e5'), ['f3e5']);
  assert.deepEqual(found(attacked, 'd2d4'), ['d2d4', 'f3e5']);
  assert.deepEqual(found('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 2 3'), []);
  // The pawn takes rather than the queen, and it promotes.
  assert.deepEqual(found('1r5k/P7/8/8/8/1Q6/8/K7 b - - 0 1'), ['a7b8q']);
});

test('a check is a threat, and limits what can be taken now', () => {
  const pos = position('rn2kb2/ppp4p/4Q1p1/3p4/8/8/PPPP3P/RNB1KB1q b q - 1 12');
  const [shape] = buildShapes(pos, undefined, newRoom().layers, undefined, 'white');
  assert.equal(shape.customSvg!.html.match(/<polygon[^>]*#d63031/g)?.length, 1);
  // The queen could win h2, but Black has to answer the check first.
  assert.deepEqual(hangingPieces(pos.board).map(makeSquare), ['h2']);
  assert.deepEqual(hangingNow(pos), []);
  // Checked by the bishop, with a rook the knight can take afterwards.
  const both = position('4k3/8/8/1B6/8/5N2/7r/6K1 b - - 0 1');
  assert.deepEqual(hangingNow(both).map(makeSquare), ['h2']);
  assert.deepEqual(
    threats(both).map((m) => makeSquare(m.to)),
    ['h2'],
  );
});

test("Claude's arrows are drawn, except ones that lead nowhere", () => {
  const { layers, game } = newRoom();
  const drawn = (arrows: string, claude = true) => {
    const none = { ...layers, best: false, threats: false, tactics: false, hanging: false };
    const shapes = buildShapes(
      position(game.startFen),
      undefined,
      { ...none, claude },
      undefined,
      'white',
      arrows,
    );
    return shapes[0]?.customSvg!.html.match(/<polygon/g)!.length ?? 0;
  };
  assert.equal(drawn('e2e4 g1f3'), 2);
  assert.equal(drawn('e2e2 e2e4 nonsense'), 1);
  assert.equal(drawn('e2e4', false), 0);
});

test('a piece whose turn it is not shows where it could go', () => {
  const from = (fen: string, square: string) =>
    [...movesOutOfTurn(position(fen), parseSquare(square)!)].map(makeSquare).sort().join(' ');
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  assert.equal(from(start, 'g8'), 'f6 h6');
  assert.equal(from(start, 'g1'), '', 'the board shows these itself');
  assert.equal(from(start, 'e4'), '');
  assert.equal(from('4k3/4r3/8/8/8/8/4B3/4K3 b - - 0 1', 'e2'), '', 'pinned');
  // White is in check from the rook, which can't go on to take the king.
  assert.equal(from('4k3/8/8/8/8/8/3PrP2/4K3 w - - 0 1', 'e2'), 'd2 e3 e4 e5 e6 e7 f2');
});
