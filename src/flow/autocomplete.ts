/**
 * Flexcel-style autocomplete: type a short key in a cell, press Enter, and
 * the key expands to its value. Matching is on the last word of the cell so
 * "1. fw" expands to "1. Framework".
 */

export type AutocompleteMap = Record<string, string>;

/** LD-oriented defaults. Users can override or add keys in Settings → Flow. */
export const DEFAULT_AUTOCOMPLETE: AutocompleteMap = {
  // Framework
  fw: 'Framework',
  vm: 'Value: Morality',
  vj: 'Value: Justice',
  vc: 'Value Criterion',
  sta: 'Standard',
  stut: 'Standard: Maximizing Expected Well-Being',
  stsv: 'Standard: Consistency with Societal Values',
  stkant: 'Standard: Consistency with the Categorical Imperative',
  stcomm: 'Standard: Consistency with Communitarian Ethics',
  strl: 'Standard: Consistency with Rawlsian Liberalism',
  rob: 'Role of the Ballot',
  roj: 'Role of the Judge',
  // Structure
  ...numbered('c', 'Contention', 10),
  ...numbered('adv', 'Advantage', 6),
  ...numbered('o', 'Off', 10),
  obs: 'Observation',
  def: 'Definition',
  ul: 'Underview',
  ov: 'Overview',
  plan: 'Plan',
  cp: 'Counterplan',
  da: 'Disad',
  k: 'Kritik',
  // Theory / T
  int: 'Interpretation',
  vio: 'Violation',
  stds: 'Standards',
  vot: 'Voters',
  dtd: 'Drop the debater',
  dta: 'Drop the argument',
  civ: 'Competing interps',
  rvi: 'RVI',
  fair: 'Fairness',
  edu: 'Education',
  // Kritik
  lnk: 'Link',
  imp: 'Impact',
  alt: 'Alt',
  perm: 'Perm',
  pdb: 'Perm do both',
  // Responses
  ext: 'Extend',
  ta: 'Turn',
  nl: 'No link',
  ni: 'No impact',
  nu: 'Non-unique',
  conc: 'Concede',
  cx: 'CX',
  ev: 'Evidence',
  aw: 'Analytic warrant',
  // Ethical theories (common in LD)
  ut: 'Util',
  kant: 'Kant',
  deon: 'Deontology',
  cont: 'Contractarianism',
  virt: 'Virtue ethics',
  hobbes: 'Hobbes',
  rawls: 'Rawls',
  win: 'Winners',
};

function numbered(prefix: string, label: string, n: number): AutocompleteMap {
  const out: AutocompleteMap = {};
  for (let i = 1; i <= n; i++) out[`${prefix}${i}`] = `${label} ${i}`;
  return out;
}

/** Merge user entries over the defaults (plus any mode extras). A blank user
 *  value removes a default. */
export function mergeAutocomplete(user: AutocompleteMap | undefined, extras: AutocompleteMap = {}): AutocompleteMap {
  const merged: AutocompleteMap = { ...DEFAULT_AUTOCOMPLETE, ...extras };
  for (const [k, v] of Object.entries(user ?? {})) {
    const key = k.trim().toLowerCase();
    if (!key) continue;
    if (v.trim() === '') delete merged[key];
    else merged[key] = v;
  }
  return merged;
}

/**
 * Expand the last word of `text` if it's an autocomplete key.
 * Returns the expanded text, or null when nothing matched.
 */
export function expandAutocomplete(text: string, map: AutocompleteMap): string | null {
  const m = /(^|\s)(\S+)$/.exec(text);
  if (!m) return null;
  const word = m[2] ?? '';
  const value = map[word.toLowerCase()];
  if (value === undefined) return null;
  return text.slice(0, text.length - word.length) + value;
}

/**
 * Response numbering: if a cell starts "1." / "2)" / "a." the next cell down
 * gets the next number/letter prefilled. Returns the prefix (e.g. "3. ") or
 * null.
 */
export function nextListPrefix(text: string): string | null {
  const num = /^\s*(\d{1,3})([.)])\s/.exec(text);
  if (num) return `${Number(num[1]) + 1}${num[2]} `;
  const letter = /^\s*([a-y])([.)])\s/.exec(text);
  if (letter) return `${String.fromCharCode(letter[1]!.charCodeAt(0) + 1)}${letter[2]} `;
  return null;
}

/** Valid autocomplete key: a single word with no spaces. */
export function isValidKey(key: string): boolean {
  return /^\S+$/.test(key.trim()) && key.trim().length <= 24;
}
