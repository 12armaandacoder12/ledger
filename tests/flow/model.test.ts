import { describe, expect, it } from 'vitest';
import {
  FlowStore,
  createFlow,
  findDrops,
  normalizeFlow,
  sheetToTsv,
  LD_SPEECHES,
  type Flow,
} from '../../src/flow/model';
import {
  DEFAULT_AUTOCOMPLETE,
  expandAutocomplete,
  mergeAutocomplete,
  nextListPrefix,
} from '../../src/flow/autocomplete';

function store(): { s: FlowStore; ac: string; nc: string } {
  const s = new FlowStore(createFlow());
  const f = s.get();
  return { s, ac: f.sheets[0]!.id, nc: f.sheets[1]!.id };
}

describe('flow model', () => {
  it('creates an LD flow with AC, NC and CX sheets', () => {
    const f = createFlow();
    expect(f.sheets.map((s) => s.name)).toEqual(['AC', 'NC', 'CX']);
    expect(f.sheets[0]!.columns.map((c) => c.id)).toEqual(['AC', 'NC', '1AR', 'NR', '2AR']);
    expect(f.sheets[0]!.rows.every((r) => r.length === LD_SPEECHES.length)).toBe(true);
    expect(f.activeSheetId).toBe(f.sheets[0]!.id);
  });

  it('sets text and coalesces typing into one undo step', () => {
    const { s, ac } = store();
    const ref = { sheetId: ac, row: 0, col: 0 };
    s.setText(ref, 'C');
    s.setText(ref, 'C1');
    s.setText(ref, 'C1 util');
    expect(s.getCell(ref)?.text).toBe('C1 util');
    s.undo();
    expect(s.getCell(ref)?.text).toBe('');
    s.redo();
    expect(s.getCell(ref)?.text).toBe('C1 util');
  });

  it('starts a new undo step after breakCoalescing', () => {
    const { s, ac } = store();
    const ref = { sheetId: ac, row: 0, col: 0 };
    s.setText(ref, 'a');
    s.breakCoalescing();
    s.setText(ref, 'ab');
    s.undo();
    expect(s.getCell(ref)?.text).toBe('a');
  });

  it('grows rows when writing past the end', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 100, col: 2 }, 'late');
    expect(s.sheet(ac)!.rows.length).toBe(101);
    expect(s.sheet(ac)!.rows[100]![2]!.text).toBe('late');
  });

  it('fillColumn skips occupied cells and links items', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 1, col: 1 }, 'existing', false);
    const refs = s.fillColumn(ac, 1, 0, [
      { text: 'A', link: { docId: 'd', headingId: 'h1' } },
      { text: 'B' },
    ]);
    expect(refs.map((r) => r.row)).toEqual([0, 2]);
    const sheet = s.sheet(ac)!;
    expect(sheet.rows[0]![1]!).toEqual({ text: 'A', link: { docId: 'd', headingId: 'h1' } });
    expect(sheet.rows[1]![1]!.text).toBe('existing');
    expect(sheet.rows[2]![1]!.text).toBe('B');
    // One undo removes the whole fill.
    s.undo();
    expect(s.sheet(ac)!.rows[0]![1]!.text).toBe('');
    expect(s.sheet(ac)!.rows[2]![1]!.text).toBe('');
  });

  it('toggles bold and status across a selection', () => {
    const { s, ac } = store();
    const refs = [
      { sheetId: ac, row: 0, col: 0 },
      { sheetId: ac, row: 1, col: 0 },
    ];
    s.toggleBold(refs);
    expect(refs.every((r) => s.getCell(r)?.bold)).toBe(true);
    s.toggleBold(refs);
    expect(refs.some((r) => s.getCell(r)?.bold)).toBe(false);
    s.toggleStatus(refs, 'dropped');
    expect(s.getCell(refs[0]!)?.status).toBe('dropped');
  });

  it('inserts and deletes rows', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 0, col: 0 }, 'first', false);
    s.insertRow(ac, 0);
    expect(s.sheet(ac)!.rows[1]![0]!.text).toBe('first');
    s.deleteRows(ac, 0);
    expect(s.sheet(ac)!.rows[0]![0]!.text).toBe('first');
  });

  it('adds sheets grouped by side, renames, moves and deletes', () => {
    const { s, ac } = store();
    const t = s.addSheet('T', 'neg');
    const adv = s.addSheet('Adv 2', 'aff');
    expect(s.get().sheets.map((x) => x.name)).toEqual(['AC', 'Adv 2', 'NC', 'T', 'CX']);
    expect(s.get().activeSheetId).toBe(adv);
    s.renameSheet(t, 'T – nebel');
    expect(s.sheet(t)!.name).toBe('T – nebel');
    expect(s.renameSheet(t, '   ')).toBe(false);
    s.moveSheet(t, 0);
    expect(s.get().sheets[0]!.id).toBe(t);
    s.deleteSheet(ac);
    expect(s.get().sheets.some((x) => x.id === ac)).toBe(false);
  });

  it('never deletes the last sheet', () => {
    const s = new FlowStore(createFlow());
    for (const sh of [...s.get().sheets]) s.deleteSheet(sh.id);
    expect(s.get().sheets.length).toBe(1);
  });

  it('notifies listeners and survives a throwing listener', () => {
    const { s, ac } = store();
    const reasons: string[] = [];
    s.subscribe(() => {
      throw new Error('boom');
    });
    s.subscribe((_, r) => reasons.push(r));
    s.setText({ sheetId: ac, row: 0, col: 0 }, 'x');
    expect(reasons).toEqual(['cell']);
  });

  it('does not record no-op edits', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 0, col: 0 }, '');
    expect(s.canUndo()).toBe(false);
  });
});

describe('normalizeFlow', () => {
  it('round-trips a flow through JSON unchanged', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 3, col: 2 }, 'turn', false);
    s.toggleBold([{ sheetId: ac, row: 3, col: 2 }]);
    const json = JSON.parse(JSON.stringify(s.get()));
    expect(normalizeFlow(json)).toEqual(s.get());
  });

  it('repairs ragged rows and a bad active sheet', () => {
    const broken = {
      sheets: [{ id: 'x', name: 'AC', kind: 'aff', rows: [['a'], [], [{ text: 'b', bold: 1, junk: 2 }]] }],
      activeSheetId: 'nope',
    };
    const f = normalizeFlow(broken);
    expect(f.activeSheetId).toBe('x');
    expect(f.sheets[0]!.rows.every((r) => r.length === 5)).toBe(true);
    expect(f.sheets[0]!.rows[0]![0]!).toEqual({ text: 'a' });
    expect(f.sheets[0]!.rows[2]![0]!).toEqual({ text: 'b', bold: true });
  });

  it('rejects things that are not flows', () => {
    expect(() => normalizeFlow(null)).toThrow();
    expect(() => normalizeFlow({ sheets: 'no' })).toThrow();
  });

  it('survives randomized flows', () => {
    for (let seed = 1; seed <= 25; seed++) {
      let x = seed;
      const rnd = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
      const s = new FlowStore(createFlow());
      for (let i = 0; i < 60; i++) {
        const sheets = s.get().sheets;
        const sh = sheets[Math.floor(rnd() * sheets.length)]!;
        const op = Math.floor(rnd() * 6);
        const ref = { sheetId: sh.id, row: Math.floor(rnd() * 40), col: Math.floor(rnd() * sh.columns.length) };
        if (op === 0) s.setText(ref, `t${i}`, false);
        else if (op === 1) s.insertRow(sh.id, ref.row);
        else if (op === 2) s.deleteRows(sh.id, ref.row);
        else if (op === 3) s.addSheet(`S${i}`, rnd() > 0.5 ? 'aff' : 'neg');
        else if (op === 4) s.toggleBold([ref]);
        else s.fillColumn(sh.id, ref.col, ref.row, [{ text: 'f' }]);
      }
      const back = normalizeFlow(JSON.parse(JSON.stringify(s.get())) as Flow);
      expect(back).toEqual(s.get());
      // Undo everything returns to a valid flow.
      while (s.undo());
      expect(() => normalizeFlow(s.get())).not.toThrow();
    }
  });
});

describe('queries', () => {
  it('finds dropped arguments', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 0, col: 0 }, 'C1 util', false);
    s.setText({ sheetId: ac, row: 1, col: 0 }, 'C2 extinction', false);
    s.setText({ sheetId: ac, row: 0, col: 1 }, 'util fails', false);
    const drops = findDrops(s.get());
    expect(drops).toHaveLength(1);
    expect(drops[0]!).toMatchObject({ text: 'C2 extinction', answerSpeech: 'NC', row: 1 });
  });

  it('does not report drops for a speech that has not happened', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 0, col: 0 }, 'C1', false);
    expect(findDrops(s.get())).toHaveLength(0);
  });

  it('exports a sheet as TSV', () => {
    const { s, ac } = store();
    s.setText({ sheetId: ac, row: 0, col: 0 }, 'C1', false);
    s.setText({ sheetId: ac, row: 0, col: 1 }, 'A\tB', false);
    expect(sheetToTsv(s.sheet(ac)!)).toBe('AC\tNC\t1AR\tNR\t2AR\nC1\tA B\t\t\t');
  });
});

describe('autocomplete', () => {
  it('expands the last word', () => {
    expect(expandAutocomplete('vm', DEFAULT_AUTOCOMPLETE)).toBe('Value: Morality');
    expect(expandAutocomplete('1. fw', DEFAULT_AUTOCOMPLETE)).toBe('1. Framework');
    expect(expandAutocomplete('C1', DEFAULT_AUTOCOMPLETE)).toBe('Contention 1');
    expect(expandAutocomplete('hello', DEFAULT_AUTOCOMPLETE)).toBeNull();
    expect(expandAutocomplete('', DEFAULT_AUTOCOMPLETE)).toBeNull();
  });

  it('merges user keys over defaults', () => {
    const m = mergeAutocomplete({ VM: 'Value: Justice', fw: '', mykey: 'Mine' });
    expect(m.vm).toBe('Value: Justice');
    expect(m.fw).toBeUndefined();
    expect(m.mykey).toBe('Mine');
  });

  it('continues numbered responses', () => {
    expect(nextListPrefix('1. no link')).toBe('2. ');
    expect(nextListPrefix('9) turn')).toBe('10) ');
    expect(nextListPrefix('a. spike')).toBe('b. ');
    expect(nextListPrefix('plain')).toBeNull();
  });
});
