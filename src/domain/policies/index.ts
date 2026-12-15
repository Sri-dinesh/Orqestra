import type {
  Faculty,
  GenerationSettings,
  HardConstraintPolicy,
  SoftConstraintWeights,
} from '../models';
import type { FacultyRank } from '../enums';

export const APPLICATION_VERSION = '1.0.0';
export const SCHEMA_VERSION = 6;
export const SCHEDULER_VERSION = '1.0.0';
export const VALIDATOR_VERSION = '1.0.0';
export const CONSTRAINT_VERSION = '1.0.0';

export const DEFAULT_HARD_CONSTRAINTS: HardConstraintPolicy = {
  enforceSectionCollision: true,
  enforceFacultyCollision: true,
  enforceLabAtomicity: true,
  enforceRequirementCounts: true,
  enforceRoomCollision: true,
  enforceBreaks: true,
  // H18 cadence (≥1 free period between a faculty's consecutive classes).
  // csps.md §15: feature flags default OFF — on fully-packed timetables
  // cadence makes search intractable (enterprise preset times out with it
  // on; 1.5s valid with it off). Opt in per workspace when timetable slack
  // allows. The rule is fully wired (solver filter + validator) either way.
  enforceCadence: false,
  enforceFirstPeriodBans: true,
  enforceRankBands: true,
  enforceAllotment: true,
  allocateFinalYearFreeClasses: true,
};

export const DEFAULT_SOFT_WEIGHTS: SoftConstraintWeights = {
  subjectDistribution: 2,
  sectionBalance: 2,
  facultyBalance: 2,
  gapReduction: 3,
  labDistribution: 2,
  preferenceSatisfaction: 1,
};

/** Institution-wide weekly load floor and ceiling (§6.3). */
export const INSTITUTION_MIN_LOAD = 8;
export const INSTITUTION_MAX_LOAD = 24;

/** Weekly load band per academic rank (§6.3); overridable per faculty. */
export const DEFAULT_LOAD_BANDS: Record<FacultyRank, { min: number; max: number }> = {
  PROFESSOR: { min: 8, max: 8 },
  ASSOCIATE_PROFESSOR: { min: 12, max: 16 },
  ASSISTANT_PROFESSOR: { min: 16, max: 24 },
};

/** Reduced ceilings for staff holding leadership posts. */
export const LEADERSHIP_MAX_LOAD = { HOD: 12, PRINCIPAL: 4 } as const;

/**
 * Effective weekly load band for a faculty member: explicit overrides win,
 * then leadership caps, then the rank default, all clamped to the
 * institution floor/ceiling.
 */
export function resolveLoadBand(faculty: Faculty): { min: number; max: number } {
  const rankBand = faculty.rank ? DEFAULT_LOAD_BANDS[faculty.rank] : null;
  let min = faculty.minPeriodsPerWeek ?? rankBand?.min ?? INSTITUTION_MIN_LOAD;
  let max = faculty.maxPeriodsPerWeek ?? rankBand?.max ?? INSTITUTION_MAX_LOAD;
  if (faculty.maxPeriodsPerWeek === null || faculty.maxPeriodsPerWeek === undefined) {
    if (faculty.isPrincipal) max = Math.min(max, LEADERSHIP_MAX_LOAD.PRINCIPAL);
    else if (faculty.isHod) max = Math.min(max, LEADERSHIP_MAX_LOAD.HOD);
  }
  min = Math.max(0, Math.min(INSTITUTION_MAX_LOAD, min));
  max = Math.max(min, Math.min(INSTITUTION_MAX_LOAD, max));
  return { min, max };
}

export const DEFAULT_GENERATION_SETTINGS: GenerationSettings = {
  seed: null,
  // Enterprise-scale headroom: large multi-section timetables (9 sections,
  // 300+ sessions) can need tens of seconds and millions of nodes to prove
  // feasibility. Defaults sized so typical large inputs finish without tuning.
  maxSearchDurationMs: 60_000,
  maxExploredNodes: 20_000_000,
  maxBacktrackDepth: null,
  maxSessionsPerSubjectPerDay: null,
  maxLabSessionsPerSectionPerDay: null,
  maxConsecutiveTheory: null,
  maxGapsPerDay: null,
  softWeights: DEFAULT_SOFT_WEIGHTS,
};
