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

import { AllSelection, TextSelection } from 'prosemirror-state';
import { Fragment, Slice, type Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { schema } from '../schema/index.js';
import { parseNative, serializeNative } from '../native/index.js';
import { extractSelection } from '../editor/plugin-extract.js';
import { jumpToTokenInView } from '../editor/plugin-jump.js';
import type { ExtractedItem } from '../editor/plugin-api.js';
import { sendSliceToSpeech } from '../editor/speech-doc-send.js';
import { getSpeechDocResolver } from '../editor/speech-doc-registry.js';
import { getHost, getElectronHost } from '../editor/host/index.js';
import { countReadAloudSplit, readTimeSeconds } from '../editor/word-count.js';
import { showToast } from '../editor/toast.js';
import { promptForText, promptForChoice, confirmDialog } from '../editor/text-prompt.js';
import { flowToXlsx, xlsxToFlow } from './xlsx.js';
import { hasCustomizedSettings, settings } from '../editor/settings.js';
import {
  getPrepRemainingMs,
  getTimerState,
  getVisibleRemainingMs,
  loadSpeechPreset,
  pauseTimer,
  selectMode,
  setTimerVisible,
  startTimer,
  subscribeTimer,
  type TimerState,
} from '../editor/timer-state.js';
import { toDocx } from '../export/index.js';
import {
  FlowStore,
  LD_SPEECHES,
  answerCheck,
  findDrops,
  isEmptyCell,
  type CellRef,
  type Sheet,
  type Cell,
} from './model.js';
import { FlowPane, type FlowLayout } from './view.js';
import { mergeAutocomplete, isValidKey, type AutocompleteMap } from './autocomplete.js';
import { createFlowForMode, isLedgerMode, MODE_AUTOCOMPLETE, MODE_LABELS, type LedgerMode } from './modes.js';
import { RoundBar } from './round-bar.js';
import { RoundPanel, type PanelCard, type RoundPanelHost } from './round-panel.js';
import {
  createRound,
  decodeRound,
  encodeRound,
  newRoundDocId,
  normalizeCardMarks,
  normalizeInfo,
  roundFilename,
  ROUND_FILE_EXTENSION,
  RoundFileError,
  type RoundDoc,
  type RoundDocRole,
  type RoundInfo,
  type CardMark,
} from '../round/round-file.js';
import {
  buildReview,
  cardsOf,
  citesText,
  emptyTimes,
  normalizeTimes,
  roundReport,
  usedLabel,
  type DisclosureDoc,
  type RoundTimes,
} from '../round/in-round.js';
import { caselistUrlFor, rememberPage, speechFromTitle } from '../round/caselist.js';
import { markModeTourSeen, modeTourSeen, modeTourSteps } from '../round/mode-tour.js';
import { onNextUiTourEnd, startCustomTour, uiTourRunning } from '../editor/ui-tour.js';
import {
  entryFor,
  getMyParadigm,
  judgedWith,
  listRounds,
  pointsHistory,
  recordVsOpponent,
  recordWithJudge,
  setMyParadigm,
  upsertRound,
} from '../round/rounds-library.js';
import {
  LD_ROUND,
  finishRound,
  formatClock,
  identifySegment,
  initialProgress,
  isMine,
  nextStep,
  normalizeProgress,
  reopenRound,
  startSegment,
  type NextStep,
  type RoundProgress,
  type RoundStage,
} from '../round/round-flow.js';
import { judgeNames, openParadigm, openTabroomSetup, recordJudgeRound } from '../round/tabroom-panel.js';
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
  /** Open the search palette over your evidence files with `query` typed. */
  searchEvidence?(query: string): void;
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
  ledgerRoundTour: (): void => controller?.roundTour(),
  ledgerToggleTournament: (): void => {
    const on = !settings.get('ledgerTournamentMode');
    settings.set('ledgerTournamentMode', on);
    showToast(on ? 'Tournament mode on. Turn it off from the mode button on the Round bar.' : 'Tournament mode off.');
  },
};

/** Reopen a saved round by path (Home's Rounds section). */
export async function openLedgerRoundPath(path: string, name: string): Promise<boolean> {
  if (!controller) return false;
  return controller.openRoundPath(path, name);
}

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
  /** Where the round is up to; the Round bar renders it. */
  private progress: RoundProgress = initialProgress();
  private times: RoundTimes = emptyTimes();
  private cardMarks: Record<string, CardMark> = {};
  /** A segment the user started from the Round bar, so the timer handler
   *  doesn't have to guess which 3:00 segment it is. */
  private pendingSegment: number | null = null;
  private bar!: RoundBar;
  private panel!: RoundPanel;
  private lastTimer: TimerState | null = null;
  private titleEl!: HTMLElement;
  private statusEl!: HTMLElement;

  constructor(deps: LedgerDeps) {
    this.deps = deps;
    const restored = this.readJournal();
    const round = createRound(createFlowForMode(currentMode()));
    this.info = restored?.info ?? round.info;
    this.progress = restored?.progress ?? round.progress;
    this.times = restored?.times ?? round.times;
    this.cardMarks = restored?.cardMarks ?? round.cardMarks;
    this.applyCardMarks();
    this.store = new FlowStore(restored?.flow ?? round.flow);
    this.docs = restored?.docs ?? [];
    this.fileHandle = restored?.fileHandle ?? null;
    this.fileName = restored?.fileName ?? null;
    this.autocomplete = this.buildAutocomplete();
    this.visible = localStorage.getItem(LS_VISIBLE) !== '0';
    this.width = clampWidth(Number(localStorage.getItem(LS_WIDTH)) || 520);

    this.host = document.createElement('aside');
    this.host.id = 'ldg-flow-host';
    this.host.className = 'ldg-flow-host';
    this.host.setAttribute('aria-label', 'Flow');
    const header = this.buildHeader();
    this.bar = new RoundBar({
      onStage: (stage) => this.setStage(stage),
      onSegment: (idx) => this.startSegmentFromBar(idx),
      onPrep: (side) => this.togglePrep(side),
      onNext: (step) => void this.runStep(step),
      onResult: (v) => this.setInfo({ result: this.info.result === v ? '' : v }),
      onDecision: (v) => this.setInfo({ decision: this.info.decision === v ? '' : v }),
      onDocOut: (anchor) => this.showDocOutMenu(anchor),
      onMode: () => void this.pickMode(false),
      onTabroom: () => void this.setupFromTabroom(),
      onParadigm: (anchor) => this.showParadigm(anchor),
      onTools: () => {
        this.panel.toggle();
        this.renderBar();
      },
    });
    const paneRoot = document.createElement('div');
    paneRoot.className = 'ldg-pane-root';
    this.panel = new RoundPanel(this.panelHost());
    this.host.append(header, this.bar.el, this.panel.el, paneRoot);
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
      onFindBlock: (text) => this.findBlock(text),
      onAnswerCheck: () => this.panel.show(currentMode() === 'judge' ? 'review' : 'speech'),
      onMessage: (text) => showToast(text, { durationMs: 2200 }),
    });

    this.store.subscribe((_f, reason) => {
      if (reason === 'active') {
        this.scheduleJournal();
        return;
      }
      this.markDirty();
      this.schedulePanelRefresh();
    });
    let lastMode = currentMode();
    applyTournamentMode();
    settings.subscribe(() => {
      this.pane.setLayout(currentLayout());
      applyTournamentMode();
      const mode = currentMode();
      if (mode !== lastMode) {
        lastMode = mode;
        this.autocomplete = this.buildAutocomplete();
        document.body.dataset['ldgMode'] = mode;
        this.applyCardMarks();
        if (this.panel.isOpen()) this.panel.show();
        this.renderBar();
        // Changed in Settings: point at this mode's tour once, without
        // opening it over the Settings dialog.
        if (!this.pickingMode && !modeTourSeen(mode)) {
          markModeTourSeen(mode);
          showToast(`${MODE_LABELS[mode].name}. For a quick tour, run "Ledger: Round Tour" from the command bar.`, { durationMs: 6000 });
        }
      }
    });
    document.body.dataset['ldgMode'] = currentMode();
    subscribeTimer((s) => this.onTimer(s));
    // Prep clocks tick without timer-state events; refresh the bar each second.
    window.setInterval(() => {
      const t = getTimerState();
      if (t.running && t.mode !== 'speech') this.renderBar();
    }, 1000);
    window.addEventListener('beforeunload', () => this.writeJournalNow());

    this.applyLayout();
    this.updateHeader();
    if (restored && restored.hadContent) {
      showToast('Restored your flow from last session.');
    }
    // First run: ask how Ledger will be used. Skipped under the test runner,
    // where the whole-app tests drive the editor without answering it.
    if (!isLedgerMode(settings.get('ledgerMode')) && (import.meta as { env?: Record<string, unknown> }).env?.['MODE'] !== 'test') {
      // After the general UI tour when one is coming, so the two never stack.
      window.setTimeout(() => {
        const tourComing = uiTourRunning() || (!settings.get('hasSeenUiTour') && !hasCustomizedSettings());
        if (tourComing) onNextUiTourEnd(() => window.setTimeout(() => void this.pickMode(true), 250));
        else void this.pickMode(true);
      }, 400);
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
        progress: this.progress,
        times: this.times,
        cardMarks: this.cardMarks,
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
    await this.loadRoundFile(file.name, file.bytes, typeof file.handle === 'string' ? file.handle : (file.handle ?? null));
  }

  /** Open a saved round from disk by path (the rounds library on Home). */
  async openRoundPath(path: string, name: string): Promise<boolean> {
    const electron = getElectronHost();
    if (!electron) return false;
    const file = await electron.readFileAtPath(path).catch(() => null);
    if (!file) return false;
    await this.loadRoundFile(file.name || name, file.bytes, file.handle ?? path);
    return true;
  }

  private async loadRoundFile(name: string, bytes: Uint8Array, handle: unknown): Promise<void> {
    const file = { name, bytes, handle };
    if (!(await this.confirmDiscard())) return;
    let round;
    try {
      round = decodeRound(file.bytes);
    } catch (err) {
      showToast(err instanceof RoundFileError ? err.message : "Couldn't open that round.");
      return;
    }
    this.info = round.info;
    this.progress = round.progress;
    this.times = round.times;
    this.cardMarks = round.cardMarks;
    this.applyCardMarks();
    this.store.load(round.flow);
    this.docs = [];
    this.fileHandle = file.handle ?? null;
    this.fileName = file.name;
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
      this.progress = round.progress;
      this.times = round.times;
      this.cardMarks = round.cardMarks;
      this.applyCardMarks();
      this.pendingSegment = null;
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
    const round = createRound(createFlowForMode(currentMode()));
    this.info = round.info;
    this.progress = round.progress;
    this.times = round.times;
    this.cardMarks = round.cardMarks;
    this.applyCardMarks();
    this.store.load(round.flow);
    this.docs = [];
    this.fileHandle = null;
    this.fileName = null;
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
    this.indexRound();
  }

  // ── Rounds library ───────────────────────────────────────────────────

  /** Keep this round's entry in the rounds library current. */
  private indexRound(): void {
    try {
      upsertRound(
        entryFor(this.info, this.store.get(), {
          path: typeof this.fileHandle === 'string' ? this.fileHandle : null,
          fileName: this.fileName ?? roundFilename(this.info),
          mode: currentMode(),
        }),
      );
    } catch (err) {
      console.warn('[ledger] rounds index update failed', err);
    }
  }

  // ── Round tools panel ────────────────────────────────────────────────

  private panelRefreshTimer: number | null = null;

  private schedulePanelRefresh(): void {
    if (!this.panel?.isOpen() || this.panelRefreshTimer !== null) return;
    this.panelRefreshTimer = window.setTimeout(() => {
      this.panelRefreshTimer = null;
      this.panel.refresh();
    }, 300);
  }

  /** The speech to check: yours now running, else your next one. */
  private speechToCheck(): string | null {
    const side = this.info.side;
    if (!side || currentMode() === 'judge') return null;
    const cur = this.progress.stage === 'during' ? this.progress.current : -1;
    const now = cur >= 0 ? LD_ROUND[cur] : null;
    if (now && now.kind === 'speech' && now.side === side) return now.id;
    const next = LD_ROUND.find((s, i) => i > cur && s.kind === 'speech' && s.side === side);
    return next?.id ?? null;
  }

  private speechView(): EditorView | null {
    return getSpeechDocResolver().getSpeechView();
  }

  private panelHost(): RoundPanelHost {
    return {
      mode: () => currentMode(),
      flow: () => this.store.get(),
      info: () => this.info,
      speechToCheck: () => this.speechToCheck(),
      currentSpeech: () =>
        this.progress.stage === 'during' && this.progress.current >= 0 ? LD_ROUND[this.progress.current]!.id : null,
      answerCheck: (speech) => {
        const view = this.speechView();
        return answerCheck(this.store.get(), speech, view ? view.state.doc.textBetween(0, view.state.doc.content.size, '\n', ' ') : null);
      },
      speechReadSeconds: () => {
        const view = this.speechView();
        const reader = settings.get('readers')[0];
        if (!view || !reader) return null;
        return readTimeSeconds(countReadAloudSplit(view.state.doc), reader);
      },
      review: () => buildReview(this.store.get(), this.times),
      scouting: () => this.scouting(),
      jumpTo: (item) => this.jumpToCell(item.sheetId, item.row, item.col),
      setInfo: (patch) => this.setInfo(patch),
      exportReview: () => this.printReview(),
      sendToCoach: () => void this.sendToCoach(),
      cardDocs: () => this.cardDocs(),
      cardsOf: (uid) => this.cardsOfView(uid),
      cardMarks: () => this.cardMarks,
      setCardMark: (id, mark) => {
        const next = { ...this.cardMarks };
        if (mark) next[id] = mark;
        else delete next[id];
        this.cardMarks = next;
        this.applyCardMarks();
        this.markDirty();
      },
      focusCard: (uid, id) => this.focusCard(uid, id),
      judgedWith: () => judgedWith([this.info.affName, this.info.negName]).filter((r) => r.key !== this.libraryKey()),
      pointsHistory: () => pointsHistory(listRounds().filter((r) => r.key !== this.libraryKey())),
      myParadigm: () => getMyParadigm(),
      setMyParadigm: (text) => setMyParadigm(text),
      copy: (text, what) => void this.copyText(text, what),
    };
  }

  /** What the rounds library knows about this opponent and judge. */
  private scouting(): string[] {
    const out: string[] = [];
    const key = this.libraryKey();
    const all = listRounds().filter((r) => r.key !== key);
    if (this.info.opponent) {
      const vs = recordVsOpponent(this.info.opponent, all);
      const last = vs.rounds[0];
      if (last) {
        const where = [last.tournament, last.round && `R${last.round}`].filter(Boolean).join(' ');
        out.push(
          `Last time vs ${this.info.opponent}: ${last.result || 'no result'}${where ? ` at ${where}` : ''}` +
            (vs.rounds.length > 1 ? ` (${vs.wins}–${vs.losses} overall)` : ''),
        );
      }
    }
    for (const j of judgeNames(this.info.judge)) {
      const rec = recordWithJudge(j, all);
      if (rec.rounds.length) out.push(`In front of ${j}: ${rec.wins}–${rec.losses}`);
    }
    return out;
  }

  private libraryKey(): string {
    return entryFor(this.info, this.store.get(), {
      path: typeof this.fileHandle === 'string' ? this.fileHandle : null,
      fileName: '',
      mode: currentMode(),
    }).key;
  }

  private async copyText(text: string, what: string): Promise<void> {
    if (!text.trim()) {
      showToast(`Nothing to copy yet.`);
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast(`${what} copied`);
    } catch {
      showToast(`Couldn't reach the clipboard. Select the text and copy it instead.`);
    }
  }

  /** Select a cell on the flow and focus it. */
  private jumpToCell(sheetId: string, row: number, col: number): void {
    this.setVisible(true);
    this.store.setActiveSheet(sheetId);
    this.pane.select({ sheetId, row, col });
    this.pane.focus();
  }

  /** Ctrl+Shift+F: search your evidence files for a block on this argument. */
  private findBlock(text: string): void {
    const query = blockQuery(text);
    if (!this.deps.searchEvidence) {
      showToast('Searching your evidence files needs the desktop app.');
      return;
    }
    this.deps.searchEvidence(query);
  }

  // ── Judge: card tracking ──

  /** Docs open in this window that aren't your own speech doc. */
  private cardDocs(): Array<{ uid: string; title: string }> {
    const resolver = getSpeechDocResolver();
    const speechUid = currentMode() === 'judge' ? null : resolver.getSpeechUid();
    const out: Array<{ uid: string; title: string }> = [];
    for (const { uid, view } of resolver.allViews()) {
      if (uid === speechUid) continue;
      if (!view.state.doc.textContent.trim()) continue;
      const tracked = this.docs.find((d) => d.uid === uid);
      out.push({ uid, title: tracked?.title ?? firstHeading(view) ?? `Document ${out.length + 1}` });
    }
    return out;
  }

  private cardsOfView(uid: string): PanelCard[] {
    const view = getSpeechDocResolver().viewForUid(uid);
    if (!view) return [];
    const out: PanelCard[] = [];
    view.state.doc.descendants((node) => {
      if (node.type.name !== 'card') return true;
      let id = '';
      let tag = '';
      let cite = '';
      node.forEach((child) => {
        if (child.type.name === 'tag' && !id) {
          id = String(child.attrs['id'] ?? '');
          tag = child.textContent.trim();
        } else if (child.type.name === 'cite_paragraph' && !cite) cite = child.textContent.trim();
      });
      if (id) out.push({ id, tag, cite });
      return false;
    });
    return out;
  }

  private focusCard(uid: string, id: string): void {
    const view = getSpeechDocResolver().viewForUid(uid);
    if (!view) return;
    let pos = -1;
    view.state.doc.descendants((node, at) => {
      if (pos >= 0) return false;
      if (node.type.name === 'tag' && node.attrs['id'] === id) {
        pos = at;
        return false;
      }
      return true;
    });
    if (pos < 0) return;
    const tr = view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos + 1))).scrollIntoView();
    view.dispatch(tr);
    view.focus();
  }

  /** Dim cards marked "not read" and outline "clipped?" ones, in judge mode. */
  private applyCardMarks(): void {
    const id = 'ldg-card-marks-style';
    let style = document.getElementById(id) as HTMLStyleElement | null;
    const entries = currentMode() === 'judge' ? Object.entries(this.cardMarks) : [];
    if (entries.length === 0) {
      style?.remove();
      return;
    }
    if (!style) {
      style = document.createElement('style');
      style.id = id;
      document.head.append(style);
    }
    const sel = (tagId: string) => `.pmd-card:has(> h4.pmd-tag[data-id="${cssEscape(tagId)}"])`;
    const rules: string[] = [];
    const by = (m: CardMark) => entries.filter(([, v]) => v === m).map(([k]) => sel(k));
    const unread = by('unread');
    const clipped = by('clipped');
    const read = by('read');
    if (unread.length) rules.push(`${unread.join(',\n')} { opacity: 0.38; }`);
    if (clipped.length) rules.push(`${clipped.join(',\n')} { outline: 2px dashed #d97706; outline-offset: 2px; }`);
    if (read.length) rules.push(`${read.join(',\n')} { box-shadow: inset 3px 0 0 #16a34a; }`);
    style.textContent = rules.join('\n');
  }

  // ── Review: PDF and coach ──

  /** Print (or save as PDF) the post-round review. */
  private printReview(): void {
    const review = buildReview(this.store.get(), this.times);
    const judge = currentMode() === 'judge';
    document.querySelector('.ldg-print')?.remove();
    const root = document.createElement('div');
    root.className = 'ldg-print';
    const add = (tag: string, text: string) => {
      const e = document.createElement(tag);
      e.textContent = text;
      root.append(e);
      return e;
    };
    add('h1', `Round review: ${this.titleEl.textContent ?? ''}`);
    const i = this.info;
    const meta = judge
      ? [i.date, i.affName && `Aff: ${i.affName}`, i.negName && `Neg: ${i.negName}`, i.decision && `Decision: ${i.decision === 'aff' ? 'Aff' : 'Neg'}`]
      : [i.date, i.side && `Side: ${i.side === 'aff' ? 'Aff' : 'Neg'}`, i.judge && `Judge: ${i.judge}`, i.result && `Result: ${i.result}`, i.speaks && `Speaks: ${i.speaks}`];
    add('p', meta.filter(Boolean).join(' · '));
    add('h2', 'Time used');
    const t = document.createElement('table');
    for (const sp of review.speeches) {
      const tr = t.insertRow();
      tr.insertCell().textContent = sp.id;
      tr.insertCell().textContent = usedLabel(sp);
    }
    const pr = t.insertRow();
    pr.insertCell().textContent = 'Prep';
    pr.insertCell().textContent = `Aff ${formatClock(review.prep.aff)} · Neg ${formatClock(review.prep.neg)}`;
    root.append(t);
    const list = (title: string, items: Array<{ sheetName: string; speech: string; text: string; note?: string }>) => {
      add('h2', `${title} (${items.length})`);
      if (items.length === 0) {
        add('p', 'Nothing.');
        return;
      }
      const ul = document.createElement('ul');
      for (const it of items) {
        const li = document.createElement('li');
        li.textContent = `${it.sheetName} · ${it.speech}: ${it.text}${it.note ? ` (note: ${it.note})` : ''}`;
        ul.append(li);
      }
      root.append(ul);
    };
    list('Dropped by the Aff', review.dropsBy.aff);
    list('Dropped by the Neg', review.dropsBy.neg);
    if (review.reasons.length) list('Reasons for decision', review.reasons);
    if (review.notes.length) list('Notes', review.notes);
    if (i.notes.trim()) {
      add('h2', judge ? 'RFD' : 'Notes');
      const pre = add('p', i.notes);
      pre.style.whiteSpace = 'pre-wrap';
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

  /** Save the round and show it, ready to send to a coach. */
  private async sendToCoach(): Promise<void> {
    if (!(await this.saveRound())) return;
    const path = typeof this.fileHandle === 'string' ? this.fileHandle : null;
    const electron = getElectronHost();
    if (path && electron) {
      try {
        await electron.showItemInFolder(path);
      } catch {
        /* the toast still says where it is */
      }
    }
    showToast(
      `Send ${this.fileName ?? 'the .ledger file'} to your coach. Their notes on cells (Ctrl+Alt+M) and comments in your docs come back in the same file.`,
      { durationMs: 7000 },
    );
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
        progress: this.progress,
        times: this.times,
        cardMarks: this.cardMarks,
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
    progress: RoundProgress;
    times: RoundTimes;
    cardMarks: Record<string, CardMark>;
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
        progress: normalizeProgress(data.progress),
        times: normalizeTimes(data.times),
        cardMarks: normalizeCardMarks(data.cardMarks),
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
    this.renderBar();
  }

  // ── The connected Round ──────────────────────────────────────────────

  private buildAutocomplete(): AutocompleteMap {
    return mergeAutocomplete(readJson<AutocompleteMap>(LS_AUTOCOMPLETE) ?? {}, MODE_AUTOCOMPLETE[currentMode()]);
  }

  private renderBar(): void {
    if (!this.bar) return;
    const mode = currentMode();
    const t = getTimerState();
    const prepRunning = t.running && t.mode === 'affPrep' ? 'aff' : t.running && t.mode === 'negPrep' ? 'neg' : null;
    this.bar.render({
      progress: this.progress,
      mode,
      side: this.info.side,
      next: nextStep(this.progress, {
        mode,
        info: this.info,
        hasOpponentDoc: this.docs.some((d) => d.role === 'opponent'),
        saved: !!this.fileHandle && !this.dirty,
      }),
      prep: { aff: getPrepRemainingMs(t, 'aff'), neg: getPrepRemainingMs(t, 'neg') },
      prepRunning,
      result: this.info.result,
      decision: this.info.decision,
      judge: this.info.judge,
      toolsOpen: this.panel?.isOpen() ?? false,
    });
    this.panel?.refresh();
  }

  private setProgress(p: RoundProgress): void {
    this.progress = p;
    this.markDirty();
  }

  private setStage(stage: RoundStage): void {
    if (stage === this.progress.stage) return;
    if (stage === 'after') this.setProgress(finishRound(this.progress));
    else if (stage === 'during') this.setProgress({ ...reopenRound(this.progress), stage: 'during' });
    else this.setProgress({ ...this.progress, stage: 'before' });
  }

  private setInfo(patch: Partial<RoundInfo>): void {
    this.info = normalizeInfo({ ...this.info, ...patch });
    this.rememberJudgeRound();
    this.markDirty();
    if ('decision' in patch || 'result' in patch || 'affPoints' in patch || 'negPoints' in patch) this.indexRound();
  }

  /** Keep "your record in front of this judge" current once there's a result. */
  private rememberJudgeRound(): void {
    if (currentMode() === 'judge' || !this.info.result || !this.info.judge.trim()) return;
    try {
      recordJudgeRound(this.info);
    } catch {
      /* storage full or unavailable: the round file still has it */
    }
  }

  /** "Set up from Tabroom": fill tournament, round, side, opponent and judge. */
  private async setupFromTabroom(): Promise<void> {
    const fill = await openTabroomSetup(() => {});
    if (!fill) return;
    const room = fill.room ? `Room ${fill.room}${fill.flight ? `, flight ${fill.flight}` : ''}` : '';
    const notes = room && !this.info.notes.includes(room) ? (this.info.notes ? `${room}
${this.info.notes}` : room) : this.info.notes;
    this.setInfo({ ...fill.info, notes });
    showToast(`Round set up: ${roundFilename(this.info).replace(/\.[^.]+$/, '')}`);
  }

  /** Paradigm panel for the judge (a menu first when there's a panel of judges). */
  private showParadigm(anchor: HTMLElement): void {
    const names = judgeNames(this.info.judge);
    if (names.length <= 1) {
      openParadigm(names[0] ?? this.info.judge);
      return;
    }
    this.showMenu(
      anchor,
      names.map((n) => [n, () => void openParadigm(n)] as [string, () => void]),
    );
  }

  /** Round bar → start that segment's timer. The timer handler does the rest. */
  private startSegmentFromBar(idx: number): void {
    const seg = LD_ROUND[idx];
    if (!seg) return;
    const t = getTimerState();
    if (t.running) pauseTimer();
    if (t.mode !== 'speech') selectMode('speech');
    this.pendingSegment = idx;
    loadSpeechPreset(seg.seconds / 60);
    setTimerVisible(true);
    startTimer();
  }

  private togglePrep(side: 'aff' | 'neg'): void {
    const mode = side === 'aff' ? 'affPrep' : 'negPrep';
    const t = getTimerState();
    if (t.running && t.mode === mode) {
      pauseTimer();
    } else {
      if (t.running) pauseTimer();
      selectMode(mode);
      setTimerVisible(true);
      startTimer();
    }
    this.renderBar();
  }

  private async runStep(step: NextStep): Promise<void> {
    switch (step.action) {
      case 'info':
      case 'side':
      case 'result':
      case 'decision':
        await this.editRoundInfo();
        return;
      case 'tabroom':
        await this.setupFromTabroom();
        return;
      case 'preflow':
        await this.preflowOpponent();
        return;
      case 'start-segment':
        if (step.segment !== undefined) this.startSegmentFromBar(step.segment);
        return;
      case 'finish':
        this.setProgress(finishRound(this.progress));
        return;
      case 'save':
        await this.saveRound();
        return;
      case 'none':
        return;
    }
  }

  /** Open the opponent's disclosed doc and flow its tags into their
   *  constructive column, each linked to its card. */
  private async preflowOpponent(): Promise<void> {
    const host = getHost();
    if (host.openCaselist) {
      const where = await promptForChoice<'caselist' | 'file'>({
        message: `Pre-flow ${this.info.opponent || 'your opponent'}'s case`,
        choices: [
          { value: 'caselist', label: 'From the caselist', primary: true },
          { value: 'file', label: 'From a file' },
        ],
      });
      if (!where) return;
      if (where === 'caselist') {
        await this.openCaselist();
        return;
      }
    }
    const file = await host.openFile({
      filters: [{ name: "Opponent's doc", extensions: ['docx', 'cmir'] }],
    });
    if (!file) return;
    await this.preflowFile(file.name, file.bytes, typeof file.handle === 'string' ? file.handle : null);
  }

  /** Open the caselist, at this opponent's page when Ledger knows it. */
  private async openCaselist(): Promise<void> {
    const host = getHost();
    if (!host.openCaselist) return;
    this.watchCaselist();
    const url = caselistUrlFor(this.info.opponent);
    if (!localStorage.getItem('ldg-caselist-seen')) {
      localStorage.setItem('ldg-caselist-seen', '1');
      showToast(
        'Sign in to the caselist in its own window: Ledger never sees your password. Download an open-source doc there and Ledger offers to pre-flow it.',
        { durationMs: 8000 },
      );
    }
    await host.openCaselist(url);
  }

  private caselistWatched = false;
  /** Set while the mode picker applies its choice (it runs the tour itself). */
  private pickingMode = false;

  /** Listen for the caselist window's downloads and page changes (once). */
  private watchCaselist(): void {
    if (this.caselistWatched) return;
    const host = getHost();
    this.caselistWatched = true;
    host.onCaselistNavigate?.((url) => rememberPage(this.info.opponent, url));
    host.onCaselistDownload?.((file) => void this.onCaselistDoc(file.name, file.bytes));
  }

  private async onCaselistDoc(name: string, bytes: Uint8Array): Promise<void> {
    const choice = await promptForChoice<'preflow' | 'open'>({
      message: `Downloaded ${name}`,
      choices: [
        { value: 'preflow', label: currentMode() === 'judge' ? 'Open it' : 'Pre-flow it', primary: true },
        { value: 'open', label: 'Just open it' },
      ],
    });
    if (!choice) return;
    if (choice === 'preflow' && currentMode() !== 'judge') await this.preflowFile(name, bytes, null);
    else await this.deps.openDocument({ name, bytes, handle: null });
  }

  /** Open an opponent's doc and flow its tags into their constructive column. */
  private async preflowFile(name: string, bytes: Uint8Array, handle: string | null): Promise<void> {
    const file = { name, bytes, handle };
    const before = this.deps.getActiveView();
    await this.deps.openDocument({ name: file.name, bytes: file.bytes, handle: file.handle });
    const view = this.deps.getActiveView();
    if (!view || view === before) {
      showToast("Couldn't open that doc.");
      return;
    }
    const theirSide = this.info.side === 'aff' ? 'neg' : 'aff';
    const flow = this.store.get();
    const sheet = flow.sheets.find((s) => s.kind === theirSide) ?? flow.sheets[0]!;
    const col = Math.max(0, sheet.columns.findIndex((c) => c.id === (theirSide === 'aff' ? 'AC' : 'NC')));
    this.store.setActiveSheet(sheet.id);
    const firstEmpty = sheet.rows.findIndex((r) => isEmptyCell(r[col]));
    this.pane.select({ sheetId: sheet.id, row: Math.max(0, firstEmpty), col });
    this.flowFromView(view, true);
    this.trackDoc(view, 'opponent', file.name, this.deps.ensureActiveDocId(), file.handle);
    this.renderBar();
  }

  /** First run (or the mode chip): pick Traditional, Circuit or Judge. */
  private async pickMode(firstRun: boolean): Promise<void> {
    const picked = await modeDialog(firstRun);
    if (!picked) return;
    this.pickingMode = true;
    try {
      settings.set('ledgerMode', picked);
    } finally {
      this.pickingMode = false;
    }
    const empty = !this.store.get().sheets.some((s) => s.rows.some((r) => r.some((c) => !isEmptyCell(c))));
    if (empty) this.store.load(createFlowForMode(picked));
    this.renderBar();
    showToast(`${MODE_LABELS[picked].name}${empty ? '' : '. New rounds will use it.'}`);
    this.pane.focus();
    this.offerRoundTour(picked);
  }

  /** The Round tour for the current mode (command bar: "Ledger: Round Tour"). */
  roundTour(): void {
    const mode = currentMode();
    markModeTourSeen(mode);
    this.setVisible(true);
    this.renderBar();
    window.setTimeout(() => startCustomTour(modeTourSteps(mode)), 150);
  }

  /** Once per mode: after the general UI tour if that is still to come. */
  private offerRoundTour(mode: LedgerMode): void {
    if (modeTourSeen(mode)) return;
    if (uiTourRunning() || !settings.get('hasSeenUiTour')) {
      markModeTourSeen(mode);
      onNextUiTourEnd(() => window.setTimeout(() => this.roundTour(), 300));
      return;
    }
    this.roundTour();
  }

  private showDocOutMenu(anchor: HTMLElement): void {
    this.showMenu(anchor, [
      ['Save speech doc as .docx', () => void this.saveSendReadyDoc(false)],
      ['Save as .docx without analytics', () => void this.saveSendReadyDoc(true)],
      [this.info.emailChain ? 'Copy email chain' : 'Add email chain…', () => void this.copyEmailChain()],
      ['Disclose: copy round report', () => void this.copyDisclosure('report')],
      ['Disclose: copy cites', () => void this.copyDisclosure('cites')],
      ...(getHost().openCaselist ? ([['Open the caselist', () => void this.openCaselist()]] as Array<[string, () => void]>) : []),
    ]);
  }

  /** Your speech docs as disclosure: tags for the round report, tags+cites for cites. */
  private disclosureDocs(): DisclosureDoc[] {
    const resolver = getSpeechDocResolver();
    const out: DisclosureDoc[] = [];
    const seen = new Set<string>();
    const add = (title: string, doc: PMNode) => {
      const fallback = this.info.side === 'neg' ? 'NC' : 'AC';
      out.push({ speech: speechFromTitle(title, out.length === 0 ? fallback : `Speech ${out.length + 1}`), cards: cardsOf(doc) });
    };
    for (const d of this.docs) {
      if (d.role !== 'speech') continue;
      const view = d.uid ? resolver.viewForUid(d.uid) : null;
      if (view) {
        seen.add(d.uid!);
        add(d.title, view.state.doc);
      } else if (d.bytes) {
        try {
          add(d.title, decodeDocBytes(d.bytes));
        } catch {
          /* not a native doc: skip it */
        }
      }
    }
    const speech = resolver.getSpeechView();
    const uid = speech ? resolver.uidForView(speech) : null;
    if (speech && uid && !seen.has(uid)) add(firstHeading(speech) ?? 'Speech doc', speech.state.doc);
    return out;
  }

  private async copyDisclosure(what: 'report' | 'cites'): Promise<void> {
    const docs = this.disclosureDocs();
    if (docs.every((d) => d.cards.length === 0)) {
      showToast('No cards in your speech docs yet, so there is nothing to disclose.');
      return;
    }
    const text = what === 'report' ? roundReport(this.info, docs) : citesText(docs);
    await this.copyText(text, what === 'report' ? 'Round report' : 'Cites');
    if (getHost().openCaselist) showToast(`${what === 'report' ? 'Round report' : 'Cites'} copied. Paste it into your caselist page.`, { durationMs: 4000 });
  }

  /** A small dropdown under `anchor`. */
  private showMenu(anchor: HTMLElement, items: Array<[string, () => void]>): void {
    document.querySelector('.ldg-menu')?.remove();
    const menu = document.createElement('div');
    menu.className = 'ldg-menu';
    menu.setAttribute('role', 'menu');
    const item = (label: string, run: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.textContent = label;
      b.addEventListener('click', () => {
        close();
        run();
      });
      menu.append(b);
    };
    for (const [label, run] of items) item(label, run);
    const r = anchor.getBoundingClientRect();
    menu.style.left = `${Math.round(r.left)}px`;
    menu.style.top = `${Math.round(r.bottom + 4)}px`;
    const onDown = (e: MouseEvent) => {
      if (!menu.contains(e.target as Node)) close();
    };
    const close = () => {
      menu.remove();
      document.removeEventListener('mousedown', onDown, true);
    };
    document.addEventListener('mousedown', onDown, true);
    document.body.append(menu);
    (menu.firstElementChild as HTMLElement | null)?.focus();
  }

  /** The speech doc as a clean .docx, named for the round and speech. */
  private async saveSendReadyDoc(stripAnalytics: boolean): Promise<void> {
    const view = getSpeechDocResolver().getSpeechView() ?? this.deps.getActiveView();
    if (!view) {
      showToast('No speech doc yet. Click "Speech doc" at the top of the flow to make one.');
      return;
    }
    let doc = view.state.doc;
    if (stripAnalytics) {
      const kept: PMNode[] = [];
      doc.forEach((n) => {
        if (n.type.name !== 'analytic_unit') kept.push(n);
      });
      doc = doc.type.create(doc.attrs, kept.length ? kept : [schema.nodes['paragraph']!.create()]);
    }
    const seg = this.progress.current >= 0 ? LD_ROUND[this.progress.current] : null;
    const mine = seg && isMine(seg, this.info.side, currentMode()) && seg.kind === 'speech' ? seg.id : '';
    const base = roundFilename(this.info).replace(/\.ledger$/, '');
    const name = `${base}${mine ? ` – ${mine}` : ''}.docx`;
    try {
      const bytes = await toDocx(doc, { generator: { application: 'Ledger', version: this.deps.appVersion } });
      const res = await getHost().saveAs(name, bytes, { filters: [{ name: 'Word document', extensions: ['docx'] }] });
      if (!res) return;
      showToast(`Saved ${res.name}${stripAnalytics ? ' (no analytics)' : ''}`);
      const host = getHost() as { showItemInFolder?: (h: string) => Promise<void> };
      if (typeof res.handle === 'string' && host.showItemInFolder) void host.showItemInFolder(res.handle);
    } catch (err) {
      console.error('[ledger] doc out failed', err);
      showToast(`Couldn't save the doc: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async copyEmailChain(): Promise<void> {
    let chain = this.info.emailChain.trim();
    if (!chain) {
      const typed = await promptForText({ message: 'Email chain addresses (comma-separated)' });
      if (!typed?.trim()) return;
      chain = typed.trim();
      this.setInfo({ emailChain: chain });
    }
    try {
      await navigator.clipboard.writeText(chain);
      showToast('Email chain copied');
    } catch {
      showToast(chain);
    }
  }

  // ── Timer → the round ────────────────────────────────────────────────

  private onTimer(s: TimerState): void {
    const prev = this.lastTimer;
    this.lastTimer = { ...s };
    const started = s.mode === 'speech' && s.running && !(prev && prev.running && prev.mode === 'speech');
    const stopped = prev && prev.running && prev.mode === 'speech' && !(s.running && s.mode === 'speech');
    if (started) this.onSegmentTimerStarted(s);
    if (stopped) this.recordSpeechTime(s);
    if (prev && prev.running && (prev.mode === 'affPrep' || prev.mode === 'negPrep') && !(s.running && s.mode === prev.mode)) {
      this.recordPrep(s);
    }
    if (!started && stopped && this.progress.stage === 'during') {
      // The 2AR ran out (or was stopped at the end): the round is over.
      const last = LD_ROUND.length - 1;
      if (this.progress.current === last && (s.expiredMode === 'speech' || getVisibleRemainingMs(s) <= 1000)) {
        this.setProgress(finishRound(this.progress));
        showToast(currentMode() === 'judge' ? 'Round over: record your decision.' : 'Round over: record the result.');
        this.panel.show(currentMode() === 'judge' ? 'ballot' : 'review');
      }
    }
    this.renderBar();
  }

  /** A speech timer stopped: keep how long the current speech ran. */
  private recordSpeechTime(s: TimerState): void {
    const idx = this.progress.current;
    const seg = idx >= 0 ? LD_ROUND[idx] : null;
    if (!seg) return;
    const remaining = s.expiredMode === 'speech' ? 0 : getVisibleRemainingMs(s) / 1000;
    const used = Math.max(0, Math.min(seg.seconds, Math.round(seg.seconds - remaining)));
    if (used < 1) return;
    this.times = { ...this.times, speeches: { ...this.times.speeches, [String(idx)]: used } };
    this.markDirty();
  }

  /** A prep clock stopped: keep how much prep each side has used. */
  private recordPrep(s: TimerState): void {
    const total = Math.max(0, Number(settings.get('timerPrepMinutes')) || 0) * 60;
    if (!total) return;
    const prep = {
      aff: Math.max(0, Math.round(total - getPrepRemainingMs(s, 'aff') / 1000)),
      neg: Math.max(0, Math.round(total - getPrepRemainingMs(s, 'neg') / 1000)),
    };
    if (prep.aff === this.times.prep.aff && prep.neg === this.times.prep.neg) return;
    this.times = { ...this.times, prep };
    this.markDirty();
  }

  private onSegmentTimerStarted(s: TimerState): void {
    const secs = Math.round(s.speechBaseRemainingMs / 1000);
    let idx = this.pendingSegment;
    this.pendingSegment = null;
    if (idx === null || LD_ROUND[idx]?.seconds !== secs) idx = identifySegment(secs, this.progress);
    if (idx < 0) return;
    const seg = LD_ROUND[idx]!;
    this.setProgress(startSegment(this.progress, idx));
    this.pane.setCurrentSpeech(seg.id);
    this.setVisible(true);
    const mode = currentMode();
    const flow = this.store.get();
    if (seg.kind === 'cx') {
      const cx = flow.sheets.find((sh) => sh.kind === 'cx');
      if (cx) this.focusColumn(cx.id, seg.id);
      return;
    }
    if (isMine(seg, this.info.side, mode)) {
      // Your speech: make sure there's a speech doc to send to, and show
      // what's still unanswered.
      if (!getSpeechDocResolver().getSpeechView()) {
        this.deps.newSpeechDocument();
        showToast(`${seg.id}: new speech doc ready`, { durationMs: 1800 });
      }
      if (seg.id !== 'AC') this.panel.show('speech');
      return;
    }
    // Their speech (or judging): put the cursor where you'll flow it.
    const active = flow.sheets.find((sh) => sh.id === flow.activeSheetId);
    const sheet = active && active.kind !== 'cx' ? active : flow.sheets.find((sh) => sh.kind !== 'cx');
    if (sheet) this.focusColumn(sheet.id, seg.id);
  }

  /** Select the first empty cell in a column (by speech id) and focus the flow. */
  private focusColumn(sheetId: string, speechId: string): void {
    const sheet = this.store.sheet(sheetId);
    if (!sheet) return;
    const col = sheet.columns.findIndex((c) => c.id === speechId);
    if (col < 0) return;
    let row = 0;
    for (let r = sheet.rows.length - 1; r >= 0; r--) {
      if (!isEmptyCell(sheet.rows[r]![col])) {
        row = r + 1;
        break;
      }
    }
    if (this.store.get().activeSheetId !== sheetId) this.store.setActiveSheet(sheetId);
    this.pane.select({ sheetId, row: Math.min(row, sheet.rows.length - 1), col });
    this.pane.focus();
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

function currentMode(): LedgerMode {
  const m = settings.get('ledgerMode');
  return isLedgerMode(m) ? m : 'circuit';
}

/** Pick a mode. On first run there's no Cancel: everyone picks one. */
function modeDialog(firstRun: boolean): Promise<LedgerMode | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'pmd-route-overlay ldg-info-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'pmd-route-dialog ldg-mode-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', 'Choose how you use Ledger');
    const title = document.createElement('div');
    title.className = 'pmd-route-header';
    title.textContent = firstRun ? 'Welcome to Ledger. How will you use it?' : 'Ledger mode';
    const sub = document.createElement('p');
    sub.className = 'ldg-mode-sub';
    sub.textContent = 'This sets up your flow, shorthand and Round bar. You can change it any time in Settings.';
    const cards = document.createElement('div');
    cards.className = 'ldg-mode-cards';
    const close = (v: LedgerMode | null) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    const current = settings.get('ledgerMode');
    for (const mode of ['trad', 'circuit', 'judge'] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ldg-mode-card';
      if (current === mode) b.setAttribute('aria-pressed', 'true');
      const name = document.createElement('strong');
      name.textContent = MODE_LABELS[mode].name;
      const blurb = document.createElement('span');
      blurb.textContent = MODE_LABELS[mode].blurb;
      b.append(name, blurb);
      b.addEventListener('click', () => close(mode));
      cards.append(b);
    }
    dialog.append(title, sub, cards);
    if (!firstRun) {
      const tm = document.createElement('label');
      tm.className = 'ldg-mode-tournament';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = settings.get('ledgerTournamentMode') === true;
      cb.addEventListener('change', () => settings.set('ledgerTournamentMode', cb.checked));
      tm.append(cb, document.createTextNode(' Tournament mode: bigger flow text, ribbon hidden, less background work'));
      dialog.append(tm);
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'pmd-route-cancel ldg-mode-cancel';
      cancel.textContent = 'Close';
      cancel.addEventListener('click', () => close(null));
      dialog.append(cancel);
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !firstRun) {
        e.preventDefault();
        e.stopPropagation();
        close(null);
      }
    };
    document.addEventListener('keydown', onKey, true);
    overlay.append(dialog);
    document.body.append(overlay);
    (cards.firstElementChild as HTMLElement | null)?.focus();
  });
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
  progress?: RoundProgress;
  times?: RoundTimes;
  cardMarks?: Record<string, CardMark>;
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
    const judging = currentMode() === 'judge';
    const fields: Array<[keyof RoundInfo, string, string]> = judging
      ? [
          ['tournament', 'Tournament', 'e.g. Harvard'],
          ['round', 'Round', 'e.g. 3 or Octas'],
          ['affName', 'Aff debater', 'Name or school code'],
          ['negName', 'Neg debater', 'Name or school code'],
          ['date', 'Date', ''],
        ]
      : [
          ['tournament', 'Tournament', 'e.g. Harvard'],
          ['round', 'Round', 'e.g. 3 or Octas'],
          ['opponent', 'Opponent', 'Name or school code'],
          ['judge', 'Judge', ''],
          ['date', 'Date', ''],
          ['emailChain', 'Email chain', 'Addresses, comma-separated'],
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
    if (!judging) {
      grid.append(sideLabel);
      inputs.set('side', side);
    }
    const resultLabel = document.createElement('label');
    resultLabel.textContent = judging ? 'Decision' : 'Result';
    const result = document.createElement('select');
    const resultOptions = judging
      ? ([['', '—'], ['aff', 'Aff'], ['neg', 'Neg']] as const)
      : ([['', '—'], ['W', 'Win'], ['L', 'Loss']] as const);
    for (const [v, t] of resultOptions) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = t;
      result.append(o);
    }
    result.value = judging ? info.decision : info.result;
    resultLabel.append(result);
    grid.append(resultLabel);
    inputs.set(judging ? 'decision' : 'result', result);
    const notesLabel = document.createElement('label');
    notesLabel.className = 'ldg-info-notes';
    notesLabel.textContent = judging ? 'RFD' : 'Notes / RFD';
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

/** The first few meaningful words of a flow cell, for a file search. */
export function blockQuery(text: string): string {
  const stop = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'is', 'it', 'on', 'for', 'no', 'not', 'their', 'they', 'we', 'our']);
  const words = text
    .replace(/^[\s→?*•\-–—\d.)]+/, '')
    .split(/[^A-Za-z0-9']+/)
    .filter((w) => w.length > 1 && !stop.has(w.toLowerCase()));
  return words.slice(0, 4).join(' ');
}

/** The first heading or tag in a document, as a fallback title. */
function firstHeading(view: EditorView): string | null {
  let found: string | null = null;
  view.state.doc.descendants((node) => {
    if (found) return false;
    if (/^(pocket|hat|block|tag|heading)/.test(node.type.name) && node.textContent.trim()) {
      found = node.textContent.trim().slice(0, 60);
      return false;
    }
    return true;
  });
  return found;
}

function cssEscape(s: string): string {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&');
}

/** A tracked doc's saved bytes (native .cmir) as a document. */
function decodeDocBytes(bytes: Uint8Array): PMNode {
  return parseNative(bytes).doc;
}

/** Tournament mode: a class on <html> drives the CSS (bigger flow, no ribbon). */
function applyTournamentMode(): void {
  const on = settings.get('ledgerTournamentMode') === true;
  if (document.documentElement.classList.contains('ldg-tournament') === on) return;
  document.documentElement.classList.toggle('ldg-tournament', on);
  // Layout reads the ribbon height on resize.
  window.dispatchEvent(new Event('resize'));
}
