import { attacks, ray } from 'chessops/attacks';
import type { Board } from 'chessops/board';
import type { Position } from 'chessops/chess';
import { SquareSet } from 'chessops/squareSet';
import type { Color, NormalMove, Role, Square } from 'chessops/types';
import { makeSquare, makeUci, opposite, parseUci, squareFile, squareRank } from 'chessops/util';

export const VALUE: Record<Role, number> = {
  pawn: 1,
  knight: 3,
  bishop: 3,
  rook: 5,
  queen: 9,
  king: 100,
};

export type Tactic = { kind: 'fork' | 'pin' | 'skewer'; by: Square; targets: Square[] };

/** Is `from` pinned to its own king by a piece still in `occupied`, so that it can't go to `to`? */
function pinnedAwayFrom(board: Board, from: Square, to: Square, occupied: SquareSet): boolean {
  const { color } = board.get(from)!;
  const king = board.kingOf(color);
  if (king === undefined || king === from || ray(king, from).has(to)) return false;
  for (const s of board[opposite(color)].intersect(board.sliders()).intersect(occupied)) {
    const slider = board.get(s)!;
    if (
      !attacks(slider, s, occupied).has(king) &&
      attacks(slider, s, occupied.without(from)).has(king)
    )
      return true;
  }
  return false;
}

/** Pieces of `color` that could really capture on, or recapture on, `square`. */
export function attackersOf(
  board: Board,
  square: Square,
  color: Color,
  occupied: SquareSet = board.occupied,
): SquareSet {
  let found = SquareSet.empty();
  for (const from of board[color].intersect(occupied)) {
    if (from === square || !attacks(board.get(from)!, from, occupied).has(square)) continue;
    if (!pinnedAwayFrom(board, from, square, occupied)) found = found.with(from);
  }
  return found;
}

/**
 * Material `by` wins by capturing on `square` when both sides recapture with their cheapest piece
 * and may stop at any time. `first` forces which piece makes the first capture.
 * ponytail: looks at one square only and ignores promotion. Deeper truth comes from the engine.
 */
export function exchange(board: Board, square: Square, by: Color, first?: Square): number {
  const target = board.get(square);
  if (!target || target.color === by) return 0;
  const capture = (side: Color, prize: number, occupied: SquareSet, forced?: Square): number => {
    const available = [...attackersOf(board, square, side, occupied)].sort(
      (a, b) => VALUE[board.getRole(a)!] - VALUE[board.getRole(b)!],
    );
    const from = forced === undefined ? available[0] : available.find((s) => s === forced);
    if (from === undefined) return 0;
    const role = board.getRole(from)!;
    const rest = occupied.without(from);
    if (role === 'king' && attackersOf(board, square, opposite(side), rest).nonEmpty()) return 0;
    return Math.max(0, prize - capture(opposite(side), VALUE[role], rest));
  };
  return capture(by, VALUE[target.role], board.occupied, first);
}

/** Pieces that the other side wins material by capturing. */
export function hangingPieces(board: Board): Square[] {
  return [...board]
    .filter(([sq, p]) => p.role !== 'king' && exchange(board, sq, opposite(p.color)) > 0)
    .map(([sq]) => sq);
}

/** Hanging pieces, leaving out those the side to move can't take because it has to answer a check. */
export function hangingNow(pos: Position): Square[] {
  const { board, turn } = pos;
  return hangingPieces(board).filter(
    (sq) =>
      board.getColor(sq) === turn ||
      [...attackersOf(board, sq, turn)].some(
        (from) => exchange(board, sq, turn, from) > 0 && pos.dests(from).has(sq),
      ),
  );
}

function lineTactic(board: Board, by: Square, front: Square): Tactic | undefined {
  const piece = board.get(by)!;
  const enemy = opposite(piece.color);
  const before = attacks(piece, by, board.occupied);
  const back = attacks(piece, by, board.occupied.without(front))
    .diff(before)
    .intersect(board[enemy])
    .first();
  if (back === undefined) return;
  const frontRole = board.getRole(front)!;
  const backRole = board.getRole(back)!;
  const targets = [front, back];

  if (backRole === 'king') {
    // A pawn pinned along its own file can still advance.
    if (frontRole === 'pawn' && squareFile(by) === squareFile(front)) return;
    return { kind: 'pin', by, targets };
  }
  if (frontRole === 'pawn' || exchange(board, by, enemy) > 0) return;
  const opened = board.clone();
  opened.take(front);
  if (exchange(opened, back, piece.color, by) === 0) return;

  if (VALUE[backRole] > VALUE[frontRole]) {
    // A piece that can capture its attacker is offering a trade.
    if (attackersOf(board, by, enemy).has(front)) return;
    return { kind: 'pin', by, targets };
  }
  if (backRole === 'pawn') return;
  if (frontRole === 'king' || exchange(board, front, piece.color, by) > 0)
    return { kind: 'skewer', by, targets };
}

function fork(board: Board, by: Square): Tactic | undefined {
  const piece = board.get(by)!;
  const enemy = opposite(piece.color);
  const targets = [...attacks(piece, by, board.occupied).intersect(board[enemy])].filter((sq) => {
    const role = board.getRole(sq)!;
    return role === 'king' || (role !== 'pawn' && exchange(board, sq, piece.color, by) > 0);
  });
  if (targets.length > 1 && exchange(board, by, enemy) === 0) return { kind: 'fork', by, targets };
}

/** Forks, pins and skewers standing on the board, for both sides. */
export function findTactics(board: Board): Tactic[] {
  const found: (Tactic | undefined)[] = [];
  for (const [by, piece] of board) {
    found.push(fork(board, by));
    if (!board.sliders().has(by)) continue;
    const enemies = board[opposite(piece.color)];
    for (const front of attacks(piece, by, board.occupied).intersect(enemies))
      found.push(lineTactic(board, by, front));
  }
  return found.filter((t) => t !== undefined);
}

/** Tactics the mover has after `move` that it did not have before. */
export function tacticsCreatedBy(pos: Position, move: NormalMove): Tactic[] {
  const id = (t: Tactic, by: Square) => `${t.kind} ${by} ${t.targets}`;
  const had = new Set(findTactics(pos.board).map((t) => id(t, t.by)));
  const after = pos.clone();
  after.play(move);
  return findTactics(after.board).filter(
    (t) =>
      after.board.getColor(t.by) === pos.turn &&
      !had.has(id(t, t.by === move.to ? move.from : t.by)),
  );
}

/** Forks and skewers the side that just moved would have next, best first, if left alone. */
export function threatenedTactics(pos: Position): { move: NormalMove; tactic: Tactic }[] {
  if (pos.isCheck()) return [];
  const free = pos.clone();
  free.turn = opposite(pos.turn);
  free.epSquare = undefined;
  const found: { move: NormalMove; tactic: Tactic; prize: number }[] = [];
  for (const [from, dests] of free.allDests())
    for (const to of dests) {
      const move = { from, to };
      for (const tactic of tacticsCreatedBy(free, move)) {
        if (tactic.kind === 'pin' || tactic.by !== to) continue;
        // The victim saves one target, so the threat is worth the next most valuable.
        const values = tactic.targets.map((sq) => VALUE[pos.board.getRole(sq)!]);
        found.push({ move, tactic, prize: values.sort((a, b) => b - a)[1] });
      }
    }
  return found.sort((a, b) => b.prize - a.prize).slice(0, 2);
}

/** The best capture of each piece the side that just moved would win material by taking next. */
function threatenedCaptures(pos: Position): NormalMove[] {
  const { board, turn } = pos;
  const by = opposite(turn);
  return hangingPieces(board)
    .filter((to) => board.getColor(to) === turn)
    .map((to) => {
      const gain = (from: Square) => exchange(board, to, by, from);
      const value = (from: Square) => VALUE[board.getRole(from)!];
      const [from] = [...attackersOf(board, to, by)].sort(
        (a, b) => gain(b) - gain(a) || value(a) - value(b),
      );
      const promotes = board.getRole(from) === 'pawn' && [0, 7].includes(squareRank(to));
      return promotes ? { from, to, promotion: 'queen' } : { from, to };
    });
}

/** Everything the side that just moved threatens, including the engine's idea if it has one. */
export function threats(pos: Position, engine?: string): NormalMove[] {
  const moves = [...threatenedTactics(pos).map((t) => t.move), ...threatenedCaptures(pos)];
  if (engine) moves.push(parseUci(engine) as NormalMove);
  return [...new Map(moves.map((move) => [makeUci(move), move])).values()];
}

export function describe(board: Board, t: Tactic): string {
  const name = (sq: Square) => `${board.getRole(sq)} ${makeSquare(sq)}`;
  const [first, ...rest] = t.targets.map(name);
  const by = name(t.by);
  const text = {
    fork: () => `${by} forks ${[first, ...rest].join(' and ')}`,
    pin: () => `${by} pins ${first} to ${rest[0]}`,
    skewer: () => `${by} skewers ${first}, with ${rest[0]} behind`,
  }[t.kind]();
  return text[0].toUpperCase() + text.slice(1);
}

/** Where the piece on `from` could go if it were its side's turn. Nothing when it already is. */
export function movesOutOfTurn(pos: Position, from: Square): SquareSet {
  const color = pos.board.getColor(from);
  if (!color || color === pos.turn) return SquareSet.empty();
  const free = pos.clone();
  free.turn = color;
  free.epSquare = undefined;
  // A side that is in check would otherwise seem to have its king taken.
  return free.dests(from).diff(pos.board.pieces(pos.turn, 'king'));
}
