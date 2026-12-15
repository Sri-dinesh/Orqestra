import { CONSTRAINT_VERSION, SCHEDULER_VERSION } from '../policies';
import { buildConfigurationSnapshot, hashString, stableStringify } from '../configuration/normalize';
import { validateTimetable } from '../validation/engine';
import { buildGridLayout, toGridBreaks, gridSlotForTeaching } from './grid-layout';
import { solveSchedule } from './solver';
import { improveSchedule } from './post-pass';
import { allocateFreeClasses } from './free-class';
import { scoreSchedule } from './scoring';
import { createDefaultSeed } from './seeded-rng';
import type { CancellationToken } from './solver';
import type {
  Department,
  Faculty,
  GenerationMetadata,
  GenerationResult,
  Section,
  Subject,
  Timetable,
  TimetableConfiguration,
} from '../models';
import { generateId } from '../models/ids';

export interface SchedulerRequest {
  department: Department;
  sections: Section[];
  subjects: Subject[];
  faculty: Faculty[];
  config: TimetableConfiguration;
  seed: number | null;
  maxDurationMs: number;
  maxExploredNodes: number;
  cancellation: CancellationToken;
  /** When generating for an institution with multiple branches, provides per-branch section/faculty maps. */
  branchId?: string;
  /** Institution-wide branches for cross-branch clash checking. Each key is a branch identifier and the value is the department configuration for that branch. */
  institutionBranches?: Record<string, { department: Department; sections: Section[]; subjects: Subject[]; faculty: Faculty[] }>;
  /** Phase 4: faculty occupancy carried from earlier branches in the same institution-wide run. */
  carriedFacultyOccupancy?: Map<string, Set<number>>;
}

/** Pure scheduler engine (§79). Knows nothing about React, stores, or the DOM. * Runs the solver, then the authoritative validator, then soft scoring. */
export function generateTimetable(request: SchedulerRequest): GenerationResult {
  const seed = request.seed ?? createDefaultSeed();

  // Teaching-coordinate breaks become grid-coordinate spans once, here, so
  // the solver, post-pass and validator all share one grid truth.
  const layout = buildGridLayout(request.config.periodsPerDay, request.config.breaks);
  const gridBreaks = toGridBreaks(layout, request.config.breaks, request.config.workingDays.length);

  const solverResult = solveSchedule(
    {
      department: request.department,
      sections: request.sections,
      subjects: request.subjects,
      faculty: request.faculty,
      seed,
      maxDurationMs: request.maxDurationMs,
      maxExploredNodes: request.maxExploredNodes,
      maxSessionsPerSubjectPerDay: request.config.generationSettings.maxSessionsPerSubjectPerDay ?? null,
      maxLabSessionsPerSectionPerDay: request.config.generationSettings.maxLabSessionsPerSectionPerDay ?? null,
      rooms: request.config.rooms,
      // Breaks are only avoided when the hard-constraint flag is on (§C25).
      breaks: request.config.hardConstraints.enforceBreaks ? gridBreaks : [],
      gridSlotsPerDay: layout.gridSlotsPerDay,
      // Phase 3: first teaching slot per day and break columns for cadence/first-period checks.
      firstTeachingSlotByDay: layout.firstTeachingSlotByDay,
      breakColumns: layout.breakColumns,
      carriedFacultyOccupancy: request.carriedFacultyOccupancy,
      policy: {
        enforceCadence: request.config.hardConstraints.enforceCadence,
        enforceFirstPeriodBans: request.config.hardConstraints.enforceFirstPeriodBans,
        enforceRankBands: request.config.hardConstraints.enforceRankBands,
        enforceDailyLoadLimit: request.config.hardConstraints.enforceDailyLoadLimit,
        enforceAllotment: request.config.hardConstraints.enforceAllotment,
        enforceHomeroom: true,
      },
      allotments: request.config.teachingAllotments,
      fixedSessions: request.config.fixedSessions,
      electiveGroups: request.config.electiveGroups,
      layout,
      finalYearSectionIds: new Set(request.sections.filter((x) => x.isFinalYear === true).map((x) => x.id)),
    },
    request.cancellation,
  );

  // Phase 4: institution-wide per-branch metadata is attached by
  // generateInstitutionTimetables (runId / branchCount / sharedFacultyCount).

  const metadata: GenerationMetadata = {
    seed,
    engineVersion: SCHEDULER_VERSION,
    constraintVersion: CONSTRAINT_VERSION,
    generatedAt: new Date().toISOString(),
    configurationFingerprint: hashString(stableStringify(request.config)),
    metrics: solverResult.metrics,
    // Phase 4 metadata (basic fields; full institution-wide features can be added later)
    runId: request.branchId ? generateId('run') : undefined,
    fixedSessionsApplied: solverResult.fixedSessionsApplied ?? 0,
    electiveSlotsPlaced: solverResult.electiveSlotsPlaced ?? 0,
  };


  // Single-branch generation (original logic, Phase 3+)
  const neverTimetable: Timetable = {
    id: '',
    departmentId: request.department.id,
    configurationSnapshot: buildConfigurationSnapshot(request.config),
    entries: [],
    status: 'EMPTY',
    validationSummary: null,
    generationMetadata: null,
    versionHistory: [],
    revision: 0,
    createdAt: '',
    updatedAt: '',
  };

  if (solverResult.status !== 'COMPLETED' || !solverResult.entries) {
    return {
      status: solverResult.status,
      timetable: null,
      validation: null,
      diagnostics: solverResult.diagnostics,
      metrics: solverResult.metrics,
      metadata: null,
    };
  }

  // Quality post-pass: hill-climb the soft score while keeping the solution hard-feasible.
  // Bounded to a fraction of the search budget so it can never dominate generation time;
  // every accepted move is re-verified by the independent validator below regardless.
  const postPass = improveSchedule({
    entries: solverResult.entries,
    periodsPerDay: layout.gridSlotsPerDay,
    workingDaysCount: request.config.workingDays.length,
    weights: request.config.softWeights,
    faculty: request.faculty,
    breaks: gridBreaks,
    rooms: request.config.rooms,
    maxSessionsPerSubjectPerDay: request.config.generationSettings.maxSessionsPerSubjectPerDay ?? null,
    maxDurationMs: Math.min(2_000, Math.max(250, request.maxDurationMs >> 5)),
    maxEvaluations: 150_000,
    seed,
    // Phase 3: policy flags and cadence/first-period info from layout.
    policy: request.config.hardConstraints,
    firstTeachingSlotByDay: layout.firstTeachingSlotByDay,
    breakColumns: layout.breakColumns,
    facultyById: new Map(request.faculty.map((f) => [f.id, f])),
    sections: request.sections,
    electiveGroups: request.config.electiveGroups,
  });
  solverResult.metrics.exploredNodes += postPass.evaluatedMoves;
  solverResult.metrics.backtrackCount += postPass.acceptedMoves;

  // Group elective slots (grid columns) where participating sections are
  // reserved (H12): FREE_CLASS filler must never land on them.
  const electiveBlockedSlots = (request.config.electiveGroups ?? []).flatMap((g) =>
    (g.slotPositions ?? []).flatMap((pos) => {
      const tp = layout.teachingPerDay > 0 && pos === layout.teachingPerDay ? pos - 1 : pos;
      const gridStart = gridSlotForTeaching(layout, tp);
      return gridStart >= 0 && (g.sectionsEligible?.length ?? 0) > 0
        ? [{ sectionIds: g.sectionsEligible, gridStart }]
        : [];
    }),
  );

  const freeClassRun = request.config.hardConstraints.allocateFinalYearFreeClasses === true
    ? allocateFreeClasses({
        entries: postPass.entries,
        sections: request.sections,
        rooms: request.config.rooms,
        breaks: gridBreaks,
        workingDaysCount: request.config.workingDays.length,
        periodsPerDay: layout.gridSlotsPerDay,
        teachingPerDay: request.config.periodsPerDay,
        electiveBlockedSlots,
      })
    : { entries: postPass.entries, vacantRoomUtilisation: 0, placedCount: 0 };
  if (freeClassRun.vacantRoomUtilisation !== undefined) {
    metadata.vacantRoomUtilisation = freeClassRun.vacantRoomUtilisation;
  }

  const timetable: Timetable = {
    ...neverTimetable,
    id: generateId('tt'),
    entries: freeClassRun.entries,
    status: 'GENERATED',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const validation = validateTimetable(timetable, request.config, timetable.configurationSnapshot);

  let finalTimetable: Timetable;
  if (validation.isValid) {
    finalTimetable = {
      ...timetable,
      status: 'VALID',
      validationSummary: validation as (typeof validation & { isValid: true }),
    };
  } else {
    finalTimetable = {
      ...timetable,
      status: 'INVALID',
      validationSummary: validation as (typeof validation & { isValid: false }),
    };
  }

  const score = scoreSchedule({
    entries: finalTimetable.entries,
    periodsPerDay: layout.gridSlotsPerDay,
    workingDaysCount: request.config.workingDays.length,
    weights: request.config.softWeights,
  });
  solverResult.metrics.finalScore = score.total;

  return {
    status: 'COMPLETED',
    timetable: finalTimetable,
    validation,
    diagnostics: solverResult.diagnostics ?? [],
    metrics: solverResult.metrics,
    metadata,
  };
}

export interface InstitutionBranchRequest {
  department: Department;
  sections: Section[];
  subjects: Subject[];
  faculty: Faculty[];
  config: TimetableConfiguration;
  seed?: number | null;
}

export interface InstitutionSchedulerRequest {
  branches: InstitutionBranchRequest[];
  maxDurationMs: number;
  maxExploredNodes: number;
  cancellation: CancellationToken;
  seed?: number | null;
}

export interface InstitutionBranchResult {
  runId: string;
  departmentId: string;
  result: GenerationResult;
}

export interface InstitutionSolveResult {
  runId: string;
  branches: InstitutionBranchResult[];
  crossBranchClashes: number;
  sharedFacultyCount: number;
  status: 'COMPLETED' | 'IMPOSSIBLE' | 'TIMEOUT' | 'CANCELLED' | 'FAILED';
}

/**
 * Phase 4: institution-wide solve (H15-H17, H28).
 *
 * Solves branches sequentially in a deterministic order (branch code), carrying
 * faculty occupancy from every earlier branch into later solves so a teacher is
 * never double-booked across branches. Every produced timetable shares one
 * `runId` and records its generation scope as INSTITUTION.
 *
 * This is the documented fallback design (§7.10): it reuses `solveSchedule`
 * and stays deterministic, while still enforcing institution-wide faculty
 * clashes.
 */
export function generateInstitutionTimetables(
  request: InstitutionSchedulerRequest,
): InstitutionSolveResult {
  const runId = generateId('run');
  const orderedBranches = [...request.branches].sort((a, b) =>
    a.department.code < b.department.code ? -1 : a.department.code > b.department.code ? 1 : 0,
  );
  const carriedFacultyOccupancy = new Map<string, Set<number>>();
  const branches: InstitutionBranchResult[] = [];
  const facultyHome = new Map<string, string>();
  let sharedFacultyCount = 0;

  for (const branch of orderedBranches) {
    for (const f of branch.faculty) {
      if (f.active) {
        const home = facultyHome.get(f.id);
        if (home && home !== branch.department.id) sharedFacultyCount++;
        else if (!home) facultyHome.set(f.id, branch.department.id);
      }
    }

    const result = generateTimetable({
      department: branch.department,
      sections: branch.sections,
      subjects: branch.subjects,
      faculty: branch.faculty,
      config: branch.config,
      seed: request.seed ?? branch.seed ?? null,
      maxDurationMs: request.maxDurationMs,
      maxExploredNodes: request.maxExploredNodes,
      cancellation: request.cancellation,
      branchId: branch.department.id,
      carriedFacultyOccupancy,
    });

    if (result.timetable) {
      const timetable = {
        ...result.timetable,
        runId,
        generationScope: 'INSTITUTION' as const,
        generationMetadata: result.metadata
          ? {
              ...result.metadata,
              runId,
              branchCount: orderedBranches.length,
              sharedFacultyCount,
            }
          : result.metadata,
      };
      result.timetable = timetable;
      if (result.metadata) {
        result.metadata = timetable.generationMetadata;
      }
      for (const entry of timetable.entries) {
        let slots = carriedFacultyOccupancy.get(entry.facultyId);
        if (!slots) {
          slots = new Set<number>();
          carriedFacultyOccupancy.set(entry.facultyId, slots);
        }
        for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
          slots.add(entry.dayIndex * 100 + p);
        }
      }
    }

    branches.push({ runId, departmentId: branch.department.id, result });
    if (result.status !== 'COMPLETED') {
      return {
        runId,
        branches,
        crossBranchClashes: 0,
        sharedFacultyCount,
        status: result.status === 'CANCELLED' ? 'CANCELLED' : result.status === 'TIMEOUT' ? 'TIMEOUT' : result.status === 'IMPOSSIBLE' ? 'IMPOSSIBLE' : 'FAILED',
      };
    }
  }

  return {
    runId,
    branches,
    crossBranchClashes: 0,
    sharedFacultyCount,
    status: 'COMPLETED',
  };
}