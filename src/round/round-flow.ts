/**
 * The Round as one connected workflow.
 *
 * A round moves through three stages: before → during → after. During the
 * round, the timer drives everything: starting a timer that matches the next
 * LD speech (or CX) makes that segment current. This module is pure logic,
 * with no DOM, so it's unit-tested on its own; `src/flow/integration.ts`
 * renders it as the Round bar and wires it to the timer and the docs.
 */

import type { LedgerMode } from '../flow/modes.js';

export type RoundStage = 'before' | 'during' | 'after';
export type SegmentKind = 'speech' | 'cx';

export interface Segment {
  /** Matches the flow column id ("AC", "1AR", "CX of AC"…). */
  id: string;
  /** Short label for the Round bar. */
  short: string;
  kind: SegmentKind;
  /** For a speech: who gives it. For CX: who asks the questions. */
  side: 'aff' | 'neg';
  seconds: number;
}

/** The order of an LD round. */
export const LD_ROUND: readonly Segment[] = [
  { id: 'AC', short: 'AC', kind: 'speech', side: 'aff', seconds: 6 * 60 },
  { id: 'CX of AC', short: 'CX', kind: 'cx', side: 'neg', seconds: 3 * 60 },
  { id: 'NC', short: 'NC', kind: 'speech', side: 'neg', seconds: 7 * 60 },
  { id: 'CX of NC', short: 'CX', kind: 'cx', side: 'aff', seconds: 3 * 60 },
  { id: '1AR', short: '1AR', kind: 'speech', side: 'aff', seconds: 4 * 60 },
  { id: 'NR', short: 'NR', kind: 'speech', side: 'neg', seconds: 6 * 60 },
  { id: '2AR', short: '2AR', kind: 'speech', side: 'aff', seconds: 3 * 60 },
];

export const LD_PREP_MINUTES = 4;

export interface RoundProgress {
  stage: RoundStage;
  /** Index into LD_ROUND of the segment now running or last run; -1 before any. */
  current: number;
  /** Indexes of segments that have started at least once. */
  done: number[];
}

export function initialProgress(): RoundProgress {
  return { stage: 'before', current: -1, done: [] };
}

export function normalizeProgress(raw: unknown): RoundProgress {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<RoundProgress>;
  const stage: RoundStage = p.stage === 'during' || p.stage === 'after' ? p.stage : 'before';
  const current = Number.isInteger(p.current) && p.current! >= -1 && p.current! < LD_ROUND.length ? p.current! : -1;
  const done = Array.isArray(p.done)
    ? [...new Set(p.done.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < LD_ROUND.length))].sort((a, b) => a - b)
    : [];
  return { stage, current, done };
}

/**
 * Which segment a timer of `seconds` most likely is. Prefers the next
 * segment in order, then the first later one with that length, then any
 * earlier one (re-timing a speech). Both CX periods are 3:00 and so is the
 * 2AR, so order is what tells them apart. Returns -1 for no match.
 */
export function identifySegment(seconds: number, p: RoundProgress): number {
  const next = p.current + 1;
  const matches = (i: number) => LD_ROUND[i]!.seconds === seconds;
  if (next < LD_ROUND.length && matches(next)) return next;
  for (let i = next + 1; i < LD_ROUND.length; i++) if (matches(i)) return i;
  for (let i = Math.min(next - 1, LD_ROUND.length - 1); i >= 0; i--) if (matches(i)) return i;
  return -1;
}

/** Mark a segment as started. Moves the round into (or back to) "during". */
export function startSegment(p: RoundProgress, idx: number): RoundProgress {
  if (idx < 0 || idx >= LD_ROUND.length) return p;
  const done = p.done.includes(idx) ? p.done : [...p.done, idx].sort((a, b) => a - b);
  return { stage: 'during', current: idx, done };
}

/** The final speech finished (or the user said the round is over). */
export function finishRound(p: RoundProgress): RoundProgress {
  return { ...p, stage: 'after' };
}

export function reopenRound(p: RoundProgress): RoundProgress {
  return { ...p, stage: p.current >= 0 ? 'during' : 'before' };
}

/** The segment after the current one, or null when the round is over. */
export function nextSegment(p: RoundProgress): Segment | null {
  return LD_ROUND[p.current + 1] ?? null;
}

/** Is this segment the user's own (their speech, or their turn to ask in CX)? */
export function isMine(seg: Segment, side: 'aff' | 'neg' | '', mode: LedgerMode): boolean {
  if (mode === 'judge' || !side) return false;
  return seg.side === side;
}

export function formatClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** What the Round bar suggests next. `action` names what the button does. */
export interface NextStep {
  label: string;
  action:
    | 'info'
    | 'side'
    | 'preflow'
    | 'start-segment'
    | 'finish'
    | 'result'
    | 'decision'
    | 'save'
    | 'none';
  /** For start-segment: which segment. */
  segment?: number;
}

export interface StepContext {
  mode: LedgerMode;
  info: {
    tournament: string;
    round: string;
    side: 'aff' | 'neg' | '';
    opponent: string;
    judge: string;
    result: string;
    affName: string;
    negName: string;
    decision: string;
  };
  hasOpponentDoc: boolean;
  saved: boolean;
}

/** The single most useful next step for where the round is. */
export function nextStep(p: RoundProgress, ctx: StepContext): NextStep {
  const { info, mode } = ctx;
  if (p.stage === 'before') {
    if (!info.opponent && !info.tournament && !info.round && !info.affName && !info.negName) {
      return { label: mode === 'judge' ? 'Add the debaters and round' : 'Add round info', action: 'info' };
    }
    if (mode !== 'judge' && !info.side) return { label: 'Pick your side', action: 'side' };
    if (mode === 'circuit' && !ctx.hasOpponentDoc && info.opponent) {
      return { label: "Pre-flow their case (open their doc, then Flow whole doc)", action: 'preflow' };
    }
    return { label: `Start the AC (${formatClock(LD_ROUND[0]!.seconds)})`, action: 'start-segment', segment: 0 };
  }
  if (p.stage === 'during') {
    const next = nextSegment(p);
    if (!next) return { label: 'Round over: record the decision', action: 'finish' };
    const who =
      next.kind === 'cx'
        ? isMine(next, info.side, mode)
          ? 'your CX'
          : 'their CX'
        : isMine(next, info.side, mode)
          ? 'your speech'
          : mode === 'judge' || !info.side
            ? ''
            : 'their speech';
    return {
      label: `Start ${next.id} (${formatClock(next.seconds)})${who ? `, ${who}` : ''}`,
      action: 'start-segment',
      segment: p.current + 1,
    };
  }
  // after
  if (mode === 'judge') {
    if (!info.decision) return { label: 'Record your decision', action: 'decision' };
  } else if (!info.result) {
    return { label: 'Record the result', action: 'result' };
  }
  if (!ctx.saved) return { label: 'Save the round', action: 'save' };
  return { label: 'Round saved', action: 'none' };
}
