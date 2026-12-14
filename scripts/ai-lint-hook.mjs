#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const LINTABLE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const DIAGNOSTIC_SUMMARY = /Found (\d+) warnings? and (\d+) errors?/;
const MAX_OUTPUT_CHARS = 3_000;
const REPO_ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");

function parseHarness() {
  const arg = process.argv.find((value) => value.startsWith("--harness="));
  const value = arg?.slice("--harness=".length);
  if (value === "agy" || value === "claude" || value === "codex") return value;
  return "claude";
}

function readPayload() {
  try {
    const raw = NodeFS.readFileSync(0, "utf8").trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function writeJson(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function resolveRepoFile(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim()) return null;
  const resolved = NodePath.resolve(REPO_ROOT, rawPath);
  const relative = NodePath.relative(REPO_ROOT, resolved);
  if (relative.startsWith("..") || NodePath.isAbsolute(relative)) return null;
  if (!LINTABLE_EXT.test(relative) || !NodeFS.existsSync(resolved)) return null;
  return relative;
}

function extractEditedFile(payload) {
  const candidates = [
    payload.toolCall?.args?.Path,
    payload.toolCall?.args?.path,
    payload.toolCall?.args?.file_path,
    payload.tool_input?.file_path,
    payload.tool_input?.path,
  ];
  for (const candidate of candidates) {
    const file = resolveRepoFile(candidate);
    if (file) return file;
  }
  return null;
}

function collectModifiedFiles() {
  const status = NodeChildProcess.spawnSync(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  if (status.status !== 0 || !status.stdout) return [];

  const files = new Set();
  for (const line of status.stdout.split("\n")) {
    if (line.length < 4) continue;
    const rawEntry = line.slice(3).trim();
    const target = rawEntry.includes(" -> ") ? rawEntry.split(" -> ").at(-1) : rawEntry;
    const unquoted = target?.replace(/^"|"$/g, "");
    const file = resolveRepoFile(unquoted);
    if (file) files.add(file);
  }
  return [...files];
}

function runVpLint(files) {
  const result = NodeChildProcess.spawnSync(
    "vp",
    ["lint", "--no-error-on-unmatched-pattern", ...files],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" },
    },
  );
  if (result.error) {
    return { failed: false, hasDiagnostics: false, output: "" };
  }
  const combined = `${result.stdout ?? ""}\n${result.stderr ?? ""}`
    .split("\n")
    .filter(
      (line) =>
        line !== "VITE+ - The Unified Toolchain for the Web" &&
        !line.startsWith("note: You are running `vp lint`"),
    )
    .join("\n")
    .trim();
  const match = DIAGNOSTIC_SUMMARY.exec(combined);
  const warningCount = match ? Number(match[1]) : 0;
  const errorCount = match ? Number(match[2]) : result.status === 0 ? 0 : 1;
  const trimmed =
    combined.length > MAX_OUTPUT_CHARS
      ? `${combined.slice(0, MAX_OUTPUT_CHARS)}\n...(truncated)`
      : combined;
  return {
    failed: result.status !== 0 || errorCount > 0,
    hasDiagnostics: result.status !== 0 || warningCount > 0 || errorCount > 0,
    output: trimmed,
  };
}

function handlePostToolUse(harness, payload) {
  if (harness === "agy" && payload.error) {
    writeJson({});
    return;
  }

  const file = extractEditedFile(payload);
  if (!file) {
    if (harness === "agy") writeJson({});
    return;
  }

  const lint = runVpLint([file]);
  if (!lint.hasDiagnostics) {
    if (harness === "agy") writeJson({});
    return;
  }

  if (harness === "agy") {
    writeJson({
      overwriteResult: `Saved ${file}. oxlint diagnostics:\n${lint.output}`,
    });
    return;
  }

  writeJson({
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: `oxlint diagnostics for ${file}:\n${lint.output}`,
    },
  });
}

function handleStop(harness, payload) {
  if (harness === "agy") {
    if (
      payload.continuationActive === true ||
      (payload.terminationReason && payload.terminationReason !== "NO_TOOL_CALL")
    ) {
      writeJson({});
      return;
    }
  } else if (payload.stop_hook_active === true) {
    return;
  }

  const files = collectModifiedFiles();
  if (files.length === 0) {
    if (harness === "agy") writeJson({});
    return;
  }

  const lint = runVpLint(files);
  if (!lint.failed) {
    if (harness === "agy") writeJson({});
    return;
  }

  const reason = `oxlint found errors in modified files. Fix them before finishing:\n${lint.output}`;
  if (harness === "agy") {
    writeJson({ decision: "continue", reason });
    return;
  }
  writeJson({ decision: "block", reason });
}

const harness = parseHarness();
const payload = readPayload();
const eventName = payload.hookEventName ?? payload.hook_event_name ?? "";

if (eventName === "PostToolUse") {
  handlePostToolUse(harness, payload);
} else if (eventName === "Stop") {
  handleStop(harness, payload);
} else if (harness === "agy") {
  writeJson({});
}
