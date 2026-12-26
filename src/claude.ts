import type Anthropic from '@anthropic-ai/sdk';
import { labelMoves } from './facts.ts';
import { fenOf, type Written } from './room.ts';

const SETTINGS = {
  model: 'claude-opus-5-6',
  /** Thinking counts too. The SDK wants streaming above 21333. */
  max_tokens: 21000,
} as const;
const EFFORT = 'medium';

const ENGINE_RULES = `The analysis comes from a chess engine. Treat it as true, and do not claim any move, threat or capture that contradicts it or that it does not support. Do not quote evaluation numbers or mention the engine.`;

const ARROW_RULES = `With each text, give up to 3 arrows that show its main idea on the board, as from-square and to-square, such as d8h4. They are drawn on the position after the move, so show what happens next: the threat, the reply that punishes a mistake, or the plan. Start with a piece that stands on the board there. A second arrow may continue with the same piece. Give no arrows when there is nothing to show.`;

const ANNOTATE = `You annotate a chess game for club players who are learning. A teacher and students read your notes beside the board while they click through the game.

First write the story of the game in 3 to 5 sentences: what decided it, and how the mistakes connect to each other. Then choose the 10 to 15 moments that matter most, or fewer in a short game, and write a note on each. Leave the other moves out.

In a note, explain why the move is good or bad by looking ahead: what it allows or prepares, what the opponent does about it, and where that leads. Name the idea, such as a fork or a weak king, so the reader could spot it again. If the move is a mistake, say what to play instead and why. When an earlier move caused the problem or a later one punishes it, say so. If a natural reply fails, say why when students would wonder about it. Each note is 1 to 4 short sentences of plain text.

${ARROW_RULES}

${ENGINE_RULES}`;

const ANSWER = `You answer questions about a chess game for club players who are learning. A teacher and students read your answer beside the board.

Answer in 2 to 5 short sentences of plain text. Look ahead: say what the opponent does and where it leads. Connect the answer to what happened in the game when that helps. If the idea in the question is good, say so.

You get analysis of the position on the board. When the question is about other moves, check them with check_line before you answer, because calculating them yourself goes wrong.

${ARROW_RULES} Here that position is the one on the board now.

${ENGINE_RULES}`;

const CHECK_LINE: Anthropic.Tool = {
  name: 'check_line',
  description:
    'Plays moves from a position and returns the engine analysis of where they lead: best play afterwards, and what was stronger than the last move. Use it for every move or line you want to discuss that is not already analysed.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      fen: { type: 'string', description: 'The position to start from, copied from the analysis.' },
      moves: {
        type: 'array',
        items: { type: 'string' },
        description: 'Moves for both sides in turn, in standard notation, such as ["Kxg7", "f6+"].',
      },
    },
    required: ['fen', 'moves'],
    additionalProperties: false,
  },
};

const WRITTEN = {
  text: { type: 'string' },
  arrows: { type: 'array', items: { type: 'string', pattern: '^[a-h][1-8][a-h][1-8]$' } },
};

type Reply = { text: string; arrows: string[] };
const written = ({ text, arrows }: Reply): Written => ({
  text,
  arrows: arrows.slice(0, 3).join(' '),
});

const textOf = (message: Anthropic.Message) =>
  message.content.map((block) => (block.type === 'text' ? block.text : '')).join('');

function finished(message: Anthropic.Message): string {
  if (message.stop_reason !== 'end_turn')
    throw new Error(`Claude stopped before it was done (${message.stop_reason})`);
  return textOf(message);
}

export type Annotation = { story: string; comments: Record<string, Written> };

/** Writes the story of a game, and comments by the position they belong to. */
export async function annotate(
  client: Anthropic,
  startFen: string,
  moves: string[],
  facts: string,
): Promise<Annotation> {
  const positions = Object.fromEntries(
    labelMoves(startFen, moves).map(({ move, after }) => [move, fenOf(after)]),
  );
  const message = await client.messages.create({
    ...SETTINGS,
    system: ANNOTATE,
    messages: [{ role: 'user', content: facts }],
    output_config: {
      effort: EFFORT,
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: {
            story: { type: 'string' },
            notes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  move: { type: 'string', enum: Object.keys(positions) },
                  ...WRITTEN,
                },
                required: ['move', 'text', 'arrows'],
                additionalProperties: false,
              },
            },
          },
          required: ['story', 'notes'],
          additionalProperties: false,
        },
      },
    },
  });
  const { story, notes } = JSON.parse(finished(message)) as {
    story: string;
    notes: (Reply & { move: string })[];
  };
  return {
    story,
    comments: Object.fromEntries(notes.map((note) => [positions[note.move], written(note)])),
  };
}

/** Rounds of checking lines before Claude has to have answered. */
const ROUNDS = 6;

/** Answers a question. `game` stays the same between questions, so that it is read from the cache. */
export async function ask(
  client: Anthropic,
  game: string,
  board: string,
  question: string,
  checkLine: (fen: string, moves: string[]) => Promise<string>,
): Promise<Written> {
  const messages: Anthropic.MessageParam[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: game, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: `${board}\n\nQUESTION: ${question}` },
      ],
    },
  ];
  for (let round = 0; round < ROUNDS; round++) {
    const message = await client.messages.create({
      ...SETTINGS,
      system: ANSWER,
      messages,
      tools: [CHECK_LINE],
      output_config: {
        effort: EFFORT,
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            properties: WRITTEN,
            required: ['text', 'arrows'],
            additionalProperties: false,
          },
        },
      },
    });
    if (message.stop_reason !== 'tool_use') return written(JSON.parse(finished(message)));
    const uses = message.content.filter((block) => block.type === 'tool_use');
    const results = uses.map(async (use): Promise<Anthropic.ToolResultBlockParam> => {
      const { fen, moves } = use.input as { fen: string; moves: string[] };
      const result = { type: 'tool_result', tool_use_id: use.id } as const;
      return checkLine(fen, moves).then(
        (content) => ({ ...result, content }),
        (error: Error) => ({ ...result, content: error.message, is_error: true }),
      );
    });
    messages.push(
      { role: 'assistant', content: message.content },
      { role: 'user', content: await Promise.all(results) },
    );
  }
  throw new Error('Claude kept checking lines and never answered');
}
