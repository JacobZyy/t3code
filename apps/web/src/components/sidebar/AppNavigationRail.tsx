import { useLocation, useNavigate } from "@tanstack/react-router";
import { GitForkIcon, HomeIcon } from "lucide-react";
import { memo, useEffect } from "react";

import { cn } from "~/lib/utils";
import { EMPTY_OVERVIEW_COUNTS, resolveRailIndicatorTone } from "../jtao/format";
import { useJtaoOverview } from "../jtao/jtaoStore";
import {
  isJtaoPath,
  readLastHomeHref,
  readLastJtaoHref,
  readLastJtaoSessionProjectKey,
  rememberHomeHref,
  rememberJtaoHref,
  rememberLastJtaoSessionProjectKey,
} from "../jtao/routeState";
import { useActiveSessionRepoContext } from "../jtao/useT3JtaoBridge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { getAppModalReturnHref, isAppModalPage } from "./mainAppLocation";

export type AppSidebarMode = "home" | "jtao";

export function useAppSidebarMode(): AppSidebarMode {
  const location = useLocation({
    select: (loc) => ({ pathname: loc.pathname, href: loc.href }),
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers last visited route href per sidebar mode across navigation
  useEffect(() => {
    if (isAppModalPage(location.pathname)) return;
    if (isJtaoPath(location.pathname)) {
      rememberJtaoHref(location.href);
    } else {
      rememberHomeHref(location.href);
    }
  }, [location.href, location.pathname]);

  if (isAppModalPage(location.pathname)) {
    const returnHref = getAppModalReturnHref();
    if (returnHref && isJtaoPath(returnHref.split(/[?#]/, 1)[0] ?? "")) {
      return "jtao";
    }
    return "home";
  }

  return isJtaoPath(location.pathname) ? "jtao" : "home";
}

function jtaoDotClass(tone: "blocked" | "warning" | "running" | "waiting"): string {
  switch (tone) {
    case "blocked":
      return "bg-destructive";
    case "warning":
      return "bg-warning";
    case "running":
      return "bg-primary";
    case "waiting":
      return "bg-info";
  }
}

function buildJtaoTooltip(counts: typeof EMPTY_OVERVIEW_COUNTS, connection: string): string {
  if (connection === "unavailable") return "jtao 工单（服务未就绪）";
  const parts: string[] = [];
  if (counts.running > 0) parts.push(`执行中 ${counts.running}`);
  if (counts.blocked > 0) parts.push(`阻塞 ${counts.blocked}`);
  if (counts.mergePending > 0) parts.push(`待合入 ${counts.mergePending}`);
  if (counts.waiting > 0) parts.push(`等待 ${counts.waiting}`);
  if (parts.length > 0) return `jtao 工单 · ${parts.join(" · ")}`;
  if (counts.total > 0) return `jtao 工单（共 ${counts.total} 单）`;
  return "jtao 工单";
}

export const AppNavigationRail = memo(function AppNavigationRail(props: {
  readonly mode: AppSidebarMode;
}) {
  const navigate = useNavigate();
  const { snapshot, connection } = useJtaoOverview({ eager: props.mode === "jtao" });
  const sessionContext = useActiveSessionRepoContext([]);
  const counts = snapshot?.counts ?? EMPTY_OVERVIEW_COUNTS;
  const indicatorTone = resolveRailIndicatorTone(counts);
  const jtaoTooltip = buildJtaoTooltip(counts, connection);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs last seen session project key when jtao rail tab is active
  useEffect(() => {
    if (props.mode === "jtao") {
      rememberLastJtaoSessionProjectKey(sessionContext.projectKey);
    }
  }, [props.mode, sessionContext.projectKey]);

  const handleSelectHome = () => {
    if (props.mode === "home") return;
    void navigate({ href: readLastHomeHref() });
  };

  const handleSelectJtao = () => {
    if (props.mode === "jtao") {
      // Clicking the active jtao icon returns to the kanban overview.
      void navigate({ to: "/jtao" });
      return;
    }
    const prevProjectKey = readLastJtaoSessionProjectKey();
    const currentProjectKey = sessionContext.projectKey;
    rememberLastJtaoSessionProjectKey(currentProjectKey);
    if (currentProjectKey && currentProjectKey !== prevProjectKey) {
      void navigate({ to: "/jtao" });
      return;
    }
    void navigate({ href: readLastJtaoHref() });
  };

  const connectionDotClass =
    connection === "live"
      ? "bg-success"
      : connection === "unavailable"
        ? "bg-muted-foreground/35"
        : connection === "error"
          ? "bg-destructive"
          : connection === "connecting"
            ? "bg-warning animate-pulse"
            : "bg-muted-foreground/30";

  const connectionLabel =
    connection === "live"
      ? "jtao 实时同步中"
      : connection === "connecting"
        ? "jtao 连接中…"
        : connection === "error"
          ? "jtao 断线重连中…"
          : connection === "unavailable"
            ? "jtao 服务未就绪"
            : "jtao 待机（点击图标连接）";

  return (
    <div
      data-slot="app-navigation-rail"
      aria-label="主视图切换"
      className="flex w-12 shrink-0 flex-col items-center border-r border-sidebar-border/70 bg-sidebar-control-surface/30 px-1.5 pt-1.5 pb-2.5 select-none"
    >
      <div className="flex flex-col items-center gap-1.5">
        <SharedTooltipTrigger
          side="right"
          label="会话（Home）"
          render={
            <button
              type="button"
              data-testid="nav-rail-home"
              aria-label="会话（Home）"
              aria-pressed={props.mode === "home"}
              onClick={handleSelectHome}
              className={cn(
                "relative flex size-9 cursor-pointer items-center justify-center rounded-lg transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                props.mode === "home"
                  ? "bg-sidebar-row-active text-sidebar-foreground shadow-2xs ring-1 ring-inset ring-sidebar-border/75"
                  : "text-(--sidebar-icon-color) hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              )}
            />
          }
        >
          <HomeIcon className="size-[18px]" strokeWidth={props.mode === "home" ? 2.1 : 1.75} />
        </SharedTooltipTrigger>

        <SharedTooltipTrigger
          side="right"
          label={jtaoTooltip}
          render={
            <button
              type="button"
              data-testid="nav-rail-jtao"
              aria-label="jtao 工单"
              aria-pressed={props.mode === "jtao"}
              onClick={handleSelectJtao}
              className={cn(
                "relative flex size-9 cursor-pointer items-center justify-center rounded-lg transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                props.mode === "jtao"
                  ? "bg-sidebar-row-active text-sidebar-foreground shadow-2xs ring-1 ring-inset ring-sidebar-border/75"
                  : "text-(--sidebar-icon-color) hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              )}
            />
          }
        >
          <GitForkIcon className="size-[18px]" strokeWidth={props.mode === "jtao" ? 2.1 : 1.75} />
          {indicatorTone ? (
            <span
              aria-hidden
              className="pointer-events-none absolute top-1.5 right-1.5 inline-flex size-2 items-center justify-center"
            >
              {indicatorTone === "running" ? (
                <span
                  className={cn(
                    "absolute inset-0 rounded-full opacity-75 animate-ping",
                    jtaoDotClass(indicatorTone),
                  )}
                />
              ) : null}
              <span
                className={cn(
                  "relative size-2 rounded-full ring-2 ring-sidebar",
                  jtaoDotClass(indicatorTone),
                )}
              />
            </span>
          ) : null}
        </SharedTooltipTrigger>
      </div>

      <div className="mt-auto flex flex-col items-center gap-2 pt-2">
        <SharedTooltipTrigger
          side="right"
          label={connectionLabel}
          render={
            <span
              role="status"
              aria-label={connectionLabel}
              className="flex size-7 items-center justify-center rounded-md"
            />
          }
        >
          <span className={cn("size-2 rounded-full", connectionDotClass)} />
        </SharedTooltipTrigger>
      </div>
    </div>
  );
});
