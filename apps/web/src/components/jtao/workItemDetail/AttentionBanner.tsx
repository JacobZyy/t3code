import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  GitBranchIcon,
  GitForkIcon,
  MessageSquarePlusIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "../../ui/alert";
import { Badge } from "../../ui/badge";
import { Button, InlineButton } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { INTEGRATION_COPY, STATE_META, findFocusNode, workItemKey } from "../format";
import { JtaoMergePreview } from "../JtaoMergePreview";
import type {
  NodeProgress,
  WorkItemDepProgress,
  WorkItemIntegration,
  WorkItemProgress,
} from "../types";
import type { DetailCopy } from "./DetailCopyButton";

interface AttentionProps {
  readonly item: WorkItemProgress;
  readonly commitBranch: string | undefined;
  readonly itemKeys: ReadonlySet<string>;
  readonly onSelectItem: (workspacePath: string, workItemId: string) => void;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onStartThread: (node: NodeProgress | null) => void;
  readonly copy: DetailCopy;
}

function dependencyVariant(dep: WorkItemDepProgress) {
  if (dep.satisfied) return "success";
  return dep.failed ? "error" : "outline";
}

function WaitingBanner({
  item,
  itemKeys,
  onSelectItem,
}: Pick<AttentionProps, "item" | "itemKeys" | "onSelectItem">) {
  const gt = useGT();
  const deps = item.dependsOn ?? [];
  const satisfied = deps.filter((dep) => dep.satisfied).length;
  return (
    <Alert variant="info" size="compact">
      <GitForkIcon />
      <AlertTitle>
        <div className="flex flex-wrap items-center gap-2">
          {deps.length ? (
            <span>
              <T>Dependencies</T> ({satisfied}/{deps.length})
            </span>
          ) : (
            item.statusLine || gt`Waiting for dependencies`
          )}
          {deps.map((dep) => {
            const key = workItemKey(dep.workspacePath, dep.workItemId);
            const exists = itemKeys.has(key);
            const title = `${dep.projectLabel}/${dep.title || dep.workItemId}`;
            return (
              <Badge
                key={key}
                variant={dependencyVariant(dep)}
                render={
                  <button
                    type="button"
                    disabled={!exists}
                    onClick={() => onSelectItem(dep.workspacePath, dep.workItemId)}
                  />
                }
              >
                {dep.satisfied && <CheckCircle2Icon />}
                <SharedTooltipTrigger
                  render={<span className="max-w-[min(18rem,36vw)] truncate" />}
                  label={dep.reason || title}
                >
                  {title}
                </SharedTooltipTrigger>
                {dep.require === "pushed" && !dep.satisfied && <span>· {gt`Push required`}</span>}
                {exists && <ArrowUpRightIcon />}
              </Badge>
            );
          })}
        </div>
      </AlertTitle>
    </Alert>
  );
}

interface MergeProps {
  readonly integration: WorkItemIntegration;
  readonly copy: DetailCopy;
}

function IntegrationFiles({ integration, copy }: MergeProps) {
  const gt = useGT();
  const files = integration.dirtyFiles;
  if (!files?.length) return null;
  return (
    <div className="flex max-h-24 flex-wrap items-center gap-x-2 gap-y-1 overflow-y-auto">
      <span className="font-medium">{gt`Changes in the primary worktree`}</span>
      {files.map((file) => (
        <span key={file} className="min-w-0 font-mono text-2xs">
          <InlineButton
            aria-label={gt`Copy ${{ label: file }}`}
            onClick={() => copy.onCopy(`file-${file}`, gt`File path`, file)}
          >
            <span className="whitespace-normal">{file}</span>
          </InlineButton>
        </span>
      ))}
    </div>
  );
}

function IssueActions({
  item,
  node,
  onSelectNode,
  onStartThread,
  copy,
}: AttentionProps & { readonly node: NodeProgress | undefined }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const id = useId();
  const { detail, worktreePath } = item.integration ?? {};
  return (
    <>
      <div className="flex flex-wrap items-center gap-1">
        <Button
          size="xs-multiline"
          variant="outline"
          onClick={() => onStartThread(node ?? findFocusNode(item))}
        >
          <MessageSquarePlusIcon />
          <T>Start troubleshooting thread</T>
        </Button>
        {node && (
          <Button size="xs" variant="ghost" onClick={() => onSelectNode(node.id)}>
            <T>View step details</T>
          </Button>
        )}
        {worktreePath && item.worktreePath && worktreePath !== item.worktreePath && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => copy.onCopy("mergeWorktree", gt`Worktree path`, worktreePath)}
          >
            <T>Copy worktree path</T>
          </Button>
        )}
        {detail && (
          <>
            <Button
              size="xs"
              variant="ghost"
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setOpen(!open)}
            >
              {open ? gt`Hide raw error` : gt`Show raw error`}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => copy.onCopy("mergeError", gt`Merge error`, detail)}
            >
              <T>Copy error</T>
            </Button>
          </>
        )}
      </div>
      {open && detail && (
        <pre
          id={id}
          className="max-h-48 overflow-auto rounded-md bg-card/90 p-2 font-mono text-2xs break-all whitespace-pre-wrap"
        >
          {detail}
        </pre>
      )}
    </>
  );
}

function IssueTitle({
  node,
  title,
  targetBranch,
}: {
  readonly node: NodeProgress | undefined;
  readonly title: string;
  readonly targetBranch: string | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {node ? (
        <T>
          Blocked step: <Var>{node.title}</Var>
        </T>
      ) : (
        title
      )}
      {node?.lastFailureLabel && (
        <Badge variant="error" size="sm">
          {node.lastFailureLabel}
        </Badge>
      )}
      {targetBranch && (
        <span className="inline-flex items-center gap-1 font-mono text-2xs">
          <GitBranchIcon className="size-3 shrink-0" />
          {targetBranch}
        </span>
      )}
    </div>
  );
}

function IssueBanner(props: AttentionProps) {
  const m = useMessages();
  const { item, commitBranch, copy } = props;
  const mergePending = item.state === "merge_pending";
  const failed = item.nodes.find((node) => node.status === "blocked" || node.status === "failed");
  const merging = mergePending || Boolean(item.integration);
  const node = merging
    ? (item.nodes.find((step) => step.id === item.integrationNodeId) ?? failed)
    : failed;
  const messages =
    item.integration && (INTEGRATION_COPY[item.integration.status] ?? INTEGRATION_COPY.blocked);
  const targetBranch = item.integration?.targetBranch;
  const reason = !merging && failed && (failed.retryReason || item.statusLine);

  return (
    <Alert
      variant={mergePending ? "warning" : "error"}
      size="compact"
      controlAlignment="first-line"
    >
      {mergePending ? <AlertTriangleIcon /> : <AlertCircleIcon />}
      <AlertTitle>
        <IssueTitle
          node={merging ? undefined : failed}
          title={messages ? m(messages.title) : item.statusLine || m(STATE_META[item.state].label)}
          targetBranch={targetBranch === commitBranch ? undefined : targetBranch}
        />
      </AlertTitle>
      <AlertDescription>
        {messages ? <p>{m(messages.hint)}</p> : reason && <p className="line-clamp-2">{reason}</p>}
        {item.integration && <IntegrationFiles integration={item.integration} copy={copy} />}
        <IssueActions {...props} node={node} />
      </AlertDescription>
    </Alert>
  );
}

export function AttentionBanner(props: AttentionProps) {
  const gt = useGT();
  return (
    <>
      <StateBanner {...props} />
      <JtaoMergePreview
        item={props.item}
        itemKeys={props.itemKeys}
        onSelectItem={props.onSelectItem}
        onCopy={(file) => props.copy.onCopy(`file-${file}`, gt`File path`, file)}
      />
    </>
  );
}

function StateBanner(props: AttentionProps) {
  switch (props.item.state) {
    case "waiting":
      return <WaitingBanner {...props} />;
    case "blocked":
    case "merge_pending":
      return <IssueBanner {...props} />;
    default:
      return null;
  }
}
