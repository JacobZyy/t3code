import { T, useGT, useMessages } from "gt-react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CheckCircle2Icon,
  CircleDotIcon,
  CircleIcon,
  ClockIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { JtaoDagCanvas, type DagEdgeItem, type DagNodeItem, type DagTone } from "../JtaoDagCanvas";
import { LiveElapsed } from "../LiveElapsed";
import { nodeGateLabel, nodeStatusText } from "../format";
import type { NodeProgress, WorkItemProgress } from "../types";
import type { DetailCopy } from "./DetailCopyButton";
import { NodeInspector } from "./NodeInspector";

export type StepsViewMode = "list" | "dag";

export function StepsViewToggle({
  view,
  onChange,
}: {
  readonly view: StepsViewMode;
  readonly onChange: (view: StepsViewMode) => void;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt`Step view`}
      value={[view]}
      onValueChange={([next]) => {
        if (next === "list" || next === "dag") onChange(next);
      }}
    >
      <Toggle value="list">
        <T>Step list</T>
      </Toggle>
      <Toggle value="dag">
        <T>DAG view</T>
      </Toggle>
    </ToggleGroup>
  );
}

interface StepNavigationProps {
  readonly item: WorkItemProgress;
  readonly selectedNode: NodeProgress | null;
  readonly onSelectNode: (nodeId: string) => void;
}

function nodeTone(status: NodeProgress["status"]): DagTone {
  switch (status) {
    case "done":
      return "done";
    case "active":
      return "active";
    case "blocked":
    case "failed":
      return "blocked";
    default:
      return "pending";
  }
}

function StepStatusIcon(props: {
  readonly status: NodeProgress["status"];
  readonly awaitingIntegration: boolean;
}) {
  if (props.awaitingIntegration) {
    return <AlertTriangleIcon className="size-4 shrink-0 text-warning-foreground" />;
  }
  switch (props.status) {
    case "done":
      return <CheckCircle2Icon className="size-4 shrink-0 text-success-foreground" />;
    case "active":
      return <CircleDotIcon className="size-4 shrink-0 text-primary" />;
    case "blocked":
    case "failed":
      return <AlertCircleIcon className="size-4 shrink-0 text-destructive-foreground" />;
    case "skipped":
      return <ClockIcon className="size-4 shrink-0 text-muted-foreground/60" />;
    default:
      return <CircleIcon className="size-4 shrink-0 text-muted-foreground/45" />;
  }
}

function StepList({ item, selectedNode, onSelectNode }: StepNavigationProps) {
  const gt = useGT();
  const m = useMessages();
  return (
    <ol className="m-0 divide-y divide-border/40 overflow-y-auto border-b border-border/60 p-0 md:max-h-[34rem] md:border-r md:border-b-0">
      {item.nodes.map((node, index) => {
        const selected = selectedNode?.id === node.id;
        const awaitingIntegration =
          item.state === "merge_pending" && node.id === item.integrationNodeId;
        const gate = nodeGateLabel(node, item.integrationNodeId, m);
        return (
          <li key={node.id} className="list-none">
            <button
              type="button"
              aria-current={selected ? "step" : undefined}
              onClick={() => onSelectNode(node.id)}
              className={cn(
                "flex w-full cursor-pointer items-start gap-2.5 px-3.5 py-3 text-left transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
                selected ? "bg-primary/10 text-foreground" : "hover:bg-muted/40",
              )}
            >
              <span className="mt-0.5">
                <StepStatusIcon status={node.status} awaitingIntegration={awaitingIntegration} />
              </span>
              <span className="min-w-0 flex-1 space-y-1">
                <span className="line-clamp-2 text-xs leading-snug font-medium text-foreground">
                  <span className="mr-1 font-mono text-muted-foreground">{index + 1}.</span>
                  {node.title}
                </span>
                <span className="flex flex-wrap items-center gap-1.5 text-3xs text-muted-foreground">
                  <span className="font-mono">{gate ?? node.role}</span>
                  {node.retryCount > 0 ? (
                    <span className="rounded bg-warning/15 px-1 py-0.5 font-mono font-medium text-warning-foreground">
                      {gt`Retry ${{ count: node.retryCount }}/${{ max: node.maxRetries }}`}
                    </span>
                  ) : null}
                  <span className="ml-auto font-mono tabular-nums">
                    <LiveElapsed
                      startedAt={node.startedAt}
                      baseElapsedMs={node.elapsedMs}
                      active={node.status === "active" && item.liveProcess}
                      emptyLabel={nodeStatusText(node, awaitingIntegration, m)}
                    />
                  </span>
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function StepDag({ item, selectedNode, onSelectNode }: StepNavigationProps) {
  const gt = useGT();
  const m = useMessages();
  const dagNodes: DagNodeItem[] = item.nodes.map((node) => {
    const awaitingIntegration =
      item.state === "merge_pending" && node.id === item.integrationNodeId;
    return {
      id: node.id,
      eyebrow: node.id,
      tag: nodeGateLabel(node, item.integrationNodeId, m) ?? node.role,
      title: node.title,
      meta: nodeStatusText(node, awaitingIntegration, m),
      tone: awaitingIntegration ? "warning" : nodeTone(node.status),
      badge:
        node.retryCount > 0
          ? gt`Retry ${{ count: node.retryCount }}/${{ max: node.maxRetries }}`
          : undefined,
      interactive: true,
    };
  });

  const dagEdges: DagEdgeItem[] = (item.edges ?? []).map((e) => ({
    from: e.fromNodeId,
    to: e.toNodeId,
  }));
  return (
    <div className="space-y-2 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
        <span>
          <T>Select a node to see its acceptance criteria and retries below.</T>
        </span>
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-success" />
            <T>Passed</T>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-primary" />
            <T>Running</T>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-muted-foreground/45" />
            <T>Awaiting scheduling</T>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-destructive" />
            <T>Blocked</T>
          </span>
        </div>
      </div>
      <JtaoDagCanvas
        nodes={dagNodes}
        edges={dagEdges}
        selectedId={selectedNode?.id ?? null}
        nodeWidth={196}
        nodeHeight={82}
        highlightConnectedOnHover
        emptyText={gt`This work item has no nodes yet.`}
        onSelect={onSelectNode}
      />
    </div>
  );
}

export function StepsTab({
  item,
  selectedNode,
  onSelectNode,
  view,
  copy,
}: StepNavigationProps & {
  readonly view: StepsViewMode;
  readonly copy: DetailCopy;
}) {
  if (!selectedNode) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-xs text-muted-foreground">
        <T>This work item has no steps yet.</T>
      </div>
    );
  }
  const navigation = { item, selectedNode, onSelectNode };
  const inspector = (
    <NodeInspector key={selectedNode.id} item={item} node={selectedNode} copy={copy} />
  );
  if (view === "dag") {
    return (
      <div className="flex flex-col divide-y divide-border/60">
        <StepDag {...navigation} />
        {inspector}
      </div>
    );
  }
  return (
    <div className="grid min-h-[26rem] grid-cols-1 md:grid-cols-[minmax(230px,0.85fr)_minmax(0,1.35fr)]">
      <StepList {...navigation} />
      <div className="flex min-h-0 flex-col md:max-h-[34rem]">{inspector}</div>
    </div>
  );
}
