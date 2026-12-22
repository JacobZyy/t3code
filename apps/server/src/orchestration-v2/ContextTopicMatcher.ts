import type { OrchestrationV2RpcSchemas, RunId, ThreadId } from "@t3tools/contracts";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { buildContextReplyChainIndex } from "@t3tools/shared/contextReplyChain";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ServerSettingsService } from "../serverSettings.ts";
import { contextBoundaryOrdinal, isActiveContextRun } from "./contextBoundary.ts";
import type { OrchestratorV2 } from "./Orchestrator.ts";
import type { ProjectStoreV2 } from "./ProjectStore.ts";
import type { ProjectionRecords } from "./ProjectionStore.ts";

type Records = ProjectionRecords<"runs" | "turnItems" | "messages">;
type Result = typeof OrchestrationV2RpcSchemas.matchContextTopic.output.Type;
type RunSnippet = {
  readonly runId: RunId;
  user: string;
  assistant: string;
};
type Generator = {
  readonly textGeneration: Pick<ProviderTextGeneration, "matchContextTopic">;
  readonly settings: ServerSettingsService["Service"]["getSettings"];
  readonly getProject: ProjectStoreV2["Service"]["get"];
};

const MAX_PROMPT_CANDIDATES = 80;
const MAX_OLDER_KEYWORD_MATCHES = 20;
const MAX_FORGET_CANDIDATES = 100;
const MAX_SNIPPET_LENGTH = 260;
const CJK_TOKEN_RE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u;
const KEYWORD_TOKEN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|[\p{Script=Latin}\d]+/gu;

function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

function isSingleCjkToken(token: string): boolean {
  return CJK_TOKEN_RE.test(token) && Array.from(token).length === 1;
}

const commonPhrases =
  /一下|这个|那个|怎么|看看|处理|问题|继续|帮忙|帮我|我们|现在|之前|可以|请问|需要|然后|还是|还有|这里|那里|什么|一个|一些|今天|项目|仓库|代码|最新|新增|修改|更新|优化|排查|调研|方案|需求|分支|提交|测试/gu;
const stopwords = new Set(
  "的 了 吗 我 你 请 codex claude the a an is are was were this that these those it to of in on for and or with can could would you me we please help check look at now before continue how do i my about just again".split(
    " ",
  ),
);

export function extractKeywords(text: string): Set<string> {
  const words = new Set<string>();
  for (const token of normalizeText(text).replace(commonPhrases, " ").match(KEYWORD_TOKEN_RE) ??
    []) {
    const chars = Array.from(token);
    if (!CJK_TOKEN_RE.test(token) || chars.length === 1) words.add(token);
    else for (let i = 1; i < chars.length; i++) words.add(chars.slice(i - 1, i + 1).join(""));
  }
  for (const word of words) if (stopwords.has(word)) words.delete(word);
  return words;
}

function compactSnippet(text: string): string {
  return text.trim().replace(/\s+/g, " ").slice(0, MAX_SNIPPET_LENGTH);
}

function collectRunSnippets(
  turnItems: Records["turnItems"],
  runIds: Iterable<RunId>,
): Map<RunId, RunSnippet> {
  const snippets = new Map<RunId, RunSnippet>();
  for (const runId of runIds) snippets.set(runId, { runId, user: "", assistant: "" });
  if (snippets.size === 0) return snippets;
  for (const item of turnItems) {
    if (!item.runId || (item.type !== "user_message" && item.type !== "assistant_message")) {
      continue;
    }
    const snippet = snippets.get(item.runId);
    if (!snippet) continue;
    const role = item.type === "user_message" ? "user" : "assistant";
    if (snippet[role].length < MAX_SNIPPET_LENGTH) {
      snippet[role] = compactSnippet(snippet[role] + " " + item.text);
    }
  }
  return snippets;
}

function prepareTopicCandidates(projection: Records) {
  const boundary = contextBoundaryOrdinal(projection);
  const activeRuns = projection.runs
    .filter((run) => isActiveContextRun(run, boundary))
    .sort((a, b) => b.ordinal - a.ordinal);
  const latestRuns = activeRuns.slice(0, MAX_PROMPT_CANDIDATES);
  const olderRuns = activeRuns.slice(MAX_PROMPT_CANDIDATES);
  const latestSnippets = collectRunSnippets(
    projection.turnItems,
    latestRuns.map((run) => run.id),
  );
  return { boundary, activeRuns, latestRuns, olderRuns, latestSnippets };
}

const matchWithLlm = Effect.fn("ContextTopicMatcher.matchWithLlm")(function* (
  projection: Records,
  topic: string,
  snippets: ReadonlyMap<RunId, RunSnippet>,
  generator: Generator | undefined,
): Effect.fn.Return<Map<string, string> | undefined> {
  if (!generator || snippets.size === 0) return undefined;
  const generated = yield* Effect.gen(function* () {
    const projectId = projection.thread.projectId;
    const { settings } = resolveProjectSettings(yield* generator.settings, projectId);
    const modelSelection = settings.threadTitleModelSelection ?? settings.defaultModelSelection;
    if (!modelSelection) return undefined;
    const project = yield* generator.getProject(projectId);
    if (Option.isNone(project)) return undefined;
    return yield* generator.textGeneration.matchContextTopic({
      cwd: project.value.workspaceRoot,
      projectId,
      modelSelection,
      topic,
      candidates: Array.from(snippets.values()),
    });
  }).pipe(
    Effect.timeout("12 seconds"),
    Effect.orElseSucceed(() => undefined),
  );
  if (!generated) return undefined;
  return new Map(generated.matches.map((match) => [match.runId, compactSnippet(match.reason)]));
});

function rankFallbackCandidate(
  snippet: RunSnippet,
  queryTokens: readonly string[],
): { readonly score: number; readonly hits: readonly string[] } {
  if (queryTokens.length === 0) return { score: 0, hits: [] };
  const combined = snippet.user + " " + snippet.assistant;
  const normalized = normalizeText(combined);
  const snippetWords = extractKeywords(combined);
  const hits = queryTokens.filter((token) =>
    isSingleCjkToken(token) ? normalized.includes(token) : snippetWords.has(token),
  );
  // A shared word alone must not select both secret-token and kept-token.
  return {
    score: hits.length > queryTokens.length / 2 ? hits.length : 0,
    hits,
  };
}

function buildDeduplicatedMatchResponse(input: {
  readonly projection: Records;
  readonly boundary: number;
  readonly activeRuns: Records["runs"];
  readonly latestRuns: Records["runs"];
  readonly olderRuns: Records["runs"];
  readonly latestSnippets: ReadonlyMap<RunId, RunSnippet>;
  readonly llmReasons: ReadonlyMap<string, string> | undefined;
  readonly topic: string;
}): Result {
  const {
    projection,
    boundary,
    activeRuns,
    latestRuns,
    olderRuns,
    latestSnippets,
    llmReasons,
    topic,
  } = input;
  const queryTokens = Array.from(extractKeywords(topic));
  // Index all eligible runs including already-excluded bridges so A -> B(excluded) -> C still connects A and C.
  const chainIndex = buildContextReplyChainIndex(projection, boundary);
  const activeRunIds = new Set(activeRuns.map((run) => run.id));
  const activeMembersByComponent = new Map<string, readonly RunId[]>();
  const activeMembersOf = (runId: RunId): readonly RunId[] => {
    const componentId = chainIndex.componentIdByRunId.get(runId);
    if (componentId === undefined) return [];
    let members = activeMembersByComponent.get(componentId);
    if (members === undefined) {
      members = chainIndex.membersOf(runId).filter((member) => activeRunIds.has(member));
      activeMembersByComponent.set(componentId, members);
    }
    return members;
  };
  const selected = new Set<RunId>();
  const latestRunIds = new Set(latestRuns.map((run) => run.id));

  const rankedLatest = latestRuns.map((run) => {
    const snippet = latestSnippets.get(run.id)!;
    const fallback = llmReasons ? undefined : rankFallbackCandidate(snippet, queryTokens);
    const score = llmReasons ? Number(llmReasons.has(run.id)) : (fallback?.score ?? 0);
    const members = activeMembersOf(run.id);
    if (score > 0) {
      for (const member of members) selected.add(member);
    }
    return {
      score,
      runId: run.id,
      ordinal: run.ordinal,
      snippet,
      reason: llmReasons?.get(run.id) ?? (score > 0 ? (fallback?.hits.join(", ") ?? null) : null),
    };
  });

  // Search older eligible active runs beyond the 80-run LLM prompt window via deterministic
  // keyword matching, capped to keep the WebSocket response strictly bounded.
  const olderSnippets =
    olderRuns.length > 0 && queryTokens.length > 0
      ? collectRunSnippets(
          projection.turnItems,
          olderRuns.map((run) => run.id),
        )
      : new Map<RunId, RunSnippet>();
  const rankedOlderMatches =
    olderRuns.length > 0 && queryTokens.length > 0
      ? olderRuns
          .flatMap((run) => {
            const snippet = olderSnippets.get(run.id);
            if (!snippet) return [];
            const fallback = rankFallbackCandidate(snippet, queryTokens);
            if (fallback.score <= 0) return [];
            return [
              {
                score: fallback.score,
                runId: run.id,
                ordinal: run.ordinal,
                snippet,
                reason: fallback.hits.join(", ") as string | null,
              },
            ];
          })
          .sort((a, b) => b.score - a.score || b.ordinal - a.ordinal)
          .slice(0, MAX_OLDER_KEYWORD_MATCHES)
      : [];
  const olderMatchedIds = new Set<RunId>();
  for (const match of rankedOlderMatches) {
    olderMatchedIds.add(match.runId);
    for (const member of activeMembersOf(match.runId)) selected.add(member);
  }

  const olderExpandedIds: RunId[] = [];
  for (const runId of selected) {
    if (!latestRunIds.has(runId) && !olderMatchedIds.has(runId)) olderExpandedIds.push(runId);
  }
  const activeRunsById = new Map(activeRuns.map((run) => [run.id, run]));
  const rankedOlderExpanded = olderExpandedIds.flatMap((runId) => {
    const run = activeRunsById.get(runId);
    return run
      ? [
          {
            score: 0,
            runId,
            ordinal: run.ordinal,
            snippet: olderSnippets.get(runId),
            reason: null as string | null,
          },
        ]
      : [];
  });
  const previewEntries = [...rankedLatest, ...rankedOlderMatches, ...rankedOlderExpanded]
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(selected.has(b.runId)) - Number(selected.has(a.runId)) ||
        b.ordinal - a.ordinal,
    )
    .slice(0, MAX_FORGET_CANDIDATES);

  const missingPreviewIds = previewEntries
    .filter((entry) => entry.snippet === undefined)
    .map((entry) => entry.runId);
  const missingPreviewSnippets =
    missingPreviewIds.length > 0
      ? collectRunSnippets(projection.turnItems, missingPreviewIds)
      : new Map<RunId, RunSnippet>();

  const previewIds = previewEntries.map((entry) => entry.runId);
  const runIds = previewIds.filter((id) => selected.has(id));
  const omittedPreviewCount = selected.size - runIds.length;
  const componentOf = (id: RunId) => chainIndex.componentIdByRunId.get(id) ?? id;
  const previewChains = Map.groupBy(previewIds, componentOf);
  const chains: Record<string, RunId[]> = {};
  const candidates = previewEntries.map((entry) => {
    const members = previewChains.get(componentOf(entry.runId))!;
    const chainId = members.length > 1 ? members[0] : undefined;
    if (chainId !== undefined) chains[chainId] = members;
    const snippet = entry.snippet ??
      missingPreviewSnippets.get(entry.runId) ?? { runId: entry.runId, user: "", assistant: "" };
    return {
      ...snippet,
      ordinal: entry.ordinal,
      matched: entry.score > 0,
      reason: entry.reason,
      ...(chainId !== undefined ? { chainId } : {}),
      chainSize: members.length,
    };
  });

  return {
    source: llmReasons ? "llm" : "keyword_fallback",
    runIds,
    chains,
    ...(omittedPreviewCount > 0 ? { omittedPreviewCount } : {}),
    candidates,
  };
}

export const matchCandidates = Effect.fn("ContextTopicMatcher.matchCandidates")(function* (
  projection: Records,
  topic: string,
  generator?: Generator,
): Effect.fn.Return<Result> {
  const { boundary, activeRuns, latestRuns, olderRuns, latestSnippets } =
    prepareTopicCandidates(projection);
  const llmReasons = yield* matchWithLlm(projection, topic, latestSnippets, generator);
  return buildDeduplicatedMatchResponse({
    projection,
    boundary,
    activeRuns,
    latestRuns,
    olderRuns,
    latestSnippets,
    llmReasons,
    topic,
  });
});

export const matchContextTopic = Effect.fn("ContextTopicMatcher.matchContextTopic")(function* (
  read: OrchestratorV2["Service"]["getThreadRecords"],
  input: { threadId: ThreadId; topic: string },
  generator?: Generator,
) {
  const projection = yield* read(input.threadId, ["runs", "turnItems", "messages"], {
    turnItemTypes: [
      "user_message",
      "assistant_message",
      "notification",
      "subagent",
      "dynamic_tool",
    ],
    messageRoles: ["user"],
  });
  return yield* matchCandidates(projection, input.topic, generator);
});
