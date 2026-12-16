// src/lib/export/xlsx.ts
// ============================================================
// Minimal Excel writer: sheets of records that link to each other, plus
// free-form sheets (Home, Find). An .xlsx is a ZIP of XML, so this sits on
// createZip and needs no dependency.
//
// Links between records are formulas that look the row up by its reference,
// never fixed addresses: the team sorts these sheets, and a fixed link would
// then open the wrong plate. Every formula also carries its worked-out value,
// so the file reads correctly in Protected View and in previews.
// ============================================================

import { createZip } from './zip';

// ── Cells ─────────────────────────────────────────────────────

export type Value = string | number | boolean | null | undefined;

/** Order matters: the index is the cell style id in styles.xml. */
const STYLES = [
  'default', 'header', 'calcHeader', 'text', 'int', 'num', 'money', 'date', 'datetime', 'link',
  'calcInt', 'calcMoney', 'title', 'muted', 'section', 'input', 'bigLink', 'body', 'calcNum',
] as const;
export type Style = (typeof STYLES)[number];
const styleId = (s: Style) => STYLES.indexOf(s);

export type Cell = { v?: Value; f?: string; s?: Style };

// Characters XML 1.0 forbids: one of them anywhere and Excel refuses the file.
// eslint-disable-next-line no-control-regex
const ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
const MAX_TEXT = 32_767;   // Excel's limit for one cell

export function xml(s: string): string {
  return s.replace(ILLEGAL, '').replace(/\r\n?/g, '\n')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 1 → A, 27 → AA */
export function colName(n: number): string {
  let out = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}

function cellXml(ref: string, c: Cell): string {
  const s = c.s ? ` s="${styleId(c.s)}"` : '';
  const v = typeof c.v === 'boolean' ? (c.v ? 'Yes' : 'No') : c.v;
  const blank = v === null || v === undefined || v === '' || (typeof v === 'number' && !Number.isFinite(v));
  if (c.f) {
    const f = `<f>${xml(c.f)}</f>`;
    return typeof v === 'number' && !blank
      ? `<c r="${ref}"${s}>${f}<v>${v}</v></c>`
      : `<c r="${ref}"${s} t="str">${f}<v>${blank ? '' : xml(String(v))}</v></c>`;
  }
  if (blank) return s ? `<c r="${ref}"${s}/>` : '';
  if (typeof v === 'number') return `<c r="${ref}"${s}><v>${v}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xml(String(v).trim().slice(0, MAX_TEXT))}</t></is></c>`;
}

// ── Dates: real Excel dates, so they sort and filter ──────────

/** 'YYYY-MM-DD' → Excel day number. No time zone: it is a plain date. */
export function excelDate(iso: string | null | undefined): number | null {
  const t = iso ? Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) : NaN;
  return Number.isNaN(t) ? null : t / 86_400_000 + 25_569;
}

/** Timestamp → Excel date and time on the plant's clock (IST), to the minute. */
export function excelTimestamp(iso: string | null | undefined): number | null {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? null : Math.floor((t + 5.5 * 3_600_000) / 60_000) / 1440 + 25_569;
}

// ── Record sheets ─────────────────────────────────────────────

export const HEAD_ROW  = 3;
export const FIRST_ROW = 4;

type Kind = 'text' | 'int' | 'num' | 'money' | 'date' | 'datetime';

/** Lets a formula name columns instead of addresses. */
export type Refs = {
  /** This row's cell under `header`. */
  cell: (header: string) => string;
  /** The whole column under `header` on a sheet, blank rows included. */
  col:  (sheet: string, header: string) => string;
};

export type Column<T> = {
  header:   string;
  width?:   number;
  kind?:    Kind;
  hidden?:  boolean;
  /** What the cell holds; for a formula, the value it works out to. */
  value?:   (row: T) => Value;
  formula?: (r: Refs) => string;
  /** Dropdown: the name of a list. `strict` refuses anything else. */
  list?:    string;
  strict?:  boolean;
  /** An "Open" cell: the row on another sheet whose `column` equals this row's `by`. */
  link?:    { by: string; to: { sheet: string; column: string }[]; count?: boolean; pm?: boolean };
};

export type RecordSheet<T = any> = {
  name:    string;
  note?:   string;
  columns: Column<T>[];
  rows:    T[];
  /** Ready-formatted empty rows under the records. */
  blank:   number;
};

/** A hand-laid sheet. Cells are keyed by address; `links` are fixed jumps. */
export type FreeSheet = {
  name:    string;
  free:    true;
  cells:   Record<string, Cell>;
  widths:  number[];
  links?:  Record<string, string>;
  merge?:  string[];
  hiddenColumns?: number[];
  hidden?: boolean;
  active?: string;
  heights?: Record<number, number>;
};

export type AnySheet = RecordSheet | FreeSheet;

const quoted  = (sheet: string) => `'${sheet.replace(/'/g, "''")}'`;
const isFree  = (s: AnySheet): s is FreeSheet => 'free' in s;
export const lastRow = (s: RecordSheet) => FIRST_ROW + s.rows.length + s.blank - 1;

export function columnIndex(s: RecordSheet, header: string): number {
  const i = s.columns.findIndex((c) => c.header === header);
  if (i < 0) throw new Error(`No column "${header}" on sheet "${s.name}"`);
  return i + 1;
}

/** 'Plates'!$D$4:$D$4110 */
export function columnRange(s: RecordSheet, header: string): string {
  const c = colName(columnIndex(s, header));
  return `${quoted(s.name)}!$${c}$${FIRST_ROW}:$${c}$${lastRow(s)}`;
}

/** Text as Excel's MATCH compares it: whole value, any case. */
const matchKey = (v: Value) => (v === null || v === undefined ? '' : String(v).trim().toLowerCase());

const NO_CODES = ['n/a', 'na', 'nil', 'none', '-', '--', '---'];
/** What the team types when there is no PM code; these join nothing. */
export const isNoCode = (v: Value) => NO_CODES.includes(matchKey(v));

// ── XML parts ─────────────────────────────────────────────────

const HEADER_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL  = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

// Lakh / crore grouping, as on screen.
const IN_INT   = '[>=10000000]##\\,##\\,##\\,##0;[>=100000]##\\,##\\,##0;##,##0';
const IN_MONEY = '[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;##,##0.00';

function stylesXml(): string {
  const fonts = [
    '<font><sz val="11"/><color rgb="FF0C2A20"/><name val="Calibri"/><family val="2"/></font>',
    '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>',
    '<font><u/><sz val="11"/><color rgb="FF10553F"/><name val="Calibri"/><family val="2"/></font>',
    '<font><b/><sz val="18"/><color rgb="FF10553F"/><name val="Calibri"/><family val="2"/></font>',
    '<font><sz val="11"/><color rgb="FF5A6B62"/><name val="Calibri"/><family val="2"/></font>',
    '<font><b/><sz val="12"/><color rgb="FF10553F"/><name val="Calibri"/><family val="2"/></font>',
    '<font><b/><u/><sz val="12"/><color rgb="FF10553F"/><name val="Calibri"/><family val="2"/></font>',
    '<font><b/><sz val="14"/><color rgb="FF0C2A20"/><name val="Calibri"/><family val="2"/></font>',
  ];
  const fill = (rgb: string) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
  const fills = [
    '<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>',
    fill('10553F'), fill('5A6B62'), fill('F5F9F7'), fill('FFFBEB'), fill('EAF3EE'),
  ];
  const side = (n: string, style: string, rgb: string) => `<${n} style="${style}"><color rgb="FF${rgb}"/></${n}>`;
  const borders = [
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    `<border><left/><right/><top/>${side('bottom', 'thin', 'E4EAE6')}<diagonal/></border>`,
    `<border>${['left', 'right', 'top', 'bottom'].map((n) => side(n, 'medium', '10553F')).join('')}<diagonal/></border>`,
  ];
  const numFmts = [[164, IN_INT], [165, IN_MONEY], [166, 'dd-mm-yyyy'], [167, 'dd-mm-yyyy hh:mm']] as const;

  const xf = (num: number, font: number, fillId: number, border: number, align = '') =>
    `<xf numFmtId="${num}" fontId="${font}" fillId="${fillId}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"`
    + (align ? ` applyAlignment="1"><alignment ${align}/></xf>` : '/>');
  const top = 'vertical="top"';
  const byStyle: Record<Style, string> = {
    default:    xf(0, 0, 0, 0),
    header:     xf(0, 1, 2, 0, 'vertical="center" wrapText="1"'),
    calcHeader: xf(0, 1, 3, 0, 'vertical="center" wrapText="1"'),
    text:       xf(49, 0, 0, 1, top),
    int:        xf(164, 0, 0, 1, top),
    num:        xf(0, 0, 0, 1, top),
    money:      xf(165, 0, 0, 1, top),
    date:       xf(166, 0, 0, 1, `${top} horizontal="left"`),
    datetime:   xf(167, 0, 0, 1, `${top} horizontal="left"`),
    link:       xf(0, 2, 0, 1, top),
    calcInt:    xf(164, 0, 4, 1, top),
    calcMoney:  xf(165, 0, 4, 1, top),
    title:      xf(0, 3, 0, 0, 'vertical="center"'),
    muted:      xf(0, 4, 0, 0, 'vertical="center"'),
    section:    xf(0, 5, 6, 0, 'vertical="center"'),
    input:      xf(49, 7, 5, 2, 'vertical="center"'),
    bigLink:    xf(0, 6, 0, 0, 'vertical="center"'),
    body:       xf(0, 0, 0, 0, 'vertical="center"'),
    calcNum:    xf(0, 0, 4, 1, top),
  };

  return `${HEADER_XML}<styleSheet xmlns="${MAIN}">`
    + `<numFmts count="${numFmts.length}">${numFmts.map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${xml(code)}"/>`).join('')}</numFmts>`
    + `<fonts count="${fonts.length}">${fonts.join('')}</fonts>`
    + `<fills count="${fills.length}">${fills.join('')}</fills>`
    + `<borders count="${borders.length}">${borders.join('')}</borders>`
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + `<cellXfs count="${STYLES.length}">${STYLES.map((s) => byStyle[s]).join('')}</cellXfs>`
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
    // The one conditional format: a row somebody marked in the Changed column.
    + '<dxfs count="1"><dxf><fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/><bgColor rgb="FFFEF3C7"/></patternFill></fill></dxf></dxfs>'
    + '</styleSheet>';
}

const KIND_WIDTH: Record<Kind, number> = { text: 16, int: 12, num: 11, money: 14, date: 12, datetime: 17 };

function recordSheetXml(s: RecordSheet, sheets: Map<string, RecordSheet>, counts: (sheet: string, column: string) => Map<string, number>): string {
  const cols = s.columns;
  const last = lastRow(s);
  const end  = colName(cols.length);
  const find = (name: string) => {
    const hit = sheets.get(name);
    if (!hit) throw new Error(`No sheet "${name}"`);
    return hit;
  };
  const letter = new Map(cols.map((c, i) => [c.header, colName(i + 1)]));
  const at = (header: string, row: number) => {
    const l = letter.get(header);
    if (!l) throw new Error(`No column "${header}" on sheet "${s.name}"`);
    return `$${l}${row}`;
  };
  const col = (sheet: string, header: string) => columnRange(find(sheet), header);

  // Worked out once per column; only the row number changes.
  const formulaOf = cols.map((c): ((row: number) => string) | null => {
    if (c.formula) return (row) => c.formula!({ cell: (h) => at(h, row), col });
    if (!c.link) return null;
    const { by, to, count, pm } = c.link;
    return (row) => {
      const key = at(by, row);
      const open = to.reduceRight((otherwise, t) => {
        const range = col(t.sheet, t.column);
        const n     = `SUMPRODUCT(--(${range}=${key}))`;
        const label = count ? `IF(${n}>1,${n}&" found →","Open →")` : '"Open →"';
        return `IFERROR(HYPERLINK("#${quoted(t.sheet)}!B"&(MATCH(${key},${range},0)+${FIRST_ROW - 1}),${label}),${otherwise})`;
      }, '"–"');
      return `IF(${pm ? `OR(${key}="",ISNUMBER(MATCH(${key},NoCode,0)))` : `${key}=""`},"",${open})`;
    };
  });

  const byColumn = new Map(cols.map((c) => [c.header, c]));
  const valueOf = (c: Column<any>, row: any): Value => {
    if (!c.link) return c.value?.(row);
    const key = matchKey(byColumn.get(c.link.by)?.value?.(row));
    if (!key || (c.link.pm && isNoCode(key))) return '';
    for (const t of c.link.to) {
      const n = counts(t.sheet, t.column).get(key) ?? 0;
      if (n) return c.link.count && n > 1 ? `${n} found →` : 'Open →';
    }
    return '–';
  };
  const styleOf = (c: Column<any>): Style => {
    if (c.link) return 'link';
    const kind = c.kind ?? 'text';
    if (!c.formula) return kind;
    return kind === 'money' ? 'calcMoney' : kind === 'int' ? 'calcInt' : 'calcNum';
  };
  const styles  = cols.map(styleOf);
  const letters = cols.map((_, i) => colName(i + 1));

  const out: string[] = [];
  const firstFree = FIRST_ROW + s.rows.length;
  out.push(`<row r="1" ht="26" customHeight="1">${[
    cellXml('A1', { v: '← Home', s: 'bigLink' }),
    cellXml('B1', { f: `HYPERLINK("#${quoted(s.name)}!B"&(${FIRST_ROW}+COUNTA($B$${FIRST_ROW}:$B$${last})),"+ Add a row")`, v: '+ Add a row', s: 'bigLink' }),
    cellXml('C1', { v: s.name, s: 'title' }),
  ].join('')}</row>`);
  out.push(`<row r="2">${cellXml('A2', { v: 'Find a job', s: 'bigLink' })}${cellXml('C2', { v: s.note ?? '', s: 'muted' })}</row>`);
  out.push(`<row r="${HEAD_ROW}" ht="32" customHeight="1">${cols.map((c, i) =>
    cellXml(`${letters[i]}${HEAD_ROW}`, { v: c.header, s: c.formula || c.link ? 'calcHeader' : 'header' })).join('')}</row>`);

  for (let r = FIRST_ROW; r <= last; r++) {
    const row = r < firstFree ? s.rows[r - FIRST_ROW] : null;
    let cells = '';
    for (let i = 0; i < cols.length; i++) {
      const f = formulaOf[i]?.(r);
      const v = row ? valueOf(cols[i], row) : '';
      // Empty cells are left out: the column's own style covers them.
      if (!f && (v === null || v === undefined || v === '')) continue;
      cells += cellXml(`${letters[i]}${r}`, { v, f, s: styles[i] });
    }
    out.push(`<row r="${r}">${cells}</row>`);
  }

  const lists = cols.map((c, i) => c.list
    ? `<dataValidation type="list" allowBlank="1" showInputMessage="1"${c.strict ? ' showErrorMessage="1" errorTitle="Not in the list" error="Pick one of the choices in the list."' : ''}`
      + ` sqref="${letters[i]}${FIRST_ROW}:${letters[i]}${last}"><formula1>${xml(c.list)}</formula1></dataValidation>`
    : '').filter(Boolean);
  const area = `A${HEAD_ROW}:${end}${last}`;

  // Excel insists on this order of elements.
  return `${HEADER_XML}<worksheet xmlns="${MAIN}" xmlns:r="${REL}">`
    + '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'
    + `<dimension ref="A1:${end}${last}"/>`
    + `<sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane xSplit="2" ySplit="${HEAD_ROW}" topLeftCell="C${FIRST_ROW}" activePane="bottomRight" state="frozen"/>`
    + `<selection pane="topRight" activeCell="C1" sqref="C1"/><selection pane="bottomLeft" activeCell="A${FIRST_ROW}" sqref="A${FIRST_ROW}"/>`
    + `<selection pane="bottomRight" activeCell="C${FIRST_ROW}" sqref="C${FIRST_ROW}"/></sheetView></sheetViews>`
    + '<sheetFormatPr defaultRowHeight="15"/>'
    + `<cols>${cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width ?? (c.link ? 11 : KIND_WIDTH[c.kind ?? 'text'])}" style="${styleId(styles[i])}"${c.hidden ? ' hidden="1"' : ''} customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${out.join('')}</sheetData>`
    + `<autoFilter ref="${area}"/>`
    + `<conditionalFormatting sqref="A${FIRST_ROW}:${end}${last}"><cfRule type="expression" dxfId="0" priority="1"><formula>OR($A${FIRST_ROW}="New",$A${FIRST_ROW}="Edited")</formula></cfRule></conditionalFormatting>`
    + (lists.length ? `<dataValidations count="${lists.length}">${lists.join('')}</dataValidations>` : '')
    + '<hyperlinks><hyperlink ref="A1" location="\'Home\'!A1" display="← Home"/><hyperlink ref="A2" location="\'Find\'!B3" display="Find a job"/></hyperlinks>'
    + '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'
    + '<pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/>'
    + `<ignoredErrors><ignoredError sqref="${area}" numberStoredAsText="1"/></ignoredErrors>`
    + '</worksheet>';
}

function freeSheetXml(s: FreeSheet, selected: boolean): string {
  const byRow = new Map<number, [number, string, Cell][]>();
  for (const [ref, cell] of Object.entries(s.cells)) {
    const [, letters, digits] = ref.match(/^([A-Z]+)(\d+)$/)!;
    const n = Array.from(letters).reduce((sum, ch) => sum * 26 + ch.charCodeAt(0) - 64, 0);
    byRow.set(Number(digits), [...(byRow.get(Number(digits)) ?? []), [n, ref, cell]]);
  }
  const rows = Array.from(byRow.entries()).sort((a, b) => a[0] - b[0]).map(([r, cells]) => {
    const h = s.heights?.[r];
    return `<row r="${r}"${h ? ` ht="${h}" customHeight="1"` : ''}>${cells.sort((a, b) => a[0] - b[0]).map(([, ref, c]) => cellXml(ref, c)).join('')}</row>`;
  });
  const links  = Object.entries(s.links ?? {});
  const active = s.active ?? 'A1';
  return `${HEADER_XML}<worksheet xmlns="${MAIN}" xmlns:r="${REL}">`
    + '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'
    + `<sheetViews><sheetView showGridLines="0"${selected ? ' tabSelected="1"' : ''} workbookViewId="0"><selection activeCell="${active}" sqref="${active}"/></sheetView></sheetViews>`
    + '<sheetFormatPr defaultRowHeight="15"/>'
    + `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}"${s.hiddenColumns?.includes(i + 1) ? ' hidden="1"' : ''} customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${rows.join('')}</sheetData>`
    + (s.merge ? `<mergeCells count="${s.merge.length}">${s.merge.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '')
    + (links.length ? `<hyperlinks>${links.map(([ref, to]) => `<hyperlink ref="${ref}" location="${xml(to)}"/>`).join('')}</hyperlinks>` : '')
    + '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'
    + '<pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/>'
    + '</worksheet>';
}

/** Build the workbook. `lists`: dropdown name → its choices, kept on a hidden sheet. */
export function createWorkbook(sheets: AnySheet[], lists: Record<string, readonly string[]>, at: Date = new Date()): Buffer {
  const records = new Map(sheets.filter((s): s is RecordSheet => !isFree(s)).map((s) => [s.name, s]));

  // How often each key appears in a linked column, for the links' worked-out labels.
  const cache = new Map<string, Map<string, number>>();
  const counts = (sheet: string, header: string) => {
    const id = `${sheet}|${header}`;
    const known = cache.get(id);
    if (known) return known;
    const s = records.get(sheet)!;
    const value = s.columns[columnIndex(s, header) - 1].value;
    const out = new Map<string, number>();
    for (const row of s.rows) {
      const k = matchKey(value?.(row));
      if (k) out.set(k, (out.get(k) ?? 0) + 1);
    }
    cache.set(id, out);
    return out;
  };

  const named: [string, readonly string[]][] = [...Object.entries(lists), ['NoCode', NO_CODES]];
  const listSheet: FreeSheet = { name: 'Lists', free: true, hidden: true, cells: {}, widths: named.map(() => 24) };
  const names = named.map(([name, items], i) => {
    const c = colName(i + 1);
    listSheet.cells[`${c}1`] = { v: name, s: 'header' };
    items.forEach((v, j) => { listSheet.cells[`${c}${j + 2}`] = { v, s: 'text' }; });
    return `<definedName name="${name}">Lists!$${c}$2:$${c}$${Math.max(items.length, 1) + 1}</definedName>`;
  });

  const all: AnySheet[] = [...sheets, listSheet];
  const perSheet = all.map((s, i) => isFree(s) ? ''
    : `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${xml(quoted(s.name))}!$A$${HEAD_ROW}:$${colName(s.columns.length)}$${lastRow(s)}</definedName>`
      + `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${xml(quoted(s.name))}!$${HEAD_ROW}:$${HEAD_ROW}</definedName>`);

  const workbook = `${HEADER_XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}">`
    + '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="16000" tabRatio="850" activeTab="0"/></bookViews>'
    + `<sheets>${all.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}"${isFree(s) && s.hidden ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`).join('')}</sheets>`
    + `<definedNames>${perSheet.join('')}${names.join('')}</definedNames>`
    + '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>';

  const rels = `${HEADER_XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + all.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
    + `<Relationship Id="rId${all.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`;

  const types = `${HEADER_XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + all.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + '</Types>';

  return createZip([
    { name: '[Content_Types].xml', content: types },
    { name: '_rels/.rels', content: `${HEADER_XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', content: workbook },
    { name: 'xl/_rels/workbook.xml.rels', content: rels },
    { name: 'xl/styles.xml', content: stylesXml() },
    ...all.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      content: isFree(s) ? freeSheetXml(s, i === 0) : recordSheetXml(s, records, counts),
    })),
  ], at);
}
