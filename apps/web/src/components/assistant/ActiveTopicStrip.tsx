import { ChevronDownIcon } from "lucide-react";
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
  activeTopicId,
  onOpen,
}: {
  activeTopicId?: string | undefined;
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
      className="relative flex min-w-0 items-center gap-1.5 overflow-hidden border-b border-border/60 bg-background/60 px-3 py-1.5"
    >
      {sorted.map((topic, i) => (
        <div
          key={topic.id}
          data-topic-pill=""
          className={i < capacity ? "shrink-0" : "invisible absolute left-0 w-max"}
        >
          <Button
            size="xs-pill"
            aria-pressed={topic.id === activeTopicId}
            variant={
              topic.status === "active" || topic.id === activeTopicId ? "secondary" : "ghost-muted"
            }
            title={topic.title}
            onClick={() => onOpen(topic)}
          >
            <StatusDot status={topic.status} />
            <span
              className={
                topic.id === activeTopicId
                  ? "max-w-28 truncate font-bold text-primary"
                  : "max-w-28 truncate"
              }
            >
              {topic.title}
            </span>
          </Button>
        </div>
      ))}
      {overflow.length > 0 && (
        <Menu>
          <MenuTrigger render={<Button size="xs-pill" variant="ghost-muted" />}>
            +{overflow.length}
          </MenuTrigger>
          <MenuPopup>
            {overflow.map((t) => (
              <MenuItem key={t.id} onClick={() => onOpen(t)}>
                <span className="min-w-0 max-w-56 flex-1 truncate">{t.title}</span>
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

function StatusDot({ status }: { status: Status }) {
  return (
    <span
      className={
        status === "active"
          ? "size-1.5 shrink-0 rounded-full bg-primary"
          : "size-1.5 shrink-0 rounded-full bg-muted-foreground/45"
      }
    />
  );
}
export function TopicStatus({
  topic,
  onChange,
  busy,
}: {
  topic: Topic;
  onChange: ((status: Status) => void) | undefined;
  busy: boolean;
}) {
  const labels = useStatusLabels();
  if (!onChange)
    return (
      <Badge size="sm" variant="secondary">
        {labels[topic.status]}
      </Badge>
    );
  return (
    <Menu>
      <MenuTrigger render={<Button size="xs-pill" variant="secondary" disabled={busy} />}>
        <StatusDot status={topic.status} />
        {labels[topic.status]}
        <ChevronDownIcon />
      </MenuTrigger>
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
  );
}
