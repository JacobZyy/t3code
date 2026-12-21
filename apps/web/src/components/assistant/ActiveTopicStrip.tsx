import { useEffect, useState } from "react";
import { useGT } from "gt-react";
import type {
  OrchestrationV2TopicCapsule as Topic,
  OrchestrationV2TopicStatus as Status,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { observeResize } from "~/lib/observeResize";
import { useThreadTopicVersion } from "~/state/threads";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useAtomCommand } from "~/state/use-atom-command";
import { useStableCallback } from "~/hooks/useStableCallback";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { useRelatedLoader } from "./useRelatedLoader";

export function useThreadTopics(ref: ScopedThreadRef | null) {
  const topicVersion = useThreadTopicVersion(ref?.environmentId ?? null, ref?.threadId ?? null);
  const fetchSlice = useAtomCommand(orchestrationEnvironment.relatedContextSlice, {
    reportFailure: false,
  });
  const [data, setData] = useState<{ key: string; topics: readonly Topic[] }>();
  const key = JSON.stringify([ref?.environmentId, ref?.threadId]);
  const load = useStableCallback(async (signal: AbortSignal): Promise<void | false> => {
    if (!ref) return;
    const result = await fetchSlice(
      { environmentId: ref.environmentId, input: { threadId: ref.threadId, topicsOnly: true } },
      { signal },
    );
    if (signal.aborted) return;
    if (result._tag !== "Success") return false;
    setData({ key, topics: result.value.topics ?? [] });
  });
  useRelatedLoader(ref ? key : null, String(topicVersion), load);
  return data?.key === key ? data.topics : [];
}

function visibleTopic(topic: Topic) {
  return topic.status === "active" || topic.status === "deferred";
}
function useStatusLabels() {
  const gt = useGT();
  return {
    active: gt({ context: "topic status" })`Active`,
    deferred: gt({ context: "topic status" })`Deferred`,
    completed: gt({ context: "topic status" })`Completed`,
    excluded: gt({ context: "topic status" })`Excluded`,
  };
}
export function ActiveTopicStrip({
  topics,
  onOpen,
}: {
  topics: readonly Topic[];
  onOpen: (topic: Topic) => void;
}) {
  const labels = useStatusLabels();
  const history = topics.filter((t) => !visibleTopic(t));
  const hasHistory = history.length > 0;
  const sorted = topics
    .filter(visibleTopic)
    .sort((a, b) =>
      a.status === b.status
        ? b.updatedAtMs - a.updatedAtMs || b.latestRunOrdinal - a.latestRunOrdinal
        : a.status === "active"
          ? -1
          : 1,
    );
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [capacity, setCapacity] = useState(Number.MAX_SAFE_INTEGER);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The split pane can resize independently of the window.
  useEffect(() => {
    if (!node || !topics.length) return;
    const pills = Array.from(node.querySelectorAll<HTMLElement>("[data-topic-pill]"));
    const measure = () => {
      const style = getComputedStyle(node);
      const gap = parseFloat(style.columnGap) || 0;
      const available =
        node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      let used = 0;
      let withMenu = 0;
      for (const pill of pills) {
        used += pill.offsetWidth + gap;
        if (used <= available - 48) withMenu++;
      }
      setCapacity(!hasHistory && used - gap <= available ? pills.length : withMenu);
    };
    measure();
    return observeResize([node, ...pills], measure);
  }, [node, topics, hasHistory]);
  if (!topics.length) return null;
  const overflow = [...sorted.slice(capacity), ...history];
  return (
    <div
      ref={setNode}
      className="relative flex min-w-0 items-center gap-1 overflow-hidden border-b px-2 py-1"
    >
      {sorted.map((topic, i) => (
        <div
          key={topic.id}
          data-topic-pill=""
          className={i < capacity ? "shrink-0" : "invisible absolute left-0 w-max"}
        >
          <Button
            size="xs"
            variant={topic.status === "active" ? "secondary" : "outline"}
            title={topic.title}
            onClick={() => onOpen(topic)}
          >
            <span className="max-w-28 truncate">{topic.title}</span>
          </Button>
        </div>
      ))}
      {overflow.length > 0 && (
        <Menu>
          <MenuTrigger render={<Button size="xs" variant="ghost-muted" />}>
            +{overflow.length}
          </MenuTrigger>
          <MenuPopup>
            {overflow.map((t) => (
              <MenuItem key={t.id} onClick={() => onOpen(t)}>
                <span className="max-w-56 truncate">{t.title}</span>
                <Badge size="sm" variant="secondary">
                  {labels[t.status]}
                </Badge>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}

export function TopicCapsuleHeader({
  topic,
  onChange,
  onLink,
  busy,
}: {
  topic: Topic;
  onChange: ((status: Status) => void) | undefined;
  onLink: (link: { thread: string } | { workItem: string }) => void;
  busy: boolean;
}) {
  const gt = useGT();
  const labels = useStatusLabels();
  const conclusions = topic.summaryDirty
    ? []
    : [
        ...(topic.summary
          ?.split("\n")
          .filter((line) => line.trim() && line.trim() !== topic.title.trim()) ?? []),
        ...(topic.decisions ?? []),
      ];
  return (
    <div className="flex max-h-[30dvh] items-start gap-2 overflow-auto border-b p-2 text-xs">
      <details open className="min-w-0 flex-1">
        <summary className="cursor-pointer break-words font-medium">
          {topic.title}{" "}
          <Badge size="sm" variant="secondary">
            {labels[topic.status]}
          </Badge>
        </summary>
        {conclusions.length > 0 && (
          <>
            <h3 className="mt-2 text-muted-foreground">{gt`Confirmed conclusions`}</h3>
            <ul className="list-disc ps-4">
              {[...new Set(conclusions)].map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </>
        )}
        <div className="flex flex-wrap gap-1">
          {topic.childThreadIds.map((thread) => (
            <Button key={thread} size="xs" variant="outline" onClick={() => onLink({ thread })}>
              <span className="max-w-40 truncate">{gt`Subagent ${{ thread }}`}</span>
            </Button>
          ))}
          {topic.workItemIds.map((workItem) => (
            <Button key={workItem} size="xs" variant="outline" onClick={() => onLink({ workItem })}>
              <span className="max-w-40 truncate">{gt`Work item ${{ workItem }}`}</span>
            </Button>
          ))}
        </div>
      </details>
      {onChange && (
        <Menu>
          <MenuTrigger
            render={<Button size="xs" variant="outline" disabled={busy} />}
          >{gt`Change status`}</MenuTrigger>
          <MenuPopup>
            {(["active", "deferred", "completed", "excluded"] as const).map((status) => (
              <MenuItem
                key={status}
                disabled={busy || topic.status === status}
                onClick={() => onChange(status)}
              >
                {labels[status]}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}
