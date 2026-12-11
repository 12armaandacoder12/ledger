/**
 * The Round bar: a thin strip under the flow header that shows where the
 * round is (before / in round / after), the LD speech order with the current
 * speech lit, both sides' prep, and one button for the obvious next step.
 *
 * Pure rendering: it holds no round state. LedgerController owns the state,
 * calls `render()` whenever anything changes, and handles the callbacks.
 */

import { LD_ROUND, formatClock, isMine, type NextStep, type RoundProgress, type RoundStage } from '../round/round-flow.js';
import { MODE_LABELS, type LedgerMode } from './modes.js';

export interface RoundBarState {
  progress: RoundProgress;
  mode: LedgerMode;
  side: 'aff' | 'neg' | '';
  next: NextStep;
  /** Remaining prep, in ms. */
  prep: { aff: number; neg: number };
  /** Which prep clock is running, if any. */
  prepRunning: 'aff' | 'neg' | null;
  result: '' | 'W' | 'L';
  decision: '' | 'aff' | 'neg';
  /** The round's judge field ("" when unknown). */
  judge: string;
  /** Whether the Round tools panel is open. */
  toolsOpen: boolean;
}

export interface RoundBarHost {
  onStage(stage: RoundStage): void;
  onSegment(idx: number): void;
  onPrep(side: 'aff' | 'neg'): void;
  onNext(step: NextStep): void;
  onResult(v: 'W' | 'L'): void;
  onDecision(v: 'aff' | 'neg'): void;
  onDocOut(anchor: HTMLElement): void;
  onMode(): void;
  onTabroom(): void;
  onParadigm(anchor: HTMLElement): void;
  onTools(): void;
}

const STAGES: Array<[RoundStage, string]> = [
  ['before', 'Before'],
  ['during', 'In round'],
  ['after', 'After'],
];

export class RoundBar {
  readonly el: HTMLElement;
  private host: RoundBarHost;
  private last: RoundBarState | null = null;

  constructor(host: RoundBarHost) {
    this.host = host;
    this.el = document.createElement('div');
    this.el.className = 'ldg-round-bar';
    this.el.setAttribute('role', 'region');
    this.el.setAttribute('aria-label', 'Round');
  }

  render(s: RoundBarState): void {
    this.last = s;
    const el = this.el;
    el.replaceChildren();
    el.dataset['stage'] = s.progress.stage;

    // Row 1: stages, mode, doc out
    const top = div('ldg-rb-top');
    const stages = div('ldg-rb-stages');
    stages.setAttribute('role', 'tablist');
    for (const [stage, label] of STAGES) {
      const b = button(label, `Round stage: ${label}`, () => this.host.onStage(stage));
      b.className = 'ldg-rb-stage';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(s.progress.stage === stage));
      stages.append(b);
    }
    const mode = button(MODE_LABELS[s.mode].name.replace('Debater: ', ''), 'Ledger mode (Traditional, Circuit or Judge)', () =>
      this.host.onMode(),
    );
    mode.className = 'ldg-rb-mode';
    top.append(stages, mode);
    const tools = button('Tools', s.mode === 'judge' ? 'Card tracking, ballot and review' : 'Answer check, speech fit, guide and review (Ctrl+Shift+A)', () =>
      this.host.onTools(),
    );
    tools.className = 'ldg-rb-tools';
    tools.setAttribute('aria-pressed', String(s.toolsOpen));
    top.append(tools);
    if (s.mode !== 'judge') {
      if (s.progress.stage === 'before') {
        const tr = button('Tabroom', 'Set up this round from a Tabroom pairings link', () => this.host.onTabroom());
        tr.className = 'ldg-rb-tabroom';
        top.append(tr);
      }
      if (s.judge.trim()) {
        const pp = button('Paradigm', `Judge paradigm and your notes: ${s.judge}`, () => this.host.onParadigm(pp));
        pp.className = 'ldg-rb-paradigm';
        top.append(pp);
      }
      const out = button('Doc out', 'Save the speech doc as .docx for the email chain, or copy the chain', () =>
        this.host.onDocOut(out),
      );
      out.className = 'ldg-rb-docout';
      top.append(out);
    }
    el.append(top);

    // Row 2: the speech order + prep
    const strip = div('ldg-rb-strip');
    LD_ROUND.forEach((seg, i) => {
      const b = button(seg.short, `${seg.id} (${formatClock(seg.seconds)}): start its timer`, () => this.host.onSegment(i));
      b.className = 'ldg-rb-seg';
      b.dataset['side'] = seg.side;
      b.dataset['kind'] = seg.kind;
      if (i === s.progress.current && s.progress.stage === 'during') b.dataset['state'] = 'current';
      else if (s.progress.done.includes(i)) b.dataset['state'] = 'done';
      if (isMine(seg, s.side, s.mode)) b.dataset['mine'] = 'true';
      strip.append(b);
    });
    const prep = div('ldg-rb-prep');
    for (const side of ['aff', 'neg'] as const) {
      const running = s.prepRunning === side;
      const b = button(
        `${side === 'aff' ? 'Aff' : 'Neg'} prep ${formatClock(Math.ceil(s.prep[side] / 1000))}`,
        running ? 'Pause prep' : `Run ${side === 'aff' ? 'Aff' : 'Neg'} prep`,
        () => this.host.onPrep(side),
      );
      b.className = 'ldg-rb-prepbtn';
      b.dataset['side'] = side;
      if (running) b.dataset['running'] = 'true';
      prep.append(b);
    }
    strip.append(prep);
    el.append(strip);

    // Row 3: next step (+ result / decision after the round)
    const bottom = div('ldg-rb-bottom');
    if (s.next.action !== 'none') {
      const next = button(s.next.label, 'Do the next step', () => this.host.onNext(s.next));
      next.className = 'ldg-rb-next';
      bottom.append(next);
    } else {
      const done = div('ldg-rb-done');
      done.textContent = s.next.label;
      bottom.append(done);
    }
    if (s.progress.stage === 'after') {
      const group = div('ldg-rb-choice');
      if (s.mode === 'judge') {
        for (const [v, label] of [['aff', 'Aff wins'], ['neg', 'Neg wins']] as const) {
          const b = button(label, `Decision: ${label}`, () => this.host.onDecision(v));
          b.setAttribute('aria-pressed', String(s.decision === v));
          b.dataset['side'] = v;
          group.append(b);
        }
      } else {
        for (const [v, label] of [['W', 'Won'], ['L', 'Lost']] as const) {
          const b = button(label, `Result: ${label}`, () => this.host.onResult(v));
          b.setAttribute('aria-pressed', String(s.result === v));
          group.append(b);
        }
      }
      bottom.append(group);
    }
    el.append(bottom);
  }

  /** Cheap refresh for ticking prep clocks. */
  updatePrep(prep: { aff: number; neg: number }, running: 'aff' | 'neg' | null): void {
    if (!this.last) return;
    this.render({ ...this.last, prep, prepRunning: running });
  }
}

function div(cls: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  return d;
}

function button(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}
