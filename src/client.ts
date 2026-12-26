import Anthropic from '@anthropic-ai/sdk';
import { Chessground } from '@lichess-org/chessground';
import { start as startDrawing, type DrawShape } from '@lichess-org/chessground/draw';
import type { Key } from '@lichess-org/chessground/types';
import type { Chess } from 'chessops/chess';
import { chessgroundDests, chessgroundMove } from 'chessops/compat';
import { makeSan, makeSanVariation } from 'chessops/san';
import type { Color, Move, NormalMove, Square } from 'chessops/types';
import { makeSquare, opposite, parseSquare, parseUci, squareRank } from 'chessops/util';
import { createRoom, joinRoom, type RoomLink } from './backend.ts';
import { annotate, ask } from './claude.ts';
import { Engine, enginePool, isSwing, whiteShare } from './engine.ts';
import { gameFacts, lineFacts, type Search } from './facts.ts';
import {
  branches,
  fenOf,
  isNewMove,
  noteKey,
  parsePosition,
  readPgn,
  LAYERS,
  positionAt,
  stillHas,
  type Analysis,
  type Layer,
  type Note,
  type Pointer,
  type RoomState,
  type Score,
} from './room.ts';
import { buildShapes } from './shapes.ts';
import {
  describe,
  findTactics,
  hangingNow,
  movesOutOfTurn,
  tacticsCreatedBy,
  threats,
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
  claude: "Claude's arrows",
};

let state: RoomState | undefined;
let analysis: Analysis | undefined;
let pointer: Pointer | null = null;
/** The last square clicked in this browser. */
let clicked: Pointer | undefined;
let orientation: Color = 'white';
let engine: Engine | undefined;
let drawing = false;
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
      if (!state) return;
      const pos = positionAt(state);
      const fen = fenOf(pos);
      const again = clicked?.fen === fen && clicked.square === key;
      clicked = again ? undefined : { fen, square: key };
      showMovesOutOfTurn(pos);
      if (!state.layers.counts) return;
      write(link.point(pointedAt(fen) === parseSquare(key) ? null : { fen, square: key }));
    },
  },
  drawable: {
    onChange: (shapes) => {
      if (!state) return;
      // The board wipes its drawings on a plain click. Saved ones have to survive that.
      if (!shapes.length && !ground.state.drawable.current)
        return ground.setShapes(currentNote().drawings as DrawShape[]);
      write(
        link.draw(
          fenOf(positionAt(state)),
          shapes.map((s) => ({ orig: s.orig, dest: s.dest, brush: s.brush ?? 'green' })),
        ),
      );
    },
  },
});

const currentNote = (): Note =>
  state!.notes[noteKey(fenOf(positionAt(state!)))] ?? { text: '', drawings: [] };

async function onMove(orig: Key, dest: Key) {
  if (!state) return;
  const pos = positionAt(state);
  const fen = fenOf(pos);
  const pawn = pos.board.pawn.has(parseSquare(orig)!);
  const lastRank = [0, 7].includes(squareRank(parseSquare(dest)!));
  const promotion = pawn && lastRank ? await askPromotion() : '';
  write(link.move(orig + dest + promotion, fen).then((played) => played || render()));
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

/** Marks where a clicked piece could go if it were its turn, like the board does for the others. */
function showMovesOutOfTurn(pos: Chess) {
  const from = clicked?.fen === fenOf(pos) ? parseSquare(clicked.square) : undefined;
  const squares = from === undefined ? [] : [...movesOutOfTurn(pos, from)];
  const custom = new Map(
    squares.map((sq) => [makeSquare(sq), pos.board.has(sq) ? 'oc move-dest' : 'move-dest']),
  );
  ground.set({ highlight: { custom } });
}

/** The square someone clicked in this position, to show who attacks and guards it. */
const pointedAt = (fen: string): Square | undefined =>
  pointer?.fen === fen ? parseSquare(pointer.square) : undefined;

function drawShapes(pos: Chess) {
  ground.setAutoShapes(
    buildShapes(
      pos,
      analysis,
      state!.layers,
      pointedAt(fenOf(pos)),
      orientation,
      currentNote().arrows,
    ),
  );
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
  const { layers } = state!;
  const notes: string[] = [];
  if (layers.tactics) notes.push(...findTactics(pos.board).map((t) => describe(pos.board, t)));
  if (layers.hanging)
    for (const sq of hangingNow(pos)) {
      const piece = pos.board.get(sq)!;
      const owner = piece.color === 'white' ? 'White' : 'Black';
      notes.push(`${owner}'s ${piece.role} on ${squareName(sq)} can be won`);
    }
  if (layers.threats) {
    for (const sq of pos.ctx().checkers)
      notes.push(`Check from the ${pos.board.getRole(sq)} on ${squareName(sq)}`);
    const free = pos.clone();
    free.turn = opposite(pos.turn);
    for (const move of threats(pos, analysis?.threat))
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

/** One line's moves after `from`, with the side lines that leave it nested behind the moves they replace. */
function lineItems(line: number, from: number, left: ReturnType<typeof branches>): HTMLElement[] {
  const moves = state!.lines[line];
  const pos = positionAt({ startFen: state!.startFen, moves, ply: from });
  const items: HTMLElement[] = [];
  for (let ply = from + 1; ply <= moves.length; ply++) {
    const move = parseUci(moves[ply - 1])!;
    const first = items.length === 0 || items.at(-1)!.className === 'side-line';
    const number =
      pos.turn === 'white' ? `${pos.fullmoves}. ` : first ? `${pos.fullmoves}... ` : '';
    const san = makeSan(pos, move);
    pos.play(move);
    items.push(moveItem(number + san, line, ply, fenOf(pos)));
    left.forEach((branch, side) => {
      if (side === 0 || branch.parent !== line || branch.ply !== ply - 1) return;
      const nested = document.createElement('ul');
      nested.append(...lineItems(side, branch.ply, left));
      const li = document.createElement('li');
      li.className = 'side-line';
      li.append(nested);
      items.push(li);
    });
  }
  return items;
}

function moveItem(text: string, line: number, ply: number, fen: string): HTMLElement {
  const button = document.createElement('button');
  button.textContent = text;
  const noted = state!.notes[noteKey(fen)];
  if (noted?.text || noted?.drawings.length || noted?.comment || noted?.answers) {
    button.classList.add('noted');
    button.title = 'Has a note';
  }
  if (line === state!.line && ply === state!.ply) button.classList.add('current');
  button.onclick = () => write(link.goto(line, ply));
  const li = document.createElement('li');
  li.append(button);
  return li;
}

function renderMoves() {
  const start = moveItem('Start', 0, 0, fenOf(positionAt(state!, 0)));
  $('moves').replaceChildren(start, ...lineItems(0, 0, branches(state!.lines)));
  $('side-line').hidden = state!.line === 0;
  // Scrolls only the list, where scrollIntoView could move the whole page on a phone.
  const current = $('moves').querySelector('.current')!.getBoundingClientRect();
  const view = $('moves').getBoundingClientRect();
  if (current.bottom > view.bottom) $('moves').scrollTop += current.bottom - view.bottom;
  if (current.top < view.top) $('moves').scrollTop += current.top - view.top;
}

function render() {
  if (!state) return;
  const pos = positionAt(state);
  const fen = fenOf(pos);
  const last = state.ply ? parseUci(state.moves[state.ply - 1]) : undefined;
  ground.set({
    fen,
    orientation,
    turnColor: pos.turn,
    check: pos.isCheck(),
    lastMove: last ? (chessgroundMove(last) as Key[]) : [],
    movable: { color: 'both', dests: chessgroundDests(pos) as Map<Key, Key[]> },
  });
  if (fen !== analysedFen) {
    analysedFen = fen;
    analysis = undefined;
    engine ??= new Engine((message) => status(`Engine error: ${message}`));
    engine.analyse(pos, (latest) => {
      analysis = latest;
      renderAnalysis(pos);
    });
  }
  showMovesOutOfTurn(pos);
  const note = currentNote();
  ground.setShapes(note.drawings as DrawShape[]);
  // Setting the value moves the cursor, so leave it alone while typing.
  const field = $<HTMLTextAreaElement>('note');
  if (field.value !== note.text) field.value = note.text;
  $('clear-drawings').hidden = !note.drawings.length;
  $('story').hidden = !state.review;
  $('story-text').textContent = state.review?.story ?? '';
  $('comment').textContent = note.comment ?? '';
  $('answers').textContent = note.answers ?? '';
  renderAnalysis(pos);
  renderMaterial(pos);
  renderMoves();
  for (const layer of LAYERS) $<HTMLInputElement>(`layer-${layer}`).checked = state.layers[layer];
  $('fen-text').textContent = fen;
}

/** Updates what the engine feeds. It leaves the pieces alone, since someone may be dragging one. */
function renderAnalysis(pos: Chess) {
  drawShapes(pos);
  const score = analysis?.lines[0]?.score;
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
    state!.layers.best
      ? (analysis?.lines ?? []).map(
          (l) =>
            `${scoreText(l.score)}  ${makeSanVariation(
              pos,
              l.pv.slice(0, 6).map((u) => parseUci(u) as Move),
            )}`,
        )
      : [],
  );
  renderNotes(pos);
  $('turn').textContent = outcome
    ? 'Game over'
    : `${pos.turn === 'white' ? 'White' : 'Black'} to move`;
}

/** Everyone uses their own key. It is kept in the browser and only ever sent to Anthropic. */
const KEY = 'claude-key';

function renderKey() {
  const known = !!localStorage.getItem(KEY);
  for (const id of ['ask', 'claude-actions', 'live-label']) $(id).hidden = !known;
  for (const id of ['key-form', 'key-hint']) $(id).hidden = known;
}

type Job = (client: Anthropic, search: Search) => Promise<unknown>;

/** Runs a job with Claude and its own Stockfishes. */
async function withClaude(engines: number, job: Job) {
  let fail!: (error: Error) => void;
  const failed = new Promise<never>((_, reject) => (fail = reject));
  const pool = enginePool(engines, (message) => fail(new Error(`Engine error: ${message}`)));
  try {
    const apiKey = localStorage.getItem(KEY);
    const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
    await Promise.race([job(client, pool.search), failed]);
  } finally {
    pool.stop();
  }
}

const say = (text: string) => ($('claude-status').textContent = text);

/** Runs one job at a time from the buttons, and shows how it goes. */
async function fromButton(engines: number, job: Job) {
  const buttons = $('claude-status').parentElement!.querySelectorAll('button');
  const enable = (on: boolean) => buttons.forEach((button) => (button.disabled = !on));
  enable(false);
  try {
    await withClaude(engines, job);
    say('');
  } catch (error) {
    say((error as Error).message);
  } finally {
    enable(true);
  }
}

/** Stops before Claude's text is saved to a game that it isn't about. */
function checkStillHas(place: Pick<RoomState, 'startFen' | 'lines' | 'moves' | 'ply'>) {
  if (!stillHas(state!, place))
    throw new Error("Those moves are gone from the room, so Claude's text was dropped");
}

/** The most that `database.rules.json` lets a room store. */
const MAX_FACTS = 200000;

const annotateGame = () =>
  fromButton(4, async (client, search) => {
    const { startFen, lines } = state!;
    const [moves] = lines;
    if (!moves.length) throw new Error('There are no moves to annotate');
    let checked = 0;
    const counted: Search = async (...args) => {
      const found = await search(...args);
      say(`Stockfish has checked ${++checked} positions…`);
      return found;
    };
    say('Stockfish is checking the game…');
    const facts = await gameFacts(startFen, moves, counted);
    if (facts.length > MAX_FACTS) throw new Error('This game is too long to annotate');
    say('Claude is writing notes…');
    const { story, comments } = await annotate(client, startFen, moves, facts);
    checkStillHas({ startFen, lines, moves, ply: moves.length });
    await link.annotate(
      { facts, story },
      comments,
      Object.keys(state!.notes).filter((key) => state!.notes[key].comment),
    );
  });

/** Asks Claude about the position on the board in `room`, and the move that led there. */
async function askAbout(client: Anthropic, search: Search, room: RoomState, question: string) {
  const { startFen, moves, ply, review, notes } = room;
  const played = moves.slice(0, ply).map((uci) => parseUci(uci)!);
  const before = positionAt(room, Math.max(0, ply - 1));
  const last = played.at(-1);
  const checkLine = (fen: string, sans: string[]) => lineFacts(fen, sans, search);
  const facts = await checkLine(fenOf(before), last ? [makeSan(before, last)] : []);
  const line = last ? makeSanVariation(positionAt(room, 0), played) : 'no moves yet';
  const comment = notes[noteKey(fenOf(positionAt(room)))]?.comment;
  return ask(
    client,
    review
      ? `THE GAME\n\n${review.story}\n\n${review.facts}`
      : `There is no analysis of a whole game. The board started from ${startFen}.`,
    `ON THE BOARD\n\nMoves: ${line}\n${comment ? `Your note here: ${comment}\n` : ''}${facts}`,
    question,
    checkLine,
  );
}

const lastSan = (room: RoomState) =>
  makeSan(positionAt(room, room.ply - 1), parseUci(room.moves[room.ply - 1])!);

const askQuestion = () =>
  fromButton(2, async (client, search) => {
    const room = state!;
    const field = $<HTMLInputElement>('question');
    const typed = field.value;
    const question =
      typed.trim() ||
      (room.ply
        ? `What about ${lastSan(room)}? What does it lead to?`
        : 'What are the plans here?');
    say('Claude is answering…');
    const answer = await askAbout(client, search, room, question);
    checkStillHas(room);
    await link.answer(fenOf(positionAt(room)), {
      ...answer,
      text: `${question}\n${answer.text}`,
    });
    if (field.value === typed) field.value = '';
  });

const LIVE = 'claude-live';
const isLive = () => !!localStorage.getItem(KEY) && !!localStorage.getItem(LIVE);
let commenting: Promise<unknown> = Promise.resolve();

/**
 * Comments on the move just played if it was a big mistake. Moves wait their turn.
 * ponytail: two people with this on both pay for the same comment. Claim the move in the room if
 * that happens in practice.
 */
function watchMove(room: RoomState) {
  const pos = positionAt(room);
  const before = positionAt(room, room.ply - 1);
  const key = noteKey(fenOf(pos));
  const wanted = () => isLive() && stillHas(state!, room) && !state!.notes[key]?.comment;
  const live = (text: string) => ($('live-status').textContent = text);
  commenting = commenting.then(async () => {
    if (!wanted()) return;
    try {
      await withClaude(2, async (client, search) => {
        const [[was], [is]] = await Promise.all([search(before, 1, 1000), search(pos, 1, 1000)]);
        const swung = is
          ? isSwing(was.score, is.score, before.turn)
          : !pos.isCheckmate() && isSwing(was.score, { cp: 0 }, before.turn);
        if (!swung) return;
        const san = lastSan(room);
        live(`Claude is commenting on ${san}…`);
        const comment = await askAbout(
          client,
          search,
          room,
          `${san} was a big mistake. In 1 to 3 short sentences, say what it allows or misses and what was better.`,
        );
        if (wanted()) await link.comment(fenOf(pos), comment);
      });
      live('');
    } catch (error) {
      live(`No comment on the last mistake: ${(error as Error).message}`);
    }
  });
}

const showStatus = () => status(connected ? `${people} in the room` : 'Connecting…');

function openRoom(room: string) {
  link = joinRoom(room, {
    room: (next) => {
      if (!next) return status('This room does not exist');
      const played = state && isNewMove(state, next);
      state = next;
      showStatus();
      render();
      if (played) watchMove(next);
    },
    pointer: (next) => {
      pointer = next;
      if (state) drawShapes(positionAt(state));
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
}

function openHome() {
  $('home').hidden = false;
  $('new-room').onclick = () =>
    createRoom().then(
      (room) => (location.hash = room),
      (error: Error) => ($('home-status').textContent = `No room created: ${error.message}`),
    );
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
  const go = (delta: number) => {
    if (!state) return;
    const ply = state.ply + delta;
    if (ply >= 0 && ply <= state.moves.length) write(link.goto(state.line, ply));
  };
  $('back').onclick = () => go(-1);
  $('forward').onclick = () => go(1);
  document.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLTextAreaElement) return;
    if (e.target instanceof HTMLInputElement && e.target.type !== 'checkbox') return;
    if (e.key === 'ArrowLeft') go(-1);
    if (e.key === 'ArrowRight') go(1);
  });
  $('flip').onclick = () => {
    orientation = opposite(orientation);
    render();
  };
  $('delete-line').onclick = () => write(link.deleteLine());
  $('make-main').onclick = () => write(link.makeMain());
  $('note').oninput = () => {
    if (state) write(link.write(fenOf(positionAt(state)), $<HTMLTextAreaElement>('note').value));
  };
  $('clear-drawings').onclick = () => {
    if (state) write(link.draw(fenOf(positionAt(state)), []));
  };
  $('draw').onclick = () => {
    drawing = !drawing;
    $('draw').setAttribute('aria-pressed', String(drawing));
  };
  // The board draws on right click only, which touch screens don't have. Catching the press on the
  // way down keeps the board from also moving a piece.
  for (const press of ['touchstart', 'mousedown'] as const)
    $('board').addEventListener(press, (e) => drawing && startDrawing(ground.state, e), {
      capture: true,
      passive: false,
    });
  $<HTMLFormElement>('load').onsubmit = (e) => {
    e.preventDefault();
    const text = $<HTMLTextAreaElement>('game').value.trim();
    const pos = parsePosition(text);
    try {
      write(
        link.load(
          pos.isOk ? { startFen: fenOf(pos.value), moves: '', line: 0, ply: 0 } : readPgn(text),
        ),
      );
    } catch (error) {
      status(`Not loaded: ${(error as Error).message}`);
    }
  };
  renderKey();
  $<HTMLFormElement>('key-form').onsubmit = (e) => {
    e.preventDefault();
    localStorage.setItem(KEY, $<HTMLInputElement>('key').value.trim());
    $<HTMLInputElement>('key').value = '';
    renderKey();
  };
  $('forget-key').onclick = () => {
    localStorage.removeItem(KEY);
    renderKey();
  };
  $('annotate').onclick = annotateGame;
  const live = $<HTMLInputElement>('live');
  live.checked = !!localStorage.getItem(LIVE);
  live.onchange = () =>
    live.checked ? localStorage.setItem(LIVE, 'on') : localStorage.removeItem(LIVE);
  $<HTMLFormElement>('ask').onsubmit = (e) => {
    e.preventDefault();
    if (state) askQuestion();
  };
  const address = `${location.origin}/#${room}`;
  $<HTMLInputElement>('room-link').value = address;
  $('copy').onclick = async () => {
    await navigator.clipboard.writeText(address);
    $('copy').textContent = 'Copied';
  };
}

if (inRoom) openRoom(room);
else openHome();
window.addEventListener('hashchange', () => location.reload());
