import type { ElectiveGroup, TimetableEntry } from '../models';

/**
 * Returns all timetable entries that apply to `sectionId`.
 *
 * Parallel elective options are stored on the representative section
 * (`group.sectionsEligible[0]`) so faculty and rooms are not double-counted
 * in collision validation. Any other section listed in `group.sectionsEligible`
 * still attends those elective slots and should display them in its grid and exports.
 */
export function resolveSectionEntries(
  allEntries: readonly TimetableEntry[],
  sectionId: string,
  electiveGroups: readonly ElectiveGroup[] = [],
): TimetableEntry[] {
  const direct = allEntries.filter((e) => e.sectionId === sectionId);
  if (electiveGroups.length === 0) return direct;

  const eligibleGroupIds = new Set(
    electiveGroups
      .filter((g) => g.sectionsEligible.includes(sectionId))
      .map((g) => g.id),
  );
  if (eligibleGroupIds.size === 0) return direct;

  const directIds = new Set(direct.map((e) => e.id));
  const inheritedElectives = allEntries.filter(
    (e) =>
      !directIds.has(e.id) &&
      e.kind === 'ELECTIVE' &&
      e.electiveGroupId &&
      eligibleGroupIds.has(e.electiveGroupId),
  );

  return inheritedElectives.length > 0 ? [...direct, ...inheritedElectives] : direct;
}
