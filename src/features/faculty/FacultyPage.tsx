import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { Button, Card, EditModal, Field, Input, PageHeader, Select } from '@/components/ui/primitives';
import { AvailabilityGrid } from '@/components/ui/AvailabilityGrid';
import type { FacultyAvailability } from '@/domain/models';
import { useEditorStore } from '@/state/stores/editor-store';
import { selectTimetableForDepartment, useWorkspaceStore } from '@/state/stores/workspace-store';
import { computeFacultyWorkload } from '@/domain/scheduler/feasibility';
import type { Faculty } from '@/domain/models';
import { BulkImportModal } from '@/components/ui/BulkImportModal';
import { DepartmentNav } from '@/components/ui/DepartmentNav';
import { DepartmentNotFound } from '@/components/ui/DepartmentNotFound';

interface FacultyFormState {
  facultyCode: string;
  name: string;
  maxPerDay: string;
  maxPerWeek: string;
  minPerWeek: string;
  rank: string;
  staffKind: string;
  isHod: boolean;
  isPrincipal: boolean;
  blockFirstPeriod: boolean;
}

function facultyFormFrom(f: Faculty): FacultyFormState {
  return {
    facultyCode: f.facultyCode,
    name: f.name,
    maxPerDay: f.maxPeriodsPerDay === null ? '' : String(f.maxPeriodsPerDay),
    maxPerWeek: f.maxPeriodsPerWeek === null ? '' : String(f.maxPeriodsPerWeek),
    minPerWeek: f.minPeriodsPerWeek === null || f.minPeriodsPerWeek === undefined ? '' : String(f.minPeriodsPerWeek),
    rank: f.rank ?? '',
    staffKind: f.staffKind ?? 'TEACHING',
    isHod: f.isHod ?? false,
    isPrincipal: f.isPrincipal ?? false,
    blockFirstPeriod: f.blockFirstPeriod ?? false,
  };
}

export function FacultyPage() {
  const { departmentId } = useParams();
  const state = useWorkspaceStore();

  useEffect(() => {
    if (departmentId && state.activeDepartmentId !== departmentId) {
      state.setActiveDepartment(departmentId);
    }
  }, [departmentId, state.activeDepartmentId, state.setActiveDepartment]);

  const department = state.departments.find((d) => d.id === departmentId);
  const subjects = useMemo(
    () => state.subjects.filter((s) => s.departmentId === departmentId),
    [state.subjects, departmentId],
  );
  const sections = useMemo(
    () => state.sections.filter((s) => s.departmentId === departmentId),
    [state.sections, departmentId],
  );
  const timetable = useMemo(
    () => selectTimetableForDepartment(state, departmentId ?? null),
    [state, departmentId],
  );
  const showToast = useEditorStore((s) => s.showToast);
  const members = useMemo(
    () => state.faculty.filter((f) => f.departmentId === departmentId),
    [state.faculty, departmentId],
  );

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [maxPerDay, setMaxPerDay] = useState('');
  const [maxPerWeek, setMaxPerWeek] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<FacultyFormState | null>(null);
  const [editAvailability, setEditAvailability] = useState<FacultyAvailability[]>([]);
  const [editPreferred, setEditPreferred] = useState<FacultyAvailability[]>([]);
  const [importModalOpen, setImportModalOpen] = useState(false);

  const editing = editingId ? (members.find((f) => f.id === editingId) ?? null) : null;

  if (!department || !departmentId) return <DepartmentNotFound requestedId={departmentId} targetPage="faculty" />;

  const membership = state.membership;
  const isForeignDeptForHod =
    membership?.role === 'HOD' &&
    Boolean(membership.departmentId) &&
    membership.departmentId !== departmentId;
  const isFaculty = membership?.role === 'FACULTY';
  const isReadOnly = Boolean(isForeignDeptForHod || isFaculty);

  const assignedLoad = new Map<string, number>();
  if (timetable) {
    for (const e of timetable.entries) {
      assignedLoad.set(e.facultyId, (assignedLoad.get(e.facultyId) ?? 0) + e.durationPeriods);
    }
  }

  const handleBulkImport = (items: any[]) => {
    let count = 0;
    for (const item of items) {
      state.addFaculty({
        departmentId,
        facultyCode: item.facultyCode,
        name: item.name,
        subjectIds: [],
        sectionIds: [],
        availability: [],
        preferredSlots: [],
        maxPeriodsPerDay: item.maxPeriodsPerDay ?? null,
        maxPeriodsPerWeek: item.maxPeriodsPerWeek ?? null,
      });
      count++;
    }
    showToast('success', `Imported ${count} faculty members.`);
  };

  return (
    <div className="space-y-6">
      <DepartmentNav />

      {isReadOnly && (
        <div className="rounded-md border border-amber-200 bg-amber-50/80 p-3.5 flex items-center gap-2.5 text-xs text-amber-900">
          <Lock className="w-4 h-4 text-amber-700 shrink-0" />
          <span>
            You are viewing this department's faculty roster in <strong>read-only mode</strong> ({isFaculty ? 'Teaching Faculty' : 'Different Department HOD'}). Faculty records and allocations cannot be modified.
          </span>
        </div>
      )}

      <PageHeader
        eyebrow="Teaching staff"
        title="Faculty"
        actions={
          !isReadOnly ? (
            <Button variant="secondary" size="sm" onClick={() => setImportModalOpen(true)}>
              Bulk Import (Excel/CSV)
            </Button>
          ) : undefined
        }
      />

      {!isReadOnly && (
        <Card title="Add faculty member">
          <form
            className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!code.trim() || !name.trim()) return;
              state.addFaculty({
                departmentId,
                facultyCode: code,
                name,
                subjectIds: [],
                sectionIds: [],
                availability: [],
                preferredSlots: [],
                maxPeriodsPerDay: maxPerDay ? Number(maxPerDay) : null,
                maxPeriodsPerWeek: maxPerWeek ? Number(maxPerWeek) : null,
              });
              showToast('success', `Faculty ${code} added.`);
              setCode('');
              setName('');
              setMaxPerDay('');
              setMaxPerWeek('');
            }}
          >
            <Field label="Code"><Input value={code} onChange={(e) => setCode(e.target.value)} required aria-label="Faculty code" /></Field>
            <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} required aria-label="Faculty name" /></Field>
            <Field label="Max periods/day" hint="Optional">
              <Input type="number" min={1} value={maxPerDay} onChange={(e) => setMaxPerDay(e.target.value)} aria-label="Max periods per day" />
            </Field>
            <Field label="Max periods/week" hint="Optional">
              <Input type="number" min={1} value={maxPerWeek} onChange={(e) => setMaxPerWeek(e.target.value)} aria-label="Max periods per week" />
            </Field>
            <div className="lg:col-span-4"><Button type="submit" size="sm">Add faculty</Button></div>
          </form>
        </Card>
      )}

      <Card title={`Faculty (${members.length})`}>
        {members.length === 0 ? (
          <div className="rounded-md border border-dashed border-[#e1e4e8] bg-[#ffffff] p-6 text-center">
            <p className="text-sm font-semibold text-[#121417]">No faculty members registered yet</p>
            <p className="mt-1 text-xs text-body-gray">
              Add your professors and teaching staff above, or use Bulk Import to load your roster from a CSV or Excel spreadsheet.
            </p>
          </div>
        ) : (
          <ul className="space-y-2">
            {members.map((f) => {
              const required = computeFacultyWorkload(f, sections.filter((s) => s.active), subjects);
              const assigned = assignedLoad.get(f.id) ?? 0;
              const capacity = f.maxPeriodsPerWeek ?? null;
              const over = capacity !== null && required > capacity;
              return (
                <li key={f.id} className="rounded-md bg-[#ffffff] px-3 py-2.5 border border-[#e1e4e8]">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm text-[#121417]">
                        <strong>{f.facultyCode}</strong> — {f.name}
                        {!f.active && <span className="ml-2 text-xs font-medium text-rose-700">inactive</span>}
                      </p>
                      <p className="mt-0.5 text-xs text-[#5b616b]">
                        Required: <strong className="text-ink">{required}</strong>/wk
                        {timetable ? (<> · Assigned: <strong className="text-ink">{assigned}</strong></>) : null}
                        {capacity !== null ? (<> · Capacity {capacity}</>) : null}
                        {over && <span className="ml-1.5 font-semibold text-rose-700">Over capacity</span>}
                      </p>                          <p className="mt-0.5 text-[11px] text-[#5b616b]">
                        {f.availability.length === 0
                          ? 'Availability: all slots'
                          : `Availability: ${f.availability.reduce((a, w) => a + w.durationPeriods, 0)} periods/wk`}
                        {f.preferredSlots.length > 0 &&
                          ` · ${f.preferredSlots.reduce((a, w) => a + w.durationPeriods, 0)} preferred`}
                      </p>
                      {(f.rank || f.staffKind === 'LAB_INSTRUCTOR' || f.isHod || f.isPrincipal || f.blockFirstPeriod) && (
                        <p className="mt-0.5 flex flex-wrap gap-1 text-[11px] text-[#5b616b]">
                          {f.rank && <span>{f.rank.replace(/_/g, ' ').toLowerCase()}</span>}
                          {f.staffKind === 'LAB_INSTRUCTOR' && <span>· lab instructor</span>}
                          {f.isHod && <span>· HOD</span>}
                          {f.isPrincipal && <span>· principal</span>}
                          {f.blockFirstPeriod && <span>· no first period</span>}
                        </p>
                      )}
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {subjects
                          .filter((s) => f.subjectIds.includes(s.id) || s.eligibleFacultyIds.includes(f.id))
                          .map((s) => (
                            <label
                              key={s.id}
                              className={`flex cursor-pointer items-center gap-1.5 rounded-full bg-white dark:bg-[#18181a] px-2.5 py-1 text-[11px] font-medium text-[#121417] dark:text-[#ececec] ring-1 ring-inset ring-[#e1e4e8] dark:ring-[#2a2a2d] transition-colors duration-150 has-checked:bg-[#e8effc] dark:has-checked:bg-[#18233a] hover:bg-[#f6f7f8] dark:hover:bg-[#232326] ${isReadOnly ? 'opacity-60 cursor-not-allowed' : ''}`}
                            >
                              <input
                                type="checkbox"
                                className="accent-[#3b6fe0] dark:accent-[#7aa2f7]"
                                checked={s.eligibleFacultyIds.includes(f.id)}
                                disabled={isReadOnly}
                                onChange={(e) => {
                                  if (isReadOnly) return;
                                  const next = e.target.checked
                                    ? [...s.eligibleFacultyIds, f.id]
                                    : s.eligibleFacultyIds.filter((x) => x !== f.id);
                                  state.updateSubject(s.id, { eligibleFacultyIds: next });
                                }}
                              />
                              {s.code}
                            </label>
                          ))}
                        {subjects.length === 0 && <span className="text-[11px] text-body-gray">No subjects available</span>}
                      </div>
                    </div>
                    {!isReadOnly && (
                      <div className="flex shrink-0 gap-1.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setEditingId(f.id);
                            setEditForm(facultyFormFrom(f));
                            setEditAvailability(f.availability);
                            setEditPreferred(f.preferredSlots);
                          }}
                        >
                          Edit
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => state.updateFaculty(f.id, { active: !f.active })}>
                          {f.active ? 'Deactivate' : 'Activate'}
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => {
                            const res = state.removeFaculty(f.id);
                            showToast(res.blocked ? 'warning' : 'success', res.reason ?? `Faculty ${f.facultyCode} removed.`);
                          }}
                        >
                          Delete
                        </Button>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      {/* Guided Bottom Navigation Flow */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <Link to={`/departments/${departmentId}/subjects`}>
          <Button variant="secondary">
            ← Step 2: Subjects
          </Button>
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/departments/${departmentId}/rooms`}>
            <Button variant="secondary">
              Rooms & Labs →
            </Button>
          </Link>
          <Link to={`/departments/${departmentId}/generate`}>
            <Button>
              Next Step: Generate Timetable →
            </Button>
          </Link>
        </div>
      </div>

      {editing && editForm && (
        <EditModal
          title={`Edit faculty ${editing.facultyCode}`}
          onClose={() => {
            setEditingId(null);
            setEditForm(null);
          }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!editForm.facultyCode.trim() || !editForm.name.trim()) return;
            const duplicate = members.some(
              (m) => m.id !== editing.id && m.facultyCode === editForm.facultyCode.trim(),
            );
            if (duplicate) {
              showToast('error', `Faculty code ${editForm.facultyCode} already exists in this department.`);
              return;
            }
            state.updateFaculty(editing.id, {
              facultyCode: editForm.facultyCode.trim(),
              name: editForm.name.trim(),
              maxPeriodsPerDay: editForm.maxPerDay ? Number(editForm.maxPerDay) : null,
              maxPeriodsPerWeek: editForm.maxPerWeek ? Number(editForm.maxPerWeek) : null,
              minPeriodsPerWeek: editForm.minPerWeek ? Number(editForm.minPerWeek) : null,
              rank: (editForm.rank || null) as Faculty['rank'],
              staffKind: editForm.staffKind as NonNullable<Faculty['staffKind']>,
              isHod: editForm.isHod,
              isPrincipal: editForm.isPrincipal,
              blockFirstPeriod: editForm.blockFirstPeriod,
              availability: editAvailability,
              preferredSlots: editPreferred,
            });
            showToast('success', `Faculty ${editForm.facultyCode} updated.`);
            setEditingId(null);
            setEditForm(null);
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Code"><Input value={editForm.facultyCode} onChange={(e) => setEditForm({ ...editForm, facultyCode: e.target.value })} required aria-label="Edit faculty code" /></Field>
            <Field label="Name"><Input value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} required aria-label="Edit faculty name" /></Field>
            <Field label="Max periods/day" hint="Optional">
              <Input type="number" min={1} value={editForm.maxPerDay} onChange={(e) => setEditForm({ ...editForm, maxPerDay: e.target.value })} aria-label="Edit max periods per day" />
            </Field>
            <Field label="Max periods/week" hint="Optional">
              <Input type="number" min={1} value={editForm.maxPerWeek} onChange={(e) => setEditForm({ ...editForm, maxPerWeek: e.target.value })} aria-label="Edit max periods per week" />
            </Field>
            <Field label="Rank" hint="Sets the weekly load band">
              <Select
                value={editForm.rank}
                onChange={(e) => setEditForm({ ...editForm, rank: e.target.value })}
                aria-label="Faculty rank"
              >
                <option value="">Unset</option>
                <option value="PROFESSOR">Professor (8 periods)</option>
                <option value="ASSOCIATE_PROFESSOR">Associate professor (12–16)</option>
                <option value="ASSISTANT_PROFESSOR">Assistant professor (16–24)</option>
              </Select>
            </Field>
            <Field label="Staff kind">
              <Select
                value={editForm.staffKind}
                onChange={(e) => setEditForm({ ...editForm, staffKind: e.target.value })}
                aria-label="Staff kind"
              >
                <option value="TEACHING">Teaching</option>
                <option value="LAB_INSTRUCTOR">Lab instructor</option>
                <option value="BOTH">Teaching + labs</option>
              </Select>
            </Field>
            <Field label="Min periods/week" hint="Optional">
              <Input type="number" min={0} value={editForm.minPerWeek} onChange={(e) => setEditForm({ ...editForm, minPerWeek: e.target.value })} aria-label="Edit min periods per week" />
            </Field>
            <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
              <label className="flex items-center gap-2 text-xs text-ink">
                <input type="checkbox" checked={editForm.isHod} onChange={(e) => setEditForm({ ...editForm, isHod: e.target.checked })} />
                Head of department
              </label>
              <label className="flex items-center gap-2 text-xs text-ink">
                <input type="checkbox" checked={editForm.isPrincipal} onChange={(e) => setEditForm({ ...editForm, isPrincipal: e.target.checked })} />
                Principal
              </label>
              <label className="flex items-center gap-2 text-xs text-ink">
                <input type="checkbox" checked={editForm.blockFirstPeriod} onChange={(e) => setEditForm({ ...editForm, blockFirstPeriod: e.target.checked })} />
                No first period
              </label>
            </div>
            <div className="sm:col-span-2">
              <Field label="Availability & preferred slots">
                <AvailabilityGrid
                  workingDays={department?.workingDays ?? ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY']}
                  periodsPerDay={department?.periodsPerDay ?? 7}
                  breaks={state.breaks}
                  availability={editAvailability}
                  preferredSlots={editPreferred}
                  onChange={(a, p) => {
                    setEditAvailability(a);
                    setEditPreferred(p);
                  }}
                />
              </Field>
            </div>
            <div className="flex gap-2 sm:col-span-2">
              <Button type="submit">Save changes</Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setEditingId(null);
                  setEditForm(null);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        </EditModal>
      )}

      <BulkImportModal
        isOpen={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        type="FACULTY"
        departmentId={departmentId}
        onImport={handleBulkImport}
      />
    </div>
  );
}
