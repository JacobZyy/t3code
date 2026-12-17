import { useLocation } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useBugOverview } from "./bugStore";
import type { BugCard, BugOverviewSnapshot, BugProjectConfig } from "./bugTypes";
import { parseJtaoRouteSearch } from "./routeState";
import { resolveBugProjectMapping } from "./t3Context";

function storyKey(space: string, id: string) {
  return `${encodeURIComponent(space)}:${encodeURIComponent(id)}`;
}

function storyGroup(key: string, name: string, storyId?: string, project?: BugProjectConfig) {
  const cards: BugCard[] = [];
  return {
    key,
    name,
    storyId,
    project,
    cards,
    unresolved: 0,
    needsHuman: false,
    lastActivity: 0,
  };
}

export type BugStory = ReturnType<typeof storyGroup>;

function addCard(group: BugStory, card: BugCard) {
  group.cards.push(card);
  if (!card.assistOnly) {
    if (card.columnStatus !== "resolved") group.unresolved++;
    if (card.columnStatus === "needs_human") group.needsHuman = true;
  }
  if (group.storyId) {
    if (!group.name) group.name = card.meegleStoryName?.trim() ?? "";
    group.lastActivity = Math.max(
      group.lastActivity,
      Date.parse(card.updatedAt) || Date.parse(card.createdAt) || 0,
    );
  }
}

function groupStories(
  snapshot: BugOverviewSnapshot | null,
  allLabel: string,
  unassignedLabel: string,
) {
  const all = storyGroup("all", allLabel);
  const unassigned = storyGroup("unassigned", unassignedLabel);
  const stories = new Map<string, BugStory>();
  const byProject = new Map<string, BugStory>();
  const projects = snapshot?.projects ?? [];
  for (const project of projects) {
    const id = project.meegleStoryId;
    if (!id) continue;
    const key = storyKey(project.meegleProjectKey, id);
    const group =
      stories.get(key) ?? storyGroup(key, project.meegleStoryName?.trim() ?? "", id, project);
    stories.set(key, group);
    byProject.set(project.id, group);
  }
  for (const card of snapshot?.cards ?? []) {
    const id = card.meegleStoryId;
    const projectId =
      card.projectId ||
      (!id && card.sourceChatId ? resolveBugProjectMapping(card, projects)?.id : undefined);
    let group = projectId ? byProject.get(projectId) : undefined;
    if (!group && id) {
      const key = storyKey(card.meegleProjectKey, id);
      group = stories.get(key);
      if (!group) {
        group = storyGroup(key, "", id);
        stories.set(key, group);
      }
    }
    if (!group) {
      addCard(unassigned, card);
      continue;
    }
    addCard(group, card);
    if (!group.project?.archived) addCard(all, card);
  }
  const sorted = Array.from(stories.values()).sort((a, b) => b.lastActivity - a.lastActivity);
  for (const group of sorted) group.name ||= group.project?.name || `#${group.storyId}`;
  return {
    all,
    unassigned,
    active: sorted.filter((group) => !group.project?.archived),
    archived: sorted.filter((group) => group.project?.archived),
  };
}

export function useBugStories() {
  const gt = useGT();
  const { snapshot, error } = useBugOverview();
  const { mode, story, bug } = useLocation({
    select: (location) => parseJtaoRouteSearch(location.search),
  });
  const groups = groupStories(snapshot, gt`All active stories`, gt`Unassigned`);
  const { all, unassigned, active, archived } = groups;
  const choices = [...active, ...archived];
  if (unassigned.cards.length) choices.push(unassigned);
  const byId = story ? choices.filter((group) => group.storyId === story) : [];
  const selected =
    (story === "all" ? all : choices.find((group) => group.key === story)) ??
    (byId.length === 1 ? byId[0] : undefined) ??
    (bug ? choices.find((group) => group.cards.some((card) => card.id === bug)) : undefined) ??
    active[0] ??
    (unassigned.cards.length ? unassigned : all);

  return { ...groups, selected, snapshot, error, mode, story, bug };
}
