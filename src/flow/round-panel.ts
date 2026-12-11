/**
 * The Round tools panel: a collapsible area under the Round bar.
 *
 *   Debater: Speech (speech fit + answer check), Guide, Review
 *   Judge:   Cards (card tracking), Ballot (RFD builder), Review
 *
 * The panel only renders; everything it needs comes from RoundPanelHost.
 */

import type { FlowItem } from './model.js';
import type { LedgerMode } from './modes.js';
import type { CardMark, RoundInfo } from '../round/round-file.js';
import {
  draftRfd,
  pointsGuide,
  speechFit,
  speechGuide,
  usedLabel,
  type GuideFlavor,
  type RoundReview,
} from '../round/in-round.js';
import type { AnswerCheck, Flow } from './model.js';
import { LD_ROUND, formatClock } from '../round/round-flow.js';
import type { RoundEntry } from '../round/rounds-library.js';

export type PanelTab = 'speech' | 'guide' | 'review' | 'cards' | 'ballot';

export interface PanelCard {
  id: string;
  tag: string;
  cite: string;
}

export interface RoundPanelHost {
  mode(): LedgerMode;
  flow(): Flow;
  info(): RoundInfo;
  /** The speech to check: yours now running, else your next one. */
  speechToCheck(): string | null;
  /** The segment now running (for the guide), or null. */
  currentSpeech(): string | null;
  answerCheck(speech: string): AnswerCheck;
  /** Your speech doc's read time at your speed, or null with no doc. */
  speechReadSeconds(): number | null;
  review(): RoundReview;
  /** "Last time vs Smith: W at Harvard R3", "With this judge: 2–1". */
  scouting(): string[];
  jumpTo(item: FlowItem): void;
  setInfo(patch: Partial<RoundInfo>): void;
  exportReview(): void;
  sendToCoach(): void;
  // Judge
  cardDocs(): Array<{ uid: string; title: string }>;
  cardsOf(uid: string): PanelCard[];
  cardMarks(): Record<string, CardMark>;
  setCardMark(id: string, mark: CardMark | null): void;
  focusCard(uid: string, id: string): void;
  judgedWith(): RoundEntry[];
  pointsHistory(): number[];
  myParadigm(): string;
  setMyParadigm(text: string): void;
  copy(text: string, what: string): void;
}

const TAB_LABELS: Record<PanelTab, string> = {
  speech: 'Speech',
  guide: 'Guide',
  review: 'Review',
  cards: 'Cards',
  ballot: 'Ballot',
};

export class RoundPanel {
  readonly el: HTMLElement;
  private host: RoundPanelHost;
  private tab: PanelTab = 'speech';
  private open = false;
  private guideChecked = new Set<string>();
  private guideSpeech: string | null = null;
  private cardDoc: string | null = null;
  private framework = '';

  constructor(host: RoundPanelHost) {
    this.host = host;
    this.el = document.createElement('section');
    this.el.className = 'ldg-round-panel';
    this.el.setAttribute('aria-label', 'Round tools');
    this.el.hidden = true;
  }

  isOpen(): boolean {
    return this.open;
  }

  tabs(): PanelTab[] {
    return this.host.mode() === 'judge' ? ['cards', 'ballot', 'review'] : ['speech', 'guide', 'review'];
  }

  show(tab?: PanelTab): void {
    const tabs = this.tabs();
    if (tab && tabs.includes(tab)) this.tab = tab;
    else if (!tabs.includes(this.tab)) this.tab = tabs[0]!;
    this.open = true;
    this.el.hidden = false;
    this.render();
  }

  hide(): void {
    this.open = false;
    this.el.hidden = true;
  }

  toggle(tab?: PanelTab): void {
    if (this.open && (!tab || tab === this.tab)) this.hide();
    else this.show(tab);
  }

  /** Re-render if open (e.g. after the flow or round changed). */
  refresh(): void {
    if (this.open) this.render();
  }

  private render(): void {
    const el = this.el;
    // Keep focus and caret in a text box that's being typed in.
    const active = document.activeElement as HTMLElement | null;
    if (active && el.contains(active) && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT') && active.dataset['live'] === '1') return;
    el.replaceChildren();
    const head = div('ldg-rp-head');
    const tabs = div('ldg-rp-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const t of this.tabs()) {
      const b = btn(TAB_LABELS[t], () => this.show(t), 'ldg-rp-tab');
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(t === this.tab));
      tabs.append(b);
    }
    const close = btn('×', () => this.hide(), 'ldg-rp-close');
    close.title = 'Hide round tools';
    close.setAttribute('aria-label', 'Hide round tools');
    head.append(tabs, close);
    const body = div('ldg-rp-body');
    switch (this.tab) {
      case 'speech':
        this.renderSpeech(body);
        break;
      case 'guide':
        this.renderGuide(body);
        break;
      case 'review':
        this.renderReview(body);
        break;
      case 'cards':
        this.renderCards(body);
        break;
      case 'ballot':
        this.renderBallot(body);
        break;
    }
    el.append(head, body);
  }

  // ── Speech: fit + answer check ──

  private renderSpeech(body: HTMLElement): void {
    const speech = this.host.speechToCheck();
    if (!speech) {
      body.append(p('Pick your side in Round info, and Ledger checks your next speech here.', 'ldg-rp-empty'));
      return;
    }
    const seg = LD_ROUND.find((s) => s.id === speech);
    const read = this.host.speechReadSeconds();
    const top = div('ldg-rp-row');
    top.append(strong(speech));
    if (seg && read !== null) {
      const fit = speechFit(read, seg.seconds);
      const f = span(`Speech doc: ${fit.label}`, 'ldg-rp-fit');
      f.dataset['state'] = fit.state;
      f.title = 'Read time of your speech doc at your speed (Settings → Readers), against the speech time';
      top.append(f);
    } else if (seg) {
      top.append(span(`${formatClock(seg.seconds)} speech · no speech doc yet`, 'ldg-rp-muted'));
    }
    top.append(btn('Check again', () => this.render(), 'ldg-btn ldg-rp-mini'));
    body.append(top);
    const scout = this.host.scouting();
    if (scout.length) {
      const sc = div('ldg-rp-scout');
      for (const line of scout) sc.append(p(line, 'ldg-rp-muted'));
      body.append(sc);
    }

    const check = this.host.answerCheck(speech);
    body.append(h('Not answered yet', check.unanswered.length));
    if (check.unanswered.length === 0) body.append(p('Everything of theirs has an answer on the flow.', 'ldg-rp-ok'));
    else body.append(this.itemList(check.unanswered));
    if (check.checkedDoc) {
      body.append(h(`On the flow, not in your doc`, check.notInDoc.length));
      if (check.notInDoc.length === 0) body.append(p(`All your ${speech} answers are in the speech doc.`, 'ldg-rp-ok'));
      else body.append(this.itemList(check.notInDoc, 'Select it and press ` to send it to your doc'));
    }
  }

  private itemList(items: FlowItem[], hint?: string): HTMLElement {
    const ul = document.createElement('ul');
    ul.className = 'ldg-rp-items';
    for (const it of items.slice(0, 60)) {
      const li = document.createElement('li');
      const b = btn('', () => this.host.jumpTo(it), 'ldg-rp-item');
      b.append(span(it.sheetName, 'ldg-rp-where'), span(it.text.replace(/\s+/g, ' '), 'ldg-rp-text'));
      b.title = hint ?? 'Go to it on the flow';
      li.append(b);
      ul.append(li);
    }
    if (items.length > 60) ul.append(p(`…and ${items.length - 60} more`, 'ldg-rp-muted'));
    return ul;
  }

  // ── Guide ──

  private renderGuide(body: HTMLElement): void {
    const speeches = LD_ROUND.map((s) => s.id);
    const current = this.guideSpeech ?? this.host.currentSpeech() ?? this.host.speechToCheck() ?? 'AC';
    const flavor: GuideFlavor = this.host.mode() === 'trad' ? 'trad' : 'circuit';
    const row = div('ldg-rp-row');
    const sel = document.createElement('select');
    sel.className = 'ldg-rp-select';
    sel.setAttribute('aria-label', 'Speech');
    for (const id of speeches) sel.append(new Option(id, id, false, id === current));
    sel.addEventListener('change', () => {
      this.guideSpeech = sel.value;
      this.render();
    });
    row.append(sel, span(flavor === 'trad' ? 'Traditional' : 'Circuit', 'ldg-rp-muted'));
    body.append(row);
    const ul = document.createElement('ul');
    ul.className = 'ldg-rp-guide';
    speechGuide(current, flavor).forEach((line, i) => {
      const key = `${current}:${i}`;
      const li = document.createElement('li');
      const label = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = this.guideChecked.has(key);
      cb.addEventListener('change', () => {
        if (cb.checked) this.guideChecked.add(key);
        else this.guideChecked.delete(key);
      });
      label.append(cb, document.createTextNode(` ${line}`));
      li.append(label);
      ul.append(li);
    });
    body.append(ul);
  }

  // ── Review ──

  private renderReview(body: HTMLElement): void {
    const r = this.host.review();
    const judge = this.host.mode() === 'judge';
    const actions = div('ldg-rp-row');
    actions.append(btn('Export PDF', () => this.host.exportReview(), 'ldg-btn ldg-rp-mini'));
    if (!judge) actions.append(btn('Send to coach', () => this.host.sendToCoach(), 'ldg-btn ldg-rp-mini'));
    body.append(actions);

    body.append(h('Time used'));
    const t = document.createElement('table');
    t.className = 'ldg-rp-times';
    for (const s of r.speeches) {
      const tr = t.insertRow();
      tr.dataset['side'] = s.side;
      tr.insertCell().textContent = s.id;
      const c = tr.insertCell();
      c.textContent = usedLabel(s);
      if (s.used !== null && s.used < s.limit - 20) c.dataset['short'] = '1';
    }
    const pr = t.insertRow();
    pr.insertCell().textContent = 'Prep';
    pr.insertCell().textContent = `Aff ${formatClock(r.prep.aff)} · Neg ${formatClock(r.prep.neg)}`;
    body.append(t);

    const info = this.host.info();
    const dropLabel = (side: 'aff' | 'neg'): string => {
      const name = side === 'aff' ? info.affName : info.negName;
      if (judge || !info.side) return `Dropped by the ${side === 'aff' ? 'Aff' : 'Neg'}${judge && name ? ` (${name})` : ''}`;
      return info.side === side ? 'You dropped' : 'Your opponent dropped';
    };
    const dropAff = dropLabel('aff');
    const dropNeg = dropLabel('neg');
    body.append(h(dropAff, r.dropsBy.aff.length));
    body.append(r.dropsBy.aff.length ? this.itemList(r.dropsBy.aff) : p('Nothing.', 'ldg-rp-muted'));
    body.append(h(dropNeg, r.dropsBy.neg.length));
    body.append(r.dropsBy.neg.length ? this.itemList(r.dropsBy.neg) : p('Nothing.', 'ldg-rp-muted'));

    if (r.notes.length) {
      body.append(h('Notes on the flow', r.notes.length));
      const ul = document.createElement('ul');
      ul.className = 'ldg-rp-items';
      for (const n of r.notes) {
        const li = document.createElement('li');
        const b = btn('', () => this.host.jumpTo(n), 'ldg-rp-item');
        b.append(span(n.text.replace(/\s+/g, ' '), 'ldg-rp-where'), span(n.note, 'ldg-rp-text'));
        li.append(b);
        ul.append(li);
      }
      body.append(ul);
    }
    if (info.notes.trim()) {
      body.append(h(judge ? 'RFD' : 'Notes'));
      body.append(p(info.notes, 'ldg-rp-pre'));
    }
  }

  // ── Judge: cards ──

  private renderCards(body: HTMLElement): void {
    const docs = this.host.cardDocs();
    if (docs.length === 0) {
      body.append(p('Open a debater\'s speech doc (File → Open, or from the email chain) to track which cards were read.', 'ldg-rp-empty'));
      return;
    }
    if (!this.cardDoc || !docs.some((d) => d.uid === this.cardDoc)) this.cardDoc = docs[0]!.uid;
    const row = div('ldg-rp-row');
    const sel = document.createElement('select');
    sel.className = 'ldg-rp-select';
    sel.setAttribute('aria-label', 'Document');
    for (const d of docs) sel.append(new Option(d.title, d.uid, false, d.uid === this.cardDoc));
    sel.addEventListener('change', () => {
      this.cardDoc = sel.value;
      this.render();
    });
    row.append(sel);
    const cards = this.host.cardsOf(this.cardDoc);
    const marks = this.host.cardMarks();
    const count = (m: CardMark) => cards.filter((c) => marks[c.id] === m).length;
    row.append(span(`${count('read')} read · ${count('unread')} not read · ${count('clipped')} clipped?`, 'ldg-rp-muted'));
    row.append(
      btn('Rest read', () => {
        for (const c of cards) if (!marks[c.id]) this.host.setCardMark(c.id, 'read');
        this.render();
      }, 'ldg-btn ldg-rp-mini'),
    );
    body.append(row);
    if (cards.length === 0) {
      body.append(p('No cards in this document.', 'ldg-rp-muted'));
      return;
    }
    const ul = document.createElement('ul');
    ul.className = 'ldg-rp-cards';
    for (const c of cards) {
      const li = document.createElement('li');
      const mark = marks[c.id] ?? null;
      if (mark) li.dataset['mark'] = mark;
      const tag = btn('', () => this.host.focusCard(this.cardDoc!, c.id), 'ldg-rp-card');
      tag.append(span(c.tag || '(untagged card)', 'ldg-rp-text'));
      if (c.cite) tag.append(span(c.cite, 'ldg-rp-where'));
      const set = (m: CardMark) => () => {
        this.host.setCardMark(c.id, mark === m ? null : m);
        this.render();
      };
      const group = div('ldg-rp-marks');
      const mk = (label: string, m: CardMark, title: string) => {
        const b = btn(label, set(m), 'ldg-rp-mark');
        b.title = title;
        b.setAttribute('aria-pressed', String(mark === m));
        return b;
      };
      group.append(mk('Read', 'read', 'Read in full'), mk('Not read', 'unread', 'Not read'), mk('Clipped?', 'clipped', 'Possibly clipped'));
      li.append(tag, group);
      ul.append(li);
    }
    body.append(ul);
  }

  // ── Judge: ballot ──

  private renderBallot(body: HTMLElement): void {
    const info = this.host.info();
    const aff = info.affName || 'Aff';
    const neg = info.negName || 'Neg';

    body.append(h('Decision'));
    const dec = div('ldg-rp-row');
    for (const [v, label] of [
      ['aff', info.affName ? `Aff: ${info.affName}` : 'Aff wins'],
      ['neg', info.negName ? `Neg: ${info.negName}` : 'Neg wins'],
    ] as const) {
      const b = btn(label, () => this.host.setInfo({ decision: info.decision === v ? '' : v }), 'ldg-btn ldg-rp-choice');
      b.setAttribute('aria-pressed', String(info.decision === v));
      dec.append(b);
    }
    body.append(dec);

    body.append(h('Framework decision'));
    const fw = document.createElement('textarea');
    fw.className = 'ldg-rp-text-in';
    fw.rows = 2;
    fw.dataset['live'] = '1';
    fw.placeholder = 'Which framework you evaluated under, and why';
    fw.value = this.framework;
    fw.addEventListener('input', () => (this.framework = fw.value));
    body.append(fw);

    const reasons = this.reasonItems();
    body.append(h('Reasons from the flow', reasons.length));
    if (reasons.length === 0) body.append(p('Select a cell and press Ctrl+Shift+V to mark it as a reason for decision.', 'ldg-rp-muted'));
    else body.append(this.itemList(reasons));

    body.append(h('Speaker points'));
    const pts = div('ldg-rp-row');
    const ptsInput = (label: string, key: 'affPoints' | 'negPoints') => {
      const wrap = document.createElement('label');
      wrap.className = 'ldg-rp-pts';
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.step = '0.1';
      inp.min = '20';
      inp.max = '30';
      inp.value = info[key];
      inp.dataset['live'] = '1';
      inp.addEventListener('change', () => this.host.setInfo({ [key]: inp.value } as Partial<RoundInfo>));
      wrap.append(document.createTextNode(`${label} `), inp);
      return wrap;
    };
    pts.append(ptsInput(aff, 'affPoints'), ptsInput(neg, 'negPoints'));
    body.append(pts);
    const guide = pointsGuide(this.host.pointsHistory());
    body.append(p(guide ? guide.label : 'Your usual range shows here once you have judged a few rounds.', 'ldg-rp-muted'));

    const past = this.host.judgedWith();
    if (past.length) {
      body.append(h('You judged these debaters before', past.length));
      const ul = document.createElement('ul');
      ul.className = 'ldg-rp-items';
      for (const r of past.slice(0, 8)) {
        const won = r.decision === 'aff' ? r.affName || 'Aff' : r.decision === 'neg' ? r.negName || 'Neg' : '—';
        ul.append(li(`${r.date} ${r.tournament} ${r.round}: ${r.affName || 'Aff'} vs ${r.negName || 'Neg'}, voted for ${won}`));
      }
      body.append(ul);
    }

    body.append(h('RFD'));
    const rfd = document.createElement('textarea');
    rfd.className = 'ldg-rp-text-in ldg-rp-rfd';
    rfd.rows = 9;
    rfd.dataset['live'] = '1';
    rfd.value = info.notes;
    rfd.placeholder = 'Your reason for decision. "Draft RFD" fills in a structure from your marked reasons.';
    rfd.addEventListener('change', () => this.host.setInfo({ notes: rfd.value }));
    body.append(rfd);
    const act = div('ldg-rp-row');
    act.append(
      btn('Draft RFD', () => {
        const draft = draftRfd({ info: this.host.info(), flow: this.host.flow(), framework: this.framework });
        if (rfd.value.trim() && !window.confirm('Replace the RFD you have written with a fresh draft?')) return;
        rfd.value = draft;
        this.host.setInfo({ notes: draft });
      }, 'ldg-btn ldg-rp-mini'),
      btn('Copy RFD', () => {
        this.host.setInfo({ notes: rfd.value });
        this.host.copy(rfd.value, 'RFD');
      }, 'ldg-btn ldg-rp-mini'),
    );
    body.append(act);

    const det = document.createElement('details');
    det.className = 'ldg-rp-paradigm';
    const sum = document.createElement('summary');
    sum.textContent = 'Your paradigm';
    const pt = document.createElement('textarea');
    pt.className = 'ldg-rp-text-in';
    pt.rows = 6;
    pt.dataset['live'] = '1';
    pt.value = this.host.myParadigm();
    pt.placeholder = 'Keep your paradigm here to copy into Tabroom or send to debaters.';
    pt.addEventListener('change', () => this.host.setMyParadigm(pt.value));
    const copyP = btn('Copy paradigm', () => this.host.copy(pt.value, 'Paradigm'), 'ldg-btn ldg-rp-mini');
    det.append(sum, pt, copyP);
    body.append(det);
  }

  private reasonItems(): FlowItem[] {
    const out: FlowItem[] = [];
    for (const s of this.host.flow().sheets)
      s.rows.forEach((row, r) =>
        row.forEach((c, i) => {
          if (c.reason && c.text.trim()) out.push({ sheetId: s.id, sheetName: s.name, row: r, col: i, text: c.text, speech: s.columns[i]!.id });
        }),
      );
    return out;
  }
}

// ── DOM helpers ──

function div(cls: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  return d;
}

function span(text: string, cls: string): HTMLSpanElement {
  const s = document.createElement('span');
  s.className = cls;
  s.textContent = text;
  return s;
}

function strong(text: string): HTMLElement {
  const s = document.createElement('strong');
  s.textContent = text;
  return s;
}

function p(text: string, cls: string): HTMLParagraphElement {
  const e = document.createElement('p');
  e.className = cls;
  e.textContent = text;
  return e;
}

function li(text: string): HTMLLIElement {
  const e = document.createElement('li');
  e.textContent = text;
  return e;
}

function h(text: string, count?: number): HTMLElement {
  const e = document.createElement('h3');
  e.className = 'ldg-rp-h';
  e.textContent = count === undefined ? text : `${text} (${count})`;
  return e;
}

function btn(label: string, onClick: () => void, cls: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = label;
  b.addEventListener('mousedown', (e) => e.stopPropagation());
  b.addEventListener('click', (e) => {
    e.preventDefault();
    onClick();
  });
  return b;
}
