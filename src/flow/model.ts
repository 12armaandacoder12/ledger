/**
 * Ledger flow data model.
 *
 * A Flow is a set of Sheets. Each Sheet is a grid: rows × columns, where each
 * column is a speech (AC | NC | 1AR | NR | 2AR for LD). The model is plain
 * JSON so it serializes into round files without conversion.
 *
 * Every mutation goes through FlowStore so undo/redo and change listeners
 * (autosave, re-render) see all edits.
 */

export const FLOW_SCHEMA_VERSION = 1;

export type Side = 'aff' | 'neg';

export interface SpeechColumn {
  /** Short label shown in the column header, e.g. "1AR". */
  id: string;
  side: Side;
  /** Speech length in seconds (for timer presets and the time-fit check). */
  seconds: number;
}

/** LD speech order. CX periods are flowed on the CX sheet instead. */
export const LD_SPEECHES: readonly SpeechColumn[] = [
  { id: 'AC', side: 'aff', seconds: 6 * 60 },
  { id: 'NC', side: 'neg', seconds: 7 * 60 },
  { id: '1AR', side: 'aff', seconds: 4 * 60 },
  { id: 'NR', side: 'neg', seconds: 6 * 60 },
  { id: '2AR', side: 'aff', seconds: 3 * 60 },
];

export const CX_COLUMNS: readonly SpeechColumn[] = [
  { id: 'CX of AC', side: 'neg', seconds: 3 * 60 },
  { id: 'CX of NC', side: 'aff', seconds: 3 * 60 },
];

export interface CellLink {
  /** Stable document id (CardMirror docId). */
  docId: string;
  /** Stable heading UUID inside that document ('' when unknown). */
  headingId: string;
  docTitle?: string;
  /** Provenance token from the editor's extractor; resolves the exact line. */
  token?: string;
}

export type CellStatus = 'dropped' | 'extended';

export interface Cell {
  text: string;
  bold?: boolean;
  status?: CellStatus;
  link?: CellLink;
  /** Marked "ask in CX" (opponent's argument) or "use in speech" (a CX answer). */
  cx?: boolean;
  /** Judge mode: a reason for decision (voting issue) for the ballot. */
  reason?: boolean;
  /** A comment on the cell (a coach's note, or your own). */
  note?: string;
}

/** Boolean cell marks that toggle on and off. */
export type CellFlag = 'cx' | 'reason';

export type SheetKind = 'aff' | 'neg' | 'cx';

export interface Sheet {
  id: string;
  name: string;
  kind: SheetKind;
  columns: SpeechColumn[];
  /** rows[r][c]; every row has exactly columns.length cells. */
  rows: Cell[][];
}

export interface Flow {
  version: number;
  sheets: Sheet[];
  activeSheetId: string;
}

export interface CellRef {
  sheetId: string;
  row: number;
  col: number;
}

const DEFAULT_ROWS = 30;

let idCounter = 0;
export function newId(prefix = 's'): string {
  idCounter = (idCounter + 1) % 1e6;
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${rand}${idCounter.toString(36)}`;
}

export function emptyCell(): Cell {
  return { text: '' };
}

export function isEmptyCell(c: Cell | undefined): boolean {
  return !c || (c.text.trim() === '' && !c.link);
}

export function emptyRow(cols: number): Cell[] {
  return Array.from({ length: cols }, emptyCell);
}

export function columnsFor(kind: SheetKind): SpeechColumn[] {
  return (kind === 'cx' ? CX_COLUMNS : LD_SPEECHES).map((c) => ({ ...c }));
}

export function createSheet(name: string, kind: SheetKind, rows = DEFAULT_ROWS): Sheet {
  const columns = columnsFor(kind);
  return {
    id: newId('sheet'),
    name,
    kind,
    columns,
    rows: Array.from({ length: rows }, () => emptyRow(columns.length)),
  };
}

/** A new round's flow: AC sheet, one NC sheet, and CX notes. */
export function createFlow(): Flow {
  const ac = createSheet('AC', 'aff');
  const nc = createSheet('NC', 'neg');
  const cx = createSheet('CX', 'cx', 20);
  return { version: FLOW_SCHEMA_VERSION, sheets: [ac, nc, cx], activeSheetId: ac.id };
}

export function cloneFlow(f: Flow): Flow {
  return JSON.parse(JSON.stringify(f)) as Flow;
}

/**
 * Validate and repair a flow read from disk. Never throws on recoverable
 * damage: ragged rows are padded, unknown fields dropped, a missing active
 * sheet is reset. Throws only when the input is not a flow at all.
 */
export function normalizeFlow(input: unknown): Flow {
  if (!input || typeof input !== 'object') throw new Error('Not a flow');
  const raw = input as Partial<Flow>;
  if (!Array.isArray(raw.sheets)) throw new Error('Flow has no sheets');
  const sheets: Sheet[] = raw.sheets
    .filter((s): s is Sheet => !!s && typeof s === 'object')
    .map((s) => {
      const kind: SheetKind = s.kind === 'neg' || s.kind === 'cx' ? s.kind : 'aff';
      const columns =
        Array.isArray(s.columns) && s.columns.length > 0
          ? s.columns.map((c) => ({
              id: String(c?.id ?? ''),
              side: (c?.side === 'neg' ? 'neg' : 'aff') as Side,
              seconds: Number.isFinite(c?.seconds) ? Number(c.seconds) : 0,
            }))
          : columnsFor(kind);
      const rows = (Array.isArray(s.rows) ? s.rows : []).map((r) => {
        const cells = (Array.isArray(r) ? r : []).slice(0, columns.length).map(normalizeCell);
        while (cells.length < columns.length) cells.push(emptyCell());
        return cells;
      });
      if (rows.length === 0) rows.push(emptyRow(columns.length));
      return {
        id: typeof s.id === 'string' && s.id ? s.id : newId('sheet'),
        name: typeof s.name === 'string' ? s.name : 'Sheet',
        kind,
        columns,
        rows,
      };
    });
  if (sheets.length === 0) sheets.push(createSheet('AC', 'aff'));
  const activeSheetId = sheets.some((s) => s.id === raw.activeSheetId)
    ? (raw.activeSheetId as string)
    : sheets[0]!.id;
  return { version: FLOW_SCHEMA_VERSION, sheets, activeSheetId };
}

function normalizeCell(c: unknown): Cell {
  if (typeof c === 'string') return { text: c };
  if (!c || typeof c !== 'object') return emptyCell();
  const raw = c as Partial<Cell>;
  const cell: Cell = { text: typeof raw.text === 'string' ? raw.text : '' };
  if (raw.bold) cell.bold = true;
  if (raw.status === 'dropped' || raw.status === 'extended') cell.status = raw.status;
  if (raw.cx === true) cell.cx = true;
  if (raw.reason === true) cell.reason = true;
  if (typeof raw.note === 'string' && raw.note.trim()) cell.note = raw.note.slice(0, 4000);
  if (raw.link && typeof raw.link.docId === 'string' && typeof raw.link.headingId === 'string') {
    cell.link = { docId: raw.link.docId, headingId: raw.link.headingId };
    if (typeof raw.link.docTitle === 'string') cell.link.docTitle = raw.link.docTitle;
    if (typeof raw.link.token === 'string') cell.link.token = raw.link.token;
  }
  return cell;
}

// ── Store ──────────────────────────────────────────────────────────────

export type FlowListener = (flow: Flow, reason: string) => void;

const UNDO_LIMIT = 300;

export class FlowStore {
  private flow: Flow;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private listeners = new Set<FlowListener>();
  /** Coalesce consecutive typing into one undo step. */
  private lastCoalesceKey: string | null = null;

  constructor(flow: Flow = createFlow()) {
    this.flow = normalizeFlow(flow);
  }

  get(): Flow {
    return this.flow;
  }

  sheet(id: string = this.flow.activeSheetId): Sheet | undefined {
    return this.flow.sheets.find((s) => s.id === id);
  }

  activeSheet(): Sheet {
    return this.sheet() ?? this.flow.sheets[0]!;
  }

  subscribe(fn: FlowListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Replace the whole flow (loading a round). Clears history. */
  load(flow: Flow): void {
    this.flow = normalizeFlow(flow);
    this.undoStack = [];
    this.redoStack = [];
    this.lastCoalesceKey = null;
    this.emit('load');
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (prev === undefined) return false;
    this.redoStack.push(JSON.stringify(this.flow));
    this.flow = JSON.parse(prev) as Flow;
    this.lastCoalesceKey = null;
    this.emit('undo');
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (next === undefined) return false;
    this.undoStack.push(JSON.stringify(this.flow));
    this.flow = JSON.parse(next) as Flow;
    this.lastCoalesceKey = null;
    this.emit('redo');
    return true;
  }

  /**
   * Run a mutation with undo support. `coalesceKey`: consecutive mutations
   * with the same key share one undo entry (used while typing in a cell).
   */
  private mutate(reason: string, fn: (f: Flow) => boolean | void, coalesceKey?: string): boolean {
    const before = JSON.stringify(this.flow);
    const draft = JSON.parse(before) as Flow;
    const result = fn(draft);
    if (result === false) return false;
    const after = JSON.stringify(draft);
    if (after === before) return false;
    if (!coalesceKey || coalesceKey !== this.lastCoalesceKey) {
      this.undoStack.push(before);
      if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    }
    this.lastCoalesceKey = coalesceKey ?? null;
    this.redoStack = [];
    this.flow = draft;
    this.emit(reason);
    return true;
  }

  /** End typing coalescing (e.g. when leaving a cell). */
  breakCoalescing(): void {
    this.lastCoalesceKey = null;
  }

  private emit(reason: string): void {
    for (const fn of this.listeners) {
      try {
        fn(this.flow, reason);
      } catch (err) {
        console.error('[flow] listener failed', err);
      }
    }
  }

  // ── Cells ──

  getCell(ref: CellRef): Cell | undefined {
    return this.sheet(ref.sheetId)?.rows[ref.row]?.[ref.col];
  }

  setText(ref: CellRef, text: string, coalesce = true): boolean {
    return this.mutate(
      'cell',
      (f) => {
        const cell = cellAt(f, ref, true);
        if (!cell) return false;
        cell.text = text;
        if (text.trim() === '') {
          delete cell.status;
        }
        return true;
      },
      coalesce ? `text:${ref.sheetId}:${ref.row}:${ref.col}` : undefined,
    );
  }

  updateCells(refs: CellRef[], fn: (c: Cell, ref: CellRef) => void, reason = 'format'): boolean {
    return this.mutate(reason, (f) => {
      let any = false;
      for (const ref of refs) {
        const cell = cellAt(f, ref, true);
        if (cell) {
          fn(cell, ref);
          any = true;
        }
      }
      return any;
    });
  }

  toggleBold(refs: CellRef[]): boolean {
    const allBold = refs.every((r) => this.getCell(r)?.bold);
    return this.updateCells(refs, (c) => {
      if (allBold) delete c.bold;
      else c.bold = true;
    });
  }

  toggleStatus(refs: CellRef[], status: CellStatus): boolean {
    const all = refs.every((r) => this.getCell(r)?.status === status);
    return this.updateCells(refs, (c) => {
      if (all) delete c.status;
      else c.status = status;
    });
  }

  clearCells(refs: CellRef[]): boolean {
    return this.updateCells(
      refs,
      (c) => {
        c.text = '';
        delete c.bold;
        delete c.status;
        delete c.link;
        delete c.cx;
        delete c.reason;
        delete c.note;
      },
      'clear',
    );
  }

  /** Toggle a mark on the non-empty cells in `refs` (all on → all off). */
  toggleFlag(refs: CellRef[], flag: CellFlag): boolean {
    const filled = refs.filter((r) => !isEmptyCell(this.getCell(r)));
    if (filled.length === 0) return false;
    const all = filled.every((r) => this.getCell(r)?.[flag]);
    return this.updateCells(filled, (c) => {
      if (all) delete c[flag];
      else c[flag] = true;
    });
  }

  /** Set (or with an empty string, remove) a cell's note. */
  setNote(ref: CellRef, note: string): boolean {
    return this.updateCells(
      [ref],
      (c) => {
        const t = note.trim();
        if (t) c.note = t.slice(0, 4000);
        else delete c.note;
      },
      'note',
    );
  }

  /**
   * Extend an argument into a later column: write "→ text" (keeping the card
   * link) on the same row of `toCol`, or on a new row just below when that
   * cell is taken, and mark the source extended. Returns the new cell's ref.
   */
  extendForward(ref: CellRef, toCol: number): CellRef | null {
    let out: CellRef | null = null;
    this.mutate('extend', (f) => {
      const sheet = f.sheets.find((s) => s.id === ref.sheetId);
      const src = sheet?.rows[ref.row]?.[ref.col];
      if (!sheet || !src || isEmptyCell(src) || toCol <= ref.col || toCol >= sheet.columns.length) return false;
      let row = ref.row;
      if (!isEmptyCell(sheet.rows[row]![toCol])) {
        row = ref.row + 1;
        sheet.rows.splice(row, 0, emptyRow(sheet.columns.length));
      }
      const text = src.text.replace(/^\s*(→\s*)+/, '');
      const cell: Cell = { text: `→ ${text}` };
      if (src.link) cell.link = { ...src.link };
      sheet.rows[row]![toCol] = cell;
      src.status = 'extended';
      ensureTrailingRows(sheet);
      out = { sheetId: sheet.id, row, col: toCol };
      return true;
    });
    return out;
  }

  /**
   * Add "? text" for an opponent argument to the CX sheet: the CX of the
   * speech it came from (CX of AC for aff arguments, CX of NC for neg),
   * below the questions already there. Creates the CX sheet if missing.
   */
  addCxQuestion(ref: CellRef): CellRef | null {
    const srcSheet = this.sheet(ref.sheetId);
    const src = this.getCell(ref);
    if (!srcSheet || !src || isEmptyCell(src) || srcSheet.kind === 'cx') return null;
    const side = srcSheet.columns[ref.col]?.side ?? 'aff';
    let out: CellRef | null = null;
    this.mutate('cx', (f) => {
      let cx = f.sheets.find((s) => s.kind === 'cx');
      if (!cx) {
        cx = createSheet('CX', 'cx');
        f.sheets.push(cx);
      }
      // CX of AC (asked by the neg) is about aff arguments; CX of NC the reverse.
      const col = Math.max(0, cx.columns.findIndex((c) => c.side !== side));
      let row = 0;
      for (let r = 0; r < cx.rows.length; r++) if (!isEmptyCell(cx.rows[r]![col])) row = r + 1;
      while (row >= cx.rows.length) cx.rows.push(emptyRow(cx.columns.length));
      const q: Cell = { text: `? ${src.text.replace(/^\s*\?\s*/, '')}` };
      if (src.link) q.link = { ...src.link };
      cx.rows[row]![col] = q;
      f.sheets.find((s) => s.id === ref.sheetId)!.rows[ref.row]![ref.col]!.cx = true;
      ensureTrailingRows(cx);
      out = { sheetId: cx.id, row, col };
      return true;
    });
    return out;
  }

  /**
   * Write items down a column starting at (row, col), one per row, without
   * overwriting non-empty cells: occupied rows are skipped. Grows the sheet as
   * needed. Returns the refs written.
   */
  fillColumn(
    sheetId: string,
    col: number,
    startRow: number,
    items: Array<Pick<Cell, 'text' | 'link' | 'bold'>>,
  ): CellRef[] {
    const written: CellRef[] = [];
    this.mutate('fill', (f) => {
      const sheet = f.sheets.find((s) => s.id === sheetId);
      if (!sheet || col < 0 || col >= sheet.columns.length) return false;
      let row = Math.max(0, startRow);
      for (const item of items) {
        while (row < sheet.rows.length && !isEmptyCell(sheet.rows[row]![col])) row++;
        while (row >= sheet.rows.length) sheet.rows.push(emptyRow(sheet.columns.length));
        const cell: Cell = { text: item.text };
        if (item.bold) cell.bold = true;
        if (item.link) cell.link = { ...item.link };
        sheet.rows[row]![col] = cell;
        written.push({ sheetId, row, col });
        row++;
      }
      if (written.length === 0) return false;
      ensureTrailingRows(sheet);
      return true;
    });
    return written;
  }

  // ── Rows ──

  insertRow(sheetId: string, at: number, count = 1): boolean {
    return this.mutate('rows', (f) => {
      const sheet = f.sheets.find((s) => s.id === sheetId);
      if (!sheet) return false;
      const idx = Math.max(0, Math.min(at, sheet.rows.length));
      const fresh = Array.from({ length: count }, () => emptyRow(sheet.columns.length));
      sheet.rows.splice(idx, 0, ...fresh);
      return true;
    });
  }

  deleteRows(sheetId: string, from: number, count = 1): boolean {
    return this.mutate('rows', (f) => {
      const sheet = f.sheets.find((s) => s.id === sheetId);
      if (!sheet || from < 0 || from >= sheet.rows.length) return false;
      sheet.rows.splice(from, count);
      if (sheet.rows.length === 0) sheet.rows.push(emptyRow(sheet.columns.length));
      return true;
    });
  }

  /** Keep a few blank rows below the last used row so there's room to flow. */
  ensureRoom(sheetId: string): void {
    const sheet = this.sheet(sheetId);
    if (!sheet || !needsTrailingRows(sheet)) return;
    // Not an undoable edit: mutate in place and notify.
    ensureTrailingRows(sheet);
    this.emit('rows');
  }

  // ── Sheets ──

  setActiveSheet(id: string): void {
    if (id === this.flow.activeSheetId || !this.sheet(id)) return;
    // Switching tabs is view state; it's saved but not undoable.
    this.flow.activeSheetId = id;
    this.lastCoalesceKey = null;
    this.emit('active');
  }

  /** Add a sheet. `firstColumn` pre-fills the first column (a template). */
  addSheet(name: string, kind: SheetKind, afterId?: string, firstColumn?: Cell[]): string {
    const sheet = createSheet(name, kind);
    firstColumn?.forEach((cell, i) => {
      if (sheet.rows[i]) sheet.rows[i]![0] = { ...cell };
    });
    this.mutate('sheets', (f) => {
      const idx = afterId ? f.sheets.findIndex((s) => s.id === afterId) : -1;
      if (idx >= 0) f.sheets.splice(idx + 1, 0, sheet);
      else {
        // New aff sheets go after the last aff sheet, neg after the last neg,
        // CX at the end — so tabs stay grouped by side.
        let insertAt = f.sheets.length;
        if (kind !== 'cx') {
          const lastSame = findLastIndex(f.sheets, (s) => s.kind === kind);
          const firstCx = f.sheets.findIndex((s) => s.kind === 'cx');
          insertAt = lastSame >= 0 ? lastSame + 1 : firstCx >= 0 ? firstCx : f.sheets.length;
          if (kind === 'aff' && lastSame < 0) insertAt = 0;
        }
        f.sheets.splice(insertAt, 0, sheet);
      }
      f.activeSheetId = sheet.id;
    });
    return sheet.id;
  }

  renameSheet(id: string, name: string): boolean {
    const trimmed = name.trim();
    if (!trimmed) return false;
    return this.mutate('sheets', (f) => {
      const s = f.sheets.find((x) => x.id === id);
      if (!s) return false;
      s.name = trimmed;
      return true;
    });
  }

  deleteSheet(id: string): boolean {
    return this.mutate('sheets', (f) => {
      const idx = f.sheets.findIndex((s) => s.id === id);
      if (idx < 0 || f.sheets.length <= 1) return false;
      f.sheets.splice(idx, 1);
      if (f.activeSheetId === id) f.activeSheetId = f.sheets[Math.max(0, idx - 1)]!.id;
      return true;
    });
  }

  moveSheet(id: string, toIndex: number): boolean {
    return this.mutate('sheets', (f) => {
      const from = f.sheets.findIndex((s) => s.id === id);
      if (from < 0) return false;
      const [s] = f.sheets.splice(from, 1);
      if (!s) return false;
      f.sheets.splice(Math.max(0, Math.min(toIndex, f.sheets.length)), 0, s);
      return true;
    });
  }
}

function cellAt(f: Flow, ref: CellRef, grow: boolean): Cell | undefined {
  const sheet = f.sheets.find((s) => s.id === ref.sheetId);
  if (!sheet || ref.col < 0 || ref.col >= sheet.columns.length || ref.row < 0) return undefined;
  if (ref.row >= sheet.rows.length) {
    if (!grow) return undefined;
    while (sheet.rows.length <= ref.row) sheet.rows.push(emptyRow(sheet.columns.length));
  }
  return sheet.rows[ref.row]![ref.col];
}

const TRAILING_BLANK_ROWS = 8;

function lastUsedRow(sheet: Sheet): number {
  for (let r = sheet.rows.length - 1; r >= 0; r--) {
    if (sheet.rows[r]!.some((c) => !isEmptyCell(c))) return r;
  }
  return -1;
}

function needsTrailingRows(sheet: Sheet): boolean {
  return sheet.rows.length - 1 - lastUsedRow(sheet) < TRAILING_BLANK_ROWS;
}

function ensureTrailingRows(sheet: Sheet): void {
  const want = lastUsedRow(sheet) + 1 + TRAILING_BLANK_ROWS;
  while (sheet.rows.length < want) sheet.rows.push(emptyRow(sheet.columns.length));
}

function findLastIndex<T>(arr: T[], pred: (x: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i]!)) return i;
  return -1;
}

// ── Queries ──

/** Text of a sheet as tab-separated rows (copy / export). */
export function sheetToTsv(sheet: Sheet): string {
  const header = sheet.columns.map((c) => c.id).join('\t');
  const body = sheet.rows
    .slice(0, lastUsedRow(sheet) + 1)
    .map((r) => r.map((c) => c.text.replace(/[\t\n]/g, ' ')).join('\t'));
  return [header, ...body].join('\n');
}

export interface DropInfo {
  sheetId: string;
  sheetName: string;
  row: number;
  col: number;
  text: string;
  /** The speech that should have answered it. */
  answerSpeech: string;
}

/**
 * Arguments that went unanswered: a cell in speech column c whose row has
 * nothing in any later column of the opposing side, when the next opposing
 * speech column already has content somewhere on the sheet (i.e. that speech
 * happened). Cells marked "extended" are still checked; "dropped" ones are
 * reported as-is.
 */
export function findDrops(flow: Flow): DropInfo[] {
  const out: DropInfo[] = [];
  for (const sheet of flow.sheets) {
    if (sheet.kind === 'cx') continue;
    const colUsed = sheet.columns.map((_, c) => sheet.rows.some((r) => !isEmptyCell(r[c])));
    for (let c = 0; c < sheet.columns.length; c++) {
      const side = sheet.columns[c]!.side;
      const answerCol = sheet.columns.findIndex((col, i) => i > c && col.side !== side);
      if (answerCol < 0 || !colUsed[answerCol]) continue;
      for (let r = 0; r < sheet.rows.length; r++) {
        const row = sheet.rows[r]!;
        const cell = row[c];
        if (!cell || isEmptyCell(cell)) continue;
        const answered = row.some((x, i) => i > c && sheet.columns[i]!.side !== side && !isEmptyCell(x));
        if (!answered) {
          out.push({
            sheetId: sheet.id,
            sheetName: sheet.name,
            row: r,
            col: c,
            text: cell.text,
            answerSpeech: sheet.columns[answerCol]!.id,
          });
        }
      }
    }
  }
  return out;
}

// ── In-round queries ───────────────────────────────────────────────────

export interface FlowItem {
  sheetId: string;
  sheetName: string;
  row: number;
  col: number;
  text: string;
  speech: string;
}

function flowItem(sheet: Sheet, row: number, col: number): FlowItem {
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    row,
    col,
    text: sheet.rows[row]![col]!.text,
    speech: sheet.columns[col]!.id,
  };
}

/** Squash text for loose "is this in my doc" matching. */
export function looseText(s: string): string {
  return s
    .toLowerCase()
    .replace(/^[\s→?*•\-–—\d.)]+/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export interface AnswerCheck {
  /** The speech being checked, e.g. "1AR". */
  speech: string;
  /** Opponent arguments with no answer in this speech or an earlier one of yours. */
  unanswered: FlowItem[];
  /** Answers flowed in this speech's column that aren't in the speech doc yet. */
  notInDoc: FlowItem[];
  /** True when there was speech-doc text to compare against. */
  checkedDoc: boolean;
}

/**
 * Before or during a speech: what's still unanswered, and what's on the flow
 * but not in the doc. `docText` is the speech doc's plain text (or null).
 */
export function answerCheck(flow: Flow, speech: string, docText: string | null): AnswerCheck {
  const unanswered: FlowItem[] = [];
  const notInDoc: FlowItem[] = [];
  const doc = docText ? looseText(docText) : '';
  for (const sheet of flow.sheets) {
    if (sheet.kind === 'cx') continue;
    const target = sheet.columns.findIndex((c) => c.id === speech);
    if (target < 0) continue;
    const mySide = sheet.columns[target]!.side;
    for (let r = 0; r < sheet.rows.length; r++) {
      const row = sheet.rows[r]!;
      for (let c = 0; c < target; c++) {
        if (sheet.columns[c]!.side === mySide || isEmptyCell(row[c])) continue;
        // Answered by anything of mine to its right, up to this speech.
        const answered = row.some(
          (x, i) => i > c && i <= target && sheet.columns[i]!.side === mySide && !isEmptyCell(x),
        );
        if (!answered && row[c]!.status !== 'dropped') unanswered.push(flowItem(sheet, r, c));
      }
      const mine = row[target];
      if (docText !== null && mine && !isEmptyCell(mine)) {
        const t = looseText(mine.text);
        if (t.length >= 3 && !doc.includes(t)) notInDoc.push(flowItem(sheet, r, target));
      }
    }
  }
  return { speech, unanswered, notInDoc, checkedDoc: docText !== null };
}

/** Every cell marked as a voting issue, in flow order. */
export function reasonCells(flow: Flow): FlowItem[] {
  const out: FlowItem[] = [];
  for (const sheet of flow.sheets)
    sheet.rows.forEach((row, r) =>
      row.forEach((c, i) => {
        if (c.reason && !isEmptyCell(c)) out.push(flowItem(sheet, r, i));
      }),
    );
  return out;
}

/** Every cell with a note, in flow order. */
export function notedCells(flow: Flow): Array<FlowItem & { note: string }> {
  const out: Array<FlowItem & { note: string }> = [];
  for (const sheet of flow.sheets)
    sheet.rows.forEach((row, r) =>
      row.forEach((c, i) => {
        if (c.note) out.push({ ...flowItem(sheet, r, i), note: c.note });
      }),
    );
  return out;
}
