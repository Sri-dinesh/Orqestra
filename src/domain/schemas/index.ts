import { z } from 'zod';
import {
  AVAILABILITY_MODES,
  BATCH_MODES,
  CONFLICT_TYPES,
  EDIT_OPERATIONS,
  FACULTY_RANKS,
  GENERATION_SCOPES,
  PRIORITY_TIERS,
  ROOM_BINDING_MODES,
  SESSION_KINDS,
  STAFF_KINDS,
  WORKING_DAYS,
} from '../enums';

/* ---------- Primitive schemas ---------- */

export const workingDaySchema = z.enum(WORKING_DAYS);
export const subjectTypeSchema = z.enum(['THEORY', 'LAB', 'ELECTIVE']);
export const facultyRankSchema = z.enum(FACULTY_RANKS);
export const staffKindSchema = z.enum(STAFF_KINDS);
export const batchModeSchema = z.enum(BATCH_MODES);
export const sessionKindSchema = z.enum(SESSION_KINDS);
export const priorityTierSchema = z.enum(PRIORITY_TIERS);
export const availabilityModeSchema = z.enum(AVAILABILITY_MODES);
export const roomBindingModeSchema = z.enum(ROOM_BINDING_MODES);
export const generationScopeSchema = z.enum(GENERATION_SCOPES);
export const departmentStatusSchema = z.enum(['DRAFT', 'READY', 'ARCHIVED']);
export const entrySourceSchema = z.enum(['GENERATED', 'MANUAL']);
export const conflictSeveritySchema = z.enum(['ERROR', 'WARNING']);
export const conflictTypeSchema = z.enum(CONFLICT_TYPES);
export const editOperationSchema = z.enum(EDIT_OPERATIONS);
export const timetableStatusSchema = z.enum([
  'EMPTY',
  'GENERATING',
  'GENERATED',
  'DRAFT',
  'VALID',
  'INVALID',
  'STALE',
  'CANCELLED',
  'FAILED',
]);

const isoString = z.string().min(1);

/* ---------- Entity schemas ---------- */

export const subjectRequirementSchema = z.object({
  id: z.string(),
  subjectId: z.string(),
  sessionsPerWeek: z.number().int().min(0),
});

export const labBatchSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  studentCount: z.number().int().min(0),
});

export const sectionSchema = z.object({
  id: z.string(),
  departmentId: z.string(),
  name: z.string().min(1),
  year: z.number().int().min(1).max(8),
  semester: z.number().int().min(1).max(12),
  studentCount: z.number().int().min(0),
  subjectRequirements: z.array(subjectRequirementSchema),
  roomNo: z.string().optional(),
  classAdvisor: z.string().optional(),
  active: z.boolean(),
  roomId: z.string().nullable().default(null),
  roomBindingMode: roomBindingModeSchema.optional(),
  classAdvisorFacultyId: z.string().nullable().optional(),
  labBatches: z.array(labBatchSchema).optional(),
  isFinalYear: z.boolean().optional(),
});

export const subjectSchema = z.object({
  id: z.string(),
  departmentId: z.string(),
  code: z.string().min(1),
  name: z.string().min(1),
  type: subjectTypeSchema,
  courseCode: z.string().optional(),
  sessionsPerWeek: z.number().int().min(0),
  durationPeriods: z.number().int().min(1).max(3),
  eligibleFacultyIds: z.array(z.string()),
  eligibleSectionIds: z.array(z.string()),
  active: z.boolean(),
  batchMode: batchModeSchema.optional(),
  labBatchesPerSection: z.number().int().min(1).optional(),
  labInstructorIds: z.array(z.string()).optional(),
  isElective: z.boolean().optional(),
  electiveGroupId: z.string().nullable().optional(),
  preferredRoomIds: z.array(z.string()).optional(),
});

export const facultyAvailabilitySchema = z.object({
  dayIndex: z.number().int().min(0).max(6),
  startPeriod: z.number().int().min(0),
  durationPeriods: z.number().int().min(1),
});

export const facultySchema = z.object({
  id: z.string(),
  departmentId: z.string(),
  facultyCode: z.string().min(1),
  name: z.string().min(1),
  subjectIds: z.array(z.string()),
  sectionIds: z.array(z.string()),
  availability: z.array(facultyAvailabilitySchema),
  preferredSlots: z.array(facultyAvailabilitySchema),
  maxPeriodsPerDay: z.number().int().min(1).nullable(),
  maxPeriodsPerWeek: z.number().int().min(1).nullable(),
  active: z.boolean(),
  rank: facultyRankSchema.nullable().optional(),
  staffKind: staffKindSchema.optional(),
  departmentIds: z.array(z.string()).optional(),
  isHod: z.boolean().optional(),
  isPrincipal: z.boolean().optional(),
  minPeriodsPerWeek: z.number().int().min(0).nullable().optional(),
  availabilityMode: availabilityModeSchema.optional(),
  blockFirstPeriod: z.boolean().optional(),
});

export const periodTimingSchema = z.object({
  start: z.string(),
  end: z.string(),
});

export const departmentSchema = z.object({
  id: z.string(),
  code: z.string().min(1),
  name: z.string().min(1),
  workingDays: z.array(workingDaySchema).min(1),
  /** Teaching periods per day — break columns are stored separately and never counted here. */
  periodsPerDay: z.number().int().min(1).max(12),
  periodTimings: z.array(periodTimingSchema).optional(),
  effectiveFrom: z.string().optional(),
  mentors: z.string().optional(),
  status: departmentStatusSchema,
  createdAt: isoString,
  updatedAt: isoString,
});

export const roomSchema = z.object({
  id: z.string(),
  departmentId: z.string(),
  code: z.string().min(1),
  name: z.string().min(1),
  capacity: z.number().int().min(0),
  type: z.enum(['THEORY', 'LAB', 'GENERAL']),
  active: z.boolean(),
});

export const breakSchema = z.object({
  id: z.string(),
  departmentId: z.string().nullable().optional(),
  name: z.string().min(1),
  dayIndex: z.number().int().min(0).max(6).nullable(),
  /** Teaching-coordinate position: "after this many teaching periods". */
  startPeriod: z.number().int().min(0),
  durationPeriods: z.number().int().min(1),
  startTime: z.string().optional(),
  endTime: z.string().optional(),
});

/* ---------- Fixed inputs ---------- */

export const teachingAllotmentSchema = z.object({
  id: z.string(),
  sectionId: z.string(),
  subjectId: z.string(),
  facultyId: z.string(),
  weeklyHours: z.number().int().min(0),
  isPrimary: z.boolean(),
  locked: z.boolean(),
});

export const fixedSessionSchema = z.object({
  id: z.string(),
  kind: z.literal('CDC'),
  sectionId: z.string(),
  subjectId: z.string(),
  facultyId: z.string(),
  roomId: z.string().nullable(),
  dayIndex: z.number().int().min(0),
  startPeriod: z.number().int().min(0),
  durationPeriods: z.number().int().min(1).max(3),
  batchIds: z.array(z.string()).optional(),
  note: z.string().optional(),
});

export const electiveOptionSchema = z.object({
  id: z.string(),
  subjectId: z.string(),
  facultyId: z.string(),
  roomId: z.string().nullable(),
  capacity: z.number().int().min(0),
});

export const electiveGroupSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  departmentId: z.string(),
  year: z.number().int().min(1).max(8),
  semester: z.number().int().min(1).max(12),
  sectionsEligible: z.array(z.string()),
  slotPositions: z.array(z.number().int().min(0)),
  options: z.array(electiveOptionSchema),
});

/* ---------- Institution profile (descriptive only) ---------- */

/** Type intentionally lives in ./models; re-exported there and via domain/index. */
export const collegeDetailsSchema = z.object({
  name: z.string(),
  code: z.string(),
  address: z.string(),
  city: z.string(),
  state: z.string(),
  pincode: z.string(),
  website: z.string(),
  contactEmail: z.string(),
  contactPhone: z.string(),
  academicYear: z.string(),
  logoDataUrl: z.string(),
});

/* ---------- Timetable schemas ---------- */

export const timetableEntrySchema = z.object({
  id: z.string(),
  sectionId: z.string(),
  subjectId: z.string(),
  facultyId: z.string(),
  roomId: z.string().nullable().default(null),
  dayIndex: z.number().int().min(0),
  startPeriod: z.number().int().min(0),
  durationPeriods: z.number().int().min(1).max(3),
  source: entrySourceSchema,
  revision: z.number().int().min(0),
  batchIds: z.array(z.string()).optional(),
  labInstructorId: z.string().nullable().optional(),
  kind: sessionKindSchema.optional(),
  priorityTier: priorityTierSchema.optional(),
  isFixed: z.boolean().optional(),
  electiveGroupId: z.string().nullable().optional(),
  electiveOptionId: z.string().nullable().optional(),
  allocatedFromVacantRoom: z.boolean().optional(),
});

export const configurationSnapshotSchema = z.object({
  fingerprint: z.string(),
  workingDays: z.array(workingDaySchema),
  periodsPerDay: z.number().int().min(1),
  sectionIds: z.array(z.string()),
  subjectRequirementCounts: z.record(z.number()),
  rankBands: z.array(z.object({
    rank: facultyRankSchema.nullable().optional(),
    minPeriodsPerWeek: z.number().int().min(0).nullable().optional(),
    maxPeriodsPerWeek: z.number().int().min(0).nullable().optional(),
  })).optional(),
  firstPeriodBanFacultyIds: z.array(z.string()).optional(),
});

export const conflictSchema = z.object({
  id: z.string(),
  type: conflictTypeSchema,
  severity: conflictSeveritySchema,
  messageKey: z.string(),
  messageParams: z.record(z.union([z.string(), z.number()])),
  dayIndex: z.number().int().nullable(),
  periodIndex: z.number().int().nullable(),
  entryIds: z.array(z.string()),
  facultyIds: z.array(z.string()),
  sectionIds: z.array(z.string()),
  subjectIds: z.array(z.string()),
  resolutionHints: z.array(z.string()),
});

export const validationResultSchema = z.object({
  isValid: z.boolean(),
  hardConflictCount: z.number().int().min(0),
  softViolationCount: z.number().int().min(0),
  conflicts: z.array(conflictSchema),
  warnings: z.array(conflictSchema),
  checkedAt: isoString,
  validatorVersion: z.string(),
});

export const generationMetricsSchema = z.object({
  durationMs: z.number().min(0),
  preprocessingMs: z.number().min(0),
  searchMs: z.number().min(0),
  exploredNodes: z.number().min(0),
  backtrackCount: z.number().min(0),
  candidateEvaluations: z.number().min(0),
  sessionsScheduled: z.number().min(0),
  finalScore: z.number().nullable(),
  seed: z.number(),
});

export const generationMetadataSchema = z.object({
  seed: z.number(),
  engineVersion: z.string(),
  constraintVersion: z.string(),
  generatedAt: isoString,
  configurationFingerprint: z.string(),
  metrics: generationMetricsSchema,
});

export const timetableVersionSchema = z.object({
  version: z.number().int().min(0),
  origin: z.enum(['GENERATED', 'EDIT', 'RESTORE']),
  recordedAt: isoString,
  entries: z.array(timetableEntrySchema),
  status: timetableStatusSchema,
  validationSummary: validationResultSchema.nullable(),
  generationMetadata: generationMetadataSchema.nullable(),
  label: z.string(),
});

export const timetableSchema = z.object({
  id: z.string(),
  departmentId: z.string(),
  runId: z.string().nullable().optional(),
  generationScope: generationScopeSchema.optional(),
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  configurationSnapshot: configurationSnapshotSchema,
  entries: z.array(timetableEntrySchema),
  status: timetableStatusSchema,
  validationSummary: validationResultSchema.nullable(),
  generationMetadata: generationMetadataSchema.nullable(),
  revision: z.number().int().min(0),
  createdAt: isoString,
  updatedAt: isoString,
  versionHistory: z.array(timetableVersionSchema).optional(),
});

export const softConstraintWeightsSchema = z.object({
  subjectDistribution: z.number().min(0),
  sectionBalance: z.number().min(0),
  facultyBalance: z.number().min(0),
  gapReduction: z.number().min(0),
  labDistribution: z.number().min(0),
  preferenceSatisfaction: z.number().min(0),
});

export const generationSettingsSchema = z.object({
  seed: z.number().nullable(),
  maxSearchDurationMs: z.number().min(1000),
  maxExploredNodes: z.number().min(1000),
  maxBacktrackDepth: z.number().min(1).nullable(),
  maxSessionsPerSubjectPerDay: z.number().int().min(1).nullable(),
  maxLabSessionsPerSectionPerDay: z.number().int().min(1).nullable(),
  maxConsecutiveTheory: z.number().int().min(1).nullable(),
  maxGapsPerDay: z.number().int().min(0).nullable(),
  softWeights: softConstraintWeightsSchema,
});

export const hardConstraintPolicySchema = z.object({
  enforceSectionCollision: z.boolean(),
  enforceFacultyCollision: z.boolean(),
  enforceLabAtomicity: z.boolean(),
  enforceRequirementCounts: z.boolean(),
  enforceRoomCollision: z.boolean(),
  enforceBreaks: z.boolean(),
});

export const timetableConfigurationSchema = z.object({
  workingDays: z.array(workingDaySchema).min(1),
  periodsPerDay: z.number().int().min(1).max(12),
  periodDefinitions: z.array(
    z.object({ index: z.number().int().min(0), label: z.string() }),
  ),
  sections: z.array(sectionSchema),
  subjects: z.array(subjectSchema),
  faculty: z.array(facultySchema),
  rooms: z.array(roomSchema),
  breaks: z.array(breakSchema),
  hardConstraints: hardConstraintPolicySchema,
  softWeights: softConstraintWeightsSchema,
  generationSettings: generationSettingsSchema,
  teachingAllotments: z.array(teachingAllotmentSchema).optional(),
  fixedSessions: z.array(fixedSessionSchema).optional(),
  electiveGroups: z.array(electiveGroupSchema).optional(),
});

/* ---------- Persisted workspace ---------- */

export const persistedWorkspacePayloadSchema = z.object({
  departments: z.array(departmentSchema),
  sections: z.array(sectionSchema),
  subjects: z.array(subjectSchema),
  faculty: z.array(facultySchema),
  timetables: z.array(timetableSchema),
  rooms: z.array(roomSchema).optional(),
  breaks: z.array(breakSchema).optional(),
  teachingAllotments: z.array(teachingAllotmentSchema).optional(),
  fixedSessions: z.array(fixedSessionSchema).optional(),
  electiveGroups: z.array(electiveGroupSchema).optional(),
  migrationReport: z
    .object({
      schemaVersion: z.number().int(),
      unresolvedRoomNos: z.array(z.string()),
      unresolvedAdvisors: z.array(z.string()),
    })
    .optional(),
  activeDepartmentId: z.string().nullable(),
  activeTimetableId: z.string().nullable().optional(),
  collegeDetails: collegeDetailsSchema.optional(),
  generationSettingsOverrides: z
    .record(
      z.object({
        maxSessionsPerSubjectPerDay: z.number().int().min(1).nullable().optional(),
        maxLabSessionsPerSectionPerDay: z.number().int().min(1).nullable().optional(),
        maxSearchDurationMs: z.number().int().min(1000).nullable().optional(),
        maxExploredNodes: z.number().int().min(1000).nullable().optional(),
        maxConsecutiveTheory: z.number().int().min(1).nullable().optional(),
        maxGapsPerDay: z.number().int().min(0).nullable().optional(),
      }),
    )
    .optional(),
});

export const persistedWorkspaceSchema = z.object({
  schemaVersion: z.number().int().min(1),
  applicationVersion: z.string(),
  createdAt: isoString,
  updatedAt: isoString,
  payload: persistedWorkspacePayloadSchema,
});
