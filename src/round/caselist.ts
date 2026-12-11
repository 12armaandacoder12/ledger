/**
 * Caselist helpers: remember each opponent's caselist page, and work out the
 * speech name of a doc for disclosure.
 *
 * Ledger never reads the caselist itself (it needs a Tabroom login). The
 * page is shown in its own window where the user signs in; Ledger only
 * remembers which page belonged to which opponent, so next time it opens
 * straight there.
 */

export const LS_CASELIST_PAGES = 'ldg-caselist-pages';
export const LS_CASELIST_ROOT = 'ldg-caselist-root';
export const CASELIST_HOME = 'https://opencaselist.com/';

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function readPages(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_CASELIST_PAGES) ?? '{}') as unknown;
    return raw && typeof raw === 'object' ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** opencaselist.com/{caselist}/{school}/{team}: a team's page. */
export function isTeamPage(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !/(^|\.)opencaselist\.com$/i.test(u.hostname)) return false;
    return u.pathname.split('/').filter(Boolean).length >= 3;
  } catch {
    return false;
  }
}

/** opencaselist.com/{caselist}: the caselist this page belongs to. */
export function caselistRoot(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !/(^|\.)opencaselist\.com$/i.test(u.hostname)) return null;
    const first = u.pathname.split('/').filter(Boolean)[0];
    return first ? `https://${u.hostname}/${first}` : null;
  } catch {
    return null;
  }
}

/** Remember the page the user is on for this opponent (team pages only). */
export function rememberPage(opponent: string, url: string): void {
  const root = caselistRoot(url);
  try {
    if (root) localStorage.setItem(LS_CASELIST_ROOT, root);
    const k = norm(opponent);
    if (!k || !isTeamPage(url)) return;
    const pages = readPages();
    pages[k] = url.split('#')[0]!;
    localStorage.setItem(LS_CASELIST_PAGES, JSON.stringify(pages));
  } catch {
    /* storage unavailable: nothing to remember */
  }
}

/** Where to open the caselist for this opponent. */
export function caselistUrlFor(opponent: string): string {
  const k = norm(opponent);
  const page = k ? readPages()[k] : undefined;
  if (page) return page;
  try {
    return localStorage.getItem(LS_CASELIST_ROOT) || CASELIST_HOME;
  } catch {
    return CASELIST_HOME;
  }
}

/** The LD speech a doc's title names ("1AR – R3 vs Smith" → "1AR"). */
export function speechFromTitle(title: string, fallback: string): string {
  const m = /\b(1AC|AC|1NC|NC|1AR|NR|2NR|2AR)\b/i.exec(title);
  if (!m) return fallback;
  const s = m[1]!.toUpperCase();
  return s === '1AC' ? 'AC' : s === '1NC' ? 'NC' : s === '2NR' ? 'NR' : s;
}
