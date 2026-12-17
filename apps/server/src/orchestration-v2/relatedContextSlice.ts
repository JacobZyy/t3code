import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  RelatedContextQuery,
  RelatedContextSlice,
  RunId,
} from "@t3tools/contracts";
import {
  ASSISTANT_CITATION_MAX_ID_LENGTH,
  RELATED_RESPONSE_PREVIEW_LENGTH,
} from "@t3tools/contracts";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { collectRelatedContextRuns } from "@t3tools/shared/contextReplyChain";
import { projectTurnItemForWire } from "./WireProjection.ts";

const MAX_RUNS = 50;
const MAX_ITEMS = 500;
const MAX_BYTES = 1024 * 1024;

export function buildRelatedContextSlice(
  projection: OrchestrationV2ThreadProjection,
  query: RelatedContextQuery,
): RelatedContextSlice {
  const ids = collectRelatedContextRuns(projection, query, 0);
  const selected = new Set(ids.slice(-MAX_RUNS));
  const runs: RelatedContextSlice["runs"][number][] = [];
  const anchors: RelatedContextSlice["anchors"][number][] = [];
  const turnItems: OrchestrationV2TurnItem[] = [];
  let truncated = ids.length > MAX_RUNS;
  // Reserve the envelope and count separators as each row is admitted.
  let remaining = MAX_BYTES - 128;
  const rowBytes = (row: unknown) => Buffer.byteLength(JSON.stringify(row)) + 1;
  const related = new Set(ids);
  const answer = projection.turnItems.findLast(
    (item) => item.type === "assistant_message" && item.runId && related.has(item.runId),
  );
  let latestResponse: RelatedContextSlice["latestResponse"];
  if (
    answer?.type === "assistant_message" &&
    answer.id.length <= ASSISTANT_CITATION_MAX_ID_LENGTH &&
    answer.messageId.length <= ASSISTANT_CITATION_MAX_ID_LENGTH
  ) {
    const text = answer.text.trimStart();
    const limit = RELATED_RESPONSE_PREVIEW_LENGTH;
    latestResponse = {
      id: answer.id,
      messageId: answer.messageId,
      text: text.slice(0, splitsSurrogatePair(text, limit) ? limit - 1 : limit),
    };
    remaining -= rowBytes(latestResponse);
  }
  const candidates = projection.runs.filter((run) => selected.has(run.id));
  const byId = new Map(candidates.map((run) => [run.id, run]));
  const entryByRun = new Map<RunId, string>();
  const userAnchors = new Set<RunId>();
  for (let i = projection.turnItems.length - 1; i >= 0; i--) {
    const item = projection.turnItems[i]!;
    if (!item.runId) continue;
    const run = byId.get(item.runId);
    if (!run) continue;
    if (turnItems.length >= MAX_ITEMS) {
      truncated = true;
      break;
    }
    const compact = projectTurnItemForWire(item, { compactItemBodies: true });
    const current = entryByRun.get(run.id);
    const entryId =
      current !== undefined && userAnchors.has(run.id)
        ? current
        : item.type === "user_message" || item.type === "assistant_message"
          ? item.messageId
          : item.id;
    const anchorCost =
      current === undefined
        ? rowBytes(run) + rowBytes({ runId: run.id, entryId })
        : rowBytes(entryId) - rowBytes(current);
    const bytes = rowBytes(compact) + anchorCost;
    if (bytes > remaining) {
      truncated = true;
      continue;
    }
    remaining -= bytes;
    turnItems.push(compact);
    if (item.type === "user_message") userAnchors.add(run.id);
    entryByRun.set(run.id, entryId);
  }
  turnItems.reverse();
  for (const run of candidates) {
    const entryId = entryByRun.get(run.id);
    if (entryId === undefined) continue;
    runs.push(run);
    anchors.push({ runId: run.id, entryId });
  }
  return {
    runs,
    turnItems,
    anchors,
    totalRunCount: ids.length,
    truncated,
    ...(latestResponse && { latestResponse }),
  };
}
