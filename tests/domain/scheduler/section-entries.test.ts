import { describe, expect, it } from 'vitest';
import { resolveSectionEntries } from '@/domain/scheduler/section-entries';
import type { ElectiveGroup, TimetableEntry } from '@/domain/models';

describe('resolveSectionEntries', () => {
  const groups: ElectiveGroup[] = [
    {
      id: 'grp_1',
      departmentId: 'dept_1',
      name: 'Open Elective I',
      year: 3,
      semester: 5,
      sectionsEligible: ['sec_a', 'sec_e'],
      slotPositions: [4, 5, 6],
      options: [],
    },
  ];

  const entries: TimetableEntry[] = [
    {
      id: 'e_core_a',
      sectionId: 'sec_a',
      subjectId: 'sub_1',
      facultyId: 'fac_1',
      roomId: 'room_1',
      dayIndex: 0,
      startPeriod: 0,
      durationPeriods: 1,
      source: 'GENERATED',
      revision: 0,
      kind: 'CLASS',
    },
    {
      id: 'e_core_e',
      sectionId: 'sec_e',
      subjectId: 'sub_2',
      facultyId: 'fac_2',
      roomId: 'room_2',
      dayIndex: 0,
      startPeriod: 0,
      durationPeriods: 1,
      source: 'GENERATED',
      revision: 0,
      kind: 'CLASS',
    },
    {
      id: 'e_elec_1',
      sectionId: 'sec_a',
      subjectId: 'sub_el_1',
      facultyId: 'fac_el_1',
      roomId: 'room_el_1',
      dayIndex: 0,
      startPeriod: 6,
      durationPeriods: 1,
      source: 'GENERATED',
      revision: 0,
      kind: 'ELECTIVE',
      isFixed: true,
      electiveGroupId: 'grp_1',
    },
    {
      id: 'e_elec_2',
      sectionId: 'sec_a',
      subjectId: 'sub_el_2',
      facultyId: 'fac_el_2',
      roomId: 'room_el_2',
      dayIndex: 0,
      startPeriod: 6,
      durationPeriods: 1,
      source: 'GENERATED',
      revision: 0,
      kind: 'ELECTIVE',
      isFixed: true,
      electiveGroupId: 'grp_1',
    },
  ];

  it('includes inherited elective entries for non-representative eligible sections without duplicating representative entries', () => {
    const forA = resolveSectionEntries(entries, 'sec_a', groups);
    expect(forA.map((e) => e.id)).toEqual(['e_core_a', 'e_elec_1', 'e_elec_2']);

    const forE = resolveSectionEntries(entries, 'sec_e', groups);
    expect(forE.map((e) => e.id)).toEqual(['e_core_e', 'e_elec_1', 'e_elec_2']);
  });
});
