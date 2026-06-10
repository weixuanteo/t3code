/**
 * Client-side registry of terminal threads.
 *
 * A terminal thread is a sidebar entry that opens a full-page terminal session
 * in a project's directory — no chat. The backend terminal manager keys PTY
 * sessions by an arbitrary thread id, so terminal threads never touch the
 * event-sourced orchestration thread model; this persisted store is the sole
 * source of truth for which terminal threads exist.
 */

import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime";
import {
  ThreadId,
  type EnvironmentId,
  type ProjectId,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { readEnvironmentApi } from "./environmentApi";
import { randomUUID } from "./lib/utils";
import { resolveStorage } from "./lib/storage";
import { useTerminalUiStateStore } from "./terminalUiStateStore";

const TERMINAL_THREADS_STORAGE_KEY = "t3code:terminal-threads:v1";

/** Distinguishes terminal-thread ids from orchestration thread ids in terminal session keys. */
const TERMINAL_THREAD_ID_PREFIX = "term-thread-";

export interface TerminalThread {
  id: ThreadId;
  environmentId: EnvironmentId;
  projectId: ProjectId;
  title: string;
  createdAt: string;
}

export function newTerminalThreadId(): ThreadId {
  return ThreadId.make(`${TERMINAL_THREAD_ID_PREFIX}${randomUUID()}`);
}

export function terminalThreadRef(thread: TerminalThread): ScopedThreadRef {
  return scopeThreadRef(thread.environmentId, thread.id);
}

function isTerminalThread(value: unknown): value is TerminalThread {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Partial<TerminalThread>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.startsWith(TERMINAL_THREAD_ID_PREFIX) &&
    typeof candidate.environmentId === "string" &&
    candidate.environmentId.length > 0 &&
    typeof candidate.projectId === "string" &&
    candidate.projectId.length > 0 &&
    typeof candidate.title === "string" &&
    typeof candidate.createdAt === "string"
  );
}

interface PersistedTerminalThreadsState {
  terminalThreadsByKey?: Record<string, TerminalThread>;
}

export function migratePersistedTerminalThreadsState(
  persistedState: unknown,
  _version: number,
): PersistedTerminalThreadsState {
  if (!persistedState || typeof persistedState !== "object") {
    return { terminalThreadsByKey: {} };
  }
  const candidate = persistedState as PersistedTerminalThreadsState;
  const terminalThreadsByKey = Object.fromEntries(
    Object.entries(candidate.terminalThreadsByKey ?? {}).filter(
      ([key, thread]) => parseScopedThreadKey(key) !== null && isTerminalThread(thread),
    ),
  );
  return { terminalThreadsByKey };
}

interface TerminalThreadsStoreState {
  terminalThreadsByKey: Record<string, TerminalThread>;
  addTerminalThread: (thread: TerminalThread) => void;
  renameTerminalThread: (ref: ScopedThreadRef, title: string) => void;
  removeTerminalThread: (ref: ScopedThreadRef) => void;
  removeTerminalThreadsByKeys: (keys: ReadonlyArray<string>) => void;
}

export const useTerminalThreadsStore = create<TerminalThreadsStoreState>()(
  persist(
    (set) => ({
      terminalThreadsByKey: {},
      addTerminalThread: (thread) =>
        set((state) => ({
          terminalThreadsByKey: {
            ...state.terminalThreadsByKey,
            [scopedThreadKey(terminalThreadRef(thread))]: thread,
          },
        })),
      renameTerminalThread: (ref, title) =>
        set((state) => {
          const key = scopedThreadKey(ref);
          const thread = state.terminalThreadsByKey[key];
          const trimmedTitle = title.trim();
          if (!thread || trimmedTitle.length === 0 || thread.title === trimmedTitle) {
            return state;
          }
          return {
            terminalThreadsByKey: {
              ...state.terminalThreadsByKey,
              [key]: { ...thread, title: trimmedTitle },
            },
          };
        }),
      removeTerminalThread: (ref) =>
        set((state) => {
          const key = scopedThreadKey(ref);
          if (state.terminalThreadsByKey[key] === undefined) {
            return state;
          }
          const { [key]: _removed, ...rest } = state.terminalThreadsByKey;
          return { terminalThreadsByKey: rest };
        }),
      removeTerminalThreadsByKeys: (keys) =>
        set((state) => {
          const staleKeys = keys.filter((key) => state.terminalThreadsByKey[key] !== undefined);
          if (staleKeys.length === 0) {
            return state;
          }
          const next = { ...state.terminalThreadsByKey };
          for (const key of staleKeys) {
            delete next[key];
          }
          return { terminalThreadsByKey: next };
        }),
    }),
    {
      name: TERMINAL_THREADS_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      migrate: migratePersistedTerminalThreadsState,
      partialize: (state) => ({ terminalThreadsByKey: state.terminalThreadsByKey }),
    },
  ),
);

export function selectTerminalThreadByRef(
  terminalThreadsByKey: Record<string, TerminalThread>,
  ref: ScopedThreadRef | null | undefined,
): TerminalThread | undefined {
  if (!ref) {
    return undefined;
  }
  return terminalThreadsByKey[scopedThreadKey(ref)];
}

export function selectTerminalThreadsForProjectRefs(
  terminalThreadsByKey: Record<string, TerminalThread>,
  projectRefs: ReadonlyArray<ScopedProjectRef>,
): TerminalThread[] {
  return Object.values(terminalThreadsByKey)
    .filter((thread) =>
      projectRefs.some(
        (ref) => ref.environmentId === thread.environmentId && ref.projectId === thread.projectId,
      ),
    )
    .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export function listTerminalThreadKeys(): string[] {
  return Object.keys(useTerminalThreadsStore.getState().terminalThreadsByKey);
}

export function createTerminalThread(
  projectRef: ScopedProjectRef,
  options?: { title?: string },
): TerminalThread {
  const thread: TerminalThread = {
    id: newTerminalThreadId(),
    environmentId: projectRef.environmentId,
    projectId: projectRef.projectId,
    title: options?.title?.trim() || "Terminal",
    createdAt: new Date().toISOString(),
  };
  useTerminalThreadsStore.getState().addTerminalThread(thread);
  return thread;
}

/**
 * Delete a terminal thread: kill every backend PTY session (and its persisted
 * history), drop the drawer UI state, and remove the registry entry.
 */
export function deleteTerminalThread(ref: ScopedThreadRef): void {
  const api = readEnvironmentApi(ref.environmentId);
  void api?.terminal.close({ threadId: ref.threadId, deleteHistory: true }).catch(() => undefined);
  useTerminalUiStateStore.getState().removeTerminalUiState(ref);
  useTerminalThreadsStore.getState().removeTerminalThread(ref);
}
