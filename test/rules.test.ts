import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { get, ref, remove, set, update, type Database } from 'firebase/database';
import { newRoom, play } from '../src/room.ts';

let env: RulesTestEnvironment;
let teacher: Database;
let stranger: Database;
let student: Database;
const { game } = newRoom('teacher');
const moved = play(game, 'e2e4', 0)!;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-gaffel',
    database: { rules: readFileSync('database.rules.json', 'utf8') },
  });
  teacher = env.authenticatedContext('teacher').database() as unknown as Database;
  stranger = env.authenticatedContext('stranger').database() as unknown as Database;
  student = env.unauthenticatedContext().database() as unknown as Database;
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearDatabase();
  await env.withSecurityRulesDisabled(async (admin) => {
    const db = admin.database() as unknown as Database;
    await set(ref(db), { teachers: { teacher: true }, rooms: { r: newRoom('teacher') } });
  });
});

test('only approved teachers create rooms, in their own name', async () => {
  await assertSucceeds(set(ref(teacher, 'rooms/new'), newRoom('teacher')));
  await assertFails(set(ref(teacher, 'rooms/fake'), newRoom('stranger')));
  await assertFails(set(ref(stranger, 'rooms/new2'), newRoom('stranger')));
  await assertFails(set(ref(student, 'rooms/new2'), newRoom('x')));
  await assertFails(set(ref(stranger, 'teachers/stranger'), true));
});

test('students read a room by its link but cannot list rooms', async () => {
  await assertSucceeds(get(ref(student, 'rooms/r')));
  await assertFails(get(ref(student, 'rooms')));
});

test('students move only while the teacher allows it', async () => {
  const theirs = ref(student, 'rooms/r/game');
  await assertFails(set(theirs, moved));
  await assertSucceeds(update(ref(teacher, 'rooms/r'), { studentsMove: true }));
  await assertSucceeds(set(theirs, moved));
  await assertFails(set(theirs, moved)); // No longer one move ahead.
  await assertFails(set(theirs, { ...moved, startFen: '8/8/8/8/8/8/8/8 w - - 0 1', ply: 2 }));
  await assertFails(set(theirs, { ...moved, moves: '<script>', ply: 2 }));
  await assertFails(remove(theirs));
});

test('students change nothing else, even when they may move', async () => {
  await update(ref(teacher, 'rooms/r'), { studentsMove: true });
  for (const db of [student, stranger])
    for (const change of [
      { studentsMove: false },
      { 'layers/best': false },
      { analysis: '{}' },
      { drawings: '{}' },
      { owner: 'stranger' },
    ])
      await assertFails(update(ref(db, 'rooms/r'), change));
  await assertFails(remove(ref(student, 'rooms/r')));
});

test('the teacher controls the room', async () => {
  const room = ref(teacher, 'rooms/r');
  await assertSucceeds(update(room, { 'layers/best': false, analysis: '{}', drawings: '{}' }));
  await assertSucceeds(set(ref(teacher, 'rooms/r/game'), { ...game, moves: 'e2e4', ply: 0 }));
  await assertFails(update(room, { 'layers/other': true }));
  await assertSucceeds(remove(room));
});

test('people can be counted in rooms that exist', async () => {
  await assertSucceeds(set(ref(student, 'people/r/a'), true));
  await assertFails(set(ref(student, 'people/r/b'), 'junk'));
  await assertFails(set(ref(student, 'people/nowhere/a'), true));
  await assertSucceeds(remove(ref(student, 'people/r/a')));
});
