import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { get, ref, remove, set, update, type Database } from 'firebase/database';
import { newRoom, noteKey, play } from '../src/room.ts';

const ROOM = 'rooms/abcdefghijklmnopqrstuv';
const PEOPLE = 'people/abcdefghijklmnopqrstuv';
let env: RulesTestEnvironment;
let db: Database;
const { game } = newRoom();

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-gaffel',
    database: { rules: readFileSync('database.rules.json', 'utf8') },
  });
  db = env.unauthenticatedContext().database() as unknown as Database;
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearDatabase();
  await set(ref(db, ROOM), newRoom());
});

test('a room opens by its ID, and rooms cannot be listed', async () => {
  await assertSucceeds(get(ref(db, ROOM)));
  await assertFails(get(ref(db, 'rooms')));
  await assertFails(get(ref(db, 'people')));
  await assertFails(get(ref(db)));
});

test('room IDs have to be long enough to be secret', async () => {
  await assertFails(set(ref(db, 'rooms/short'), newRoom()));
});

test('anyone with the ID can move, draw and choose what is shown', async () => {
  await assertSucceeds(set(ref(db, `${ROOM}/game`), play(game, 'e2e4', game.startFen)!));
  await assertSucceeds(update(ref(db, ROOM), { 'layers/best': false }));
  await assertSucceeds(update(ref(db, `${ROOM}/game`), { line: 0, ply: 0 }));
  await assertSucceeds(set(ref(db, `${ROOM}/game/moves`), 'e2e4 e7e5,d2d4'));
});

test('anyone with the ID can write and remove notes', async () => {
  const note = `${ROOM}/notes/${noteKey(game.startFen)}`;
  await assertSucceeds(set(ref(db, `${note}/text`), 'Look at f7'));
  await assertSucceeds(set(ref(db, `${note}/drawings`), '[]'));
  await assertSucceeds(remove(ref(db, `${note}/text`)));
  await assertSucceeds(remove(ref(db, note)));
  await assertFails(set(ref(db, `${note}/text`), 'x'.repeat(2001)));
  await assertFails(set(ref(db, `${note}/drawings`), 'x'.repeat(8001)));
  await assertFails(set(ref(db, `${note}/other`), 'x'));
  await assertFails(set(ref(db, `${ROOM}/notes/junk/text`), 'x'));
});

test('anyone with the ID can store what Claude wrote', async () => {
  const note = `${ROOM}/notes/${noteKey(game.startFen)}`;
  await assertSucceeds(
    update(ref(db, ROOM), {
      review: { facts: 'Moves: 1. e4', story: 'White won' },
      [`notes/${noteKey(game.startFen)}/comment`]: 'Takes the centre',
    }),
  );
  await assertSucceeds(set(ref(db, `${note}/answers`), 'Why?\nSpace.'));
  await assertSucceeds(set(ref(db, `${note}/arrows`), 'e2e4 d7d5'));
  await assertSucceeds(update(ref(db, ROOM), { 'layers/claude': false }));
  await assertFails(set(ref(db, `${note}/arrows`), '<svg>'));
  await assertFails(set(ref(db, `${note}/arrows`), 'e2e4 '.repeat(50)));
  await assertSucceeds(update(ref(db, ROOM), { review: null }));
  await assertFails(set(ref(db, `${ROOM}/review`), { facts: 'x' }));
  await assertFails(set(ref(db, `${ROOM}/review`), { facts: 'x', story: 'x', key: 'x' }));
  await assertFails(set(ref(db, `${ROOM}/review`), { facts: 'x'.repeat(200001), story: 'x' }));
  await assertFails(set(ref(db, `${note}/comment`), 'x'.repeat(4001)));
  await assertFails(set(ref(db, `${note}/answers`), 'x'.repeat(20001)));
});

test('rooms hold nothing but a game, layers, notes and a review', async () => {
  await assertFails(update(ref(db, ROOM), { other: 'x' }));
  await assertFails(update(ref(db, ROOM), { 'layers/other': true }));
  await assertFails(set(ref(db, `${ROOM}/game`), { ...game, moves: '<script>' }));
  await assertFails(set(ref(db, `${ROOM}/game`), { ...game, ply: -1 }));
  await assertFails(set(ref(db, `${ROOM}/game`), { ...game, line: -1 }));
  await assertFails(set(ref(db, 'elsewhere'), 'x'));
  await assertFails(remove(ref(db, ROOM)));
  await assertFails(remove(ref(db, `${ROOM}/game`)));
});

test('people can point at a square in rooms that exist', async () => {
  const pointer = 'pointers/abcdefghijklmnopqrstuv';
  const e4 = { fen: game.startFen, square: 'e4' };
  await assertSucceeds(set(ref(db, pointer), e4));
  await assertSucceeds(get(ref(db, pointer)));
  await assertSucceeds(remove(ref(db, pointer)));
  await assertFails(set(ref(db, pointer), { ...e4, square: 'e9' }));
  await assertFails(set(ref(db, pointer), { ...e4, fen: 'x'.repeat(121) }));
  await assertFails(set(ref(db, pointer), { ...e4, other: 'x' }));
  await assertFails(set(ref(db, 'pointers/bbbbbbbbbbbbbbbbbbbbbb'), e4));
  await assertFails(get(ref(db, 'pointers')));
});

test('people can be counted in rooms that exist', async () => {
  await assertSucceeds(set(ref(db, `${PEOPLE}/a`), true));
  await assertFails(set(ref(db, `${PEOPLE}/b`), 'junk'));
  await assertFails(set(ref(db, 'people/nowhere/a'), true));
  await assertSucceeds(remove(ref(db, `${PEOPLE}/a`)));
});
