import { useEffect, useRef, useState } from 'react';
import { useWorkspaceStore } from '@/state/stores/workspace-store';
import { StorageService } from '@/storage';
import type { PersistedWorkspace, PersistedWorkspacePayload } from '@/storage/workspace-document';
import { LocalStorageAdapter } from '@/storage/adapters/local-storage-adapter';
import { fetchCloudWorkspace, saveCloudWorkspace } from '@/storage/cloud-sync';
import { getActiveTermId, syncTermsFromCloud } from '@/storage/term-manager';

const storageServices = new Map<string, StorageService>();
let activeStorageNamespace = 'anonymous';

export function clearInMemoryWorkspace() {
  useWorkspaceStore.getState().replaceAll({
    departments: [],
    sections: [],
    subjects: [],
    faculty: [],
    timetables: [],
    rooms: [],
    breaks: [],
    activeDepartmentId: null,
    activeTimetableId: null,
  });
}

export function getStorageService(namespace = activeStorageNamespace): StorageService {
  const existing = storageServices.get(namespace);
  if (existing) return existing;

  const service = new StorageService(new LocalStorageAdapter(namespace));
  storageServices.set(namespace, service);
  return service;
}

/**
 * Enterprise cloud-first persistence with local fallback cache (§37.3, §88).
 * Fast local-storage load on mount, background authoritative sync from Neon Postgres,
 * debounced cloud persistence, and automatic local-to-cloud migration.
 */
export function usePersistence(namespace = 'anonymous'): boolean {
  const state = useWorkspaceStore();
  const [isWorkspaceReady, setIsWorkspaceReady] = useState(namespace === 'anonymous');
  const bootstrappedNamespaceRef = useRef<string | null>(null);
  const cloudHydratedRef = useRef(namespace === 'anonymous');
  const workspaceBootstrapCompleteRef = useRef(namespace === 'anonymous');
  const inFlightRef = useRef(false);
  const pendingPayloadRef = useRef<{ payload: PersistedWorkspacePayload; termId: string } | null>(null);

  activeStorageNamespace = namespace;

  useEffect(() => {
    if (bootstrappedNamespaceRef.current === namespace) return;
    bootstrappedNamespaceRef.current = namespace;
    setIsWorkspaceReady(namespace === 'anonymous');
    cloudHydratedRef.current = namespace === 'anonymous';
    workspaceBootstrapCompleteRef.current = namespace === 'anonymous';

    // 1. Instant local-storage cache hydration
    const service = getStorageService(namespace);
    const outcome = service.load();

    if (outcome.workspace) {
      useWorkspaceStore.getState().replaceAll({
        departments: outcome.workspace.payload.departments,
        sections: outcome.workspace.payload.sections,
        subjects: outcome.workspace.payload.subjects,
        faculty: outcome.workspace.payload.faculty,
        timetables: outcome.workspace.payload.timetables,
        rooms: outcome.workspace.payload.rooms,
        breaks: outcome.workspace.payload.breaks,
        teachingAllotments: outcome.workspace.payload.teachingAllotments,
        fixedSessions: outcome.workspace.payload.fixedSessions,
        electiveGroups: outcome.workspace.payload.electiveGroups,
        activeDepartmentId: outcome.workspace.payload.activeDepartmentId,
        activeTimetableId: outcome.workspace.payload.activeTimetableId,
        generationSettingsOverrides: outcome.workspace.payload.generationSettingsOverrides,
        collegeDetails: outcome.workspace.payload.collegeDetails,
      });
    } else {
      useWorkspaceStore.getState().replaceAll({
        departments: [],
        sections: [],
        subjects: [],
        faculty: [],
        timetables: [],
        rooms: [],
        breaks: [],
        teachingAllotments: [],
        fixedSessions: [],
        electiveGroups: [],
        activeDepartmentId: null,
        activeTimetableId: null,
      });
    }

    // 2. Authoritative background sync from Neon Postgres (when authenticated)
    if (namespace !== 'anonymous') {
      const activeTermId = getActiveTermId();
      fetchCloudWorkspaceWithRetry(activeTermId).then((cloudData) => {
        if (!cloudData) {
          // Keep local edits available if cloud auth/network is unavailable, but
          // do not send them to Neon until an authoritative workspace was read.
          workspaceBootstrapCompleteRef.current = true;
          setIsWorkspaceReady(true);
          return;
        }

        // Keep local term manager in sync with cloud terms
        syncTermsFromCloud(cloudData.terms, cloudData.activeTermId);

        const hasCloudData =
          cloudData.workspace.departments.length > 0 ||
          cloudData.workspace.timetables.length > 0 ||
          Boolean(cloudData.workspace.collegeDetails?.name);

        const hasLocalData = (outcome.workspace?.payload.departments.length ?? 0) > 0;

        if (cloudData.membership) {
          useWorkspaceStore.getState().setMembership(cloudData.membership);
        }

        const localCurrentState = useWorkspaceStore.getState();
        const localDeptCount = localCurrentState.departments.length;
        const localSecCount = localCurrentState.sections.length;
        const localSubCount = localCurrentState.subjects.length;
        const localFacCount = localCurrentState.faculty.length;

        const cloudDeptCount = cloudData.workspace.departments.length;
        const cloudSecCount = cloudData.workspace.sections.length;
        const cloudSubCount = cloudData.workspace.subjects.length;
        const cloudFacCount = cloudData.workspace.faculty.length;

        // If in-memory state has richer/more complete data than cloud (e.g. freshly applied preset with 9 sections & 8 subjects & 40 faculty,
        // while cloud is empty or was partially saved during a network race), NEVER blow away local state!
        // Instead, upload the complete local state to cloud.
        const localIsMoreComplete =
          localSecCount > cloudSecCount ||
          localSubCount > cloudSubCount ||
          localFacCount > cloudFacCount ||
          localDeptCount > cloudDeptCount;

        if (localIsMoreComplete && localDeptCount > 0) {
          if (cloudData.membership?.role !== 'FACULTY') {
            useWorkspaceStore.getState().setPersistenceStatus('SAVING');
            saveCloudWorkspace(
              {
                departments: localCurrentState.departments,
                sections: localCurrentState.sections,
                subjects: localCurrentState.subjects,
                faculty: localCurrentState.faculty,
                timetables: localCurrentState.timetables,
                rooms: localCurrentState.rooms,
                breaks: localCurrentState.breaks,
                teachingAllotments: localCurrentState.teachingAllotments,
                fixedSessions: localCurrentState.fixedSessions,
                electiveGroups: localCurrentState.electiveGroups,
                activeDepartmentId: localCurrentState.activeDepartmentId,
                activeTimetableId: localCurrentState.activeTimetableId,
                generationSettingsOverrides: localCurrentState.generationSettingsOverrides,
                collegeDetails: localCurrentState.collegeDetails,
              },
              cloudData.activeTermId,
            ).then((res) => {
              cloudHydratedRef.current = true;
              useWorkspaceStore.getState().setPersistenceStatus(res.ok ? 'SAVED' : 'ERROR');
            });
          } else {
            cloudHydratedRef.current = true;
          }
        } else if (hasCloudData) {
          // Cloud has authoritative data: update store and mirror to local cache
          cloudHydratedRef.current = true;
          useWorkspaceStore.getState().replaceAll({
            departments: cloudData.workspace.departments,
            sections: cloudData.workspace.sections,
            subjects: cloudData.workspace.subjects,
            faculty: cloudData.workspace.faculty,
            timetables: cloudData.workspace.timetables,
            rooms: cloudData.workspace.rooms,
            breaks: cloudData.workspace.breaks,
            teachingAllotments: cloudData.workspace.teachingAllotments,
            fixedSessions: cloudData.workspace.fixedSessions,
            electiveGroups: cloudData.workspace.electiveGroups,
            activeDepartmentId: cloudData.workspace.activeDepartmentId,
            activeTimetableId: cloudData.workspace.activeTimetableId,
            generationSettingsOverrides: cloudData.workspace.generationSettingsOverrides,
            collegeDetails: cloudData.workspace.collegeDetails,
            membership: cloudData.membership ?? null,
          });

          service.save(cloudData.workspace);
          useWorkspaceStore.getState().setPersistenceStatus('SAVED');
        } else if (hasLocalData && outcome.workspace) {
          // Local has data from pre-login/preset: automatically migrate to cloud (unless read-only faculty)!
          if (cloudData.membership?.role !== 'FACULTY') {
            useWorkspaceStore.getState().setPersistenceStatus('SAVING');
            saveCloudWorkspace(outcome.workspace.payload, cloudData.activeTermId).then(
              (res) => {
                cloudHydratedRef.current = true;
                useWorkspaceStore
                  .getState()
                  .setPersistenceStatus(res.ok ? 'SAVED' : 'ERROR');
              },
            );
          } else {
            cloudHydratedRef.current = true;
            useWorkspaceStore.getState().setPersistenceStatus('SAVED');
          }
        } else {
          cloudHydratedRef.current = true;
          useWorkspaceStore.getState().setPersistenceStatus('SAVED');
        }
        workspaceBootstrapCompleteRef.current = true;
        setIsWorkspaceReady(true);
      });
    }
  }, [namespace]);

  // Immediate real-time persistence on store updates
  useEffect(() => {
    const payload: PersistedWorkspacePayload = {
      departments: state.departments,
      sections: state.sections,
      subjects: state.subjects,
      faculty: state.faculty,
      timetables: state.timetables,
      rooms: state.rooms,
      breaks: state.breaks,
      teachingAllotments: state.teachingAllotments,
      fixedSessions: state.fixedSessions,
      electiveGroups: state.electiveGroups,
      activeDepartmentId: state.activeDepartmentId,
      activeTimetableId: state.activeTimetableId,
      generationSettingsOverrides: state.generationSettingsOverrides,
      collegeDetails: state.collegeDetails,
    };

    // A. Write to local storage cache immediately (synchronous, 0ms)
    const service = getStorageService(namespace);
    if (namespace === 'anonymous' || workspaceBootstrapCompleteRef.current) {
      try {
        service.save(payload, (getStoredCreatedAt() as string | null) ?? undefined);
      } catch (e) {
        console.warn('Local storage cache save failed:', e);
      }
    }

    // B. Write to Neon Postgres if authenticated (and role is not read-only faculty)
    const currentRole = useWorkspaceStore.getState().membership?.role;
    if (namespace === 'anonymous' || currentRole === 'FACULTY') {
      useWorkspaceStore.getState().setPersistenceStatus('SAVED');
      return;
    }

    // Do not let the pre-hydration empty/local cache overwrite the cloud while
    // the authoritative workspace request is still in flight.
    if (!cloudHydratedRef.current) return;

    const activeTermId = getActiveTermId();

    const dispatchSave = async (data: PersistedWorkspacePayload, termId: string) => {
      inFlightRef.current = true;
      useWorkspaceStore.getState().setPersistenceStatus('SAVING');
      let saveSucceeded = false;

      try {
        const res = await saveCloudWorkspace(data, termId);
        if (!res.ok) {
          console.warn('Cloud sync error:', res.error);
        } else {
          saveSucceeded = true;
        }
      } catch (err) {
        console.warn('Cloud sync network error:', err);
      } finally {
        inFlightRef.current = false;
        if (pendingPayloadRef.current) {
          const next = pendingPayloadRef.current;
          pendingPayloadRef.current = null;
          void dispatchSave(next.payload, next.termId);
        } else {
          useWorkspaceStore.getState().setPersistenceStatus(saveSucceeded ? 'SAVED' : 'ERROR');
        }
      }
    };

    if (inFlightRef.current) {
      // Save is currently in flight: queue the latest payload so it executes immediately when ready
      pendingPayloadRef.current = { payload, termId: activeTermId };
    } else {
      // Execute immediately without delay
      void dispatchSave(payload, activeTermId);
    }
  }, [
    namespace,
    state.departments,
    state.sections,
    state.subjects,
    state.faculty,
    state.timetables,
    state.rooms,
    state.breaks,
    state.teachingAllotments,
    state.fixedSessions,
    state.electiveGroups,
    state.activeDepartmentId,
    state.activeTimetableId,
    state.generationSettingsOverrides,
    state.collegeDetails,
  ]);

  // Flush any pending queue on tab unload or backgrounding
  useEffect(() => {
    const handleFlush = () => {
      if (pendingPayloadRef.current && activeStorageNamespace !== 'anonymous') {
        const next = pendingPayloadRef.current;
        pendingPayloadRef.current = null;
        void saveCloudWorkspace(next.payload, next.termId);
      }
    };

    window.addEventListener('beforeunload', handleFlush);
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') handleFlush();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.removeEventListener('beforeunload', handleFlush);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  return isWorkspaceReady;
}

async function fetchCloudWorkspaceWithRetry(termId: string) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const workspace = await fetchCloudWorkspace(termId);
    if (workspace) return workspace;
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 400 : 1_000));
    }
  }
  return null;
}

function getStoredCreatedAt(): string | null {
  try {
    const raw = getStorageService().load();
    return raw.workspace?.createdAt ?? null;
  } catch {
    return null;
  }
}

/**
 * Immediately persist the current workspace to Local Storage and Neon Postgres,
 * bypassing debounce.
 */
export async function flushPersistence(
  options: { allowEmptyWorkspace?: boolean } = {},
): Promise<{ ok: boolean; error?: string }> {
  const state = useWorkspaceStore.getState();
  const service = getStorageService();

  const payload = {
    departments: state.departments,
    sections: state.sections,
    subjects: state.subjects,
    faculty: state.faculty,
    timetables: state.timetables,
    rooms: state.rooms,
    breaks: state.breaks,
    teachingAllotments: state.teachingAllotments,
    fixedSessions: state.fixedSessions,
    electiveGroups: state.electiveGroups,
    activeDepartmentId: state.activeDepartmentId,
    activeTimetableId: state.activeTimetableId,
    generationSettingsOverrides: state.generationSettingsOverrides,
    collegeDetails: state.collegeDetails,
  };

  try {
    service.save(payload, (getStoredCreatedAt() as string | null) ?? undefined);
  } catch {
    state.setPersistenceStatus('ERROR');
    return { ok: false, error: 'Could not write the workspace to local storage.' };
  }

  if (activeStorageNamespace !== 'anonymous') {
    const activeTermId = getActiveTermId();
    state.setPersistenceStatus('SAVING');
    const res = await saveCloudWorkspace(
      payload,
      activeTermId,
      options.allowEmptyWorkspace === true,
    );
    state.setPersistenceStatus(res.ok ? 'SAVED' : 'ERROR');
    return res;
  }
  state.setPersistenceStatus('SAVED');
  return { ok: true };
}

export type { PersistedWorkspace };
