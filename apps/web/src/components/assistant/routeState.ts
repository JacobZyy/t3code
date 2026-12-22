import { isBugInvestigationThreadId, type ScopedThreadRef } from "@t3tools/contracts";
export interface AssistantRouteSearch {
  readonly run?: string;
  readonly topicMessage?: string;
  readonly topicRun?: string;
  readonly topic?: string;
  readonly workItem?: string;
  readonly workspace?: string;
  readonly bug?: string;
  readonly focus?: string;
  readonly focusRun?: string;
  readonly project?: string;
  readonly inboxProject?: string;
  readonly thread?: string;
  readonly env?: string;
}

function cleanString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function parseAssistantRouteSearch(raw: Record<string, unknown>): AssistantRouteSearch {
  const project = cleanString(raw.project);
  const inboxProject = cleanString(raw.inboxProject);
  const thread = cleanString(raw.thread);
  const env = cleanString(raw.env);
  if (thread && env && isBugInvestigationThreadId(thread)) return { thread, env };
  const topic = cleanString(raw.topic);
  const topicMessage = cleanString(raw.topicMessage);
  const topicRun = cleanString(raw.topicRun);
  const run = cleanString(raw.run);
  const workItem = cleanString(raw.workItem);
  const workspace = cleanString(raw.workspace);
  const bug = cleanString(raw.bug);
  const focus = cleanString(raw.focus);
  const focusRun = cleanString(raw.focusRun);
  return {
    ...(!thread &&
      (topic
        ? { topic, ...(topicRun && { topicRun, ...(topicMessage && { topicMessage }) }) }
        : run
          ? { run }
          : workItem
            ? { workItem, ...(workspace && { workspace }) }
            : bug
              ? { bug }
              : {})),
    ...(focus && { focus, ...(focusRun && { focusRun }) }),
    ...(project && { project }),
    ...(!project && inboxProject && { inboxProject }),
    ...(thread && { thread }),
    ...(env && { env }),
  };
}

export function isAssistantPath(pathname: string): boolean {
  return pathname === "/assistant" || pathname.startsWith("/assistant/");
}

let lastAssistantHref = "/assistant";

export function rememberAssistantHref(href: string): void {
  if (isAssistantPath(href.split(/[?#]/, 1)[0] ?? "")) lastAssistantHref = href;
}

export function readLastAssistantHref(): string {
  return lastAssistantHref;
}

export function bugThreadRoute(ref: ScopedThreadRef) {
  return { to: "/assistant", search: { thread: ref.threadId, env: ref.environmentId } } as const;
}
