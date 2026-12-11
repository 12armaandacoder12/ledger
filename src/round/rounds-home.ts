/**
 * The Rounds section on Home: your saved and judged rounds, searchable across
 * every flow, with your record, your most-run positions, and one click to
 * reopen a round.
 */

import {
  listRounds,
  recordVsOpponent,
  recordWithJudge,
  removeRound,
  searchRounds,
  topArguments,
  type RoundEntry,
} from './rounds-library.js';

export interface RoundsSectionHooks {
  /** Reopen a round saved at `path`; resolves false when the file is gone. */
  openRound(path: string, name: string): Promise<boolean>;
}

export function roundTitle(r: RoundEntry): string {
  if (r.mode === 'judge') {
    const who = [r.affName || 'Aff', r.negName || 'Neg'].join(' vs ');
    return [r.tournament, r.round && (/^\d+$/.test(r.round) ? `R${r.round}` : r.round), who].filter(Boolean).join(' · ');
  }
  const side = r.side === 'aff' ? 'Aff' : r.side === 'neg' ? 'Neg' : '';
  return (
    [r.tournament, r.round && (/^\d+$/.test(r.round) ? `R${r.round}` : r.round), r.opponent && `vs ${r.opponent}`, side && `(${side})`]
      .filter(Boolean)
      .join(' · ') || r.fileName.replace(/\.ledger$/i, '')
  );
}

function resultLabel(r: RoundEntry): string {
  if (r.mode === 'judge') return r.decision === 'aff' ? 'Aff win' : r.decision === 'neg' ? 'Neg win' : 'Judged';
  return r.result || '';
}

export class RoundsSection {
  readonly el: HTMLElement;
  private list: HTMLElement;
  private stats: HTMLElement;
  private search: HTMLInputElement;
  private hooks: RoundsSectionHooks;

  constructor(hooks: RoundsSectionHooks) {
    this.hooks = hooks;
    this.el = document.createElement('section');
    this.el.className = 'pmd-home-recents-section ldg-home-rounds';
    const header = document.createElement('div');
    header.className = 'pmd-home-recents-header';
    const title = document.createElement('h2');
    title.className = 'pmd-home-section-title';
    title.textContent = 'Rounds';
    this.search = document.createElement('input');
    this.search.type = 'search';
    this.search.className = 'ldg-home-rounds-search';
    this.search.placeholder = 'Search every flow: opponent, judge, argument…';
    this.search.setAttribute('aria-label', 'Search your rounds');
    this.search.addEventListener('input', () => this.render());
    header.append(title, this.search);
    this.stats = document.createElement('p');
    this.stats.className = 'ldg-home-rounds-stats';
    this.list = document.createElement('div');
    this.list.className = 'pmd-home-recents ldg-home-rounds-list';
    this.el.append(header, this.stats, this.list);
  }

  render(): void {
    const all = listRounds();
    this.el.hidden = all.length === 0;
    if (all.length === 0) return;
    const mine = all.filter((r) => r.mode !== 'judge');
    const wins = mine.filter((r) => r.result === 'W').length;
    const losses = mine.filter((r) => r.result === 'L').length;
    const judged = all.length - mine.length;
    const top = topArguments(mine);
    const bits: string[] = [];
    if (wins + losses) bits.push(`Record ${wins}–${losses}`);
    if (judged) bits.push(`${judged} judged`);
    if (top.length) bits.push(`Most run: ${top.map((t) => t.name).join(', ')}`);
    this.stats.textContent = bits.join(' · ');
    this.stats.hidden = bits.length === 0;

    const q = this.search.value.trim();
    const shown = searchRounds(q, all).slice(0, q ? 30 : 8);
    this.list.replaceChildren();
    if (shown.length === 0) {
      const p = document.createElement('p');
      p.className = 'pmd-home-recents-empty';
      p.textContent = 'No rounds match.';
      this.list.append(p);
      return;
    }
    for (const r of shown) this.list.append(this.row(r, all));
  }

  private row(r: RoundEntry, all: RoundEntry[]): HTMLElement {
    const row = document.createElement('div');
    row.className = 'ldg-home-round';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'pmd-home-recent ldg-home-round-open';
    const res = resultLabel(r);
    const chip = document.createElement('span');
    chip.className = 'pmd-home-recent-format ldg-home-round-result';
    chip.textContent = res || '·';
    if (r.result) chip.dataset['result'] = r.result;
    const name = document.createElement('span');
    name.className = 'pmd-home-recent-name';
    name.textContent = roundTitle(r);
    const meta = document.createElement('span');
    meta.className = 'pmd-home-recent-path';
    const extra: string[] = [];
    if (r.date) extra.push(r.date);
    if (r.mode !== 'judge') {
      if (r.judge) extra.push(`Judge: ${r.judge}`);
      const vs = r.opponent ? recordVsOpponent(r.opponent, all) : null;
      if (vs && vs.rounds.length > 1) extra.push(`vs them ${vs.wins}–${vs.losses}`);
      const wj = r.judge ? recordWithJudge(r.judge.split(/[,;]/)[0]!.trim(), all) : null;
      if (wj && wj.rounds.length > 1) extra.push(`with this judge ${wj.wins}–${wj.losses}`);
    }
    if (!r.path) extra.push('not saved to a file');
    meta.textContent = extra.join(' · ');
    open.append(chip, name, meta);
    open.title = r.path ? `Open ${r.fileName}` : 'This round was never saved to a file, so it can’t be reopened';
    open.disabled = !r.path;
    open.addEventListener('click', async () => {
      if (!r.path) return;
      const ok = await this.hooks.openRound(r.path, r.fileName);
      if (!ok) {
        open.title = 'File not found (moved or deleted)';
        meta.textContent = `${meta.textContent} · file not found`;
      }
    });
    const forget = document.createElement('button');
    forget.type = 'button';
    forget.className = 'pmd-home-session-forget ldg-home-round-forget';
    forget.textContent = '×';
    forget.title = 'Remove from this list (the file stays on disk)';
    forget.setAttribute('aria-label', `Remove ${roundTitle(r)} from the list`);
    forget.addEventListener('click', () => {
      removeRound(r.key);
      this.render();
    });
    row.append(open, forget);
    return row;
  }
}
