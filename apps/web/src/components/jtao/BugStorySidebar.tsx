import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronRightIcon,
  InboxIcon,
  LayersIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { archiveBugProject } from "./bugApi";
import { useBugStories, type BugStory } from "./bugStories";
import { BugConfigDrawer } from "./BugConfigDrawer";
import { refreshBugBoard } from "./useT3JtaoBridge";

function StoryRow({
  group,
  selected,
  onSelect,
  action,
}: {
  readonly group: BugStory;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly action?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const needsInput = m(msg("Needs my input"));
  const unresolved = gt`Unresolved bugs`;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_1.75rem] items-center sm:grid-cols-[minmax(0,1fr)_1.5rem]">
      <div className="min-w-0 flex-1">
        <SharedTooltipTrigger
          side="right"
          label={
            <>
              {group.name}
              {group.storyId && ` · #${group.storyId}`}
              <div>
                {unresolved} · {group.unresolved}
                {group.needsHuman && ` · ${needsInput}`}
              </div>
            </>
          }
          render={
            <SidebarMenuButton
              type="button"
              isActive={selected}
              aria-pressed={selected}
              onClick={onSelect}
            />
          }
        >
          {group.key === "all" && <LayersIcon aria-hidden />}
          {group.key === "unassigned" && <InboxIcon aria-hidden />}
          <span className="min-w-0 flex-1 truncate">{group.name}</span>
          {group.needsHuman && (
            <span
              className="size-2 shrink-0 rounded-full bg-destructive"
              role="img"
              aria-label={needsInput}
            />
          )}
          <span className="shrink-0 text-xs tabular-nums">
            <span className="sr-only">{unresolved} </span>
            {group.unresolved}
          </span>
        </SharedTooltipTrigger>
      </div>
      {action}
    </div>
  );
}

export function BugStorySidebar() {
  const gt = useGT();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const canOperate = useEnvironmentScope(usePrimaryEnvironmentId(), AuthOrchestrationOperateScope);
  const { all, active, archived, unassigned, selected, bug, snapshot, error } = useBugStories();
  const [showUnassigned, setShowUnassigned] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState<boolean>();
  const showArchived = archiveOpen ?? Boolean(selected.project?.archived);
  const [pending, setPending] = useState<string | null>(null);

  function selectStory(group: BugStory, bugId?: string) {
    if (isMobile) setOpenMobile(false);
    void router.navigate({ to: "/jtao", search: { mode: "bugs", story: group.key, bug: bugId } });
  }

  async function toggleArchive(group: BugStory) {
    const project = group.project;
    if (!project || !canOperate || pending) return;
    const location = router.state.location;
    setPending(project.id);
    try {
      await archiveBugProject({ projectId: project.id, archived: !project.archived });
      await refreshBugBoard();
      if (!project.archived && group.key === selected.key && router.state.location === location) {
        const next = active.find((story) => story.key !== group.key);
        void router.navigate({
          to: "/jtao",
          replace: true,
          search: { mode: "bugs", story: next?.key },
        });
      }
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: gt`Could not update story archive status`,
        description: cause instanceof Error ? cause.message : String(cause),
      });
    }
    setPending(null);
  }

  function renderStory(group: BugStory) {
    const label = group.project?.archived
      ? gt`Restore story ${{ name: group.name }}`
      : gt`Archive story ${{ name: group.name }}`;
    return (
      <StoryRow
        key={group.key}
        group={group}
        selected={group.key === selected.key}
        onSelect={() => selectStory(group)}
        action={
          canOperate &&
          group.project && (
            <SharedTooltipTrigger
              label={label}
              render={
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={label}
                  aria-busy={pending === group.project.id}
                  disabled={pending !== null}
                  onClick={() => void toggleArchive(group)}
                />
              }
            >
              {group.project.archived ? (
                <ArchiveRestoreIcon aria-hidden />
              ) : (
                <ArchiveIcon aria-hidden />
              )}
            </SharedTooltipTrigger>
          )
        }
      />
    );
  }

  return (
    <div
      data-testid="jtao-bug-story-sidebar"
      className="flex min-w-0 flex-1 flex-col group-data-[collapsible=icon]:hidden"
    >
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 py-1.5">
        <StoryRow group={all} selected={selected === all} onSelect={() => selectStory(all)} />
        <div className="space-y-0.5">{active.map(renderStory)}</div>
        {unassigned.cards.length > 0 && (
          <div className="border-t border-sidebar-border pt-2">
            <StoryRow
              group={unassigned}
              selected={selected === unassigned}
              onSelect={() => selectStory(unassigned)}
              action={
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={gt`Unassigned bugs`}
                  aria-expanded={showUnassigned}
                  onClick={() => setShowUnassigned(!showUnassigned)}
                >
                  <ChevronRightIcon
                    aria-hidden
                    className={showUnassigned ? "rotate-90" : undefined}
                  />
                </Button>
              }
            />
            {showUnassigned && (
              <div className="pl-4">
                {unassigned.cards.map((card) => (
                  <SidebarMenuButton
                    key={card.id}
                    type="button"
                    size="sm"
                    isActive={bug === card.id}
                    onClick={() => selectStory(unassigned, card.id)}
                  >
                    <span>{card.title}</span>
                  </SidebarMenuButton>
                ))}
              </div>
            )}
          </div>
        )}
        {archived.length > 0 && (
          <div className="border-t border-sidebar-border pt-2">
            <CollapsibleSectionHeader
              expanded={showArchived}
              onClick={() => setArchiveOpen(!showArchived)}
              accessory={<span className="tabular-nums">{archived.length}</span>}
            >
              {gt`Archived stories`}
            </CollapsibleSectionHeader>
            {showArchived && archived.map(renderStory)}
          </div>
        )}
      </div>
      {canOperate && (
        <div className="grid border-t border-sidebar-border p-2">
          <BugConfigDrawer
            quickBind
            canOperate={canOperate}
            health={error ? undefined : snapshot?.health.lark}
            onSaved={() => void refreshBugBoard()}
          />
        </div>
      )}
    </div>
  );
}
