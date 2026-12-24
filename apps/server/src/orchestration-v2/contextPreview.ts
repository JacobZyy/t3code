import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { plainSearchText } from "./messageSearchIndex.ts";
import { WITHHELD, withoutWebhookUrlToken } from "../scheduledTasks/webhookUrlToken.ts";

const credentialKey = /^(?:token|access_token|api_key|secret|auth|password)$/iu;

function credentialLength(value: string, markdown: boolean) {
  if (!markdown && !/[)\]}]$/u.test(value)) return value.length;
  const expected: string[] = [];
  let end = 0;
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!;
    if (char === "(") expected.push(")");
    else if (char === "[") expected.push("]");
    else if (char === "{") expected.push("}");
    else if (char === expected.at(-1)) expected.pop();
    else if (markdown && char === ")") return i;
    else if (")]}".includes(char)) continue;
    end = i + 1;
  }
  return end;
}

function inMarkdownDestination(source: string, offset: number) {
  for (let i = offset - 1; i > 0; i--) {
    const char = source[i];
    if (char === ")" || char === "\n" || char === "\r") return false;
    if (char === "(" && source[i - 1] === "]") return true;
  }
  return false;
}

export function redactContextCredentials(text: string) {
  const source = withoutWebhookUrlToken(text)
    .replace(/(\/\/)[^/\s?#@]+:[^/\s?#@]*@/gu, `$1${WITHHELD}@`)
    .replace(/([?&#])((?:[\w-]|%[\da-f]{2})+)(?==|%3D)/giu, (match, separator, key: string) => {
      const decoded = key.replace(/%([\da-f]{2})/giu, (_, hex) =>
        String.fromCharCode(parseInt(hex, 16)),
      );
      return credentialKey.test(decoded) ? separator + decoded : match;
    });
  const credentials =
    /(?:([?&#]|%(?:3F|26|23))|\b|%(?:20|0A|0D|22|27|28|3B))(?:(bearer[ \t]+)|(?:token|access_token|api_key|secret|auth|password)["']?(?:[ \t]*[=:][ \t]*|%3D)(?:bearer[ \t]+)?)/giu;
  const bearerNoun =
    /(?:tokens?|auth|authentication|headers?|scheme|flow|credentials?|prefix|type|value|key)(?=$|\s|[=:?!,，。！？;；)]|\.(?=\s|$))/iuy;
  const queryValue = /"[^"\r\n]*"?|'[^'\r\n]*'?|[^\s&#"'<>]+/uy;
  const textValue = /"[^"\r\n]*"?|'[^'\r\n]*'?|[^\s"'<>]+/uy;
  let result = "";
  let cursor = 0;
  for (let match = credentials.exec(source); match; match = credentials.exec(source)) {
    const start = credentials.lastIndex;
    bearerNoun.lastIndex = start;
    if (match[2] && bearerNoun.test(source)) continue;
    const pattern = match[1] ? queryValue : textValue;
    pattern.lastIndex = start;
    const value = pattern.exec(source)?.[0];
    if (!value) continue;
    result += source.slice(cursor, start) + WITHHELD;
    const markdown =
      value.includes(")") && !/^["']/u.test(value) && inMarkdownDestination(source, match.index);
    cursor = start + credentialLength(value, markdown);
    // Resume at the link boundary so adjacent links are redacted too.
    credentials.lastIndex = cursor;
  }
  return result + source.slice(cursor);
}

export function contextText(text: string) {
  return redactContextCredentials(
    plainSearchText(
      replaceComposerContextReferences(text, () => "").replace(/【跨项目上下文交接[^】]*】/gu, ""),
    )
      .replace(/(?:\[([^[\]\n]*))?\]\((?:https?|t3-thread):\/\/[^\s)]*\s*$/iu, "$1")
      .replace(/\*\*/gu, "")
      .replace(/__((?:[^_\n]|_(?!_))+)__(?![.\w])/gu, "$1"),
  );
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

const separatorCell = /^:?-+:?$/u;

function tableCells(row: string) {
  return row
    .slice(row.startsWith("|") ? 1 : 0, row.endsWith("|") ? -1 : undefined)
    .split("|")
    .map((cell) => cell.trim());
}

function previewLine(line: string, index: number, lines: string[]) {
  if (!line.includes("|")) return line;
  const row = line.trim();
  const cells = tableCells(row);
  if (cells.length < 2) return line;
  if (cells.every((cell) => separatorCell.test(cell))) return "";
  const [key, value] = cells;
  if (
    cells.length === 2 &&
    key &&
    value &&
    credentialKey.test(key) &&
    !separatorCell.test(value) &&
    !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?(?:ms|s|%)?$/iu.test(value)
  ) {
    const next = tableCells(lines[index + 1]?.trim() ?? "");
    if (next.length !== 2 || !next.every((cell) => separatorCell.test(cell))) {
      return key + " " + WITHHELD;
    }
  }
  return row.startsWith("|") && row.endsWith("|") ? cells.join(" ") : line;
}

export function contextPreview(text: string, limit = 240) {
  const clean = contextText(text)
    .split("\n")
    .map(previewLine)
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim();
  if (clean.length <= limit) return clean;
  return clean.slice(0, previewBoundary(clean, limit - 3)).trimEnd() + "...";
}
