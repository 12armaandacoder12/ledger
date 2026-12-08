// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlowStore, createFlow, type CellRef, type Sheet } from '../../src/flow/model';
import { FlowPane, type FlowLayout } from '../../src/flow/view';
import { DEFAULT_AUTOCOMPLETE } from '../../src/flow/autocomplete';

function setup(layout: FlowLayout = 'tabs') {
  const root = document.createElement('div');
  document.body.append(root);
  const store = new FlowStore(createFlow());
  const sent: Array<{ texts: string[]; where: string }> = [];
  const pane = new FlowPane(root, store, {
    getAutocomplete: () => DEFAULT_AUTOCOMPLETE,
    getLayout: () => layout,
    onSendToSpeech: (sheet: Sheet, refs: CellRef[], where) =>
      sent.push({ texts: refs.map((r) => sheet.rows[r.row]![r.col]!.text), where }),
    onJump: vi.fn(),
  });
  pane.focus();
  const sink = root.querySelector<HTMLTextAreaElement>('.lf-sink')!;
  const ac = store.get().sheets[0]!.id;
  return { root, store, pane, sink, ac, sent };
}

/** Dispatch a key to whatever has focus, like a real keyboard. */
function key(k: string, opts: KeyboardEventInit = {}): void {
  const target = (document.activeElement ?? document.body) as HTMLElement;
  const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts });
  target.dispatchEvent(ev);
  // A printable key that wasn't prevented lands in the focused textarea.
  if (!ev.defaultPrevented && k.length === 1 && target instanceof HTMLTextAreaElement) {
    target.value += k;
    target.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function type(text: string): void {
  for (const ch of text) key(ch);
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  document.body.replaceChildren();
});

describe('flow pane keyboard', () => {
  it('typing on a selected cell edits it; Enter expands autocomplete and moves down', async () => {
    const { store, ac } = setup();
    type('c1');
    key('Enter');
    await flush();
    expect(store.getCell({ sheetId: ac, row: 0, col: 0 })?.text).toBe('Contention 1');
    type('turn');
    key('Enter');
    await flush();
    expect(store.getCell({ sheetId: ac, row: 1, col: 0 })?.text).toBe('turn');
  });

  it('continues numbered responses and drops an untouched prefix', async () => {
    const { store, ac } = setup();
    type('1. no link');
    key('Enter');
    await flush();
    type('x');
    key('Enter');
    await flush();
    // Row 2 was prefilled with "3. " and left alone.
    key('ArrowDown');
    await flush();
    expect(store.getCell({ sheetId: ac, row: 1, col: 0 })?.text).toBe('2. x');
    expect(store.getCell({ sheetId: ac, row: 2, col: 0 })?.text).toBe('');
  });

  it('Escape cancels an edit and restores the old text', async () => {
    const { store, ac } = setup();
    store.setText({ sheetId: ac, row: 0, col: 0 }, 'keep', false);
    key('F2');
    type(' more');
    key('Escape');
    await flush();
    expect(store.getCell({ sheetId: ac, row: 0, col: 0 })?.text).toBe('keep');
  });

  it('arrow keys move; Tab moves right', async () => {
    const { pane } = setup();
    key('ArrowDown');
    key('ArrowDown');
    key('Tab');
    expect(pane.activeCell()).toMatchObject({ row: 2, col: 1 });
    key('ArrowUp', { shiftKey: true });
    expect(pane.selection()).toHaveLength(2);
  });

  it('backtick sends the selected cells; Alt-backtick sends to the end', async () => {
    const { store, ac, sent } = setup();
    store.setText({ sheetId: ac, row: 0, col: 0 }, 'one', false);
    store.setText({ sheetId: ac, row: 1, col: 0 }, 'two', false);
    key('ArrowDown', { shiftKey: true });
    key('`');
    key('`', { altKey: true });
    expect(sent).toEqual([
      { texts: ['one', 'two'], where: 'cursor' },
      { texts: ['one', 'two'], where: 'end' },
    ]);
  });

  it('backtick while editing commits the cell first, then sends it', async () => {
    const { store, ac, sent } = setup();
    type('vm');
    key('`');
    await flush();
    expect(store.getCell({ sheetId: ac, row: 0, col: 0 })?.text).toBe('Value: Morality');
    expect(sent[0]!.texts).toEqual(['Value: Morality']);
  });

  it('Ctrl+Z / Ctrl+Y undo and redo flow edits', async () => {
    const { store, ac } = setup();
    type('abc');
    key('Enter');
    await flush();
    key('z', { ctrlKey: true });
    expect(store.getCell({ sheetId: ac, row: 0, col: 0 })?.text).toBe('');
    key('y', { ctrlKey: true });
    expect(store.getCell({ sheetId: ac, row: 0, col: 0 })?.text).toBe('abc');
  });

  it('Delete clears the selection', async () => {
    const { store, ac } = setup();
    store.setText({ sheetId: ac, row: 0, col: 0 }, 'x', false);
    key('Delete');
    expect(store.getCell({ sheetId: ac, row: 0, col: 0 })?.text).toBe('');
  });

  it('keeps the cell editor open when typing grows the one-big-sheet layout', async () => {
    const { root, store, ac } = setup('single');
    // Move to the last visible row of the AC sheet, then type.
    for (let i = 0; i < 2; i++) key('ArrowDown');
    type('c3');
    await flush();
    await flush();
    expect(root.querySelector('.lf-editor')).not.toBeNull();
    key('Enter');
    await flush();
    expect(store.getCell({ sheetId: ac, row: 2, col: 0 })?.text).toBe('Contention 3');
  });

  it('renders text the store changes from outside (Send to Flow)', async () => {
    const { root, store, ac } = setup();
    store.fillColumn(ac, 2, 0, [{ text: 'from doc', link: { docId: 'd', headingId: '' } }]);
    await flush();
    const td = root.querySelector('td[data-row="0"][data-col="2"]')!;
    expect(td.textContent).toContain('from doc');
    expect(td.querySelector('.lf-link')).not.toBeNull();
  });
});
