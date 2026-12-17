/** Apply an import plan to the workspace store. */

import { generateId } from '@/domain/models/ids';
import { useWorkspaceStore } from '@/state/stores/workspace-store';
import type { FacultyId, SectionId } from '@/domain/models/ids';
import type { FacultyAvailability } from '@/domain/models';
import type {
  ImportPlan,
  DepartmentPlanEntry,
  SubjectPlanEntry,
  FacultyPlanEntry,
  RoomPlanEntry,
  BreakPlanEntry,
  AllotmentPlanEntry,
  FixedSessionPlanEntry,
  ElectiveGroupPlanEntry,
  ElectiveOptionPlanEntry,
  SectionPlanEntry,
} from './plan-import';
import { WorkingDay, SubjectType, BatchMode, FacultyRank, StaffKind, AvailabilityMode } from '@/domain/enums';
import { RoomBindingMode } from '@/domain/enums';
import { type Room, type FixedSession, type ElectiveGroup, type ElectiveOption, type TeachingAllotment } from '@/domain/models';
import { type LabBatch, type SubjectRequirement } from '@/domain/models';
import { generateId as _generateRequirementId } from '@/domain/models/ids';


/** Room type as used by the workspace store (THEORY | LAB | GENERAL). */
type RoomType = Room['type'];



/* --------------------------------------------------------- apply sections */

function applySections(plan: SectionPlanEntry[]): Array<string | undefined> {
  const store = useWorkspaceStore.getState();
  const ids: Array<string | undefined> = [];

  for (const entry of plan) {
    if (entry.action === 'CREATE') {
      ids.push(store.addSection({
        departmentId: entry.payload.departmentId as string,
        name: entry.payload.name as string,
        year: entry.payload.year as number,
        semester: entry.payload.semester as number,
        studentCount: entry.payload.studentCount as number,
        subjectRequirements: (entry.payload.subjectRequirements as SubjectRequirement[]) ?? [],
        roomId: (entry.payload.roomId as string | null | undefined) ?? null,
        roomBindingMode: entry.payload.roomBindingMode as RoomBindingMode | undefined,
        classAdvisorFacultyId: (entry.payload.classAdvisorFacultyId as string | null | undefined) ?? null,
        roomNo: entry.payload.roomNo as string | undefined,
        classAdvisor: entry.payload.classAdvisor as string | undefined,
        labBatches: (entry.payload.labBatches as LabBatch[]) ?? [],
        isFinalYear: entry.payload.isFinalYear as boolean | undefined,
      }).id);
    } else if (entry.action === 'UPDATE' && entry.workspaceId != null) {
      store.updateSection(entry.workspaceId, {
        name: entry.payload.name as string | undefined,
        year: entry.payload.year as number | undefined,
        semester: entry.payload.semester as number | undefined,
        studentCount: entry.payload.studentCount as number | undefined,
        roomId: (entry.payload.roomId as string | null | undefined) ?? null,
        roomBindingMode: entry.payload.roomBindingMode as RoomBindingMode | undefined,
        classAdvisorFacultyId: (entry.payload.classAdvisorFacultyId as string | null | undefined) ?? null,
        labBatches: entry.payload.labBatches as LabBatch[] | undefined,
        isFinalYear: entry.payload.isFinalYear as boolean | undefined,
      });
      ids.push(entry.workspaceId);
    } else ids.push(entry.workspaceId ?? undefined);
  }

  return ids;
}

/** Generate a stable-ish id for a newly created domain record. */
function newId(prefix: string): string {
  return generateId(prefix);
}

/** Map working-day names from the workbook config to WorkingDay enums. */
function parseWorkingDays(names: string[]): WorkingDay[] {
  const out: WorkingDay[] = [];
  const seen = new Set<string>();
  for (const n of names) {
    const key = n.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const match = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'].find(
      (d) => d === key,
    );
    if (match) out.push(match as WorkingDay);
  }
  return out;
}

/* --------------------------------------------------------- apply departments */

function applyDepartments(plan: DepartmentPlanEntry[]): Array<string | undefined> {
  const store = useWorkspaceStore.getState();
  const ids: Array<string | undefined> = [];

  for (const entry of plan) {
    if (entry.action === 'CREATE') {
      const workingDays = parseWorkingDays((entry.payload.workingDays as string[]) ?? []);
      const periodsPerDay = Math.max(1, Math.min(12, (entry.payload.periodsPerDay as number) ?? 7));
      const department = store.addDepartment({
        code: entry.payload.code as string,
        name: entry.payload.name as string,
        workingDays,
        periodsPerDay,
      });
      ids.push(department.id);
    } else if (entry.action === 'UPDATE' && entry.workspaceId != null) {
      store.updateDepartment(entry.workspaceId, entry.payload as Partial<import('@/domain/models').Department>);
      ids.push(entry.workspaceId);
    } else ids.push(entry.workspaceId ?? undefined);
  }

  return ids;
}

/* --------------------------------------------------------- apply subjects */

function applySubjects(plan: SubjectPlanEntry[]): Array<string | undefined> {
  const store = useWorkspaceStore.getState();
  const ids: Array<string | undefined> = [];

  for (const entry of plan) {
    if (entry.action === 'CREATE') {
      const subject = store.addSubject({
        code: entry.payload.code as string,
        name: entry.payload.name as string,
        type: entry.payload.type as SubjectType,
        courseCode: entry.payload.courseCode as string | undefined,
        sessionsPerWeek: entry.payload.sessionsPerWeek as number,
        durationPeriods: entry.payload.durationPeriods as number,
        eligibleFacultyIds: (entry.payload.eligibleFacultyIds as string[]) ?? [],
        eligibleSectionIds: (entry.payload.eligibleSectionIds as string[]) ?? [],
        batchMode: entry.payload.batchMode as BatchMode | undefined,
        labBatchesPerSection: entry.payload.labBatchesPerSection as number | undefined,
        labInstructorIds: entry.payload.labInstructorIds as string[] | undefined,
        isElective: entry.payload.isElective as boolean | undefined,
        electiveGroupId: (entry.payload.electiveGroupId as string | null | undefined) ?? null,
        preferredRoomIds: entry.payload.preferredRoomIds as string[] | undefined,
        departmentId: entry.payload.departmentId == null ? '' : (entry.payload.departmentId as string),
      });
      ids.push(subject.id);
    } else if (entry.action === 'UPDATE' && entry.workspaceId != null) {
      store.updateSubject(entry.workspaceId, {
        name: entry.payload.name as string | undefined,
        type: entry.payload.type as SubjectType | undefined,
        courseCode: entry.payload.courseCode as string | undefined,
        sessionsPerWeek: entry.payload.sessionsPerWeek as number | undefined,
        durationPeriods: entry.payload.durationPeriods as number | undefined,
        batchMode: entry.payload.batchMode as BatchMode | undefined,
        labBatchesPerSection: entry.payload.labBatchesPerSection as number | undefined,
        labInstructorIds: entry.payload.labInstructorIds as string[] | undefined,
        isElective: entry.payload.isElective as boolean | undefined,
        electiveGroupId: (entry.payload.electiveGroupId as string | null | undefined) ?? null,
        preferredRoomIds: entry.payload.preferredRoomIds as string[] | undefined,
      });
      ids.push(entry.workspaceId);
    } else ids.push(entry.workspaceId ?? undefined);
  }

  return ids;
}

/* --------------------------------------------------------- apply faculty */

function applyFaculty(plan: FacultyPlanEntry[]): Array<string | undefined> {
  const store = useWorkspaceStore.getState();
  const ids: Array<string | undefined> = [];

  for (const entry of plan) {
    if (entry.action === 'CREATE') {
      const faculty = store.addFaculty({
        departmentId: entry.payload.departmentId == null ? '' : (entry.payload.departmentId as string),
        facultyCode: entry.payload.facultyCode as string,
        name: entry.payload.name as string,
        rank: (entry.payload.rank as FacultyRank | null | undefined) ?? null,
        staffKind: entry.payload.staffKind as StaffKind | undefined,
        minPeriodsPerWeek: (entry.payload.minPeriodsPerWeek as number | null | undefined) ?? null,
        maxPeriodsPerWeek: (entry.payload.maxPeriodsPerWeek as number | null | undefined) ?? null,
        maxPeriodsPerDay: (entry.payload.maxPeriodsPerDay as number | null | undefined) ?? null,
        isHod: entry.payload.isHod as boolean | undefined,
        isPrincipal: entry.payload.isPrincipal as boolean | undefined,
        blockFirstPeriod: entry.payload.blockFirstPeriod as boolean | undefined,
        availabilityMode: entry.payload.availabilityMode as AvailabilityMode | undefined,
        departmentIds: (entry.payload.departmentIds as string[]) ?? [],
        subjectIds: [] as unknown as FacultyId[],
        sectionIds: [] as unknown as SectionId[],
        availability: [] as unknown as FacultyAvailability[],
        preferredSlots: [] as unknown as FacultyAvailability[],
      });
      ids.push(faculty.id);
    } else if (entry.action === 'UPDATE' && entry.workspaceId != null) {
      store.updateFaculty(entry.workspaceId, {
        name: entry.payload.name as string | undefined,
        rank: (entry.payload.rank as FacultyRank | null | undefined) ?? null,
        staffKind: entry.payload.staffKind as StaffKind | undefined,
        minPeriodsPerWeek: (entry.payload.minPeriodsPerWeek as number | null | undefined) ?? null,
        maxPeriodsPerWeek: (entry.payload.maxPeriodsPerWeek as number | null | undefined) ?? null,
        maxPeriodsPerDay: (entry.payload.maxPeriodsPerDay as number | null | undefined) ?? null,
        isHod: entry.payload.isHod as boolean | undefined,
        isPrincipal: entry.payload.isPrincipal as boolean | undefined,
        blockFirstPeriod: entry.payload.blockFirstPeriod as boolean | undefined,
        availabilityMode: entry.payload.availabilityMode as AvailabilityMode | undefined,
      });
      ids.push(entry.workspaceId);
    } else ids.push(entry.workspaceId ?? undefined);
  }

  return ids;
}

/* --------------------------------------------------------- apply rooms */

function applyRooms(plan: RoomPlanEntry[]): Array<string | undefined> {
  const store = useWorkspaceStore.getState();
  const ids: Array<string | undefined> = [];

  for (const entry of plan) {
    if (entry.action === 'CREATE') {
      const room = store.addRoom({
        code: entry.payload.code as string,
        name: entry.payload.name as string,
        type: entry.payload.type == null ? ('GENERAL' as RoomType) : (entry.payload.type as RoomType),
        capacity: entry.payload.capacity as number,
        departmentId: entry.payload.departmentId == null ? '' : (entry.payload.departmentId as string),
      });
      ids.push(room.id);
    } else if (entry.action === 'UPDATE' && entry.workspaceId != null) {
      store.updateRoom(entry.workspaceId, {
        name: entry.payload.name as string | undefined,
        type: entry.payload.type == null ? undefined : (entry.payload.type as RoomType),
        capacity: entry.payload.capacity as number | undefined,
      });
      ids.push(entry.workspaceId);
    } else ids.push(entry.workspaceId ?? undefined);
  }

  return ids;
}

/* --------------------------------------------------------- apply breaks */

function applyBreaks(plan: BreakPlanEntry[]): string[] {
  const store = useWorkspaceStore.getState();
  const created: string[] = [];
  const updated: string[] = [];

  for (const entry of plan) {
    if (entry.action === 'CREATE') {
      const breakRecord = store.addBreak({
        name: entry.payload.name as string,
        dayIndex: (entry.payload.dayIndex as number | null | undefined) ?? null,
        startPeriod: entry.payload.startPeriod as number,
        durationPeriods: entry.payload.durationPeriods as number,
        startTime: undefined,
        endTime: undefined,
      });
      created.push(breakRecord.id);
    } else if (entry.action === 'UPDATE' && entry.workspaceId != null) {
      store.updateBreak(entry.workspaceId, {
        name: entry.payload.name as string | undefined,
        dayIndex: (entry.payload.dayIndex as number | null | undefined) ?? null,
        startPeriod: entry.payload.startPeriod as number | undefined,
        durationPeriods: entry.payload.durationPeriods as number | undefined,
      });
      updated.push(entry.workspaceId);
    }
  }

  return created.concat(updated);
}

/* --------------------------------------------------------- apply allotments */

function applyAllotments(plan: AllotmentPlanEntry[]): string[] {
  const store = useWorkspaceStore.getState();
  const created: string[] = [];
  const updated: string[] = [];

  for (const entry of plan) {
    if (entry.action === 'CREATE') {
      const allotment: TeachingAllotment = {
        id: newId('allot'),
        sectionId: entry.payload.sectionId as string,
        subjectId: entry.payload.subjectId as string,
        facultyId: entry.payload.facultyId as string,
        weeklyHours: entry.payload.weeklyHours as number,
        isPrimary: entry.payload.isPrimary as boolean,
        locked: entry.payload.locked as boolean,
      };
      store.teachingAllotments = [...store.teachingAllotments, allotment];
      created.push(allotment.id);
    } else if (entry.action === 'UPDATE' && entry.workspaceId != null) {
      const idx = store.teachingAllotments.findIndex((a) => a.id === entry.workspaceId);
      if (idx !== -1) {
        store.teachingAllotments[idx] = {
          ...store.teachingAllotments[idx],
          sectionId: entry.payload.sectionId as string,
          subjectId: entry.payload.subjectId as string,
          facultyId: entry.payload.facultyId as string,
          weeklyHours: entry.payload.weeklyHours as number,
          isPrimary: entry.payload.isPrimary as boolean,
          locked: entry.payload.locked as boolean,
        };
        updated.push(entry.workspaceId);
      }
    }
  }

  return created.concat(updated);
}

/* --------------------------------------------------------- apply fixed sessions */

function applyFixedSessions(plan: FixedSessionPlanEntry[]): string[] {
  const store = useWorkspaceStore.getState();
  const created: string[] = [];
  const updated: string[] = [];

  for (const entry of plan) {
    if (entry.action === 'CREATE') {
      const session: FixedSession = {
        id: newId('fixed'),
        kind: 'CDC',
        sectionId: entry.payload.sectionId as string,
        subjectId: entry.payload.subjectId as string,
        facultyId: entry.payload.facultyId as string,
        roomId: (entry.payload.roomId as string | null | undefined) ?? null,
        dayIndex: entry.payload.dayIndex as number,
        startPeriod: entry.payload.startPeriod as number,
        durationPeriods: entry.payload.durationPeriods as number,
        note: entry.payload.note as string | undefined,
      };
      store.upsertFixedSession(session);
      created.push(session.id);
    } else if (entry.action === 'UPDATE' && entry.workspaceId != null) {
      const existing = store.fixedSessions.find((f) => f.id === entry.workspaceId);
      if (existing != null) {
        store.upsertFixedSession({
          ...existing,
          sectionId: entry.payload.sectionId as string,
          subjectId: entry.payload.subjectId as string,
          facultyId: entry.payload.facultyId as string,
          roomId: (entry.payload.roomId as string | null | undefined) ?? null,
          dayIndex: entry.payload.dayIndex as number,
          startPeriod: entry.payload.startPeriod as number,
          durationPeriods: entry.payload.durationPeriods as number,
          note: entry.payload.note as string | undefined,
        });
        updated.push(entry.workspaceId);
      }
    }
  }

  return created.concat(updated);
}

/* --------------------------------------------------------- apply elective groups */

function applyElectiveGroups(plan: ElectiveGroupPlanEntry[]): string[] {
  const store = useWorkspaceStore.getState();
  const created: string[] = [];
  const updated: string[] = [];

  for (const entry of plan) {
    if (entry.action === 'CREATE') {
      const group: ElectiveGroup = {
        id: newId('egrp'),
        name: entry.payload.name as string,
        departmentId: entry.payload.departmentId == null ? '' : (entry.payload.departmentId as string),
        year: entry.payload.year as number,
        semester: entry.payload.semester as number,
        sectionsEligible: (entry.payload.sectionsEligible as string[]) ?? [],
        slotPositions: (entry.payload.slotPositions as number[]) ?? [],
        options: (entry.payload.options as unknown as ElectiveOption[]) ?? [],
      };
      store.upsertElectiveGroup(group);
      created.push(group.id);
    } else if (entry.action === 'UPDATE' && entry.workspaceId != null) {
      const existing = store.electiveGroups.find((g) => g.id === entry.workspaceId);
      if (existing != null) {
        store.upsertElectiveGroup({
          ...existing,
          name: entry.payload.name as string,
          year: entry.payload.year as number,
          semester: entry.payload.semester as number,
          slotPositions: (entry.payload.slotPositions as number[]) ?? existing.slotPositions,
          sectionsEligible: (entry.payload.sectionsEligible as string[]) ?? existing.sectionsEligible,
        });
        updated.push(entry.workspaceId);
      }
    }
  }

  return created.concat(updated);
}

/* --------------------------------------------------------- apply elective options */

function applyElectiveOptions(plan: ElectiveOptionPlanEntry[]): string[] {
  const store = useWorkspaceStore.getState();
  const created: string[] = [];
  const updated: string[] = [];

  for (const entry of plan) {
    if (entry.action === 'CREATE') {
      const group = store.electiveGroups.find((g) => g.name.toUpperCase() === (entry.payload.groupName as string)?.toUpperCase());
      if (group == null) continue;
      const option: ElectiveOption = {
        id: newId('eopt'),
        subjectId: entry.payload.subjectId as string,
        facultyId: entry.payload.facultyId as string,
        roomId: (entry.payload.roomId as string | null | undefined) ?? null,
        capacity: entry.payload.capacity as number,
        };
  group.options = [...(group.options ?? []), option];
      created.push(option.id);
    } else if (entry.action === 'UPDATE' && entry.workspaceId != null) {
      for (const g of store.electiveGroups) {
        const idx = (g.options ?? []).findIndex((o) => o.id === entry.workspaceId);
        if (idx !== -1) {
          const existingOpt = g.options[idx];
          if (existingOpt) {
            g.options[idx] = {
              ...existingOpt,
              subjectId: entry.payload.subjectId as string,
              facultyId: entry.payload.facultyId as string,
              roomId: (entry.payload.roomId as string | null | undefined) ?? null,
              capacity: entry.payload.capacity as number,
            };
          }
          updated.push(entry.workspaceId);
          break;
        }
      }
    }
  }

  return created.concat(updated);
}


/* --------------------------------------------------------- staleness */

/**
 * Mark all timetables that depend on the changed scheduling-relevant inputs as
 * STALE. We conservatively mark every timetable whose departmentId is affected
 * (i.e., any department touched by the import) as STALE.
 */
function markAffectedTimetablesStale(importedDepartmentIds: Set<string>): string[] {
  const store = useWorkspaceStore.getState();
  const staled: string[] = [];

  for (const tt of store.timetables) {
    if (importedDepartmentIds.has(tt.departmentId)) {
      store.setTimetableStatus(tt.id, 'STALE');
      staled.push(tt.id);
    }
  }

  return staled;
}

/* ----------------------------------------------------------- top-level */

export interface ApplyResult {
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
  timetablesStaled: string[];
  importedDepartmentIds: string[];
}

/**
 * Apply a fully built import plan to the workspace store.
 *
 * The plan must have been produced by `buildImportPlan` and the workbook must
 * have passed validation before calling this.
 */
export function applyImportPlan(plan: ImportPlan): ApplyResult {
  const deptIds = applyDepartments(plan.departments);
  const deptByCode = new Map<string, string>();
  plan.departments.forEach((d, i) => {
    const code = String(d.payload.code ?? '');
    const id = d.workspaceId ?? deptIds[i];
    if (code !== '' && id != null) deptByCode.set(code.toUpperCase(), id);
  });
  const resolveDeptId = (p: Record<string, unknown>): string => {
    const code = String(p.departmentId ?? '');
    if (deptByCode.has(code.toUpperCase())) return deptByCode.get(code.toUpperCase())!;
    if (code.toUpperCase().startsWith('DEPT_')) return deptByCode.get(code.slice(5).toUpperCase()) ?? code;
    return code;
  };
  plan.sections.forEach((s) => { s.payload.departmentId = resolveDeptId(s.payload as Record<string, unknown>); });
  plan.subjects.forEach((s) => { s.payload.departmentId = resolveDeptId(s.payload as Record<string, unknown>); });
  plan.rooms.forEach((r) => { r.payload.departmentId = resolveDeptId(r.payload as Record<string, unknown>); });
  plan.electiveGroups.forEach((g) => { g.payload.departmentId = resolveDeptId(g.payload as Record<string, unknown>); });

  const roomIds = applyRooms(plan.rooms);
  const roomByCode = new Map<string, string>();
  plan.rooms.forEach((r, i) => {
    const code = String(r.payload.code ?? '');
    const id = r.workspaceId ?? roomIds[i];
    if (code !== '' && id != null) roomByCode.set(code.toUpperCase(), id);
  });
  const resolveRoomId = (p: Record<string, unknown>): string | null => {
    const v = String(p.roomId ?? '');
    if (v !== '' && roomByCode.has(v.toUpperCase())) return roomByCode.get(v.toUpperCase())!;
    const no = String(p.roomId ?? p.roomNo ?? '');
    if (no !== '' && roomByCode.has(no.toUpperCase())) return roomByCode.get(no.toUpperCase())!;
    return (p.roomId as string | null | undefined) ?? null;
  };
  // The planner keys workbook rooms by the section's homeroom NUMBER in
  // `roomNo` (there is no roomId until rooms exist), but also emits
  // `roomId: null` — and resolveRoomId above returns null for the
  // (null, '1204') pair because String(null) is 'null' and the room's
  // CODE key is matched against the null roomId. Fall back to the
  // payload's roomNo whenever roomId resolution yields nothing so
  // homerooms and elective-option rooms survive a first-time import.
  const resolveRoomIdWithNo = (p: Record<string, unknown>): string | null => {
    const resolved = resolveRoomId(p);
    if (resolved != null && String(p.roomId ?? '') !== '') return resolved;
    const no = String(p.roomNo ?? '');
    if (no !== '' && roomByCode.has(no.toUpperCase())) return roomByCode.get(no.toUpperCase())!;
    return resolved;
  };
  plan.sections.forEach((s) => { s.payload.roomId = resolveRoomIdWithNo(s.payload as Record<string, unknown>); });
  plan.fixedSessions.forEach((f) => { f.payload.roomId = resolveRoomIdWithNo(f.payload as Record<string, unknown>); });
  plan.electiveOptions.forEach((o) => { o.payload.roomId = resolveRoomIdWithNo(o.payload as Record<string, unknown>); });
  // Faculty payloads carry DEPT_<branch> placeholders (departmentIds plural);
  // resolve BOTH fields before creation so faculty are created with real
  // department ids (the generate pipeline filters on the singular field).
  plan.faculty.forEach((f) => {
    f.payload.departmentId = resolveDeptId(f.payload as Record<string, unknown>);
    const raw = (f.payload.departmentIds as string[] | undefined) ?? [];
    f.payload.departmentIds = raw.map((d) => resolveDeptId({ departmentId: d }));
  });

  const facultyIds = applyFaculty(plan.faculty);
  const facultyByCode = new Map<string, string>();
  plan.faculty.forEach((f, i) => {
    const code = String(f.payload.facultyCode ?? '');
    const id = f.workspaceId ?? facultyIds[i];
    if (code !== '' && id != null) facultyByCode.set(code.toUpperCase(), id);
    const deptIdsRaw = (f.payload.departmentIds as string[] | undefined) ?? [];
    f.payload.departmentIds = deptIdsRaw.map((d) => resolveDeptId({ departmentId: d }));
  });
  plan.sections.forEach((s) => {
    const code = String((s.payload as Record<string, unknown>).classAdvisor ?? '');
    if (code !== '' && facultyByCode.has(code.toUpperCase())) s.payload.classAdvisorFacultyId = facultyByCode.get(code.toUpperCase())!;
  });
  plan.electiveOptions.forEach((o) => {
    const code = String((o.payload as Record<string, unknown>).facultyCode ?? '');
    if (code !== '' && facultyByCode.has(code.toUpperCase())) o.payload.facultyId = facultyByCode.get(code.toUpperCase())!;
  });

  const sectionIds = applySections(plan.sections);
  const sectionByKey = new Map<string, string>();
  const currentSectionsById = new Map(useWorkspaceStore.getState().sections.map((section) => [section.id, section]));
  plan.sections.forEach((s, i) => {
    const p = s.payload as Record<string, unknown>;
    const id = s.workspaceId ?? sectionIds[i];
    const current = id ? currentSectionsById.get(id) : undefined;
    const deptId = String(p.departmentId ?? current?.departmentId ?? '');
    const year = String(p.year ?? current?.year ?? '');
    const name = String(p.name ?? current?.name ?? '');
    const key = `${deptId}|${year}|${name}`;
    if (id != null) sectionByKey.set(key, id);
  });
  const sectionSlug = (id: string): { deptId: string; year: string; name: string } | null => {
    if (!id.toUpperCase().startsWith('SEC_')) return null;
    const parts = id.slice(4).split('|');
    if (parts.length < 3) return null;
    const deptId = deptByCode.get(parts[0].toUpperCase()) ?? parts[0];
    return { deptId, year: parts[1], name: parts.slice(2).join('|') };
  };
  const resolveSectionId = (v: string): string => {
    if (v === '') return v;
    const slug = sectionSlug(v);
    if (slug != null) {
      const found = sectionByKey.get(`${slug.deptId}|${slug.year}|${slug.name}`);
      if (found != null) return found;
    }
    return v;
  };
  plan.allotments.forEach((a) => { a.payload.sectionId = resolveSectionId(String(a.payload.sectionId ?? '')); });
  plan.fixedSessions.forEach((f) => { f.payload.sectionId = resolveSectionId(String(f.payload.sectionId ?? '')); });
  plan.electiveGroups.forEach((g) => {
    const p = g.payload as unknown as { sectionsEligible?: string[] };
    if (Array.isArray(p.sectionsEligible)) p.sectionsEligible = p.sectionsEligible.map((id) => resolveSectionId(String(id)));
  });

  const subjectIds = applySubjects(plan.subjects);
  const subjectByCode = new Map<string, string>();
  plan.subjects.forEach((s, i) => {
    const code = String(s.payload.code ?? '');
    const id = s.workspaceId ?? subjectIds[i];
    if (code !== '' && id != null) subjectByCode.set(code.toUpperCase(), id);
  });
  const resolveSubjectId = (v: string): string => {
    if (v === '') return v;
    if (v.toUpperCase().startsWith('SUB_')) {
      const found = subjectByCode.get(v.slice(4).toUpperCase());
      if (found != null) return found;
    }
    return v;
  };
  plan.allotments.forEach((a) => {
    a.payload.subjectId = resolveSubjectId(String(a.payload.subjectId ?? ''));
    a.payload.facultyId = String(a.payload.facultyId ?? '').toUpperCase().startsWith('FAC_')
      ? (facultyByCode.get(String(a.payload.facultyId).slice(4).toUpperCase()) ?? String(a.payload.facultyId))
      : String(a.payload.facultyId ?? '');
  });
  plan.fixedSessions.forEach((f) => {
    f.payload.subjectId = resolveSubjectId(String(f.payload.subjectId ?? ''));
    f.payload.facultyId = String(f.payload.facultyId ?? '').toUpperCase().startsWith('FAC_')
      ? (facultyByCode.get(String(f.payload.facultyId).slice(4).toUpperCase()) ?? String(f.payload.facultyId))
      : String(f.payload.facultyId ?? '');
  });
  plan.electiveOptions.forEach((o) => {
    o.payload.subjectId = resolveSubjectId(String(o.payload.subjectId ?? ''));
    const fid = String(o.payload.facultyId ?? '');
    if (fid.toUpperCase().startsWith('FAC_')) o.payload.facultyId = facultyByCode.get(fid.slice(4).toUpperCase()) ?? fid;
  });

  applyBreaks(plan.breaks);
  applyAllotments(plan.allotments);
  applyFixedSessions(plan.fixedSessions);
  applyElectiveGroups(plan.electiveGroups);
  applyElectiveOptions(plan.electiveOptions);

  // Derive schedulable wiring from the imported allotments: the solver
  // expands work from section subjectRequirements (gated on subject
  // eligibleSectionIds) and binds faculty via primary allotments. Without
  // this, a first-time import would import cleanly yet generate an empty
  // timetable. Sessions derive from ALLOTTED hours per (section, subject)
  // summed across rows (validator already requires that sum to equal the
  // subject's declared weekly hours when the subject is in the workbook).
  {
    const store = useWorkspaceStore.getState();
    const sessionsByPair = new Map<string, number>();
    const facultyBySubject = new Map<string, Set<string>>();
    const sectionsBySubject = new Map<string, Set<string>>();
    for (const a of store.teachingAllotments) {
      const key = `${a.sectionId}|${a.subjectId}`;
      sessionsByPair.set(key, (sessionsByPair.get(key) ?? 0) + (a.weeklyHours ?? 0));
      if (!facultyBySubject.has(a.subjectId)) facultyBySubject.set(a.subjectId, new Set());
      if (a.facultyId) facultyBySubject.get(a.subjectId)!.add(a.facultyId);
      if (!sectionsBySubject.has(a.subjectId)) sectionsBySubject.set(a.subjectId, new Set());
      sectionsBySubject.get(a.subjectId)!.add(a.sectionId);
    }
    // Elective option subjects are placed by the solver from the group,
    // never expanded as ordinary requirements; still mark their sections
    // eligible so configuration validation sees a wired subject.
    for (const g of store.electiveGroups) {
      for (const o of g.options ?? []) {
        if (!sectionsBySubject.has(o.subjectId)) sectionsBySubject.set(o.subjectId, new Set());
        for (const sid of g.sectionsEligible ?? []) sectionsBySubject.get(o.subjectId)!.add(sid);
      }
    }
    const reqsBySection = new Map<string, SubjectRequirement[]>();
    for (const [key, sessions] of sessionsByPair) {
      if (!(sessions > 0)) continue;
      const [sectionId, subjectId] = key.split('|');
      if (!reqsBySection.has(sectionId)) reqsBySection.set(sectionId, []);
      reqsBySection.get(sectionId)!.push({
        id: _generateRequirementId('req'),
        subjectId: subjectId as SubjectRequirement['subjectId'],
        sessionsPerWeek: Math.floor(sessions),
      });
    }
    for (const [sectionId, reqs] of reqsBySection) {
      if (store.sections.some((s) => s.id === sectionId)) {
        store.updateSection(sectionId, { subjectRequirements: reqs });
      }
    }
    for (const subject of store.subjects) {
      const facs = facultyBySubject.get(subject.id);
      const secs = sectionsBySubject.get(subject.id);
      if (!facs && !secs) continue;
      const patch: Partial<typeof subject> = {};
      if (facs) {
        const merged = Array.from(new Set([...(subject.eligibleFacultyIds ?? []), ...facs])).filter(Boolean);
        if (merged.join('|') !== (subject.eligibleFacultyIds ?? []).join('|')) patch.eligibleFacultyIds = merged;
      }
      if (secs) {
        const merged = Array.from(new Set([...(subject.eligibleSectionIds ?? []), ...secs])).filter(Boolean);
        if (merged.join('|') !== (subject.eligibleSectionIds ?? []).join('|')) patch.eligibleSectionIds = merged;
      }
      if (Object.keys(patch).length > 0) store.updateSubject(subject.id, patch);
    }
  }

  // Collect department ids that were touched (created + updated departments)
  const touchedDepartmentIds = new Set<string>(
    plan.departments.filter((d) => d.action === 'CREATE' || d.action === 'UPDATE').map((d) => d.workspaceId ?? String(d.payload.code)),
  );

  const timetablesStaled = markAffectedTimetablesStale(touchedDepartmentIds);

  // Failed pre-fix imports could leave repeated copies of the same section in
  // local state. Collapse only identities covered by this workbook, keeping
  // the section chosen by the import plan and rewriting its references.
  const sectionReplacements = new Map<string, string>();
  const importedSectionKeys = new Set(sectionByKey.keys());
  const latest = useWorkspaceStore.getState();
  const canonicalForKey = new Map<string, string>();
  for (const [key, id] of sectionByKey) canonicalForKey.set(key, id);
  for (const section of latest.sections) {
    const key = `${section.departmentId}|${section.year}|${section.name}`;
    if (!importedSectionKeys.has(key)) continue;
    const canonical = canonicalForKey.get(key);
    if (canonical && canonical !== section.id) sectionReplacements.set(section.id, canonical);
  }
  if (sectionReplacements.size > 0) {
    const replaceId = (id: string) => sectionReplacements.get(id) ?? id;
    const unique = <T,>(items: T[], keyOf: (item: T) => string): T[] => {
      const seen = new Set<string>();
      return items.filter((item) => {
        const key = keyOf(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };
    useWorkspaceStore.setState((current) => ({
      sections: current.sections.filter((section) => !sectionReplacements.has(section.id)),
      teachingAllotments: unique(current.teachingAllotments.map((item) => ({ ...item, sectionId: replaceId(item.sectionId) })), (item) => `${item.sectionId}|${item.subjectId}|${item.facultyId}`),
      fixedSessions: unique(current.fixedSessions.map((item) => ({ ...item, sectionId: replaceId(item.sectionId) })), (item) => `${item.sectionId}|${item.dayIndex}|${item.startPeriod}|${item.subjectId}`),
      electiveGroups: current.electiveGroups.map((group) => ({ ...group, sectionsEligible: Array.from(new Set(group.sectionsEligible.map(replaceId))) })),
      subjects: current.subjects.map((subject) => ({ ...subject, eligibleSectionIds: Array.from(new Set(subject.eligibleSectionIds.map(replaceId))) })),
      faculty: current.faculty.map((member) => ({ ...member, sectionIds: Array.from(new Set(member.sectionIds.map(replaceId))) })),
      timetables: current.timetables.map((timetable) => ({ ...timetable, entries: timetable.entries.map((entry) => ({ ...entry, sectionId: replaceId(entry.sectionId) })) })),
    }));
  }

  return {
    departmentsCreated: plan.departments.filter((d) => d.action === 'CREATE').length,
    departmentsUpdated: plan.departments.filter((d) => d.action === 'UPDATE').length,
    sectionsCreated: plan.sections.filter((s) => s.action === 'CREATE').length,
    sectionsUpdated: plan.sections.filter((s) => s.action === 'UPDATE').length,
    subjectsCreated: plan.subjects.filter((s) => s.action === 'CREATE').length,
    subjectsUpdated: plan.subjects.filter((s) => s.action === 'UPDATE').length,
    facultyCreated: plan.faculty.filter((f) => f.action === 'CREATE').length,
    facultyUpdated: plan.faculty.filter((f) => f.action === 'UPDATE').length,
    roomsCreated: plan.rooms.filter((r) => r.action === 'CREATE').length,
    roomsUpdated: plan.rooms.filter((r) => r.action === 'UPDATE').length,
    breaksCreated: plan.breaks.filter((b) => b.action === 'CREATE').length,
    breaksUpdated: plan.breaks.filter((b) => b.action === 'UPDATE').length,
    allotmentsCreated: plan.allotments.filter((a) => a.action === 'CREATE').length,
    allotmentsUpdated: plan.allotments.filter((a) => a.action === 'UPDATE').length,
    fixedSessionsCreated: plan.fixedSessions.filter((f) => f.action === 'CREATE').length,
    fixedSessionsUpdated: plan.fixedSessions.filter((f) => f.action === 'UPDATE').length,
    electiveGroupsCreated: plan.electiveGroups.filter((g) => g.action === 'CREATE').length,
    electiveGroupsUpdated: plan.electiveGroups.filter((g) => g.action === 'UPDATE').length,
    electiveOptionsCreated: plan.electiveOptions.filter((o) => o.action === 'CREATE').length,
    electiveOptionsUpdated: plan.electiveOptions.filter((o) => o.action === 'UPDATE').length,
    timetablesStaled,
    importedDepartmentIds: Array.from(touchedDepartmentIds),
  };
}
