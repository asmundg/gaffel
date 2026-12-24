// Compares our tactics with Lichess puzzle themes: node scripts/puzzles.ts puzzles.json
// The file is a JSON array of rows from huggingface.co/datasets/Lichess/chess-puzzles.
import { readFileSync } from 'node:fs';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import type { NormalMove } from 'chessops/types';
import { parseUci } from 'chessops/util';
import { describe, findTactics, tacticsCreatedBy } from '../src/tactics.ts';

type Puzzle = { PuzzleId: string; FEN: string; Moves: string; Themes: string[] };
const puzzles: Puzzle[] = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const started = performance.now();
for (const kind of ['fork', 'pin', 'skewer'] as const) {
  let tagged = 0;
  let found = 0;
  let extra = 0;
  let standing = 0;
  const examples: string[] = [];
  for (const p of puzzles) {
    const pos = Chess.fromSetup(parseFen(p.FEN).unwrap()).unwrap();
    const seen: string[] = [];
    let onBoard = false;
    p.Moves.split(' ').forEach((uci, i) => {
      const move = parseUci(uci) as NormalMove;
      const created = i % 2 ? tacticsCreatedBy(pos, move) : [];
      onBoard ||= findTactics(pos.board).some((t) => t.kind === kind);
      pos.play(move);
      for (const t of created) if (t.kind === kind) seen.push(`${uci}: ${describe(pos.board, t)}`);
    });
    if (p.Themes.includes(kind)) {
      tagged++;
      if (seen.length || onBoard) standing++;
      if (seen.length) found++;
      else if (examples.length < 6) examples.push(`missed ${p.PuzzleId} ${p.FEN} ${p.Moves}`);
    } else if (seen.length && extra++ < 5)
      examples.push(`extra ${p.PuzzleId} ${p.FEN} | ${seen[0]}`);
  }
  console.log(
    `${kind}: created by a solution move ${found} of ${tagged}, created or already on the board ${standing} of ${tagged}, extra created ${extra} of ${puzzles.length - tagged}`,
  );
  if (process.argv[3] === '-v') console.log(examples.join('\n'));
}
console.log(`${((performance.now() - started) / puzzles.length).toFixed(1)} ms per puzzle`);
