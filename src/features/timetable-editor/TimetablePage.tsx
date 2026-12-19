import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  BarChart3,
  Clock,
  Edit3,
  Keyboard,
  Plus,
  Redo2,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  UserCheck,
  Users,
  Wrench,
} from 'lucide-react';
import { Badge, Button, Card, EditModal, Field, PageHeader, Select } from '@/components/ui/primitives';
import { ConflictModal } from '@/components/ui/ConflictModal';
import { ExportPreviewModal } from '@/components/ui/ExportPreviewModal';
import { PeriodTimingsModal } from '@/components/ui/PeriodTimingsModal';
import { SubstituteModal } from '@/components/ui/SubstituteModal';
import { DepartmentNotFound } from '@/components/ui/DepartmentNotFound';
import { TimetableGridHeader } from '@/components/ui/TimetableGridHeader';
import type { Conflict } from '@/domain/models';
import { useEditorStore, popUndoCommand, popRedoCommand } from '@/state/stores/editor-store';
import {
  selectTimetableForDepartment,
  selectTimetablesForDepartment,
  useWorkspaceStore,
} from '@/state/stores/workspace-store';
import { TimetableEditService } from '@/application/timetable-service';
import { withVersion } from '@/application/timetable-versioning';
import { computeSlotConflicts, type SlotConflict } from '@/application/timetable-slot-preview';
import { exportTimetable } from '@/application/export-service';
import { computeSectionSubjectAllocations } from '@/application/subject-allocation-service';
import type { EditCommand } from '@/application/timetable-edit-commands';
import { buildConfigurationSnapshot } from '@/domain/configuration/normalize';
import { DEFAULT_GENERATION_SETTINGS, DEFAULT_HARD_CONSTRAINTS, DEFAULT_SOFT_WEIGHTS } from '@/domain/policies';
import { buildGridLayout, getDepartmentBreaks, gridColumnLabel } from '@/domain/scheduler/grid-layout';
import { resolveSectionEntries } from '@/domain/scheduler/section-entries';
import type { TimetableConfiguration } from '@/domain/models';
import { DepartmentNav } from '@/components/ui/DepartmentNav';
import { publishTimetableToCloud } from '@/storage/cloud-sync';
import { getActiveTermId } from '@/storage/term-manager';
import { flushPersistence } from '@/hooks/usePersistence';
import { TimetableDetailsModal } from '@/features/timetables/TimetableDetailsModal';
import { ScheduleInsightsModal } from '@/components/ui/ScheduleInsightsModal';
import { KeyboardShortcutsModal } from '@/components/ui/KeyboardShortcutsModal';
import { TimetableSegmentedTabs } from './components/TimetableSegmentedTabs';
import { ExportDropdown } from './components/ExportDropdown';
import { MoreActionsDropdown } from './components/MoreActionsDropdown';
import {
  TimetableFilterToolbar,
  matchTimetableSlot,
  type SlotTypeFilter,
} from '@/components/ui/TimetableFilterToolbar';

interface CellVm {
  dayIndex: number;
  periodIndex: number;
  entryId: string | null;
  isStart: boolean;
  isContinuation: boolean;
  subjectCode: string;
  subjectName: string;
  facultyName: string;
  type: 'THEORY' | 'LAB' | 'ELECTIVE';
  /** Set for break columns (e.g. lunch): rendered as a non-interactive break cell. */
  breakName: string | null;
  kind?: string;
  isFixed?: boolean;
}

export function TimetablePage() {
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
  const breaks = useWorkspaceStore((s) => s.breaks);
  const timetable = useMemo(
    () => selectTimetableForDepartment(state, departmentId ?? null),
    [state, departmentId],
  );
  const deptTimetables = useMemo(
    () => selectTimetablesForDepartment(state, departmentId ?? null),
    [state, departmentId],
  );
  const editor = useEditorStore();
  const role = state.membership?.role ?? 'ADMIN';
  const isFaculty = role === 'FACULTY';
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [focusConflictId, setFocusConflictId] = useState<string | null>(null);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [blockedConflicts, setBlockedConflicts] = useState<Conflict[] | null>(null);
  const [addSlot, setAddSlot] = useState<{ dayIndex: number; periodIndex: number; preferredSubjectId?: string } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [swapMode, setSwapMode] = useState(false);
  const draggedIdRef = useRef<string | null>(null);

  // Guarantee drag / swap state never gets stuck if drop occurs outside the grid or Esc is pressed.
  useEffect(() => {
    if (!isDragging && !swapMode) return;
    const clearDrag = () => {
      draggedIdRef.current = null;
      setIsDragging(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearDrag();
        setSwapMode(false);
      }
    };
    window.addEventListener('dragend', clearDrag);
    window.addEventListener('drop', clearDrag);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('dragend', clearDrag);
      window.removeEventListener('drop', clearDrag);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isDragging, swapMode]);
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [timingsModalOpen, setTimingsModalOpen] = useState(false);
  const [substituteModalOpen, setSubstituteModalOpen] = useState(false);
  const [substituteTargetEntryId, setSubstituteTargetEntryId] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [detailsModalOpen, setDetailsModalOpen] = useState(false);
  const [insightsModalOpen, setInsightsModalOpen] = useState(false);
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);

  // In-grid search and filter state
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

  const handleDuplicate = async () => {
    if (!timetable) return;
    const clone = state.duplicateTimetable(timetable.id);
    if (!clone) {
      editor.showToast('error', 'Could not duplicate timetable.');
      return;
    }
    await flushPersistence();
    editor.showToast('success', `"${clone.name}" created and switched to.`);
  };

  const handleDeleteTimetable = async () => {
    if (!timetable) return;
    setDeleting(true);
    try {
      state.removeTimetable(timetable.id);
      await flushPersistence();
      editor.showToast('success', `Timetable for ${department?.code ?? 'department'} has been deleted.`);
      setShowDeleteConfirm(false);
    } catch (err) {
      console.error(err);
      editor.showToast('error', 'Failed to delete timetable.');
    } finally {
      setDeleting(false);
    }
  };

  const handlePublish = async () => {
    if (!timetable) return;
    setPublishing(true);
    try {
      const activeTermId = getActiveTermId();
      const res = await publishTimetableToCloud(timetable.id, true, timetable, activeTermId);
      if (res.ok && res.shareUrl) {
        const fullUrl = `${window.location.origin}${res.shareUrl}`;
        try {
          await navigator.clipboard.writeText(fullUrl);
          editor.showToast('success', 'Timetable published! Schedule Portal link copied to clipboard.');
        } catch {
          editor.showToast('success', `Timetable published! Portal link: ${fullUrl}`);
        }
      } else {
        editor.showToast('error', res.error || 'Failed to publish timetable.');
      }
    } finally {
      setPublishing(false);
    }
  };

  const deptBreaks = useMemo(
    () => getDepartmentBreaks(breaks, departmentId),
    [breaks, departmentId],
  );

  const config: TimetableConfiguration | null = useMemo(() => {
    if (!department) return null;
    return {
      workingDays: department.workingDays,
      periodsPerDay: department.periodsPerDay,
      periodDefinitions: Array.from({ length: department.periodsPerDay }, (_, i) => ({ index: i, label: `P${i + 1}` })),
      sections,
      subjects,
      faculty,
      rooms,
      breaks: deptBreaks,
      teachingAllotments: state.teachingAllotments.filter((a) =>
        sections.some((section) => section.id === a.sectionId),
      ),
      fixedSessions: state.fixedSessions.filter((f) =>
        sections.some((section) => section.id === f.sectionId),
      ),
      electiveGroups: state.electiveGroups.filter((g) => g.departmentId === department.id),
      hardConstraints: DEFAULT_HARD_CONSTRAINTS,
      softWeights: DEFAULT_SOFT_WEIGHTS,
      generationSettings: { ...DEFAULT_GENERATION_SETTINGS },
    };
  }, [
    department,
    sections,
    subjects,
    faculty,
    rooms,
    deptBreaks,
    state.teachingAllotments,
    state.fixedSessions,
    state.electiveGroups,
  ]);

  const editService = useMemo(() => (config ? new TimetableEditService(config) : null), [config]);

  // Grid columns: teaching periods plus inserted break columns (e.g. lunch).
  const layout = useMemo(
    () => buildGridLayout(department?.periodsPerDay ?? 0, deptBreaks),
    [department?.periodsPerDay, deptBreaks],
  );

  const activeSectionId = selectedSectionId ?? sections[0]?.id ?? null;

  // Conflict preview: which target slots would REJECT a move/swap of the
  // selected entry. Computed with the real edit service (draft-only, no
  // mutation), memoized on selection + timetable so grid renders stay cheap.
  const slotConflicts: Map<string, SlotConflict> = useMemo(
    () =>
      timetable && editService && config
        ? computeSlotConflicts(timetable, editService, config, editor.selectedEntryId)
        : new Map(),
    [timetable, editService, config, editor.selectedEntryId],
  );

  const draggedEntry = useMemo(
    () => (editor.selectedEntryId ? timetable?.entries.find((e) => e.id === editor.selectedEntryId) : null),
    [timetable, editor.selectedEntryId],
  );
  const draggedSubject = useMemo(
    () => (draggedEntry ? subjects.find((s) => s.id === draggedEntry.subjectId) : null),
    [subjects, draggedEntry],
  );

  /** Subjects that this section is actually required to have (sensible add defaults). */
  const addableSubjects = useMemo(() => {
    if (!activeSectionId) return [];
    const section = sections.find((s) => s.id === activeSectionId);
    const requiredIds = new Set(
      (section?.subjectRequirements ?? []).filter((r) => r.sessionsPerWeek > 0).map((r) => r.subjectId),
    );
    return subjects.filter((s) => s.active && (requiredIds.has(s.id) || s.eligibleSectionIds.includes(activeSectionId)));
  }, [activeSectionId, sections, subjects]);

  // All hooks must run on every render, including when the department is
  // missing (e.g. the route id points at a department from another term).
  // Derivations/handlers below are null-safe; the guards run after them.
  const ready = Boolean(department && config && editService);
  const currentSnapshot = ready ? buildConfigurationSnapshot(config!) : null;
  const isStale = Boolean(timetable && currentSnapshot && timetable.configurationSnapshot.fingerprint !== currentSnapshot.fingerprint);

  const activeSection = sections.find((s) => s.id === activeSectionId);

  const deptElectiveGroups = useMemo(
    () => state.electiveGroups.filter((g) => g.departmentId === departmentId),
    [state.electiveGroups, departmentId],
  );

  const entries = useMemo(
    () =>
      timetable && activeSectionId
        ? resolveSectionEntries(timetable.entries, activeSectionId, deptElectiveGroups)
        : [],
    [timetable, activeSectionId, deptElectiveGroups],
  );
  const entryById = new Map((timetable?.entries ?? []).map((e) => [e.id, e]));
  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const facultyById = new Map(faculty.map((f) => [f.id, f]));

  // Build grid view models (§94, §95). Entries live in grid coordinates;
  // break columns (e.g. lunch) render as non-interactive break cells.
  const emptyCell = (dayIndex: number, periodIndex: number, breakName: string | null): CellVm => ({
    dayIndex, periodIndex, entryId: null, isStart: false, isContinuation: false,
    subjectCode: '', subjectName: '', facultyName: '', type: 'THEORY', breakName,
  });
  const cells: CellVm[][] = (department?.workingDays ?? []).map((_, dayIndex) =>
    layout.columns.map((col, periodIndex): CellVm => {
      if (col.kind === 'break') return emptyCell(dayIndex, periodIndex, col.name);
      const slotEntries = entries.filter(
        (e) =>
          e.dayIndex === dayIndex &&
          periodIndex >= e.startPeriod &&
          periodIndex < e.startPeriod + e.durationPeriods,
      );
      const entry = slotEntries[0];
      if (!entry) return emptyCell(dayIndex, periodIndex, null);
      if (entry.kind === 'FREE_CLASS') {
        return {
          dayIndex, periodIndex, entryId: entry.id,
          isStart: true, isContinuation: false,
          subjectCode: 'FREE', subjectName: 'FREE / SELF-STUDY', facultyName: 'Self-study',
          type: 'THEORY', breakName: null, kind: 'FREE_CLASS', isFixed: entry.isFixed ?? false,
        };
      }
      if (entry.kind === 'ELECTIVE' && slotEntries.length > 1) {
        const codes = Array.from(
          new Set(slotEntries.map((e) => subjectById.get(e.subjectId)?.code ?? '?')),
        );
        const names = Array.from(
          new Set(slotEntries.map((e) => subjectById.get(e.subjectId)?.name ?? 'Elective')),
        );
        const facultyNames = Array.from(
          new Set(slotEntries.map((e) => facultyById.get(e.facultyId)?.name ?? 'Faculty')),
        );
        const group = deptElectiveGroups.find((g) => g.id === entry.electiveGroupId);
        return {
          dayIndex,
          periodIndex,
          entryId: entry.id,
          isStart: periodIndex === entry.startPeriod,
          isContinuation: periodIndex !== entry.startPeriod,
          subjectCode: group?.name ? `${group.name} (${codes.length})` : codes.slice(0, 2).join(' / '),
          subjectName: names.join(' / '),
          facultyName: facultyNames.length > 1 ? `${facultyNames[0]} +${facultyNames.length - 1}` : facultyNames[0],
          type: 'ELECTIVE',
          breakName: null,
          kind: 'ELECTIVE',
          isFixed: true,
        };
      }
      const subject = subjectById.get(entry.subjectId);
      const member = facultyById.get(entry.facultyId);
      return {
        dayIndex,
        periodIndex,
        entryId: entry.id,
        isStart: periodIndex === entry.startPeriod,
        isContinuation: periodIndex !== entry.startPeriod,
        subjectCode: subject?.code ?? '?',
        subjectName: subject?.name ?? 'Unknown subject',
        facultyName: member?.name ?? 'Unknown faculty',
        type: subject?.type ?? 'THEORY',
        breakName: null,
        kind: entry.kind,
        isFixed: entry.isFixed ?? false,
      };
    }),
  );

  const isCellMatchingFilter = (cell: CellVm): boolean => {
    if (!isFilterActive) return true;
    if (!cell.entryId) return false;
    const entry = entryById.get(cell.entryId);
    return matchTimetableSlot(
      cell,
      { searchQuery, typeFilter, selectedSubjectId, selectedFacultyId },
      entry ? { subjectId: entry.subjectId, facultyId: entry.facultyId } : undefined,
    );
  };

  const matchStats = useMemo(() => {
    let matchingSlots = 0;
    let matchingHours = 0;
    let theorySlots = 0;
    let labSlots = 0;

    if (isFilterActive) {
      for (const row of cells) {
        for (const cell of row) {
          if (!cell.breakName && cell.entryId && isCellMatchingFilter(cell)) {
            matchingSlots++;
            matchingHours++;
            if (cell.type === 'LAB') labSlots++;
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
  }, [cells, isFilterActive, searchQuery, typeFilter, selectedSubjectId, selectedFacultyId, entryById]);

  const conflictsForSection = (timetable?.validationSummary?.conflicts ?? []).filter((c) =>
    activeSectionId ? c.sectionIds.length === 0 || c.sectionIds.includes(activeSectionId) : true,
  );

  const conflictCells = new Set<string>();
  for (const c of conflictsForSection) {
    if (c.dayIndex !== null && c.periodIndex !== null) conflictCells.add(`${c.dayIndex}:${c.periodIndex}`);
  }

  const allocationSummary = useMemo(() => {
    if (!activeSection || !timetable) return null;
    return computeSectionSubjectAllocations(activeSection, subjects, faculty, timetable.entries);
  }, [activeSection, subjects, faculty, timetable]);

  const handleScheduleMissingSubject = (subjectId: string) => {
    for (let d = 0; d < cells.length; d++) {
      for (let p = 0; p < cells[d].length; p++) {
        const cell = cells[d][p];
        if (!cell.breakName && cell.entryId === null) {
          setAddSlot({ dayIndex: d, periodIndex: p, preferredSubjectId: subjectId });
          return;
        }
      }
    }
    editor.showToast('warning', 'No empty teaching slot available in the grid. Clear or move a slot first.');
  };

  const runCommand = (command: EditCommand) => {
    if (!editService || !timetable) return;
    const outcome = editService.executeCommand(timetable, command);
    if (outcome.status === 'COMMITTED' && outcome.timetable) {
      state.upsertTimetable(outcome.timetable);
      editor.pushHistory(command);
      editor.showToast('success', 'Edit committed.');
    } else {
      // Blocking modal — the user must acknowledge the conflict.
      setBlockedConflicts(outcome.conflicts.length > 0 ? outcome.conflicts : [syntheticConflict(outcome.error ?? 'HARD_CONFLICT')]);
    }
  };

  /** Fallback conflict for payload-level errors that carry no Conflict objects. */
  const syntheticConflict = (error: string): Conflict => ({
    id: `synthetic_${error}`,
    type: error as Conflict['type'],
    severity: 'ERROR',
    messageKey: error,
    messageParams: {},
    dayIndex: null,
    periodIndex: null,
    entryIds: [],
    facultyIds: [],
    sectionIds: [],
    subjectIds: [],
    resolutionHints: [
      error === 'DURATION_MISMATCH'
        ? 'Only entries of the same length (e.g. two labs) can be swapped.'
        : 'Try a different slot or resolve the existing conflict first.',
    ],
  });

  const inverseOf = (command: EditCommand): EditCommand | null => {
    // Build the inverse for undo where meaningful.
    switch (command.operation) {
      case 'MOVE_ENTRY': {
        const movePayload = command.payload as { entryId: string; dayIndex: number; startPeriod: number };
        const e = entryById.get(movePayload.entryId);
        if (!e) return null;
        return { ...command, operation: 'MOVE_ENTRY', payload: { entryId: e.id, dayIndex: e.dayIndex, startPeriod: e.startPeriod } };
      }
      case 'CHANGE_FACULTY': {
        const payload = command.payload as { entryId: string; facultyId: string };
        const e = entryById.get(payload.entryId);
        if (!e) return null;
        return { ...command, operation: 'CHANGE_FACULTY', payload: { entryId: e.id, facultyId: e.facultyId } };
      }
      case 'SWAP_ENTRIES': {
        return { ...command }; // swapping is its own inverse
      }
      case 'CLEAR_ENTRY':
      case 'REMOVE_ENTRY': {
        const e = entryById.get((command.payload as { entryId: string }).entryId);
        if (!e) return null;
        return {
          ...command,
          operation: 'ADD_ENTRY',
          payload: { entry: { ...e } },
        };
      }
      default:
        return null;
    }
  };

  const handleUndo = () => {
    const cmd = popUndoCommand();
    if (!cmd) return;
    const inverse = inverseOf(cmd);
    if (!inverse) {
      editor.showToast('warning', 'Cannot undo this operation.');
      return;
    }
    if (!editService || !timetable) return;
    const outcome = editService.executeCommand(timetable, inverse);
    if (outcome.status === 'COMMITTED' && outcome.timetable) {
      state.upsertTimetable(outcome.timetable);
      editor.showToast('success', 'Undo applied.');
    } else {
      setBlockedConflicts(outcome.conflicts.length > 0 ? outcome.conflicts : [syntheticConflict(outcome.error ?? 'HARD_CONFLICT')]);
    }
  };

  const handleRedo = () => {
    const cmd = popRedoCommand();
    if (!cmd) return;
    if (!editService || !timetable) return;
    const outcome = editService.executeCommand(timetable, cmd);
    if (outcome.status === 'COMMITTED' && outcome.timetable) {
      state.upsertTimetable(outcome.timetable);
      editor.showToast('success', 'Redo applied.');
    } else {
      setBlockedConflicts(outcome.conflicts.length > 0 ? outcome.conflicts : [syntheticConflict(outcome.error ?? 'HARD_CONFLICT')]);
    }
  };

  const doExportPdf = () => {
    if (!activeSectionId || !timetable || !department) return;
    try {
      exportTimetable('PDF', {
        timetable,
        department,
        sections,
        subjects,
        faculty,
        collegeDetails: state.collegeDetails,
        breaks,
        electiveGroups: deptElectiveGroups,
        sectionId: activeSectionId,
      });
      editor.showToast('success', 'PDF exported.');
    } catch {
      editor.showToast('error', 'PDF export failed.');
    }
  };

  const doExportExcel = () => {
    if (!activeSectionId || !timetable || !department) return;
    try {
      exportTimetable('XLSX', {
        timetable,
        department,
        sections,
        subjects,
        faculty,
        collegeDetails: state.collegeDetails,
        breaks,
        electiveGroups: deptElectiveGroups,
        sectionId: activeSectionId,
      });
      editor.showToast('success', 'Excel exported.');
    } catch {
      editor.showToast('error', 'Excel export failed.');
    }
  };

  const onCellClick = (cell: CellVm) => {
    if (!cell.entryId) return;
    if (swapMode && editor.selectedEntryId && cell.entryId !== editor.selectedEntryId) {
      if (cell.isFixed || cell.kind === 'CDC' || cell.kind === 'ELECTIVE') {
        editor.showToast('warning', 'Locked CDC/Elective slots cannot be swapped.');
        return;
      }
      swapSelectedWith(cell.dayIndex, cell.periodIndex);
      return;
    }
    setSwapMode(false);
    editor.selectEntry(cell.entryId);
  };

  const moveSelectedTo = (dayIndex: number, periodIndex: number, overrideEntryId?: string) => {
    const entryId = overrideEntryId ?? editor.selectedEntryId;
    if (!entryId) {
      editor.showToast('warning', 'Select an entry first, then choose “Move here” on a target slot.');
      return;
    }
    const entry = entryById.get(entryId);
    if (!entry) return;
    // Lab atomicity: moving moves the whole block (start period only).
    if (entry.sectionId !== activeSectionId) {
      editor.showToast('error', 'Cannot move an entry across sections. Use swap instead.');
      return;
    }
    runCommand({
      operation: 'MOVE_ENTRY',
      payload: { entryId, dayIndex, startPeriod: periodIndex },
      affectedEntryIds: [entryId],
      timestamp: new Date().toISOString(),
    });
    editor.selectEntry(null);
    setSwapMode(false);
  };

  const swapSelectedWith = (dayIndex: number, periodIndex: number, overrideEntryId?: string) => {
    const target = cells[dayIndex]?.[periodIndex];
    if (!target?.entryId) return;
    const sourceId = overrideEntryId ?? editor.selectedEntryId;
    if (!sourceId) return;
    const a = entryById.get(sourceId);
    const b = entryById.get(target.entryId);
    if (!a || !b || a.id === b.id) return;
    runCommand({
      operation: 'SWAP_ENTRIES',
      payload: { entryAId: a.id, entryBId: b.id },
      affectedEntryIds: [a.id, b.id],
      timestamp: new Date().toISOString(),
    });
    editor.selectEntry(null);
    setSwapMode(false);
  };

  const clearSelected = () => {
    const entryId = editor.selectedEntryId;
    if (!entryId) return;
    runCommand({
      operation: 'CLEAR_ENTRY',
      payload: { entryId },
      affectedEntryIds: [entryId],
      timestamp: new Date().toISOString(),
    });
    editor.selectEntry(null);
    setSwapMode(false);
  };

  const changeFacultyForSelected = (facultyId: string) => {
    const entryId = editor.selectedEntryId;
    if (!entryId) return;
    runCommand({
      operation: 'CHANGE_FACULTY',
      payload: { entryId, facultyId },
      affectedEntryIds: [entryId],
      timestamp: new Date().toISOString(),
    });
  };

  useEffect(() => {
    if (!ready || !timetable || !editService) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Escape') {
        if (editor.selectedEntryId) {
          editor.selectEntry(null);
        }
        return;
      }

      if (e.key === '?') {
        e.preventDefault();
        setShortcutsModalOpen((prev) => !prev);
        return;
      }

      const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform);
      const modifier = isMac ? e.metaKey : e.ctrlKey;

      if (modifier && !e.altKey) {
        if (e.key.toLowerCase() === 'z') {
          e.preventDefault();
          if (e.shiftKey) {
            handleRedo();
          } else {
            handleUndo();
          }
          return;
        } else if (e.key.toLowerCase() === 'y') {
          e.preventDefault();
          handleRedo();
          return;
        }
      }

      // Hotkeys for selected slot
      if (editor.selectedEntryId && !modifier && !e.altKey) {
        if (e.key.toLowerCase() === 'e') {
          e.preventDefault();
          setEditingEntryId(editor.selectedEntryId);
          return;
        }
        if (e.key.toLowerCase() === 's') {
          e.preventDefault();
          setSubstituteTargetEntryId(editor.selectedEntryId);
          setSubstituteModalOpen(true);
          return;
        }
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          clearSelected();
          return;
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [editor, handleUndo, handleRedo, clearSelected, ready, timetable, editService]);

  const openAddSession = (dayIndex: number, periodIndex: number) => {
    setAddSlot({ dayIndex, periodIndex });
  };

  /** Eligible faculty for a given subject in the add modal. */
  const facultyForSubject = (subjectId: string) => {
    const subject = subjects.find((s) => s.id === subjectId);
    const eligible = new Set(subject?.eligibleFacultyIds ?? []);
    return faculty.filter((f) => f.active && (eligible.size === 0 || eligible.has(f.id)));
  };

  const commitAddSession = (subjectId: string, facultyId: string) => {
    if (!addSlot || !activeSectionId) return;
    const subject = subjects.find((s) => s.id === subjectId);
    runCommand({
      operation: 'ADD_ENTRY',
      payload: {
        entry: {
          sectionId: activeSectionId,
          subjectId,
          facultyId,
          dayIndex: addSlot.dayIndex,
          startPeriod: addSlot.periodIndex,
          durationPeriods: subject ? (subject.durationPeriods >= 1 ? subject.durationPeriods : (subject.type === 'LAB' ? 2 : 1)) : 1,
          roomId: null,
        },
      },
      affectedEntryIds: [],
      timestamp: new Date().toISOString(),
    });
    setAddSlot(null);
  };

  const editingEntry = editingEntryId ? entryById.get(editingEntryId) ?? null : null;

  /** Apply an arbitrary combination of subject/faculty/day/period changes to the entry being edited. */
  const commitEntryEdit = (changes: { subjectId?: string; facultyId?: string; dayIndex?: number; startPeriod?: number }) => {
    if (!editingEntry) return;
    const ops: EditCommand[] = [];
    const ts = new Date().toISOString();
    if (changes.subjectId && changes.subjectId !== editingEntry.subjectId) {
      ops.push({
        operation: 'CHANGE_SUBJECT',
        payload: { entryId: editingEntry.id, subjectId: changes.subjectId },
        affectedEntryIds: [editingEntry.id],
        timestamp: ts,
      });
    }
    if (changes.facultyId && changes.facultyId !== editingEntry.facultyId) {
      ops.push({
        operation: 'CHANGE_FACULTY',
        payload: { entryId: editingEntry.id, facultyId: changes.facultyId },
        affectedEntryIds: [editingEntry.id],
        timestamp: ts,
      });
    }
    if (
      (changes.dayIndex !== undefined && changes.dayIndex !== editingEntry.dayIndex) ||
      (changes.startPeriod !== undefined && changes.startPeriod !== editingEntry.startPeriod)
    ) {
      ops.push({
        operation: 'MOVE_ENTRY',
        payload: {
          entryId: editingEntry.id,
          dayIndex: changes.dayIndex ?? editingEntry.dayIndex,
          startPeriod: changes.startPeriod ?? editingEntry.startPeriod,
        },
        affectedEntryIds: [editingEntry.id],
        timestamp: ts,
      });
    }
    if (!editService || !timetable) return;
    // Apply sequentially; stop at the first rejection (conflict) and report it.
    let current = timetable;
    for (const cmd of ops) {
      const outcome = editService.executeCommand(current, cmd);
      if (outcome.status === 'REJECTED' || !outcome.timetable) {
        setBlockedConflicts(outcome.conflicts.length > 0 ? outcome.conflicts : [syntheticConflict(outcome.error ?? 'HARD_CONFLICT')]);
        setEditingEntryId(null);
        return;
      }
      current = outcome.timetable;
    }
    if (current !== timetable) {
      state.upsertTimetable(current);
      editor.showToast('success', 'Entry updated.');
    }
    setEditingEntryId(null);
  };

  const selectedConflict: Conflict | null =
    conflictsForSection.find((c) => c.id === focusConflictId) ?? null;

  const versionHistory = timetable?.versionHistory ?? [];
  const restoreVersion = (version: number) => {
    if (!timetable || !editService) return;
    const snap = versionHistory.find((v) => v.version === version);
    if (!snap) return;
    // Snapshot the current state before restoring, so restore is itself reversible.
    const versioned = withVersion(timetable, 'RESTORE', `Restored version ${version}`);
    const restored: typeof timetable = {
      ...versioned,
      entries: snap.entries.map((e) => ({ ...e })),
      status: snap.status === 'STALE' ? 'STALE' : 'DRAFT',
      revision: timetable.revision + 1,
      updatedAt: new Date().toISOString(),
    };
    const full = editService.revalidate(restored);
    restored.validationSummary = full.result;
    restored.status = full.status;
    state.upsertTimetable(restored);
    editor.showToast('success', `Restored version ${version}.`);
  };

  if (!department || !config || !editService) {
    return <DepartmentNotFound requestedId={departmentId} targetPage="timetable" />;
  }

  if (!timetable) {
    return (
      <div className="space-y-6">
        <PageHeader eyebrow="Weekly schedule" title={`Timetable — ${department.code}`} />
        <Card>
          <p className="text-sm text-[#5b616b]">No timetable generated yet.</p>
          <Link to={`/departments/${departmentId}/generate`}>
            <Button size="sm" className="mt-3">Go to generation →</Button>
          </Link>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <DepartmentNav />
      <PageHeader
        eyebrow="Weekly schedule"
        title={timetable.name ? `${timetable.name} — ${department.code}` : `Timetable — ${department.code}`}
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            <Badge tone={isStale ? 'amber' : timetable.validationSummary?.isValid ? 'green' : 'red'}>
              {isStale ? 'STALE' : timetable.status}
            </Badge>

            {isFaculty && (
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-1 text-xs font-bold text-emerald-800 border border-emerald-500/20">
                Faculty Read-Only
              </span>
            )}

            <TimetableSegmentedTabs departmentId={departmentId!} activeView="section" />
          </div>
        }
      />

      {isStale && (
        <div role="status" className="rounded-card bg-warning-bg p-3 text-sm text-warning">
          The configuration has changed since this timetable was generated. Regenerate to reconcile.
        </div>
      )}

      {/* Unified Command Bar (Hick's Law: Section context left, focused actions right) */}
      <div className="rounded-xl border border-[#e1e4e8] dark:border-[#2a2a2d] bg-white dark:bg-[#18181a] p-3 shadow-xs">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          {/* Left: Primary Context (Section + Optional Schedule + Fill Rate) */}
          <div className="flex flex-wrap items-center gap-2.5">
            {deptTimetables.length > 1 && (
              <label className="flex w-full sm:w-auto items-center gap-1.5 text-xs font-medium text-[#5b616b] dark:text-[#8c9199]">
                <span>Schedule:</span>
                <Select
                  value={timetable.id}
                  onChange={(e) => {
                    state.setActiveTimetable(e.target.value);
                    if (editor.selectedEntryId) editor.selectEntry(null);
                  }}
                  className="w-full sm:w-44 text-xs font-semibold"
                  aria-label="Select schedule"
                >
                  {deptTimetables.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name || 'Untitled timetable'}
                    </option>
                  ))}
                </Select>
              </label>
            )}

            <label className="flex w-full sm:w-auto items-center gap-1.5 text-xs font-medium text-[#5b616b] dark:text-[#8c9199]">
              <Users className="w-3.5 h-3.5 shrink-0 text-[#3b6fe0] dark:text-[#7aa2f7]" />
              <span className="font-semibold text-[#121417] dark:text-[#ececec]">Section:</span>
              <Select
                value={activeSectionId ?? ''}
                onChange={(e) => {
                  setSelectedSectionId(e.target.value);
                  if (editor.selectedEntryId) editor.selectEntry(null);
                }}
                className="w-full sm:w-44 text-xs font-bold"
                aria-label="Select section"
              >
                {(() => {
                  const byYear = new Map<number, typeof sections>();
                  for (const s of sections) {
                    const y = s.year ?? 0;
                    const list = byYear.get(y) ?? [];
                    list.push(s);
                    byYear.set(y, list);
                  }
                  const years = [...byYear.keys()].sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b));
                  return years.map((y) => {
                    const group = [...(byYear.get(y) ?? [])].sort((a, b) => a.name.localeCompare(b.name));
                    return (
                      <optgroup key={y} label={y > 0 ? `Year ${y}` : 'Other'}>
                        {group.map((s) => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </optgroup>
                    );
                  });
                })()}
              </Select>
            </label>

            {(() => {
              const totalTeachingSlots = department.workingDays.length * department.periodsPerDay;
              const assignedPeriods = entries.reduce((sum, e) => sum + e.durationPeriods, 0);
              const fillPct = totalTeachingSlots > 0 ? Math.round((assignedPeriods / totalTeachingSlots) * 100) : 0;
              const tone =
                fillPct === 100 ? 'text-emerald-700 bg-emerald-50 border-emerald-200' :
                fillPct >= 75 ? 'text-blue-700 bg-blue-50 border-blue-200' :
                fillPct >= 40 ? 'text-amber-700 bg-amber-50 border-amber-200' :
                'text-red-700 bg-red-50 border-red-200';
              const barColor =
                fillPct === 100 ? 'bg-emerald-500' :
                fillPct >= 75 ? 'bg-blue-500' :
                fillPct >= 40 ? 'bg-amber-400' :
                'bg-red-400';
              return (
                <div className={`flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs ${tone}`} title={`${assignedPeriods} of ${totalTeachingSlots} teaching slots filled`}>
                  <span className="font-semibold tabular-nums">{assignedPeriods}/{totalTeachingSlots}</span>
                  <div className="h-1.5 w-12 overflow-hidden rounded-full bg-current/20">
                    <div className={`h-full rounded-full transition-all duration-300 ${barColor}`} style={{ width: `${fillPct}%` }} />
                  </div>
                  <span className="font-bold tabular-nums">{fillPct}%</span>
                </div>
              );
            })()}
          </div>

          {/* Right: Core Editing & Lifecycle Actions */}
          <div className="flex flex-wrap items-center gap-2">
            {!isFaculty && (
              <div className="inline-flex items-center rounded-md border border-[#e1e4e8] dark:border-[#2a2a2d] bg-[#f6f7f8] dark:bg-[#111112] p-0.5">
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={editor.undoStack.length === 0}
                  className="p-1.5 rounded text-[#121417] dark:text-[#ececec] hover:bg-white dark:hover:bg-[#18181a] disabled:opacity-35 cursor-pointer transition-colors"
                  title="Undo (Ctrl+Z)"
                  aria-label="Undo"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
                <span className="h-3.5 w-px bg-[#e1e4e8] dark:bg-[#2a2a2d] mx-0.5" />
                <button
                  type="button"
                  onClick={handleRedo}
                  disabled={editor.redoStack.length === 0}
                  className="p-1.5 rounded text-[#121417] dark:text-[#ececec] hover:bg-white dark:hover:bg-[#18181a] disabled:opacity-35 cursor-pointer transition-colors"
                  title="Redo (Ctrl+Y)"
                  aria-label="Redo"
                >
                  <Redo2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <Button
              variant={filtersOpen || isFilterActive ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setFiltersOpen((v) => !v)}
              className="inline-flex items-center gap-1.5"
              title="Search & filter timetable"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Filter</span>
              {isFilterActive && (
                <span className="inline-block h-1.5 w-1.5 rounded-full bg-white" aria-hidden="true" />
              )}
            </Button>

            <ExportDropdown
              onPreview={() => setPreviewModalOpen(true)}
              onExportPdf={doExportPdf}
              onExportExcel={doExportExcel}
              onPrint={() => window.print()}
            />

            {!isFaculty && (
              <div className="relative">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setToolsOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5"
                  aria-expanded={toolsOpen}
                >
                  <Wrench className="w-3.5 h-3.5 text-[#5b616b]" />
                  <span>Tools</span>
                </Button>
                {toolsOpen && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setToolsOpen(false)} />
                    <div className="absolute right-0 mt-1.5 z-40 w-52 rounded-lg border border-[#e1e4e8] bg-white py-1 shadow-lg text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setToolsOpen(false);
                          setSubstituteTargetEntryId(editor.selectedEntryId);
                          setSubstituteModalOpen(true);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-ink hover:bg-[#f6f7f8] cursor-pointer"
                      >
                        <UserCheck className="w-3.5 h-3.5 text-[#5b616b]" /> Substitute Assistant
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setToolsOpen(false);
                          setTimingsModalOpen(true);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-ink hover:bg-[#f6f7f8] cursor-pointer"
                      >
                        <Clock className="w-3.5 h-3.5 text-[#5b616b]" /> Adjust Timings
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setToolsOpen(false);
                          setDetailsModalOpen(true);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-ink hover:bg-[#f6f7f8] cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5 text-[#5b616b]" /> Edit Details
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setToolsOpen(false);
                          handlePublish();
                        }}
                        disabled={publishing}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-ink hover:bg-[#f6f7f8] cursor-pointer disabled:opacity-50"
                      >
                        <Share2 className="w-3.5 h-3.5 text-[#3b6fe0]" /> {publishing ? 'Publishing…' : 'Share Portal'}
                      </button>
                      <div className="my-1 border-t border-[#e1e4e8]" />
                      <button
                        type="button"
                        onClick={() => {
                          setToolsOpen(false);
                          setInsightsModalOpen(true);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-ink hover:bg-[#f6f7f8] cursor-pointer"
                      >
                        <BarChart3 className="w-3.5 h-3.5 text-[#3b6fe0]" /> Insights & Analytics
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setToolsOpen(false);
                          setShortcutsModalOpen(true);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-ink hover:bg-[#f6f7f8] cursor-pointer"
                      >
                        <Keyboard className="w-3.5 h-3.5 text-[#5b616b]" /> Shortcuts (?)
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {!isFaculty && (
              <>
                <Link to={`/departments/${departmentId}/generate`}>
                  <Button size="sm" className="inline-flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Regenerate</span>
                  </Button>
                </Link>

                <MoreActionsDropdown
                  onDuplicate={handleDuplicate}
                  onDelete={() => setShowDeleteConfirm(true)}
                />
              </>
            )}
          </div>
        </div>
      </div>

      {(filtersOpen || isFilterActive) && (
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
      )}

      <div className="flex flex-col gap-3">
        {editor.selectedEntryId && (() => {
          const sel = entryById.get(editor.selectedEntryId);
          const selSub = sel ? subjectById.get(sel.subjectId) : undefined;
          const selFac = sel ? facultyById.get(sel.facultyId) : undefined;
          const selLocked = Boolean(sel && (sel.isFixed || sel.kind === 'CDC' || sel.kind === 'ELECTIVE'));
          const selSlot = sel
            ? `${department.workingDays[sel.dayIndex]?.slice(0, 3) ?? ''} ${gridColumnLabel(layout, sel.startPeriod)}`
            : '';
          return (
            <div className={`flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between rounded-lg border px-3.5 py-2.5 transition-colors ${
              swapMode
                ? 'border-sky-300 bg-sky-50/90 text-sky-950'
                : 'border-[#d6e2ff] bg-[#f4f7ff] text-ink'
            }`}>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center rounded bg-metric-blue px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                  {swapMode ? 'Swap Mode' : 'Selected'}
                </span>
                <span className="font-semibold">{selSub?.code ?? 'Session'}</span>
                {selSlot && <span className="text-[#5b616b]">· {selSlot}</span>}
                {selFac && <span className="text-[#5b616b]">· {selFac.name}</span>}
                {swapMode && (
                  <span className="font-medium text-sky-700">
                    Click any highlighted slot to swap
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {!selLocked && (
                  <Button
                    variant={swapMode ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => setSwapMode((v) => !v)}
                  >
                    {swapMode ? 'Cancel Swap' : '⇄ Swap Slot'}
                  </Button>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setSubstituteTargetEntryId(editor.selectedEntryId);
                    setSubstituteModalOpen(true);
                  }}
                >
                  Substitute…
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setEditingEntryId(editor.selectedEntryId)}>
                  Edit…
                </Button>
                <Button variant="secondary" size="sm" onClick={clearSelected}>Clear</Button>
                <Select
                  className="w-36 sm:w-40"
                  aria-label="Change faculty for selected entry"
                  onChange={(e) => {
                    if (e.target.value) changeFacultyForSelected(e.target.value);
                    e.target.value = '';
                  }}
                  defaultValue=""
                >
                  <option value="">Change faculty…</option>
                  {faculty.filter((f) => f.active).map((f) => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  ))}
                </Select>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    editor.selectEntry(null);
                    setSwapMode(false);
                  }}
                  aria-label="Deselect entry"
                >
                  ✕
                </Button>
              </div>
            </div>
          );
        })()}
      </div>

      <Card title={`${activeSection?.name ?? 'Section'} — weekly grid`}>
        <div className="overflow-x-auto pb-1">
          <table className="w-full min-w-[820px] table-fixed border-separate border-spacing-1.5 text-sm">
            <colgroup>
              <col className="w-14" />
              {layout.columns.map((col, i) => (
                <col key={i} className={col.kind === 'break' ? 'w-14' : undefined} />
              ))}
            </colgroup>
            <thead>
              <TimetableGridHeader
                columns={layout.columns}
                periodTimings={department.periodTimings}
                breaks={breaks}
              />
            </thead>
            <tbody>
              {cells.map((row, dayIndex) => (
                <tr key={dayIndex}>
                  <th className="whitespace-nowrap rounded-lg bg-[#f8fafc] px-2 text-center text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                    {department.workingDays[dayIndex].slice(0, 3)}
                  </th>
                  {row.map((cell) => {
                    // Break columns (e.g. lunch): slim vertical divider, non-interactive.
                    if (cell.breakName) {
                      return (
                        <td
                          key={cell.periodIndex}
                          className="rounded-lg p-1 align-middle text-center"
                          style={{
                            backgroundColor: '#fcf3e1',
                            border: '1px solid #ebd2a0',
                          }}
                          title={cell.breakName}
                        >
                          <span
                            className="block select-none text-[10px] font-bold uppercase tracking-wider"
                            style={{ color: '#92600e' }}
                            aria-label={`${cell.breakName} — ${department.workingDays[cell.dayIndex]}`}
                          >
                            {cell.breakName}
                          </span>
                        </td>
                      );
                    }
                    const occupied = cell.entryId !== null;
                    const isConflict = conflictCells.has(`${cell.dayIndex}:${cell.periodIndex}`);
                    const isSelected = cell.entryId !== null && cell.entryId === editor.selectedEntryId;
                    const slotKey = `${cell.dayIndex}:${cell.periodIndex}`;
                    const preview = slotConflicts.get(slotKey);
                    const isOwnSlot = occupied && cell.entryId === editor.selectedEntryId;
                    const isMatch = isCellMatchingFilter(cell);
                    const isLockedCell = Boolean(cell.isFixed || cell.kind === 'CDC' || cell.kind === 'ELECTIVE');
                    const showInteractiveTargets = isDragging || swapMode;
                    const filterDimming = isFilterActive && !isMatch ? 'opacity-25 hover:opacity-80 transition-opacity' : '';
                    const filterRing = isFilterActive && isMatch && occupied ? 'ring-2 ring-[#3b6fe0] dark:ring-[#7aa2f7] shadow-sm z-10' : '';
                    const isTargetBlocked = Boolean(preview) || (swapMode && occupied && isLockedCell);
                    const isCdc = cell.kind === 'CDC';
                    const isElective = cell.kind === 'ELECTIVE' || cell.type === 'ELECTIVE';
                    const isLab = cell.type === 'LAB';
                    const cellStyle: React.CSSProperties = !occupied
                      ? isDragging && !isOwnSlot
                        ? preview
                          ? { backgroundColor: '#f8fafc', border: '1px dashed #e2e8f0', opacity: 0.45 }
                          : { backgroundColor: '#ecfdf5', border: '1.5px dashed #34d399' }
                        : { backgroundColor: '#ffffff', border: '1px dashed #cbd5e1' }
                      : isConflict
                        ? { backgroundColor: '#feecee', border: '1px solid #f5c2c7', borderLeft: '4px solid #dc2626' }
                        : showInteractiveTargets && !isOwnSlot && !isTargetBlocked
                          ? { backgroundColor: '#e0f2fe', border: '1px solid #7dd3fc', borderLeft: '4px solid #0284c7' }
                          : showInteractiveTargets && !isOwnSlot && isTargetBlocked
                            ? { backgroundColor: '#f1f5f9', border: '1px solid #e2e8f0', opacity: 0.42 }
                            : isLab
                              ? { backgroundColor: '#f1ecff', border: '1px solid #d8ccff', borderLeft: '4px solid #7c3aed' }
                              : isElective
                                ? { backgroundColor: '#e6f7f3', border: '1px solid #b2e5d9', borderLeft: '4px solid #0d9488' }
                                : isCdc
                                  ? { backgroundColor: '#fef6e7', border: '1px solid #f6d9a0', borderLeft: '4px solid #d97706' }
                                  : { backgroundColor: '#eef3ff', border: '1px solid #c7d7fe', borderLeft: '4px solid #3b6fe0' };
                    const dragRing =
                      showInteractiveTargets && !isOwnSlot && !isTargetBlocked
                        ? occupied
                          ? 'ring-2 ring-sky-400/70 shadow-xs'
                          : isDragging
                            ? 'ring-2 ring-emerald-400/70 shadow-xs'
                            : ''
                        : '';
                    return (
                      <td
                        key={cell.periodIndex}
                        style={cellStyle}
                        className={`rounded-lg p-0 align-top transition-all duration-150 ${isSelected ? 'ring-2 ring-[#3b6fe0] shadow-sm' : ''} ${dragRing} ${filterRing} ${filterDimming}`}
                        title={
                          preview && !isOwnSlot
                            ? `${preview.kind === 'MOVE' ? 'Move' : 'Swap'} blocked: ${preview.reason.replace(/_/g, ' ').toLowerCase()}`
                            : isDragging && !isOwnSlot
                              ? occupied
                                ? `Drop to swap with ${cell.subjectName}`
                                : 'Drop here to move'
                              : occupied && cell.isStart
                                ? `${cell.subjectName} — ${cell.facultyName}`
                                : undefined
                        }
                        draggable={occupied && cell.isStart && !isFaculty && !isLockedCell}
                        onDragStart={(e) => {
                          if (!cell.entryId || !cell.isStart || isFaculty || isLockedCell) {
                            e.preventDefault();
                            return;
                          }
                          const entryId = cell.entryId;
                          draggedIdRef.current = entryId;
                          e.dataTransfer.setData('text/plain', entryId);
                          e.dataTransfer.effectAllowed = 'move';
                          // Defer state update to next animation frame so the browser
                          // captures the drag ghost before React re-renders the cell.
                          requestAnimationFrame(() => {
                            if (draggedIdRef.current === entryId) {
                              editor.selectEntry(entryId);
                              setSwapMode(false);
                              setIsDragging(true);
                            }
                          });
                        }}
                        onDragEnd={() => {
                          draggedIdRef.current = null;
                          setIsDragging(false);
                        }}
                        onDragOver={(e) => {
                          const activeDragId = draggedIdRef.current || editor.selectedEntryId;
                          if (!activeDragId || isOwnSlot) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const draggedId = e.dataTransfer.getData('text/plain') || draggedIdRef.current;
                          draggedIdRef.current = null;
                          setIsDragging(false);
                          const sourceId = draggedId || editor.selectedEntryId;
                          if (!sourceId || sourceId === cell.entryId) return;
                          if (!cell.entryId) moveSelectedTo(cell.dayIndex, cell.periodIndex, sourceId);
                          else swapSelectedWith(cell.dayIndex, cell.periodIndex, sourceId);
                        }}
                        onContextMenu={(e) => {
                          // Swap lives on the cell (not just empty slots): with a
                          // selection, right-click any OTHER entry to swap with it.
                          if (!editor.selectedEntryId) return;
                          e.preventDefault();
                          if (cell.entryId && cell.entryId !== editor.selectedEntryId) {
                            swapSelectedWith(cell.dayIndex, cell.periodIndex);
                          } else if (!cell.entryId) {
                            editor.showToast('warning', 'Right-click an occupied entry to swap with the selection.');
                          }
                        }}
                      >
                        {occupied && cell.isStart ? (
                          <button
                            type="button"
                            className={`flex min-h-[60px] w-full flex-col justify-between rounded-md px-2 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-metric-blue ${
                              isFaculty ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
                            }`}
                            onClick={() => onCellClick(cell)}
                            onDoubleClick={!isFaculty ? () => setEditingEntryId(cell.entryId) : undefined}
                            aria-label={`${cell.subjectCode} ${cell.facultyName} day ${cell.dayIndex + 1} ${gridColumnLabel(layout, cell.periodIndex)}`}
                          >
                            <div>
                              <div className="flex items-center justify-between gap-1">
                                <span className="min-w-0 truncate text-[11.5px] font-semibold tracking-[-0.01em] text-[#0f172a]">
                                  {cell.subjectCode}
                                </span>
                                {isFilterActive && isMatch && (
                                  <span className="shrink-0 rounded bg-[#3b6fe0] px-1 text-[9px] font-bold text-white">
                                    MATCH
                                  </span>
                                )}
                              </div>
                              <span className="mt-0.5 block truncate text-[10px] text-[#64748b]">
                                {cell.facultyName}
                              </span>
                            </div>
                            {(isLab || isCdc || isElective || cell.kind === 'FREE_CLASS' || (showInteractiveTargets && !isOwnSlot && !isTargetBlocked)) && (
                              <div className="mt-1 flex flex-wrap items-center gap-1">
                                {isLab && (
                                  <span
                                    className="rounded px-1.5 py-0.5 text-[9px] font-semibold"
                                    style={{ backgroundColor: '#e4daff', color: '#5b21b6' }}
                                  >
                                    LAB · 2p
                                  </span>
                                )}
                                {isCdc && (
                                  <span
                                    className="rounded px-1.5 py-0.5 text-[9px] font-semibold"
                                    style={{ backgroundColor: '#fde8bd', color: '#92400e' }}
                                  >
                                    CDC
                                  </span>
                                )}
                                {isElective && (
                                  <span
                                    className="rounded px-1.5 py-0.5 text-[9px] font-semibold"
                                    style={{ backgroundColor: '#c3efe4', color: '#0f766e' }}
                                  >
                                    Elective
                                  </span>
                                )}
                                {cell.kind === 'FREE_CLASS' && (
                                  <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-700">
                                    Free
                                  </span>
                                )}
                                {showInteractiveTargets && !isOwnSlot && !isTargetBlocked && (
                                  <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[9px] font-semibold text-sky-700">
                                    {isDragging ? '⇄ Drop' : '⇄ Swap'}
                                  </span>
                                )}
                              </div>
                            )}
                          </button>
                        ) : occupied && cell.isContinuation ? (
                          <div className={`flex min-h-[60px] flex-col justify-center px-2 py-1.5 text-[10px] text-[#7c3aed]/80 ${isFaculty ? 'cursor-default' : 'cursor-grab'}`}>
                            <span className="truncate font-medium">↳ {cell.subjectCode}</span>
                            <span className="text-[9px] text-[#94a3b8]">cont.</span>
                          </div>
                        ) : isFaculty ? (
                          <div className="h-12 w-full flex items-center justify-center rounded-md text-[10px] text-[#5b616b]/30 font-mono">
                            —
                          </div>
                        ) : (
                          <button
                            type="button"
                            className={`h-12 w-full cursor-pointer rounded-md p-1 text-left text-[10px] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-metric-blue ${
                              isDragging && preview
                                ? 'cursor-not-allowed text-[#5b616b]/60'
                                : isDragging
                                  ? 'text-emerald-700 font-bold'
                                  : 'text-[#5b616b]/55 hover:text-body-gray'
                            }`}
                            onClick={() => {
                              if (editor.selectedEntryId) moveSelectedTo(cell.dayIndex, cell.periodIndex);
                              else openAddSession(cell.dayIndex, cell.periodIndex);
                            }}
                            aria-label={`Empty slot day ${cell.dayIndex + 1} ${gridColumnLabel(layout, cell.periodIndex)}`}
                          >
                            {isDragging && preview ? (
                              <span className="block truncate">Blocked</span>
                            ) : isDragging ? (
                              <span className="flex items-center gap-1">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
                                ↓ Drop here
                              </span>
                            ) : editor.selectedEntryId ? (
                              '+ move here'
                            ) : (
                              '+ add session'
                            )}
                          </button>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-[#e2e8f0] pt-3 text-[11px] text-[#475569]" aria-label="Grid legend">
          <li className="flex items-center gap-1.5"><span className="h-3.5 w-4 rounded-sm" style={{ backgroundColor: '#eef3ff', border: '1px solid #c7d7fe', borderLeft: '3px solid #3b6fe0' }} aria-hidden="true" /> Theory</li>
          <li className="flex items-center gap-1.5"><span className="h-3.5 w-4 rounded-sm" style={{ backgroundColor: '#f1ecff', border: '1px solid #d8ccff', borderLeft: '3px solid #7c3aed' }} aria-hidden="true" /> Lab (2p)</li>
          <li className="flex items-center gap-1.5"><span className="h-3.5 w-4 rounded-sm" style={{ backgroundColor: '#e6f7f3', border: '1px solid #b2e5d9', borderLeft: '3px solid #0d9488' }} aria-hidden="true" /> Elective</li>
          <li className="flex items-center gap-1.5"><span className="h-3.5 w-4 rounded-sm" style={{ backgroundColor: '#fef6e7', border: '1px solid #f6d9a0', borderLeft: '3px solid #d97706' }} aria-hidden="true" /> CDC</li>
          <li className="flex items-center gap-1.5"><span className="h-3.5 w-4 rounded-sm" style={{ backgroundColor: '#fcf3e1', border: '1px solid #ebd2a0' }} aria-hidden="true" /> Break</li>
          <li className="flex items-center gap-1.5"><span className="h-3.5 w-4 rounded-sm" style={{ backgroundColor: '#feecee', border: '1px solid #f5c2c7', borderLeft: '3px solid #dc2626' }} aria-hidden="true" /> Conflict</li>
          <li className="flex items-center gap-1.5"><span className="h-3.5 w-4 rounded-sm" style={{ backgroundColor: '#eef3ff', border: '2px solid #3b6fe0' }} aria-hidden="true" /> Selected</li>
        </ul>
        <p className="mt-2 text-xs text-[#5b616b]">
          Click any session to select, then use <strong>⇄ Swap Slot</strong> or drag-and-drop to move/swap. Double-click a session to edit; click an empty slot to add.
        </p>
      </Card>

      <div className="grid gap-5 lg:grid-cols-3 items-start">
        {allocationSummary && (
          <div className="lg:col-span-2">
            <Card
              title={`Subject Requirements & Allocation — ${activeSection?.name ?? 'Section'}`}
          actions={
            <Badge tone={allocationSummary.percentageSatisfied === 100 ? 'green' : 'amber'}>
              {allocationSummary.percentageSatisfied === 100
                ? '✓ All requirements met (100%)'
                : `${allocationSummary.satisfiedSubjectsCount}/${allocationSummary.totalSubjectsCount} subjects met (${allocationSummary.percentageSatisfied}%)`}
            </Badge>
          }
        >
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-md border border-[#e1e4e8] bg-[#ffffff] p-3">
                <span className="text-xs text-body-gray">Total Periods Allocated</span>
                <p className="mt-1 text-lg font-bold text-ink">
                  {allocationSummary.totalAssignedPeriods} <span className="text-xs font-normal text-body-gray">/ {allocationSummary.totalTargetPeriods} target</span>
                </p>
              </div>
              <div className="rounded-md border border-[#e1e4e8] bg-[#ffffff] p-3">
                <span className="text-xs text-body-gray">Total Sessions Scheduled</span>
                <p className="mt-1 text-lg font-bold text-ink">
                  {allocationSummary.totalAssignedSessions} <span className="text-xs font-normal text-body-gray">/ {allocationSummary.totalTargetSessions} target</span>
                </p>
              </div>
              <div className="rounded-md border border-[#e1e4e8] bg-[#ffffff] p-3">
                <span className="text-xs text-body-gray">Requirements Fulfillment</span>
                <div className="mt-1 flex items-center gap-2">
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#e1e4e8]">
                    <div
                      className={`h-full transition-all duration-300 ${
                        allocationSummary.percentageSatisfied === 100 ? 'bg-emerald-500' : 'bg-amber-500'
                      }`}
                      style={{ width: `${allocationSummary.percentageSatisfied}%` }}
                    />
                  </div>
                  <span className="text-sm font-bold text-ink">{allocationSummary.percentageSatisfied}%</span>
                </div>
              </div>
            </div>

            {allocationSummary.items.length === 0 ? (
              <p className="py-4 text-center text-xs text-body-gray italic">
                No subjects or requirements configured for this section yet.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-md border border-[#e1e4e8]">
                <table className="min-w-full text-left text-xs">
                  <thead className="border-b border-[#e1e4e8] bg-[#eef0f2] text-[#5b616b]">
                    <tr>
                      <th className="px-3 py-2.5 font-semibold">Subject</th>
                      <th className="px-3 py-2.5 font-semibold">Type</th>
                      <th className="px-3 py-2.5 font-semibold">Sessions</th>
                      <th className="px-3 py-2.5 font-semibold">Periods</th>
                      <th className="px-3 py-2.5 font-semibold">Faculty</th>
                      <th className="px-3 py-2.5 font-semibold">Status</th>
                      {!isFaculty && <th className="px-3 py-2.5 text-right font-semibold">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e1e4e8] dark:divide-[#2a2a2d] bg-white dark:bg-[#18181a]">
                    {allocationSummary.items.map((item) => (
                      <tr key={item.subjectId} className="hover:bg-[#f6f7f8] dark:hover:bg-[#232326] transition-colors">
                        <td className="px-3 py-2.5">
                          <span className="font-mono font-bold text-ink">{item.subjectCode}</span>
                          <span className="ml-2 text-body-gray">{item.subjectName}</span>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              item.subjectType === 'LAB'
                                ? 'bg-purple-100 text-purple-800'
                                : 'bg-blue-100 text-blue-800'
                            }`}
                          >
                            {item.subjectType === 'LAB' ? 'Lab (2p)' : 'Theory'}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-medium text-ink">
                          {item.assignedSessions} / {item.targetSessions}
                        </td>
                        <td className="px-3 py-2.5 text-body-gray">
                          {item.assignedPeriods} / {item.targetPeriods}p
                        </td>
                        <td className="px-3 py-2.5 text-body-gray">
                          {item.assignedFacultyNames.length > 0
                            ? item.assignedFacultyNames.join(', ')
                            : <span className="italic text-body-gray/60">Unassigned</span>}
                        </td>
                        <td className="px-3 py-2.5">
                          {item.status === 'MET' ? (
                            <Badge tone="green">Complete</Badge>
                          ) : item.status === 'UNDER' ? (
                            <Badge tone="amber">Missing {item.missingSessions} session{item.missingSessions > 1 ? 's' : ''}</Badge>
                          ) : (
                            <Badge tone="blue">+{item.extraSessions} extra</Badge>
                          )}
                        </td>
                        {!isFaculty && (
                          <td className="px-3 py-2.5 text-right">
                            {item.status === 'UNDER' && (
                              <Button
                                size="sm"
                                variant="secondary"
                                className="inline-flex items-center gap-1 text-[11px] h-7 px-2"
                                onClick={() => handleScheduleMissingSubject(item.subjectId)}
                              >
                                <Plus className="h-3 w-3" /> Schedule
                              </Button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Card>
          </div>
        )}

      <Card title="Validation panel">
        {conflictsForSection.length === 0 ? (
          <div className="flex items-center gap-2.5 rounded-md bg-success-bg p-3">
            <span className="h-2 w-2 rounded-full bg-success" aria-hidden="true" />
            <div className="text-sm">
              <p className="font-medium text-success">Valid timetable</p>
              <p className="text-xs text-[#5b616b]">0 hard conflicts, 0 missing sessions, 0 duplicate sessions.</p>
            </div>
          </div>
        ) : (
          <ul className="space-y-2">
            {conflictsForSection.map((c) => (
              <li key={c.id} className={`rounded-md p-3 text-xs ${c.severity === 'ERROR' ? 'bg-danger-bg text-rose-700' : 'bg-warning-bg text-warning'}`}>
                <div className="flex items-center justify-between">
                  <strong>{c.type}</strong>
                  <Button variant="ghost" size="sm" onClick={() => setFocusConflictId(c.id)}>
                    Inspect
                  </Button>
                </div>
                <p className="mt-1 text-[#5b616b]">
                  {c.dayIndex !== null ? `${department.workingDays[c.dayIndex]} ` : ''}
                  {c.periodIndex !== null ? gridColumnLabel(layout, c.periodIndex) : ''}
                </p>
                {c.resolutionHints.length > 0 && (
                  <ul className="mt-1 list-disc pl-4 text-[#5b616b]">
                    {c.resolutionHints.map((h, i) => <li key={i}>{h}</li>)}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
        {selectedConflict && (
          <div className="mt-3 rounded-md bg-surface-1 p-3 text-xs text-ink">
            <strong>{selectedConflict.type}</strong>
            <p className="mt-1">Entries: {selectedConflict.entryIds.join(', ') || '—'}</p>
            <p>Faculty: {selectedConflict.facultyIds.map((id) => facultyById.get(id)?.name ?? id).join(', ') || '—'}</p>
            <p>Subject: {selectedConflict.subjectIds.map((id) => subjectById.get(id)?.code ?? id).join(', ') || '—'}</p>
          </div>
        )}
      </Card>
      </div>

      {editingEntry && (
        <EditModal
          title={`Edit entry — ${editingEntry.durationPeriods >= 2 ? 'Lab (2 periods)' : 'Theory'}`}
          onClose={() => setEditingEntryId(null)}
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget as HTMLFormElement);
            commitEntryEdit({
              subjectId: String(form.get('subjectId') ?? ''),
              facultyId: String(form.get('facultyId') ?? ''),
              dayIndex: Number(form.get('dayIndex')),
              startPeriod: Number(form.get('startPeriod')),
            });
          }}
        >
          <div className="grid gap-4">
            <Field label="Subject">
              <Select name="subjectId" defaultValue={editingEntry.subjectId} aria-label="Subject">
                {subjects.filter((s) => s.active).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} — {s.name}{s.type === 'LAB' ? ' (lab)' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Faculty">
              <Select name="facultyId" defaultValue={editingEntry.facultyId} aria-label="Faculty">
                {faculty.filter((f) => f.active).map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Day">
                <Select name="dayIndex" defaultValue={String(editingEntry.dayIndex)} aria-label="Day">
                  {department.workingDays.map((d, i) => (
                    <option key={d} value={i}>{d}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Start period">
                <Select name="startPeriod" defaultValue={String(editingEntry.startPeriod)} aria-label="Start period">
                  {layout.columns.map((col, g) =>
                    col.kind === 'teaching' ? (
                      <option key={g} value={g}>P{col.teachingIndex + 1}</option>
                    ) : null,
                  )}
                </Select>
              </Field>
            </div>
            <p className="text-xs text-[#5b616b]">
              Changes that create hard conflicts (double-booked faculty, section collisions, lab overruns) are rejected.
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setEditingEntryId(null)}>
                Cancel
              </Button>
              <Button type="submit" size="sm">Apply changes</Button>
            </div>
          </div>
        </EditModal>
      )}

      {addSlot && (
        <EditModal
          title={`Add session — ${department.workingDays[addSlot.dayIndex]} ${gridColumnLabel(layout, addSlot.periodIndex)}`}
          onClose={() => setAddSlot(null)}
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget as HTMLFormElement);
            const subjectId = String(form.get('subjectId') ?? '');
            const facultyId = String(form.get('facultyId') ?? '');
            if (subjectId && facultyId) commitAddSession(subjectId, facultyId);
          }}
        >
          <div className="grid gap-4">
            <Field label="Subject">
              <Select
                name="subjectId"
                defaultValue={addSlot.preferredSubjectId ?? addableSubjects[0]?.id ?? ''}
                aria-label="Subject for new session"
              >
                {(addSlot.preferredSubjectId && !addableSubjects.some((s) => s.id === addSlot.preferredSubjectId)
                  ? [subjects.find((s) => s.id === addSlot.preferredSubjectId)!, ...addableSubjects].filter(Boolean)
                  : addableSubjects
                ).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} — {s.name}{s.type === 'LAB' ? ' (lab, 2 periods)' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Faculty">
              <Select
                name="facultyId"
                defaultValue={
                  facultyForSubject(addSlot.preferredSubjectId ?? addableSubjects[0]?.id ?? '')[0]?.id ?? ''
                }
                aria-label="Faculty for new session"
              >
                {facultyForSubject(addSlot.preferredSubjectId ?? addableSubjects[0]?.id ?? '').map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </Select>
            </Field>
            {addableSubjects.length === 0 && (
              <p className="text-xs text-warning">
                This section has no subject requirements configured. Add subjects in Configuration first.
              </p>
            )}
            <p className="text-xs text-[#5b616b]">
              Placements that double-book the section or the faculty member are rejected. Labs occupy 2 consecutive periods.
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setAddSlot(null)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={addableSubjects.length === 0}>
                Add session
              </Button>
            </div>
          </div>
        </EditModal>
      )}

      {blockedConflicts && (
        <ConflictModal conflicts={blockedConflicts} onClose={() => setBlockedConflicts(null)} />
      )}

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
        initialSectionId={activeSectionId ?? undefined}
        type="SECTION"
      />

      <PeriodTimingsModal
        isOpen={timingsModalOpen}
        onClose={() => setTimingsModalOpen(false)}
        department={department}
        breaks={breaks}
        onSave={(nextTimings) => {
          state.updateDepartment(department.id, { periodTimings: nextTimings });
          editor.showToast('success', 'Period timings updated.');
        }}
      />

      {detailsModalOpen && (
        <TimetableDetailsModal
          timetable={timetable}
          onClose={() => setDetailsModalOpen(false)}
          onSave={({ name, description }) => {
            state.updateTimetable(timetable.id, { name, description });
            setDetailsModalOpen(false);
            editor.showToast('success', 'Timetable details updated.');
          }}
        />
      )}

      <SubstituteModal
        isOpen={substituteModalOpen}
        onClose={() => setSubstituteModalOpen(false)}
        timetable={timetable}
        department={department}
        subjects={subjects}
        faculty={faculty}
        sections={sections}
        initialEntryId={substituteTargetEntryId}
        collegeName={state.collegeDetails?.name}
        academicYear={state.collegeDetails?.academicYear}
        onAssignSubstitute={(entryId, substituteFacultyId) => {
          runCommand({
            operation: 'CHANGE_FACULTY',
            payload: { entryId, facultyId: substituteFacultyId },
            affectedEntryIds: [entryId],
            timestamp: new Date().toISOString(),
          });
        }}
      />

      {showDeleteConfirm && timetable && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-md bg-white dark:bg-[#18181a] p-6 shadow-2xl border border-[#e1e4e8] dark:border-[#2a2a2d] space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center gap-3 text-red-600 dark:text-red-400">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-red-100 dark:bg-red-950/40 shrink-0">
                <Trash2 className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-[#121417] dark:text-[#ececec]">Delete Timetable</h3>
                <p className="text-xs text-body-gray">This schedule will be permanently deleted</p>
              </div>
            </div>

            <p className="text-sm text-ink leading-relaxed">
              Are you sure you want to delete the active timetable for{' '}
              <strong>{department.name} ({department.code})</strong>? The generated schedule and its revision history will be removed.
            </p>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#e1e4e8] dark:border-[#2a2a2d]">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowDeleteConfirm(false)}
                disabled={deleting}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={handleDeleteTimetable}
                disabled={deleting}
              >
                {deleting ? 'Deleting…' : 'Yes, Delete Timetable'}
              </Button>
            </div>
          </div>
        </div>
      )}

      <Card title={`Version history (${versionHistory.length})`}>
        {versionHistory.length === 0 ? (
          <p className="text-sm text-[#5b616b]">
            No versions recorded yet. Regenerating or editing the timetable creates restore points.
          </p>
        ) : (
          <ul className="space-y-2">
            {[...versionHistory].reverse().map((v) => (
              <li key={`${v.version}-${v.recordedAt}`} className="flex items-center justify-between gap-3 rounded-md bg-surface-1 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-ink">v{v.version}</span>
                    <Badge tone={v.origin === 'GENERATED' ? 'blue' : v.origin === 'RESTORE' ? 'amber' : 'slate'}>
                      {v.origin}
                    </Badge>
                    <span className="truncate text-[#5b616b]">{v.label}</span>
                  </div>
                  <div className="mt-0.5 text-[#5b616b]">
                    {new Date(v.recordedAt).toLocaleString()} · {v.entries.length} sessions
                  </div>
                </div>
                <Button variant="secondary" size="sm" onClick={() => restoreVersion(v.version)}>
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <ScheduleInsightsModal
        isOpen={insightsModalOpen}
        onClose={() => setInsightsModalOpen(false)}
        timetable={timetable}
        department={department}
        subjects={subjects}
        faculty={faculty}
        sections={sections}
        activeSectionId={activeSectionId}
      />

      <KeyboardShortcutsModal
        isOpen={shortcutsModalOpen}
        onClose={() => setShortcutsModalOpen(false)}
      />

      {/* Floating Drag / Swap Status HUD */}
      {(isDragging || swapMode) && draggedEntry && (
        <aside
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 whitespace-nowrap rounded-full px-4 py-2 text-xs shadow-xl border border-white/15 backdrop-blur-md"
          style={{ backgroundColor: 'rgba(15, 23, 42, 0.92)', color: '#f8fafc' }}
        >
          <span className="font-semibold text-white">
            {swapMode ? 'Swapping' : 'Moving'}: <span style={{ color: '#38bdf8' }}>{draggedSubject?.code ?? 'Session'}</span>
          </span>
          <span className="h-3.5 w-px bg-white/20" aria-hidden="true" />
          {isDragging && (
            <span className="flex items-center gap-1.5" style={{ color: '#6ee7b7' }}>
              <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: '#10b981' }} />
              Move
            </span>
          )}
          <span className="flex items-center gap-1.5" style={{ color: '#7dd3fc' }}>
            <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: '#0ea5e9' }} />
            Swap
          </span>
          <span className="hidden sm:inline text-[#94a3b8]">Dimmed = Blocked</span>
          <button
            type="button"
            onClick={() => {
              draggedIdRef.current = null;
              setIsDragging(false);
              setSwapMode(false);
            }}
            className="ml-1 rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-white/90 hover:bg-white/20 cursor-pointer transition-colors"
          >
            Cancel (Esc)
          </button>
        </aside>
      )}
    </div>
  );
}
