/**
 * Render an XLSX "error workbook" from a parsed workbook + its validation report.
 *
 * For each sheet present in the original workbook, the error workbook outputs the
 * original data rows in their original column order, with two appended columns:
 *   - Errors   (newline-joined per row; blank if none)
 *   - Warnings (newline-joined per row; blank if none)
 *
 * A hidden `_Row` column is prepended so the report rows can be traced back to
 * Excel row numbers. A leading `Issues` sheet lists the workbook-level issues.
 *
 * Stack: `xlsx` + `fflate` (same as the template generator; no jszip/exceljs).
 */

import * as XLSX from 'xlsx';
import { unzipSync, zipSync, strFromU8, strToU8, type Zippable } from 'fflate';

import type { ParsedWorkbook } from './parse-allotment';
import type { ImportReport, SheetReport, RowReport } from './validate-allotment';

export interface ErrorWorkbookOptions {
  /** Title shown in the Issues sheet header. */
  title?: string;
}

const DEFAULT_TITLE = 'Allotment Import — Validation Report';

/* ----------------------------------------------------------- column plumbing */

/** Build a SheetJS column-width descriptor from a character width. */
function colWidth(w: number): { wch: number } {
  return { wch: w };
}

/* ------------------------------------------------------------- build sheet rows */

/** Original row data for a sheet, with columns in their original display order. */
interface OriginalRow {
  row: number; // Excel row number (1-based)
  cells: { header: string; value: string }[]; // in original column order
}

/**
 * Build a worksheet for one source sheet + its row reports. Original rows come
 * from `reconstructedOriginalRows` (faithful to the uploaded file). Rows that
 * have a validation report show their errors/warnings in the two appended
 * columns; the `_Row` column (hidden) carries the Excel row number for tracing.
 */
function renderSheetWorksheet(
  originalRows: OriginalRow[],
  _rowReports: RowReport[],
  rowReportByRow: Map<number, RowReport>,
): XLSX.WorkSheet {
  // Columns: _Row, then original columns, then Errors, Warnings
  const headerRow = [
    '_Row',
    ...(originalRows[0]?.cells.map((c) => c.header) ?? []),
    'Errors',
    'Warnings',
  ];
  const ws = XLSX.utils.aoa_to_sheet([headerRow]);

  // Data rows (rows 2..N)
  const data: (string | number)[][] = [];
  for (const orig of originalRows) {
    const rr = rowReportByRow.get(orig.row);
    const errors = rr ? rr.errors.join('\n') : '';
    const warnings = rr ? rr.warnings.join('\n') : '';
    const row: (string | number)[] = [
      orig.row,
      ...orig.cells.map((c) => c.value),
      errors,
      warnings,
    ];
    data.push(row);
  }
  XLSX.utils.sheet_add_aoa(ws, data, { origin: XLSX.utils.encode_cell({ r: 1, c: 0 }) });

  // Column widths
  const origColCount = originalRows[0]?.cells.length ?? 0;
  ws['!cols'] = [
    colWidth(7), // _Row
    ...Array.from({ length: origColCount }, () => colWidth(16)),
    colWidth(48), // Errors
    colWidth(48), // Warnings
  ];

  // Freeze header + add autofilter over the visible columns
  const origColCountVis = originalRows[0]?.cells.length ?? 0;
  ws['!autofilter'] = {
    ref: XLSX.utils.encode_range({
      s: { r: 0, c: 0 },
      e: { r: 0, c: origColCountVis + 3 },
    }),
  };

  return ws;
}

/* ------------------------------------------------------------- issues sheet */

function renderIssuesWorksheet(issues: Array<{ sheet: string; row: number; message: string }>, _title: string): XLSX.WorkSheet {
  const rows: (string | number)[][] = [
    ['#', 'Sheet', 'Row', 'Issue'],
    ...issues.map((i, idx) => [idx + 1, i.sheet, i.row, i.message]),
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [
    colWidth(5),
    colWidth(16),
    colWidth(10),
    colWidth(90),
  ];
  ws['!autofilter'] = {
    ref: XLSX.utils.encode_range({
      s: { r: 0, c: 0 },
      e: { r: 0, c: 3 },
    }),
  };
  return ws;
}

/* ------------------------------------------------------------- workbook assembly */

/**
 * Build an error workbook workbook object (in memory) that the caller can
 * either export via XLSX.write or further patch with frozen panes/dropdowns.
 */
export function buildErrorWorkbook(
  parsed: ParsedWorkbook,
  report: ImportReport,
  options: ErrorWorkbookOptions = {},
): XLSX.WorkBook {
  const title = options.title ?? DEFAULT_TITLE;
  const wb = XLSX.utils.book_new();

  // Issues sheet (first)
  const issuesWs = renderIssuesWorksheet(parsed.issues.concat(report.workbookIssues), title);
  XLSX.utils.book_append_sheet(wb, issuesWs, 'Issues');

  // Per-source-sheet reports. Contract names map to display names and a flag
  // saying whether the sheet is required by the workbook contract.
  const sheetNameMap: Array<{ contract: string; display: string; required: boolean }> = [
    { contract: 'BRANCHES', display: 'Branches', required: true },
    { contract: 'SECTIONS', display: 'Sections', required: true },
    { contract: 'FACULTY', display: 'Faculty', required: true },
    { contract: 'SUBJECTS', display: 'Subjects', required: true },
    { contract: 'ROOMS', display: 'Rooms', required: true },
    { contract: 'ALLOTMENT', display: 'Allotment', required: true },
    { contract: 'FIXEDCLASSES', display: 'FixedClasses', required: false },
    { contract: 'ELECTIVES', display: 'Electives', required: false },
    { contract: 'BREAKS', display: 'Breaks', required: true },
  ];

  // Row reports indexed by sheet + row
  const reportsBySheet = new Map<string, SheetReport>();
  for (const r of report.sheets) reportsBySheet.set(r.sheet, r);

  for (const { contract, display } of sheetNameMap) {
    const sheetReport = reportsBySheet.get(contract);
    const rowReports: RowReport[] = sheetReport ? sheetReport.rows : [];
    const rowReportByRow = new Map<number, RowReport>();
    for (const rr of rowReports) rowReportByRow.set(rr.row, rr);

    // Original rows reconstructed from the parsed workbook arrays so the error
    // workbook stays faithful to what the user uploaded.
    const originalRows = reconstructedOriginalRows(parsed, contract);

    const ws = renderSheetWorksheet(originalRows, rowReports, rowReportByRow);
    XLSX.utils.book_append_sheet(wb, ws, display);
  }

  return wb;
}

/**
 * Reconstruct the original data rows for a contract sheet from the parsed
 * workbook arrays. We preserve the original column headers and row numbers so
 * the error workbook is faithful to what the user uploaded.
 */
function reconstructedOriginalRows(parsed: ParsedWorkbook, contract: string): OriginalRow[] {
  const mapping: Record<string, OriginalRow[]> = {
    BRANCHES: parsed.branches.map((b) => ({
      row: b.row,
      cells: [
        { header: 'Branch Code', value: b.code },
        { header: 'Branch Name', value: b.name },
        { header: 'Years Offered', value: b.yearsOffered.join(';') },
      ],
    })),
    SECTIONS: parsed.sections.map((s) => ({
      row: s.row,
      cells: [
        { header: 'Branch', value: s.branch },
        { header: 'Year', value: s.year == null ? '' : String(s.year) },
        { header: 'Semester', value: s.semester == null ? '' : String(s.semester) },
        { header: 'Section', value: s.section },
        { header: 'Strength', value: s.strength == null ? '' : String(s.strength) },
        { header: 'Homeroom Room No', value: s.homeroomRoomNo },
        { header: 'Advisor Code', value: s.advisorCode },
        { header: 'Lab Batches', value: s.labBatches.map((b) => `${b.name}:${b.studentCount}`).join(';') },
        { header: 'Final Year', value: s.finalYear ? 'Y' : 'N' },
      ],
    })),
    FACULTY: parsed.faculty.map((f) => ({
      row: f.row,
      cells: [
        { header: 'Code', value: f.code },
        { header: 'Name', value: f.name },
        { header: 'Role', value: f.role },
        { header: 'Branches', value: f.branches.join(';') },
        { header: 'Years', value: f.years.join(';') },
        { header: 'Staff Kind', value: f.staffKind },
        { header: 'Min Load/Week', value: f.minLoadWeek == null ? '' : String(f.minLoadWeek) },
        { header: 'Max Load/Week', value: f.maxLoadWeek == null ? '' : String(f.maxLoadWeek) },
        { header: 'Max Periods/Day', value: f.maxPeriodsDay == null ? '' : String(f.maxPeriodsDay) },
        { header: 'Unavailable', value: f.unavailable.map((u) => `${u.day}:P${u.startPeriod}-${u.startPeriod + u.durationPeriods - 1}`).join(';') },
      ],
    })),
    SUBJECTS: parsed.subjects.map((s) => ({
      row: s.row,
      cells: [
        { header: 'Branch', value: s.branch },
        { header: 'Code', value: s.code },
        { header: 'Title', value: s.title },
        { header: 'Course Code', value: s.courseCode },
        { header: 'Type', value: s.type },
        { header: 'Weekly Hours', value: s.weeklyHours == null ? '' : String(s.weeklyHours) },
        { header: 'Duration Periods', value: s.durationPeriods == null ? '' : String(s.durationPeriods) },
        { header: 'Lab Mode', value: s.labMode },
        { header: 'Batches Per Section', value: s.batchesPerSection == null ? '' : String(s.batchesPerSection) },
        { header: 'Elective Group', value: s.electiveGroup },
      ],
    })),
    ROOMS: parsed.rooms.map((r) => ({
      row: r.row,
      cells: [
        { header: 'Room No', value: r.roomNo },
        { header: 'Name', value: r.name },
        { header: 'Type', value: r.type },
        { header: 'Capacity', value: r.capacity == null ? '' : String(r.capacity) },
        { header: 'Owning Branch', value: r.owningBranch },
      ],
    })),
    ALLOTMENT: parsed.allotment.map((a) => ({
      row: a.row,
      cells: [
        { header: 'Branch', value: a.branch },
        { header: 'Year', value: a.year == null ? '' : String(a.year) },
        { header: 'Section', value: a.section },
        { header: 'Subject Code', value: a.subjectCode },
        { header: 'Faculty Code', value: a.facultyCode },
        { header: 'Weekly Hours', value: a.weeklyHours == null ? '' : String(a.weeklyHours) },
        { header: 'Primary', value: a.primary ? 'Y' : 'N' },
        { header: 'Locked', value: a.locked ? 'Y' : 'N' },
      ],
    })),
    FIXEDCLASSES: parsed.fixedClasses.map((c) => ({
      row: c.row,
      cells: [
        { header: 'Branch', value: c.branch },
        { header: 'Year', value: c.year == null ? '' : String(c.year) },
        { header: 'Section', value: c.section },
        { header: 'Subject Code', value: c.subjectCode },
        { header: 'Faculty Code', value: c.facultyCode },
        { header: 'Room No', value: c.roomNo },
        { header: 'Day', value: c.day },
        { header: 'Period', value: c.period == null ? '' : String(c.period) },
        { header: 'Duration', value: c.duration == null ? '' : String(c.duration) },
        { header: 'Note', value: c.note },
      ],
    })),
    ELECTIVES: parsed.electives.map((e) => ({
      row: e.row,
      cells: [
        { header: 'Group', value: e.group },
        { header: 'Branch', value: e.branch },
        { header: 'Year', value: e.year == null ? '' : String(e.year) },
        { header: 'Semester', value: e.semester == null ? '' : String(e.semester) },
        { header: 'Positions', value: e.positions.join(';') },
        { header: 'Option Subject', value: e.optionSubject },
        { header: 'Faculty Code', value: e.facultyCode },
        { header: 'Room No', value: e.roomNo },
        { header: 'Capacity', value: e.capacity == null ? '' : String(e.capacity) },
        { header: 'Eligible Sections', value: e.eligibleSections.join(';') },
      ],
    })),
    BREAKS: parsed.breaks.map((b) => ({
      row: b.row,
      cells: [
        { header: 'Name', value: b.name },
        { header: 'Day', value: b.day },
        { header: 'After Period', value: b.afterPeriod == null ? '' : String(b.afterPeriod) },
        { header: 'Duration', value: b.duration == null ? '' : String(b.duration) },
      ],
    })),
  };

  return mapping[contract] ?? [];
}

/* ------------------------------------------------------------- encode to bytes */

/**
 * Encode the error workbook to an ArrayBuffer (browser) or Buffer (Node),
 * with a frozen header row injected the same way the template generator does.
 */
export function encodeErrorWorkbook(
  parsed: ParsedWorkbook,
  report: ImportReport,
  options: ErrorWorkbookOptions = {},
): ArrayBuffer {
  const wb = buildErrorWorkbook(parsed, report, options);
  const raw = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  const files = unzipSync(new Uint8Array(raw));

  // Map sheet name → worksheet xml path using workbook.xml + rels (same approach
  // as the template generator, so the lookup is robust to SheetJS internals).
  const workbookXml = strFromU8(files['xl/workbook.xml']);
  const relsXml = strFromU8(files['xl/_rels/workbook.xml.rels']);
  const relTargetById = new Map(
    [...relsXml.matchAll(/<Relationship [^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map((m) => [
      m[1],
      m[2].replace(/^\/?xl\//, ''),
    ]),
  );
  const sheetFileByName = new Map(
    [...workbookXml.matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)].map((m) => [
      m[1],
      `xl/${relTargetById.get(m[2]) ?? ''}`,
    ]),
  );

  // Freeze the header row on each sheet
  for (const name of Object.keys(wb.Sheets)) {
    const path = sheetFileByName.get(name);
    if (path == null || files[path] == null) continue;
    let s = strFromU8(files[path]);
    s = s.replace(
      /<sheetView([^>]*?)\/>/,
      '<sheetView$1><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
        '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>',
    );
    files[path] = strToU8(s);
  }

  const zipped = zipSync(files as Zippable);
  return zipped as unknown as ArrayBuffer;
}
