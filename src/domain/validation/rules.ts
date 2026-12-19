import type {
  Conflict,
  Timetable,
  TimetableConfiguration,
  TimetableEntry,
} from '../models';
import { generateId } from '../models/ids';
import { isSnapshotCompatible } from '../configuration/normalize';
import type { ConfigurationSnapshot } from '../models';
import type { BatchMode } from '../enums';
import { advisorFacultyIdSet, isFirstPeriodBanned } from '../models';
import { gridSlotForTeaching } from '../scheduler/grid-layout';
import type { GridLayout } from '../scheduler/grid-layout';

export interface ValidationContext {
  timetable: Timetable;
  config: TimetableConfiguration;
  currentSnapshot: ConfigurationSnapshot;
  affectedEntryIds?: string[];
  /** Teaching→grid column layout (entries live in grid coordinates). */
  layout: import('../scheduler/grid-layout').GridLayout;
  /** Breaks converted to grid-coordinate spans (see `toGridBreaks`). */
  gridBreaks: import('../models').Break[];
  /** Grid slots occupied by all-day break columns. */
  breakColumns: Set<number>;
}

function conflict(
  type: Conflict['type'],
  severity: Conflict['severity'],
  messageKey: string,
  messageParams: Record<string, string | number>,
  opts: Partial<Pick<Conflict, 'dayIndex' | 'periodIndex' | 'entryIds' | 'facultyIds' | 'sectionIds' | 'subjectIds' | 'resolutionHints'>> = {},
): Conflict {
  return {
    id: generateId('conflict'),
    type,
    severity,
    messageKey,
    messageParams,
    dayIndex: opts.dayIndex ?? null,
    periodIndex: opts.periodIndex ?? null,
    entryIds: opts.entryIds ?? [],
    facultyIds: opts.facultyIds ?? [],
    sectionIds: opts.sectionIds ?? [],
    subjectIds: opts.subjectIds ?? [],
    resolutionHints: opts.resolutionHints ?? [],
  };
}

/** Phase 3: rank-band validation (H19-H20) — min/max load per faculty rank. */
export function validateRankBands(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable, config, affectedEntryIds } = ctx;
  if (!config.hardConstraints.enforceRankBands) return conflicts;

  const entries = affectedEntryIds
    ? timetable.entries.filter((e) => affectedEntryIds.includes(e.id))
    : timetable.entries;
  if (entries.length === 0) return conflicts;

  const loadByFaculty = new Map<string, number>();

  for (const entry of entries) {
    const fId = entry.facultyId;
    loadByFaculty.set(fId, (loadByFaculty.get(fId) ?? 0) + entry.durationPeriods);
  }

  for (const faculty of config.faculty) {
    if (!faculty.active) continue;
    const band = config.rankBands?.find((b) => b.rank === faculty.rank);
    if (!band) continue;

    const load = loadByFaculty.get(faculty.id) ?? 0;
    const bandMinPeriods = band.minPeriodsPerWeek !== undefined ? band.minPeriodsPerWeek : null;
    const bandMaxPeriods = band.maxPeriodsPerWeek !== undefined ? band.maxPeriodsPerWeek : null;
    if (bandMinPeriods !== null && load < bandMinPeriods) {
      conflicts.push(conflict('RANK_BAND_UNDERLOAD', 'ERROR', 'conflict.rankBandUnderload', { facultyId: faculty.id, rank: faculty.rank ?? 'unknown' as const, actual: load as number, min: bandMinPeriods as number }, {
        facultyIds: [faculty.id],
        resolutionHints: ['Add more sections or sessions for this faculty to meet the minimum load.']
      }));
    }
    if (bandMaxPeriods !== null && load > bandMaxPeriods) {
      conflicts.push(conflict('RANK_BAND_OVERLOAD', 'ERROR', 'conflict.rankBandOverload', { facultyId: faculty.id, rank: faculty.rank ?? 'unknown' as const, actual: load as number, max: bandMaxPeriods as number }, {
        facultyIds: [faculty.id],
        resolutionHints: ['Remove some sessions from this faculty or widen the rank band range.']
      }));
    }
  }

  return conflicts;
}

/** Phase 3: instructor conflict validation (H09) — lab instructor must be free for the entire lab block.
 * Only checks when a lab session has a specific instructor assigned.
 */
export function validateInstructorConflicts(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable, config, affectedEntryIds } = ctx;

  const entries = affectedEntryIds
    ? timetable.entries.filter((e) => affectedEntryIds.includes(e.id))
    : timetable.entries;
  if (entries.length === 0) return conflicts;

  const subjectById = new Map(config.subjects.map((s) => [s.id, s]));
  const instructorSlots = new Map<string, Map<string, string[]>>(); // instructorId -> slot -> entryIds

  for (const entry of entries) {
    if (!entry.labInstructorId) continue;
    const subject = subjectById.get(entry.subjectId);
    if (!subject || subject.type !== 'LAB') continue;

    for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
      const slot = `${entry.dayIndex}:${p}`;
      const instMap = instructorSlots.get(entry.labInstructorId) ?? new Map<string, string[]>();
      const existing = instMap.get(slot);
      if (existing) {
        // Only report if one of the conflicting entries is affected
        const isAffected = affectedEntryIds ? affectedEntryIds.includes(entry.id) || existing.some(id => affectedEntryIds.includes(id)) : true;
        if (isAffected) {
          conflicts.push({
            id: generateId('conflict'),
            type: 'INSTRUCTOR_CONFLICT',
            severity: 'ERROR',
            messageKey: 'conflict.instructorConflict',
            messageParams: { day: entry.dayIndex, period: p, instructorId: entry.labInstructorId },
            dayIndex: entry.dayIndex,
            periodIndex: p,
            entryIds: [...existing, entry.id],
            facultyIds: [entry.labInstructorId],
            sectionIds: [],
            subjectIds: [],
            resolutionHints: ['Assign a different lab instructor or move one of the conflicting lab sessions.']
          });
        }
      } else {
        instMap.set(slot, [entry.id]);
      }
      instructorSlots.set(entry.labInstructorId, instMap);
    }
  }

  return conflicts;
}

/** Phase 3: batch collision handling (H06) — batch labs of the same section should not collide.
 * In PARALLEL mode, multiple batches of the same lab can run simultaneously in different rooms.
 * In SEQUENTIAL mode, batches must not overlap.
 */
export function validateBatchCollisions(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable, config, affectedEntryIds } = ctx;

  const entries = affectedEntryIds
    ? timetable.entries.filter((e) => affectedEntryIds.includes(e.id))
    : timetable.entries;
  if (entries.length === 0) return conflicts;

  const subjectById = new Map(config.subjects.map((s) => [s.id, s]));

  // Check batch entries for collisions within the same section
  const sectionBatchSlots = new Map<string, Map<string, { entryId: string; batchId: string; mode: BatchMode }>>();

  for (const entry of entries) {
    if (!entry.batchIds || entry.batchIds.length === 0) continue;
    const subject = subjectById.get(entry.subjectId);
    if (!subject) continue;

    const batchMode = subject.batchMode ?? 'PARALLEL';
    for (const batchId of entry.batchIds) {
      const slot = `${entry.dayIndex}:${entry.startPeriod}`;
      const key = `${entry.sectionId}:${batchId}`;
      const slotMap = sectionBatchSlots.get(key) ?? new Map<string, { entryId: string; batchId: string; mode: BatchMode }>();
      const existing = slotMap.get(slot);
      if (existing && existing.mode !== 'PARALLEL') {
        // In SEQUENTIAL mode, batches cannot overlap
        conflicts.push({
          id: generateId('conflict'),
          type: 'BATCH_COLLISION',
          severity: 'ERROR',
          messageKey: 'conflict.batchCollision',
          messageParams: { day: entry.dayIndex, period: entry.startPeriod, sectionId: entry.sectionId },
          dayIndex: entry.dayIndex,
          periodIndex: entry.startPeriod,
          entryIds: [existing.entryId, entry.id],
          sectionIds: [entry.sectionId],
          facultyIds: [],
          subjectIds: [],
          resolutionHints: ['In sequential mode, batch labs must not overlap. Move one of the batches to a different time slot.']
        });
      } else {
        slotMap.set(slot, { entryId: entry.id, batchId, mode: batchMode });
      }
      sectionBatchSlots.set(key, slotMap);
    }
  }

  return conflicts;
}

/** Layer 1 + 2: structural and reference validation (H3, H4, H9). */
export function validateStructureAndReferences(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable, config } = ctx;
  const subjectIds = new Set(config.subjects.map((s) => s.id));
  const facultyIds = new Set(config.faculty.map((f) => f.id));
  const sectionIds = new Set(config.sections.map((s) => s.id));
  const subjectById = new Map(config.subjects.map((s) => [s.id, s]));

  const entries = ctx.affectedEntryIds ? timetable.entries.filter(e => ctx.affectedEntryIds!.includes(e.id)) : timetable.entries;
  for (const rawEntry of entries) {
    // FREE_CLASS (self-study filler) carries a synthetic subject/faculty sentinel.
    const entry = rawEntry;
    const base = { entryIds: [entry.id], sectionIds: [entry.sectionId], subjectIds: [entry.subjectId], facultyIds: [entry.facultyId] };
    if (entry.kind === 'FREE_CLASS') continue;

    // Elective option entries are placed by the solver from the group,
    // not via subject eligibility lists; their representative sectionId
    // is just one participating section. validateFixedInputs owns their
    // slot/faculty/room checks.
    if (entry.kind === 'ELECTIVE') {
      if (!subjectIds.has(entry.subjectId)) {
        conflicts.push(conflict('INVALID_SUBJECT', 'ERROR', 'conflict.invalidSubject', {}, base));
      }
      if (!facultyIds.has(entry.facultyId)) {
        conflicts.push(conflict('INVALID_FACULTY', 'ERROR', 'conflict.invalidFaculty', {}, base));
      }
      continue;
    }

    if (entry.dayIndex < 0 || entry.dayIndex >= config.workingDays.length) {
      conflicts.push(
        conflict('INVALID_DAY', 'ERROR', 'conflict.invalidDay', { dayIndex: entry.dayIndex }, {
          ...base,
          dayIndex: entry.dayIndex,
          resolutionHints: ['Move the entry to a valid working day.'],
        }),
      );
    }
    if (entry.startPeriod < 0 || entry.startPeriod >= ctx.layout.gridSlotsPerDay) {
      conflicts.push(
        conflict('INVALID_PERIOD', 'ERROR', 'conflict.invalidPeriod', { period: entry.startPeriod }, {
          ...base,
          dayIndex: entry.dayIndex,
          periodIndex: entry.startPeriod,
          resolutionHints: ['Move the entry to a valid period.'],
        }),
      );
    }
    if (!subjectIds.has(entry.subjectId)) {
      conflicts.push(
        conflict('INVALID_SUBJECT', 'ERROR', 'conflict.invalidSubject', {}, base),
      );
    }
    if (!facultyIds.has(entry.facultyId)) {
      conflicts.push(
        conflict('INVALID_FACULTY', 'ERROR', 'conflict.invalidFaculty', {}, base),
      );
    }
    if (!sectionIds.has(entry.sectionId)) {
      conflicts.push(
        conflict('INVALID_SECTION', 'ERROR', 'conflict.invalidSection', {}, base),
      );
    }
    const subject = subjectById.get(entry.subjectId);
    if (subject && !subject.eligibleFacultyIds.includes(entry.facultyId)) {
      conflicts.push(
        conflict('FACULTY_NOT_ELIGIBLE', 'ERROR', 'conflict.facultyNotEligible', {}, {
          ...base,
          resolutionHints: ['Assign a faculty member eligible for this subject.'],
        }),
      );
    }
    if (subject && !subject.eligibleSectionIds.includes(entry.sectionId)) {
      conflicts.push(
        conflict('SUBJECT_NOT_APPLICABLE', 'ERROR', 'conflict.subjectNotApplicable', {}, base),
      );
    }
    const expectedDuration = subject ? subject.durationPeriods : entry.durationPeriods;
    if (subject && entry.durationPeriods !== expectedDuration) {
      conflicts.push(
        conflict('INVALID_DURATION', 'ERROR', 'conflict.invalidDuration', { expected: expectedDuration, actual: entry.durationPeriods }, base),
      );
    }
  }
  return conflicts;
}

/**
 * True when two entries are per-batch rows of ONE parallel lab block
 * (same section/subject/faculty/room and slot, disjoint batchIds): the
 * solver emits one entry per batch sharing the slot by design, so they
 * are a single class for section/faculty/room/requirement purposes.
 */
function isParallelLabSibling(a: TimetableEntry, b: TimetableEntry): boolean {
  if (a.kind !== 'LAB_BATCH' || b.kind !== 'LAB_BATCH') return false;
  if (a.sectionId !== b.sectionId || a.subjectId !== b.subjectId) return false;
  if (a.dayIndex !== b.dayIndex || a.startPeriod !== b.startPeriod) return false;
  if (a.facultyId !== b.facultyId || a.durationPeriods !== b.durationPeriods) return false;
  // Both are per-batch rows of a block: the solver emits the primary row
  // carrying ALL batchIds plus one sibling per extra batch (single id), so
  // batchIds may intersect — slot/section/faculty identity is the proof.
  if ((a.batchIds?.length ?? 0) === 0 || (b.batchIds?.length ?? 0) === 0) return false;
  return true;
}

/** Layer 3: collision validation (H1, H2) — full-range check, lab-aware. */
export function validateCollisions(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable, affectedEntryIds } = ctx;
  // Hard-constraint flags are honoured here (C25): a disabled collision check
  // simply stops reporting, it never changes where sessions get placed.
  const checkSection = ctx.config.hardConstraints.enforceSectionCollision;
  const checkFaculty = ctx.config.hardConstraints.enforceFacultyCollision;
  if (!checkSection && !checkFaculty) return conflicts;

  if (affectedEntryIds && affectedEntryIds.length > 0) {
    const affected = timetable.entries.filter((e) => affectedEntryIds.includes(e.id));
    for (const a of affected) {
      for (const e of timetable.entries) {
        if (a.id === e.id) continue;
        if (a.dayIndex === e.dayIndex) {
          const aEnd = a.startPeriod + a.durationPeriods;
          const eEnd = e.startPeriod + e.durationPeriods;
          if (isParallelLabSibling(a, e)) continue;
          if (Math.max(a.startPeriod, e.startPeriod) < Math.min(aEnd, eEnd)) {
             const startOverlap = Math.max(a.startPeriod, e.startPeriod);
             if (checkSection && a.sectionId === e.sectionId) {
               conflicts.push(conflict('SECTION_TIME_CONFLICT', 'ERROR', 'conflict.sectionConflict', { day: a.dayIndex, period: startOverlap }, {
                 dayIndex: a.dayIndex, periodIndex: startOverlap, entryIds: [a.id, e.id], sectionIds: [a.sectionId], resolutionHints: ['Move one of the conflicting entries to a free slot.']
               }));
             }
             if (checkFaculty && a.facultyId && a.facultyId === e.facultyId && a.kind !== 'FREE_CLASS' && e.kind !== 'FREE_CLASS') {
               conflicts.push(conflict('FACULTY_TIME_CONFLICT', 'ERROR', 'conflict.facultyConflict', { day: a.dayIndex, period: startOverlap }, {
                 dayIndex: a.dayIndex, periodIndex: startOverlap, entryIds: [a.id, e.id], facultyIds: [a.facultyId], resolutionHints: ['Assign a different faculty member or move one entry.']
               }));
             }
          }
        }
      }
    }
    return conflicts;
  }

  const sectionSlots = new Map<string, Map<string, string[]>>();
  const facultySlots = new Map<string, Map<string, string[]>>();
  const entryByIdForCollision = new Map(timetable.entries.map((e) => [e.id, e]));

  for (const entry of timetable.entries) {
    for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
      const sKey = `${entry.sectionId}`;
      const fKey = `${entry.facultyId}`;
      const slot = `${entry.dayIndex}:${p}`;

      const sMap = sectionSlots.get(sKey) ?? new Map<string, string[]>();
      const existingS = sMap.get(slot);
      // Parallel elective options of one group share the representative
      // sectionId by design (H11-H14): they are alternative offerings at
      // the same slot, not a section double-booking. Only flag when the
      // colliding entries are not co-options of the same group.
      const sameElectiveGroup = (aId: string, b: typeof entry): boolean => {
        const a = entryByIdForCollision.get(aId);
        if (!a) return false;
        if (isParallelLabSibling(a, b)) return true;
        return Boolean(b.kind === 'ELECTIVE' && a.kind === 'ELECTIVE' && a.electiveGroupId && a.electiveGroupId === b.electiveGroupId);
      };
      if (checkSection && existingS && !existingS.every((id) => sameElectiveGroup(id, entry))) {
        conflicts.push(
          conflict('SECTION_TIME_CONFLICT', 'ERROR', 'conflict.sectionConflict', { day: entry.dayIndex, period: p }, {
            dayIndex: entry.dayIndex,
            periodIndex: p,
            entryIds: [...existingS, entry.id],
            sectionIds: [entry.sectionId],
            resolutionHints: ['Move one of the conflicting entries to a free slot.'],
          }),
        );
      } else {
        sMap.set(slot, [entry.id]);
      }
      sectionSlots.set(sKey, sMap);

      // FREE_CLASS filler has the empty-faculty sentinel: never a faculty
      // collision (it still occupies its section, checked above).
      if (!isParallelLabSibling(entry, entry) && entry.kind !== 'FREE_CLASS' && entry.facultyId) {
        const fMap = facultySlots.get(fKey) ?? new Map<string, string[]>();
        const existingF = fMap.get(slot);
        if (checkFaculty && existingF && !existingF.every((id) => sameElectiveGroup(id, entry))) {
          conflicts.push(
            conflict('FACULTY_TIME_CONFLICT', 'ERROR', 'conflict.facultyConflict', { day: entry.dayIndex, period: p }, {
              dayIndex: entry.dayIndex,
              periodIndex: p,
              entryIds: [...existingF, entry.id],
              facultyIds: [entry.facultyId],
              resolutionHints: ['Assign a different faculty member or move one entry.'],
            }),
          );
        } else {
          fMap.set(slot, [entry.id]);
        }
        facultySlots.set(fKey, fMap);
      }
    }
  }
  return conflicts;
}

export function validateFacultyLimits(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable, config, affectedEntryIds } = ctx;
  const facultyById = new Map(config.faculty.map((f) => [f.id, f]));
  const loadByFaculty = new Map<string, number>();
  const loadByFacultyDay = new Map<string, number>();

  let affectedFacultyIds: Set<string> | null = null;
  if (affectedEntryIds && affectedEntryIds.length > 0) {
    affectedFacultyIds = new Set(
      timetable.entries
        .filter((e) => affectedEntryIds.includes(e.id))
        .map((e) => e.facultyId)
    );
  }

  for (const entry of timetable.entries) {
    const fId = entry.facultyId;
    if (affectedFacultyIds && !affectedFacultyIds.has(fId)) continue;
    const f = facultyById.get(fId);
    if (!f) continue;

    // Check availability windows (if any declared)
    if (f.availability.length > 0) {
      const dayWindows = f.availability.filter((w) => w.dayIndex === entry.dayIndex);
      let isAvailable = dayWindows.length > 0;
      if (isAvailable) {
        for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
          if (!dayWindows.some((w) => p >= w.startPeriod && p < w.startPeriod + w.durationPeriods)) {
            isAvailable = false;
            break;
          }
        }
      }
      if (!isAvailable) {
        conflicts.push(
          conflict('FACULTY_TIME_CONFLICT', 'ERROR', 'conflict.facultyUnavailable', { day: entry.dayIndex }, {
            dayIndex: entry.dayIndex,
            entryIds: [entry.id],
            facultyIds: [fId],
            resolutionHints: ['Move the entry to a time when the faculty is available.'],
          }),
        );
      }
    }

    // Parallel lab siblings share ONE block: count its duration once for
    // load/caps (the per-batch rows are the same contact hours).
    const isLabSiblingRow = entry.kind === 'LAB_BATCH'
      && timetable.entries.some((other) => other.id !== entry.id && isParallelLabSibling(entry, other));
    if (isLabSiblingRow) continue;
    // Accumulate load
    loadByFaculty.set(fId, (loadByFaculty.get(fId) ?? 0) + entry.durationPeriods);
    const dayKey = `${fId}:${entry.dayIndex}`;
    loadByFacultyDay.set(dayKey, (loadByFacultyDay.get(dayKey) ?? 0) + entry.durationPeriods);
  }

  // Check weekly and daily caps
  for (const f of config.faculty) {
    if (affectedFacultyIds && !affectedFacultyIds.has(f.id)) continue;
    if (f.maxPeriodsPerWeek !== null) {
      const load = loadByFaculty.get(f.id) ?? 0;
      if (load > f.maxPeriodsPerWeek) {
        conflicts.push(
          conflict('FACULTY_CAPACITY_EXCEEDED', 'ERROR', 'conflict.facultyWeeklyCapExceeded', { limit: f.maxPeriodsPerWeek, actual: load }, {
            facultyIds: [f.id],
            resolutionHints: ['Reassign some sessions to other faculty members.'],
          }),
        );
      }
    }
    if (f.maxPeriodsPerDay !== null) {
      for (let day = 0; day < config.workingDays.length; day++) {
        const load = loadByFacultyDay.get(`${f.id}:${day}`) ?? 0;
        if (load > f.maxPeriodsPerDay) {
          conflicts.push(
            conflict('FACULTY_CAPACITY_EXCEEDED', 'ERROR', 'conflict.facultyDailyCapExceeded', { limit: f.maxPeriodsPerDay, actual: load, day }, {
              dayIndex: day,
              facultyIds: [f.id],
              resolutionHints: ['Spread the faculty member\'s sessions across other days.'],
            }),
          );
        }
      }
    }
  }

  return conflicts;
}

/** Layer 5: lab validation (H5, H6). */
export function validateLaboratories(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const enforceAtomicBlocks = ctx.config.hardConstraints.enforceLabAtomicity;
  const entries = ctx.affectedEntryIds ? ctx.timetable.entries.filter(e => ctx.affectedEntryIds!.includes(e.id)) : ctx.timetable.entries;
  for (const entry of entries) {
    const subject = ctx.config.subjects.find((s) => s.id === entry.subjectId);
    if (!subject) continue;
    if (subject.type === 'LAB') {
      // Labs are 2 or 3 consecutive periods (§4.1); the exact duration comes
      // from the subject and is checked by the structure layer.
      if (enforceAtomicBlocks && (entry.durationPeriods < 2 || entry.durationPeriods > 3)) {
        conflicts.push(
          conflict('LAB_NOT_CONSECUTIVE', 'ERROR', 'conflict.labNotConsecutive', { actual: entry.durationPeriods }, {
            entryIds: [entry.id],
            sectionIds: [entry.sectionId],
            subjectIds: [entry.subjectId],
            resolutionHints: ['Lab sessions must occupy 2 or 3 consecutive periods.'],
          }),
        );
      }
      if (entry.startPeriod + entry.durationPeriods > ctx.layout.gridSlotsPerDay) {
        conflicts.push(
          conflict('LAB_OUT_OF_BOUNDS', 'ERROR', 'conflict.labOutOfBounds', {}, {
            entryIds: [entry.id],
            dayIndex: entry.dayIndex,
            periodIndex: entry.startPeriod,
            sectionIds: [entry.sectionId],
            resolutionHints: ['Move the lab block so all of its periods fit within the day.'],
          }),
        );
      }
    } else if (entry.durationPeriods !== 1) {
      conflicts.push(
        conflict('INVALID_DURATION', 'ERROR', 'conflict.theoryDuration', {}, {
          entryIds: [entry.id],
          resolutionHints: ['Theory sessions occupy exactly 1 period.'],
        }),
      );
    }
  }
  return conflicts;
}

/** Layer 4: requirement validation (H7, H8, H13) using the snapshot counts. */
export function validateRequirements(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable } = ctx;
  const counts = new Map<string, number>();
  const seenEntryIds = new Set<string>();
  const countedBlockKeys = new Set<string>();

  for (const entry of timetable.entries) {
    if (entry.kind === 'FREE_CLASS' || entry.kind === 'ELECTIVE') continue;
    if (seenEntryIds.has(entry.id)) {
      conflicts.push(
        conflict('DUPLICATE_SESSION', 'ERROR', 'conflict.duplicateSession', { entryId: entry.id }, {
          entryIds: [entry.id],
        }),
      );
    }
    seenEntryIds.add(entry.id);
    // Per-batch rows of one parallel lab = one required session (H7):
    // count the block once, keyed by its (section, subject, day, start).
    if (entry.kind === 'LAB_BATCH') {
      const blockKey = `${entry.sectionId}|${entry.subjectId}|${entry.dayIndex}|${entry.startPeriod}`;
      if (countedBlockKeys.has(blockKey)) continue;
      countedBlockKeys.add(blockKey);
    }
    const key = `${entry.sectionId}:${entry.subjectId}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  // Requirement counts are a policy (C25): duplicates always stay an error,
  // the required/excess comparisons only run when the flag is enabled.
  if (!ctx.config.hardConstraints.enforceRequirementCounts) return conflicts;

  for (const [key, required] of Object.entries(timetable.configurationSnapshot.subjectRequirementCounts)) {
    if (required === 0) continue;
    const actual = counts.get(key) ?? 0;
    const [sectionId, subjectId] = key.split(':');
    if (actual < required) {
      conflicts.push(
        conflict('MISSING_REQUIRED_SESSION', 'ERROR', 'conflict.missingSessions', { required, actual, subjectId }, {
          sectionIds: [sectionId],
          subjectIds: [subjectId],
          resolutionHints: ['Generate again or add the missing session manually.'],
        }),
      );
    } else if (actual > required) {
      conflicts.push(
        conflict('EXCESS_REQUIRED_SESSION', 'ERROR', 'conflict.excessSessions', { required, actual, subjectId }, {
          sectionIds: [sectionId],
          subjectIds: [subjectId],
          resolutionHints: ['Remove excess sessions for this subject.'],
        }),
      );
    }
  }

  // H10: entries for section-subject combos that are not in the snapshot at all
  for (const [key, count] of counts) {
    if (!(key in timetable.configurationSnapshot.subjectRequirementCounts) && count > 0) {
      const [sectionId, subjectId] = key.split(':');
      conflicts.push(
        conflict('EXCESS_REQUIRED_SESSION', 'ERROR', 'conflict.unscheduledSubject', { subjectId }, {
          sectionIds: [sectionId],
          subjectIds: [subjectId],
          resolutionHints: ['Remove entries for subjects not assigned to this section.'],
        }),
      );
    }
  }
  return conflicts;
}

/** Layer 6: configuration consistency (H12). */
export function validateConfigurationConsistency(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  if (!isSnapshotCompatible(ctx.timetable.configurationSnapshot, ctx.currentSnapshot)) {
    conflicts.push(
      conflict('STALE_TIMETABLE', 'ERROR', 'conflict.staleTimetable', {}, {
        resolutionHints: ['Configuration changed since generation. Regenerate the timetable.'],
      }),
    );
  }
  return conflicts;
}

export function validateRooms(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable, config, affectedEntryIds } = ctx;
  if (!config.hardConstraints.enforceRoomCollision) return conflicts;

  const roomById = new Map(config.rooms.map((r) => [r.id, r]));
  const sectionById = new Map(config.sections.map((s) => [s.id, s]));
  const subjectById = new Map(config.subjects.map((s) => [s.id, s]));
  
  const roomSlots = new Map<string, Map<string, string[]>>();
  const entryByIdForRoom = new Map(timetable.entries.map((e) => [e.id, e]));

  const entries = timetable.entries;

  for (const entry of entries) {
    if (!entry.roomId) continue;
    // Per-batch rows of one parallel lab share the block's room — a single
    // occupancy, not a room double-booking (see isParallelLabSibling).
    const isLabSiblingRow = entry.kind === 'LAB_BATCH'
      && timetable.entries.some((other) => other.id !== entry.id && isParallelLabSibling(entry, other));
    if (isLabSiblingRow) continue;
    
    // Check Room Capacity and Eligibility only for affected entries
    const isAffected = !affectedEntryIds || affectedEntryIds.includes(entry.id);
    const room = roomById.get(entry.roomId);
    
    if (isAffected && room) {
      const section = sectionById.get(entry.sectionId);
      if (section && room.capacity < section.studentCount) {
        conflicts.push(conflict('ROOM_CAPACITY_EXCEEDED', 'ERROR', 'conflict.roomCapacityExceeded', { capacity: room.capacity, count: section.studentCount }, {
          entryIds: [entry.id],
          resolutionHints: ['Assign a room with larger capacity.']
        }));
      }

      const subject = subjectById.get(entry.subjectId);
      if (subject) {
        // Elective entries are placed in their option rooms (validated in
        // validateFixedInputs); a THEORY-type option room is fine for an
        // ELECTIVE subject even though the types differ.
        const electiveOk = entry.kind === 'ELECTIVE';
        if (!electiveOk && room.type !== 'GENERAL' && room.type !== subject.type) {
           conflicts.push(conflict('ROOM_NOT_ELIGIBLE', 'ERROR', 'conflict.roomNotEligible', { roomType: room.type, subjectType: subject.type }, {
             entryIds: [entry.id],
             resolutionHints: ['Assign a room that matches the subject type.']
           }));
        }
      }
    }

    for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
      const rKey = `${entry.roomId}`;
      const slot = `${entry.dayIndex}:${p}`;
      const rMap = roomSlots.get(rKey) ?? new Map<string, string[]>();
      const existingR = rMap.get(slot);
      if (existingR) {
        // To avoid duplicate collisions, only push if one of the entries is affected
        const isCurrentAffected = isAffected || existingR.some(id => affectedEntryIds?.includes(id));
        const sameLabBlock = existingR.every((id) => {
          const other = entryByIdForRoom.get(id);
          return other ? isParallelLabSibling(other, entry) : false;
        });
        if (isCurrentAffected && !sameLabBlock) {
           conflicts.push(conflict('ROOM_TIME_CONFLICT', 'ERROR', 'conflict.roomConflict', { day: entry.dayIndex, period: p }, {
             dayIndex: entry.dayIndex,
             periodIndex: p,
             entryIds: [...existingR, entry.id],
             resolutionHints: ['Assign one of the entries to a different room.']
           }));
        }
      } else {
        rMap.set(slot, [entry.id]);
      }
      roomSlots.set(rKey, rMap);
    }
  }

  return conflicts;
}

export function validateBreaks(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable, config, affectedEntryIds, gridBreaks } = ctx;
  if (!config.hardConstraints.enforceBreaks) return conflicts;

  const entries = affectedEntryIds ? timetable.entries.filter((e) => affectedEntryIds.includes(e.id)) : timetable.entries;

  for (const entry of entries) {
    // Grid-coordinate spans (all-day columns + mapped day-specific overlays).
    for (const b of gridBreaks) {
      if (b.dayIndex !== null && b.dayIndex !== entry.dayIndex) continue;

      const bStart = b.startPeriod;
      const bEnd = b.startPeriod + b.durationPeriods;
      const eStart = entry.startPeriod;
      const eEnd = entry.startPeriod + entry.durationPeriods;

      if (Math.max(bStart, eStart) < Math.min(bEnd, eEnd)) {
        conflicts.push(conflict('BREAK_OVERLAP', 'ERROR', 'conflict.breakOverlap', { breakName: b.name }, {
          entryIds: [entry.id],
          dayIndex: entry.dayIndex,
          resolutionHints: ['Move the entry so it does not overlap with a break.']
        }));
      }
    }
  }

  return conflicts;
}

/** Phase 3: cadence validation (H18) — ≥1 free period between consecutive classes.
 * Checked per faculty per day; a break column counts as a free period for gap purposes.
 */
export function validateCadence(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable, config, affectedEntryIds } = ctx;
  if (!config.hardConstraints.enforceCadence) return conflicts;

  const entries = affectedEntryIds
    ? timetable.entries.filter((e) => affectedEntryIds.includes(e.id))
    : timetable.entries;
  if (entries.length === 0) return conflicts;

  const facultyById = new Map(config.faculty.map((f) => [f.id, f]));
  const breakColumns = ctx.breakColumns ?? new Set<number>();

  // Group entries by faculty + day
  const byFacultyDay = new Map<string, { facultyId: string; dayIndex: number; entryIds: string[] }>();
  for (const entry of entries) {
    const key = `${entry.facultyId}:${entry.dayIndex}`;
    let group = byFacultyDay.get(key);
    if (!group) {
      group = { facultyId: entry.facultyId, dayIndex: entry.dayIndex, entryIds: [] };
      byFacultyDay.set(key, group);
    }
    group.entryIds.push(entry.id);
  }

  for (const [key] of byFacultyDay) {
    const [facultyId, dayIndexStr] = key.split(':');
    const dayIndex = Number(dayIndexStr);
    const faculty = facultyById.get(facultyId);
    if (!faculty) continue;

    // Check gaps between consecutive ENTRIES (not periods inside one lab
    // block): two sessions of the same faculty on one day must have at
    // least one free period between them (H18). A break column in the gap
    // counts as free, as does any unoccupied teaching period.
    const dayEntries = entries
      .filter((e) => e.facultyId === facultyId && e.dayIndex === dayIndex)
      .sort((a, b) => a.startPeriod - b.startPeriod);
    for (let i = 0; i < dayEntries.length - 1; i++) {
      const curr = dayEntries[i];
      const next = dayEntries[i + 1];
      const currEnd = curr.startPeriod + curr.durationPeriods;
      const freeBetween = next.startPeriod - currEnd;
      if (freeBetween === 0) {
        conflicts.push({
          id: generateId('conflict'),
          type: 'CADENCE_VIOLATION',
          severity: 'ERROR',
          messageKey: 'conflict.cadenceViolation',
          messageParams: { day: dayIndex, periods: `${curr.startPeriod}-${next.startPeriod}`, facultyId: facultyId },
          dayIndex,
          periodIndex: curr.startPeriod,
          entryIds: [curr.id, next.id],
          facultyIds: [facultyId],
          sectionIds: [],
          subjectIds: [],
          resolutionHints: ['Insert at least one free period between these consecutive classes.']
        });
      }
      // freeBetween > 0: at least one unoccupied period (teaching or break
      // column) separates the sessions — cadence satisfied. breakColumns
      // therefore satisfy the gap implicitly; no extra check needed.
      void breakColumns;
    }
  }

  return conflicts;
}

/** Helper: find the first non-break slot on a given day. */
function findFirstNonBreakSlot(
  dayIndex: number,
  layout: GridLayout,
  gridBreaks: import('../models').Break[],
  breakColumns: Set<number>,
): number {
  for (let p = 0; p < layout.gridSlotsPerDay; p++) {
    if (breakColumns.has(p)) continue;
    let isBreak = false;
    for (const b of gridBreaks) {
      if (b.dayIndex !== null && b.dayIndex !== dayIndex) continue;
      if (p >= b.startPeriod && p < b.startPeriod + b.durationPeriods) {
        isBreak = true;
        break;
      }
    }
    if (!isBreak) return p;
  }
  return 0; // fallback
}

/** Phase 3: first-period ban validation (H21) — advisors/HODs/principals cannot teach first period.
 * This is checked separately even when cadence is not enforced.
 */
export function validateFirstPeriodBans(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable, config, affectedEntryIds, layout, gridBreaks, breakColumns } = ctx;
  if (!config.hardConstraints.enforceFirstPeriodBans) return [];

  const entries = affectedEntryIds
    ? timetable.entries.filter((e) => affectedEntryIds.includes(e.id))
    : timetable.entries;
  if (entries.length === 0) return [];

  // Find first non-break teaching slot for each day
  const firstSlotByDay = new Map<number, number>();
  for (let day = 0; day < config.workingDays.length; day++) {
    firstSlotByDay.set(day, findFirstNonBreakSlot(day, layout, gridBreaks, breakColumns));
  }

  const facultyById = new Map(config.faculty.map((f) => [f.id, f]));

  for (const entry of entries) {
    const faculty = facultyById.get(entry.facultyId);
    if (!faculty) continue;
    if (!isFirstPeriodBanned(faculty, advisorFacultyIdSet(config.sections))) continue;
    const firstSlot = firstSlotByDay.get(entry.dayIndex) ?? 0;
    if (entry.startPeriod === firstSlot) {
      conflicts.push(conflict('FIRST_PERIOD_BAN_VIOLATION', 'ERROR', 'conflict.firstPeriodBanViolation', { day: entry.dayIndex, period: firstSlot }, {
        entryIds: [entry.id],
        facultyIds: [entry.facultyId],
        dayIndex: entry.dayIndex,
        resolutionHints: ['Move this entry to a later period; advisors/HODs/principals cannot have first-period classes.']
      }));
    }
  }

  return conflicts;
}

export function validateElectiveGroups(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  // Build a map of elective groups by department
  const electiveGroupsByDept = new Map<string, import('../models').ElectiveGroup>();
  if (ctx.config.electiveGroups) {
    for (const group of ctx.config.electiveGroups) {
      electiveGroupsByDept.set(group.departmentId, group);
    }
  }

  // For each elective group, check that options meet at the same slots
  if (ctx.config.electiveGroups) {
    for (const group of ctx.config.electiveGroups) {
      // No department filter: a config carries exactly one department's
      // groups, and filtering on the first section silently skipped every
      // group of a sectionless department.
      // Check slot positions are defined
      if (!group.slotPositions || group.slotPositions.length === 0) {
        conflicts.push(
          conflict('ELECTIVE_SLOT_POSITIONS_MISSING', 'ERROR', 'conflict.electiveSlotPositionsMissing', {
            groupId: group.id,
            groupName: group.name,
          })
        );
        continue;
      }

      // Check that all options meet at the defined slot positions
      for (const option of group.options) {
        // Check each option has a subject, faculty, and room
        if (!option.subjectId) {
          conflicts.push(
            conflict('ELECTIVE_OPTION_MISSING_SUBJECT', 'ERROR', 'conflict.electiveOptionMissingSubject', {
              groupId: group.id,
              groupName: group.name,
            })
          );
        }
        if (!option.facultyId) {
          conflicts.push(
            conflict('ELECTIVE_OPTION_MISSING_FACULTY', 'ERROR', 'conflict.electiveOptionMissingFaculty', {
              groupId: group.id,
              groupName: group.name,
            })
          );
        }
        if (!option.roomId) {
          conflicts.push(
            conflict('ELECTIVE_OPTION_MISSING_ROOM', 'ERROR', 'conflict.electiveOptionMissingRoom', {
              groupId: group.id,
              groupName: group.name,
            })
          );
        }

        // Check capacity is set
        if (option.capacity <= 0) {
          conflicts.push(
            conflict('ELECTIVE_OPTION_INVALID_CAPACITY', 'ERROR', 'conflict.electiveOptionInvalidCapacity', {
              groupId: group.id,
              groupName: group.name,
              capacity: option.capacity,
            })
          );
        }
      }

      // Check for duplicate rooms across options within the group
      const roomIds = group.options.map((o) => o.roomId).filter((r): r is string => !!r);
      const uniqueRooms = new Set(roomIds);
      if (roomIds.length !== uniqueRooms.size) {
        conflicts.push(
          conflict('ELECTIVE_GROUP_DUPLICATE_ROOMS', 'ERROR', 'conflict.electiveGroupDuplicateRooms', {
            groupId: group.id,
            groupName: group.name,
          })
        );
      }

      // Check for duplicate faculty across options within the group
      const facultyIds = group.options.map((o) => o.facultyId).filter((f): f is string => !!f);
      const uniqueFaculty = new Set(facultyIds);
      if (facultyIds.length !== uniqueFaculty.size) {
        conflicts.push(
          conflict('ELECTIVE_GROUP_DUPLICATE_FACULTY', 'ERROR', 'conflict.electiveGroupDuplicateFaculty', {
            groupId: group.id,
            groupName: group.name,
          })
        );
      }
    }
  }

  // Entry-level elective/CDC/FREE placement is covered by
  // validateFixedInputs(); there is no cross-check between FREE filler and
  // elective options (different slot kinds by construction).

  return conflicts;
}

/**
 * Fixed-inputs validation (H02/H03/H12/H25/H27/H30).
 *
 * - ALLOTMENT_MISMATCH: a non-FREE entry for a (section, subject) with a
 *   primary allotment was taught by a different faculty member.
 * - FIXED_ENTRY_MOVED: a CDC/fixed entry in the timetable no longer matches
 *   its FixedSession (day/period/faculty/subject/section/duration).
 * - HOMEROOM_MISMATCH: a theory entry of a FIXED_HOMEROOM section is not in
 *   its homeroom (when the homeroom exists and fits).
 * - LAB_ROOM_UNAVAILABLE: a lab entry has no room although lab rooms exist.
 * - ELECTIVE_SLOT_OVERLAP / ELECTIVE_OPTION_CONFLICT /
 *   ELECTIVE_CAPACITY_EXCEEDED: placed elective options must all meet at
 *   the group slots, with distinct faculty/rooms per slot and capacity >=
 *   the largest participating section; no other participating-section entry
 *   may occupy a group slot.
 */
export function validateFixedInputs(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable, config } = ctx;
  const entries = timetable.entries ?? [];

  // --- H02 allotment binding -------------------------------------------------
  if (config.hardConstraints.enforceAllotment && config.teachingAllotments) {
    const primary = new Map<string, string>();
    for (const a of config.teachingAllotments) {
      if (!a.isPrimary) continue;
      primary.set(`${a.sectionId}:${a.subjectId}`, a.facultyId);
    }
    for (const entry of entries) {
      if (entry.kind === 'FREE_CLASS' || entry.kind === 'ELECTIVE' || entry.kind === 'CDC') continue;
      const bound = primary.get(`${entry.sectionId}:${entry.subjectId}`);
      if (bound && bound !== entry.facultyId) {
        conflicts.push(conflict('ALLOTMENT_MISMATCH', 'ERROR', 'conflict.allotmentMismatch', { bound, actual: entry.facultyId }, {
          entryIds: [entry.id], facultyIds: [entry.facultyId, bound],
          sectionIds: [entry.sectionId], subjectIds: [entry.subjectId],
          dayIndex: entry.dayIndex, periodIndex: entry.startPeriod,
          resolutionHints: ['The primary allotment binds this (section, subject) to the allotted faculty member.'],
        }));
      }
    }
  }

  // --- H03 CDC fixed sessions --------------------------------------------------
  if (config.fixedSessions) {
    const byFace = (sectionId: string, subjectId: string): typeof entries => entries.filter((e) => e.sectionId === sectionId && e.subjectId === subjectId);
    for (const fs of config.fixedSessions) {
      // Canonical stored form is 0-based teaching; only a value equal to
      // teachingPerDay can only be legacy 1-based (last period) — shift it.
      const expectedTeaching =
        ctx.layout.teachingPerDay > 0 && fs.startPeriod === ctx.layout.teachingPerDay
          ? fs.startPeriod - 1
          : fs.startPeriod;
      const expectedGrid = gridSlotForTeaching(ctx.layout, expectedTeaching);
      const candidates = byFace(fs.sectionId, fs.subjectId).filter((e) => e.kind === 'CDC' || e.isFixed);
      const match = candidates.find((e) => e.dayIndex === fs.dayIndex);
      if (!match) {
        conflicts.push(conflict('CDC_CONFLICT', 'ERROR', 'conflict.cdcMissing', { groupId: fs.id }, {
          sectionIds: [fs.sectionId], subjectIds: [fs.subjectId], facultyIds: [fs.facultyId],
          dayIndex: fs.dayIndex, periodIndex: expectedGrid >= 0 ? expectedGrid : null,
          resolutionHints: ['A CDC fixed class is missing from the timetable. Regenerate or restore it.'],
        }));
        continue;
      }
      if (match.startPeriod !== expectedGrid || match.facultyId !== fs.facultyId || match.durationPeriods !== fs.durationPeriods) {
        conflicts.push(conflict('FIXED_ENTRY_MOVED', 'ERROR', 'conflict.fixedEntryMoved', { groupId: fs.id }, {
          entryIds: [match.id], sectionIds: [fs.sectionId], subjectIds: [fs.subjectId], facultyIds: [fs.facultyId],
          dayIndex: match.dayIndex, periodIndex: match.startPeriod,
          resolutionHints: ['CDC fixed entries cannot be moved. Restore the original slot.'],
        }));
      }
    }
  }

  // --- H25 homeroom + H27 lab rooms -------------------------------------------
  const roomById = new Map(config.rooms.map((r) => [r.id, r]));
  const sectionById = new Map(config.sections.map((x) => [x.id, x]));
  const subjectById = new Map(config.subjects.map((x) => [x.id, x]));
  const hasLabRooms = config.rooms.some((r) => r.active && (r.type === 'LAB' || r.type === 'GENERAL'));
  for (const entry of entries) {
    if (entry.kind === 'FREE_CLASS') continue;
    // Elective entries live in dedicated option rooms, not the section
    // homeroom (csps Q10 applies to section classes; elective capacity
    // is checked below against participating strengths).
    if (entry.kind === 'ELECTIVE') continue;
    const subject = subjectById.get(entry.subjectId);
    const section = sectionById.get(entry.sectionId);
    if (!subject || !section) continue;
    if (subject.type === 'LAB') {
      if (hasLabRooms && !entry.roomId) {
        conflicts.push(conflict('LAB_ROOM_UNAVAILABLE', 'ERROR', 'conflict.labRoomUnavailable', {}, {
          entryIds: [entry.id], sectionIds: [entry.sectionId], subjectIds: [entry.subjectId],
          dayIndex: entry.dayIndex, periodIndex: entry.startPeriod,
          resolutionHints: ['Every lab block needs a lab room. Assign one or regenerate.'],
        }));
      }
    } else if (section.roomBindingMode === 'FIXED_HOMEROOM' && section.roomId) {
      const home = roomById.get(section.roomId);
      if (home && home.capacity >= section.studentCount && entry.roomId !== section.roomId) {
        conflicts.push(conflict('HOMEROOM_MISMATCH', 'ERROR', 'conflict.homeroomMismatch', {}, {
          entryIds: [entry.id], sectionIds: [entry.sectionId], subjectIds: [entry.subjectId],
          dayIndex: entry.dayIndex, periodIndex: entry.startPeriod,
          resolutionHints: ['Theory sessions of this section must use its homeroom.'],
        }));
      }
    }
  }

  // --- H11-H14 placed electives ----------------------------------------------
  if (config.electiveGroups) {
    for (const group of config.electiveGroups) {
      const groupEntries = entries.filter((e) => e.electiveGroupId === group.id);
      if (groupEntries.length === 0) continue; // config-level checks cover missing groups
      const expectedGrid = new Set(
        (group.slotPositions ?? []).map((pos) => {
          // Canonical stored form is 0-based; only teachingPerDay itself
          // is unambiguously legacy 1-based (last period).
          const tp = ctx.layout.teachingPerDay > 0 && pos === ctx.layout.teachingPerDay ? pos - 1 : pos;
          return gridSlotForTeaching(ctx.layout, tp);
        }).filter((g) => g >= 0),
      );
      // capacity
      const maxSectionStrength = Math.max(0, ...group.sectionsEligible.map((id) => sectionById.get(id)?.studentCount ?? 0));
      for (const option of group.options) {
        if (option.capacity > 0 && option.capacity < maxSectionStrength) {
          conflicts.push(conflict('ELECTIVE_CAPACITY_EXCEEDED', 'ERROR', 'conflict.electiveCapacityExceeded', { groupId: group.id }, {
            sectionIds: group.sectionsEligible, subjectIds: [option.subjectId], facultyIds: [option.facultyId],
            resolutionHints: ['An elective option room is smaller than a participating section.'],
          }));
        }
      }
      // slots + distinct faculty/room per slot
      const bySlot = new Map<string, typeof entries>();
      for (const e of groupEntries) {
        const key = `${e.dayIndex}:${e.startPeriod}`;
        const arr = bySlot.get(key) ?? [];
        arr.push(e);
        bySlot.set(key, arr);
        if (!expectedGrid.has(e.startPeriod)) {
          conflicts.push(conflict('ELECTIVE_SLOT_OVERLAP', 'ERROR', 'conflict.electiveSlotOverlap', { groupId: group.id }, {
            entryIds: [e.id], sectionIds: group.sectionsEligible, dayIndex: e.dayIndex, periodIndex: e.startPeriod,
            resolutionHints: ['Elective entries must sit on the group slot positions.'],
          }));
        }
      }
      for (const [key, slotEntries] of bySlot) {
        const [dayStr, periodStr] = key.split(':');
        const facs = slotEntries.map((e) => e.facultyId);
        const rms = slotEntries.map((e) => e.roomId).filter(Boolean);
        if (new Set(facs).size !== facs.length || new Set(rms).size !== rms.length) {
          conflicts.push(conflict('ELECTIVE_OPTION_CONFLICT', 'ERROR', 'conflict.electiveOptionConflict', { groupId: group.id }, {
            entryIds: slotEntries.map((e) => e.id), sectionIds: group.sectionsEligible,
            dayIndex: Number(dayStr), periodIndex: Number(periodStr),
            resolutionHints: ['Each elective option needs a distinct faculty and room at every group slot.'],
          }));
        }
        // participating sections must have no other entry at group slots
        const optionIds = new Set(slotEntries.map((e) => e.id));
        for (const other of entries) {
          if (optionIds.has(other.id) || other.electiveGroupId === group.id) continue;
          if (!group.sectionsEligible.includes(other.sectionId)) continue;
          if (other.dayIndex !== Number(dayStr)) continue;
          if (other.startPeriod <= Number(periodStr) && Number(periodStr) < other.startPeriod + other.durationPeriods) {
            conflicts.push(conflict('ELECTIVE_SLOT_OVERLAP', 'ERROR', 'conflict.electiveSlotOverlap', { groupId: group.id }, {
              entryIds: [other.id], sectionIds: [other.sectionId], dayIndex: other.dayIndex, periodIndex: other.startPeriod,
              resolutionHints: ['A participating section already has a class at this elective slot.'],
            }));
          }
        }
      }
    }
  }

  return conflicts;
}

export function validateFatigueAndGaps(ctx: ValidationContext): Conflict[] {
  const conflicts: Conflict[] = [];
  const { timetable, config, affectedEntryIds } = ctx;
  const { maxConsecutiveTheory, maxGapsPerDay } = config.generationSettings;
  
  if (maxConsecutiveTheory === null && maxGapsPerDay === null) return conflicts;
  
  const subjectById = new Map(config.subjects.map((s) => [s.id, s]));

  // Evaluate per section, per day
  const sectionIdsToCheck = affectedEntryIds
    ? new Set(timetable.entries.filter(e => affectedEntryIds.includes(e.id)).map(e => e.sectionId))
    : new Set(config.sections.map(s => s.id));

  for (const sectionId of sectionIdsToCheck) {
    for (let day = 0; day < config.workingDays.length; day++) {
      const dailyEntries = timetable.entries
        .filter(e => e.sectionId === sectionId && e.dayIndex === day)
        .sort((a, b) => a.startPeriod - b.startPeriod);
        
      if (dailyEntries.length === 0) continue;

      // Fatigue check
      if (maxConsecutiveTheory !== null) {
        let consecutiveCount = 0;
        let consecutiveIds: string[] = [];
        let prevEnd = -1;
        for (const entry of dailyEntries) {
          // A break column (e.g. lunch) between two sessions breaks the
          // consecutive-theory streak — the day is genuinely interrupted.
          if (prevEnd >= 0) {
            for (const bc of ctx.breakColumns) {
              if (bc >= prevEnd && bc < entry.startPeriod) {
                consecutiveCount = 0;
                consecutiveIds = [];
                break;
              }
            }
          }
          prevEnd = entry.startPeriod + entry.durationPeriods;
          const subject = subjectById.get(entry.subjectId);
          if (subject && subject.type === 'THEORY') {
            consecutiveCount++;
            consecutiveIds.push(entry.id);
            if (consecutiveCount > maxConsecutiveTheory) {
              // Only report if affected
              if (!affectedEntryIds || consecutiveIds.some(id => affectedEntryIds.includes(id))) {
                conflicts.push(conflict('FATIGUE_EXCEEDED', 'WARNING', 'conflict.fatigueExceeded', { count: consecutiveCount, limit: maxConsecutiveTheory }, {
                  entryIds: [...consecutiveIds],
                  sectionIds: [sectionId],
                  dayIndex: day,
                  resolutionHints: ['Insert a gap or a lab session to break up consecutive theory sessions.']
                }));
              }
            }
          } else {
            consecutiveCount = 0;
            consecutiveIds = [];
          }
        }
      }

      // Gap check
      if (maxGapsPerDay !== null) {
        let gaps = 0;
        for (let i = 0; i < dailyEntries.length - 1; i++) {
          const curr = dailyEntries[i];
          const next = dailyEntries[i + 1];
          const gapSize = next.startPeriod - (curr.startPeriod + curr.durationPeriods);
          
          if (gapSize > 0) {
            // Is it a break? Grid-coordinate spans (same frame as entries).
            let breakCoverage = 0;
            for (const b of ctx.gridBreaks) {
              if (b.dayIndex === null || b.dayIndex === day) {
                const bStart = b.startPeriod;
                const bEnd = b.startPeriod + b.durationPeriods;
                const gapStart = curr.startPeriod + curr.durationPeriods;
                const gapEnd = next.startPeriod;
                
                const overlapStart = Math.max(bStart, gapStart);
                const overlapEnd = Math.min(bEnd, gapEnd);
                if (overlapStart < overlapEnd) {
                  breakCoverage += (overlapEnd - overlapStart);
                }
              }
            }
            if (gapSize > breakCoverage) {
              gaps += (gapSize - breakCoverage);
            }
          }
        }

        if (gaps > maxGapsPerDay) {
          const entryIds = dailyEntries.map(e => e.id);
          if (!affectedEntryIds || entryIds.some(id => affectedEntryIds.includes(id))) {
            conflicts.push(conflict('EXCESSIVE_GAPS', 'WARNING', 'conflict.excessiveGaps', { count: gaps, limit: maxGapsPerDay }, {
              entryIds,
              sectionIds: [sectionId],
              dayIndex: day,
              resolutionHints: ['Compact the schedule to reduce gaps between sessions.']
            }));
          }
        }
      }
    }
  }

  // Faculty Burnout Guard: check continuous teaching across sections per day
  if (maxConsecutiveTheory !== null) {
    const facultyIdsToCheck = affectedEntryIds
      ? new Set(timetable.entries.filter(e => affectedEntryIds.includes(e.id)).map(e => e.facultyId))
      : new Set(config.faculty.map(f => f.id));

    for (const facultyId of facultyIdsToCheck) {
      for (let day = 0; day < config.workingDays.length; day++) {
        const dailyEntries = timetable.entries
          .filter(e => e.facultyId === facultyId && e.dayIndex === day)
          .sort((a, b) => a.startPeriod - b.startPeriod);

        if (dailyEntries.length <= 1) continue;

        let consecutiveCount = 0;
        let consecutiveIds: string[] = [];
        let prevEnd = -1;

        for (const entry of dailyEntries) {
          if (prevEnd >= 0) {
            let hasBreak = false;
            for (const bc of ctx.breakColumns) {
              if (bc >= prevEnd && bc < entry.startPeriod) {
                hasBreak = true;
                break;
              }
            }
            if (hasBreak || entry.startPeriod > prevEnd) {
              consecutiveCount = 0;
              consecutiveIds = [];
            }
          }
          prevEnd = entry.startPeriod + entry.durationPeriods;
          consecutiveCount += entry.durationPeriods;
          consecutiveIds.push(entry.id);

          if (consecutiveCount > maxConsecutiveTheory) {
            if (!affectedEntryIds || consecutiveIds.some(id => affectedEntryIds.includes(id))) {
              conflicts.push(conflict('FATIGUE_EXCEEDED', 'WARNING', 'conflict.facultyFatigueExceeded', { count: consecutiveCount, limit: maxConsecutiveTheory }, {
                entryIds: [...consecutiveIds],
                facultyIds: [facultyId],
                dayIndex: day,
                resolutionHints: ['Faculty has excessive continuous teaching periods across sections. Add a free period or reassign a section to prevent burnout.']
              }));
            }
          }
        }
      }
    }
  }

  return conflicts;
}
