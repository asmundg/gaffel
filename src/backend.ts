import { initializeApp } from 'firebase/app';
import {
  child,
  getDatabase,
  onDisconnect,
  onValue,
  push,
  ref,
  runTransaction,
  set,
  update,
} from 'firebase/database';
import {
  deleteLine,
  goto,
  makeMain,
  newRoom,
  noteKey,
  play,
  readRoom,
  type Drawing,
  type Game,
  type Layer,
  type Pointer,
  type Review,
  type Written,
  type RoomState,
} from './room.ts';

// On localhost everything goes to the emulator. Hosting serves the real configuration.
const local = ['localhost', '127.0.0.1'].includes(location.hostname);
const config = local
  ? { databaseURL: 'http://127.0.0.1:9000?ns=demo-gaffel-default-rtdb' }
  : await (await fetch('/__/firebase/init.json')).json();
const db = getDatabase(initializeApp(config));

/** Creates a room. Its ID is 128 random bits, because knowing it is what gives access. */
export async function createRoom(): Promise<string> {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const id = btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
  await set(ref(db, `rooms/${id}`), newRoom());
  return id;
}

export type RoomLink = ReturnType<typeof joinRoom>;

export function joinRoom(
  id: string,
  on: {
    room: (state: RoomState | undefined) => void;
    pointer: (pointer: Pointer | null) => void;
    people: (count: number) => void;
    connected: (now: boolean) => void;
  },
) {
  const room = ref(db, `rooms/${id}`);
  const game = ref(db, `rooms/${id}/game`);
  // Kept outside the room, because a change there redraws the board and would interrupt a drag.
  const pointer = ref(db, `pointers/${id}`);
  const people = ref(db, `people/${id}`);
  onValue(room, (snapshot) => on.room(snapshot.exists() ? readRoom(snapshot.val()) : undefined));
  onValue(pointer, (snapshot) => on.pointer(snapshot.val()));
  onValue(people, (snapshot) => on.people(snapshot.size));
  onValue(ref(db, '.info/connected'), async (snapshot) => {
    on.connected(snapshot.val());
    if (!snapshot.val()) return;
    const me = push(people);
    await onDisconnect(me).remove();
    await set(me, true);
  });

  /** Resolves to false when the change no longer fits, such as when someone else moved first. */
  const change = async (next: (current: Game) => Game | undefined): Promise<boolean> => {
    const { committed } = await runTransaction(game, (current: Game | null) =>
      current ? next(current) : current,
    );
    return committed;
  };
  // Holds the game locally, so that transactions start from it and not from an empty guess.
  onValue(game, () => {});
  return {
    move: (uci: string, fen: string) => change((current) => play(current, uci, fen)),
    goto: (line: number, ply: number) => change((current) => goto(current, line, ply)),
    point: (at: Pointer | null) => set(pointer, at),
    deleteLine: () => change(deleteLine),
    makeMain: () => change(makeMain),
    load: (next: Game) => update(room, { game: next, notes: null, review: null }),
    layer: (layer: Layer, on: boolean) => update(room, { [`layers/${layer}`]: on }),
    write: (fen: string, text: string) =>
      set(child(room, `notes/${noteKey(fen)}/text`), text || null),
    /** Replaces an earlier annotation. `old` holds the keys of the notes that have a comment. */
    annotate: (review: Review, comments: Record<string, Written>, old: string[]) =>
      update(room, {
        review,
        ...Object.fromEntries(
          old.flatMap((key) => [
            [`notes/${key}/comment`, null],
            [`notes/${key}/arrows`, null],
          ]),
        ),
        ...Object.fromEntries(
          Object.entries(comments).flatMap(([fen, { text, arrows }]) => [
            [`notes/${noteKey(fen)}/comment`, text],
            [`notes/${noteKey(fen)}/arrows`, arrows],
          ]),
        ),
      }),
    comment: (fen: string, { text, arrows }: Written) =>
      update(child(room, `notes/${noteKey(fen)}`), { comment: text, arrows }),
    answer: (fen: string, { text, arrows }: Written) =>
      runTransaction(child(room, `notes/${noteKey(fen)}`), (note: { answers?: string } | null) => ({
        ...note,
        answers: note?.answers ? `${note.answers}\n\n${text}` : text,
        arrows,
      })),
    draw: (fen: string, shapes: Drawing[]) =>
      set(
        child(room, `notes/${noteKey(fen)}/drawings`),
        shapes.length ? JSON.stringify(shapes) : null,
      ),
  };
}
