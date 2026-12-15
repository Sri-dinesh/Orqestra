import { and, eq } from 'drizzle-orm';
import { getDatabase } from '@/db';
import {
  academicTerms,
  departments,
  generationAuditLogs,
  timetables,
  userProfiles,
} from '@/db/schema';
import {
  resolveInstitutionalContext,
  assertDepartmentAccess,
} from '@/auth/server';
import type { GenerationMetrics } from '@/domain/models';
import { timetableSchema } from '@/domain/schemas';
import { enforceRateLimit, parseJsonBody, createErrorResponse } from '@/lib/api-security';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    enforceRateLimit(request, { maxRequests: 60, windowSeconds: 60, keyPrefix: 'tt-save' });

    const context = await resolveInstitutionalContext(request);
    const database = getDatabase();
    const body = await parseJsonBody<{
      timetable?: unknown;
      termId?: string;
      auditMetrics?: GenerationMetrics | null;
    }>(request, 8 * 1024 * 1024);

    const { auditMetrics } = body;

    const parsedTimetable = timetableSchema.safeParse(body.timetable);
    if (!parsedTimetable.success) {
      return Response.json(
        {
          error: 'The timetable payload is invalid.',
          details: parsedTimetable.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        { status: 400 },
      );
    }
    const timetable = parsedTimetable.data;

    // Enforce role-based departmental access
    assertDepartmentAccess(context, timetable.departmentId);

    const now = new Date();

    // 1. Ensure user profile exists to satisfy foreign key constraints
    await database
      .insert(userProfiles)
      .values({
        id: context.institutionId,
        email: context.user.email,
        name: context.user.name,
      })
      .onConflictDoNothing();

    // 2. Resolve and ensure academic term exists
    const requestedTermId = body.termId?.trim() || 'default';
    const userTerms = await database
      .select()
      .from(academicTerms)
      .where(eq(academicTerms.userId, context.institutionId));

    let termId = requestedTermId;
    let targetTerm = userTerms.find((t) => t.id === requestedTermId);

    if (!targetTerm && requestedTermId === 'default') {
      targetTerm = userTerms.find((t) => t.isDefault) || userTerms[0];
      if (targetTerm) {
        termId = targetTerm.id;
      }
    }

    if (!targetTerm) {
      termId = requestedTermId === 'default' ? `term_default_${context.institutionId}` : requestedTermId;
      await database
        .insert(academicTerms)
        .values({
          id: termId,
          userId: context.institutionId,
          name: 'Academic Year 2026-27 (Odd Sem)',
          academicYear: '2026-27',
          isDefault: true,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();
    }

    // 3. Ensure department exists to satisfy foreign key constraint
    const [existingDept] = await database
      .select({ id: departments.id })
      .from(departments)
      .where(and(eq(departments.userId, context.institutionId), eq(departments.id, timetable.departmentId)));

    if (!existingDept) {
      return Response.json(
        { error: 'Department must be saved to the workspace before its timetable.' },
        { status: 409 },
      );
    }

    const [existingTimetable] = await database
      .select({ userId: timetables.userId })
      .from(timetables)
      .where(eq(timetables.id, timetable.id));
    if (existingTimetable && existingTimetable.userId !== context.institutionId) {
      return Response.json({ error: 'Timetable identifier is already in use.' }, { status: 409 });
    }

    // 4. Upsert the current timetable. Multiple timetables are allowed per department.
    const [saved] = await database
      .insert(timetables)
      .values({
        id: timetable.id,
        userId: context.institutionId,
        termId,
        departmentId: timetable.departmentId,
        name: timetable.name?.trim() || 'Untitled timetable',
        description: timetable.description?.trim() || '',
        status: timetable.status,
        revision: timetable.revision,
        configurationSnapshot: timetable.configurationSnapshot,
        entries: timetable.entries,
        validationSummary: timetable.validationSummary,
        generationMetadata: timetable.generationMetadata,
        versionHistory: timetable.versionHistory ?? [],
        runId: timetable.runId ?? null,
        generationScope: timetable.generationScope ?? 'DEPARTMENT',
        createdAt: timetable.createdAt ? new Date(timetable.createdAt) : now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: timetables.id,
        set: {
          status: timetable.status,
          name: timetable.name?.trim() || 'Untitled timetable',
          description: timetable.description?.trim() || '',
          revision: timetable.revision,
          configurationSnapshot: timetable.configurationSnapshot,
          entries: timetable.entries,
          validationSummary: timetable.validationSummary,
          generationMetadata: timetable.generationMetadata,
          versionHistory: timetable.versionHistory ?? [],
          termId,
          departmentId: timetable.departmentId,
          runId: timetable.runId ?? null,
          generationScope: timetable.generationScope ?? 'DEPARTMENT',
          updatedAt: now,
        },
      })
      .returning();

    // 6. Optionally record audit log
    if (auditMetrics) {
      try {
        await database.insert(generationAuditLogs).values({
          id: `genlog_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          userId: context.institutionId,
          termId,
          departmentId: timetable.departmentId,
          // Normalize any signed seed input to the unsigned 32-bit range
          // the PRNG uses (bigint column stores the full range).
          seed: auditMetrics.seed >>> 0,
          status: timetable.status,
          durationMs: auditMetrics.durationMs,
          nodesExplored: auditMetrics.exploredNodes,
          finalScore: auditMetrics.finalScore,
          createdAt: now,
        });
      } catch (logErr) {
        console.warn('Could not record generation audit log:', logErr);
      }
    }

    return Response.json(
      { ok: true, timetable: saved },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
          Pragma: 'no-cache',
        },
      },
    );
  } catch (error) {
    if (error instanceof Response) return error;
    return createErrorResponse(error, 'Failed to save timetable');
  }
}
