/**
 * The CardMirror mark in the status bar's bottom-right corner: a drag
 * handle for the focused document's file. Drag it into Slack, Mail,
 * Teams, Finder or Explorer and the OS receives the saved file — the
 * cross-platform counterpart of the macOS title-bar proxy icon (which
 * Windows and Linux lack). A click reveals the file in the file manager.
 *
 * Desktop only: the web build has no file paths, so the mark stays
 * hidden there (and on a packaged shell too old to start a native drag).
 * Dimmed while the focused doc has no file on disk — untitled, a
 * recovered draft, the home screen — because what travels is the file
 * as saved.
 *
 * The drag itself is Electron's `webContents.startDrag`, which must be
 * triggered from the renderer's own `dragstart` (see `host:drag-file-out`
 * in main.ts); the mark image doubles as the drag icon (Windows insists
 * on one).
 */

/** The Ledger app icon at 48px (apps/desktop/build/icons/48x48.png):
 *  the status-bar glyph and the drag icon. */
export const FILE_MARK_DATA_URL =
  'data:image/png;base64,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';

export interface FileDragHost {
  /** False on a packaged shell whose preload predates the drag surface. */
  canDragFileOut(): boolean;
  dragFileOut(path: string, iconDataUrl: string): void;
  showItemInFolder?(path: string): Promise<void>;
}

export interface FileDragMarkState {
  hidden: boolean;
  /** Shown but dimmed and inert: no file on disk to hand out. */
  inert: boolean;
  title: string;
}

export const DRAG_TITLE = 'Drag to share this file · Click to show it in its folder';
export const INERT_TITLE = 'Save the document to share its file from here';

/** Pure: what the mark should show for a host + the focused doc's handle
 *  (the absolute path on desktop; null when there is no file). */
export function fileDragMarkState(host: FileDragHost | null, handle: unknown): FileDragMarkState {
  if (!host || !host.canDragFileOut()) return { hidden: true, inert: true, title: '' };
  const path = typeof handle === 'string' && handle.length > 0 ? handle : null;
  return path
    ? { hidden: false, inert: false, title: DRAG_TITLE }
    : { hidden: false, inert: true, title: INERT_TITLE };
}

/** Wire the mark element. Returns the sync function the window-title
 *  path calls with the focused doc's handle on every identity change. */
export function installFileDragMark(
  el: HTMLElement,
  getHost: () => FileDragHost | null,
): (handle: unknown) => void {
  let currentPath: string | null = null;
  el.style.backgroundImage = `url("${FILE_MARK_DATA_URL}")`;
  el.draggable = true;
  el.addEventListener('dragstart', (e) => {
    // Electron: cancel the DOM drag and start the native one from here.
    e.preventDefault();
    const host = getHost();
    if (!host || !currentPath) return;
    host.dragFileOut(currentPath, FILE_MARK_DATA_URL);
  });
  el.addEventListener('click', () => {
    const host = getHost();
    if (!host || !currentPath) return;
    void host.showItemInFolder?.(currentPath);
  });
  return (handle: unknown): void => {
    const state = fileDragMarkState(getHost(), handle);
    currentPath = state.hidden || state.inert ? null : (handle as string);
    el.hidden = state.hidden;
    if (state.inert) el.dataset['inert'] = 'true';
    else delete el.dataset['inert'];
    el.title = state.title;
    el.setAttribute('aria-label', state.title || 'Ledger');
    el.setAttribute('aria-disabled', state.inert ? 'true' : 'false');
  };
}
