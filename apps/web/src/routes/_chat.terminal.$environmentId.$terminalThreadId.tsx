import { scopeThreadRef } from "@t3tools/client-runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo } from "react";

import TerminalThreadView from "../components/TerminalThreadView";
import { selectTerminalThreadByRef, useTerminalThreadsStore } from "../terminalThreadsStore";
import { SidebarInset } from "~/components/ui/sidebar";

function TerminalThreadRouteView() {
  const navigate = useNavigate();
  const { environmentId, terminalThreadId } = Route.useParams();
  const threadRef = useMemo(
    () =>
      scopeThreadRef(environmentId as EnvironmentId, terminalThreadId as ThreadId),
    [environmentId, terminalThreadId],
  );
  const terminalThreadExists = useTerminalThreadsStore(
    (state) => selectTerminalThreadByRef(state.terminalThreadsByKey, threadRef) !== undefined,
  );

  useEffect(() => {
    if (!terminalThreadExists) {
      void navigate({ to: "/", replace: true });
    }
  }, [navigate, terminalThreadExists]);

  if (!terminalThreadExists) {
    return null;
  }

  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground md:h-dvh">
      <TerminalThreadView
        environmentId={threadRef.environmentId}
        terminalThreadId={threadRef.threadId}
      />
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/terminal/$environmentId/$terminalThreadId")({
  component: TerminalThreadRouteView,
});
