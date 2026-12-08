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
  readonly workspace?: string | undefined;
  readonly workItem?: string | undefined;
  readonly node?: string | undefined;
  readonly project?: string | undefined;
  readonly filter?: JtaoFilterKey | undefined;
}

function cleanString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseJtaoRouteSearch(raw: Record<string, unknown>): JtaoRouteSearch {
  const workspace = cleanString(raw.workspace);
  const workItem = cleanString(raw.workItem);
  const node = cleanString(raw.node);
  const project = cleanString(raw.project);
  const rawFilter = cleanString(raw.filter) as JtaoFilterKey | undefined;
  const filter =
    rawFilter && rawFilter !== "all" && VALID_FILTERS.has(rawFilter) ? rawFilter : undefined;

  return {
    ...(workspace && workItem ? { workspace, workItem } : {}),
    ...(workspace && workItem && node ? { node } : {}),
    ...(project && project !== "all" ? { project } : {}),
    ...(filter ? { filter } : {}),
  };
}

let lastHomeHref = "/";
let lastJtaoHref = "/jtao";

export function rememberHomeHref(href: string): void {
  if (href && !href.startsWith("/jtao")) {
    lastHomeHref = href;
  }
}

export function rememberJtaoHref(href: string): void {
  if (href && href.startsWith("/jtao")) {
    lastJtaoHref = href;
  }
}

export function readLastHomeHref(): string {
  return lastHomeHref;
}

export function readLastJtaoHref(): string {
  return lastJtaoHref;
}

export function isJtaoPath(pathname: string): boolean {
  return pathname === "/jtao" || pathname.startsWith("/jtao/");
}
