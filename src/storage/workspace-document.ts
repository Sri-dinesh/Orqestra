import type {
  Break,
  CollegeDetails,
  Department,
  ElectiveGroup,
  Faculty,
  FixedSession,
  Room,
  Section,
  Subject,
  TeachingAllotment,
  Timetable,
} from '@/domain/models';
import type { GenerationSettingsOverrides } from '@/state/stores/workspace-store';

export interface PersistedWorkspacePayload {
  departments: Department[];
  sections: Section[];
  subjects: Subject[];
  faculty: Faculty[];
  timetables: Timetable[];
  /** Rooms; absent in documents saved before they existed. */
  rooms?: Room[];
  /** Breaks (e.g. lunch); absent in documents saved before they existed. */
  breaks?: Break[];
  /** Manual faculty-hour allotments; absent in documents saved before v6. */
  teachingAllotments?: TeachingAllotment[];
  /** Pre-placed CDC sessions; absent in documents saved before v6. */
  fixedSessions?: FixedSession[];
  /** Parallel elective groups; absent in documents saved before v6. */
  electiveGroups?: ElectiveGroup[];
  /** One-time report produced by the v5 → v6 migration. */
  migrationReport?: WorkspaceMigrationReport;
  activeDepartmentId: string | null;
  /** Currently selected timetable in the active department. */
  activeTimetableId?: string | null;
  /** Institution profile; absent in documents saved before it existed. */
  collegeDetails?: CollegeDetails;
  generationSettingsOverrides?: Record<string, Partial<GenerationSettingsOverrides>>;
}

export interface WorkspaceMigrationReport {
  schemaVersion: number;
  unresolvedRoomNos: string[];
  unresolvedAdvisors: string[];
}

export interface PersistedWorkspace {
  schemaVersion: number;
  applicationVersion: string;
  createdAt: string;
  updatedAt: string;
  payload: PersistedWorkspacePayload;
}

export const STORAGE_KEYS = {
  workspace: 'wts:v1:workspace',
  preferences: 'wts:v1:preferences',
  metadata: 'wts:v1:metadata',
} as const;
