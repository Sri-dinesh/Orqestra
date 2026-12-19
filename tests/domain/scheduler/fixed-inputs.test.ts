// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { generateTimetable } from '@/domain/scheduler/engine';
import { validateTimetable } from '@/domain/validation/engine';
import { allocateFreeClasses } from '@/domain/scheduler/free-class';
import { applyEditCommand, type EditCommand } from '@/application/timetable-edit-commands';
import { buildConfigurationSnapshot } from '@/domain/configuration/normalize';
import { DEFAULT_GENERATION_SETTINGS, DEFAULT_HARD_CONSTRAINTS } from '@/domain/policies';
import { generateId } from '@/domain/models/ids';
import type {
  Department,
  ElectiveGroup,
  Faculty,
  FixedSession,
  Room,
  Section,
  Subject,
  TeachingAllotment,
  Timetable,
  TimetableConfiguration,
  TimetableEntry,
} from '@/domain/models';

const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'] as const;

function faculty(id: string, extra: Partial<Faculty> = {}): Faculty {
  return {
    id,
    departmentId: 'dept1',
    facultyCode: id.toUpperCase(),
    name: `Faculty ${id}`,
    subjectIds: [],
    sectionIds: [],
    availability: [],
    preferredSlots: [],
    maxPeriodsPerDay: null,
    maxPeriodsPerWeek: null,
    active: true,
    ...extra,
  };
}

function subject(code: string, extra: Partial<Subject> = {}): Subject {
  return {
    id: code,
    departmentId: 'dept1',
    code,
    name: `${code} Course`,
    type: 'THEORY',
    sessionsPerWeek: 2,
    durationPeriods: 1,
    eligibleFacultyIds: ['F1', 'F2'],
    eligibleSectionIds: ['SEC1'],
    active: true,
    ...extra,
  };
}

function section(id: string, extra: Partial<Section> = {}): Section {
  return {
    id,
    departmentId: 'dept1',
    name: id,
    year: 2,
    semester: 3,
    studentCount: 60,
    subjectRequirements: [],
    active: true,
    ...extra,
  };
}

function room(id: string, type: Room['type'], capacity = 80): Room {
  return { id, departmentId: 'dept1', code: id, name: id, capacity, type, active: true } as Room;
}

const department: Department = {
  id: 'dept1',
  code: 'CSE',
  name: 'Computer Science',
  workingDays: [...DAYS],
  periodsPerDay: 6,
  status: 'READY',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function baseConfig(overrides: Partial<TimetableConfiguration> = {}): TimetableConfiguration {
  return {
    workingDays: [...DAYS],
    periodsPerDay: 6,
    periodDefinitions: Array.from({ length: 6 }, (_, i) => ({ index: i, label: `P${i + 1}` })),
    sections: [
      section('SEC1', {
        subjectRequirements: [
          { id: 'r1', subjectId: 'MATH', sessionsPerWeek: 2 },
          { id: 'r2', subjectId: 'PHY', sessionsPerWeek: 2 },
        ],
      }),
    ],
    subjects: [subject('MATH'), subject('PHY')],
    faculty: [faculty('F1'), faculty('F2')],
    rooms: [],
    breaks: [],
    hardConstraints: { ...DEFAULT_HARD_CONSTRAINTS },
    softWeights: {
      subjectDistribution: 2,
      sectionBalance: 2,
      facultyBalance: 2,
      gapReduction: 3,
      labDistribution: 2,
      preferenceSatisfaction: 1,
    },
    generationSettings: { ...DEFAULT_GENERATION_SETTINGS, seed: 42 },
    ...overrides,
  };
}

function runGenerate(config: TimetableConfiguration) {
  return generateTimetable({
    department,
    sections: config.sections,
    subjects: config.subjects,
    faculty: config.faculty,
    config,
    seed: 42,
    maxDurationMs: 15_000,
    maxExploredNodes: 2_000_000,
    cancellation: { isCancelled: () => false },
  });
}

function entry(overrides: Partial<TimetableEntry>): TimetableEntry {
  return {
    id: generateId('entry'),
    sectionId: 'SEC1',
    subjectId: 'MATH',
    facultyId: 'F1',
    dayIndex: 0,
    startPeriod: 0,
    durationPeriods: 1,
    roomId: null,
    ...overrides,
  } as TimetableEntry;
}

function timetableOf(config: TimetableConfiguration, entries: TimetableEntry[]): Timetable {
  return {
    id: generateId('tt'),
    departmentId: 'dept1',
    configurationSnapshot: buildConfigurationSnapshot(config),
    entries,
    status: 'GENERATED',
    validationSummary: null,
    generationMetadata: null,
    revision: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as Timetable;
}

describe('cadence (H18) when explicitly enabled', () => {
  it('validator flags adjacent same-faculty entries, but not entries separated by a gap or a break', () => {
    const config = baseConfig({
      hardConstraints: { ...DEFAULT_HARD_CONSTRAINTS, enforceCadence: true },
      subjects: [
        subject('MATH'),
        subject('PHY'),
        subject('CHEML', { type: 'LAB', durationPeriods: 2, eligibleFacultyIds: ['F1'] }),
      ],
      sections: [
        section('SEC1', {
          subjectRequirements: [
            { id: 'r1', subjectId: 'MATH', sessionsPerWeek: 2 },
            { id: 'r2', subjectId: 'PHY', sessionsPerWeek: 2 },
            { id: 'r3', subjectId: 'CHEML', sessionsPerWeek: 1 },
          ],
        }),
      ],
    });
    // Adjacent: MATH@0 and PHY@1 for F1 on day 0 → cadence violation.
    const adjacent = timetableOf(config, [
      entry({ id: 'a', subjectId: 'MATH', facultyId: 'F1', dayIndex: 0, startPeriod: 0 }),
      entry({ id: 'b', subjectId: 'PHY', facultyId: 'F1', dayIndex: 0, startPeriod: 1 }),
    ]);
    const res1 = validateTimetable(adjacent, config);
    expect(res1.conflicts.some((c) => c.type === 'CADENCE_VIOLATION')).toBe(true);

    // Lab internal periods must NOT be treated as cadence violations, and a
    // gap of one period after the lab satisfies cadence.
    const withLab = timetableOf(config, [
      entry({ id: 'lab', subjectId: 'CHEML', facultyId: 'F1', dayIndex: 0, startPeriod: 0, durationPeriods: 2 }),
      entry({ id: 'c', subjectId: 'MATH', facultyId: 'F1', dayIndex: 0, startPeriod: 3 }),
    ]);
    const res2 = validateTimetable(withLab, config);
    expect(res2.conflicts.some((c) => c.type === 'CADENCE_VIOLATION')).toBe(false);
  });

  it('solver respects cadence on a small instance', () => {
    const config = baseConfig({
      hardConstraints: { ...DEFAULT_HARD_CONSTRAINTS, enforceCadence: true },
    });
    const result = runGenerate(config);
    expect(result.status).toBe('COMPLETED');
    const entries = result.timetable!.entries;
    // No two entries of the same faculty on the same day may be adjacent.
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const a = entries[i];
        const b = entries[j];
        if (a.facultyId === b.facultyId && a.dayIndex === b.dayIndex) {
          const gap = Math.max(a.startPeriod - (b.startPeriod + b.durationPeriods), b.startPeriod - (a.startPeriod + a.durationPeriods));
          expect(gap).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe('first-period ban (H21) derivation', () => {
  it('validator flags a class advisor teaching the first period', () => {
    const config = baseConfig({
      sections: [
        section('SEC1', {
          classAdvisorFacultyId: 'F1',
          subjectRequirements: [{ id: 'r1', subjectId: 'MATH', sessionsPerWeek: 1 }],
        }),
      ],
      subjects: [subject('MATH')],
    });
    const tt = timetableOf(config, [
      entry({ id: 'x', subjectId: 'MATH', facultyId: 'F1', dayIndex: 0, startPeriod: 0 }),
    ]);
    const res = validateTimetable(tt, config);
    expect(res.conflicts.some((c) => c.type === 'FIRST_PERIOD_BAN_VIOLATION')).toBe(true);
  });

  it('validator flags an HOD teaching the first period even without an advisor link', () => {
    const config = baseConfig({
      faculty: [faculty('F1', { isHod: true }), faculty('F2')],
      subjects: [subject('MATH')],
      sections: [
        section('SEC1', {
          subjectRequirements: [{ id: 'r1', subjectId: 'MATH', sessionsPerWeek: 1 }],
        }),
      ],
    });
    const tt = timetableOf(config, [
      entry({ id: 'y', subjectId: 'MATH', facultyId: 'F1', dayIndex: 1, startPeriod: 0 }),
    ]);
    const res = validateTimetable(tt, config);
    expect(res.conflicts.some((c) => c.type === 'FIRST_PERIOD_BAN_VIOLATION')).toBe(true);
  });
});

describe('allotment binding (H02)', () => {
  const allotment: TeachingAllotment = {
    id: 'al1',
    sectionId: 'SEC1',
    subjectId: 'MATH',
    facultyId: 'F2',
    weeklyHours: 2,
    isPrimary: true,
    locked: true,
  } as TeachingAllotment;

  it('solver binds the primary faculty for the allotted (section, subject)', () => {
    const config = baseConfig({ teachingAllotments: [allotment] });
    const result = runGenerate(config);
    expect(result.status).toBe('COMPLETED');
    const math = result.timetable!.entries.filter((e) => e.subjectId === 'MATH');
    expect(math.length).toBeGreaterThan(0);
    expect(math.every((e) => e.facultyId === 'F2')).toBe(true);
  });

  it('validator flags ALLOTMENT_MISMATCH when another faculty teaches the allotted pair', () => {
    const config = baseConfig({ teachingAllotments: [allotment] });
    const tt = timetableOf(config, [
      entry({ id: 'z', subjectId: 'MATH', facultyId: 'F1', dayIndex: 0, startPeriod: 2 }),
    ]);
    const res = validateTimetable(tt, config);
    expect(res.conflicts.some((c) => c.type === 'ALLOTMENT_MISMATCH')).toBe(true);
  });
});

describe('canonical 0-based coordinates', () => {
  it('places a canonical period-2 CDC session (0-based 1) without shifting it', () => {
    const fs: FixedSession = {
      id: 'fsP2',
      kind: 'CDC',
      sectionId: 'SEC1',
      subjectId: 'MATH',
      facultyId: 'F1',
      roomId: null,
      dayIndex: 0,
      startPeriod: 1, // canonical 0-based teaching index 1 = period 2
      durationPeriods: 1,
    };
    const config = baseConfig({
      fixedSessions: [fs],
      sections: [
        section('SEC1', {
          subjectRequirements: [
            { id: 'r1', subjectId: 'MATH', sessionsPerWeek: 3 },
            { id: 'r2', subjectId: 'PHY', sessionsPerWeek: 2 },
          ],
        }),
      ],
    });
    const result = runGenerate(config);
    expect(result.status).toBe('COMPLETED');
    const cdc = result.timetable!.entries.filter((e) => e.kind === 'CDC');
    expect(cdc.length).toBe(1);
    expect(cdc[0].startPeriod).toBe(1);
    expect(result.validation?.isValid).toBe(true);
  });

  it('still tolerates a legacy 1-based last-period value (== teachingPerDay)', () => {
    const fs: FixedSession = {
      id: 'fsLast',
      kind: 'CDC',
      sectionId: 'SEC1',
      subjectId: 'MATH',
      facultyId: 'F1',
      roomId: null,
      dayIndex: 1,
      startPeriod: 6, // legacy workbook period 6 of 6 → canonical index 5
      durationPeriods: 1,
    };
    const config = baseConfig({
      fixedSessions: [fs],
      sections: [
        section('SEC1', {
          subjectRequirements: [
            { id: 'r1', subjectId: 'MATH', sessionsPerWeek: 3 },
            { id: 'r2', subjectId: 'PHY', sessionsPerWeek: 2 },
          ],
        }),
      ],
    });
    const result = runGenerate(config);
    expect(result.status).toBe('COMPLETED');
    const cdc = result.timetable!.entries.filter((e) => e.kind === 'CDC');
    expect(cdc.length).toBe(1);
    expect(cdc[0].startPeriod).toBe(5);
    expect(result.validation?.isValid).toBe(true);
  });
});

describe('CDC fixed sessions (H03)', () => {
  const fs: FixedSession = {
    id: 'fs1',
    kind: 'CDC',
    sectionId: 'SEC1',
    subjectId: 'MATH',
    facultyId: 'F1',
    roomId: null,
    dayIndex: 2,
    // Canonical 0-based teaching index: period 3 (workbook 1-based 3 is
    // converted to 2 at import-plan time).
    startPeriod: 2,
    durationPeriods: 1,
  };

  it('solver pre-places the CDC session at the converted grid slot and never moves it', () => {
    const config = baseConfig({
      fixedSessions: [fs],
      sections: [
        section('SEC1', {
          subjectRequirements: [
            { id: 'r1', subjectId: 'MATH', sessionsPerWeek: 3 },
            { id: 'r2', subjectId: 'PHY', sessionsPerWeek: 2 },
          ],
        }),
      ],
    });
    const result = runGenerate(config);
    expect(result.status).toBe('COMPLETED');
    const cdc = result.timetable!.entries.filter((e) => e.kind === 'CDC');
    expect(cdc.length).toBe(1);
    expect(cdc[0].dayIndex).toBe(2);
    // Canonical 0-based teaching index 2 → grid slot 2 (no breaks).
    expect(cdc[0].startPeriod).toBe(2);
    expect(cdc[0].isFixed).toBe(true);
    expect(result.validation?.isValid).toBe(true);
  });

  it('validator flags a moved CDC entry as FIXED_ENTRY_MOVED', () => {
    const config = baseConfig({ fixedSessions: [fs] });
    const tt = timetableOf(config, [
      entry({ id: 'cdc1', subjectId: 'MATH', facultyId: 'F1', dayIndex: 2, startPeriod: 4, kind: 'CDC', isFixed: true }),
    ]);
    const res = validateTimetable(tt, config);
    expect(res.conflicts.some((c) => c.type === 'FIXED_ENTRY_MOVED')).toBe(true);
  });

  it('editor rejects edits to locked CDC entries', () => {
    const config = baseConfig();
    const tt = timetableOf(config, [
      entry({ id: 'cdc1', subjectId: 'MATH', facultyId: 'F1', dayIndex: 0, startPeriod: 1, kind: 'CDC', isFixed: true }),
    ]);
    const cmd: EditCommand = {
      operation: 'MOVE_ENTRY',
      payload: { entryId: 'cdc1', dayIndex: 0, startPeriod: 3 },
      affectedEntryIds: ['cdc1'],
      timestamp: '2026-01-01T00:00:00.000Z',
    } as EditCommand;
    const outcome = applyEditCommand(tt, cmd);
    expect(outcome.error).toBe('LOCKED_ENTRY_EDIT');
    expect(tt.entries[0].startPeriod).toBe(1);
  });
});

describe('elective groups (H11-H14)', () => {
  it('solver places one entry per option at every group slot and blocks the section there', () => {
    const group: ElectiveGroup = {
      id: 'eg1',
      name: 'Basket',
      departmentId: 'dept1',
      year: 2,
      semester: 3,
      sectionsEligible: ['SEC1'],
      // Canonical 0-based positions: workbook 1;3 converts to 0 and 2 at import.
      slotPositions: [0, 2],
      options: [
        { id: 'o1', subjectId: 'AI', facultyId: 'F1', roomId: 'R1', capacity: 80 },
        { id: 'o2', subjectId: 'ML', facultyId: 'F2', roomId: 'R2', capacity: 80 },
      ],
    } as ElectiveGroup;
    const config = baseConfig({
      electiveGroups: [group],
      rooms: [room('R1', 'THEORY'), room('R2', 'THEORY')],
      subjects: [
        subject('MATH'),
        subject('PHY'),
        subject('AI', { isElective: true, eligibleFacultyIds: ['F1'], eligibleSectionIds: ['SEC1'] }),
        subject('ML', { isElective: true, eligibleFacultyIds: ['F2'], eligibleSectionIds: ['SEC1'] }),
      ],
    });
    const result = runGenerate(config);
    expect(result.status).toBe('COMPLETED');
    const electives = result.timetable!.entries.filter((e) => e.kind === 'ELECTIVE');
    // Every day × 2 positions × 2 options.
    expect(electives.length).toBe(DAYS.length * 2 * 2);
    expect(new Set(electives.map((e) => e.startPeriod))).toEqual(new Set([0, 2]));
    expect(result.metadata?.electiveSlotsPlaced).toBe(electives.length);
    // No ordinary entry of the participating section occupies a group slot.
    const ordinary = result.timetable!.entries.filter((e) => e.kind !== 'ELECTIVE');
    for (const e of ordinary) {
      expect([0, 2]).not.toContain(e.startPeriod);
    }
    expect(result.validation?.isValid).toBe(true);
  });
});

describe('FREE_CLASS allocation (H23)', () => {
  it('never lands on a reserved elective slot of the section\'s group (H12)', () => {
    const finalSec = section('SEC1', { isFinalYear: true, roomId: 'R1' });
    const entries: TimetableEntry[] = [
      entry({ id: 'busy', sectionId: 'SEC1', dayIndex: 0, startPeriod: 0 }),
    ];
    const out = allocateFreeClasses({
      entries,
      sections: [finalSec],
      rooms: [room('R1', 'THEORY')],
      breaks: [],
      workingDaysCount: 1,
      periodsPerDay: 3,
      teachingPerDay: 3,
      electiveBlockedSlots: [{ sectionIds: ['SEC1'], gridStart: 1 }],
    });
    const free = out.entries.filter((e) => e.kind === 'FREE_CLASS');
    expect(free.map((e) => e.startPeriod)).toEqual([2]);
  });

  it('fills idle slots of final-year sections only, skipping breaks', () => {
    const finalSec = section('SEC1', { isFinalYear: true, roomId: 'R1' });
    const juniorSec = section('SEC2', { isFinalYear: false });
    const entries: TimetableEntry[] = [
      entry({ id: 'busy', sectionId: 'SEC1', dayIndex: 0, startPeriod: 0 }),
    ];
    const out = allocateFreeClasses({
      entries,
      sections: [finalSec, juniorSec],
      rooms: [room('R1', 'THEORY'), room('R2', 'LAB')],
      breaks: [],
      workingDaysCount: 1,
      periodsPerDay: 3,
      teachingPerDay: 3,
      electiveBlockedSlots: [],
    });
    const free = out.entries.filter((e) => e.kind === 'FREE_CLASS');
    expect(free.length).toBe(2); // periods 1 and 2 on day 0 for SEC1
    expect(free.every((e) => e.sectionId === 'SEC1')).toBe(true);
    expect(free.every((e) => e.subjectId === '__FREE_CLASS__' && e.facultyId === '')).toBe(true);
    expect(free.every((e) => e.startPeriod !== 0)).toBe(true);
  });
});
