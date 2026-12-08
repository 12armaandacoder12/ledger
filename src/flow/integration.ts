/**
 * Ledger ⇄ editor integration.
 *
 * Mounts the flow pane beside the editor and connects it to documents:
 *   - ` / Alt-` in the flow sends cells to the speech doc as analytics
 *   - Send to Flow (Mod-Alt-`) drops the tags under the cursor into the flow
 *   - Flow Whole Doc pre-flows an opponent's doc into a column
 *   - cell links jump back to their card
 *   - rounds (flow + info + round docs) save to one .ledger file
 *   - the flow is journaled continuously so a crash never loses it
 *
 * Everything here talks to the editor through `LedgerDeps` plus a few
 * stable editor modules, so the editor's own files barely change.
 */

import { AllSelection } from 'prosemirror-state';
import { Fragment, Slice, type Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { schema } from '../schema/index.js';
import { serializeNative } from '../native/index.js';
import { extractSelection } from '../editor/plugin-extract.js';
import { jumpToTokenInView } from '../editor/plugin-jump.js';
import type { ExtractedItem } from '../editor/plugin-api.js';
import { sendSliceToSpeech } from '../editor/speech-doc-send.js';
import { getSpeechDocResolver } from '../editor/speech-doc-registry.js';
import { getHost } from '../editor/host/index.js';
import { showToast } from '../editor/toast.js';
import { promptForText, promptForChoice, confirmDialog } from '../editor/text-prompt.js';
import { flowToXlsx, xlsxToFlow } from './xlsx.js';
import { settings } from '../editor/settings.js';
import { subscribeTimer, type TimerState } from '../editor/timer-state.js';
import {
  FlowStore,
  LD_SPEECHES,
  findDrops,
  isEmptyCell,
  type CellRef,
  type Sheet,
  type Cell,
} from './model.js';
import { FlowPane, type FlowLayout } from './view.js';
import { mergeAutocomplete, isValidKey, type AutocompleteMap } from './autocomplete.js';
import {
  createRound,
  decodeRound,
  encodeRound,
  newRoundDocId,
  normalizeInfo,
  roundFilename,
  ROUND_FILE_EXTENSION,
  RoundFileError,
  type RoundDoc,
  type RoundDocRole,
  type RoundInfo,
} from '../round/round-file.js';
import './flow.css';

export interface LedgerDeps {
  appVersion: string;
  getActiveView(): EditorView | null;
  /** Identity of the focused document. */
  getActiveDoc(): { docTitle: string; path: string | null };
  /** Mint (if needed) and return the focused document's persistent id. */
  ensureActiveDocId(): string;
  findViewForDocId(docId: string, opts?: { raise?: boolean }): EditorView | null;
  /** Open a document from bytes as a new editor (like File → Open). */
  openDocument(file: { name: string; bytes: Uint8Array; handle: string | null }): Promise<void>;
  /** Open a document from disk; resolves false when the file is gone. */
  openPath(path: string, name: string): Promise<boolean>;
  /** Run the editor's own New Speech Document flow. */
  newSpeechDocument(): void;
}

/** A document that belongs to the round, tracked by editor session uid. */
interface TrackedDoc {
  id: string;
  role: RoundDocRole;
  title: string;
  docId: string | null;
  path: string | null;
  /** Editor session uid while it's open in this window. */
  uid: string | null;
  /** Last known bytes (from load or last save), used if the doc is closed. */
  bytes: Uint8Array | null;
}

const LS_JOURNAL = 'ldg-round-journal';
const LS_WIDTH = 'ldg-flow-width';
const LS_VISIBLE = 'ldg-flow-visible';
const LS_AUTOCOMPLETE = 'ldg-autocomplete';
const JOURNAL_DELAY_MS = 800;
const AUTOSAVE_DELAY_MS = 2500;
const MIN_WIDTH = 260;

let controller: LedgerController | null = null;

/** Ribbon/command hooks. Spread into the editor's RibbonContext. */
export const ledgerRibbonHooks = {
  ledgerToggleFlow: (): void => controller?.toggleVisible(),
  ledgerFocusFlow: (): void => controller?.toggleFocus(),
  ledgerSendToFlow: (): void => controller?.sendToFlow(),
  ledgerFlowDocToColumn: (): void => controller?.flowWholeDoc(),
  ledgerNewRound: (): void => void controller?.newRound(),
  ledgerSaveRound: (): void => void controller?.saveRound(),
  ledgerOpenRound: (): void => void controller?.openRound(),
  ledgerShowDrops: (): void => controller?.showDrops(),
  ledgerToggleFlowLayout: (): void => {
    settings.set('ledgerFlowSingleSheet', !settings.get('ledgerFlowSingleSheet'));
  },
};

export function installLedger(deps: LedgerDeps): LedgerController {
  if (controller) return controller;
  controller = new LedgerController(deps);
  return controller;
}

export class LedgerController {
  private deps: LedgerDeps;
  readonly store: FlowStore;
  private pane: FlowPane;
  private host: HTMLElement;
  private pullTab: HTMLButtonElement;
  private info: RoundInfo;
  private docs: TrackedDoc[] = [];
  /** Where the round file lives (Electron path / web handle), once saved. */
  private fileHandle: unknown = null;
  private fileName: string | null = null;
  private dirty = false;
  private journalTimer: number | null = null;
  private autosaveTimer: number | null = null;
  private saving = false;
  private visible: boolean;
  private width: number;
  private autocomplete: AutocompleteMap;
  private nextSpeechIdx = 0;
  private lastTimer: TimerState | null = null;
  private titleEl!: HTMLElement;
  private statusEl!: HTMLElement;

  constructor(deps: LedgerDeps) {
    this.deps = deps;
    const restored = this.readJournal();
    const round = createRound();
    this.info = restored?.info ?? round.info;
    this.store = new FlowStore(restored?.flow ?? round.flow);
    this.docs = restored?.docs ?? [];
    this.fileHandle = restored?.fileHandle ?? null;
    this.fileName = restored?.fileName ?? null;
    this.autocomplete = mergeAutocomplete(readJson<AutocompleteMap>(LS_AUTOCOMPLETE) ?? {});
    this.visible = localStorage.getItem(LS_VISIBLE) !== '0';
    this.width = clampWidth(Number(localStorage.getItem(LS_WIDTH)) || 520);

    this.host = document.createElement('aside');
    this.host.id = 'ldg-flow-host';
    this.host.className = 'ldg-flow-host';
    this.host.setAttribute('aria-label', 'Flow');
    const header = this.buildHeader();
    const paneRoot = document.createElement('div');
    paneRoot.className = 'ldg-pane-root';
    this.host.append(header, paneRoot);
    this.installResizeHandle();
    document.body.appendChild(this.host);

    this.pullTab = document.createElement('button');
    this.pullTab.type = 'button';
    this.pullTab.className = 'ldg-flow-pull-tab';
    this.pullTab.textContent = 'Flow';
    this.pullTab.title = 'Show the flow (Ctrl+Shift+L)';
    this.pullTab.addEventListener('click', () => this.setVisible(true, true));
    document.body.appendChild(this.pullTab);

    this.pane = new FlowPane(paneRoot, this.store, {
      getAutocomplete: () => this.autocomplete,
      getLayout: () => currentLayout(),
      onSendToSpeech: (sheet, refs, where) => this.sendCellsToSpeech(sheet, refs, where === 'end'),
      onJump: (link) => this.jump(link.docId, link.token, link.docTitle),
      onFocusEditor: () => this.focusEditor(),
      prompt: (message, initial) => promptForText({ message, initial }),
      confirm: (message) => confirmDialog(message),
      onLayoutChange: (layout) => settings.set('ledgerFlowSingleSheet', layout === 'single'),
      onShowDrops: () => this.showDrops(),
      onAddAutocomplete: () => void this.addAutocomplete(),
    });

    this.store.subscribe((_f, reason) => {
      if (reason === 'active') {
        this.scheduleJournal();
        return;
      }
      this.markDirty();
    });
    settings.subscribe(() => this.pane.setLayout(currentLayout()));
    subscribeTimer((s) => this.onTimer(s));
    window.addEventListener('beforeunload', () => this.writeJournalNow());

    this.applyLayout();
    this.updateHeader();
    if (restored && restored.hadContent) {
      showToast('Restored your flow from last session.');
    }
  }

  // ── Layout / visibility ──────────────────────────────────────────────

  private buildHeader(): HTMLElement {
    const header = document.createElement('div');
    header.className = 'ldg-flow-header';
    this.titleEl = document.createElement('button');
    this.titleEl.className = 'ldg-round-title';
    (this.titleEl as HTMLButtonElement).type = 'button';
    this.titleEl.title = 'Round info (tournament, opponent, judge…)';
    this.titleEl.addEventListener('click', () => void this.editRoundInfo());
    this.statusEl = document.createElement('span');
    this.statusEl.className = 'ldg-save-status';
    const actions = document.createElement('div');
    actions.className = 'ldg-header-actions';
    actions.append(
      smallButton('New', 'Start a new round', () => void this.newRound()),
      smallButton('Open', 'Open a saved round or an Excel flow (.xlsx)', () => void this.openRound()),
      smallButton('Save', 'Save this round (flow + speech docs) — Ctrl+Alt+Shift+S', () => void this.saveRound()),
      smallButton('Export ▸', 'Export the flow to Excel or PDF', () => void this.exportFlow()),
      smallButton('Speech doc', 'Create a new speech doc for this round', () => this.deps.newSpeechDocument()),
      smallButton('✕', 'Hide the flow (Ctrl+Shift+L)', () => this.setVisible(false)),
    );
    header.append(this.titleEl, this.statusEl, actions);
    return header;
  }

  private installResizeHandle(): void {
    const handle = document.createElement('div');
    handle.className = 'ldg-flow-resize';
    handle.setAttribute('role', 'separator');
    handle.title = 'Drag to resize — double-click to reset';
    this.host.appendChild(handle);
    let startX = 0;
    let startW = 0;
    const onMove = (e: MouseEvent) => {
      this.width = clampWidth(startW + e.clientX - startX);
      this.applyLayout();
    };
    const onUp = () => {
      document.body.classList.remove('ldg-flow-resizing');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      localStorage.setItem(LS_WIDTH, String(this.width));
    };
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      startX = e.clientX;
      startW = this.width;
      document.body.classList.add('ldg-flow-resizing');
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
    handle.addEventListener('dblclick', () => {
      this.width = 520;
      this.applyLayout();
      localStorage.setItem(LS_WIDTH, String(this.width));
    });
    window.addEventListener('resize', () => this.applyLayout());
  }

  private applyLayout(): void {
    const w = Math.min(this.width, Math.max(MIN_WIDTH, window.innerWidth - 420));
    document.documentElement.style.setProperty('--ldg-flow-width', this.visible ? `${w}px` : '0px');
    document.body.classList.toggle('ldg-flow-open', this.visible);
    this.host.hidden = !this.visible;
    this.pullTab.hidden = this.visible;
  }

  setVisible(visible: boolean, focus = false): void {
    this.visible = visible;
    localStorage.setItem(LS_VISIBLE, visible ? '1' : '0');
    this.applyLayout();
    if (visible && focus) this.pane.focus();
    if (!visible) this.focusEditor();
  }

  toggleVisible(): void {
    this.setVisible(!this.visible, !this.visible);
  }

  /** Mod-E: jump between the flow and the document. */
  toggleFocus(): void {
    if (this.pane.hasFocus()) this.focusEditor();
    else this.setVisible(true, true);
  }

  private focusEditor(): void {
    this.deps.getActiveView()?.focus();
  }

  // ── Flow → speech doc ────────────────────────────────────────────────

  private sendCellsToSpeech(sheet: Sheet, refs: CellRef[], atEnd: boolean): void {
    const cells = refs
      .map((r) => sheet.rows[r.row]?.[r.col])
      .filter((c): c is Cell => !!c && !isEmptyCell(c));
    const slice = flowCellsToSlice(cells);
    if (!slice) return;
    const ok = sendSliceToSpeech(slice, atEnd);
    if (!ok) {
      showToast('No speech doc yet. Click "Speech doc" at the top of the flow to make one.');
      return;
    }
    this.trackSpeechDoc();
    showToast(cells.length === 1 ? 'Sent to speech doc' : `Sent ${cells.length} cells to speech doc`, { durationMs: 1400 });
  }

  // ── Doc → flow ───────────────────────────────────────────────────────

  /** Send to Flow: the tags/analytics under the cursor go into the flow. */
  sendToFlow(): void {
    const view = this.deps.getActiveView();
    if (!view) return;
    this.flowFromView(view, false);
  }

  /** Flow Whole Doc: every heading in the focused doc, into the active column. */
  flowWholeDoc(): void {
    const view = this.deps.getActiveView();
    if (!view) return;
    this.flowFromView(view, true);
  }

  private flowFromView(view: EditorView, wholeDoc: boolean): void {
    const docId = this.deps.ensureActiveDocId();
    const { docTitle, path } = this.deps.getActiveDoc();
    const source = wholeDoc ? withSelectAll(view) : view;
    const result = extractSelection(source, { docId, docTitle });
    if (!result.ok) {
      showToast(
        result.error === 'no-heading-at-cursor'
          ? 'Put your cursor in a card or select some tags first.'
          : 'Nothing to flow there: select tags, analytics or headings.',
      );
      return;
    }
    const items = extractedToCells(result.items, docId, docTitle);
    if (items.length === 0) {
      showToast('Nothing to flow there: select tags, analytics or headings.');
      return;
    }
    const target = this.pane.activeCell();
    const written = this.store.fillColumn(target.sheetId, target.col, target.row, items);
    if (written.length === 0) return;
    const sheet = this.store.sheet(target.sheetId);
    const speech = sheet?.columns[target.col]?.id ?? '';
    this.setVisible(true);
    const last = written[written.length - 1]!;
    this.pane.select({ ...last, row: last.row + 1 });
    if (wholeDoc) this.trackDoc(view, this.isSpeechView(view) ? 'speech' : 'opponent', docTitle, docId, path);
    showToast(`Flowed ${written.length} ${written.length === 1 ? 'item' : 'items'} into ${speech}`, { durationMs: 1600 });
    view.focus();
  }

  private jump(docId: string, token: string | undefined, docTitle?: string): void {
    const view = this.deps.findViewForDocId(docId, { raise: true });
    if (!view) {
      showToast(`Open "${docTitle ?? 'the source doc'}" to jump to this card.`);
      return;
    }
    if (!token) {
      view.focus();
      return;
    }
    const res = jumpToTokenInView(view, docId, token);
    if (res !== 'not-mine' && !res.ok) showToast("Couldn't find that card. It may have been edited or deleted.");
  }

  // ── Round docs ───────────────────────────────────────────────────────

  private isSpeechView(view: EditorView): boolean {
    const r = getSpeechDocResolver();
    const uid = r.uidForView(view);
    return !!uid && r.isSpeechByUid(uid);
  }

  private trackDoc(view: EditorView, role: RoundDocRole, title: string, docId: string | null, path: string | null): void {
    const uid = getSpeechDocResolver().uidForView(view);
    let doc = this.docs.find((d) => (uid && d.uid === uid) || (docId && d.docId === docId));
    if (!doc) {
      doc = { id: newRoundDocId(), role, title, docId, path, uid, bytes: null };
      this.docs.push(doc);
    } else {
      if (role === 'speech') doc.role = 'speech';
      doc.uid = uid ?? doc.uid;
      doc.title = title || doc.title;
      doc.docId = docId ?? doc.docId;
      doc.path = path ?? doc.path;
    }
    this.markDirty();
  }

  /** Make sure the current speech doc is part of the round. */
  private trackSpeechDoc(): void {
    const r = getSpeechDocResolver();
    const uid = r.getSpeechUid();
    const view = r.getSpeechView();
    if (!uid || !view) return;
    if (this.docs.some((d) => d.uid === uid)) return;
    const active = this.deps.getActiveView() === view ? this.deps.getActiveDoc() : null;
    this.docs.push({
      id: newRoundDocId(),
      role: 'speech',
      title: active?.docTitle || speechDocTitle(this.info),
      docId: null,
      path: active?.path ?? null,
      uid,
      bytes: null,
    });
    this.markDirty();
  }

  private collectDocs(): RoundDoc[] {
    this.trackSpeechDoc();
    const r = getSpeechDocResolver();
    const out: RoundDoc[] = [];
    for (const d of this.docs) {
      const view = (d.uid && r.viewForUid(d.uid)) || (d.docId && this.deps.findViewForDocId(d.docId)) || null;
      if (view) {
        try {
          d.bytes = serializeNative(view.state.doc, d.docId ? { docId: d.docId } : {});
        } catch (err) {
          console.error('[ledger] failed to serialize round doc', err);
        }
      }
      if (d.bytes) {
        out.push({ id: d.id, role: d.role, title: d.title, docId: d.docId, path: d.path, bytes: d.bytes });
      }
    }
    return out;
  }

  // ── Round files ──────────────────────────────────────────────────────

  private buildRoundBytes(): Uint8Array {
    return encodeRound(
      {
        info: this.info,
        flow: this.store.get(),
        docs: this.collectDocs(),
        layout: { flowVisible: this.visible, flowWidth: this.width },
      },
      `Ledger ${this.deps.appVersion}`,
    );
  }

  async saveRound(forceDialog = false): Promise<boolean> {
    if (this.saving) return false;
    this.saving = true;
    try {
      const bytes = this.buildRoundBytes();
      const host = getHost();
      if (this.fileHandle && !forceDialog && host.supportsInPlaceSave) {
        try {
          await host.saveExisting(this.fileHandle, bytes, { force: true });
          this.setClean();
          return true;
        } catch (err) {
          console.warn('[ledger] in-place save failed, asking where to save', err);
        }
      }
      const res = await host.saveAs(this.fileName ?? roundFilename(this.info), bytes, {
        filters: [{ name: 'Ledger round', extensions: [ROUND_FILE_EXTENSION] }],
      });
      if (!res) return false;
      this.fileHandle = res.handle ?? null;
      this.fileName = res.name;
      this.setClean();
      showToast(`Saved ${res.name}`);
      return true;
    } catch (err) {
      console.error('[ledger] save failed', err);
      showToast(`Couldn't save the round: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    } finally {
      this.saving = false;
    }
  }

  async openRound(): Promise<void> {
    const file = await getHost().openFile({
      filters: [
        { name: 'Ledger round or Excel flow', extensions: [ROUND_FILE_EXTENSION, 'xlsx'] },
        { name: 'Ledger round', extensions: [ROUND_FILE_EXTENSION] },
        { name: 'Excel flow (Flexcel, Nimbus)', extensions: ['xlsx'] },
      ],
    });
    if (!file) return;
    if (/\.xlsx$/i.test(file.name)) return this.importXlsx(file.name, file.bytes);
    if (!(await this.confirmDiscard())) return;
    let round;
    try {
      round = decodeRound(file.bytes);
    } catch (err) {
      showToast(err instanceof RoundFileError ? err.message : "Couldn't open that round.");
      return;
    }
    this.info = round.info;
    this.store.load(round.flow);
    this.docs = [];
    this.fileHandle = file.handle ?? null;
    this.fileName = file.name;
    this.nextSpeechIdx = 0;
    this.pane.setCurrentSpeech(null);
    this.width = clampWidth(round.layout.flowWidth);
    this.setVisible(true);
    for (const d of round.docs) await this.reopenDoc(d);
    this.setClean();
    this.pane.focus();
  }

  /** Excel flow → a new round, or (after asking) extra sheets in this one. */
  private async importXlsx(name: string, bytes: Uint8Array): Promise<void> {
    let flow;
    try {
      flow = xlsxToFlow(bytes);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Couldn't read that workbook.");
      return;
    }
    const hasContent = this.store.get().sheets.some((s) => s.rows.some((r) => r.some((c) => !isEmptyCell(c))));
    let mode: 'merge' | 'new' | null = 'new';
    if (hasContent) {
      mode = await promptForChoice<'merge' | 'new'>({
        message: `Import ${flow.sheets.length} sheet(s) from ${name}`,
        choices: [
          { value: 'merge', label: 'Add to this round', primary: true },
          { value: 'new', label: 'Open as a new round' },
        ],
      });
    }
    if (!mode) return;
    if (mode === 'merge') {
      const merged = { ...this.store.get(), sheets: [...this.store.get().sheets, ...flow.sheets], activeSheetId: flow.activeSheetId };
      this.store.load(merged);
      this.markDirty();
    } else {
      if (!(await this.confirmDiscard())) return;
      const round = createRound();
      this.info = round.info;
      this.store.load(flow);
      this.docs = [];
      this.fileHandle = null;
      this.fileName = null;
      this.nextSpeechIdx = 0;
      this.pane.setCurrentSpeech(null);
      this.markDirty();
    }
    this.setVisible(true);
    showToast(`Imported ${flow.sheets.length} sheet(s) from ${name}`);
    this.pane.focus();
  }

  async exportFlow(): Promise<void> {
    const choice = await promptForChoice<'xlsx' | 'pdf'>({
      message: 'Export the flow',
      choices: [
        { value: 'xlsx', label: 'Excel (.xlsx)', primary: true },
        { value: 'pdf', label: 'PDF / Print' },
      ],
    });
    if (choice === 'xlsx') {
      try {
        const base = (this.fileName ?? roundFilename(this.info)).replace(/\.[^.]+$/, '');
        const res = await getHost().saveAs(`${base}.xlsx`, flowToXlsx(this.store.get()), {
          filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
        });
        if (res) showToast(`Exported ${res.name}`);
      } catch (err) {
        showToast(`Couldn't export: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else if (choice === 'pdf') {
      this.printFlow();
    }
  }

  /** Static tables of every sheet, shown only while printing. */
  private printFlow(): void {
    document.querySelector('.ldg-print')?.remove();
    const root = document.createElement('div');
    root.className = 'ldg-print';
    const title = document.createElement('h1');
    title.textContent = this.titleEl.textContent ?? 'Flow';
    root.append(title);
    for (const sheet of this.store.get().sheets) {
      let last = -1;
      sheet.rows.forEach((r, i) => {
        if (r.some((c) => !isEmptyCell(c))) last = i;
      });
      const sec = document.createElement('section');
      const h = document.createElement('h2');
      h.textContent = sheet.name;
      const table = document.createElement('table');
      const head = table.createTHead().insertRow();
      for (const c of sheet.columns) {
        const th = document.createElement('th');
        th.textContent = c.id;
        th.dataset['side'] = c.side;
        head.append(th);
      }
      const body = table.createTBody();
      for (const row of sheet.rows.slice(0, last + 1)) {
        const tr = body.insertRow();
        row.forEach((cell, ci) => {
          const td = tr.insertCell();
          td.textContent = cell.text;
          td.dataset['side'] = sheet.columns[ci]?.side ?? 'aff';
          if (cell.bold) td.classList.add('ldg-print-bold');
          if (cell.status) td.dataset['status'] = cell.status;
        });
      }
      sec.append(h, table);
      root.append(sec);
    }
    document.body.append(root);
    document.body.classList.add('ldg-printing');
    const done = () => {
      document.body.classList.remove('ldg-printing');
      root.remove();
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    window.print();
  }

  private async reopenDoc(d: RoundDoc): Promise<void> {
    const before = this.deps.getActiveView();
    let opened = false;
    if (d.path) opened = await this.deps.openPath(d.path, d.title).catch(() => false);
    if (!opened) {
      const name = /\.(cmir|docx)$/i.test(d.title) ? d.title.replace(/\.docx$/i, '.cmir') : `${d.title}.cmir`;
      await this.deps.openDocument({ name, bytes: d.bytes, handle: null });
    }
    const view = this.deps.getActiveView();
    const uid = view && view !== before ? getSpeechDocResolver().uidForView(view) : null;
    this.docs.push({ id: d.id, role: d.role, title: d.title, docId: d.docId, path: d.path, uid, bytes: d.bytes });
    if (d.role === 'speech' && view && view !== before) getSpeechDocResolver().setSpeech(view);
  }

  async newRound(): Promise<void> {
    if (!(await this.confirmDiscard())) return;
    const round = createRound();
    this.info = round.info;
    this.store.load(round.flow);
    this.docs = [];
    this.fileHandle = null;
    this.fileName = null;
    this.nextSpeechIdx = 0;
    this.pane.setCurrentSpeech(null);
    this.dirty = false;
    this.writeJournalNow();
    this.updateHeader();
    this.setVisible(true, true);
    void this.editRoundInfo();
  }

  private async confirmDiscard(): Promise<boolean> {
    const hasContent = this.store.get().sheets.some((s) => s.rows.some((r) => r.some((c) => !isEmptyCell(c))));
    if (!hasContent) return true;
    if (this.fileHandle && !this.dirty) return true;
    if (this.fileHandle && this.dirty) return this.saveRound();
    return confirmDialog('This round has never been saved. Start over and lose this flow?', {
      okLabel: 'Discard flow',
      cancelLabel: 'Keep it',
    });
  }

  private async editRoundInfo(): Promise<void> {
    const next = await roundInfoDialog(this.info);
    if (!next) return;
    this.info = next;
    this.markDirty();
  }

  // ── Dirty / autosave / journal ───────────────────────────────────────

  private markDirty(): void {
    this.dirty = true;
    this.updateHeader();
    this.scheduleJournal();
    if (this.fileHandle && getHost().supportsInPlaceSave) {
      if (this.autosaveTimer !== null) window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = window.setTimeout(() => {
        this.autosaveTimer = null;
        if (this.dirty) void this.saveRound();
      }, AUTOSAVE_DELAY_MS);
    }
  }

  private setClean(): void {
    this.dirty = false;
    this.updateHeader();
    this.writeJournalNow();
  }

  private scheduleJournal(): void {
    if (this.journalTimer !== null) return;
    this.journalTimer = window.setTimeout(() => {
      this.journalTimer = null;
      this.writeJournalNow();
    }, JOURNAL_DELAY_MS);
  }

  /** The flow, round info and doc list (not doc bytes — the editor journals
   *  documents itself) go to localStorage so a crash never loses the flow. */
  private writeJournalNow(): void {
    try {
      const data: JournalData = {
        v: 1,
        info: this.info,
        flow: this.store.get(),
        docs: this.docs.map(({ bytes: _b, uid: _u, ...rest }) => rest),
        fileHandle: typeof this.fileHandle === 'string' ? this.fileHandle : null,
        fileName: this.fileName,
        savedAt: Date.now(),
      };
      localStorage.setItem(LS_JOURNAL, JSON.stringify(data));
    } catch (err) {
      console.error('[ledger] journal write failed', err);
    }
  }

  private readJournal(): {
    info: RoundInfo;
    flow: ReturnType<FlowStore['get']>;
    docs: TrackedDoc[];
    fileHandle: string | null;
    fileName: string | null;
    hadContent: boolean;
  } | null {
    const data = readJson<JournalData>(LS_JOURNAL);
    if (!data || data.v !== 1 || !data.flow) return null;
    try {
      const store = new FlowStore(data.flow);
      const flow = store.get();
      const hadContent = flow.sheets.some((s) => s.rows.some((r) => r.some((c) => !isEmptyCell(c))));
      return {
        info: normalizeInfo(data.info),
        flow,
        docs: (Array.isArray(data.docs) ? data.docs : []).map((d) => ({ ...d, uid: null, bytes: null })),
        fileHandle: typeof data.fileHandle === 'string' ? data.fileHandle : null,
        fileName: typeof data.fileName === 'string' ? data.fileName : null,
        hadContent,
      };
    } catch (err) {
      console.error('[ledger] journal unreadable, starting fresh', err);
      return null;
    }
  }

  private updateHeader(): void {
    const i = this.info;
    const bits = [i.tournament, i.round && (/^\d+$/.test(i.round) ? `R${i.round}` : i.round), i.opponent && `vs ${i.opponent}`]
      .filter(Boolean)
      .join(' · ');
    this.titleEl.textContent = bits || 'Untitled round';
    if (i.side) this.titleEl.dataset['side'] = i.side;
    else delete this.titleEl.dataset['side'];
    this.statusEl.textContent = !this.fileHandle ? (this.dirty ? 'Not saved' : '') : this.dirty ? 'Saving…' : 'Saved';
    this.statusEl.dataset['state'] = !this.fileHandle && this.dirty ? 'unsaved' : this.dirty ? 'saving' : 'saved';
  }

  // ── Timer → current speech column ────────────────────────────────────

  private onTimer(s: TimerState): void {
    const prev = this.lastTimer;
    this.lastTimer = { ...s };
    if (s.mode !== 'speech' || !s.running || (prev && prev.running && prev.mode === 'speech')) return;
    // A speech just started. Match its length to the next LD speech.
    const secs = Math.round(s.speechBaseRemainingMs / 1000);
    const candidates = [this.nextSpeechIdx, 0];
    for (const idx of candidates) {
      const sp = LD_SPEECHES[idx];
      if (sp && sp.seconds === secs) {
        this.pane.setCurrentSpeech(sp.id);
        this.nextSpeechIdx = idx + 1;
        return;
      }
    }
  }

  // ── Drops ────────────────────────────────────────────────────────────

  showDrops(): void {
    const drops = findDrops(this.store.get());
    this.setVisible(true);
    const existing = this.host.querySelector('.ldg-drops');
    existing?.remove();
    const panel = document.createElement('div');
    panel.className = 'ldg-drops';
    const head = document.createElement('div');
    head.className = 'ldg-drops-head';
    head.textContent = drops.length === 0 ? 'No drops found' : `${drops.length} unanswered`;
    head.append(smallButton('Close', 'Close', () => panel.remove()));
    panel.append(head);
    const list = document.createElement('ol');
    for (const d of drops) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = d.text;
      b.title = `${d.sheetName}: not answered in the ${d.answerSpeech}`;
      const meta = document.createElement('span');
      meta.className = 'ldg-drops-meta';
      meta.textContent = `${d.sheetName} · no ${d.answerSpeech} answer`;
      b.append(meta);
      b.addEventListener('click', () => this.pane.select({ sheetId: d.sheetId, row: d.row, col: d.col }));
      li.append(b);
      list.append(li);
    }
    panel.append(list);
    this.host.append(panel);
  }

  // ── Autocomplete ─────────────────────────────────────────────────────

  private async addAutocomplete(): Promise<void> {
    const key = await promptForText({ message: 'Shortcut to type (one word, e.g. "nlu")' });
    if (!key) return this.pane.focus();
    if (!isValidKey(key)) {
      showToast('Shortcuts must be one word with no spaces.');
      return this.pane.focus();
    }
    const value = await promptForText({ message: `What should "${key.trim()}" turn into?`, initial: this.autocomplete[key.trim().toLowerCase()] ?? '' });
    if (value === null) return this.pane.focus();
    const user = readJson<AutocompleteMap>(LS_AUTOCOMPLETE) ?? {};
    user[key.trim().toLowerCase()] = value;
    localStorage.setItem(LS_AUTOCOMPLETE, JSON.stringify(user));
    this.autocomplete = mergeAutocomplete(user);
    showToast(value ? `"${key.trim()}" + Enter → ${value}` : `Removed "${key.trim()}"`);
    this.pane.focus();
  }
}

// ── Pure helpers (exported for tests) ─────────────────────────────────────

/** Flow cells → a speech-doc slice: bold cells become Block headings, the
 *  rest analytics. Returns null when there's nothing to send. */
export function flowCellsToSlice(cells: Array<Pick<Cell, 'text' | 'bold'>>): Slice | null {
  const nodes: PMNode[] = [];
  for (const c of cells) {
    const text = c.text.replace(/\s*\n\s*/g, ' ').trim();
    if (!text) continue;
    if (c.bold) {
      nodes.push(schema.nodes['block']!.create(null, schema.text(text)));
    } else {
      nodes.push(
        schema.nodes['analytic_unit']!.create(null, schema.nodes['analytic']!.create(null, schema.text(text))),
      );
    }
  }
  if (nodes.length === 0) return null;
  return new Slice(Fragment.fromArray(nodes), 0, 0);
}

/** Extracted doc items → flow cells. Pockets/hats/blocks are section labels
 *  (bold); tags and analytics are arguments; cites and undertags are skipped. */
export function extractedToCells(
  items: ExtractedItem[],
  docId: string,
  docTitle: string,
): Array<Pick<Cell, 'text' | 'bold' | 'link'>> {
  const out: Array<Pick<Cell, 'text' | 'bold' | 'link'>> = [];
  for (const it of items) {
    if (it.kind === 'cite' || it.kind === 'undertag') continue;
    const text = it.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const heading = it.kind === 'pocket' || it.kind === 'hat' || it.kind === 'block';
    const cell: Pick<Cell, 'text' | 'bold' | 'link'> = {
      text,
      link: { docId, headingId: '', docTitle, token: it.source },
    };
    if (heading) cell.bold = true;
    out.push(cell);
  }
  return out;
}

function withSelectAll(view: EditorView): EditorView {
  const state = view.state.apply(view.state.tr.setSelection(new AllSelection(view.state.doc)));
  // extractSelection only reads `state`.
  return { state } as unknown as EditorView;
}

function speechDocTitle(info: RoundInfo): string {
  return [info.tournament, info.round && `R${info.round}`, 'Speech'].filter(Boolean).join(' ');
}

function currentLayout(): FlowLayout {
  return settings.get('ledgerFlowSingleSheet') ? 'single' : 'tabs';
}

function clampWidth(w: number): number {
  return Math.max(MIN_WIDTH, Math.min(1600, Math.round(w)));
}

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

interface JournalData {
  v: 1;
  info: RoundInfo;
  flow: ReturnType<FlowStore['get']>;
  docs: Array<Omit<TrackedDoc, 'bytes' | 'uid'>>;
  fileHandle: string | null;
  fileName: string | null;
  savedAt: number;
}

function smallButton(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ldg-btn';
  b.textContent = label;
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

/** Modal form for round info. Resolves null on cancel. */
function roundInfoDialog(info: RoundInfo): Promise<RoundInfo | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'pmd-route-overlay ldg-info-overlay';
    const dialog = document.createElement('form');
    dialog.className = 'pmd-route-dialog ldg-info-dialog';
    const title = document.createElement('div');
    title.className = 'pmd-route-header';
    title.textContent = 'Round info';
    dialog.append(title);
    const fields: Array<[keyof RoundInfo, string, string]> = [
      ['tournament', 'Tournament', 'e.g. Harvard'],
      ['round', 'Round', 'e.g. 3 or Octas'],
      ['opponent', 'Opponent', 'Name or school code'],
      ['judge', 'Judge', ''],
      ['date', 'Date', ''],
    ];
    const inputs = new Map<keyof RoundInfo, HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>();
    const grid = document.createElement('div');
    grid.className = 'ldg-info-grid';
    for (const [k, label, ph] of fields) {
      const l = document.createElement('label');
      l.textContent = label;
      const input = document.createElement('input');
      input.type = k === 'date' ? 'date' : 'text';
      input.value = String(info[k] ?? '');
      input.placeholder = ph;
      l.append(input);
      grid.append(l);
      inputs.set(k, input);
    }
    const sideLabel = document.createElement('label');
    sideLabel.textContent = 'Your side';
    const side = document.createElement('select');
    for (const [v, t] of [['', '—'], ['aff', 'Aff'], ['neg', 'Neg']] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = t;
      side.append(o);
    }
    side.value = info.side;
    sideLabel.append(side);
    grid.append(sideLabel);
    inputs.set('side', side);
    const resultLabel = document.createElement('label');
    resultLabel.textContent = 'Result';
    const result = document.createElement('select');
    for (const [v, t] of [['', '—'], ['W', 'Win'], ['L', 'Loss']] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = t;
      result.append(o);
    }
    result.value = info.result;
    resultLabel.append(result);
    grid.append(resultLabel);
    inputs.set('result', result);
    const notesLabel = document.createElement('label');
    notesLabel.className = 'ldg-info-notes';
    notesLabel.textContent = 'Notes / RFD';
    const notes = document.createElement('textarea');
    notes.rows = 3;
    notes.value = info.notes;
    notesLabel.append(notes);
    grid.append(notesLabel);
    inputs.set('notes', notes);
    dialog.append(grid);
    const buttons = document.createElement('div');
    buttons.className = 'pmd-text-prompt-buttons ldg-info-buttons';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.className = 'pmd-route-cancel';
    const ok = document.createElement('button');
    ok.type = 'submit';
    ok.textContent = 'Save';
    ok.className = 'pmd-text-prompt-ok';
    buttons.append(cancel, ok);
    dialog.append(buttons);
    overlay.append(dialog);
    const close = (value: RoundInfo | null) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(value);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close(null);
      }
    };
    document.addEventListener('keydown', onKey, true);
    cancel.addEventListener('click', () => close(null));
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) close(null);
    });
    dialog.addEventListener('submit', (e) => {
      e.preventDefault();
      const next: Record<string, string> = {};
      for (const [k, el] of inputs) next[k] = el.value;
      close(normalizeInfo({ ...info, ...next, speaks: info.speaks }));
    });
    document.body.append(overlay);
    (inputs.get('tournament') as HTMLInputElement).focus();
  });
}
