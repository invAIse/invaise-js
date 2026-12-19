// invaise #764: one small HTTP layer on top of the platform's fetch (Node 18+, Deno, Bun, edge runtimes).
import { InvaiseApiError, InvaiseAuthenticationError, InvaiseConnectionError, InvaiseRateLimitError } from './errors.js';
import { VERSION } from './version.js';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TransportOptions {
  baseUrl: string;
  fetch?: FetchLike;
  timeoutMs: number;
  userAgent?: string;
}

export interface RequestOptions {
  method: string;
  path: string;
  /** "key:secret", "ivk_..." (or a function giving it, called inside the request so a missing credential rejects the promise), null for public endpoints. */
  bearer: string | null | (() => string);
  query?: object;
  body?: unknown;
  /** HTTP statuses whose JSON body is returned instead of thrown (e.g. 404 of a licence check). */
  passStatuses?: number[];
}

export class Transport {
  readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly timeoutMs: number;
  private readonly userAgent?: string;

  constructor(opts: TransportOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    const f = opts.fetch ?? (globalThis.fetch as FetchLike | undefined);
    if (!f) throw new Error('No fetch available: use Node 18+ or pass `fetch` in the options');
    this.fetchFn = f;
    this.timeoutMs = opts.timeoutMs;
    this.userAgent = opts.userAgent;
  }

  async request<T>(o: RequestOptions): Promise<T> {
    const url = this.baseUrl + o.path + queryString(o.query);
    const headers: Record<string, string> = { Accept: 'application/json' };
    const bearer = typeof o.bearer === 'function' ? o.bearer() : o.bearer;
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    // Browsers refuse to set User-Agent; harmless elsewhere.
    headers['X-Invaise-Client'] = `invaise-js/${VERSION}`;
    if (this.userAgent) headers['User-Agent'] = this.userAgent;
    let body: string | undefined;
    if (o.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(o.body);
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
    let res: Response;
    try {
      res = await this.fetchFn(url, { method: o.method, headers, body, signal: controller?.signal });
    } catch (err) {
      const timedOut = controller?.signal.aborted;
      throw new InvaiseConnectionError(timedOut ? `invAIse did not answer within ${this.timeoutMs} ms` : `Could not reach invAIse: ${(err as Error)?.message ?? err}`, err);
    } finally {
      if (timer) clearTimeout(timer);
    }

    const text = await res.text();
    let parsed: unknown = text;
    if (text) {
      try { parsed = JSON.parse(text); } catch { /* not JSON: keep the text */ }
    }
    if (res.ok || o.passStatuses?.includes(res.status)) {
      if (typeof parsed === 'string' && text) {
        throw new InvaiseConnectionError(`invAIse answered HTTP ${res.status} without JSON (is baseUrl right? ${this.baseUrl})`);
      }
      return (text ? parsed : {}) as T;
    }
    if (res.status >= 500) {
      throw new InvaiseConnectionError(`invAIse answered HTTP ${res.status}`, new InvaiseApiError(res.status, parsed));
    }
    const retry = Number(res.headers.get('retry-after'));
    const retryAfter = Number.isFinite(retry) && retry > 0 ? retry : null;
    if (res.status === 401) throw new InvaiseAuthenticationError(res.status, parsed);
    if (res.status === 429) throw new InvaiseRateLimitError(res.status, parsed, retryAfter);
    throw new InvaiseApiError(res.status, parsed, retryAfter);
  }
}

function queryString(query?: object): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    params.append(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}
