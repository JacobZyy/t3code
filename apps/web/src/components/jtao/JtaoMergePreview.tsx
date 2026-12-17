import { useGT } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Badge } from "../ui/badge";
import { workItemKey } from "./format";
import type { WorkItemProgress } from "./types";

export function JtaoMergePreview({
  item,
  itemKeys,
  onSelectItem,
  onCopy,
}: {
  readonly item: Pick<
    WorkItemProgress,
    "workspacePath" | "integration" | "mergePreview" | "overlapPeers"
  >;
  readonly itemKeys?: ReadonlySet<string>;
  readonly onSelectItem?: (workspacePath: string, id: string) => void;
  readonly onCopy?: (path: string) => void;
}) {
  const gt = useGT();
  const preview = item.mergePreview;
  const files = [
    ...new Set([...(item.integration?.conflictFiles ?? []), ...(preview?.conflictFiles ?? [])]),
  ];
  const peers = item.overlapPeers ?? [];
  if (!preview && !files.length && !peers.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {preview && (
        <Badge size="sm" variant={preview.status === "clean" ? "success" : "error"}>
          {preview.status === "clean" ? gt`Merge preview: clean` : gt`Merge preview: conflict`}
        </Badge>
      )}
      {files.slice(0, 2).map((file) => (
        <Badge
          key={file}
          size="sm"
          variant="error"

          render={
            onCopy ? (
              <button
                type="button"
                aria-label={gt`Copy ${{ label: file }}`}
                onClick={() => onCopy(file)}
              />
            ) : undefined
          }
        >
          <SharedTooltipTrigger
            label={file}
            render={<span className="max-w-36 truncate font-mono" />}
          >
            {file.split("/").at(-1)}
          </SharedTooltipTrigger>
        </Badge>
      ))}
      {files.length > 2 && (
        <Badge size="sm" variant="error">
          <SharedTooltipTrigger label={files.slice(2).join("\n")} render={<span />}>
            +{files.length - 2}
          </SharedTooltipTrigger>
        </Badge>
      )}
      {peers.map((peer) => {
        const linked =
          onSelectItem && itemKeys?.has(workItemKey(item.workspacePath, peer.workItemId));
        return (
          <Badge
            key={peer.workItemId}
            size="sm"
            variant="warning"

            render={
              linked ? (
                <button
                  type="button"
                  onClick={() => onSelectItem(item.workspacePath, peer.workItemId)}
                />
              ) : undefined
            }
          >
            <SharedTooltipTrigger
              render={<span className="max-w-48 truncate" />}
              label={peer.files.join("\n")}
            >{gt`Overlaps ${{ id: peer.workItemId }}`}</SharedTooltipTrigger>
            {linked && <ArrowUpRightIcon />}
          </Badge>
        );
      })}
    </div>
  );
}
