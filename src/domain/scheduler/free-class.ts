import type { Break, Room, Section, TimetableEntry } from '../models';
import { generateId } from '../models/ids';

/**
 * FREE_CLASS allocator (H23, §7.9, Mode B).
 *
 * After the hard solve and the soft post-pass, final-year sections still
 * have gaps (idle teaching slots). Each idle teaching period gets a FREE /
 * SELF-STUDY entry supervised by no one (facultyId stays the section's own
 * placeholder empty string so validators skip it via kind === 'FREE_CLASS')
 * and placed in, in preference order (never on a group elective slot of
 * a group the section participates in — H12):
 *
 *   1. the section's own homeroom, if free at that slot;
 *   2. a room vacated by a lab that ends/starts around that slot (a LAB room
 *      free at the slot whose previous occupant is not this section);
 *   3. any free theory room.
 *
 * Entries carry kind 'FREE_CLASS', priorityTier 'FREE_CLASS',
 * allocatedFromVacantRoom when they used a lab room, and are excluded from
 * requirement counts by the validator. Deterministic: sections, days and
 * periods are scanned in stable order.
 */

export interface FreeClassInput {
  entries: TimetableEntry[];
  sections: Section[];
  rooms: Room[];
  breaks: Break[];
  workingDaysCount: number;
  /** Grid columns per day (including all-day break columns). */
  periodsPerDay: number;
  /** Teaching periods per day (for break-column awareness only). */
  teachingPerDay: number;
  /**
   * Group elective slots (grid columns) whose participating sections are
   * reserved. A FREE_CLASS placed on a group slot of the section's own
   * group would violate H12 (validateFixedInputs flags any other entry
   * of a participating section at a group slot), so the allocator skips
   * those (section, day, period) cells. Canonical teaching→grid mapped
   * by the caller (see `slotPositions` on ElectiveGroup).
   */
  electiveBlockedSlots?: Array<{ sectionIds: string[]; gridStart: number }>;
}

export interface FreeClassResult {
  entries: TimetableEntry[];
  placedCount: number;
  /** 0..1 share of FREE_CLASS entries placed in a lab-vacated room. */
  vacantRoomUtilisation: number;
}

export const FREE_CLASS_SUBJECT_ID = '__FREE_CLASS__';

export function allocateFreeClasses(input: FreeClassInput): FreeClassResult {
  const { entries, sections, rooms, breaks, workingDaysCount, periodsPerDay } = input;
  const result: TimetableEntry[] = [...entries];
  if (workingDaysCount <= 0 || periodsPerDay <= 0) {
    return { entries: result, placedCount: 0, vacantRoomUtilisation: 0 };
  }

  const isBreakColumn = (day: number, p: number): boolean =>
    breaks.some((b) => {
      if (b.dayIndex !== null && b.dayIndex !== day) return false;
      return p >= b.startPeriod && p < b.startPeriod + Math.max(1, b.durationPeriods);
    });

  const slotTakenBySection = (sectionId: string, day: number, p: number): boolean =>
    result.some(
      (e) =>
        e.sectionId === sectionId &&
        e.dayIndex === day &&
        p >= e.startPeriod &&
        p < e.startPeriod + e.durationPeriods,
    );

  const isElectiveReserved = (sectionId: string, p: number): boolean =>
    (input.electiveBlockedSlots ?? []).some(
      (b) => b.gridStart === p && b.sectionIds.includes(sectionId),
    );

  const slotTakenInRoom = (roomId: string, day: number, p: number): boolean =>
    result.some(
      (e) =>
        e.roomId === roomId &&
        e.dayIndex === day &&
        p >= e.startPeriod &&
        p < e.startPeriod + e.durationPeriods,
    );

  const labRooms = rooms.filter((r) => r.active && (r.type === 'LAB' || r.type === 'GENERAL'));
  const theoryRooms = rooms.filter((r) => r.active && (r.type === 'THEORY' || r.type === 'GENERAL'));

  let placed = 0;
  let placedInLabRoom = 0;

  for (const section of [...sections].filter((s) => s.active && s.isFinalYear === true).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    for (let day = 0; day < workingDaysCount; day++) {
      for (let p = 0; p < periodsPerDay; p++) {
        if (isBreakColumn(day, p)) continue;
        if (slotTakenBySection(section.id, day, p)) continue;
        // H12: group elective slots are reserved for the options; no
        // FREE_CLASS filler may occupy them for a participating section.
        if (isElectiveReserved(section.id, p)) continue;

        let roomId: string | null = null;
        let fromLab = false;

        // 1) Own homeroom.
        if (section.roomId && !slotTakenInRoom(section.roomId, day, p)) {
          roomId = section.roomId;
        }
        // 2) Lab-vacated room (lab free now, and some lab ran earlier/later today).
        if (!roomId) {
          const labRanToday = result.some(
            (e) => e.dayIndex === day && labRooms.some((r) => r.id === e.roomId),
          );
          if (labRanToday) {
            const lab = labRooms.find((r) => !slotTakenInRoom(r.id, day, p));
            if (lab) {
              roomId = lab.id;
              fromLab = true;
            }
          }
        }
        // 3) Any free theory room.
        if (!roomId) {
          const theory = theoryRooms.find((r) => !slotTakenInRoom(r.id, day, p));
          if (theory) roomId = theory.id;
        }

        result.push({
          id: generateId('entry'),
          sectionId: section.id,
          subjectId: FREE_CLASS_SUBJECT_ID,
          facultyId: '',
          roomId,
          dayIndex: day,
          startPeriod: p,
          durationPeriods: 1,
          source: 'GENERATED',
          revision: 0,
          kind: 'FREE_CLASS',
          priorityTier: 'FREE_CLASS',
          isFixed: false,
          allocatedFromVacantRoom: fromLab,
        });
        placed++;
        if (fromLab) placedInLabRoom++;
      }
    }
  }

  return {
    entries: result,
    placedCount: placed,
    vacantRoomUtilisation: placed > 0 ? placedInLabRoom / placed : 0,
  };
}
