import { z } from 'zod';
import type { Config } from '../config.ts';
import { ApiError, requestJson, runWorkers } from '../http.ts';
import type { Source } from '../../shared/types.ts';

const URL_CHAT = 'https://openrouter.ai/api/v1/chat/completions';

/** The AI answered, but the answer does not agree with the necessary format. */
export class BadAnswerError extends Error {}

interface ChatAnswer {
  error?: { code?: number; message?: string };
  choices?: {
    finish_reason?: string;
    message?: {
      content?: string | null;
      annotations?: { type?: string; url_citation?: { url?: string; title?: string } }[];
    };
  }[];
}

export class OpenRouter {
  #config: Config;

  constructor(config: Config) {
    this.#config = config;
  }

  async #chat(body: Record<string, unknown>) {
    const key = this.#config.openRouterKey;
    if (!key) throw new ApiError('OpenRouter', 401, 'no_key', 'OPENROUTER_API_KEY is missing.');
    const answer = await requestJson<ChatAnswer>('OpenRouter', URL_CHAT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      // Without a level, some models think for a long time, and a request can reach the time limit.
      json: { model: this.#config.model, reasoning: { effort: 'low' }, ...body },
      timeoutMs: 120_000,
      retries: 2,
    });
    // OpenRouter can send an error of the model provider with the HTTP status 200.
    if (answer.error) {
      throw new ApiError('OpenRouter', answer.error.code ?? 502, '', answer.error.message ?? 'The AI model failed.');
    }
    return answer.choices?.[0];
  }

  /** Asks the AI for an answer in a fixed format. Tries two times if the format is wrong. */
  async json<S extends z.ZodType>(name: string, schema: S, system: string, data: unknown): Promise<z.infer<S>> {
    for (let attempt = 0; ; attempt++) {
      const choice = await this.#chat({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: JSON.stringify(data) },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name, strict: true, schema: z.toJSONSchema(schema) },
        },
        provider: { require_parameters: true },
      });
      const result = schema.safeParse(parseJson(choice?.message?.content ?? ''));
      if (result.success) return result.data;
      if (attempt > 0) throw new BadAnswerError(`The AI answer for "${name}" has the wrong format.`);
    }
  }

  /** Asks the AI to search the web. Returns a short text and the pages that it used. */
  async search(question: string): Promise<{ text: string; sources: Source[] }> {
    const engine = this.#config.searchEngine;
    const choice = await this.#chat({
      messages: [{ role: 'user', content: question }],
      tools: [{
        type: 'openrouter:web_search',
        parameters: {
          engine,
          // The "fast" mode of Parallel costs $1 for 1,000 searches. Its default mode costs $5.
          ...(engine === 'parallel' && { mode: 'fast' }),
          max_results: 4,
          max_uses: 2,
        },
      }],
    });
    const sources = (choice?.message?.annotations ?? []).flatMap((a): Source[] => {
      const url = a.url_citation?.url;
      return url && /^https?:\/\//.test(url) ? [{ label: new URL(url).hostname.replace(/^www\./, ''), url }] : [];
    });
    return {
      text: choice?.message?.content?.trim() ?? '',
      sources: sources.filter((s, i) => sources.findIndex((o) => o.url === s.url) === i).slice(0, 3),
    };
  }
}

function parseJson(text: string): unknown {
  try {
    // Some models put the JSON in a code block.
    return JSON.parse(text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ''));
  } catch {
    return undefined;
  }
}

/**
 * Sends the items to the AI in groups. If the AI gives a bad answer for a group,
 * the group becomes smaller, so one difficult song does not stop the others.
 * Returns the items that failed also when they were alone.
 */
export async function inBatches<T>(items: T[], size: number, work: (batch: T[]) => Promise<void>): Promise<T[]> {
  const failed: T[] = [];
  const queue: T[][] = [];
  for (let i = 0; i < items.length; i += size) queue.push(items.slice(i, i + size));
  const run = async (batch: T[]) => {
    try {
      await work(batch);
    } catch (error) {
      if (!(error instanceof BadAnswerError)) throw error;
      if (batch.length === 1) {
        failed.push(batch[0]!);
      } else {
        const middle = Math.ceil(batch.length / 2);
        queue.unshift(batch.slice(0, middle), batch.slice(middle));
      }
    }
  };
  await runWorkers(3, () => {
    const batch = queue.shift();
    return batch && run(batch);
  });
  return failed;
}
