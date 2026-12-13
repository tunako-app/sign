import { Logger } from '@nestjs/common';

/** What went wrong talking to another app or to the sealer. `status` is theirs (0: nobody answered). */
export class UpstreamError extends Error {
  constructor(
    readonly app: string,
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
  }
}

const log = new Logger('Upstream');

export interface CallOptions {
  headers?: Record<string, string>;
  json?: unknown;
  form?: FormData;
  timeoutMs?: number;
}

/** One HTTP call to a peer; anything but 2xx is an {@link UpstreamError} that keeps the answer's body. */
export async function call(app: string, base: string, method: string, path: string, o: CallOptions = {}) {
  let res: Response;
  try {
    res = await fetch(`${base.replace(/\/$/, '')}${path}`, {
      method,
      headers: { ...(o.json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...o.headers },
      body: o.form ?? (o.json === undefined ? undefined : JSON.stringify(o.json)),
      signal: AbortSignal.timeout(o.timeoutMs ?? 30_000),
    });
  } catch (err) {
    log.warn(`${app} is not reachable: ${(err as Error).message}`);
    throw new UpstreamError(app, 0, `${app} is not reachable`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // not JSON: keep the text
    }
    const detail =
      typeof body === 'object' && body && 'error' in body
        ? `: ${String((body as { error: unknown }).error).slice(0, 200)}`
        : '';
    throw new UpstreamError(app, res.status, `${method} ${path} answered ${res.status}${detail}`, body);
  }
  return res;
}
