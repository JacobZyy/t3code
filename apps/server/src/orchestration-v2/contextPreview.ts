import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { plainSearchText } from "./messageSearchIndex.ts";
import { WITHHELD, withoutWebhookUrlToken } from "../scheduledTasks/webhookUrlToken.ts";

function trailingDelimiters(value: string) {
  if (!/[)\]}]$/u.test(value)) return "";
  const expected: string[] = [];
  let end = 0;
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!;
    if (char === "(") expected.push(")");
    else if (char === "[") expected.push("]");
    else if (char === "{") expected.push("}");
    else if (char === expected.at(-1)) expected.pop();
    else if (")]}".includes(char)) continue;
    end = i + 1;
  }
  return value.slice(end);
}

export function redactContextCredentials(text: string) {
  return withoutWebhookUrlToken(text)
    .replace(/(\/\/)[^/\s?#@]+:[^/\s?#@]*@/gu, `$1${WITHHELD}@`)
    .replace(/([?&#])((?:[\w-]|%[\da-f]{2})+)(?==|%3D)/giu, (match, separator, key: string) => {
      const decoded = key.replace(/%([\da-f]{2})/giu, (_, hex) =>
        String.fromCharCode(parseInt(hex, 16)),
      );
      return /^(token|access_token|api_key|secret|auth)$/iu.test(decoded)
        ? separator + decoded
        : match;
    })
    .replace(
      /(\b(?:token|access_token|api_key|secret|auth)(?:=|%3D))("[^"\r\n]*"?|'[^'\r\n]*'?|[^\s&#"'<>]+)/giu,
      (_, assignment: string, value: string) => assignment + WITHHELD + trailingDelimiters(value),
    );
}

export function contextText(text: string) {
  return redactContextCredentials(
    plainSearchText(
      replaceComposerContextReferences(text, () => "").replace(/【跨项目上下文交接[^】]*】/gu, ""),
    ).replace(/(?:\[([^[\]\n]*))?\]\((?:https?|t3-thread):\/\/[^\s)]*\s*$/iu, "$1"),
  )
    .replace(/\*\*/gu, "")
    .replace(/__([^_\n]+)__(?![.\w])/gu, "$1");
}

export function previewBoundary(text: string, end: number) {
  if (end >= text.length || /\s/u.test(text[end]!)) return end;
  const prefix = text.slice(0, end);
  const last = Math.max(prefix.lastIndexOf(" "), prefix.lastIndexOf("\n")) + 1;
  if (/https?:\/\//iu.test(prefix.slice(last))) return last;
  const boundary = Math.max(
    last - 1,
    ...["。", "！", "？", "；", "，"].map((mark) => prefix.lastIndexOf(mark)),
  );
  return boundary < end / 3 ? prefix.replace(/[\uD800-\uDBFF]$/u, "").length : boundary + 1;
}

export function contextPreview(text: string, limit = 240) {
  const clean = contextText(text).replace(/\s+/gu, " ").trim();
  if (clean.length <= limit) return clean;
  return clean.slice(0, previewBoundary(clean, limit - 3)).trimEnd() + "...";
}
