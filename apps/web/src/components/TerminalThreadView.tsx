import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { projectScriptCwd, projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import { nextTerminalId, resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabels";
import { useNavigate } from "@tanstack/react-router";
import { TerminalSquare, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { readEnvironmentApi } from "../environmentApi";
import { isElectron } from "../env";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../keybindings";
import { isTerminalFocused } from "../lib/terminalFocus";
import { readLocalApi } from "../localApi";
import { cn } from "../lib/utils";
import { useServerKeybindings } from "../rpc/serverState";
import { useStore } from "../store";
import { createProjectSelectorByRef } from "../storeSelectors";
import { useKnownTerminalSessions } from "../terminalSessionState";
import {
  deleteTerminalThread,
  selectTerminalThreadByRef,
  useTerminalThreadsStore,
} from "../terminalThreadsStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import ThreadTerminalDrawer from "./ThreadTerminalDrawer";
import { ProjectFavicon } from "./ProjectFavicon";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { SidebarTrigger } from "~/components/ui/sidebar";

interface TerminalThreadViewProps {
  environmentId: EnvironmentId;
  terminalThreadId: ThreadId;
}

/** Same terminal ids (order ignored) — avoids reconcile when only server session ordering differs. */
function terminalIdListsEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  if (left.length === 0) {
    return true;
  }
  const sortedLeft = left.toSorted((a, b) => a.localeCompare(b));
  const sortedRight = right.toSorted((a, b) => a.localeCompare(b));
  for (let index = 0; index < sortedLeft.length; index += 1) {
    if (sortedLeft[index] !== sortedRight[index]) {
      return false;
    }
  }
  return true;
}

/**
 * Server knows about fewer sessions than the client, but every server id still exists locally.
 * Typical right after `terminal.open`: known-session list lags; reconciling would drop the new id
 * and later re-add it as a separate group (no split layout).
 */
function serverTerminalIdsStrictSubsetOfClient(
  serverIds: readonly string[],
  clientIds: readonly string[],
): boolean {
  if (serverIds.length >= clientIds.length || clientIds.length === 0) {
    return false;
  }
  const clientSet = new Set(clientIds);
  for (const id of serverIds) {
    if (!clientSet.has(id)) {
      return false;
    }
  }
  return true;
}

const NOOP_ADD_TERMINAL_CONTEXT = () => undefined;

export default function TerminalThreadView({
  environmentId,
  terminalThreadId,
}: TerminalThreadViewProps) {
  const navigate = useNavigate();
  const threadRef = useMemo(
    () => scopeThreadRef(environmentId, terminalThreadId),
    [environmentId, terminalThreadId],
  );
  const terminalThread = useTerminalThreadsStore((state) =>
    selectTerminalThreadByRef(state.terminalThreadsByKey, threadRef),
  );
  const projectRef = useMemo(
    () =>
      terminalThread
        ? scopeProjectRef(terminalThread.environmentId, terminalThread.projectId)
        : null,
    [terminalThread],
  );
  const project = useStore(useMemo(() => createProjectSelectorByRef(projectRef), [projectRef]));
  const keybindings = useServerKeybindings();
  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef),
  );
  const setTerminalOpen = useTerminalUiStateStore((state) => state.setTerminalOpen);
  const storeSplitTerminal = useTerminalUiStateStore((state) => state.splitTerminal);
  const storeNewTerminal = useTerminalUiStateStore((state) => state.newTerminal);
  const storeSetActiveTerminal = useTerminalUiStateStore((state) => state.setActiveTerminal);
  const storeCloseTerminal = useTerminalUiStateStore((state) => state.closeTerminal);
  const reconcileTerminalIds = useTerminalUiStateStore((state) => state.reconcileTerminalIds);
  const [focusRequestId, setFocusRequestId] = useState(0);

  const knownTerminalSessions = useKnownTerminalSessions({
    environmentId,
    threadId: terminalThreadId,
  });
  const terminalLabelsById = useMemo(() => {
    const next = new Map<string, string>();
    for (const session of knownTerminalSessions) {
      next.set(
        session.target.terminalId,
        resolveTerminalSessionLabel(session.target.terminalId, session.state.summary),
      );
    }
    return next;
  }, [knownTerminalSessions]);
  const serverOrderedTerminalIds = useMemo(
    () => knownTerminalSessions.map((session) => session.target.terminalId),
    [knownTerminalSessions],
  );

  const cwd = useMemo(
    () =>
      project
        ? projectScriptCwd({ project: { cwd: project.cwd }, worktreePath: null })
        : null,
    [project],
  );
  const runtimeEnv = useMemo(
    () =>
      project
        ? projectScriptRuntimeEnv({ project: { cwd: project.cwd }, worktreePath: null })
        : {},
    [project],
  );

  // The view is the terminal — keep the drawer state open and seed the first
  // session so attaching spawns the shell in the project directory.
  useEffect(() => {
    if (!terminalThread || !project) {
      return;
    }
    if (!terminalUiState.terminalOpen || terminalUiState.terminalIds.length === 0) {
      setTerminalOpen(threadRef, true);
    }
  }, [
    project,
    setTerminalOpen,
    terminalThread,
    terminalUiState.terminalIds.length,
    terminalUiState.terminalOpen,
    threadRef,
  ]);

  const bumpFocusRequestId = useCallback(() => {
    setFocusRequestId((value) => value + 1);
  }, []);

  const openTerminalSession = useCallback(
    (terminalId: string) => {
      const api = readEnvironmentApi(environmentId);
      if (!api || !cwd) {
        return;
      }
      void api.terminal
        .open({ threadId: terminalThreadId, terminalId, cwd, env: runtimeEnv })
        .catch(() => {
          // Opening failed; the tab is already in the store — user can retry or close it.
        });
    },
    [cwd, environmentId, runtimeEnv, terminalThreadId],
  );

  const splitTerminal = useCallback(() => {
    if (!cwd) {
      return;
    }
    const terminalId = nextTerminalId(serverOrderedTerminalIds);
    storeSplitTerminal(threadRef, terminalId);
    bumpFocusRequestId();
    openTerminalSession(terminalId);
  }, [bumpFocusRequestId, cwd, openTerminalSession, serverOrderedTerminalIds, storeSplitTerminal, threadRef]);

  const createNewTerminal = useCallback(() => {
    if (!cwd) {
      return;
    }
    const terminalId = nextTerminalId(serverOrderedTerminalIds);
    storeNewTerminal(threadRef, terminalId);
    bumpFocusRequestId();
    openTerminalSession(terminalId);
  }, [bumpFocusRequestId, cwd, openTerminalSession, serverOrderedTerminalIds, storeNewTerminal, threadRef]);

  const activateTerminal = useCallback(
    (terminalId: string) => {
      storeSetActiveTerminal(threadRef, terminalId);
      bumpFocusRequestId();
    },
    [bumpFocusRequestId, storeSetActiveTerminal, threadRef],
  );

  const closeTerminal = useCallback(
    (terminalId: string) => {
      const api = readEnvironmentApi(environmentId);
      if (!api) return;
      const isFinalTerminal = terminalUiState.terminalIds.length <= 1;
      void (async () => {
        if (isFinalTerminal) {
          await api.terminal
            .clear({ threadId: terminalThreadId, terminalId })
            .catch(() => undefined);
        }
        await api.terminal.close({ threadId: terminalThreadId, terminalId, deleteHistory: true });
      })().catch(() =>
        api.terminal
          .write({ threadId: terminalThreadId, terminalId, data: "exit\n" })
          .catch(() => undefined),
      );
      storeCloseTerminal(threadRef, terminalId);
      bumpFocusRequestId();
    },
    [
      bumpFocusRequestId,
      environmentId,
      storeCloseTerminal,
      terminalThreadId,
      terminalUiState.terminalIds,
      threadRef,
    ],
  );

  const deleteThread = useCallback(async () => {
    const localApi = readLocalApi();
    if (localApi) {
      const confirmed = await localApi.dialogs.confirm(
        "Delete this terminal thread?\nAll its terminal sessions will be closed.",
      );
      if (!confirmed) {
        return;
      }
    }
    deleteTerminalThread(threadRef);
    void navigate({ to: "/" });
  }, [navigate, threadRef]);

  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      if (useCommandPaletteStore.getState().open || event.defaultPrevented) {
        return;
      }
      const command = resolveShortcutCommand(event, keybindings, {
        context: { terminalFocus: isTerminalFocused(), terminalOpen: true },
      });
      if (!command) return;

      if (command === "terminal.split") {
        event.preventDefault();
        event.stopPropagation();
        splitTerminal();
        return;
      }
      if (command === "terminal.new") {
        event.preventDefault();
        event.stopPropagation();
        createNewTerminal();
        return;
      }
      if (command === "terminal.close") {
        event.preventDefault();
        event.stopPropagation();
        if (terminalUiState.activeTerminalId.length > 0) {
          closeTerminal(terminalUiState.activeTerminalId);
        }
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [
    closeTerminal,
    createNewTerminal,
    keybindings,
    splitTerminal,
    terminalUiState.activeTerminalId,
  ]);

  const terminalShortcutLabelOptions = useMemo(
    () => ({ context: { terminalFocus: false, terminalOpen: true } }),
    [],
  );
  const splitShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.split", terminalShortcutLabelOptions),
    [keybindings, terminalShortcutLabelOptions],
  );
  const newShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.new", terminalShortcutLabelOptions),
    [keybindings, terminalShortcutLabelOptions],
  );
  const closeShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.close", terminalShortcutLabelOptions),
    [keybindings, terminalShortcutLabelOptions],
  );

  useEffect(() => {
    if (terminalIdListsEqual(serverOrderedTerminalIds, terminalUiState.terminalIds)) {
      return;
    }
    if (
      serverTerminalIdsStrictSubsetOfClient(serverOrderedTerminalIds, terminalUiState.terminalIds)
    ) {
      return;
    }
    reconcileTerminalIds(threadRef, serverOrderedTerminalIds);
  }, [reconcileTerminalIds, serverOrderedTerminalIds, terminalUiState.terminalIds, threadRef]);

  if (!terminalThread) {
    return null;
  }

  const activeSessionLabel =
    terminalLabelsById.get(terminalUiState.activeTerminalId) ?? terminalThread.title;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
      <header
        className={cn(
          "border-b border-border",
          isElectron
            ? "drag-region flex h-[52px] items-center px-3 sm:px-5 wco:h-[env(titlebar-area-height)] wco:pr-[calc(100vw-env(titlebar-area-width)-env(titlebar-area-x)+1em)]"
            : "flex items-center pb-2 pl-[calc(env(safe-area-inset-left)+0.75rem)] pr-[calc(env(safe-area-inset-right)+0.75rem)] pt-2 sm:pb-3 sm:pl-[calc(env(safe-area-inset-left)+1.25rem)] sm:pr-[calc(env(safe-area-inset-right)+1.25rem)] sm:pt-3",
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <SidebarTrigger className="size-7 shrink-0 md:hidden" />
          <TerminalSquare className="size-4 shrink-0 text-muted-foreground/80" />
          <span className="truncate text-sm font-medium text-foreground/90">
            {activeSessionLabel}
          </span>
          {project ? (
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground/70">
              <ProjectFavicon
                environmentId={project.environmentId}
                cwd={project.cwd}
                className="size-3.5 shrink-0"
              />
              <span className="truncate">{project.name}</span>
              <span className="hidden truncate sm:inline">· {cwd}</span>
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          <Popover>
            <PopoverTrigger
              openOnHover
              render={
                <button
                  type="button"
                  className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  onClick={() => void deleteThread()}
                  aria-label="Delete terminal thread"
                />
              }
            >
              <Trash2 className="size-3.5" />
            </PopoverTrigger>
            <PopoverPopup
              tooltipStyle
              side="bottom"
              sideOffset={6}
              align="center"
              className="pointer-events-none select-none"
            >
              Delete terminal thread
            </PopoverPopup>
          </Popover>
        </div>
      </header>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {project && cwd ? (
          <ThreadTerminalDrawer
            threadRef={threadRef}
            threadId={terminalThreadId}
            cwd={cwd}
            worktreePath={null}
            runtimeEnv={runtimeEnv}
            variant="full"
            selectionActionEnabled={false}
            height={terminalUiState.terminalHeight}
            terminalIds={terminalUiState.terminalIds}
            activeTerminalId={terminalUiState.activeTerminalId}
            terminalGroups={terminalUiState.terminalGroups}
            activeTerminalGroupId={terminalUiState.activeTerminalGroupId}
            focusRequestId={focusRequestId + 1}
            onSplitTerminal={splitTerminal}
            onNewTerminal={createNewTerminal}
            splitShortcutLabel={splitShortcutLabel ?? undefined}
            newShortcutLabel={newShortcutLabel ?? undefined}
            closeShortcutLabel={closeShortcutLabel ?? undefined}
            keybindings={keybindings}
            onActiveTerminalChange={activateTerminal}
            onCloseTerminal={closeTerminal}
            onHeightChange={() => undefined}
            onAddTerminalContext={NOOP_ADD_TERMINAL_CONTEXT}
            terminalLabelsById={terminalLabelsById}
          />
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground">
            Connecting to project…
          </div>
        )}
      </div>
    </div>
  );
}
