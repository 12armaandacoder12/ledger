/**
 * Ledger round files (.ledger).
 *
 * One file holds a whole round: round info, the flow, and copies of the
 * round's documents (speech docs, opponent docs) in native format. The
 * envelope is gzip'd JSON, the same approach the native document format
 * uses, so it's compact and lossless.
 *
 * Versioned: `formatVersion` lets newer Ledger builds migrate older rounds.
 * Decoding never trusts the input: every field is validated and repaired.
 */

import { gzip, gunzip, isGzip } from '../native/codec.js';
import { createFlow, normalizeFlow, type Flow } from '../flow/model.js';
import { initialProgress, normalizeProgress, type RoundProgress } from './round-flow.js';
import { emptyTimes, normalizeTimes, type RoundTimes } from './in-round.js';

export const ROUND_FORMAT_ID = 'ledger-round';
export const ROUND_FORMAT_VERSION = 1;
export const ROUND_FILE_EXTENSION = 'ledger';

export type Side = 'aff' | 'neg' | '';

export interface RoundInfo {
  tournament: string;
  round: string;
  /** The user's side this round. */
  side: Side;
  opponent: string;
  judge: string;
  /** ISO date (yyyy-mm-dd). */
  date: string;
  result: '' | 'W' | 'L';
  speaks: string;
  notes: string;
  /** Judge mode: the two debaters, and who the judge voted for. */
  affName: string;
  negName: string;
  decision: '' | 'aff' | 'neg';
  /** Email-chain addresses for this round, as typed. */
  emailChain: string;
  /** Judge mode: speaker points and comments for each debater. */
  affPoints: string;
  negPoints: string;
}

/** Judge card tracking: how each card in a debater's doc was read. */
export type CardMark = 'read' | 'unread' | 'clipped';

export type RoundDocRole = 'speech' | 'opponent' | 'other';

export interface RoundDoc {
  /** Stable id within the round (not the editor's session uid). */
  id: string;
  role: RoundDocRole;
  title: string;
  /** Persistent document id (matches cell links), if the doc has one. */
  docId: string | null;
  /** Where the doc lived on disk when the round was saved, if anywhere. */
  path: string | null;
  /** Native document bytes, base64 in the file. */
  bytes: Uint8Array;
}

export interface RoundLayout {
  flowVisible: boolean;
  flowWidth: number;
}

export interface Round {
  info: RoundInfo;
  flow: Flow;
  docs: RoundDoc[];
  layout: RoundLayout;
  /** Where the round is up to (stage, current speech). */
  progress: RoundProgress;
  /** Time used per speech and prep used per side. */
  times: RoundTimes;
  /** Judge card tracking, keyed by the card's tag id. */
  cardMarks: Record<string, CardMark>;
}

interface RoundEnvelope {
  format: typeof ROUND_FORMAT_ID;
  formatVersion: number;
  createdBy: string;
  savedAt: string;
  info: RoundInfo;
  flow: Flow;
  docs: Array<Omit<RoundDoc, 'bytes'> & { bytes: string }>;
  layout: RoundLayout;
  progress?: RoundProgress;
  times?: RoundTimes;
  cardMarks?: Record<string, CardMark>;
}

export function emptyRoundInfo(): RoundInfo {
  return {
    tournament: '',
    round: '',
    side: '',
    opponent: '',
    judge: '',
    date: new Date().toISOString().slice(0, 10),
    result: '',
    speaks: '',
    notes: '',
    affName: '',
    negName: '',
    decision: '',
    emailChain: '',
    affPoints: '',
    negPoints: '',
  };
}

export function createRound(flow: Flow = createFlow()): Round {
  return {
    info: emptyRoundInfo(),
    flow,
    docs: [],
    layout: { flowVisible: true, flowWidth: 520 },
    progress: initialProgress(),
    times: emptyTimes(),
    cardMarks: {},
  };
}

/** Suggested filename, e.g. "Harvard R3 vs Smith (Aff).ledger". */
export function roundFilename(info: RoundInfo): string {
  const parts: string[] = [];
  if (info.tournament.trim()) parts.push(info.tournament.trim());
  if (info.round.trim()) parts.push(/^\d+$/.test(info.round.trim()) ? `R${info.round.trim()}` : info.round.trim());
  if (info.opponent.trim()) parts.push(`vs ${info.opponent.trim()}`);
  else if (info.affName.trim() || info.negName.trim()) {
    parts.push(`${info.affName.trim() || 'Aff'} vs ${info.negName.trim() || 'Neg'}`);
  }
  let name = parts.join(' ') || `Round ${info.date || new Date().toISOString().slice(0, 10)}`;
  if (info.side) name += ` (${info.side === 'aff' ? 'Aff' : 'Neg'})`;
  return `${sanitizeFilename(name)}.${ROUND_FILE_EXTENSION}`;
}

function sanitizeFilename(s: string): string {
  return s.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120);
}

// ── Encode / decode ────────────────────────────────────────────────────

export function encodeRound(round: Round, createdBy = 'Ledger'): Uint8Array {
  const env: RoundEnvelope = {
    format: ROUND_FORMAT_ID,
    formatVersion: ROUND_FORMAT_VERSION,
    createdBy,
    savedAt: new Date().toISOString(),
    info: normalizeInfo(round.info),
    flow: normalizeFlow(round.flow),
    docs: round.docs.map((d) => ({
      id: d.id,
      role: d.role,
      title: d.title,
      docId: d.docId,
      path: d.path,
      bytes: toBase64(d.bytes),
    })),
    layout: normalizeLayout(round.layout),
    progress: normalizeProgress(round.progress),
    times: normalizeTimes(round.times),
    cardMarks: normalizeCardMarks(round.cardMarks),
  };
  return gzip(new TextEncoder().encode(JSON.stringify(env)));
}

export class RoundFileError extends Error {}

export function decodeRound(bytes: Uint8Array): Round {
  let json: string;
  try {
    json = new TextDecoder().decode(isGzip(bytes) ? gunzip(bytes) : bytes);
  } catch {
    throw new RoundFileError('This file is damaged or is not a Ledger round.');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new RoundFileError('This file is damaged or is not a Ledger round.');
  }
  if (!raw || typeof raw !== 'object' || (raw as { format?: unknown }).format !== ROUND_FORMAT_ID) {
    throw new RoundFileError('This is not a Ledger round file.');
  }
  const env = migrate(raw as Partial<RoundEnvelope>);
  if ((env.formatVersion ?? 0) > ROUND_FORMAT_VERSION) {
    throw new RoundFileError('This round was saved by a newer version of Ledger. Update Ledger to open it.');
  }
  let flow: Flow;
  try {
    flow = normalizeFlow(env.flow);
  } catch {
    flow = createFlow();
  }
  const docs: RoundDoc[] = [];
  for (const d of Array.isArray(env.docs) ? env.docs : []) {
    if (!d || typeof d !== 'object' || typeof d.bytes !== 'string') continue;
    let docBytes: Uint8Array;
    try {
      docBytes = fromBase64(d.bytes);
    } catch {
      continue;
    }
    docs.push({
      id: typeof d.id === 'string' && d.id ? d.id : randomId(),
      role: d.role === 'speech' || d.role === 'opponent' ? d.role : 'other',
      title: typeof d.title === 'string' && d.title ? d.title : 'Untitled',
      docId: typeof d.docId === 'string' ? d.docId : null,
      path: typeof d.path === 'string' ? d.path : null,
      bytes: docBytes,
    });
  }
  return {
    info: normalizeInfo(env.info),
    flow,
    docs,
    layout: normalizeLayout(env.layout),
    progress: normalizeProgress(env.progress),
    times: normalizeTimes(env.times),
    cardMarks: normalizeCardMarks(env.cardMarks),
  };
}

export function normalizeCardMarks(raw: unknown): Record<string, CardMark> {
  const out: Record<string, CardMark> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k && k.length <= 100 && (v === 'read' || v === 'unread' || v === 'clipped')) out[k] = v;
  }
  return out;
}

/** Upgrade older envelopes in place. v1 is the first version. */
function migrate(env: Partial<RoundEnvelope>): Partial<RoundEnvelope> {
  return env;
}

export function normalizeInfo(raw: unknown): RoundInfo {
  const base = emptyRoundInfo();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const str = (k: keyof RoundInfo, max = 200): string => (typeof r[k] === 'string' ? (r[k] as string).slice(0, max) : '');
  return {
    tournament: str('tournament'),
    round: str('round'),
    side: r['side'] === 'aff' || r['side'] === 'neg' ? r['side'] : '',
    opponent: str('opponent'),
    judge: str('judge'),
    date: typeof r['date'] === 'string' ? (r['date'] as string).slice(0, 10) : base.date,
    result: r['result'] === 'W' || r['result'] === 'L' ? r['result'] : '',
    speaks: str('speaks', 10),
    notes: str('notes', 20000),
    affName: str('affName'),
    negName: str('negName'),
    decision: r['decision'] === 'aff' || r['decision'] === 'neg' ? r['decision'] : '',
    emailChain: str('emailChain', 2000),
    affPoints: str('affPoints', 10),
    negPoints: str('negPoints', 10),
  };
}

function normalizeLayout(raw: unknown): RoundLayout {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<RoundLayout>;
  const width = Number(r.flowWidth);
  return {
    flowVisible: r.flowVisible !== false,
    flowWidth: Number.isFinite(width) ? Math.max(260, Math.min(1600, width)) : 520,
  };
}

function randomId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function newRoundDocId(): string {
  return randomId();
}

// ── base64 (works in browsers, Electron renderers and Node tests) ────────

export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
