/** Core domain entities (source of truth for structure; see schemas for runtime validation). */

import type {
  AllotmentId,
  DepartmentId,
  ElectiveGroupId,
  ElectiveOptionId,
  FacultyId,
  FixedSessionId,
  RequirementId,
  SectionId,
  SubjectId,
  TimetableEntryId,
  RoomId,
  BreakId,
  RunId,
} from './ids';
import type {
  AvailabilityMode,
  BatchMode,
  ConflictSeverity,
  ConflictType,
  DepartmentStatus,
  EntrySource,
  FacultyRank,
  GenerationScope,
  InstitutionalRole,
  PriorityTier,
  RoomBindingMode,
  SessionKind,
  StaffKind,
  SubjectType,
  TimetableStatus,
  WorkingDay,
} from '../enums';

/* ---------- Department / Section / Subject / Faculty ---------- */

/**
 * Workspace-level institution profile. Purely descriptive metadata — it does
 * not participate in scheduling, validation, or the configuration fingerprint.
 * All fields optional so an empty workspace stays unannotated.
 */
export interface CollegeDetails {
  name: string;
  code: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  website: string;
  contactEmail: string;
  contactPhone: string;
  academicYear: string;
  logoDataUrl: string;
}

export const EMPTY_COLLEGE_DETAILS: CollegeDetails = {
  name: '',
  code: '',
  address: '',
  city: '',
  state: '',
  pincode: '',
  website: '',
  contactEmail: '',
  contactPhone: '',
  academicYear: '',
  logoDataUrl: '',
};

/** Wall-clock time range of one teaching period, free text (e.g. "9:10 AM"). */
export interface PeriodTiming {
  start: string;
  end: string;
}

export interface Department {
  id: DepartmentId;
  code: string;
  name: string;
  workingDays: WorkingDay[];
  /** TEACHING periods per day. Breaks (e.g. lunch) add extra grid columns and are never counted here. */
  periodsPerDay: number;
  /** Optional wall-clock times per teaching period (index-aligned, may be partial). */
  periodTimings?: PeriodTiming[];
  /** Official timetable header: "With effect from" date (free text). */
  effectiveFrom?: string;
  /** Mentor block printed on official exports (free text). */
  mentors?: string;
  status: DepartmentStatus;
  createdAt: string;
  updatedAt: string;
}

/** One lab batch of a section (e.g. "A1" with 30 students). */
export interface LabBatch {
  id: string;
  name: string;
  studentCount: number;
}

export interface Section {
  id: SectionId;
  departmentId: DepartmentId;
  name: string;
  year: number;
  semester: number;
  studentCount: number;
  subjectRequirements: SubjectRequirement[];
  /** Homeroom shown on official exports (e.g. "1020"). */
  roomNo?: string;
  /** Class advisor name shown on official exports. */
  classAdvisor?: string;
  active: boolean;
  /** Linked homeroom (canonical when set; `roomNo` stays as the display label). */
  roomId?: RoomId | null;
  /** How the section is bound to a room; defaults to FIXED_HOMEROOM when `roomId` is set. */
  roomBindingMode?: RoomBindingMode;
  /** Linked class advisor (canonical when set; `classAdvisor` stays as the display label). */
  classAdvisorFacultyId?: FacultyId | null;
  /** Lab batch split; empty means the whole section attends labs together. */
  labBatches?: LabBatch[];
  /** Final-year sections may receive free classes in rooms vacated by labs (§C11). */
  isFinalYear?: boolean;
}

export interface SubjectRequirement {
  id: RequirementId;
  subjectId: SubjectId;
  sessionsPerWeek: number;
}

export interface Subject {
  id: SubjectId;
  departmentId: DepartmentId;
  code: string;
  name: string;
  type: SubjectType;
  /** Official course code shown on exports (e.g. "A8519"). */
  courseCode?: string;
  sessionsPerWeek: number;
  durationPeriods: number;
  eligibleFacultyIds: FacultyId[];
  eligibleSectionIds: SectionId[];
  active: boolean;
  /** LAB only: whether a section's batches run simultaneously or one after another. */
  batchMode?: BatchMode;
  /** LAB only: how many batches the section splits into (defaults to its batch count). */
  labBatchesPerSection?: number;
  /** LAB only: pool of lab instructors who can staff a batch alongside the teacher. */
  labInstructorIds?: FacultyId[];
  isElective?: boolean;
  electiveGroupId?: ElectiveGroupId | null;
  /** Soft preference: rooms this subject should be placed in when possible. */
  preferredRoomIds?: RoomId[];
}

export interface FacultyAvailability {
  dayIndex: number;
  /** Grid-coordinate start slot (includes break columns; lunch is never teachable anyway). */
  startPeriod: number;
  durationPeriods: number;
}

export interface Faculty {
  id: FacultyId;
  departmentId: DepartmentId;
  facultyCode: string;
  name: string;
  subjectIds: SubjectId[];
  sectionIds: SectionId[];
  /** Optional blocked-out periods. Empty = available everywhere. */
  availability: FacultyAvailability[];
  preferredSlots: FacultyAvailability[];
  maxPeriodsPerDay: number | null;
  maxPeriodsPerWeek: number | null;
  active: boolean;
  /** Academic rank; null means unset (no load band enforced). */
  rank?: FacultyRank | null;
  /** Teaching, lab-running, or both; defaults to TEACHING. */
  staffKind?: StaffKind;
  /** Institution-wide teaching eligibility; `departmentId` stays the home branch. */
  departmentIds?: DepartmentId[];
  isHod?: boolean;
  isPrincipal?: boolean;
  /** Phase 3: rank-band load limits per faculty rank. */
  minPeriodsPerWeek?: number | null;
  /** Availability mode for this faculty member. */
  availabilityMode?: AvailabilityMode;
  /** The first teaching period may never be used for this faculty member. */
  blockFirstPeriod?: boolean;
}

/**
 * Derived first-period ban (H21, §7.7): HODs, principals and class advisors
 * never teach in the first teaching period of a day. The stored
 * `blockFirstPeriod` flag is an explicit override; the derived rule always
 * applies so manual entries that miss the flag are still caught.
 */
export function deriveBlockFirstPeriod(
  faculty: Pick<Faculty, 'blockFirstPeriod' | 'isHod' | 'isPrincipal'>,
): boolean {
  if (faculty.blockFirstPeriod) return true;
  if (faculty.isHod || faculty.isPrincipal) return true;
  return false;
}

/** Faculty ids who advise at least one section (for the derived H21 ban). */
export function advisorFacultyIdSet(sections: Pick<Section, 'classAdvisorFacultyId'>[]): Set<string> {
  const ids = new Set<string>();
  for (const s of sections) {
    if (s.classAdvisorFacultyId) ids.add(s.classAdvisorFacultyId);
  }
  return ids;
}

/** Whether this faculty member is subject to the first-period ban (H21). */
export function isFirstPeriodBanned(
  faculty: Pick<Faculty, 'id' | 'blockFirstPeriod' | 'isHod' | 'isPrincipal'>,
  advisorIds?: ReadonlySet<string>,
): boolean {
  if (deriveBlockFirstPeriod(faculty)) return true;
  return advisorIds ? advisorIds.has(faculty.id) : false;
}

/** Phase 3: rank-band load limits per faculty rank (H19-H20). */
export interface RankBand {
  rank?: FacultyRank | null;
  /** Minimum weekly periods for faculty in this rank band. */
  minPeriodsPerWeek?: number | null;
  /** Maximum weekly periods for faculty in this rank band. */
  maxPeriodsPerWeek?: number | null;
}


/* ---------- Fixed inputs (allotment / CDC / electives) ---------- */

/** Manual allotment binding a faculty member to hours of one section's subject. */
export interface TeachingAllotment {
  id: AllotmentId;
  sectionId: SectionId;
  subjectId: SubjectId;
  facultyId: FacultyId;
  /** Periods per week for this (section, subject) pair. */
  weeklyHours: number;
  /** The primary allotment is binding; alternates are only used when it is infeasible. */
  isPrimary: boolean;
  /** Imported rows default to locked (hard-fixed). */
  locked: boolean;
}

/** A fixed CDC class: placed before generation and immovable afterwards. */
export interface FixedSession {
  id: FixedSessionId;
  kind: 'CDC';
  sectionId: SectionId;
  subjectId: SubjectId;
  facultyId: FacultyId;
  roomId: RoomId | null;
  dayIndex: number;
  /** 0-based teaching index of the first period (period 1 = 0). Workbook imports store this canonical form; legacy 1-based values are still tolerated by the solver/validator heuristics. */
  startPeriod: number;
  durationPeriods: number;
  batchIds?: string[];
  note?: string;
}

export interface ElectiveOption {
  id: ElectiveOptionId;
  subjectId: SubjectId;
  facultyId: FacultyId;
  roomId: RoomId | null;
  capacity: number;
}

/** A parallel elective: every option meets at the same slots for all member sections. */
export interface ElectiveGroup {
  id: ElectiveGroupId;
  name: string;
  departmentId: DepartmentId;
  year: number;
  semester: number;
  sectionsEligible: SectionId[];
  /** 0-based teaching positions where options meet (e.g. [0, 2, 4] = periods 1, 3, 5). */
  slotPositions: number[];
  options: ElectiveOption[];
}

export interface Room {
  id: RoomId;
  departmentId: DepartmentId;
  code: string;
  name: string;
  capacity: number;
  type: SubjectType | 'GENERAL';
  active: boolean;
}

export interface Break {
  id: BreakId;
  departmentId?: DepartmentId | null;
  name: string;
  dayIndex: number | null; // null means everyday
  /**
   * Position in TEACHING coordinates: "after this many teaching periods"
   * (0 = first column, teachingPerDay = end of day). All-day breaks insert
   * extra grid columns at this position; day-specific breaks instead block
   * that teaching range on their day so the grid stays rectangular.
   */
  startPeriod: number;
  durationPeriods: number;
  /** Optional wall-clock display times (free text, e.g. "12:50 PM"). */
  startTime?: string;
  endTime?: string;
}

/* ---------- Configuration ---------- */

export interface PeriodDefinition {
  index: number;
  label: string;
}

export interface HardConstraintPolicy {
  /** All hard constraints are mandatory in V1; flags exist for future relaxation. */
  enforceSectionCollision: boolean;
  enforceFacultyCollision: boolean;
  enforceLabAtomicity: boolean;
  enforceRequirementCounts: boolean;
  enforceRoomCollision: boolean;
  enforceBreaks: boolean;
  /** H18: enforce at least one free period between consecutive classes per faculty per day. */
  enforceCadence?: boolean;
  /** H21: enforce no first-period classes for advisors/HODs/principals. */
  enforceFirstPeriodBans?: boolean;
  /** H19-H20: enforce rank-based load bands. */
  enforceRankBands?: boolean;
  /** H22: enforce per-faculty daily load limits. */
  enforceDailyLoadLimit?: boolean;
  /** H02: allotment rows bind (section, subject) sessions to the allotted faculty/hours. */
  enforceAllotment?: boolean;
  /** H23: allocate final-year FREE_CLASS (self-study) entries into vacant rooms after the hard solve. */
  allocateFinalYearFreeClasses?: boolean;
}

export interface SoftConstraintWeights {
  subjectDistribution: number;
  sectionBalance: number;
  facultyBalance: number;
  gapReduction: number;
  labDistribution: number;
  preferenceSatisfaction: number;
}

export interface GenerationSettings {
  seed: number | null;
  maxSearchDurationMs: number;
  maxExploredNodes: number;
  maxBacktrackDepth: number | null;
  /** Soft cap: avoid >N sessions of the same subject for a section on one day. */
  maxSessionsPerSubjectPerDay: number | null;
  /** Soft cap: avoid >N laboratory blocks for a section on one day. */
  maxLabSessionsPerSectionPerDay: number | null;
  maxConsecutiveTheory: number | null;
  maxGapsPerDay: number | null;
  softWeights: SoftConstraintWeights;
}

export interface TimetableConfiguration {
  workingDays: WorkingDay[];
  periodsPerDay: number;
  periodDefinitions: PeriodDefinition[];
  sections: Section[];
  subjects: Subject[];
  faculty: Faculty[];
  rooms: Room[];
  breaks: Break[];
  hardConstraints: HardConstraintPolicy;
  softWeights: SoftConstraintWeights;
  generationSettings: GenerationSettings;
  /** Manual faculty-hour binding imported from the allotment workbook. */
  teachingAllotments?: TeachingAllotment[];
  /** Pre-placed CDC classes. */
  fixedSessions?: FixedSession[];
  /** Parallel elective groups. */
  electiveGroups?: ElectiveGroup[];
  /** Phase 3: rank-band load limits per faculty rank. */
  rankBands?: RankBand[];
}

/* ---------- Timetable ---------- */

export interface TimetableEntry {
  id: TimetableEntryId;
  sectionId: SectionId;
  subjectId: SubjectId;
  facultyId: FacultyId;
  roomId: RoomId | null;
  dayIndex: number;
  /** 0-based start slot in GRID coordinates (includes break columns). */
  startPeriod: number;
  durationPeriods: number;
  source: EntrySource;
  revision: number;
  /** Lab batches attending this session (parallel/sequential labs). */
  batchIds?: string[];
  /** Second staff member present during a lab block. */
  labInstructorId?: FacultyId | null;
  kind?: SessionKind;
  priorityTier?: PriorityTier;
  /** CDC or a locked allotment: the editor must not move it. */
  isFixed?: boolean;
  electiveGroupId?: ElectiveGroupId | null;
  electiveOptionId?: ElectiveOptionId | null;
  /** Placed into a room another section's lab vacated (§C11). */
  allocatedFromVacantRoom?: boolean;
}

export interface ConfigurationSnapshot {
  fingerprint: string;
  workingDays: WorkingDay[];
  periodsPerDay: number;
  sectionIds: SectionId[];
  subjectRequirementCounts: Record<string, number>;
  /** Phase 3: serialization-safe rank bands (re-derived from config on read). */
  rankBands?: RankBand[];
  /** Phase 3: ids of faculty members with first-period bans. */
  firstPeriodBanFacultyIds?: FacultyId[];
}

export interface Conflict {
  id: string;
  type: ConflictType;
  severity: ConflictSeverity;
  messageKey: string;
  messageParams: Record<string, string | number>;
  dayIndex: number | null;
  /** Grid-coordinate slot (includes break columns). */
  periodIndex: number | null;
  entryIds: string[];
  facultyIds: string[];
  sectionIds: string[];
  subjectIds: string[];
  resolutionHints: string[];
}

export interface ValidationResult {
  isValid: boolean;
  hardConflictCount: number;
  softViolationCount: number;
  conflicts: Conflict[];
  warnings: Conflict[];
  checkedAt: string;
  validatorVersion: string;
}

export interface GenerationMetrics {
  durationMs: number;
  preprocessingMs: number;
  searchMs: number;
  exploredNodes: number;
  backtrackCount: number;
  candidateEvaluations: number;
  sessionsScheduled: number;
  finalScore: number | null;
  seed: number;
}

export interface GenerationMetadata {
  seed: number;
  engineVersion: string;
  constraintVersion: string;
  generatedAt: string;
  configurationFingerprint: string;
  metrics: GenerationMetrics;
  runId?: string;
  branchCount?: number;
  sharedFacultyCount?: number;
  crossBranchClashes?: number;
  /** Fraction (0..1) of FREE_CLASS entries placed in a lab-vacated room (§7.9). */
  vacantRoomUtilisation?: number;
  /** Number of CDC fixed sessions pre-loaded into the solve. */
  fixedSessionsApplied?: number;
  /** Number of elective entries placed (options × days × slot positions). */
  electiveSlotsPlaced?: number;
}

export type GenerationResultStatus =
  | 'COMPLETED'
  | 'IMPOSSIBLE'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'FAILED';

export interface GenerationDiagnostic {
  code: string;
  message: string;
  sectionIds: string[];
  subjectIds: string[];
  facultyIds: string[];
  suggestions: string[];
}

export interface GenerationResult {
  status: GenerationResultStatus;
  timetable: Timetable | null;
  validation: ValidationResult | null;
  diagnostics: GenerationDiagnostic[];
  metrics: GenerationMetrics | null;
  metadata: GenerationMetadata | null;
  runId?: string;
  branchCount?: number;
  sharedFacultyCount?: number;
  crossBranchClashes?: number;
}

export interface BaseTimetable {
  id: string;
  departmentId: DepartmentId;
  /** Shared id when several branch timetables come from one institution-wide solve. */
  runId?: RunId | null;
  generationScope?: GenerationScope;
  /** Human-readable name shown in the department timetable library. */
  name?: string;
  /** Optional notes describing the timetable's purpose or audience. */
  description?: string;
  configurationSnapshot: ConfigurationSnapshot;
  entries: TimetableEntry[];
  generationMetadata: GenerationMetadata | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  versionHistory?: TimetableVersion[];
}

export interface ValidTimetable extends BaseTimetable {
  status: 'VALID';
  validationSummary: ValidationResult & { isValid: true };
}

export interface InvalidTimetable extends BaseTimetable {
  status: 'INVALID';
  validationSummary: ValidationResult & { isValid: false };
}

export interface StaleTimetable extends BaseTimetable {
  status: 'STALE';
  validationSummary: ValidationResult | null;
}

export interface OtherTimetable extends BaseTimetable {
  status: Exclude<TimetableStatus, 'VALID' | 'INVALID' | 'STALE'>;
  validationSummary: ValidationResult | null;
}

export type Timetable = ValidTimetable | InvalidTimetable | StaleTimetable | OtherTimetable;

/** Why a version snapshot was recorded. */
export type TimetableVersionOrigin = 'GENERATED' | 'EDIT' | 'RESTORE';

/**
 * Immutable snapshot of a timetable state at a point in time.
 * Entries are deep-copied so later edits never mutate history.
 */
export interface TimetableVersion {
  /** Monotonic per-timetable version number (matches the timetable revision when recorded). */
  version: number;
  origin: TimetableVersionOrigin;
  recordedAt: string;
  entries: TimetableEntry[];
  status: TimetableStatus;
  validationSummary: ValidationResult | null;
  generationMetadata: GenerationMetadata | null;
  /** Human-readable note, e.g. what edit produced this version. */
  label: string;
}

export interface InstitutionalMembership {
  role: InstitutionalRole;
  departmentId: string | null;
  facultyId: string | null;
  /** STUDENT members are scoped to one section. */
  sectionId?: string | null;
  institutionId: string;
}
