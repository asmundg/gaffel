import { Chessground } from '@lichess-org/chessground';
import type { DrawShape } from '@lichess-org/chessground/draw';
import type { Key } from '@lichess-org/chessground/types';
import type { Chess } from 'chessops/chess';
import { chessgroundDests, chessgroundMove } from 'chessops/compat';
import { makeSan, makeSanVariation } from 'chessops/san';
import type { Color, Move, NormalMove, Square } from 'chessops/types';
import { makeUci, opposite, parseSquare, parseUci, squareRank } from 'chessops/util';
import { createRoom, joinRoom, onUser, signIn, type RoomLink } from './backend.ts';
import { Engine } from './engine.ts';
import {
  fenOf,
  parsePosition,
  LAYERS,
  positionAt,
  type Layer,
  type RoomState,
  type Score,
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
let link: RoomLink;
let people = 0;
let connected = false;

/** Runs a write to the room. A refused one leaves the board out of step, so redraw the truth. */
const write = (change: Promise<unknown>) =>
  change.catch((error: Error) => {
    status(`Not saved: ${error.message}`);
    render();
  });
const status = (text: string) => ($('status').textContent = text);

const room = location.hash.slice(1);
const inRoom = /^[\w-]+$/.test(room);
// The board measures itself when created, so it has to be visible by then.
document.querySelector('main')!.hidden = !inRoom;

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
      if (teacher && state)
        write(
          link.draw(
            fenOf(positionAt(state)),
            shapes.map((s) => ({ orig: s.orig, dest: s.dest, brush: s.brush ?? 'green' })),
          ),
        );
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
  write(link.move(orig + dest + promotion, ply).then((played) => played || render()));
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
      button.onclick = () => write(link.goto(ply));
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
    engine.analyse(pos, (analysis) => write(link.analysis(analysis)));
  }
}

function showStatus() {
  if (!connected) return status('Connecting…');
  status(`${teacher ? 'Teacher' : 'Student'}, ${people} in the room`);
}

function openRoom(room: string) {
  let uid: string | undefined;
  const update = () => {
    if (!state) return;
    teacher = uid === state.owner;
    document.body.classList.toggle('teacher', teacher);
    $('room-sign-in').hidden = teacher || uid !== undefined;
    for (const el of document.querySelectorAll<HTMLInputElement>('#layers input'))
      el.disabled = !teacher;
    showStatus();
    render();
  };
  link = joinRoom(room, {
    room: (next) => {
      if (!next) return status('This room does not exist');
      if (state && (state.ply !== next.ply || state.startFen !== next.startFen))
        inspected = undefined;
      state = next;
      update();
    },
    people: (count) => {
      people = count;
      showStatus();
    },
    connected: (now) => {
      connected = now;
      showStatus();
    },
  });
  setUpControls(room);
  onUser((user) => {
    uid = user?.uid;
    update();
  });
  $('room-sign-in').onclick = () => signIn().catch((e: Error) => status(e.message));
}

function openHome() {
  $('home').hidden = false;
  const say = (text: string) => ($('home-status').textContent = text);
  onUser((user) => {
    say('A shared chess board that shows what is going on.');
    $('sign-in').hidden = user !== null;
    $('new-room').hidden = user === null;
    $('new-room').onclick = () =>
      createRoom(user!.uid).then(
        (room) => (location.hash = room),
        () => say('This account is not allowed to create rooms.'),
      );
  });
  $('sign-in').onclick = () => signIn().catch((e: Error) => say(e.message));
}

function setUpControls(room: string) {
  $('layers').append(
    ...LAYERS.map((layer) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.id = `layer-${layer}`;
      input.onchange = () => write(link.layer(layer, input.checked));
      const swatch = document.createElement('i');
      swatch.className = `swatch ${layer}`;
      label.append(input, swatch, LAYER_NAMES[layer]);
      return label;
    }),
  );
  $<HTMLInputElement>('students-move').onchange = (e) =>
    write(link.studentsMove((e.target as HTMLInputElement).checked));
  const go = (delta: number) => {
    if (!teacher || !state) return;
    const ply = state.ply + delta;
    if (ply >= 0 && ply <= state.moves.length) write(link.goto(ply));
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
    const pos = parsePosition($<HTMLInputElement>('fen').value.trim());
    if (pos.isErr) return status('That FEN is not a valid position');
    write(link.load(fenOf(pos.unwrap())));
  };
  const address = `${location.origin}/#${room}`;
  $<HTMLInputElement>('student-link').value = address;
  $('copy').onclick = async () => {
    await navigator.clipboard.writeText(address);
    $('copy').textContent = 'Copied';
  };
}

if (inRoom) openRoom(room);
else openHome();
window.addEventListener('hashchange', () => location.reload());
