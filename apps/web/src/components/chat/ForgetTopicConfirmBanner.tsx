import { useState } from "react";
import { useGT } from "gt-react";
import type {
  EnvironmentId,
  OrchestrationV2DispatchCommandResult,
  OrchestrationV2RpcSchemas,
  RunId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { toastManager } from "../ui/toast";

type MatchOutput = typeof OrchestrationV2RpcSchemas.matchContextTopic.output.Type;
type Candidate = MatchOutput["candidates"][number];

const PAGE_SIZE = 25;

type Review = {
  key: string;
  topic: string;
  candidates?: readonly Candidate[];
  omittedPreviewCount?: number;
  selected: Set<RunId>;
  saving?: boolean;
};

export interface ForgetTopicCommands {
  readonly match: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadId: ThreadId; readonly topic: string };
  }) => Promise<AtomCommandResult<MatchOutput, unknown>>;
  readonly setRuns: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly threadId: ThreadId;
      readonly runIds: readonly RunId[];
      readonly excluded: boolean;
      readonly expandReplyChain?: boolean;
    };
  }) => Promise<AtomCommandResult<OrchestrationV2DispatchCommandResult, unknown>>;
  readonly addToast: (toast: {
    readonly title: string;
    readonly actionProps: { readonly children: string; readonly onClick: () => void };
  }) => void;
}

export function useForgetTopicState(
  ref: ScopedThreadRef,
  key: string,
  commands: ForgetTopicCommands,
) {
  const gt = useGT();
  const [review, setReview] = useState<Review | null>(null);
  const setExcluded = async (
    runIds: readonly RunId[],
    excluded: boolean,
    options?: { readonly undoToast?: boolean; readonly expandReplyChain?: boolean },
  ) => {
    const result = await commands.setRuns({
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        runIds,
        excluded,
        ...(options?.expandReplyChain === undefined
          ? {}
          : { expandReplyChain: options.expandReplyChain }),
      },
    });
    const showUndo =
      excluded && (options?.undoToast ?? (runIds.length > 1 || options?.expandReplyChain === true));
    if (result._tag === "Success" && showUndo) {
      const changedRunIds = result.value.changedRunIds ?? [];
      if (changedRunIds.length > 0) {
        commands.addToast({
          title:
            changedRunIds.length === 1
              ? gt`1 turn excluded from context`
              : gt`${changedRunIds.length} turns excluded from context`,
          actionProps: {
            children: gt`Undo`,
            onClick: () =>
              void commands.setRuns({
                environmentId: ref.environmentId,
                input: {
                  threadId: ref.threadId,
                  runIds: changedRunIds,
                  excluded: false,
                  expandReplyChain: false,
                },
              }),
          },
        });
      }
    }
    return result;
  };
  const forgetTopic = async (topic: string) => {
    const request: Review = { key, topic, selected: new Set() };
    setReview(request);
    const result = await commands.match({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, topic },
    });
    setReview((current) => {
      if (current !== request) return current;
      if (result._tag !== "Success") return null;
      const previewIds = new Set(result.value.candidates.map((candidate) => candidate.runId));
      return {
        ...request,
        candidates: result.value.candidates,
        omittedPreviewCount: result.value.omittedPreviewCount ?? 0,
        selected: new Set(result.value.runIds.filter((id) => previewIds.has(id))),
      };
    });
  };
  const apply = async () => {
    if (!review || review.saving || review.key !== key) return;
    const pending = { ...review, saving: true };
    setReview(pending);
    const ids = [...review.selected];
    const result = await setExcluded(ids, true, { undoToast: true });
    setReview((current) =>
      current !== pending ? current : result._tag === "Success" ? null : review,
    );
  };
  return {
    forgetTopic,
    setExcluded,
    banner:
      review?.key === key ? (
        <ForgetTopicConfirmBanner
          key={review.topic}
          review={review}
          update={setReview}
          apply={apply}
        />
      ) : null,
  };
}

export function useForgetTopic(ref: ScopedThreadRef, key: string) {
  const match = useOrchestrationCommand(threadEnvironment.matchContextTopic);
  const setRuns = useOrchestrationCommand(threadEnvironment.setRunsExcluded);
  return useForgetTopicState(ref, key, {
    match,
    setRuns,
    addToast: (toast) => {
      toastManager.add(toast);
    },
  });
}

function ForgetTopicConfirmBanner({
  review,
  update,
  apply,
}: {
  review: Review;
  update: (value: Review | null) => void;
  apply: () => void;
}) {
  const gt = useGT();
  const [all, setAll] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const { candidates, selected, topic, saving, omittedPreviewCount = 0 } = review;
  const count = selected.size;
  const visibleCandidates = candidates
    ? all
      ? candidates
      : candidates.filter((c) => c.matched || selected.has(c.runId))
    : undefined;
  const renderedCandidates = visibleCandidates?.slice(0, visibleCount);
  const remainingCandidates = (visibleCandidates?.length ?? 0) - (renderedCandidates?.length ?? 0);
  return (
    <section
      className={
        candidates
          ? "rounded-xl border bg-background p-3 text-sm"
          : "mx-auto w-fit max-w-full rounded-full border bg-background px-3 py-1 text-sm"
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-24 flex-auto truncate" role="status">
          {candidates ? gt`Review turns about “${topic}”` : gt`Finding turns about “${topic}”…`}
        </span>
        {candidates && (
          <Button
            size="compact"
            variant="ghost"
            onClick={() => {
              setAll(!all);
              setVisibleCount(PAGE_SIZE);
            }}
          >
            {all ? gt`Show matches` : gt`Show all`}
          </Button>
        )}
        <Button
          size="compact"
          variant="ghost"
          disabled={saving}
          onClick={() => update(null)}
        >{gt`Cancel`}</Button>
        {candidates && (
          <Button size="compact" disabled={!count || saving} onClick={apply}>
            {count === 1 ? gt`Exclude 1 turn` : gt`Exclude ${count} turns`}
          </Button>
        )}
      </div>
      {omittedPreviewCount > 0 && (
        <p className="py-1 text-xs text-muted-foreground">
          {gt`Only the first 100 matching turns are included. Run /forget again to search the remaining turns (${{ omittedPreviewCount }} omitted).`}
        </p>
      )}
      <div className="max-h-48 overflow-y-auto">
        {visibleCandidates &&
          !all &&
          visibleCandidates.length === 0 &&
          omittedPreviewCount === 0 &&
          gt`No matching turns`}
        {renderedCandidates?.map((c) => (
          <label key={c.runId} className="flex items-center gap-2 py-1">
            <Checkbox
              checked={selected.has(c.runId)}
              disabled={saving}
              onCheckedChange={(checked) => {
                const next = new Set(selected);
                if (checked) next.add(c.runId);
                else next.delete(c.runId);
                update({ ...review, selected: next });
              }}
            />
            <span className="truncate">
              {c.user} {c.assistant}
            </span>
            {c.chainSize > 1 && (
              <span className="shrink-0 rounded bg-muted px-1 text-xs">{gt`Reply chain`}</span>
            )}
          </label>
        ))}
        {remainingCandidates > 0 && (
          <Button
            size="compact"
            variant="ghost"
            disabled={saving}
            onClick={() => setVisibleCount((current) => current + PAGE_SIZE)}
          >
            {gt`Show more`}
          </Button>
        )}
      </div>
    </section>
  );
}
