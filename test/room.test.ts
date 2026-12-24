import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { WebSocket } from 'ws';
import { isThreat, parseInfo, passed } from '../src/engine.ts';
import {
  apply,
  fenOf,
  newRoom,
  parsePosition,
  positionAt,
  type Score,
  type ServerMessage,
} from '../src/room.ts';
import { server } from '../src/server.ts';

const START = fenOf(positionAt(newRoom()));

test('students move only when the teacher allows it', () => {
  const room = newRoom();
  const move = { t: 'move', uci: 'e2e4', ply: 0 } as const;
  assert.equal(apply(room, move, false), false);
  assert.equal(apply(room, { t: 'studentsMove', on: true }, false), false);
  assert.equal(apply(room, { t: 'studentsMove', on: true }, true), true);
  assert.equal(apply(room, move, false), true);
  assert.deepEqual([room.moves, room.ply], [['e2e4'], 1]);
});

test('illegal, stale and malformed messages change nothing', () => {
  const room = newRoom();
  const before = structuredClone(room);
  const bad: any[] = [
    { t: 'move', uci: 'e2e5', ply: 0 },
    { t: 'move', uci: 'e2e4', ply: 1 },
    { t: 'move', uci: null, ply: 0 },
    { t: 'goto', ply: 1 },
    { t: 'load', fen: 'nonsense' },
    { t: 'layer', layer: '__proto__', on: true },
    { t: 'draw', drawings: [{ orig: 'z9', brush: 'green' }] },
    { t: 'analysis', analysis: { fen: 'other', lines: [] } },
    { t: 'analysis', analysis: { fen: START, lines: [{ score: {}, depth: 1, pv: [] }] } },
    { t: 'whatever' },
  ];
  for (const msg of bad) assert.equal(apply(room, msg, true), false, JSON.stringify(msg));
  assert.deepEqual(room, before);
});

test('moving from an earlier position replaces what followed', () => {
  const room = newRoom();
  for (const [ply, uci] of ['e2e4', 'e7e5', 'g1f3'].entries())
    apply(room, { t: 'move', uci, ply }, true);
  apply(room, { t: 'goto', ply: 1 }, true);
  apply(room, { t: 'move', uci: 'c7c5', ply: 1 }, true);
  assert.deepEqual(room.moves, ['e2e4', 'c7c5']);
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

let base = '';
before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

test('teacher and student share a room over the wire', async () => {
  const { room, key } = await (await fetch(`http://${base}/rooms`, { method: 'POST' })).json();
  const join = async (key?: string) => {
    const ws = new WebSocket(`ws://${base}/ws`);
    const inbox: ServerMessage[] = [];
    ws.on('message', (d) => inbox.push(JSON.parse(String(d))));
    await once(ws, 'open');
    ws.send(JSON.stringify({ t: 'join', room, key }));
    const until = async (ok: (m: ServerMessage) => boolean) => {
      while (!inbox.some(ok)) await once(ws, 'message');
    };
    return { ws, until };
  };
  const teacher = await join(key);
  await teacher.until((m) => m.t === 'state' && m.teacher);
  const student = await join();
  await student.until((m) => m.t === 'state' && !m.teacher && m.people === 2);
  teacher.ws.send(JSON.stringify({ t: 'move', uci: 'e2e4', ply: 0 }));
  await student.until((m) => m.t === 'state' && m.state.moves[0] === 'e2e4');
  const impostor = await join('wrong');
  await impostor.until((m) => m.t === 'state' && !m.teacher);
  for (const p of [teacher, student, impostor]) p.ws.terminate();
});

test('files outside public are not served', async () => {
  assert.equal((await fetch(`http://${base}/`)).status, 200);
  assert.equal((await fetch(`http://${base}/..%2fpackage.json`)).status, 404);
  assert.equal((await fetch(`http://${base}/%2e%2e%2fsrc%2fserver.ts`)).status, 404);
});
