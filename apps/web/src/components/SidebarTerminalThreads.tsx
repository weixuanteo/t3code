import { scopedThreadKey } from "@t3tools/client-runtime";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabels";
import { useNavigate, useParams } from "@tanstack/react-router";
import { TerminalSquare, XIcon } from "lucide-react";
import { memo, useCallback, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useKnownTerminalSessions } from "../terminalSessionState";
import {
  deleteTerminalThread,
  selectTerminalThreadsForProjectRefs,
  terminalThreadRef,
  useTerminalThreadsStore,
  type TerminalThread,
} from "../terminalThreadsStore";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, useSidebar } from "./ui/sidebar";

function useActiveTerminalThreadKey(): string | null {
  const params = useParams({ strict: false }) as Partial<
    Record<"environmentId" | "terminalThreadId", string>
  >;
  if (!params.environmentId || !params.terminalThreadId) {
    return null;
  }
  return `${params.environmentId}:${params.terminalThreadId}`;
}

const SidebarTerminalThreadRow = memo(function SidebarTerminalThreadRow(props: {
  thread: TerminalThread;
  isActive: boolean;
}) {
  const { thread, isActive } = props;
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const threadRef = useMemo(() => terminalThreadRef(thread), [thread]);
  const knownTerminalSessions = useKnownTerminalSessions({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const primarySession = knownTerminalSessions[0] ?? null;
  const label = primarySession
    ? resolveTerminalSessionLabel(primarySession.target.terminalId, primarySession.state.summary)
    : thread.title;
  const isRunning = knownTerminalSessions.some(
    (session) => session.state.summary?.status === "running",
  );

  const openTerminalThread = useCallback(() => {
    if (isMobile) {
      setOpenMobile(false);
    }
    void navigate({
      to: "/terminal/$environmentId/$terminalThreadId",
      params: { environmentId: thread.environmentId, terminalThreadId: thread.id },
    });
  }, [isMobile, navigate, setOpenMobile, thread.environmentId, thread.id]);

  const removeTerminalThread = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      handleDeleteTerminalThread({ threadRef, isActive, navigateHome: () => navigate({ to: "/" }) });
    },
    [isActive, navigate, threadRef],
  );

  return (
    <SidebarMenuSubItem className="w-full" data-thread-selection-safe>
      <SidebarMenuSubButton
        render={<div role="button" tabIndex={0} />}
        size="sm"
        isActive={isActive}
        data-testid={`terminal-thread-row-${thread.id}`}
        className="group/terminal-thread relative isolate w-full"
        onClick={openTerminalThread}
        onKeyDown={(event: React.KeyboardEvent) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openTerminalThread();
          }
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          <TerminalSquare
            className={`size-3 shrink-0 ${isRunning ? "text-emerald-500" : "text-muted-foreground/70"}`}
          />
          <span className="min-w-0 flex-1 truncate text-xs">{label}</span>
        </div>
        <div className="ml-auto flex shrink-0 items-center">
          <Popover>
            <PopoverTrigger
              openOnHover
              render={
                <button
                  type="button"
                  data-thread-selection-safe
                  aria-label={`Delete terminal thread ${label}`}
                  className="inline-flex size-4 items-center justify-center rounded text-muted-foreground opacity-0 transition hover:bg-accent hover:text-foreground group-hover/terminal-thread:opacity-100 focus-visible:opacity-100"
                  onClick={removeTerminalThread}
                />
              }
            >
              <XIcon className="size-2.5" />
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
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  );
});

function handleDeleteTerminalThread(input: {
  threadRef: ScopedThreadRef;
  isActive: boolean;
  navigateHome: () => Promise<void>;
}): void {
  deleteTerminalThread(input.threadRef);
  if (input.isActive) {
    void input.navigateHome();
  }
}

export const SidebarTerminalThreadList = memo(function SidebarTerminalThreadList(props: {
  projectRefs: ReadonlyArray<ScopedProjectRef>;
  visible: boolean;
}) {
  const { projectRefs, visible } = props;
  const terminalThreads = useTerminalThreadsStore(
    useShallow((state) => selectTerminalThreadsForProjectRefs(state.terminalThreadsByKey, projectRefs)),
  );
  const activeTerminalThreadKey = useActiveTerminalThreadKey();

  if (!visible || terminalThreads.length === 0) {
    return null;
  }

  return (
    <SidebarMenuSub className="mx-0.5 my-0 w-full translate-x-0 gap-0.5 overflow-hidden px-1 py-0 sm:mx-1 sm:px-1.5">
      {terminalThreads.map((thread) => {
        const threadKey = scopedThreadKey(terminalThreadRef(thread));
        return (
          <SidebarTerminalThreadRow
            key={threadKey}
            thread={thread}
            isActive={activeTerminalThreadKey === threadKey}
          />
        );
      })}
    </SidebarMenuSub>
  );
});
