/**
 * The rounds library: a small index of every round Ledger has saved (or
 * judged), kept in localStorage so Home can list, search and summarise them
 * without opening any files.
 *
 * Each entry holds the round's info and a capped copy of its flow text for
 * search. The .ledger file itself stays the source of truth; an entry with a
 * path can be reopened from disk.
 */

import { isEmptyCell, type Flow } from '../flow/model.js';
import type { RoundInfo } from './round-file.js';

export const LS_ROUNDS = 'ldg-rounds-index';
export const LS_MY_PARADIGM = 'ldg-my-paradigm';
const MAX_ENTRIES = 500;
const MAX_TEXT = 20_000;

export interface RoundEntry {
  /** Stable key: the file path when saved to disk, else tournament+round+names. */
  key: string;
  path: string | null;
  fileName: string;
  mode: 'trad' | 'circuit' | 'judge';
  tournament: string;
  round: string;
  date: string;
  side: '' | 'aff' | 'neg';
  opponent: string;
  judge: string;
  result: '' | 'W' | 'L';
  affName: string;
  negName: string;
  decision: '' | 'aff' | 'neg';
  affPoints: string;
  negPoints: string;
  /** Sheet names, for "arguments you hit most". */
  sheets: string[];
  /** Flow text (capped), for search. */
  text: string;
  savedAt: number;
}

function read(): RoundEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_ROUNDS) ?? '[]') as unknown;
    return Array.isArray(raw) ? (raw.filter((e) => e && typeof e === 'object' && typeof e.key === 'string') as RoundEntry[]) : [];
  } catch {
    return [];
  }
}

function write(list: RoundEntry[]): void {
  try {
    localStorage.setItem(LS_ROUNDS, JSON.stringify(list.slice(0, MAX_ENTRIES)));
  } catch {
    // Storage full: drop the search text of the oldest half and try once more.
    const slim = list.map((e, i) => (i > list.length / 2 ? { ...e, text: '' } : e));
    try {
      localStorage.setItem(LS_ROUNDS, JSON.stringify(slim.slice(0, MAX_ENTRIES)));
    } catch {
      /* give up quietly: the files are still on disk */
    }
  }
}

export function flowText(flow: Flow): string {
  const parts: string[] = [];
  for (const s of flow.sheets) {
    parts.push(s.name);
    for (const row of s.rows) for (const c of row) if (!isEmptyCell(c)) parts.push(c.text);
  }
  return parts.join('\n').slice(0, MAX_TEXT);
}

function keyFor(info: RoundInfo, path: string | null): string {
  if (path) return `path:${path}`;
  return `round:${[info.tournament, info.round, info.date, info.opponent, info.affName, info.negName].join('|').toLowerCase()}`;
}

export function entryFor(
  info: RoundInfo,
  flow: Flow,
  opts: { path: string | null; fileName: string; mode: RoundEntry['mode'] },
): RoundEntry {
  return {
    key: keyFor(info, opts.path),
    path: opts.path,
    fileName: opts.fileName,
    mode: opts.mode,
    tournament: info.tournament,
    round: info.round,
    date: info.date,
    side: info.side,
    opponent: info.opponent,
    judge: info.judge,
    result: info.result,
    affName: info.affName,
    negName: info.negName,
    decision: info.decision,
    affPoints: info.affPoints,
    negPoints: info.negPoints,
    sheets: flow.sheets.filter((s) => s.kind !== 'cx').map((s) => s.name),
    text: flowText(flow),
    savedAt: Date.now(),
  };
}

/** True when the round has anything worth listing. */
export function isWorthListing(e: RoundEntry): boolean {
  return !!(e.tournament || e.round || e.opponent || e.affName || e.negName || e.text.split('\n').length > e.sheets.length + 2);
}

export function upsertRound(e: RoundEntry): void {
  if (!isWorthListing(e)) return;
  const list = read().filter((x) => x.key !== e.key);
  list.unshift(e);
  write(list);
}

export function removeRound(key: string): void {
  write(read().filter((x) => x.key !== key));
}

/** Newest first. */
export function listRounds(): RoundEntry[] {
  return read().sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.savedAt - a.savedAt);
}

/** Every word of the query must appear somewhere in the entry. */
export function searchRounds(query: string, list = listRounds()): RoundEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return list;
  return list.filter((e) => {
    const hay = [e.tournament, e.round, e.opponent, e.judge, e.affName, e.negName, e.fileName, e.text].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export interface Record_ {
  wins: number;
  losses: number;
  rounds: RoundEntry[];
}

function tally(rounds: RoundEntry[]): Record_ {
  return {
    wins: rounds.filter((r) => r.result === 'W').length,
    losses: rounds.filter((r) => r.result === 'L').length,
    rounds,
  };
}

/** Your record against an opponent (debater rounds only). */
export function recordVsOpponent(opponent: string, list = listRounds()): Record_ {
  const k = norm(opponent);
  return tally(k ? list.filter((r) => r.mode !== 'judge' && norm(r.opponent) === k) : []);
}

/** Your record in front of a judge (any judge on a panel counts). */
export function recordWithJudge(judge: string, list = listRounds()): Record_ {
  const k = norm(judge);
  return tally(k ? list.filter((r) => r.mode !== 'judge' && norm(r.judge).includes(k)) : []);
}

/** The sheet names (positions) that come up most in your rounds. */
export function topArguments(list = listRounds(), limit = 5): Array<{ name: string; count: number }> {
  const generic = new Set(['ac', 'nc', 'cx', 'framework', 'sheet', 'aff', 'neg']);
  const counts = new Map<string, { name: string; count: number }>();
  for (const r of list) {
    for (const name of new Set(r.sheets)) {
      const k = norm(name);
      if (!k || generic.has(k)) continue;
      const c = counts.get(k) ?? { name, count: 0 };
      c.count++;
      counts.set(k, c);
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, limit);
}

/** Rounds you judged involving either debater (judge mode only). */
export function judgedWith(names: string[], list = listRounds()): RoundEntry[] {
  const keys = names.map(norm).filter(Boolean);
  if (keys.length === 0) return [];
  return list.filter((r) => r.mode === 'judge' && (keys.includes(norm(r.affName)) || keys.includes(norm(r.negName))));
}

/** Speaker points you've given before, newest first. */
export function pointsHistory(list = listRounds()): number[] {
  const out: number[] = [];
  for (const r of list) {
    if (r.mode !== 'judge') continue;
    for (const p of [r.affPoints, r.negPoints]) {
      const n = Number(p);
      if (Number.isFinite(n) && n > 0 && n <= 30) out.push(n);
    }
  }
  return out;
}

export function getMyParadigm(): string {
  try {
    return localStorage.getItem(LS_MY_PARADIGM) ?? '';
  } catch {
    return '';
  }
}

export function setMyParadigm(text: string): void {
  try {
    localStorage.setItem(LS_MY_PARADIGM, text.slice(0, 20_000));
  } catch {
    /* ignore */
  }
}
