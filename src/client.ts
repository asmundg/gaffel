import { Chessground } from '@lichess-org/chessground';
import type { DrawShape } from '@lichess-org/chessground/draw';
import type { Key } from '@lichess-org/chessground/types';
import type { Chess } from 'chessops/chess';
import { chessgroundDests, chessgroundMove } from 'chessops/compat';
import { makeSan, makeSanVariation } from 'chessops/san';
import type { Color, Move, NormalMove, Square } from 'chessops/types';
import { makeUci, opposite, parseSquare, parseUci, squareRank } from 'chessops/util';
import { Engine } from './engine.ts';
import {
  fenOf,
  LAYERS,
  positionAt,
  type ClientMessage,
  type Layer,
  type RoomState,
  type Score,
  type ServerMessage,
} from './room.ts';
import { BRUSHES, buildShapes } from './shapes.ts';
import {
  describe,
  findTactics,
  hangingPieces,
  tacticsCreatedBy,
  threatenedTactics,
  VALUE,
} from './tactics.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const LAYER_NAMES: Record<Layer, string> = {
  best: 'Best moves',
  threats: 'Threats',
  tactics: 'Forks, pins, skewers',
  hanging: 'Hanging pieces',
  counts: 'Attackers/defenders',
  values: 'Piece values',
};

let state: RoomState | undefined;
let teacher = false;
let inspected: Square | undefined;
let orientation: Color = 'white';
let engine: Engine | undefined;
let analysedFen = '';
let socket: WebSocket;

const send = (msg: ClientMessage) => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
};
const status = (text: string) => ($('status').textContent = text);

const ground = Chessground($('board'), {
  animation: { duration: 180 },
  premovable: { enabled: false },
  movable: { free: false, events: { after: onMove } },
  events: {
    select: (key) => {
      inspected = parseSquare(key);
      if (state) drawShapes(positionAt(state));
    },
  },
  drawable: {
    brushes: BRUSHES,
    onChange: (shapes) => {
      if (teacher)
        send({
          t: 'draw',
          drawings: shapes.map((s) => ({ orig: s.orig, dest: s.dest, brush: s.brush ?? 'green' })),
        });
    },
  },
});

async function onMove(orig: Key, dest: Key) {
  if (!state) return;
  const { ply } = state;
  const pos = positionAt(state);
  const pawn = pos.board.pawn.has(parseSquare(orig)!);
  const lastRank = [0, 7].includes(squareRank(parseSquare(dest)!));
  const promotion = pawn && lastRank ? await askPromotion() : '';
  send({ t: 'move', uci: orig + dest + promotion, ply });
}

function askPromotion(): Promise<string> {
  const dialog = $<HTMLDialogElement>('promotion');
  dialog.returnValue = 'q';
  dialog.showModal();
  return new Promise((resolve) =>
    dialog.addEventListener('close', () => resolve(dialog.returnValue || 'q'), { once: true }),
  );
}

const scoreText = (s: Score) =>
  'mate' in s ? `M${Math.abs(s.mate)}` : `${s.cp > 0 ? '+' : ''}${(s.cp / 100).toFixed(1)}`;
const whiteShare = (s: Score) =>
  'mate' in s ? (s.mate > 0 ? 100 : 0) : 100 / (1 + Math.exp(-0.00368208 * s.cp));

function drawShapes(pos: Chess) {
  ground.setAutoShapes(buildShapes(pos, state!.analysis, state!.layers, inspected));
}

function list(id: string, items: (string | Node)[]) {
  $(id).replaceChildren(
    ...items.map((item) => {
      const li = document.createElement('li');
      li.append(item);
      return li;
    }),
  );
}

function renderNotes(pos: Chess) {
  const { layers, analysis } = state!;
  const notes: string[] = [];
  if (layers.tactics) notes.push(...findTactics(pos.board).map((t) => describe(pos.board, t)));
  if (layers.hanging)
    for (const sq of hangingPieces(pos.board)) {
      const piece = pos.board.get(sq)!;
      const owner = piece.color === 'white' ? 'White' : 'Black';
      notes.push(`${owner}'s ${piece.role} on ${squareName(sq)} can be won`);
    }
  if (layers.threats) {
    const free = pos.clone();
    free.turn = opposite(pos.turn);
    const moves = new Map(threatenedTactics(pos).map((t) => [makeUci(t.move), t.move]));
    if (analysis?.threat) moves.set(analysis.threat, parseUci(analysis.threat) as NormalMove);
    for (const move of moves.values())
      notes.push(`Threat: ${makeSan(free, move)}${consequence(free, move)}`);
  }
  if (layers.best && analysis?.lines[0]) {
    const move = parseUci(analysis.lines[0].pv[0]) as NormalMove;
    const why = consequence(pos, move);
    if (why) notes.push(`Best: ${makeSan(pos, move)}${why}`);
  }
  list('notes', notes);
}

const squareName = (sq: Square) => 'abcdefgh'[sq % 8] + (squareRank(sq) + 1);

function consequence(pos: Chess, move: NormalMove): string {
  if (!state!.layers.tactics) return '';
  const after = pos.clone();
  const created = tacticsCreatedBy(pos, move);
  after.play(move);
  return created.length ? `. ${created.map((t) => describe(after.board, t)).join('. ')}` : '';
}

function renderMaterial(pos: Chess) {
  const total = (color: Color) =>
    [...pos.board.pieces(color, 'king').complement().intersect(pos.board[color])].reduce(
      (sum, sq) => sum + VALUE[pos.board.getRole(sq)!],
      0,
    );
  const [white, black] = [total('white'), total('black')];
  const lead =
    white === black ? 'even' : `${white > black ? 'White' : 'Black'} +${Math.abs(white - black)}`;
  $('material').textContent = `White ${white}, Black ${black} (${lead})`;
}

function renderMoves() {
  const pos = positionAt(state!, 0);
  list(
    'moves',
    ['Start', ...state!.moves].map((uci, ply) => {
      const button = document.createElement('button');
      button.disabled = !teacher;
      button.className = ply === state!.ply ? 'current' : '';
      button.onclick = () => send({ t: 'goto', ply });
      if (ply === 0) button.textContent = uci;
      else {
        const move = parseUci(uci)!;
        const number =
          pos.turn === 'white' ? `${pos.fullmoves}. ` : ply === 1 ? `${pos.fullmoves}... ` : '';
        button.textContent = number + makeSan(pos, move);
        pos.play(move);
      }
      return button;
    }),
  );
}

function render() {
  if (!state) return;
  const pos = positionAt(state);
  const fen = fenOf(pos);
  const canMove = teacher || state.studentsMove;
  const last = state.ply ? parseUci(state.moves[state.ply - 1]) : undefined;
  ground.set({
    fen,
    orientation,
    turnColor: pos.turn,
    check: pos.isCheck(),
    lastMove: last ? (chessgroundMove(last) as Key[]) : [],
    movable: {
      color: canMove ? 'both' : undefined,
      dests: canMove ? (chessgroundDests(pos) as Map<Key, Key[]>) : new Map(),
    },
  });
  drawShapes(pos);
  if (!teacher) ground.setShapes(state.drawings as DrawShape[]);
  else if (!state.drawings.length) ground.setShapes([]);

  const score = state.analysis?.lines[0]?.score;
  const outcome = pos.outcome();
  const share = outcome
    ? { white: 100, black: 0, draw: 50 }[outcome.winner ?? 'draw']
    : score && whiteShare(score);
  $('eval').classList.toggle('flipped', orientation === 'black');
  if (share !== undefined) $('eval-white').style.height = `${share}%`;
  $('eval-text').textContent = outcome
    ? { white: '1-0', black: '0-1', draw: '½' }[outcome.winner ?? 'draw']
    : score
      ? scoreText(score)
      : '…';

  list(
    'lines',
    state.layers.best
      ? (state.analysis?.lines ?? []).map(
          (l) =>
            `${scoreText(l.score)}  ${makeSanVariation(
              pos,
              l.pv.slice(0, 6).map((u) => parseUci(u) as Move),
            )}`,
        )
      : [],
  );
  renderNotes(pos);
  renderMaterial(pos);
  renderMoves();
  $('turn').textContent = outcome
    ? 'Game over'
    : `${pos.turn === 'white' ? 'White' : 'Black'} to move`;
  for (const layer of LAYERS) $<HTMLInputElement>(`layer-${layer}`).checked = state.layers[layer];
  $<HTMLInputElement>('students-move').checked = state.studentsMove;
  $('fen-text').textContent = fen;

  if (teacher && fen !== analysedFen) {
    analysedFen = fen;
    engine ??= new Engine((message) => status(`Engine error: ${message}`));
    engine.analyse(pos, (analysis) => send({ t: 'analysis', analysis }));
  }
}

function connect(room: string, key?: string) {
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  let gone = false;
  socket.onopen = () => send({ t: 'join', room, key });
  socket.onmessage = (e) => {
    const msg: ServerMessage = JSON.parse(e.data);
    if (msg.t === 'error') {
      gone = true;
      return status(msg.message);
    }
    teacher = msg.teacher;
    const moved = state && (state.ply !== msg.state.ply || state.startFen !== msg.state.startFen);
    if (moved) inspected = undefined;
    state = msg.state;
    document.body.classList.toggle('teacher', teacher);
    for (const el of document.querySelectorAll<HTMLInputElement>('#layers input'))
      el.disabled = !teacher;
    status(`${teacher ? 'Teacher' : 'Student'}, ${msg.people} in the room`);
    render();
  };
  socket.onclose = () => {
    if (gone) return;
    status('Reconnecting…');
    // The position may have moved on while we were away, so analyse it again.
    analysedFen = '';
    setTimeout(() => connect(room, key), 1000);
  };
}

function setUpControls(room: string) {
  $('layers').append(
    ...LAYERS.map((layer) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.id = `layer-${layer}`;
      input.onchange = () => send({ t: 'layer', layer, on: input.checked });
      const swatch = document.createElement('i');
      swatch.className = `swatch ${layer}`;
      label.append(input, swatch, LAYER_NAMES[layer]);
      return label;
    }),
  );
  $<HTMLInputElement>('students-move').onchange = (e) =>
    send({ t: 'studentsMove', on: (e.target as HTMLInputElement).checked });
  const go = (delta: number) => {
    if (!teacher || !state) return;
    const ply = state.ply + delta;
    if (ply >= 0 && ply <= state.moves.length) send({ t: 'goto', ply });
  };
  $('back').onclick = () => go(-1);
  $('forward').onclick = () => go(1);
  document.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement && e.target.type === 'text') return;
    if (e.key === 'ArrowLeft') go(-1);
    if (e.key === 'ArrowRight') go(1);
  });
  $('flip').onclick = () => {
    orientation = opposite(orientation);
    render();
  };
  $<HTMLFormElement>('load').onsubmit = (e) => {
    e.preventDefault();
    analysedFen = ''; // Loading clears the analysis, even when the position is the same.
    send({ t: 'load', fen: $<HTMLInputElement>('fen').value });
  };
  const link = `${location.origin}/#${room}`;
  $<HTMLInputElement>('student-link').value = link;
  $('copy').onclick = async () => {
    await navigator.clipboard.writeText(link);
    $('copy').textContent = 'Copied';
  };
}

if (!location.hash) {
  const res = await fetch('/rooms', { method: 'POST' });
  if (!res.ok) throw new Error(`Could not create a room: ${await res.text()}`);
  const { room, key } = await res.json();
  history.replaceState(null, '', `/#${room}/${key}`);
}
const [room, key] = location.hash.slice(1).split('/');
setUpControls(room);
connect(room, key);
window.addEventListener('hashchange', () => location.reload());
