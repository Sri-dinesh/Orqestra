import { describe, expect, it } from 'vitest';
import { validateTimetable } from '@/domain/validation/engine';
import { buildConfigurationSnapshot, normalizeSubject } from '@/domain/configuration/normalize';
import { timetableConfigurationSchema } from '@/domain/schemas';
import { computeLabCapacity, computeSectionRequirement } from '@/domain/scheduler/feasibility';
import { generateId } from '@/domain/models/ids';
import type { Timetable, TimetableEntry } from '@/domain/models';
import { datasetMinimal } from '../../fixtures/datasets';

function makeTimetable(ds: ReturnType<typeof datasetMinimal>, entries: TimetableEntry[]): Timetable {
  return {
    id: generateId('tt'),
    departmentId: ds.department.id,
    configurationSnapshot: buildConfigurationSnapshot(ds.config),
    entries,
    status: 'GENERATED',
    validationSummary: null,
    generationMetadata: null,
    revision: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function entry(
  overrides: Partial<TimetableEntry> & {
    sectionId: string;
    subjectId: string;
    facultyId: string;
    dayIndex: number;
    startPeriod: number;
  },
): TimetableEntry {
  return {
    id: generateId('entry'),
    roomId: null,
    durationPeriods: 1,
    source: 'GENERATED',
    revision: 0,
    ...overrides,
  };
}

/** Minimal dataset with the lab stretched to three consecutive periods. */
function threeHourLabDataset() {
  const ds = datasetMinimal();
  const phyl = ds.subjects.find((s) => s.code === 'PHYL')!;
  ds.subjects = ds.subjects.map((s) => (s.id === phyl.id ? { ...s, durationPeriods: 3 } : s));
  ds.config = { ...ds.config, subjects: ds.subjects };
  return ds;
}

describe('3-period labs (C23/C24 regression)', () => {
  it('counts the real block duration in section requirements', () => {
    const ds = threeHourLabDataset();
    const report = computeSectionRequirement(ds.sections[0], ds.subjects);
    // MATH 4 + PHY 3 + lab 1 × 3 periods.
    expect(report.requiredPeriods).toBe(10);
    expect(report.labSessions).toBe(1);
    expect(report.labSessionsByDuration).toEqual({ 3: 1 });
  });

  it('computes lab capacity for the requested block duration', () => {
    // 5 days × 6 teaching periods: floor(6/3) = 2 three-period blocks per day.
    expect(computeLabCapacity(5, 6, [], 3)).toBe(10);
    expect(computeLabCapacity(5, 6, [], 2)).toBe(15);
  });

  it('never rewrites a valid lab duration during normalization', () => {
    const ds = threeHourLabDataset();
    const phyl = ds.subjects.find((s) => s.code === 'PHYL')!;
    expect(normalizeSubject(phyl).durationPeriods).toBe(3);
  });

  it('accepts a timetable whose lab occupies three periods', () => {
    const ds = threeHourLabDataset();
    const sectionA = ds.sections[0];
    const math = ds.subjects.find((s) => s.code === 'MATH')!;
    const phy = ds.subjects.find((s) => s.code === 'PHY')!;
    const phyl = ds.subjects.find((s) => s.code === 'PHYL')!;

    const entries: TimetableEntry[] = [];
    for (let i = 0; i < 4; i++) {
      entries.push(entry({ sectionId: sectionA.id, subjectId: math.id, facultyId: 'F0', dayIndex: Math.floor(i / 2), startPeriod: (i % 2) * 3 }));
    }
    for (let i = 0; i < 3; i++) {
      entries.push(entry({ sectionId: sectionA.id, subjectId: phy.id, facultyId: 'F1', dayIndex: Math.floor(i / 2), startPeriod: (i % 2) * 3 + 1 }));
    }
    // Day 4, periods 0–2: a single 3-period lab block.
    entries.push(entry({ sectionId: sectionA.id, subjectId: phyl.id, facultyId: 'F1', dayIndex: 4, startPeriod: 0, durationPeriods: 3 }));

    const result = validateTimetable(makeTimetable(ds, entries), ds.config);
    expect(result.isValid).toBe(true);
    expect(result.conflicts.some((c) => c.type === 'LAB_NOT_CONSECUTIVE')).toBe(false);
  });
});

describe('configuration schema round-trip (C25)', () => {
  it('keeps rooms, breaks, constraint flags and gap settings', () => {
    const ds = datasetMinimal();
    const config = {
      ...ds.config,
      rooms: [
        {
          id: 'room_1',
          departmentId: ds.department.id,
          code: 'R101',
          name: 'Room 101',
          capacity: 60,
          type: 'THEORY' as const,
          active: true,
        },
      ],
      breaks: [
        {
          id: 'break_1',
          name: 'Lunch',
          dayIndex: null,
          startPeriod: 4,
          durationPeriods: 1,
        },
      ],
      generationSettings: {
        ...ds.config.generationSettings,
        maxConsecutiveTheory: 2,
        maxGapsPerDay: 3,
      },
      hardConstraints: {
        ...ds.config.hardConstraints,
        enforceRoomCollision: false,
        enforceBreaks: false,
      },
    };

    const parsed = timetableConfigurationSchema.parse(config);
    expect(parsed.rooms).toHaveLength(1);
    expect(parsed.breaks).toHaveLength(1);
    expect(parsed.hardConstraints.enforceRoomCollision).toBe(false);
    expect(parsed.hardConstraints.enforceBreaks).toBe(false);
    expect(parsed.generationSettings.maxConsecutiveTheory).toBe(2);
    expect(parsed.generationSettings.maxGapsPerDay).toBe(3);
  });
});

describe('hard-constraint flags', () => {
  it('stops reporting section collisions when the flag is off', () => {
    const ds = datasetMinimal();
    const sectionA = ds.sections[0];
    const math = ds.subjects.find((s) => s.code === 'MATH')!;
    const entries = [
      entry({ sectionId: sectionA.id, subjectId: math.id, facultyId: 'F0', dayIndex: 0, startPeriod: 0 }),
      entry({ sectionId: sectionA.id, subjectId: math.id, facultyId: 'F1', dayIndex: 0, startPeriod: 0 }),
    ];

    const on = validateTimetable(makeTimetable(ds, entries), ds.config);
    expect(on.conflicts.some((c) => c.type === 'SECTION_TIME_CONFLICT')).toBe(true);

    const relaxed = {
      ...ds.config,
      hardConstraints: { ...ds.config.hardConstraints, enforceSectionCollision: false },
    };
    const off = validateTimetable(makeTimetable(ds, entries), relaxed);
    expect(off.conflicts.some((c) => c.type === 'SECTION_TIME_CONFLICT')).toBe(false);
  });

  it('stops reporting requirement mismatches when the flag is off', () => {
    const ds = datasetMinimal();
    const empty = makeTimetable(ds, []);

    const on = validateTimetable(empty, ds.config);
    expect(on.conflicts.some((c) => c.type === 'MISSING_REQUIRED_SESSION')).toBe(true);

    const relaxed = {
      ...ds.config,
      hardConstraints: { ...ds.config.hardConstraints, enforceRequirementCounts: false },
    };
    const off = validateTimetable(makeTimetable(ds, []), relaxed);
    expect(off.conflicts.some((c) => c.type === 'MISSING_REQUIRED_SESSION')).toBe(false);
  });
});
