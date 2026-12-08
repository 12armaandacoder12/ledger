/**
 * Tabroom.com parsers: pure functions over PUBLIC page HTML.
 *
 * Fetching lives elsewhere (the desktop main process, `tabroom:fetch`);
 * these only read HTML a caller already has, so they're testable against
 * saved fixtures (tests/round/fixtures/). Nothing here logs in or touches
 * credentials.
 *
 * Every parser returns a `TabroomResult` instead of throwing: Tabroom's
 * markup changes without notice, and a changed layout should surface as a
 * clear "couldn't read this page" error with an "Open on Tabroom" fallback,
 * never as an exception in the middle of round setup.
 *
 * Note (Dec 2026): Tabroom serves judge paradigms (search and individual
 * pages) only to signed-in users — logged out, /index/paradigm.mhtml
 * redirects to the login page. Ledger never signs in, so paradigm text
 * normally comes from the user pasting it (cached offline by the panel);
 * `parseParadigm` still reads a paradigm page if one is supplied, and
 * reports `login-required` for the redirect. The public tournament judge
 * page (postings/judge.mhtml) does give the judge's name, school and
 * decisions at that tournament — `parseJudgeRecord`.
 */

import type { Side } from './round-file.js';

export const TABROOM_ORIGIN = 'https://www.tabroom.com';

export type TabroomErrorCode =
  | 'bad-link'
  | 'not-tabroom'
  | 'layout-changed'
  | 'login-required'
  | 'not-found'
  | 'ambiguous';

export type TabroomResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: TabroomErrorCode; message: string; candidates?: string[] };

function fail<T>(error: TabroomErrorCode, message: string, candidates?: string[]): TabroomResult<T> {
  return candidates ? { ok: false, error, message, candidates } : { ok: false, error, message };
}

// ── Links ──────────────────────────────────────────────────────────────

export interface TabroomLink {
  tournId: string;
  roundId?: string;
  eventId?: string;
  judgeId?: string;
  /** Canonical https://www.tabroom.com URL for the link as given. */
  url: string;
}

/** Normalize a pasted Tabroom link (missing scheme, bare tabroom.com,
 *  http) to an https://www.tabroom.com URL, or null if it isn't one. */
export function normalizeTabroomUrl(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s.replace(/^\/+/, '')}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  if (host !== 'tabroom.com' && host !== 'www.tabroom.com') return null;
  if (u.username || u.password || (u.port && u.port !== '443' && u.port !== '80')) return null;
  return `${TABROOM_ORIGIN}${u.pathname}${u.search}`;
}

/** Tournament id (and round/event/judge ids when present) from a Tabroom URL. */
export function parseTournamentLink(raw: string): TabroomResult<TabroomLink> {
  const url = normalizeTabroomUrl(raw);
  if (!url) {
    return /tabroom/i.test(raw)
      ? fail('bad-link', 'That doesn’t look like a valid Tabroom link.')
      : fail('not-tabroom', 'Paste a link from tabroom.com (a tournament or pairings page).');
  }
  const q = new URL(url).searchParams;
  const id = (k: string) => {
    const v = q.get(k);
    return v && /^\d+$/.test(v) ? v : undefined;
  };
  const tournId = id('tourn_id');
  if (!tournId) return fail('bad-link', 'That Tabroom link doesn’t name a tournament (no tourn_id).');
  const link: TabroomLink = { tournId, url };
  const roundId = id('round_id');
  const eventId = id('event_id');
  const judgeId = id('judge_id');
  if (roundId) link.roundId = roundId;
  if (eventId) link.eventId = eventId;
  if (judgeId) link.judgeId = judgeId;
  return { ok: true, value: link };
}

export function roundPageUrl(tournId: string, roundId: string): string {
  return `${TABROOM_ORIGIN}/index/tourn/postings/round.mhtml?tourn_id=${tournId}&round_id=${roundId}`;
}

/** Public pairings index; Tabroom redirects it to the latest posted round. */
export function postingsIndexUrl(tournId: string): string {
  return `${TABROOM_ORIGIN}/index/tourn/postings/index.mhtml?tourn_id=${tournId}`;
}

export function judgePageUrl(tournId: string, judgeId: string): string {
  return `${TABROOM_ORIGIN}/index/tourn/postings/judge.mhtml?judge_id=${judgeId}&tourn_id=${tournId}`;
}

/** Tabroom's paradigm search for a judge name ("First Last" or "Last, First").
 *  Requires sign-in on Tabroom, so Ledger opens it in the user's browser. */
export function paradigmSearchUrl(judgeName: string): string {
  const { first, last } = splitName(judgeName);
  const q = new URLSearchParams({ search_first: first, search_last: last });
  return `${TABROOM_ORIGIN}/index/paradigm.mhtml?${q.toString()}`;
}

// ── Helpers ────────────────────────────────────────────────────────────

function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function text(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** "Doe, Jane" → "Jane Doe"; anything else is returned tidied. */
export function displayJudgeName(raw: string): string {
  const s = raw.replace(/\s+/g, ' ').trim();
  const m = /^([^,]+),\s*(.+)$/.exec(s);
  return m ? `${m[2]!.trim()} ${m[1]!.trim()}` : s;
}

function splitName(name: string): { first: string; last: string } {
  const s = name.replace(/\s+/g, ' ').trim();
  const comma = /^([^,]+),\s*(.+)$/.exec(s);
  if (comma) return { first: comma[2]!.trim(), last: comma[1]!.trim() };
  const parts = s.split(' ');
  if (parts.length < 2) return { first: '', last: s };
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1]! };
}

/** Case/space/punctuation-insensitive key for matching names. */
export function nameKey(name: string): string {
  return displayJudgeName(name)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Tabroom's login bounce: the 302 body (or the login page it leads to).
 *  Every logged-out page has a login box in its header, so that alone
 *  doesn't count — only a short redirect body, or a page whose main
 *  content is the login form. */
function isLoginRedirect(doc: Document, html: string): boolean {
  if (html.length < 4000 && /\/user\/login\/login\.mhtml/i.test(html)) return true;
  const main = doc.querySelector('div.main');
  return !!main?.querySelector('form[action*="login"] input[type="password"]');
}

function idFromHref(href: string | null, key: string): string | undefined {
  if (!href) return undefined;
  const m = new RegExp(`[?&]${key}=(\\d+)`).exec(href.replace(/&amp;/g, '&'));
  return m?.[1];
}

// ── Pairings ───────────────────────────────────────────────────────────

export interface TabroomEntry {
  /** As Tabroom shows it, e.g. "Ridge TL" (school + initials). */
  name: string;
  entryId?: string;
}

export interface TabroomJudge {
  /** "First Last". */
  name: string;
  judgeId?: string;
  /** Public tournament judge page (record of decisions), when known. */
  url?: string;
}

export interface PairingRow {
  room: string;
  flight?: string;
  /** Both entries, in Tabroom's column order. */
  entries: TabroomEntry[];
  /** Side of each entry in `entries` ('' when sides are flipped / unknown). */
  sides: Side[];
  judges: TabroomJudge[];
}

export interface RoundLink {
  roundId: string;
  label: string;
}

export interface EventRounds {
  eventId: string;
  name: string;
  rounds: RoundLink[];
}

export interface RoundPage {
  tournId: string;
  roundId: string;
  tournament: string;
  /** Event name, e.g. "Varsity LD", when Tabroom shows it. */
  event: string;
  eventId: string;
  /** Page heading, e.g. "VLD Round 3". */
  label: string;
  /** "3" for a numbered prelim, otherwise the elim name ("Quarters"). */
  round: string;
  rows: PairingRow[];
  /** Every event's round links from the page's schematics menu. */
  events: EventRounds[];
}

/** Read a public pairings ("schematic") page. */
export function parseRoundPage(html: string): TabroomResult<RoundPage> {
  const doc = parseHtml(html);
  if (isLoginRedirect(doc, html)) return fail('login-required', 'Tabroom asked for a login for this page.');
  const main = doc.querySelector('div.main') ?? doc.body;
  const tournament = text(main.querySelector('h2'));
  const label = text(main.querySelector('h4'));
  const table = Array.from(main.querySelectorAll('table')).find((t) => /^\d+$/.test(t.id));
  if (!table) {
    if (/not\s+(yet\s+)?(been\s+)?(published|posted)|not found/i.test(text(main))) {
      return fail('not-found', 'Pairings for this round aren’t posted yet.');
    }
    return fail('layout-changed', 'Couldn’t find a pairings table on this page — Tabroom’s layout may have changed.');
  }
  const headers = Array.from(table.querySelectorAll('thead th')).map((th) => text(th).toLowerCase());
  const roomCol = headers.indexOf('room');
  const judgeCol = headers.findIndex((h) => h.startsWith('judg'));
  const flightCol = headers.indexOf('flight');
  if (roomCol < 0 && !headers.includes('aff') && headers.some((h) => /^(entries|speakers|competitors)$/.test(h))) {
    return fail('not-found', `${label || 'This round'} isn’t a debate pairing (Congress or speech) — pick your LD round.`);
  }
  if (roomCol < 0 || judgeCol < 0) {
    return fail('layout-changed', 'The pairings table has unexpected columns — Tabroom’s layout may have changed.');
  }
  const rows: PairingRow[] = [];
  for (const tr of Array.from(table.querySelectorAll('tbody tr'))) {
    const cells = Array.from(tr.children).filter((c) => c.tagName === 'TD');
    if (cells.length < headers.length - 1) continue;
    const entries: TabroomEntry[] = [];
    const sides: Side[] = [];
    cells.forEach((td, i) => {
      const a = td.querySelector('a[href*="entry_id="]');
      if (!a) return;
      const entry: TabroomEntry = { name: text(a) };
      const eid = idFromHref(a.getAttribute('href'), 'entry_id');
      if (eid) entry.entryId = eid;
      entries.push(entry);
      const h = headers[i] ?? '';
      const tdText = text(td).toLowerCase();
      sides.push(
        h === 'aff' || /locked aff/.test(tdText) ? 'aff' : h === 'neg' || /locked neg/.test(tdText) ? 'neg' : '',
      );
    });
    if (entries.length === 0) continue;
    const judges: TabroomJudge[] = Array.from(cells[judgeCol]?.querySelectorAll('a') ?? [])
      .map((a) => {
        const j: TabroomJudge = { name: displayJudgeName(text(a)) };
        const jid = idFromHref(a.getAttribute('href'), 'judge_id');
        if (jid) j.judgeId = jid;
        return j;
      })
      .filter((j) => j.name);
    const row: PairingRow = { room: text(cells[roomCol]), entries, sides, judges };
    if (flightCol >= 0) row.flight = text(cells[flightCol]);
    rows.push(row);
  }
  if (rows.length === 0) {
    return fail('layout-changed', 'Couldn’t read any pairings from this page — Tabroom’s layout may have changed.');
  }

  const menu = readMenu(doc, table.id);
  for (const r of rows) {
    for (const j of r.judges) if (j.judgeId && menu.tournId) j.url = judgePageUrl(menu.tournId, j.judgeId);
  }
  return {
    ok: true,
    value: { ...menu, tournament, label, round: roundFromLabel(label), rows },
  };
}

export interface RoundMenu {
  tournId: string;
  roundId: string;
  event: string;
  eventId: string;
  events: EventRounds[];
}

/**
 * The schematics menu alone (every event and its round links), from any
 * pairings page, including one whose table isn't a debate pairing (a
 * Congress session or speech round). Tabroom's "Pairings" tab lands on
 * the latest posted round of whatever event, so round setup uses this
 * to jump to the LD event.
 */
export function parseRoundMenu(html: string): TabroomResult<RoundMenu> {
  const doc = parseHtml(html);
  if (isLoginRedirect(doc, html)) return fail('login-required', 'Tabroom asked for a login for this page.');
  const table = Array.from(doc.querySelectorAll('div.main table')).find((t) => /^\d+$/.test(t.id));
  const menu = readMenu(doc, table?.id ?? '');
  if (menu.events.length === 0) {
    return fail('layout-changed', 'Couldn’t find the list of rounds on this page — Tabroom’s layout may have changed.');
  }
  return { ok: true, value: menu };
}

function readMenu(doc: Document, roundId: string): RoundMenu {
  // <select id="eventSelector"> holds event names; div.eventListing#{event_id} the round links.
  const eventNames = new Map<string, string>();
  let selectedEvent = '';
  for (const opt of Array.from(doc.querySelectorAll('#eventSelector option'))) {
    const v = opt.getAttribute('value') ?? '';
    if (!v) continue;
    eventNames.set(v, text(opt));
    if (opt.hasAttribute('selected')) selectedEvent = v;
  }
  const events: EventRounds[] = [];
  let tournId = '';
  for (const div of Array.from(doc.querySelectorAll('div.eventListing'))) {
    const rounds: RoundLink[] = [];
    for (const a of Array.from(div.querySelectorAll('a[href*="round_id="]'))) {
      const href = a.getAttribute('href');
      const rid = idFromHref(href, 'round_id');
      tournId ||= idFromHref(href, 'tourn_id') ?? '';
      if (rid) rounds.push({ roundId: rid, label: text(a) });
    }
    events.push({ eventId: div.id, name: eventNames.get(div.id) ?? div.id, rounds });
  }
  if (!selectedEvent && roundId) {
    selectedEvent = events.find((e) => e.rounds.some((r) => r.roundId === roundId))?.eventId ?? '';
  }
  if (!tournId) {
    const a = doc.querySelector('a[href*="tourn_id="]');
    tournId = idFromHref(a?.getAttribute('href') ?? null, 'tourn_id') ?? '';
  }
  return { tournId, roundId, event: eventNames.get(selectedEvent) ?? '', eventId: selectedEvent, events };
}

/** "VLD Round 3" → "3"; "VLD Quarters" → "Quarters"; "Octos" → "Octos". */
export function roundFromLabel(label: string): string {
  const s = label.replace(/\s+/g, ' ').trim();
  const num = /\bR(?:ound|d)?\.?\s*(\d+)\b/i.exec(s);
  if (num) return num[1]!;
  const parts = s.split(' ');
  // Drop a leading event abbreviation ("VLD", "NLD", "JV-LD").
  if (parts.length > 1 && /^[A-Z0-9-]{2,6}$/.test(parts[0]!)) parts.shift();
  return parts.join(' ');
}

export interface EntryQuery {
  /** The entry as Tabroom shows it ("Ridge TL"); matched exactly (case/space-insensitive). */
  entryName?: string;
  /** School name/code prefix ("Ridge"); used when entryName isn't given or doesn't match. */
  school?: string;
}

export interface UserPairing {
  tournament: string;
  round: string;
  side: Side;
  opponent: string;
  judges: TabroomJudge[];
  room: string;
  flight?: string;
  entry: string;
}

/** Every entry on a parsed round page, sorted — for the "pick your entry" list. */
export function listEntries(page: RoundPage): string[] {
  const names = new Set<string>();
  for (const r of page.rows) for (const e of r.entries) names.add(e.name);
  return Array.from(names).sort((a, b) => a.localeCompare(b));
}

/** Pick the user's pairing out of a parsed round page. */
export function findPairing(page: RoundPage, query: EntryQuery): TabroomResult<UserPairing> {
  const key = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const all = page.rows.flatMap((row) => row.entries.map((entry, i) => ({ row, entry, i })));
  let hits = query.entryName ? all.filter((h) => key(h.entry.name) === key(query.entryName!)) : [];
  if (hits.length === 0 && query.school) {
    const school = key(query.school);
    hits = all.filter((h) => {
      const n = key(h.entry.name);
      return n === school || n.startsWith(`${school} `);
    });
  }
  if (hits.length === 0) {
    const who = query.entryName || query.school || '(no entry given)';
    return fail('not-found', `“${who}” isn’t in this round’s pairings (it may have a bye).`);
  }
  if (hits.length > 1) {
    return fail(
      'ambiguous',
      'More than one entry matches — pick yours.',
      hits.map((h) => h.entry.name),
    );
  }
  const { row, entry, i } = hits[0]!;
  const opp = row.entries.find((_, j) => j !== i);
  const pairing: UserPairing = {
    tournament: page.tournament,
    round: page.round,
    side: row.sides[i] ?? '',
    opponent: opp?.name ?? '',
    judges: row.judges,
    room: row.room,
    entry: entry.name,
  };
  if (row.flight) pairing.flight = row.flight;
  return { ok: true, value: pairing };
}

/** One-shot: parse a pairings page and find the user's entry. */
export function parsePairings(html: string, query: EntryQuery): TabroomResult<UserPairing> {
  const page = parseRoundPage(html);
  if (!page.ok) return page;
  return findPairing(page.value, query);
}

// ── Judges ─────────────────────────────────────────────────────────────

export interface JudgeDecision {
  round: string;
  side: Side;
  entry: string;
  result: string;
  scores: string;
}

export interface JudgeRecord {
  judgeName: string;
  school: string;
  decisions: JudgeDecision[];
}

/** Public tournament judge page (postings/judge.mhtml): name, school, decisions. */
export function parseJudgeRecord(html: string): TabroomResult<JudgeRecord> {
  const doc = parseHtml(html);
  if (isLoginRedirect(doc, html)) return fail('login-required', 'Tabroom asked for a login for this page.');
  const main = doc.querySelector('div.main') ?? doc.body;
  const judgeName = text(main.querySelector('h3'));
  if (!judgeName) {
    return fail('layout-changed', 'Couldn’t find the judge’s name on this page — Tabroom’s layout may have changed.');
  }
  const school = text(main.querySelector('h3')?.parentElement?.querySelector('h6'));
  const decisions: JudgeDecision[] = [];
  const table = doc.getElementById('decisions');
  for (const tr of Array.from(table?.querySelectorAll('tbody tr') ?? [])) {
    const c = Array.from(tr.querySelectorAll('td')).map((td) => text(td));
    if (c.length < 4) continue;
    const side = c[1]!.toLowerCase();
    decisions.push({
      round: c[0]!,
      side: side === 'aff' ? 'aff' : side === 'neg' ? 'neg' : '',
      entry: c[2]!,
      result: c[3]!,
      scores: c[4] ?? '',
    });
  }
  return { ok: true, value: { judgeName, school, decisions } };
}

export interface Paradigm {
  judgeName: string;
  paradigmText: string;
  updated?: string;
}

/** A Tabroom paradigm page (signed-in view), or a tournament judge page that
 *  embeds one. Logged-out Tabroom redirects paradigms to login →
 *  `login-required`. A judge with no paradigm on file → `not-found`. */
export function parseParadigm(html: string): TabroomResult<Paradigm> {
  const doc = parseHtml(html);
  if (isLoginRedirect(doc, html)) {
    return fail('login-required', 'Tabroom only shows paradigms to signed-in users. Open it on Tabroom to read it.');
  }
  const main = doc.querySelector('div.main') ?? doc.body;
  const judgeName = text(main.querySelector('h3')) || text(main.querySelector('h2'));
  const block =
    main.querySelector('.paradigm') ??
    main.querySelector('#paradigm:not(input)') ??
    findBlockAfterHeading(main, /paradigm/i);
  if (!judgeName) {
    return fail('layout-changed', 'Couldn’t read this paradigm page — Tabroom’s layout may have changed.');
  }
  const paradigmText = block ? blockText(block) : '';
  if (!paradigmText) return fail('not-found', `No paradigm text found for ${judgeName}.`);
  const updatedMatch = /last\s+(?:changed|updated)\s*:?\s*([^\n]+?)(?:\s{2,}|$)/i.exec(
    (main.textContent ?? '').replace(/[ \t]+/g, ' '),
  );
  const out: Paradigm = { judgeName, paradigmText };
  if (updatedMatch) out.updated = updatedMatch[1]!.trim();
  return { ok: true, value: out };
}

function findBlockAfterHeading(root: Element, re: RegExp): Element | null {
  for (const h of Array.from(root.querySelectorAll('h4, h5, h6'))) {
    if (!re.test(text(h))) continue;
    let el = h.parentElement?.nextElementSibling ?? h.nextElementSibling;
    while (el && !text(el)) el = el.nextElementSibling;
    if (el) return el;
  }
  return null;
}

/** Text of a block with paragraph/line breaks kept. */
function blockText(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  for (const br of Array.from(clone.querySelectorAll('br'))) br.replaceWith('\n');
  for (const p of Array.from(clone.querySelectorAll('p, li, div, h1, h2, h3, h4, h5, h6'))) p.append('\n');
  return (clone.textContent ?? '')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface ParadigmSearchHit {
  name: string;
  url: string;
}

/** Find a judge's paradigm URL on Tabroom's paradigm search results page. */
export function findParadigmUrl(html: string, judgeName: string): TabroomResult<ParadigmSearchHit> {
  const doc = parseHtml(html);
  if (isLoginRedirect(doc, html)) {
    return fail('login-required', 'Tabroom only shows paradigm search to signed-in users.');
  }
  const want = nameKey(judgeName);
  const hits: ParadigmSearchHit[] = [];
  for (const a of Array.from(doc.querySelectorAll('a[href*="judge_person_id="]'))) {
    const id = idFromHref(a.getAttribute('href'), 'judge_person_id');
    if (!id) continue;
    // The name may be the link text or sit in the same table row.
    const row = a.closest('tr') ?? a.parentElement;
    const cand = text(a) || text(row);
    const rowKey = nameKey(text(row));
    if (nameKey(cand) === want || rowKey.includes(want) || (row && hasFirstLast(row, want))) {
      const url = `${TABROOM_ORIGIN}/index/paradigm.mhtml?judge_person_id=${id}`;
      if (!hits.some((h) => h.url === url)) hits.push({ name: displayJudgeName(cand), url });
    }
  }
  if (hits.length === 0) {
    if (!doc.querySelector('table')) {
      return fail('layout-changed', 'Couldn’t read the paradigm search results — Tabroom’s layout may have changed.');
    }
    return fail('not-found', `No paradigm found for ${judgeName}.`);
  }
  if (hits.length > 1) return fail('ambiguous', `Several judges are named ${judgeName}.`, hits.map((h) => h.url));
  return { ok: true, value: hits[0]! };
}

/** Search results list first and last names in separate cells. */
function hasFirstLast(row: Element, want: string): boolean {
  const cells = Array.from(row.querySelectorAll('td')).map((td) => nameKey(text(td)));
  for (let i = 0; i + 1 < cells.length; i++) {
    if (`${cells[i]} ${cells[i + 1]}` === want) return true;
  }
  return false;
}
