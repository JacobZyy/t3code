import { useAtomValue } from "@effect/atom-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ChartNoAxesColumnIcon,
  SettingsIcon,
  BotIcon,
  BugIcon,
  GitForkIcon,
  HomeIcon,
  type LucideIcon,
} from "lucide-react";
import { memo, useEffect, type ReactNode } from "react";

import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { hasMcpFailuresAtom } from "../../state/presentation";
import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { IssueGlyph } from "../issue/issuePresentation";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { cn } from "~/lib/utils";
import {
  isAssistantPath,
  readLastAssistantHref,
  rememberAssistantHref,
} from "../assistant/routeState";
import { useBugOverview } from "../jtao/bugStore";
import { EMPTY_OVERVIEW_COUNTS, resolveRailIndicatorTone } from "../jtao/format";
import { useJtaoOverview } from "../jtao/jtaoStore";
import {
  isBugsLocation,
  isJtaoPath,
  parseAppHref,
  parseJtaoRouteSearch,
  readLastBugsHref,
  readLastHomeHref,
  readLastJtaoHref,
  readLastJtaoSessionProjectKey,
  rememberBugsHref,
  rememberHomeHref,
  rememberJtaoHref,
  rememberLastJtaoSessionProjectKey,
} from "../jtao/routeState";
import { useActiveSessionRepoContext } from "../jtao/useT3JtaoBridge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import { unscopedSettingsSearch, getAppModalReturnHref, isAppModalPage } from "./mainAppLocation";

import { RailAccount } from "./RailAccount";

export type AppSidebarMode = "home" | "assistant" | "jtao" | "bugs";

const rememberSidebarHref = {
  home: rememberHomeHref,
  assistant: rememberAssistantHref,
  jtao: rememberJtaoHref,
  bugs: rememberBugsHref,
};

function resolveSidebarMode(pathname: string, searchStr: string): AppSidebarMode {
  if (isAssistantPath(pathname)) return "assistant";
  if (isBugsLocation(pathname, searchStr)) return "bugs";
  return isJtaoPath(pathname) ? "jtao" : "home";
}

export function useAppSidebarMode(): AppSidebarMode {
  const { href, pathname, searchStr } = useLocation({
    select: (loc) => ({ pathname: loc.pathname, href: loc.href, searchStr: loc.searchStr }),
  });
  const isModal = isAppModalPage(pathname);
  const activeLocation = isModal
    ? parseAppHref(getAppModalReturnHref() ?? "/assistant")
    : { pathname, searchStr };
  const mode = resolveSidebarMode(activeLocation.pathname, activeLocation.searchStr);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers last visited route href per sidebar mode across navigation
  useEffect(() => {
    if (!isModal) rememberSidebarHref[mode](href);
  }, [href, isModal, mode]);

  return mode;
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

function buildJtaoTooltip(
  counts: typeof EMPTY_OVERVIEW_COUNTS,
  connection: string,
  gt: ReturnType<typeof useGT>,
): string {
  if (connection === "unavailable") return gt`jtao work items (service unavailable)`;
  const parts: string[] = [];
  if (counts.running > 0) parts.push(gt`Running · ${{ count: counts.running }}`);
  if (counts.blocked > 0) parts.push(gt`Blocked · ${{ count: counts.blocked }}`);
  if (counts.mergePending > 0) parts.push(gt`Pending merge · ${{ count: counts.mergePending }}`);
  if (counts.waiting > 0) parts.push(gt`Waiting · ${{ count: counts.waiting }}`);
  if (parts.length > 0) return gt`jtao work items · ${{ summary: parts.join(" · ") }}`;
  if (counts.total > 0) return gt`jtao work items · Total ${{ total: counts.total }}`;
  return gt`jtao work items`;
}

function RailUtilities() {
  const gt = useGT();
  const navigate = useNavigate();
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesSupported = useIssuesSupported();
  const [hiddenEntries] = useHiddenNavigationEntries();

  return (
    <>
      {pullRequestsSupported && !hiddenEntries.includes("pullRequests") && (
        <RailButton
          item="pull-requests"
          label={gt`Pull requests`}
          icon={PullRequestGlyph.pullRequest}
          onClick={() =>
            void navigate({ to: "/pull-requests", search: readPullRequestListPreferences() })
          }
        />
      )}
      {issuesSupported && !hiddenEntries.includes("issues") && (
        <RailButton
          item="issues"
          label={gt({ context: "sidebar link to the list of issues" })`Issues`}
          icon={IssueGlyph.issue}
          onClick={() => void navigate({ to: "/issues", search: readIssueListPreferences() })}
        />
      )}
      {!hiddenEntries.includes("usage") && (
        <RailButton
          item="usage"
          label={gt`Usage`}
          icon={ChartNoAxesColumnIcon}
          onClick={() => void navigate({ to: "/usage" })}
        />
      )}
      <RailButton
        item="settings"
        label={gt`Settings`}
        icon={SettingsIcon}
        onClick={() => void navigate({ to: "/settings", search: unscopedSettingsSearch })}
      >
        {hasMcpFailures && (
          <span
            aria-hidden
            className="absolute right-1 top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
          />
        )}
      </RailButton>
    </>
  );
}

function RailButton({
  item,
  label,
  tooltip = label,
  active,
  icon: Icon,
  onClick,
  children,
}: {
  readonly item: AppSidebarMode | "pull-requests" | "issues" | "usage" | "settings";
  readonly label: string;
  readonly tooltip?: string;
  readonly active?: boolean;
  readonly icon: LucideIcon;
  readonly onClick: () => void;
  readonly children?: ReactNode;
}) {
  const { isMobile, setOpenMobile } = useSidebarMobile();
  return (
    <SharedTooltipTrigger
      side="right"
      label={tooltip}
      render={
        <button
          type="button"
          data-testid={`nav-rail-${item}`}
          aria-label={label}
          aria-pressed={active}
          onClick={() => {
            if (isMobile) setOpenMobile(false);
            onClick();
          }}
          className={cn(
            "relative flex size-9 cursor-pointer items-center justify-center rounded-lg transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            active
              ? "bg-sidebar-row-active text-sidebar-foreground shadow-2xs ring-1 ring-inset ring-sidebar-border/75"
              : "text-(--sidebar-icon-color) hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
          )}
        />
      }
    >
      <Icon className="size-[18px]" strokeWidth={active ? 2.1 : 1.75} aria-hidden />
      {children}
    </SharedTooltipTrigger>
  );
}

export const AppNavigationRail = memo(function AppNavigationRail(props: {
  readonly mode: AppSidebarMode;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { snapshot, connection } = useJtaoOverview({ eager: props.mode === "jtao" });
  const bugs = useBugOverview();
  const sessionContext = useActiveSessionRepoContext();
  const counts = snapshot?.counts ?? EMPTY_OVERVIEW_COUNTS;
  const indicatorTone = resolveRailIndicatorTone(counts);
  const jtaoTooltip = buildJtaoTooltip(counts, connection, gt);
  const bugLabel = gt`Feishu Bug Governance`;
  const bugCounts = bugs.snapshot?.counts;
  const bugTooltip = bugCounts
    ? gt`Feishu Bug Governance · Total ${{ total: bugCounts.total - (bugCounts.assistOnly ?? 0) }} · Needs my input ${{ needsHuman: bugCounts.needsHuman }} · Awaiting my retest ${{ pendingVerify: bugCounts.pendingVerify }}`
    : bugLabel;
  const bugsNeedInput = (bugCounts?.needsHuman ?? 0) > 0;
  const bugsNeedRetest = (bugCounts?.pendingVerify ?? 0) > 0;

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
      void navigate({ to: "/jtao", search: {} });
      return;
    }
    const prevProjectKey = readLastJtaoSessionProjectKey();
    const currentProjectKey = sessionContext.projectKey;
    rememberLastJtaoSessionProjectKey(currentProjectKey);
    if (currentProjectKey && currentProjectKey !== prevProjectKey) {
      void navigate({ to: "/jtao", search: {} });
      return;
    }
    void navigate({ href: readLastJtaoHref() });
  };

  const handleSelectBugs = () => {
    if (props.mode === "bugs") {
      void navigate({
        to: "/jtao",
        search: (previous) => ({ mode: "bugs", story: parseJtaoRouteSearch(previous).story }),
      });
      return;
    }
    void navigate({ href: readLastBugsHref() });
  };

  return (
    <div
      data-slot="app-navigation-rail"
      role="group"
      aria-label={gt`Switch main views`}
      className="flex w-12 shrink-0 overflow-y-auto [scrollbar-width:none] flex-col items-center border-r border-sidebar-border/70 bg-sidebar-control-surface/30 px-1.5 pt-1.5 pb-2.5 select-none"
    >
      <div className="flex shrink-0 flex-col items-center gap-1.5">
        <RailButton
          item="assistant"
          label={gt`Assistant`}
          active={props.mode === "assistant"}
          icon={BotIcon}
          onClick={() => {
            if (props.mode !== "assistant") void navigate({ href: readLastAssistantHref() });
          }}
        />

        <RailButton
          item="jtao"
          label={gt`jtao work items`}
          tooltip={jtaoTooltip}
          active={props.mode === "jtao"}
          icon={GitForkIcon}
          onClick={handleSelectJtao}
        >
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
        </RailButton>

        <RailButton
          item="bugs"
          label={bugLabel}
          tooltip={bugTooltip}
          active={props.mode === "bugs"}
          icon={BugIcon}
          onClick={handleSelectBugs}
        >
          {(bugsNeedInput || bugsNeedRetest) && (
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute top-1.5 right-1.5 size-2 rounded-full ring-2 ring-sidebar",
                bugsNeedInput ? "bg-destructive" : "bg-warning",
              )}
            />
          )}
        </RailButton>
      </div>

      <div className="mt-auto flex shrink-0 flex-col items-center gap-1.5 pt-2">
        <RailButton
          item="home"
          label={gt`Sessions (Home)`}
          active={props.mode === "home"}
          icon={HomeIcon}
          onClick={handleSelectHome}
        />
        <div className="my-0.5 h-px w-6 bg-sidebar-border" />
        <RailUtilities />
        <RailAccount connection={connection} />
      </div>
    </div>
  );
});
