/** Stable string-union enums with serialized values. */

export type SubjectType = 'THEORY' | 'LAB' | 'ELECTIVE';

/** Academic rank — drives the weekly load band (§C09). */
export const FACULTY_RANKS = ['PROFESSOR', 'ASSOCIATE_PROFESSOR', 'ASSISTANT_PROFESSOR'] as const;
export type FacultyRank = (typeof FACULTY_RANKS)[number];

/** Whether a staff member teaches theory, runs labs, or both. */
export const STAFF_KINDS = ['TEACHING', 'LAB_INSTRUCTOR', 'BOTH'] as const;
export type StaffKind = (typeof STAFF_KINDS)[number];

/** Manual priority ordering: CDC beats labs, labs beat ordinary classes. */
export const PRIORITY_TIERS = ['CDC', 'LAB', 'CLASS', 'FREE_CLASS'] as const;
export type PriorityTier = (typeof PRIORITY_TIERS)[number];

/** How a lab subject splits a section into batches. */
export const BATCH_MODES = ['PARALLEL', 'SEQUENTIAL'] as const;
export type BatchMode = (typeof BATCH_MODES)[number];

/** What a single timetable cell actually is. */
export const SESSION_KINDS = [
  'CLASS',
  'LAB_BATCH',
  'CDC',
  'ELECTIVE',
  'FREE_CLASS',
] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

/** Faculty availability semantics (§C22). */
export const AVAILABILITY_MODES = ['WINDOWS', 'EXCEPTIONS'] as const;
export type AvailabilityMode = (typeof AVAILABILITY_MODES)[number];

/** How a section is bound to a physical room. */
export const ROOM_BINDING_MODES = ['FIXED_HOMEROOM', 'AUTO'] as const;
export type RoomBindingMode = (typeof ROOM_BINDING_MODES)[number];

/** Whether a generation run covers one branch or the whole institution. */
export const GENERATION_SCOPES = ['DEPARTMENT', 'INSTITUTION'] as const;
export type GenerationScope = (typeof GENERATION_SCOPES)[number];
export type TimetableStatus =
  | 'EMPTY'
  | 'GENERATING'
  | 'GENERATED'
  | 'DRAFT'
  | 'VALID'
  | 'INVALID'
  | 'STALE'
  | 'CANCELLED'
  | 'FAILED';
export type DepartmentStatus = 'DRAFT' | 'READY' | 'ARCHIVED';
export type ConflictSeverity = 'ERROR' | 'WARNING';
export type EntrySource = 'GENERATED' | 'MANUAL';

export const CONFLICT_TYPES = [
  'SECTION_TIME_CONFLICT',
  'FACULTY_TIME_CONFLICT',
  'INVALID_SUBJECT',
  'INVALID_FACULTY',
  'INVALID_SECTION',
  'FACULTY_NOT_ELIGIBLE',
  'SUBJECT_NOT_APPLICABLE',
  'INVALID_DAY',
  'INVALID_PERIOD',
  'INVALID_DURATION',
  'LAB_NOT_CONSECUTIVE',
  'LAB_OUT_OF_BOUNDS',
  'MISSING_REQUIRED_SESSION',
  'EXCESS_REQUIRED_SESSION',
  'DUPLICATE_SESSION',
  'MISSING_FACULTY',
  'FACULTY_CAPACITY_EXCEEDED',
  'CONFIGURATION_MISMATCH',
  'STALE_TIMETABLE',
  'ROOM_TIME_CONFLICT',
  'ROOM_CAPACITY_EXCEEDED',
  'ROOM_NOT_ELIGIBLE',
  'BREAK_OVERLAP',
  'FATIGUE_EXCEEDED',
  'EXCESSIVE_GAPS',
  'POOR_SUBJECT_SPREAD',
  'RANK_BAND_UNDERLOAD',
  'RANK_BAND_OVERLOAD',
  'INSTRUCTOR_CONFLICT',
  'BATCH_COLLISION',
  'CADENCE_VIOLATION',
  'FIRST_PERIOD_BAN_VIOLATION',
  'FREE_CLASS',
  'ELECTIVE_GROUP',
  'ELECTIVE_SLOT_POSITIONS_MISSING',
  'ELECTIVE_OPTION_MISSING_SUBJECT',
  'ELECTIVE_OPTION_MISSING_FACULTY',
  'ELECTIVE_OPTION_MISSING_ROOM',
  'ELECTIVE_OPTION_INVALID_CAPACITY',
  'ELECTIVE_GROUP_DUPLICATE_ROOMS',
  'ELECTIVE_GROUP_DUPLICATE_FACULTY',
  'FREE_CLASS_CONFLICT',
  // Fixed-inputs family (csps.md §9.1, H02/H03/H09/H10/H13/H25/H27/H30)
  'ALLOTMENT_MISMATCH',
  'FIXED_ENTRY_MOVED',
  'LOCKED_ENTRY_EDIT',
  'HOMEROOM_MISMATCH',
  'LAB_ROOM_UNAVAILABLE',
  'CDC_CONFLICT',
  'INVALID_LAB_DURATION',
  'LAB_STAFF_MISSING',
  'ELECTIVE_OPTION_CONFLICT',
  'ELECTIVE_SLOT_OVERLAP',
  'ELECTIVE_CAPACITY_EXCEEDED',
  'BATCH_TIME_CONFLICT',
] as const;

export type ConflictType = (typeof CONFLICT_TYPES)[number];

export const EDIT_OPERATIONS = [
  'MOVE_ENTRY',
  'SWAP_ENTRIES',
  'CHANGE_SUBJECT',
  'CHANGE_FACULTY',
  'CLEAR_ENTRY',
  'ADD_ENTRY',
  'REMOVE_ENTRY',
] as const;

export type EditOperation = (typeof EDIT_OPERATIONS)[number];

export type GenerationStatus =
  | 'IDLE'
  | 'VALIDATING'
  | 'PREPARING'
  | 'SEARCHING'
  | 'OPTIMIZING'
  | 'FINAL_VALIDATION'
  | 'COMPLETED'
  | 'FAILED'
  | 'IMPOSSIBLE'
  | 'CANCELLED'
  | 'TIMEOUT';

export type GenerationStage =
  | 'Validating configuration'
  | 'Preparing sessions'
  | 'Building constraints'
  | 'Searching schedule'
  | 'Optimizing schedule'
  | 'Running final validation';

export const WORKING_DAYS = [
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
  'SUNDAY',
] as const;
export type WorkingDay = (typeof WORKING_DAYS)[number];

export const INSTITUTIONAL_ROLES = ['ADMIN', 'HOD', 'PRINCIPAL', 'FACULTY', 'STUDENT'] as const;
export type InstitutionalRole = (typeof INSTITUTIONAL_ROLES)[number];

