import { useLocation, useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import { BugIcon, LayoutDashboardIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import {
  SidebarContent,
  SidebarGroup,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { useBugOverview } from "./bugStore";
import type { BugColumnStatus, BugCounts } from "./bugTypes";
import { parseJtaoRouteSearch } from "./routeState";

type BugFilter = BugColumnStatus | "all";

const FILTERS = [
  { value: "all", count: "total", label: msg("All") },
  { value: "needs_human", count: "needsHuman", label: msg("Needs my input") },
  { value: "pending_verify", count: "pendingVerify", label: msg("Awaiting my retest") },
  { value: "fixing", count: "fixing", label: msg("Auto-fixing") },
  { value: "out_of_scope", count: "outOfScope", label: msg("Outside ownership") },
  { value: "triaging", count: "triaging", label: msg("New bugs") },
  { value: "resolved", count: "resolved", label: msg("Resolved") },
] as const satisfies ReadonlyArray<{
  value: BugFilter;
  count: keyof BugCounts;
  label: string;
}>;

export function JtaoBugSidebar() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const selectedBug = useLocation({ select: (loc) => parseJtaoRouteSearch(loc.search).bug });
  const { snapshot, error } = useBugOverview();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<BugFilter>("all");

  const searchTerm = query.trim().toLowerCase();
  const visibleCards = snapshot?.cards.filter((card) => {
    if (filter !== "all" && card.columnStatus !== filter) return false;
    if (!searchTerm) return true;
    return [card.title, card.id, card.meegleWorkItemId, card.reporter, card.description].some(
      (value) => value.toLowerCase().includes(searchTerm),
    );
  });

  function showBugBoard(bug?: string) {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/jtao", search: { mode: "bugs", bug } });
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="jtao-bug-sidebar">
      <SidebarContent
        fixedHeader={
          <SidebarGroup>
            <div className="flex flex-col gap-1.5">
              <div className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
                <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" aria-hidden />
                <SidebarInput
                  nativeInput
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  placeholder={gt`Search bugs`}
                  aria-label={gt`Search bugs`}
                  className="min-w-0 flex-1"
                />
                {query && (
                  <Button
                    type="button"
                    size="icon-micro"
                    variant="ghost-muted"
                    aria-label={gt`Clear search`}
                    onClick={() => setQuery("")}
                  >
                    <XIcon aria-hidden />
                  </Button>
                )}
              </div>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    type="button"
                    isActive={selectedBug === undefined}
                    aria-current={selectedBug === undefined ? "page" : undefined}
                    onClick={() => showBugBoard()}
                  >
                    <LayoutDashboardIcon aria-hidden />
                    <span>
                      <T>Bug board</T>
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </div>
          </SidebarGroup>
        }
      >
        <SidebarGroup>
          <SidebarMenu aria-label={gt`Filter bugs by status`}>
            {FILTERS.map(({ value, count, label }) => (
              <SidebarMenuItem key={value}>
                <SidebarMenuButton
                  type="button"
                  size="sm"
                  isActive={filter === value}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  <span className="min-w-0 flex-1 truncate">{m(label)}</span>
                  {snapshot && <span className="tabular-nums">{snapshot.counts[count]}</span>}
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>

        <SidebarGroup>
          <div className="border-t border-sidebar-border pt-2">
            <SidebarMenu aria-label={gt`Bug list`}>
              {visibleCards?.map((card) => (
                <SidebarMenuItem key={card.id}>
                  <SidebarMenuButton
                    type="button"
                    isActive={selectedBug === card.id}
                    aria-current={selectedBug === card.id ? "location" : undefined}
                    title={card.title}
                    onClick={() => showBugBoard(card.id)}
                  >
                    <BugIcon aria-hidden />
                    <span>{card.title}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
            {visibleCards?.length === 0 && (
              <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                <T>No matching bugs</T>
              </p>
            )}
            {!snapshot && error && (
              <p className="px-2 py-3 text-center text-xs text-muted-foreground" role="status">
                <T>Bug board connection interrupted</T>
              </p>
            )}
            {!snapshot && !error && (
              <div
                className="grid place-items-center py-3"
                role="status"
                aria-label={gt`Loading bug board`}
              >
                <Spinner />
              </div>
            )}
          </div>
        </SidebarGroup>
      </SidebarContent>
    </div>
  );
}
