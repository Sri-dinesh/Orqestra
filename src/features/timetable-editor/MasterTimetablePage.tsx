import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge, Button, Card, PageHeader } from '@/components/ui/primitives';
import { selectTimetableForDepartment, useWorkspaceStore } from '@/state/stores/workspace-store';
import { buildGridLayout, getDepartmentBreaks, gridColumnLabel } from '@/domain/scheduler/grid-layout';
import {
  SESSION_CARD_STYLES,
  SESSION_TAG_STYLES,
  TimetableGridShell,
  TimetableLegend,
  type SessionVisualKind,
} from '@/components/ui/TimetableGrid';
import { ExportPreviewModal } from '@/components/ui/ExportPreviewModal';
import { DepartmentNav } from '@/components/ui/DepartmentNav';
import { DepartmentNotFound } from '@/components/ui/DepartmentNotFound';
import { TimetableSegmentedTabs } from './components/TimetableSegmentedTabs';
import { ExportDropdown } from './components/ExportDropdown';
import {
  TimetableFilterToolbar,
  matchTimetableSlot,
  type SlotTypeFilter,
} from '@/components/ui/TimetableFilterToolbar';

interface MasterCell {
  entryId: string;
  sectionId: string;
  subjectId: string;
  facultyId: string;
  subjectCode: string;
  subjectName: string;
  facultyName: string;
  durationPeriods: number;
  isStart: boolean;
  type: 'THEORY' | 'LAB' | 'ELECTIVE';
  visualKind: SessionVisualKind;
}

/**
 * Institution-wide master timetable: every section of the department in one
 * grid. Each row is a day; the columns are periods. Because multiple sections
 * share a slot, each cell stacks one chip per section. Read-only — this is
 * the "notice board" view for the whole department.
 */
export function MasterTimetablePage() {
  const { departmentId } = useParams();
  const state = useWorkspaceStore();

  useEffect(() => {
    if (departmentId && state.activeDepartmentId !== departmentId) {
      state.setActiveDepartment(departmentId);
    }
  }, [departmentId, state.activeDepartmentId, state.setActiveDepartment]);

  const department = state.departments.find((d) => d.id === departmentId);
  const sections = useMemo(
    () => state.sections.filter((s) => s.departmentId === departmentId),
    [state.sections, departmentId],
  );
  const deptElectiveGroups = useMemo(
    () => state.electiveGroups.filter((g) => g.departmentId === departmentId),
    [state.electiveGroups, departmentId],
  );
  const subjects = useMemo(
    () => state.subjects.filter((s) => s.departmentId === departmentId),
    [state.subjects, departmentId],
  );
  const faculty = useMemo(
    () => state.faculty.filter((f) => f.departmentId === departmentId),
    [state.faculty, departmentId],
  );
  const timetable = useMemo(
    () => selectTimetableForDepartment(state, departmentId ?? null),
    [state, departmentId],
  );
  const breaks = useWorkspaceStore((s) => s.breaks);

  const [focusSectionId, setFocusSectionId] = useState<string | null>(null);
  const [previewModalOpen, setPreviewModalOpen] = useState(false);

  // In-grid filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<SlotTypeFilter>('ALL');
  const [selectedSubjectId, setSelectedSubjectId] = useState<string | null>(null);
  const [selectedFacultyId, setSelectedFacultyId] = useState<string | null>(null);

  const handleClearFilters = () => {
    setSearchQuery('');
    setTypeFilter('ALL');
    setSelectedSubjectId(null);
    setSelectedFacultyId(null);
  };

  const isFilterActive = Boolean(
    searchQuery.trim() ||
      typeFilter !== 'ALL' ||
      selectedSubjectId ||
      selectedFacultyId,
  );

  /**
   * All sessions indexed by `dayIndex:periodIndex`, each slot holding a chip
   * per section-entry covering that period. Labs occupy every period they
   * span; `isStart` marks where the label renders.
   */
  const cellBySlot = useMemo(() => {
    const map = new Map<string, MasterCell[]>();
    if (!timetable) return map;
    const subjectById = new Map(subjects.map((s) => [s.id, s]));
    const facultyById = new Map(faculty.map((f) => [f.id, f]));
    const groupById = new Map(deptElectiveGroups.map((g) => [g.id, g]));
    // Render order follows the section list, so chips stack consistently.
    const sectionOrder = new Map(sections.map((s, i) => [s.id, i]));
    const chips: Array<{ slot: string; cell: MasterCell }> = [];
    const seenElectiveSectionSlot = new Set<string>();
    for (const e of timetable.entries) {
      const subject = subjectById.get(e.subjectId);
      const member = facultyById.get(e.facultyId);
      const targetSections =
        e.kind === 'ELECTIVE' && e.electiveGroupId
          ? (groupById.get(e.electiveGroupId)?.sectionsEligible ?? [e.sectionId])
          : [e.sectionId];
      for (const sid of targetSections) {
        for (let p = e.startPeriod; p < e.startPeriod + e.durationPeriods; p++) {
          const slot = `${e.dayIndex}:${p}`;
          if (e.kind === 'ELECTIVE') {
            const key = `${sid}:${slot}`;
            if (seenElectiveSectionSlot.has(key)) continue;
            seenElectiveSectionSlot.add(key);
          }
          const group = e.electiveGroupId ? groupById.get(e.electiveGroupId) : undefined;
          const visualKind: SessionVisualKind =
            e.kind === 'FREE_CLASS'
              ? 'FREE_CLASS'
              : e.kind === 'ELECTIVE'
                ? 'ELECTIVE'
                : e.kind === 'CDC'
                  ? 'CDC'
                  : subject?.type === 'LAB' || e.durationPeriods >= 2
                    ? 'LAB'
                    : 'THEORY';
          chips.push({
            slot,
            cell: {
              entryId: e.id,
              sectionId: sid,
              subjectId: e.subjectId,
              facultyId: e.facultyId,
              subjectCode: e.kind === 'ELECTIVE' && group ? group.name : (subject?.code ?? '?'),
              subjectName: e.kind === 'ELECTIVE' && group ? `${group.name} (Elective)` : (subject?.name ?? 'Unknown subject'),
              facultyName: member?.name ?? 'Unknown faculty',
              durationPeriods: e.durationPeriods,
              isStart: p === e.startPeriod,
              type: e.kind === 'ELECTIVE' ? 'ELECTIVE' : (subject?.type ?? 'THEORY'),
              visualKind,
            },
          });
        }
      }
    }
    chips.sort(
      (a, b) =>
        (sectionOrder.get(a.cell.sectionId) ?? 99) - (sectionOrder.get(b.cell.sectionId) ?? 99),
    );
    for (const { slot, cell } of chips) {
      const list = map.get(slot) ?? [];
      list.push(cell);
      map.set(slot, list);
    }
    return map;
  }, [timetable, sections, subjects, faculty, deptElectiveGroups]);

  const isChipMatching = (chip: MasterCell) => {
    if (!isFilterActive) return true;
    return matchTimetableSlot(
      {
        entryId: chip.entryId,
        subjectCode: chip.subjectCode,
        subjectName: chip.subjectName,
        facultyName: chip.facultyName,
        type: chip.type,
      },
      { searchQuery, typeFilter, selectedSubjectId, selectedFacultyId },
      { subjectId: chip.subjectId, facultyId: chip.facultyId },
    );
  };

  const matchStats = useMemo(() => {
    let matchingSlots = 0;
    let matchingHours = 0;
    let theorySlots = 0;
    let labSlots = 0;

    if (isFilterActive) {
      for (const [, chips] of cellBySlot.entries()) {
        for (const chip of chips) {
          if (chip.isStart && isChipMatching(chip)) {
            matchingSlots++;
            matchingHours += chip.durationPeriods;
            if (chip.type === 'LAB') labSlots++;
            else theorySlots++;
          }
        }
      }
    }

    return {
      matchingSlots,
      matchingHours,
      theorySlots,
      labSlots,
      isFilterActive,
    };
  }, [cellBySlot, isFilterActive, searchQuery, typeFilter, selectedSubjectId, selectedFacultyId]);

  if (!department) {
    return <DepartmentNotFound requestedId={departmentId} targetPage="master-timetable" />;
  }

  if (!timetable) {
    return (
      <div className="space-y-6">
        <PageHeader eyebrow="Institution view" title={`Master timetable — ${department.code}`} />
        <Card>
          <p className="text-sm text-[#5b616b]">No timetable generated yet.</p>
          <Link to={`/departments/${departmentId}/generate`}>
            <Button size="sm" className="mt-3">Go to generation →</Button>
          </Link>
        </Card>
      </div>
    );
  }

  const dayCount = department.workingDays.length;
  const ppd = department.periodsPerDay;
  const deptBreaks = getDepartmentBreaks(breaks, department.id);
  // Grid columns: teaching periods plus inserted break columns (e.g. lunch).
  const layout = buildGridLayout(ppd, deptBreaks);

  const sectionName = (sectionId: string) =>
    sections.find((s) => s.id === sectionId)?.name ?? 'Unknown';

  const visibleSections = focusSectionId
    ? sections.filter((s) => s.id === focusSectionId)
    : sections;

  // Workload summaries.
  const totalSessions = timetable.entries.reduce((acc, e) => acc + e.durationPeriods, 0);
  const capacity = dayCount * ppd * Math.max(sections.length, 1);
  const perDayLoad: number[] = new Array(dayCount).fill(0);
  for (const e of timetable.entries) {
    if (e.dayIndex < dayCount) perDayLoad[e.dayIndex] += e.durationPeriods;
  }
  const busiestDay = perDayLoad.indexOf(Math.max(...perDayLoad));
  const activeFacultyIds = new Set(timetable.entries.map((e) => e.facultyId));

  return (
    <div className="space-y-6">
      <DepartmentNav />
      <PageHeader
        eyebrow="Institution view"
        title={`Master timetable — ${department.code}`}
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            <Badge tone={timetable.validationSummary?.isValid ? 'green' : 'red'}>
              {sections.length} sections · {totalSessions} periods
            </Badge>
            <TimetableSegmentedTabs departmentId={departmentId!} activeView="master" />
          </div>
        }
      />

      {/* Workstation Control Toolbar */}
      <div className="rounded-xl border border-[#e1e4e8] dark:border-[#2a2a2d] bg-white dark:bg-[#18181a] p-3 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#5b616b] dark:text-[#8c9199]">
          <span className="font-semibold text-[#121417] dark:text-[#ececec]">Master Grid Scope:</span>
          <span className="px-2 py-0.5 rounded-md bg-[#f6f7f8] dark:bg-[#111112] border border-[#e1e4e8] dark:border-[#2a2a2d]">
            {sections.length} Sections
          </span>
          <span className="px-2 py-0.5 rounded-md bg-[#f6f7f8] dark:bg-[#111112] border border-[#e1e4e8] dark:border-[#2a2a2d]">
            {activeFacultyIds.size} Active Faculty
          </span>
          <span className="px-2 py-0.5 rounded-md bg-[#f6f7f8] dark:bg-[#111112] border border-[#e1e4e8] dark:border-[#2a2a2d]">
            Busiest: {department.workingDays[busiestDay] ?? 'N/A'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <ExportDropdown
            onPreview={() => setPreviewModalOpen(true)}
            onPrint={() => window.print()}
          />
        </div>
      </div>

      {/* Section filter + per-day load */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setFocusSectionId(null)}
          className={`rounded-full px-3 py-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-metric-blue ${
            focusSectionId === null ? 'bg-charcoal text-white' : 'bg-surface-2 text-[#5b616b] hover:text-ink'
          }`}
          aria-pressed={focusSectionId === null}
        >
          All sections
        </button>
        {sections.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => setFocusSectionId(focusSectionId === s.id ? null : s.id)}
            className={`rounded-full px-3 py-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-metric-blue ${
              focusSectionId === s.id ? 'bg-charcoal text-white' : 'bg-surface-2 text-[#5b616b] hover:text-ink'
            }`}
            aria-pressed={focusSectionId === s.id}
          >
            {s.name}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card>
          <p className="text-xl font-semibold tracking-tight text-ink">{totalSessions}</p>
          <p className="text-xs text-[#5b616b]">Scheduled periods</p>
        </Card>
        <Card>
          <p className="text-xl font-semibold tracking-tight text-ink">{capacity}</p>
          <p className="text-xs text-[#5b616b]">Grid capacity (sections × slots)</p>
        </Card>
        <Card>
          <p className="text-xl font-semibold tracking-tight text-ink">
            {dayCount > 0 ? department.workingDays[busiestDay].slice(0, 3) : '—'}
          </p>
          <p className="text-xs text-[#5b616b]">Busiest day ({perDayLoad[busiestDay] ?? 0} periods)</p>
        </Card>
        <Card>
          <p className="text-xl font-semibold tracking-tight text-ink">{activeFacultyIds.size}</p>
          <p className="text-xs text-[#5b616b]">Faculty teaching</p>
        </Card>
      </div>

      <TimetableFilterToolbar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        typeFilter={typeFilter}
        onTypeFilterChange={setTypeFilter}
        selectedSubjectId={selectedSubjectId}
        onSubjectSelect={setSelectedSubjectId}
        selectedFacultyId={selectedFacultyId}
        onFacultySelect={setSelectedFacultyId}
        subjects={subjects}
        faculty={faculty}
        matchStats={matchStats}
        onClearFilters={handleClearFilters}
      />

      <Card
        title={
          focusSectionId
            ? `${sectionName(focusSectionId)} — weekly schedule`
            : 'All sections — weekly schedule'
        }
      >
        <TimetableGridShell
          workingDays={department.workingDays}
          columns={layout.columns}
          periodTimings={department.periodTimings}
          breaks={breaks}
          minWidthClass="min-w-[960px]"
          renderTeachingCell={(dayIndex, _col, periodIndex) => {
            const key = `${dayIndex}:${periodIndex}`;
            const all = cellBySlot.get(key) ?? [];
            const chips = all.filter((c) => visibleSections.some((s) => s.id === c.sectionId));
            if (chips.length === 0) {
              return (
                <td
                  key={periodIndex}
                  className="rounded-lg p-1 align-middle text-center"
                  style={SESSION_CARD_STYLES.EMPTY}
                >
                  <span
                    className="flex min-h-[54px] items-center justify-center text-[10px] text-[#94a3b8]"
                    aria-label={`Free ${gridColumnLabel(layout, periodIndex)}`}
                  >
                    Free
                  </span>
                </td>
              );
            }
            return (
              <td key={periodIndex} className="rounded-lg bg-[#f8fafc] p-1 align-top">
                <div className="flex flex-col gap-1">
                  {chips.map((chip) => {
                    const isMatch = isChipMatching(chip);
                    const chipDimming = isFilterActive && !isMatch ? 'opacity-25 hover:opacity-80 transition-opacity' : '';
                    const chipHighlight = isFilterActive && isMatch ? 'ring-2 ring-[#3b6fe0] shadow-sm z-10' : '';
                    const tag = SESSION_TAG_STYLES[chip.visualKind];
                    return (
                      <div
                        key={`${chip.sectionId}-${chip.entryId}-${periodIndex}`}
                        className={`rounded-md px-1.5 py-1 transition-all duration-150 ${chipHighlight} ${chipDimming}`}
                        style={SESSION_CARD_STYLES[chip.visualKind]}
                        title={`${sectionName(chip.sectionId)} · ${chip.subjectName} — ${chip.facultyName}`}
                      >
                        {chip.isStart ? (
                          <>
                            <div className="flex items-center justify-between gap-1">
                              <span className="block truncate text-[11px] font-semibold text-[#0f172a]">
                                {chip.subjectCode}
                              </span>
                              {isFilterActive && isMatch && (
                                <span className="shrink-0 rounded bg-[#3b6fe0] px-1 text-[9px] font-bold text-white">
                                  MATCH
                                </span>
                              )}
                            </div>
                            <span className="block truncate text-[10px] text-[#475569]">
                              {focusSectionId ? chip.facultyName : `${sectionName(chip.sectionId)} · ${chip.facultyName}`}
                            </span>
                            {tag && (
                              <span
                                className="mt-0.5 inline-block rounded px-1 py-0.5 text-[8.5px] font-semibold"
                                style={tag.style}
                              >
                                {chip.visualKind === 'LAB' ? `LAB · ${chip.durationPeriods}p` : tag.label}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="block text-[10px] text-[#7c3aed]/80">↳ {chip.subjectCode}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </td>
            );
          }}
        />

        <TimetableLegend />
        <p className="mt-2 text-xs text-[#64748b]">
          Read-only overview of every section in {department.code}. Filter with the section chips above; hover a cell for subject and faculty details. Use the section view to edit.
        </p>
      </Card>

      {timetable && (
        <ExportPreviewModal
          isOpen={previewModalOpen}
          onClose={() => setPreviewModalOpen(false)}
          timetable={timetable}
          department={department}
          sections={sections}
          subjects={subjects}
          faculty={faculty}
          breaks={breaks}
          collegeDetails={state.collegeDetails}
          initialSectionId={focusSectionId ?? undefined}
          type="MASTER"
        />
      )}
    </div>
  );
}
