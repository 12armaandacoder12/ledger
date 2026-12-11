/**
 * Ledger in-round content: speech guides, speech fit, the judge's ballot and
 * RFD draft, the post-round review, and disclosure text.
 *
 * Everything here is plain data in, plain data out (no DOM), so it's tested
 * directly and the UI just renders it.
 */

import type { Node as PMNode } from 'prosemirror-model';
import { findDrops, reasonCells, notedCells, type Flow, type FlowItem } from '../flow/model.js';
import { LD_ROUND, formatClock, type RoundProgress } from './round-flow.js';
import type { RoundInfo } from './round-file.js';

// ── Speech guides ──────────────────────────────────────────────────────

export type GuideFlavor = 'trad' | 'circuit';

/** A short checklist for each LD speech, in trad and circuit flavours. */
const GUIDES: Record<string, Record<GuideFlavor, string[]>> = {
  AC: {
    trad: [
      'State the resolution and define key terms',
      'Value and criterion, and why the criterion is the best way to reach the value',
      'Contentions, each linked back to the criterion',
      'Finish with a clear reason to affirm',
    ],
    circuit: [
      'Framework: standard, its justifications, and any spikes',
      'Advocacy or plan text (if you run one)',
      'Contentions or offense, with impacts tied to the framework',
      'Underviews and theory spikes last',
    ],
  },
  'CX of AC': {
    trad: [
      'Pin down the value and criterion',
      'Ask how each contention links to the criterion',
      'Get admissions you will use in the NC',
    ],
    circuit: [
      'Clarify the standard and what counts as offense under it',
      'Check spikes and any interps you might answer',
      'Ask for the speech doc if you don\'t have it',
    ],
  },
  NC: {
    trad: [
      'Your value and criterion, or why theirs favours you',
      'Your contentions (offense)',
      'Go down the AC: answer every contention',
      'Weigh: why the neg wins under the framework',
    ],
    circuit: [
      'Off-case positions first: T, theory, K, CP, DA',
      'Framework clash or a counter-standard',
      'Case answers, page by page',
      'Signpost every page so the judge can flow it',
    ],
  },
  'CX of NC': {
    trad: [
      'Find the weakest NC argument and get an admission',
      'Ask how their contentions link to the criterion',
    ],
    circuit: [
      'Clarify the status of each off-case position',
      'Check the NC framework and what it excludes',
      'Ask which arguments are conditional',
    ],
  },
  '1AR': {
    trad: [
      'Answer the NC framework, or explain why yours still wins',
      'Answer each NC contention briefly',
      'Extend your best contention and its impact',
      'Weigh before you sit down',
    ],
    circuit: [
      'Answer theory and T first if they were read',
      'Framework: extend your standard or answer theirs',
      'Answer each off-case position, then extend your offense',
      'Be efficient: this is the hardest time skew',
    ],
  },
  NR: {
    trad: [
      'Pick your best one or two arguments and go deep',
      'Show what the aff dropped in the 1AR',
      'Weigh: why your impacts matter more',
      'Give the judge clear voting issues',
    ],
    circuit: [
      'Collapse to the best layer and explain why it comes first',
      'Extend dropped arguments, with their warrants',
      'Answer the 1AR on that layer line by line',
      'Write the ballot for the judge',
    ],
  },
  '2AR': {
    trad: [
      'Give two or three voting issues',
      'Extend the arguments that win them',
      'Answer the NR\'s main voting issues',
      'Explain why the aff is the better choice overall',
    ],
    circuit: [
      'Collapse to one layer and explain why it comes first',
      'Extend your winning argument with its warrant',
      'Answer what the NR collapsed to',
      'Weigh and write the ballot',
    ],
  },
};

export function speechGuide(speech: string, flavor: GuideFlavor): string[] {
  return GUIDES[speech]?.[flavor] ?? [];
}

// ── Speech fit ─────────────────────────────────────────────────────────

export interface SpeechFit {
  /** Estimated seconds to read the doc at your speed. */
  readSeconds: number;
  limitSeconds: number;
  /** "3:50 of 4:00". */
  label: string;
  state: 'fits' | 'tight' | 'over';
}

/** Read time against the speech limit. "Tight" is within 10 seconds. */
export function speechFit(readSeconds: number, limitSeconds: number): SpeechFit {
  const r = Math.max(0, Math.round(readSeconds));
  const state = r > limitSeconds ? 'over' : r > limitSeconds - 10 ? 'tight' : 'fits';
  return { readSeconds: r, limitSeconds, label: `${formatClock(r)} of ${formatClock(limitSeconds)}`, state };
}

// ── Time used ──────────────────────────────────────────────────────────

/** Seconds used per segment and prep used per side, kept with the round. */
export interface RoundTimes {
  /** Segment index (as a string key) → seconds used. */
  speeches: Record<string, number>;
  prep: { aff: number; neg: number };
}

export function emptyTimes(): RoundTimes {
  return { speeches: {}, prep: { aff: 0, neg: 0 } };
}

export function normalizeTimes(raw: unknown): RoundTimes {
  const out = emptyTimes();
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Partial<RoundTimes>;
  if (r.speeches && typeof r.speeches === 'object') {
    for (const [k, v] of Object.entries(r.speeches)) {
      const i = Number(k);
      if (Number.isInteger(i) && i >= 0 && i < LD_ROUND.length && Number.isFinite(v) && v >= 0) {
        out.speeches[String(i)] = Math.min(Math.round(v), 3600);
      }
    }
  }
  for (const side of ['aff', 'neg'] as const) {
    const v = Number(r.prep?.[side]);
    if (Number.isFinite(v) && v >= 0) out.prep[side] = Math.min(Math.round(v), 3600);
  }
  return out;
}

// ── Judge: ballot and RFD ──────────────────────────────────────────────

export interface BallotInput {
  info: RoundInfo;
  flow: Flow;
  /** The judge's own words on the framework decision (optional). */
  framework?: string;
}

function itemLine(i: FlowItem): string {
  const where = i.sheetName && i.sheetName !== i.speech ? `${i.sheetName}, ${i.speech}` : i.speech;
  return `${i.text.replace(/\s+/g, ' ').trim()} (${where})`;
}

/**
 * A structured RFD draft from the judge's marked reasons. The judge edits it;
 * placeholders in [brackets] mark what only the judge can write.
 */
export function draftRfd({ info, flow, framework }: BallotInput): string {
  const aff = info.affName.trim() || 'the Aff';
  const neg = info.negName.trim() || 'the Neg';
  const winner = info.decision === 'aff' ? `the Aff (${aff})` : info.decision === 'neg' ? `the Neg (${neg})` : '[Aff or Neg]';
  const reasons = reasonCells(flow);
  const lines: string[] = [];
  lines.push(`Decision: I vote for ${winner}.`);
  lines.push('');
  lines.push(`Framework: ${framework?.trim() || '[Which framework you evaluated under, and why]'}`);
  lines.push('');
  lines.push('Reasons for decision:');
  if (reasons.length === 0) lines.push('1. [The argument that decided the round, and why it outweighs]');
  else reasons.forEach((r, i) => lines.push(`${i + 1}. ${itemLine(r)}: [why this mattered]`));
  lines.push('');
  lines.push(`Comments for ${aff}:`);
  lines.push('- [What worked, and one thing to improve]');
  lines.push('');
  lines.push(`Comments for ${neg}:`);
  lines.push('- [What worked, and one thing to improve]');
  return lines.join('\n');
}

export interface PointsGuide {
  count: number;
  min: number;
  max: number;
  avg: number;
  label: string;
}

/** Your own usual speaker-point range, from the points you gave before. */
export function pointsGuide(history: number[]): PointsGuide | null {
  const pts = history.filter((p) => Number.isFinite(p) && p > 0 && p <= 30);
  if (pts.length === 0) return null;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const avg = Math.round((pts.reduce((a, b) => a + b, 0) / pts.length) * 10) / 10;
  return {
    count: pts.length,
    min,
    max,
    avg,
    label: `Your range over ${pts.length} speaker${pts.length === 1 ? '' : 's'}: ${min}–${max}, average ${avg}`,
  };
}

// ── Post-round review ──────────────────────────────────────────────────

export interface ReviewSpeech {
  id: string;
  side: 'aff' | 'neg';
  limit: number;
  used: number | null;
}

export interface RoundReview {
  speeches: ReviewSpeech[];
  prep: { aff: number; neg: number };
  /** Arguments left unanswered, by the side that dropped them. */
  dropsBy: { aff: FlowItem[]; neg: FlowItem[] };
  notes: Array<FlowItem & { note: string }>;
  reasons: FlowItem[];
}

export function buildReview(flow: Flow, times: RoundTimes): RoundReview {
  const speeches = LD_ROUND.map((seg, i) => ({
    id: seg.id,
    side: seg.side,
    limit: seg.seconds,
    used: times.speeches[String(i)] ?? null,
  }));
  const dropsBy: RoundReview['dropsBy'] = { aff: [], neg: [] };
  for (const d of findDrops(flow)) {
    const sheet = flow.sheets.find((s) => s.id === d.sheetId);
    const col = sheet?.columns[d.col];
    if (!sheet || !col) continue;
    // A neg argument left unanswered was dropped by the aff, and vice versa.
    const item: FlowItem = { sheetId: d.sheetId, sheetName: d.sheetName, row: d.row, col: d.col, text: d.text, speech: col.id };
    dropsBy[col.side === 'neg' ? 'aff' : 'neg'].push(item);
  }
  return { speeches, prep: { ...times.prep }, dropsBy, notes: notedCells(flow), reasons: reasonCells(flow) };
}

// ── Disclosure ─────────────────────────────────────────────────────────

export interface DisclosedCard {
  tag: string;
  cite: string;
}

/** Tags and cites of every card in a CardMirror document. */
export function cardsOf(doc: PMNode): DisclosedCard[] {
  const out: DisclosedCard[] = [];
  doc.descendants((node) => {
    if (node.type.name !== 'card') return true;
    let tag = '';
    let cite = '';
    node.forEach((child) => {
      if (child.type.name === 'tag' && !tag) tag = child.textContent.trim();
      else if (child.type.name === 'cite_paragraph' && !cite) cite = child.textContent.trim();
    });
    if (tag || cite) out.push({ tag, cite });
    return false;
  });
  return out;
}

export interface DisclosureDoc {
  /** Speech name, e.g. "1AC" or "NC". */
  speech: string;
  cards: DisclosedCard[];
}

/** The round report line(s) for the caselist. */
export function roundReport(info: RoundInfo, docs: DisclosureDoc[]): string {
  const head = [info.tournament, info.round && `Round ${info.round}`, info.opponent && `vs ${info.opponent}`, info.side && (info.side === 'aff' ? 'Aff' : 'Neg'), info.judge && `Judge: ${info.judge}`]
    .filter(Boolean)
    .join(' · ');
  const lines = [head || 'Round report'];
  for (const d of docs) {
    const tags = d.cards.map((c) => c.tag).filter(Boolean);
    lines.push(`${d.speech}: ${tags.length ? tags.join('; ') : '(no cards)'}`);
  }
  return lines.join('\n');
}

/** Cites for the caselist: each card's tag and cite, grouped by speech. */
export function citesText(docs: DisclosureDoc[]): string {
  const blocks: string[] = [];
  for (const d of docs) {
    if (d.cards.length === 0) continue;
    blocks.push(`== ${d.speech} ==`);
    for (const c of d.cards) blocks.push([c.tag, c.cite].filter(Boolean).join('\n'), '');
  }
  return blocks.join('\n').trim();
}

/** "3:50" for a used time, or "—" when the speech wasn't timed. */
export function usedLabel(s: ReviewSpeech): string {
  return s.used === null ? '—' : `${formatClock(s.used)} / ${formatClock(s.limit)}`;
}

export type { RoundProgress };
