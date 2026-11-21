import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  Clock,
  Layers,
  BookOpen,
  Users,
  Building2,
  Sparkles,
  ArrowRight,
  Upload,
  FileSpreadsheet,
} from 'lucide-react';
import { Button, Badge } from '@/components/ui/primitives';
import { useWorkspaceStore } from '@/state/stores/workspace-store';
import { useEditorStore } from '@/state/stores/editor-store';
import { BulkImportModal, type ImportType } from '@/components/ui/BulkImportModal';
import { flushPersistence } from '@/hooks/usePersistence';

interface DepartmentSetupWizardProps {
  departmentId: string;
}

export const DepartmentSetupWizard: React.FC<DepartmentSetupWizardProps> = ({ departmentId }) => {
  const navigate = useNavigate();
  const state = useWorkspaceStore();
  const showToast = useEditorStore((s) => s.showToast);

  const [activeImportType, setActiveImportType] = useState<ImportType | null>(null);

  const department = state.departments.find((d) => d.id === departmentId);
  const sections = state.sections.filter((s) => s.departmentId === departmentId);
  const subjects = state.subjects.filter((s) => s.departmentId === departmentId);
  const faculty = state.faculty.filter((f) => f.departmentId === departmentId);
  const rooms = state.rooms.filter((r) => r.departmentId === departmentId);

  if (!department) return null;

  const membership = state.membership;
  const isReadOnly =
    membership?.role === 'FACULTY' ||
    (membership?.role === 'HOD' && Boolean(membership.departmentId) && membership.departmentId !== departmentId);

  const steps = [
    {
      id: 'timings',
      stepNum: 1,
      title: 'Shift Timings & Days',
      description: `${department.workingDays.length} working days, ${department.periodsPerDay} periods/day`,
      isDone: department.workingDays.length > 0 && department.periodsPerDay > 0,
      icon: Clock,
      href: `/departments/${departmentId}/configuration`,
      actionLabel: 'Configure Timings',
      importType: null,
    },
    {
      id: 'sections',
      stepNum: 2,
      title: 'Sections & Batches',
      description: sections.length > 0 ? `${sections.length} active class section(s)` : 'No sections defined yet',
      isDone: sections.length > 0,
      icon: Layers,
      href: `/departments/${departmentId}/configuration`,
      actionLabel: 'Add Section',
      importType: 'SECTIONS' as ImportType,
    },
    {
      id: 'subjects',
      stepNum: 3,
      title: 'Curriculum & Subjects',
      description: subjects.length > 0 ? `${subjects.length} subject(s) (theory + labs)` : 'No subjects added yet',
      isDone: subjects.length > 0,
      icon: BookOpen,
      href: `/departments/${departmentId}/subjects`,
      actionLabel: 'Add Subjects',
      importType: 'SUBJECTS' as ImportType,
    },
    {
      id: 'faculty',
      stepNum: 4,
      title: 'Faculty Roster',
      description: faculty.length > 0 ? `${faculty.length} teacher(s) enrolled` : 'No faculty members added yet',
      isDone: faculty.length > 0,
      icon: Users,
      href: `/departments/${departmentId}/faculty`,
      actionLabel: 'Add Faculty',
      importType: 'FACULTY' as ImportType,
    },
    {
      id: 'rooms',
      stepNum: 5,
      title: 'Rooms & Laboratories',
      description: rooms.length > 0 ? `${rooms.length} lecture hall(s) & lab(s)` : 'Optional: Map physical rooms',
      isDone: rooms.length > 0,
      icon: Building2,
      href: `/departments/${departmentId}/rooms`,
      actionLabel: 'Add Rooms',
      importType: 'ROOMS' as ImportType,
    },
  ];

  const completedCount = steps.filter((s) => s.isDone).length;
  const progressPct = Math.round((completedCount / steps.length) * 100);
  const isFullyReady = sections.length > 0 && subjects.length > 0 && faculty.length > 0;
  const nextPendingStep = steps.find((s) => !s.isDone);

  const handleBulkImport = async (items: any[]) => {
    if (!activeImportType) return;

    if (activeImportType === 'SECTIONS') {
      for (const item of items) {
        if (sections.some((s) => s.name.toLowerCase() === item.name.toLowerCase())) continue;
        state.addSection({
          departmentId,
          name: item.name,
          year: item.year,
          semester: item.semester,
          studentCount: item.studentCount,
          roomNo: item.roomNo,
          classAdvisor: item.classAdvisor,
          subjectRequirements: [],
        });
      }
      showToast('success', `Imported ${items.length} section(s).`);
    } else if (activeImportType === 'SUBJECTS') {
      for (const item of items) {
        if (subjects.some((s) => s.code.toLowerCase() === item.code.toLowerCase())) continue;
        state.addSubject({
          departmentId,
          code: item.code,
          name: item.name,
          type: item.type,
          sessionsPerWeek: item.sessionsPerWeek,
          courseCode: item.courseCode,
          durationPeriods: item.type === 'LAB' ? 2 : 1,
          eligibleFacultyIds: [],
          eligibleSectionIds: sections.map((s) => s.id),
        });
      }
      showToast('success', `Imported ${items.length} subject(s).`);
    } else if (activeImportType === 'FACULTY') {
      for (const item of items) {
        if (faculty.some((f) => f.facultyCode?.toLowerCase() === item.facultyCode.toLowerCase())) continue;
        state.addFaculty({
          departmentId,
          facultyCode: item.facultyCode,
          name: item.name,
          maxPeriodsPerDay: item.maxPeriodsPerDay ?? 4,
          maxPeriodsPerWeek: item.maxPeriodsPerWeek ?? 18,
          subjectIds: [],
          sectionIds: [],
          availability: [],
          preferredSlots: [],
        });
      }
      showToast('success', `Imported ${items.length} faculty member(s).`);
    } else if (activeImportType === 'ROOMS') {
      for (const item of items) {
        if (rooms.some((r) => r.code?.toLowerCase() === item.code.toLowerCase())) continue;
        state.addRoom({
          departmentId,
          code: item.code,
          name: item.name,
          capacity: item.capacity,
          type: item.type,
        });
      }
      showToast('success', `Imported ${items.length} room(s).`);
    }

    await flushPersistence();
    setActiveImportType(null);
  };

  return (
    <div className="rounded-xl border border-[#e1e4e8] dark:border-[#2a2a2d] bg-white dark:bg-[#18181a] p-5 shadow-xs space-y-5">
      {/* Top Header & Progress */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#e1e4e8] dark:border-[#2a2a2d] pb-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/40 text-[#3b6fe0] dark:text-[#7aa2f7] border border-blue-200/60 dark:border-blue-900/60">
              5-STEP WIZARD
            </span>
            <h3 className="text-sm font-bold text-[#121417] dark:text-[#ececec]">
              Department Setup &amp; Onboarding
            </h3>
          </div>
          <p className="text-xs text-[#5b616b] dark:text-[#8c9199] mt-0.5">
            Configure curriculum, teachers, and batches to generate conflict-free academic timetables.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="text-right">
            <span className="text-xs font-bold text-[#121417] dark:text-[#ececec]">
              {completedCount} of {steps.length} Complete
            </span>
            <span className="block text-[11px] text-[#5b616b] dark:text-[#8c9199]">
              {progressPct}% readiness
            </span>
          </div>
          <div className="w-24 h-2.5 rounded-full bg-[#eef0f2] dark:bg-[#232326] overflow-hidden">
            <div
              className={`h-full transition-all duration-300 rounded-full ${
                isFullyReady ? 'bg-emerald-500' : 'bg-[#3b6fe0] dark:bg-[#7aa2f7]'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Recommended Next Step Callout */}
      {!isReadOnly && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border ${
            isFullyReady
              ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200/80 dark:border-emerald-800/60'
              : 'bg-[#f4f7fd] dark:bg-[#162035] border-blue-100 dark:border-blue-900/40'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {isFullyReady ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <Sparkles className="w-5 h-5 text-[#3b6fe0] dark:text-[#7aa2f7] shrink-0" />
            )}
            <div>
              <p className="text-xs font-bold text-[#121417] dark:text-[#ececec]">
                {isFullyReady
                  ? '✨ Ready to generate conflict-free timetables!'
                  : nextPendingStep
                  ? `Recommended Next Step: ${nextPendingStep.title}`
                  : 'Complete department setup to begin.'}
              </p>
              <p className="text-[11px] text-[#5b616b] dark:text-[#8c9199]">
                {isFullyReady
                  ? 'All core parameters (timings, sections, subjects, faculty) are in place.'
                  : nextPendingStep
                  ? `Populate ${nextPendingStep.title.toLowerCase()} manually or using our 1-click Excel template.`
                  : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isFullyReady ? (
              <Button
                onClick={() => navigate(`/departments/${departmentId}/generate`)}
                className="inline-flex items-center gap-1.5 shadow-xs"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Launch Timetable Generator</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Button>
            ) : nextPendingStep ? (
              <>
                {nextPendingStep.importType && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setActiveImportType(nextPendingStep.importType)}
                    className="inline-flex items-center gap-1.5"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-[#3b6fe0]" />
                    <span>Bulk Import Excel</span>
                  </Button>
                )}
                <Link to={nextPendingStep.href}>
                  <Button size="sm" className="inline-flex items-center gap-1.5">
                    <span>{nextPendingStep.actionLabel}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Button>
                </Link>
              </>
            ) : null}
          </div>
        </div>
      )}

      {/* The 5 Steps Grid */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {steps.map((step) => {
          const Icon = step.icon;
          return (
            <div
              key={step.id}
              className={`flex flex-col justify-between p-3.5 rounded-lg border transition-all ${
                step.isDone
                  ? 'bg-[#ffffff] dark:bg-[#1a1a1d] border-emerald-200/70 dark:border-emerald-900/50'
                  : 'bg-[#fafbfc] dark:bg-[#141416] border-[#e1e4e8] dark:border-[#2a2a2d]'
              }`}
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="flex items-center justify-center w-6 h-6 rounded-md bg-[#eef0f2] dark:bg-[#232326] text-xs font-bold text-[#5b616b] dark:text-[#8c9199]">
                    {step.stepNum}
                  </span>
                  {step.isDone ? (
                    <Badge tone="green">
                      <CheckCircle2 className="w-3 h-3 mr-1 inline" /> Done
                    </Badge>
                  ) : (
                    <Badge tone="slate">Pending</Badge>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      step.isDone ? 'text-emerald-600 dark:text-emerald-400' : 'text-[#5b616b] dark:text-[#8c9199]'
                    }`}
                  />
                  <h4 className="text-xs font-bold text-[#121417] dark:text-[#ececec] truncate">
                    {step.title}
                  </h4>
                </div>

                <p className="text-[11px] text-[#5b616b] dark:text-[#8c9199] line-clamp-2 min-h-[30px]">
                  {step.description}
                </p>
              </div>

              {!isReadOnly && (
                <div className="pt-3 border-t border-[#e1e4e8]/60 dark:border-[#2a2a2d]/60 mt-2 flex items-center justify-between gap-1">
                  <Link
                    to={step.href}
                    className="text-[11px] font-semibold text-[#3b6fe0] dark:text-[#7aa2f7] hover:underline truncate"
                  >
                    {step.actionLabel}
                  </Link>

                  {step.importType && (
                    <button
                      type="button"
                      onClick={() => setActiveImportType(step.importType)}
                      title="Bulk import from Excel spreadsheet"
                      className="p-1 rounded text-[#5b616b] hover:text-[#121417] dark:text-[#8c9199] dark:hover:text-[#ececec] hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Bulk Import Modal Integration */}
      {activeImportType && (
        <BulkImportModal
          isOpen={true}
          onClose={() => setActiveImportType(null)}
          type={activeImportType}
          departmentId={departmentId}
          onImport={handleBulkImport}
        />
      )}
    </div>
  );
};
