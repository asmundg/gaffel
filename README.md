# Gaffel

A shared chess board for teaching. Everyone in a room sees the same board, best moves, threats and
tactics, and everyone can move the pieces.

## Run it locally

You need Node 22.18 or later, Java and the Firebase CLI.

```bash
npm install
```

```bash
npm start
```

Open http://localhost:5055 and create a room. This uses the Firebase emulators, so local rooms are gone
when they stop.

## Set up Firebase

Create a project with a web app and a Realtime Database, then run
`firebase deploy --project <id>`.

Pushes to `main` run the checks and tests, then deploy to https://gaffel-chess.web.app. GitHub signs in
with workload identity federation, so the repo holds no key.

## Use it

Create a room and send its link to the others. Draw arrows and circles with the right mouse button, or
press Draw first on a touch screen. Draw the same arrow again to remove it.

Every position has its own note and drawings. A dot in the move list marks the moves that have one.

Playing a different move starts a side line, and the game stays as it was. You can delete a side line or
make it the main line.

Paste a PGN to load a game. Only the main line of the first game is read. Loading a game or a FEN clears
the room's notes.

Claude can annotate the whole game, and answer questions about any position. To ask what would have
happened, play the other move on the board and press Ask, or type a question. This needs your own API key
from the [Claude Console](https://platform.claude.com/), which pays for it. Give the key a spending limit.
Everyone in the room can read the notes and answers without a key.

Claude draws turquoise arrows that go with its latest comment or answer on a position. Untick "Claude's
arrows" to hide them.

Turn on "Comment on big swings as we play" and Claude explains each new move that costs the player at
least 15 percentage points of winning chances. One person with a key turns it on, and it then covers moves
by everyone in the room. Every comment is paid for by that key.

Click a piece to see where it can go, also when it isn't its turn. It can only be moved in turn. With
"Attackers/defenders" on, everyone sees who attacks and guards the square you clicked.

## How it works

- Firebase Hosting serves the files and Realtime Database holds the rooms. There is no server code.
- There are no accounts. A room's ID is 128 random bits, and anyone who has the link has full control
  of the room. It comes after the `#`, so browsers leave it out of page requests.
- Every browser runs its own Stockfish, so numbers can differ slightly between screens.
- `src/tactics.ts` finds forks, pins, skewers and hanging pieces from the board alone, by looking
  along lines and playing out captures on one square.
- Red threat arrows show what the opponent could do next: captures that win material, forks and
  skewers, and Stockfish's best move if the side to move passed.
- A game is stored as text: the main line, then each side line in full, separated by commas.
- Notes are stored by position, so they show in every line that reaches it.
- Stockfish calculates and Claude explains. `src/facts.ts` turns Stockfish's lines into words, and
  `src/claude.ts` sends them to Claude Opus 5.6. Claude can ask Stockfish to check more lines before it
  answers.
- A Claude API key stays in the browser's local storage and is sent only to Anthropic, never to the room.
- `database.rules.json` limits what a room can hold, and stops rooms from being listed or deleted.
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
