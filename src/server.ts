import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { apply, newRoom, type ClientMessage, type RoomState, type ServerMessage } from './room.ts';

type Room = { key: string; state: RoomState; people: Map<WebSocket, boolean>; emptySince: number };

const PUBLIC = join(import.meta.dirname, '../public');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};
const MAX_ROOMS = 1000;
const EMPTY_ROOM_MS = 6 * 60 * 60 * 1000;

// ponytail: rooms live in memory, so a restart ends every lesson. Persist them if that hurts.
const rooms = new Map<string, Room>();

function dropAbandonedRooms() {
  for (const [id, room] of rooms)
    if (!room.people.size && Date.now() - room.emptySince > EMPTY_ROOM_MS) rooms.delete(id);
}

export const server = createServer(async (req, res) => {
  const path = decodeURIComponentSafe(new URL(req.url!, 'http://localhost').pathname);
  if (req.method === 'POST' && path === '/rooms') {
    dropAbandonedRooms();
    if (rooms.size >= MAX_ROOMS) return void res.writeHead(503).end('Too many rooms');
    const id = randomBytes(6).toString('base64url');
    const key = randomBytes(18).toString('base64url');
    rooms.set(id, { key, state: newRoom(), people: new Map(), emptySince: Date.now() });
    return void res
      .writeHead(201, { 'content-type': 'application/json' })
      .end(JSON.stringify({ room: id, key }));
  }
  const file = join(PUBLIC, normalize(path === '/' ? '/index.html' : path));
  const type = TYPES[extname(file)];
  if (req.method !== 'GET' || !file.startsWith(PUBLIC + '/') || !type)
    return void res.writeHead(404).end('Not found');
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' }).end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
});

function decodeURIComponentSafe(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return '';
  }
}

const send = (ws: WebSocket, msg: ServerMessage) => ws.send(JSON.stringify(msg));

function broadcast(room: Room) {
  for (const ws of room.people.keys()) sendState(ws, room);
}

const sendState = (ws: WebSocket, room: Room) =>
  send(ws, {
    t: 'state',
    teacher: room.people.get(ws)!,
    people: room.people.size,
    state: room.state,
  });

const sockets = new WebSocketServer({ server, path: '/ws', maxPayload: 32 * 1024 });
sockets.on('connection', (ws) => {
  let room: Room | undefined;
  ws.on('error', () => ws.terminate());
  ws.on('message', (data) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return ws.close(1003, 'Not JSON');
    }
    if (typeof msg !== 'object' || msg === null) return ws.close(1003, 'Not a message');
    if (msg.t === 'join') {
      if (room) return;
      room = rooms.get(msg.room);
      if (!room) return send(ws, { t: 'error', message: 'This room no longer exists.' });
      room.people.set(ws, msg.key === room.key);
      return broadcast(room);
    }
    if (!room) return;
    // A refused move leaves the sender's board out of step, so send the truth back.
    if (apply(room.state, msg, room.people.get(ws)!)) broadcast(room);
    else sendState(ws, room);
  });
  ws.on('close', () => {
    if (!room) return;
    room.people.delete(ws);
    room.emptySince = Date.now();
    broadcast(room);
  });
});

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST ?? '127.0.0.1';
  server.listen(port, host, () => console.log(`Chessroom on http://${host}:${port}`));
}
