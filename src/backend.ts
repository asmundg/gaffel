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
    people: (count: number) => void;
    connected: (now: boolean) => void;
  },
) {
  const room = ref(db, `rooms/${id}`);
  const game = ref(db, `rooms/${id}/game`);
  const people = ref(db, `people/${id}`);
  onValue(room, (snapshot) => on.room(snapshot.exists() ? readRoom(snapshot.val()) : undefined));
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
    deleteLine: () => change(deleteLine),
    makeMain: () => change(makeMain),
    load: (startFen: string) =>
      update(room, { game: { startFen, moves: '', line: 0, ply: 0 }, notes: null }),
    layer: (layer: Layer, on: boolean) => update(room, { [`layers/${layer}`]: on }),
    write: (fen: string, text: string) =>
      set(child(room, `notes/${noteKey(fen)}/text`), text || null),
    draw: (fen: string, shapes: Drawing[]) =>
      set(
        child(room, `notes/${noteKey(fen)}/drawings`),
        shapes.length ? JSON.stringify(shapes) : null,
      ),
  };
}
