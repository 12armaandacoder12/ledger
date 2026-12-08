/**
 * Excel (.xlsx) import / export for Ledger flows.
 *
 * Debaters coming from Flexcel (an Excel flow template) or Nimbus (which
 * saves flows as .xlsx) bring their flows along through here, and any flow
 * can go back out to Excel.
 *
 * An .xlsx file is a zip of XML parts. We read and write it with `fflate`
 * (already a dependency) and `DOMParser`, so there is no spreadsheet library.
 *
 *   flowToXlsx  one worksheet per sheet; row 1 holds the speech headers,
 *               bold is kept, aff / neg columns get light fills and the tab
 *               is coloured by sheet kind (which import reads back).
 *   xlsxToFlow  any workbook → one Ledger sheet per worksheet. Finds the
 *               header row, drops blank spacer columns, folds merged header
 *               spans into one column, and guesses aff / neg / cx.
 */

import { strToU8, strFromU8, unzipSync, zipSync } from 'fflate';
import {
  CX_COLUMNS,
  FLOW_SCHEMA_VERSION,
  LD_SPEECHES,
  columnsFor,
  isEmptyCell,
  newId,
  normalizeFlow,
  type Cell,
  type Flow,
  type Sheet,
  type SheetKind,
  type Side,
  type SpeechColumn,
} from './model.js';

// ── Shared constants ───────────────────────────────────────────────────

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** Tab colours Ledger writes; read back as an exact kind marker. */
const TAB_COLOR: Record<SheetKind, string> = {
  aff: 'FF1D4ED8',
  neg: 'FFB91C1C',
  cx: 'FF6B7280',
};

/** Light column fills (ARGB). */
const FILL: Record<Side, string> = {
  aff: 'FFDBEAFE',
  neg: 'FFFEE2E2',
};

// ── Export ─────────────────────────────────────────────────────────────

/** Write a flow as an .xlsx workbook: one worksheet per sheet. */
export function flowToXlsx(flow: Flow): Uint8Array {
  const f = normalizeFlow(flow);
  const strings = new SharedStrings();
  const names = uniqueSheetNames(f.sheets.map((s) => s.name));
  const files: Record<string, Uint8Array> = {};

  f.sheets.forEach((sheet, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(sheet, strings, sheet.id === f.activeSheetId));
  });

  const activeIdx = Math.max(0, f.sheets.findIndex((s) => s.id === f.activeSheetId));
  files['[Content_Types].xml'] = strToU8(contentTypesXml(f.sheets.length));
  files['_rels/.rels'] = strToU8(
    xmlDecl +
      `<Relationships xmlns="${NS_PKG_REL}">` +
      `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`,
  );
  files['xl/workbook.xml'] = strToU8(
    xmlDecl +
      `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
      `<bookViews><workbookView activeTab="${activeIdx}"/></bookViews>` +
      `<sheets>` +
      names.map((n, i) => `<sheet name="${escAttr(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
      `</sheets></workbook>`,
  );
  const n = f.sheets.length;
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    xmlDecl +
      `<Relationships xmlns="${NS_PKG_REL}">` +
      f.sheets
        .map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join('') +
      `<Relationship Id="rId${n + 1}" Type="${NS_REL}/styles" Target="styles.xml"/>` +
      `<Relationship Id="rId${n + 2}" Type="${NS_REL}/sharedStrings" Target="sharedStrings.xml"/>` +
      `</Relationships>`,
  );
  files['xl/styles.xml'] = strToU8(STYLES_XML);
  files['xl/sharedStrings.xml'] = strToU8(strings.xml());
  return zipSync(files, { level: 6 });
}

const xmlDecl = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

function contentTypesXml(sheetCount: number): string {
  const ss = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return (
    xmlDecl +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="${ss}.sheet.main+xml"/>` +
    Array.from(
      { length: sheetCount },
      (_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${ss}.worksheet+xml"/>`,
    ).join('') +
    `<Override PartName="/xl/styles.xml" ContentType="${ss}.styles+xml"/>` +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="${ss}.sharedStrings+xml"/>` +
    `</Types>`
  );
}

/*
 * Styles. cellXfs indices:
 *   0 default
 *   1 aff body       2 aff body bold     3 aff header (bold)
 *   4 neg body       5 neg body bold     6 neg header (bold)
 * Fonts: 0 regular, 1 bold. Fills: 0 none, 1 gray125 (required), 2 aff, 3 neg.
 */
const XF = {
  aff: { body: 1, bold: 2, header: 3 },
  neg: { body: 4, bold: 5, header: 6 },
} as const;

const STYLES_XML =
  xmlDecl +
  `<styleSheet xmlns="${NS_MAIN}">` +
  `<fonts count="2">` +
  `<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>` +
  `<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>` +
  `</fonts>` +
  `<fills count="4">` +
  `<fill><patternFill patternType="none"/></fill>` +
  `<fill><patternFill patternType="gray125"/></fill>` +
  `<fill><patternFill patternType="solid"><fgColor rgb="${FILL.aff}"/><bgColor indexed="64"/></patternFill></fill>` +
  `<fill><patternFill patternType="solid"><fgColor rgb="${FILL.neg}"/><bgColor indexed="64"/></patternFill></fill>` +
  `</fills>` +
  `<borders count="2">` +
  `<border><left/><right/><top/><bottom/><diagonal/></border>` +
  `<border><left/><right/><top/><bottom style="thin"><color rgb="FF9CA3AF"/></bottom><diagonal/></border>` +
  `</borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="7">` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  xfXml(0, 2, 0) +
  xfXml(1, 2, 0) +
  xfXml(1, 2, 1) +
  xfXml(0, 3, 0) +
  xfXml(1, 3, 0) +
  xfXml(1, 3, 1) +
  `</cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
  `</styleSheet>`;

function xfXml(fontId: number, fillId: number, borderId: number): string {
  return (
    `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"` +
    ` applyFont="1" applyFill="1"${borderId ? ' applyBorder="1"' : ''} applyAlignment="1">` +
    `<alignment vertical="top" wrapText="1"/></xf>`
  );
}

function sheetXml(sheet: Sheet, strings: SharedStrings, selected: boolean): string {
  const cols = sheet.columns;
  let last = -1;
  for (let r = sheet.rows.length - 1; r >= 0; r--) {
    if (sheet.rows[r]!.some((c) => c.text.trim() !== '')) {
      last = r;
      break;
    }
  }
  const rowsXml: string[] = [];
  const header = cols
    .map((c, ci) => `<c r="${cellRef(0, ci)}" s="${XF[c.side].header}" t="s"><v>${strings.add(c.id)}</v></c>`)
    .join('');
  rowsXml.push(`<row r="1">${header}</row>`);
  for (let r = 0; r <= last; r++) {
    const row = sheet.rows[r]!;
    const cells: string[] = [];
    row.forEach((cell, ci) => {
      const col = cols[ci];
      if (!col) return;
      const st = XF[col.side];
      const s = cell.bold ? st.bold : st.body;
      if (cell.text === '') cells.push(`<c r="${cellRef(r + 1, ci)}" s="${s}"/>`);
      else cells.push(`<c r="${cellRef(r + 1, ci)}" s="${s}" t="s"><v>${strings.add(cell.text)}</v></c>`);
    });
    rowsXml.push(`<row r="${r + 2}">${cells.join('')}</row>`);
  }
  const dim = `A1:${cellRef(last + 1, Math.max(0, cols.length - 1))}`;
  return (
    xmlDecl +
    `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
    `<sheetPr><tabColor rgb="${TAB_COLOR[sheet.kind]}"/></sheetPr>` +
    `<dimension ref="${dim}"/>` +
    `<sheetViews><sheetView workbookViewId="0"${selected ? ' tabSelected="1"' : ''}>` +
    `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>` +
    `<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>` +
    `</sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/>` +
    `<cols><col min="1" max="${Math.max(1, cols.length)}" width="32" customWidth="1"/></cols>` +
    `<sheetData>${rowsXml.join('')}</sheetData>` +
    `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>` +
    `</worksheet>`
  );
}

class SharedStrings {
  private index = new Map<string, number>();
  private list: string[] = [];
  private count = 0;
  add(s: string): number {
    this.count++;
    let i = this.index.get(s);
    if (i === undefined) {
      i = this.list.length;
      this.list.push(s);
      this.index.set(s, i);
    }
    return i;
  }
  xml(): string {
    return (
      xmlDecl +
      `<sst xmlns="${NS_MAIN}" count="${this.count}" uniqueCount="${this.list.length}">` +
      this.list.map((s) => `<si><t xml:space="preserve">${escText(s)}</t></si>`).join('') +
      `</sst>`
    );
  }
}

/** Excel sheet names: ≤31 chars, none of []:*?/\, unique (case-insensitive). */
function uniqueSheetNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw) => {
    const base = (raw.replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim() || 'Sheet').slice(0, 31);
    let name = base;
    for (let k = 2; used.has(name.toLowerCase()); k++) {
      const suffix = ` (${k})`;
      name = base.slice(0, 31 - suffix.length) + suffix;
    }
    used.add(name.toLowerCase());
    return name;
  });
}

// eslint-disable-next-line no-control-regex
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

function escText(s: string): string {
  return s.replace(INVALID_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escAttr(s: string): string {
  return escText(s).replace(/"/g, '&quot;');
}

export function cellRef(row: number, col: number): string {
  return colName(col) + String(row + 1);
}

function colName(col: number): string {
  let s = '';
  let n = col + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** "B12" → { row: 11, col: 1 }; null when malformed. */
export function parseRef(ref: string): { row: number; col: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(ref.trim());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]!.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { row: Number(m[2]) - 1, col: col - 1 };
}

// ── Import ─────────────────────────────────────────────────────────────

export class XlsxError extends Error {}

interface RawCell {
  text: string;
  bold: boolean;
}

interface RawSheet {
  name: string;
  tabColor: string | null;
  /** grid[row][col]; sparse rows/cols are undefined. */
  grid: RawCell[][];
  merges: Array<{ r0: number; c0: number; r1: number; c1: number }>;
}

/** Read any .xlsx workbook into a flow: one Ledger sheet per worksheet. */
export function xlsxToFlow(bytes: Uint8Array): Flow {
  const raws = readWorkbook(bytes);
  const sheets = raws.map(rawToSheet).filter((s): s is Sheet => s !== null);
  if (sheets.length === 0) throw new XlsxError('That workbook has no sheets to import.');
  return normalizeFlow({ version: FLOW_SCHEMA_VERSION, sheets, activeSheetId: sheets[0]!.id });
}

function readWorkbook(bytes: Uint8Array): RawSheet[] {
  let zip: Record<string, Uint8Array>;
  try {
    zip = unzipSync(bytes);
  } catch {
    throw new XlsxError("That file isn't an Excel workbook (.xlsx).");
  }
  const part = (path: string): Document | null => {
    const key = path.replace(/^\/+/, '');
    const data = zip[key] ?? zip[Object.keys(zip).find((k) => k.toLowerCase() === key.toLowerCase()) ?? ''];
    if (!data) return null;
    const doc = new DOMParser().parseFromString(strFromU8(data), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return null;
    return doc;
  };

  const workbook = part('xl/workbook.xml');
  if (!workbook) throw new XlsxError("That file isn't an Excel workbook (.xlsx).");
  const rels = relsMap(part('xl/_rels/workbook.xml.rels'), 'xl/');

  // Shared strings and styles are optional; find them through the rels when present.
  let sstPath = 'xl/sharedStrings.xml';
  let stylesPath = 'xl/styles.xml';
  for (const r of rels.values()) {
    if (r.type.endsWith('/sharedStrings')) sstPath = r.target;
    if (r.type.endsWith('/styles')) stylesPath = r.target;
  }
  const shared = readSharedStrings(part(sstPath));
  const boldXf = readBoldStyles(part(stylesPath));

  const out: RawSheet[] = [];
  for (const s of els(workbook, 'sheet')) {
    const name = s.getAttribute('name') ?? `Sheet${out.length + 1}`;
    const rid = s.getAttributeNS(NS_REL, 'id') ?? s.getAttribute('r:id') ?? '';
    const target = rels.get(rid)?.target;
    const doc = target ? part(target) : null;
    if (!doc) continue; // chart sheets, missing parts
    if (doc.documentElement.localName !== 'worksheet') continue;
    out.push(readSheet(name, doc, shared, boldXf));
  }
  return out;
}

function els(root: Document | Element, local: string): Element[] {
  return Array.from(root.getElementsByTagNameNS('*', local));
}

function child(el: Element, local: string): Element | null {
  for (const c of Array.from(el.children)) if (c.localName === local) return c;
  return null;
}

function relsMap(doc: Document | null, base: string): Map<string, { type: string; target: string }> {
  const out = new Map<string, { type: string; target: string }>();
  if (!doc) return out;
  for (const r of els(doc, 'Relationship')) {
    const id = r.getAttribute('Id');
    const target = r.getAttribute('Target');
    if (!id || !target || r.getAttribute('TargetMode') === 'External') continue;
    out.set(id, { type: r.getAttribute('Type') ?? '', target: resolvePath(base, target) });
  }
  return out;
}

function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = (base + target).split('/');
  const outParts: string[] = [];
  for (const p of parts) {
    if (p === '..') outParts.pop();
    else if (p !== '.' && p !== '') outParts.push(p);
  }
  return outParts.join('/');
}

/** Text of a rich-text container (<si> or <is>): every <t>, skipping phonetic runs. */
function richText(el: Element): RawCell {
  const direct = child(el, 't');
  if (direct) return { text: direct.textContent ?? '', bold: false };
  let text = '';
  let anyText = false;
  let allBold = true;
  for (const r of Array.from(el.children)) {
    if (r.localName !== 'r') continue;
    const t = child(r, 't')?.textContent ?? '';
    text += t;
    if (t.trim() === '') continue;
    anyText = true;
    const b = r.getElementsByTagNameNS('*', 'b')[0];
    if (!b || isFalse(b.getAttribute('val'))) allBold = false;
  }
  return { text, bold: anyText && allBold };
}

function isFalse(v: string | null): boolean {
  return v === '0' || v === 'false';
}

function readSharedStrings(doc: Document | null): RawCell[] {
  if (!doc) return [];
  return Array.from(doc.documentElement.children)
    .filter((e) => e.localName === 'si')
    .map(richText);
}

/** cellXfs indices whose font is bold. */
function readBoldStyles(doc: Document | null): Set<number> {
  const out = new Set<number>();
  if (!doc) return out;
  const fontsEl = els(doc, 'fonts')[0];
  const boldFonts = new Set<number>();
  if (fontsEl) {
    Array.from(fontsEl.children)
      .filter((e) => e.localName === 'font')
      .forEach((f, i) => {
        const b = child(f, 'b');
        if (b && !isFalse(b.getAttribute('val'))) boldFonts.add(i);
      });
  }
  const xfsEl = els(doc, 'cellXfs')[0];
  if (xfsEl) {
    Array.from(xfsEl.children)
      .filter((e) => e.localName === 'xf')
      .forEach((xf, i) => {
        if (boldFonts.has(Number(xf.getAttribute('fontId') ?? 0))) out.add(i);
      });
  }
  return out;
}

function readSheet(name: string, doc: Document, shared: RawCell[], boldXf: Set<number>): RawSheet {
  const grid: RawCell[][] = [];
  const sheetData = els(doc, 'sheetData')[0];
  let rowIdx = -1;
  if (sheetData) {
    for (const rowEl of Array.from(sheetData.children)) {
      if (rowEl.localName !== 'row') continue;
      const rAttr = Number(rowEl.getAttribute('r'));
      rowIdx = Number.isFinite(rAttr) && rAttr > 0 ? rAttr - 1 : rowIdx + 1;
      let colIdx = -1;
      for (const c of Array.from(rowEl.children)) {
        if (c.localName !== 'c') continue;
        const ref = parseRef(c.getAttribute('r') ?? '');
        colIdx = ref ? ref.col : colIdx + 1;
        const cell = readCell(c, shared, boldXf);
        if (!cell) continue;
        (grid[rowIdx] ??= [])[colIdx] = cell;
      }
    }
  }
  const merges = els(doc, 'mergeCell')
    .map((m) => {
      const [a, b] = (m.getAttribute('ref') ?? '').split(':');
      const p = parseRef(a ?? '');
      const q = parseRef(b ?? a ?? '');
      if (!p || !q) return null;
      return { r0: Math.min(p.row, q.row), c0: Math.min(p.col, q.col), r1: Math.max(p.row, q.row), c1: Math.max(p.col, q.col) };
    })
    .filter((m): m is NonNullable<typeof m> => m !== null);
  const tab = els(doc, 'tabColor')[0];
  return { name, tabColor: tab?.getAttribute('rgb')?.toUpperCase() ?? null, grid, merges };
}

function readCell(c: Element, shared: RawCell[], boldXf: Set<number>): RawCell | null {
  const t = c.getAttribute('t') ?? 'n';
  const styleBold = boldXf.has(Number(c.getAttribute('s') ?? 0));
  const v = child(c, 'v')?.textContent ?? null;
  let cell: RawCell | null = null;
  if (t === 's') {
    const s = v !== null ? shared[Number(v)] : undefined;
    if (s) cell = { text: s.text, bold: s.bold };
  } else if (t === 'inlineStr') {
    const is = child(c, 'is');
    if (is) cell = richText(is);
  } else if (t === 'b') {
    if (v !== null) cell = { text: v === '1' ? 'TRUE' : 'FALSE', bold: false };
  } else if (v !== null) {
    // n, str (formula result), e (error), d (ISO date)
    cell = { text: v, bold: false };
  }
  if (!cell) return null;
  cell.text = cell.text.replace(/\r\n?/g, '\n');
  if (styleBold) cell.bold = true;
  return cell;
}

// ── Raw sheet → Ledger sheet ───────────────────────────────────────────

interface Label {
  id: string;
  side: Side;
  /** Seconds for a known LD speech / CX period, else 0. */
  seconds: number;
  /** Index in LD_SPEECHES or CX_COLUMNS when it's one of those. */
  ld: number;
  cx: number;
}

/** Recognise a header cell as a speech. Null when it isn't one. */
export function speechLabel(text: string): Label | null {
  const raw = text.trim();
  if (!raw || raw.length > 40) return null;
  const k = raw.toUpperCase().replace(/[\s.\-_]+/g, '');
  const cx = /^(CX|CROSSEX(AM(INATION)?)?)(OF|ON)?(.*)$/.exec(k);
  if (cx) {
    const rest = cx[5]!;
    if (/NC|NEG/.test(rest)) return { ...CX_COLUMNS[1]!, ld: -1, cx: 1 };
    if (/AC|AFF/.test(rest)) return { ...CX_COLUMNS[0]!, ld: -1, cx: 0 };
    return { id: raw, side: 'neg', seconds: 0, ld: -1, cx: -1 };
  }
  const ld = (id: string): Label => {
    const i = LD_SPEECHES.findIndex((s) => s.id === id);
    return { ...LD_SPEECHES[i]!, ld: i, cx: -1 };
  };
  if (k === 'AC' || k === '1AC' || k === 'AFFCONSTRUCTIVE' || k === 'AFFC') return ld('AC');
  if (k === 'NC' || k === '1NC' || k === 'NEGCONSTRUCTIVE' || k === 'NEGC') return ld('NC');
  if (k === '1AR' || k === 'AR1' || k === 'FIRSTAFFREBUTTAL') return ld('1AR');
  if (k === 'NR' || k === '1NR' || k === '2NR' || k === 'NEGREBUTTAL') return ld('NR');
  if (k === '2AR' || k === 'AR2' || k === 'SECONDAFFREBUTTAL') return ld('2AR');
  // Other formats' speeches (2AC, 2NC, 1NR/2NR blocks…): keep the label.
  const m = /^\d?([AN])[CR]$/.exec(k);
  if (m) return { id: raw, side: m[1] === 'A' ? 'aff' : 'neg', seconds: 0, ld: -1, cx: -1 };
  return null;
}

const NAME_CX = /\b(cx|cross[\s-]?ex(am(ination)?)?)\b/i;
const NAME_NEG = /\b(neg|negative|1?nc|nr|off|offcase|da|disad|cp|counterplan|k|kritik|t|topicality|theory|pic)\b/i;
const NAME_AFF = /\b(aff|affirmative|1?ac|case|ar|1ar|2ar)\b/i;

function rawToSheet(raw: RawSheet): Sheet | null {
  // 1. Materialise the grid, spreading nothing yet (merged cells keep their
  //    value in the top-left only, which is what Excel stores anyway).
  const nRows = raw.grid.length;
  let nCols = 0;
  for (const r of raw.grid) if (r) nCols = Math.max(nCols, r.length);
  const at = (r: number, c: number): RawCell | undefined => raw.grid[r]?.[c];
  const has = (r: number, c: number): boolean => (at(r, c)?.text.trim() ?? '') !== '';

  // Merges: which top-left a covered cell belongs to.
  const coveredBy = new Map<string, { r: number; c: number }>();
  for (const m of raw.merges) {
    for (let r = m.r0; r <= m.r1; r++)
      for (let c = m.c0; c <= m.c1; c++) if (r !== m.r0 || c !== m.c0) coveredBy.set(`${r},${c}`, { r: m.r0, c: m.c0 });
  }

  // 2. Header row: the first row (in the top 15) with ≥2 speech labels, or
  //    ≥1 when that's all the non-empty cells it has.
  let headerRow = -1;
  for (let r = 0; r < Math.min(nRows, 15) && headerRow < 0; r++) {
    let labels = 0;
    let filled = 0;
    for (let c = 0; c < nCols; c++) {
      if (!has(r, c)) continue;
      filled++;
      if (speechLabel(at(r, c)!.text)) labels++;
    }
    if (labels >= 2 || (labels === 1 && filled === 1)) headerRow = r;
  }
  const dataStart = headerRow + 1;
  const colHasData = (c: number): boolean => {
    for (let r = dataStart; r < nRows; r++) if (has(r, c)) return true;
    return false;
  };

  // 3. Columns. Each physical column becomes a group: a labelled header, an
  //    unlabelled column swallowed by a merged header to its left, a
  //    blank spacer (dropped), or an unlabelled column with data (kept).
  interface Group {
    label: Label | null;
    header: string;
    phys: number[];
  }
  const groups: Group[] = [];
  for (let c = 0; c < nCols; c++) {
    if (headerRow >= 0) {
      const owner = coveredBy.get(`${headerRow},${c}`);
      if (owner && owner.r === headerRow && groups.length > 0) {
        const g = groups.find((x) => x.phys[0] === owner.c);
        if (g) {
          g.phys.push(c);
          continue;
        }
      }
      const head = has(headerRow, c) ? at(headerRow, c)!.text.trim() : '';
      if (head) {
        groups.push({ label: speechLabel(head), header: head, phys: [c] });
        continue;
      }
    }
    if (colHasData(c)) groups.push({ label: null, header: '', phys: [c] });
  }
  if (groups.length === 0 && nRows === 0) {
    // An empty worksheet still becomes an (empty) sheet so the tab survives.
    return emptyImportedSheet(raw.name, guessKind(raw, []));
  }

  // 4. Kind.
  const kind = guessKind(raw, groups.filter((g) => g.label && groupHasData(g)).map((g) => g.label!));

  // 5. Target columns: the standard LD (or CX) set when every labelled
  //    column maps onto it without clashes and nothing is unlabelled;
  //    otherwise the workbook's own columns.
  const std = columnsFor(kind);
  let placement: number[] | null = null;
  if (groups.length > 0) {
    const idx = groups.map((g) => (g.label ? (kind === 'cx' ? g.label.cx : g.label.ld) : -1));
    const allKnown = idx.every((i) => i >= 0) && new Set(idx).size === idx.length;
    if (allKnown) placement = idx;
    else if (headerRow < 0 && groups.length <= std.length) {
      // No headers: lay columns out in speech order. A neg sheet with one
      // column fewer than the speeches starts at the NC, as Flexcel's do.
      const offset = kind === 'neg' && groups.length < std.length ? 1 : 0;
      placement = groups.map((_, i) => i + offset);
    }
  }
  let columns: SpeechColumn[];
  if (placement) columns = std;
  else {
    let lastSide: Side = kind === 'neg' ? 'aff' : 'neg';
    columns = groups.map((g, i) => {
      const side: Side = g.label?.side ?? (lastSide === 'aff' ? 'neg' : 'aff');
      lastSide = side;
      return { id: g.label?.id ?? (g.header || `Col ${i + 1}`), side, seconds: g.label?.seconds ?? 0 };
    });
    placement = groups.map((_, i) => i);
  }

  // 6. Rows.
  const rows: Cell[][] = [];
  for (let r = dataStart; r < nRows; r++) {
    const row: Cell[] = columns.map(() => ({ text: '' }));
    groups.forEach((g, gi) => {
      const parts: RawCell[] = [];
      for (const c of g.phys) {
        if (coveredBy.has(`${r},${c}`)) continue;
        const cell = at(r, c);
        if (cell && cell.text.trim() !== '') parts.push(cell);
      }
      if (parts.length === 0) return;
      const cell: Cell = { text: parts.map((p) => p.text).join(' ') };
      if (parts.every((p) => p.bold)) cell.bold = true;
      row[placement![gi]!] = cell;
    });
    rows.push(row);
  }
  while (rows.length > 0 && rows[rows.length - 1]!.every(isEmptyCell)) rows.pop();
  // Room to keep flowing, like a fresh sheet.
  const want = Math.max(rows.length + 8, kind === 'cx' ? 20 : 30);
  while (rows.length < want) rows.push(columns.map(() => ({ text: '' })));

  return { id: newId('sheet'), name: raw.name.trim() || 'Sheet', kind, columns: columns.map((c) => ({ ...c })), rows };

  function groupHasData(g: Group): boolean {
    return g.phys.some(colHasData);
  }
}

function emptyImportedSheet(name: string, kind: SheetKind): Sheet {
  const columns = columnsFor(kind);
  return {
    id: newId('sheet'),
    name: name.trim() || 'Sheet',
    kind,
    columns,
    rows: Array.from({ length: kind === 'cx' ? 20 : 30 }, () => columns.map(() => ({ text: '' }))),
  };
}

/**
 * Guess aff / neg / cx. In order: Ledger's own tab colour; a CX name or CX
 * headers; an unambiguous sheet name ("Off 1 DA", "AC Util"); then the
 * first speech that actually has content (a sheet whose flow starts in the
 * NC is a neg sheet, as in Flexcel).
 */
function guessKind(raw: RawSheet, labelsWithData: Label[]): SheetKind {
  for (const k of ['aff', 'neg', 'cx'] as const) if (raw.tabColor === TAB_COLOR[k]) return k;
  const name = raw.name;
  if (NAME_CX.test(name)) return 'cx';
  if (labelsWithData.length > 0 && labelsWithData.every((l) => l.cx >= 0 || /^CX/i.test(l.id))) return 'cx';
  const first = labelsWithData.find((l) => l.cx < 0 && !/^CX/i.test(l.id));
  if (NAME_NEG.test(name) && !NAME_AFF.test(name)) return 'neg';
  if (NAME_AFF.test(name) && !NAME_NEG.test(name)) return 'aff';
  if (first) return first.side;
  return 'aff';
}
