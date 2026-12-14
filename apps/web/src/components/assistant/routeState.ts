export interface AssistantRouteSearch {
  readonly project?: string;
  readonly thread?: string;
  readonly env?: string;
}

function cleanString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function parseAssistantRouteSearch(raw: Record<string, unknown>): AssistantRouteSearch {
  const project = cleanString(raw.project);
  const thread = cleanString(raw.thread);
  const env = cleanString(raw.env);
  return {
    ...(project && { project }),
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
