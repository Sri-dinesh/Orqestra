import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { TimetablePage } from '@/features/timetable-editor/TimetablePage';
import { useWorkspaceStore } from '@/state/stores/workspace-store';
import { datasetMinimal } from '../../fixtures/datasets';
import type { Timetable } from '@/domain/models';

function seedStore(partial: Record<string, unknown>) {
  useWorkspaceStore.setState({
    departments: [],
    sections: [],
    subjects: [],
    faculty: [],
    rooms: [],
    breaks: [],
    timetables: [],
    teachingAllotments: [],
    fixedSessions: [],
    electiveGroups: [],
    generationSettingsOverrides: {},
    membership: null,
    activeDepartmentId: null,
    activeTimetableId: null,
    ...partial,
  } as never);
}

function makeTimetable(departmentId: string, sectionId: string): Timetable {
  return {
    id: 'tt_hooks_test',
    departmentId,
    name: 'Hooks test timetable',
    status: 'VALID',
    configurationSnapshot: {
      fingerprint: 'fp_test',
      workingDays: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'],
      periodsPerDay: 6,
      sectionIds: [sectionId],
      subjectRequirementCounts: {},
    },
    entries: [
      {
        id: 'e1',
        sectionId,
        subjectId: 'MATH',
        facultyId: 'F0',
        dayIndex: 0,
        startPeriod: 0,
        durationPeriods: 1,
        roomId: null,
        source: 'GENERATED',
        revision: 1,
      },
    ],
    generationMetadata: null,
    revision: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    validationSummary: {
      isValid: true,
      hardConflictCount: 0,
      softViolationCount: 0,
      conflicts: [],
      warnings: [],
      checkedAt: new Date().toISOString(),
      validatorVersion: 'test',
    },
  } as unknown as Timetable;
}

describe('TimetablePage hooks stability (department removed while mounted)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows DepartmentNotFound instead of crashing when the department disappears', () => {
    const ds = datasetMinimal();
    const timetable = makeTimetable(ds.department.id, ds.sections[0].id);
    seedStore({
      departments: [ds.department],
      sections: ds.sections,
      subjects: ds.subjects,
      faculty: ds.faculty,
      timetables: [timetable],
      activeDepartmentId: ds.department.id,
      activeTimetableId: timetable.id,
    });

    render(
      <MemoryRouter initialEntries={[`/departments/${ds.department.id}/timetable`]}>
        <Routes>
          <Route path="/departments/:departmentId/timetable" element={<TimetablePage />} />
        </Routes>
      </MemoryRouter>,
    );

    // Sanity: first render is the full timetable page (all hooks consumed).
    expect(screen.getByText(/Hooks test timetable/)).toBeDefined();

    // Simulate term switch / deletion: same mounted component, department gone.
    act(() => {
      useWorkspaceStore.setState({ departments: [] });
    });

    expect(screen.getByText('Department Not Found')).toBeDefined();
    expect(screen.getByText(ds.department.id)).toBeDefined();
  });

  it('renders DepartmentNotFound directly for an unknown department id', () => {
    seedStore({});
    render(
      <MemoryRouter initialEntries={[`/departments/dept_gone/timetable`]}>
        <Routes>
          <Route path="/departments/:departmentId/timetable" element={<TimetablePage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText('Department Not Found')).toBeDefined();
    expect(screen.getByText('dept_gone')).toBeDefined();
  });
});
