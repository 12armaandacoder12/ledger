/**
 * Ledger flow pane: a keyboard-first spreadsheet for flowing LD rounds.
 *
 * Plain DOM, no framework. Renders the FlowStore and turns keystrokes into
 * store mutations. Rendering is patch-based: each cell's last-rendered
 * signature is cached so a keystroke only touches the cells that changed.
 *
 * Editing follows spreadsheet conventions:
 *   - typing on a selected cell starts editing and replaces its text
 *     ("enter" mode: arrow keys commit and move);
 *   - Enter / F2 / double-click edits the existing text
 *     ("edit" mode: arrow keys move the caret);
 *   - Enter commits (expanding autocomplete) and moves down; Shift+Enter is a
 *     newline; Tab commits and moves right; Escape cancels.
 */

import {
  FlowStore,
  isEmptyCell,
  type Cell,
  type CellLink,
  type CellRef,
  type Flow,
  type Sheet,
  type SheetKind,
} from './model.js';
import { expandAutocomplete, nextListPrefix, type AutocompleteMap } from './autocomplete.js';
import { templateCells, templateForName } from './modes.js';

export type FlowLayout = 'tabs' | 'single';
export type SendWhere = 'cursor' | 'end';

export interface FlowPaneHost {
  getAutocomplete(): AutocompleteMap;
  getLayout(): FlowLayout;
  /** ` / Alt-` pressed with cells selected. */
  onSendToSpeech(sheet: Sheet, refs: CellRef[], where: SendWhere): void;
  /** Link icon clicked in a cell. */
  onJump(link: CellLink): void;
  /** Escape pressed with nothing to cancel: hand focus back to the editor. */
  onFocusEditor?(): void;
  /** Ask the user for text (rename, new sheet). Defaults to window.prompt. */
  prompt?(message: string, initial: string): Promise<string | null>;
  /** Ask the user to confirm. Defaults to window.confirm. */
  confirm?(message: string): Promise<boolean>;
  /** Layout toggled from the pane's own toolbar. */
  onLayoutChange?(layout: FlowLayout): void;
  /** Show the drops list. */
  onShowDrops?(): void;
  /** Ctrl+T: add a custom autocomplete shortcut. */
  onAddAutocomplete?(): void;
  /** Ctrl+Shift+F: search your evidence for this cell's text. */
  onFindBlock?(text: string): void;
  /** Ctrl+Shift+A: run the answer check for the current speech. */
  onAnswerCheck?(): void;
  /** A one-line status message (e.g. why a key did nothing). */
  onMessage?(text: string): void;
}

interface Pos {
  sheetId: string;
  row: number;
  col: number;
}

type EditMode = 'enter' | 'edit';

interface VisibleRow {
  sheetId: string;
  row: number;
}

const BLANK_ROWS_SINGLE = 3;

export class FlowPane {
  readonly root: HTMLElement;
  private store: FlowStore;
  private host: FlowPaneHost;
  private toolbar!: HTMLElement;
  private tabsEl!: HTMLElement;
  private gridEl!: HTMLElement;
  /** Hidden textarea that holds keyboard focus when no cell is being edited,
   *  so typing, IME, dictation and paste all arrive as real text input. */
  private sink!: HTMLTextAreaElement;
  private errorEl!: HTMLElement;
  private editor: HTMLTextAreaElement | null = null;
  private editMode: EditMode = 'enter';
  private editOriginal = '';
  /** Auto-number prefix the editor was opened with ("3. "), if any. */
  private editPrefix: string | null = null;
  private active: Pos;
  private anchor: Pos | null = null;
  private currentSpeech: string | null = null;
  private layout: FlowLayout;
  private unsubscribe: () => void;
  /** Cache: cell element by key, and its last rendered signature. */
  private cellEls = new Map<string, HTMLElement>();
  private cellSigs = new Map<string, string>();
  private structureSig = '';
  private renderQueued = false;
  private destroyed = false;
  /** True while the grid DOM is rebuilt; the open editor's blur is ignored. */
  private rebuilding = false;

  constructor(root: HTMLElement, store: FlowStore, host: FlowPaneHost) {
    this.root = root;
    this.store = store;
    this.host = host;
    this.layout = host.getLayout();
    const sheet = store.activeSheet();
    this.active = { sheetId: sheet.id, row: 0, col: 0 };
    this.build();
    this.unsubscribe = store.subscribe((_f, reason) => this.onStoreChange(reason));
    this.render();
  }

  // ── Public API ───────────────────────────────────────────────────────

  focus(): void {
    if (this.editor) this.editor.focus();
    else this.focusSink();
  }

  hasFocus(): boolean {
    return this.root.contains(document.activeElement);
  }

  setLayout(layout: FlowLayout): void {
    if (layout === this.layout) return;
    this.commitEdit();
    this.layout = layout;
    this.root.dataset['layout'] = layout;
    this.fullRender();
  }

  getLayout(): FlowLayout {
    return this.layout;
  }

  /** Highlight the column of the speech being given (from the timer). */
  setCurrentSpeech(speechId: string | null): void {
    this.currentSpeech = speechId;
    this.fullRender();
  }

  activeCell(): CellRef {
    return { ...this.active };
  }

  /** Cells in the current selection, in row-major order. */
  selection(): CellRef[] {
    const a = this.anchor ?? this.active;
    const b = this.active;
    if (a.sheetId !== b.sheetId) return [{ ...b }];
    const r0 = Math.min(a.row, b.row);
    const r1 = Math.max(a.row, b.row);
    const c0 = Math.min(a.col, b.col);
    const c1 = Math.max(a.col, b.col);
    const out: CellRef[] = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push({ sheetId: b.sheetId, row: r, col: c });
    return out;
  }

  /** Move the cursor to a cell (e.g. after Send to Flow) and show it. */
  select(ref: CellRef): void {
    this.commitEdit();
    if (this.store.get().activeSheetId !== ref.sheetId && this.layout === 'tabs') {
      this.store.setActiveSheet(ref.sheetId);
    }
    this.active = { ...ref };
    this.anchor = null;
    this.render();
    this.scrollActiveIntoView();
  }

  destroy(): void {
    this.destroyed = true;
    this.unsubscribe();
    this.root.replaceChildren();
  }

  // ── DOM construction ─────────────────────────────────────────────────

  private build(): void {
    this.root.classList.add('lf-pane');
    this.root.dataset['layout'] = this.layout;
    this.root.replaceChildren();

    this.toolbar = el('div', 'lf-toolbar');
    this.tabsEl = el('div', 'lf-tabs');
    this.tabsEl.setAttribute('role', 'tablist');
    const actions = el('div', 'lf-actions');
    actions.append(
      button('+ Aff', 'Add an Aff sheet (Ctrl+K)', () => void this.promptAddSheet('aff')),
      button('+ Neg', 'Add a Neg sheet (Ctrl+J)', () => void this.promptAddSheet('neg')),
      button('Drops', 'Show unanswered arguments', () => this.host.onShowDrops?.()),
      button('⇅', 'Switch between sheet tabs and one big sheet', () => {
        const next: FlowLayout = this.layout === 'tabs' ? 'single' : 'tabs';
        this.setLayout(next);
        this.host.onLayoutChange?.(next);
      }),
    );
    this.toolbar.append(this.tabsEl, actions);

    this.errorEl = el('div', 'lf-error');
    this.errorEl.hidden = true;

    this.gridEl = el('div', 'lf-grid');
    this.gridEl.tabIndex = -1;
    this.gridEl.setAttribute('role', 'grid');
    this.gridEl.setAttribute('aria-label', 'Flow');

    this.root.append(this.toolbar, this.errorEl, this.gridEl);

    this.sink = document.createElement('textarea');
    this.sink.className = 'lf-sink';
    this.sink.setAttribute('aria-label', 'Flow: type to fill the selected cell');
    this.sink.spellcheck = false;
    this.sink.autocomplete = 'off';
    this.root.append(this.sink);
    this.sink.addEventListener('keydown', (e) => this.guard(() => this.onKeyDown(e)));
    // Text that arrives without a usable keydown (IME commit, dictation,
    // input tools) still starts editing the selected cell.
    this.sink.addEventListener('input', () =>
      this.guard(() => {
        const text = this.sink.value;
        this.sink.value = '';
        if (!text || this.editor || (this.sink as unknown as { isComposing?: boolean }).isComposing) return;
        this.anchor = null;
        this.startEdit('enter', text);
      }),
    );
    this.sink.addEventListener('compositionend', () =>
      this.guard(() => {
        const text = this.sink.value;
        this.sink.value = '';
        if (text && !this.editor) {
          this.anchor = null;
          this.startEdit('enter', text);
        }
      }),
    );
    this.sink.addEventListener('copy', (e) => this.guard(() => this.onCopy(e)));
    this.sink.addEventListener('paste', (e) => this.guard(() => this.onPaste(e)));
    this.gridEl.addEventListener('mousedown', (e) => this.guard(() => this.onMouseDown(e)));
    this.gridEl.addEventListener('dblclick', (e) => this.guard(() => this.onDoubleClick(e)));
    this.tabsEl.addEventListener('click', (e) => this.guard(() => this.onTabClick(e)));
    this.tabsEl.addEventListener('dblclick', (e) => this.guard(() => this.onTabDoubleClick(e)));
    this.setupTabDrag();
  }

  private focusSink(): void {
    this.sink.focus({ preventScroll: true });
  }

  /** Error boundary: a bug in the pane must never take the editor down. */
  private guard(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      console.error('[flow] pane error', err);
      this.showError();
    }
  }

  private showError(): void {
    this.errorEl.hidden = false;
    this.errorEl.textContent = 'The flow display hit a problem and was redrawn. Your flow is saved.';
    window.setTimeout(() => (this.errorEl.hidden = true), 6000);
    try {
      this.editor?.remove();
      this.editor = null;
      this.fullRender();
    } catch (err) {
      console.error('[flow] recovery render failed', err);
    }
  }

  // ── Rendering ────────────────────────────────────────────────────────

  private onStoreChange(reason: string): void {
    if (this.destroyed) return;
    if (reason === 'load' || reason === 'undo' || reason === 'redo') {
      this.cancelEdit(false);
      this.clampActive();
    }
    if (reason === 'active') {
      const s = this.store.activeSheet();
      if (this.layout === 'tabs' && this.active.sheetId !== s.id) {
        this.active = { sheetId: s.id, row: 0, col: 0 };
        this.anchor = null;
      }
    }
    this.queueRender();
  }

  private queueRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    queueMicrotask(() => {
      this.renderQueued = false;
      if (!this.destroyed) this.guard(() => this.render());
    });
  }

  private fullRender(): void {
    this.structureSig = '';
    this.render();
  }

  private sheetsShown(): Sheet[] {
    const f = this.store.get();
    if (this.layout === 'single') return f.sheets;
    return [this.store.activeSheet()];
  }

  private rowsShown(sheet: Sheet): number {
    if (this.layout === 'tabs') return sheet.rows.length;
    let last = -1;
    sheet.rows.forEach((r, i) => {
      if (r.some((c) => !isEmptyCell(c))) last = i;
    });
    // Keep the cursor's row visible even if it's past the used area.
    const cursorRow = this.active.sheetId === sheet.id ? this.active.row : -1;
    return Math.min(sheet.rows.length, Math.max(last + 1 + BLANK_ROWS_SINGLE, cursorRow + 1));
  }

  private visibleRows(): VisibleRow[] {
    const out: VisibleRow[] = [];
    for (const s of this.sheetsShown()) {
      const n = this.rowsShown(s);
      for (let r = 0; r < n; r++) out.push({ sheetId: s.id, row: r });
    }
    return out;
  }

  private render(): void {
    const flow = this.store.get();
    this.renderTabs(flow);
    const sheets = this.sheetsShown();
    const sig = [
      this.layout,
      this.currentSpeech ?? '',
      ...sheets.map((s) => `${s.id}:${s.name}:${s.kind}:${s.columns.map((c) => c.id).join(',')}:${this.rowsShown(s)}`),
    ].join('|');
    if (sig !== this.structureSig) {
      this.structureSig = sig;
      this.buildGrid(sheets);
    }
    for (const s of sheets) {
      const n = this.rowsShown(s);
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < s.columns.length; c++) this.patchCell(s, r, c);
      }
    }
    this.paintSelection();
    this.positionEditor();
  }

  private renderTabs(flow: Flow): void {
    const sig = flow.sheets.map((s) => `${s.id}:${s.name}:${s.kind}`).join('|') + `#${flow.activeSheetId}#${this.layout}`;
    if (this.tabsEl.dataset['sig'] === sig) return;
    this.tabsEl.dataset['sig'] = sig;
    this.tabsEl.replaceChildren(
      ...flow.sheets.map((s) => {
        const t = el('button', `lf-tab lf-${s.kind}`);
        t.type = 'button';
        t.textContent = s.name;
        t.dataset['sheet'] = s.id;
        t.draggable = true;
        t.setAttribute('role', 'tab');
        const selected = this.layout === 'tabs' ? s.id === flow.activeSheetId : s.id === this.active.sheetId;
        t.setAttribute('aria-selected', String(selected));
        t.title = 'Double-click to rename';
        t.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          void this.confirmDeleteSheet(s.id);
        });
        return t;
      }),
    );
  }

  private buildGrid(sheets: Sheet[]): void {
    this.rebuilding = true;
    try {
      this.buildGridInner(sheets);
    } finally {
      this.rebuilding = false;
    }
  }

  private buildGridInner(sheets: Sheet[]): void {
    const editorHadFocus = !!this.editor && document.activeElement === this.editor;
    this.cellEls.clear();
    this.cellSigs.clear();
    const frag = document.createDocumentFragment();
    for (const s of sheets) {
      const table = el('table', `lf-table lf-${s.kind}`);
      table.dataset['sheet'] = s.id;
      const colgroup = el('colgroup', '');
      s.columns.forEach(() => colgroup.append(el('col', '')));
      table.append(colgroup);
      const thead = el('thead', '');
      if (this.layout === 'single') {
        const tr = el('tr', 'lf-sheet-title');
        const th = el('th', `lf-${s.kind}`);
        th.colSpan = s.columns.length;
        th.textContent = s.name;
        tr.append(th);
        thead.append(tr);
      }
      const hr = el('tr', 'lf-head');
      s.columns.forEach((col, c) => {
        const th = el('th', `lf-side-${col.side}`);
        th.textContent = col.id;
        th.dataset['col'] = String(c);
        if (this.currentSpeech && col.id === this.currentSpeech) th.classList.add('lf-current');
        hr.append(th);
      });
      thead.append(hr);
      table.append(thead);
      const tbody = el('tbody', '');
      const n = this.rowsShown(s);
      for (let r = 0; r < n; r++) {
        const tr = el('tr', '');
        for (let c = 0; c < s.columns.length; c++) {
          const td = el('td', `lf-cell lf-side-${s.columns[c]!.side}`);
          td.dataset['sheet'] = s.id;
          td.dataset['row'] = String(r);
          td.dataset['col'] = String(c);
          td.setAttribute('role', 'gridcell');
          if (this.currentSpeech && s.columns[c]!.id === this.currentSpeech) td.classList.add('lf-current');
          this.cellEls.set(key(s.id, r, c), td);
          tr.append(td);
        }
        tbody.append(tr);
      }
      table.append(tbody);
      frag.append(table);
    }
    this.gridEl.replaceChildren(frag);
    // The editor was a child of a cell that no longer exists.
    if (this.editor && !this.gridEl.contains(this.editor)) {
      this.positionEditor();
      if (editorHadFocus) this.editor.focus({ preventScroll: true });
    }
  }

  private patchCell(s: Sheet, r: number, c: number): void {
    const k = key(s.id, r, c);
    const td = this.cellEls.get(k);
    if (!td) return;
    const cell: Cell = s.rows[r]?.[c] ?? { text: '' };
    const sig = `${cell.text}\u0000${cell.bold ? 1 : 0}${cell.status ?? ''}${cell.link ? cell.link.headingId : ''}\u0000${cell.cx ? 1 : 0}${cell.reason ? 1 : 0}${cell.note ?? ''}`;
    if (this.cellSigs.get(k) === sig) return;
    this.cellSigs.set(k, sig);
    td.classList.toggle('lf-bold', !!cell.bold);
    td.classList.toggle('lf-dropped', cell.status === 'dropped');
    td.classList.toggle('lf-extended', cell.status === 'extended');
    td.classList.toggle('lf-cx', !!cell.cx);
    td.classList.toggle('lf-reason', !!cell.reason);
    td.classList.toggle('lf-noted', !!cell.note);
    const text = el('span', 'lf-text');
    text.textContent = cell.text;
    const children: Node[] = [text];
    if (cell.cx || cell.reason || cell.note) {
      const marks = el('span', 'lf-marks');
      if (cell.cx) {
        const m = el('span', 'lf-mark lf-mark-cx');
        m.textContent = s.kind === 'cx' ? '★' : '?';
        m.title = s.kind === 'cx' ? 'Use in speech' : 'Asked about in CX';
        marks.append(m);
      }
      if (cell.reason) {
        const m = el('span', 'lf-mark lf-mark-reason');
        m.textContent = '⚖';
        m.title = 'Reason for decision';
        marks.append(m);
      }
      if (cell.note) {
        const m = el('span', 'lf-mark lf-mark-note');
        m.textContent = '✎';
        m.title = cell.note;
        marks.append(m);
      }
      children.push(marks);
    }
    if (cell.link) {
      const link = cell.link;
      const a = el('button', 'lf-link');
      a.type = 'button';
      a.textContent = '↗';
      a.title = `Go to card${link.docTitle ? ` in ${link.docTitle}` : ''}`;
      a.tabIndex = -1;
      a.addEventListener('mousedown', (e) => e.stopPropagation());
      a.addEventListener('click', (e) => {
        e.stopPropagation();
        this.host.onJump(link);
      });
      children.push(a);
    }
    // Never detach the open cell editor: moving a focused textarea blurs it,
    // and the editor shell then pulls focus back to the document.
    const editor = this.editor && this.editor.parentElement === td ? this.editor : null;
    for (const child of [...td.childNodes]) if (child !== editor) child.remove();
    if (editor) {
      const frag = document.createDocumentFragment();
      frag.append(...children);
      td.insertBefore(frag, editor);
    } else td.append(...children);
  }

  private paintSelection(): void {
    for (const td of this.gridEl.querySelectorAll('.lf-selected, .lf-active')) {
      td.classList.remove('lf-selected', 'lf-active');
      td.removeAttribute('aria-selected');
    }
    const sel = this.selection();
    if (sel.length > 1) {
      for (const ref of sel) this.cellEls.get(key(ref.sheetId, ref.row, ref.col))?.classList.add('lf-selected');
    }
    const act = this.cellEls.get(key(this.active.sheetId, this.active.row, this.active.col));
    act?.classList.add('lf-active');
    act?.setAttribute('aria-selected', 'true');
  }

  private scrollActiveIntoView(): void {
    const td = this.cellEls.get(key(this.active.sheetId, this.active.row, this.active.col));
    td?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private clampActive(): void {
    const sheet = this.store.sheet(this.active.sheetId) ?? this.store.activeSheet();
    this.active = {
      sheetId: sheet.id,
      row: Math.max(0, Math.min(this.active.row, sheet.rows.length - 1)),
      col: Math.max(0, Math.min(this.active.col, sheet.columns.length - 1)),
    };
    if (this.anchor && this.anchor.sheetId !== sheet.id) this.anchor = null;
    if (this.anchor) {
      this.anchor.row = Math.min(this.anchor.row, sheet.rows.length - 1);
      this.anchor.col = Math.min(this.anchor.col, sheet.columns.length - 1);
    }
  }

  // ── Navigation ───────────────────────────────────────────────────────

  private move(dRow: number, dCol: number, extend: boolean): void {
    if (extend) {
      if (!this.anchor) this.anchor = { ...this.active };
    } else {
      this.anchor = null;
    }
    const sheet = this.store.sheet(this.active.sheetId);
    if (!sheet) return;
    if (dCol !== 0) {
      this.active.col = Math.max(0, Math.min(sheet.columns.length - 1, this.active.col + dCol));
    }
    if (dRow !== 0) {
      if (this.layout === 'single' && !extend) {
        const rows = this.visibleRows();
        const i = rows.findIndex((v) => v.sheetId === this.active.sheetId && v.row === this.active.row);
        const next = rows[Math.max(0, Math.min(rows.length - 1, i + dRow))];
        if (next) {
          const target = this.store.sheet(next.sheetId)!;
          this.active = { sheetId: next.sheetId, row: next.row, col: Math.min(this.active.col, target.columns.length - 1) };
        }
      } else {
        this.active.row = Math.max(0, this.active.row + dRow);
        if (this.active.row >= sheet.rows.length) this.store.ensureRoom(sheet.id);
        this.active.row = Math.min(this.active.row, (this.store.sheet(sheet.id)?.rows.length ?? 1) - 1);
      }
    }
    this.store.breakCoalescing();
    this.render();
    this.scrollActiveIntoView();
  }

  private moveToSheet(delta: number): void {
    const sheets = this.store.get().sheets;
    const i = sheets.findIndex((s) => s.id === this.active.sheetId);
    const next = sheets[(i + delta + sheets.length) % sheets.length];
    if (!next) return;
    this.commitEdit();
    if (this.layout === 'tabs') this.store.setActiveSheet(next.id);
    this.active = { sheetId: next.id, row: 0, col: Math.min(this.active.col, next.columns.length - 1) };
    this.anchor = null;
    this.render();
    this.scrollActiveIntoView();
  }

  // ── Editing ──────────────────────────────────────────────────────────

  private startEdit(mode: EditMode, initial?: string): void {
    const ref = this.active;
    const cell = this.store.getCell(ref);
    this.editMode = mode;
    this.editOriginal = cell?.text ?? '';
    const ta = document.createElement('textarea');
    ta.className = 'lf-editor';
    ta.spellcheck = false;
    ta.value = initial ?? this.editOriginal;
    ta.rows = 1;
    ta.addEventListener('keydown', (e) => this.guard(() => this.onEditorKeyDown(e)));
    ta.addEventListener('input', () =>
      this.guard(() => {
        this.autoGrow(ta);
        this.store.setText(this.active, ta.value);
      }),
    );
    ta.addEventListener('blur', () =>
      this.guard(() => {
        // Clicking elsewhere commits, like a spreadsheet.
        if (this.editor === ta && !this.rebuilding) this.commitEdit();
      }),
    );
    this.editor = ta;
    this.positionEditor();
    ta.focus();
    const end = ta.value.length;
    ta.setSelectionRange(end, end);
    this.autoGrow(ta);
    if (initial !== undefined) this.store.setText(this.active, ta.value);
  }

  private positionEditor(): void {
    if (!this.editor) return;
    const td = this.cellEls.get(key(this.active.sheetId, this.active.row, this.active.col));
    if (!td) return;
    if (this.editor.parentElement !== td) {
      const hadFocus = document.activeElement === this.editor;
      td.append(this.editor);
      if (hadFocus) this.editor.focus();
    }
  }

  private autoGrow(ta: HTMLTextAreaElement): void {
    ta.style.height = 'auto';
    ta.style.height = `${ta.scrollHeight}px`;
  }

  /** Commit the open editor. Returns the committed text, or null if none open. */
  private commitEdit(expand = false): string | null {
    const ta = this.editor;
    if (!ta) return null;
    let text = ta.value;
    // A numbering prefix the user never typed after isn't content.
    if (this.editPrefix !== null && text.trim() === this.editPrefix.trim()) text = '';
    this.editPrefix = null;
    if (expand) {
      const expanded = expandAutocomplete(text, this.host.getAutocomplete());
      if (expanded !== null) text = expanded;
    }
    this.editor = null;
    ta.remove();
    this.store.setText(this.active, text);
    this.store.breakCoalescing();
    this.cellSigs.delete(key(this.active.sheetId, this.active.row, this.active.col));
    this.render();
    this.focusSink();
    return text;
  }

  private cancelEdit(restore = true): void {
    const ta = this.editor;
    if (!ta) return;
    this.editPrefix = null;
    this.editor = null;
    ta.remove();
    if (restore) {
      this.store.setText(this.active, this.editOriginal);
      this.store.breakCoalescing();
    }
    this.cellSigs.delete(key(this.active.sheetId, this.active.row, this.active.col));
    this.render();
    this.focusSink();
  }

  private onEditorKeyDown(e: KeyboardEvent): void {
    const ta = e.target as HTMLTextAreaElement;
    e.stopPropagation();
    if (e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Enter' && !e.shiftKey && !mod && !e.altKey) {
      e.preventDefault();
      const text = this.commitEdit(true) ?? '';
      this.move(1, 0, false);
      const prefix = nextListPrefix(text);
      if (prefix && isEmptyCell(this.store.getCell(this.active))) {
        this.startEdit('enter', prefix);
        this.editPrefix = prefix;
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      this.cancelEdit();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      this.commitEdit(true);
      this.move(0, e.shiftKey ? -1 : 1, false);
      return;
    }
    if (e.key === '`' && !mod) {
      e.preventDefault();
      this.commitEdit(true);
      this.sendSelection(e.altKey ? 'end' : 'cursor');
      return;
    }
    if (mod && !e.altKey && (e.key === 'b' || e.key === 'B')) {
      e.preventDefault();
      this.store.toggleBold([this.active]);
      return;
    }
    if (this.editMode === 'enter' && !e.shiftKey && !mod) {
      const arrows: Record<string, [number, number]> = {
        ArrowUp: [-1, 0],
        ArrowDown: [1, 0],
        ArrowLeft: [0, -1],
        ArrowRight: [0, 1],
      };
      const d = arrows[e.key];
      if (d) {
        // In "enter" mode, left/right only leave the cell at the text edges.
        const atStart = ta.selectionStart === 0 && ta.selectionEnd === 0;
        const atEnd = ta.selectionStart === ta.value.length;
        if ((e.key === 'ArrowLeft' && !atStart) || (e.key === 'ArrowRight' && !atEnd)) return;
        e.preventDefault();
        this.commitEdit(true);
        this.move(d[0], d[1], false);
      }
    }
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.target !== this.sink || e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;

    const arrows: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    if (arrows[k] && !e.altKey) {
      e.preventDefault();
      const [dr, dc] = arrows[k];
      if (mod) this.jumpToEdge(dr, dc, e.shiftKey);
      else this.move(dr, dc, e.shiftKey);
      return;
    }

    const handled = this.runPaneShortcut(e, mod);
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if (k === 'Enter' || k === 'F2') {
      e.preventDefault();
      this.startEdit('edit');
      return;
    }
    if (k === 'Tab') {
      e.preventDefault();
      this.move(0, e.shiftKey ? -1 : 1, false);
      return;
    }
    if (k === 'Delete' || k === 'Backspace') {
      e.preventDefault();
      this.store.clearCells(this.selection());
      return;
    }
    if (k === 'Escape') {
      e.preventDefault();
      if (this.anchor) {
        this.anchor = null;
        this.render();
      } else this.host.onFocusEditor?.();
      return;
    }
    if (k === 'PageDown' || k === 'PageUp') {
      e.preventDefault();
      this.move(k === 'PageDown' ? 15 : -15, 0, e.shiftKey);
      return;
    }
    if (k === 'Home') {
      e.preventDefault();
      if (mod) this.select({ sheetId: this.active.sheetId, row: 0, col: 0 });
      else this.move(0, -99, e.shiftKey);
      return;
    }
    if (k === 'End') {
      e.preventDefault();
      this.move(0, 99, e.shiftKey);
      return;
    }
    // Printable character: start typing into the cell.
    if (k.length === 1 && !mod && !e.altKey) {
      e.preventDefault();
      this.anchor = null;
      this.startEdit('enter', k);
    }
  }

  /** Flow-only shortcuts (only fire while the flow has focus). */
  private runPaneShortcut(e: KeyboardEvent, mod: boolean): boolean {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === '`' && !mod) {
      this.sendSelection(e.altKey ? 'end' : 'cursor');
      return true;
    }
    if (!mod) return false;
    const sheetId = this.active.sheetId;
    if (!e.shiftKey && !e.altKey) {
      switch (k) {
        case 'z':
          this.store.undo();
          return true;
        case 'y':
          this.store.redo();
          return true;
        case 'b':
          this.store.toggleBold(this.selection());
          return true;
        case 'd':
          this.store.toggleStatus(this.selection(), 'dropped');
          return true;
        case 'e':
          // Mod-E switches between flow and doc (same as from the editor).
          this.host.onFocusEditor?.();
          return true;
        case 'm':
        case 'Enter':
          this.store.insertRow(sheetId, this.active.row + 1);
          this.move(1, 0, false);
          return true;
        case 'k':
          void this.promptAddSheet('aff');
          return true;
        case 'j':
          void this.promptAddSheet('neg');
          return true;
        case 'o':
        case 'PageUp':
          this.moveToSheet(-1);
          return true;
        case 'p':
        case 'PageDown':
          this.moveToSheet(1);
          return true;
        case 'r':
          void this.promptRename(sheetId);
          return true;
        case 't':
          this.host.onAddAutocomplete?.();
          return true;
        case 'a': {
          const s = this.store.sheet(sheetId);
          if (!s) return false;
          this.anchor = { sheetId, row: 0, col: 0 };
          this.active = { sheetId, row: s.rows.length - 1, col: s.columns.length - 1 };
          this.render();
          return true;
        }
      }
    }
    if (e.shiftKey && !e.altKey) {
      switch (k) {
        case 'z':
          this.store.redo();
          return true;
        case 'e':
          this.extendSelection();
          return true;
        case 'q':
          this.cxSelection();
          return true;
        case 'v':
          this.store.toggleFlag(this.selection(), 'reason');
          return true;
        case 'f': {
          const text = this.store.getCell(this.active)?.text.trim() ?? '';
          if (text) this.host.onFindBlock?.(text);
          else this.host.onMessage?.('Pick a cell with an argument on it to search your files for a block.');
          return true;
        }
        case 'a':
          this.host.onAnswerCheck?.();
          return true;
        case 'Delete':
        case 'Backspace': {
          const sel = this.selection();
          const r0 = Math.min(...sel.map((s) => s.row));
          const r1 = Math.max(...sel.map((s) => s.row));
          this.store.deleteRows(sheetId, r0, r1 - r0 + 1);
          this.anchor = null;
          this.clampActive();
          return true;
        }
      }
    }
    if (e.altKey && !e.shiftKey && k === 'm') {
      void this.editNote();
      return true;
    }
    return false;
  }

  /**
   * Ctrl+Shift+E. With a speech running to the right of the selection on the
   * same side, carry each argument forward into it ("→ text", card link kept).
   * Otherwise toggle the "extended" mark as before.
   */
  private extendSelection(): void {
    const sheet = this.store.sheet(this.active.sheetId);
    const sel = this.selection().filter((r) => !isEmptyCell(this.store.getCell(r)));
    const target = sheet && this.currentSpeech ? sheet.columns.findIndex((c) => c.id === this.currentSpeech) : -1;
    const fits =
      sheet && target >= 0 && sel.length > 0 && sel.every((r) => r.col < target && sheet.columns[r.col]!.side === sheet.columns[target]!.side);
    if (!fits) {
      this.store.toggleStatus(this.selection(), 'extended');
      return;
    }
    // Bottom-up, so rows inserted for one extension don't shift the next.
    let last: CellRef | null = null;
    for (const ref of [...sel].sort((a, b) => b.row - a.row || a.col - b.col)) last = this.store.extendForward(ref, target) ?? last;
    if (last && sel.length === 1) this.select(last);
  }

  /** Ctrl+Shift+Q: queue a CX question, or on the CX sheet mark an answer "use in speech". */
  private cxSelection(): void {
    const sheet = this.store.sheet(this.active.sheetId);
    if (!sheet) return;
    const sel = this.selection().filter((r) => !isEmptyCell(this.store.getCell(r)));
    if (sel.length === 0) return;
    if (sheet.kind === 'cx') {
      this.store.toggleFlag(sel, 'cx');
      return;
    }
    let n = 0;
    for (const ref of sel) {
      if (this.store.getCell(ref)?.cx) continue;
      if (this.store.addCxQuestion(ref)) n++;
    }
    this.host.onMessage?.(n ? `Added ${n} question${n === 1 ? '' : 's'} to the CX sheet` : 'Already on the CX sheet');
  }

  /** Ctrl+Alt+M: add or edit the note on the active cell. */
  private async editNote(): Promise<void> {
    const ref = { ...this.active };
    const cell = this.store.getCell(ref);
    const ask = this.host.prompt ?? ((m: string, i: string) => Promise.resolve(window.prompt(m, i)));
    const next = await ask(cell?.note ? 'Edit the note on this cell (empty to remove)' : 'Note on this cell', cell?.note ?? '');
    if (next === null) return;
    this.store.setNote(ref, next);
    this.focus();
  }

  private jumpToEdge(dRow: number, dCol: number, extend: boolean): void {
    const sheet = this.store.sheet(this.active.sheetId);
    if (!sheet) return;
    if (dCol !== 0) {
      this.move(0, dCol * sheet.columns.length, extend);
      return;
    }
    // Ctrl+Up/Down: jump to the next/previous filled cell in this column.
    const col = this.active.col;
    let r = this.active.row + dRow;
    while (r >= 0 && r < sheet.rows.length && isEmptyCell(sheet.rows[r]![col])) r += dRow;
    const target = Math.max(0, Math.min(sheet.rows.length - 1, r));
    this.move(target - this.active.row, 0, extend);
  }

  private sendSelection(where: SendWhere): void {
    const sheet = this.store.sheet(this.active.sheetId);
    if (!sheet) return;
    const refs = this.selection().filter((r) => !isEmptyCell(this.store.getCell(r)));
    if (refs.length === 0) return;
    this.host.onSendToSpeech(sheet, refs, where);
  }

  // ── Mouse ────────────────────────────────────────────────────────────

  private cellFromEvent(e: Event): Pos | null {
    const td = (e.target as HTMLElement).closest<HTMLElement>('td.lf-cell');
    if (!td || !this.gridEl.contains(td)) return null;
    return { sheetId: td.dataset['sheet']!, row: Number(td.dataset['row']), col: Number(td.dataset['col']) };
  }

  private onMouseDown(e: MouseEvent): void {
    if ((e.target as HTMLElement).classList.contains('lf-editor')) return;
    const th = (e.target as HTMLElement).closest<HTMLElement>('thead th[data-col]');
    if (th) {
      // Header click selects the whole column.
      e.preventDefault();
      const sheetId = th.closest<HTMLElement>('table')!.dataset['sheet']!;
      const col = Number(th.dataset['col']);
      const s = this.store.sheet(sheetId);
      if (!s) return;
      this.commitEdit();
      this.anchor = { sheetId, row: 0, col };
      this.active = { sheetId, row: s.rows.length - 1, col };
      this.render();
      this.focusSink();
      return;
    }
    const pos = this.cellFromEvent(e);
    if (!pos) return;
    e.preventDefault();
    this.commitEdit();
    if (e.shiftKey && pos.sheetId === this.active.sheetId) {
      if (!this.anchor) this.anchor = { ...this.active };
    } else this.anchor = null;
    this.active = pos;
    this.store.breakCoalescing();
    this.render();
    this.focusSink();

    // Drag to select a range.
    const onMove = (ev: MouseEvent) => {
      const p = this.cellFromEvent(ev);
      if (!p || p.sheetId !== this.active.sheetId) return;
      if (p.row === this.active.row && p.col === this.active.col) return;
      if (!this.anchor) this.anchor = { ...pos };
      this.active = p;
      this.paintSelection();
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  private onDoubleClick(e: MouseEvent): void {
    const pos = this.cellFromEvent(e);
    if (!pos || this.editor) return;
    this.active = pos;
    this.anchor = null;
    this.startEdit('edit');
  }

  // ── Clipboard ────────────────────────────────────────────────────────

  private onCopy(e: ClipboardEvent): void {
    if (this.editor) return;
    const sel = this.selection();
    const rows = new Map<number, string[]>();
    for (const ref of sel) {
      const list = rows.get(ref.row) ?? [];
      list.push(this.store.getCell(ref)?.text ?? '');
      rows.set(ref.row, list);
    }
    const text = [...rows.values()].map((r) => r.join('\t')).join('\n');
    e.clipboardData?.setData('text/plain', text);
    e.preventDefault();
  }

  private onPaste(e: ClipboardEvent): void {
    if (this.editor) return;
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (!text) return;
    e.preventDefault();
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
    const sheet = this.store.sheet(this.active.sheetId);
    if (!sheet) return;
    const refs: Array<{ ref: CellRef; text: string }> = [];
    lines.forEach((line, i) => {
      line.split('\t').forEach((part, j) => {
        const col = this.active.col + j;
        if (col < sheet.columns.length) refs.push({ ref: { sheetId: sheet.id, row: this.active.row + i, col }, text: part });
      });
    });
    // One undo step for the whole paste.
    const byKey = new Map(refs.map((r) => [key(r.ref.sheetId, r.ref.row, r.ref.col), r.text]));
    this.store.updateCells(
      refs.map((r) => r.ref),
      (c, ref) => {
        c.text = byKey.get(key(ref.sheetId, ref.row, ref.col)) ?? c.text;
      },
      'paste',
    );
    this.store.ensureRoom(sheet.id);
  }

  // ── Tabs ─────────────────────────────────────────────────────────────

  private onTabClick(e: MouseEvent): void {
    const t = (e.target as HTMLElement).closest<HTMLElement>('.lf-tab');
    if (!t) return;
    const id = t.dataset['sheet']!;
    this.commitEdit();
    if (this.layout === 'tabs') {
      this.store.setActiveSheet(id);
    } else {
      this.active = { sheetId: id, row: 0, col: 0 };
      this.anchor = null;
      this.render();
      this.gridEl.querySelector(`table[data-sheet="${cssEscape(id)}"]`)?.scrollIntoView({ block: 'start' });
    }
    this.focusSink();
  }

  private onTabDoubleClick(e: MouseEvent): void {
    const t = (e.target as HTMLElement).closest<HTMLElement>('.lf-tab');
    if (t) void this.promptRename(t.dataset['sheet']!);
  }

  private setupTabDrag(): void {
    let dragId: string | null = null;
    this.tabsEl.addEventListener('dragstart', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('.lf-tab');
      dragId = t?.dataset['sheet'] ?? null;
      if (dragId && e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/x-ledger-sheet', dragId);
      }
    });
    this.tabsEl.addEventListener('dragover', (e) => {
      if (dragId) e.preventDefault();
    });
    this.tabsEl.addEventListener('drop', (e) => {
      if (!dragId) return;
      e.preventDefault();
      const t = (e.target as HTMLElement).closest<HTMLElement>('.lf-tab');
      const sheets = this.store.get().sheets;
      const to = t ? sheets.findIndex((s) => s.id === t.dataset['sheet']) : sheets.length - 1;
      this.guard(() => this.store.moveSheet(dragId!, to));
      dragId = null;
    });
    this.tabsEl.addEventListener('dragend', () => (dragId = null));
  }

  private async ask(message: string, initial: string): Promise<string | null> {
    if (this.host.prompt) return this.host.prompt(message, initial);
    return window.prompt(message, initial);
  }

  private async promptAddSheet(kind: SheetKind): Promise<void> {
    this.commitEdit();
    const count = this.store.get().sheets.filter((s) => s.kind === kind).length;
    const suggestion = kind === 'aff' ? (count === 0 ? 'AC' : `Aff ${count + 1}`) : count === 0 ? 'NC' : `Off ${count + 1}`;
    const name = await this.ask(kind === 'aff' ? 'Name the Aff sheet' : 'Name the Neg sheet (e.g. T, K, NC – Kant)', suggestion);
    if (!name?.trim()) return this.focus();
    const template = templateForName(name);
    const prefill = template ? templateCells(template) : undefined;
    const id = this.store.addSheet(name.trim(), kind, undefined, prefill);
    // Start under the template's labels, ready to flow.
    this.active = { sheetId: id, row: 0, col: prefill ? 1 : 0 };
    this.anchor = null;
    this.render();
    this.focus();
  }

  private async promptRename(id: string): Promise<void> {
    const s = this.store.sheet(id);
    if (!s) return;
    this.commitEdit();
    const name = await this.ask('Rename sheet', s.name);
    if (name?.trim()) this.store.renameSheet(id, name);
    this.focus();
  }

  private async confirmDeleteSheet(id: string): Promise<void> {
    const s = this.store.sheet(id);
    if (!s || this.store.get().sheets.length <= 1) return;
    const used = s.rows.some((r) => r.some((c) => !isEmptyCell(c)));
    if (used) {
      const msg = `Delete the sheet "${s.name}"? You can undo with Ctrl+Z.`;
      const ok = this.host.confirm ? await this.host.confirm(msg) : window.confirm(msg);
      if (!ok) return;
    }
    this.commitEdit();
    this.store.deleteSheet(id);
    this.clampActive();
    this.render();
  }
}

// ── helpers ────────────────────────────────────────────────────────────

function key(sheetId: string, row: number, col: number): string {
  return `${sheetId}:${row}:${col}`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}

function button(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', 'lf-btn');
  b.type = 'button';
  b.textContent = label;
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

function cssEscape(s: string): string {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&');
}
