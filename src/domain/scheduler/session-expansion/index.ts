import type { FacultyId, SectionId, SessionUnitId, SubjectId } from '../../models/ids';
import type { Section, Subject, LabBatch, TeachingAllotment, FixedSession } from '../../models';
import type { BatchMode } from '../../enums';

export interface SessionUnit {
  id: SessionUnitId;
  sectionId: SectionId;
  subjectId: SubjectId;
  durationPeriods: number;
  eligibleFacultyIds: FacultyId[];
  /** Optional lab instructor IDs for lab sessions. */
  labInstructorIds?: FacultyId[];
  /** Batch IDs this unit applies to (undefined = whole section). */
  batchIds?: string[];
  /** Higher priority is scheduled earlier. */
  priority: number;
  sessionIndex: number;
  /** For batched labs, which batch within the group (used for sequential). */
  batchIndex?: number;
  /** Elective options are placed by the solver (group × day × position), never expanded. */
  kind?: 'CLASS' | 'LAB_BATCH' | 'ELECTIVE';
  electiveGroupId?: string;
  /** When the subject is a batched lab, entries for one weekly session are created per batch row. */
  perBatchEntries?: boolean;
}

export interface BatchExpansionResult {
  units: SessionUnit[];
  /** Map from section ID to number of batches (for debugging). */
  batchesPerSection: Map<SectionId, number>;
}

/**
 * Expand section requirements into schedulable session units (§6, §73).
 * Supports lab batches with PARALLEL or SEQUENTIAL modes.
 *
 * - PARALLEL: one session unit covers all batches at the same time, with different
 *   faculty/instructors/rooms per batch. The section is blocked for the whole slot.
 * - SEQUENTIAL: each batch gets its own session unit (sessionCount × batchCount units).
 * - No batches: whole-section unit (theory or non-batched lab).
 */
export function expandRequirements(config: {
  sections: Section[];
  subjects: Subject[];
  labBatchesBySection?: Map<SectionId, LabBatch[]>;
  allotments?: TeachingAllotment[];
  fixedSessions?: FixedSession[];
  electiveSubjectIds?: Set<string>;
}): BatchExpansionResult {
  const sessions: SessionUnit[] = [];
  const batchesPerSection = new Map<SectionId, number>();
  const subjectById = new Map(config.subjects.map((s) => [s.id, s]));
  const primaryAllotment = new Map<string, string>();
  for (const a of config.allotments ?? []) {
    if (a.isPrimary) primaryAllotment.set(`${a.sectionId}|${a.subjectId}`, a.facultyId);
  }
  const fixedPerPair = new Map<string, number>();
  for (const fs of config.fixedSessions ?? []) {
    const key = `${fs.sectionId}|${fs.subjectId}`;
    fixedPerPair.set(key, (fixedPerPair.get(key) ?? 0) + 1);
  }

  for (const section of config.sections) {
    if (!section.active) continue;
    const batches = config.labBatchesBySection?.get(section.id) ?? section.labBatches ?? [];
    batchesPerSection.set(section.id, batches.length);

    for (const req of section.subjectRequirements) {
      if (req.sessionsPerWeek <= 0) continue;
      const subject = subjectById.get(req.subjectId);
      if (!subject || !subject.active) continue;
      if (!subject.eligibleSectionIds.includes(section.id)) continue;
      if (config.electiveSubjectIds?.has(subject.id)) continue;
      const sessionsNeeded = req.sessionsPerWeek - (fixedPerPair.get(`${section.id}|${subject.id}`) ?? 0);
      if (sessionsNeeded <= 0) continue;
      // Allotment binding (H02): primary allotment faculty only; fall back to the eligibility pool.
      const bound = primaryAllotment.get(`${section.id}|${subject.id}`);
      const eligibleFaculty = (bound ? [bound] : subject.eligibleFacultyIds.filter((fid) => fid.length > 0)).filter((fid) => fid.length > 0);
      const batchMode = (subject.batchMode ??
        (batches.length > 0 ? 'PARALLEL' : undefined)) as BatchMode | undefined;

      if (subject.type === 'LAB' && batches.length > 0 && batchMode) {
        // Lab with batches: expand according to batch mode
        const instructorPool = subject.labInstructorIds ?? [];
        if (batchMode === 'PARALLEL') {
          // Parallel: each weekly session becomes ONE unit covering all batches
          // at the same time. The unit's batchIds lists all batches.
          for (let i = 0; i < sessionsNeeded; i++) {
            sessions.push({
              id: `${section.id}:${subject.id}:${i + 1}`,
              sectionId: section.id,
              subjectId: subject.id,
              durationPeriods: subject.durationPeriods,
              eligibleFacultyIds: [...eligibleFaculty].sort(),
              labInstructorIds: instructorPool.length > 0 ? [...instructorPool] : undefined,
              batchIds: batches.map((b) => b.id),
              priority: 0,
              sessionIndex: i,
              kind: 'LAB_BATCH',
              perBatchEntries: true,
            });
          }
        } else {
          // Sequential: each weekly session × each batch = separate unit
          // Each unit is for a specific batch only.
          for (let i = 0; i < sessionsNeeded; i++) {
            for (let b = 0; b < batches.length; b++) {
              const batch = batches[b];
              sessions.push({
                id: `${section.id}:${subject.id}:${i + 1}:${batch.id}`,
                sectionId: section.id,
                subjectId: subject.id,
                durationPeriods: subject.durationPeriods,
                eligibleFacultyIds: [...eligibleFaculty].sort(),
                labInstructorIds: instructorPool.length > 0 ? [...instructorPool] : undefined,
                batchIds: [batch.id],
                priority: 0,
                sessionIndex: i,
                batchIndex: b,
                kind: 'LAB_BATCH',
              });
            }
          }
        }
      } else {
        // Whole-section session (theory or non-batched lab)
        const instructorPool = subject.type === 'LAB' && subject.labInstructorIds
          ? subject.labInstructorIds
          : undefined;
        for (let i = 0; i < sessionsNeeded; i++) {
          sessions.push({
            id: `${section.id}:${subject.id}:${i + 1}`,
            sectionId: section.id,
            subjectId: subject.id,
            durationPeriods: subject.durationPeriods,
            eligibleFacultyIds: [...eligibleFaculty].sort(),
            labInstructorIds: instructorPool?.length ? [...instructorPool] : undefined,
            priority: 0,
            sessionIndex: i,
          });
        }
      }
    }
  }
  assignPriorities(sessions, config);
  return { units: sessions, batchesPerSection };
}

/** Variable ordering priority (§7, §77): hardest sessions first —
 * labs, scarce faculty, section capacity pressure, stable tie-break by ID.
 */
function assignPriorities(sessions: SessionUnit[], config: { sections: Section[]; subjects: Subject[] }): void {
  const facultyUse = new Map<string, number>();
  for (const s of sessions) {
    for (const fid of s.eligibleFacultyIds) {
      facultyUse.set(fid, (facultyUse.get(fid) ?? 0) + 1);
    }
  }
  const sectionLoad = new Map<string, number>();
  for (const s of sessions) {
    sectionLoad.set(s.sectionId, (sectionLoad.get(s.sectionId) ?? 0) + s.durationPeriods);
  }

  const subjectById = new Map(config.subjects.map((s) => [s.id, s]));

  for (const s of sessions) {
    const subject = subjectById.get(s.subjectId);
    let priority = 0;
    if (s.durationPeriods > 1) priority += 100; // labs first
    priority += Math.max(0, 50 - s.eligibleFacultyIds.length * 10); // fewest faculty first
    const section = config.sections.find((sec) => sec.id === s.sectionId);
    if (section) {
      const cap = section.subjectRequirements.reduce((acc, r) => {
        const sub = config.subjects.find((x) => x.id === r.subjectId);
        return acc + (sub ? r.sessionsPerWeek * sub.durationPeriods : 0);
      }, 0);
      priority += Math.floor(cap / 4); // denser sections earlier
    }
    priority += s.id.length; // stable, negligible tie influence
    priority += (subject?.sessionsPerWeek ?? 1);
    s.priority = priority;
  }
}

/** Deterministic descending sort by priority, then stable ID. */
export function orderSessions(sessions: SessionUnit[]): SessionUnit[] {
  return [...sessions].sort((a, b) =>
    b.priority !== a.priority
      ? b.priority - a.priority
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0,
  );
}
