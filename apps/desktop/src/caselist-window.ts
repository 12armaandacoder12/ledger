/**
 * The caselist window (opencaselist.com) for Ledger.
 *
 * The caselist needs a Tabroom login, so Ledger never touches it: it opens
 * the real site in its own window, with its own persistent session
 * partition, and the user signs in there themselves. Ledger never sees or
 * stores the password; the login cookie lives only in that partition.
 *
 * What Ledger does do:
 *   - keeps that window on opencaselist.com / tabroom.com (anything else
 *     opens in the user's own browser);
 *   - when a .docx is downloaded there, saves it to a temp file and hands
 *     the bytes to the Ledger window that opened the caselist, which offers
 *     to pre-flow it;
 *   - reports page changes, so Ledger can remember each opponent's page.
 */

import { app, BrowserWindow, ipcMain, session, shell, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export const CASELIST_PARTITION = 'persist:caselist';
export const CASELIST_HOME = 'https://opencaselist.com/';
const MAX_DOC_BYTES = 50 * 1024 * 1024;

/** https only, on opencaselist.com (any subdomain) or tabroom.com. */
export function isAllowedCaselistUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 4096) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  return h === 'opencaselist.com' || h.endsWith('.opencaselist.com') || h === 'tabroom.com' || h === 'www.tabroom.com';
}

/** A safe file name for the temp copy. */
export function safeDocName(name: string): string {
  const base = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 150);
  return base || 'caselist.docx';
}

let win: BrowserWindow | null = null;
let owner: WebContents | null = null;
let downloadsHooked = false;

function send(channel: string, payload: unknown): void {
  if (owner && !owner.isDestroyed()) owner.send(channel, payload);
}

function openOutside(url: string): void {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
}

function hookDownloads(): void {
  if (downloadsHooked) return;
  downloadsHooked = true;
  const ses = session.fromPartition(CASELIST_PARTITION);
  ses.on('will-download', (_event, item) => {
    const name = item.getFilename();
    // Only Word docs come to Ledger; anything else downloads as normal.
    if (!/\.docx$/i.test(name)) return;
    const dir = path.join(app.getPath('temp'), 'ledger-caselist');
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      return;
    }
    const file = path.join(dir, `${Date.now()}-${safeDocName(name)}`);
    item.setSavePath(file);
    item.once('done', (_e, state) => {
      if (state !== 'completed') return;
      try {
        const stat = fs.statSync(file);
        if (stat.size > MAX_DOC_BYTES) return;
        const bytes = new Uint8Array(fs.readFileSync(file));
        send('caselist:downloaded', { name, bytes, url: item.getURL() });
      } catch (err) {
        console.warn('[caselist] could not read the download', err);
      } finally {
        fs.rm(file, { force: true }, () => {});
      }
    });
  });
}

function openWindow(url: string): void {
  hookDownloads();
  if (win && !win.isDestroyed()) {
    if (url !== win.webContents.getURL()) void win.loadURL(url);
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 1120,
    height: 820,
    title: 'Caselist · Ledger',
    autoHideMenuBar: true,
    webPreferences: {
      partition: CASELIST_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url: next }) => {
    if (isAllowedCaselistUrl(next)) void win?.loadURL(next);
    else openOutside(next);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (event, next) => {
    if (isAllowedCaselistUrl(next)) return;
    event.preventDefault();
    openOutside(next);
  });
  const report = (_e: unknown, next: string) => send('caselist:navigated', next);
  wc.on('did-navigate', report);
  wc.on('did-navigate-in-page', report);
  win.on('closed', () => {
    win = null;
  });
  void win.loadURL(url);
}

export function registerCaselistIpc(): void {
  ipcMain.handle('caselist:open', (event, url: unknown) => {
    owner = event.sender;
    openWindow(isAllowedCaselistUrl(url) ? url : CASELIST_HOME);
    return true;
  });
}
