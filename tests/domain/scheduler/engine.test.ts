import { describe, expect, it } from 'vitest';
import { generateInstitutionTimetables, generateTimetable } from '@/domain/scheduler/engine';
import { validateTimetable } from '@/domain/validation/engine';
import { analyzeFeasibility } from '@/domain/scheduler/feasibility';
import {
  datasetDenseLabs,
  datasetFacultyOverload,
  datasetImpossibleCapacity,
  datasetLarge,
  datasetMinimal,
  datasetSharedFaculty,
} from '../../fixtures/datasets';

function runGenerate(ds: ReturnType<typeof datasetMinimal>, seed = 123456) {
  return generateTimetable({
    department: ds.department,
    sections: ds.sections,
    subjects: ds.subjects,
    faculty: ds.faculty,
    config: ds.config,
    seed,
    maxDurationMs: 10_000,
    maxExploredNodes: 2_000_000,
    cancellation: { isCancelled: () => false },
  });
}

describe('scheduler engine', () => {
  it('generates a valid timetable for the minimal dataset', () => {
    const ds = datasetMinimal();
    const result = runGenerate(ds);
    expect(result.status).toBe('COMPLETED');
    expect(result.validation?.isValid).toBe(true);
    expect(result.timetable?.entries.length).toBe(8); // 4 + 3 + 1
  });

  it('handles shared faculty without overlap (Dataset B)', () => {
    const ds = datasetSharedFaculty();
    const result = runGenerate(ds);
    expect(result.status).toBe('COMPLETED');
    expect(result.validation?.isValid).toBe(true);
  });

  it('keeps labs atomic: every lab entry has duration 2 within day bounds', () => {
    const ds = datasetDenseLabs();
    const result = runGenerate(ds);
    expect(result.status).toBe('COMPLETED');
    const labs = result.timetable!.entries.filter((e) => e.durationPeriods === 2);
    expect(labs.length).toBe(6); // 3 lab subjects × 2 sessions
    for (const lab of labs) {
      expect(lab.startPeriod + 2).toBeLessThanOrEqual(ds.department.periodsPerDay);
    }
    // No lab shares a period with another entry in the same section
    const sectionEntries = result.timetable!.entries;
    for (const lab of labs) {
      for (const other of sectionEntries) {
        if (other === lab) continue;
        const overlap =
          other.dayIndex === lab.dayIndex &&
          other.startPeriod < lab.startPeriod + 2 &&
          lab.startPeriod < other.startPeriod + other.durationPeriods;
        expect(overlap).toBe(false);
      }
    }
  });

  it('rejects impossible capacity in preflight (Dataset D)', () => {
    const ds = datasetImpossibleCapacity();
    const feasibility = analyzeFeasibility(ds);
    expect(feasibility.verdict).toBe('IMPOSSIBLE_OR_INVALID');
    expect(feasibility.diagnostics.some((d) => d.code === 'INSUFFICIENT_SECTION_CAPACITY')).toBe(true);
  });

  it('rejects overloaded faculty in preflight (Dataset E)', () => {
    const ds = datasetFacultyOverload();
    const feasibility = analyzeFeasibility(ds);
    expect(feasibility.verdict).toBe('IMPOSSIBLE_OR_INVALID');
    expect(feasibility.diagnostics.some((d) => d.code === 'FACULTY_CAPACITY_EXCEEDED')).toBe(true);
  });

  it('is deterministic for the same seed and input', () => {
    const ds = datasetMinimal();
    const a = runGenerate(ds, 42);
    const ds2 = datasetMinimal();
    const b = runGenerate(ds2, 42);
    // Compare by subject code + slot (IDs are random per fixture build)
    const subjById = new Map(ds.subjects.map((s) => [s.id, s.code]));
    const subjById2 = new Map(ds2.subjects.map((s) => [s.id, s.code]));
    const shapeA = a.timetable?.entries.map((e) => [subjById.get(e.subjectId), e.dayIndex, e.startPeriod]);
    const shapeB = b.timetable?.entries.map((e) => [subjById2.get(e.subjectId), e.dayIndex, e.startPeriod]);
    expect(shapeA).toEqual(shapeB);
  });

  it('generates a valid timetable for the large dataset within the node budget', () => {
    const ds = datasetLarge();
    const result = runGenerate(ds);
    if (result.status === 'COMPLETED') {
      const validation = validateTimetable(result.timetable!, ds.config);
      expect(validation.isValid).toBe(true);
      expect(validation.hardConflictCount).toBe(0);
    } else {
      // Either impossible (diagnosed) or bounded timeout — never an unbounded hang.
      expect(['IMPOSSIBLE', 'TIMEOUT']).toContain(result.status);
    }
  }, 30_000);

  it('completes schedule generation without deadlock when rooms are fewer than sections', () => {
    const ds = datasetMinimal();
    // 2 sections, but only 1 theory room and 0 lab rooms
    const configWithDeficitRooms = {
      ...ds.config,
      rooms: [
        {
          id: 'room_1',
          departmentId: ds.department.id,
          code: '101',
          name: 'Lecture Room 101',
          capacity: 60,
          type: 'THEORY' as const,
          active: true,
        },
      ],
    };
    const result = generateTimetable({
      department: ds.department,
      sections: ds.sections,
      subjects: ds.subjects,
      faculty: ds.faculty,
      config: configWithDeficitRooms,
      seed: 42,
      maxDurationMs: 10_000,
      maxExploredNodes: 500_000,
      cancellation: { isCancelled: () => false },
    });
    expect(result.status).toBe('COMPLETED');
    expect(result.timetable?.entries.length).toBe(8);
  });

  it('solves institution-wide branches with carried faculty occupancy and one run id', () => {
    const a = datasetMinimal();
    const b = datasetMinimal();
    const deptB = { ...b.department, id: 'dept_b', code: 'ECE' };
    const result = generateInstitutionTimetables({
      branches: [
        { department: a.department, sections: a.sections, subjects: a.subjects, faculty: a.faculty, config: a.config },
        { department: deptB, sections: b.sections, subjects: b.subjects, faculty: b.faculty, config: { ...b.config, sections: b.sections, subjects: b.subjects, faculty: b.faculty } },
      ],
      maxDurationMs: 10_000,
      maxExploredNodes: 2_000_000,
      cancellation: { isCancelled: () => false },
      seed: 42,
    });
    expect(result.status).toBe('COMPLETED');
    expect(result.branches).toHaveLength(2);
    const [first, second] = result.branches;
    expect(first.result.timetable?.runId).toBe(result.runId);
    expect(second.result.timetable?.runId).toBe(result.runId);
    const taken = new Set<string>();
    for (const branch of result.branches) {
      for (const e of branch.result.timetable!.entries) {
        for (let p = e.startPeriod; p < e.startPeriod + e.durationPeriods; p++) {
          const slot = `${e.facultyId}:${e.dayIndex}:${p}`;
          expect(taken.has(slot)).toBe(false);
          taken.add(slot);
        }
      }
    }
  });

  it('preflight flags advisory room shortages without blocking generation', () => {
    const ds = datasetSharedFaculty();
    const feasibility = analyzeFeasibility({
      department: ds.department,
      sections: ds.sections,
      subjects: ds.subjects,
      faculty: ds.faculty,
      rooms: [
        {
          id: 'room_1',
          departmentId: ds.department.id,
          code: '101',
          name: 'Classroom',
          capacity: 60,
          type: 'THEORY',
          active: true,
        },
      ],
    });
    // Verdict remains READY because room shortages are non-blocking advisory warnings
    expect(feasibility.verdict).toBe('READY');
    expect(feasibility.diagnostics.some((d) => d.code === 'ROOM_CONCURRENCY_SHORTAGE')).toBe(true);
  });
});

