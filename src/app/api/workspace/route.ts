import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { getTransactionalDatabase } from '@/db';
import {
  academicTerms,
  breaks,
  collegeProfiles,
  departments,
  electiveGroupSections,
  electiveGroups,
  electiveOptions,
  faculty,
  fixedSessions,
  rooms,
  sections,
  subjects,
  teachingAllotments,
  timetables,
  userProfiles,
} from '@/db/schema';
import { resolveInstitutionalContext } from '@/auth/server';
import { parseJsonBody, createErrorResponse } from '@/lib/api-security';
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
import type { AcademicTerm } from '@/storage/term-manager';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    const context = await resolveInstitutionalContext(request);
    const database = getTransactionalDatabase();
    const url = new URL(request.url);

    // 0. Ensure user profile exists
    await database
      .insert(userProfiles)
      .values({
        id: context.user.id,
        email: context.user.email,
        name: context.user.name,
      })
      .onConflictDoNothing();

    // 1. Fetch academic terms for this institution
    let terms = await database
      .select()
      .from(academicTerms)
      .where(eq(academicTerms.userId, context.institutionId));

    // If user has no terms yet, initialize a unique default term for this institution
    const requestedTermId = url.searchParams.get('termId')?.trim();
    let targetTermId = requestedTermId;

    if (terms.length === 0) {
      const now = new Date();
      const defaultTermId = `term_default_${context.institutionId}`;
      await database
        .insert(academicTerms)
        .values({
          id: defaultTermId,
          userId: context.institutionId,
          name: 'Academic Year 2026-27 (Odd Sem)',
          academicYear: '2026-27',
          isDefault: true,
          stats: { departments: 0, sections: 0, faculty: 0, rooms: 0 },
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();

      terms = await database
        .select()
        .from(academicTerms)
        .where(eq(academicTerms.userId, context.institutionId));

      targetTermId = terms[0]?.id || defaultTermId;
    } else if (!targetTermId || targetTermId === 'default') {
      const defaultTerm = terms.find((t) => t.isDefault) || terms[0];
      targetTermId = defaultTerm.id;
    } else {
      const matchingTerm = terms.find((t) => t.id === targetTermId);
      targetTermId = matchingTerm?.id || terms.find((t) => t.isDefault)?.id || terms[0].id;
    }

    // 2. Fetch College Profile
    const [collegeProfile] = await database
      .select()
      .from(collegeProfiles)
      .where(eq(collegeProfiles.userId, context.institutionId));

    const collegeDetails: CollegeDetails = collegeProfile
      ? {
          name: collegeProfile.name,
          code: collegeProfile.code,
          address: collegeProfile.address,
          city: collegeProfile.city,
          state: collegeProfile.state,
          pincode: collegeProfile.pincode,
          website: collegeProfile.website,
          contactEmail: collegeProfile.contactEmail,
          contactPhone: collegeProfile.contactPhone,
          academicYear: collegeProfile.academicYear,
          logoDataUrl: collegeProfile.logoDataUrl,
        }
      : {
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
        };

    // 3. Fetch resources for this term
    const [
      deptRows,
      secRows,
      subRows,
      facRows,
      roomRows,
      breakRows,
      ttRows,
      allotmentRows,
      fixedSessionRows,
      electiveGroupRows,
    ] = await Promise.all([
        database
          .select()
          .from(departments)
          .where(
            and(
              eq(departments.userId, context.institutionId),
              eq(departments.termId, targetTermId),
            ),
          ),
        database
          .select()
          .from(sections)
          .where(
            and(
              eq(sections.userId, context.institutionId),
              eq(sections.termId, targetTermId),
            ),
          ),
        database
          .select()
          .from(subjects)
          .where(
            and(
              eq(subjects.userId, context.institutionId),
              eq(subjects.termId, targetTermId),
            ),
          ),
        database
          .select()
          .from(faculty)
          .where(
            and(
              eq(faculty.userId, context.institutionId),
              eq(faculty.termId, targetTermId),
            ),
          ),
        database
          .select()
          .from(rooms)
          .where(
            and(
              eq(rooms.userId, context.institutionId),
              eq(rooms.termId, targetTermId),
            ),
          ),
        database
          .select()
          .from(breaks)
          .where(
            and(
              eq(breaks.userId, context.institutionId),
              eq(breaks.termId, targetTermId),
            ),
          ),
        database
          .select()
          .from(timetables)
          .where(
            and(
              eq(timetables.userId, context.institutionId),
              eq(timetables.termId, targetTermId),
            ),
          ),
        database
          .select()
          .from(teachingAllotments)
          .where(
            and(
              eq(teachingAllotments.userId, context.institutionId),
              eq(teachingAllotments.termId, targetTermId),
            ),
          ),
        database
          .select()
          .from(fixedSessions)
          .where(
            and(
              eq(fixedSessions.userId, context.institutionId),
              eq(fixedSessions.termId, targetTermId),
            ),
          ),
        database
          .select()
          .from(electiveGroups)
          .where(
            and(
              eq(electiveGroups.userId, context.institutionId),
              eq(electiveGroups.termId, targetTermId),
            ),
          ),
      ]);

    const groupIds = electiveGroupRows.map((g) => g.id);
    const [electiveOptionRows, electiveGroupSectionRows] =
      groupIds.length > 0
        ? await Promise.all([
            database
              .select()
              .from(electiveOptions)
              .where(inArray(electiveOptions.groupId, groupIds)),
            database
              .select()
              .from(electiveGroupSections)
              .where(inArray(electiveGroupSections.groupId, groupIds)),
          ])
        : [[], []];

    // Aggregate generationSettingsOverrides
    const generationSettingsOverrides: Record<
      string,
      Partial<GenerationSettingsOverrides>
    > = {};
    for (const d of deptRows) {
      if (d.generationSettingsOverrides) {
        generationSettingsOverrides[d.id] = d.generationSettingsOverrides;
      }
    }

    const domainDepartments: Department[] = deptRows.map((d) => ({
      id: d.id,
      code: d.code,
      name: d.name,
      workingDays: d.workingDays as any,
      periodsPerDay: d.periodsPerDay,
      periodTimings: d.periodTimings ?? undefined,
      effectiveFrom: d.effectiveFrom ?? undefined,
      mentors: d.mentors ?? undefined,
      status: d.status as any,
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
    }));

    const domainSections: Section[] = secRows.map((s) => ({
      id: s.id,
      departmentId: s.departmentId,
      name: s.name,
      year: s.year,
      semester: s.semester,
      studentCount: s.studentCount,
      subjectRequirements: s.subjectRequirements as any,
      roomNo: s.roomNo ?? undefined,
      classAdvisor: s.classAdvisor ?? undefined,
      active: s.active,
      roomId: s.roomId ?? null,
      roomBindingMode: s.roomBindingMode,
      classAdvisorFacultyId: s.classAdvisorFacultyId ?? null,
      labBatches: s.labBatches as any,
      isFinalYear: s.isFinalYear,
    }));

    const domainSubjects: Subject[] = subRows.map((s) => ({
      id: s.id,
      departmentId: s.departmentId,
      code: s.code,
      name: s.name,
      type: s.type as any,
      courseCode: s.courseCode ?? undefined,
      sessionsPerWeek: s.sessionsPerWeek,
      durationPeriods: s.durationPeriods,
      eligibleFacultyIds: s.eligibleFacultyIds as any,
      eligibleSectionIds: s.eligibleSectionIds as any,
      active: s.active,
      batchMode: s.batchMode ?? undefined,
      labBatchesPerSection: s.labBatchesPerSection ?? undefined,
      labInstructorIds: s.labInstructorIds as any,
      isElective: s.isElective,
      electiveGroupId: s.electiveGroupId ?? null,
      preferredRoomIds: s.preferredRoomIds as any,
    }));

    const domainFaculty: Faculty[] = facRows.map((f) => ({
      id: f.id,
      departmentId: f.departmentId,
      facultyCode: f.facultyCode,
      name: f.name,
      subjectIds: f.subjectIds as any,
      sectionIds: f.sectionIds as any,
      availability: f.availability as any,
      preferredSlots: f.preferredSlots as any,
      maxPeriodsPerDay: f.maxPeriodsPerDay,
      maxPeriodsPerWeek: f.maxPeriodsPerWeek,
      active: f.active,
      rank: f.rank ?? null,
      staffKind: f.staffKind,
      departmentIds: f.departmentIds as any,
      isHod: f.isHod,
      isPrincipal: f.isPrincipal,
      minPeriodsPerWeek: f.minPeriodsPerWeek ?? null,
      availabilityMode: f.availabilityMode,
      blockFirstPeriod: f.blockFirstPeriod,
    }));

    const domainRooms: Room[] = roomRows.map((r) => ({
      id: r.id,
      departmentId: r.departmentId ?? '',
      code: r.code,
      name: r.name,
      capacity: r.capacity,
      type: r.type as any,
      active: r.active,
    }));

    const domainBreaks: Break[] = breakRows.map((b) => ({
      id: b.id,
      departmentId: b.departmentId ?? undefined,
      name: b.name,
      dayIndex: b.dayIndex,
      startPeriod: b.startPeriod,
      durationPeriods: b.durationPeriods,
      startTime: b.startTime ?? undefined,
      endTime: b.endTime ?? undefined,
    }));

    const domainAllotments: TeachingAllotment[] = allotmentRows.map((a) => ({
      id: a.id,
      sectionId: a.sectionId,
      subjectId: a.subjectId,
      facultyId: a.facultyId,
      weeklyHours: a.weeklyHours,
      isPrimary: a.isPrimary,
      locked: a.locked,
    }));

    const domainFixedSessions: FixedSession[] = fixedSessionRows.map((f) => ({
      id: f.id,
      kind: 'CDC' as const,
      sectionId: f.sectionId,
      subjectId: f.subjectId,
      facultyId: f.facultyId,
      roomId: f.roomId ?? null,
      dayIndex: f.dayIndex,
      startPeriod: f.startPeriod,
      durationPeriods: f.durationPeriods,
      batchIds: f.batchIds as string[],
      note: f.note ?? undefined,
    }));

    const domainElectiveGroups: ElectiveGroup[] = electiveGroupRows.map((g) => ({
      id: g.id,
      name: g.name,
      departmentId: g.departmentId,
      year: g.year,
      semester: g.semester,
      sectionsEligible: electiveGroupSectionRows
        .filter((link) => link.groupId === g.id)
        .map((link) => link.sectionId),
      slotPositions: g.slotPositions as number[],
      options: electiveOptionRows
        .filter((option) => option.groupId === g.id)
        .map((option) => ({
          id: option.id,
          subjectId: option.subjectId,
          facultyId: option.facultyId,
          roomId: option.roomId ?? null,
          capacity: option.capacity,
        })),
    }));

    const domainTimetables: Timetable[] = ttRows.map((t) => ({
      id: t.id,
      departmentId: t.departmentId,
      name: t.name,
      description: t.description,
      status: t.status as any,
      revision: t.revision,
      configurationSnapshot: t.configurationSnapshot as any,
      entries: t.entries as any,
      validationSummary: t.validationSummary as any,
      generationMetadata: t.generationMetadata as any,
      versionHistory: t.versionHistory as any,
      runId: t.runId ?? null,
      generationScope: t.generationScope,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    }));

    const formattedTerms: AcademicTerm[] = terms.map((t) => ({
      id: t.id,
      name: t.name,
      academicYear: t.academicYear,
      isDefault: t.isDefault,
      stats: t.stats ?? undefined,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    }));

    const activeDeptId =
      context.role === 'HOD' && context.departmentId
        ? context.departmentId
        : (domainDepartments[0]?.id ?? null);

    return Response.json(
      {
        workspace: {
          departments: domainDepartments,
          sections: domainSections,
          subjects: domainSubjects,
          faculty: domainFaculty,
          rooms: domainRooms,
          breaks: domainBreaks,
          teachingAllotments: domainAllotments,
          fixedSessions: domainFixedSessions,
          electiveGroups: domainElectiveGroups,
          timetables: domainTimetables,
          activeDepartmentId: activeDeptId,
          activeTimetableId: domainTimetables.find((t) => t.departmentId === activeDeptId)?.id ?? null,
          generationSettingsOverrides,
          collegeDetails,
        },
        terms: formattedTerms,
        activeTermId: targetTermId,
        membership: {
          role: context.role,
          departmentId: context.departmentId,
          facultyId: context.facultyId,
          institutionId: context.institutionId,
        },
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        },
      },
    );
  } catch (error) {
    if (error instanceof Response) return error;
    return createErrorResponse(error, 'Failed to load workspace');
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const context = await resolveInstitutionalContext(request);
    if (context.role === 'FACULTY') {
      return Response.json(
        { error: 'Faculty members have read-only access to workspace configurations' },
        { status: 403, headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate, private' } },
      );
    }

    const body = await parseJsonBody<{
      termId?: string;
      payload?: any;
      allowEmptyWorkspace?: boolean;
    }>(request, 15 * 1024 * 1024); // 15MB max workspace payload

    const requestedTermId = body.termId?.trim() || 'default';
    const payload = body.payload;

    if (!payload) {
      return Response.json({ error: 'Missing workspace payload' }, { status: 400 });
    }

    return await getTransactionalDatabase().transaction(async (database) => {
    const now = new Date();
    const institutionId = context.institutionId;
    const isHod = context.role === 'HOD';
    const hodDeptId = context.departmentId;

    // 0. Ensure user profile exists to satisfy foreign key constraints
    await database
      .insert(userProfiles)
      .values({
        id: context.user.id,
        email: context.user.email,
        name: context.user.name,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: userProfiles.id,
        set: {
          email: context.user.email,
          name: context.user.name,
          updatedAt: now,
        },
      });

    // 1. Resolve target term for this institution and ensure it exists
    const userTerms = await database
      .select()
      .from(academicTerms)
      .where(eq(academicTerms.userId, institutionId));

    let termId = requestedTermId;
    let targetTerm = userTerms.find((t) => t.id === requestedTermId);

    // If client requested 'default' and no term with literal id === 'default' exists for this user,
    // map it to the user's default term (or first term)
    if (!targetTerm && requestedTermId === 'default') {
      targetTerm = userTerms.find((t) => t.isDefault) || userTerms[0];
      if (targetTerm) {
        termId = targetTerm.id;
      }
    }

    // If no term exists for this institution at all, create a unique default term
    if (!targetTerm) {
      termId = requestedTermId === 'default' ? `term_default_${institutionId}` : requestedTermId;
      await database
        .insert(academicTerms)
        .values({
          id: termId,
          userId: institutionId,
          name: 'Academic Year 2026-27 (Odd Sem)',
          academicYear: '2026-27',
          isDefault: true,
          stats: { departments: 0, sections: 0, faculty: 0, rooms: 0 },
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();
    }

    // Full workspace snapshots must not interleave: one request's stale-row
    // cleanup could otherwise delete parents while another inserts children.
    await database.execute(
      sql`select pg_advisory_xact_lock(hashtext(${institutionId}), hashtext(${termId}))`,
    );

    const incomingDepartments = (payload.departments as Department[] | undefined) ?? [];
    if (incomingDepartments.length === 0 && body.allowEmptyWorkspace !== true) {
      const [existingDepartment] = await database
        .select({ id: departments.id })
        .from(departments)
        .where(
          and(eq(departments.userId, institutionId), eq(departments.termId, termId)),
        )
        .limit(1);
      if (existingDepartment) {
        return Response.json(
          { error: 'Refusing to replace a populated cloud workspace with an empty snapshot.' },
          { status: 409, headers: { 'Cache-Control': 'no-store' } },
        );
      }
    }

    // Workbook plans may carry a natural section key when a mixed create/update
    // plan cannot resolve a newly created section. Convert that key to the
    // section's persisted ID before writing any rows with a section FK.
    const incomingSections = (payload.sections as Section[] | undefined) ?? [];
    const departmentByCode = new Map(
      incomingDepartments.map((department) => [department.code.trim().toUpperCase(), department]),
    );
    const normalizeSectionName = (name: string) => name.trim().toUpperCase().replace(/\s+/g, '');
    const stripDepartmentPrefix = (name: string, code: string) => {
      const trimmedName = name.trim();
      const upperName = trimmedName.toUpperCase();
      const upperCode = code.trim().toUpperCase();
      for (const separator of ['-', '_', ' ']) {
        const prefix = `${upperCode}${separator}`;
        if (upperName.startsWith(prefix)) return trimmedName.slice(prefix.length);
      }
      return trimmedName;
    };
    const sectionAliases = new Map<string, string | null>();
    const sectionAliasesByBranch = new Map<string, string | null>();
    const addSectionAlias = (key: string, id: string) => {
      const current = sectionAliases.get(key);
      sectionAliases.set(key, current === undefined || current === id ? id : null);
    };
    const addBranchSectionAlias = (key: string, id: string) => {
      const current = sectionAliasesByBranch.get(key);
      sectionAliasesByBranch.set(key, current === undefined || current === id ? id : null);
    };

    for (const section of incomingSections) {
      const rawDepartmentId = section.departmentId.trim().toUpperCase();
      const department = incomingDepartments.find((item) => item.id === section.departmentId)
        ?? departmentByCode.get(rawDepartmentId.replace(/^DEPT_/, ''));
      if (!department) continue;
      const base = `${department.id}|${section.year}|`;
      const name = section.name ?? '';
      addSectionAlias(`${base}${normalizeSectionName(name)}`, section.id);
      addBranchSectionAlias(`${department.code.trim().toUpperCase()}|${section.year}|${normalizeSectionName(name)}`, section.id);
      addSectionAlias(
        `${base}${normalizeSectionName(stripDepartmentPrefix(name, department.code))}`,
        section.id,
      );
      addBranchSectionAlias(
        `${department.code.trim().toUpperCase()}|${section.year}|${normalizeSectionName(stripDepartmentPrefix(name, department.code))}`,
        section.id,
      );
    }

    // Reconcile references left over from an earlier local/cloud workspace
    // snapshot. Section IDs can differ after workbook upserts even when the
    // branch/year/name identity is unchanged; resolve those IDs by identity
    // before rejecting the save.
    const persistedDepartments = await database
      .select({ id: departments.id, code: departments.code })
      .from(departments)
      .where(and(eq(departments.userId, institutionId), eq(departments.termId, termId)));
    const persistedDepartmentCode = new Map(persistedDepartments.map((department) => [department.id, department.code]));
    const legacySectionIds = new Map<string, string>();
    const persistedSections = await database
      .select({ id: sections.id, departmentId: sections.departmentId, year: sections.year, name: sections.name })
      .from(sections)
      .where(and(eq(sections.userId, institutionId), eq(sections.termId, termId)));
    for (const section of persistedSections) {
      const code = persistedDepartmentCode.get(section.departmentId)?.trim().toUpperCase();
      const targetDepartment = code ? departmentByCode.get(code) : undefined;
      if (!targetDepartment) continue;
      const target = sectionAliases.get(
        `${targetDepartment.id}|${section.year}|${normalizeSectionName(section.name)}`,
      );
      if (target) legacySectionIds.set(section.id, target);
    }

    const resolveSectionReference = (value: string): string => {
      if (sectionIdSet.has(value)) return value;
      const legacyMatch = legacySectionIds.get(value);
      if (legacyMatch) return legacyMatch;
      const match = /^SEC_([^|]+)\|([^|]+)\|(.+)$/i.exec(value);
      if (!match) return value;
      const naturalKey = `${match[1].trim().toUpperCase()}|${match[2]}|${normalizeSectionName(match[3])}`;
      const naturalMatch = sectionAliasesByBranch.get(naturalKey);
      if (naturalMatch) return naturalMatch;
      const department = departmentByCode.get(match[1].trim().toUpperCase());
      if (!department) return value;
      const prefix = `${department.id}|${match[2]}|`;
      const name = match[3];
      const exact = sectionAliases.get(`${prefix}${normalizeSectionName(name)}`);
      if (exact) return exact;
      const withoutDepartment = stripDepartmentPrefix(name, department.code);
      const alias = sectionAliases.get(`${prefix}${normalizeSectionName(withoutDepartment)}`);
      return alias || value;
    };

    const sectionIdSet = new Set(incomingSections.map((section) => section.id));
    const normalizeSectionReferences = (values: string[] | undefined) =>
      (values ?? []).map((value) => resolveSectionReference(value));
    const normalizedAllotments = ((payload.teachingAllotments as TeachingAllotment[] | undefined) ?? [])
      .map((allotment) => ({ ...allotment, sectionId: resolveSectionReference(allotment.sectionId) }));
    const dedupeRows = <T,>(rows: T[], keyOf: (row: T) => string, merge: (existing: T, duplicate: T) => T): T[] => {
      const unique = new Map<string, T>();
      for (const row of rows) {
        const key = keyOf(row);
        const existing = unique.get(key);
        unique.set(key, existing == null ? row : merge(existing, row));
      }
      return Array.from(unique.values());
    };
    const uniqueAllotments = dedupeRows(
      normalizedAllotments,
      (row) => `${row.sectionId}|${row.subjectId}|${row.facultyId}`,
      (existing, duplicate) => ({
        ...existing,
        weeklyHours: Math.max(existing.weeklyHours, duplicate.weeklyHours),
        isPrimary: existing.isPrimary || duplicate.isPrimary,
        locked: existing.locked || duplicate.locked,
      }),
    );
    const normalizedFixedSessions = dedupeRows(
      ((payload.fixedSessions as FixedSession[] | undefined) ?? [])
        .map((session) => ({ ...session, sectionId: resolveSectionReference(session.sectionId) })),
      (row) => `${row.sectionId}|${row.dayIndex}|${row.startPeriod}`,
      (existing, duplicate) => existing.roomId ? existing : duplicate,
    );
    const normalizedElectiveGroups = ((payload.electiveGroups as ElectiveGroup[] | undefined) ?? [])
      .map((group) => ({ ...group, sectionsEligible: Array.from(new Set(normalizeSectionReferences(group.sectionsEligible))) }));
    const unresolvedSectionIds = [
      ...normalizedAllotments.map((item) => item.sectionId),
      ...normalizedFixedSessions.map((item) => item.sectionId),
      ...normalizedElectiveGroups.flatMap((item) => item.sectionsEligible),
    ].filter((sectionId) => !sectionIdSet.has(sectionId));
    if (unresolvedSectionIds.length > 0) {
      const unresolved = [...new Set(unresolvedSectionIds)].slice(0, 5);
      throw new Response(
        JSON.stringify({
          error: 'Workspace contains references to sections that are not present in the same save.',
          details: unresolved,
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      );
    }

    payload.teachingAllotments = uniqueAllotments;
    payload.fixedSessions = normalizedFixedSessions;
    payload.electiveGroups = normalizedElectiveGroups;
    payload.subjects = ((payload.subjects as Subject[] | undefined) ?? []).map((subject) => ({
      ...subject,
      eligibleSectionIds: normalizeSectionReferences(subject.eligibleSectionIds),
    }));
    payload.faculty = ((payload.faculty as Faculty[] | undefined) ?? []).map((member) => ({
      ...member,
      sectionIds: normalizeSectionReferences(member.sectionIds),
    }));

    // 2. Sync College Details (Admin only)
    if (context.role === 'ADMIN' && payload.collegeDetails) {
      const cd = payload.collegeDetails as CollegeDetails;
      await database
        .insert(collegeProfiles)
        .values({
          id: `col_${institutionId}`,
          userId: institutionId,
          name: cd.name ?? '',
          code: cd.code ?? '',
          address: cd.address ?? '',
          city: cd.city ?? '',
          state: cd.state ?? '',
          pincode: cd.pincode ?? '',
          website: cd.website ?? '',
          contactEmail: cd.contactEmail ?? '',
          contactPhone: cd.contactPhone ?? '',
          academicYear: cd.academicYear ?? '',
          logoDataUrl: cd.logoDataUrl ?? '',
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: collegeProfiles.userId,
          set: {
            name: cd.name ?? '',
            code: cd.code ?? '',
            address: cd.address ?? '',
            city: cd.city ?? '',
            state: cd.state ?? '',
            pincode: cd.pincode ?? '',
            website: cd.website ?? '',
            contactEmail: cd.contactEmail ?? '',
            contactPhone: cd.contactPhone ?? '',
            academicYear: cd.academicYear ?? '',
            logoDataUrl: cd.logoDataUrl ?? '',
            updatedAt: now,
          },
        });
    }

    const overrides =
      (payload.generationSettingsOverrides as Record<
        string,
        Partial<GenerationSettingsOverrides>
      >) ?? {};

    // 3. Sync Departments
    let depts = (payload.departments as Department[]) ?? [];
    if (isHod && hodDeptId) {
      depts = depts.filter((d) => d.id === hodDeptId);
    }
    const deptIds = depts.map((d) => d.id);

    if (depts.length > 0) {
      const deptRows = depts.map((d) => ({
        id: d.id,
        userId: institutionId,
        termId,
        code: d.code,
        name: d.name,
        workingDays: d.workingDays,
        periodsPerDay: d.periodsPerDay,
        periodTimings: d.periodTimings,
        effectiveFrom: d.effectiveFrom,
        mentors: d.mentors,
        status: d.status,
        generationSettingsOverrides: overrides[d.id] ?? null,
        createdAt: d.createdAt ? new Date(d.createdAt) : now,
        updatedAt: now,
      }));

      await database
        .insert(departments)
        .values(deptRows)
        .onConflictDoUpdate({
          target: departments.id,
          set: {
            code: sql`excluded.code`,
            name: sql`excluded.name`,
            workingDays: sql`excluded.working_days`,
            periodsPerDay: sql`excluded.periods_per_day`,
            periodTimings: sql`excluded.period_timings`,
            effectiveFrom: sql`excluded.effective_from`,
            mentors: sql`excluded.mentors`,
            status: sql`excluded.status`,
            generationSettingsOverrides: sql`excluded.generation_settings_overrides`,
            updatedAt: now,
          },
        });
    }

    if (!isHod) {
      if (deptIds.length > 0) {
        await database
          .delete(departments)
          .where(
            and(
              eq(departments.userId, institutionId),
              eq(departments.termId, termId),
              notInArray(departments.id, deptIds),
            ),
          );
      } else {
        await database
          .delete(departments)
          .where(
            and(
              eq(departments.userId, institutionId),
              eq(departments.termId, termId),
            ),
          );
      }
    }

    // 4. Sync Sections
    let secs = (payload.sections as Section[]) ?? [];
    if (isHod && hodDeptId) {
      secs = secs.filter((s) => s.departmentId === hodDeptId);
    }
    const secIds = secs.map((s) => s.id);

    if (secs.length > 0) {
      const sectionRows = secs.map((s) => ({
        id: s.id,
        userId: institutionId,
        termId,
        departmentId: s.departmentId,
        name: s.name,
        year: s.year,
        semester: s.semester,
        studentCount: s.studentCount,
        subjectRequirements: s.subjectRequirements,
        roomNo: s.roomNo,
        classAdvisor: s.classAdvisor,
        active: s.active,
        roomId: s.roomId ?? null,
        roomBindingMode: s.roomBindingMode ?? 'AUTO',
        classAdvisorFacultyId: s.classAdvisorFacultyId ?? null,
        labBatches: s.labBatches ?? [],
        isFinalYear: s.isFinalYear ?? false,
        createdAt: now,
        updatedAt: now,
      }));

      await database
        .insert(sections)
        .values(sectionRows)
        .onConflictDoUpdate({
          target: sections.id,
          set: {
            name: sql`excluded.name`,
            year: sql`excluded.year`,
            semester: sql`excluded.semester`,
            studentCount: sql`excluded.student_count`,
            subjectRequirements: sql`excluded.subject_requirements`,
            roomNo: sql`excluded.room_no`,
            classAdvisor: sql`excluded.class_advisor`,
            active: sql`excluded.active`,
            roomId: sql`excluded.room_id`,
            roomBindingMode: sql`excluded.room_binding_mode`,
            classAdvisorFacultyId: sql`excluded.class_advisor_faculty_id`,
            labBatches: sql`excluded.lab_batches`,
            isFinalYear: sql`excluded.is_final_year`,
            updatedAt: now,
          },
        });
    }

    if (isHod && hodDeptId) {
      if (secIds.length > 0) {
        await database
          .delete(sections)
          .where(
            and(
              eq(sections.userId, institutionId),
              eq(sections.termId, termId),
              eq(sections.departmentId, hodDeptId),
              notInArray(sections.id, secIds),
            ),
          );
      } else {
        await database
          .delete(sections)
          .where(
            and(
              eq(sections.userId, institutionId),
              eq(sections.termId, termId),
              eq(sections.departmentId, hodDeptId),
            ),
          );
      }
    } else {
      if (secIds.length > 0) {
        await database
          .delete(sections)
          .where(
            and(
              eq(sections.userId, institutionId),
              eq(sections.termId, termId),
              notInArray(sections.id, secIds),
            ),
          );
      } else {
        await database
          .delete(sections)
          .where(
            and(
              eq(sections.userId, institutionId),
              eq(sections.termId, termId),
            ),
          );
      }
    }

    // 5. Sync Subjects
    let subs = (payload.subjects as Subject[]) ?? [];
    if (isHod && hodDeptId) {
      subs = subs.filter((s) => s.departmentId === hodDeptId);
    }
    const subIds = subs.map((s) => s.id);

    if (subs.length > 0) {
      const subRows = subs.map((s) => ({
        id: s.id,
        userId: institutionId,
        termId,
        departmentId: s.departmentId,
        code: s.code,
        name: s.name,
        type: s.type,
        courseCode: s.courseCode,
        sessionsPerWeek: s.sessionsPerWeek,
        durationPeriods: s.durationPeriods,
        eligibleFacultyIds: s.eligibleFacultyIds,
        eligibleSectionIds: s.eligibleSectionIds,
        active: s.active,
        batchMode: s.batchMode ?? null,
        labBatchesPerSection: s.labBatchesPerSection ?? null,
        labInstructorIds: s.labInstructorIds ?? [],
        isElective: s.isElective ?? false,
        electiveGroupId: s.electiveGroupId ?? null,
        preferredRoomIds: s.preferredRoomIds ?? [],
        createdAt: now,
        updatedAt: now,
      }));

      await database
        .insert(subjects)
        .values(subRows)
        .onConflictDoUpdate({
          target: subjects.id,
          set: {
            code: sql`excluded.code`,
            name: sql`excluded.name`,
            type: sql`excluded.type`,
            courseCode: sql`excluded.course_code`,
            sessionsPerWeek: sql`excluded.sessions_per_week`,
            durationPeriods: sql`excluded.duration_periods`,
            eligibleFacultyIds: sql`excluded.eligible_faculty_ids`,
            eligibleSectionIds: sql`excluded.eligible_section_ids`,
            active: sql`excluded.active`,
            batchMode: sql`excluded.batch_mode`,
            labBatchesPerSection: sql`excluded.lab_batches_per_section`,
            labInstructorIds: sql`excluded.lab_instructor_ids`,
            isElective: sql`excluded.is_elective`,
            electiveGroupId: sql`excluded.elective_group_id`,
            preferredRoomIds: sql`excluded.preferred_room_ids`,
            updatedAt: now,
          },
        });
    }

    if (isHod && hodDeptId) {
      if (subIds.length > 0) {
        await database
          .delete(subjects)
          .where(
            and(
              eq(subjects.userId, institutionId),
              eq(subjects.termId, termId),
              eq(subjects.departmentId, hodDeptId),
              notInArray(subjects.id, subIds),
            ),
          );
      } else {
        await database
          .delete(subjects)
          .where(
            and(
              eq(subjects.userId, institutionId),
              eq(subjects.termId, termId),
              eq(subjects.departmentId, hodDeptId),
            ),
          );
      }
    } else {
      if (subIds.length > 0) {
        await database
          .delete(subjects)
          .where(
            and(
              eq(subjects.userId, institutionId),
              eq(subjects.termId, termId),
              notInArray(subjects.id, subIds),
            ),
          );
      } else {
        await database
          .delete(subjects)
          .where(
            and(
              eq(subjects.userId, institutionId),
              eq(subjects.termId, termId),
            ),
          );
      }
    }

    // 6. Sync Faculty
    let facs = (payload.faculty as Faculty[]) ?? [];
    if (isHod && hodDeptId) {
      facs = facs.filter((f) => f.departmentId === hodDeptId);
    }
    const facIds = facs.map((f) => f.id);

    if (facs.length > 0) {
      const facRows = facs.map((f) => ({
        id: f.id,
        userId: institutionId,
        termId,
        departmentId: f.departmentId,
        facultyCode: f.facultyCode,
        name: f.name,
        subjectIds: f.subjectIds,
        sectionIds: f.sectionIds,
        availability: f.availability,
        preferredSlots: f.preferredSlots,
        maxPeriodsPerDay: f.maxPeriodsPerDay,
        maxPeriodsPerWeek: f.maxPeriodsPerWeek,
        active: f.active,
        rank: f.rank ?? null,
        staffKind: f.staffKind ?? 'TEACHING',
        departmentIds: f.departmentIds ?? [f.departmentId],
        isHod: f.isHod ?? false,
        isPrincipal: f.isPrincipal ?? false,
        minPeriodsPerWeek: f.minPeriodsPerWeek ?? null,
        availabilityMode: f.availabilityMode ?? 'WINDOWS',
        blockFirstPeriod: f.blockFirstPeriod ?? false,
        createdAt: now,
        updatedAt: now,
      }));

      await database
        .insert(faculty)
        .values(facRows)
        .onConflictDoUpdate({
          target: faculty.id,
          set: {
            facultyCode: sql`excluded.faculty_code`,
            name: sql`excluded.name`,
            subjectIds: sql`excluded.subject_ids`,
            sectionIds: sql`excluded.section_ids`,
            availability: sql`excluded.availability`,
            preferredSlots: sql`excluded.preferred_slots`,
            maxPeriodsPerDay: sql`excluded.max_periods_per_day`,
            maxPeriodsPerWeek: sql`excluded.max_periods_per_week`,
            active: sql`excluded.active`,
            rank: sql`excluded.rank`,
            staffKind: sql`excluded.staff_kind`,
            departmentIds: sql`excluded.department_ids`,
            isHod: sql`excluded.is_hod`,
            isPrincipal: sql`excluded.is_principal`,
            minPeriodsPerWeek: sql`excluded.min_periods_per_week`,
            availabilityMode: sql`excluded.availability_mode`,
            blockFirstPeriod: sql`excluded.block_first_period`,
            updatedAt: now,
          },
        });
    }

    if (isHod && hodDeptId) {
      if (facIds.length > 0) {
        await database
          .delete(faculty)
          .where(
            and(
              eq(faculty.userId, institutionId),
              eq(faculty.termId, termId),
              eq(faculty.departmentId, hodDeptId),
              notInArray(faculty.id, facIds),
            ),
          );
      } else {
        await database
          .delete(faculty)
          .where(
            and(
              eq(faculty.userId, institutionId),
              eq(faculty.termId, termId),
              eq(faculty.departmentId, hodDeptId),
            ),
          );
      }
    } else {
      if (facIds.length > 0) {
        await database
          .delete(faculty)
          .where(
            and(
              eq(faculty.userId, institutionId),
              eq(faculty.termId, termId),
              notInArray(faculty.id, facIds),
            ),
          );
      } else {
        await database
          .delete(faculty)
          .where(
            and(
              eq(faculty.userId, institutionId),
              eq(faculty.termId, termId),
            ),
          );
      }
    }

    // 7. Sync Rooms
    let rms = (payload.rooms as Room[]) ?? [];
    if (isHod && hodDeptId) {
      rms = rms.filter((r) => r.departmentId === hodDeptId);
    }
    const rmIds = rms.map((r) => r.id);

    if (rms.length > 0) {
      const roomRows = rms.map((r) => ({
        id: r.id,
        userId: institutionId,
        termId,
        departmentId: r.departmentId ?? null,
        code: r.code,
        name: r.name,
        capacity: r.capacity,
        type: r.type,
        active: r.active,
        createdAt: now,
        updatedAt: now,
      }));

      await database
        .insert(rooms)
        .values(roomRows)
        .onConflictDoUpdate({
          target: rooms.id,
          set: {
            departmentId: sql`excluded.department_id`,
            code: sql`excluded.code`,
            name: sql`excluded.name`,
            capacity: sql`excluded.capacity`,
            type: sql`excluded.type`,
            active: sql`excluded.active`,
            updatedAt: now,
          },
        });
    }

    if (isHod && hodDeptId) {
      if (rmIds.length > 0) {
        await database
          .delete(rooms)
          .where(
            and(
              eq(rooms.userId, institutionId),
              eq(rooms.termId, termId),
              eq(rooms.departmentId, hodDeptId),
              notInArray(rooms.id, rmIds),
            ),
          );
      } else {
        await database
          .delete(rooms)
          .where(
            and(
              eq(rooms.userId, institutionId),
              eq(rooms.termId, termId),
              eq(rooms.departmentId, hodDeptId),
            ),
          );
      }
    } else {
      if (rmIds.length > 0) {
        await database
          .delete(rooms)
          .where(
            and(
              eq(rooms.userId, institutionId),
              eq(rooms.termId, termId),
              notInArray(rooms.id, rmIds),
            ),
          );
      } else {
        await database
          .delete(rooms)
          .where(
            and(
              eq(rooms.userId, institutionId),
              eq(rooms.termId, termId),
            ),
          );
      }
    }

    // 8. Sync Breaks (Admin only)
    if (!isHod) {
      const brks = (payload.breaks as Break[]) ?? [];
      const brkIds = brks.map((b) => b.id);

      if (brks.length > 0) {
        const breakRows = brks.map((b) => ({
          id: b.id,
          userId: institutionId,
          termId,
          departmentId: b.departmentId ?? null,
          name: b.name,
          dayIndex: b.dayIndex,
          startPeriod: b.startPeriod,
          durationPeriods: b.durationPeriods,
          startTime: b.startTime,
          endTime: b.endTime,
          createdAt: now,
          updatedAt: now,
        }));

        await database
          .insert(breaks)
          .values(breakRows)
          .onConflictDoUpdate({
            target: breaks.id,
            set: {
              departmentId: sql`excluded.department_id`,
              name: sql`excluded.name`,
              dayIndex: sql`excluded.day_index`,
              startPeriod: sql`excluded.start_period`,
              durationPeriods: sql`excluded.duration_periods`,
              startTime: sql`excluded.start_time`,
              endTime: sql`excluded.end_time`,
              updatedAt: now,
            },
          });
      }

      if (brkIds.length > 0) {
        await database
          .delete(breaks)
          .where(
            and(
              eq(breaks.userId, institutionId),
              eq(breaks.termId, termId),
              notInArray(breaks.id, brkIds),
            ),
          );
      } else {
        await database
          .delete(breaks)
          .where(
            and(
              eq(breaks.userId, institutionId),
              eq(breaks.termId, termId),
            ),
          );
      }
    }

    // 8b. Sync fixed inputs: teaching allotments, CDC sessions and elective groups
    {
      const includeSection = (sectionId: string) => !isHod || secIds.includes(sectionId);
      const allotments = ((payload.teachingAllotments as TeachingAllotment[]) ?? []).filter(
        (a) => includeSection(a.sectionId),
      );
      const fixed = ((payload.fixedSessions as FixedSession[]) ?? []).filter((f) =>
        includeSection(f.sectionId),
      );
      const groups = ((payload.electiveGroups as ElectiveGroup[]) ?? []).filter(
        (g) => !isHod || !hodDeptId || g.departmentId === hodDeptId,
      );

      const deptIdForSection = new Map<string, string>(secs.map((s) => [s.id, s.departmentId]));
      const deptIdForSubject = new Map<string, string>(subs.map((s) => [s.id, s.departmentId]));
      const deptIdForFaculty = new Map<string, string>(facs.map((f) => [f.id, f.departmentId]));

      if (allotments.length > 0) {
        await database
          .insert(teachingAllotments)
          .values(
            allotments.map((a) => ({
              id: a.id,
              userId: institutionId,
              termId,
              departmentId:
                deptIdForSection.get(a.sectionId) ??
                deptIdForSubject.get(a.subjectId) ??
                '',
              sectionId: a.sectionId,
              subjectId: a.subjectId,
              facultyId: a.facultyId,
              weeklyHours: a.weeklyHours,
              isPrimary: a.isPrimary,
              locked: a.locked,
              createdAt: now,
              updatedAt: now,
            })),
          )
          .onConflictDoUpdate({
            target: teachingAllotments.id,
            set: {
              weeklyHours: sql`excluded.weekly_hours`,
              isPrimary: sql`excluded.is_primary`,
              locked: sql`excluded.locked`,
              updatedAt: now,
            },
          });
      }
      await database.delete(teachingAllotments).where(
        and(
          eq(teachingAllotments.userId, institutionId),
          eq(teachingAllotments.termId, termId),
          allotments.length > 0
            ? notInArray(teachingAllotments.id, allotments.map((a) => a.id))
            : undefined,
        ),
      );

      if (fixed.length > 0) {
        await database
          .insert(fixedSessions)
          .values(
            fixed.map((f) => ({
              id: f.id,
              userId: institutionId,
              termId,
              departmentId:
                deptIdForSection.get(f.sectionId) ??
                deptIdForSubject.get(f.subjectId) ??
                deptIdForFaculty.get(f.facultyId) ??
                '',
              sectionId: f.sectionId,
              subjectId: f.subjectId,
              facultyId: f.facultyId,
              roomId: f.roomId,
              dayIndex: f.dayIndex,
              startPeriod: f.startPeriod,
              durationPeriods: f.durationPeriods,
              kind: 'CDC' as const,
              batchIds: f.batchIds ?? [],
              note: f.note ?? null,
              createdAt: now,
              updatedAt: now,
            })),
          )
          .onConflictDoUpdate({
            target: fixedSessions.id,
            set: {
              roomId: sql`excluded.room_id`,
              dayIndex: sql`excluded.day_index`,
              startPeriod: sql`excluded.start_period`,
              durationPeriods: sql`excluded.duration_periods`,
              batchIds: sql`excluded.batch_ids`,
              note: sql`excluded.note`,
              updatedAt: now,
            },
          });
      }
      await database.delete(fixedSessions).where(
        and(
          eq(fixedSessions.userId, institutionId),
          eq(fixedSessions.termId, termId),
          fixed.length > 0
            ? notInArray(fixedSessions.id, fixed.map((f) => f.id))
            : undefined,
        ),
      );

      if (groups.length > 0) {
        await database
          .insert(electiveGroups)
          .values(
            groups.map((g) => ({
              id: g.id,
              userId: institutionId,
              termId,
              departmentId: g.departmentId,
              name: g.name,
              year: g.year,
              semester: g.semester,
              slotPositions: g.slotPositions,
              createdAt: now,
              updatedAt: now,
            })),
          )
          .onConflictDoUpdate({
            target: electiveGroups.id,
            set: {
              name: sql`excluded.name`,
              year: sql`excluded.year`,
              semester: sql`excluded.semester`,
              slotPositions: sql`excluded.slot_positions`,
              updatedAt: now,
            },
          });
      }
      await database.delete(electiveGroups).where(
        and(
          eq(electiveGroups.userId, institutionId),
          eq(electiveGroups.termId, termId),
          groups.length > 0
            ? notInArray(electiveGroups.id, groups.map((g) => g.id))
            : undefined,
        ),
      );

      // Children are rewritten whenever their parent group is saved.
      const groupIds = groups.map((g) => g.id);
      if (groupIds.length > 0) {
        await database
          .delete(electiveGroupSections)
          .where(inArray(electiveGroupSections.groupId, groupIds));
        await database
          .delete(electiveOptions)
          .where(inArray(electiveOptions.groupId, groupIds));

        const sectionLinks = groups.flatMap((g) =>
          g.sectionsEligible.map((sectionId) => ({ groupId: g.id, sectionId })),
        );
        if (sectionLinks.length > 0) {
          await database
            .insert(electiveGroupSections)
            .values(sectionLinks)
            .onConflictDoNothing();
        }
        const rawOptionRows = groups.flatMap((g) =>
          g.options.map((o) => ({
            id: o.id,
            groupId: g.id,
            subjectId: o.subjectId,
            facultyId: o.facultyId,
            roomId: o.roomId,
            capacity: o.capacity,
          })),
        );
        // Deduplicate by id, (groupId, subjectId), and (groupId, roomId) so
        // repeated imports or stale store entries cannot violate unique indexes.
        const seenOptionIds = new Set<string>();
        const seenGroupSubjects = new Set<string>();
        const seenGroupRooms = new Set<string>();
        const optionRows = rawOptionRows.filter((row) => {
          const gsKey = `${row.groupId}::${row.subjectId}`;
          const grKey = `${row.groupId}::${row.roomId}`;
          if (
            seenOptionIds.has(row.id) ||
            seenGroupSubjects.has(gsKey) ||
            seenGroupRooms.has(grKey)
          ) {
            return false;
          }
          seenOptionIds.add(row.id);
          seenGroupSubjects.add(gsKey);
          seenGroupRooms.add(grKey);
          return true;
        });
        if (optionRows.length > 0) {
          // Rows were deleted by group above, but a plain insert still fails
          // when the same option ids already exist under a different group
          // (stale/orphaned rows from an earlier import). Upsert by id,
          // matching every other table in this sync.
          await database
            .insert(electiveOptions)
            .values(optionRows)
            .onConflictDoUpdate({
              target: electiveOptions.id,
              set: {
                groupId: sql`excluded.group_id`,
                subjectId: sql`excluded.subject_id`,
                facultyId: sql`excluded.faculty_id`,
                roomId: sql`excluded.room_id`,
                capacity: sql`excluded.capacity`,
              },
            });
        }
      }
    }

    // 9. Sync Timetables
    let tts = (payload.timetables as Timetable[]) ?? [];
    if (isHod && hodDeptId) {
      tts = tts.filter((t) => t.departmentId === hodDeptId);
    }
    const ttIds = tts.map((t) => t.id);

    if (isHod && hodDeptId) {
      if (ttIds.length > 0) {
        await database
          .delete(timetables)
          .where(
            and(
              eq(timetables.userId, institutionId),
              eq(timetables.termId, termId),
              eq(timetables.departmentId, hodDeptId),
              notInArray(timetables.id, ttIds),
            ),
          );
      } else {
        await database
          .delete(timetables)
          .where(
            and(
              eq(timetables.userId, institutionId),
              eq(timetables.termId, termId),
              eq(timetables.departmentId, hodDeptId),
            ),
          );
      }
    } else {
      if (ttIds.length > 0) {
        await database
          .delete(timetables)
          .where(
            and(
              eq(timetables.userId, institutionId),
              eq(timetables.termId, termId),
              notInArray(timetables.id, ttIds),
            ),
          );
      } else {
        await database
          .delete(timetables)
          .where(
            and(
              eq(timetables.userId, institutionId),
              eq(timetables.termId, termId),
            ),
          );
      }
    }

    for (const t of tts) {
      const snapshot = t.configurationSnapshot ?? {
        fingerprint: 'fallback',
        department: { id: t.departmentId, code: '', name: '', workingDays: [], periodsPerDay: 0 },
        sections: [],
        subjects: [],
        faculty: [],
        breaks: [],
        rooms: [],
        hardConstraints: {},
        softWeights: {},
        generationSettings: {},
      };

      await database
        .insert(timetables)
        .values({
          id: t.id,
          userId: institutionId,
          termId,
          departmentId: t.departmentId,
          name: t.name?.trim() || `Timetable ${tts.findIndex((item) => item.id === t.id) + 1}`,
          description: t.description?.trim() || '',
          status: t.status,
          revision: t.revision,
          configurationSnapshot: snapshot,
          entries: t.entries,
          validationSummary: t.validationSummary,
          generationMetadata: t.generationMetadata,
          versionHistory: t.versionHistory ?? [],
          runId: t.runId ?? null,
          generationScope: t.generationScope ?? 'DEPARTMENT',
          createdAt: t.createdAt ? new Date(t.createdAt) : now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: timetables.id,
          set: {
            status: t.status,
            name: t.name?.trim() || 'Untitled timetable',
            description: t.description?.trim() || '',
            revision: t.revision,
            configurationSnapshot: snapshot,
            entries: t.entries,
            validationSummary: t.validationSummary,
            generationMetadata: t.generationMetadata,
            versionHistory: t.versionHistory ?? [],
            runId: t.runId ?? null,
            generationScope: t.generationScope ?? 'DEPARTMENT',
            updatedAt: now,
          },
        });
    }

    // 10. Update Term Statistics (Admin only)
    if (!isHod) {
      await database
        .update(academicTerms)
        .set({
          stats: {
            departments: depts.length,
            sections: secs.length,
            faculty: facs.length,
            rooms: rms.length,
          },
          updatedAt: now,
        })
        .where(and(eq(academicTerms.userId, institutionId), eq(academicTerms.id, termId)));
    }

    return Response.json(
      {
        ok: true,
        syncedAt: now.toISOString(),
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
          Pragma: 'no-cache',
        },
      },
    );
    });
  } catch (error) {
    if (error instanceof Response) return error;
    return createErrorResponse(error, 'Failed to sync workspace');
  }
}
