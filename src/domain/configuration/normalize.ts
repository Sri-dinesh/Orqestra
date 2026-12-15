import type {
  ConfigurationSnapshot,
  Department,
  Faculty,
  Section,
  Subject,
  TimetableConfiguration,
} from '../models';
import type { WorkingDay } from '../enums';
import { advisorFacultyIdSet, isFirstPeriodBanned } from '../models';

/** Default duration derived from subject type. */
export function defaultDurationFor(type: Subject['type']): number {
  return type === 'LAB' ? 2 : 1;
}

export const MIN_LAB_DURATION = 2;
export const MAX_LAB_DURATION = 3;

/**
 * Whether a duration is legal for the subject type (§4.1): theory is always
 * exactly 1 period, labs are 2 or 3 consecutive periods.
 */
export function isValidDuration(type: Subject['type'], durationPeriods: number): boolean {
  if (type === 'LAB') {
    return (
      Number.isInteger(durationPeriods) &&
      durationPeriods >= MIN_LAB_DURATION &&
      durationPeriods <= MAX_LAB_DURATION
    );
  }
  return durationPeriods === 1;
}

/**
 * Clamp a user-entered duration to a legal value for the type. Falls back to
 * the type default rather than silently rewriting a valid 3-period lab (§4.1).
 */
export function normalizeDurationFor(type: Subject['type'], durationPeriods: number): number {
  if (isValidDuration(type, durationPeriods)) return durationPeriods;
  return defaultDurationFor(type);
}

/** Normalize user-entered subject values into a canonical record. */
export function normalizeSubject(input: Subject): Subject {
  return {
    ...input,
    code: input.code.trim().toUpperCase(),
    name: input.name.trim(),
    durationPeriods: normalizeDurationFor(input.type, input.durationPeriods),
    eligibleFacultyIds: dedupe(input.eligibleFacultyIds),
    eligibleSectionIds: dedupe(input.eligibleSectionIds),
  };
}

export function normalizeFaculty(input: Faculty): Faculty {
  return {
    ...input,
    facultyCode: input.facultyCode.trim().toUpperCase(),
    name: input.name.trim(),
    subjectIds: dedupe(input.subjectIds),
    sectionIds: dedupe(input.sectionIds),
  };
}

export function normalizeDepartment(input: Department): Department {
  return {
    ...input,
    code: input.code.trim().toUpperCase(),
    name: input.name.trim(),
    workingDays: dedupe(input.workingDays),
    periodsPerDay: Math.max(1, Math.min(12, Math.floor(input.periodsPerDay))),
  };
}

/** Stable JSON stringification with sorted object keys for fingerprinting. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/** Simple deterministic 32-bit string hash (FNV-1a style). */
export function hashString(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Compute the scheduling-relevant configuration fingerprint.
 * Includes only data that materially affects scheduling (§111).
 */
export function computeConfigurationFingerprint(
  config: TimetableConfiguration,
): string {
  const relevant = {
    workingDays: [...config.workingDays].sort(),
    periodsPerDay: config.periodsPerDay,
    sections: config.sections
      .filter((s) => s.active)
      .map((s) => ({
        id: s.id,
        reqs: sortedReqs(s),
        year: s.year,
        room: s.roomId ?? null,
        roomBinding: s.roomBindingMode ?? null,
        advisor: s.classAdvisorFacultyId ?? null,
        batches: (s.labBatches ?? []).map((b) => `${b.name}:${b.studentCount}`).sort(),
        finalYear: s.isFinalYear ?? false,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    subjects: config.subjects
      .filter((s) => s.active)
      .map((s) => ({
        id: s.id,
        type: s.type,
        duration: s.durationPeriods,
        sections: [...s.eligibleSectionIds].sort(),
        batchMode: s.batchMode ?? null,
        batchesPerSection: s.labBatchesPerSection ?? null,
        labInstructors: [...(s.labInstructorIds ?? [])].sort(),
        elective: s.isElective ?? false,
        electiveGroup: s.electiveGroupId ?? null,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    faculty: config.faculty
      .filter((f) => f.active)
      .map((f) => ({
        id: f.id,
        subjects: [...f.subjectIds].sort(),
        maxWeek: f.maxPeriodsPerWeek,
        minWeek: f.minPeriodsPerWeek ?? null,
        rank: f.rank ?? null,
        staffKind: f.staffKind ?? null,
        departments: [...(f.departmentIds ?? [])].sort(),
        hod: f.isHod ?? false,
        principal: f.isPrincipal ?? false,
        availabilityMode: f.availabilityMode ?? null,
        blockFirst: f.blockFirstPeriod ?? false,
        availability: [...f.availability]
          .map((w) => `${w.dayIndex}:${w.startPeriod}+${w.durationPeriods}`)
          .sort(),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    rooms: [...config.rooms]
      .filter((r) => r.active)
      .map((r) => ({ id: r.id, type: r.type, capacity: r.capacity }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    breaks: [...config.breaks]
      .map((b) => `${b.dayIndex ?? 'ALL'}:${b.startPeriod}+${b.durationPeriods}`)
      .sort(),
    allotments: [...(config.teachingAllotments ?? [])]
      .map((a) => `${a.sectionId}|${a.subjectId}|${a.facultyId}|${a.weeklyHours}|${a.isPrimary}`)
      .sort(),
    fixedSessions: [...(config.fixedSessions ?? [])]
      .map((f) => `${f.sectionId}|${f.subjectId}|${f.facultyId}|${f.roomId ?? ''}|${f.dayIndex}:${f.startPeriod}+${f.durationPeriods}`)
      .sort(),
    electiveGroups: [...(config.electiveGroups ?? [])]
      .map((g) => ({
        id: g.id,
        slots: [...g.slotPositions].sort((a, b) => a - b),
        sections: [...g.sectionsEligible].sort(),
        options: g.options
          .map((o) => `${o.subjectId}|${o.facultyId}|${o.roomId ?? ''}|${o.capacity}`)
          .sort(),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    hardConstraints: config.hardConstraints,
    rankBands: (config.rankBands ?? [])
      .map((b) => ({
        rank: b.rank ?? null,
        minPeriods: b.minPeriodsPerWeek,
        maxPeriods: b.maxPeriodsPerWeek,
      }))
      .sort((a, b) => (a.rank ?? '').localeCompare(b.rank ?? '')),
    firstPeriodBans: config.faculty
      .filter((f) => f.active && isFirstPeriodBanned(f, advisorFacultyIdSet(config.sections)))
      .map((f) => f.id)
      .sort(),
    hardConstraintFlags: {
      enforceCadence: config.hardConstraints.enforceCadence ?? false,
      enforceFirstPeriodBans: config.hardConstraints.enforceFirstPeriodBans ?? false,
      enforceRankBands: config.hardConstraints.enforceRankBands ?? false,
      enforceDailyLoadLimit: config.hardConstraints.enforceDailyLoadLimit ?? false,
      enforceAllotment: config.hardConstraints.enforceAllotment ?? false,
      allocateFinalYearFreeClasses: config.hardConstraints.allocateFinalYearFreeClasses ?? false,
    },
    cadence: {
      maxConsecutiveTheory: config.generationSettings.maxConsecutiveTheory,
      maxGapsPerDay: config.generationSettings.maxGapsPerDay,
      maxSessionsPerSubjectPerDay: config.generationSettings.maxSessionsPerSubjectPerDay,
    },
  };
  return hashString(stableStringify(relevant));
}

function sortedReqs(s: Section): Array<{ subjectId: string; n: number }> {
  return s.subjectRequirements
    .map((r) => ({ subjectId: r.subjectId, n: r.sessionsPerWeek }))
    .sort((a, b) => a.subjectId.localeCompare(b.subjectId));
}

/** Build the canonical snapshot stored with a generated timetable (§60). */
export function buildConfigurationSnapshot(
  config: TimetableConfiguration,
): ConfigurationSnapshot {
  const subjectRequirementCounts: Record<string, number> = {};
  for (const section of config.sections) {
    if (!section.active) continue;
    for (const req of section.subjectRequirements) {
      const key = `${section.id}:${req.subjectId}`;
      subjectRequirementCounts[key] = req.sessionsPerWeek;
    }
  }
  return {
    fingerprint: computeConfigurationFingerprint(config),
    workingDays: [...config.workingDays].sort(),
    periodsPerDay: config.periodsPerDay,
    sectionIds: config.sections
      .filter((s) => s.active)
      .map((s) => s.id)
      .sort(),
    subjectRequirementCounts,
  };
}

/** Compare snapshots to detect stale timetables (H12). */
export function isSnapshotCompatible(
  timetableSnapshot: ConfigurationSnapshot,
  currentSnapshot: ConfigurationSnapshot,
): boolean {
  return timetableSnapshot.fingerprint === currentSnapshot.fingerprint;
}

function dedupe<T>(items: T[]): T[] {
  return Array.from(new Set(items));
}

export type { WorkingDay };
