import { DetailConversation } from "./DetailConversation";
import { Tabs } from "@base-ui/react/tabs";
import { T, useGT, useMessages } from "gt-react";
import { GitCommitHorizontalIcon, ListChecksIcon, TerminalIcon } from "lucide-react";
import { memo, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { DialogPanel } from "../ui/dialog";
import { JtaoWorkItemBugLinks } from "./JtaoWorkItemBugLinks";
import { defaultSelectedNodeId, findFocusNode, resolvePrimaryAction, workItemKey } from "./format";
import type { NodeProgress, WorkItemActionKind, WorkItemProgress } from "./types";
import { AttentionBanner } from "./workItemDetail/AttentionBanner";
import { useDetailCopy } from "./workItemDetail/DetailCopyButton";
import { DetailHeader } from "./workItemDetail/DetailHeader";
import { DetailSummary, GitDeliveryBar } from "./workItemDetail/DetailOverview";
import { LiveLogTab } from "./workItemDetail/LiveLogTab";
import { MetadataTab } from "./workItemDetail/MetadataTab";
import { OriginThreadLink } from "./workItemDetail/OriginThreadLink";
import { StepsTab, StepsViewToggle, type StepsViewMode } from "./workItemDetail/StepsTab";

type DetailTab = "steps" | "log" | "meta" | "conversation";

const tabClass =
  "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-selected:bg-card aria-selected:text-foreground aria-selected:shadow-2xs aria-selected:ring-1 aria-selected:ring-inset aria-selected:ring-border/70";

function DetailTabList() {
  const gt = useGT();
  return (
    <Tabs.List
      aria-label={gt`Work item views`}
      className="grid min-w-0 grid-cols-2 items-stretch gap-1 max-sm:w-full sm:flex sm:flex-wrap"
    >
      <Tabs.Tab value="steps" className={tabClass}>
        <ListChecksIcon className="hidden size-3.5 shrink-0 sm:block" />
        <T>Steps and acceptance</T>
      </Tabs.Tab>
      <Tabs.Tab value="log" className={tabClass}>
        <TerminalIcon className="hidden size-3.5 shrink-0 sm:block" />
        <T>Live log</T>
      </Tabs.Tab>
      <Tabs.Tab value="meta" className={tabClass}>
        <GitCommitHorizontalIcon className="hidden size-3.5 shrink-0 sm:block" />
        <T>Delivery and run details</T>
      </Tabs.Tab>
      <Tabs.Tab value="conversation" className={tabClass}>{gt({
        context: "Related main chat for a bug or work item",
      })`Conversation`}</Tabs.Tab>
    </Tabs.List>
  );
}

export interface JtaoWorkItemDetailViewProps {
  readonly item: WorkItemProgress;
  readonly allItems: readonly WorkItemProgress[];
  readonly selectedNodeIdFromUrl?: string | undefined;
  readonly busy: boolean;
  readonly onSelectItem: (workspacePath: string, workItemId: string) => void;
  readonly onSelectNodeId: (nodeId: string) => void;
  readonly onAction: (item: WorkItemProgress, action: WorkItemActionKind) => void;
  readonly onStartThread: (item: WorkItemProgress, focusNode?: NodeProgress | null) => void;
}

export const JtaoWorkItemDetailView = memo(function JtaoWorkItemDetailView({
  item,
  allItems,
  selectedNodeIdFromUrl,
  busy,
  onSelectItem,
  onSelectNodeId,
  onAction,
  onStartThread,
}: JtaoWorkItemDetailViewProps) {
  const gt = useGT();
  const m = useMessages();
  const copy = useDetailCopy();
  const [activeTab, setActiveTab] = useState<DetailTab>("steps");
  const [stepsView, setStepsView] = useState<StepsViewMode>("list");
  const [localNodeId, setLocalNodeId] = useState(() => defaultSelectedNodeId(item));
  const effectiveNodeId = selectedNodeIdFromUrl ?? localNodeId;
  const selectedNode =
    item.nodes.find((node) => node.id === effectiveNodeId) ?? findFocusNode(item);
  const primaryAction = resolvePrimaryAction(item, m);
  const commitBranch =
    item.commit && (item.deliveryRef || item.commit.branch || item.primaryBranch);
  const itemKeys = new Set(
    item.dependsOn?.length
      ? allItems.map((candidate) => workItemKey(candidate.workspacePath, candidate.id))
      : [],
  );

  const selectStepNode = useStableCallback((nodeId: string) => {
    setLocalNodeId(nodeId);
    setActiveTab("steps");
    onSelectNodeId(nodeId);
  });
  const runAction = useStableCallback((action: WorkItemActionKind) => onAction(item, action));
  const startThread = useStableCallback((node: NodeProgress | null) => onStartThread(item, node));

  return (
    <>
      <DetailHeader
        item={item}
        busy={busy}
        primaryAction={primaryAction}
        onAction={runAction}
        onStartThread={() => startThread(selectedNode)}
        copy={copy}
      />
      <DialogPanel className="wrap-anywhere">
        <section className="space-y-2.5" aria-label={gt`Work item overview`}>
          <DetailSummary item={item} />
          <OriginThreadLink item={item} showLabel />
          <JtaoWorkItemBugLinks workspacePath={item.workspacePath} workItemId={item.id} />
          <AttentionBanner
            item={item}
            commitBranch={commitBranch}
            itemKeys={itemKeys}
            onSelectItem={onSelectItem}
            onSelectNode={selectStepNode}
            onStartThread={startThread}
            copy={copy}
          />
          {item.commit && (
            <GitDeliveryBar
              item={item}
              commit={item.commit}
              branch={commitBranch}
              showPush={item.canPush && primaryAction?.kind !== "push"}
              busy={busy}
              onPush={() => runAction("push")}
              copy={copy}
            />
          )}
        </section>

        <Tabs.Root
          value={activeTab}
          onValueChange={(value) => {
            if (
              value === "steps" ||
              value === "log" ||
              value === "meta" ||
              value === "conversation"
            )
              setActiveTab(value);
          }}
          className="overflow-hidden rounded-xl border border-border/80 bg-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-3 py-1.5">
            <DetailTabList />
            {activeTab === "steps" && <StepsViewToggle view={stepsView} onChange={setStepsView} />}
          </div>
          <Tabs.Panel value="steps">
            <StepsTab
              item={item}
              selectedNode={selectedNode}
              onSelectNode={selectStepNode}
              view={stepsView}
              copy={copy}
            />
          </Tabs.Panel>
          <Tabs.Panel value="log" keepMounted>
            <LiveLogTab item={item} active={activeTab === "log"} copy={copy} />
          </Tabs.Panel>
          <Tabs.Panel value="meta">
            <MetadataTab
              item={item}
              allItems={allItems}
              itemKeys={itemKeys}
              onSelectItem={onSelectItem}
              copy={copy}
            />
          </Tabs.Panel>
          <Tabs.Panel value="conversation">
            <DetailConversation item={item} />
          </Tabs.Panel>
        </Tabs.Root>
      </DialogPanel>
    </>
  );
});
