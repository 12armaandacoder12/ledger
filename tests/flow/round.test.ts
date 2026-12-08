// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema } from '../../src/schema/index';
import { serializeNative, parseNative } from '../../src/native/index';
import {
  createRound,
  decodeRound,
  encodeRound,
  roundFilename,
  fromBase64,
  toBase64,
  RoundFileError,
} from '../../src/round/round-file';
import { FlowStore } from '../../src/flow/model';
import { flowCellsToSlice, extractedToCells } from '../../src/flow/integration';
import { extractSelection } from '../../src/editor/plugin-extract';

function sampleDoc() {
  const n = schema.nodes;
  return n['doc']!.create(null, [
    n['block']!.create(null, schema.text('AT: Util')),
    n['card']!.create(null, [
      n['tag']!.create(null, schema.text('Util fails aggregation')),
      n['cite_paragraph']!.create(null, schema.text('Smith 20')),
      n['card_body']!.create(null, schema.text('body text here')),
    ]),
    n['analytic_unit']!.create(null, n['analytic']!.create(null, schema.text('Extinction outweighs'))),
  ]);
}

describe('round file', () => {
  it('round-trips flow, info and docs exactly', () => {
    const round = createRound();
    const store = new FlowStore(round.flow);
    const ac = store.get().sheets[0]!.id;
    store.setText({ sheetId: ac, row: 0, col: 0 }, 'C1 util', false);
    store.fillColumn(ac, 1, 0, [{ text: 'util fails', link: { docId: 'd1', headingId: '', token: 'tok' } }]);
    round.flow = store.get();
    round.info = { ...round.info, tournament: 'Harvard', round: '3', side: 'aff', opponent: 'Smith', judge: 'Jones' };
    const docBytes = serializeNative(sampleDoc(), { docId: 'd1' });
    round.docs = [{ id: 'x', role: 'speech', title: '1AR', docId: 'd1', path: null, bytes: docBytes }];

    const back = decodeRound(encodeRound(round));
    expect(back.flow).toEqual(round.flow);
    expect(back.info).toEqual(round.info);
    expect(back.docs).toHaveLength(1);
    expect(back.docs[0]!.bytes).toEqual(docBytes);
    // The embedded doc still opens and keeps its id.
    const parsed = parseNative(back.docs[0]!.bytes);
    expect(parsed.docId).toBe('d1');
    expect(parsed.doc.textContent).toContain('Util fails aggregation');
  });

  it('rejects files that are not rounds with a clear message', () => {
    expect(() => decodeRound(new TextEncoder().encode('hello'))).toThrow(RoundFileError);
    expect(() => decodeRound(new TextEncoder().encode('{"format":"other"}'))).toThrow(/not a Ledger round/);
  });

  it('refuses rounds from a newer version instead of mangling them', () => {
    const json = JSON.stringify({ format: 'ledger-round', formatVersion: 99, flow: createRound().flow });
    expect(() => decodeRound(new TextEncoder().encode(json))).toThrow(/newer version/);
  });

  it('repairs a damaged flow and skips damaged docs', () => {
    const json = JSON.stringify({
      format: 'ledger-round',
      formatVersion: 1,
      flow: { nope: true },
      info: { tournament: 5, side: 'sideways' },
      docs: [{ title: 'bad', bytes: '%%%not base64' }, null, { title: 'ok', bytes: toBase64(new Uint8Array([1, 2, 3])) }],
    });
    const r = decodeRound(new TextEncoder().encode(json));
    expect(r.flow.sheets.length).toBeGreaterThan(0);
    expect(r.info.tournament).toBe('');
    expect(r.info.side).toBe('');
    expect(r.docs.map((d) => d.title)).toEqual(['ok']);
  });

  it('suggests readable filenames', () => {
    const info = { ...createRound().info, tournament: 'Harvard', round: '3', opponent: 'Smith/Jones', side: 'neg' as const };
    expect(roundFilename(info)).toBe('Harvard R3 vs Smith-Jones (Neg).ledger');
  });

  it('base64 handles large binary', () => {
    const big = new Uint8Array(200_000).map((_, i) => (i * 31) % 256);
    expect(fromBase64(toBase64(big))).toEqual(big);
  });
});

describe('flow ↔ doc conversion', () => {
  it('turns flow cells into analytics, bold cells into blocks', () => {
    const slice = flowCellsToSlice([
      { text: 'AT: Kant', bold: true },
      { text: '1. no link\nto the aff' },
      { text: '   ' },
    ])!;
    const types: string[] = [];
    slice.content.forEach((n) => types.push(n.type.name));
    expect(types).toEqual(['block', 'analytic_unit']);
    expect(slice.content.child(1).textContent).toBe('1. no link to the aff');
    expect(flowCellsToSlice([{ text: '' }])).toBeNull();
  });

  it('flows a doc: blocks bold, tags and analytics as rows, cites skipped', () => {
    const div = document.createElement('div');
    const doc = sampleDoc();
    const state = EditorState.create({ doc, schema });
    const view = new EditorView(div, {
      state: state.apply(state.tr.setSelection(TextSelection.create(doc, 1, doc.content.size - 1))),
    });
    const res = extractSelection(view, { docId: 'd1', docTitle: 'Opp AC' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const cells = extractedToCells(res.items, 'd1', 'Opp AC');
    expect(cells.map((c) => [c.text, !!c.bold])).toEqual([
      ['AT: Util', true],
      ['Util fails aggregation', false],
      ['Extinction outweighs', false],
    ]);
    expect(cells[1]!.link).toMatchObject({ docId: 'd1', docTitle: 'Opp AC' });
    expect(typeof cells[1]!.link!.token).toBe('string');
    view.destroy();
  });
});
