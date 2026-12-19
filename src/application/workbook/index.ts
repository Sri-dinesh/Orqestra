/**
 * Public barrel for the allotment workbook import pipeline.
 *
 * Pipeline: parse → validate → plan → (user confirms) → apply → (persist).
 */

export { parseAllotmentWorkbook, parseAllotmentWorkbookFromBytes, WORKBOOK_TEMPLATE_VERSION } from './parse-allotment';
export type {
  ParsedWorkbook,
  ParsedConfig,
  ParsedBranch,
  ParsedSection,
  ParsedFaculty,
  ParsedSubject,
  ParsedRoom,
  ParsedAllotment,
  ParsedFixedClass,
  ParsedElective,
  ParsedBreak,
  ParsedIssue,
} from './parse-allotment';

export {
  validateParsedWorkbook,
  validateBranchesSheet,
  validateSectionsSheet,
  validateFacultySheet,
  validateSubjectsSheet,
  validateRoomsSheet,
  validateAllotmentSheet,
  validateFixedClassesSheet,
  validateElectivesSheet,
  validateBreaksSheet,
} from './validate-allotment';
export type {
  ImportReport,
  SheetReport,
  RowReport,
  BranchLookup,
  SectionLookup,
  SubjectLookup,
  FacultyLookup,
  RoomLookup,
  SubjectWeeklyHoursLookup,
  SubjectTypeLookup,
  SubjectDurationLookup,
  SubjectBranchLookup,
  FacultyRankLookup,
  FacultyStaffKindLookup,
  RoomTypeLookup,
  RoomCapacityLookup,
  SectionStrengthLookup,
  SectionHomeroomLookup,
  SectionAdvisorLookup,
  WorkingDayLookup,
} from './validate-allotment';

export { buildImportPlan } from './plan-import';
export type {
  ImportPlan,
  AnyPlanEntry,
  DepartmentPlanEntry,
  SectionPlanEntry,
  SubjectPlanEntry,
  FacultyPlanEntry,
  RoomPlanEntry,
  BreakPlanEntry,
  AllotmentPlanEntry,
  FixedSessionPlanEntry,
  ElectiveGroupPlanEntry,
  ElectiveOptionPlanEntry,
  PlanAction,
  PlannerEntry,
} from './plan-import';
export {
  branchToDepartmentIdMap,
  sectionLookupMap,
  subjectLookupMap,
  facultyLookupMap,
  roomLookupMap,
  breakLookupMap,
  allotmentLookupMap,
  fixedSessionLookupMap,
  electiveGroupLookupMap,
  electiveOptionLookupMap,
} from './plan-import';

export { buildErrorWorkbook, encodeErrorWorkbook } from './error-workbook';

export { applyImportPlan } from './apply-import-plan';
export type { ApplyResult } from './apply-import-plan';
