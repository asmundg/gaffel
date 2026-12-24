# Chessroom

A shared chess board for teaching. The teacher moves pieces and everyone in the room sees the same
board, evaluation, best moves, threats and tactics.

## Run it

```bash
npm install
npm start
```

Open http://127.0.0.1:8080. That creates a room, and the page you land on is the teacher's. Keep its
address private, since it holds the teacher key. Send students the link under "Class".

Set `PORT` and `HOST` to change where it listens. Rooms live in memory and end when the server stops.

## How it works

- The teacher's browser runs Stockfish and sends its results to the room. Students' devices do no
  engine work.
- `src/tactics.ts` finds forks, pins, skewers and hanging pieces from the board alone, by looking
  along lines and playing out captures on one square.
- Red threat arrows come from two places: Stockfish's best move if the side to move passed, and
  forks and skewers the opponent could play next.
- The server checks every move and who may make it.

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
