import { useCallback, useEffect, useState } from 'react';

export class RequestError extends Error {
  reconnect: boolean;

  constructor(message: string, reconnect = false) {
    super(message);
    this.reconnect = reconnect;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new RequestError('The Playsplit server does not answer. Make sure that it runs, then try again.');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new RequestError(body.message ?? 'The request did not work.', body.reconnect);
  return body as T;
}

export const get = <T,>(path: string) => request<T>(path);
export const post = <T,>(path: string, body: unknown = {}, init: RequestInit = {}) =>
  request<T>(path, { ...init, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export interface Loaded<T> {
  data: T | undefined;
  error: RequestError | undefined;
  reload: () => Promise<void>;
  setData: (data: T) => void;
}

/** Loads data from the server. With `pollMs`, it loads again while `shouldPoll` is true. */
export function useLoad<T>(path: string, shouldPoll?: (data: T) => boolean, pollMs = 1500): Loaded<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<RequestError>();

  const reload = useCallback(async () => {
    try {
      setData(await get<T>(path));
      setError(undefined);
    } catch (cause) {
      setError(cause as RequestError);
    }
  }, [path]);

  useEffect(() => {
    setData(undefined);
    void reload();
  }, [reload]);

  const active = data !== undefined && Boolean(shouldPoll?.(data));
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void reload(), pollMs);
    return () => clearInterval(timer);
  }, [active, reload, pollMs]);

  return { data, error, reload, setData };
}

/** Runs one operation at a time and keeps its error for the page. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RequestError>();
  /** Returns true if the operation worked. */
  const run = useCallback(async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(undefined);
    try {
      await work();
      return true;
    } catch (cause) {
      setError(cause as RequestError);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run };
}
