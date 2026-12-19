import React, { useRef, useState } from 'react';
import { Upload, Download, FileSpreadsheet, AlertCircle, CheckCircle2, X, Loader2, ChevronDown } from 'lucide-react';
import * as XLSX from 'xlsx';
import { useWorkspaceStore } from '@/state/stores/workspace-store';
import { flushPersistence } from '@/hooks/usePersistence';
import { GenerationService } from '@/application/generation-service';
import { buildConfigurationSnapshot } from '@/domain/configuration/normalize';
import { DEFAULT_GENERATION_SETTINGS, DEFAULT_HARD_CONSTRAINTS, DEFAULT_SOFT_WEIGHTS } from '@/domain/policies';
import { getDepartmentBreaks } from '@/domain/scheduler/grid-layout';
import type { TimetableConfiguration } from '@/domain/models';
import {
  parseAllotmentWorkbookFromBytes,
  validateParsedWorkbook,
  buildImportPlan,
  encodeErrorWorkbook,
  WORKBOOK_TEMPLATE_VERSION,
  applyImportPlan,
} from '@/application/workbook';
import type { ParsedWorkbook, ImportReport, ImportPlan } from '@/application/workbook';

/* ------------------------------------------------------------------ props */

interface AllotmentImportModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/* ------------------------------------------------------------------ template download */

const TEMPLATE_DOWNLOAD = {
  filename: 'orqestra-allotment-template.xlsx',
  url: '/templates/orqestra-allotment-template.xlsx',
};

function downloadTemplate(): void {
  const a = document.createElement('a');
  a.href = TEMPLATE_DOWNLOAD.url;
  a.download = TEMPLATE_DOWNLOAD.filename;
  a.target = '_blank';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/* ------------------------------------------------------------------ component */

export const AllotmentImportModal: React.FC<AllotmentImportModalProps> = ({ isOpen, onClose }) => {
  const state = useWorkspaceStore.getState();

  const [phase, setPhase] = useState<'download' | 'upload' | 'review' | 'committing' | 'generating' | 'done'>('download');
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ParsedWorkbook | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [applyResult, setApplyResult] = useState<import('@/application/workbook').ApplyResult | null>(null);
  const [errorDownloadReady, setErrorDownloadReady] = useState(false);
  const [errorDownloadBytes, setErrorDownloadBytes] = useState<ArrayBuffer | null>(null);
  const [message, setMessage] = useState('');
  const [messageKind, setMessageKind] = useState<'error' | 'info' | 'success'>('info');
  const [expandedSheet, setExpandedSheet] = useState<string | null>(null);
  const [generationSummary, setGenerationSummary] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const show = (msg: string, kind: 'error' | 'info' | 'success' = 'info') => {
    setMessage(msg);
    setMessageKind(kind);
  };

  const close = () => {
    setPhase('download');
    setFileName('');
    setParsed(null);
    setReport(null);
    setPlan(null);
    setApplyResult(null);
    setErrorDownloadReady(false);
    setErrorDownloadBytes(null);
    setMessage('');
    setExpandedSheet(null);
    setGenerationSummary('');
    onClose();
  };

  if (!isOpen) return null;


  /* --------------------------------------------------------- template download */

  const handleDownloadTemplate = () => {
    try {
      downloadTemplate();
    } catch (_err) {
      show('Failed to open the template download. Fall back to the public URL: ' + TEMPLATE_DOWNLOAD.url, 'error');
    }
  };

  /* --------------------------------------------------------- file upload */

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const bytes = evt.target?.result;
        if (bytes == null) throw new Error('Empty file.');
        const parsedWorkbook = parseAllotmentWorkbookFromBytes(bytes as ArrayBuffer);

        // Template version gate
        if (parsedWorkbook.templateVersion !== WORKBOOK_TEMPLATE_VERSION) {
          setPhase('review');
          setParsed(parsedWorkbook);
          // Build a synthetic report just for the version issue
          const issue: import('@/application/workbook').ParsedIssue = {
            row: 0,
            sheet: 'CONFIG',
            message: `Template version mismatch: workbook declares "${parsedWorkbook.templateVersion}", expected "${WORKBOOK_TEMPLATE_VERSION}". Download the current template and try again.`,
          };
          setReport({
            workbookIssues: [issue],
            sheets: [],
            totalErrors: 1,
            totalWarnings: 0,
            isValid: false,
          });
          setPlan(null);
          setErrorDownloadReady(false);
          setErrorDownloadBytes(null);
          show(`Template version mismatch: workbook declares "${parsedWorkbook.templateVersion}", expected "${WORKBOOK_TEMPLATE_VERSION}".`, 'error');
          return;
        }

        setPhase('review');
        setParsed(parsedWorkbook);

        // Build lookups from current workspace
        const branchLookup = new Map<string, string | undefined>();
        for (const d of state.departments) branchLookup.set(d.code.toUpperCase(), d.name);

        const sectionLookup = new Map<string, string | undefined>();
        for (const s of state.sections) {
          const key = `${s.departmentId}|${s.year}|${s.name}`;
          sectionLookup.set(key, s.id);
        }

        const subjectLookup = new Map<string, string | undefined>();
        for (const s of state.subjects) subjectLookup.set(s.code.toUpperCase(), s.id);

        const facultyLookup = new Map<string, string | undefined>();
        for (const f of state.faculty) facultyLookup.set(f.facultyCode.toUpperCase(), f.id);

        const roomLookup = new Map<string, string | undefined>();
        for (const r of state.rooms) roomLookup.set(r.code.toUpperCase(), r.id);

        const subjectWeeklyHoursLookup = new Map<string, number | undefined>();
        for (const s of state.subjects) subjectWeeklyHoursLookup.set(s.code.toUpperCase(), s.sessionsPerWeek);

        const subjectTypeLookup = new Map<string, string | undefined>();
        for (const s of state.subjects) subjectTypeLookup.set(s.code.toUpperCase(), s.type);

        const subjectDurationLookup = new Map<string, number | undefined>();
        for (const s of state.subjects) subjectDurationLookup.set(s.code.toUpperCase(), s.durationPeriods);

        const subjectBranchLookup = new Map<string, string | undefined>();
        for (const s of state.subjects) subjectBranchLookup.set(s.code.toUpperCase(), (s.departmentId as string) ?? undefined);

        const facultyRankLookup = new Map<string, string | undefined>();
        for (const f of state.faculty) facultyRankLookup.set(f.facultyCode.toUpperCase(), f.rank ?? undefined);

        const facultyStaffKindLookup = new Map<string, string | undefined>();
        for (const f of state.faculty) facultyStaffKindLookup.set(f.facultyCode.toUpperCase(), f.staffKind ?? undefined);

        const roomTypeLookup = new Map<string, string | undefined>();
        for (const r of state.rooms) roomTypeLookup.set(r.code.toUpperCase(), r.type);

        const roomCapacityLookup = new Map<string, number | undefined>();
        for (const r of state.rooms) roomCapacityLookup.set(r.code.toUpperCase(), r.capacity);

        const sectionStrengthLookup = new Map<string, number | undefined>();
        for (const s of state.sections) sectionStrengthLookup.set(`${s.departmentId}|${s.year}|${s.name}`, s.studentCount);

        const sectionHomeroomLookup = new Map<string, string | undefined>();
        for (const s of state.sections) if (s.roomNo) sectionHomeroomLookup.set(`${s.departmentId}|${s.year}|${s.name}`, s.roomNo.toUpperCase());

        const sectionAdvisorLookup = new Map<string, string | undefined>();
        for (const s of state.sections) if (s.classAdvisor) sectionAdvisorLookup.set(`${s.departmentId}|${s.year}|${s.name}`, s.classAdvisor.toUpperCase());

        const workingDayLookup = new Map<string, number | undefined>();
        const departments = state.departments;
        for (let i = 0; i < (departments[0]?.workingDays.length ?? 0); i++) {
          const d = state.departments[0]?.workingDays[i];
          if (d) workingDayLookup.set(d, i);
        }
        // If no department yet, populate from config
        if (workingDayLookup.size === 0) {
          for (let i = 0; i < (parsedWorkbook.config.workingDays?.length ?? 0); i++) {
            workingDayLookup.set(parsedWorkbook.config.workingDays[i], i);
          }
        }

        const reportValue = validateParsedWorkbook(parsedWorkbook, {
          branchLookup,
          sectionLookup,
          subjectLookup,
          facultyLookup,
          roomLookup,
          subjectWeeklyHoursLookup,
          subjectTypeLookup,
          subjectDurationLookup,
          subjectBranchLookup,
          facultyRankLookup,
          facultyStaffKindLookup,
          roomTypeLookup,
          roomCapacityLookup,
          sectionStrengthLookup,
          sectionHomeroomLookup,
          sectionAdvisorLookup,
          workingDayLookup,
        }, true);

        setReport(reportValue);

        if (reportValue.isValid) {
          const planValue = buildImportPlan(parsedWorkbook, {
            departments: state.departments.map((d) => ({ code: d.code, id: d.id, name: d.name })),
            sections: state.sections.map((s) => ({
              id: s.id,
              departmentId: s.departmentId,
              name: s.name,
              year: s.year,
              semester: s.semester,
              roomNo: s.roomNo,
              classAdvisor: s.classAdvisor,
              studentCount: s.studentCount,
              active: s.active,
              roomId: s.roomId,
              roomBindingMode: s.roomBindingMode,
              classAdvisorFacultyId: s.classAdvisorFacultyId,
              labBatches: s.labBatches ?? [],
              isFinalYear: s.isFinalYear ?? false,
            })),
            subjects: state.subjects.map((s) => ({
              code: s.code,
              id: s.id,
              name: s.name,
              type: s.type,
              courseCode: s.courseCode,
              sessionsPerWeek: s.sessionsPerWeek,
              durationPeriods: s.durationPeriods,
              active: s.active,
              batchMode: s.batchMode,
              labBatchesPerSection: s.labBatchesPerSection,
              labInstructorIds: s.labInstructorIds,
              isElective: s.isElective,
              electiveGroupId: s.electiveGroupId,
              preferredRoomIds: s.preferredRoomIds,
            })),
            faculty: state.faculty.map((f) => ({
              facultyCode: f.facultyCode,
              id: f.id,
              name: f.name,
              rank: f.rank,
              staffKind: f.staffKind,
              active: f.active,
              minPeriodsPerWeek: f.minPeriodsPerWeek,
              maxPeriodsPerWeek: f.maxPeriodsPerWeek,
              maxPeriodsPerDay: f.maxPeriodsPerDay,
              isHod: f.isHod,
              isPrincipal: f.isPrincipal,
              availabilityMode: f.availabilityMode,
              blockFirstPeriod: f.blockFirstPeriod,
            })),
            rooms: state.rooms.map((r) => ({ code: r.code, id: r.id, name: r.name, type: r.type, capacity: r.capacity, active: r.active })),
            breaks: state.breaks.map((b) => ({ name: b.name, dayIndex: b.dayIndex, id: b.id, durationPeriods: b.durationPeriods, startTime: b.startTime, endTime: b.endTime })),
            allotments: state.teachingAllotments.map((a) => ({ id: a.id, sectionId: a.sectionId, subjectId: a.subjectId, facultyId: a.facultyId, weeklyHours: a.weeklyHours, isPrimary: a.isPrimary, locked: a.locked })),
            fixedSessions: state.fixedSessions.map((f) => ({ id: f.id, sectionId: f.sectionId, subjectId: f.subjectId, facultyId: f.facultyId, roomId: f.roomId, dayIndex: f.dayIndex, startPeriod: f.startPeriod, durationPeriods: f.durationPeriods, note: f.note })),
            electiveGroups: state.electiveGroups.map((g) => ({
              id: g.id,
              name: g.name,
              year: g.year,
              semester: g.semester,
              slotPositions: g.slotPositions,
              options: g.options ?? [],
            })),
                      });
          setPlan(planValue);
          setMessageKind('info');
        } else {
          // Build error workbook for download even when invalid
          const bytes = encodeErrorWorkbook(parsedWorkbook, reportValue, { title: 'Allotment Import — Validation Report' });
          setErrorDownloadReady(true);
          setErrorDownloadBytes(bytes);
          setMessageKind('error');
          show(`Validation found ${reportValue.totalErrors} error(s) and ${reportValue.totalWarnings} warning(s). You can still download the error workbook.`, 'error');
        }
      } catch (err) {
        show(`Failed to parse workbook: ${err instanceof Error ? err.message : String(err)}`, 'error');
        setPhase('upload');
      }
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  /* --------------------------------------------------------- error workbook download */

  const handleErrorWorkbookDownload = () => {
    if (!errorDownloadBytes) return;
    const wb = XLSX.read(errorDownloadBytes, { type: 'array' });
    XLSX.writeFile(wb, 'allotment-import-validation-report.xlsx');
  };

  /* --------------------------------------------------------- commit */

  const handleCommit = async () => {
    if (plan == null) return;
    setPhase('committing');
    try {
      const result = applyImportPlan(plan);
      setApplyResult(result);
      let persistence = await flushPersistence();
      if (!persistence.ok) {
        // Retry once in case of a transient Neon/Postgres connection drop.
        await new Promise((resolve) => setTimeout(resolve, 600));
        persistence = await flushPersistence();
      }
      if (!persistence.ok) throw new Error(persistence.error || 'Imported workspace could not be saved.');

      const imported = useWorkspaceStore.getState();
      const departments = imported.departments.filter((dept) =>
        imported.sections.some((section) => section.departmentId === dept.id && section.active),
      );
      setPhase('generating');
      let generated = 0;
      const failures: string[] = [];
      const service = new GenerationService();
      for (const dept of departments) {
        setGenerationSummary(`Generating ${dept.code} (${generated + failures.length + 1} of ${departments.length})…`);
        const sections = imported.sections.filter((section) => section.departmentId === dept.id && section.active);
        const subjects = imported.subjects.filter((subject) => subject.departmentId === dept.id);
        const faculty = imported.faculty.filter((member) => member.departmentId === dept.id);
        const rooms = imported.rooms.filter((room) => !room.departmentId || room.departmentId === dept.id);
        const breaks = getDepartmentBreaks(imported.breaks, dept.id);
        const overrides = imported.generationSettingsOverrides[dept.id] ?? {};
        const config: TimetableConfiguration = {
          workingDays: dept.workingDays,
          periodsPerDay: dept.periodsPerDay,
          periodDefinitions: Array.from({ length: dept.periodsPerDay }, (_, i) => ({ index: i, label: `Period ${i + 1}` })),
          sections, subjects, faculty, rooms, breaks,
          teachingAllotments: imported.teachingAllotments.filter((allotment) => sections.some((section) => section.id === allotment.sectionId)),
          fixedSessions: imported.fixedSessions.filter((session) => sections.some((section) => section.id === session.sectionId)),
          electiveGroups: imported.electiveGroups.filter((group) => group.departmentId === dept.id),
          hardConstraints: DEFAULT_HARD_CONSTRAINTS,
          softWeights: DEFAULT_SOFT_WEIGHTS,
          generationSettings: {
            ...DEFAULT_GENERATION_SETTINGS,
            ...overrides,
            seed: null,
            maxSearchDurationMs: overrides.maxSearchDurationMs ?? DEFAULT_GENERATION_SETTINGS.maxSearchDurationMs,
            maxExploredNodes: overrides.maxExploredNodes ?? DEFAULT_GENERATION_SETTINGS.maxExploredNodes,
          },
        };
        try {
          const outcome = await service.generate({ department: dept, sections, subjects, faculty, breaks, config, seed: null });
          if (outcome.status !== 'COMPLETED' || !outcome.timetable) {
            failures.push(`${dept.code}: ${outcome.diagnostics?.[0]?.message ?? outcome.status}`);
            continue;
          }
          imported.upsertTimetable({
            ...outcome.timetable,
            name: `Timetable — ${dept.code}`,
            configurationSnapshot: buildConfigurationSnapshot(config),
          });
          generated++;
        } catch (error) {
          failures.push(`${dept.code}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const saveResult = generated > 0 ? await flushPersistence() : { ok: true as const };
      setGenerationSummary(`Generated ${generated} of ${departments.length} department timetables${failures.length ? `. Needs attention: ${failures.join('; ')}` : ''}${!saveResult.ok ? `. Database save failed: ${saveResult.error}` : ''}`);
      setPhase('done');
      show(`Workbook imported. ${generated} timetable(s) generated${failures.length ? `; ${failures.length} department(s) need attention` : ''}${!saveResult.ok ? '; database save failed' : ''}.`, failures.length || !saveResult.ok ? 'info' : 'success');
    } catch (err) {
      show(`Import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      setPhase('review');
    }
  };

  /* =============================================================== render */

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="relative w-full max-w-3xl bg-white rounded-md shadow-2xl border border-black/10 overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#e1e4e8]">
          <div className="flex items-center gap-2.5">
            <span className="p-2 rounded-lg bg-[#F0F2EB] text-[#121417]">
              <FileSpreadsheet className="w-5 h-5 text-[#3b6fe0]" />
            </span>
            <div>
              <h3 className="text-base font-bold text-[#121417]">Import Allotment Workbook</h3>
              <p className="text-xs text-[#5b616b]">
                Upload the fill-ready template, validated against the current workspace.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={close}
            className="p-1.5 rounded-lg text-[#5b616b] hover:text-[#121417] hover:bg-black/5"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-5 overflow-y-auto">
          {/* Step 1: Download Template */}
          {phase === 'download' && (
            <div>
              <div className="flex items-center justify-between p-3.5 bg-[#ffffff] border border-[#e1e4e8] rounded-md">
                <div>
                  <h4 className="text-xs font-bold text-[#121417]">Step 1: Download Standard Template</h4>
                  <p className="text-xs text-[#5b616b]">
                    Get the pre-formatted Excel workbook (11 sheets, dropdowns included). Fill it and re-upload.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="px-3.5 py-1.5 text-xs font-semibold text-[#121417] bg-white border border-[#e1e4e8] hover:bg-black/5 rounded-lg transition-colors flex items-center gap-1.5 shadow-xs"
                >
                  <Download className="w-3.5 h-3.5 text-[#3b6fe0]" />
                  <span>Download Template</span>
                </button>
              </div>
              <div className="mt-3 flex items-start gap-2 p-3 bg-[#F7F8FA] border border-[#e1e4e8] rounded-md text-xs text-[#5b616b]">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[#3b6fe0]" />
                <span>
                  Template version <strong>{WORKBOOK_TEMPLATE_VERSION}</strong>. If you downloaded an older version, re-download the current one before importing.
                </span>
              </div>
              <div className="mt-4 flex justify-end">
                <button
                  type="button"
                  onClick={() => setPhase('upload')}
                  className="px-4 py-2 text-sm font-semibold text-white bg-[#3b6fe0] hover:bg-[#2f5bb7] rounded-lg transition-colors shadow-xs"
                >
                  Continue to Upload
                  <Upload className="w-4 h-4 inline ml-1.5 -mt-0.5" />
                </button>
              </div>
            </div>
          )}

          {/* Step 2: Upload */}
          {(phase === 'upload' || phase === 'review') && (
            <div>
              <div className="flex items-center justify-between p-3.5 bg-[#ffffff] border border-[#e1e4e8] rounded-md">
                <div>
                  <h4 className="text-xs font-bold text-[#121417]">Step 2: Upload Completed Workbook</h4>
                  <p className="text-xs text-[#5b616b]">
                    {fileName ? `Selected: ${fileName}` : 'Click to select the filled workbook.'}
                  </p>
                </div>
                {fileName && (
                  <button
                    type="button"
                    onClick={() => {
                      setFileName('');
                      setParsed(null);
                      setReport(null);
                      setPlan(null);
                      setErrorDownloadReady(false);
                      setErrorDownloadBytes(null);
                      setMessage('');
                      setPhase('upload');
                    }}
                    className="px-3 py-1.5 text-xs font-semibold text-[#121417] bg-white border border-[#e1e4e8] hover:bg-black/5 rounded-lg transition-colors"
                  >
                    Choose Again
                  </button>
                )}
              </div>
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-[#e1e4e8] hover:border-[#3b6fe0] bg-[#ffffff] hover:bg-blue-50/20 rounded-md p-6 text-center cursor-pointer transition-all"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx"
                  onChange={handleFileUpload}
                  className="hidden"
                />
                <Upload className="w-8 h-8 mx-auto text-[#5b616b] mb-2" />
                <p className="text-xs font-semibold text-[#121417]">
                  {fileName ? fileName : 'Click to select the allotment workbook'}
                </p>
                <p className="text-[11px] text-[#5b616b] mt-0.5">.xlsx only</p>
              </div>
              {phase === 'upload' && (
                <div className="mt-4 flex justify-between">
                  <button
                    type="button"
                    onClick={() => setPhase('download')}
                    className="px-4 py-2 text-sm font-semibold text-[#121417] bg-white border border-[#e1e4e8] hover:bg-black/5 rounded-lg transition-colors"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled
                    className="px-4 py-2 text-sm font-semibold text-white bg-[#3b6fe0] rounded-lg transition-colors shadow-xs cursor-not-allowed opacity-50"
                  >
                    Upload & Validate
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Step 3: Review */}
          {phase === 'review' && parsed && report && (
            <div className="space-y-4">
              {/* Summary */}
              <div className="flex items-center gap-3 p-3.5 bg-[#F7F8FA] border border-[#e1e4e8] rounded-md">
                <div className="flex-1">
                  <div className="text-xs font-bold text-[#121417]">
                    {fileName} — {parsed.templateVersion}
                  </div>
                  <div className="text-[11px] text-[#5b616b] mt-0.5">
                    {parsed.branches.length} branch(es) · {parsed.sections.length} section(s) · {parsed.faculty.length} faculty ·
                    {parsed.subjects.length} subject(s) · {parsed.rooms.length} room(s) · {parsed.allotment.length} allotment(s) ·
                    {parsed.fixedClasses.length} CDC(s) · {parsed.electives.length} elective option(s) · {parsed.breaks.length} break(s)
                  </div>
                </div>
                {report.isValid ? (
                  <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-semibold border border-emerald-200">
                    <CheckCircle2 className="w-4 h-4" />
                    No errors
                  </span>
                ) : (
                  <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-red-50 text-red-700 text-xs font-semibold border border-red-200">
                    <AlertCircle className="w-4 h-4" />
                    {report.totalErrors} error(s), {report.totalWarnings} warning(s)
                  </span>
                )}
              </div>

              {/* Workbook-level issues */}
              {report.workbookIssues.length > 0 && (
                <div className="p-3.5 bg-red-50 border border-red-200 rounded-md">
                  <div className="text-xs font-bold text-red-700 mb-2">Workbook-Level Issues</div>
                  <ul className="text-[11px] text-red-700 list-disc list-inside space-y-1">
                    {report.workbookIssues.map((issue, i) => (
                      <li key={i}>{issue.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Sheet-by-sheet */}
              {report.sheets.map((sheet) => {
                const isExpanded = expandedSheet === sheet.sheet;
                const rowCount = sheet.rows.length;
                return (
                  <div key={sheet.sheet} className="border border-[#e1e4e8] rounded-md overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setExpandedSheet(isExpanded ? null : sheet.sheet)}
                      className="w-full text-left px-4 py-2.5 bg-[#F0F2EB] hover:bg-[#e8ebf0] transition-colors flex items-center justify-between"
                    >
                      <span className="text-xs font-semibold text-[#121417]">
                        {sheet.sheet}
                        <span className="ml-2 text-[#5b616b] font-normal">
                          {rowCount} row(s) · {sheet.errorCount} error(s) · {sheet.warningCount} warning(s)
                        </span>
                      </span>
                      <ChevronDown className={`w-4 h-4 text-[#5b616b] transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                    </button>
                    {isExpanded && rowCount > 0 && (
                      <div className="border-t border-[#e1e4e8] divide-y divide-[#e1e4e8] max-h-64 overflow-y-auto">
                        {sheet.rows.map((rr, i) => (
                          <div key={i} className="px-4 py-1.5 text-[11px] bg-white">
                            <span className="font-medium text-[#121417]">Row {rr.row} </span>
                            {rr.code && <span className="text-[#5b616b]">({rr.code})</span>}
                            {rr.errors.length > 0 && (
                              <span className="block mt-0.5 text-red-700">
                                <span className="font-semibold">Errors: </span>
                                {rr.errors.map((e, j) => <span key={j}>{j > 0 ? ' · ' : ''}{e}</span>)}
                              </span>
                            )}
                            {rr.warnings.length > 0 && (
                              <span className="block mt-0.5 text-amber-700">
                                <span className="font-semibold">Warnings: </span>
                                {rr.warnings.map((w, j) => <span key={j}>{j > 0 ? ' · ' : ''}{w}</span>)}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    {rowCount === 0 && (
                      <div className="px-4 py-2 text-[11px] text-[#5b616b] bg-white border-t border-[#e1e4e8]">
                        No rows on this sheet.
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Error workbook download + action */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                {errorDownloadReady && (
                  <button
                    type="button"
                    onClick={handleErrorWorkbookDownload}
                    className="px-3.5 py-1.5 text-xs font-semibold text-[#121417] bg-white border border-[#e1e4e8] hover:bg-black/5 rounded-lg transition-colors flex items-center gap-1.5 shadow-xs"
                  >
                    <Download className="w-3.5 h-3.5 text-[#3b6fe0]" />
                    Download Error Workbook
                  </button>
                )}
                {report.isValid && plan && (
                  <button
                    type="button"
                    onClick={handleCommit}
                    className="ml-auto px-4 py-1.5 text-sm font-semibold text-white bg-[#3b6fe0] hover:bg-[#2f5bb7] rounded-lg transition-colors shadow-xs flex items-center gap-1.5"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    Commit Import
                  </button>
                )}
                {!report.isValid && (
                  <button
                    type="button"
                    onClick={() => setPhase('download')}
                    className="ml-auto px-4 py-1.5 text-sm font-semibold text-[#121417] bg-white border border-[#e1e4e8] hover:bg-black/5 rounded-lg transition-colors"
                  >
                    Start Over
                  </button>
                )}
              </div>

              {message && (
                <div className={`p-3 rounded-md text-xs ${messageKind === 'error' ? 'bg-red-50 text-red-700 border border-red-200' : messageKind === 'success' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-[#F0F2EB] text-[#121417] border border-[#e1e4e8]'}`}>
                  {message}
                </div>
              )}
            </div>
          )}

          {/* Step 4: Committing */}
          {phase === 'committing' && (
            <div className="p-8 text-center">
              <Loader2 className="w-8 h-8 mx-auto mb-3 animate-spin text-[#3b6fe0]" />
              <p className="text-sm font-semibold text-[#121417]">Applying import…</p>
              <p className="text-xs text-[#5b616b] mt-1">Merging by code. This should be quick.</p>
            </div>
          )}

          {phase === 'generating' && (
            <div className="p-8 text-center">
              <Loader2 className="w-8 h-8 mx-auto mb-3 animate-spin text-[#3b6fe0]" />
              <p className="text-sm font-semibold text-[#121417]">Generating imported timetables…</p>
              <p className="text-xs text-[#5b616b] mt-1">{generationSummary || 'The scheduler is working in the background. You can keep this window open.'}</p>
            </div>
          )}

          {/* Step 5: Done */}
          {phase === 'done' && applyResult && (
            <div className="space-y-4">
              <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-md">
                <div className="text-xs font-bold text-emerald-700 mb-1">Import committed</div>
                <div className="text-[11px] text-emerald-800 space-y-0.5">
                  <div>Departments: {applyResult.departmentsCreated} created, {applyResult.departmentsUpdated} updated</div>
                  <div>Sections: {applyResult.sectionsCreated} created, {applyResult.sectionsUpdated} updated</div>
                  <div>Subjects: {applyResult.subjectsCreated} created, {applyResult.subjectsUpdated} updated</div>
                  <div>Faculty: {applyResult.facultyCreated} created, {applyResult.facultyUpdated} updated</div>
                  <div>Rooms: {applyResult.roomsCreated} created, {applyResult.roomsUpdated} updated</div>
                  <div>Breaks: {applyResult.breaksCreated} created, {applyResult.breaksUpdated} updated</div>
                  <div>Allotments: {applyResult.allotmentsCreated} created, {applyResult.allotmentsUpdated} updated</div>
                  <div>CDC fixed sessions: {applyResult.fixedSessionsCreated} created, {applyResult.fixedSessionsUpdated} updated</div>
                  <div>Elective groups: {applyResult.electiveGroupsCreated} created, {applyResult.electiveGroupsUpdated} updated</div>
                  <div>Elective options: {applyResult.electiveOptionsCreated} created, {applyResult.electiveOptionsUpdated} updated</div>
                  {applyResult.timetablesStaled.length > 0 && (
                    <div className="mt-1 pt-1 border-t border-emerald-200">Timetables marked stale: {applyResult.timetablesStaled.length}</div>
                  )}
                  {generationSummary && <div className="mt-1 pt-1 border-t border-emerald-200">{generationSummary}</div>}
                </div>
              </div>
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setPhase('download')}
                  className="px-4 py-1.5 text-sm font-semibold text-[#121417] bg-white border border-[#e1e4e8] hover:bg-black/5 rounded-lg transition-colors"
                >
                  Import Another
                </button>
                <button
                  type="button"
                  onClick={close}
                  className="px-4 py-1.5 text-sm font-semibold text-white bg-[#3b6fe0] hover:bg-[#2f5bb7] rounded-lg transition-colors shadow-xs"
                >
                  Close
                </button>
              </div>
              {message && (
                <div className="p-3 rounded-md text-xs bg-emerald-50 text-emerald-700 border border-emerald-200">
                  {message}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
