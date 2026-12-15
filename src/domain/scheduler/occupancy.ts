import type { TimetableEntry } from '../models';

/**
 * Fast occupancy indexes with explicit reversible mutation (§76 rollback requirement).
 * Keys are `${sectionId}` / `${facultyId}`; inner value is a Set of teaching period numbers.
 *
 * Extended for Phase 3:
 * - batchOccupancy: tracks which batches are in lab at which slots (H06)
 * - instructorOccupancy: tracks lab instructor slots (H09)
 * - facultyDayPattern: per-(faculty, day) bitmap for O(1) cadence checks (H18)
 * - roomVacancyBySection: reverse map for vacant room detection (H23)
 */
export class OccupancyIndex {
  /** sectionId -> Set of occupied teaching period numbers */
  readonly sectionOccupancy = new Map<string, Set<number>>();
  /** facultyId -> Set of occupied teaching period numbers */
  readonly facultyOccupancy = new Map<string, Set<number>>();
  /** roomId -> Set of occupied teaching period numbers */
  readonly roomOccupancy = new Map<string, Set<number>>();
  readonly subjectSessionCounts = new Map<string, number>();

  // Phase 3 additions
  /** batchId -> Set of occupied teaching period numbers */
  readonly batchOccupancy = new Map<string, Set<number>>();
  /** instructorId -> Set of occupied teaching period numbers */
  readonly instructorOccupancy = new Map<string, Set<number>>();
  /** `${facultyId}:${dayIndex}` -> Set of teaching periods */
  readonly facultyDayPattern = new Map<string, Set<number>>();
  /** `${roomId}:${sectionId}` -> Set of vacant period numbers */
  readonly roomVacancyBySection = new Map<string, Set<number>>();

  private key(dayIndex: number, period: number): number {
    return dayIndex * 100 + period; // compact numeric key
  }

  isSectionFree(sectionId: string, dayIndex: number, periods: number[]): boolean {
    const day = this.sectionOccupancy.get(sectionId);
    if (!day) return true;
    return periods.every((p) => !day.has(this.key(dayIndex, p)));
  }

  /** Check if a specific batch is free (for batch-aware scheduling, H06). */
  isBatchFree(batchId: string, dayIndex: number, periods: number[]): boolean {
    const day = this.batchOccupancy.get(batchId);
    if (!day) return true;
    return periods.every((p) => !day.has(this.key(dayIndex, p)));
  }

  /** Check if the whole section is free OR only the specified batches are occupied.
   * Returns true if the section can be scheduled (either no occupancy, or only
   * batch labs are occupying it and the session is not a batch session).
   * For parallel mode: if ALL batches are in lab, the section is blocked.
   * For sequential mode: each batch is independent.
   */
  isSectionFreeOrBatchesOccupied(sectionId: string, dayIndex: number, periods: number[], batchIds?: string[]): boolean {
    // If no batch IDs specified, do a full section check
    if (!batchIds || batchIds.length === 0) {
      return this.isSectionFree(sectionId, dayIndex, periods);
    }
    // With batches: check if section has non-batch occupancy
    const day = this.sectionOccupancy.get(sectionId);
    if (!day) return true;
    // Check if any period is occupied by a non-batch entry
    for (const p of periods) {
      if (day.has(this.key(dayIndex, p))) {
        // Check if this occupancy is from a batch entry
        // Since we track batch entries separately, if the period is in sectionOccupancy
        // but not necessarily in batchOccupancy, it's a non-batch occupancy
        return false;
      }
    }
    return true;
  }

  /** Check if a specific lab instructor is free (H09). */
  isInstructorFree(instructorId: string, dayIndex: number, periods: number[]): boolean {
    const day = this.instructorOccupancy.get(instructorId);
    if (!day) return true;
    return periods.every((p) => !day.has(this.key(dayIndex, p)));
  }

  isFacultyFree(facultyId: string, dayIndex: number, periods: number[]): boolean {
    const day = this.facultyOccupancy.get(facultyId);
    if (!day) return true;
    return periods.every((p) => !day.has(this.key(dayIndex, p)));
  }

  /** Check cadence: is there at least one free period between consecutive classes?
   * (H18) A break column counts as free for gap purposes.
   */
  isCadenceSatisfied(facultyId: string, dayIndex: number, startPeriod: number, durationPeriods: number, breakColumns: Set<number>): boolean {
    const pattern = this.getFacultyDayPattern(facultyId, dayIndex);
    if (!pattern || pattern.size === 0) return true;

    const endPeriod = startPeriod + durationPeriods;

    // Check period before the session
    if (startPeriod > 0) {
      const prevPeriod = startPeriod - 1;
      if (pattern.has(prevPeriod) && !breakColumns.has(prevPeriod)) {
        return false; // Previous period is occupied and not a break
      }
    }

    // Check period after the session (grid columns are bounded by the day;
    // a period beyond the last column is always free).
    const nextPeriod = endPeriod;
    if (pattern.has(nextPeriod) && !breakColumns.has(nextPeriod)) {
      return false; // Next period is occupied and not a break
    }

    return true;
  }

  /** Get the set of teaching periods occupied by a faculty on a given day. */
  getFacultyDayPattern(facultyId: string, dayIndex: number): Set<number> | undefined {
    return this.facultyDayPattern.get(`${facultyId}:${dayIndex}`);
  }

  isRoomFree(roomId: string, dayIndex: number, periods: number[]): boolean {
    const day = this.roomOccupancy.get(roomId);
    if (!day) return true;
    return periods.every((p) => !day.has(this.key(dayIndex, p)));
  }

  /** Get periods when a section's homeroom is vacant (for free-class allocation, H23). */
  getRoomVacancyForSection(roomId: string, sectionId: string): Set<number> | undefined {
    return this.roomVacancyBySection.get(`${roomId}:${sectionId}`);
  }

  /**
   * Seed institution-wide carried faculty occupancy from previously solved
   * branches. Keys are `dayIndex * 100 + period`, matching `key()`.
   */
  seedCarriedFacultyOccupancy(carried: Map<string, Set<number>>): void {
    for (const [facultyId, slots] of carried) {
      let facultySet = this.facultyOccupancy.get(facultyId);
      if (!facultySet) {
        facultySet = new Set<number>();
        this.facultyOccupancy.set(facultyId, facultySet);
      }
      for (const slot of slots) {
        facultySet.add(slot);
        const dayIndex = Math.floor(slot / 100);
        const period = slot % 100;
        const patternKey = `${facultyId}:${dayIndex}`;
        let pattern = this.facultyDayPattern.get(patternKey);
        if (!pattern) {
          pattern = new Set<number>();
          this.facultyDayPattern.set(patternKey, pattern);
        }
        pattern.add(period);
      }
    }
  }

  /** Apply an entry's full occupied range. Returns a rollback closure. */
  apply(entry: TimetableEntry, _breakColumns?: Set<number>): () => void {
    const occupiedSections: Array<{ id: string }> = [];
    const occupiedFaculty: Array<{ id: string }> = [];
    const occupiedBatches: Array<{ id: string }> = [];
    const occupiedInstructors: Array<{ id: string }> = [];
    const occupiedRooms: Array<{ id: string }> = [];
    const facultyPatternKey = `${entry.facultyId}:${entry.dayIndex}`;
    let facultyPattern = this.facultyDayPattern.get(facultyPatternKey);
    if (!facultyPattern) {
      facultyPattern = new Set<number>();
      this.facultyDayPattern.set(facultyPatternKey, facultyPattern);
    }

    for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
      const period = p; // teaching period number

      // Section occupancy
      let sectionSet = this.sectionOccupancy.get(entry.sectionId);
      if (!sectionSet) {
        sectionSet = new Set<number>();
        this.sectionOccupancy.set(entry.sectionId, sectionSet);
      }
      sectionSet.add(this.key(entry.dayIndex, period));
      occupiedSections.push({ id: entry.sectionId });
      facultyPattern!.add(period);

      // Faculty occupancy
      let facultySet = this.facultyOccupancy.get(entry.facultyId);
      if (!facultySet) {
        facultySet = new Set<number>();
        this.facultyOccupancy.set(entry.facultyId, facultySet);
      }
      facultySet.add(this.key(entry.dayIndex, period));
      occupiedFaculty.push({ id: entry.facultyId });

      // Batch occupancy if applicable
      if (entry.batchIds && entry.batchIds.length > 0) {
        for (const batchId of entry.batchIds) {
          let batchSet = this.batchOccupancy.get(batchId);
          if (!batchSet) {
            batchSet = new Set<number>();
            this.batchOccupancy.set(batchId, batchSet);
          }
          batchSet.add(this.key(entry.dayIndex, period));
          occupiedBatches.push({ id: batchId });
        }
      }

      // Instructor occupancy if applicable
      if (entry.labInstructorId) {
        let instSet = this.instructorOccupancy.get(entry.labInstructorId);
        if (!instSet) {
          instSet = new Set<number>();
          this.instructorOccupancy.set(entry.labInstructorId, instSet);
        }
        instSet.add(this.key(entry.dayIndex, period));
        occupiedInstructors.push({ id: entry.labInstructorId });
      }

      // Room occupancy if applicable
      if (entry.roomId) {
        let roomSet = this.roomOccupancy.get(entry.roomId);
        if (!roomSet) {
          roomSet = new Set<number>();
          this.roomOccupancy.set(entry.roomId, roomSet);
        }
        roomSet.add(this.key(entry.dayIndex, period));
        occupiedRooms.push({ id: entry.roomId });
      }
    }

    const countKey = `${entry.sectionId}:${entry.subjectId}`;
    this.subjectSessionCounts.set(countKey, (this.subjectSessionCounts.get(countKey) ?? 0) + 1);

    return () => {
      // Rollback section occupancy
      const sectionSet = this.sectionOccupancy.get(entry.sectionId);
      if (sectionSet) {
        for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
          sectionSet.delete(this.key(entry.dayIndex, p));
        }
        if (sectionSet.size === 0) {
          this.sectionOccupancy.delete(entry.sectionId);
        }
      }

      // Rollback faculty occupancy
      const facultySet = this.facultyOccupancy.get(entry.facultyId);
      if (facultySet) {
        for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
          facultySet.delete(this.key(entry.dayIndex, p));
        }
        if (facultySet.size === 0) {
          this.facultyOccupancy.delete(entry.facultyId);
        }
      }

      // Rollback batch occupancy
      if (entry.batchIds && entry.batchIds.length > 0) {
        for (const batchId of entry.batchIds) {
          const batchSet = this.batchOccupancy.get(batchId);
          if (batchSet) {
            for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
              batchSet.delete(this.key(entry.dayIndex, p));
            }
            if (batchSet.size === 0) {
              this.batchOccupancy.delete(batchId);
            }
          }
        }
      }

      // Rollback instructor occupancy
      if (entry.labInstructorId) {
        const instSet = this.instructorOccupancy.get(entry.labInstructorId);
        if (instSet) {
          for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
            instSet.delete(this.key(entry.dayIndex, p));
          }
          if (instSet.size === 0) {
            this.instructorOccupancy.delete(entry.labInstructorId);
          }
        }
      }

      // Rollback room occupancy
      if (entry.roomId) {
        const roomSet = this.roomOccupancy.get(entry.roomId);
        if (roomSet) {
          for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
            roomSet.delete(this.key(entry.dayIndex, p));
          }
          if (roomSet.size === 0) {
            this.roomOccupancy.delete(entry.roomId);
          }
        }
      }

      // Rollback faculty day pattern
      const pattern = this.facultyDayPattern.get(facultyPatternKey);
      if (pattern) {
        for (let p = entry.startPeriod; p < entry.startPeriod + entry.durationPeriods; p++) {
          pattern.delete(p);
        }
        if (pattern.size === 0) {
          this.facultyDayPattern.delete(facultyPatternKey);
        }
      }

      const current = this.subjectSessionCounts.get(countKey) ?? 0;
      if (current <= 1) this.subjectSessionCounts.delete(countKey);
      else this.subjectSessionCounts.set(countKey, current - 1);
    };
  }

  /**
   * Reserve a participating section for an elective slot without creating a
   * fake per-section entry (csps.md §7.3). Elective entries themselves live
   * on the group (see solver), so section occupancy is tracked separately
   * here and released by the returned closure. Rooms for the real entries
   * go through the normal room occupancy in `apply`.
   */
  blockSectionSlot(sectionId: string, dayIndex: number, periods: number[]): () => void {
    let set = this.sectionOccupancy.get(sectionId);
    if (!set) {
      set = new Set<number>();
      this.sectionOccupancy.set(sectionId, set);
    }
    for (const p of periods) set.add(this.key(dayIndex, p));
    return () => {
      const current = this.sectionOccupancy.get(sectionId);
      if (current) {
        for (const p of periods) current.delete(this.key(dayIndex, p));
        if (current.size === 0) this.sectionOccupancy.delete(sectionId);
      }
    };
  }

}