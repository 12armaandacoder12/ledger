/**
 * Tabroom UI for Ledger rounds.
 *
 *   openTabroomSetup(onFill): "Set up from Tabroom". Paste a tournament
 *     or pairings link, pick the event/round and your entry, confirm the
 *     parsed round info, and `onFill` receives it.
 *   openParadigm(judgeName): a side panel with the judge's paradigm
 *     (cached offline), the judge's public record at this tournament, your
 *     own notes on the judge (localStorage `ldg-judges`), and your past
 *     rounds in front of them.
 *
 * Reads public tabroom.com pages only, through `host.tabroomFetch` (the
 * desktop main process). It never signs in. Tabroom shows paradigms only
 * to signed-in users, so the panel's main path is "Open on Tabroom" in
 * the user's own browser plus "paste it here", saved for offline use.
 * Anything that fails offers "Open on Tabroom".
 */

import { getHost, getElectronHost } from '../editor/host/index.js';
import type { RoundInfo, Side } from './round-file.js';
import {
  findParadigmUrl,
  findPairing,
  listEntries,
  nameKey,
  paradigmSearchUrl,
  parseJudgeRecord,
  parseParadigm,
  parseRoundMenu,
  parseRoundPage,
  parseTournamentLink,
  postingsIndexUrl,
  roundPageUrl,
  type JudgeRecord,
  type RoundMenu,
  type RoundPage,
  type TabroomJudge,
  type TabroomResult,
  type UserPairing,
} from './tabroom.js';
import './tabroom.css';

// ── Storage ────────────────────────────────────────────────────────────

export const LS_JUDGES = 'ldg-judges';
export const LS_PARADIGMS = 'ldg-paradigms';
export const LS_ENTRY = 'ldg-tabroom-entry';

export interface PastRound {
  tournament: string;
  round: string;
  side: Side;
  opponent: string;
  result: '' | 'W' | 'L';
  date: string;
}

export interface JudgeNotes {
  name: string;
  notes: string;
  school?: string;
  /** Latest public tournament judge page seen for this judge. */
  tabroomUrl?: string;
  rounds: PastRound[];
}

export interface CachedParadigm {
  judgeName: string;
  paradigmText: string;
  updated?: string;
  savedAt: string;
  source: 'tabroom' | 'pasted';
}

function readJson<T>(key: string): Record<string, T> {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, T>) : {};
  } catch {
    return {};
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* quota / private mode: the panel still works for this session */
  }
}

export function getJudgeNotes(name: string): JudgeNotes {
  const all = readJson<JudgeNotes>(LS_JUDGES);
  const j = all[nameKey(name)];
  return {
    name: j?.name || name,
    notes: typeof j?.notes === 'string' ? j.notes : '',
    ...(j?.school ? { school: j.school } : {}),
    ...(j?.tabroomUrl ? { tabroomUrl: j.tabroomUrl } : {}),
    rounds: Array.isArray(j?.rounds) ? j.rounds : [],
  };
}

export function updateJudgeNotes(name: string, patch: Partial<JudgeNotes>): JudgeNotes {
  const all = readJson<JudgeNotes>(LS_JUDGES);
  const key = nameKey(name);
  if (!key) return getJudgeNotes(name);
  const next = { ...getJudgeNotes(name), ...patch, name: patch.name || all[key]?.name || name };
  all[key] = next;
  writeJson(LS_JUDGES, all);
  return next;
}

/** Split a RoundInfo.judge field ("Jane Doe, John Roe" or "Doe, Jane")
 *  into judge names. A lone "Last, First" stays one name. */
export function judgeNames(field: string): string[] {
  const s = field.trim();
  if (!s) return [];
  const parts = s.split(/\s*[;/\n]\s*|\s*,\s*/).filter(Boolean);
  // "Doe, Jane": two single words separated by one comma → one judge.
  if (parts.length === 2 && !/\s/.test(parts[0]!) && !/\s/.test(parts[1]!) && !/[;/\n]/.test(s)) return [s];
  return parts;
}

/** Remember this round under each of its judges (upserts by tournament+round),
 *  so the paradigm panel can show "your rounds in front of this judge". */
export function recordJudgeRound(info: RoundInfo): void {
  const round: PastRound = {
    tournament: info.tournament,
    round: info.round,
    side: info.side,
    opponent: info.opponent,
    result: info.result,
    date: info.date,
  };
  if (!round.tournament && !round.round) return;
  for (const name of judgeNames(info.judge)) {
    const j = getJudgeNotes(name);
    const rounds = j.rounds.filter((r) => !(r.tournament === round.tournament && r.round === round.round));
    rounds.push(round);
    rounds.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    updateJudgeNotes(name, { rounds });
  }
}

export function getCachedParadigm(name: string): CachedParadigm | null {
  const p = readJson<CachedParadigm>(LS_PARADIGMS)[nameKey(name)];
  return p && typeof p.paradigmText === 'string' && p.paradigmText ? p : null;
}

export function saveParadigm(name: string, p: Omit<CachedParadigm, 'savedAt'>): CachedParadigm {
  const all = readJson<CachedParadigm>(LS_PARADIGMS);
  const entry: CachedParadigm = { ...p, savedAt: new Date().toISOString() };
  all[nameKey(name)] = entry;
  writeJson(LS_PARADIGMS, all);
  return entry;
}

export function clearParadigm(name: string): void {
  const all = readJson<CachedParadigm>(LS_PARADIGMS);
  delete all[nameKey(name)];
  writeJson(LS_PARADIGMS, all);
}

// ── Fetching ───────────────────────────────────────────────────────────

type Fetched = TabroomResult<{ html: string; url: string }>;

async function fetchPage(url: string): Promise<Fetched> {
  const host = getHost();
  if (!host.tabroomFetch) {
    return { ok: false, error: 'not-found', message: 'Loading Tabroom pages needs the Ledger desktop app.' };
  }
  const r = await host.tabroomFetch(url);
  if (r.ok) return { ok: true, value: { html: r.html, url: r.url } };
  return { ok: false, error: r.error === 'login-required' ? 'login-required' : 'not-found', message: r.message };
}

function openOnTabroom(url: string): void {
  const electron = getElectronHost();
  if (electron) {
    void electron.openExternal(url).catch(() => undefined);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

// ── DOM helpers ────────────────────────────────────────────────────────

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  textContent?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (textContent !== undefined) e.textContent = textContent;
  return e;
}

function button(label: string, cls: string, onClick: () => void, type: 'button' | 'submit' = 'button'): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = type;
  b.addEventListener('click', (e) => {
    if (type === 'button') e.preventDefault();
    onClick();
  });
  return b;
}

function sideLabel(s: Side): string {
  return s === 'aff' ? 'Aff' : s === 'neg' ? 'Neg' : 'Flip / TBD';
}

// ── Setup dialog ───────────────────────────────────────────────────────

export interface TabroomFill {
  /** Fields ready to merge into the round's RoundInfo. */
  info: Pick<RoundInfo, 'tournament' | 'round' | 'side' | 'opponent' | 'judge'>;
  room: string;
  flight?: string;
  entry: string;
  judges: TabroomJudge[];
  /** The pairings page this came from. */
  url: string;
}

function pairingToFill(p: UserPairing, url: string): TabroomFill {
  const fill: TabroomFill = {
    info: {
      tournament: p.tournament,
      round: p.round,
      side: p.side,
      opponent: p.opponent,
      judge: p.judges.map((j) => j.name).join(', '),
    },
    room: p.room,
    entry: p.entry,
    judges: p.judges,
    url,
  };
  if (p.flight) fill.flight = p.flight;
  return fill;
}

/** Prefer an LD event when a page lands on another event. */
function isLd(name: string): boolean {
  return /\bL-?D\b|lincoln/i.test(name);
}

let setupOpen = false;

/**
 * "Set up from Tabroom". Resolves with the confirmed fill (also passed to
 * `onFill`), or null when cancelled.
 */
export function openTabroomSetup(onFill: (fill: TabroomFill) => void): Promise<TabroomFill | null> {
  if (setupOpen) return Promise.resolve(null);
  setupOpen = true;
  return new Promise((resolve) => {
    const overlay = el('div', 'pmd-route-overlay ldg-tr-overlay');
    const dialog = el('form', 'pmd-route-dialog ldg-tr-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', 'Set up from Tabroom');
    dialog.append(el('div', 'pmd-route-header', 'Set up from Tabroom'));

    const linkRow = el('div', 'ldg-tr-row');
    const link = el('input', 'ldg-tr-input');
    link.type = 'url';
    link.placeholder = 'Paste a Tabroom tournament or pairings link';
    link.setAttribute('aria-label', 'Tabroom link');
    const load = button('Load', 'ldg-btn', () => void loadLink());
    linkRow.append(link, load);

    const status = el('div', 'ldg-tr-status');
    status.setAttribute('role', 'status');
    const picks = el('div', 'ldg-tr-picks');
    picks.hidden = true;
    const preview = el('dl', 'ldg-tr-preview');
    preview.hidden = true;

    const eventSel = el('select');
    const roundSel = el('select');
    const entrySel = el('select');
    const mkLabel = (t: string, c: HTMLElement) => {
      const l = el('label', undefined, t);
      l.append(c);
      return l;
    };
    picks.append(mkLabel('Event', eventSel), mkLabel('Round', roundSel), mkLabel('Your entry', entrySel));

    const buttons = el('div', 'pmd-text-prompt-buttons ldg-info-buttons');
    const openBtn = button('Open on Tabroom', 'ldg-btn ldg-tr-open', () => openOnTabroom(currentUrl()));
    openBtn.hidden = true;
    const cancel = button('Cancel', 'pmd-route-cancel', () => close(null));
    const ok = button('Use this round', 'pmd-text-prompt-ok', () => undefined, 'submit');
    ok.disabled = true;
    buttons.append(openBtn, cancel, ok);

    dialog.append(linkRow, status, picks, preview, buttons);
    overlay.append(dialog);

    let page: RoundPage | null = null;
    /** Round links from the last page loaded, even one that isn't a debate pairing. */
    let menu: RoundMenu | null = null;
    let pageUrl = '';
    let pairing: UserPairing | null = null;
    let seq = 0;

    const currentUrl = () => pageUrl || parseLinkUrl() || 'https://www.tabroom.com/';
    const parseLinkUrl = () => {
      const r = parseTournamentLink(link.value);
      return r.ok ? r.value.url : '';
    };

    function setStatus(msg: string, kind: 'info' | 'error' | 'busy' = 'info', offerOpen = kind === 'error'): void {
      status.textContent = msg;
      status.dataset['kind'] = kind;
      openBtn.hidden = !offerOpen;
    }

    async function loadUrl(url: string): Promise<void> {
      const my = ++seq;
      setStatus('Loading from Tabroom…', 'busy');
      ok.disabled = true;
      const f = await fetchPage(url);
      if (my !== seq) return;
      pageUrl = f.ok ? f.value.url : url;
      if (!f.ok) {
        setStatus(f.message, 'error');
        return;
      }
      const parsed = parseRoundPage(f.value.html);
      if (!parsed.ok) {
        const m = parseRoundMenu(f.value.html);
        menu = m.ok ? m.value : null;
        setStatus(
          parsed.error === 'layout-changed' ? `${parsed.message} You can still open it on Tabroom.` : parsed.message,
          'error',
        );
        return;
      }
      page = parsed.value;
      menu = parsed.value;
      setStatus('');
      fillPicks();
    }

    async function loadLink(): Promise<void> {
      const r = parseTournamentLink(link.value);
      if (!r.ok) {
        setStatus(r.message, 'error', false);
        return;
      }
      const { tournId, roundId } = r.value;
      page = null;
      menu = null;
      await loadUrl(roundId ? roundPageUrl(tournId, roundId) : postingsIndexUrl(tournId));
      // A bare tournament link lands on the latest posted round of any
      // event (often Congress or a speech round): jump to the LD event's
      // latest round instead. Prefer varsity when there are several.
      const landed = menu as RoundMenu | null; // reassigned inside loadUrl
      if (landed && !roundId && !isLd(landed.event)) {
        const lds = landed.events.filter((e) => isLd(e.name) && e.rounds.length);
        const ld = lds.find((e) => /varsity|open|V/i.test(e.name)) ?? lds[0];
        const last = ld?.rounds[ld.rounds.length - 1];
        if (ld && last) await loadUrl(roundPageUrl(landed.tournId || tournId, last.roundId));
        else if (!page) setStatus('No Lincoln-Douglas rounds are posted for this tournament yet.', 'error');
      }
    }

    function fillPicks(): void {
      if (!page) return;
      const p = page;
      eventSel.replaceChildren();
      for (const ev of p.events.filter((e) => e.rounds.length)) {
        const o = el('option', undefined, ev.name);
        o.value = ev.eventId;
        eventSel.append(o);
      }
      eventSel.value = p.eventId;
      fillRounds(p.eventId, p.roundId);
      entrySel.replaceChildren();
      const entries = listEntries(p);
      const blank = el('option', undefined, '— pick your entry —');
      blank.value = '';
      entrySel.append(blank);
      for (const name of entries) {
        const o = el('option', undefined, name);
        o.value = name;
        entrySel.append(o);
      }
      const remembered = localStorage.getItem(LS_ENTRY) ?? '';
      if (entries.includes(remembered)) {
        entrySel.value = remembered;
      } else if (remembered) {
        // Same school, different round/event: match "School XY" by school.
        const school = remembered.replace(/\s+\S+$/, '');
        const m = findPairing(p, { school });
        if (m.ok) entrySel.value = m.value.entry;
      }
      picks.hidden = false;
      updatePreview();
    }

    function fillRounds(eventId: string, roundId: string): void {
      roundSel.replaceChildren();
      const ev = page?.events.find((e) => e.eventId === eventId);
      for (const r of ev?.rounds ?? []) {
        const o = el('option', undefined, r.label);
        o.value = r.roundId;
        roundSel.append(o);
      }
      if (ev?.rounds.some((r) => r.roundId === roundId)) roundSel.value = roundId;
    }

    function updatePreview(): void {
      pairing = null;
      preview.replaceChildren();
      preview.hidden = true;
      ok.disabled = true;
      if (!page || !entrySel.value) return;
      const r = findPairing(page, { entryName: entrySel.value });
      if (!r.ok) {
        setStatus(r.message, 'error');
        return;
      }
      setStatus('Check the round info, then use it.', 'info', true);
      pairing = r.value;
      const rows: Array<[string, string]> = [
        ['Tournament', pairing.tournament],
        ['Round', page.label || pairing.round],
        ['Side', sideLabel(pairing.side)],
        ['Opponent', pairing.opponent || '—'],
        [pairing.judges.length > 1 ? 'Judges' : 'Judge', pairing.judges.map((j) => j.name).join(', ') || '—'],
        ['Room', pairing.room || '—'],
      ];
      if (pairing.flight) rows.push(['Flight', pairing.flight]);
      for (const [k, v] of rows) preview.append(el('dt', undefined, k), el('dd', undefined, v));
      preview.hidden = false;
      ok.disabled = false;
    }

    eventSel.addEventListener('change', () => {
      const ev = page?.events.find((e) => e.eventId === eventSel.value);
      const last = ev?.rounds[ev.rounds.length - 1];
      if (page && last) void loadUrl(roundPageUrl(page.tournId, last.roundId));
    });
    roundSel.addEventListener('change', () => {
      if (page && roundSel.value) void loadUrl(roundPageUrl(page.tournId, roundSel.value));
    });
    entrySel.addEventListener('change', updatePreview);
    link.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void loadLink();
      }
    });
    link.addEventListener('paste', () => setTimeout(() => void loadLink(), 0));

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close(null);
      }
    };
    function close(value: TabroomFill | null): void {
      seq++;
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      setupOpen = false;
      resolve(value);
    }
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) close(null);
    });
    dialog.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!pairing || !page) return;
      try {
        localStorage.setItem(LS_ENTRY, pairing.entry);
      } catch {
        /* ignore */
      }
      for (const j of pairing.judges) if (j.url) updateJudgeNotes(j.name, { tabroomUrl: j.url });
      const fill = pairingToFill(pairing, pageUrl);
      close(fill);
      onFill(fill);
    });

    document.body.append(overlay);
    link.focus();
  });
}

// ── Paradigm panel ─────────────────────────────────────────────────────

export interface ParadigmOptions {
  /** Extra past rounds (e.g. from saved .ledger files) to merge in. */
  rounds?: PastRound[];
  /** The judge's public tournament page, if the caller has it. */
  tabroomUrl?: string;
}

let panel: HTMLElement | null = null;

export function closeParadigm(): void {
  panel?.remove();
  panel = null;
}

/** Open (or retarget) the paradigm side panel for a judge. */
export function openParadigm(judgeName: string, opts: ParadigmOptions = {}): HTMLElement {
  closeParadigm();
  const name = judgeName.trim();
  const aside = el('aside', 'ldg-paradigm-panel');
  aside.setAttribute('aria-label', `Paradigm: ${name}`);
  panel = aside;

  const head = el('div', 'ldg-pp-head');
  const title = el('div', 'ldg-pp-title', name || 'Judge');
  const closeBtn = button('×', 'ldg-btn ldg-pp-close', closeParadigm);
  closeBtn.title = 'Close';
  closeBtn.setAttribute('aria-label', 'Close paradigm panel');
  head.append(title, closeBtn);

  const actions = el('div', 'ldg-pp-actions');
  actions.append(button('Open on Tabroom', 'ldg-btn', () => openOnTabroom(paradigmSearchUrl(name))));

  // Paradigm
  const paraSec = el('section', 'ldg-pp-sec');
  paraSec.append(el('h4', undefined, 'Paradigm'));
  const paraBody = el('div', 'ldg-pp-paradigm');
  paraSec.append(paraBody);

  // Record at this tournament (public judge page)
  const recSec = el('section', 'ldg-pp-sec');
  recSec.hidden = true;

  // Notes
  const notesSec = el('section', 'ldg-pp-sec');
  notesSec.append(el('h4', undefined, 'Your notes'));
  const notes = el('textarea', 'ldg-pp-notes ldg-pp-judge-notes');
  notes.setAttribute('aria-label', 'Your notes on this judge');
  notes.rows = 4;
  notes.placeholder = 'What this judge likes, what lost you the ballot…';
  notes.value = getJudgeNotes(name).notes;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  notes.addEventListener('input', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => updateJudgeNotes(name, { notes: notes.value }), 300);
  });
  notes.addEventListener('blur', () => {
    clearTimeout(saveTimer);
    updateJudgeNotes(name, { notes: notes.value });
  });
  notesSec.append(notes);

  // Past rounds
  const histSec = el('section', 'ldg-pp-sec');
  histSec.append(el('h4', undefined, 'Your rounds in front of this judge'));
  const seen = new Set<string>();
  const past = [...getJudgeNotes(name).rounds, ...(opts.rounds ?? [])].filter((r) => {
    const k = `${r.tournament}|${r.round}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (past.length === 0) {
    histSec.append(el('p', 'ldg-pp-muted', 'None yet.'));
  } else {
    const w = past.filter((r) => r.result === 'W').length;
    const l = past.filter((r) => r.result === 'L').length;
    histSec.append(el('p', 'ldg-pp-muted', `${w}–${l}`));
    const ul = el('ul', 'ldg-pp-list');
    for (const r of past) {
      const round = /^\d+$/.test(r.round) ? `R${r.round}` : r.round;
      const bits = [r.tournament, round, r.side ? sideLabel(r.side) : '', r.opponent ? `vs ${r.opponent}` : '']
        .filter(Boolean)
        .join(' · ');
      const li = el('li', undefined, bits);
      if (r.result) li.prepend(el('b', `ldg-pp-res ldg-pp-${r.result}`, r.result));
      ul.append(li);
    }
    histSec.append(ul);
  }

  aside.append(head, actions, paraSec, recSec, notesSec, histSec);
  document.body.append(aside);

  renderParadigm(paraBody, name);
  const tabroomUrl = opts.tabroomUrl ?? getJudgeNotes(name).tabroomUrl;
  if (tabroomUrl) void renderRecord(recSec, name, tabroomUrl);
  return aside;
}

function renderParadigm(body: HTMLElement, name: string, tryFetch = true): void {
  body.replaceChildren();
  const cached = getCachedParadigm(name);
  if (cached) {
    const meta = el(
      'div',
      'ldg-pp-muted',
      [
        cached.source === 'pasted' ? 'Pasted' : 'From Tabroom',
        cached.updated ? `· updated ${cached.updated}` : '',
        `· saved ${new Date(cached.savedAt).toLocaleDateString()}`,
      ]
        .filter(Boolean)
        .join(' '),
    );
    const text = el('div', 'ldg-pp-text', cached.paradigmText);
    const replace = button('Replace', 'ldg-btn', () => {
      clearParadigm(name);
      renderParadigm(body, name, false);
    });
    body.append(meta, text, replace);
    return;
  }
  const msg = el(
    'p',
    'ldg-pp-muted',
    'Tabroom only shows paradigms to signed-in users. Open it on Tabroom, then paste it here so you have it offline.',
  );
  const paste = el('textarea', 'ldg-pp-notes');
  paste.rows = 6;
  paste.placeholder = 'Paste the paradigm text';
  const save = button('Save paradigm', 'ldg-btn', () => {
    const text = paste.value.trim();
    if (!text) return;
    saveParadigm(name, { judgeName: name, paradigmText: text, source: 'pasted' });
    renderParadigm(body, name, false);
  });
  body.append(msg, paste, save);
  if (tryFetch) void tryFetchParadigm(body, name);
}

/** Best effort: Tabroom normally answers paradigm requests with a login
 *  redirect, which leaves the paste box in place. */
async function tryFetchParadigm(body: HTMLElement, name: string): Promise<void> {
  const search = await fetchPage(paradigmSearchUrl(name));
  if (!search.ok) return;
  const hit = findParadigmUrl(search.value.html, name);
  if (!hit.ok) return;
  const page = await fetchPage(hit.value.url);
  if (!page.ok) return;
  const p = parseParadigm(page.value.html);
  if (!p.ok || !body.isConnected || getCachedParadigm(name)) return;
  saveParadigm(name, { judgeName: p.value.judgeName, paradigmText: p.value.paradigmText, source: 'tabroom', ...(p.value.updated ? { updated: p.value.updated } : {}) });
  renderParadigm(body, name, false);
}

async function renderRecord(sec: HTMLElement, name: string, url: string): Promise<void> {
  const f = await fetchPage(url);
  if (!sec.isConnected) return;
  sec.replaceChildren(el('h4', undefined, 'At this tournament'));
  sec.hidden = false;
  let rec: JudgeRecord | null = null;
  if (f.ok) {
    const r = parseJudgeRecord(f.value.html);
    if (r.ok) rec = r.value;
  }
  if (!rec) {
    sec.append(el('p', 'ldg-pp-muted', 'Couldn’t load the judge’s tournament page.'));
    sec.append(button('Open on Tabroom', 'ldg-btn', () => openOnTabroom(url)));
    return;
  }
  if (rec.school) updateJudgeNotes(name, { school: rec.school });
  const aff = rec.decisions.filter((d) => d.side === 'aff');
  const affW = aff.filter((d) => d.result === 'W').length;
  const negW = rec.decisions.filter((d) => d.side === 'neg' && d.result === 'W').length;
  sec.append(
    el(
      'p',
      'ldg-pp-muted',
      [
        rec.school,
        rec.decisions.length
          ? // Tabroom lists one row per entry, so each ballot is an aff row + a neg row.
            `${Math.max(aff.length, rec.decisions.length - aff.length)} ballots · Aff won ${affW}, Neg won ${negW}`
          : 'No decisions posted yet',
      ]
        .filter(Boolean)
        .join(' · '),
    ),
  );
  if (rec.decisions.length) {
    const ul = el('ul', 'ldg-pp-list');
    for (const d of rec.decisions) {
      const li = el('li', undefined, `${d.round} · ${sideLabel(d.side)} ${d.entry}${d.scores ? ` · ${d.scores}` : ''}`);
      li.prepend(el('b', `ldg-pp-res ldg-pp-${d.result}`, d.result || '·'));
      ul.append(li);
    }
    sec.append(ul);
  }
}
