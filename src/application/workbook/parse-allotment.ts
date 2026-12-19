/**
 * Typed parser for the Orqestra allotment workbook template (template v1.0.0).
 *
 * Contract source of truth: the generated template in
 * `scripts/generate-allotment-template.mjs` and `csps.md` §8.1–§8.2.
 * The sheet/column headers below are the import contract — renaming one means
 * bumping TEMPLATE_VERSION and updating this parser.
 *
 * Design:
 * - Parse by normalized header NAME, not column index, so the contract is
 *   header-name-based and tolerant of column reorder.
 * - Produce a workbook-native intermediate shape (`ParsedWorkbook`), NOT domain
 *   entities. Codes stay as uppercase strings; booleans stay "Y"/"N"; periods
 *   stay 1-based display values. Conversion to domain happens in plan-import.
 * - Strip Chinese/full-width parentheses and their contents from headers so a
 *   template header like "Lab Batches (A1:30;A2:30)" normalizes to "LAB BATCHES".
 * - Drop fully-empty data rows; never manufacture sample rows.
 * - Unknown/xlsx sheets are ignored silently; a missing REQUIRED sheet is a
 *   workbook-level issue, not a row error.
 */

import * as XLSX from 'xlsx';

export const WORKBOOK_TEMPLATE_VERSION = '1.0.0';

/* ------------------------------------------------------------------ shared */

/**
 * Normalize a header cell for matching: trim, uppercase, drop full-width/
 * Chinese parentheses and their contents, then drop ordinary parentheses and
 * their contents, then trim/upper again.
 *
 * "Lab Batches (A1:30;A2:30)" → "LAB BATCHES"
 * Full-width parentheses and ordinary (…) are both handled.
 */
function normalizeHeader(raw: string): string {
  const s = String(raw == null ? '' : raw).trim();
  // Drop full-width parentheses and content: （…）
  let out = s.replace(/[\u201c\u201d\u2018\u2019\uFF08\uFF09][\\s\\S]*?[\u201c\u201d\u2018\u2019\uFF08\uFF09]/g, '');
  out = out.replace(/\uFF08[\s\S]*?\uFF09/g, '');
  // Drop ordinary parentheses and content: (…)
  out = out.replace(/\([^)]*\)/g, '');
  return out.trim().toUpperCase();
}

/** Case-insensitive header match after normalization. */
function matchHeader(normalized: string, target: string): boolean {
  return normalized === normalizeHeader(target);
}


/** Skip fully-empty rows (every cell null/empty/whitespace). */
function isRowEmpty(row: any[]): boolean {
  return row.every((c) => c == null || String(c).trim() === '');
}

/* ----------------------------------------------------------- value helpers */

function str(val: any): string {
  return val == null ? '' : String(val).trim();
}

function upperStr(val: any): string {
  return str(val).toUpperCase();
}

function num(val: any): number | null {
  if (val == null) return null;
  if (typeof val === 'string' && val.trim() === '') return null;
  const n = Number(val);
  return Number.isFinite(n) && Math.floor(n) === n ? n : null;
}

/** Parse "Y"/"N" (case-insensitive) to boolean; blank defaults to false. */
function yesNo(val: any, defaultTo: boolean = false): boolean {
  const s = str(val).toUpperCase();
  if (s === 'Y' || s === 'YES') return true;
  if (s === 'N' || s === 'NO') return false;
  return defaultTo;
}

/**
 * Parse a semicolon-separated list of positive integers, e.g. "1;3;5" or
 * "1;2;3;4". Blank returns [].
 */
function intList(val: any): number[] {
  const s = str(val);
  if (s === '') return [];
  return s
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((part) => {
      const n = Number(part);
      return Number.isFinite(n) && Math.floor(n) === n && n > 0 ? n : null;
    })
    .filter((n): n is number => n != null);
}

/**
 * Parse lab batches "A1:30;A2:30" → [{name:"A1", studentCount:30}, ...].
 * Malformed entries are dropped; a row with no valid batches yields [].
 */
function parseLabBatches(val: any): { name: string; studentCount: number }[] {
  const s = str(val);
  if (s === '') return [];
  const out: { name: string; studentCount: number }[] = [];
  for (const part of s.split(';')) {
    const trimmed = part.trim();
    if (trimmed === '') continue;
    const colon = trimmed.lastIndexOf(':');
    if (colon === -1) {
      // name-only entry with no count → treat count as 0 (flagged by validator)
      out.push({ name: trimmed, studentCount: 0 });
      continue;
    }
    const name = trimmed.slice(0, colon).trim();
    const countStr = trimmed.slice(colon + 1).trim();
    const count = Number(countStr);
    if (name === '' || !Number.isFinite(count) || count < 0 || Math.floor(count) !== count) {
      continue;
    }
    out.push({ name, studentCount: count });
  }
  return out;
}

/**
 * Parse an unavailable-window spec "MON:P1-P2;TUE:P5" into a normalized
 * workbook-native structure.
 *
 * Returns `[{day, startPeriod, durationPeriods}, ...]` where day is the
 * normalized working-day name and periods are 1-based display values.
 * A single period "P5" is treated as duration 1. A range "P1-P2" is
 * normalized to start=1, duration=2 (inclusive range).
 */
function parseUnavailable(val: any): { day: string; startPeriod: number; durationPeriods: number }[] {
  const s = str(val);
  if (s === '') return [];
  const out: { day: string; startPeriod: number; durationPeriods: number }[] = [];
  for (const part of s.split(';')) {
    const trimmed = part.trim();
    if (trimmed === '') continue;
    const colon = trimmed.indexOf(':');
    if (colon === -1) continue;
    const dayRaw = trimmed.slice(0, colon).trim();
    const periodRaw = trimmed.slice(colon + 1).trim();
    if (dayRaw === '' || periodRaw === '') continue;

    const day = dayRaw.toUpperCase();
    const nums = periodRaw
      .split('-')
      .map((p) => p.trim().replace(/^P+/i, '').trim())
      .map((p) => (p === '' ? null : Number(p)))
      .filter((n): n is number => n != null && Number.isFinite(n) && Math.floor(n) === n && n > 0);
    if (nums.length === 0) continue;

    const startPeriod = nums[0];
    const durationPeriods = nums.length === 1 ? 1 : Math.max(1, nums[nums.length - 1] - nums[0] + 1);
    out.push({ day, startPeriod, durationPeriods });
  }
  return out;
}

/* ----------------------------------------------------------------- Config */

/**
 * Config sheet: 2 columns, `Key | Value`, 13 pre-filled rows.
 * We read by Key name so the file is tolerant of reordered/extra rows.
 */
export interface ParsedConfig {
  templateVersion: string;
  term: string;
  workingDays: string[];
  periodsPerDay: number | null;
  firstTeachingPeriod: number | null;
  facultyCadenceRequired: boolean;
  breakCountsAsGap: boolean;
  labMaxDurationPerDay: number | null;
  electivePositions: number[];
  finalYearFreeClasses: boolean;
  generationScope: string;
  roomBindingMode: string;
}

const CONFIG_KEYS = [
  'TEMPLATE_VERSION',
  'TERM',
  'WORKING_DAYS',
  'PERIODS_PER_DAY',
  'FIRST_TEACHING_PERIOD',
  'FACULTY_CADENCE_REQUIRED',
  'BREAK_COUNTS_AS_GAP',
  'LAB_MAX_DURATION_PER_DAY',
  'ELECTIVE_POSITIONS',
  'FINAL_YEAR_FREE_CLASSES',
  'GENERATION_SCOPE',
  'ROOM_BINDING_MODE',
] as const;

function parseConfigSheet(sheet: XLSX.Sheet): ParsedConfig {
  const headerRow: string[] = ['Key', 'Value'];
  const { rows } = dataRows(
    sheet,
    headerRow,
    'KEY',
    (row, rowNumber) => {
      const key = upperStr(row[0]);
      // only map known keys
      if (!CONFIG_KEYS.includes(key as (typeof CONFIG_KEYS)[number])) return null;
      const value = row[1];
      return { key, value, rowNumber } as const;
    },
  );

  const byKey = new Map(rows.map((r) => [r.key, r.value]));

  const templateVersion = str(byKey.get('TEMPLATE_VERSION') ?? '');
  const term = str(byKey.get('TERM') ?? '');
  const workingDaysRaw = str(byKey.get('WORKING_DAYS') ?? '');
  const workingDays = workingDaysRaw === ''
    ? []
    : workingDaysRaw.split(';').map((d) => d.trim().toUpperCase()).filter((d) => d !== '');
  const periodsPerDay = num(byKey.get('PERIODS_PER_DAY'));
  const firstTeachingPeriod = num(byKey.get('FIRST_TEACHING_PERIOD'));
  const facultyCadenceRequired = yesNo(byKey.get('FACULTY_CADENCE_REQUIRED'), true);
  const breakCountsAsGap = yesNo(byKey.get('BREAK_COUNTS_AS_GAP'), true);
  const labMaxDurationPerDay = num(byKey.get('LAB_MAX_DURATION_PER_DAY'));
  const electivePositions = intList(byKey.get('ELECTIVE_POSITIONS'));
  const finalYearFreeClasses = yesNo(byKey.get('FINAL_YEAR_FREE_CLASSES'), true);
  const generationScope = str(byKey.get('GENERATION_SCOPE') ?? '').toUpperCase() || 'INSTITUTION';
  const roomBindingMode = str(byKey.get('ROOM_BINDING_MODE') ?? '').toUpperCase() || 'AUTO';

  return {
    templateVersion,
    term,
    workingDays,
    periodsPerDay,
    firstTeachingPeriod,
    facultyCadenceRequired,
    breakCountsAsGap,
    labMaxDurationPerDay,
    electivePositions,
    finalYearFreeClasses,
    generationScope,
    roomBindingMode,
  };
}

/* ---------------------------------------------------------- Branches */

export interface ParsedBranch {
  row: number;
  code: string;
  name: string;
  yearsOffered: number[];
}

function parseBranchesSheet(sheet: XLSX.Sheet): ParsedBranch[] {
  const headerRow = getHeaderRow(sheet, ['BRANCH CODE', 'BRANCH NAME', 'YEARS OFFERED']);
  const { rows } = dataRows(
    sheet,
    headerRow,
    'BRANCH CODE',
    (row, rowNumber) => {
      const code = upperStr(row[0]);
      if (code === '') return null;
      const name = str(row[1]);
      const yearsOffered = intList(row[2]);
      return { row: rowNumber, code, name, yearsOffered };
    },
  );
  return rows;
}

/* ---------------------------------------------------------- Sections */

export interface ParsedSection {
  row: number;
  branch: string;
  year: number | null;
  semester: number | null;
  section: string;
  strength: number | null;
  homeroomRoomNo: string;
  advisorCode: string;
  labBatches: { name: string; studentCount: number }[];
  finalYear: boolean;
}

function parseSectionsSheet(sheet: XLSX.Sheet): ParsedSection[] {
  const headerRow = getHeaderRow(sheet, [
    'BRANCH',
    'YEAR',
    'SEMESTER',
    'SECTION',
    'STRENGTH',
    'HOMEROOM ROOM NO',
    'ADVISOR CODE',
    'LAB BATCHES',
    'FINAL YEAR',
  ]);
  const { rows } = dataRows(
    sheet,
    headerRow,
    'BRANCH',
    (row, rowNumber) => {
      const branch = upperStr(row[0]);
      if (branch === '') return null;
      const section = str(row[3]);
      if (section === '') return null;
      const year = num(row[1]);
      const semester = num(row[2]);
      const strength = num(row[4]);
      const homeroomRoomNo = str(row[5]);
      const advisorCode = upperStr(row[6]);
      const labBatches = parseLabBatches(row[7]);
      const finalYear = yesNo(row[8], year != null && year >= 4);
      return {
        row: rowNumber,
        branch,
        year,
        semester,
        section,
        strength,
        homeroomRoomNo,
        advisorCode,
        labBatches,
        finalYear,
      };
    },
  );
  return rows;
}

/* ------------------------------------------------------------- Faculty */

export interface ParsedFaculty {
  row: number;
  code: string;
  name: string;
  role: string;
  branches: string[];
  years: number[];
  staffKind: string;
  minLoadWeek: number | null;
  maxLoadWeek: number | null;
  maxPeriodsDay: number | null;
  unavailable: { day: string; startPeriod: number; durationPeriods: number }[];
}

function parseFacultySheet(sheet: XLSX.Sheet): ParsedFaculty[] {
  const headerRow = getHeaderRow(sheet, [
    'CODE',
    'NAME',
    'ROLE',
    'BRANCHES',
    'YEARS',
    'STAFF KIND',
    'MIN LOAD/WEEK',
    'MAX LOAD/WEEK',
    'MAX PERIODS/DAY',
    'UNAVAILABLE',
  ]);
  const { rows } = dataRows(
    sheet,
    headerRow,
    'CODE',
    (row, rowNumber) => {
      const code = upperStr(row[0]);
      if (code === '') return null;
      const name = str(row[1]);
      const role = upperStr(row[2]);
      const branches = str(row[3])
        .split(';')
        .map((b) => b.trim().toUpperCase())
        .filter((b) => b !== '');
      const years = intList(row[4]);
      const staffKind = upperStr(row[5]);
      const minLoadWeek = num(row[6]);
      const maxLoadWeek = num(row[7]);
      const maxPeriodsDay = num(row[8]);
      const unavailable = parseUnavailable(row[9]);
      return {
        row: rowNumber,
        code,
        name,
        role,
        branches,
        years,
        staffKind,
        minLoadWeek,
        maxLoadWeek,
        maxPeriodsDay,
        unavailable,
      };
    },
  );
  return rows;
}

/* ------------------------------------------------------------ Subjects */

export interface ParsedSubject {
  row: number;
  branch: string;
  code: string;
  title: string;
  courseCode: string;
  type: string;
  weeklyHours: number | null;
  durationPeriods: number | null;
  labMode: string;
  batchesPerSection: number | null;
  electiveGroup: string;
}

function parseSubjectsSheet(sheet: XLSX.Sheet): ParsedSubject[] {
  const headerRow = getHeaderRow(sheet, [
    'BRANCH',
    'CODE',
    'TITLE',
    'COURSE CODE',
    'TYPE',
    'WEEKLY HOURS',
    'DURATION PERIODS',
    'LAB MODE',
    'BATCHES PER SECTION',
    'ELECTIVE GROUP',
  ]);
  const { rows } = dataRows(
    sheet,
    headerRow,
    'BRANCH',
    (row, rowNumber) => {
      const branch = upperStr(row[0]);
      if (branch === '') return null;
      const code = upperStr(row[1]);
      if (code === '') return null;
      const title = str(row[2]);
      const courseCode = str(row[3]);
      const type = upperStr(row[4]);
      const weeklyHours = num(row[5]);
      const durationPeriods = num(row[6]);
      const labMode = upperStr(row[7]);
      const batchesPerSection = num(row[8]);
      const electiveGroup = upperStr(row[9]);
      return {
        row: rowNumber,
        branch,
        code,
        title,
        courseCode,
        type,
        weeklyHours,
        durationPeriods,
        labMode,
        batchesPerSection,
        electiveGroup,
      };
    },
  );
  return rows;
}

/* ---------------------------------------------------------------- Rooms */

export interface ParsedRoom {
  row: number;
  roomNo: string;
  name: string;
  type: string;
  capacity: number | null;
  owningBranch: string;
}

function parseRoomsSheet(sheet: XLSX.Sheet): ParsedRoom[] {
  const headerRow = getHeaderRow(sheet, ['ROOM NO', 'NAME', 'TYPE', 'CAPACITY', 'OWNING BRANCH']);
  const { rows } = dataRows(
    sheet,
    headerRow,
    'ROOM NO',
    (row, rowNumber) => {
      const roomNo = upperStr(row[0]);
      if (roomNo === '') return null;
      const name = str(row[1]);
      const type = upperStr(row[2]);
      const capacity = num(row[3]);
      const owningBranch = upperStr(row[4]);
      return {
        row: rowNumber,
        roomNo,
        name: name === '' ? roomNo : name,
        type,
        capacity,
        owningBranch,
      };
    },
  );
  return rows;
}

/* ------------------------------------------------------------- Allotment */

export interface ParsedAllotment {
  row: number;
  branch: string;
  year: number | null;
  section: string;
  subjectCode: string;
  facultyCode: string;
  weeklyHours: number | null;
  primary: boolean;
  locked: boolean;
}

function parseAllotmentSheet(sheet: XLSX.Sheet): ParsedAllotment[] {
  const headerRow = getHeaderRow(sheet, [
    'BRANCH',
    'YEAR',
    'SECTION',
    'SUBJECT CODE',
    'FACULTY CODE',
    'WEEKLY HOURS',
    'PRIMARY',
    'LOCKED',
  ]);
  const { rows } = dataRows(
    sheet,
    headerRow,
    'BRANCH',
    (row, rowNumber) => {
      const branch = upperStr(row[0]);
      if (branch === '') return null;
      const subjectCode = upperStr(row[3]);
      if (subjectCode === '') return null;
      const facultyCode = upperStr(row[4]);
      if (facultyCode === '') return null;
      const section = str(row[2]);
      const year = num(row[1]);
      const weeklyHours = num(row[5]);
      const primary = yesNo(row[6], true);
      const locked = yesNo(row[7], true);
      return {
        row: rowNumber,
        branch,
        year,
        section,
        subjectCode,
        facultyCode,
        weeklyHours,
        primary,
        locked,
      };
    },
  );
  return rows;
}

/* ----------------------------------------------------------- FixedClasses */

export interface ParsedFixedClass {
  row: number;
  branch: string;
  year: number | null;
  section: string;
  subjectCode: string;
  facultyCode: string;
  roomNo: string;
  day: string;
  period: number | null;
  duration: number | null;
  note: string;
}

function parseFixedClassesSheet(sheet: XLSX.Sheet): ParsedFixedClass[] {
  const headerRow = getHeaderRow(sheet, [
    'BRANCH',
    'YEAR',
    'SECTION',
    'SUBJECT CODE',
    'FACULTY CODE',
    'ROOM NO',
    'DAY',
    'PERIOD',
    'DURATION',
    'NOTE',
  ]);
  const { rows } = dataRows(
    sheet,
    headerRow,
    'BRANCH',
    (row, rowNumber) => {
      const branch = upperStr(row[0]);
      if (branch === '') return null;
      const subjectCode = upperStr(row[3]);
      if (subjectCode === '') return null;
      const facultyCode = upperStr(row[4]);
      if (facultyCode === '') return null;
      const section = str(row[2]);
      const year = num(row[1]);
      const roomNo = upperStr(row[5]);
      const day = upperStr(row[6]);
      const period = num(row[7]);
      const duration = num(row[8]);
      const note = str(row[9]);
      return {
        row: rowNumber,
        branch,
        year,
        section,
        subjectCode,
        facultyCode,
        roomNo,
        day,
        period,
        duration,
        note,
      };
    },
  );
  return rows;
}

/* ------------------------------------------------------------ Electives */

export interface ParsedElective {
  row: number;
  group: string;
  branch: string;
  year: number | null;
  semester: number | null;
  positions: number[];
  optionSubject: string;
  facultyCode: string;
  roomNo: string;
  capacity: number | null;
  eligibleSections: string[];
}

function parseElectivesSheet(sheet: XLSX.Sheet): ParsedElective[] {
  const headerRow = getHeaderRow(sheet, [
    'GROUP',
    'BRANCH',
    'YEAR',
    'SEMESTER',
    'POSITIONS',
    'OPTION SUBJECT',
    'FACULTY CODE',
    'ROOM NO',
    'CAPACITY',
    'ELIGIBLE SECTIONS',
  ]);
  const { rows } = dataRows(
    sheet,
    headerRow,
    'GROUP',
    (row, rowNumber) => {
      const group = upperStr(row[0]);
      if (group === '') return null;
      const branch = upperStr(row[1]);
      if (branch === '') return null;
      const optionSubject = upperStr(row[5]);
      if (optionSubject === '') return null;
      const facultyCode = upperStr(row[6]);
      if (facultyCode === '') return null;
      const year = num(row[2]);
      const semester = num(row[3]);
      const positions = intList(row[4]);
      const roomNo = upperStr(row[7]);
      const capacity = num(row[8]);
      const eligibleSections = str(row[9])
        .split(';')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s !== '');
      return {
        row: rowNumber,
        group,
        branch,
        year,
        semester,
        positions,
        optionSubject,
        facultyCode,
        roomNo,
        capacity,
        eligibleSections,
      };
    },
  );
  return rows;
}

/* ----------------------------------------------------------------- Breaks */

export interface ParsedBreak {
  row: number;
  name: string;
  day: string;
  afterPeriod: number | null;
  duration: number | null;
}

function parseBreaksSheet(sheet: XLSX.Sheet): ParsedBreak[] {
  const headerRow = getHeaderRow(sheet, ['NAME', 'DAY', 'AFTER PERIOD', 'DURATION']);
  const { rows } = dataRows(
    sheet,
    headerRow,
    'NAME',
    (row, rowNumber) => {
      const name = str(row[0]);
      if (name === '') return null;
      const day = upperStr(row[1]);
      const afterPeriod = num(row[2]);
      const duration = num(row[3]);
      return {
        row: rowNumber,
        name,
        day,
        afterPeriod,
        duration,
      };
    },
  );
  return rows;
}

/* ------------------------------------------------------------- top-level */

const REQUIRED_SHEETS = [
  'CONFIG',
  'BRANCHES',
  'SECTIONS',
  'FACULTY',
  'SUBJECTS',
  'ROOMS',
  'ALLOTMENT',
  'BREAKS',
] as const;

/** Workbook-native parsed representation. No domain conversion here. */
export interface ParsedWorkbook {
  templateVersion: string;
  term: string;
  config: ParsedConfig;
  branches: ParsedBranch[];
  sections: ParsedSection[];
  faculty: ParsedFaculty[];
  subjects: ParsedSubject[];
  rooms: ParsedRoom[];
  allotment: ParsedAllotment[];
  fixedClasses: ParsedFixedClass[];
  electives: ParsedElective[];
  breaks: ParsedBreak[];
  issues: ParsedIssue[];
}

export interface ParsedIssue {
  row: number; // 0 = workbook-level
  sheet: string;
  message: string;
}

/**
 * Parse a workbook file/buffer into a `ParsedWorkbook`.
 *
 * - Unknown sheets are ignored.
 * - A missing REQUIRED sheet emits a workbook-level issue but parsing continues
 *   for the sheets that are present.
 * - A missing OPTIONAL sheet is fine (empty array).
 * - A Config sheet whose TEMPLATE_VERSION does not match is a workbook-level issue.
 */
export function parseAllotmentWorkbook(source: XLSX.WorkBook): ParsedWorkbook {
  const sheetMap = new Map<string, XLSX.Sheet>();
  for (const name of Object.keys(source.Sheets)) {
    const normalized = normalizeSheetName(name);
    sheetMap.set(normalized, source.Sheets[name]);
  }

  const issues: ParsedIssue[] = [];

  // Config
  const configSheet = sheetMap.get('CONFIG');
  if (configSheet == null) {
    issues.push({ row: 0, sheet: 'CONFIG', message: 'Required sheet "Config" is missing.' });
  }
  const config = configSheet != null ? parseConfigSheet(configSheet) : emptyConfig();

  if (config.templateVersion !== WORKBOOK_TEMPLATE_VERSION) {
    issues.push({
      row: 0,
      sheet: 'CONFIG',
      message: `Template version mismatch: workbook declares "${config.templateVersion}", expected "${WORKBOOK_TEMPLATE_VERSION}".`,
    });
  }

  // Required sheets
  for (const name of REQUIRED_SHEETS) {
    if (sheetMap.get(name) == null) {
      issues.push({ row: 0, sheet: name, message: `Required sheet "${displayNameForSheet(name)}" is missing.` });
    }
  }

  const branches = sheetMap.get('BRANCHES') != null ? parseBranchesSheet(sheetMap.get('BRANCHES')!) : [];
  const sections = sheetMap.get('SECTIONS') != null ? parseSectionsSheet(sheetMap.get('SECTIONS')!) : [];
  const faculty = sheetMap.get('FACULTY') != null ? parseFacultySheet(sheetMap.get('FACULTY')!) : [];
  const subjects = sheetMap.get('SUBJECTS') != null ? parseSubjectsSheet(sheetMap.get('SUBJECTS')!) : [];
  const rooms = sheetMap.get('ROOMS') != null ? parseRoomsSheet(sheetMap.get('ROOMS')!) : [];
  const allotment = sheetMap.get('ALLOTMENT') != null ? parseAllotmentSheet(sheetMap.get('ALLOTMENT')!) : [];
  const fixedClasses = sheetMap.get('FIXEDCLASSES') != null ? parseFixedClassesSheet(sheetMap.get('FIXEDCLASSES')!) : [];
  const electives = sheetMap.get('ELECTIVES') != null ? parseElectivesSheet(sheetMap.get('ELECTIVES')!) : [];
  const breaks = sheetMap.get('BREAKS') != null ? parseBreaksSheet(sheetMap.get('BREAKS')!) : [];

  return {
    templateVersion: config.templateVersion,
    term: config.term,
    config,
    branches,
    sections,
    faculty,
    subjects,
    rooms,
    allotment,
    fixedClasses,
    electives,
    breaks,
    issues,
  };
}

/* --------------------------------------------------- internal helpers */

function emptyConfig(): ParsedConfig {
  return {
    templateVersion: '',
    term: '',
    workingDays: [],
    periodsPerDay: null,
    firstTeachingPeriod: null,
    facultyCadenceRequired: true,
    breakCountsAsGap: true,
    labMaxDurationPerDay: null,
    electivePositions: [],
    finalYearFreeClasses: true,
    generationScope: 'INSTITUTION',
    roomBindingMode: 'AUTO',
  };
}

/** Map a template sheet name to its normalized import contract name. */
function normalizeSheetName(name: string): string {
  const n = name.trim().toUpperCase();
  if (n.startsWith('FIXEDCLASS')) return 'FIXEDCLASSES';
  if (n === 'FIXED CLASSES') return 'FIXEDCLASSES';
  if (n === 'FIXEDCLASSES') return 'FIXEDCLASSES';
  return n;
}

function displayNameForSheet(name: string): string {
  const map: Record<string, string> = {
    CONFIG: 'Config',
    BRANCHES: 'Branches',
    SECTIONS: 'Sections',
    FACULTY: 'Faculty',
    SUBJECTS: 'Subjects',
    ROOMS: 'Rooms',
    ALLOTMENT: 'Allotment',
    FIXEDCLASSES: 'FixedClasses',
    ELECTIVES: 'Electives',
    BREAKS: 'Breaks',
  };
  return map[name] ?? name;
}

/**
 * Build the header row for a sheet by looking up each target header in the
 * actual first row and falling back to the target name when a column is
 * missing. Missing optional columns land at index -1 and are treated as blank
 * by the row mapper.
 */
function getHeaderRow(sheet: XLSX.Sheet, targets: string[]): string[] {
  const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1:A1');
  let maxC = 0;
  for (let c = 0; c <= range.e.c; c++) {
    const cell = sheet[XLSX.utils.encode_cell({ r: 0, c })];
    if (cell != null) maxC = c;
  }
  const actualCount = maxC + 1;
  const firstRow: string[] = [];
  for (let c = 0; c < actualCount; c++) {
    const cell = sheet[XLSX.utils.encode_cell({ r: 0, c })];
    firstRow.push(cell == null ? '' : String(cell.v ?? ''));
  }
  while (firstRow.length < targets.length) firstRow.push('');
  const normalizedFirst = firstRow.map((h) => normalizeHeader(h));
  return targets.map((target) => {
    const idx = normalizedFirst.findIndex((h) => matchHeader(h, target));
    return idx !== -1 ? firstRow[idx] : target;
  });
}

/**
 * Iterate data rows (row 2 onward), skipping fully-empty rows. For each row,
 * build an aligned cell array matching headerRow length and call rowMapper.
 * Returns only the mapped rows that are non-null, along with their 1-based
 * row numbers (matching Excel row numbers).
 */
function dataRows<T>(
  sheet: XLSX.Sheet,
  headerRow: string[],
  _keyTarget: string,
  rowMapper: (row: any[], rowNumber: number) => T | null,
): { rows: T[]; rowNumbers: number[] } {
  const rows: T[] = [];
  const rowNumbers: number[] = [];
  const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1:A1');
  // Map each target column to its actual column index by header name, so
  // column reordering in the workbook does not misalign values. Header is
  // row 0 (0-based); first data row is r=1 (Excel row 2).
  const colIndex: number[] = headerRow.map((target) => {
    // headerRow entries here are the *actual* header names resolved by
    // getHeaderRow (or literal names for Config), aligned to target order.
    // Find them in the sheet's real first row by normalized name.
    for (let c = 0; c <= range.e.c; c++) {
      const cell = sheet[XLSX.utils.encode_cell({ r: 0, c })];
      const actual = cell == null ? '' : normalizeHeader(String(cell.v ?? ''));
      if (matchHeader(actual, target)) return c;
    }
    return -1;
  });
  for (let r = 1; r <= range.e.r; r++) {
    const aligned: any[] = new Array(headerRow.length).fill(null);
    for (let i = 0; i < headerRow.length; i++) {
      const c = colIndex[i];
      if (c < 0) continue;
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      aligned[i] = cell == null ? null : cell.v;
    }
    if (isRowEmpty(aligned)) continue;
    const mapped = rowMapper(aligned, r + 1);
    if (mapped != null) {
      rows.push(mapped);
      rowNumbers.push(r + 1);
    }
  }
  return { rows, rowNumbers };
}

/* ------------------------------------------------------------------ */

/**
 * Convenience: parse from an ArrayBuffer (browser File) or a Node Buffer.
 */
export function parseAllotmentWorkbookFromBytes(bytes: ArrayBuffer | Buffer): ParsedWorkbook {
  const workbook = XLSX.read(bytes, { type: 'array', cellDates: false });
  return parseAllotmentWorkbook(workbook);
}
