import { initializeApp } from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import {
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
  newRoom,
  play,
  readRoom,
  type Analysis,
  type Drawing,
  type Game,
  type Layer,
  type RoomState,
} from './room.ts';

// On localhost everything goes to the emulators. Hosting serves the real configuration.
const local = ['localhost', '127.0.0.1'].includes(location.hostname);
const LOCAL_DATABASE = 'http://127.0.0.1:9000';
const LOCAL_NAMESPACE = 'ns=demo-gaffel-default-rtdb';
const config = local
  ? {
      projectId: 'demo-gaffel',
      apiKey: 'demo',
      databaseURL: `${LOCAL_DATABASE}?${LOCAL_NAMESPACE}`,
    }
  : await (await fetch('/__/firebase/init.json')).json();

const app = initializeApp(config);
const auth = getAuth(app);
const db = getDatabase(app);
if (local) connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });

export const onUser = (listen: (user: User | null) => void) => onAuthStateChanged(auth, listen);

export async function signIn() {
  if (!local) return void (await signInWithPopup(auth, new GoogleAuthProvider()));
  const token = JSON.stringify({ sub: 'teacher', email: 'teacher@example.test' });
  const { user } = await signInWithCredential(auth, GoogleAuthProvider.credential(token));
  // The emulator lets its owner token past the rules, which is how the local teacher is approved.
  await fetch(`${LOCAL_DATABASE}/teachers/${user.uid}.json?${LOCAL_NAMESPACE}`, {
    method: 'PUT',
    headers: { authorization: 'Bearer owner' },
    body: 'true',
  });
}

export async function createRoom(uid: string): Promise<string> {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  const id = btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_');
  await set(ref(db, `rooms/${id}`), newRoom(uid));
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

  const setGame = (value: Game) => set(game, value);
  let latest: Game | undefined;
  onValue(game, (snapshot) => (latest = snapshot.val() ?? undefined));
  return {
    /** Resolves to false when the move is illegal or someone else moved first. */
    move: async (uci: string, ply: number): Promise<boolean> => {
      const { committed } = await runTransaction(game, (current: Game | null) =>
        current ? play(current, uci, ply) : current,
      );
      return committed;
    },
    goto: (ply: number) => setGame({ ...latest!, ply }),
    load: (startFen: string) => setGame({ startFen, moves: '', ply: 0 }),
    studentsMove: (on: boolean) => update(room, { studentsMove: on }),
    layer: (layer: Layer, on: boolean) => update(room, { [`layers/${layer}`]: on }),
    draw: (fen: string, shapes: Drawing[]) =>
      update(room, { drawings: JSON.stringify({ fen, shapes }) }),
    analysis: (analysis: Analysis) => update(room, { analysis: JSON.stringify(analysis) }),
  };
}
