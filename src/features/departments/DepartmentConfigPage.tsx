import { useState, useEffect, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Lock, FileSpreadsheet } from 'lucide-react';
import { Badge, Button, Card, EditModal, Field, Input, PageHeader, Select } from '@/components/ui/primitives';
import { useEditorStore } from '@/state/stores/editor-store';
import { useWorkspaceStore } from '@/state/stores/workspace-store';
import { WORKING_DAYS } from '@/domain/enums';
import type { WorkingDay } from '@/domain/enums';
import type { SubjectRequirement } from '@/domain/models';
import { createLabBatches, formatLabBatchesText } from '@/domain/models/lab-batches';
import { DepartmentNav } from '@/components/ui/DepartmentNav';
import { PeriodTimingsModal } from '@/components/ui/PeriodTimingsModal';
import { DepartmentNotFound } from '@/components/ui/DepartmentNotFound';
import { BreaksCard } from '@/components/ui/BreaksCard';
import { BulkImportModal } from '@/components/ui/BulkImportModal';
import { AllotmentImportModal } from '@/components/ui/AllotmentImportModal';
import { getDepartmentBreaks } from '@/domain/scheduler/grid-layout';

export function DepartmentConfigPage() {
  const { departmentId } = useParams();
  const navigate = useNavigate();
  const state = useWorkspaceStore();
  const showToast = useEditorStore((store) => store.showToast);
  const department = state.departments.find((d) => d.id === departmentId) ?? null;

  // Department-scoped selectors to avoid activeDepartmentId mismatch
  const sections = useMemo(
    () => state.sections.filter((s) => s.departmentId === departmentId),
    [state.sections, departmentId],
  );
  const subjects = useMemo(
    () => state.subjects.filter((s) => s.departmentId === departmentId),
    [state.subjects, departmentId],
  );
  const faculty = useMemo(
    () => state.faculty.filter((f) => f.departmentId === departmentId),
    [state.faculty, departmentId],
  );
  const rooms = useMemo(
    () => state.rooms.filter((r) => !r.departmentId || r.departmentId === departmentId),
    [state.rooms, departmentId],
  );
  const allBreaks = useWorkspaceStore((s) => s.breaks);
  const breaks = useMemo(
    () => getDepartmentBreaks(allBreaks, departmentId),
    [allBreaks, departmentId],
  );

  const [sectionName, setSectionName] = useState('');
  const [year, setYear] = useState(1);
  const [semester, setSemester] = useState(1);
  const [studentCount, setStudentCount] = useState(60);
  const [editingSectionId, setEditingSectionId] = useState<string | null>(null);
  const [sectionEditForm, setSectionEditForm] = useState({
    name: '',
    year: 1,
    semester: 1,
    studentCount: 0,
    roomNo: '',
    classAdvisor: '',
    roomId: '',
    classAdvisorFacultyId: '',
    labBatches: '',
    isFinalYear: false,
  });
  const [editingDepartment, setEditingDepartment] = useState(false);
  const [departmentEditForm, setDepartmentEditForm] = useState({ code: '', name: '' });
  const [timingsModalOpen, setTimingsModalOpen] = useState(false);
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const [allotmentImportOpen, setAllotmentImportOpen] = useState(false);

  const handleBulkImportSections = (items: any[]) => {
    if (!department) return;
    let imported = 0;
    for (const item of items) {
      if (sections.some((s) => s.name.toLowerCase() === item.name.toLowerCase())) continue;
      state.addSection({
        departmentId: department.id,
        name: item.name,
        year: item.year,
        semester: item.semester,
        studentCount: item.studentCount,
        roomNo: item.roomNo,
        classAdvisor: item.classAdvisor,
        subjectRequirements: [],
      });
      imported++;
    }
    showToast('success', `Imported ${imported} section(s).`);
  };

  useEffect(() => {
    if (departmentId && state.activeDepartmentId !== departmentId) {
      state.setActiveDepartment(departmentId);
    }
  }, [departmentId, state.activeDepartmentId, state.setActiveDepartment]);

  useEffect(() => {
    if (!departmentId) {
      if (state.departments.length > 0) {
        const targetId = state.activeDepartmentId && state.departments.some((d) => d.id === state.activeDepartmentId)
          ? state.activeDepartmentId
          : state.departments[0].id;
        navigate(`/departments/${targetId}/configuration`, { replace: true });
      } else {
        navigate('/dashboard', { replace: true });
      }
    }
  }, [departmentId, state.departments, state.activeDepartmentId, navigate]);

  if (!department) {
    return <DepartmentNotFound requestedId={departmentId} targetPage="configuration" />;
  }

  const membership = state.membership;
  const isForeignDeptForHod =
    membership?.role === 'HOD' &&
    Boolean(membership.departmentId) &&
    membership.departmentId !== departmentId;
  const isFaculty = membership?.role === 'FACULTY';
  const isReadOnly = Boolean(isForeignDeptForHod || isFaculty);

  const isReady = sections.length > 0 && subjects.length > 0 && faculty.length > 0;

  const updateDays = (day: WorkingDay, checked: boolean) => {
    if (isReadOnly) return;
    const next = checked
      ? Array.from(new Set([...department.workingDays, day]))
      : department.workingDays.filter((d) => d !== day);
    if (next.length === 0) return;
    state.updateDepartment(department.id, { workingDays: next });
  };

  const requirementsForSection = (sectionId: string): SubjectRequirement[] =>
    state.sections.find((s) => s.id === sectionId)?.subjectRequirements ?? [];

  return (
    <div className="space-y-6">
      <DepartmentNav />

      {isReadOnly && (
        <div className="rounded-md border border-amber-200 bg-amber-50/80 p-3.5 flex items-center gap-2.5 text-xs text-amber-900">
          <Lock className="w-4 h-4 text-amber-700 shrink-0" />
          <span>
            You are viewing this department in <strong>read-only mode</strong> ({isFaculty ? 'Teaching Faculty' : 'Different Department HOD'}). Configuration, timings, and sections cannot be modified.
          </span>
        </div>
      )}

      <PageHeader
        eyebrow="Department setup"
        title={`${department.code} — Configuration`}
        actions={
          <>
            <Badge tone={department.status === 'READY' ? 'green' : 'amber'}>{department.status}</Badge>
            {!isReadOnly && (
              <Button
                variant="secondary"
                onClick={() => {
                  setDepartmentEditForm({ code: department.code, name: department.name });
                  setEditingDepartment(true);
                }}
              >
                Edit details
              </Button>
            )}
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Academic period details">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Teaching periods per day" hint="Breaks (e.g. lunch) add their own columns and are never counted here.">
              <Input
                type="number"
                min={1}
                max={12}
                value={department.periodsPerDay}
                disabled={isReadOnly}
                onChange={(e) =>
                  state.updateDepartment(department.id, {
                    periodsPerDay: Math.max(1, Math.min(12, Number(e.target.value) || 1)),
                  })
                }
                aria-label="Periods per day"
              />
            </Field>
            <Field label="Configuration Status" hint="Auto-evaluated based on academic readiness">
              <div className="flex items-center gap-2 pt-1.5">
                <Badge tone={isReady ? 'green' : 'amber'}>
                  {isReady ? 'READY TO GENERATE' : 'SETUP IN PROGRESS'}
                </Badge>
                <span className="text-xs text-body-gray">
                  {sections.length > 0 ? '✓ Sections' : '○ Sections'} ·{' '}
                  {subjects.length > 0 ? '✓ Subjects' : '○ Subjects'} ·{' '}
                  {faculty.length > 0 ? '✓ Faculty' : '○ Faculty'}
                </span>
              </div>
            </Field>
            <Field label="Effective from" hint="Official exports">
              <Input
                value={department.effectiveFrom ?? ''}
                disabled={isReadOnly}
                onChange={(e) =>
                  state.updateDepartment(department.id, {
                    effectiveFrom: e.target.value.trim() ? e.target.value.trim() : undefined,
                  })
                }
                placeholder="01-06-2026"
                aria-label="Effective from date"
              />
            </Field>
            <Field label="Mentors" hint="Official exports, free text">
              <Input
                value={department.mentors ?? ''}
                disabled={isReadOnly}
                onChange={(e) =>
                  state.updateDepartment(department.id, {
                    mentors: e.target.value.trim() ? e.target.value : undefined,
                  })
                }
                placeholder="Name (roll range), …"
                aria-label="Mentors"
              />
            </Field>
            <div className="sm:col-span-2">
              <span className="mb-1.5 block text-xs font-medium text-body-gray">Working days</span>
              <div className="flex flex-wrap gap-2">
                {WORKING_DAYS.map((day) => (
                  <label key={day} className={`flex cursor-pointer items-center gap-1.5 rounded-full bg-[#eef0f2] px-3 py-1.5 text-xs font-medium text-[#121417] transition-colors duration-150 hover:bg-[#e1e4e8] has-checked:bg-blue-100 ${isReadOnly ? 'opacity-60 cursor-not-allowed' : ''}`}>
                    <input
                      type="checkbox"
                      className="accent-metric-blue"
                      checked={department.workingDays.includes(day)}
                      disabled={isReadOnly}
                      onChange={(e) => updateDays(day, e.target.checked)}
                    />
                    {day.slice(0, 3)}
                  </label>
                ))}
              </div>
            </div>
          </div>
        </Card>

        <Card title="Period timings">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-body-gray">
              Wall-clock times for each teaching period, shown in timetable grids and exports. Leave blank to show period numbers only.
            </p>
            {!isReadOnly && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setTimingsModalOpen(true)}
                className="shrink-0 text-xs"
              >
                Quick Schedule Assistant
              </Button>
            )}
          </div>
          <ul className="grid gap-2 sm:grid-cols-2">
            {Array.from({ length: department.periodsPerDay }, (_, i) => {
              const current = department.periodTimings?.[i] ?? { start: '', end: '' };
              const setTiming = (patch: { start?: string; end?: string }) => {
                if (isReadOnly) return;
                const next = Array.from({ length: department.periodsPerDay }, (_, j) =>
                  j === i
                    ? { start: patch.start ?? department.periodTimings?.[j]?.start ?? '', end: patch.end ?? department.periodTimings?.[j]?.end ?? '' }
                    : { ...(department.periodTimings?.[j] ?? { start: '', end: '' }) },
                );
                state.updateDepartment(department.id, { periodTimings: next });
              };
              return (
                <li key={i} className="flex items-center gap-1.5 rounded-md bg-surface-1 px-2.5 py-2">
                  <span className="w-7 shrink-0 text-xs font-semibold text-ink">P{i + 1}</span>
                  <Input
                    value={current.start}
                    disabled={isReadOnly}
                    onChange={(e) => setTiming({ start: e.target.value })}
                    placeholder="9:10 AM"
                    aria-label={`Period ${i + 1} start time`}
                    className="min-w-0"
                  />
                  <span className="shrink-0 text-xs text-body-gray">–</span>
                  <Input
                    value={current.end}
                    disabled={isReadOnly}
                    onChange={(e) => setTiming({ end: e.target.value })}
                    placeholder="10:00 AM"
                    aria-label={`Period ${i + 1} end time`}
                    className="min-w-0"
                  />
                </li>
              );
            })}
          </ul>
        </Card>

        <BreaksCard department={department} readOnly={isReadOnly} />

        <Card
          title={`Sections (${sections.length})`}
          actions={
            !isReadOnly && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setBulkImportOpen(true)}
                  className="inline-flex items-center gap-1.5"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 text-[#3b6fe0]" />
                  <span>Bulk Import (Excel/CSV)</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setAllotmentImportOpen(true)}
                  className="inline-flex items-center gap-1.5"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 text-[#3b6fe0]" />
                  <span>Import Allotment Workbook</span>
                </Button>
              </div>
            )
          }
        >
          {!isReadOnly && (
            <form
              className="mb-5 grid gap-3 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!sectionName.trim()) return;
                state.addSection({
                  departmentId: department.id,
                  name: sectionName,
                  year,
                  semester,
                  studentCount,
                  subjectRequirements: [],
                });
                setSectionName('');
              }}
            >
              <Field label="Name"><Input value={sectionName} onChange={(e) => setSectionName(e.target.value)} required aria-label="Section name" /></Field>
              <div className="grid grid-cols-3 gap-3">
                <Field label="Year"><Input type="number" min={1} max={8} value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year" /></Field>
                <Field label="Sem"><Input type="number" min={1} max={12} value={semester} onChange={(e) => setSemester(Number(e.target.value))} aria-label="Semester" /></Field>
                <Field label="Students"><Input type="number" min={0} value={studentCount} onChange={(e) => setStudentCount(Number(e.target.value))} aria-label="Student count" /></Field>
              </div>
              <div className="sm:col-span-2"><Button type="submit" size="sm">Add section</Button></div>
            </form>
          )}
          <ul className="space-y-2">
            {sections.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2 rounded-md bg-[#ffffff] px-3 py-2 border border-[#e1e4e8]">
                <span className="text-sm text-[#121417]">
                  <strong>{s.name}</strong>
                  <span className="ml-2 text-xs text-body-gray">Y{s.year} S{s.semester} · {s.studentCount} students</span>
                </span>
                {!isReadOnly && (
                  <div className="flex shrink-0 gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setEditingSectionId(s.id);
                        setSectionEditForm({
                          name: s.name,
                          year: s.year,
                          semester: s.semester,
                          studentCount: s.studentCount,
                          roomNo: s.roomNo ?? '',
                          classAdvisor: s.classAdvisor ?? '',
                          roomId: s.roomId ?? '',
                          classAdvisorFacultyId: s.classAdvisorFacultyId ?? '',
                          labBatches: formatLabBatchesText(s.labBatches),
                          isFinalYear: s.isFinalYear ?? s.year >= 4,
                        });
                      }}
                    >
                      Edit
                    </Button>
                     <Button
                       variant="danger"
                       size="sm"
                       onClick={() => {
                         const result = state.removeSection(s.id);
                         showToast(result.blocked ? 'warning' : 'success', result.reason ?? `Section ${s.name} removed.`);
                       }}
                       aria-label={`Remove section ${s.name}`}
                     >
                      Remove
                    </Button>
                  </div>
                )}
              </li>
            ))}
            {sections.length === 0 && <li className="text-xs text-body-gray">No sections yet.</li>}
          </ul>
        </Card>
      </div>

      <Card title={`Section requirements — ${subjects.length} subjects, ${faculty.length} faculty available`}>
        {sections.length === 0 || subjects.length === 0 ? (
          <div className="rounded-md border border-dashed border-[#e1e4e8] bg-[#ffffff] p-6 text-center">
            <p className="text-sm font-semibold text-[#121417]">
              {sections.length === 0 && subjects.length === 0
                ? 'Add sections above, then add subjects to define weekly curriculum hours.'
                : sections.length === 0
                ? 'Add at least one section in the card above to configure weekly hours.'
                : 'No subjects created yet. Add subjects in the next step to assign weekly hours.'}
            </p>
            <p className="mt-1 text-xs text-body-gray">
              Weekly hours dictate how many sessions the scheduler will place in the weekly timetable grid.
            </p>
            {subjects.length === 0 && sections.length > 0 && !isReadOnly && (
              <div className="mt-4 flex justify-center">
                <Button size="sm" onClick={() => navigate(`/departments/${department.id}/subjects`)}>
                  Step 2: Add Subjects →
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {sections.map((section) => (
              <div key={section.id} className="rounded-md bg-[#ffffff] p-4 border border-[#e1e4e8]">
                <h3 className="mb-2 text-sm font-semibold text-[#121417]">{section.name}</h3>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wide text-body-gray">
                      <th className="pb-1.5">Subject</th>
                      <th className="pb-1.5">Sessions / wk</th>
                    </tr>
                  </thead>
                  <tbody>
                    {subjects.filter((sub) => sub.active).map((sub) => {
                      const req = requirementsForSection(section.id).find((r) => r.subjectId === sub.id);
                      const value = req?.sessionsPerWeek ?? 0;
                      const applicable = sub.eligibleSectionIds.includes(section.id);
                      return (
                        <tr key={sub.id} className="border-t border-[#e1e4e8]">
                          <td className="py-1.5 pr-2 border-b border-[#e1e4e8]">
                            <span className="font-medium text-[#121417]">{sub.code}</span>
                            <span className="ml-1.5 text-xs text-[#5b616b]">{sub.type === 'LAB' ? 'Lab' : 'Theory'}</span>
                            {!applicable && value > 0 && !isReadOnly && (
                              <button
                                type="button"
                                className="ml-2 cursor-pointer text-[11px] text-metric-blue underline focus-visible:outline-2 focus-visible:outline-metric-blue"
                                onClick={() =>
                                  state.updateSubject(sub.id, {
                                    eligibleSectionIds: [...sub.eligibleSectionIds, section.id],
                                  })
                                }
                              >
                                Mark applicable
                              </button>
                            )}
                          </td>
                          <td className="py-1.5 border-b border-[#e1e4e8]">
                            <Input
                              type="number"
                              min={0}
                              max={12}
                              value={value}
                              disabled={isReadOnly}
                              aria-label={`Sessions per week for ${sub.code} in ${section.name}`}
                              className="w-20"
                              onChange={(e) => {
                                if (isReadOnly) return;
                                const n = Math.max(0, Number(e.target.value) || 0);
                                const reqs = requirementsForSection(section.id).filter((r) => r.subjectId !== sub.id);
                                if (n > 0) {
                                  reqs.push({ id: `req_${section.id}_${sub.id}`, subjectId: sub.id, sessionsPerWeek: n });
                                  if (!sub.eligibleSectionIds.includes(section.id)) {
                                    state.updateSubject(sub.id, {
                                      eligibleSectionIds: [...sub.eligibleSectionIds, section.id],
                                    });
                                  }
                                }
                                state.updateSection(section.id, { subjectRequirements: reqs });
                              }}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Guided Bottom Navigation Flow */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <Button variant="secondary" onClick={() => navigate('/dashboard')}>
          ← Back to Dashboard
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => navigate(`/departments/${department.id}/faculty`)}>
            Manage Faculty
          </Button>
          <Button onClick={() => navigate(`/departments/${department.id}/subjects`)}>
            Next Step: Subjects →
          </Button>
        </div>
      </div>

      {editingSectionId && (
        <EditModal
          title="Edit section"
          onClose={() => setEditingSectionId(null)}
          onSubmit={(e) => {
            e.preventDefault();
            if (!sectionEditForm.name.trim()) return;
            state.updateSection(editingSectionId, {
              name: sectionEditForm.name.trim(),
              year: Math.max(1, sectionEditForm.year),
              semester: Math.max(1, sectionEditForm.semester),
              studentCount: Math.max(0, sectionEditForm.studentCount),
              roomNo: sectionEditForm.roomNo.trim() ? sectionEditForm.roomNo.trim() : undefined,
              classAdvisor: sectionEditForm.classAdvisor.trim() ? sectionEditForm.classAdvisor.trim() : undefined,
              roomId: sectionEditForm.roomId || null,
              roomBindingMode: sectionEditForm.roomId ? 'FIXED_HOMEROOM' : 'AUTO',
              classAdvisorFacultyId: sectionEditForm.classAdvisorFacultyId || null,
              labBatches: createLabBatches(sectionEditForm.labBatches),
              isFinalYear: sectionEditForm.isFinalYear,
            });
            setEditingSectionId(null);
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name"><Input value={sectionEditForm.name} onChange={(e) => setSectionEditForm({ ...sectionEditForm, name: e.target.value })} required aria-label="Edit section name" /></Field>
            <Field label="Year"><Input type="number" min={1} max={8} value={sectionEditForm.year} onChange={(e) => setSectionEditForm({ ...sectionEditForm, year: Number(e.target.value) })} aria-label="Edit year" /></Field>
            <Field label="Semester"><Input type="number" min={1} max={12} value={sectionEditForm.semester} onChange={(e) => setSectionEditForm({ ...sectionEditForm, semester: Number(e.target.value) })} aria-label="Edit semester" /></Field>
            <Field label="Students"><Input type="number" min={0} value={sectionEditForm.studentCount} onChange={(e) => setSectionEditForm({ ...sectionEditForm, studentCount: Number(e.target.value) })} aria-label="Edit student count" /></Field>
            <Field label="Room No" hint="Official exports"><Input value={sectionEditForm.roomNo} onChange={(e) => setSectionEditForm({ ...sectionEditForm, roomNo: e.target.value })} placeholder="1020" aria-label="Edit room number" /></Field>
            <Field label="Class advisor" hint="Official exports"><Input value={sectionEditForm.classAdvisor} onChange={(e) => setSectionEditForm({ ...sectionEditForm, classAdvisor: e.target.value })} placeholder="Mr. P. Vikram" aria-label="Edit class advisor" /></Field>
            <Field label="Homeroom" hint="Linked room for scheduling">
              <Select
                value={sectionEditForm.roomId}
                onChange={(e) => {
                  const room = rooms.find((r) => r.id === e.target.value);
                  setSectionEditForm({
                    ...sectionEditForm,
                    roomId: e.target.value,
                    roomNo: room ? room.code : sectionEditForm.roomNo,
                  });
                }}
                aria-label="Edit homeroom"
              >
                <option value="">Not linked</option>
                {rooms.map((room) => (
                  <option key={room.id} value={room.id}>{room.code} · {room.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Advisor" hint="Linked faculty">
              <Select
                value={sectionEditForm.classAdvisorFacultyId}
                onChange={(e) => {
                  const advisor = faculty.find((f) => f.id === e.target.value);
                  setSectionEditForm({
                    ...sectionEditForm,
                    classAdvisorFacultyId: e.target.value,
                    classAdvisor: advisor ? advisor.name : sectionEditForm.classAdvisor,
                  });
                }}
                aria-label="Edit advisor"
              >
                <option value="">Not linked</option>
                {faculty.map((member) => (
                  <option key={member.id} value={member.id}>{member.facultyCode} · {member.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Lab batches" hint="e.g. A1:30; A2:30">
              <Input value={sectionEditForm.labBatches} onChange={(e) => setSectionEditForm({ ...sectionEditForm, labBatches: e.target.value })} placeholder="A1:30; A2:30" aria-label="Edit lab batches" />
            </Field>
            <label className="flex items-center gap-2 text-xs text-ink sm:col-span-2">
              <input type="checkbox" checked={sectionEditForm.isFinalYear} onChange={(e) => setSectionEditForm({ ...sectionEditForm, isFinalYear: e.target.checked })} />
              Final-year section (may receive free classes in rooms vacated by labs)
            </label>
            <div className="flex gap-2 sm:col-span-2">
              <Button type="submit">Save changes</Button>
              <Button type="button" variant="secondary" onClick={() => setEditingSectionId(null)}>Cancel</Button>
            </div>
          </div>
        </EditModal>
      )}

      {editingDepartment && (
        <EditModal
          title="Edit department details"
          onClose={() => setEditingDepartment(false)}
          onSubmit={(e) => {
            e.preventDefault();
            if (!departmentEditForm.code.trim() || !departmentEditForm.name.trim()) return;
            state.updateDepartment(department.id, {
              code: departmentEditForm.code.trim(),
              name: departmentEditForm.name.trim(),
            });
            setEditingDepartment(false);
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Code"><Input value={departmentEditForm.code} onChange={(e) => setDepartmentEditForm({ ...departmentEditForm, code: e.target.value })} required aria-label="Edit department code" /></Field>
            <Field label="Name"><Input value={departmentEditForm.name} onChange={(e) => setDepartmentEditForm({ ...departmentEditForm, name: e.target.value })} required aria-label="Edit department name" /></Field>
            <div className="flex gap-2 sm:col-span-2">
              <Button type="submit">Save changes</Button>
              <Button type="button" variant="secondary" onClick={() => setEditingDepartment(false)}>Cancel</Button>
            </div>
          </div>
        </EditModal>
      )}

      <PeriodTimingsModal
        isOpen={timingsModalOpen}
        onClose={() => setTimingsModalOpen(false)}
        department={department}
        breaks={breaks}
        onSave={(nextTimings) => {
          state.updateDepartment(department.id, { periodTimings: nextTimings });
        }}
      />

      <BulkImportModal
        isOpen={bulkImportOpen}
        onClose={() => setBulkImportOpen(false)}
        type="SECTIONS"
        departmentId={department.id}
        onImport={handleBulkImportSections}
      />

      <AllotmentImportModal
        isOpen={allotmentImportOpen}
        onClose={() => setAllotmentImportOpen(false)}
      />
    </div>
  );
}
