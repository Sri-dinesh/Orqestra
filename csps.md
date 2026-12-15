# CSPS — Constraint Satisfaction Problem Specification

**Project:** Orqestra — Intelligent Academic Timetable Generator
**Document:** `csps.md` — institutional constraint specification, gap analysis, and implementation plan
**Status:** Implemented (Dec 2026) — §18 decisions taken on the documented defaults below; product-owner sign-off pending
**Date:** 2026-12-08
**Audience:** maintainers, backend/domain engineers, frontend engineers, product owner
**Inputs:** the user's constraint brief (verbatim phrases traced in Appendix A) + a full read of the repository at branch `main`

---

## 0. How to read this document

| Section | Purpose |
| --- | --- |
| §1 | One-page summary of the verdict and headline work |
| §2 | Glossary — the words used differently in this institution |
| §3 | **Verified** inventory of what the codebase already does, with file references |
| §4 | **Gap analysis**: every requested constraint, what exists, what is missing, severity |
| §5 | Target data model (TypeScript, Zod, DB, storage) |
| §6 | Formal rule catalogue (hard `H*`, soft `S*`) |
| §7 | Solver redesign |
| §8 | Excel allotment workbook contract (the "fixed input" sheet) |
| §9 | Validation + feasibility additions |
| §10 | Outputs and reports |
| §11 | Roles / RBAC |
| §12 | UI work by page |
| §13 | API work |
| §14 | Migration and backward compatibility |
| §15 | Phased implementation plan with acceptance criteria |
| §16 | Test plan |
| §17 | Performance, risk register |
| §18 | Remaining decisions / open questions |
| Appendix A | Requirement → rule traceability |

Rule IDs (`C*`, `H*`, `S*`) are the contract for code, tests, and PR descriptions. Every implementation task in §15 cites at least one rule ID.

---

## 1. Executive summary

The codebase is **not starting from zero**. It has a real constraint solver, an independent validator, feasibility preflight, room allocation, break handling, versioned editing, PDF/Excel export, and RBAC with department scoping. Most of the *classic* timetable rules are already enforced with tests.

However, the institutional model requested here is a **different scheduling problem** in three structural ways:

1. **The unit of scheduling is wrong for labs.** Today one lab session = the entire section, one faculty, two periods. The request needs split **batches**, **1 teacher + 1 lab instructor per batch**, **2-or-3-hour** labs, and a choice of parallel or sequential batches.
2. **The institution is flat and department-siloed.** Faculty, subjects, rooms and generation are all scoped to a single department. The request needs faculty teaching **across branches/years/sections with no clashes**, which forces an institution-wide solve (or carried occupancy across departmental runs).
3. **Fixed inputs do not exist.** The solver always starts from an empty grid. There is no concept of a pre-placed **CDC class**, **manual allotment** from Excel, or a **locked** entry; `source: 'MANUAL'` is only used by the editor after generation and is discarded on re-generation.

Additionally the request introduces rules the engine has never modelled: **rank-based weekly load bands**, **minimum one free period between a faculty's consecutive classes**, **no first period for class advisors / HODs / principals**, **parallel elective slots**, and **final-year classes placed into classrooms vacated by labs**.

**Headline gaps (highest impact first):**

| # | Gap | Severity | Blocking? |
| --- | --- | --- | --- |
| 1 | No cross-branch faculty model / institution-wide generation | Critical | Yes |
| 2 | No fixed/pinned entries (CDC, allotment, locks); solver ignores manual entries | Critical | Yes |
| 3 | No lab batches, no second staff member, lab forced to exactly 2 periods | Critical | Yes |
| 4 | No elective model (parallel slots, options, cross-section splitting) | Critical | Yes |
| 5 | No rank/designation, no load bands (8 / 16 / 20–24, min 8, max 24) | High | Yes |
| 6 | No faculty cadence rule (≥1 free period between classes) | High | Yes |
| 7 | No first-period bans (class advisor / HOD / principal) | High | Yes |
| 8 | No final-year vacant-room free-class allocation | High | No |
| 9 | No allotment Excel import (only faculty/subject/room/section rosters) | High | Yes |
| 10 | `classAdvisor` is free text, not a faculty reference → first-period rule unenforceable | Medium | Yes |
| 11 | Roles missing STUDENT and PRINCIPAL; ADMIN is the only coordinator | Medium | No |
| 12 | Latent bugs: lab duration hardcoded to 2 in preflight; Zod config schema silently strips rooms/breaks/flags | Medium | No |

**Rough size:** 6 phases, ~14–18 engineering days of domain work plus UI, assuming one experienced engineer familiar with the codebase. Phase 4 (institution-wide solve) is the single riskiest item and has a documented fallback (§7.10).

---

## 2. Glossary

| Term | Meaning in this institution |
| --- | --- |
| **Branch** | An academic department (`Department` today). One branch contains multiple years and sections. |
| **Year** | Study year within a branch (1–4). Already stored on `Section.year`; **not used by any constraint today**. |
| **Section / Class** | A student cohort that attends theory together, e.g. `CSE-3A` (branch, year, section letter). `Section` in code. |
| **Homeroom** | The fixed classroom for a section (`Section.roomNo` today, display-only). |
| **Batch** | A lab subdivision of a section (e.g. batch 1 of 2). New concept. |
| **Lab batch session** | One lab block attended by one batch, with one teacher + one lab instructor, in one lab room. New concept. |
| **CDC class** | *Compulsory Departmental Course* — a credit course whose day, period, faculty and room are **pre-fixed by the institution**. The solver may never move it. |
| **Allotment** | The mandatory mapping of *subject → faculty → weekly hours* per section, supplied by Excel. Fixed input, not a suggestion. |
| **Slot** | A (day, period) cell. Internally there are two coordinate systems: **teaching coordinates** (`periodsPerDay`, breaks excluded) and **grid coordinates** (includes all-day break columns). Entries are always stored in grid coordinates. |
| **Elective slot** | A period position (default day-wise positions 1, 3, 5) at which several elective options run **simultaneously**; each student takes exactly one option. |
| **Load** | Weekly *contact periods* assigned to a faculty. A 2-period lab counts as 2 periods unless configured otherwise (§18 Q3). |
| **Cadence / gap** | At least one free period between two consecutive classes of the same faculty on the same day. |
| **Rank** | Professor / Associate Professor / Assistant Professor — drives the weekly load band. |
| **Tier** | Scheduling priority: `CDC` (1, highest) > `LAB` (2) > `CLASS` (3). |
| **Run** | One institution-wide solve that produces one timetable per branch, sharing a `runId`. |
| **Locked** | An entry whose day/period/faculty/room the solver must not change. |

---

## 3. Current system — verified inventory

### 3.1 Stack and architecture

- **Next.js 16 App Router** + React, TypeScript strict, Tailwind v4.
- **Zustand** stores (`src/state/stores/workspace-store.ts`, `editor-store.ts`, `generation-store.ts`).
- **Drizzle ORM + Neon Postgres** (`src/db/schema.ts`), plus a **local-first** localStorage workspace document (`src/storage/workspace-document.ts`, `schemaVersion: 5` in `src/domain/policies/index.ts`).
- **Pure domain core** in `src/domain` — no React/DB imports. Scheduler runs in a Web Worker (`src/workers/scheduler.worker.ts`, `src/scheduler-runtime`).
- **Vitest** suite: 43 test files / ~200 tests, including scheduler engine, feasibility, grid layout, fuzz, validator, exports, RBAC.
- **XLSX** (`xlsx`) for spreadsheet import/export; **jsPDF** path in `src/application/export-service.ts`.

### 3.2 Data model as implemented

`src/domain/models/index.ts` + `src/domain/schemas/index.ts`:

| Entity | Fields that matter for constraints | Notes |
| --- | --- | --- |
| `Department` | `code`, `name`, `workingDays[]`, `periodsPerDay` (1–12), `periodTimings[]`, `effectiveFrom`, `mentors`, `status` | This *is* the "branch". Generation is per department. |
| `Section` | `departmentId`, `name`, `year`, `semester`, `studentCount`, `subjectRequirements[]`, `roomNo?`, `classAdvisor?`, `active` | `year` and `roomNo`/`classAdvisor` are **descriptive only** — no constraint reads them. |
| `SubjectRequirement` | `subjectId`, `sessionsPerWeek` | **Per-section** hours. `Subject.sessionsPerWeek` also exists and is not authoritative. |
| `Subject` | `departmentId`, `code`, `name`, `type: THEORY \| LAB`, `courseCode`, `sessionsPerWeek`, `durationPeriods`, `eligibleFacultyIds[]`, `eligibleSectionIds[]` | `normalizeSubject` **forcibly resets** `durationPeriods` to 1 (theory) / 2 (lab) — see §4 C05. |
| `Faculty` | `departmentId`, `facultyCode`, `name`, `subjectIds[]`, `sectionIds[]`, `availability[]`, `preferredSlots[]`, `maxPeriodsPerDay`, `maxPeriodsPerWeek` | `subjectIds` / `sectionIds` are **not enforced** by the solver; only `Subject.eligibleFacultyIds` matters. No rank/designation. |
| `Room` | `departmentId`, `code`, `name`, `capacity`, `type: THEORY \| LAB \| GENERAL` | `code` is the room/lab number. |
| `Break` | `name`, `dayIndex \| null`, `startPeriod` (teaching coords), `durationPeriods`, display times | All-day breaks insert grid columns; day-specific breaks overlay. |
| `TimetableEntry` | `sectionId`, `subjectId`, `facultyId`, `roomId \| null`, `dayIndex`, `startPeriod` (grid coords), `durationPeriods`, `source: GENERATED \| MANUAL`, `revision` | **One faculty, one room, whole section.** No batch, no second staff, no lock, no tier. |
| `Timetable` | `departmentId`, `name`, `configurationSnapshot`, `entries[]`, `status`, `validationSummary`, `generationMetadata`, `revision`, `versionHistory[]` | One timetable belonging to one department. |

Status enums in `src/domain/enums/index.ts`: `THEORY | LAB` subject types, `ADMIN | HOD | FACULTY` institutional roles.

### 3.3 Scheduling pipeline as implemented

```
analyzeFeasibility()                src/domain/scheduler/feasibility/index.ts
   ↓
expandRequirements()                src/domain/scheduler/session-expansion/index.ts
   ↓
solveSchedule()  (backtracking)     src/domain/scheduler/solver/index.ts
   ↓
improveSchedule() (hill climb)      src/domain/scheduler/post-pass.ts
   ↓
validateTimetable() (independent)   src/domain/validation/engine.ts + rules.ts
   ↓
scoreSchedule()                     src/domain/scheduler/scoring/index.ts
```

Key implementation facts:

- **Variable ordering**: section-major static order, then **MRV** over a 24-session window (`pickSessionIndex`, `countFeasiblePlacements`).
- **Occupancy**: `OccupancyIndex` with `sectionOccupancy`, `facultyOccupancy`, `roomOccupancy`, `subjectSessionCounts`, each supporting reversible `apply()` closures (`src/domain/scheduler/occupancy.ts`).
- **Candidate generation**: `day × startPeriod × eligibleFaculty`, filtered by section/faculty occupancy, availability windows, breaks, then scored.
- **Room assignment**: `assignRoom()` prefers exact type match then smallest sufficient capacity; falls back to "largest free room" and can return `null` (unassigned) when the department has fewer rooms than sections — it treats room shortage as non-blocking.
- **Search budgets**: 60 s / 20 M nodes default; cancellation token; worker fallback to main thread.
- **Post-pass** only accepts hard-feasible relocations/swaps.

### 3.4 Hard constraints actually enforced today

| Rule | Where | Notes |
| --- | --- | --- |
| Section time collision | `OccupancyIndex.isSectionFree`, `validateCollisions` | Always on; the `enforceSectionCollision` flag is **not consulted**. |
| Faculty time collision | `isFacultyFree`, `validateCollisions` | Always on; `enforceFacultyCollision` flag not consulted. |
| Lab atomicity | `expandRequirements` (duration), `validateLaboratories` | Validator **requires exactly 2** periods for LAB. |
| Requirement counts | `validateRequirements` vs snapshot | Per `sectionId:subjectId`. |
| Room collision / capacity / type | `assignRoom`, `validateRooms` | Room collision **is** gated by `enforceRoomCollision`. Room shortage degrades to `roomId: null`. |
| Breaks | `rangeHitsBreak`, `breakWithinLimits`, `validateBreaks` | Grid-coordinate aware. Gated by `enforceBreaks`. |
| Faculty availability windows | `facultyWithinLimits`, `validateFacultyLimits` | Declared windows are hard; empty availability = unconstrained. **Every** period of an entry must be inside a window. |
| Faculty daily/weekly caps | `facultyWithinLimits`, `validateFacultyLimits` | `maxPeriodsPerDay`, `maxPeriodsPerWeek` per faculty. |

### 3.5 Soft constraints and scoring

`SoftConstraintWeights`: `subjectDistribution`, `sectionBalance`, `facultyBalance`, `gapReduction`, `labDistribution`, `preferenceSatisfaction`. The solver additionally applies ad-hoc heuristic terms (period-band balancing, section day-load balancing, day-completion bonus, lab start-period variety, preferred-slot bonus). Fatigue (`maxConsecutiveTheory`) and gap (`maxGapsPerDay`) exist only as **warnings** in the validator, and only when enabled in generation settings.

### 3.6 Everything else that exists

- **Editor**: `MOVE_ENTRY`, `SWAP_ENTRIES`, `CHANGE_SUBJECT`, `CHANGE_FACULTY`, `CLEAR_ENTRY`, `ADD_ENTRY`, `REMOVE_ENTRY` with targeted validation and blocking conflict modal (`src/application/timetable-edit-commands.ts`, `src/features/timetable-editor/TimetablePage.tsx`).
- **Versioning**: generated/edit/restore snapshots per timetable.
- **Views**: class timetable, master timetable, faculty timetable (incl. "meeting finder" via `computeCommonFreeSlots`), room timetable.
- **Insights**: `ScheduleInsightsModal` computes faculty workload, day distribution, subject coverage.
- **Exports**: official PDF/HTML with crest, breaks, room numbers, mentors, class advisor, signatories, "PA to Principal" copy-to; Excel export via `xlsx`.
- **Substitution**: `SubstituteModal` / `src/domain/substitution/substitution-service.ts` finds a substitute teacher for an absent faculty.
- **Import**: `BulkImportModal` for `FACULTY`, `SUBJECTS`, `ROOMS`, `SECTIONS` with downloadable templates and header-index detection.
- **Publishing**: `timetables.publicSlug` + `/api/portal/[slug]` + `/schedule-portal` (no login).
- **RBAC**: `ADMIN`, `HOD` (department-scoped), `FACULTY`; enforced in `src/server/auth.ts` and `/api/members/*`.
- **Presets**: 6 blueprints incl. an enterprise 9-section engineering college (`src/application/presets.ts`).

---

## 4. Constraint gap analysis

Severity: **Critical** = requested behaviour impossible today; **High** = possible only by manual work or by hacking the data; **Medium** = partial/incorrect behaviour; **Low** = polish/consistency.

### C01 — Manual allotment as fixed Excel input
- **Requested:** An Excel sheet supplies subject → faculty → weekly hours per section. These are mandatory inputs; the solver allocates *slots*, never people or hours.
- **Today:** `section.subjectRequirements` holds hours; `Subject.eligibleFacultyIds` holds a *pool*. The solver freely picks any eligible faculty per session and may split a subject across several faculty. Hours come from the section requirement, not from an allotment document. Import supports rosters only (`BulkImportModal`), not allotment.
- **Gap:** No `TeachingAllotment` entity; no per-(section, subject, faculty) hour counts; no import; no enforcement that the allotted faculty teaches exactly the allotted hours; no diff/preview/validation pipeline.
- **Severity:** Critical.
- **Target:** rule **H02** (`Allotment` is a hard input; one faculty per (section, subject); hours must match exactly), import contract §8.

### C02 — Fixed CDC class slots
- **Requested:** CDC classes occupy institution-fixed day/period/faculty/room and must never move. Tier order: `CDC > LAB > CLASS`.
- **Today:** No fixed-entry concept. `source: 'MANUAL'` is only produced by the editor *after* generation; `solveSchedule` starts with empty occupancy and would overwrite/ignore it. `TimetableEntry` has no lock flag and no tier.
- **Gap:** Missing entity/fields, missing solver pre-loading, missing validator rule ("entry is not at its fixed slot"), missing UI to define/lock, missing export marking.
- **Severity:** Critical.
- **Target:** rules **H03** (fixed CDC placement immovable), **H04** (priority tiers), §5.1 `FixedSession`, `TimetableEntry.isFixed/priorityTier`.

### C03 — Lab batches (parallel or sequential, configurable per lab subject)
- **Requested:** A section splits into batches. Each lab batch is staffed and roomed independently. Per lab subject the coordinator chooses **parallel** (both batches in the same period block, different faculty/rooms) or **sequential** (different blocks).
- **Today:** A LAB session is one entry covering the whole section, one faculty. Section occupancy blocks the entire section for the block. No batch entity, no batch-aware occupancy, no UI.
- **Gap:** `Section` has no batch definition; `TimetableEntry` has no `batchIds`/`labBatchId`; occupancy has no batch index; expansion emits one unit per session regardless of batch mode; validator cannot distinguish "section free" from "batch free".
- **Severity:** Critical.
- **Target:** rules **H05–H08**, `Section.labBatches[]`, `Subject.batchMode`, `TimetableEntry.batchIds`.

### C04 — Two staff per lab batch (1 teacher + 1 lab instructor)
- **Requested:** Every batch lab is staffed by one teaching faculty **and** one lab instructor/technician.
- **Today:** One `facultyId` per entry. No staff-role distinction; technicians would have to be fake faculty and would then consume load caps and appear as teachers.
- **Gap:** `TimetableEntry.labInstructorId`; `Faculty.staffKind: TEACHING | LAB_INSTRUCTOR | BOTH`; collision checking for instructors; technician load rules; export column.
- **Severity:** Critical.
- **Target:** rule **H09**.

### C05 — Lab duration 2 or 3 hours
- **Requested:** Labs may be 2 or 3 periods.
- **Today:** Three independent inconsistencies:
  1. `normalizeSubject` **overwrites** `durationPeriods` with `defaultDurationFor(type)` (`src/domain/configuration/normalize.ts`).
  2. `computeSectionRequirement` hardcodes `LAB ? 2 : 1` (`feasibility/index.ts`).
  3. `validateLaboratories` raises `LAB_NOT_CONSECUTIVE` for any lab duration ≠ 2.
  The solver *does* honour `subject.durationPeriods`, and the UI/Zod schema allow up to 3 — so a 3-hour lab can be generated but is then marked INVALID and its capacity is under-counted upstream.
- **Gap:** Remove the hardcoded 2s; make duration a validated property (2–3 for labs); update lab-capacity math for 3-period blocks.
- **Severity:** Critical (blocks the request outright).
- **Target:** rule **H10**, §9.3.

### C06 — Electives in parallel slots (positions 1, 3, 5)
- **Requested:** Elective subjects run simultaneously in designated period positions (1, 3, 5), with students of a semester/year splitting across options.
- **Today:** No elective concept. Only `THEORY | LAB`. `session-expansion` expands every requirement per section independently, so parallel options would double-book the section.
- **Gap:** `ElectiveGroup`, `ElectiveOption`, `Subject.isElective`; reserved elective slots per section; group-level (not section-level) room/faculty conflicts; option capacity vs section strength; UI matrix; export.
- **Severity:** Critical.
- **Target:** rules **H11–H14**.

### C07 — Faculty teach across branches, years and sections with no clashes
- **Requested:** One institution-wide faculty pool; a teacher may serve any branch/year/section, but never two places at once.
- **Today:** `Faculty.departmentId` is required and single; `Subject.departmentId` is required and single; `Faculty.subjectIds`/`sectionIds` are ignored by the solver; generation runs **per department** with a fresh empty occupancy each run (`GenerationService.generate` is called per department; `Timetable` is per department).
- **Consequence:** Two departmental runs can legally book the same teacher at the same period. Cross-branch sharing only "works" if the same person is duplicated as two faculty records, which breaks load caps and reporting.
- **Gap:** Institution-level faculty with multiple affiliations; eligibility by (branch, year, section); institution-wide solve with shared occupancy; run grouping; per-branch timetable partitioning.
- **Severity:** Critical — this is the deepest architectural change.
- **Target:** rules **H15–H17**, §7.10.

### C08 — Minimum one free period between a faculty's consecutive classes
- **Requested:** Cadence: a faculty never teaches back-to-back across sections without a free period in between.
- **Today:** No rule. The validator has optional `maxGapsPerDay` (per **section**) and `maxConsecutiveTheory` warnings (per section and per faculty), but nothing requiring a gap. In fact the post-pass and heuristics actively *pack* days.
- **Gap:** New hard rule in candidate filtering + validator + post-pass neighbor filter; must interact correctly with backtracking and with labs (which are internally contiguous).
- **Severity:** High.
- **Target:** rule **H18**.

### C09 — Rank-based weekly load, min 8 / max 24
- **Requested:** Professor ≈ 8, Associate Professor ≈ 16, Assistant Professor ≈ 20–24 periods/week; institution-wide floor 8 and ceiling 24.
- **Today:** Only nullable `maxPeriodsPerWeek` / `maxPeriodsPerDay` per faculty, defaulting to null (unbounded). No rank, no minimum, no floor.
- **Gap:** `Faculty.rank`, derived band defaults, `minPeriodsPerWeek`, band overrides, feasibility check for under-load, soft/hard balancing, workload report by band.
- **Severity:** High.
- **Target:** rules **H19–H20**, **S06**.

### C10 — No first period for class advisors / HODs / principals
- **Requested:** These roles never take the first teaching period of any day (so they can handle operational duties).
- **Today:** No rule, and **the data does not support it**: `Section.classAdvisor` is free text, `Department.mentors` is free text, and there is no `isHod`/`isPrincipal` flag on faculty (HOD exists only as a *login role* in `institutionMembers`, not on the faculty record).
- **Gap:** Advisor → faculty reference; role flags on faculty; first-period ban in candidate generation, validator, post-pass; edge cases for 3-hour labs that cannot fit later.
- **Severity:** High.
- **Target:** rules **H21–H22**, §5.4 data migration.

### C11 — Final-year "free class" allocation into rooms vacated by labs
- **Requested (clarified):** When a section goes to a lab, its classroom is empty. Final-year students' free periods should be filled by allocating classes into those vacated rooms.
- **Today:** Rooms are allocated per entry on demand; an empty room is simply unused. There is no concept of a "free class" activity, no final-year rule, no vacant-room detection, no post-pass for it.
- **Gap:** `Activity`/`FreeClassSession` concept (or "extra class" session type), final-year flag, vacancy computation (room owner section fully in lab that period), allocator, grid/export representation, conflict rules (must not disturb lab/CDC/allotment).
- **Severity:** High (explicitly requested; currently impossible).
- **Target:** rules **H23–H24**, §7.9.
- **Assumption to confirm:** the "class" given in the vacated room is one of the final-year section's already-required subjects (i.e., a *relocated* class), or a new non-credit "FREE/REMEDIAL" block. See §18 Q4.

### C12 — Room-wise / class-wise / faculty-wise outputs incl. faculty workload
- **Requested:** Final timetables per room, per section, per faculty, plus a workload report.
- **Today:** All three views exist (`RoomTimetablePage`, `TimetablePage`, `FacultyTimetablePage`), plus master view and workload insights in `ScheduleInsightsModal`. Exports exist in PDF/HTML/Excel.
- **Gap:** Views assume 1 faculty + 1 room and whole-section labs, so they need batch/lab-instructor/tier/elective columns. No single combined "Final Timetables" export bundle (all three views + workload in one workbook/PDF set). No rank-band load report.
- **Severity:** Medium.
- **Target:** §10.

### C13 — Priority ordering CDC > Lab > Class
- **Requested:** Fixed CDC first, then labs, then ordinary classes.
- **Today:** Priority is implicit and partial: labs get `+100` in `assignPriorities`, section-major ordering dominates, and static priorities are replaced at runtime by MRV. Nothing can outrank a pre-placed CDC class because pre-placement does not exist.
- **Gap:** Explicit tier field, tier-aware variable ordering (tier before MRV within tier), pre-load fixed entries, stable tie-breaks, documented diagnostics when a tier cannot be placed.
- **Severity:** High.
- **Target:** rule **H04**, §7.4.

### C14 — Manual edits must respect fixed inputs
- **Requested:** Users may edit the timetable, but CDC/allotment/locked cells must stay put.
- **Today:** The editor allows moving/removing any entry, including `source: 'MANUAL'`; validation has no "locked entry changed" rule. `MOVE_ENTRY` on a fixed entry would silently succeed.
- **Gap:** `isFixed` guard in edit commands + targeted validator + UI affordance (lock icon, disabled drag, clear error).
- **Severity:** Medium.
- **Target:** rule **H03b**.

### C15 — Workload output per faculty
- **Requested:** Workload per faculty as a first-class output, tied to rank bands.
- **Today:** `FacultyWorkloadInsight` inside a modal; not exported as a standalone report; ignores lab batches, co-staffing and rank.
- **Gap:** Workload report entity + export + band compliance column (target / min / max / assigned / delta) + lab-instructor load.
- **Severity:** Medium.
- **Target:** §10.2.

### C16 — Users: student, faculty, coordinator (admin), HOD, principal (institution-wide)
- **Requested:** Five roles.
- **Today:** Three: `ADMIN`, `HOD` (department-scoped), `FACULTY`. No `STUDENT`, no `PRINCIPAL`. Students use public slug links; `ADMIN` doubles as coordinator.
- **Gap:** Two new roles + scoping columns; principal = institution-wide read + publish approval; student = section-scoped read (needs `institutionMembers.sectionId`); coordinator label/permissions; guards in `src/server/auth.ts`, invite flow, role switcher, nav.
- **Severity:** Medium.
- **Target:** §11.

### C17 — Section homeroom enforcement / room numbers
- **Requested:** Every class has a room number; labs have lab numbers; sections keep their classroom.
- **Today:** `Room.code` is the room number and `Section.roomNo` is a **string on the section** that is never linked to `Room` and never enforced. Theory sessions are assigned to *any* suitable free theory room, so a section can wander between classrooms day to day.
- **Gap:** Link `Section.roomId` → `Room`; room binding policy (`FIXED_HOMEROOM` default); enforce in solver/validator; display both label and room.
- **Severity:** High (it also enables C11's vacancy logic).
- **Target:** rules **H25–H26**.

### C18 — Year dimension
- **Requested:** Rules are year-aware (electives by semester, final-year free classes, cross-year teaching).
- **Today:** `Section.year` and `semester` exist but no rule reads them. Presets use names only.
- **Gap:** Use `year`/`semester` in eligibility, elective grouping, final-year policy, and reports.
- **Severity:** Medium.
- **Target:** rules **H12**, **H23**.

### C19 — Lab room type and lab numbers
- **Requested:** Labs must go to lab rooms, identified by lab number.
- **Today:** `assignRoom` filters by `Room.type` (LAB/GENERAL) and capacity; validator errors on wrong type when a room is present. But there is no *named* lab requirement per subject (e.g. "Networks Lab"), no per-batch room requirement, and room shortage silently degrades to `roomId: null`.
- **Gap:** Optional `Subject.preferredRoomIds`; per-batch lab room; treat "lab has no room" as an error when labs exist (currently a warning); room-number column on batch rows.
- **Severity:** Medium.
- **Target:** rules **H27**.

### C20 — Import robustness (allotment/CDC/elective sheets)
- **Requested:** The fixed input sheet is authoritative, so import must be safe and explain failures.
- **Today:** `BulkImportModal` parses with `headerRow.findIndex(...includes(...))` heuristics, validates a few fields, and calls `onImport(items)` with `any[]`. There is no preview diff, no duplicate detection against existing rows, no transactional rollback, no error report download, no schema version.
- **Gap:** Typed parser per sheet, row-level error list, conflict preview (create/update/skip), atomic commit, template version marker, server-side re-validation.
- **Severity:** High (garbage in ⇒ silently wrong timetable).
- **Target:** §8.3–§8.4.

### C21 — Institution-wide generation (single run) vs departmental runs
- **Described above under C07.** Add: `Timetable.departmentId` is non-null and timetables are per department; there is no `runId` grouping, no cross-run staleness detection, no "regenerate everything" workflow.
- **Target:** §7.10, §5.4.

### C22 — Faculty availability semantics
- **Today:** If any availability window exists, *every* period of every entry must lie inside a window for that day. This is strict and often surprises users (a single morning window means no afternoon classes at all).
- **Why it matters here:** With cadence, rank caps and first-period bans stacked on top, availability-as-hard-window will frequently make the instance infeasible. It must remain hard but be clearly surfaced in preflight, and the UI must communicate "all other periods blocked".
- **Gap:** Documentation + diagnostics + optional `availabilityMode: WINDOWS | EXCEPTIONS`.
- **Severity:** Low/Medium.
- **Target:** §9.4 diagnostic `FACULTY_AVAILABILITY_TOO_NARROW`.

### C23 — Preflight lab-duration bug
- `computeSectionRequirement` uses `LAB ? 2 : 1` instead of `subject.durationPeriods`; `computeLabCapacity` counts only `floor(run / 2)` blocks. With 3-hour labs, capacity is **over-stated** and required periods **under-stated**, so the solver starts and then fails.
- **Severity:** Medium (bug), Critical once 3-hour labs are enabled.

### C24 — Validator lab-duration bug
- `validateLaboratories` rejects labs whose duration ≠ 2 (`LAB_NOT_CONSECUTIVE`). Any valid 3-period lab timetable is reported INVALID.
- **Severity:** Medium → Critical with C05.

### C25 — Zod configuration schema drift
- `timetableConfigurationSchema` omits `rooms`, `breaks`, and the `enforceRoomCollision` / `enforceBreaks` flags, and `generationSettingsSchema` omits `maxConsecutiveTheory` / `maxGapsPerDay` (all present in the TS interfaces). Zod objects strip unknown keys by default, so anything validated through this schema **silently loses** rooms, breaks and those settings.
- Also: `hardConstraints.enforceSectionCollision` / `enforceFacultyCollision` / `enforceLabAtomicity` / `enforceRequirementCounts` are declared but **never read** by the solver or validator — the flags are decorative.
- **Severity:** Medium (latent correctness bug). Fix while adding new fields.
- **Target:** §5.3, §9.2.

### C26 — Section-level occupancy blocks batch-level scheduling
- Because a lab entry occupies the whole section, two parallel batch labs for the same section would be reported as a `SECTION_TIME_CONFLICT`. Parallel batch mode is therefore impossible without splitting occupancy into **section occupancy for the cohort that is not in lab** and **batch occupancy for the batch that is**.
- **Gap:** New occupancy indices and a new conflict type (`BATCH_TIME_CONFLICT`), plus a "section effectively free" concept for C11 vacancy logic.
- **Severity:** Critical (C03 depends on it).
- **Target:** §7.2, rule **H06**.

### C27 — Elective group synchronisation across sections
- Parallel electives mean the **unit of conflict is the elective group, not the section**: options meet at the same slot, rooms must be distinct, faculty must be distinct, and every participating section's base timetable must be blocked for that slot. Today nothing models a group, so "same slot for all options" cannot be expressed.
- **Severity:** Critical (with C06).

---

## 5. Target data model

All changes are additive where possible. Every new field needs: TS interface, Zod schema, Drizzle column (or JSONB), local-storage migration, fingerprint inclusion (if scheduling-relevant), and tests.

### 5.1 New and changed domain types

```ts
// enums
export type FacultyRank = 'PROFESSOR' | 'ASSOCIATE_PROFESSOR' | 'ASSISTANT_PROFESSOR';
export type StaffKind = 'TEACHING' | 'LAB_INSTRUCTOR' | 'BOTH';
export type PriorityTier = 'CDC' | 'LAB' | 'CLASS';        // 1 > 2 > 3
export type BatchMode = 'PARALLEL' | 'SEQUENTIAL';
export type SessionKind = 'CLASS' | 'LAB_BATCH' | 'CDC' | 'ELECTIVE' | 'FREE_CLASS';
export type AvailabilityMode = 'WINDOWS' | 'EXCEPTIONS';
export type RoomBindingMode = 'FIXED_HOMEROOM' | 'AUTO';

// Faculty
export interface Faculty {
  // ...existing fields...
  rank: FacultyRank | null;                 // null = legacy/unset, band not enforced
  staffKind: StaffKind;                     // default 'TEACHING'
  /** Institution-wide teaching eligibility; departmentId remains the "home" department. */
  departmentIds: DepartmentId[];            // replaces single-scope lookups (keep departmentId for compat)
  isHod?: boolean;
  isPrincipal?: boolean;
  /** Weekly load band; defaults derived from rank when null. */
  minPeriodsPerWeek: number | null;
  maxPeriodsPerWeek: number | null;
  maxPeriodsPerDay: number | null;
  availabilityMode: AvailabilityMode;       // default 'WINDOWS'
  /** First teaching period may not be used (derived from flags/advisor mapping, overridable). */
  blockFirstPeriod: boolean;
}

// Section
export interface LabBatch {
  id: LabBatchId;
  name: string;              // e.g. "A1"
  studentCount: number;      // for lab room capacity
}
export interface Section {
  // ...existing fields...
  departmentId: DepartmentId;
  year: number;              // now scheduling-relevant
  semester: number;
  roomId: RoomId | null;     // NEW: linked homeroom (replaces free-text roomNo)
  roomNo?: string;           // kept as denormalised display label
  roomBindingMode: RoomBindingMode; // default FIXED_HOMEROOM when roomId set
  classAdvisorFacultyId: FacultyId | null; // NEW: replaces free-text classAdvisor
  classAdvisor?: string;     // kept as display label
  labBatches: LabBatch[];    // NEW: [] = no batches (whole section)
  isFinalYear: boolean;      // derived from year, stored for explicit policy
}

// Subject
export interface Subject {
  // ...existing fields...
  type: SubjectType;                 // THEORY | LAB | ELECTIVE (new member)
  durationPeriods: number;           // theory=1; lab=2 or 3 (validated, no longer overwritten)
  sessionsPerWeek: number;           // must equal sum of allotment hours per section
  batchMode?: BatchMode;             // LAB only
  labBatchesPerSection?: number;     // LAB only, default from section.labBatches.length
  labInstructorIds?: FacultyId[];    // LAB only, pool of lab instructors
  isElective?: boolean;
  electiveGroupId?: ElectiveGroupId | null;
  preferredRoomIds?: RoomId[];
}

// Electives
export interface ElectiveGroup {
  id: ElectiveGroupId;
  name: string;                        // "Professional Elective - II"
  departmentId: DepartmentId;
  year: number;
  semester: number;
  sectionsEligible: SectionId[];
  /** Grid/teaching positions where options meet, e.g. [0, 2, 4] for periods 1, 3, 5. */
  slotPositions: number[];
  options: ElectiveOption[];
}
export interface ElectiveOption {
  id: string;
  subjectId: SubjectId;
  facultyId: FacultyId;
  roomId: RoomId | null;
  capacity: number;                    // must be >= participating students per option
}

// Fixed inputs
export interface FixedSession {
  id: FixedSessionId;
  kind: 'CDC';
  sectionId: SectionId;
  subjectId: SubjectId;
  facultyId: FacultyId;
  roomId: RoomId | null;
  dayIndex: number;
  startPeriod: number;          // grid coords
  durationPeriods: number;
  batchIds?: string[];
  note?: string;
}

export interface TeachingAllotment {
  id: AllotmentId;
  sectionId: SectionId;
  subjectId: SubjectId;
  facultyId: FacultyId;
  weeklyHours: number;          // periods per week for this (section, subject)
  /** Primary allotment is binding; alternates are only used if the primary is infeasible. */
  isPrimary: boolean;
  locked: boolean;              // imported rows default to true (hard-fixed)
}

// Entry
export interface TimetableEntry {
  // ...existing fields...
  roomId: RoomId | null;
  batchIds?: string[];              // lab batches attending (PARALLEL/SEQUENTIAL)
  labInstructorId?: FacultyId | null;
  kind: SessionKind;
  priorityTier: PriorityTier;
  isFixed: boolean;                 // CDC / locked allotment
  electiveGroupId?: ElectiveGroupId | null;
  electiveOptionId?: string | null;
  /** Set when the entry was placed in a room vacated by another section's lab. */
  allocatedFromVacantRoom?: boolean;
}
```

**Invariants (must be enforced in Zod + validator + store actions):**

1. `Subject.durationPeriods` = 1 for THEORY, 2 or 3 for LAB; never overwritten by `normalizeSubject`.
2. For every `TeachingAllotment(section, subject)` the sum of `weeklyHours` across faculty equals the section requirement's `sessionsPerWeek`.
3. `Section.labBatches.length ≥ 1` for any section taking a batched lab; batch students sum to `section.studentCount`.
4. `FixedSession` slots must not overlap each other for the same section/faculty/room/batch.
5. `ElectiveGroup` option slots are identical (same day set) per group; every option has a distinct room and faculty.
6. A section with a fixed CDC entry is *occupied* for that whole span, regardless of batch.

### 5.2 ID types

Add to `src/domain/models/ids.ts`: `LabBatchId`, `ElectiveGroupId`, `FixedSessionId`, `AllotmentId`, `RunId`. Follow the existing `generateId('prefix')` convention.

### 5.3 Zod schema deltas (`src/domain/schemas/index.ts`)

- Add all new enums and objects above.
- **Fix drift (C25):** `timetableConfigurationSchema` must include `rooms`, `breaks`, `hardConstraints.enforceRoomCollision`, `hardConstraints.enforceBreaks`, `generationSettings.maxConsecutiveTheory`, `generationSettings.maxGapsPerDay`.
- Add a `schemaVersion` discriminator to the persisted workspace payload (bump `SCHEMA_VERSION` 5 → 6).
- Validate cross-field invariants with `.superRefine` (lab duration, allotment totals, batch counts, elective option uniqueness).
- Keep unknown-key stripping only for genuinely descriptive fields; scheduling-relevant objects use `.passthrough()` or explicit fields.

### 5.4 Database schema (`src/db/schema.ts`) + storage

New tables (preferred over stuffing JSONB, because allotments/fixed sessions are edited independently and need audit):

| Table | Key columns |
| --- | --- |
| `lab_batches` | `id`, `section_id`, `name`, `student_count` |
| `teaching_allotments` | `id`, `section_id`, `subject_id`, `faculty_id`, `weekly_hours`, `is_primary`, `locked`, `term_id` |
| `fixed_sessions` | `id`, `section_id`, `subject_id`, `faculty_id`, `room_id`, `day_index`, `start_period`, `duration_periods`, `kind`, `term_id` |
| `elective_groups` | `id`, `department_id`, `name`, `year`, `semester`, `slot_positions` (jsonb), `term_id` |
| `elective_group_sections` | `group_id`, `section_id` |
| `elective_options` | `id`, `group_id`, `subject_id`, `faculty_id`, `room_id`, `capacity` |
| `timetable_runs` | `id`, `term_id`, `seed`, `status`, `created_at` (groups per-branch timetables from one institution-wide solve) |

Column changes:

- `faculty`: `rank`, `staff_kind`, `is_hod`, `is_principal`, `min_periods_per_week`, `availability_mode`, `block_first_period`.
- `sections`: `room_id` (FK `rooms`), `class_advisor_faculty_id` (FK `faculty`), `room_binding_mode`, `is_final_year`.
- `subjects`: `batch_mode`, `lab_batches_per_section`, `lab_instructor_ids` (jsonb), `is_elective`, `elective_group_id`, `preferred_room_ids` (jsonb).
- `timetables`: `run_id` (nullable FK `timetable_runs`), `generation_scope` (`'DEPARTMENT' | 'INSTITUTION'`).
- `timetable_entries` remain inside `timetables.entries` JSONB; the new entry fields must be added to `timetableEntrySchema` so persisted documents validate.

**Local storage migration v5 → v6** (`src/storage/migrations/index.ts`):

1. `Section.roomNo` (string) → try exact match against `Room.code` in the same department → set `roomId`; keep `roomNo`.
2. `Section.classAdvisor` (string) → fuzzy/exact name match against `Faculty.name` in the department → `classAdvisorFacultyId`; keep the string; if no match, leave null and surface a one-time "unmatched advisors" nudge.
3. Defaults: `rank: null`, `staffKind: 'TEACHING'`, `roomBindingMode: 'FIXED_HOMEROOM'` when `roomId` resolved else `'AUTO'`, `labBatches: []`, `isFinalYear: year >= 4`.
4. Existing `entries` get `kind: durationPeriods > 1 ? 'LAB' : 'CLASS'`, `priorityTier: 'CLASS'`, `isFixed: false`.
5. Existing timetable statuses preserved; snapshot fingerprints recomputed only on next generation.

### 5.5 Configuration fingerprint

`computeConfigurationFingerprint` (`normalize.ts`) currently includes days, periods, section requirements, subject type/duration/applicability, faculty subjects + weekly max. It must additionally include, because each changes the legal solution space:

- room inventory (code/type/capacity) and section homeroom binding,
- breaks,
- lab batch definitions and subject batch mode,
- fixed sessions (CDC),
- teaching allotments (faculty binding),
- elective groups and options,
- faculty rank/load bands/cadence/first-period flags/staff kind,
- hard-constraint flags and the gap/cadence policy values.

A mismatch continues to mark a timetable `STALE` (§H12).

---

## 6. Formal rule catalogue

### 6.1 Hard rules

| ID | Rule | Scope | Enforced in | New conflict/diagnostic |
| --- | --- | --- | --- | --- |
| H01 | Section never attends two sessions at once (unless the sessions are parallel lab batches or elective options belonging to different students) | section | occupancy `isSectionFree`, validator | `SECTION_TIME_CONFLICT` (exists) |
| H02 | Allotment is binding: a (section, subject) session is taught only by the allotted faculty, for exactly the allotted weekly hours | section × subject | expansion + solver + validator | `ALLOTMENT_MISMATCH` (new) |
| H03 | CDC fixed sessions are placed exactly as given; never moved, never overlapped | entry | solver pre-load + validator + edit guard | `FIXED_ENTRY_MOVED` (new) |
| H04 | Scheduling tier order is CDC → LAB → CLASS | session | variable ordering | `TIER1_UNPLACEABLE` diagnostic (new) |
| H05 | Each lab batch attends its own lab block; batch students come from one section | batch | expansion + occupancy | — |
| H06 | Parallel batches may share the section's time slot with distinct faculty and rooms; sequential batches occupy different slots | section × batch | batch occupancy | `BATCH_TIME_CONFLICT` (new) |
| H07 | A section's non-lab sessions cannot be scheduled while all its batches are in labs; when only some batches are in lab, the remaining students may be scheduled in the homeroom | section | availability computation | `SECTION_PARTIAL_AVAILABILITY` diagnostic |
| H08 | Lab blocks are contiguous and never straddle a break column | lab | `breakWithinLimits` + validator | `LAB_NOT_CONSECUTIVE` (exists, generalize) |
| H09 | Every lab batch has exactly one teacher and one lab instructor; both must be free for the whole block | lab | occupancy (teacher + instructor) | `LAB_STAFF_MISSING`, `LAB_INSTRUCTOR_CONFLICT` (new) |
| H10 | Lab duration is 2 or 3 periods, as configured per subject | lab | schema + preflight + validator | `INVALID_LAB_DURATION` (new) |
| H11 | Elective options in a group meet at the same slot and never collide with each other | elective group | group occupancy | `ELECTIVE_OPTION_CONFLICT` (new) |
| H12 | A participating section is blocked for the whole elective slot; the elective counts once toward that section's weekly hours | elective group × section | solver + validator | `ELECTIVE_SLOT_OVERLAP` (new) |
| H13 | Each elective option has a distinct faculty and room; capacity ≥ participating students | elective option | preflight + validator | `ELECTIVE_CAPACITY_EXCEEDED` (new) |
| H14 | Every listed elective position (default 1, 3, 5) hosts all groups mapped to it; unassigned positions stay free | elective group | solver | `ELECTIVE_SLOT_UNFILLED` diagnostic (new) |
| H15 | Faculty eligibility is institution-wide: (branch, year, section) eligibility comes from allotment/eligibility, not from a single `departmentId` | institution | eligibility resolver | `FACULTY_NOT_ELIGIBLE` (exists, re-scope) |
| H16 | A faculty never teaches two sessions at once, in any branch | institution | occupancy (shared across branches) | `FACULTY_TIME_CONFLICT` (exists, re-scope) |
| H17 | Each institution-wide solve produces one timetable per branch under one `runId`; all branches are solved against the same occupancy | institution | run orchestrator | `RUN_INCOMPLETE` diagnostic (new) |
| H18 | Between any two consecutive classes of a faculty on the same day there is at least one free period (a break column counts as free) | faculty | candidate filter + validator + post-pass | `FACULTY_CADENCE_VIOLATION` (new) |
| H19 | `minPeriodsPerWeek ≤ load ≤ maxPeriodsPerWeek` per faculty; defaults by rank: professor 8, associate 16, assistant 20–24; global floor 8 and ceiling 24 unless explicitly overridden | faculty | preflight + validator + solver (binding when allotment permits) | `FACULTY_UNDERLOAD`, `FACULTY_OVERLOAD` (new) |
| H20 | Rank is mandatory for teaching faculty once the feature is enabled; unknown rank blocks generation | faculty | config validation | `FACULTY_RANK_MISSING` (new) |
| H21 | Class advisors, HODs and principals are never scheduled in the first teaching period of a day | faculty | candidate filter + validator | `FIRST_PERIOD_RESERVED` (new) |
| H22 | Advisor/HOD/principal flags and advisor mapping must reference existing faculty | section/faculty | config validation | `ADVISOR_UNMAPPED` (new) |
| H23 | If a section's homeroom is vacant because that section is fully in a lab, a final-year section's unscheduled free class may be allocated into it | room × section | post-pass allocator | `VACANT_ROOM_UNUSED` (warning) |
| H24 | Final-year free-class allocations never displace CDC, lab, allotment, elective, break or room-binding rules | entry | validator (all existing rules) | reuse existing conflicts |
| H25 | Theory sessions of a `FIXED_HOMEROOM` section use that homeroom (unless the room is explicitly exempted) | section | `assignRoom` + validator | `HOMEROOM_MISMATCH` (new) |
| H26 | Labs use LAB/GENERAL rooms with capacity for the **batch**, not the whole section | lab batch | `assignRoom` + validator | `ROOM_CAPACITY_EXCEEDED` (re-scope) |
| H27 | When a lab subject exists and no suitable lab room is free, the entry is unplaceable — not silently unassigned | lab | solver | `LAB_ROOM_UNAVAILABLE` (new) |
| H28 | Room collision across the whole institution (not per department) | institution | room occupancy | `ROOM_TIME_CONFLICT` (exists, re-scope) |
| H29 | Every hard-constraint flag that is declared must be honoured; a disabled flag must actually disable the check | config | solver + validator | `FLAG_NOT_HONOURED` (test-only invariant) |
| H30 | A locked/manual entry is immutable through the editor | entry | edit commands + validator | `LOCKED_ENTRY_EDIT` (new) |

### 6.2 Soft rules (scored, never blocking)

| ID | Preference | Default weight |
| --- | --- | --- |
| S01 | Spread each subject across the week, not clustered in one day | 2 |
| S02 | Balance daily load per section | 2 |
| S03 | Balance faculty load toward the middle of their band | 3 |
| S04 | Reduce **student** gaps (per section) | 3 |
| S05 | Stagger lab start times across sections | 2 |
| S06 | Satisfy faculty preferred slots | 1 |
| S07 | Prefer sequential lab batches in the same day (fewer half-empty rooms) | 1 |
| S08 | Prefer elective options with balanced section counts | 1 |
| S09 | Prefer filling early periods where the institution wants a compact day | 1 |
| S10 | Prefer final-year free classes in rooms near the section's homeroom | 1 |
| S11 | Minimise room changes for a section (homeroom stability) | 2 |
| S12 | Avoid a faculty's last class being the last period of the day when they are HOD/principal | 1 |

Existing weights (`subjectDistribution`, `sectionBalance`, `facultyBalance`, `gapReduction`, `labDistribution`, `preferenceSatisfaction`) map to S01–S06; new weights require a `SoftConstraintWeights` extension and UI sliders.

### 6.3 Rank load defaults

| Rank | Target | Min | Max |
| --- | --- | --- | --- |
| Professor | 8 | 8 | 8 (override allowed to 8–12) |
| Associate Professor | 16 | 12 | 16 (override up to 20) |
| Assistant Professor | 20–24 | 16 | 24 |
| Lab instructor | — | 8 | 24 (lab blocks count as contact periods) |

Institution-wide floor/ceiling: **8 / 24**. Overrides are per faculty and must be recorded in the workbook or UI with a reason (audit trail).

---

## 7. Solver redesign

The existing backtracking + MRV + occupancy architecture is sound and should be **extended, not replaced**. The following changes are surgical but touch every stage.

### 7.1 Inputs and pre-loading (H02, H03, H04)

`SolverInput` gains:

```ts
fixedSessions: FixedSession[];        // pre-placed, occupancy-applied before search
allotments: TeachingAllotment[];      // faculty binding per (section, subject)
labBatchesBySection: Map<string, LabBatch[]>;
electiveGroups: ElectiveGroup[];
policy: { cadenceGap: boolean; firstPeriodBans: boolean; loadBands: boolean; ... };
roomsInstitutionWide: Room[];         // not filtered by department
```

Boot sequence:

1. Expand and apply all `fixedSessions` into occupancy; abort with diagnostics if they self-collide (`CDC_CONFLICT`).
2. Mark fixed spans as protected for all rollback paths.
3. Reserve elective slots per participating section (group occupancy).
4. Expand remaining requirements into session units (see 7.3).
5. Run the existing MRV backtracking with the extended candidate filters.

### 7.2 Occupancy indices (H01, H05–H09, H16, H18, H28)

Extend `OccupancyIndex`:

| Index | Purpose |
| --- | --- |
| `sectionOccupancy` | Whole-section sessions (theory, CDC, free class) |
| `batchOccupancy` | `batchId` → slots (lab attendance) |
| `facultyOccupancy` | Teacher slots (institution-wide) |
| `instructorOccupancy` | Lab-instructor slots |
| `roomOccupancy` | Room slots (institution-wide) |
| `electiveGroupOccupancy` | Group → slot reservation, and option → faculty/room |
| `facultyDayPattern` | Per (faculty, day) bitmap of teaching periods — enables O(1) cadence checks |
| `roomVacancyBySection` | Reverse map: room → owning section → periods vacated by that section's lab |

**Cadence check (H18)** must be O(1)-ish: maintain a per-(faculty, day) period bitmap; a candidate at `[s, s+d)` is legal only if `bitmap[s-1] === 0` and `bitmap[s+d] === 0` (when those exist), and the whole range is free. On apply/rollback, flip the bits.

**Section availability with batches (H07):**

- Parallel mode: while batch 1 and batch 2 are both in lab, the section is unavailable for a full-section class. If only one batch is in lab, the section may be scheduled only if the remaining students fit in the homeroom/institutional policy allows a partial class (default: **do not schedule**; keep it simple and predictable).
- Sequential mode: the section is unavailable while either batch is in lab *only* for full-section sessions; batch labs of the other batch cannot overlap each other.

### 7.3 Session expansion (H02, H05, H11–H14)

`expandRequirements` becomes a pipeline:

1. **Allotment binding**: for each `TeachingAllotment` row, create `weeklyHours` units with `eligibleFacultyIds = [allotted faculty]` (and `labInstructorIds` for labs). If no allotment exists for a required subject, fall back to the eligibility pool and emit `ALLOTMENT_MISSING` (warning during transition, error once the feature is switched on).
2. **Lab batches**: a lab requirement of `n` sessions per week with `b` batches and mode PARALLEL produces `n` *batch groups*, each containing `b` units scheduled at the same (day, period) with distinct faculty/rooms. Mode SEQUENTIAL produces `n × b` independent batch units (one per batch per week) plus a preference to keep them on the same day (S07).
3. **Electives**: a participating section's elective hours are represented as a reservation for the group slot (one unit per position), not per option. Options are placed once per group slot, not once per section.
4. **Free class**: no unit is created up-front; free-class allocation happens in the post-solver pass (§7.9) using existing free slots.
5. **Priorities**: set `priorityTier` (CDC fixed = pre-placed, LAB = 2, CLASS = 3) and preserve the existing lab-first/scarce-faculty priority within a tier.

### 7.4 Variable ordering (H04)

- Order by `priorityTier` first (LAB before CLASS; CDC is already placed), then MRV within the tier window, then the existing deterministic tie-breaks.
- MRV counting must include the new filters (cadence, first-period ban, batch, room, instructor, allotment) — otherwise it mis-ranks and thrashes.
- Keep the section-major decomposition *within a tier*; institution-wide solves still need a deterministic section order (sort by branch, year, section name).

### 7.5 Candidate generation (H10, H18, H21, H25–H27)

Candidate enumeration order becomes:

```
for day:
  for startPeriod:                       // grid coords, skip break columns
    if cadenceViolated(faculty, day, start, duration): continue
    if firstPeriodBanned && start == firstTeachingSlot(day): continue
    if !sectionOrBatchFree(...): continue
    if !teacherFree || !instructorFree: continue
    if !roomAssignable(entry): continue  // hard for labs, homeroom-bound for theory
    if !loadBandAllows(faculty, duration): continue
```

- **Rooms**: `assignRoom` must return a *hard* failure for labs when no lab room is free (H27), and must use the section's homeroom for theory when `roomBindingMode === 'FIXED_HOMEROOM'` (H25). Keep the existing "graceful degradation" only for `AUTO` sections.
- **Faculty load bands**: treat `maxPeriodsPerWeek` as a hard ceiling during search and enforce the floor only as a post-solve/feasibility check (a floor inside search creates dead ends and is better handled by balancing heuristics plus a final underload diagnostic). Document this decision explicitly.

### 7.6 Cadence + backtracking interaction

Cadence shrinks the candidate set substantially, so:

- Detect obvious impossibility in preflight (`FACULTY_CADENCE_INFEASIBLE`: required periods > maximum periods achievable with ≥1 gap per day).
- Do **not** apply cadence between a lab block and the next class if the lab finishes at the last period (no next class exists).
- A break column between two classes satisfies the gap (documented assumption; configurable flag `breakSatisfiesGap`).
- The post-pass must reject any move that introduces a cadence violation (re-check both source and target neighborhoods).

### 7.7 First-period bans (H21)

Derived flags:

```
blockFirstPeriod = faculty.isHod || faculty.isPrincipal || faculty is advisor of any section
```

- Ban is on the **first teaching period of each day**, not on grid slot 0 when slot 0 is a break column — use the layout's first teaching column.
- A 3-period lab for a banned faculty can start at P2 if the day is long enough; otherwise the candidate simply does not exist and MRV reports it.
- Add a preflight diagnostic when a banned faculty has more required hours than the remaining (`periodsPerDay - 1`) × days allows.

### 7.8 Load bands (H19, S03)

- Hard ceiling per faculty (`maxPeriodsPerWeek`, default from rank or global 24).
- Hard floor (`minPeriodsPerWeek`, default 8) enforced as: preflight check on *allotted* hours (deterministic) + final validation on the produced timetable. If allotment itself violates the floor, report `FACULTY_UNDERLOAD` before search — the solver cannot invent hours.
- Soft term S03 penalises distance from the band midpoint, replacing the current pure "least-loaded" heuristic so professors are not starved or overloaded.

### 7.9 Final-year vacant-room free-class allocation (H23, H24)

A deterministic post-solver allocator, run **after** the hard solve and **before** final validation (so the validator judges the complete artifact):

1. Compute, for each day/period, the set of rooms whose owning section is fully in a lab (all its batches) or otherwise out of its homeroom.
2. For each final-year section, in deterministic order, list its unoccupied periods (already validated as free).
3. For each free period, find a candidate room (prefer the section's own homeroom if free; else a vacated room; else any free theory room), and a candidate class:
   - **Mode A (relocated required class)**: move one of the section's existing sessions that currently sits in a "bad" slot (e.g. the last period of the day, or a period that leaves a gap) into the vacated room.
   - **Mode B (free/remedial block)**: create a `FREE_CLASS` entry with a configured label, no faculty load, no subject requirement count change.
   The chosen mode is a configuration toggle (see §18 Q4); default is **Mode B with label "FREE / SELF-STUDY"** unless a subject is supplied.
4. Re-run full validation. Any violation aborts the allocation and leaves the schedule unchanged (allocation is optional and must never invalidate a good timetable).
5. Report `vacantRoomUtilisation` in generation metadata.

**Important:** Mode A changes hours per day but not weekly counts; Mode B must not be counted by `validateRequirements` (add a `kind === 'FREE_CLASS'` exclusion, otherwise every allocation becomes an `EXCESS_REQUIRED_SESSION`).

### 7.10 Institution-wide solve (H15–H17, H28)

**Preferred design:** one solve for the whole institution.

- All active sections across all branches become session units.
- Occupancy is institution-wide (faculty, rooms, instructors).
- Ordering: tier → branch → year → section, with MRV windows.
- Output is partitioned into one `Timetable` per branch (`departmentId`) plus one `TimetableRun` record; all entries carry `runId`.
- The existing per-branch pages keep working because each branch timetable is still a normal timetable.
- Generation UI: "Generate institution" (all branches) and "Generate branch" (single branch, warns that cross-branch clashes cannot be detected — disabled by default when any faculty has multiple affiliations).

**Fallback if institution-wide search is too slow/too hard to stabilise:** sequential per-branch solves with **carried occupancy**:

1. Solve branch 1; persist its faculty/room occupancy.
2. Solve branch 2 with branch 1's occupancy pre-applied and fixed (branch 1 entries treated as `isFixed` for occupancy purposes).
3. Deterministic branch order, optional multi-order attempts with the best score retained.
4. Any branch failing ⇒ full run fails with diagnostics naming the blocking branch.

Both designs keep the same data model and validator; only the orchestrator differs. Implement the fallback first (lower risk, reuses `solveSchedule`), then attempt the unified solve behind a flag. Document which is active in `GenerationMetadata.scope`.

### 7.11 Budgets, determinism, diagnostics

- Budgets must scale with the number of branches (e.g. 60 s per branch, capped at 5 min institution-wide).
- Keep seeded determinism: same config + same seed ⇒ identical timetable, including fixed-session ordering and free-class allocation.
- New diagnostics (§9.4) must name the *entity* and the *reason*, and include an actionable suggestion, matching the existing `GenerationDiagnostic` shape.
- Cancellation must roll back the run as a whole; no partial institution timetables are published.

---

## 8. Allotment workbook contract

The workbook is the **fixed input**. One file per term (multi-branch allowed via a `Branch` column). Template version is asserted on import.

### 8.1 Sheets

| Sheet | Required | Purpose |
| --- | --- | --- |
| `README` | yes | Template version, term, instructions, column glossary |
| `Config` | yes | Working days, periods/day, first teaching period index, cadence on/off, break-satisfies-gap, lab max duration |
| `Branches` | yes | Branch code, name, years offered |
| `Sections` | yes | Branch, year, semester, section name, strength, homeroom number, advisor faculty code, lab batch names + sizes, final-year flag |
| `Faculty` | yes | Code, name, home branch(es), rank, staff kind, HOD/principal flags, min/max weekly load, unavailable slots |
| `Subjects` | yes | Branch, code, title, course code, type (THEORY/LAB/ELECTIVE), weekly hours, duration (1/2/3), batch mode, batches per section |
| `Rooms` | yes | Room/lab number, name, type, capacity, owning branch |
| `Allotment` | yes | Branch, year, section, subject code, faculty code, weekly hours, primary flag, locked flag |
| `FixedClasses` | no | CDC: branch, year, section, subject, faculty, room, day, period, duration, note |
| `Electives` | no | Group, year, semester, positions (1;3;5), option subject, faculty, room, capacity, eligible sections |
| `Breaks` | yes | Name, day (or ALL), after teaching period N, duration |

### 8.2 Column specification (the critical sheets)

**Sections**

| Column | Type | Req | Validation |
| --- | --- | --- | --- |
| `Branch` | text | ✓ | must exist in `Branches` |
| `Year` | int 1–8 | ✓ | |
| `Semester` | int 1–12 | ✓ | |
| `Section` | text | ✓ | unique within (branch, year) |
| `Strength` | int ≥ 0 | ✓ | > 0 for lab capacity checks |
| `Homeroom` | text | ✓ | must match a `Rooms.Room No` of type THEORY or GENERAL |
| `Advisor Code` | text | no | must match `Faculty.Code`; drives first-period ban |
| `Lab Batches` | text `A1:30;A2:30` | conditional | sum = strength; names unique |
| `Final Year` | `Y/N` | no | default `Y` when Year = 4 |

**Faculty**

| Column | Type | Req | Validation |
| --- | --- | --- | --- |
| `Code` | text | ✓ | unique, uppercased |
| `Name` | text | ✓ | |
| `Home Branch` | text | ✓ | exist in `Branches`; multiple allowed `CSE;ECE` |
| `Rank` | enum | ✓ | `PROFESSOR \| ASSOCIATE_PROFESSOR \| ASSISTANT_PROFESSOR` |
| `Staff Kind` | enum | no | `TEACHING \| LAB_INSTRUCTOR \| BOTH` (default TEACHING) |
| `Min Load` / `Max Load` | int | no | blank ⇒ rank defaults; must satisfy 8 ≤ min ≤ max ≤ 24 |
| `Is HOD` / `Is Principal` | `Y/N` | no | ⇒ first-period ban |
| `Unavailable` | text `MON:P1-P2; TUE:P5` | no | teaching-period coordinates |

**Allotment**

| Column | Type | Req | Validation |
| --- | --- | --- | --- |
| `Branch`,`Year`,`Section` | text/int | ✓ | must resolve to a section |
| `Subject Code` | text | ✓ | must be applicable to the section |
| `Faculty Code` | text | ✓ | ranked teaching faculty, not a lab instructor alone |
| `Weekly Hours` | int ≥ 1 | ✓ | sum per (section, subject) = `Subjects.Weekly Hours`; lab hours are blocks (2h lab = 2 periods × sessions) |
| `Primary` | `Y/N` | no | default Y |
| `Locked` | `Y/N` | no | default Y (hard-fixed per §18 decision) |

**FixedClasses (CDC)**

| Column | Type | Req | Validation |
| --- | --- | --- | --- |
| Section + Subject + Faculty + Room | refs | ✓ | all must exist; faculty must be allotted to that subject |
| `Day` | name | ✓ | working day |
| `Period` | int | ✓ | teaching period; duration must fit before a break |
| `Duration` | int | ✓ | 1–3 |
| `Note` | text | no | exported in headers |

**Electives**

| Column | Type | Req | Validation |
| --- | --- | --- | --- |
| `Group` | text | ✓ | unique |
| `Year`,`Semester` | int | ✓ | |
| `Positions` | `1;3;5` | ✓ | 1–3 distinct teaching positions |
| `Option Subject`,`Faculty`,`Room`,`Capacity` | refs | ✓ | room type compatible, faculty eligible, capacity ≥ expected students |
| `Eligible Sections` | text | ✓ | sections must exist and be in the same year |

### 8.3 Import pipeline

```
file → sheet presence & version check → typed row parsing
     → reference resolution (by code, not by name)
     → cross-sheet invariant validation (§8.4)
     → conflict preview (create / update / conflict / skip)   ← user confirms
     → atomic commit (single workspace mutation + one DB transaction)
     → fingerprint recompute + timetables marked STALE
```

- **Never** partially apply an invalid workbook.
- All-or-nothing per sheet-set, with a downloadable error workbook that preserves the original rows and appends an `Errors` column.
- Import must be idempotent by natural key: `(branch, year, section)`, `faculty.code`, `subject.code`, `room.code`, `(section, subject)` allotment.

### 8.4 Validation matrix (import)

| Check | Severity | Message |
| --- | --- | --- |
| Unknown branch/section/subject/faculty/room code | Error | row + column + code |
| Duplicate natural key | Error | both row numbers |
| Allotment hours ≠ subject weekly hours | Error | expected vs found |
| Faculty not eligible/qualified for subject branch-year | Error | |
| Advisor code unknown | Warning | advisor left unmapped |
| Homeroom not a room / wrong type / too small | Error (too small: Warning) | |
| Lab batch sizes ≠ strength | Error | |
| Lab duration not 2–3 / more hours than day allows | Error | |
| CDC slot outside working day / overlaps a break / overlaps another CDC | Error | |
| Elective option collision (same room/faculty at same position) | Error | |
| Load band impossible for allotted hours | Error | rank band vs hours |
| Total section demand > weekly capacity | Error (preflight duplicates) | |
| Missing elective positions for a group | Warning | |

### 8.5 Export round-trip

The existing Excel export must be extended so that "Export configuration" produces the **same workbook shape** (all sheets, same headers) — enabling edit-and-reimport. Add a `Template Version` cell and a hidden `IDs` column in exported sheets so updates match by ID when available.

---

## 9. Validation and feasibility additions

### 9.1 New conflict types (`CONFLICT_TYPES`)

Add (with message keys, parity in `src/app` i18n if present):

```
ALLOTMENT_MISMATCH, FIXED_ENTRY_MOVED, LOCKED_ENTRY_EDIT,
BATCH_TIME_CONFLICT, LAB_STAFF_MISSING, LAB_INSTRUCTOR_CONFLICT,
INVALID_LAB_DURATION, HOMEROOM_MISMATCH, LAB_ROOM_UNAVAILABLE,
ELECTIVE_OPTION_CONFLICT, ELECTIVE_SLOT_OVERLAP, ELECTIVE_CAPACITY_EXCEEDED,
FACULTY_CADENCE_VIOLATION, FIRST_PERIOD_RESERVED,
FACULTY_UNDERLOAD, FACULTY_OVERLOAD, FACULTY_RANK_MISSING,
ADVISOR_UNMAPPED, CDC_CONFLICT
```

Severity policy: all of the above are `ERROR` except `FACULTY_UNDERLOAD` (WARNING during transition, ERROR when load bands are enabled) and `HOMEROOM_MISMATCH` (WARNING when `roomBindingMode === 'AUTO'`).

### 9.2 Validator changes

`src/domain/validation/rules.ts`:

| Layer | Change |
| --- | --- |
| Structure/references | Validate batch refs, allotment refs, elective refs, fixed-session refs; ensure `kind`/`priorityTier` consistency; free-class entries skip requirement counts. |
| Collisions | Split section vs batch collisions; add instructor collisions; honour `enforceSectionCollision` / `enforceFacultyCollision` instead of ignoring them (H29). |
| Laboratories | Accept 2 or 3 periods; require staff pair; require lab-type room; batch capacity. |
| Requirements | Count only `kind !== 'FREE_CLASS'`; validate allotment hours per (section, subject, faculty) exactly; validate elective hours once per section. |
| Faculty limits | Add rank band (min/max), cadence, first-period ban, HOD/principal/advisor flags; instructor loads. |
| Rooms | Institution-wide room occupancy; homeroom binding; batch capacity. |
| Breaks | Unchanged, but labs of 3 periods must be checked properly. |
| Fixed/elective | New layer: fixed sessions unmoved, elective group slot consistency, no section session during its elective slot. |
| Fatigue/gaps | Keep as warnings; rename section gap rule to avoid confusion with the new **faculty** cadence hard rule. |

### 9.3 Feasibility/preflight changes

- Use `subject.durationPeriods` everywhere (fix C23).
- `computeLabCapacity`: support 2- and 3-period blocks. Simplest correct approach: compute capacity for the *required* duration(s) per subject (sum over subjects of `floor(run / duration)` independently), not a single global number.
- New checks: total institution demand vs institution capacity per day/period; room count per concurrent section/lab batch; lab-instructor pool size; elective option capacity per section strength; per-faculty band feasibility (allotted hours vs min/max); cadence maximum (`days × ceil(periodsPerDay / 2)`); first-period-ban capacity (`days × (periodsPerDay - 1)`) minus breaks; CDC overlap; advisor mapping count.
- New diagnostics: `FACULTY_CADENCE_INFEASIBLE`, `FIRST_PERIOD_BAN_INFEASIBLE`, `LAB_INSTRUCTOR_SHORTAGE`, `ELECTIVE_CAPACITY_DEFICIT`, `CDC_CONFLICT`, `CROSS_BRANCH_FACULTY_CONFLICT_RISK` (when generating a single branch while sharing faculty).

### 9.4 Diagnostics catalogue (new codes)

| Code | Meaning | Suggested fix (must be shown) |
| --- | --- | --- |
| `ALLOTMENT_MISSING` | Required subject has no allotment row | Import an allotment for this section/subject |
| `ALLOTMENT_TOTAL_MISMATCH` | Sum of allotted hours ≠ required sessions | Correct the workbook |
| `FACULTY_CADENCE_INFEASIBLE` | The faculty needs more periods than gap-respecting days allow | Reduce load or allow cadence exception |
| `FIRST_PERIOD_BAN_INFEASIBLE` | Banned faculty cannot fit remaining hours | Reduce load, add a day, or exempt the faculty |
| `LAB_BATCH_ROOM_SHORTAGE` | Not enough lab rooms for parallel batches | Add a lab room or use sequential mode |
| `LAB_INSTRUCTOR_SHORTAGE` | No free instructor for a batch block | Assign more instructors |
| `ELECTIVE_SLOT_UNFILLED` | A configured elective position could not be used | Adjust positions or option staff |
| `VACANT_ROOM_UNUSED` | Vacated homerooms remained unused | Enable final-year free-class allocation |
| `CROSS_BRANCH_FACULTY_CONFLICT_RISK` | Single-branch generation with shared faculty | Generate institution-wide |

---

## 10. Outputs and reports

### 10.1 Views (grid)

| View | Required additions |
| --- | --- |
| Section/class timetable | Batch labels inside lab cells (`A1 · LAB-CN`), lab instructor, CDC badge, FREE_CLASS styling, elective slot blocks showing the option the section sends students to |
| Faculty timetable | Cadence indicator (free period required), rank band header (assigned / min–max), lab-instructor rows |
| Room timetable | Lab vs theory type, batch occupancy, vacant periods highlighted |
| Master timetable | Institution-wide: one row group per branch/year/section; filter by tier; fixed entries marked |
| Elective matrix | New: options × slots, capacity vs demand, participating sections |
| Workload report | New standalone: faculty, rank, allotted hours, scheduled hours, band compliance, lab sessions, instructor duties |

### 10.2 Exports

- **Per-section PDF** (existing official format) + batch/instructor columns + `CDC` marking.
- **Per-faculty PDF** with band compliance and cadence gaps shown.
- **Per-room PDF**.
- **Master PDF** (institution-wide).
- **Excel bundle**: one workbook per run with sheets `Sections`, `Faculty`, `Rooms`, `Workload`, `LabBatches`, `ElectiveMatrix`, `Unplaced` (diagnostics).
- **Round-trip config export** (§8.5).
- All exports must record `runId`, seed, and configuration fingerprint in the footer/metadata.

---

## 11. Roles and RBAC

### 11.1 Role model

`InstitutionalRole` becomes:

```ts
'STUDENT' | 'FACULTY' | 'HOD' | 'PRINCIPAL' | 'ADMIN'   // ADMIN = Coordinator
```

Add `institutionMembers.sectionId` (nullable) for student scoping. Principal is institution-scoped (no department). HOD keeps department scoping .

### 11.2 Capability matrix

| Capability | Student | Faculty | HOD | Principal | Admin/Coordinator |
| --- | --- | --- | --- | --- | --- |
| View own section timetable | ✓ (read) | — | — | — | ✓ |
| View own teaching timetable | — | ✓ | ✓ | ✓ | ✓ |
| View all timetables | — | — | own branch | whole institution | whole institution |
| Edit configuration (subjects/faculty/rooms) | — | — | own branch | — | ✓ |
| Import allotment workbook | — | — | own branch (propose) | — | ✓ |
| Define/execute CDC fixed classes | — | — | propose | approve | ✓ |
| Run generation | — | — | own branch | — | ✓ |
| Manual edits | — | request substitution only | own branch | — | ✓ |
| Publish / unpublish | — | — | request | approve | ✓ |
| View workload reports | — | own | branch | institution | institution |
| Manage members/invites | — | — | invite faculty (branch) | — | ✓ |
| Elective choice | optional (Phase 6) | — | — | — | ✓ |

### 11.3 Implementation points

- `src/server/auth.ts`: extend `requireRole` / scoping helpers for `PRINCIPAL` (institution-wide read) and `STUDENT` (section-scoped read; no workspace mutation endpoints).
- `/api/members/me/role`, invite flow, `RoleSwitcherCard`, `TeamAccessSection`: new roles and section assignment.
- Student portal: either `publicSlug` (existing) or authenticated `/api/portal/me` returning the student's section timetable + elective schedule. Guard that students cannot read unpublished timetables.
- Principal: read-only across branches, plus publish approval if the approval workflow is adopted (see §18 Q6).

---

## 12. UI work by page

| Page | Work |
| --- | --- |
| `DepartmentsPage` / `DepartmentHomePage` | Show branch-level "run" status; institution generate entry point; cross-branch faculty badge |
| `DepartmentConfigPage` | Cadence toggle, first-period policy, break-satisfies-gap, lab max duration, load-band policy |
| `SubjectsPage` | Subject type includes ELECTIVE; lab duration 2/3; batch mode; lab batches per section; lab instructor pool; preferred rooms; remove the silent duration reset |
| `FacultyPage` | Rank, staff kind, HOD/principal flags, branch affiliations (multi-select), min/max band with rank defaults, availability mode; advisor badge |
| `RoomsPage` | Room numbers as canonical; section homeroom binding; lab capacity vs batch size |
| Sections UI (setup wizard/config) | Homeroom picker, advisor faculty picker (not free text), lab batch editor (`A1:30; A2:30`), final-year toggle |
| `GeneratePage` | Scope selector (institution / branch), fixed-input summary (CDC count, allotment completeness, elective groups), new preflight diagnostics grouped by severity, run results with unplaced report |
| **New: AllotmentImportPage / modal** | Upload, preview diff, error workbook download, atomic commit, template download |
| **New: FixedClassesPage** | CDC list, calendar-style placement picker, conflict feedback, lock badges |
| **New: ElectivesPage** | Groups, options, positions, capacity vs demand |
| `TimetablePage` | Batch/instructor rendering, lock icons (non-draggable CDC), FREE_CLASS cells, elective slot banner, tier filters |
| `FacultyTimetablePage` | Rank band header, cadence gaps highlighted, instructor duties |
| `RoomTimetablePage` | Batch occupancy, vacancy highlighting |
| `MasterTimetablePage` | Institution-wide grouping, tier filter |
| `ScheduleInsightsModal` | Underload/overload, cadence violations, batch utilisation, elective balance, vacant room usage |
| `Settings` / `TeamAccessSection` | New roles, student section assignment, principal institution scope |

---

## 13. API work

| Route | Change |
| --- | --- |
| `POST /api/workspace` (existing sync) | Accept new entities; bump document schema version; server-side Zod validation of the whole payload (do not trust client) |
| `POST /api/timetables/generate` (new) | Scope (`INSTITUTION`/`BRANCH`), seed, budgets; returns `runId` + diagnostics; long-running job status endpoint |
| `POST /api/allotments/import` (new) | Multipart workbook upload → validation report → commit token; commit endpoint applies atomically |
| `GET/PUT /api/fixed-sessions` (new) | CDC CRUD with overlap validation |
| `GET/POST/PUT /api/electives` (new) | Groups/options CRUD |
| `GET /api/workload` (new) | Workload report for a run (role-scoped) |
| `GET /api/portal/me` (new) | Student's section timetable + electives |
| `GET /api/portal/[slug]` | Include batch/elective rendering data; never leak unpublished drafts |
| `GET /api/health` | Add generation-queue health |
| `/api/members/*` | New roles + section assignment; enforce principal/admin boundaries |

All mutating routes must re-run domain validation server-side (`validateConfiguration` + allocation invariants) and respect rate limits in `src/server/rate-limit.ts`.

---

## 14. Migration and backward compatibility

1. **Additive-first:** all new fields optional/nullable; no data loss on downgrade of the *reader* (unknown fields are preserved by local storage; Zod validation must not strip them — see C25).
2. **Schema version 6** for the persisted workspace; migration steps in §5.4; store a `migrationReport` (unmatched advisors, unmatched room numbers) shown once in the UI.
3. **Existing timetables** remain readable; they are marked `STALE` only after a scheduling-relevant edit (fingerprint change).
4. **Feature flags** (persisted in generation settings, default off for legacy workspaces):
   - `enforceAllotment`, `enforceCadence`, `enforceRankBands`, `enforceFirstPeriodBans`, `enableLabBatches`, `enableElectives`, `enableCdcFixed`, `allocateFinalYearFreeClasses`, `institutionWideSolve`.
   Enabling a flag triggers preflight re-check and may mark timetables stale.
5. **DB migrations** are additive; `timetable_runs` and new tables use `ON DELETE CASCADE` from terms/departments consistently with existing tables.
6. **API compatibility:** workspace payload accepts both v5 and v6 shapes during the transition window; responses always emit v6.

---

## 15. Phased implementation plan

Each phase is independently shippable and leaves the app working. Acceptance criteria are testable.

### Phase 0 — Correctness fixes (0.5–1 day)
- Fix C23 (lab duration in feasibility), C24 (validator lab duration), C25 (Zod drift + honour hard-constraint flags).
- Add regression tests for 2- and 3-period labs and for rooms/breaks surviving Zod validation.
- **Accept:** 3-period lab timetable validates cleanly; rooms/breaks survive configuration round-trip; flags toggle behaviour.

### Phase 1 — Data foundation (2–3 days)
- Add rank/staff kind/flags, section `roomId` + advisor ID, lab batches, allotment entity, fixed sessions, elective groups (types, Zod, DB, storage migration, fingerprint).
- Migration + admin UI for the new fields (faculty page, sections editor).
- **Accept:** migration v5→v6 resolves homerooms/advisors or reports them; new fields persist locally and in Postgres; fingerprint changes when any new input changes.

### Phase 2 — Fixed inputs and allotment import (2–3 days)
- Excel template (all sheets), typed parser, invariant validation, preview/commit, error workbook, config round-trip export.
- Solver pre-loads CDC fixed sessions; allotment binds faculty and hours; edit guard for locked/fixed entries; validator rules H02/H03/H30.
- **Accept:** importing the sample workbook produces a valid configuration; CDC entries are immovable in the editor and appear in outputs; tampering raises `FIXED_ENTRY_MOVED`/`ALLOTMENT_MISMATCH`; invalid workbook is rejected atomically with row-level errors.

### Phase 3 — Labs, cadence, rank, first-period (3–4 days)
- Batch expansion (parallel/sequential), batch occupancy, teacher + instructor staffing, 2/3-period labs, batch-aware rooms and homeroom binding.
- Cadence, rank bands, first-period bans in solver + validator + post-pass + preflight.
- **Accept:** section with 2 batches in parallel mode schedules both labs in one block with different faculty/rooms and no section conflict; sequential mode schedules separately; cadence violations = 0 in generated output; professors land at 8, associates ≈16, assistants 20–24 (or diagnostics explain deviations); advisor/HOD/principal never in first period.

### Phase 4 — Institution-wide generation (3–5 days)
- Run orchestrator (carried-occupancy fallback first), `TimetableRun`, per-branch partitioning, cross-branch clash checks, scope UI.
- **Accept:** two branches sharing one faculty never double-book; institution run produces per-branch timetables with a shared `runId`; determinism verified by seed; single-branch generation warns about shared faculty.

### Phase 5 — Electives and final-year allocation (2–3 days)
- Elective groups/options, slot reservation, parallel placement, capacity checks, elective matrix/export.
- Vacant-room detection + final-year free-class allocator (Mode B default), utilisation metrics, validation exclusion for FREE_CLASS.
- **Accept:** elective options in one group meet at identical slots with distinct rooms/faculty; every participating section is blocked at those slots; final-year free classes appear in vacated rooms without invalidating any hard rule; disabling allocation restores the base schedule.

### Phase 6 — Roles, reports, polish (2 days)
- STUDENT and PRINCIPAL roles + scoping, student portal, workload report + exports, master/room/faculty export bundle, insights updates.
- **Accept:** role matrix enforced by API tests; student sees only their section; principal sees all branches read-only; workload report matches entries and bands.

### Cross-cutting definition of done
Typecheck, lint, unit + integration tests green; migration tested from a real v5 workspace fixture; every new conflict type has at least one positive and one negative test; README/`csps.md` updated; no silent `any` in the import path.

---

## 16. Test plan

| Level | Tests |
| --- | --- |
| Domain unit | Each `H*` rule: one legal and one illegal fixture. Lab batch parallel/sequential expansion. Cadence bitmap logic incl. break columns. Rank band defaults and overrides. First-period ban with break at slot 0. Elective group slot consistency. Homeroom binding. |
| Property/fuzz | Extend `tests/domain/scheduler/fuzz.test.ts`: generated timetables must satisfy all enabled hard rules; validator must never disagree with solver invariants; determinism by seed; no crash on malformed allotment/elective data. |
| Feasibility | 3-period lab capacity; cadence infeasibility; first-period infeasibility; instructor shortage; elective capacity; CDC overlap. |
| Import | Golden workbook → exact entity graph; each error row → exact error message; idempotent re-import; atomic rollback on failure; round-trip export → re-import equality. |
| Validator | Each new conflict type; FREE_CLASS excluded from requirement counts; institution-wide room/faculty occupancy. |
| Application | Run orchestrator partitioning, per-branch staleness, workload calculation, free-class allocator idempotence. |
| Component | Batch/lock/elective/FREE_CLASS rendering; import modal preview/error states; role-gated nav. |
| Integration | Full flow: import workbook → preflight → generate institution → edit attempt on CDC (blocked) → export bundle → re-import. |
| RBAC/security | Student cannot hit mutation endpoints or read unpublished timetables; HOD limited to own branch; principal cannot mutate config; admin/coordinator full; import endpoint validates payload server-side. |

Fixtures to add under `tests/fixtures`: a multi-branch institution with shared faculty, batched labs (parallel + sequential), CDC classes, electives at positions 1/3/5, one final-year section, and a workbook that mirrors it exactly.

---

## 17. Performance and risk register

| Risk | Impact | Likelihood | Mitigation |
| --- | --- | --- | --- |
| Institution-wide search explodes (branches × sections × faculty) | Generation timeout | High | Carried-occupancy fallback; tiered ordering; MRV cap tuning; incremental per-branch retries; budget scaling + clear diagnostics |
| Cadence + first-period bans make instances infeasible silently | "No feasible schedule" with no cause | Medium | Dedicated preflight feasibility math per faculty; report exact faculty and deficit |
| Batch/section occupancy bugs create false conflicts or (worse) real double-booking | Invalid timetable marked VALID | Medium | Independent validator must not share batch logic with solver; fuzz tests over batch modes |
| Elective groups interact with section requirements (double counting hours) | Hours drift, `EXCESS_REQUIRED_SESSION` storms | Medium | Elective hours counted once per section; explicit tests |
| Excel import silently mismatching by name instead of code | Wrong faculty/hours assigned | Medium | Code-keyed resolution only; atomic commit; preview diff |
| Free-class allocator invalidates a previously valid schedule | Regression on publish | Low | Allocate then full-validate; abort on any error; feature flag |
| Migration loses advisor/homeroom mapping | First-period and vacancy rules silently off | Medium | Migration report + one-time UI nudges + preflight warnings |
| 3-period labs exhaust lab capacity that 2-period math promised | Feasibility false positive | Medium | Fix capacity math first (Phase 0) before enabling duration |
| Freebuff/UI scope creep | Slower delivery | Medium | Phase gates; each phase shippable; no optional polish before Phase 6 |

**Performance targets** (measure, don't assume): institution with 3 branches × 4 years × 3 sections, 40 faculty, 8 labs, CDC + electives ⇒ preflight < 300 ms, solve ≤ 60 s on a mid-range laptop, post-pass ≤ 2 s, export < 3 s. Reuse the existing metrics (`GenerationMetrics`) and add `branchCount`, `fixedSessionsApplied`, `electiveSlotsPlaced`, `vacantRoomsUsed`.

---

## 18. Remaining decisions / open questions

These are the points where a wrong guess would create rework. Answers should be recorded here before Phase 2.

### Decisions taken (defaults implemented, Dec 2026)

Implementation proceeded on the documented assumptions below, each verified against the code. Product-owner review/sign-off on each row is still required; changing any decision is a policy/config change, not a redesign.

| Q | Decision implemented | Where |
| --- | --- | --- |
| Q1 CDC scope | CDC periods count **inside** the subject's weekly requirement; expansion subtracts fixed sessions per (section, subject) and schedules only the remainder | `src/domain/scheduler/session-expansion/index.ts` (`fixedPerPair`), `validateRequirements` |
| Q2 Parallel batches | **No** full-section class during a parallel lab block; remaining students are not scheduled in the homeroom during the block | session expansion (`kind: 'LAB_BATCH'`, `perBatchEntries`), solver batch fan-out |
| Q3 Lab load | Lab periods count as contact hours: **1 period = 1 load unit** for teacher and lab instructor alike | rank-band validation, workload export (sums `durationPeriods`) |
| Q4 Free-class content | **Mode B** (new non-credit FREE/self-study block) by default; only `active && isFinalYear` sections; Mode A relocation not implemented | `src/domain/scheduler/free-class.ts` (`allocateFreeClasses`) |
| Q5 Electives | Per-group `slotPositions` (default positions 1/3/5), same every working day; counted **once per section**; faculty load counts | `placeElectives` in solver, `validateFixedInputs` |
| Q6 Principal authority | Institution-wide read (department access granted); **read-only + publish approval optional** — no publish-approval workflow implemented | `src/server/auth.ts` (`assertDepartmentAccess`) |
| Q7 Student accounts | **One account per section** (`institution_members.section_id`, migration `0005`); per-student records/elective choice deferred | `src/server/auth.ts` (`assertSectionAccess`), `drizzle/0005_member_section_scope.sql` |
| Q8 Cadence exceptions | Applies to **all** staff when enabled; a lab block is one continuous stretch, gap required after it; gaps measured between entries, not inside a lab block | `validateCadence` in `src/domain/validation/rules.ts`, solver candidate filter |
| Q9 Break as gap | **Yes** — a break column counts as the free period | `isCadenceSatisfied` (`breakSatisfiesGap`) in occupancy |
| Q10 Homeroom exceptions | No per-subject room override: theory must use the homeroom (`HOMEROOM_MISMATCH` ERROR) when it exists and fits; labs/preferred rooms handled separately. Per-subject exceptions remain future work | `validateFixedInputs` (H25), solver `assignRoom` |
| Q11 Load-band severity | **Both bounds hard**: underload and overload are ERROR conflicts (publication-blocking); maximum is not soft-only | `validateRankBands` (`RANK_BAND_UNDERLOAD` / `RANK_BAND_OVERLOAD`, severity ERROR) |
| Q12 Single-branch generation | Still allowed (department scope is the default); institution scope available with carried occupancy. No forced institution-wide runs | `src/features/generation/GeneratePage.tsx` (`scope` toggle), `generateInstitutionTimetables` |

**Cadence default note (Q8/Q9):** `enforceCadence` defaults to **`false`** in `DEFAULT_HARD_CONSTRAINTS` (§15 flags default off for legacy workspaces). The rule is fully wired either way; cadence-on made the fully-packed enterprise preset time out (>60 s) while cadence-off completes valid in ~1.5 s. Enable per workspace when slack allows.

---

## 18a. Ops checklist

Executed locally against the production build (Dec 2026): `npm run build` exit 0; full-repo lint clean; `GET /api/health` → `{"status":"ok","db":"healthy"}` (Neon reachable from this environment); unauthenticated `/api/auth/me`, `/api/workspace`, `/api/members`, `/api/terms` → 401 (expected); headless Chromium rendered `/`, `/auth/sign-in`, `/departments`, `/profile` (Orqestra title present).

Also executed (Dec 2026, against an ephemeral local Postgres 18 cluster in this session): all six drizzle migrations (0000–0005, incl. the section-scope migration) applied cleanly both by `psql` and via `drizzle-kit migrate` on a fresh DB (19 tables, 5 `section_id` columns); `pg_dump`/`pg_restore` drill restored all 19 tables + 5 `section_id` columns into a second database; the production server booted against that freshly migrated local DB and `GET /api/health` returned `{"status":"ok","db":"healthy","latencyMs":13}` with unauthenticated API routes still 401. This required making the DB driver host-selectable (`src/db/index.ts`: Neon hosts → neon-http, others → `pg`/node-postgres), with unit tests in `tests/db/database-driver.test.ts`.

Also executed (Dec 2026): demo-workbook upload path end-to-end — `public/templates/orqestra-allotment-demo.xlsx` is now fully filled (18 CDC `FixedClasses` rows, 1 elective basket of 3 options at positions 5;6;7, carved theory hours matching allotments) and pinned by automated tests in `tests/application/workbook-import.test.ts`: parse + validate clean, first-time import into an empty workspace derives schedulable wiring (department ids, section requirements, subject eligibility, resolved homeroom/option rooms, elective sections as full `SEC_<branch>|<year>|<name>` keys), and generation from the imported demo completes valid (270 entries: 18 CDC + 54 ELECTIVE + 144 CLASS + 54 LAB_BATCH, `validation.isValid === true`). Two latent bugs surfaced and were fixed in the process: elective eligible-section slugs never resolved (planner emitted bare `SEC_<name>`), and the soft post-pass could relocate classes into elective basket slots (now gated in `fits()`).

Still **not executed** — requires user credentials on the hosted Neon Auth service:

- [ ] Smoke test: sign in as each of the five roles; generate department + institution timetables in the browser; import the filled demo workbook (`orqestra-allotment-demo.xlsx`) into an empty workspace **in the browser** (the import → generate path itself is covered by automated tests — see above; only the signed-in UI click-path remains untested)
- [ ] Browser run of institution-wide generation end-to-end in a signed-in session (engine + component tests cover the logic; the signed-in browser click-path itself is untested)
- [ ] Backup + restore drill against the **live Neon** database (the drill above used an empty local schema; production data + `0005` on a live copy still needs a controlled environment)
- [ ] Remote CI run (typecheck/lint/test/build) — local equivalents of all four passed (254 tests / 46 files); nothing has been pushed, so no remote CI result exists yet

**Q1 — CDC scope.** Are CDC class hours counted in the section's weekly subject requirement, or are they additional periods on top of the allotment? (Affects `validateRequirements` and capacity math.)
*Assumption used in this doc: CDC periods are part of the subject's weekly hours; they simply occupy a pre-fixed slot.*

**Q2 — Parallel lab batches and the section's remaining students.** In parallel mode, when batch A1 is in lab and A2 is in a different lab (or free), may a theory class be scheduled for the section in that slot (only A2 attending)? 
*Assumption: no full-section class during a parallel lab block; the section's homeroom is vacant and eligible for final-year allocation.*

**Q3 — Do lab periods count as contact hours for rank bands?** E.g. a 3-period lab = 3 periods toward a professor's 8.
*Assumption: yes, 1 period = 1 load unit for both teacher and lab instructor.*

**Q4 — Final-year free-class content.** Is the "free class" (a) an existing required class relocated into the vacated room, (b) a new non-credit FREE/self-study block, or (c) a configured activity (placement training, project guidance) that must be staffed?
*Assumption: (b) by default, with (c) configurable; (a) offered as an optimisation mode.*

**Q5 — Elective positions.** Are 1/3/5 fixed period positions every day, or only on some days, and do they apply per year/semester or institution-wide? Do elective hours count toward the section's weekly total and faculty load?
*Assumption: per year/semester group, same teaching positions every working day, counted once per section, and counted toward faculty load.*

**Q6 — Principal authority.** Read-only institution-wide, or also approval of publishes/CDC overrides? Is a publish approval workflow required (HOD proposes → principal approves → coordinator publishes)?
*Assumption: read-only + publish approval optional.*

**Q7 — Student accounts.** Do we need per-student records (roll numbers, elective choice) or is one account per section enough for viewing?
*Assumption: per-section accounts in Phase 6; per-student elective choice deferred.*

**Q8 — Cadence exceptions.** Should cadence apply to lab instructors and to faculty teaching a single 2–3 period lab followed by another class the next period?
*Assumption: applies to all staff; a lab block counts as one continuous stretch, and the gap is required after it.*

**Q9 — Break as gap.** Does a lunch/break column between two classes satisfy the 1-period gap?
*Assumption: yes, configurable.*

**Q10 — Homeroom exceptions.** Are there subjects (e.g. seminars, computer-based theory) that use a different room than the section homeroom? If yes, we need a per-subject room-type override rather than a global homeroom rule.

**Q11 — Load-band hard vs soft.** Should the minimum 8 periods/week block publication (hard) or only flag violation (soft)? Maximum is assumed hard.

**Q12 — Single-branch generation.** Is it acceptable to disable single-branch generation entirely while any faculty is shared across branches (forcing institution-wide runs), or should it remain available with a warning?

---

## Appendix A — Requirement traceability

| User's phrase | Rules | Sections |
| --- | --- | --- |
| "manual allotment (sub, faculty allotment, hours allotment) — fixed input excel sheet" | H02, C01 | §4 C01, §8 |
| "faculty can take — all branches, years, sections – no clashes" | H15–H17 | §4 C07, §7.10 |
| "lab batches — 2 faculty/batch (2 or 3 hrs lab)" | H05–H10 | §4 C03–C05, §7.3 |
| "electives (1, 3, 5) periods slots" | H11–H14 | §4 C06, §7.3 |
| "1hr gap for faculty periods — min(8)/MAX(24) per week — professor(8hrs), associate prof(16hrs), assistant prf(20-24hrs)/week" | H18–H20 | §4 C08–C09, §6.3 |
| "final years auto free class allocation" | H23–H24 | §4 C11, §7.9 |
| "room wise/class(section) wise/faculty wise — faculty workload → Outputs/Final Timetables" | H25–H28, S11 | §4 C12/C15/C17, §10 |
| "fixed cdc classes (fixed hours slots) — cdc/lab/class — priority" | H03, H04, C02/C13 | §4 C02/C13, §7.1/§7.4 |
| "No first period for class advisors/hods/principal" | H21–H22 | §4 C10, §7.7 |
| "room numbers/lab numbers" | H25–H27 | §4 C17/C19, §5.4 |
| "Users: student — faculty — coordinator(admin) — heads(depts) — principal(whole)" | C16 | §4 C16, §11 |

---

*End of specification.*
