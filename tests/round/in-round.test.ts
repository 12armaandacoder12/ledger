// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { FlowStore, answerCheck, createFlow, reasonCells } from '../../src/flow/model';
import {
  buildReview,
  cardsOf,
  citesText,
  draftRfd,
  normalizeTimes,
  pointsGuide,
  roundReport,
  speechFit,
  speechGuide,
} from '../../src/round/in-round';
import { createRound, decodeRound, emptyRoundInfo, encodeRound } from '../../src/round/round-file';
import {
  entryFor,
  listRounds,
  pointsHistory,
  recordVsOpponent,
  recordWithJudge,
  removeRound,
  searchRounds,
  topArguments,
  upsertRound,
} from '../../src/round/rounds-library';
import { caselistRoot, caselistUrlFor, isTeamPage, rememberPage, speechFromTitle } from '../../src/round/caselist';
import { isAllowedCaselistUrl, safeDocName } from '../../apps/desktop/src/caselist-window';

function store() {
  const s = new FlowStore(createFlow());
  const f = s.get();
  return { s, ac: f.sheets[0]!.id, nc: f.sheets[1]!.id };
}

describe('flow marks and moves', () => {
  it('extends into a later column with an arrow, keeping the link', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 0, col: 0 }, 'Util is the standard');
    s.updateCells([{ sheetId: ac, row: 0, col: 0 }], (c) => {
      c.link = { docId: 'd1', headingId: 'h1' } as never;
    });
    const out = s.extendForward({ sheetId: ac, row: 0, col: 0 }, 2);
    expect(out).toEqual({ sheetId: ac, row: 0, col: 2 });
    const f = s.get();
    expect(f.sheets[0]!.rows[0]![2]!.text).toBe('→ Util is the standard');
    expect(f.sheets[0]!.rows[0]![2]!.link).toEqual({ docId: 'd1', headingId: 'h1' });
    expect(f.sheets[0]!.rows[0]![0]!.status).toBe('extended');
  });

  it('extends onto a new row when the target cell is taken, and never doubles the arrow', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 0, col: 0 }, '→ Already extended');
    s.setText({ sheetId: ac, row: 0, col: 2 }, 'something else');
    const out = s.extendForward({ sheetId: ac, row: 0, col: 0 }, 2);
    expect(out).toEqual({ sheetId: ac, row: 1, col: 2 });
    expect(s.get().sheets[0]!.rows[1]![2]!.text).toBe('→ Already extended');
    expect(s.extendForward({ sheetId: ac, row: 0, col: 2 }, 1)).toBeNull();
  });

  it('sends an aff argument to the CX of the AC and marks it', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 0, col: 0 }, 'Contention 1');
    const out = s.addCxQuestion({ sheetId: ac, row: 0, col: 0 });
    const f = s.get();
    const cx = f.sheets.find((x) => x.kind === 'cx')!;
    expect(out?.sheetId).toBe(cx.id);
    expect(cx.columns[out!.col]!.side).toBe('neg');
    expect(cx.rows[out!.row]![out!.col]!.text).toBe('? Contention 1');
    expect(f.sheets[0]!.rows[0]![0]!.cx).toBe(true);
    s.setText({ sheetId: ac, row: 1, col: 0 }, 'Contention 2');
    const second = s.addCxQuestion({ sheetId: ac, row: 1, col: 0 });
    expect(second!.row).toBe(out!.row + 1);
  });

  it('toggles flags on filled cells only, all on then all off', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 0, col: 0 }, 'A');
    const refs = [
      { sheetId: ac, row: 0, col: 0 },
      { sheetId: ac, row: 1, col: 0 },
    ];
    expect(s.toggleFlag(refs, 'reason')).toBe(true);
    expect(s.get().sheets[0]!.rows[0]![0]!.reason).toBe(true);
    expect(s.get().sheets[0]!.rows[1]![0]!.reason).toBeUndefined();
    expect(reasonCells(s.get()).map((r) => r.text)).toEqual(['A']);
    s.toggleFlag(refs, 'reason');
    expect(s.get().sheets[0]!.rows[0]![0]!.reason).toBeUndefined();
    expect(s.toggleFlag([{ sheetId: ac, row: 5, col: 0 }], 'cx')).toBe(false);
  });

  it('sets and clears notes', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 0, col: 0 }, 'A');
    s.setNote({ sheetId: ac, row: 0, col: 0 }, '  weak link  ');
    expect(s.get().sheets[0]!.rows[0]![0]!.note).toBe('weak link');
    s.setNote({ sheetId: ac, row: 0, col: 0 }, '');
    expect(s.get().sheets[0]!.rows[0]![0]!.note).toBeUndefined();
  });
});

describe('answer check', () => {
  it('lists unanswered opponent arguments and answers missing from the doc', () => {
    const { s, ac, nc } = store();
    // AC sheet: two aff args; NC answered the first only.
    s.setText({ sheetId: ac, row: 0, col: 0 }, 'C1 poverty');
    s.setText({ sheetId: ac, row: 0, col: 1 }, 'Turn: growth');
    s.setText({ sheetId: ac, row: 1, col: 0 }, 'C2 health');
    // NC sheet: a neg arg the 1AR answers, one it doesn't, one marked dropped.
    s.setText({ sheetId: nc, row: 0, col: 1 }, 'DA: jobs');
    s.setText({ sheetId: nc, row: 0, col: 2 }, 'No link to jobs');
    s.setText({ sheetId: nc, row: 1, col: 1 }, 'CP: states');
    s.setText({ sheetId: nc, row: 2, col: 1 }, 'Spike');
    s.updateCells([{ sheetId: nc, row: 2, col: 1 }], (c) => {
      c.status = 'dropped';
    });
    const check = answerCheck(s.get(), '1AR', 'The DA has no link to jobs at all.');
    const texts = check.unanswered.map((u) => u.text);
    expect(texts).toContain('Turn: growth');
    expect(texts).toContain('CP: states');
    expect(texts).not.toContain('DA: jobs');
    expect(texts).not.toContain('Spike');
    expect(texts).not.toContain('C1 poverty'); // the aff's own arguments
    expect(check.notInDoc).toEqual([]);
    expect(check.checkedDoc).toBe(true);

    const noDoc = answerCheck(s.get(), '1AR', 'nothing relevant');
    expect(noDoc.notInDoc.map((n) => n.text)).toEqual(['No link to jobs']);
    expect(answerCheck(s.get(), '1AR', null).checkedDoc).toBe(false);
  });
});

describe('speech tools', () => {
  it('rates speech fit', () => {
    expect(speechFit(235, 240)).toMatchObject({ state: 'tight', label: '3:55 of 4:00' });
    expect(speechFit(230, 240).state).toBe('fits');
    expect(speechFit(200, 240).state).toBe('fits');
    expect(speechFit(250.4, 240).state).toBe('over');
  });

  it('has a guide for every LD speech in both flavours', () => {
    for (const sp of ['AC', 'NC', '1AR', 'NR', '2AR']) {
      expect(speechGuide(sp, 'trad').length).toBeGreaterThan(1);
      expect(speechGuide(sp, 'circuit').length).toBeGreaterThan(1);
    }
  });

  it('normalizes saved times', () => {
    expect(normalizeTimes({ speeches: { '0': 359.6, '99': 10, x: 3, '2': -1 }, prep: { aff: 120, neg: 'x' } })).toEqual({
      speeches: { '0': 360 },
      prep: { aff: 120, neg: 0 },
    });
    expect(normalizeTimes(null)).toEqual({ speeches: {}, prep: { aff: 0, neg: 0 } });
  });
});

describe('judge tools', () => {
  it('drafts an RFD from the reasons', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 0, col: 0 }, 'Util framework');
    s.toggleFlag([{ sheetId: ac, row: 0, col: 0 }], 'reason');
    const info = { ...emptyRoundInfo(), affName: 'Lee', negName: 'Kim', decision: 'aff' as const };
    const rfd = draftRfd({ info, flow: s.get(), framework: 'Util, conceded' });
    expect(rfd).toContain('I vote for the Aff (Lee)');
    expect(rfd).toContain('Framework: Util, conceded');
    expect(rfd).toContain('1. Util framework (AC): [why this mattered]');
    expect(rfd).toContain('Comments for Kim:');
    expect(draftRfd({ info: emptyRoundInfo(), flow: createFlow() })).toContain('[Aff or Neg]');
  });

  it('summarizes the points a judge usually gives', () => {
    expect(pointsGuide([])).toBeNull();
    expect(pointsGuide([28.5, 29, 0, 31, 28])).toMatchObject({ count: 3, min: 28, max: 29, avg: 28.5 });
  });

  it('builds a review with drops by side and time used', () => {
    const { s, nc } = store();
    s.setText({ sheetId: nc, row: 0, col: 1 }, 'DA: jobs');
    s.setText({ sheetId: nc, row: 1, col: 1 }, 'CP: states');
    s.setText({ sheetId: nc, row: 1, col: 2 }, 'Perm');
    const review = buildReview(s.get(), { speeches: { '0': 350 }, prep: { aff: 60, neg: 0 } });
    expect(review.dropsBy.aff.map((d) => d.text)).toEqual(['DA: jobs']);
    expect(review.speeches[0]!.used).toBe(350);
    expect(review.prep.aff).toBe(60);
  });
});

describe('disclosure', () => {
  const node = (name: string, attrs: Record<string, unknown> | null, content?: PMNode | PMNode[]) =>
    schema.nodes[name]!.create(attrs, content);
  const card = (tag: string, cite: string) =>
    node('card', null, [
      node('tag', { id: newHeadingId() }, schema.text(tag)),
      node('cite_paragraph', null, schema.text(cite)),
      node('card_body', null, schema.text('body')),
    ]);

  it('pulls tags and cites and formats the report and cites', () => {
    const doc = node('doc', null, [card('Poverty kills', 'Smith 20'), card('Growth fails', 'Jones 21')]);
    const cards = cardsOf(doc);
    expect(cards).toEqual([
      { tag: 'Poverty kills', cite: 'Smith 20' },
      { tag: 'Growth fails', cite: 'Jones 21' },
    ]);
    const info = { ...emptyRoundInfo(), tournament: 'Harvard', round: '3', opponent: 'Kim', side: 'aff' as const };
    const report = roundReport(info, [{ speech: 'AC', cards }]);
    expect(report.split('\n')[0]).toBe('Harvard · Round 3 · vs Kim · Aff');
    expect(report).toContain('AC: Poverty kills; Growth fails');
    expect(citesText([{ speech: 'AC', cards }])).toContain('== AC ==\nPoverty kills\nSmith 20');
  });

  it('reads the speech from a doc title', () => {
    expect(speechFromTitle('1AR – R3 vs Smith', 'AC')).toBe('1AR');
    expect(speechFromTitle('my 1NC', 'AC')).toBe('NC');
    expect(speechFromTitle('Case', 'AC')).toBe('AC');
  });
});

describe('caselist', () => {
  beforeEach(() => localStorage.clear());

  it('keeps the window on the caselist and Tabroom', () => {
    expect(isAllowedCaselistUrl('https://opencaselist.com/hsld22')).toBe(true);
    expect(isAllowedCaselistUrl('https://api.opencaselist.com/x')).toBe(true);
    expect(isAllowedCaselistUrl('https://www.tabroom.com/user/login')).toBe(true);
    expect(isAllowedCaselistUrl('http://opencaselist.com/')).toBe(false);
    expect(isAllowedCaselistUrl('https://opencaselist.com.evil.io/')).toBe(false);
    expect(isAllowedCaselistUrl('https://user:pw@opencaselist.com/')).toBe(false);
    expect(safeDocName('a/b:c?.docx')).toBe('a_b_c_.docx');
  });

  it('remembers each opponent’s team page', () => {
    expect(caselistUrlFor('Kim')).toBe('https://opencaselist.com/');
    rememberPage('Kim', 'https://opencaselist.com/hsld24/school/team#r');
    expect(caselistUrlFor('kim')).toBe('https://opencaselist.com/hsld24/school/team');
    expect(caselistUrlFor('Lee')).toBe('https://opencaselist.com/hsld24');
    rememberPage('Lee', 'https://opencaselist.com/hsld24');
    expect(caselistUrlFor('Lee')).toBe('https://opencaselist.com/hsld24');
    expect(isTeamPage('https://opencaselist.com/a/b')).toBe(false);
    expect(caselistRoot('https://example.com/a')).toBeNull();
  });
});

describe('rounds library', () => {
  beforeEach(() => localStorage.clear());

  const add = (over: Partial<ReturnType<typeof emptyRoundInfo>>, opts: { path?: string; mode?: 'trad' | 'circuit' | 'judge'; sheets?: string[] } = {}) => {
    const flow = createFlow();
    for (const name of opts.sheets ?? []) flow.sheets.push({ ...flow.sheets[1]!, id: name, name });
    upsertRound(entryFor({ ...emptyRoundInfo(), ...over }, flow, { path: opts.path ?? null, fileName: 'r.ledger', mode: opts.mode ?? 'circuit' }));
  };

  it('indexes, searches and tallies records', () => {
    add({ tournament: 'Harvard', round: '1', opponent: 'Kim', judge: 'Pat Doe', result: 'W', date: '2026-02-01' }, { path: '/a', sheets: ['Cap K'] });
    add({ tournament: 'Harvard', round: '2', opponent: 'Kim', judge: 'Sam Roe, Pat Doe', result: 'L', date: '2026-02-02' }, { path: '/b', sheets: ['Cap K'] });
    add({ tournament: 'Yale', round: '1', opponent: 'Lee', result: 'W', date: '2026-03-01' }, { path: '/c', sheets: ['T'] });
    add({}); // nothing worth listing
    expect(listRounds().map((r) => r.path)).toEqual(['/c', '/b', '/a']);
    expect(searchRounds('harvard kim').length).toBe(2);
    expect(recordVsOpponent('kim')).toMatchObject({ wins: 1, losses: 1 });
    expect(recordWithJudge('Pat Doe')).toMatchObject({ wins: 1, losses: 1 });
    expect(topArguments()[0]).toEqual({ name: 'Cap K', count: 2 });
    add({ tournament: 'Harvard', round: '1', opponent: 'Kim', result: 'L' }, { path: '/a' });
    expect(listRounds().length).toBe(3);
    removeRound('path:/c');
    expect(listRounds().length).toBe(2);
  });

  it('collects the points a judge gave', () => {
    add({ affName: 'Lee', negName: 'Kim', affPoints: '28.5', negPoints: '29' }, { mode: 'judge' });
    expect(pointsHistory().sort()).toEqual([28.5, 29]);
  });
});

describe('round file', () => {
  it('round-trips times, card marks and points', () => {
    const r = createRound();
    r.info.affPoints = '28.5';
    r.times = { speeches: { '0': 300 }, prep: { aff: 30, neg: 90 } };
    r.cardMarks = { h1: 'read', h2: 'clipped' };
    const back = decodeRound(encodeRound(r));
    expect(back.info.affPoints).toBe('28.5');
    expect(back.times).toEqual(r.times);
    expect(back.cardMarks).toEqual({ h1: 'read', h2: 'clipped' });
  });
});
