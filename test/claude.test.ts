import assert from 'node:assert/strict';
import { test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { makeUci } from 'chessops/util';
import { annotate, ask } from '../src/claude.ts';
import { gameFacts, lineFacts, type Search } from '../src/facts.ts';
import { fenOf, newRoom, parsePosition, type Score } from '../src/room.ts';

const START = newRoom().game.startFen;

/** Stands in for Stockfish: known positions get the given answer, the rest any legal move. */
const engine =
  (known: Record<string, { score: Score; pv: string[] }> = {}): Search =>
  async (pos) => {
    if (pos.isEnd()) return [];
    const answer = known[fenOf(pos)];
    if (answer) return [{ depth: 20, ...answer }];
    const [[from, to]] = [...pos.allDests()].filter(([, dests]) => dests.nonEmpty());
    const uci = makeUci({ from, to: to.first()! });
    return [{ depth: 20, score: { cp: 10 }, pv: [uci] }];
  };

test('a mistake is explained with the refutation and the better move', async () => {
  const fen = '4k2r/1pb3pp/p4p2/2P1p2b/1PBn4/P3N1P1/3B1P1P/5RK1 w k - 3 23';
  const after = '4k2r/1pb3pp/p4p2/2PNp2b/1PBn4/P5P1/3B1P1P/5RK1 b k - 4 23';
  const facts = await gameFacts(
    fen,
    ['e3d5'],
    engine({
      [fen]: { score: { cp: 0 }, pv: ['d2c1'] },
      [after]: { score: { cp: -550 }, pv: ['d4f3', 'g1g2', 'f3d2'] },
    }),
  );
  assert.match(facts, /## 23\. Nd5\n/);
  assert.match(facts, /After it: Black is winning \(5\.5 pawns\)/);
  assert.match(facts, /23\.\.\. Nf3\+: knight d4 to f3; check; knight f3 forks/);
  assert.match(
    facts,
    /24\.\.\. Nxd2: knight f3 to d2; captures the bishop.*Now Black is ahead by 3/,
  );
  assert.match(facts, /Better was 23\. Bc1/);
});

test('a capture that the engine passes over is explained too', async () => {
  const fen = '8/4rkb1/R5R1/5P1p/P6P/6P1/1r2p3/4K3 w - - 0 45';
  const after = '8/4rkR1/R7/5P1p/P6P/6P1/1r2p3/4K3 b - - 0 45';
  const taken = '8/4r1k1/R7/5P1p/P6P/6P1/1r2p3/4K3 w - - 0 46';
  const facts = await gameFacts(
    fen,
    ['g6g7'],
    engine({
      [fen]: { score: { cp: 460 }, pv: ['g6g7'] },
      [after]: { score: { cp: 550 }, pv: ['f7f8'] },
      [taken]: { score: { cp: 492 }, pv: ['f5f6'] },
    }),
  );
  assert.match(facts, /captures the bishop; check/);
  assert.match(facts, /If 45\.\.\. Kxg7 instead of the best reply: White is winning/);
  assert.match(facts, /46\. f6\+: pawn f5 to f6; check; pawn f6 forks/);
});

test('a line is checked from any position, and illegal moves are refused', async () => {
  const facts = await lineFacts(START, ['e4', 'e5'], engine());
  assert.match(facts, /After 1\. e4 e5: about equal/);
  await assert.rejects(lineFacts(START, ['e5'], engine()), /e5 is not legal/);
  await assert.rejects(lineFacts('junk', ['e4'], engine()), /not a valid position/);
  const castle = '4k3/8/8/8/8/8/8/4K2R w K - 0 1';
  const best = engine({ [castle]: { score: { cp: 500 }, pv: ['e1g1'] } });
  assert.doesNotMatch(await lineFacts(castle, ['O-O'], best), /the strongest was/);
  assert.match(await lineFacts(START, ['f3', 'e5', 'g4', 'Qh4#'], engine()), /checkmate/);
});

/** A client whose API gives these replies in turn, and the request bodies it was sent. */
function api(...replies: { stop_reason: string; content: object[] }[]) {
  const sent: any[] = [];
  const fetch = async (_: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init!.body)));
    return Response.json({ type: 'message', role: 'assistant', usage: {}, ...replies.shift() });
  };
  return { sent, client: new Anthropic({ apiKey: 'test', fetch }) };
}
const text = (text: string) => ({ type: 'text', text });

test('notes on the game are stored by the position after the move', async () => {
  const reply = {
    story: 'Short',
    notes: [{ move: '1... e5', text: 'Fights for the centre', arrows: ['g1f3', 'f3e5'] }],
  };
  const { client, sent } = api({ stop_reason: 'end_turn', content: [text(JSON.stringify(reply))] });
  const written = await annotate(client, START, ['e2e4', 'e7e5'], 'FACTS');
  const pos = parsePosition(
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
  ).unwrap();
  assert.deepEqual(written, {
    story: 'Short',
    comments: { [fenOf(pos)]: { text: 'Fights for the centre', arrows: 'g1f3 f3e5' } },
  });
  assert.deepEqual(sent[0].output_config.format.schema.properties.notes.items.properties.move, {
    type: 'string',
    enum: ['1. e4', '1... e5'],
  });
});

test('a reply that was cut off is an error', async () => {
  const { client } = api({ stop_reason: 'max_tokens', content: [text('{"story": "Sh')] });
  await assert.rejects(annotate(client, START, ['e2e4'], 'FACTS'), /max_tokens/);
});

test('Claude can check lines before it answers', async () => {
  const use = (id: string, input: object) => ({ type: 'tool_use', id, name: 'check_line', input });
  const { client, sent } = api(
    {
      stop_reason: 'tool_use',
      content: [use('a', { fen: START, moves: ['e4'] }), use('b', { fen: START, moves: ['e5'] })],
    },
    {
      stop_reason: 'end_turn',
      content: [text(JSON.stringify({ text: 'Because.', arrows: ['e2e4'] }))],
    },
  );
  const checked = (fen: string, moves: string[]) => lineFacts(fen, moves, engine());
  assert.deepEqual(await ask(client, 'GAME', 'BOARD', 'Why?', checked), {
    text: 'Because.',
    arrows: 'e2e4',
  });
  const [, assistant, results] = sent[1].messages;
  assert.equal(assistant.content.length, 2);
  assert.match(results.content[0].content, /After 1\. e4/);
  assert.equal(results.content[0].is_error, undefined);
  assert.equal(results.content[1].is_error, true);
  assert.match(results.content[1].content, /e5 is not legal/);
});
