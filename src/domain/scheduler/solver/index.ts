import type {
  Department,
  ElectiveGroup,
  Faculty,
  FixedSession,
  GenerationDiagnostic,
  GenerationMetrics,
  Section,
  Subject,
  TeachingAllotment,
  TimetableEntry,
} from '../../models';
import { advisorFacultyIdSet, isFirstPeriodBanned } from '../../models';
import { generateId } from '../../models/ids';
import { OccupancyIndex } from '../occupancy';
import { createSeededRng } from '../seeded-rng';
import { expandRequirements } from '../session-expansion';
import type { SessionUnit } from '../session-expansion';
import { scoreCandidatePlacement } from '../scoring';
import { gridSlotForTeaching } from '../grid-layout';
import type { GridLayout } from '../grid-layout';

export interface SolverPolicy {
  /** H18: enforce at least one free period between consecutive classes per faculty per day. */
  enforceCadence?: boolean;
  /** H21: enforce no first-period classes for advisors/HODs/principals. */
  enforceFirstPeriodBans?: boolean;
  /** H19-H20: enforce rank-based load bands. */
  enforceRankBands?: boolean;
  /** Whether a break column counts as satisfying the cadence gap. */
  breakSatisfiesGap?: boolean;
  /** H22: enforce per-faculty daily load limits (maxPeriodsPerDay). */
  enforceDailyLoadLimit?: boolean;
  /** H02: allotment rows bind (section, subject) sessions to the allotted faculty/hours. */
  enforceAllotment?: boolean;
  /** §7.5: theory sessions use the section homeroom when binding is FIXED_HOMEROOM. */
  enforceHomeroom?: boolean;
}

export interface SolverInput {
  department: Department;
  sections: Section[];
  subjects: Subject[];
  faculty: Faculty[];
  seed: number;
  maxDurationMs: number;
  maxExploredNodes: number;
  /** Optional cap on same-subject sessions per section per day. */
  maxSessionsPerSubjectPerDay: number | null;
  /** Optional cap on lab blocks per section per day. */
  maxLabSessionsPerSectionPerDay: number | null;
  rooms: import('../../models').Room[];
  /**
   * Breaks in GRID coordinates (see `toGridBreaks`): all-day break columns
   * plus day-specific overlays already mapped through inserted columns.
   */
  breaks: import('../../models').Break[];
  /** Total grid columns per day, including all-day break columns. */
  gridSlotsPerDay: number;
  /** Phase 3: scheduling policy flags. */
  policy?: SolverPolicy;
  /** Phase 3: first teaching slot per day (grid coordinate, accounting for break columns). */
  firstTeachingSlotByDay: number[];
  /** Phase 3: set of grid columns that are break columns. */
  breakColumns: Set<number>;
  /** Phase 4: carried faculty occupancy from previous branches (prevents double-booking). */
  carriedFacultyOccupancy?: Map<string, Set<number>>;
  /** H02: primary allotment faculty binding per (section, subject). */
  allotments?: TeachingAllotment[];
  /** H03/H04: CDC fixed sessions pre-loaded into occupancy before search. */
  fixedSessions?: FixedSession[];
  /** H11-H14: elective groups placed once per group slot before/inside search. */
  electiveGroups?: ElectiveGroup[];
  /** Teaching→grid layout for converting stored teaching-coordinate positions (CDC/electives). */
  layout?: GridLayout;
  /** H23: final-year sections that may receive FREE_CLASS entries in rooms vacated by labs. */
  finalYearSectionIds?: Set<string>;
}

export interface ElectivePlacement {
  groupId: string;
  dayIndex: number;
  startPeriod: number;
  entryIds: string[];
}

export interface CancellationToken {
  isCancelled(): boolean;
}

export class BudgetExceededError extends Error {
  readonly kind: 'TIMEOUT' | 'NODES';
  constructor(kind: 'TIMEOUT' | 'NODES') {
    super(kind === 'TIMEOUT' ? 'Search duration budget exceeded.' : 'Search node budget exceeded.');
    this.kind = kind;
  }
}

export interface SolverOutput {
  status: 'COMPLETED' | 'IMPOSSIBLE' | 'TIMEOUT' | 'CANCELLED';
  entries: TimetableEntry[] | null;
  metrics: GenerationMetrics;
  diagnostics: GenerationDiagnostic[];
  /** CDC sessions pre-loaded before search (mirrored into GenerationMetadata by the engine). */
  fixedSessionsApplied?: number;
  /** Elective entries placed (options x days x positions). */
  electiveSlotsPlaced?: number;
  electivePlacements?: ElectivePlacement[];
}

interface Candidate {
  dayIndex: number;
  startPeriod: number;
  facultyId: string;
  score: number;
}

const DAY_MS = 0;

/**
 * Constraint-based backtracking scheduler (§10, §76).
 * Controlled mutation with explicit rollback; occupancy index gives ~O(1) slot checks.
 */
export function solveSchedule(
  input: SolverInput,
  cancellation: CancellationToken,
): SolverOutput {
  const start = Date.now();
  void start; // retained for metrics/debugging below
  const advisorIds = advisorFacultyIdSet(input.sections);
  const electiveSubjectIds = new Set<string>();
  for (const g of input.electiveGroups ?? []) {
    for (const o of g.options) electiveSubjectIds.add(o.subjectId);
  }
  const expanded = expandRequirements({
    sections: input.sections,
    subjects: input.subjects,
    allotments: input.allotments,
    fixedSessions: input.fixedSessions,
    electiveSubjectIds: electiveSubjectIds.size > 0 ? electiveSubjectIds : undefined,
  });
  // Section-major ordering: finish one section (labs first) before the next.
  // Sections only interact through shared faculty, so this converts the search
  // into sequential near-independent sub-problems — critical for tightly
  // packed (fully-occupied) timetables where global lab-first ordering thrashes.
  const expandedUnits = expanded.units;
  const sessions: SessionUnit[] = [...expandedUnits].sort((a, b) =>
    a.sectionId !== b.sectionId
      ? a.sectionId < b.sectionId
        ? -1
        : 1
      : a.durationPeriods !== b.durationPeriods
        ? b.durationPeriods - a.durationPeriods
        : a.subjectId !== b.subjectId
          ? a.subjectId < b.subjectId
            ? -1
            : 1
          : a.sessionIndex - b.sessionIndex,
  );
  const facultyById = new Map(input.faculty.map((f) => [f.id, f]));

  const metrics: GenerationMetrics = {
    durationMs: 0,
    preprocessingMs: 0,
    searchMs: 0,
    exploredNodes: 0,
    backtrackCount: 0,
    candidateEvaluations: 0,
    sessionsScheduled: 0,
    finalScore: null,
    seed: input.seed,
  };

  const diagnostics: GenerationDiagnostic[] = [];

  // Pre-check: any session with zero eligible faculty is unschedulable.
  for (const s of sessions) {
    if (s.eligibleFacultyIds.length === 0) {
      diagnostics.push({
        code: 'SESSION_NO_FACULTY',
        message: `Session "${s.id}" has no eligible faculty.`,
        sectionIds: [s.sectionId],
        subjectIds: [s.subjectId],
        facultyIds: [],
        suggestions: ['Assign eligible faculty to this subject.'],
      });
    }
  }

  // Grid coordinates throughout: entries, candidates and occupancy all index
  // break columns as ordinary slots that `breakWithinLimits` forbids.
  const periodsPerDay = input.gridSlotsPerDay;
  const dayCount = input.department.workingDays.length;

  /**
   * Grid slots blocked by breaks, per day. Precomputed once so MRV counting
   * and candidate generation skip unteachable starts instead of discovering
   * them one rejection at a time (critical for fully-packed split days,
   * where lunch starts would otherwise inflate feasibility counts and
   * mislead the most-constrained-first ordering).
   */
  const blockedByDay: Array<Set<number>> = Array.from({ length: dayCount }, () => new Set<number>());
  for (const b of input.breaks) {
    const duration = Math.max(1, b.durationPeriods);
    for (let day = 0; day < dayCount; day++) {
      if (b.dayIndex !== null && b.dayIndex !== day) continue;
      for (let p = b.startPeriod; p < b.startPeriod + duration; p++) {
        if (p >= 0 && p < periodsPerDay) blockedByDay[day].add(p);
      }
    }
  }
  const rangeHitsBreak = (day: number, start: number, duration: number): boolean => {
    const blocked = blockedByDay[day];
    if (!blocked) return false;
    for (let p = start; p < start + duration; p++) {
      if (blocked.has(p)) return true;
    }
    return false;
  };
  const maxSessionsPerSubjectPerDay = input.maxSessionsPerSubjectPerDay ?? null;
  const maxLabSessionsPerSectionPerDay = input.maxLabSessionsPerSectionPerDay ?? null;
  const occupancy = new OccupancyIndex();
  if (input.carriedFacultyOccupancy) {
    occupancy.seedCarriedFacultyOccupancy(input.carriedFacultyOccupancy);
  }
  const placed: TimetableEntry[] = [];
  const rollbacks: Array<() => void> = [];
  const rng = createSeededRng(input.seed);
  void rng; // reserved for seeded tie-breaking

  /**
   * Global (day, startPeriod) usage counts across all sections. Drives the
   * period-band balancing term in candidateScore so sessions spread evenly
   * across the day instead of piling into the first periods.
   */
  const periodUsageByDay: number[][] = Array.from({ length: dayCount }, () =>
    new Array<number>(Math.max(1, periodsPerDay)).fill(0),
  );
  function recordPeriodUsage(entry: TimetableEntry): void {
    const row = periodUsageByDay[entry.dayIndex];
    if (!row) return;
    for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
      if (p >= 0 && p < row.length) row[p]++;
    }
  }
  function unrecordPeriodUsage(entry: TimetableEntry): void {
    const row = periodUsageByDay[entry.dayIndex];
    if (!row) return;
    for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
      if (p >= 0 && p < row.length) row[p] = Math.max(0, row[p] - 1);
    }
  }

  /**
   * Total periods currently assigned to each faculty member. Drives the
   * load-balancing term in candidateScore so all eligible faculty share the
   * workload fairly rather than a few teachers absorbing everything.
   */
  const facultyLoad = new Map<string, number>();
  for (const f of input.faculty) facultyLoad.set(f.id, 0);
  function recordFacultyLoad(entry: TimetableEntry): void {
    facultyLoad.set(entry.facultyId, (facultyLoad.get(entry.facultyId) ?? 0) + entry.durationPeriods);
  }
  function unrecordFacultyLoad(entry: TimetableEntry): void {
    facultyLoad.set(entry.facultyId, Math.max(0, (facultyLoad.get(entry.facultyId) ?? 0) - entry.durationPeriods));
  }
  const deadline = start + input.maxDurationMs;

  const checkCancellationAndBudget = (): void => {
    metrics.exploredNodes++;
    if (cancellation.isCancelled()) {
      throw new CancellationSignal();
    }
    if (metrics.exploredNodes > input.maxExploredNodes) {
      throw new BudgetExceededError('NODES');
    }
    if ((metrics.exploredNodes & 0x3ff) === 0 && Date.now() > deadline) {
      throw new BudgetExceededError('TIMEOUT');
    }
  };

  const searchStart = Date.now();

  /**
   * MRV (minimum remaining values) dynamic ordering (§7/§77): among the next
   * MRV_WINDOW unscheduled sessions, place the one with the fewest feasible
   * placements first. Critical for tightly packed schedules where static
   * ordering thrashes. A count of 0 prunes the branch immediately.
   */
  const MRV_WINDOW = 24;
  const MRV_COUNT_CAP = 32;

  const firstSlotFor = (day: number): number => input.firstTeachingSlotByDay[day] ?? input.firstTeachingSlotByDay[0] ?? 0;
  const isBannedAt = (f: Faculty, day: number, p: number): boolean =>
    input.policy?.enforceFirstPeriodBans === true && isFirstPeriodBanned(f, advisorIds) && p === firstSlotFor(day);

  function countFeasiblePlacements(session: SessionUnit): number {
    let count = 0;
    for (let day = 0; day < dayCount && count < MRV_COUNT_CAP; day++) {
      if (maxSessionsPerSubjectPerDay !== null) {
        let sameDay = 0;
        for (const e of placed) {
          if (e.sectionId === session.sectionId && e.subjectId === session.subjectId && e.dayIndex === day) sameDay++;
        }
        if (sameDay >= maxSessionsPerSubjectPerDay) continue;
      }
      const maxStart = periodsPerDay - session.durationPeriods;
      for (let p = 0; p <= maxStart && count < MRV_COUNT_CAP; p++) {
        if (rangeHitsBreak(day, p, session.durationPeriods)) continue;
        const periods: number[] = [];
        for (let q = p; q < p + session.durationPeriods; q++) periods.push(q);
        if (!occupancy.isSectionFree(session.sectionId, day, periods)) continue;
        for (const fid of session.eligibleFacultyIds) {
          const f = facultyById.get(fid);
          if (!f?.active) continue;
          if (!occupancy.isFacultyFree(fid, day, periods)) continue;
          // Phase 3: cadence check (H18) - gap between consecutive classes
          if (input.policy?.enforceCadence && !occupancy.isCadenceSatisfied(fid, day, p, session.durationPeriods, input.breakColumns)) {
            continue;
          }
          // Phase 3: first-period ban (H21)
          if (isBannedAt(f, day, p)) {
            continue;
          }
          if (f.availability.length > 0) {
            const dayWindows = f.availability.filter((w) => w.dayIndex === day);
            if (dayWindows.length === 0) continue;
            let withinAvail = true;
            for (let q = p; q < p + session.durationPeriods; q++) {
              if (!dayWindows.some((w) => q >= w.startPeriod && q < w.startPeriod + w.durationPeriods)) {
                withinAvail = false;
                break;
              }
            }
            if (!withinAvail) continue;
          }
          // Phase 3: daily load limit (H22) — faculty must not exceed maxPeriodsPerDay.
          if (input.policy?.enforceDailyLoadLimit && f.maxPeriodsPerDay !== null) {
            let load = 0;
            for (const e of placed) {
              if (e.facultyId === fid && e.dayIndex === day) load += e.durationPeriods;
            }
            load += session.durationPeriods;
            if (load > f.maxPeriodsPerDay) continue;
          }
          count++;
          if (count >= MRV_COUNT_CAP) break;
        }
      }
    }
    return count;
  }

  function pickSessionIndex(from: number): number {
    let best = from;
    let bestCount = Number.POSITIVE_INFINITY;
    const end = Math.min(searchOrder.length, from + MRV_WINDOW);
    for (let j = from; j < end; j++) {
      const c = countFeasiblePlacements(searchOrder[j]);
      if (c === 0) return j; // dead end — fail fast
      if (c < bestCount) {
        bestCount = c;
        best = j;
      }
    }
    return best;
  }

  /** Recursive backtracking over remaining sessions (most-constrained first). */
  
  const sectionById = new Map(input.sections.map(s => [s.id, s]));
  const subjectById = new Map(input.subjects.map(s => [s.id, s]));

  function breakWithinLimits(entry: TimetableEntry): boolean {
    const eStart = entry.startPeriod;
    const eEnd = entry.startPeriod + entry.durationPeriods;
    for (const b of input.breaks) {
      if (b.dayIndex !== null && b.dayIndex !== entry.dayIndex) continue;
      const bStart = b.startPeriod;
      const bEnd = b.startPeriod + b.durationPeriods;
      if (Math.max(bStart, eStart) < Math.min(bEnd, eEnd)) return false;
    }
    return true;
  }

  // Pre-filter rooms for this department
  const deptRooms = (input.rooms || []).filter(
    (r) => r.active && (!r.departmentId || r.departmentId === input.department.id),
  );
  const theoryRooms = deptRooms.filter((r) => r.type === 'THEORY' || r.type === 'GENERAL');
  const labRooms = deptRooms.filter((r) => r.type === 'LAB' || r.type === 'GENERAL');
  const roomById = new Map(deptRooms.map((r) => [r.id, r]));
  const totalSectionsCount = input.sections.length;

  function assignRoom(entry: TimetableEntry): string | null | false {
    if (deptRooms.length === 0) return null;
    const section = sectionById.get(entry.sectionId);
    const subject = subjectById.get(entry.subjectId);
    if (!section || !subject) return null;

    const availablePool = subject.type === 'LAB' ? labRooms : theoryRooms;
    // If no rooms exist of this type in the department inventory, physical room assignment is unconstrained
    if (availablePool.length === 0) return null;

    const periods: number[] = [];
    for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) periods.push(p);

    // Homeroom binding (H25): theory sessions of a FIXED_HOMEROOM section
    // must use that room when capacity allows; report unplaceable rather
    // than wandering into another classroom.
    const isLab = subject.type === 'LAB';
    const requiredCapacity = isLab && entry.batchIds && entry.batchIds.length > 0
      ? (() => {
          const batches = section.labBatches ?? [];
          const byId = new Map(batches.map((b) => [b.id, b.studentCount]));
          const part = entry.batchIds!.reduce((acc, bid) => acc + (byId.get(bid) ?? 0), 0);
          return part > 0 ? part : section.studentCount;
        })()
      : section.studentCount;
    let pool = availablePool;
    if (!isLab && input.policy?.enforceHomeroom && section.roomBindingMode === 'FIXED_HOMEROOM' && section.roomId) {
      const home = roomById.get(section.roomId);
      if (home && home.capacity >= requiredCapacity) {
        pool = [home];
      }
    } else if (subject.preferredRoomIds && subject.preferredRoomIds.length > 0) {
      const pref = availablePool.filter((r) => subject.preferredRoomIds!.includes(r.id));
      if (pref.length > 0) pool = pref;
    }
    // Filter rooms by capacity and occupancy
    let eligibleRooms = pool.filter(
      (r) => r.capacity >= requiredCapacity && occupancy.isRoomFree(r.id, entry.dayIndex, periods),
    );

    // If no room with exact/sufficient capacity is free, but rooms of that type are free, use largest available
    if (eligibleRooms.length === 0) {
      eligibleRooms = pool.filter((r) => occupancy.isRoomFree(r.id, entry.dayIndex, periods));
    }

    if (eligibleRooms.length === 0) {
      // If the department has enough rooms of this type to host all concurrent sections,
      // require collision-free placement and backtrack to find a non-conflicting time slot.
      const minRequiredRooms =
        subject.type === 'LAB'
          ? Math.min(totalSectionsCount, input.subjects.filter((s) => s.type === 'LAB').length)
          : totalSectionsCount;

      if (availablePool.length >= minRequiredRooms) {
        return false; // Backtrack to find a free room slot
      }
      if (isLab && availablePool.length > 0) {
        // H27: labs never degrade to an unassigned room when lab rooms exist.
        return false;
      }
      // If there are fewer physical rooms than concurrent sections, it is mathematically impossible
      // for every section to have a dedicated room at the same time. Fall back gracefully to unassigned.
      return null;
    }

    // Pick best room: prefer exact type match, then closest capacity
    eligibleRooms.sort((a, b) => {
      if (a.type !== b.type) {
        if (a.type === subject.type) return -1;
        if (b.type === subject.type) return 1;
      }
      return a.capacity - b.capacity;
    });

    return eligibleRooms[0].id;
  }

  /** Recursive backtracking over remaining sessions (most-constrained first). */
  function backtrack(index: number): boolean {
    if (index >= searchOrder.length) return true;
    checkCancellationAndBudget();

    const pick = pickSessionIndex(index);
    const session = searchOrder[pick];
    // Bring the chosen session to the current position; restore after recursion.
    searchOrder[pick] = searchOrder[index];
    searchOrder[index] = session;

    const candidates = generateCandidates(session);
    for (const candidate of candidates) {
      metrics.candidateEvaluations++;
      checkCancellationAndBudget();

      const entry: TimetableEntry = {
        id: generateId('entry'),
        sectionId: session.sectionId,
        subjectId: session.subjectId,
        facultyId: candidate.facultyId,
        dayIndex: candidate.dayIndex,
        startPeriod: candidate.startPeriod,
        durationPeriods: session.durationPeriods,
        roomId: null,
        source: 'GENERATED',
        revision: 0,
        batchIds: session.batchIds,
        labInstructorId: session.labInstructorIds && session.labInstructorIds.length > 0 ? pickLabInstructor(session, candidate.facultyId, { dayIndex: candidate.dayIndex, startPeriod: candidate.startPeriod }) : undefined,
        kind: session.durationPeriods > 1 ? 'LAB_BATCH' : (subjectById.get(session.subjectId)?.isElective ? 'ELECTIVE' : 'CLASS'),
        priorityTier: session.durationPeriods > 1 ? 'LAB' : 'CLASS',
        isFixed: false,
      };
      const periods = occupiedPeriods(entry);
      if (!occupancy.isSectionFree(entry.sectionId, entry.dayIndex, periods)) continue;
      if (!occupancy.isFacultyFree(entry.facultyId, entry.dayIndex, periods)) continue;
      if (!facultyWithinLimits(entry)) continue;
      if (!subjectPerDayWithinLimits(entry)) continue;
      if (!labPerDayWithinLimits(entry)) continue;
      if (!breakWithinLimits(entry)) continue;
      // Phase 3: daily load limit (H22) — faculty must not exceed maxPeriodsPerDay.
      if (input.policy?.enforceDailyLoadLimit) {
        const f = facultyById.get(entry.facultyId);
        if (f?.maxPeriodsPerDay != null) {
          let load = 0;
          for (const e of placed) {
            if (e.facultyId === entry.facultyId && e.dayIndex === entry.dayIndex) load += e.durationPeriods;
          }
          load += entry.durationPeriods;
          if (load > f.maxPeriodsPerDay) continue;
        }
      }
      if (deptRooms.length > 0) {
        const roomId = assignRoom(entry);
        if (roomId === false) continue;
        entry.roomId = roomId;
      }


      // Apply + propagate. For PARALLEL batched labs the session unit covers
      // all batches in one block; emit one entry per batch row (distinct
      // batchIds, own instructor/room attempt) sharing slot/faculty/section.
      const siblings: TimetableEntry[] = [];
      if (session.perBatchEntries && entry.batchIds && entry.batchIds.length > 1) {
        for (const bid of entry.batchIds.slice(1)) {
          siblings.push({ ...entry, id: generateId('entry'), batchIds: [bid] });
        }
      }
      // Apply + propagate
      placed.push(entry);
      rollbacks.push(occupancy.apply(entry));
      recordLabUsage(entry);
      recordPeriodUsage(entry);
      recordFacultyLoad(entry);
      const siblingRollbacks: Array<() => void> = [];
      for (const sib of siblings) {
        placed.push(sib);
        siblingRollbacks.push(occupancy.apply(sib));
        recordLabUsage(sib);
        recordFacultyLoad(sib);
      }

      if (backtrack(index + 1)) return true;

      // Rollback
      for (const sib of siblings) {
        unrecordFacultyLoad(sib);
        unrecordLabUsage(sib);
      }
      for (let k = siblingRollbacks.length - 1; k >= 0; k--) siblingRollbacks[k]();
      for (let k = 0; k < siblings.length; k++) placed.pop();
      unrecordFacultyLoad(entry);
      unrecordPeriodUsage(entry);
      unrecordLabUsage(entry);
      rollbacks.pop()!();
      placed.pop();
      metrics.backtrackCount++;
    }

    // Restore ordering
    searchOrder[index] = searchOrder[pick];
    searchOrder[pick] = session;
    return false;
  }

  /** Re-select most constrained remaining session each step (dynamic ordering). */
  const searchOrder: SessionUnit[] = sessions;

  function generateCandidates(session: SessionUnit): Candidate[] {
    const candidates: Candidate[] = [];
    for (let day = 0; day < dayCount; day++) {
      const maxStart = periodsPerDay - session.durationPeriods;
      for (let p = 0; p <= maxStart; p++) {
        if (rangeHitsBreak(day, p, session.durationPeriods)) continue;
        const periods: number[] = [];
        for (let q = p; q < p + session.durationPeriods; q++) periods.push(q);
        if (!occupancy.isSectionFree(session.sectionId, day, periods)) continue;

        for (const fid of session.eligibleFacultyIds) {
          const f = facultyById.get(fid);
          if (!f?.active) continue;
          if (!occupancy.isFacultyFree(fid, day, periods)) continue;
          // Phase 3: cadence check (H18)
          if (input.policy?.enforceCadence && !occupancy.isCadenceSatisfied(fid, day, p, session.durationPeriods, input.breakColumns)) {
            continue;
          }
          // Phase 3: first-period ban (H21)
          if (isBannedAt(f, day, p)) {
            continue;
          }
          if (f.availability.length > 0) {
            const dayWindows = f.availability.filter((w) => w.dayIndex === day);
            if (dayWindows.length === 0) continue;
            let withinAvail = true;
            for (let q = p; q < p + session.durationPeriods; q++) {
              if (!dayWindows.some((w) => q >= w.startPeriod && q < w.startPeriod + w.durationPeriods)) {
                withinAvail = false;
                break;
              }
            }
            if (!withinAvail) continue;
          }
          // Phase 3: daily load limit (H22) — faculty must not exceed maxPeriodsPerDay.
          if (input.policy?.enforceDailyLoadLimit && f.maxPeriodsPerDay !== null) {
            let load = 0;
            for (const e of placed) {
              if (e.facultyId === fid && e.dayIndex === day) load += e.durationPeriods;
            }
            load += session.durationPeriods;
            if (load > f.maxPeriodsPerDay) continue;
          }
          candidates.push({
            dayIndex: day,
            startPeriod: p,
            facultyId: fid,
            score: 0,
          });
        }
      }
    }
    // Deterministic heuristic ordering: soft score, day/period, faculty stability.
    candidates.sort((a, b) => {
      const sa = candidateScore(session, a);
      const sb = candidateScore(session, b);
      if (sa !== sb) return sb - sa;
      if (a.dayIndex !== b.dayIndex) return a.dayIndex - b.dayIndex;
      if (a.startPeriod !== b.startPeriod) return a.startPeriod - b.startPeriod;
      return a.facultyId < b.facultyId ? -1 : 1;
    });
    return candidates;
  }

  function candidateScore(session: SessionUnit, c: Candidate): number {
    const pseudo: TimetableEntry = {
      id: 'pseudo',
      sectionId: session.sectionId,
      subjectId: session.subjectId,
      facultyId: c.facultyId, roomId: null,
      dayIndex: c.dayIndex,
      startPeriod: c.startPeriod,
      durationPeriods: session.durationPeriods,
      source: 'GENERATED',
      revision: 0,
    };
    let score = scoreCandidatePlacement(pseudo, placed, periodsPerDay);
    // Period-band balancing: strongly prefer periods with the fewest
    // assignments across ALL sections. Without this the greedy search fills
    // early periods first and leaves the last period of the day empty for
    // every section (observed: P7 unused across the entire timetable).
    const periodUsage = periodUsageByDay[c.dayIndex]?.[c.startPeriod] ?? 0;
    score -= periodUsage * 1.2;
    // Spread faculty load: strongly prefer the least-loaded eligible faculty
    // so all teachers get a fair share instead of a few being overloaded.
    const load = facultyLoad.get(c.facultyId) ?? 0;
    score -= load * 2;
    // Prefer distributing same-subject sessions across days.
    const sameDayCount = placed.filter(
      (e) => e.sectionId === session.sectionId && e.subjectId === session.subjectId && e.dayIndex === c.dayIndex,
    ).length;
    score -= sameDayCount * 0.8;
    // Pack each section's classes into compact day blocks. The old load
    // penalty favored the emptiest day, opening new days even when a class
    // could extend an existing run. That spread sessions thinly and created
    // avoidable holes in otherwise schedulable timetables.
    const sectionDayPeriods = new Set<number>();
    let sectionUsesAnotherDay = false;
    for (const e of placed) {
      if (e.sectionId !== session.sectionId) continue;
      if (e.dayIndex !== c.dayIndex) {
        sectionUsesAnotherDay = true;
        continue;
      }
      for (let p = e.startPeriod; p < e.startPeriod + e.durationPeriods; p++) {
        if (!input.breakColumns.has(p)) sectionDayPeriods.add(p);
      }
    }
    if (sectionDayPeriods.size === 0) {
      if (sectionUsesAnotherDay) score -= 2;
    } else {
      const before = sectionDayPeriods.size;
      for (let p = c.startPeriod; p < c.startPeriod + session.durationPeriods; p++) {
        if (!input.breakColumns.has(p)) sectionDayPeriods.add(p);
      }
      const first = Math.min(...sectionDayPeriods);
      const last = Math.max(...sectionDayPeriods);
      let internalHoles = 0;
      for (let p = first; p <= last; p++) {
        if (!input.breakColumns.has(p) && !sectionDayPeriods.has(p)) internalHoles++;
      }
      score += (sectionDayPeriods.size - before) * 0.2;
      score -= internalHoles * 5;
      score += 1.5;
    }
    // Lab time-slot variety: penalize lab start-periods that are already
    // commonly used by other sections, so labs don't all sit at the same time.
    if (session.durationPeriods >= 2) {
      const usage = labStartPeriodUsage[c.dayIndex]?.[c.startPeriod] ?? 0;
      score -= usage * 1.5;
    }
    // Preferred-slot bonus: place sessions inside windows the faculty member
    // explicitly marked as preferred, when they declared any.
    const member = facultyById.get(c.facultyId);
    if (member && member.preferredSlots.length > 0) {
      const preferred = member.preferredSlots.some(
        (w) =>
          w.dayIndex === c.dayIndex &&
          c.startPeriod >= w.startPeriod &&
          c.startPeriod < w.startPeriod + w.durationPeriods,
      );
      if (preferred) score += 1.0;
    }
    return score;
  }

  /**
   * Per-(day, startPeriod) count of lab blocks currently placed across all
   * sections. Used to bias later lab placements toward less-used time slots,
   * giving lab start times visual variety across the grid.
   */
  const labStartPeriodUsage: number[][] = Array.from({ length: dayCount }, () =>
    new Array<number>(Math.max(1, periodsPerDay)).fill(0),
  );
  function recordLabUsage(entry: TimetableEntry): void {
    if (entry.durationPeriods < 2) return;
    labStartPeriodUsage[entry.dayIndex][entry.startPeriod] =
      (labStartPeriodUsage[entry.dayIndex]?.[entry.startPeriod] ?? 0) + 1;
  }
  function unrecordLabUsage(entry: TimetableEntry): void {
    if (entry.durationPeriods < 2) return;
    labStartPeriodUsage[entry.dayIndex][entry.startPeriod] = Math.max(
      0,
      (labStartPeriodUsage[entry.dayIndex]?.[entry.startPeriod] ?? 0) - 1,
    );
  }

  /** Optional soft cap: max sessions of one subject for a section per day (§S1 made bounded). */
  function subjectPerDayWithinLimits(entry: TimetableEntry): boolean {
    const cap = maxSessionsPerSubjectPerDay;
    if (cap === null) return true;
    let count = 0;
    for (const e of placed) {
      if (
        e.sectionId === entry.sectionId &&
        e.subjectId === entry.subjectId &&
        e.dayIndex === entry.dayIndex
      ) {
        count++;
        if (count >= cap) return false;
      }
    }
    return true;
  }

  /** Optional cap: max laboratory blocks for a section per day. */
  function labPerDayWithinLimits(entry: TimetableEntry): boolean {
    const cap = maxLabSessionsPerSectionPerDay;
    if (cap === null || entry.durationPeriods < 2) return true;
    let count = 0;
    for (const e of placed) {
      if (
        e.sectionId === entry.sectionId &&
        e.dayIndex === entry.dayIndex &&
        e.durationPeriods >= 2
      ) {
        count++;
        if (count >= cap) return false;
      }
    }
    return true;
  }

  function facultyWithinLimits(entry: TimetableEntry): boolean {
    const f = facultyById.get(entry.facultyId);
    if (!f) return false;
    // Declared availability windows are hard constraints during generation:
    // every period the entry spans must fall inside an availability block of
    // the matching day. Faculty with NO declared availability are unconstrained.
    if (f.availability.length > 0) {
      const dayWindows = f.availability.filter((w) => w.dayIndex === entry.dayIndex);
      if (dayWindows.length === 0) return false;
      for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
        if (!dayWindows.some((w) => p >= w.startPeriod && p < w.startPeriod + w.durationPeriods)) {
          return false;
        }
      }
    }
    if (f.maxPeriodsPerWeek !== null) {
      let load = 0;
      for (const e of placed) {
        if (e.facultyId === f.id) load += e.durationPeriods;
      }
      if (load + entry.durationPeriods > f.maxPeriodsPerWeek) return false;
    }
    if (f.maxPeriodsPerDay !== null) {
      let load = 0;
      for (const e of placed) {
        if (e.facultyId === f.id && e.dayIndex === entry.dayIndex) {
          load += e.durationPeriods;
        }
      }
      if (load + entry.durationPeriods > f.maxPeriodsPerDay) return false;
    }
    return true;
  }

  /** Pick a lab instructor for a batch lab session. Prefer one who is free for the whole block. */
  function pickLabInstructor(session: SessionUnit, teacherId: string, candidate: { dayIndex?: number; startPeriod?: number }): string | null {
    const instructors = session.labInstructorIds ?? [];
    if (instructors.length === 0) return null;
    const duration = session.durationPeriods;
    for (const instId of instructors) {
      const inst = facultyById.get(instId);
      if (!inst?.active) continue;
      if (instId === teacherId) continue;
      if (candidate.dayIndex === undefined || candidate.startPeriod === undefined) return instId;
      const periods: number[] = [];
      for (let p = candidate.startPeriod; p < candidate.startPeriod + duration; p++) periods.push(p);
      if (occupancy.isInstructorFree(instId, candidate.dayIndex, periods)) return instId;
    }
    return null;
  }

  function occupiedPeriods(entry: TimetableEntry): number[] {
    const out: number[] = [];
    for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
      out.push(p);
    }
    return out;
  }

  class CancellationSignal extends Error {}

  // --- Fixed-input pre-placement (CDC tier 1, electives tier 2) -----------
  // These entries occupy slots BEFORE the backtracking search so movement is
  // impossible (H03) and elective positions are honoured. If any placement
  // collides we keep the entry anyway (it is institution-fixed input) and
  // report CDC_CONFLICT / ELECTIVE_OPTION_CONFLICT so the validator flags the
  // instance instead of silently dropping a mandated class.

  const electivePlacements: ElectivePlacement[] = [];
  let fixedSessionsApplied = 0;

  function teachingToGrid(layout: GridLayout | undefined, pos: number): number {
    if (!layout) return pos;
    const g = gridSlotForTeaching(layout, pos);
    return g >= 0 ? g : -1;
  }

  function placeFixedSessions(): GenerationDiagnostic[] {
    const diags: GenerationDiagnostic[] = [];
    const seenSection = new Map<string, string>();
    const seenFaculty = new Map<string, string>();
    for (const fs of input.fixedSessions ?? []) {
      const duration = Math.max(1, fs.durationPeriods);
      // Canonical stored form is a 0-based teaching index (imports convert
      // workbook 1-based periods at plan time). Legacy 1-based values from
      // pre-canonical imports are still tolerated: a value equal to
      // teachingPerDay can only be 1-based (the last period), so shift it;
      // smaller values are taken as already-canonical 0-based. This keeps
      // a legitimate period-2 (0-based 1) session from being shifted.
      const tpDay = input.layout?.teachingPerDay ?? periodsPerDay;
      const teachingStart = fs.startPeriod === tpDay && tpDay > 0 ? fs.startPeriod - 1 : fs.startPeriod;
      const gridStart = input.layout ? teachingToGrid(input.layout, teachingStart) : fs.startPeriod;
      if (gridStart < 0 || fs.dayIndex < 0 || fs.dayIndex >= dayCount) {
        diags.push({
          code: 'CDC_CONFLICT',
          message: `CDC fixed session for section "${fs.sectionId}" subject "${fs.subjectId}" cannot be placed (invalid day/period).`,
          sectionIds: [fs.sectionId], subjectIds: [fs.subjectId], facultyIds: [fs.facultyId],
          suggestions: ['Check the FixedClasses sheet: day must be a working day and period must be 1..periodsPerDay.'],
        });
        continue;
      }
      const entry: TimetableEntry = {
        id: generateId('entry'),
        sectionId: fs.sectionId,
        subjectId: fs.subjectId,
        facultyId: fs.facultyId,
        roomId: fs.roomId ?? null,
        dayIndex: fs.dayIndex,
        startPeriod: gridStart,
        durationPeriods: duration,
        source: 'GENERATED',
        revision: 0,
        batchIds: fs.batchIds,
        kind: 'CDC',
        priorityTier: 'CDC',
        isFixed: true,
      };
      const sectionKey = `${fs.sectionId}:${fs.dayIndex}:${gridStart}`;
      const facultyKey = `${fs.facultyId}:${fs.dayIndex}:${gridStart}`;
      if (seenSection.has(sectionKey) || seenFaculty.has(facultyKey)) {
        diags.push({
          code: 'CDC_CONFLICT',
          message: `CDC fixed sessions collide for section "${fs.sectionId}" / faculty "${fs.facultyId}" on day ${fs.dayIndex} at period ${gridStart + 1}.`,
          sectionIds: [fs.sectionId], subjectIds: [fs.subjectId], facultyIds: [fs.facultyId],
          suggestions: ['Resolve overlapping FixedClasses rows for the same section/day/period.'],
        });
      }
      seenSection.set(sectionKey, entry.id);
      seenFaculty.set(facultyKey, entry.id);
      placed.push(entry);
      rollbacks.push(occupancy.apply(entry));
      recordPeriodUsage(entry);
      recordFacultyLoad(entry);
      fixedSessionsApplied++;
    }
    return diags;
  }

  function placeElectives(): GenerationDiagnostic[] {
    const diags: GenerationDiagnostic[] = [];
    if (!input.electiveGroups || input.electiveGroups.length === 0) return diags;
    for (const group of input.electiveGroups) {
      const participating = new Set<string>(group.sectionsEligible ?? []);
      if (participating.size === 0) continue;
      const positions = (group.slotPositions ?? []).map((pos) => {
        // Canonical stored form is 0-based (imports convert workbook
        // 1-based positions at plan time). Legacy 1-based values are
        // tolerated only when they cannot be canonical: a position equal
        // to teachingPerDay exists solely as 1-based (the last period).
        const tp = input.layout?.teachingPerDay ?? periodsPerDay;
        return tp > 0 && pos === tp ? pos - 1 : pos;
      }).filter((p) => p >= 0);
      const gridPositions = positions
        .map((tp) => (input.layout ? teachingToGrid(input.layout, tp) : tp))
        .filter((g) => g >= 0);
      if (gridPositions.length === 0) continue;

      const optionEntries: TimetableEntry[] = [];
      for (let day = 0; day < dayCount; day++) {
        for (const gridStart of gridPositions) {
          if (rangeHitsBreak(day, gridStart, 1)) continue;
          const dayEntries: string[] = [];
          for (const option of group.options) {
            const entry: TimetableEntry = {
              id: generateId('entry'),
              sectionId: group.sectionsEligible[0],
              subjectId: option.subjectId,
              facultyId: option.facultyId,
              roomId: option.roomId ?? null,
              dayIndex: day,
              startPeriod: gridStart,
              durationPeriods: 1,
              source: 'GENERATED',
              revision: 0,
              kind: 'ELECTIVE',
              priorityTier: 'CLASS',
              isFixed: true,
              electiveGroupId: group.id,
              electiveOptionId: option.id,
            };
            const periods = [gridStart];
            if (!occupancy.isFacultyFree(entry.facultyId, day, periods) || !occupancy.isRoomFree(entry.roomId ?? '', day, periods)) {
              diags.push({
                code: 'ELECTIVE_OPTION_CONFLICT',
                message: `Elective option "${option.id}" of group "${group.name}" collides on day ${day} at period ${gridStart + 1}.`,
                sectionIds: [...participating], subjectIds: [option.subjectId], facultyIds: [option.facultyId],
                suggestions: ['Give each elective option a distinct faculty and room at every group slot.'],
              });
              continue;
            }
            placed.push(entry);
            rollbacks.push(occupancy.apply(entry));
            recordPeriodUsage(entry);
            recordFacultyLoad(entry);
            dayEntries.push(entry.id);
            optionEntries.push(entry);
          }
          // Block every participating section for the whole elective slot so
          // no ordinary class is scheduled there (H12).
          for (const sid of participating) {
            occupancy.blockSectionSlot(sid, day, [gridStart]);
          }
          electivePlacements.push({ groupId: group.id, dayIndex: day, startPeriod: gridStart, entryIds: dayEntries });
        }
      }
      void optionEntries;
    }
    return diags;
  }

  try {
    const preDiags = [...placeFixedSessions(), ...placeElectives()];
    if (preDiags.length > 0) diagnostics.push(...preDiags);
    const success = backtrack(0);
    metrics.searchMs = Date.now() - searchStart;
    if (!success) {
      return {
        status: 'IMPOSSIBLE',
        entries: null,
        metrics,
        diagnostics: [
          ...diagnostics,
          {
            code: 'NO_FEASIBLE_SCHEDULE',
            message:
              'No feasible schedule found: the search explored all placements without satisfying every hard constraint.',
            sectionIds: [],
            subjectIds: [],
            facultyIds: [],
            suggestions: [
              'Reduce required weekly sessions.',
              'Add more eligible faculty.',
              'Increase working days or periods per day.',
            ],
          },
        ],
      };
    }
    metrics.sessionsScheduled = placed.length;
    metrics.durationMs = Date.now() - start;
    return { status: 'COMPLETED', entries: placed, metrics, diagnostics, fixedSessionsApplied, electiveSlotsPlaced: electivePlacements.reduce((n, p) => n + p.entryIds.length, 0), electivePlacements };
  } catch (error) {
    metrics.searchMs = Date.now() - searchStart;
    metrics.durationMs = Date.now() - start;
    if (error instanceof CancellationSignal) {
      return { status: 'CANCELLED', entries: null, metrics, diagnostics: [] };
    }
    if (error instanceof BudgetExceededError) {
      diagnostics.push({
        code: error.kind === 'TIMEOUT' ? 'SEARCH_TIMEOUT' : 'SEARCH_NODE_LIMIT',
        message:
          error.kind === 'TIMEOUT'
            ? 'Search budget exhausted before proving feasibility (duration limit).'
            : 'Search budget exhausted before proving feasibility (node limit).',
        sectionIds: [],
        subjectIds: [],
        facultyIds: [],
        suggestions: [
          'Increase the search budget in generation settings.',
          'Simplify configuration (fewer shared faculty, fewer overlapping requirements).',
        ],
      });
      return { status: 'TIMEOUT', entries: null, metrics, diagnostics };
    }
    throw error;
  }
}

export { DAY_MS };
