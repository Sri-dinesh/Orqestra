/**
 * Import planner for the allotment workbook.
 *
 * Takes a `ParsedWorkbook` (workbook-native) plus the *current* workspace state
 * and builds a merge/upsert-by-code import plan. The plan is a pure data
 * structure; applying it to the store is done by `applyImportPlan` (in the
 * store actions / allotment-import-service layer).
 *
 * Merge/upsert semantics (default per 8.3):
 * - Departments/Branches: upsert by branch code. A branch in the workbook that
 *   does not exist in the workspace is created (as a department if the workspace
 *   is branch-per-department, else as a branch record  here we keep it
 *   department-shaped because the rest of the system is department-scoped).
 * - Sections: upsert by natural key (branch|year|section).
 * - Subjects: upsert by subject code (institution-wide).
 * - Faculty: upsert by faculty code (institution-wide).
 * - Rooms: upsert by room no (institution-wide).
 * - Breaks: upsert by (name, day).
 * - Teaching Allotments: upsert by (sectionKey, subjectCode, facultyCode).
 * - Fixed Sessions (CDC): upsert by (sectionKey, day, period, subjectCode).
 * - Elective Groups: upsert by group name; options upsert by (groupId, subjectCode).
 *
 * Where the workbook row wants to UPDATE an existing record, the plan lists the
 * intended merged fields. Where it wants to CREATE, it lists the new record.
 * Where it is SKIP (no change), it is omitted. CONFLICT rows are surfaced when
 * the workbook tries to change an immutable or conflicting identity (rare; most
 * conflicts are validation-time, not plan-time).
 *
 * Reference resolution:
 * - Homeroom room no  roomId where a matching room exists in the workspace.
 * - Advisor code  facultyId where a matching faculty exists in the workspace.
 * - Codes are uppercased and trimmed; matching is by string equality.
 *
 * The planner does NOT validate  that is `validate-allotment`'s job. The plan
 * may still contain unresolved references; those are handled by the planner as
 * " Unresolved" annotations and surfaced in the UI, and hard validation errors
 * block import.
 */

import type { ParsedWorkbook, ParsedElective } from './parse-allotment';

/* ----------------------------------------------------------- build lookups */

/** Build a branch-code  workspace-department-id map from current workspace departments. */
export function branchToDepartmentIdMap(departments: { code: string; id: string }[]): Map<string, string | undefined> {
  const m = new Map<string, string | undefined>();
  for (const d of departments) m.set(d.code.toUpperCase(), d.id);
  return m;
}

/** Build a section natural-key  workspace section-id map. */
export function sectionLookupMap(sections: { id: string; departmentId: string; name: string; year: number; semester: number; roomNo?: string | null; classAdvisor?: string | null }[]): Map<string, string | undefined> {
  const m = new Map<string, string | undefined>();
  for (const s of sections) {
    const key = `${s.departmentId}|${s.year}|${s.name}`;
    m.set(key, s.id);
  }
  return m;
}

/** Build a subject-code  workspace subject-id map (institution-wide). */
export function subjectLookupMap(subjects: { code: string; id: string }[]): Map<string, string | undefined> {
  const m = new Map<string, string | undefined>();
  for (const s of subjects) m.set(s.code.toUpperCase(), s.id);
  return m;
}

/** Build a faculty-code  workspace faculty-id map (institution-wide). */
export function facultyLookupMap(faculty: { facultyCode: string; id: string }[]): Map<string, string | undefined> {
  const m = new Map<string, string | undefined>();
  for (const f of faculty) m.set(f.facultyCode.toUpperCase(), f.id);
  return m;
}

/** Build a room-code  workspace room-id map (institution-wide). */
export function roomLookupMap(rooms: { code: string; id: string }[]): Map<string, string | undefined> {
  const m = new Map<string, string | undefined>();
  for (const r of rooms) m.set(r.code.toUpperCase(), r.id);
  return m;
}

/** Build a (name, day)  workspace break-id map. */
export function breakLookupMap(breaks: { name: string; dayIndex: number | null; id: string }[]): Map<string, string | undefined> {
  const m = new Map<string, string | undefined>();
  for (const b of breaks) {
    const day = b.dayIndex == null ? 'ALL' : String(b.dayIndex);
    m.set(`${b.name}|${day}`, b.id);
  }
  return m;
}

/** Build a (sectionKey, subjectCode, facultyCode)  workspace allotment-id map. */
export function allotmentLookupMap(allotments: { id: string; sectionId: string; subjectId: string; facultyId: string }[]): Map<string, string | undefined> {
  const m = new Map<string, string | undefined>();
  for (const a of allotments) {
    m.set(`${a.sectionId}|${a.subjectId}|${a.facultyId}`, a.id);
  }
  return m;
}

/** Build a (sectionKey, day, period, subjectCode)  workspace fixed-session-id map. */
export function fixedSessionLookupMap(fixedSessions: { id: string; sectionId: string; dayIndex: number; startPeriod: number; subjectId: string }[]): Map<string, string | undefined> {
  const m = new Map<string, string | undefined>();
  for (const f of fixedSessions) {
    m.set(`${f.sectionId}|${f.dayIndex}|${f.startPeriod}|${f.subjectId}`, f.id);
  }
  return m;
}

/** Build an elective-group-name  workspace elective-group-id map. */
export function electiveGroupLookupMap(groups: { name: string; id: string }[]): Map<string, string | undefined> {
  const m = new Map<string, string | undefined>();
  for (const g of groups) m.set(g.name.toUpperCase(), g.id);
  return m;
}

/** Build a (groupId, subjectCode)  workspace elective-option-id map. */
export function electiveOptionLookupMap(options: { id: string; groupId: string; subjectId: string }[]): Map<string, string | undefined> {
  const m = new Map<string, string | undefined>();
  for (const o of options) {
    m.set(`${o.groupId}|${o.subjectId}`, o.id);
  }
  return m;
}

/* ----------------------------------------------------------- section key helpers */

function sectionKey(branch: string, year: number | null, section: string): string {
  const y = year == null ? '?' : String(year);
  return `${branch}|${y}|${section}`;
}

/* --------------------------------------------------------- planner types */

export type PlanAction = 'CREATE' | 'UPDATE' | 'SKIP' | 'CONFLICT';

export interface PlannerEntry {
  action: PlanAction;
  parseRow: number; // Excel row number for diagnostics
  workspaceId: string | null; // existing id if UPDATE/CONFLICT, null if CREATE
  payload: Record<string, unknown>; // the merged record (or delta for UPDATE)
  note: string; // human reason for the action
}

export interface DepartmentPlanEntry extends PlannerEntry {
  kind: 'department';
}

export interface SectionPlanEntry extends PlannerEntry {
  kind: 'section';
  unresolvedHomeroom: boolean;
  homeroomRoomId: string | null;
  unresolvedAdvisor: boolean;
  advisorFacultyId: string | null;
}

export interface SubjectPlanEntry extends PlannerEntry {
  kind: 'subject';
}

export interface FacultyPlanEntry extends PlannerEntry {
  kind: 'faculty';
}

export interface RoomPlanEntry extends PlannerEntry {
  payload: {
    code: string;
    name: string;
    type: string | null | undefined;
    capacity: number;
    departmentId: string | null | undefined;
  };
}

/** Plan entry for an elective group. */

export interface ElectiveGroupPlanEntry extends PlannerEntry {
  payload: {
    name: string;
    departmentId: string | null | undefined;
    year: number;
    semester: number;
    sectionsEligible: string[] | null | undefined;
    slotPositions: number[] | null | undefined;
    options: ParsedElective[] | null | undefined;
  };
}

/** Plan entry for an elective option. */

export interface ElectiveOptionPlanEntry extends PlannerEntry {
  payload: {
    groupName: string | null | undefined;
    subjectId: string;
    facultyId: string;
    roomId: string | null | undefined;
    /** Workbook room number, for apply-time resolution when roomId is a placeholder. */
    roomNo?: string;
    capacity: number;
  };
}

/** Plan entry for a section. */

export interface SectionPlanEntry extends PlannerEntry {
  payload: {
    departmentId: string;
    name: string;
    year: number;
    semester: number;
    studentCount: number;
    subjectRequirements: import('@/domain/models').SubjectRequirement[] | null | undefined;
    roomId: string | null | undefined;
    roomBindingMode: import('@/domain/enums').RoomBindingMode | null | undefined;
    classAdvisorFacultyId: string | null | undefined;
    roomNo: string | null | undefined;
    classAdvisor: string | null | undefined;
    labBatches: import('@/domain/models').LabBatch[] | null | undefined;
    isFinalYear: boolean | null | undefined;
  };
}

export interface RoomPlanEntry extends PlannerEntry {
  kind: 'room';
}

export interface BreakPlanEntry extends PlannerEntry {
  kind: 'break';
}

export interface AllotmentPlanEntry extends PlannerEntry {
  kind: 'allotment';
}

export interface FixedSessionPlanEntry extends PlannerEntry {
  kind: 'fixedSession';
}

export interface ElectiveGroupPlanEntry extends PlannerEntry {
  kind: 'electiveGroup';
}

export interface ElectiveOptionPlanEntry extends PlannerEntry {
  kind: 'electiveOption';
}

export type AnyPlanEntry =
  | DepartmentPlanEntry
  | SectionPlanEntry
  | SubjectPlanEntry
  | FacultyPlanEntry
  | RoomPlanEntry
  | BreakPlanEntry
  | AllotmentPlanEntry
  | FixedSessionPlanEntry
  | ElectiveGroupPlanEntry
  | ElectiveOptionPlanEntry;

export interface ImportPlan {
  wholesomeVersion: string; // template version used
  term: string;
  config: Record<string, unknown>;
  departments: DepartmentPlanEntry[];
    sections: SectionPlanEntry[];

  subjects: SubjectPlanEntry[];

  faculty: FacultyPlanEntry[];

  rooms: RoomPlanEntry[];

  breaks: BreakPlanEntry[];
  allotments: AllotmentPlanEntry[];
  fixedSessions: FixedSessionPlanEntry[];
  electiveGroups: ElectiveGroupPlanEntry[];
  electiveOptions: ElectiveOptionPlanEntry[];
  unresolvedAdvisors: string[]; // advisor codes that could not be mapped
  unresolvedHomerooms: string[]; // homeroom room nos that could not be mapped
  summary: {
    departmentsCreated: number;
    departmentsUpdated: number;
    sectionsCreated: number;
    sectionsUpdated: number;
    subjectsCreated: number;
    subjectsUpdated: number;
    facultyCreated: number;
    facultyUpdated: number;
    roomsCreated: number;
    roomsUpdated: number;
    breaksCreated: number;
    breaksUpdated: number;
    allotmentsCreated: number;
    allotmentsUpdated: number;
    fixedSessionsCreated: number;
    fixedSessionsUpdated: number;
    electiveGroupsCreated: number;
    electiveGroupsUpdated: number;
    electiveOptionsCreated: number;
    electiveOptionsUpdated: number;
  };
}

/* --------------------------------------------------------- planner implementation */

export function buildImportPlan(parsed: ParsedWorkbook, workspace: {
  departments: { code: string; id: string; name: string }[];
  sections: { id: string; departmentId: string; name: string; year: number; semester: number; roomNo?: string | null; classAdvisor?: string | null; studentCount: number; active: boolean; roomId?: string | null; roomBindingMode?: string; classAdvisorFacultyId?: string | null; labBatches?: { id: string; name: string; studentCount: number }[]; isFinalYear?: boolean }[];
  subjects: { code: string; id: string; name: string; type: string; courseCode?: string; sessionsPerWeek: number; durationPeriods: number; active: boolean; batchMode?: string; labBatchesPerSection?: number; labInstructorIds?: string[]; isElective?: boolean; electiveGroupId?: string | null; preferredRoomIds?: string[] }[];
  faculty: { facultyCode: string; id: string; name: string; rank?: string | null; staffKind?: string; active: boolean; minPeriodsPerWeek?: number | null; maxPeriodsPerWeek?: number | null; maxPeriodsPerDay?: number | null; isHod?: boolean; isPrincipal?: boolean; availabilityMode?: string; blockFirstPeriod?: boolean }[];
  rooms: { code: string; id: string; name: string; type: string; capacity: number; active: boolean }[];
  breaks: { name: string; dayIndex: number | null; id: string; durationPeriods: number; startTime?: string; endTime?: string }[];
  allotments: { id: string; sectionId: string; subjectId: string; facultyId: string; weeklyHours: number; isPrimary: boolean; locked: boolean }[];
  fixedSessions: { id: string; sectionId: string; subjectId: string; facultyId: string; roomId: string | null; dayIndex: number; startPeriod: number; durationPeriods: number; note?: string }[];
  electiveGroups: { id: string; name: string; year: number; semester: number; slotPositions: number[]; options?: { id: string; subjectId: string; facultyId: string; roomId: string | null; capacity: number }[] }[];
}): ImportPlan {
  const branchToDeptId = branchToDepartmentIdMap(workspace.departments);
  const departmentCodeById = new Map(workspace.departments.map((department) => [department.id, department.code.toUpperCase()]));
  const secLookup = sectionLookupMap(
    workspace.sections.map((s) => ({ id: s.id, departmentId: departmentCodeById.get(s.departmentId) ?? s.departmentId, name: s.name, year: s.year, semester: s.semester, roomNo: s.roomNo, classAdvisor: s.classAdvisor })),
  );
  const subjLookup = subjectLookupMap(workspace.subjects.map((s) => ({ code: s.code, id: s.id })));
  const facLookup = facultyLookupMap(workspace.faculty.map((f) => ({ facultyCode: f.facultyCode, id: f.id })));
  const roomLookup = roomLookupMap(workspace.rooms.map((r) => ({ code: r.code, id: r.id })));
  const breakLookup = breakLookupMap(workspace.breaks.map((b) => ({ name: b.name, dayIndex: b.dayIndex, id: b.id })));
  const allotLookup = allotmentLookupMap(workspace.allotments.map((a) => ({ id: a.id, sectionId: a.sectionId, subjectId: a.subjectId, facultyId: a.facultyId })));
  const fixedLookup = fixedSessionLookupMap(workspace.fixedSessions.map((f) => ({ id: f.id, sectionId: f.sectionId, dayIndex: f.dayIndex, startPeriod: f.startPeriod, subjectId: f.subjectId })));
  const electGroupLookup = electiveGroupLookupMap(workspace.electiveGroups.map((g) => ({ name: g.name, id: g.id })));
  const electOptLookup = electiveOptionLookupMap(
    workspace.electiveGroups.flatMap((g) => (g.options ?? []).map((o) => ({ id: o.id, groupId: g.id, subjectId: o.subjectId }))),
  );

  const unresolvedAdvisors: string[] = [];
  const unresolvedHomerooms: string[] = [];

  const departments: DepartmentPlanEntry[] = [];
  const sections: SectionPlanEntry[] = [];
  const subjects: SubjectPlanEntry[] = [];
  const faculty: FacultyPlanEntry[] = [];
  const rooms: RoomPlanEntry[] = [];
  const breaks: BreakPlanEntry[] = [];
  const allotments: AllotmentPlanEntry[] = [];
  const fixedSessions: FixedSessionPlanEntry[] = [];
  const electiveGroups: ElectiveGroupPlanEntry[] = [];
  const electiveOptions: ElectiveOptionPlanEntry[] = [];

  /* ---------- Departments / Branches ---------- */

  for (const b of parsed.branches) {
    const branchCode = b.code;
    const existingDeptId = branchToDeptId.get(branchCode);
    if (existingDeptId != null) {
      // Update: merge name only (the workbook carries branch name; other dept fields are unchanged)
      const existing = workspace.departments.find((d) => d.id === existingDeptId);
      departments.push({
        action: 'UPDATE',
        parseRow: b.row,
        workspaceId: existingDeptId,
        payload: { name: (b.name || existing?.name) ?? '' },
        note: `Branch "${branchCode}" exists  update name.`,
        kind: 'department',
      });
    } else {
      // Create a new department for this branch. Use branch code as the department code.
      const deptCode = branchCode;
      departments.push({
        action: 'CREATE',
        parseRow: b.row,
        workspaceId: null,
        payload: {
          code: deptCode,
          name: b.name || deptCode,
          workingDays: parsed.config.workingDays,
          periodsPerDay: parsed.config.periodsPerDay ?? 7,
        },
        note: `Branch "${branchCode}" is new  create department.`,
        kind: 'department',
      });
    }
  }

  /* ---------- Sections ---------- */

  for (const s of parsed.sections) {
    const key = sectionKey(s.branch, s.year, s.section);
    const existingSecId = secLookup.get(key);
    const homeroomRoomNo = s.homeroomRoomNo.trim();
    const homeroomRoomId = homeroomRoomNo !== '' ? roomLookup.get(homeroomRoomNo) ?? null : null;
    const advisorCode = s.advisorCode;
    const advisorFacultyId = advisorCode !== '' ? facLookup.get(advisorCode) ?? null : null;

    const wbRoomExists = homeroomRoomNo !== '' && parsed.rooms.some((r) => r.roomNo.toUpperCase() === homeroomRoomNo.toUpperCase());
    const wbFacultyExists = advisorCode !== '' && parsed.faculty.some((f) => f.code.toUpperCase() === advisorCode.toUpperCase());
    if (homeroomRoomNo !== '' && homeroomRoomId == null && !wbRoomExists) {
      unresolvedHomerooms.push(homeroomRoomNo);
    }
    if (advisorCode !== '' && advisorFacultyId == null && !wbFacultyExists) {
      unresolvedAdvisors.push(advisorCode);
    }

    if (existingSecId != null) {
      // Update existing section. Merge: name, year, semester, studentCount, homeroom/advisor links, lab batches, final-year.
      const existing = workspace.sections.find((x) => x.id === existingSecId);
      const newLabBatches = s.labBatches.length > 0 ? s.labBatches.map((b) => ({ name: b.name, studentCount: b.studentCount })) : existing?.labBatches ?? [];
      sections.push({
        action: 'UPDATE',
        parseRow: s.row,
        workspaceId: existingSecId,
        payload: {
          name: s.section,
          year: s.year ?? existing?.year ?? 1,
          semester: s.semester ?? existing?.semester ?? 1,
          studentCount: s.strength ?? existing?.studentCount ?? 0,
          roomId: homeroomRoomId,
          roomBindingMode: homeroomRoomId != null || wbRoomExists ? 'FIXED_HOMEROOM' : (existing?.roomBindingMode ?? 'AUTO') as import('@/domain/enums').RoomBindingMode,
          classAdvisorFacultyId: advisorFacultyId,
          labBatches: newLabBatches as import('@/domain/models').LabBatch[],
          isFinalYear: s.finalYear,
        } as unknown as import('./plan-import').SectionPlanEntry['payload'],
        note: `Section ${key} exists  update fields and resolve homeroom/advisor.`,
        kind: 'section',
        unresolvedHomeroom: homeroomRoomId == null && homeroomRoomNo !== '',
        homeroomRoomId,
        unresolvedAdvisor: advisorFacultyId == null && advisorCode !== '',
        advisorFacultyId,
      });
    } else {
      // Create section. departmentId = the branch's department id (may be newly created above).
      const deptId = branchToDeptId.get(s.branch) ?? `DEPT_${s.branch}`;
      const newLabBatches = s.labBatches.map((b) => ({ name: b.name, studentCount: b.studentCount }));
      sections.push({
        action: 'CREATE',
        parseRow: s.row,
        workspaceId: null,
        payload: {
          departmentId: deptId,
          name: s.section,
          year: s.year ?? 1,
          semester: s.semester ?? 1,
          studentCount: s.strength ?? 0,
          roomId: homeroomRoomId,
          roomBindingMode: homeroomRoomId != null || wbRoomExists ? 'FIXED_HOMEROOM' : 'AUTO' as import('@/domain/enums').RoomBindingMode,
          classAdvisorFacultyId: advisorFacultyId,
          roomNo: homeroomRoomNo,
          classAdvisor: advisorCode,
          labBatches: newLabBatches as import('@/domain/models').LabBatch[],
          isFinalYear: s.finalYear,
          subjectRequirements: [] as import('@/domain/models').SubjectRequirement[],
        },
        note: `Section ${key} is new  create section.`,
        kind: 'section',
        unresolvedHomeroom: homeroomRoomId == null && homeroomRoomNo !== '',
        homeroomRoomId,
        unresolvedAdvisor: advisorFacultyId == null && advisorCode !== '',
        advisorFacultyId,
      });
    }
  }

  /* ---------- Subjects ---------- */

  for (const s of parsed.subjects) {
    const existingSubId = subjLookup.get(s.code);
    if (existingSubId != null) {
      const existing = workspace.subjects.find((x) => x.id === existingSubId);
      subjects.push({
        action: 'UPDATE',
        parseRow: s.row,
        workspaceId: existingSubId,
        payload: {
          name: (s.title || existing?.name) ?? '',
          type: (s.type || existing?.type) ?? 'THEORY',
          courseCode: (s.courseCode || existing?.courseCode) ?? undefined,
          sessionsPerWeek: s.weeklyHours ?? existing?.sessionsPerWeek ?? 0,
          durationPeriods: s.durationPeriods ?? existing?.durationPeriods ?? 1,
          active: true,
          batchMode: s.type === 'LAB' ? (s.labMode === 'SEQUENTIAL' ? 'SEQUENTIAL' : 'PARALLEL') : existing?.batchMode ?? undefined,
          labBatchesPerSection: s.type === 'LAB' ? (s.batchesPerSection ?? 2) : existing?.labBatchesPerSection ?? undefined,
          labInstructorIds: s.type === 'LAB' ? (s.labMode === 'SEQUENTIAL' || s.labMode === 'PARALLEL' ? [] : undefined) : existing?.labInstructorIds ?? undefined,
          isElective: s.type === 'ELECTIVE' || s.electiveGroup !== '' ? true : existing?.isElective ?? undefined,
          electiveGroupId: s.electiveGroup !== '' ? s.electiveGroup : (existing?.electiveGroupId ?? null),
          preferredRoomIds: existing?.preferredRoomIds ?? undefined,
        },
        note: `Subject "${s.code}" exists  update fields.`,
        kind: 'subject',
      });
    } else {
      subjects.push({
        action: 'CREATE',
        parseRow: s.row,
        workspaceId: null,
        payload: {
          code: s.code,
          name: s.title || s.code,
          type: s.type || 'THEORY',
          courseCode: s.courseCode || undefined,
          sessionsPerWeek: s.weeklyHours ?? 0,
          durationPeriods: s.durationPeriods ?? 1,
          departmentId: branchToDeptId.get(s.branch) ?? `DEPT_${s.branch}`,
          eligibleFacultyIds: [],
          eligibleSectionIds: [],
          active: true,
          batchMode: s.type === 'LAB' && s.labMode !== '' ? (s.labMode === 'SEQUENTIAL' ? 'SEQUENTIAL' : 'PARALLEL') : undefined,
          labBatchesPerSection: s.type === 'LAB' ? (s.batchesPerSection ?? 2) : undefined,
          isElective: s.type === 'ELECTIVE' || s.electiveGroup !== '' ? true : undefined,
          electiveGroupId: s.electiveGroup !== '' ? s.electiveGroup : null,
        },
        note: `Subject "${s.code}" is new  create subject.`,
        kind: 'subject',
      });
    }
  }

  /* ---------- Faculty ---------- */

  for (const f of parsed.faculty) {
    const existingFacId = facLookup.get(f.code);
    const rank = f.role === 'HOD' ? 'PROFESSOR' : f.role === 'PRINCIPAL' ? 'PROFESSOR' : f.role === 'ASSOCIATE_PROFESSOR' ? 'ASSOCIATE_PROFESSOR' : f.role === 'ASSISTANT_PROFESSOR' ? 'ASSISTANT_PROFESSOR' : (f.role === 'PROFESSOR' ? 'PROFESSOR' : null);
    const staffKind = f.staffKind === '' ? 'TEACHING' : f.staffKind;

    if (existingFacId != null) {
      const existing = workspace.faculty.find((x) => x.id === existingFacId);
      faculty.push({
        action: 'UPDATE',
        parseRow: f.row,
        workspaceId: existingFacId,
        payload: {
          name: (f.name || existing?.name) ?? '',
          rank: rank ?? existing?.rank ?? null,
          staffKind: staffKind,
          active: true,
          minPeriodsPerWeek: f.minLoadWeek ?? existing?.minPeriodsPerWeek ?? null,
          maxPeriodsPerWeek: f.maxLoadWeek ?? existing?.maxPeriodsPerWeek ?? null,
          maxPeriodsPerDay: f.maxPeriodsDay ?? existing?.maxPeriodsPerDay ?? null,
          isHod: f.role === 'HOD' || (f.role === '' && (existing?.isHod ?? false)),
          isPrincipal: f.role === 'PRINCIPAL' || (f.role === '' && (existing?.isPrincipal ?? false)),
          blockFirstPeriod: (f.role === 'HOD' || f.role === 'PRINCIPAL' || f.role === 'PROFESSOR') || (existing?.blockFirstPeriod ?? false),
          availabilityMode: existing?.availabilityMode ?? 'WINDOWS',
        },
        note: `Faculty "${f.code}" exists  update fields and role-derived flags.`,
        kind: 'faculty',
      });
    } else {
      faculty.push({
        action: 'CREATE',
        parseRow: f.row,
        workspaceId: null,
        payload: {
          facultyCode: f.code,
          name: f.name || f.code,
          rank: rank,
          staffKind: staffKind,
          active: true,
          minPeriodsPerWeek: f.minLoadWeek ?? null,
          maxPeriodsPerWeek: f.maxLoadWeek ?? null,
          maxPeriodsPerDay: f.maxPeriodsDay ?? null,
          isHod: f.role === 'HOD',
          isPrincipal: f.role === 'PRINCIPAL',
          blockFirstPeriod: f.role === 'HOD' || f.role === 'PRINCIPAL',
          availabilityMode: 'WINDOWS',
          departmentId: f.branches[0] != null ? `DEPT_${f.branches[0]}` : undefined,
          departmentIds: f.branches.map((b) => `DEPT_${b}`),
        },
        note: `Faculty "${f.code}" is new  create faculty.`,
        kind: 'faculty',
      });
    }
  }

  /* ---------- Rooms ---------- */

  for (const r of parsed.rooms) {
    const existingRoomId = roomLookup.get(r.roomNo);
    if (existingRoomId != null) {
      const existing = workspace.rooms.find((x) => x.id === existingRoomId);
      rooms.push({
        action: 'UPDATE',
        parseRow: r.row,
        workspaceId: existingRoomId,
        payload: {
          name: (r.name || existing?.name) ?? r.roomNo,
          type: (r.type || existing?.type) ?? 'GENERAL',
          capacity: r.capacity ?? existing?.capacity ?? 30,
        } as unknown as import('./plan-import').RoomPlanEntry['payload'],
        note: `Room "${r.roomNo}" exists  update fields.`,
        kind: 'room',
      });
    } else {
      rooms.push({
        action: 'CREATE',
        parseRow: r.row,
        workspaceId: null,
        payload: {
          code: r.roomNo,
          name: r.name || r.roomNo,
          type: r.type || 'GENERAL',
          capacity: r.capacity ?? 30,
          departmentId: r.owningBranch !== '' ? `DEPT_${r.owningBranch}` : undefined,
        },
        note: `Room "${r.roomNo}" is new  create room.`,
        kind: 'room',
      });
    }
  }

  /* ---------- Breaks ---------- */

  for (const b of parsed.breaks) {
    const dayIndex = b.day === 'ALL' ? null : (parsed.config.workingDays.indexOf(b.day) ?? null);
    const lookupKey = `${b.name}|${b.day}`;
    const existingBreakId = breakLookup.get(lookupKey);
    if (existingBreakId != null) {
      breaks.push({
        action: 'UPDATE',
        parseRow: b.row,
        workspaceId: existingBreakId,
        payload: {
          name: b.name,
          dayIndex: dayIndex,
          startPeriod: b.afterPeriod ?? 0,
          durationPeriods: b.duration ?? 1,
        },
        note: `Break "${b.name}" (${b.day}) exists  update fields.`,
        kind: 'break',
      });
    } else {
      breaks.push({
        action: 'CREATE',
        parseRow: b.row,
        workspaceId: null,
        payload: {
          name: b.name,
          dayIndex: dayIndex,
          startPeriod: b.afterPeriod ?? 0,
          durationPeriods: b.duration ?? 1,
        },
        note: `Break "${b.name}" (${b.day}) is new  create break.`,
        kind: 'break',
      });
    }
  }

  /* ---------- Teaching Allotments ---------- */

  for (const a of parsed.allotment) {
    const skey = sectionKey(a.branch, a.year, a.section);
    const existingSecId = secLookup.get(skey);
    const existingSubId = subjLookup.get(a.subjectCode);
    const existingFacId = facLookup.get(a.facultyCode);
    const sectionId = existingSecId ?? `SEC_${skey}`;
    const subjectId = existingSubId ?? `SUB_${a.subjectCode}`;
    const facultyId = existingFacId ?? `FAC_${a.facultyCode}`;
    const allotKey = `${skey}|${a.subjectCode}|${a.facultyCode}`;
    const existingAllotId = allotLookup.get(allotKey);
    if (existingAllotId != null) {
      allotments.push({
        action: 'UPDATE',
        parseRow: a.row,
        workspaceId: existingAllotId,
        payload: {
          sectionId,
          subjectId,
          facultyId,
          weeklyHours: a.weeklyHours ?? 0,
          isPrimary: a.primary,
          locked: a.locked,
        },
        note: `Allotment ${allotKey} exists  update hours/lock flags.`,
        kind: 'allotment',
      });
    } else {
      allotments.push({
        action: 'CREATE',
        parseRow: a.row,
        workspaceId: null,
        payload: {
          sectionId,
          subjectId,
          facultyId,
          weeklyHours: a.weeklyHours ?? 0,
          isPrimary: a.primary,
          locked: a.locked,
        },
        note: `Allotment ${allotKey} is new  create allotment.`,
        kind: 'allotment',
      });
    }
  }

  /* ---------- Fixed Sessions (CDC) ---------- */

  for (const c of parsed.fixedClasses) {
    const skey = sectionKey(c.branch, c.year, c.section);
    const existingSecId = secLookup.get(skey);
    const existingSubId = subjLookup.get(c.subjectCode);
    const existingFacId = facLookup.get(c.facultyCode);
    const existingRoomId = c.roomNo !== '' ? roomLookup.get(c.roomNo) ?? null : null;
    const sectionId = existingSecId ?? `SEC_${skey}`;
    const subjectId = existingSubId ?? `SUB_${c.subjectCode}`;
    const facultyId = existingFacId ?? `FAC_${c.facultyCode}`;
    const dayIndex = c.day !== '' ? (parsed.config.workingDays.indexOf(c.day) ?? null) : null;
    // Workbook PERIOD is 1-based; store the canonical 0-based teaching index.
    const startPeriod = Math.max(0, (c.period ?? 1) - 1);
    const fixedKey = `${skey}|${c.day}|${c.period}|${c.subjectCode}`;
    const existingFixedId = fixedLookup.get(fixedKey);
    if (existingFixedId != null) {
      fixedSessions.push({
        action: 'UPDATE',
        parseRow: c.row,
        workspaceId: existingFixedId,
        payload: {
          sectionId,
          subjectId,
          facultyId,
          roomId: existingRoomId,
          roomNo: c.roomNo,
          dayIndex: dayIndex ?? 0,
          startPeriod: startPeriod,
          durationPeriods: c.duration ?? 1,
          note: c.note || undefined,
        },
        note: `CDC ${fixedKey} exists  update fields.`,
        kind: 'fixedSession',
      });
    } else {
      fixedSessions.push({
        action: 'CREATE',
        parseRow: c.row,
        workspaceId: null,
        payload: {
          sectionId,
          subjectId,
          facultyId,
          roomId: existingRoomId,
          roomNo: c.roomNo,
          dayIndex: dayIndex ?? 0,
          startPeriod: startPeriod,
          durationPeriods: c.duration ?? 1,
          note: c.note || undefined,
          kind: 'CDC',
        },
        note: `CDC ${fixedKey} is new  create fixed session.`,
        kind: 'fixedSession',
      });
    }
  }

  /* ---------- Elective Groups + Options ---------- */

  // Group by group name first
  const groupsByName = new Map<string, ParsedElective[]>();
  for (const e of parsed.electives) {
    const groupName = e.group;
    if (!groupsByName.has(groupName)) groupsByName.set(groupName, []);
    groupsByName.get(groupName)!.push(e);
  }

  for (const [groupName, rows] of groupsByName) {
    const existingGroupId = electGroupLookup.get(groupName);
    const representative = rows[0];
    const year = representative.year ?? 1;
    const semester = representative.semester ?? 1;
    // Eligible sections across all rows for the group. Emit the full
    // SEC_<branch>|<year>|<name> natural key (same shape allotments and
    // fixed sessions use): the apply-time resolver only understands the
    // triple, so a bare `SEC_<name>` would never resolve to a real id.
    // Cells may also arrive as full `BRANCH|YEAR|NAME` triples already.
    // Institution baskets span multiple years: each eligible-section
    // token is resolved against parsed.sections (by name within the
    // representative branch) to recover ITS OWN year, falling back to the
    // representative row's year only when the section is unknown.
    const sectionYearByBranchName = new Map<string, number>();
    for (const s of parsed.sections) {
      sectionYearByBranchName.set(`${s.branch}|${s.section}`, s.year ?? year);
    }
    const eligibleSections = Array.from(new Set(rows.flatMap((r) => r.eligibleSections))).map((sec) => {
      if (sec.includes('|')) return `SEC_${sec}`;
      const y = sectionYearByBranchName.get(`${representative.branch}|${sec}`) ?? year;
      return `SEC_${sectionKey(representative.branch, y, sec)}`;
    });
    // Workbook POSITIONS are 1-based ("1;3;5"); store canonical 0-based.
    const positions = Array.from(new Set(rows.flatMap((r) => r.positions).map((p) => Math.max(0, p - 1)))).sort((a, b) => a - b);

    if (existingGroupId != null) {
      electiveGroups.push({
        action: 'UPDATE',
        parseRow: representative.row,
        workspaceId: existingGroupId,
        payload: {
          name: groupName,
          year: (year ?? 1) as number,
          semester: (semester ?? 1) as number,
          slotPositions: positions,
          sectionsEligible: eligibleSections,
        } as unknown as import('./plan-import').ElectiveGroupPlanEntry['payload'],
        note: `Elective group "${groupName}" exists  update positions/sections.`,
        kind: 'electiveGroup',
      });
    } else {
      electiveGroups.push({
        action: 'CREATE',
        parseRow: representative.row,
        workspaceId: null,
        payload: {
          name: groupName,
          departmentId: branchToDeptId.get(representative.branch) ?? `DEPT_${representative.branch}`,
          year,
          semester,
          slotPositions: positions,
          sectionsEligible: eligibleSections,
          options: [] as unknown as import('./parse-allotment').ParsedElective[],
        } as unknown as import('./plan-import').ElectiveGroupPlanEntry['payload'],
        note: `Elective group "${groupName}" is new  create group.`,
        kind: 'electiveGroup',
      });
    }

    // Options: one per row, upsert by (groupId, subjectCode)
    const groupId = existingGroupId ?? `EGRP_${groupName}`;
    for (const e of rows) {
      const subjectId = subjLookup.get(e.optionSubject) ?? `SUB_${e.optionSubject}`;
      const facultyId = facLookup.get(e.facultyCode) ?? `FAC_${e.facultyCode}`;
      const roomId = e.roomNo !== '' ? roomLookup.get(e.roomNo) ?? null : null;
      const optKey = `${groupId}|${e.optionSubject}`;
      const existingOptId = electOptLookup.get(optKey);
      if (existingOptId != null) {
        electiveOptions.push({
          action: 'UPDATE',
          parseRow: e.row,
          workspaceId: existingOptId,
          payload: {
            groupName: groupName,
            subjectId,
            facultyId,
            roomId,
            roomNo: e.roomNo,
            capacity: e.capacity ?? 30,
          },
          note: `Elective option ${optKey} exists  update fields.`,
          kind: 'electiveOption',
        });
      } else {
        electiveOptions.push({
          action: 'CREATE',
          parseRow: e.row,
          workspaceId: null,
          payload: {
            groupName: groupName,
            subjectId,
            facultyId,
            roomId,
            roomNo: e.roomNo,
            capacity: e.capacity ?? 30,
          },
          note: `Elective option ${optKey} is new  create option.`,
          kind: 'electiveOption',
        });
      }
    }
  }

  const summary = {
    departmentsCreated: departments.filter((d) => d.action === 'CREATE').length,
    departmentsUpdated: departments.filter((d) => d.action === 'UPDATE').length,
    sectionsCreated: sections.filter((s) => s.action === 'CREATE').length,
    sectionsUpdated: sections.filter((s) => s.action === 'UPDATE').length,
    subjectsCreated: subjects.filter((s) => s.action === 'CREATE').length,
    subjectsUpdated: subjects.filter((s) => s.action === 'UPDATE').length,
    facultyCreated: faculty.filter((f) => f.action === 'CREATE').length,
    facultyUpdated: faculty.filter((f) => f.action === 'UPDATE').length,
    roomsCreated: rooms.filter((r) => r.action === 'CREATE').length,
    roomsUpdated: rooms.filter((r) => r.action === 'UPDATE').length,
    breaksCreated: breaks.filter((b) => b.action === 'CREATE').length,
    breaksUpdated: breaks.filter((b) => b.action === 'UPDATE').length,
    allotmentsCreated: allotments.filter((a) => a.action === 'CREATE').length,
    allotmentsUpdated: allotments.filter((a) => a.action === 'UPDATE').length,
    fixedSessionsCreated: fixedSessions.filter((f) => f.action === 'CREATE').length,
    fixedSessionsUpdated: fixedSessions.filter((f) => f.action === 'UPDATE').length,
    electiveGroupsCreated: electiveGroups.filter((g) => g.action === 'CREATE').length,
    electiveGroupsUpdated: electiveGroups.filter((g) => g.action === 'UPDATE').length,
    electiveOptionsCreated: electiveOptions.filter((o) => o.action === 'CREATE').length,
    electiveOptionsUpdated: electiveOptions.filter((o) => o.action === 'UPDATE').length,
  };

  return {
    wholesomeVersion: parsed.templateVersion,
    term: parsed.term,
    config: {
      workingDays: parsed.config.workingDays,
      periodsPerDay: parsed.config.periodsPerDay,
      firstTeachingPeriod: parsed.config.firstTeachingPeriod,
      facultyCadenceRequired: parsed.config.facultyCadenceRequired,
      breakCountsAsGap: parsed.config.breakCountsAsGap,
      labMaxDurationPerDay: parsed.config.labMaxDurationPerDay,
      electivePositions: parsed.config.electivePositions,
      finalYearFreeClasses: parsed.config.finalYearFreeClasses,
      generationScope: parsed.config.generationScope,
      roomBindingMode: parsed.config.roomBindingMode,
    },
    departments,
    sections,
    subjects,
    faculty,
    rooms,
    breaks,
    allotments,
    fixedSessions,
    electiveGroups,
    electiveOptions,
    unresolvedAdvisors,
    unresolvedHomerooms,
    summary,
  };
}
