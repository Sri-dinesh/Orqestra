/**
 * Generates the fill-ready allotment workbook template.
 *
 *   npm run template:generate
 *
 * Output: public/templates/orqestra-allotment-template.xlsx
 *
 * Design rules:
 * - No instruction prose. Every sheet is a plain table the user fills in.
 * - Format-shaped columns carry their example in the header, e.g.
 *   "Lab Batches (A1:30;A2:30)".
 * - No sample data rows: whatever is in the file is what gets imported.
 * - Enum columns carry real Excel dropdowns backed by the hidden Lookups sheet.
 * - Header row is frozen and filterable.
 *
 * Column headers are the import contract. Renaming one means bumping
 * TEMPLATE_VERSION and updating the typed parser.
 */
import * as XLSX from 'xlsx';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const TEMPLATE_VERSION = '1.0.0';
const OUTPUT = 'public/templates/orqestra-allotment-template.xlsx';

const widths = (...w) => w.map((wch) => ({ wch }));

/* ------------------------------------------------------------------ sheets */

const sheets = [];

// Config: solver-level settings, pre-answered so the user can ignore the tab.
sheets.push({
  name: 'Config',
  cols: widths(30, 44),
  rows: [
    ['Key', 'Value'],
    ['TEMPLATE_VERSION', TEMPLATE_VERSION],
    ['TERM', '2026-27 ODD'],
    ['WORKING_DAYS', 'MONDAY;TUESDAY;WEDNESDAY;THURSDAY;FRIDAY'],
    ['PERIODS_PER_DAY', 7],
    ['FIRST_TEACHING_PERIOD', 1],
    ['FACULTY_CADENCE_REQUIRED', 'Y'],
    ['BREAK_COUNTS_AS_GAP', 'Y'],
    ['LAB_MAX_DURATION_PER_DAY', 3],
    ['ELECTIVE_POSITIONS', '1;3;5'],
    ['FINAL_YEAR_FREE_CLASSES', 'Y'],
    ['GENERATION_SCOPE', 'INSTITUTION'],
    ['ROOM_BINDING_MODE', 'AUTO'],
  ],
  dv: [
    { range: 'B7', source: 'Lookups!$F$2:$F$3' }, // cadence
    { range: 'B8', source: 'Lookups!$F$2:$F$3' }, // break counts as gap
    { range: 'B11', source: 'Lookups!$F$2:$F$3' }, // final-year free classes
    { range: 'B12', source: 'Lookups!$I$2:$I$3' }, // generation scope
    { range: 'B13', source: 'Lookups!$J$2:$J$3' }, // room binding mode
  ],
});

sheets.push({
  name: 'Branches',
  cols: widths(16, 40, 22),
  rows: [['Branch Code', 'Branch Name', 'Years Offered (1;2;3;4)']],
  dv: [],
});

sheets.push({
  name: 'Sections',
  cols: widths(12, 10, 12, 16, 12, 14, 16, 26, 14),
  rows: [
    [
      'Branch',
      'Year',
      'Semester',
      'Section',
      'Strength',
      'Homeroom Room No',
      'Advisor Code',
      'Lab Batches (A1:30;A2:30)',
      'Final Year (Y/N)',
    ],
  ],
  dv: [
    { range: 'A2:A1000', source: 'Branches!$A$2:$A$200' },
    { range: 'I2:I1000', source: 'Lookups!$F$2:$F$3' },
  ],
});

sheets.push({
  name: 'Faculty',
  cols: widths(12, 30, 24, 20, 16, 18, 14, 14, 16, 30),
  rows: [
    [
      'Code',
      'Name',
      'Role',
      'Branches (CSE;ECE)',
      'Years (2;3)',
      'Staff Kind',
      'Min Load/Week',
      'Max Load/Week',
      'Max Periods/Day',
      'Unavailable (MON:P1-P2;TUE:P5)',
    ],
  ],
  dv: [
    { range: 'C2:C1000', source: 'Lookups!$A$2:$A$6' },
    { range: 'F2:F1000', source: 'Lookups!$B$2:$B$4' },
  ],
});

sheets.push({
  name: 'Subjects',
  cols: widths(12, 12, 36, 16, 16, 14, 20, 16, 22, 16),
  rows: [
    [
      'Branch',
      'Code',
      'Title',
      'Course Code',
      'Type',
      'Weekly Hours',
      'Duration Periods (1/2/3)',
      'Lab Mode',
      'Batches Per Section',
      'Elective Group',
    ],
  ],
  dv: [
    { range: 'A2:A1000', source: 'Branches!$A$2:$A$200' },
    { range: 'E2:E1000', source: 'Lookups!$C$2:$C$4' },
    { range: 'H2:H1000', source: 'Lookups!$D$2:$D$3' },
  ],
});

sheets.push({
  name: 'Rooms',
  cols: widths(16, 32, 16, 12, 18),
  rows: [['Room No', 'Name', 'Type', 'Capacity', 'Owning Branch']],
  dv: [
    { range: 'C2:C1000', source: 'Lookups!$E$2:$E$4' },
    { range: 'E2:E1000', source: 'Branches!$A$2:$A$200' },
  ],
});

sheets.push({
  name: 'Allotment',
  cols: widths(12, 10, 16, 16, 16, 14, 12, 14),
  rows: [
    [
      'Branch',
      'Year',
      'Section',
      'Subject Code',
      'Faculty Code',
      'Weekly Hours',
      'Primary (Y/N)',
      'Locked (Y/N)',
    ],
  ],
  dv: [
    { range: 'A2:A5000', source: 'Branches!$A$2:$A$200' },
    { range: 'G2:H5000', source: 'Lookups!$F$2:$F$3' },
  ],
});

sheets.push({
  name: 'FixedClasses',
  cols: widths(12, 10, 16, 16, 16, 16, 14, 10, 12, 28),
  rows: [
    [
      'Branch',
      'Year',
      'Section',
      'Subject Code',
      'Faculty Code',
      'Room No',
      'Day',
      'Period',
      'Duration',
      'Note',
    ],
  ],
  dv: [
    { range: 'A2:A1000', source: 'Branches!$A$2:$A$200' },
    { range: 'G2:G1000', source: 'Lookups!$G$2:$G$7' },
  ],
});

sheets.push({
  name: 'Electives',
  cols: widths(10, 12, 10, 12, 16, 18, 16, 16, 12, 22),
  rows: [
    [
      'Group',
      'Branch',
      'Year',
      'Semester',
      'Positions (1;3;5)',
      'Option Subject',
      'Faculty Code',
      'Room No',
      'Capacity',
      'Eligible Sections',
    ],
  ],
  dv: [
    { range: 'B2:B1000', source: 'Branches!$A$2:$A$200' },
  ],
});

sheets.push({
  name: 'Breaks',
  cols: widths(22, 14, 20, 12),
  rows: [['Name', 'Day', 'After Period', 'Duration']],
  dv: [{ range: 'B2:B1000', source: 'Lookups!$H$2:$H$8' }],
});

// Hidden reference sheet. Users never fill this; it backs the dropdowns.
sheets.push({
  name: 'Lookups',
  hidden: true,
  cols: widths(24, 20, 16, 14, 14, 10, 12, 14, 20, 20),
  rows: [
    [
      'Faculty Role',
      'Staff Kind',
      'Subject Type',
      'Lab Mode',
      'Room Type',
      'Yes No',
      'Day',
      'Day or ALL',
      'Generation Scope',
      'Room Binding',
    ],
    ['PROFESSOR', 'TEACHING', 'THEORY', 'PARALLEL', 'THEORY', 'Y', 'MONDAY', 'MONDAY', 'INSTITUTION', 'AUTO'],
    ['ASSOCIATE_PROFESSOR', 'LAB_INSTRUCTOR', 'LAB', 'SEQUENTIAL', 'LAB', 'N', 'TUESDAY', 'TUESDAY', 'DEPARTMENT', 'FIXED_HOMEROOM'],
    ['ASSISTANT_PROFESSOR', 'BOTH', 'ELECTIVE', '', 'GENERAL', '', 'WEDNESDAY', 'WEDNESDAY', '', ''],
    ['HOD', '', '', '', '', '', 'THURSDAY', 'THURSDAY', '', ''],
    ['PRINCIPAL', '', '', '', '', '', 'FRIDAY', 'FRIDAY', '', ''],
    ['', '', '', '', '', '', 'SATURDAY', 'SATURDAY', '', ''],
    ['', '', '', '', '', '', '', 'ALL', '', ''],
  ],
});

/* ------------------------------------------------------------------- write */

const workbook = XLSX.utils.book_new();

for (const sheet of sheets) {
  const ws = XLSX.utils.aoa_to_sheet(sheet.rows);
  ws['!cols'] = sheet.cols;
  ws['!autofilter'] = {
    ref: XLSX.utils.encode_range({
      s: { r: 0, c: 0 },
      e: { r: 0, c: Math.max((sheet.rows[0]?.length ?? 1) - 1, 0) },
    }),
  };
  XLSX.utils.book_append_sheet(workbook, ws, sheet.name);
}

workbook.Workbook = workbook.Workbook ?? {};
workbook.Workbook.Sheets = sheets.map((sheet) => ({ Hidden: sheet.hidden ? 1 : 0 }));

mkdirSync(dirname(OUTPUT), { recursive: true });
const raw = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

/* ------------------------------------------- Excel dropdowns + frozen header */

const files = unzipSync(new Uint8Array(raw));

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

const validationOf = (dv) =>
  `<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1"` +
  ` errorTitle="Invalid value" error="Pick a value from the list." sqref="${dv.range}">` +
  `<formula1>${dv.source}</formula1></dataValidation>`;

for (const sheet of sheets) {
  const path = sheetFileByName.get(sheet.name);
  if (!path || !files[path]) continue;

  let xml = strFromU8(files[path]);

  // Freeze the header row without depending on SheetJS writer options.
  xml = xml.replace(
    /<sheetView([^>]*?)\/>/,
    '<sheetView$1><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
      '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>',
  );

  if (sheet.dv?.length) {
    const body = sheet.dv.map(validationOf).join('');
    const block = `<dataValidations count="${sheet.dv.length}">${body}</dataValidations>`;
    const after = ['<hyperlinks', '<printOptions', '<pageMargins', '<pageSetup', '</worksheet>']
      .map((marker) => xml.indexOf(marker))
      .filter((i) => i !== -1)
      .sort((a, b) => a - b)[0];
    xml = xml.slice(0, after) + block + xml.slice(after);
  }

  files[path] = strToU8(xml);
}

writeFileSync(OUTPUT, zipSync(files, { level: 6 }));

console.log(
  `Wrote ${OUTPUT} — template v${TEMPLATE_VERSION}, ${sheets.length} sheets, ` +
    `${sheets.filter((s) => !s.hidden).length} fillable`,
);
