// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PRELIM = readFileSync(resolve(__dirname, 'fixtures', 'pairings-prelim.html'), 'utf8');
const CONGRESS = readFileSync(resolve(__dirname, 'fixtures', 'pairings-congress.html'), 'utf8');
const JUDGE = readFileSync(resolve(__dirname, 'fixtures', 'judge-record.html'), 'utf8');
const LOGIN_URL = 'https://www.tabroom.com/user/login/login.mhtml';

const tabroomFetch = vi.fn();
const openExternal = vi.fn(async () => undefined);
vi.mock('../../src/editor/host/index.js', () => ({
  getHost: () => ({ tabroomFetch }),
  getElectronHost: () => ({ openExternal }),
}));

const panel = await import('../../src/round/tabroom-panel');

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
  tabroomFetch.mockReset();
  openExternal.mockClear();
});
afterEach(() => panel.closeParadigm());

describe('openTabroomSetup', () => {
  it('loads a pairings link, picks the entry, and fills round info', async () => {
    tabroomFetch.mockImplementation(async (url: string) => {
      if (url.includes('postings/round.mhtml')) return { ok: true, status: 200, url, html: PRELIM };
      return { ok: false, error: 'http', status: 404, message: 'no' };
    });
    const onFill = vi.fn();
    const done = panel.openTabroomSetup(onFill);
    const input = document.querySelector<HTMLInputElement>('.ldg-tr-input')!;
    input.value = 'https://www.tabroom.com/index/tourn/postings/round.mhtml?tourn_id=40811&round_id=1545946';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    await flush();
    expect(tabroomFetch).toHaveBeenCalledWith(
      'https://www.tabroom.com/index/tourn/postings/round.mhtml?tourn_id=40811&round_id=1545946',
    );
    const selects = document.querySelectorAll<HTMLSelectElement>('.ldg-tr-picks select');
    expect(selects[0]!.selectedOptions[0]!.textContent).toBe('Varsity LD');
    expect(selects[1]!.selectedOptions[0]!.textContent).toBe('VLD Round 3');
    const entry = selects[2]!;
    entry.value = 'Harrison KT';
    entry.dispatchEvent(new Event('change'));
    expect(document.querySelector('.ldg-tr-preview')!.textContent).toContain('Ridge GH');
    document.querySelector<HTMLFormElement>('.ldg-tr-dialog')!.requestSubmit();
    const fill = await done;
    expect(fill?.info).toEqual({
      tournament: 'Princeton Classic',
      round: '3',
      side: 'neg',
      opponent: 'Ridge GH',
      judge: 'Logan Brook',
    });
    expect(fill?.room).toBe('Aaron Burr Hall 209');
    expect(onFill).toHaveBeenCalledWith(fill);
    expect(localStorage.getItem(panel.LS_ENTRY)).toBe('Harrison KT');
    expect(panel.getJudgeNotes('Logan Brook').tabroomUrl).toContain('judge_id=2966552');
    expect(document.querySelector('.ldg-tr-overlay')).toBeNull();
  });

  it('from a bare tournament link that lands on Congress, jumps to the LD event', async () => {
    tabroomFetch.mockImplementation(async (url: string) => {
      if (url.includes('postings/index.mhtml')) return { ok: true, status: 200, url: url.replace('index.mhtml', 'round.mhtml'), html: CONGRESS };
      if (url.includes('round_id=1545954')) return { ok: true, status: 200, url, html: PRELIM };
      return { ok: false, error: 'http', status: 404, message: 'no' };
    });
    const done = panel.openTabroomSetup(() => undefined);
    const input = document.querySelector<HTMLInputElement>('.ldg-tr-input')!;
    input.value = 'https://www.tabroom.com/index/tourn/index.mhtml?tourn_id=40811';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    for (let i = 0; i < 6; i++) await flush();
    expect(tabroomFetch.mock.calls.map((c) => c[0])).toEqual([
      'https://www.tabroom.com/index/tourn/postings/index.mhtml?tourn_id=40811',
      'https://www.tabroom.com/index/tourn/postings/round.mhtml?tourn_id=40811&round_id=1545954',
    ]);
    expect(document.querySelector('.ldg-tr-picks')!.hasAttribute('hidden')).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await done;
  });

  it('shows the error and "Open on Tabroom" when loading fails', async () => {
    tabroomFetch.mockResolvedValue({ ok: false, error: 'timeout', message: 'Tabroom didn’t answer in time.' });
    const done = panel.openTabroomSetup(() => undefined);
    const input = document.querySelector<HTMLInputElement>('.ldg-tr-input')!;
    input.value = 'tabroom.com/index/tourn/index.mhtml?tourn_id=40811';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    await flush();
    expect(document.querySelector('.ldg-tr-status')!.textContent).toContain('didn’t answer');
    const open = document.querySelector<HTMLButtonElement>('.ldg-tr-open')!;
    expect(open.hidden).toBe(false);
    open.click();
    expect(openExternal).toHaveBeenCalledWith(
      'https://www.tabroom.com/index/tourn/postings/index.mhtml?tourn_id=40811',
    );
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(await done).toBeNull();
  });

  it('rejects a non-Tabroom link without fetching', async () => {
    const done = panel.openTabroomSetup(() => undefined);
    const input = document.querySelector<HTMLInputElement>('.ldg-tr-input')!;
    input.value = 'https://example.com/?tourn_id=1';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(tabroomFetch).not.toHaveBeenCalled();
    expect(document.querySelector('.ldg-tr-status')!.textContent).toContain('tabroom.com');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await done;
  });
});

describe('openParadigm', () => {
  it('falls back to paste-in when Tabroom wants a login, caches the paste, shows notes and record', async () => {
    tabroomFetch.mockImplementation(async (url: string) =>
      url.includes('postings/judge.mhtml')
        ? { ok: true, status: 200, url, html: JUDGE }
        : { ok: false, error: 'login-required', message: 'login', url: LOGIN_URL },
    );
    panel.updateJudgeNotes('Logan Brook', {
      notes: 'likes weighing',
      tabroomUrl: 'https://www.tabroom.com/index/tourn/postings/judge.mhtml?judge_id=2966552&tourn_id=40811',
    });
    panel.recordJudgeRound({
      tournament: 'Princeton Classic',
      round: '3',
      side: 'neg',
      opponent: 'Ridge GH',
      judge: 'Logan Brook',
      date: '2026-12-05',
      result: 'W',
      speaks: '',
      notes: '',
      affName: '',
      negName: '',
      decision: '',
      emailChain: '',
      affPoints: '',
      negPoints: '',
    });
    const aside = panel.openParadigm('Logan Brook');
    await flush();
    await flush();
    expect(aside.querySelector<HTMLTextAreaElement>('.ldg-pp-judge-notes')!.value).toBe('likes weighing');
    expect(aside.textContent).toContain('Princeton Classic · R3 · Neg · vs Ridge GH');
    expect(aside.textContent).toContain('CR NORTH');
    expect(aside.textContent).toContain('Aff won');
    expect(aside.textContent).toContain('signed-in users');

    const paste = aside.querySelectorAll<HTMLTextAreaElement>('.ldg-pp-paradigm textarea')[0]!;
    paste.value = 'Tech over truth.';
    Array.from(aside.querySelectorAll('button')).find((b) => b.textContent === 'Save paradigm')!.click();
    expect(panel.getCachedParadigm('Brook, Logan')?.paradigmText).toBe('Tech over truth.');
    expect(aside.querySelector('.ldg-pp-text')!.textContent).toBe('Tech over truth.');

    // Reopening offline uses the cache.
    tabroomFetch.mockResolvedValue({ ok: false, error: 'network', message: 'offline' });
    const again = panel.openParadigm('logan  brook');
    expect(again.querySelector('.ldg-pp-text')!.textContent).toBe('Tech over truth.');
  });

  it('judgeNames splits panels but keeps "Last, First"', () => {
    expect(panel.judgeNames('Taylor Jensen, Devon Carver, Emery Gale')).toHaveLength(3);
    expect(panel.judgeNames('Brook, Logan')).toEqual(['Brook, Logan']);
    expect(panel.judgeNames('')).toEqual([]);
  });
});
