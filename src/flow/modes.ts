/**
 * Ledger modes: who is using Ledger, and so which defaults make sense.
 *
 *   trad    — traditional LD: value/criterion, framework front and centre,
 *             plain-English shorthand.
 *   circuit — progressive LD: theory, Ks, tricks, disclosure.
 *   judge   — flowing both debaters neutrally and writing a decision.
 *
 * Picked on first run, changeable in Settings → Flow.
 */

import { createSheet, FLOW_SCHEMA_VERSION, type Cell, type Flow, type Sheet, type SheetKind } from './model.js';
import type { AutocompleteMap } from './autocomplete.js';

export type LedgerMode = 'trad' | 'circuit' | 'judge';

export const MODE_LABELS: Record<LedgerMode, { name: string; blurb: string }> = {
  trad: {
    name: 'Debater: Traditional',
    blurb: 'Value and criterion, framework up front, lay-friendly shorthand.',
  },
  circuit: {
    name: 'Debater: Circuit',
    blurb: 'Theory, Ks and tricks templates, caselist and disclosure tools.',
  },
  judge: {
    name: 'Judge',
    blurb: 'Flow both debaters neutrally, track cards, and write your decision.',
  },
};

export function isLedgerMode(v: unknown): v is LedgerMode {
  return v === 'trad' || v === 'circuit' || v === 'judge';
}

/** A new round's flow for this mode. */
export function createFlowForMode(mode: LedgerMode): Flow {
  const sheets: Sheet[] = [];
  if (mode === 'trad') {
    sheets.push(withTemplate(createSheet('Framework', 'aff'), 'framework'));
  }
  sheets.push(createSheet('AC', 'aff'), createSheet('NC', 'neg'), createSheet('CX', 'cx', 20));
  return { version: FLOW_SCHEMA_VERSION, sheets, activeSheetId: sheets[0]!.id };
}

export type TemplateId = 'framework' | 'theory' | 'k' | 'spikes' | 'cp' | 'da';

/** Rows a template sheet starts with: bold labels in the first column. */
export const TEMPLATES: Record<TemplateId, string[]> = {
  framework: ['Aff value', 'Aff criterion', 'Neg value', 'Neg criterion', 'Weighing'],
  theory: ['Interpretation', 'Violation', 'Standards', 'Voters'],
  k: ['Link', 'Impact', 'Alternative', 'Role of the Ballot'],
  spikes: ['a.', 'b.', 'c.', 'd.', 'e.'],
  cp: ['Text', 'Net benefit', 'Solvency', 'Competition'],
  da: ['Uniqueness', 'Link', 'Internal link', 'Impact'],
};

/** Guess a template from a new sheet's name, e.g. "T – Nebel" → theory. */
export function templateForName(name: string): TemplateId | null {
  const n = name.trim().toLowerCase();
  if (/^(fw|framework|value|vc|v\/c)\b/.test(n)) return 'framework';
  if (/^(t|theory|spec|disclosure|condo)\b|\btheory\b|\bshell\b/.test(n)) return 'theory';
  if (/^(k|kritik|cap|setcol|afropess|baudrillard)\b/.test(n)) return 'k';
  if (/^(spikes?|tricks?|underview|uv)\b/.test(n)) return 'spikes';
  if (/^(cp|pic|counterplan)\b/.test(n)) return 'cp';
  if (/^(da|disad|disadvantage)\b/.test(n)) return 'da';
  return null;
}

/** A template's first-column cells. */
export function templateCells(id: TemplateId): Cell[] {
  return TEMPLATES[id].map((label) => (id === 'spikes' ? { text: `${label} ` } : { text: label, bold: true }));
}

/** Fill the first rows of a sheet's first column with a template's labels. */
export function withTemplate(sheet: Sheet, id: TemplateId): Sheet {
  templateCells(id).forEach((cell, i) => {
    const row = sheet.rows[i];
    if (row) row[0] = cell;
  });
  return sheet;
}

/** Which side a new sheet for a template usually belongs to. */
export function defaultKindFor(id: TemplateId): SheetKind {
  return id === 'framework' ? 'aff' : 'neg';
}

/** Extra shorthand per mode, layered over the defaults. */
export const MODE_AUTOCOMPLETE: Record<LedgerMode, AutocompleteMap> = {
  trad: {
    val: 'Value',
    crit: 'Criterion',
    vp: 'Value premise',
    wt: 'Weighing',
    defn: 'Definition',
    bop: 'Burden of proof',
    res: 'Resolution',
    ex: 'Example',
    turn: 'Turn',
    xa: 'Cross-apply',
    nresp: 'No response',
    mo: 'Moral obligation',
  },
  circuit: {
    ivi: 'Independent voter',
    nibs: 'NIBs',
    pik: 'PIK',
    cond: 'Condo bad',
    disc: 'Disclosure theory',
    nebel: 'Nebel T',
    spec: 'Spec',
    tjf: 'TJFs',
    pres: 'Presumption',
    perm: 'Perm do both',
    pdcp: 'Perm do the CP',
    loo: 'Link of omission',
  },
  judge: {
    val: 'Value',
    crit: 'Criterion',
    wt: 'Weighing',
    ivi: 'Independent voter',
    cxq: 'CX:',
    clip: 'Clipping?',
    ncr: 'No card read',
  },
};
