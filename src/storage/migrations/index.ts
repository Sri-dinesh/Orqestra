import { MigrationError } from '@/domain/errors';
import {
  APPLICATION_VERSION,
  DEFAULT_GENERATION_SETTINGS,
  DEFAULT_HARD_CONSTRAINTS,
  DEFAULT_SOFT_WEIGHTS,
  SCHEMA_VERSION,
} from '@/domain/policies';
import { computeConfigurationFingerprint } from '@/domain/configuration/normalize';
import type { PersistedWorkspace } from '../workspace-document';
import type { TimetableConfiguration } from '@/domain/models';

type MigrationFn = (data: Record<string, unknown>) => Record<string, unknown>;

/**
 * Ordered migrations. Migration N converts schema N-1 → N.
 * Example future entry:
 *   2: (d) => ({ ...d, payload: { ...d.payload, terms: [] } }),
 */
const MIGRATIONS: Record<number, MigrationFn> = {
  /** v1 → v2: add timetable versioning (versionHistory defaults to []). */
  2: (d) => {
    const payload = (d['payload'] ?? d) as Record<string, unknown>;
    const timetables = Array.isArray(payload['timetables']) ? (payload['timetables'] as Record<string, unknown>[]) : [];
    return {
      ...d,
      payload: {
        ...payload,
        timetables: timetables.map((t) => ({ ...t, versionHistory: t['versionHistory'] ?? [] })),
      },
    };
  },
  /** v2 → v3: add the institution profile (collegeDetails, all-empty default). */
  3: (d) => {
    const payload = (d['payload'] ?? d) as Record<string, unknown>;
    return {
      ...d,
      payload: {
        ...payload,
        collegeDetails: payload['collegeDetails'] ?? {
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
        },
      },
    };
  },
  /**
   * v3 → v4: periods-per-day counts teaching periods only.
   * - Rooms/breaks default to [] when absent (breaks previously didn't persist).
   * - Each department sheds its enclosed all-day break durations from
   *   periodsPerDay, so usable capacity is unchanged.
   * - Break startPeriod values move from grid to teaching coordinates:
   *   all-day breaks shift left past earlier break columns, day-specific
   *   overlays shift past enclosed break columns. The rendered grid is
   *   identical, so stored entries, availability windows and conflicts stay
   *   valid without remapping.
   */
  4: (d) => {
    const payload = (d['payload'] ?? d) as Record<string, unknown>;
    const num = (v: unknown): number =>
      typeof v === 'number' && Number.isFinite(v) ? v : 0;
    const departments = (Array.isArray(payload['departments']) ? payload['departments'] : []) as Record<string, unknown>[];
    const rawBreaks = (Array.isArray(payload['breaks']) ? payload['breaks'] : []) as Record<string, unknown>[];

    const allDay = rawBreaks
      .map((b, i) => ({ b, i }))
      .filter(({ b }) => b['dayIndex'] === null || b['dayIndex'] === undefined)
      .sort((x, y) => num(x.b['startPeriod']) - num(y.b['startPeriod']) || x.i - y.i);

    // Teaching-coordinate position per all-day break (stable order).
    const allDayPos = new Map<Record<string, unknown>, number>();
    let columnsBefore = 0;
    for (const { b } of allDay) {
      allDayPos.set(b, num(b['startPeriod']) - columnsBefore);
      columnsBefore += Math.max(0, num(b['durationPeriods']));
    }

    const migratedBreaks = rawBreaks.map((b) => {
      if (b['dayIndex'] === null || b['dayIndex'] === undefined) {
        return { ...b, startPeriod: Math.max(0, allDayPos.get(b) ?? num(b['startPeriod'])) };
      }
      const s = num(b['startPeriod']);
      let shift = 0;
      for (const { b: a } of allDay) {
        const aStart = num(a['startPeriod']);
        if (aStart < s) shift += Math.min(Math.max(0, num(a['durationPeriods'])), s - aStart);
      }
      return { ...b, startPeriod: Math.max(0, s - shift) };
    });

    const migratedDepartments = departments.map((dept) => {
      const oldP = num(dept['periodsPerDay']);
      let enclosed = 0;
      for (const { b } of allDay) {
        if (num(b['startPeriod']) < oldP) enclosed += Math.max(0, num(b['durationPeriods']));
      }
      return { ...dept, periodsPerDay: Math.max(1, oldP - enclosed) };
    });

    return {
      ...d,
      payload: {
        ...payload,
        rooms: payload['rooms'] ?? [],
        breaks: migratedBreaks,
        departments: migratedDepartments,
      },
    };
  },
  /** v4 → v5: add timetable metadata and selection state. */
  5: (d) => {
    const payload = (d['payload'] ?? d) as Record<string, unknown>;
    const timetables = Array.isArray(payload['timetables'])
      ? (payload['timetables'] as Record<string, unknown>[])
      : [];

    return {
      ...d,
      payload: {
        ...payload,
        activeTimetableId: payload['activeTimetableId'] ?? null,
        timetables: timetables.map((t, index) => ({
          ...t,
          name:
            typeof t['name'] === 'string' && t['name'].trim()
              ? t['name']
              : `Timetable ${index + 1}`,
          description: typeof t['description'] === 'string' ? t['description'] : '',
        })),
      },
    };
  },
  /**
   * v5 → v6: data foundation for the allotment/CDC/elective model.
   * - New collections default to empty.
   * - Sections resolve their homeroom (roomNo → roomId) and advisor
   *   (name → faculty id); unmatched values are reported, never dropped.
   * - Faculty get rank/staff-kind/load-band/availability-mode defaults.
   * - Existing timetable entries get kind/priority/isFixed defaults.
   */
  6: (d) => {
    const payload = (d['payload'] ?? d) as Record<string, unknown>;
    const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
    const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);

    const rooms = arr(payload['rooms']);
    const faculty = arr(payload['faculty']);
    const roomKey = (code: string) => code.toLowerCase();
    const nameKey = (name: string) => name.toLowerCase();
    const roomByCode = new Map<string, string>();
    for (const r of rooms) {
      const code = str(r['code']);
      if (code) roomByCode.set(roomKey(code), str(r['id']));
    }
    const facultyByName = new Map<string, string>();
    for (const f of faculty) {
      const name = str(f['name']);
      if (name) facultyByName.set(nameKey(name), str(f['id']));
    }

    const unresolvedRoomNos: string[] = [];
    const unresolvedAdvisors: string[] = [];

    const sections = arr(payload['sections']).map((s) => {
      const roomNo = str(s['roomNo']);
      const resolvedRoomId = s['roomId'] ?? (roomNo ? roomByCode.get(roomKey(roomNo)) ?? null : null);
      if (!resolvedRoomId && roomNo) unresolvedRoomNos.push(roomNo);

      const advisor = str(s['classAdvisor']);
      const resolvedAdvisorId =
        s['classAdvisorFacultyId'] ?? (advisor ? facultyByName.get(nameKey(advisor)) ?? null : null);
      if (!resolvedAdvisorId && advisor) unresolvedAdvisors.push(advisor);

      const year = typeof s['year'] === 'number' ? (s['year'] as number) : 1;
      return {
        ...s,
        roomId: resolvedRoomId,
        roomBindingMode: s['roomBindingMode'] ?? (resolvedRoomId ? 'FIXED_HOMEROOM' : 'AUTO'),
        classAdvisorFacultyId: resolvedAdvisorId,
        labBatches: Array.isArray(s['labBatches']) ? s['labBatches'] : [],
        isFinalYear: typeof s['isFinalYear'] === 'boolean' ? s['isFinalYear'] : year >= 4,
      };
    });

    const subjects = arr(payload['subjects']).map((s) => ({
      ...s,
      labInstructorIds: Array.isArray(s['labInstructorIds']) ? s['labInstructorIds'] : [],
      isElective: typeof s['isElective'] === 'boolean' ? s['isElective'] : s['type'] === 'ELECTIVE',
      preferredRoomIds: Array.isArray(s['preferredRoomIds']) ? s['preferredRoomIds'] : [],
    }));

    const migratedFaculty = faculty.map((f) => ({
      ...f,
      rank: f['rank'] ?? null,
      staffKind: f['staffKind'] ?? 'TEACHING',
      departmentIds: Array.isArray(f['departmentIds'])
        ? f['departmentIds']
        : [f['departmentId']].filter(Boolean),
      isHod: typeof f['isHod'] === 'boolean' ? f['isHod'] : false,
      isPrincipal: typeof f['isPrincipal'] === 'boolean' ? f['isPrincipal'] : false,
      minPeriodsPerWeek: f['minPeriodsPerWeek'] ?? null,
      availabilityMode: f['availabilityMode'] ?? 'WINDOWS',
      blockFirstPeriod: typeof f['blockFirstPeriod'] === 'boolean' ? f['blockFirstPeriod'] : false,
    }));

    const departments = arr(payload['departments']);
    const breaks = arr(payload['breaks']);
    const teachingAllotments = Array.isArray(payload['teachingAllotments']) ? payload['teachingAllotments'] : [];
    const fixedSessions = Array.isArray(payload['fixedSessions']) ? payload['fixedSessions'] : [];
    const electiveGroups = Array.isArray(payload['electiveGroups']) ? payload['electiveGroups'] : [];

    // Stored timetables keep their snapshot, but its fingerprint must include
    // the new scheduling inputs so "stale" stays meaningful after migration.
    const fingerprintFor = (departmentId: string): string | null => {
      const department = departments.find((d) => d['id'] === departmentId);
      if (!department) return null;
      const config = {
        workingDays: department['workingDays'] ?? [],
        periodsPerDay: department['periodsPerDay'] ?? 1,
        periodDefinitions: [],
        sections: sections.filter((s) => (s as Record<string, unknown>)['departmentId'] === departmentId),
        subjects: subjects.filter((s) => (s as Record<string, unknown>)['departmentId'] === departmentId),
        faculty: migratedFaculty.filter((f) => (f as Record<string, unknown>)['departmentId'] === departmentId),
        rooms,
        breaks,
        hardConstraints: DEFAULT_HARD_CONSTRAINTS,
        softWeights: DEFAULT_SOFT_WEIGHTS,
        generationSettings: DEFAULT_GENERATION_SETTINGS,
        teachingAllotments,
        fixedSessions,
        electiveGroups,
      } as unknown as TimetableConfiguration;
      return computeConfigurationFingerprint(config);
    };

    const timetables = arr(payload['timetables']).map((t) => {
      const entries = arr(t['entries']).map((e) => {
        const duration = typeof e['durationPeriods'] === 'number' ? (e['durationPeriods'] as number) : 1;
        return {
          ...e,
          kind: e['kind'] ?? (duration > 1 ? 'LAB_BATCH' : 'CLASS'),
          priorityTier: e['priorityTier'] ?? 'CLASS',
          isFixed: typeof e['isFixed'] === 'boolean' ? e['isFixed'] : false,
        };
      });
      const departmentId = str(t['departmentId']);
      const fingerprint = departmentId ? fingerprintFor(departmentId) : null;
      const snapshot = t['configurationSnapshot'] as Record<string, unknown> | undefined;
      return {
        ...t,
        generationScope: t['generationScope'] ?? 'DEPARTMENT',
        runId: t['runId'] ?? null,
        configurationSnapshot:
          snapshot && fingerprint ? { ...snapshot, fingerprint } : snapshot,
        entries,
      };
    });

    return {
      ...d,
      payload: {
        ...payload,
        sections,
        subjects,
        faculty: migratedFaculty,
        timetables,
        teachingAllotments,
        fixedSessions,
        electiveGroups,
        migrationReport:
          payload['migrationReport'] ?? {
            schemaVersion: SCHEMA_VERSION,
            unresolvedRoomNos: [...new Set(unresolvedRoomNos)],
            unresolvedAdvisors: [...new Set(unresolvedAdvisors)],
          },
      },
    };
  },
};

/** Run the migration chain old → current (§32). Returns null if unusable. */
export function migrateWorkspace(raw: Record<string, unknown>): PersistedWorkspace | null {
  const version = raw['schemaVersion'];
  if (typeof version !== 'number' || version < 1) {
    throw new MigrationError('Persisted data has no valid schema version.');
  }
  if (version > SCHEMA_VERSION) {
    throw new MigrationError(
      `Persisted schema version ${version} is newer than supported version ${SCHEMA_VERSION}.`,
    );
  }

  let data: Record<string, unknown> = raw;
  for (let v = version; v < SCHEMA_VERSION; v++) {
    const migration = MIGRATIONS[v + 1];
    if (!migration) {
      throw new MigrationError(`Missing migration from schema v${v} to v${v + 1}.`);
    }
    data = migration(data);
  }
  return finalize(data);
}

function finalize(data: Record<string, unknown>): PersistedWorkspace {
  return {
    schemaVersion: SCHEMA_VERSION,
    applicationVersion: APPLICATION_VERSION,
    createdAt:
      typeof data['createdAt'] === 'string' ? (data['createdAt'] as string) : new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    payload: (data['payload'] ?? data) as PersistedWorkspace['payload'],
  };
}
