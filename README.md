# Gaffel

A shared chess board for teaching. The teacher moves pieces and everyone in the room sees the same
board, evaluation, best moves, threats and tactics.

## Run it locally

You need Node 22.18 or later, Java and the Firebase CLI.

```bash
npm install
```

```bash
npm start
```

Open http://localhost:5055. This uses the Firebase emulators, and signing in there makes you a
teacher without a real account. Local rooms are gone when the emulators stop.

To try a student at the same time, open the student link with `127.0.0.1` in place of `localhost`.

## Set up Firebase

1. Create a project with a web app and a Realtime Database, and turn on Google sign-in.
2. Deploy with `firebase deploy --project <id>`.
3. Sign in on the site once, find your user ID under Authentication, and set `teachers/<user ID>` to
   `true` in the database. Only listed teachers can create rooms.

## How it works

- Firebase Hosting serves the files and Realtime Database holds the rooms. There is no server code.
- The teacher's browser runs Stockfish and saves its results in the room. Students' devices do no
  engine work.
- `src/tactics.ts` finds forks, pins, skewers and hanging pieces from the board alone, by looking
  along lines and playing out captures on one square.
- Red threat arrows come from two places: Stockfish's best move if the side to move passed, and
  forks and skewers the opponent could play next.
- `database.rules.json` decides who may write what. Students can only add a move, and only while the
  teacher allows it.
- The rules can't judge chess, so each browser ignores everything after an illegal move.

## Develop

```bash
npm test
```

```bash
npm run check
```

`node scripts/puzzles.ts puzzles.json` compares the tactics with Lichess puzzle themes. The file is a
JSON array of rows from the
[Lichess puzzle dataset](https://huggingface.co/datasets/Lichess/chess-puzzles).

## Licences

The code is GPL-3.0-or-later, as required by chessground, chessops and Stockfish.

- `public/engine`: [Stockfish.js](https://github.com/nmrugg/stockfish.js) 19.0.2, lite
  single-threaded build, GPL-3.0.
- `public/pieces`: the staunty set by sadsnake1, taken from
  [lila](https://github.com/lichess-org/lila), CC BY-NC-SA 4.0. Non-commercial use only.
- `public/chessground.base.css`: from chessground, GPL-3.0-or-later.
