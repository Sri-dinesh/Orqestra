import type {
  Break,
  Department,
  Faculty,
  GenerationDiagnostic,
  ElectiveGroup,
  Room,
  Section,
  Subject,
} from '../../models';
import { validateConfiguration } from '../../configuration/validate';
import type { ConfigurationValidationResult } from '../../configuration/validate';
import { clampTeachingPosition } from '../grid-layout';
import { advisorFacultyIdSet, isFirstPeriodBanned } from '../../models';
import { defaultDurationFor } from '../../configuration/normalize';

export interface FeasibilityInput {
  department: Department;
  sections: Section[];
  subjects: Subject[];
  faculty: Faculty[];
  /** Scheduled breaks (e.g. lunch) block those periods for teaching. */
  breaks?: Break[];
  /** Physical rooms and laboratories for capacity & concurrency preflight. */
  rooms?: Room[];
  /** Elective baskets reserve their selected positions on every working day. */
  electiveGroups?: ElectiveGroup[];
  /** Phase 3: rank-band load limits per faculty rank. */
  rankBands?: import('../../models').RankBand[];
  /** Phase 3: first teaching slot per day (grid coordinate, accounting for break columns). */
  firstTeachingSlotByDay?: number[];
  /** Phase 3: number of grid columns per day, including all-day break columns. */
  gridSlotsPerDay?: number;
  /** Whether cadence (H18) is enforced; only then is the cadence capacity check applied. */
  enforceCadence?: boolean;
}

export interface SectionCapacityReport {
  sectionId: string;
  requiredPeriods: number;
  weeklyCapacity: number;
  labSessions: number;
  /** Lab capacity for the section's longest lab block (2 periods when it has no labs). */
  labCapacity: number;
  /** Required lab sessions keyed by block duration (e.g. `{ 2: 1, 3: 2 }`). */
  labSessionsByDuration: Record<number, number>;
  /** Weekly non-overlapping block capacity keyed by block duration. */
  labCapacityByDuration: Record<number, number>;
}

/** Block duration actually reserved by a subject (theory = 1, lab = 2..3). */
export function blockDurationOf(subject: Subject): number {
  const duration = Math.floor(subject.durationPeriods);
  return duration >= 1 ? duration : defaultDurationFor(subject.type);
}

export interface FacultyWorkloadReport {
  facultyId: string;
  requiredPeriods: number;
  weeklyCapacity: number;
  dailyLimitsViolated: boolean;
}

export interface FeasibilityResult {
  verdict: 'READY' | 'IMPOSSIBLE_OR_INVALID';
  configValidation: ConfigurationValidationResult;
  sectionReports: SectionCapacityReport[];
  facultyReports: FacultyWorkloadReport[];
  diagnostics: GenerationDiagnostic[];
}

/**
 * Required periods per section, counting each session's real block duration
 * (§4.1): theory 1, labs 2 or 3. Lab demand is also split by duration so
 * capacity can be checked with the correct block size (C23).
 */
export function computeSectionRequirement(
  section: Section,
  subjects: Subject[],
): {
  requiredPeriods: number;
  labSessions: number;
  labSessionsByDuration: Record<number, number>;
  missingSubjects: string[];
} {
  let requiredPeriods = 0;
  let labSessions = 0;
  const labSessionsByDuration: Record<number, number> = {};
  const missingSubjects: string[] = [];
  for (const req of section.subjectRequirements) {
    const subject = subjects.find((s) => s.id === req.subjectId);
    if (!subject || !subject.active) {
      if (req.sessionsPerWeek > 0) missingSubjects.push(req.subjectId);
      continue;
    }
    const duration = blockDurationOf(subject);
    requiredPeriods += req.sessionsPerWeek * duration;
    if (subject.type === 'LAB') {
      labSessions += req.sessionsPerWeek;
      labSessionsByDuration[duration] = (labSessionsByDuration[duration] ?? 0) + req.sessionsPerWeek;
    }
  }
  return { requiredPeriods, labSessions, labSessionsByDuration, missingSubjects };
}

/**
 * Teaching slots blocked on a given day by DAY-SPECIFIC breaks only.
 * All-day breaks insert extra grid columns instead of consuming teaching
 * periods, so they never reduce usable capacity — but they do split lab
 * runs (see `allDaySplitPositions`). Out-of-range teaching indices are
 * ignored so a stale break can never drive capacity negative.
 */
export function daySpecificBlockedTeaching(
  dayIndex: number,
  teachingPerDay: number,
  breaks: Break[],
): Set<number> {
  const blocked = new Set<number>();
  for (const b of breaks) {
    if (b.dayIndex === null || b.dayIndex !== dayIndex) continue;
    const duration = Math.max(1, Math.floor(b.durationPeriods));
    for (let t = Math.floor(b.startPeriod); t < Math.floor(b.startPeriod) + duration; t++) {
      if (t >= 0 && t < teachingPerDay) blocked.add(t);
    }
  }
  return blocked;
}

/** Sorted unique teaching-coordinate positions where all-day breaks split the day. */
export function allDaySplitPositions(teachingPerDay: number, breaks: Break[]): number[] {
  const positions = new Set<number>();
  for (const b of breaks) {
    if (b.dayIndex !== null) continue;
    positions.add(clampTeachingPosition(b.startPeriod, teachingPerDay));
  }
  return [...positions].sort((a, b) => a - b);
}

/**
 * Teachable periods per week (§4.3): teaching periods minus teaching slots
 * blocked by day-specific breaks. All-day breaks add their own columns, so
 * they leave usable capacity untouched.
 */
export function computeUsableCapacity(
  workingDaysCount: number,
  teachingPerDay: number,
  breaks: Break[] = [],
): number {
  let usable = 0;
  for (let day = 0; day < workingDaysCount; day++) {
    usable += teachingPerDay - daySpecificBlockedTeaching(day, teachingPerDay, breaks).size;
  }
  return Math.max(0, usable);
}

/**
 * Theoretical maximum non-overlapping lab blocks per section per week (§4.3):
 * within each day, free teaching runs — split at all-day break columns and
 * excluding day-specific blocks — contribute floor(run / duration). Defaults
 * to a 2-period block; pass 3 for 3-period labs.
 */
export function computeLabCapacity(
  workingDaysCount: number,
  teachingPerDay: number,
  breaks: Break[] = [],
  durationPeriods = 2,
): number {
  const duration = Math.max(1, Math.floor(durationPeriods));
  const splits = allDaySplitPositions(teachingPerDay, breaks);
  let capacity = 0;
  for (let day = 0; day < workingDaysCount; day++) {
    const blocked = daySpecificBlockedTeaching(day, teachingPerDay, breaks);
    const bounds = [0, ...splits, teachingPerDay];
    for (let s = 0; s < bounds.length - 1; s++) {
      let run = 0;
      for (let t = bounds[s]; t < bounds[s + 1]; t++) {
        if (blocked.has(t)) {
          capacity += Math.floor(run / duration);
          run = 0;
        } else {
          run++;
        }
      }
      capacity += Math.floor(run / duration);
    }
  }
  return capacity;
}

/**
 * Estimated weekly periods per faculty member (§4.2).
 * Subject demand is summed across sections, then divided evenly among the
 * subject's eligible faculty (ceil). This avoids the over-pessimistic
 * worst-case where every eligible faculty member teaches every section.
 */
export function computeFacultyWorkload(
  faculty: Faculty,
  sections: Section[],
  subjects: Subject[],
): number {
  let total = 0;
  for (const subject of subjects) {
    if (!subject.active || !subject.eligibleFacultyIds.includes(faculty.id)) continue;
    // Demand across all active applicable sections requiring this subject.
    let demand = 0;
    for (const section of sections) {
      if (!section.active) continue;
      if (!subject.eligibleSectionIds.includes(section.id)) continue;
      const req = section.subjectRequirements.find((r) => r.subjectId === subject.id);
      if (!req || req.sessionsPerWeek === 0) continue;
      demand += req.sessionsPerWeek * blockDurationOf(subject);
    }
    if (demand > 0) {
      total += Math.ceil(demand / subject.eligibleFacultyIds.length);
    }
  }
  return total;
}

/** Phase 3: cadence infeasibility check (H18).
 * 
 * Even if a faculty has enough total weekly capacity, cadence enforcement
 * (≥1 free period between consecutive classes) reduces usable periods per day.
 * With cadence enforced, at most ceil(periodsPerDay/2) periods per day can
 * be scheduled (alternating with gaps). If required > days × ceil(perDay/2),
 * cadence makes scheduling impossible.
 */
export function isCadenceInfeasible(
  _faculty: Faculty,
  requiredPeriods: number,
  workingDaysCount: number,
  teachingPerDay: number,
  firstTeachingSlotByDay?: number[],
  _breakColumns?: Set<number>,
): boolean {
  // Cadence (H18) applies to every faculty member, not only those with a
  // first-period ban (H21). The ban only narrows the usable window below.
  void _breakColumns;
  
  // If first period is banned, we lose at least one slot per day
  const effectivePerDay = firstTeachingSlotByDay
    ? Math.min(...firstTeachingSlotByDay.map((slot, day) => {
        const daySlots = teachingPerDay - (day < firstTeachingSlotByDay.length ? slot : 0);
        return Math.max(0, daySlots);
      }))
    : teachingPerDay;
  
  if (effectivePerDay <= 0) return requiredPeriods > 0;
  
  // With cadence, max periods per day = ceil(effectivePerDay / 2)
  const maxWithCadencePerDay = Math.ceil(effectivePerDay / 2);
  const totalMax = workingDaysCount * maxWithCadencePerDay;
  
  return requiredPeriods > totalMax;
}

/** Diagnostics that advise but do not make generation impossible. */
const WARNING_CODES = new Set([
  'SECTION_CAPACITY_SLACK',
  'FACULTY_UNASSIGNED',
  'ROOM_CONCURRENCY_SHORTAGE',
  'ROOM_CAPACITY_DEFICIT',
  'ROOM_LAB_MISSING',
  'FACULTY_UNDERLOAD',
  'FACULTY_OVERLOAD',
  'FACULTY_CADENCE_INFEASIBLE',
  'FIRST_PERIOD_BAN_INFEASIBLE',
]);

/** Full preflight analysis. Returns structured diagnostics, never throws. */
export function analyzeFeasibility(input: FeasibilityInput): FeasibilityResult {
  const { department, sections, subjects, faculty, breaks = [] } = input;
  const diagnostics: GenerationDiagnostic[] = [];

  const configValidation = validateConfiguration({
    department,
    sections,
    subjects,
    faculty,
  });

  for (const issue of configValidation.issues) {
    diagnostics.push({
      code: issue.code,
      message: issue.message,
      sectionIds: issue.entityIds.filter((id) => sections.some((s) => s.id === id)),
      subjectIds: issue.entityIds.filter((id) => subjects.some((s) => s.id === id)),
      facultyIds: issue.entityIds.filter((id) => faculty.some((f) => f.id === id)),
      suggestions: issue.suggestions,
    });
  }

  const activeSections = sections.filter((s) => s.active);
  // `periodsPerDay` counts teaching periods only: all-day breaks add their
  // own grid columns, so only day-specific breaks reduce usable capacity.
  const weeklyCapacity = computeUsableCapacity(
    department.workingDays.length,
    department.periodsPerDay,
    breaks,
  );
  const labCapacityCache = new Map<number, number>();
  const labCapacityFor = (duration: number): number => {
    const cached = labCapacityCache.get(duration);
    if (cached !== undefined) return cached;
    const value = computeLabCapacity(
      department.workingDays.length,
      department.periodsPerDay,
      breaks,
      duration,
    );
    labCapacityCache.set(duration, value);
    return value;
  };

  const sectionReports: SectionCapacityReport[] = [];
  for (const section of activeSections) {
    const { requiredPeriods: requiredCorePeriods, labSessions, labSessionsByDuration, missingSubjects } =
      computeSectionRequirement(section, subjects);
    const electivePeriods = (input.electiveGroups ?? []).reduce((total, group) => {
      if (!group.sectionsEligible?.includes(section.id)) return total;
      return total + (group.slotPositions?.length ?? 0) * department.workingDays.length;
    }, 0);
    const requiredPeriods = requiredCorePeriods + electivePeriods;
    const labDurations = Object.keys(labSessionsByDuration).map(Number).sort((a, b) => a - b);
    const labCapacityByDuration: Record<number, number> = {};
    for (const duration of labDurations.length > 0 ? labDurations : [2]) {
      labCapacityByDuration[duration] = labCapacityFor(duration);
    }
    const longestLab = labDurations.length > 0 ? labDurations[labDurations.length - 1] : 2;
    const report: SectionCapacityReport = {
      sectionId: section.id,
      requiredPeriods,
      weeklyCapacity,
      labSessions,
      labCapacity: labCapacityByDuration[longestLab] ?? 0,
      labSessionsByDuration,
      labCapacityByDuration,
    };
    sectionReports.push(report);

    if (requiredPeriods > weeklyCapacity) {
      diagnostics.push({
        code: 'INSUFFICIENT_SECTION_CAPACITY',
        message: `Insufficient weekly capacity for section "${section.name}": requires ${requiredPeriods} periods but only ${weeklyCapacity} are available.`,
        sectionIds: [section.id],
        subjectIds: [],
        facultyIds: [],
        suggestions: [
          'Increase working days or periods per day.',
          'Reduce required weekly sessions for this section.',
          'Reduce break durations blocking teachable periods.',
        ],
      });
    }
    for (const duration of labDurations) {
      const required = labSessionsByDuration[duration] ?? 0;
      const capacity = labCapacityByDuration[duration] ?? 0;
      if (required > capacity) {
        diagnostics.push({
          code: 'INSUFFICIENT_LAB_CAPACITY',
          message: `Section "${section.name}" requires ${required} ${duration}-period lab block(s) but at most ${capacity} non-overlapping block(s) fit in the week.`,
          sectionIds: [section.id],
          subjectIds: [],
          facultyIds: [],
          suggestions: [
            'Reduce lab sessions or increase periods per day.',
            'Review laboratory capacity.',
          ],
        });
      }
    }
    if (missingSubjects.length > 0) {
      diagnostics.push({
        code: 'MISSING_SUBJECT_REFERENCES',
        message: `Section "${section.name}" references ${missingSubjects.length} missing subject(s).`,
        sectionIds: [section.id],
        subjectIds: missingSubjects,
        facultyIds: [],
        suggestions: ['Remove stale requirements or recreate the subjects.'],
      });
    }
    if (requiredPeriods < weeklyCapacity) {
      const shortfall = weeklyCapacity - requiredPeriods;
      diagnostics.push({
        code: 'SECTION_CAPACITY_SLACK',
        message: `Section "${section.name}" requires ${requiredPeriods} of ${weeklyCapacity} weekly periods — ${shortfall} period(s) will remain empty.`,
        sectionIds: [section.id],
        subjectIds: [],
        facultyIds: [],
        suggestions: [
          `Add or raise weekly sessions so requirements sum to ${weeklyCapacity} periods (labs count as 2–3 periods each).`,
          'Fully-packed timetables require demand to exactly match capacity.',
        ],
      });
    }
  }

  const facultyReports: FacultyWorkloadReport[] = [];
  for (const f of faculty) {
    if (!f.active) continue;
    const electiveRequired = (input.electiveGroups ?? []).reduce((total, group) => {
      const optionCount = group.options.filter((option) => option.facultyId === f.id).length;
      return total + optionCount * (group.slotPositions?.length ?? 0) * department.workingDays.length;
    }, 0);
    const required = computeFacultyWorkload(f, activeSections, subjects) + electiveRequired;
    const weeklyCap = f.maxPeriodsPerWeek ?? weeklyCapacity;

    // Phase 3: compute safe periods per day after first-period ban
    const days = input.department.workingDays.length;
    const firstSlot = input.firstTeachingSlotByDay?.[0] ?? 0;
    const perDaySafe = Math.max(0, (input.gridSlotsPerDay ?? 0) - firstSlot);
    const capacity = days * perDaySafe;

    // Phase 3: first-period ban capacity check (H21) — banned faculty
    // (stored flag, HOD/principal, or class advisor) must fit in the
    // periods remaining after each day's first teaching slot.
    if (
      isFirstPeriodBanned(f, advisorFacultyIdSet(sections)) &&
      input.firstTeachingSlotByDay &&
      input.gridSlotsPerDay
    ) {
      if (required > capacity) {
        diagnostics.push({
          code: 'FIRST_PERIOD_BAN_INFEASIBLE',
          message: `Faculty "${f.name}" blocks the first period but has ${required} periods to schedule across ${days} days with only ${perDaySafe} usable periods after the first period per day (capacity ${capacity}).`,
          sectionIds: [],
          subjectIds: [],
          facultyIds: [f.id],
          suggestions: [
            'Reduce required sessions for this faculty.',
            'Lower the first teaching slot so more periods fit after it.',
            'Disable the first-period ban for this faculty.',
          ],
        });
      }
    }
    const report: FacultyWorkloadReport = {
      facultyId: f.id,
      requiredPeriods: required,
      weeklyCapacity: weeklyCap,
      dailyLimitsViolated: false,
    };
    facultyReports.push(report);

    const servesAsAdvisor = advisorFacultyIdSet(activeSections).has(f.id);
    const isInstitutionLeader = f.isHod || f.isPrincipal;
    if (required === 0 && !servesAsAdvisor && !isInstitutionLeader) {
      diagnostics.push({
        code: 'FACULTY_UNASSIGNED',
        message: `Faculty "${f.name}" is not eligible for any subject and will receive no teaching sessions.`,
        sectionIds: [],
        subjectIds: [],
        facultyIds: [f.id],
        suggestions: [
          'Assign this faculty member to a subject pool in the Faculty page.',
        ],
      });
    }

      if (required > weeklyCap) {
      diagnostics.push({
        code: 'FACULTY_CAPACITY_EXCEEDED',
        message: `Faculty "${f.name}" requires ${required} periods weekly but capacity is ${weeklyCap}.`,
        sectionIds: [],
        subjectIds: [],
        facultyIds: [f.id],
        suggestions: [
          'Add another eligible faculty member.',
          'Reduce required sessions.',
          'Raise the faculty weekly cap.',
        ],
      });
    }

    // Phase 3: rank-band load limits (H19-H20).
    if (input.rankBands && input.rankBands.length > 0) {
      const band = input.rankBands.find((b) => b.rank === f.rank);
      if (band) {
        const min = band.minPeriodsPerWeek;
        const max = band.maxPeriodsPerWeek;
        if (min !== null && min !== undefined && required < min) {
          diagnostics.push({
            code: 'FACULTY_UNDERLOAD',
            message: `Faculty "${f.name}" (rank ${f.rank}) is allotted ${required} periods but the ${f.rank} band requires at least ${min} periods per week.`,
            sectionIds: [],
            subjectIds: [],
            facultyIds: [f.id],
            suggestions: [
              'Add more sections teaching this faculty\'s subjects.',
              'Widen the rank band range.',
            ],
          });
        }
        if (max !== null && max !== undefined && required > max) {
          diagnostics.push({
            code: 'FACULTY_OVERLOAD',
            message: `Faculty "${f.name}" (rank ${f.rank}) is allotted ${required} periods but the ${f.rank} band caps at ${max} periods per week.`,
            sectionIds: [],
            subjectIds: [],
            facultyIds: [f.id],
            suggestions: [
              'Remove some sections from this faculty\'s subject pool.',
              'Widen the rank band range.',
            ],
          });
        }
      }
    }

    // Phase 3: cadence infeasibility check (H18) — applies to ALL faculty
    // when cadence is enforced; the first-period ban only narrows the window.
    if (input.enforceCadence && input.firstTeachingSlotByDay && input.gridSlotsPerDay) {
      const cadenceRequired = required;
      const safePerDay = isFirstPeriodBanned(f, advisorFacultyIdSet(sections)) ? perDaySafe : input.gridSlotsPerDay;
      const maxWithCadence = days * Math.ceil(safePerDay / 2);
      if (cadenceRequired > maxWithCadence) {
        diagnostics.push({
          code: 'FACULTY_CADENCE_INFEASIBLE',
          message: `Faculty "${f.name}" requires ${cadenceRequired} periods, but with cadence enforcement (≥1 free period between classes) only ${maxWithCadence} periods fit across ${days} days (capacity ${maxWithCadence}).`,
          sectionIds: [],
          subjectIds: [],
          facultyIds: [f.id],
          suggestions: [
            'Reduce required sessions.',
            'Disable first-period ban.',
            'Increase periods per day.',
          ],
        });
      }
    }
  }

  // Physical room inventory preflight
  const deptRooms = (input.rooms ?? []).filter(
    (r) => r.active && (!r.departmentId || r.departmentId === department.id),
  );
  if (deptRooms.length > 0) {
    const theoryRooms = deptRooms.filter((r) => r.type === 'THEORY' || r.type === 'GENERAL');
    const labRooms = deptRooms.filter((r) => r.type === 'LAB' || r.type === 'GENERAL');
    const hasLabSubjects = subjects.some((s) => s.active && s.type === 'LAB');

    if (activeSections.length > theoryRooms.length && theoryRooms.length > 0) {
      diagnostics.push({
        code: 'ROOM_CONCURRENCY_SHORTAGE',
        message: `Department has ${activeSections.length} sections but only ${theoryRooms.length} classroom(s). Some concurrent periods will remain unassigned to physical classrooms.`,
        sectionIds: activeSections.map((s) => s.id),
        subjectIds: [],
        facultyIds: [],
        suggestions: [
          'Add more classrooms in the Rooms & Labs page if all sections need dedicated rooms.',
          'Or proceed: available classrooms will be assigned first without blocking schedule generation.',
        ],
      });
    }

    if (hasLabSubjects && labRooms.length === 0) {
      diagnostics.push({
        code: 'ROOM_LAB_MISSING',
        message: 'Department has laboratory subjects, but no laboratory or general rooms are configured.',
        sectionIds: [],
        subjectIds: subjects.filter((s) => s.active && s.type === 'LAB').map((s) => s.id),
        facultyIds: [],
        suggestions: ['Add laboratory rooms in the Rooms & Labs page to enable lab space allocation.'],
      });
    }

    const maxTheoryCap = Math.max(0, ...theoryRooms.map((r) => r.capacity));
    for (const section of activeSections) {
      if (maxTheoryCap > 0 && section.studentCount > maxTheoryCap) {
        diagnostics.push({
          code: 'ROOM_CAPACITY_DEFICIT',
          message: `Section "${section.name}" has ${section.studentCount} students, exceeding largest classroom capacity (${maxTheoryCap}).`,
          sectionIds: [section.id],
          subjectIds: [],
          facultyIds: [],
          suggestions: [
            'Increase classroom capacities in Rooms & Labs.',
            'Or proceed: best-fit rooms will be allocated.',
          ],
        });
      }
    }
  }

  const verdict: FeasibilityResult['verdict'] =
    diagnostics.some((d) => !WARNING_CODES.has(d.code)) ? 'IMPOSSIBLE_OR_INVALID' : 'READY';
  return { verdict, configValidation, sectionReports, facultyReports, diagnostics };
}
