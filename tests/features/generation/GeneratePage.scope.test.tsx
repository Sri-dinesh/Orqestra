import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { GeneratePage } from '@/features/generation/GeneratePage';
import { useWorkspaceStore } from '@/state/stores/workspace-store';
import { datasetMinimal } from '../../fixtures/datasets';
import type { Department } from '@/domain/models';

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
    ...partial,
  } as never);
}

function renderPage(departmentId: string) {
  return render(
    <MemoryRouter initialEntries={[`/departments/${departmentId}/generate`]}>
      <Routes>
        <Route path="/departments/:departmentId/generate" element={<GeneratePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

function startButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: /generate/i }) as HTMLButtonElement;
}

describe('GeneratePage generation scope gating', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('department scope: Start is enabled for a feasible department', () => {
    const ds = datasetMinimal();
    seedStore({
      departments: [ds.department],
      sections: ds.sections,
      subjects: ds.subjects,
      faculty: ds.faculty,
      activeDepartmentId: ds.department.id,
    });
    renderPage(ds.department.id);
    expect(startButton().disabled).toBe(false);
  });

  it('institution scope: Start stays enabled when another branch is infeasible', () => {
    const ds = datasetMinimal();
    const emptyDept: Department = { ...ds.department, id: 'dept_empty', code: 'EMPTY', name: 'Empty Branch' };
    seedStore({
      departments: [emptyDept, ds.department],
      sections: ds.sections,
      subjects: ds.subjects,
      faculty: ds.faculty,
      activeDepartmentId: emptyDept.id,
    });
    renderPage(emptyDept.id);

    fireEvent.click(screen.getByRole('button', { name: /whole institution/i }));
    expect(startButton().disabled).toBe(false);
    expect(screen.getByText(/1\/2 branches feasible/)).toBeDefined();
  });

  it('institution scope: Start is disabled when no branch is feasible', () => {
    const ds = datasetMinimal();
    const emptyDept: Department = { ...ds.department, id: 'dept_empty', code: 'EMPTY', name: 'Empty Branch' };
    seedStore({
      departments: [emptyDept],
      activeDepartmentId: emptyDept.id,
    });
    renderPage(emptyDept.id);

    fireEvent.click(screen.getByRole('button', { name: /whole institution/i }));
    expect(startButton().disabled).toBe(true);
  });

  it('institution scope: Start is enabled when every branch is feasible', () => {
    const ds = datasetMinimal();
    const other: Department = { ...ds.department, id: 'dept_other', code: 'MECH', name: 'Mechanical' };
    const ds2 = datasetMinimal();
    seedStore({
      departments: [ds.department, other],
      sections: [
        ...ds.sections,
        ...ds2.sections.map((s) => ({ ...s, id: `other_${s.id}`, departmentId: other.id })),
      ],
      subjects: [
        ...ds.subjects,
        ...ds2.subjects.map((s) => ({
          ...s,
          departmentId: other.id,
          eligibleSectionIds: s.eligibleSectionIds.map((sid: string) => `other_${sid}`),
          eligibleFacultyIds: s.eligibleFacultyIds.map((fid: string) => `other_${fid}`),
        })),
      ],
      faculty: [
        ...ds.faculty,
        ...ds2.faculty.map((f) => ({ ...f, id: `other_${f.id}`, departmentId: other.id })),
      ],
      activeDepartmentId: ds.department.id,
    });
    renderPage(ds.department.id);

    fireEvent.click(screen.getByRole('button', { name: /whole institution/i }));
    expect(startButton().disabled).toBe(false);
    expect(screen.getByText(/2\/2 branches feasible/)).toBeDefined();
    expect(screen.getByRole('button', { name: /generate institution timetables/i })).toBeDefined();
  });
});
