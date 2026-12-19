// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseAllotmentWorkbookFromBytes } from '@/application/workbook/parse-allotment';
import { validateParsedWorkbook } from '@/application/workbook/validate-allotment';
import { buildImportPlan } from '@/application/workbook/plan-import';
import { applyImportPlan } from '@/application/workbook/apply-import-plan';
import { useWorkspaceStore } from '@/state/stores/workspace-store';
import { GenerationService } from '@/application/generation-service';
import { DEFAULT_HARD_CONSTRAINTS, DEFAULT_SOFT_WEIGHTS, DEFAULT_GENERATION_SETTINGS } from '@/domain/policies';
import { getDepartmentBreaks } from '@/domain/scheduler/grid-layout';
import type { TimetableConfiguration } from '@/domain/models';

describe('allotment workbook demo/template import', () => {
  beforeEach(() => {
    const s = useWorkspaceStore.getState() as unknown as Record<string, unknown>;
    s.departments = []; s.sections = []; s.subjects = []; s.faculty = []; s.rooms = [];
    s.breaks = []; s.teachingAllotments = []; s.fixedSessions = []; s.electiveGroups = [];
  });

  it('parses the filled demo workbook (first data row retained) and validates clean', () => {
    const bytes = fs.readFileSync(path.join(process.cwd(), 'public/templates/orqestra-allotment-demo.xlsx'));
    const wb = parseAllotmentWorkbookFromBytes(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(wb.templateVersion).toBe('1.0.0');
    expect(wb.issues).toEqual([]);
    // Vardhaman institution-wide demo: 7 branches, years 1-4, ~200 faculty.
    expect(wb.branches.map((b) => b.code)).toEqual(['CSE', 'CSD', 'CSM', 'MEC', 'CIVIL', 'EEE', 'ECE']);
    expect(wb.faculty.length).toBeGreaterThanOrEqual(200);
    expect(wb.faculty[0].branches).toContain('CSE');
    expect(wb.faculty[0].years).toContain(1);
    expect(wb.faculty[0].minLoadWeek).toBe(16);
    expect(wb.faculty[0].maxPeriodsDay).toBeNull();
    expect(wb.sections[0].labBatches.length).toBeGreaterThan(0);
    const lab = wb.subjects.find((x) => x.type === 'LAB');
    expect(lab?.durationPeriods).toBe(2);
    const emptyLookup = () => new Map<string, string | undefined>();
    const report = validateParsedWorkbook(wb, {
      branchLookup: emptyLookup(),
      sectionLookup: emptyLookup(),
      subjectLookup: emptyLookup(),
      facultyLookup: emptyLookup(),
      roomLookup: emptyLookup(),
      subjectWeeklyHoursLookup: new Map(),
      subjectTypeLookup: emptyLookup(),
      subjectDurationLookup: new Map(),
      subjectBranchLookup: emptyLookup(),
      facultyRankLookup: emptyLookup(),
      facultyStaffKindLookup: emptyLookup(),
      roomTypeLookup: emptyLookup(),
      roomCapacityLookup: new Map(),
      sectionStrengthLookup: new Map(),
      sectionHomeroomLookup: emptyLookup(),
      sectionAdvisorLookup: emptyLookup(),
      workingDayLookup: new Map(),
    } as never, true);
    expect(report.totalErrors).toBe(0);
    expect(report.isValid).toBe(true);
  });

  it('parses the blank template workbook version correctly', () => {
    const bytes = fs.readFileSync(path.join(process.cwd(), 'public/templates/orqestra-allotment-template.xlsx'));
    const wb = parseAllotmentWorkbookFromBytes(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(wb.templateVersion).toBe('1.0.0');
    expect(wb.issues).toEqual([]);
    expect(wb.faculty.length).toBe(0);
  });

  it('applies a first-time import into an empty workspace with resolved ids', () => {
    const bytes = fs.readFileSync(path.join(process.cwd(), 'public/templates/orqestra-allotment-demo.xlsx'));
    const wb = parseAllotmentWorkbookFromBytes(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const empty = {
      departments: [], sections: [], subjects: [], faculty: [], rooms: [], breaks: [],
      allotments: [], fixedSessions: [], electiveGroups: [],
    };
    const plan = buildImportPlan(wb, empty as never);
    const result = applyImportPlan(plan);
    expect(result.departmentsCreated).toBeGreaterThan(0);
    expect(result.sectionsCreated).toBeGreaterThan(0);
    const store = useWorkspaceStore.getState() as unknown as Record<string, unknown[]>;
    const sectionIds = new Set((store.sections as { id: string }[]).map((s) => s.id));
    const subjectIds = new Set((store.subjects as { id: string }[]).map((s) => s.id));
    const facultyIds = new Set((store.faculty as { id: string }[]).map((f) => f.id));
    const roomIds = new Set((store.rooms as { id: string }[]).map((r) => r.id));
    for (const a of store.teachingAllotments as { sectionId: string; subjectId: string; facultyId: string }[]) {
      expect(a.sectionId).not.toMatch(/^(SEC_|SUB_|FAC_)/);
      expect(sectionIds.has(a.sectionId)).toBe(true);
      expect(subjectIds.has(a.subjectId)).toBe(true);
      expect(facultyIds.has(a.facultyId)).toBe(true);
    }
    for (const s of store.sections as { roomId?: string | null }[]) {
      if (s.roomId != null) expect(roomIds.has(s.roomId)).toBe(true);
    }
  });

  it('stores CDC periods and elective positions in canonical 0-based teaching coordinates', () => {
    const parsed = {
      templateVersion: '1.0.0',
      term: '2026-27 ODD',
      config: {
        templateVersion: '1.0.0', term: '2026-27 ODD',
        workingDays: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'],
        periodsPerDay: 7, firstTeachingPeriod: 1, facultyCadenceRequired: false,
        breakCountsAsGap: true, labMaxDurationPerDay: 3, electivePositions: [1, 3, 5],
        finalYearFreeClasses: true, generationScope: 'INSTITUTION', roomBindingMode: 'AUTO',
      },
      branches: [{ row: 2, branch: 'CSE', name: 'Computer Science', code: 'CSE', workingDays: ['MONDAY'], periodsPerDay: 7, firstTeachingPeriod: 1 }],
      sections: [{ row: 2, branch: 'CSE', year: 3, semester: 5, section: 'CSE-A', strength: 60, homeroomRoomNo: '1021', advisorCode: 'VTR', labBatches: [], finalYear: false }],
      faculty: [{ row: 2, code: 'VTR', name: 'Ms. Varsha Thakur', role: 'ASSISTANT_PROFESSOR', branches: ['CSE'], years: [3], staffKind: 'TEACHING', minLoadWeek: null, maxLoadWeek: null, maxPeriodsDay: null, unavailable: [] }],
      subjects: [{ row: 2, branch: 'CSE', code: 'CNS', title: 'Computer Networks', courseCode: 'A8519', type: 'THEORY', weeklyHours: 7, durationPeriods: 1, labMode: '', batchesPerSection: null, electiveGroup: '' }],
      rooms: [{ row: 2, roomNo: '1021', name: 'Theory Room 1021', type: 'THEORY', capacity: 70, owningBranch: 'CSE' }],
      allotment: [{ row: 2, branch: 'CSE', year: 3, section: 'CSE-A', subjectCode: 'CNS', facultyCode: 'VTR', weeklyHours: 7, primary: true, locked: true }],
      fixedClasses: [{ row: 2, branch: 'CSE', year: 3, section: 'CSE-A', subjectCode: 'CNS', facultyCode: 'VTR', roomNo: '1021', day: 'MONDAY', period: 1, duration: 1, note: '' }],
      electives: [{ row: 2, group: 'Basket', branch: 'CSE', year: 3, semester: 5, positions: [1, 3, 5], optionSubject: 'CNS', facultyCode: 'VTR', roomNo: '1021', capacity: 80, eligibleSections: ['CSE-A'] }],
      breaks: [],
      issues: [],
    } as never;
    const empty = {
      departments: [], sections: [], subjects: [], faculty: [], rooms: [], breaks: [],
      allotments: [], fixedSessions: [], electiveGroups: [],
    };
    const plan = buildImportPlan(parsed, empty as never);
    const cdc = plan.fixedSessions.find((f) => f.kind === 'fixedSession');
    expect(cdc).toBeTruthy();
    // Workbook period 1 (1-based) must be stored as canonical 0-based 0.
    expect((cdc!.payload as { startPeriod: number }).startPeriod).toBe(0);
    const grp = plan.electiveGroups.find((g) => g.kind === 'electiveGroup');
    expect(grp).toBeTruthy();
    expect((grp!.payload as { slotPositions: number[] }).slotPositions).toEqual([0, 2, 4]);
  });

  const importDemoIntoStore = () => {
    const bytes = fs.readFileSync(path.join(process.cwd(), 'public/templates/orqestra-allotment-demo.xlsx'));
    const wb = parseAllotmentWorkbookFromBytes(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const empty = {
      departments: [], sections: [], subjects: [], faculty: [], rooms: [], breaks: [],
      allotments: [], fixedSessions: [], electiveGroups: [],
    };
    const plan = buildImportPlan(wb, empty as never);
    return applyImportPlan(plan);
  };

  it('derives schedulable wiring from the demo allotments on first-time import', () => {
    const result = importDemoIntoStore();
    expect(result).toMatchObject({
      departmentsCreated: 7,
      sectionsCreated: 84,
      subjectsCreated: 308,
      facultyCreated: 237,
      roomsCreated: 188,
      breaksCreated: 2,
      allotmentsCreated: 672,
      fixedSessionsCreated: 84,
      electiveGroupsCreated: 28,
      electiveOptionsCreated: 84,
    });
    const store = useWorkspaceStore.getState();
    const department = store.departments.find((d) => d.code === 'CSE');
    expect(department).toBeTruthy();
    const deptId = department!.id;

    // Department filtering (what GeneratePage does) must find everything:
    // subjects, faculty (singular departmentId), elective groups, rooms.
    // CSE carries 44 subjects (8 core + 3 electives x 4 years).
    expect(store.subjects.filter((s) => s.departmentId === deptId)).toHaveLength(44);
    expect(store.faculty.filter((f) => f.departmentId === deptId || (f.departmentIds ?? []).includes(deptId)).length).toBeGreaterThanOrEqual(51);
    expect(store.faculty.every((f) => !String(f.departmentId).startsWith('DEPT_'))).toBe(true);
    // One basket per branch PER YEAR (placeElectives blocks every eligible
    // section at the group slots; an all-years group strangles a 36-section
    // branch into 4 teaching slots/day).
    const groups = store.electiveGroups.filter((g) => g.departmentId === deptId);
    expect(groups).toHaveLength(4);
    for (const g of groups) {
      expect(g.slotPositions).toEqual([4, 5, 6]);
      expect(g.sectionsEligible).toHaveLength(9);
      expect(g.options).toHaveLength(3);
    }
    const roomIds = new Set(store.rooms.map((r) => r.id));
    for (const opt of groups[0]!.options) {
      expect(opt.roomId).toBeTruthy();
      expect(roomIds.has(opt.roomId!)).toBe(true);
      expect(opt.facultyId).toBeTruthy();
    }

    // Requirements derived from allotted hours: 8 subjects per section
    // (5 theory x 2h + 3 labs x 1 session), sessionsPerWeek 5*2+3*1 = 13.
    const sections = store.sections.filter((s) => s.departmentId === deptId);
    expect(sections).toHaveLength(36);
    for (const section of sections) {
      expect(section.subjectRequirements).toHaveLength(8);
      const total = section.subjectRequirements.reduce((n, r) => n + r.sessionsPerWeek, 0);
      expect(total).toBe(13);
    }
    // Core subjects have eligible faculty + sections wired (no dangling ids).
    const facultyIds = new Set(store.faculty.map((f) => f.id));
    const sectionIds = new Set(store.sections.map((s) => s.id));
    for (const subject of store.subjects) {
      expect(subject.eligibleSectionIds.length).toBeGreaterThan(0);
      for (const sid of subject.eligibleSectionIds) expect(sectionIds.has(sid), `${subject.code} eligibleSection ${sid}`).toBe(true);
      for (const fid of subject.eligibleFacultyIds) expect(facultyIds.has(fid)).toBe(true);
    }
    const core = store.subjects.filter((s) => !s.isElective);
    for (const subject of core) expect(subject.eligibleFacultyIds.length).toBeGreaterThan(0);

    // CDC fixed sessions: one per section (84), canonical 0-based period 0 (workbook P1).
    expect(store.fixedSessions).toHaveLength(84);
    for (const f of store.fixedSessions) expect(f.startPeriod).toBe(0);
    // Section homerooms resolved to real room ids (roomNo fallback).
    for (const section of sections) {
      if (section.roomId != null) expect(roomIds.has(section.roomId)).toBe(true);
    }
  });

  it('generates a valid timetable for every branch of the imported demo', async () => {
    importDemoIntoStore();
    const store = useWorkspaceStore.getState();
    const svc = new GenerationService();
    const expectedSections: Record<string, number> = {
      CSE: 36, CSD: 12, CSM: 4, MEC: 8, CIVIL: 4, EEE: 8, ECE: 12,
    };
    const statusByCode: Record<string, string> = {};
    for (const department of store.departments) {
      const sections = store.sections.filter((s) => s.departmentId === department.id);
      const subjects = store.subjects.filter((s) => s.departmentId === department.id);
      const faculty = store.faculty.filter(
        (f) => f.departmentId === department.id || (f.departmentIds ?? []).includes(department.id),
      );
      const rooms = store.rooms.filter((r) => !r.departmentId || r.departmentId === department.id);
      const breaks = getDepartmentBreaks(store.breaks, department.id);
      expect(sections).toHaveLength(expectedSections[department.code]);
      const preflight = svc.preflight({ department, sections, subjects, faculty, breaks, rooms });
      expect(preflight.verdict, `${department.code} preflight`).toBe('READY');
      const config: TimetableConfiguration = {
        workingDays: department.workingDays,
        periodsPerDay: department.periodsPerDay,
        periodDefinitions: Array.from({ length: department.periodsPerDay }, (_, i) => ({
          index: i,
          label: `Period ${i + 1}`,
        })),
        sections,
        subjects,
        faculty,
        rooms,
        breaks,
        teachingAllotments: store.teachingAllotments.filter((a) => sections.some((s) => s.id === a.sectionId)),
        fixedSessions: store.fixedSessions.filter((f) => sections.some((s) => s.id === f.sectionId)),
        electiveGroups: store.electiveGroups.filter((g) => g.departmentId === department.id),
        hardConstraints: DEFAULT_HARD_CONSTRAINTS,
        softWeights: DEFAULT_SOFT_WEIGHTS,
        generationSettings: { ...DEFAULT_GENERATION_SETTINGS, seed: 42, maxSearchDurationMs: 120_000 },
      };
      const gen = await svc.generate({ department, sections, subjects, faculty, breaks, config, seed: 42 });
      statusByCode[department.code] = gen.status;
      expect(gen.status, `${department.code} generation`).toBe('COMPLETED');
      expect(gen.timetable).toBeTruthy();
      const entries = gen.timetable!.entries;
      // One CDC fixed class per section; elective entries = 4 year-groups
      // x 3 options x 6 days x 3 slots = 216 per branch.
      expect(entries.filter((e) => e.kind === 'CDC')).toHaveLength(sections.length);
      expect(entries.filter((e) => e.kind === 'ELECTIVE')).toHaveLength(216);
      expect(gen.validation?.isValid, `${department.code} validation`).toBe(true);
      expect((gen.validation?.conflicts ?? []).filter((c) => c.severity === 'ERROR')).toEqual([]);
    }
    expect(statusByCode).toEqual({
      CSE: 'COMPLETED', CSD: 'COMPLETED', CSM: 'COMPLETED', MEC: 'COMPLETED',
      CIVIL: 'COMPLETED', EEE: 'COMPLETED', ECE: 'COMPLETED',
    });
  }, 300_000);
});
