// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createFlow, isEmptyCell, type Flow, type Sheet } from '../../src/flow/model';
import { flowToXlsx, parseRef, cellRef, speechLabel, xlsxToFlow, XlsxError } from '../../src/flow/xlsx';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** Build a minimal workbook by hand, the way other writers lay it out. */
function workbook(
  sheets: Array<{ name: string; xml: string }>,
  opts: { sharedStrings?: string[] | string; styles?: string; prefix?: string } = {},
): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  files['[Content_Types].xml'] = strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  files['_rels/.rels'] = strToU8(`<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  files['xl/workbook.xml'] = strToU8(
    `<workbook xmlns="${NS}" xmlns:r="${R}"><sheets>` +
      sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
      `</sheets></workbook>`,
  );
  let rels = sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="/xl/worksheets/s${i + 1}.xml"/>`).join('');
  if (opts.sharedStrings) {
    rels += `<Relationship Id="rS" Type="${R}/sharedStrings" Target="strings.xml"/>`;
    const sst =
      typeof opts.sharedStrings === 'string'
        ? opts.sharedStrings
        : opts.sharedStrings.map((s) => `<si><t>${s}</t></si>`).join('');
    files['xl/strings.xml'] = strToU8(`<sst xmlns="${NS}">${sst}</sst>`);
  }
  if (opts.styles) {
    rels += `<Relationship Id="rT" Type="${R}/styles" Target="styles.xml"/>`;
    files['xl/styles.xml'] = strToU8(opts.styles);
  }
  files['xl/_rels/workbook.xml.rels'] = strToU8(`<Relationships xmlns="${PR}">${rels}</Relationships>`);
  sheets.forEach((s, i) => {
    files[`xl/worksheets/s${i + 1}.xml`] = strToU8(`<worksheet xmlns="${NS}">${s.xml}</worksheet>`);
  });
  return zipSync(files);
}

function texts(sheet: Sheet): string[][] {
  let last = -1;
  sheet.rows.forEach((r, i) => {
    if (r.some((c) => !isEmptyCell(c))) last = i;
  });
  return sheet.rows.slice(0, last + 1).map((r) => r.map((c) => c.text));
}

const BOLD_STYLES =
  `<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/></font><font><b/><sz val="11"/></font></fonts>` +
  `<cellXfs count="2"><xf fontId="0"/><xf fontId="1"/></cellXfs></styleSheet>`;

describe('refs', () => {
  it('converts A1 references both ways', () => {
    expect(parseRef('A1')).toEqual({ row: 0, col: 0 });
    expect(parseRef('$AB$12')).toEqual({ row: 11, col: 27 });
    expect(cellRef(0, 25)).toBe('Z1');
    expect(cellRef(4, 26)).toBe('AA5');
    expect(parseRef('nope')).toBeNull();
  });

  it('recognises speech headers', () => {
    expect(speechLabel('1AC')?.id).toBe('AC');
    expect(speechLabel('2NR')?.id).toBe('NR');
    expect(speechLabel('CX of NC')?.id).toBe('CX of NC');
    expect(speechLabel('2AC')).toMatchObject({ id: '2AC', side: 'aff' });
    expect(speechLabel('Framework')).toBeNull();
  });
});

describe('flowToXlsx / xlsxToFlow round trip', () => {
  function sample(): Flow {
    const f = createFlow();
    const [ac, nc, cx] = f.sheets as [Sheet, Sheet, Sheet];
    ac.name = 'AC Util';
    ac.rows[0]![0] = { text: 'Framework: util', bold: true };
    ac.rows[1]![0] = { text: 'C1 — Lives & <safety> "quoted"' };
    ac.rows[1]![1] = { text: 'Turn: line 1\nline 2' };
    ac.rows[1]![2] = { text: 'Extend C1', status: 'extended' };
    ac.rows[4]![4] = { text: 'Vote aff', bold: true };
    nc.name = 'Off 1: Cap K';
    nc.rows[0]![1] = { text: 'Link', bold: true };
    nc.rows[2]![3] = { text: 'Perm do both' };
    cx.rows[0]![0] = { text: 'Q: what is your weighing?' };
    return f;
  }

  it('keeps sheets, kinds, text, bold and layout', () => {
    const f = sample();
    const back = xlsxToFlow(flowToXlsx(f));
    expect(back.sheets.map((s) => s.kind)).toEqual(['aff', 'neg', 'cx']);
    expect(back.sheets.map((s) => s.name)).toEqual(['AC Util', 'Off 1  Cap K', 'CX']);
    f.sheets.forEach((s, i) => {
      const b = back.sheets[i]!;
      expect(b.columns.map((c) => c.id)).toEqual(s.columns.map((c) => c.id));
      expect(texts(b)).toEqual(texts(s));
      s.rows.forEach((row, r) =>
        row.forEach((cell, c) => {
          if (cell.text) expect(!!b.rows[r]![c]!.bold, `${s.name} ${r},${c}`).toBe(!!cell.bold);
        }),
      );
    });
    // Room left to keep flowing.
    expect(back.sheets[0]!.rows.length).toBeGreaterThanOrEqual(30);
  });

  it('writes a well-formed package Excel can open', () => {
    const zip = unzipSync(flowToXlsx(sample()));
    for (const part of [
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/sharedStrings.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet3.xml',
    ]) {
      expect(zip[part], part).toBeDefined();
      const doc = new DOMParser().parseFromString(strFromU8(zip[part]!), 'application/xml');
      expect(doc.getElementsByTagName('parsererror').length, part).toBe(0);
    }
    const sheet1 = strFromU8(zip['xl/worksheets/sheet1.xml']!);
    // Header row first, frozen; aff/neg fills in styles.
    expect(sheet1).toMatch(/<row r="1">/);
    expect(sheet1).toContain('state="frozen"');
    const styles = strFromU8(zip['xl/styles.xml']!);
    expect(styles).toContain('FFDBEAFE');
    expect(styles).toContain('FFFEE2E2');
    // Sheet names are made legal for Excel.
    const wb = strFromU8(zip['xl/workbook.xml']!);
    expect(wb).not.toMatch(/name="[^"]*:[^"]*"/);
  });

  it('makes duplicate and long sheet names unique', () => {
    const f = createFlow();
    f.sheets[0]!.name = 'A very long sheet name that Excel would reject';
    f.sheets[1]!.name = 'A very long sheet name that Excel would reject';
    const back = xlsxToFlow(flowToXlsx(f));
    const [a, b] = back.sheets.map((s) => s.name);
    expect(a!.length).toBeLessThanOrEqual(31);
    expect(b!.length).toBeLessThanOrEqual(31);
    expect(a).not.toBe(b);
  });
});

describe('string variants', () => {
  it('reads shared strings, including rich-text runs and bold styles', () => {
    const sst =
      `<si><t>AC</t></si><si><t>NC</t></si><si><t>1AR</t></si>` +
      `<si><r><rPr><b/></rPr><t>Bold </t></r><r><rPr><b/></rPr><t>run</t></r></si>` +
      `<si><r><t>Mixed </t></r><r><rPr><b/></rPr><t>run</t></r></si>` +
      `<si><t>Styled bold</t><rPh><t>ignored</t></rPh></si>`;
    const bytes = workbook(
      [
        {
          name: 'Aff',
          xml:
            `<sheetData>` +
            `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>` +
            `<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>4</v></c><c r="C2" t="s" s="1"><v>5</v></c></row>` +
            `<row r="3"><c r="A3"><v>42</v></c><c r="B3" t="b"><v>1</v></c></row>` +
            `</sheetData>`,
        },
      ],
      { sharedStrings: sst, styles: BOLD_STYLES },
    );
    const s = xlsxToFlow(bytes).sheets[0]!;
    expect(s.kind).toBe('aff');
    expect(s.columns.map((c) => c.id)).toEqual(['AC', 'NC', '1AR', 'NR', '2AR']);
    expect(texts(s)).toEqual([
      ['Bold run', 'Mixed run', 'Styled bold', '', ''],
      ['42', 'TRUE', '', '', ''],
    ]);
    expect(s.rows[0]![0]!.bold).toBe(true);
    expect(s.rows[0]![1]!.bold).toBeFalsy();
    expect(s.rows[0]![2]!.bold).toBe(true);
  });

  it('reads inline strings with a prefixed namespace and no cell refs', () => {
    const bytes = zipSync({
      'xl/workbook.xml': strToU8(
        `<x:workbook xmlns:x="${NS}" xmlns:r="${R}"><x:sheets><x:sheet name="Neg" sheetId="1" r:id="rId1"/></x:sheets></x:workbook>`,
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        `<x:worksheet xmlns:x="${NS}"><x:sheetData>` +
          `<x:row><x:c t="inlineStr"><x:is><x:t>NC</x:t></x:is></x:c><x:c t="inlineStr"><x:is><x:t>1AR</x:t></x:is></x:c></x:row>` +
          `<x:row><x:c t="inlineStr"><x:is><x:t xml:space="preserve">  DA: Econ  </x:t></x:is></x:c>` +
          `<x:c t="inlineStr"><x:is><x:r><x:rPr><x:b/></x:rPr><x:t>No link</x:t></x:r></x:is></x:c></x:row>` +
          `</x:sheetData></x:worksheet>`,
      ),
    });
    const s = xlsxToFlow(bytes).sheets[0]!;
    expect(s.kind).toBe('neg');
    // Placed under the standard LD columns: NC is column 1.
    expect(s.columns.map((c) => c.id)).toEqual(['AC', 'NC', '1AR', 'NR', '2AR']);
    expect(s.rows[0]![1]!.text).toBe('  DA: Econ  ');
    expect(s.rows[0]![2]).toMatchObject({ text: 'No link', bold: true });
  });
});

describe('merged cells', () => {
  it('folds a merged header span into one column and keeps vertical merges in the top row', () => {
    // AC spans A:B, NC spans C:D. A data row writes into both halves of AC.
    const bytes = workbook(
      [
        {
          name: 'Sheet1',
          xml:
            `<sheetData>` +
            `<row r="1"><c r="A1" t="inlineStr"><is><t>AC</t></is></c><c r="C1" t="inlineStr"><is><t>NC</t></is></c></row>` +
            `<row r="2"><c r="A2" t="inlineStr"><is><t>Contention</t></is></c><c r="B2" t="inlineStr"><is><t>one</t></is></c>` +
            `<c r="C2" t="inlineStr"><is><t>Spans two rows</t></is></c></row>` +
            `<row r="3"><c r="A3" t="inlineStr"><is><t>Next</t></is></c></row>` +
            `</sheetData><mergeCells count="3"><mergeCell ref="A1:B1"/><mergeCell ref="C1:D1"/><mergeCell ref="C2:D3"/></mergeCells>`,
        },
      ],
      {},
    );
    const s = xlsxToFlow(bytes).sheets[0]!;
    expect(s.kind).toBe('aff');
    expect(s.columns.map((c) => c.id)).toEqual(['AC', 'NC', '1AR', 'NR', '2AR']);
    expect(texts(s)).toEqual([
      ['Contention one', 'Spans two rows', '', '', ''],
      ['Next', '', '', '', ''],
    ]);
  });
});

describe('Flexcel-like workbook', () => {
  // Title rows above the header, a blank spacer column between speeches,
  // a merged title across the top, bold tags via styles, a neg sheet that
  // starts at the NC, a CX sheet and an empty sheet.
  const strings = [
    'Flexcel LD Flow — Round 3', // 0
    'AC', 'NC', '1AR', 'NR', '2AR', // 1-5
    'FW: Util', 'Kant > Util', 'Extend FW', 'Kant flows neg', 'Util outweighs', // 6-10
    '1NC', '2NR', // 11-12
    'DA: Econ', 'No link', 'Link turn dropped', // 13-15
    'CX of AC', 'CX of NC', 'Why util?', 'Is the DA linear?', // 16-19
    'Notes', // 20
  ];
  const s = (ref: string, i: number, style = 0) =>
    `<c r="${ref}" t="s"${style ? ` s="${style}"` : ''}><v>${i}</v></c>`;
  const affXml =
    `<sheetData>` +
    `<row r="1">${s('B1', 0)}</row>` +
    `<row r="2"/>` +
    `<row r="3">${s('B3', 1, 1)}${s('D3', 2, 1)}${s('F3', 3, 1)}${s('H3', 4, 1)}${s('J3', 5, 1)}</row>` +
    `<row r="4">${s('B4', 6, 1)}${s('D4', 7)}${s('F4', 8)}${s('H4', 9)}${s('J4', 10, 1)}</row>` +
    `<row r="6"><c r="B6"><v>3.5</v></c></row>` +
    `</sheetData><mergeCells count="1"><mergeCell ref="B1:J1"/></mergeCells>`;
  const negXml =
    `<sheetData>` +
    `<row r="1">${s('A1', 11, 1)}${s('C1', 3, 1)}${s('E1', 12, 1)}${s('G1', 5, 1)}</row>` +
    `<row r="2">${s('A2', 13, 1)}${s('C2', 14)}${s('E2', 15)}</row>` +
    `</sheetData>`;
  const cxXml =
    `<sheetData>` +
    `<row r="1">${s('A1', 16)}${s('B1', 17)}</row>` +
    `<row r="2">${s('A2', 18)}${s('B2', 19)}</row>` +
    `</sheetData>`;
  const bytes = workbook(
    [
      { name: 'Aff 1', xml: affXml },
      { name: 'Sheet2', xml: negXml },
      { name: 'Cross-ex', xml: cxXml },
      { name: 'Blank', xml: '<sheetData/>' },
    ],
    { sharedStrings: strings, styles: BOLD_STYLES },
  );
  const flow = xlsxToFlow(bytes);

  it('imports every worksheet with the right kind', () => {
    expect(flow.sheets.map((x) => [x.name, x.kind])).toEqual([
      ['Aff 1', 'aff'],
      ['Sheet2', 'neg'],
      ['Cross-ex', 'cx'],
      ['Blank', 'aff'],
    ]);
    expect(flow.activeSheetId).toBe(flow.sheets[0]!.id);
  });

  it('skips title rows and spacer columns', () => {
    const aff = flow.sheets[0]!;
    expect(aff.columns.map((c) => c.id)).toEqual(['AC', 'NC', '1AR', 'NR', '2AR']);
    expect(texts(aff)).toEqual([
      ['FW: Util', 'Kant > Util', 'Extend FW', 'Kant flows neg', 'Util outweighs'],
      ['', '', '', '', ''],
      ['3.5', '', '', '', ''],
    ]);
    expect(aff.rows[0]![0]!.bold).toBe(true);
    expect(aff.rows[0]![1]!.bold).toBeFalsy();
    expect(aff.rows[0]![4]!.bold).toBe(true);
  });

  it('lines a neg sheet up under the LD speeches', () => {
    const neg = flow.sheets[1]!;
    expect(neg.columns.map((c) => c.id)).toEqual(['AC', 'NC', '1AR', 'NR', '2AR']);
    expect(texts(neg)).toEqual([['', 'DA: Econ', 'No link', 'Link turn dropped', '']]);
    expect(neg.rows[0]![1]!.bold).toBe(true);
  });

  it('reads the CX sheet onto CX columns', () => {
    const cx = flow.sheets[2]!;
    expect(cx.columns.map((c) => c.id)).toEqual(['CX of AC', 'CX of NC']);
    expect(texts(cx)).toEqual([['Why util?', 'Is the DA linear?']]);
  });

  it('keeps unknown headers as their own columns', () => {
    const odd = workbook([
      {
        name: 'Framework',
        xml:
          `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>AC</t></is></c><c r="B1" t="inlineStr"><is><t>NC</t></is></c>` +
          `<c r="C1" t="inlineStr"><is><t>Notes</t></is></c></row>` +
          `<row r="2"><c r="C2" t="inlineStr"><is><t>judge likes util</t></is></c></row></sheetData>`,
      },
    ]);
    const sh = xlsxToFlow(odd).sheets[0]!;
    expect(sh.columns.map((c) => c.id)).toEqual(['AC', 'NC', 'Notes']);
    expect(texts(sh)).toEqual([['', '', 'judge likes util']]);
  });
});

describe('bad input', () => {
  it('rejects files that are not workbooks', () => {
    expect(() => xlsxToFlow(strToU8('hello'))).toThrow(XlsxError);
    expect(() => xlsxToFlow(zipSync({ 'a.txt': strToU8('x') }))).toThrow(XlsxError);
  });
});
