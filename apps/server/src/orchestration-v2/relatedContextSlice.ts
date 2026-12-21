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
import { contextBoundaryOrdinal, isContextEligibleRun } from "@t3tools/shared/contextBoundary";
import { relatedContextSelection } from "@t3tools/shared/contextReplyChain";
import { projectTurnItemForWire } from "./WireProjection.ts";

const MAX_RUNS = 50;
const MAX_ITEMS = 500;
const MAX_BYTES = 1024 * 1024;

export function buildRelatedContextSlice(
  projection: OrchestrationV2ThreadProjection,
  query: RelatedContextQuery,
): RelatedContextSlice {
  const { ids, hasMissingReferences } = relatedContextSelection(projection, query, 0);
  const boundary = contextBoundaryOrdinal(projection);
  const related = new Set(ids);
  const history = projection.runs
    .filter((run) => related.has(run.id))
    .toSorted((a, b) => a.ordinal - b.ordinal);
  // A cleared intermediary must not join two otherwise independent current chains.
  const currentIds =
    boundary > 0 ? new Set(relatedContextSelection(projection, query, boundary).ids) : related;
  const eligible = history.filter(
    (run) => currentIds.has(run.id) && isContextEligibleRun(run, boundary),
  );
  const eligibleRunIds = eligible.map((run) => run.id);
  const currentContextExcludedCount = eligible.filter((run) => run.excludedFromContext).length;
  const earlier = history.filter(
    (run) => query.beforeRunOrdinal === undefined || run.ordinal < query.beforeRunOrdinal,
  );
  const page = earlier.slice(-Math.min(query.limitRuns ?? MAX_RUNS, MAX_RUNS));
  const hasMoreEarlier = earlier.length > page.length;
  const selected = new Set(page.map((run) => run.id));
  const runs: RelatedContextSlice["runs"][number][] = [];
  const anchors: RelatedContextSlice["anchors"][number][] = [];
  const turnItems: OrchestrationV2TurnItem[] = [];
  let bodyTruncated = false;
  // Reserve the envelope and count separators as each row is admitted.
  let remaining = MAX_BYTES - 512 - Buffer.byteLength(JSON.stringify(eligibleRunIds));
  const rowBytes = (row: unknown) => Buffer.byteLength(JSON.stringify(row)) + 1;

  const preview = (body: string) => {
    const text = body.trimStart();
    const limit = RELATED_RESPONSE_PREVIEW_LENGTH;
    return text.slice(0, splitsSurrogatePair(text, limit) ? limit - 1 : limit);
  };
  const active = new Set(eligible.filter((run) => !run.excludedFromContext).map((run) => run.id));
  const answer = projection.turnItems.findLast(
    (item) => item.type === "assistant_message" && item.runId && active.has(item.runId),
  );
  let latestResponse: RelatedContextSlice["latestResponse"];
  if (
    answer?.type === "assistant_message" &&
    answer.id.length <= ASSISTANT_CITATION_MAX_ID_LENGTH &&
    answer.messageId.length <= ASSISTANT_CITATION_MAX_ID_LENGTH
  ) {
    latestResponse = {
      id: answer.id,
      messageId: answer.messageId,
      text: preview(answer.text),
    };
    remaining -= rowBytes(latestResponse);
  }
  const target =
    answer ??
    projection.turnItems.findLast(
      (item) => item.type === "user_message" && item.runId && active.has(item.runId),
    );
  const latestReplyTarget =
    target?.runId &&
    (target.type === "assistant_message" || target.type === "user_message") &&
    target.id.length <= ASSISTANT_CITATION_MAX_ID_LENGTH &&
    target.messageId.length <= ASSISTANT_CITATION_MAX_ID_LENGTH
      ? {
          type: target.type,
          id: target.id,
          runId: target.runId,
          messageId: target.messageId,
          text: latestResponse?.text ?? preview(target.text),
        }
      : undefined;
  if (latestReplyTarget) remaining -= rowBytes(latestReplyTarget);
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
      bodyTruncated = true;
      break;
    }
    const compact = projectTurnItemForWire(item, { compactItemBodies: true });
    if (
      ("outputOmitted" in compact && compact.outputOmitted) ||
      ("detailTruncated" in compact && compact.detailTruncated)
    )
      bodyTruncated = true;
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
      bodyTruncated = true;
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
    truncated: bodyTruncated || hasMoreEarlier,
    bodyTruncated,
    hasMissingReferences,
    hasMoreEarlier,
    ...(hasMoreEarlier && { nextBeforeRunOrdinal: page[0]!.ordinal }),
    ...(latestReplyTarget && { latestReplyTarget }),
    contextBoundaryOrdinal: boundary,
    eligibleRunIds,
    currentContextExcludedCount,
    currentContextActiveCount: eligible.length - currentContextExcludedCount,
    clearedHistoryRunCount: history.filter((run) => run.ordinal < boundary).length,
    ...(latestResponse && { latestResponse }),
  };
}
