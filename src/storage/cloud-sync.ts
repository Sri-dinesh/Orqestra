import type { PersistedWorkspacePayload } from './workspace-document';
import type { AcademicTerm, CloneTermOptions } from './term-manager';
import type { GenerationMetrics, InstitutionalMembership, Timetable } from '@/domain/models';
import { fetchWithAuth } from '@/auth/request';

export { getAuthHeaders } from '@/auth/request';

export interface CloudWorkspaceResponse {
  workspace: PersistedWorkspacePayload;
  terms: AcademicTerm[];
  activeTermId: string;
  membership?: InstitutionalMembership;
}

let workspaceWriteQueue: Promise<void> = Promise.resolve();

async function saveCloudWorkspaceNow(
  payload: PersistedWorkspacePayload,
  termId: string,
  allowEmptyWorkspace: boolean,
): Promise<{ ok: boolean; syncedAt?: string; error?: string }> {
  const res = await fetchWithAuth('/api/workspace', {
    method: 'PUT',
    body: JSON.stringify({ termId, payload, allowEmptyWorkspace }),
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    const details = Array.isArray(errData.details) && errData.details.length > 0
      ? ` Missing section references: ${errData.details.join(', ')}.`
      : '';
    return { ok: false, error: `${errData.error || res.statusText}${details}` };
  }
  return res.json();
}

/**
 * Fetch the authenticated user's workspace for an academic term from Neon Postgres.
 */
export async function fetchCloudWorkspace(
  termId?: string,
): Promise<CloudWorkspaceResponse | null> {
  try {
    const url = termId ? `/api/workspace?termId=${encodeURIComponent(termId)}` : '/api/workspace';
    const res = await fetchWithAuth(url, {
      method: 'GET',
    });

    if (!res.ok) {
      if (res.status === 401) {
        // User not authenticated or session expired
        return null;
      }
      throw new Error(`Failed to fetch cloud workspace: ${res.statusText}`);
    }

    return await res.json();
  } catch (error) {
    console.warn('Orqestra cloud fetch failed:', error);
    return null;
  }
}

/**
 * Atomically sync the entire workspace payload into Neon Postgres.
 */
export async function saveCloudWorkspace(
  payload: PersistedWorkspacePayload,
  termId = 'default',
  allowEmptyWorkspace = false,
): Promise<{ ok: boolean; syncedAt?: string; error?: string }> {
  let resolveResult: (result: { ok: boolean; syncedAt?: string; error?: string }) => void = () => {};
  const result = new Promise<{ ok: boolean; syncedAt?: string; error?: string }>((resolve) => {
    resolveResult = resolve;
  });
  workspaceWriteQueue = workspaceWriteQueue
    .catch(() => undefined)
    .then(async () => {
      try {
        resolveResult(await saveCloudWorkspaceNow(payload, termId, allowEmptyWorkspace));
      } catch (error) {
        resolveResult({
          ok: false,
          error: error instanceof Error ? error.message : 'Network error during cloud sync',
        });
      }
    });
  return result;
}

/**
 * Immediately persist a generated or modified timetable to Neon Postgres.
 */
export async function saveTimetableToCloud(
  timetable: Timetable,
  termId = 'default',
  auditMetrics?: GenerationMetrics | null,
): Promise<{ ok: boolean; timetable?: any; error?: string }> {
  try {
    const res = await fetchWithAuth('/api/timetables', {
      method: 'POST',
      body: JSON.stringify({ timetable, termId, auditMetrics }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { ok: false, error: err.error || res.statusText };
    }

    return await res.json();
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Network error saving timetable',
    };
  }
}

/**
 * Toggle publication of a timetable for the public schedule portal.
 */
export async function publishTimetableToCloud(
  timetableId: string,
  publish = true,
  timetable?: Timetable,
  termId?: string,
): Promise<{ ok: boolean; publicSlug?: string; shareUrl?: string; error?: string }> {
  try {
    const res = await fetchWithAuth(`/api/timetables/${encodeURIComponent(timetableId)}/publish`, {
      method: 'POST',
      body: JSON.stringify({ publish, timetable, termId }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { ok: false, error: err.error || res.statusText };
    }

    return await res.json();
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Network error toggling publish state',
    };
  }
}

/**
 * Create a new academic term or clone an existing one in Neon Postgres.
 */
export async function createCloudTerm(
  name: string,
  academicYear: string,
  cloneFromTermId?: string,
  cloneOptions?: CloneTermOptions,
): Promise<{ ok: boolean; term?: AcademicTerm; error?: string }> {
  try {
    const res = await fetchWithAuth('/api/terms', {
      method: 'POST',
      body: JSON.stringify({ name, academicYear, cloneFromTermId, cloneOptions }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { ok: false, error: err.error || res.statusText };
    }

    const data = await res.json();
    return { ok: true, term: data.term };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Network error creating term',
    };
  }
}

/**
 * Delete an academic term and cascade its child resources.
 */
export async function deleteCloudTerm(
  termId: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetchWithAuth(`/api/terms/${encodeURIComponent(termId)}`, {
      method: 'DELETE',
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { ok: false, error: err.error || res.statusText };
    }

    return await res.json();
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Network error deleting term',
    };
  }
}

/**
 * Set active academic term for the user.
 */
export async function setActiveCloudTerm(
  termId: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetchWithAuth('/api/terms', {
      method: 'PUT',
      body: JSON.stringify({ termId }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { ok: false, error: err.error || res.statusText };
    }

    return await res.json();
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Network error setting active term',
    };
  }
}
