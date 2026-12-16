import { defaultParseSearch } from "@tanstack/react-router";

import { isAssistantPath } from "../assistant/routeState";
import type { JtaoFilterKey } from "./types";

const VALID_FILTERS = new Set<JtaoFilterKey>([
  "all",
  "attention",
  "running",
  "waiting",
  "blocked",
  "merge_pending",
  "paused",
  "idle",
  "to_push",
  "pushed",
  "done",
  "cancelled",
  "archived",
]);

export interface JtaoRouteSearch {
  readonly mode?: "bugs" | undefined;
  readonly bug?: string | undefined;
  readonly story?: string | undefined;
  readonly workspace?: string | undefined;
  readonly workItem?: string | undefined;
  readonly node?: string | undefined;
  readonly project?: string | undefined;
  readonly filter?: JtaoFilterKey | undefined;
  readonly view?: "list" | "graph" | undefined;
  readonly scope?: "all" | undefined;
}

function cleanString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseJtaoRouteSearch(raw: Record<string, unknown>): JtaoRouteSearch {
  const mode = raw.mode === "bugs" ? "bugs" : undefined;
  const bug = mode && cleanString(raw.bug);
  const story =
    mode && cleanString(Number.isSafeInteger(raw.story) ? String(raw.story) : raw.story);
  const workspace = cleanString(raw.workspace);
  const workItem = cleanString(raw.workItem);
  const node = cleanString(raw.node);
  const rawProject = cleanString(raw.project);
  const project = rawProject && rawProject !== "all" ? rawProject : undefined;
  const rawFilter = cleanString(raw.filter) as JtaoFilterKey | undefined;
  const filter =
    rawFilter && rawFilter !== "all" && VALID_FILTERS.has(rawFilter) ? rawFilter : undefined;
  const rawView = cleanString(raw.view);
  const view = rawView === "list" || rawView === "graph" ? rawView : undefined;
  const rawScope = cleanString(raw.scope);
  const scope = !project && rawScope === "all" ? "all" : undefined;

  return {
    ...(mode ? { mode } : {}),
    ...(bug ? { bug } : {}),
    ...(story ? { story } : {}),
    ...(workspace && workItem ? { workspace, workItem } : {}),
    ...(workspace && workItem && node ? { node } : {}),
    ...(project ? { project } : {}),
    ...(filter ? { filter } : {}),
    ...(view ? { view } : {}),
    ...(scope ? { scope } : {}),
  };
}

let lastHomeHref = "/home";
let lastJtaoHref = "/jtao";
let lastBugsHref = "/jtao?mode=bugs";
let lastJtaoSessionProjectKey: string | null = null;

export function rememberHomeHref(href: string): void {
  const { pathname } = parseAppHref(href);
  if (pathname && pathname !== "/" && !isAssistantPath(pathname) && !isJtaoPath(pathname)) {
    lastHomeHref = href;
  }
}

export function rememberJtaoHref(href: string): void {
  const { pathname, searchStr } = parseAppHref(href);
  if (isJtaoPath(pathname) && !isBugsLocation(pathname, searchStr)) {
    lastJtaoHref = href;
  }
}

export function rememberBugsHref(href: string): void {
  const { pathname, searchStr } = parseAppHref(href);
  if (isBugsLocation(pathname, searchStr)) {
    lastBugsHref = href;
  }
}

export function readLastHomeHref(): string {
  return lastHomeHref;
}

export function readLastJtaoHref(): string {
  return lastJtaoHref;
}

export function readLastBugsHref(): string {
  return lastBugsHref;
}

export function rememberLastJtaoSessionProjectKey(key: string | null): void {
  lastJtaoSessionProjectKey = key;
}

export function readLastJtaoSessionProjectKey(): string | null {
  return lastJtaoSessionProjectKey;
}

export function isJtaoPath(pathname: string): boolean {
  return pathname === "/jtao" || pathname.startsWith("/jtao/");
}

export function isBugsLocation(pathname: string, searchStr: string): boolean {
  if (!isJtaoPath(pathname)) return false;
  const search = defaultParseSearch(searchStr);
  return "mode" in search && search.mode === "bugs";
}

export function parseAppHref(href: string) {
  const pathname = href.split(/[?#]/, 1)[0] ?? "";
  const searchStr = href.slice(pathname.length).split("#", 1)[0] ?? "";
  return { pathname, searchStr };
}
