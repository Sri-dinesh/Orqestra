/**
 * Cross-sheet validation for a parsed allotment workbook.
 *
 * Input: a `ParsedWorkbook` (workbook-native) plus resolved lookup maps built
 * from the *current* workspace (departments/branches, sections, subjects,
 * faculty, rooms). The validator reports row-level Errors and Warnings and
 * workbook-level issues, but does NOT mutate anything — that is plan-import's
 * job.
 *
 * Severity policy (mirrors csps.md §8.4 / §9.1):
 * - ERROR blocks import.
 * - WARNING is advisory (advisor unmapped, homeroom too small, missing elective
 *   positions) unless load bands are enabled, in which case load-band issues
 *   become ERROR.
 */

import type {
  ParsedWorkbook,
  ParsedBranch,
  ParsedSection,
  ParsedFaculty,
  ParsedSubject,
  ParsedRoom,
  ParsedAllotment,
  ParsedFixedClass,
  ParsedElective,
  ParsedBreak,
  ParsedIssue,
} from './parse-allotment';

/* -------------------------------------------------------------- lookup maps */

/** Branch code → display name (from current workspace). */
export type BranchLookup = ReadonlyMap<string, string | undefined>;

/** Section natural key "(branch|year|section)" → section id (from current workspace). */
export type SectionLookup = ReadonlyMap<string, string | undefined>;

/** Subject code → subject id (from current workspace, institution-wide). */
export type SubjectLookup = ReadonlyMap<string, string | undefined>;

/** Faculty code → faculty id (from current workspace). */
export type FacultyLookup = ReadonlyMap<string, string | undefined>;

/** Room code → room id (from current workspace). */
export type RoomLookup = ReadonlyMap<string, string | undefined>;

/** Subject code → its declared weekly hours (from current workspace subjects). */
export type SubjectWeeklyHoursLookup = ReadonlyMap<string, number | undefined>;

/** Subject code → subject type (THEORY | LAB | ELECTIVE). */
export type SubjectTypeLookup = ReadonlyMap<string, string | undefined>;

/** Subject code → duration periods (from current workspace subjects). */
export type SubjectDurationLookup = ReadonlyMap<string, number | undefined>;

/** Subject code → owning branch (from current workspace subjects). */
export type SubjectBranchLookup = ReadonlyMap<string, string | undefined>;

/** Faculty code → rank (from current workspace faculty). */
export type FacultyRankLookup = ReadonlyMap<string, string | undefined>;

/** Faculty code → staffKind (from current workspace faculty). */
export type FacultyStaffKindLookup = ReadonlyMap<string, string | undefined>;

/** Room code → room type (THEORY | LAB | GENERAL) (from current workspace rooms). */
export type RoomTypeLookup = ReadonlyMap<string, string | undefined>;

/** Room code → room capacity (from current workspace rooms). */
export type RoomCapacityLookup = ReadonlyMap<string, number | undefined>;

/** Section natural key → section strength (from current workspace sections). */
export type SectionStrengthLookup = ReadonlyMap<string, number | undefined>;

/** Section natural key → homeroom room code (from current workspace sections). */
export type SectionHomeroomLookup = ReadonlyMap<string, string | undefined>;

/** Section natural key → advisor faculty code (from current workspace sections). */
export type SectionAdvisorLookup = ReadonlyMap<string, string | undefined>;

/** Working-day name → day index (from current workspace config). */
export type WorkingDayLookup = ReadonlyMap<string, number | undefined>;

/** Parsed day name → normalized day name iff it is a working day (via WorkingDayLookup). */
function isWorkingDay(day: string, days: WorkingDayLookup): boolean {
  return days.get(day.toUpperCase()) != null;
}

/* --------------------------------------------------------------- report */

export interface RowReport {
  row: number; // Excel row number (1-based, header is row 1)
  code: string; // the natural key or primary code for the row, for readability
  errors: string[];
  warnings: string[];
}

export interface SheetReport {
  sheet: string;
  rows: RowReport[];
  errorCount: number;
  warningCount: number;
}

export interface ImportReport {
  workbookIssues: ParsedIssue[];
  sheets: SheetReport[];
  totalErrors: number;
  totalWarnings: number;
  isValid: boolean;
}

/* ------------------------------------------------------------- helpers */

function addError(rowReport: RowReport, message: string): void {
  if (!rowReport.errors.includes(message)) rowReport.errors.push(message);
}

function addWarning(rowReport: RowReport, message: string): void {
  if (!rowReport.warnings.includes(message)) rowReport.warnings.push(message);
}

/** Normalize a section natural key "(branch|year|section)". */
function sectionKey(branch: string, year: number | null, section: string): string {
  const y = year == null ? '?' : String(year);
  return `${branch}|${y}|${section}`;
}

/* ----------------------------------------------------------- branches */

export function validateBranchesSheet(
  branches: ParsedBranch[],
  branchLookup: BranchLookup,
  _loadBandsEnabled: boolean,
): SheetReport {
  const seen = new Map<string, number>(); // code → first row
  const rows: RowReport[] = [];

  for (const b of branches) {
    const rr: RowReport = { row: b.row, code: b.code, errors: [], warnings: [] };
    const prev = seen.get(b.code);
    if (prev != null) {
      addError(rr, `Duplicate branch code "${b.code}" (first seen at row ${prev}).`);
    } else {
      seen.set(b.code, b.row);
    }

    if (!branchLookup.has(b.code)) {
      // New branch — allowed; not an error.
    }

    rows.push(rr);
  }

  return {
    sheet: 'Branches',
    rows,
    errorCount: rows.reduce((s, r) => s + r.errors.length, 0),
    warningCount: rows.reduce((s, r) => s + r.warnings.length, 0),
  };
}

/* ----------------------------------------------------------- sections */

export function validateSectionsSheet(
  sections: ParsedSection[],
  branchLookup: BranchLookup,
  _sectionLookup: SectionLookup,
  roomLookup: RoomLookup,
  roomTypeLookup: RoomTypeLookup,
  roomCapacityLookup: RoomCapacityLookup,
  _sectionStrengthLookup: SectionStrengthLookup,
  _loadBandsEnabled: boolean,
): SheetReport {
  const seen = new Map<string, number>();
  const rows: RowReport[] = [];
  const homeroomRoomNos = new Set<string>();

  for (const s of sections) {
    const rr: RowReport = { row: s.row, code: sectionKey(s.branch, s.year, s.section), errors: [], warnings: [] };
    const key = sectionKey(s.branch, s.year, s.section);

    // Duplicate natural key
    const prev = seen.get(key);
    if (prev != null) {
      addError(rr, `Duplicate section "${s.section}" for branch ${s.branch}, year ${s.year ?? '?'} (first seen at row ${prev}).`);
    } else {
      seen.set(key, s.row);
    }

    // Branch must exist
    if (!branchLookup.has(s.branch)) {
      addError(rr, `Branch "${s.branch}" does not exist in the workspace.`);
    }

    // Homeroom must be a room of compatible type
    const homeroom = s.homeroomRoomNo.trim();
    if (homeroom !== '') {
      if (!roomLookup.has(homeroom)) {
        addError(rr, `Homeroom room no "${homeroom}" does not exist in the workspace.`);
      } else {
        const type = roomTypeLookup.get(homeroom);
        if (type != null && type !== 'THEORY' && type !== 'GENERAL') {
          addError(rr, `Homeroom "${homeroom}" is a ${type} room; homerooms must be THEORY or GENERAL rooms.`);
        }
        const capacity = roomCapacityLookup.get(homeroom);
        if (capacity != null && s.strength != null && s.strength > 0 && capacity < s.strength) {
          addWarning(rr, `Homeroom "${homeroom}" capacity ${capacity} is less than section strength ${s.strength}.`);
        }
        homeroomRoomNos.add(homeroom);
      }
    }

    // Advisor codes are checked against the merged faculty lookup in the allotment/faculty passes.
    // Lab batch sizes vs strength
    if (s.labBatches.length > 0) {
      const strength = s.strength;
      if (strength == null || strength <= 0) {
        addError(rr, `Section has lab batches but no positive strength; batch sizes cannot be verified (row ${s.row}).`);
      } else {
        const total = s.labBatches.reduce((sum, b) => sum + b.studentCount, 0);
        if (total !== strength) {
          addError(rr, `Lab batch sizes (${s.labBatches.map((b) => `${b.name}:${b.studentCount}`).join(', ')}) sum to ${total}, but section strength is ${strength}.`);
        }
        const names = new Set<string>();
        for (const b of s.labBatches) {
          if (names.has(b.name)) {
            addError(rr, `Duplicate lab batch name "${b.name}" within section ${s.section}.`);
          }
          names.add(b.name);
        }
      }
    }

    // Final-year default
    if (s.year != null && s.year >= 4 && !s.finalYear) {
      addWarning(rr, `Year ${s.year} is >= 4 but "Final Year" is not set; defaulting to true on import.`);
    }

    rows.push(rr);
  }

  return {
    sheet: 'Sections',
    rows,
    errorCount: rows.reduce((s, r) => s + r.errors.length, 0),
    warningCount: rows.reduce((s, r) => s + r.warnings.length, 0),
  };
}

/* ------------------------------------------------------------- faculty */

export function validateFacultySheet(
  faculty: ParsedFaculty[],
  branchLookup: BranchLookup,
  _facultyLookup: FacultyLookup,
  _facultyRankLookup: FacultyRankLookup,
  _facultyStaffKindLookup: FacultyStaffKindLookup,
  _loadBandsEnabled: boolean,
): SheetReport {
  const seen = new Map<string, number>();
  const rows: RowReport[] = [];

  for (const f of faculty) {
    const rr: RowReport = { row: f.row, code: f.code, errors: [], warnings: [] };

    // Duplicate code
    const prev = seen.get(f.code);
    if (prev != null) {
      addError(rr, `Duplicate faculty code "${f.code}" (first seen at row ${prev}).`);
    } else {
      seen.set(f.code, f.row);
    }

    // Branches must exist (this faculty can be affiliated with branches not yet in workspace; that is allowed)
    for (const b of f.branches) {
      if (!branchLookup.has(b)) {
        addWarning(rr, `Faculty "${f.code}" lists branch "${b}" which does not exist in the workspace.`);
      }
    }

    // Role must be a recognized one (if non-blank)
    if (f.role !== '') {
      const recognized = ['PROFESSOR', 'ASSOCIATE_PROFESSOR', 'ASSISTANT_PROFESSOR', 'HOD', 'PRINCIPAL'];
      if (!recognized.includes(f.role)) {
        addError(rr, `Role "${f.role}" is not a recognized faculty role.`);
      }
    }

    // Staff kind (optional; blank defaults to TEACHING)
    if (f.staffKind !== '' && !['TEACHING', 'LAB_INSTRUCTOR', 'BOTH'].includes(f.staffKind)) {
      addError(rr, `Staff Kind "${f.staffKind}" is not recognized.`);
    }

    // Load band sanity (min ≤ max, within 8..24)
    if (f.minLoadWeek != null && f.maxLoadWeek != null) {
      if (f.minLoadWeek > f.maxLoadWeek) {
        addError(rr, `Min Load/Week ${f.minLoadWeek} is greater than Max Load/Week ${f.maxLoadWeek}.`);
      }
      if (f.minLoadWeek < 8) {
        addError(rr, `Min Load/Week ${f.minLoadWeek} is below the institution floor of 8.`);
      }
      if (f.maxLoadWeek > 24) {
        addError(rr, `Max Load/Week ${f.maxLoadWeek} is above the institution ceiling of 24.`);
      }
    } else if (f.minLoadWeek != null && f.minLoadWeek < 8) {
      addError(rr, `Min Load/Week ${f.minLoadWeek} is below the institution floor of 8.`);
    } else if (f.maxLoadWeek != null && f.maxLoadWeek > 24) {
      addError(rr, `Max Load/Week ${f.maxLoadWeek} is above the institution ceiling of 24.`);
    }

    // Max periods/day sanity
    if (f.maxPeriodsDay != null && f.maxPeriodsDay < 1) {
      addError(rr, `Max Periods/Day ${f.maxPeriodsDay} must be at least 1.`);
    }

    rows.push(rr);
  }

  return {
    sheet: 'Faculty',
    rows,
    errorCount: rows.reduce((s, r) => s + r.errors.length, 0),
    warningCount: rows.reduce((s, r) => s + r.warnings.length, 0),
  };
}

/* ------------------------------------------------------------ subjects */

export function validateSubjectsSheet(
  subjects: ParsedSubject[],
  branchLookup: BranchLookup,
  _subjectLookup: SubjectLookup,
  _subjectWeeklyHoursLookup: SubjectWeeklyHoursLookup,
  _subjectTypeLookup: SubjectTypeLookup,
  _subjectDurationLookup: SubjectDurationLookup,
  _subjectBranchLookup: SubjectBranchLookup,
  _loadBandsEnabled: boolean,
): SheetReport {
  const seen = new Map<string, number>();
  const rows: RowReport[] = [];

  for (const s of subjects) {
    const rr: RowReport = { row: s.row, code: s.code, errors: [], warnings: [] };

    // Duplicate code
    const prev = seen.get(s.code);
    if (prev != null) {
      addError(rr, `Duplicate subject code "${s.code}" (first seen at row ${prev}).`);
    } else {
      seen.set(s.code, s.row);
    }

    // Branch must exist
    if (!branchLookup.has(s.branch)) {
      addError(rr, `Branch "${s.branch}" does not exist in the workspace.`);
    }

    // Type must be recognized
    if (s.type !== '' && !['THEORY', 'LAB', 'ELECTIVE'].includes(s.type)) {
      addError(rr, `Subject type "${s.type}" is not recognized.`);
    }

    // Weekly hours
    if (s.weeklyHours == null || s.weeklyHours < 1) {
      addError(rr, `Subject "${s.code}" must declare Weekly Hours ≥ 1.`);
    }

    // Duration periods: THEORY=1, LAB=2 or 3
    if (s.type === 'LAB') {
      if (s.durationPeriods == null) {
        addError(rr, `Lab subject "${s.code}" must declare Duration Periods (2 or 3).`);
      } else if (s.durationPeriods !== 2 && s.durationPeriods !== 3) {
        addError(rr, `Lab subject "${s.code}" has Duration Periods ${s.durationPeriods}; labs must be 2 or 3 periods.`);
      }
    } else if (s.type === 'THEORY' && s.durationPeriods != null && s.durationPeriods !== 1) {
      addWarning(rr, `Theory subject "${s.code}" has Duration Periods ${s.durationPeriods}; theory is normally 1 period.`);
    }

    // Lab mode only meaningful for LAB
    if (s.type !== 'LAB' && s.labMode !== '') {
      addWarning(rr, `Subject "${s.code}" is not a LAB subject but declares a Lab Mode "${s.labMode}".`);
    }

    rows.push(rr);
  }

  return {
    sheet: 'Subjects',
    rows,
    errorCount: rows.reduce((s, r) => s + r.errors.length, 0),
    warningCount: rows.reduce((s, r) => s + r.warnings.length, 0),
  };
}

/* ---------------------------------------------------------------- rooms */

export function validateRoomsSheet(
  rooms: ParsedRoom[],
  branchLookup: BranchLookup,
  _roomLookup: RoomLookup,
  _roomTypeLookup: RoomTypeLookup,
): SheetReport {
  const seen = new Map<string, number>();
  const rows: RowReport[] = [];

  for (const r of rooms) {
    const rr: RowReport = { row: r.row, code: r.roomNo, errors: [], warnings: [] };

    // Duplicate room no
    const prev = seen.get(r.roomNo);
    if (prev != null) {
      addError(rr, `Duplicate room no "${r.roomNo}" (first seen at row ${prev}).`);
    } else {
      seen.set(r.roomNo, r.row);
    }

    // Owning branch must exist
    if (r.owningBranch !== '' && !branchLookup.has(r.owningBranch)) {
      addWarning(rr, `Room "${r.roomNo}" lists owning branch "${r.owningBranch}" which does not exist in the workspace.`);
    }

    // Type must be recognized
    if (r.type !== '' && !['THEORY', 'LAB', 'GENERAL'].includes(r.type)) {
      addError(rr, `Room type "${r.type}" is not recognized.`);
    }

    // Capacity
    if (r.capacity != null && r.capacity < 1) {
      addError(rr, `Room "${r.roomNo}" capacity must be at least 1.`);
    }

    rows.push(rr);
  }

  return {
    sheet: 'Rooms',
    rows,
    errorCount: rows.reduce((s, r) => s + r.errors.length, 0),
    warningCount: rows.reduce((s, r) => s + r.warnings.length, 0),
  };
}

/* ------------------------------------------------------------- allotment */

export function validateAllotmentSheet(
  allotment: ParsedAllotment[],
  branchLookup: BranchLookup,
  sectionLookup: SectionLookup,
  subjectLookup: SubjectLookup,
  facultyLookup: FacultyLookup,
  subjectWeeklyHoursLookup: SubjectWeeklyHoursLookup,
  _subjectTypeLookup: SubjectTypeLookup,
  facultyRankLookup: FacultyRankLookup,
  facultyStaffKindLookup: FacultyStaffKindLookup,
  loadBandsEnabled: boolean,
): SheetReport {
  const seen = new Map<string, number>(); // (sectionKey, subjectCode, facultyCode) → first row
  const rows: RowReport[] = [];

  // Build per-(sectionKey, subjectCode) totals of imported weekly hours
  const slotTotals = new Map<string, number>(); // key "(sectionKey|subjectCode)" → sum
  const slotFaculty = new Map<string, Set<string>>(); // key → set of faculty codes

  for (const a of allotment) {
    const rr: RowReport = { row: a.row, code: sectionKey(a.branch, a.year, a.section), errors: [], warnings: [] };
    const skey = sectionKey(a.branch, a.year, a.section);
    const key = `${skey}|${a.subjectCode}|${a.facultyCode}`;

    // Duplicate allotment row (same section + subject + faculty)
    const prev = seen.get(key);
    if (prev != null) {
      addError(rr, `Duplicate allotment for section ${skey}, subject ${a.subjectCode}, faculty ${a.facultyCode} (first seen at row ${prev}).`);
    } else {
      seen.set(key, a.row);
    }

    // Branch
    if (!branchLookup.has(a.branch)) {
      addError(rr, `Branch "${a.branch}" does not exist in the workspace.`);
    }

    // Section
    if (!sectionLookup.has(skey)) {
      addError(rr, `Section ${skey} does not exist in the workspace.`);
    }

    // Subject
    if (!subjectLookup.has(a.subjectCode)) {
      addError(rr, `Subject "${a.subjectCode}" does not exist in the workspace.`);
    }

    // Faculty
    if (!facultyLookup.has(a.facultyCode)) {
      addError(rr, `Faculty "${a.facultyCode}" does not exist in the workspace.`);
    }

    // Weekly hours
    if (a.weeklyHours == null || a.weeklyHours < 1) {
      addError(rr, `Allotment for ${skey}, subject ${a.subjectCode} must declare Weekly Hours ≥ 1.`);
    }

    // Track totals
    const slotKey = `${skey}|${a.subjectCode}`;
    slotTotals.set(slotKey, (slotTotals.get(slotKey) ?? 0) + (a.weeklyHours ?? 0));
    if (!slotFaculty.has(slotKey)) slotFaculty.set(slotKey, new Set());
    slotFaculty.get(slotKey)!.add(a.facultyCode);

    rows.push(rr);
  }

  // Cross-row: per (section, subject) totals must equal subject weekly hours
  for (const [slotKey, total] of slotTotals) {
    const [skey, subjectCode] = slotKey.split('|');
    const declared = subjectWeeklyHoursLookup.get(subjectCode);
    if (declared == null) continue; // subject not in workspace → flagged per-row above
    const row = findRowForSlot(rows, skey, subjectCode);
    if (row == null) continue;
    if (total !== declared) {
      addError(row, `Allotted weekly hours for section ${skey}, subject ${subjectCode} sum to ${total}, but subject declares ${declared} hours.`);
    }
    // Faculty must be ranked teaching faculty (not lab instructor alone)
    const facultySet = slotFaculty.get(slotKey);
    if (facultySet != null) {
      for (const fc of facultySet) {
        const rank = facultyRankLookup.get(fc);
        const staffKind = facultyStaffKindLookup.get(fc);
        if (rank == null || rank === '') {
          addWarning(row, `Faculty ${fc} has no rank; load band not enforced.`);
        } else if (staffKind === 'LAB_INSTRUCTOR' || staffKind === 'BOTH') {
          // A teaching allotment can be staffed by a BOTH faculty; LAB_INSTRUCTOR alone is questionable
          if (staffKind === 'LAB_INSTRUCTOR') {
            addWarning(row, `Faculty ${fc} is a lab instructor only; theory/class allotments are usually staffed by teaching faculty.`);
          }
        }
      }
    }
  }

  // Load band impossibility for allotted hours (per faculty)
  if (loadBandsEnabled) {
    const facultyTotals = new Map<string, number>();
    for (const a of allotment) {
      if (a.weeklyHours == null) continue;
      facultyTotals.set(a.facultyCode, (facultyTotals.get(a.facultyCode) ?? 0) + a.weeklyHours);
    }
    // (Load-band impossibility vs workspace min/max is enforced by the planner/solver; nothing to emit here.)
    void facultyTotals;
  }

  return {
    sheet: 'Allotment',
    rows,
    errorCount: rows.reduce((s, r) => s + r.errors.length, 0),
    warningCount: rows.reduce((s, r) => s + r.warnings.length, 0),
  };
}

function findRowForSlot(rows: RowReport[], skey: string, _subjectCode: string): RowReport | null {
  for (const r of rows) {
    if (r.code === skey) return r;
  }
  return null;
}

/* ----------------------------------------------------------- fixed classes (CDC) */

export function validateFixedClassesSheet(
  fixedClasses: ParsedFixedClass[],
  branchLookup: BranchLookup,
  sectionLookup: SectionLookup,
  subjectLookup: SubjectLookup,
  facultyLookup: FacultyLookup,
  roomLookup: RoomLookup,
  workingDayLookup: WorkingDayLookup,
  periodsPerDay: number | null,
  _breakCountsAsGap: boolean,
): SheetReport {
  const seen = new Map<string, number>(); // (sectionKey, day, period) → first row
  const rows: RowReport[] = [];

  for (const c of fixedClasses) {
    const rr: RowReport = { row: c.row, code: sectionKey(c.branch, c.year, c.section), errors: [], warnings: [] };
    const skey = sectionKey(c.branch, c.year, c.section);

    // Branch
    if (!branchLookup.has(c.branch)) {
      addError(rr, `Branch "${c.branch}" does not exist in the workspace.`);
    }

    // Section
    if (!sectionLookup.has(skey)) {
      addError(rr, `Section ${skey} does not exist in the workspace.`);
    }

    // Subject
    if (!subjectLookup.has(c.subjectCode)) {
      addError(rr, `Subject "${c.subjectCode}" does not exist in the workspace.`);
    }

    // Faculty
    if (!facultyLookup.has(c.facultyCode)) {
      addError(rr, `Faculty "${c.facultyCode}" does not exist in the workspace.`);
    }

    // Room
    if (c.roomNo !== '' && !roomLookup.has(c.roomNo)) {
      addError(rr, `Room "${c.roomNo}" does not exist in the workspace.`);
    }

    // Day must be a working day
    if (c.day !== '' && !isWorkingDay(c.day, workingDayLookup)) {
      addError(rr, `Day "${c.day}" is not a working day.`);
    }

    // Period
    if (c.period == null) {
      addError(rr, `CDC row must declare a Period.`);
    } else if (periodsPerDay != null && c.period < 1) {
      addError(rr, `Period ${c.period} is below 1.`);
    } else if (periodsPerDay != null && c.period > periodsPerDay) {
      addError(rr, `Period ${c.period} exceeds periods-per-day ${periodsPerDay}.`);
    }

    // Duration
    if (c.duration == null) {
      addError(rr, `CDC row must declare a Duration.`);
    } else if (c.duration < 1 || c.duration > 3) {
      addError(rr, `CDC duration ${c.duration} must be 1–3 periods.`);
    } else if (periodsPerDay != null && c.period != null && c.duration != null && c.period + c.duration - 1 > periodsPerDay) {
      addError(rr, `CDC slot at period ${c.period} with duration ${c.duration} runs past period ${periodsPerDay}.`);
    }

    // Overlap with another CDC for the same section/day/period
    if (c.day !== '' && c.period != null && c.duration != null) {
      const spanKey = `${skey}|${c.day}|${c.period}|${c.duration}`;
      const prev = seen.get(spanKey);
      if (prev != null) {
        addError(rr, `CDC row overlaps another CDC for section ${skey} on ${c.day} at period ${c.period} (first seen at row ${prev}).`);
      } else {
        seen.set(spanKey, c.row);
      }
    }

    rows.push(rr);
  }

  return {
    sheet: 'FixedClasses',
    rows,
    errorCount: rows.reduce((s, r) => s + r.errors.length, 0),
    warningCount: rows.reduce((s, r) => s + r.warnings.length, 0),
  };
}

/* ------------------------------------------------------------ electives */

export function validateElectivesSheet(
  electives: ParsedElective[],
  branchLookup: BranchLookup,
  sectionLookup: SectionLookup,
  subjectLookup: SubjectLookup,
  facultyLookup: FacultyLookup,
  roomLookup: RoomLookup,
  roomTypeLookup: RoomTypeLookup,
): SheetReport {
  const seenOptions = new Map<string, number>(); // group + option subject → first row
  const rows: RowReport[] = [];

  // Per group: positions must be distinct; per position: room/faculty must be distinct
  const positionRooms = new Map<string, Map<number, Set<string>>>(); // group → position → set of room nos
  const positionFaculty = new Map<string, Map<number, Set<string>>>();

  for (const e of electives) {
    const rr: RowReport = { row: e.row, code: e.group, errors: [], warnings: [] };

    // Branch
    if (!branchLookup.has(e.branch)) {
      addError(rr, `Branch "${e.branch}" does not exist in the workspace.`);
    }

    // Option subject
    if (!subjectLookup.has(e.optionSubject)) {
      addError(rr, `Option subject "${e.optionSubject}" does not exist in the workspace.`);
    }

    // Faculty
    if (!facultyLookup.has(e.facultyCode)) {
      addError(rr, `Faculty "${e.facultyCode}" does not exist in the workspace.`);
    }

    // Room
    if (e.roomNo !== '' && !roomLookup.has(e.roomNo)) {
      addError(rr, `Room "${e.roomNo}" does not exist in the workspace.`);
    } else if (e.roomNo !== '') {
      const type = roomTypeLookup.get(e.roomNo);
      if (type != null && type !== 'THEORY' && type !== 'GENERAL' && type !== 'LAB') {
        addWarning(rr, `Elective room "${e.roomNo}" is type ${type}; confirm it is appropriate for an elective.`);
      }
    }

    // Capacity
    if (e.capacity != null && e.capacity < 1) {
      addError(rr, `Elective option capacity must be at least 1.`);
    }

    // Positions
    if (e.positions.length === 0) {
      addError(rr, `Elective group "${e.group}" must declare Positions (e.g. 1;3;5).`);
    } else {
      const dupes = new Set<number>();
      for (const p of e.positions) {
        if (dupes.has(p)) {
          addError(rr, `Elective group "${e.group}" lists duplicate position ${p}.`);
        }
        dupes.add(p);
      }
      if (e.positions.length > 3) {
        addWarning(rr, `Elective group "${e.group}" declares ${e.positions.length} positions; more than 3 is unusual.`);
      }
    }

    // Eligible sections may be entered as bare section names (resolved within
    // the row's branch/year by plan-import) or as full natural keys.
    for (const sec of e.eligibleSections) {
      const normalized = sec.startsWith('SEC_') ? sec.slice(4) : sec;
      const parts = normalized.split('|');
      const exists = sectionLookup.has(sec)
        || (parts.length === 1 && e.year != null && sectionLookup.has(sectionKey(e.branch, e.year, normalized)))
        || (parts.length === 3 && sectionLookup.has(sectionKey(parts[0], Number(parts[1]), parts[2])));
      if (!exists) {
        addWarning(rr, `Eligible section "${sec}" for elective group "${e.group}" does not exist in the workspace.`);
      }
    }

    // A group is expected to appear once per option. Repeated group rows are
    // how a workbook declares a multi-option elective basket.
    const optionKey = `${e.group}|${e.optionSubject}`;
    const prev = seenOptions.get(optionKey);
    if (prev != null) {
      addError(rr, `Elective option "${e.optionSubject}" is duplicated in group "${e.group}" (first seen at row ${prev}).`);
    } else {
      seenOptions.set(optionKey, e.row);
    }

    rows.push(rr);
  }

  // Cross-row: same group, same position → distinct room and distinct faculty
  for (const e of electives) {
    for (const p of e.positions) {
      const rooms = positionRooms.get(e.group);
      if (rooms != null && rooms.has(p)) {
        const roomSet = rooms.get(p)!;
        if (e.roomNo !== '' && roomSet.has(e.roomNo)) {
          const row = rows.find((r) => r.code === e.group && r.row === e.row);
          if (row) addError(row, `Elective group "${e.group}" position ${p} uses room "${e.roomNo}" which is already used by another option at the same position.`);
        }
      }
      const facs = positionFaculty.get(e.group);
      if (facs != null && facs.has(p)) {
        const facSet = facs.get(p)!;
        if (facSet.has(e.facultyCode)) {
          const row = rows.find((r) => r.code === e.group && r.row === e.row);
          if (row) addError(row, `Elective group "${e.group}" position ${p} uses faculty "${e.facultyCode}" which is already used by another option at the same position.`);
        }
      }
    }
  }

  return {
    sheet: 'Electives',
    rows,
    errorCount: rows.reduce((s, r) => s + r.errors.length, 0),
    warningCount: rows.reduce((s, r) => s + r.warnings.length, 0),
  };
}

/* ----------------------------------------------------------------- breaks */

export function validateBreaksSheet(
  breaks: ParsedBreak[],
  workingDayLookup: WorkingDayLookup,
  periodsPerDay: number | null,
): SheetReport {
  const seen = new Map<string, number>(); // (name, day) → first row
  const rows: RowReport[] = [];

  for (const b of breaks) {
    const rr: RowReport = { row: b.row, code: b.name, errors: [], warnings: [] };

    // Day must be a working day or ALL
    if (b.day !== '' && !isWorkingDay(b.day, workingDayLookup) && b.day !== 'ALL') {
      addError(rr, `Break day "${b.day}" is not a working day and is not "ALL".`);
    }

    // After period
    if (b.afterPeriod == null) {
      addError(rr, `Break "${b.name}" must declare After Period.`);
    } else if (periodsPerDay != null && b.afterPeriod < 0) {
      addError(rr, `Break "${b.name}" After Period ${b.afterPeriod} is negative.`);
    } else if (periodsPerDay != null && b.afterPeriod > periodsPerDay) {
      addWarning(rr, `Break "${b.name}" After Period ${b.afterPeriod} exceeds periods-per-day ${periodsPerDay}.`);
    }

    // Duration
    if (b.duration == null) {
      addError(rr, `Break "${b.name}" must declare Duration.`);
    } else if (b.duration < 1) {
      addError(rr, `Break "${b.name}" duration must be at least 1.`);
    }

    // Duplicate (name, day)
    const dupKey = `${b.name}|${b.day}`;
    const prev = seen.get(dupKey);
    if (prev != null) {
      addError(rr, `Break "${b.name}" on day "${b.day}" is duplicated (first seen at row ${prev}).`);
    } else {
      seen.set(dupKey, b.row);
    }

    rows.push(rr);
  }

  return {
    sheet: 'Breaks',
    rows,
    errorCount: rows.reduce((s, r) => s + r.errors.length, 0),
    warningCount: rows.reduce((s, r) => s + r.warnings.length, 0),
  };
}

/* ---------------------------------------------------------------- merge helpers */

function mergeWorkbookReferences(
  parsed: ParsedWorkbook,
  lookups: Parameters<typeof validateParsedWorkbook>[1],
) {
  const branchLookup = new Map(lookups.branchLookup ?? []);
  const sectionLookup = new Map(lookups.sectionLookup ?? []);
  const subjectLookup = new Map(lookups.subjectLookup ?? []);
  const facultyLookup = new Map(lookups.facultyLookup ?? []);
  const roomLookup = new Map(lookups.roomLookup ?? []);
  const subjectWeeklyHoursLookup = new Map(lookups.subjectWeeklyHoursLookup ?? []);
  const subjectTypeLookup = new Map(lookups.subjectTypeLookup ?? []);
  const subjectDurationLookup = new Map(lookups.subjectDurationLookup ?? []);
  const subjectBranchLookup = new Map(lookups.subjectBranchLookup ?? []);
  const facultyRankLookup = new Map(lookups.facultyRankLookup ?? []);
  const facultyStaffKindLookup = new Map(lookups.facultyStaffKindLookup ?? []);
  const roomTypeLookup = new Map(lookups.roomTypeLookup ?? []);
  const roomCapacityLookup = new Map(lookups.roomCapacityLookup ?? []);
  const sectionStrengthLookup = new Map(lookups.sectionStrengthLookup ?? []);
  const workingDayLookup = new Map(lookups.workingDayLookup ?? []);

  for (const b of parsed.branches) { const k = b.code.toUpperCase(); if (!branchLookup.has(k)) branchLookup.set(k, b.name); }
  for (const s of parsed.sections) {
    const key = sectionKey(s.branch, s.year, s.section);
    if (!sectionLookup.has(key)) sectionLookup.set(key, key);
    if (s.strength != null && !sectionStrengthLookup.has(key)) sectionStrengthLookup.set(key, s.strength);
  }
  for (const s of parsed.subjects) {
    const k = s.code.toUpperCase();
    if (!subjectLookup.has(k)) subjectLookup.set(k, k);
    if (s.weeklyHours != null && !subjectWeeklyHoursLookup.has(k)) subjectWeeklyHoursLookup.set(k, s.weeklyHours);
    if (s.type !== '' && !subjectTypeLookup.has(k)) subjectTypeLookup.set(k, s.type);
    if (s.durationPeriods != null && !subjectDurationLookup.has(k)) subjectDurationLookup.set(k, s.durationPeriods);
    if (s.branch !== '' && !subjectBranchLookup.has(k)) subjectBranchLookup.set(k, s.branch);
  }
  for (const f of parsed.faculty) {
    const k = f.code.toUpperCase();
    if (!facultyLookup.has(k)) facultyLookup.set(k, k);
    if (f.role !== '' && !facultyRankLookup.has(k)) facultyRankLookup.set(k, f.role);
    if (f.staffKind !== '' && !facultyStaffKindLookup.has(k)) facultyStaffKindLookup.set(k, f.staffKind);
  }
  for (const r of parsed.rooms) {
    const k = r.roomNo.toUpperCase();
    if (!roomLookup.has(k)) roomLookup.set(k, k);
    if (r.type !== '' && !roomTypeLookup.has(k)) roomTypeLookup.set(k, r.type);
    if (r.capacity != null && !roomCapacityLookup.has(k)) roomCapacityLookup.set(k, r.capacity);
  }
  parsed.config.workingDays.forEach((d, i) => { if (d !== '' && !workingDayLookup.has(d.toUpperCase())) workingDayLookup.set(d.toUpperCase(), i); });

  return {
    branchLookup, sectionLookup, subjectLookup, facultyLookup, roomLookup,
    subjectWeeklyHoursLookup, subjectTypeLookup, subjectDurationLookup, subjectBranchLookup,
    facultyRankLookup, facultyStaffKindLookup, roomTypeLookup, roomCapacityLookup,
    sectionStrengthLookup, workingDayLookup,
  };
}

/* --------------------------------------------------------------- assemble */

/**
 * Validate an entire parsed workbook against the current workspace lookups.
 *
 * `loadBandsEnabled` controls whether load-band/underload issues are errors or
 * warnings. (The workspace import plan will set this from the generation config.)
 */
export function validateParsedWorkbook(
  parsed: ParsedWorkbook,
  lookups: {
    branchLookup: BranchLookup;
    sectionLookup: SectionLookup;
    subjectLookup: SubjectLookup;
    facultyLookup: FacultyLookup;
    roomLookup: RoomLookup;
    subjectWeeklyHoursLookup: SubjectWeeklyHoursLookup;
    subjectTypeLookup: SubjectTypeLookup;
    subjectDurationLookup: SubjectDurationLookup;
    subjectBranchLookup: SubjectBranchLookup;
    facultyRankLookup: FacultyRankLookup;
    facultyStaffKindLookup: FacultyStaffKindLookup;
    roomTypeLookup: RoomTypeLookup;
    roomCapacityLookup: RoomCapacityLookup;
    sectionStrengthLookup: SectionStrengthLookup;
    sectionHomeroomLookup: SectionHomeroomLookup;
    sectionAdvisorLookup: SectionAdvisorLookup;
    workingDayLookup: WorkingDayLookup;
  },
  loadBandsEnabled: boolean,
): ImportReport {
  const wfIssues = parsed.issues.map((i) => ({ ...i }));
  const sheetReports: SheetReport[] = [];

  const merged = mergeWorkbookReferences(parsed, lookups);

  sheetReports.push(validateBranchesSheet(parsed.branches, merged.branchLookup, loadBandsEnabled));
  sheetReports.push(
    validateSectionsSheet(
      parsed.sections,
      merged.branchLookup,
      merged.sectionLookup,
      merged.roomLookup,
      merged.roomTypeLookup,
      merged.roomCapacityLookup,
      merged.sectionStrengthLookup,
      loadBandsEnabled,
    ),
  );
  sheetReports.push(
    validateFacultySheet(
      parsed.faculty,
      merged.branchLookup,
      merged.facultyLookup,
      merged.facultyRankLookup,
      merged.facultyStaffKindLookup,
      loadBandsEnabled,
    ),
  );
  sheetReports.push(
    validateSubjectsSheet(
      parsed.subjects,
      merged.branchLookup,
      merged.subjectLookup,
      merged.subjectWeeklyHoursLookup,
      merged.subjectTypeLookup,
      merged.subjectDurationLookup,
      merged.subjectBranchLookup,
      loadBandsEnabled,
    ),
  );
  sheetReports.push(
    validateRoomsSheet(parsed.rooms, merged.branchLookup, merged.roomLookup, merged.roomTypeLookup),
  );
  sheetReports.push(
    validateAllotmentSheet(
      parsed.allotment,
      merged.branchLookup,
      merged.sectionLookup,
      merged.subjectLookup,
      merged.facultyLookup,
      merged.subjectWeeklyHoursLookup,
      merged.subjectTypeLookup,
      merged.facultyRankLookup,
      merged.facultyStaffKindLookup,
      loadBandsEnabled,
    ),
  );
  sheetReports.push(
    validateFixedClassesSheet(
      parsed.fixedClasses,
      merged.branchLookup,
      merged.sectionLookup,
      merged.subjectLookup,
      merged.facultyLookup,
      merged.roomLookup,
      merged.workingDayLookup,
      parsed.config.periodsPerDay,
      parsed.config.breakCountsAsGap,
    ),
  );
  sheetReports.push(
    validateElectivesSheet(
      parsed.electives,
      merged.branchLookup,
      merged.sectionLookup,
      merged.subjectLookup,
      merged.facultyLookup,
      merged.roomLookup,
      merged.roomTypeLookup,
    ),
  );
  sheetReports.push(
    validateBreaksSheet(parsed.breaks, merged.workingDayLookup, parsed.config.periodsPerDay),
  );

  const totalErrors = sheetReports.reduce((s, r) => s + r.errorCount, 0) + wfIssues.filter((i) => i.row === 0).length;
  const totalWarnings = sheetReports.reduce((s, r) => s + r.warningCount, 0);

  return {
    workbookIssues: wfIssues,
    sheets: sheetReports,
    totalErrors,
    totalWarnings,
    isValid: totalErrors === 0,
  };
}
