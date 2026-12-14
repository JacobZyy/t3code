import { T, useGT } from "gt-react";
import { ArrowDownToLineIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { Button } from "../../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../ui/input-group";
import { Toggle } from "../../ui/toggle";
import { fetchWorkItemLog } from "../api";
import type { WorkItemLogResponse, WorkItemProgress } from "../types";
import { DetailCopyButton, type DetailCopy } from "./DetailCopyButton";

function useRunLog({ workspacePath, id, liveProcess }: WorkItemProgress, active: boolean) {
  const [log, setLog] = useState<WorkItemLogResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Promise<WorkItemLogResponse> | null>(null);
  const load = useStableCallback(async (workspace: string, workItemId: string, silent = false) => {
    if (silent && pending.current) return;
    if (!silent) setLoading(true);
    const request = fetchWorkItemLog(workspace, workItemId);
    pending.current = request;
    try {
      const response = await request;
      if (pending.current !== request) return;
      setLog(response);
      setError(null);
    } catch (err) {
      if (pending.current !== request) return;
      setError(err instanceof Error ? err.message : "");
    }
    pending.current = null;
    setLoading(false);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- poll the log endpoint only while this tab is visible
  useEffect(() => {
    if (!active) return;
    void load(workspacePath, id);
    const timer = liveProcess
      ? window.setInterval(() => void load(workspacePath, id, true), 2_500)
      : undefined;
    return () => {
      pending.current = null;
      window.clearInterval(timer);
    };
  }, [active, id, workspacePath, liveProcess, load]);

  return { log, loading, error, refresh: () => void load(workspacePath, id) };
}

function filterLog(log: WorkItemLogResponse | null, query: string, gt: ReturnType<typeof useGT>) {
  if (!log?.content) return "";
  const keyword = query.trim().toLowerCase();
  if (!keyword) {
    return log.truncated
      ? `${gt`Log truncated. Showing the last 32 KB.`}\n${log.content}`
      : log.content;
  }
  const matched = log.content.split("\n").filter((line) => line.toLowerCase().includes(keyword));
  return matched.length > 0
    ? matched.join("\n")
    : gt`No log lines contain “${{ query: query.trim() }}”.`;
}

function LogFilter({
  query,
  onChange,
}: {
  readonly query: string;
  readonly onChange: (query: string) => void;
}) {
  const gt = useGT();
  return (
    <div className="min-w-40 flex-1">
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon className="size-3" />
        </InputGroupAddon>
        <InputGroupInput
          size="compact"
          font="mono"
          value={query}
          onChange={(event) => onChange(event.currentTarget.value)}
          placeholder={gt`Filter log by keyword…`}
          aria-label={gt`Filter run log`}
        />
        {query && (
          <InputGroupAddon align="inline-end">
            <Button
              size="icon-xs"
              variant="ghost-muted"
              onClick={() => onChange("")}
              aria-label={gt`Clear log filter`}
            >
              <XIcon className="size-3" />
            </Button>
          </InputGroupAddon>
        )}
      </InputGroup>
    </div>
  );
}

export function LiveLogTab({
  item,
  active,
  copy,
}: {
  readonly item: WorkItemProgress;
  readonly active: boolean;
  readonly copy: DetailCopy;
}) {
  const gt = useGT();
  const { log, loading, error, refresh } = useRunLog(item, active);
  const [query, setQuery] = useState("");
  const [follow, setFollow] = useState(true);
  const logBox = useRef<HTMLPreElement>(null);
  const text = active ? filterLog(log, query, gt) : "";
  const logPath = log?.logPath || item.logPath;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the visible log scrolled to the latest matching line while following
  useEffect(() => {
    const el = logBox.current;
    if (follow && text && el) el.scrollTop = el.scrollHeight;
  }, [follow, text]);

  if (!active) return null;

  const emptyText = loading
    ? gt`Loading run log…`
    : gt`No output yet. The task hasn't started or the log is empty.`;
  return (
    <div className="flex min-h-[28rem] flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-3 py-2">
        <LogFilter query={query} onChange={setQuery} />
        <div className="flex items-center gap-1">
          {logPath && (
            <span className="hidden max-w-52 truncate font-mono text-3xs text-muted-foreground lg:inline">
              {logPath.split("/").slice(-2).join("/")}
            </span>
          )}
          <Toggle size="compact" variant="outline" pressed={follow} onPressedChange={setFollow}>
            <ArrowDownToLineIcon className="size-3" />
            <T>Follow log</T>
          </Toggle>
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={loading}
            onClick={refresh}
            aria-label={gt`Refresh`}
          >
            <RefreshCwIcon className={cn("size-3", loading && "animate-spin")} />
          </Button>
          {log?.content && (
            <DetailCopyButton
              copy={copy}
              copyKey="logContent"
              label={gt`Run log`}
              value={log.content}
            />
          )}
        </div>
      </div>

      {error !== null && (
        <div
          role="alert"
          className="mx-3 mt-2 rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-2xs text-destructive-foreground"
        >
          {error || gt`Could not load the log`}
        </div>
      )}

      <pre
        ref={logBox}
        onScroll={(event) => {
          const el = event.currentTarget;
          const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
          if (follow && !nearBottom) setFollow(false);
        }}
        className="h-[28rem] overflow-auto bg-muted/30 p-4 font-mono text-2xs leading-relaxed break-all whitespace-pre-wrap text-foreground/85"
      >
        {text || emptyText}
      </pre>
    </div>
  );
}
