/**
 * Read-only fetch of PUBLIC tabroom.com pages for Ledger's round setup.
 *
 * The renderer can't fetch Tabroom itself (CORS), so it asks main via
 * `tabroom:fetch`. This deliberately does as little as possible:
 *   - only https://www.tabroom.com URLs, on every redirect hop too;
 *   - Node's fetch, which has no cookie jar and never sees the
 *     Chromium session's cookies — so no credentials of any kind are sent;
 *   - a plain identifying User-Agent, a timeout, and a size cap;
 *   - a redirect to Tabroom's login page is reported as
 *     `login-required` and never followed. Ledger never logs in.
 */

import { app, ipcMain } from 'electron';

export const TABROOM_FETCH_TIMEOUT_MS = 15_000;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const MAX_IN_FLIGHT = 3;

export type TabroomFetchResult =
  | { ok: true; url: string; status: number; html: string }
  | {
      ok: false;
      error: 'blocked' | 'login-required' | 'timeout' | 'network' | 'http' | 'too-large' | 'busy';
      message: string;
      status?: number;
      url?: string;
    };

/** The allow-list: https, exactly www.tabroom.com, default port, no userinfo. */
export function isAllowedTabroomUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 2048) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  return (
    u.protocol === 'https:' &&
    u.hostname === 'www.tabroom.com' &&
    (u.port === '' || u.port === '443') &&
    !u.username &&
    !u.password
  );
}

function isLoginPath(u: URL): boolean {
  return /^\/user\/login\//i.test(u.pathname);
}

let inFlight = 0;

export async function fetchTabroom(
  raw: unknown,
  fetchImpl: typeof fetch = fetch,
  userAgent = `Ledger/${safeVersion()} (debate flow app; read-only)`,
): Promise<TabroomFetchResult> {
  if (!isAllowedTabroomUrl(raw)) {
    return { ok: false, error: 'blocked', message: 'Only https://www.tabroom.com pages can be fetched.' };
  }
  if (inFlight >= MAX_IN_FLIGHT) {
    return { ok: false, error: 'busy', message: 'Too many Tabroom requests at once — try again.' };
  }
  inFlight++;
  const signal = AbortSignal.timeout(TABROOM_FETCH_TIMEOUT_MS);
  let url = new URL(raw);
  try {
    for (let hop = 0; ; hop++) {
      const res = await fetchImpl(url.toString(), {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        signal,
        headers: { 'User-Agent': userAgent, Accept: 'text/html' },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc || hop >= MAX_REDIRECTS) {
          return { ok: false, error: 'http', status: res.status, message: 'Tabroom redirected too many times.' };
        }
        const next = new URL(loc, url);
        if (isLoginPath(next)) {
          return {
            ok: false,
            error: 'login-required',
            url: url.toString(),
            message: 'Tabroom only shows this page to signed-in users.',
          };
        }
        if (next.protocol === 'http:' && next.hostname === 'www.tabroom.com') next.protocol = 'https:';
        if (!isAllowedTabroomUrl(next.toString())) {
          return { ok: false, error: 'blocked', message: 'Tabroom redirected outside www.tabroom.com.' };
        }
        url = next;
        continue;
      }
      if (!res.ok) {
        return {
          ok: false,
          error: 'http',
          status: res.status,
          url: url.toString(),
          message: res.status === 404 ? 'Tabroom says that page doesn’t exist.' : `Tabroom returned HTTP ${res.status}.`,
        };
      }
      const len = Number(res.headers.get('content-length') ?? 0);
      if (len > MAX_BYTES) return { ok: false, error: 'too-large', message: 'That Tabroom page is too large.' };
      const buf = await res.arrayBuffer();
      if (buf.byteLength > MAX_BYTES) return { ok: false, error: 'too-large', message: 'That Tabroom page is too large.' };
      const html = new TextDecoder('utf-8').decode(buf);
      return { ok: true, url: url.toString(), status: res.status, html };
    }
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      return { ok: false, error: 'timeout', message: 'Tabroom didn’t answer in time.' };
    }
    return { ok: false, error: 'network', message: 'Couldn’t reach Tabroom — check your connection.' };
  } finally {
    inFlight--;
  }
}

function safeVersion(): string {
  try {
    return app.getVersion();
  } catch {
    return '0';
  }
}

export function registerTabroomIpc(): void {
  ipcMain.handle('tabroom:fetch', (_event, url: unknown) => fetchTabroom(url));
}
