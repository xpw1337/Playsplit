import { setTimeout as sleep } from 'node:timers/promises';

/** An error answer, or no answer, from an external service. */
export class ApiError extends Error {
  service: string;
  /** The HTTP status, or 0 if there was no answer. */
  status: number;
  /** The short error code of the service, for example "quotaExceeded". */
  reason: string;
  retryAfterMs: number | undefined;

  constructor(service: string, status: number, reason: string, message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'ApiError';
    this.service = service;
    this.status = status;
    this.reason = reason;
    this.retryAfterMs = retryAfterMs;
  }

  /** True if the same request can succeed a little later. */
  get temporary(): boolean {
    return (
      this.status === 0 || this.status === 409 || this.status === 429 || this.status >= 500 ||
      this.reason === 'rateLimitExceeded' || this.reason === 'userRateLimitExceeded'
    );
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  json?: unknown;
  form?: Record<string, string>;
  timeoutMs?: number;
  /** More attempts after a temporary error. Use 0 for a request that must not run twice. */
  retries?: number;
}

const LONGEST_WAIT_MS = 30_000;

/** Each service puts its error text in a different place. */
function readError(body: unknown): { reason: string; message: string } {
  const root = (body ?? {}) as Record<string, any>;
  const error = root['error'];
  if (typeof error === 'string') {
    return { reason: error, message: String(root['error_description'] ?? error) };
  }
  if (typeof error === 'number') {
    return { reason: String(error), message: String(root['message'] ?? '') };
  }
  if (error && typeof error === 'object') {
    return {
      reason: String(error.errors?.[0]?.reason ?? error.status ?? error.code ?? ''),
      message: String(error.message ?? ''),
    };
  }
  return { reason: '', message: '' };
}

function readRetryAfter(value: string | null): number | undefined {
  const seconds = Number(value);
  return value && Number.isFinite(seconds) ? seconds * 1000 : undefined;
}

async function once<T>(service: string, url: string, options: RequestOptions): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
  const init: RequestInit = {
    method: options.method ?? 'GET',
    headers,
    signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
  };
  if (options.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.json);
  } else if (options.form) {
    init.body = new URLSearchParams(options.form);
  }

  let response: Response;
  let text: string;
  try {
    response = await fetch(url, init);
    text = await response.text();
  } catch {
    throw new ApiError(service, 0, 'no_answer', `${service} did not answer.`);
  }

  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const { reason, message } = readError(body);
    // Spotify and some proxies send an error as plain text.
    const detail = message || (body === undefined ? text.slice(0, 200) : '') || `HTTP ${response.status}`;
    throw new ApiError(service, response.status, reason, detail, readRetryAfter(response.headers.get('retry-after')));
  }
  if (body === undefined) {
    throw new ApiError(service, 502, 'bad_answer', `${service} sent an answer that is not JSON.`);
  }
  return body as T;
}

export async function requestJson<T>(service: string, url: string, options: RequestOptions = {}): Promise<T> {
  const retries = options.retries ?? 3;
  for (let attempt = 0; ; attempt++) {
    try {
      return await once<T>(service, url, options);
    } catch (error) {
      if (!(error instanceof ApiError) || !error.temporary || attempt >= retries) throw error;
      const wait = error.retryAfterMs ?? 500 * 2 ** attempt;
      if (wait > LONGEST_WAIT_MS) throw error;
      await sleep(wait);
    }
  }
}

/** Runs `work` on all items, with a maximum number of them at the same time. */
export async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
