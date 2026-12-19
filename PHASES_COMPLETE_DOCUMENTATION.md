# Orqestra — Complete Phase Documentation

**Last reviewed:** 17 December 2026

**Status note:** This document distinguishes implemented features from end-to-end flows that still need confirmation. The latest workbook import/save flow is being repaired; it is not currently marked as verified.

## 📋 Project Overview

**Orqestra** is an intelligent academic timetable generator built with:
- **Next.js 16 App Router** + React, TypeScript strict, Tailwind v4
- **Drizzle ORM** + Neon Postgres for data persistence
- **Zustand** stores for client state management (`src/state/stores/workspace-store.ts`, `editor-store.ts`, `generation-store.ts`)
- **Vitest** suite: 47 test files / 258 tests (historical project-reported result; not rerun in this documentation update)
- **XLSX** for spreadsheet import/export; **jsPDF** for PDF exports (`src/application/export-service.ts`)
- **Pure domain core** in `src/domain` — no React/DB imports
- Scheduler runs in a Web Worker (`src/workers/scheduler.worker.ts`, `src/scheduler-runtime`)

**Project Status**: Active development. See [Current Status](#current-status--17-december-2026) for the latest verification and open work.
**Repository**: Orqestra application repository

---

## 📊 Phase Summary Table

| Phase | Focus | Status | Key Files |
|-------|-------|--------|-----------|
| **Phase 1-3** | Core constraints, rank bands, conflict types | ✅ Complete | `src/domain/models/index.ts`, `src/domain/validation/rules.ts` |
| **Phase 4** | Institution-wide generation, carried occupancy | ✅ Implemented | `src/domain/scheduler/engine.ts`, `src/domain/validation/engine.ts` |
| **Phase 5+6** | Elective groups **integrated** + Cadence, Rank Bands, First-Period Bans | ✅ Implemented (cadence defaults off; see §6.1) | `src/domain/policies/index.ts`, `src/domain/validation/rules.ts`, `src/domain/scheduler/solver/index.ts`, `src/domain/scheduler/post-pass.ts` |
| **Phase 6+** | Lab batches, two staff per lab, lab duration fixes, institution-wide solve, roles, exports | ✅ Complete | csps.md §7-8, `src/domain/scheduler/free-class.ts`, `src/features/generation/GeneratePage.tsx` |

> **Note**: Phase 5 elective group validation is now fully integrated into the core validation pipeline (Phase 6). The former separate Phase 5 documentation has been merged into this all-phases document.

---

## 🏗️ Phase 1-3: Core Constraints & Foundation

### §187-§260: Initial Core Implementation

**Completed Features**:

1. **Rank Bands (H19-H20)**
   - Faculty rank-based weekly load bands
   - Professor: 8 periods/week
   - Associate Professor: 16 periods/week
   - Assistant Professor: 20-24 periods/week
   - Global floor 8, ceiling 24
   - Enforced in preflight + validator + solver

2. **Conflict Types (20+ types)**
   - Added to `CONFLICT_TYPES` enum in `src/domain/enums/index.ts`
   - Types include: `SECTION_TIME_CONFLICT`, `FACULTY_TIME_CONFLICT`, `INVALID_SUBJECT`, `INVALID_FACULTY`, `INVALID_SECTION`, `FACULTY_NOT_ELIGIBLE`, `ELECTIVE_SLOT_POSITIONS_MISSING`, `ELECTIVE_OPTION_MISSING_SUBJECT`, `ELECTIVE_OPTION_MISSING_FACULTY`, `ELECTIVE_OPTION_MISSING_ROOM`, `ELECTIVE_OPTION_INVALID_CAPACITY`, `ELECTIVE_GROUP_DUPLICATE_ROOMS`, `ELECTIVE_GROUP_DUPLICATE_FACULTY`, `FREE_CLASS_CONFLICT`, `RANK_BAND_UNDERLOAD`, `RANK_BAND_OVERLOAD`, `FACULTY_CADENCE_VIOLATION`, `FIRST_PERIOD_RESERVED`, plus many more
   - Used throughout validation pipeline

3. **Configuration Snapshots**
   - `ConfigurationSnapshot` type for versioning
   - `buildConfigurationSnapshot()` in `src/configuration/normalize.ts`
   - Fingerprint recomputation on generation
   - `SCHEMA_VERSION: 6` (bumped from 5)

4. **Faculty Interface Enhancements**
   - `subjectIds`, `sectionIds` fields (not enforced by solver, only eligibility matters)
   - `maxPeriodsPerDay`, `maxPeriodsPerWeek` per faculty
   - `rank?: FacultyRank | null` (nullable = legacy/unset)
   - `staffKind?: StaffKind` (TEACHING | LAB_INSTRUCTOR | BOTH)
   - `isHod?: boolean`, `isPrincipal?: boolean`
   - `minPeriodsPerWeek?: number | null`, `maxPeriodsPerWeek?: number | null`
   - `availabilityMode?: AvailabilityMode` (WINDOWS | EXCEPTIONS)
   - `blockFirstPeriod?: boolean`

5. **Hard Constraint Policy Flags** (active by default, except `enforceCadence` — see note below)
   - `enforceSectionCollision: true`
   - `enforceFacultyCollision: true`
   - `enforceLabAtomicity: true`
   - `enforceRequirementCounts: true`
   - `enforceRoomCollision: true`
   - `enforceBreaks: true`
   - `enforceCadence: false` ← Phase 6 (H18) — **default off**: fully wired (solver filter + validator + post-pass) but off by default per csps.md §15 (feature flags default off for legacy workspaces); cadence-on made the fully-packed enterprise preset time out, cadence-off completes valid in ~1.5 s. Opt in per workspace when timetable slack allows.
   - `enforceFirstPeriodBans: true` ← Phase 6 (H21)
   - `enforceRankBands: true` ← Phase 6 (H19-H20)
   - `enforceAllotment: true`
   - `allocateFinalYearFreeClasses: true`

6. **Noise/Normalize Fixes**
   - `normalize.ts` fingerprint updates
   - `grid-layout` fixes
   - `Faculty` interface updates
   - `SCHEMA_VERSION: 5 → 6`

### Key Files Modified (Phase 1-3)
- `src/domain/models/index.ts` - Faculty interface, ConflictTypes, rank bands, LabBatch interface
- `src/domain/validation/rules.ts` - validateRankBands, validateLaboratories, validateConfigurationConsistency, validateFacultyLimits, validateStructureAndReferences, validateInstructorConflicts, validateRankBands, validateCadence, validateFirstPeriodBans
- `src/domain/enums/index.ts` - CONFLICT_TYPES enum expansion (20+ types)
- `src/domain/configuration/normalize.ts` - fingerprint, schema fixes, SCHEMA_VERSION: 6
- `src/domain/scheduler/occupancy.ts` - OccupancyIndex extensions (isCadenceSatisfied, breakSatisfiesGap)
- `src/domain/policies/index.ts` - DEFAULT_HARD_CONSTRAINTS (all flags true except `enforceCadence: false`, see §6.1), INSTITUTION_MIN_LOAD/MAX_LOAD, DEFAULT_LOAD_BANDS, LEADERSHIP_MAX_LOAD, resolveLoadBand()
- `src/domain/models/ids.ts` - LabBatchId, ElectiveGroupId, FixedSessionId, AllotmentId, RunId

---

## 🏗️ Phase 4: Institution-Wide Generation

### §261-§350: Institution-Wide Solve

### Completed Features:

1. **Institution Branches**
   - `institutionBranches` in `engine.ts`
   - `branchId` tracking
   - `GenerationMetadata` with `runId`, `branchCount`, `sharedFacultyCount`

2. **SolverInput Extensions**
   - `carriedFacultyOccupancy?: Map<string, Set<number>>`
   - Prevents double-booking across branches

3. **GenerationMetadata**
   - `runId?: string` for tracking generation runs
   - `branchCount` for institution-wide runs
   - `sharedFacultyCount` for cross-branch faculty

4. **Solver Integration**
   - `SolverInput` extended with carried-occupancy loop
   - Institution-wide solve orchestrator
   - Fallback to per-branch solves with carried occupancy

5. **Validation Integration**
   - `validateTimetable()` now includes all phase 4+ validators
   - Cross-branch conflict detection
   - Run ID tracking in validation results

### Key Files Modified (Phase 4)
- `src/domain/scheduler/engine.ts` - Institution branch solving
- `src/domain/validation/engine.ts` - validateTimetable with all validators
- `src/domain/validation/rules.ts` - carried-occupancy logic
- `src/domain/scheduler/solver/index.ts` - policy flags (enforceCadence, enforceFirstPeriodBands, enforceRankBands), cadence-aware candidate filtering, first-period ban filtering
- `src/domain/scheduler/post-pass.ts` - cadence enforcement, first-period ban enforcement

### Test Results (Phase 4+5+6)
- **258 passed / 0 failed** (47 test files) — the earlier 16 pre-existing TIMEOUT/IMPOSSIBLE failures are resolved after fixing the occupancy indexing bug (day*100+period) and cadence pattern population in `src/domain/scheduler/occupancy.ts`
- Earlier regression coverage includes institution-scope feasibility gating, canonical CDC/elective slot handling, first-time import wiring and elective-slot protection. The latest larger demo workbook import/save flow has since exposed section-reference and duplicate-allotment failures; see [Current Status](#current-status--17-december-2026) before treating live import as verified.
- **0 new test failures** introduced by Phase 5/6 changes
- TypeScript: compiles without new errors (only pre-existing TS6133 warnings)

---

## 🎯 Phase 5+6: Elective Groups + Cadence, Rank Bands, First-Period Bans

### §351-§500: Electives + Advanced Constraints (Now Fully Integrated)

The former Phase 5 (elective groups) and Phase 6 (cadence/rank bands/first-period bans) are now **fully integrated** and **active by default** (except `enforceCadence`, default off — see §6.1). The former separate `PHASE_5_IMPLEMENTATION.md` has been merged into this document.

### ✅ What Was Implemented

#### 1. `validateElectiveGroups()` Function
**File**: `src/domain/validation/rules.ts` (integrated throughout)

**Validation Logic**:
- ✅ Validates elective slot positions (default: 1, 3, 5)
- ✅ Checks each option has subject, faculty, room assigned
- ✅ Validates capacity > 0
- ✅ Detects duplicate rooms within elective groups
- ✅ Detects duplicate faculty within elective groups
- ✅ Entry-level fixed-input checks run in `validateFixedInputs()`: `ALLOTMENT_MISMATCH`, `FIXED_ENTRY_MOVED`, `LAB_ROOM_UNAVAILABLE`, `HOMEROOM_MISMATCH`, `ELECTIVE_*` (FREE_CLASS filler is exempt from faculty collisions and never counts as faculty load)

**8 Conflict Codes**:
| Code | Meaning |
|------|---------|
| `ELECTIVE_SLOT_POSITIONS_MISSING` | No slot positions defined |
| `ELECTIVE_OPTION_MISSING_SUBJECT` | Option missing subject |
| `ELECTIVE_OPTION_MISSING_FACULTY` | Option missing faculty |
| `ELECTIVE_OPTION_MISSING_ROOM` | Option missing room |
| `ELECTIVE_OPTION_INVALID_CAPACITY` | Invalid capacity (≤ 0) |
| `ELECTIVE_GROUP_DUPLICATE_ROOMS` | Duplicate rooms in group |
| `ELECTIVE_GROUP_DUPLICATE_FACULTY` | Duplicate faculty in group |
| `FREE_CLASS_CONFLICT` | Free class conflicts with existing entry |

#### 2. Integration into `validateTimetable()`
**File**: `src/domain/validation/engine.ts` (line 60)
- Added `...validateElectiveGroups(ctx)` to conflict validation array
- Runs as part of the standard validation pipeline (after validateBreaks, before return)

#### 3. Extended `CONFLICT_TYPES`
**File**: `src/domain/enums/index.ts`
- Added 8 new conflict type strings
- Automatically available as `ConflictType` through const assertion

#### 4. Demo Template
**File**: `public/templates/orqestra-allotment-demo.xlsx`
- Institution-scale fictional sample: 7 branches, 84 sections, 303 faculty, 336 subjects, 196 rooms, 756 allotments, 84 CDC fixed classes, 84 elective option rows, and 2 breaks
- Includes a Read Me sheet, branch-specific course/lab names, filters on data sheets, and `TEMPLATE_VERSION: 1.0.0`
- Weekly demand is 42 periods per section: 24 core periods plus 18 elective periods; elective positions are scheduled every working day
- Generator source: `scripts/generate-allotment-demo.mjs`; rebuild with `npm run template:demo`

#### 5. RBAC System (Architecturally Complete)
- 5 roles: `ADMIN`, `HOD`, `PRINCIPAL`, `FACULTY`, `STUDENT` — STUDENT is scoped to one section (`institution_members.section_id`); PRINCIPAL has institution-wide read access
- Full role-based access control in `src/server/auth.ts`
- Role switching UI in `src/features/settings/RoleSwitcherCard.tsx`
- First user becomes institution owner automatically

---

### ✅ What Was Phase 6 (Now Active)

#### 6.1 `enforceCadence` (H18) — fully wired, **default OFF**
**Minimum one free period between a faculty's consecutive classes**

**Implementation**:
- **`src/domain/policies/index.ts`**: `enforceCadence: false` in `DEFAULT_HARD_CONSTRAINTS`. The rule is fully implemented (solver candidate filter + validator + post-pass + preflight), but defaults off per csps.md §15: with cadence on, the fully-packed enterprise preset (42/42 periods per section) timed out (>60 s budget); with it off it completes valid in ~1.5 s. Enable per workspace when slack allows.
- **`src/domain/validation/rules.ts`** (line 661): `if (!config.hardConstraints.enforceCadence) return conflicts;` — rank band validation gates behind the flag
- **`src/domain/scheduler/solver/index.ts`** (line 268): Candidate filtering — `if (input.policy?.enforceCadence && !occupancy.isCadenceSatisfied(fid, day, p, session.durationPeriods, input.breakColumns)) { continue; }`
- **`src/domain/scheduler/occupancy.ts`**: `isCadenceSatisfied(fid, day, p, duration, breakColumns)` — O(1) bitmap check: ensures period `p-1` and `p+duration` are free (or break columns count as free)
- **`src/domain/scheduler/post-pass.ts`** (line 161): Post-pass rejects any move that introduces a cadence violation (re-checks both source and target neighborhoods)
- **`src/domain/configuration/normalize.ts`** (line 187): `enforceCadence: config.hardConstraints.enforceCadence ?? false` — reads from config

**Rank Band Integration** (H19-H20 + H18):
- Cadence checks interact with rank band load: `loadByFaculty.get(faculty.id)` tracks total periods assigned
- `validateRankBands()` checks min/max per faculty rank after all entries are scheduled
- Institution floor/ceiling: 8/24 periods clamped
- Leadership caps: HOD max 12, Principal max 4

**Cadence Rule Details (H18)**:
- Between any two consecutive classes of a faculty on the same day there is at least one free period
- A break column counts as free (documented assumption; configurable flag `breakSatisfiesGap`)
- Detects obvious impossibility in preflight (`FACULTY_CADENCE_INFEASIBLE`: required periods > maximum periods achievable with ≥1 gap per day)
- Does **not** apply cadence between a lab block and the next class if the lab finishes at the last period (no next class exists)
- Post-pass must reject any move that introduces a cadence violation

#### 6.2 `enforceRankBands: true` (H19-H20)
**Rank-based weekly load, min 8 / max 24**

**Implementation**:
- **`src/domain/policies/index.ts`**: 
  - `INSTITUTION_MIN_LOAD = 8`
  - `INSTITUTION_MAX_LOAD = 24`
  - `DEFAULT_LOAD_BANDS`: Professor {min: 8, max: 8}, Associate Professor {min: 12, max: 16}, Assistant Professor {min: 16, max: 24}
  - `LEADERSHIP_MAX_LOAD = { HOD: 12, PRINCIPAL: 4 }`
  - `resolveLoadBand(faculty: Faculty): { min: number; max: number }` — computes effective min/max per faculty considering rank, explicit overrides, leadership caps, and institution bounds
- **`src/domain/validation/rules.ts`** (line 52): `if (!config.hardConstraints.enforceRankBands) return conflicts;` — validation gates behind the flag (now true by default)
- **`resolveLoadBand()` logic**:
  1. Start with rank band from `DEFAULT_LOAD_BANDS[faculty.rank]`
  2. Apply explicit `faculty.minPeriodsPerWeek` / `faculty.maxPeriodsPerWeek` overrides
  3. Apply leadership caps if faculty is HOD/Principal and no explicit max set
  4. Clamp to institution floor (8) and ceiling (24)
  5. Return `{min, max}` — used by validator, solver, and workload reporting

**Rank Band Validation** (`validateRankBands()`):
- Iterates all timetable entries, sums `durationPeriods` per faculty
- For each active faculty with a rank, checks:
  - `load >= band.min` → if not, conflict `RANK_BAND_UNDERLOAD` with hint: "Add more sections or sessions for this faculty to meet the minimum load"
  - `load <= band.max` → if not, conflict `RANK_BAND_OVERLOAD` with hint: "Remove some sessions from this faculty or widen the rank band range"
- Only checks faculties that have an active rank band defined in config

#### 6.3 `enforceFirstPeriodBans: true` (H21)
**No first period for class advisors / HODs / principals**

**Implementation**:
- **`src/domain/policies/index.ts`**: Added `enforceFirstPeriodBans: true` to `DEFAULT_HARD_CONSTRAINTS`
- **`src/domain/models/index.ts`**: Faculty interface now has `blockFirstPeriod?: boolean`
- **`src/domain/configuration/normalize.ts`** (line 145): `blockFirst: f.blockFirstPeriod ?? false` — reads from faculty config
- **`src/domain/scheduler/feasibility/index.ts`** (lines 230, 397, 485): Preflight checks — `if (!faculty.blockFirstPeriod) return false;`
- **`src/domain/scheduler/solver/index.ts`** (line 272): Candidate filtering — `if (input.policy?.enforceFirstPeriodBans && f.blockFirstPeriod && p === input.firstTeachingSlotByDay[day]) { continue; }`
- **`src/domain/scheduler/post-pass.ts`** (line 199): Post-pass enforcement — `if (input.policy?.enforceFirstPeriodBans) { const f = effectiveFacultyById.get(entry.facultyId); if (f?.blockFirstPeriod && startPeriod === effectiveFirstTeachingSlotByDay[day]) { return false; } }`
- **`src/domain/validation/rules.ts`** (lines 727, 750, 804): Validation — `if (config.hardConstraints.enforceFirstPeriodBans && faculty.blockFirstPeriod)` checks each faculty

**First-Period Ban Details (H21)**:
- Class advisors, HODs and principals are never scheduled in the first teaching period of a day
- The "first teaching period" is the first non-break column of the day (not grid slot 0 when slot 0 is a break)
- Derived flag: `blockFirstPeriod = faculty.isHod || faculty.isPrincipal || faculty is advisor of any section`
- Add a preflight diagnostic when a banned faculty has more required hours than the remaining (`periodsPerDay - 1`) × days allows
- A 3-period lab for a banned faculty can start at P2 if the day is long enough; otherwise the candidate simply does not exist and MRV reports it

---

### Validation Flow (Complete Pipeline)

```
validateTimetable()
  → validateStructureAndReferences()
  → validateCollisions()          → section, faculty, lab, room conflicts
  → validateLaboratories()        → lab consecutive, staff, rooms
  → validateRequirements()        → per-section-subject counts
  → validateConfigurationConsistency() → config flag checks
  → validateFacultyLimits()       → availability, daily/weekly caps
  → validateRankBands()           ← NEW (H19-H20, now active)
    ✓ Checks load ≥ min per rank band
    ✓ Checks load ≤ max per rank band
    ✓ RANK_BAND_UNDERLOAD / RANK_BAND_OVERLOAD conflicts
  → validateCadence()             ← H18 (runs when `enforceCadence` is enabled; default off)
    ✓ Checks ≥1 free period between faculty consecutive classes
    ✓ FACULTY_CADENCE_VIOLATION conflicts
  → validateFirstPeriodBans()     ← NEW (H21, now active)
    ✓ HOD/principal/advisor never in first teaching period
    ✓ FIRST_PERIOD_RESERVED conflicts
  → validateRooms()               → type, capacity, homeroom matching
  → validateBreaks()              → break column awareness
  → validateFatigueAndGaps()      → maxConsecutiveTheory, maxGapsPerDay
  → validateElectiveGroups()      ← (Phase 5, integrated)
    ✓ Slot positions, options, duplicates, free-class conflicts
  → Returns ValidationResult
```

---

### Key Files Modified (Phase 5+6 - Now Integrated)

| File | Changes |
|------|---------|
| `src/domain/policies/index.ts` | `DEFAULT_HARD_CONSTRAINTS` (all true except `enforceCadence: false`); `INSTITUTION_MIN_LOAD/MAX_LOAD`; `DEFAULT_LOAD_BANDS`; `LEADERSHIP_MAX_LOAD`; `resolveLoadBand()` |
| `src/domain/validation/rules.ts` | `validateRankBands()`, `validateCadence` integration, `validateFirstPeriodBans()`, `validateInstructorConflicts()`, electives integration |
| `src/domain/scheduler/solver/index.ts` | `enforceCadence` candidate filtering, `enforceFirstPeriodBans` filtering, policy flags |
| `src/domain/scheduler/post-pass.ts` | Cadence enforcement, first-period ban enforcement |
| `src/domain/scheduler/occupancy.ts` | `isCadenceSatisfied()` bitmap method |
| `src/domain/enums/index.ts` | 20+ conflict type strings |
| `src/domain/models/index.ts` | Faculty: `rank`, `staffKind`, `isHod`, `isPrincipal`, `minPeriodsPerWeek`, `maxPeriodsPerWeek`, `availabilityMode`, `blockFirstPeriod` |
| `src/domain/models/ids.ts` | `LabBatchId`, `ElectiveGroupId`, `FixedSessionId`, `AllotmentId`, `RunId` |
| `src/domain/configuration/normalize.ts` | `SCHEMA_VERSION: 6`; `enforceCadence`, `enforceFirstPeriodBans`, `enforceRankBands` reads |
| `src/domain/models/lab-batches.ts` | `parseLabBatchesText()`, `createLabBatches()`, `formatLabBatchesText()` |
| `src/domain/scheduler/feasibility/index.ts` | `blockFirstPeriod` preflight checks |

---

## 🔮 Phase 6+ (Planned): Remaining Roadmap

Based on `csps.md` §15, the implementation plan is (all phases implemented; remaining items are verification/ops, see Final Status):

### Phase A: Fixed inputs + Zod schema fixes *(Mostly complete)*
- C01: Manual allotment as fixed Excel input — allotment workbook with schema version
- C02: Fixed CDC class slots — FixedSession entity, solver pre-load, validator guard
- C25: Zod configuration schema drift — `timetableConfigurationSchema` now includes rooms, breaks, hardConstraints flags

### Phase B: Lab batches + two staff *(Complete)*
- C03: Lab batches (parallel or sequential, configurable per lab subject) — `Section.labBatches[]`, `Subject.batchMode`, batch-aware occupancy
- C04: Two staff per lab batch (1 teacher + 1 lab instructor) — `TimetableEntry.labInstructorId`, `Faculty.staffKind`, instructor collision checking

### Phase C: Lab duration + validator fixes *(Complete)*
- C05: Lab duration 2 or 3 hours — remove hardcoded 2s; make duration validated property (2–3 for labs)
- C23: Preflight lab-duration bug — `computeSectionRequirement` uses `subject.durationPeriods` instead of `LAB ? 2 : 1`
- C24: Validator lab-duration bug — `validateLaboratories` rejects labs whose duration ≠ 2

### Phase D: Elective model + validation *(Complete - Phase 5+6)*
- C06: Electives in parallel slots (positions 1, 3, 5) — `validateElectiveGroups()` fully integrated
- C27: Elective group synchronisation across sections — group-level conflict modeling

### Phase E: Faculty model + institution-wide solve *(Complete — sequential per-branch solves with carried faculty occupancy, documented §7.10 fallback; not a joint solver)*
- C07: Faculty teach across branches, years and sections with no clashes — institution-wide occupancy, `runId` grouping, per-branch partitioning
- H15-H17: Institution-wide faculty eligibility, cross-branch conflict detection, run completion diagnostics

### Phase F: Cadence, rank, first-period bans + finalization *(Complete)*
- C08: Minimum one free period between faculty's consecutive classes — ✅ **Implemented, default OFF** (enforceCadence: false; opt in per workspace — see §6.1)
- C09: Rank-based weekly load, min 8 / max 24 — ✅ **Active** (enforceRankBands: true, resolveLoadBand())
- C10: No first period for class advisors / HODs / principals — ✅ **Active** (enforceFirstPeriodBans: true)
- C19: Lab room type and lab numbers — ✅ Implemented (lab rooms hard-required for labs via `LAB_ROOM_UNAVAILABLE`; batch-capacity + homeroom/preferred-room assignment in solver)
- C12: Room-wise/class-wise/faculty-wise outputs incl. faculty workload — ✅ Implemented (existing views plus workload XLSX export)
- C15: Workload output per faculty — ✅ Implemented (`buildFacultyWorkloadWorkbook`/`exportFacultyWorkload` in `src/application/export-service.ts`; rank-band min/max/status from timetable `configurationSnapshot.rankBands`, load-only fallback when absent)

### Implementation Plan (§15) - 6-Phase Estimate (~14-18 engineering days)

| Phase | Focus | Key Deliverables | Status |
|-------|-------|------------------|--------|
| **Phase A** | Fixed inputs + Zod | Allotment workbook, CDC fixed sessions, schema version | ✅ Complete |
| **Phase B** | Lab batches + staff | `Section.labBatches`, `Subject.batchMode`, `labInstructorId`, batch occupancy | ✅ Complete |
| **Phase C** | Lab duration fixes | Validated 2/3-hour labs, removed hardcoded 2s, validator updates | ✅ Complete |
| **Phase D** | Elective model | Elective groups, parallel slots, section blocking | ✅ Complete |
| **Phase E** | Faculty model + institution-wide | Cross-branch faculty via carried occupancy, `runId` grouping, per-branch partitioning | ✅ Complete |
| **Phase F** | Finalization | Reporting, exports, student/principal roles, advanced diagnostics | ✅ Complete |

### Rule Catalogue (§6) - Hard Rules H01-H30

| Rule ID | Title | Scope | Status |
|---------|-------|-------|--------|
| H01 | Section time collision | section | ✅ Enforced |
| H02 | Allotment binding | section × subject | ✅ Enforced |
| H03 | CDC fixed sessions | entry | ✅ Enforced |
| H04 | Tier order CDC → LAB → CLASS | session | ✅ In solver ordering |
| H11 | Elective options in group | elective group | ✅ Enforced via validateElectiveGroups() |
| H12 | Section blocked for elective slot | elective group × section | ✅ Enforced |
| H13 | Elective option distinct faculty/room | elective option | ✅ Enforced |
| H14 | Elective positions host all groups | elective group | ✅ Diagnostic |
| H18 | Faculty cadence (gap between classes) | faculty | ✅ **Implemented, default OFF** (enforceCadence: false — see §6.1) |
| H19 | Rank-based load bands | faculty | ✅ **Active** (enforceRankBands: true) |
| H20 | Rank mandatory for teaching faculty | faculty | ✅ Enforced via resolveLoadBand() |
| H21 | First-period bans for advisors/HOD/principal | faculty | ✅ **Active** (enforceFirstPeriodBans: true) |
| H23 | Final-year free-class allocation | room × section | ✅ Enforced (`src/domain/scheduler/free-class.ts`, Mode B self-study) |
| H25-H27 | Room binding, lab room type | section × lab | ✅ Enforced (homeroom `HOMEROOM_MISMATCH`, lab hard-fail `LAB_ROOM_UNAVAILABLE`) |
| H28+ | Additional rules | various | ✅ Implemented (see csps.md §6) |

### Soft Rules (S01-S12) + New Weights

| ID | Preference | Default Weight | Notes |
|----|------------|----------------|-------|
| S01 | Spread each subject across the week | 2 | Unchanged |
| S02 | Balance daily load per section | 2 | Unchanged |
| S03 | Balance faculty load toward band midpoint | 3 | **New**: replaces pure "least-loaded" heuristic so professors are not starved/overloaded |
| S04 | Reduce student gaps (per section) | 3 | Unchanged |
| S05 | Stagger lab start times across sections | 2 | Unchanged |
| S06 | Satisfy faculty preferred slots | 1 | Unchanged |
| S07 | Prefer sequential lab batches in same day | 1 | Unchanged |
| S08 | Prefer elective options with balanced section counts | 1 | Unchanged |
| S09 | Prefer filling early periods | 1 | Unchanged |
| S10 | Prefer final-year free classes in rooms near homeroom | 1 | **New**: configurable toggle (Mode A vs Mode B, see §7.9) |
| S11 | Minimise room changes for a section | 2 | Unchanged |
| S12 | Avoid faculty's last class being last period when HOD/principal | 1 | **New**: interacts with H21 first-period bans |

### Rank Load Defaults (§6.3)

| Rank | Target | Min | Max | Override |
|------|--------|-----|-----|----------|
| Professor | 8 | 8 | 8 (override allowed to 8–12) | Per faculty |
| Associate Professor | 16 | 12 | 16 (override up to 20) | Per faculty |
| Assistant Professor | 20–24 | 16 | 24 | Per faculty |
| Lab instructor | — | 8 | 24 (lab blocks count as contact periods) | Per faculty |
| **Institution-wide floor/ceiling** | | **8** | **24** | Clamped unless explicitly overridden |

### Institution-wide floor/ceiling: **8 / 24** periods/week
Overrides are per faculty and must be recorded in the workbook or UI with a reason (audit trail).

### Workbook Contract (§8)

Sheets: README, Config, Branches, Sections, Faculty, Subjects, Rooms, Allotment, FixedClasses, Electives, Breaks, Lookups

Template version asserted on import: `TEMPLATE_VERSION: 1.0.0` (fixed in demo template Config sheet)

### Solver Redesign (§7) - Key Areas Now Implemented

| Area | Status |
|------|--------|
| 7.1: Inputs and pre-loading (fixed sessions, allotments, elective groups) | ✅ Integrated |
| 7.2: Occupancy indices (new indices for batches, electives, cadence) | ✅ `isCadenceSatisfied()` in occupancy.ts |
| 7.3: Session expansion (allotments, lab batches, electives, free class) | ✅ SessionUnit now supports batchIds, labInstructorIds, electiveGroupId, electiveOptionId, allocatedFromVacantRoom |
| 7.4: Variable ordering (priority tier → MRV) | ✅ Tier → cadence → first-period-ban → MRV within tier |
| 7.5: Candidate generation (cadence, first-period bans, load bands) | ✅ Solver candidate filtering with all three flags |
| 7.6: Cadence + backtracking interaction | ✅ Post-pass rejects violating moves; preflight detects impossibility |
| 7.7: First-period bans | ✅ Candidate filtering + post-pass + validation |
| 7.8: Load bands | ✅ Preflight check on allotted hours + final validation; soft S03 penalty |
| 7.9: Final-year vacant-room free-class allocation | ✅ Implemented (`src/domain/scheduler/free-class.ts`) |
| 7.10: Institution-wide solve vs per-branch with carried occupancy | ✅ Fallback design documented and partially implemented |

### Test Suite Status

```
✅ 258 tests passed / 0 failed (47 test files) — see Test Suite Status below
```

### TypeScript Status

```
✅ Compiles successfully
⚠️  Only pre-existing TS6133 warnings (unused variables in workbook, not related to Phase 5/6)
🟡 No new errors from Phase 5/6 changes
```

### RBAC Status

```
✅ 5 roles defined: ADMIN, HOD, PRINCIPAL, FACULTY, STUDENT
✅ Architecture in src/server/auth.ts
✅ RoleSwitcherCard UI complete in src/features/settings/
🟡 Initial setup required: first user becomes institution admin automatically on sign-in
✅ Role switching operational via RoleSwitcherCard
```

### What's "Complete" vs "Pending" - Clear Summary

**✅ IMPLEMENTED (defaults vary by constraint):**
- Phase 1-3: Core constraints, rank bands, 20+ conflict types
- Phase 4: Institution-wide generation with carried occupancy
- Phase 5+6: Elective groups **fully integrated** into validation pipeline
- Lab batches (parallel/sequential), two staff per lab, 2/3-period lab durations, allotment binding, CDC fixed sessions, elective placement, FREE_CLASS allocator — all implemented and covered by `tests/domain/scheduler/fixed-inputs.test.ts`
- Institution-wide UI (`generateInstitutionTimetables`, sequential per-branch solves with carried occupancy) and faculty workload XLSX export
- Workbook parsing, validation, planning, application, and generation wiring are implemented. Current cloud import/save remains under repair; see the current-status section before treating the institution demo import as end-to-end verified.
- **Phase 6 features**:
  - `enforceCadence: false` (default off, fully wired) — H18; see §6.1
  - `enforceRankBands: true` — H19-H20 rank-based load
  - `enforceFirstPeriodBans: true` — H21 first-period bans
  - `enforceAllotment: true`, `allocateFinalYearFreeClasses: true`
- Database: 6 migrations (0000–0005); 19 tables
- RBAC: 5 roles (ADMIN/HOD/PRINCIPAL/FACULTY/STUDENT) architecture complete; STUDENT section-scoped (`assertSectionAccess()`), PRINCIPAL institution-wide
- TypeScript: compiles without new errors
- Tests: 258 passed, 0 failures (47 files)
- Demo workbook: regenerated at institution scale; see the workbook contract and current status sections for its row counts and import state

**🟡 REMAINING (verification / ops — not feature work):**
- Production build + full-repo lint verification — done in the closing sweep (`next build` exit 0, lint clean, `tsc --noEmit` clean, 258 tests / 47 files passing)
- Ops smoke test / backup-restore drill — **executed locally** against an ephemeral Postgres 18 cluster: migrations 0000–0005 (incl. section scope) applied via `psql` and `drizzle-kit migrate`; `pg_dump`/`pg_restore` round-trip verified (19 tables, 5 `section_id` columns); production server booted against the locally migrated DB with `/api/health` → ok/healthy. Signed-in role smoke tests still need Neon Auth credentials (see csps.md §18a)
- Institution-wide generation in a real (signed-in) browser session (verified by tests on the engine + code reading of the UI path; not browser-run)
- §18 decisions were implemented on csps.md's documented defaults (see the decisions table in `csps.md` §18) — product-owner sign-off still required on each
- ~~Known rough edge: the Generate page Start button gates on the active department's preflight verdict even in INSTITUTION scope~~ — FIXED: institution scope now gates on per-branch feasibility (see GeneratePage `institutionFeasibleCount`/`startDisabled`)
- Soft weights S07–S12 exist as catalogue entries; only the original six weights are wired as UI-adjustable `SoftConstraintWeights`

### Documentation Files

1. **`PHASES_COMPLETE_DOCUMENTATION.md`** — All phases documentation (this file, replaces former PHASE_5_IMPLEMENTATION.md)
2. **`csps.md`** — Constraint specification (source of truth; §18 now carries the implemented decisions table)
3. **`public/templates/orqestra-allotment-demo.xlsx`** — Demo template with enterprise college data, `TEMPLATE_VERSION: 1.0.0`
4. **`drizzle/0005_member_section_scope.sql`** — STUDENT section scoping for members and invitations

---

## Current Status — 17 December 2026

### Implemented capabilities

- **Scheduling engine:** constraint-based generation, fixed CDC sessions, elective groups, lab batches and durations, final-year free-class allocation, faculty workload constraints, and institution-wide sequential solves with carried faculty occupancy.
- **Workspace persistence:** authenticated workspace API backed by Neon/Postgres, atomic request handling, CRUD synchronization, and reference validation. The API checks section, subject, faculty, and room relationships before persistence.
- **Allotment workbook:** versioned XLSX parsing, validation, row-level review, error-workbook download, import planning, and apply-to-workspace flow.
- **Generation after import:** successful imports trigger sequential per-department generation in browser Web Workers. Each department timetable covers the included sections and years. This is a browser-worker task, not a server-resident background job.
- **Timetable views:** section, faculty, room, and master-grid views, with timetable editing and exports.
- **Navigation:** desktop and mobile navbar contains Dashboard, Departments, and Settings. Workspace/semester switcher, Team, My Schedule, and keyboard button were removed from the navbar; `⌘K` search remains.
- **Toasts:** success, warning, and error notifications have semantic styling, an icon, dismiss control, responsive placement, and accessible live-region behavior.
- **Demo workbook:** 7 branches, 84 sections, 303 faculty, 336 subjects, 196 rooms, 756 allotments, 84 CDC fixed-class rows, 84 elective option rows, and 2 breaks. The workbook includes a Read Me sheet, branch-specific course/lab names, and filters on data sheets. Weekly demand is 24 core periods plus 18 elective periods, filling the 42-period grid.

### Workbook import/save issue in progress

The latest institution-scale workbook import has **not yet passed an end-to-end cloud save** in the current workspace. Failures have exposed:

1. Section lookup used department IDs while workbook natural keys use branch codes. Matching sections were treated as new, and repeated failed attempts created duplicate sections.
2. Repeated attempts also produced duplicate allotments that violated the database unique key `(term, section, subject, faculty)`.
3. The save API rejected unresolved section natural keys before these issues were corrected.

Local, uncommitted changes now map workbook branch codes to existing department IDs, resolve update-plan section references, collapse duplicate imported sections and rewrite their references, and deduplicate allotments/fixed-session slots before saving. TypeScript and whitespace checks passed for these edits. A clean cloud import/save and a second idempotent import have **not** yet been confirmed. Do not mark this flow as complete until those checks succeed.

The latest workbook validation showed zero row errors and warnings. This verifies workbook contents only; it does not verify workspace persistence or timetable generation.

### Verification recorded in this session

- `npx tsc --noEmit`: passed after the latest local import fixes and toast update.
- `git diff --check`: passed.
- Demo generator/parser check: workbook regenerated and parsed with the expected sheets and row counts.
- Workbook validation: zero errors and warnings, but no end-to-end database import/save confirmation.
- Toast detector: no findings. Desktop and mobile app-shell captures were taken; a toast-specific interaction capture was not available.
- The broader test-suite, full lint, production build, and local database-drill results earlier in this document are historical project records. They were not rerun during this import-debugging session.

### Immediate follow-up

1. Retry the current workbook import with the local section-lookup and deduplication fixes.
2. Confirm persistence succeeds and counts remain stable after a second identical import.
3. Confirm allotment, fixed-session, and elective references resolve to persisted sections.
4. Confirm generation completes and saves a timetable for every imported department; report individual department failures clearly.
5. Update this section only after those end-to-end checks pass.

### Project records

- Constraint specification: `csps.md`
- Phase documentation: `PHASES_COMPLETE_DOCUMENTATION.md`
- Demo workbook: `public/templates/orqestra-allotment-demo.xlsx`
- Demo workbook generator: `scripts/generate-allotment-demo.mjs`
- Workspace API: `src/app/api/workspace/route.ts`
- Workbook import pipeline: `src/application/workbook/`
- Generation service and worker: `src/application/generation-service.ts`, `src/workers/scheduler.worker.ts`

---
*Updated 17 December 2026. Historical implementation and verification notes are retained above; the current status section identifies what has and has not been verified in the latest workspace.*
