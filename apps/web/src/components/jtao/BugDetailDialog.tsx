import { Tabs } from "@base-ui/react/tabs";
import { DetailConversation } from "./DetailConversation";
import { fileBasename } from "@t3tools/shared/path";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ImageIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { formatFullTimestamp, parseTimestampDate } from "../../timestampFormat";
import { OpenMediaLink } from "../media/OpenMediaLink";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { isJtaoApiError } from "./api";
import { fetchBugImage, investigateBug } from "./bugApi";
import { directBugImages, useBugDetail } from "./bugStore";
import type {
  BugCardRecord,
  BugCommentItem,
  BugDisplayField,
  BugMatchedRepo,
  BugMeegleUser,
  BugProjectConfig,
} from "./bugTypes";
import { BugIssueLink, BugLinks, isBugLink } from "./BugLinks";
import { normalizeRepoPath, resolveBugProjectMapping } from "./t3Context";
import { refreshBugBoard } from "./useT3JtaoBridge";

const SYNC_STATUS = {
  not_synced: { label: msg("Not synced to Feishu"), variant: "secondary" },
  syncing: { label: msg("Syncing to Feishu"), variant: "info" },
  synced: { label: msg("Synced to Feishu"), variant: "success" },
  sync_failed: { label: msg("Feishu sync failed"), variant: "error" },
} as const;

const BOUNDARY = {
  frontend_local: msg("Frontend"),
  out_of_scope_backend: msg("Backend, outside ownership"),
  needs_human: msg("Needs review"),
  unknown: msg("Ownership unknown"),
};

function resolveBugRelevantRepos(
  card: BugCardRecord,
  project: BugProjectConfig | undefined,
): readonly BugMatchedRepo[] {
  if (card.matchedRepos?.length) return card.matchedRepos;

  const root = normalizeRepoPath(card.workspaceRoot);
  const paths = new Set([
    root,
    ...card.linkedWorkItems.map((item) => normalizeRepoPath(item.workspacePath)),
  ]);
  const bound = project?.boundRepos ?? [];
  const singleRoot = bound.length === 1 ? project?.workspaceRoot : undefined;
  const relevant: BugMatchedRepo[] = [];
  for (const path of paths) {
    if (!path) continue;
    const match = bound.find(
      (repo) => normalizeRepoPath(repo.workspaceRoot || singleRoot || "") === path,
    );
    if (match) relevant.push(match);
    if (relevant.length === 3) break;
  }
  if (relevant.length || !root) return relevant;
  return [{ name: fileBasename(root), workspaceRoot: root }];
}

function BugRepoList({
  repos,
  targetBranch,
}: {
  readonly repos: readonly BugMatchedRepo[];
  readonly targetBranch: string | undefined;
}) {
  return (
    <ul className="space-y-1.5">
      {repos.map((repo) => (
        <li key={`${repo.name}:${repo.workspaceRoot ?? ""}:${repo.branch ?? ""}`}>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span>{repo.name}</span>
            {repo.repoRole && (
              <Badge variant="secondary" size="sm">
                {repo.repoRole}
              </Badge>
            )}
            {(repo.branch || targetBranch) && (
              <code className="text-xs text-muted-foreground">{repo.branch || targetBranch}</code>
            )}
          </div>
          {repo.reason && <p className="text-xs text-muted-foreground">{repo.reason}</p>}
        </li>
      ))}
    </ul>
  );
}
function userName(user?: BugMeegleUser) {
  return typeof user === "string" ? user : user?.name || user?.email || user?.userKey;
}

function commentDate(value: string) {
  if (/^\d{13}$/.test(value)) return new Date(Number(value));
  if (/^\d{10}$/.test(value)) return new Date(Number(value) * 1000);
  return parseTimestampDate(value);
}

function isHeaderField(field: BugDisplayField) {
  const pattern = /^(?:_?field_)?(?:(?:bug|issue|缺陷|问题)[_ -]?)?(?:priority|type|优先级|类型)$/i;
  return pattern.test(field.fieldKey) || pattern.test(field.fieldName);
}

function DetailField({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  if (!children) return null;
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="whitespace-pre-wrap">{children}</dd>
    </div>
  );
}

function BugDetailImage({
  bugId,
  index,
  url,
  position,
}: {
  readonly bugId: string;
  readonly index: number;
  readonly url: string;
  readonly position: number;
}) {
  const gt = useGT();
  const label = gt`Preview image ${{ number: position + 1 }}`;
  const [src, setSrc] = useState<string | null | undefined>(() =>
    directBugImages.has(url) ? url : undefined,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The bridge request and its object URL live only while this screenshot is mounted.
  useEffect(() => {
    if (directBugImages.has(url)) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void fetchBugImage(bugId, index, url, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        const fallback =
          isJtaoApiError(cause) &&
          (cause.status === 422 ||
            cause.status === 502 ||
            cause.code === "unsupported_resource_type");
        setSrc(fallback ? url : null);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [bugId, index, url]);

  if (src === undefined) {
    return (
      <div role="status" className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
        <Spinner aria-hidden />
        {gt`Loading image…`}
      </div>
    );
  }
  if (src === null) {
    return (
      <Button
        variant="outline"
        size="xs"
        title={gt`Sign in to Feishu Project in your browser to view this attachment.`}
        render={<a href={url} target="_blank" rel="noreferrer" />}
      >
        <ImageIcon aria-hidden />
        {label}
        <ArrowUpRightIcon aria-hidden />
      </Button>
    );
  }
  return (
    <Dialog>
      <DialogTrigger className="block w-full">
        <img
          src={src}
          alt={label}
          className="max-h-60 w-full cursor-zoom-in rounded-md border border-border bg-muted/30 object-contain"
          onLoad={() => {
            if (src === url) directBugImages.add(url);
          }}
          onError={() => {
            if (src === url) directBugImages.delete(url);
            setSrc(src === url ? null : url);
          }}
        />
      </DialogTrigger>
      <DialogPopup
        variant="media"
        bottomStickOnMobile={false}
        showCloseButton={false}
        className="row-start-1"
      >
        <DialogTitle className="sr-only">{gt`Expanded image preview`}</DialogTitle>
        <div className="flex min-h-0 flex-col items-center gap-2">
          <img src={src} alt={label} className="max-h-[85vh] max-w-[90vw] object-contain" />
          <div className="flex items-center gap-2">
            <OpenMediaLink originalUrl={url} />
            <DialogClose
              render={<Button variant="media-close" size="icon-sm" />}
              aria-label={gt`Close image preview`}
            >
              <XIcon aria-hidden />
            </DialogClose>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

function BugDetailImages({
  bugId,
  images,
}: {
  readonly bugId: string;
  readonly images: ReadonlyMap<string, number>;
}) {
  return (
    <div className="flex flex-col items-start gap-2">
      {Array.from(images, ([url, index], position) => (
        <BugDetailImage
          key={`${bugId}:${index}:${url}`}
          bugId={bugId}
          index={index}
          url={url}
          position={position}
        />
      ))}
    </div>
  );
}

function BugComments({ comments }: { readonly comments: readonly BugCommentItem[] }) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const ordered = comments
    .map((comment) => ({ ...comment, date: commentDate(comment.createdAt ?? "") }))
    .sort((a, b) => (a.date?.getTime() ?? Infinity) - (b.date?.getTime() ?? Infinity));

  return (
    <section className="space-y-2">
      <h3 className="font-medium">
        <T>Comments</T>
      </h3>
      {ordered.length ? (
        <ol className="divide-y divide-border">
          {ordered.map((comment) => (
            <li key={comment.id} className="space-y-1 py-2 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
                <span className="font-medium">{comment.authorName}</span>
                {comment.createdAt && (
                  <time className="text-muted-foreground" dateTime={comment.date?.toISOString()}>
                    {comment.date
                      ? formatFullTimestamp(comment.date.toISOString(), timestampFormat)
                      : comment.createdAt}
                  </time>
                )}
              </div>
              <p className="whitespace-pre-wrap">{comment.content}</p>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-muted-foreground">
          <T>No comments</T>
        </p>
      )}
    </section>
  );
}

export function BugDetailDialog({
  card: selectedCard,
  projects,
  sourceColumnLabel,
  canOperate,
  canResolve,
  onClose,
  onResolve,
  onStartThread,
}: {
  readonly card: BugCardRecord;
  readonly projects: readonly BugProjectConfig[];
  readonly sourceColumnLabel: string;
  readonly canOperate: boolean;
  readonly canResolve: boolean;
  readonly onClose: () => void;
  readonly onResolve: () => void;
  readonly onStartThread: (card: BugCardRecord) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { loading, refreshing, detail: data, error, refresh } = useBugDetail(selectedCard.id);
  const [triaging, setTriaging] = useState(false);
  // Link changes don't bump the bug timestamp. Prefer the streaming overview on ties.
  const card =
    data?.card && Date.parse(data.card.updatedAt) > Date.parse(selectedCard.updatedAt)
      ? { ...selectedCard, ...data.card, assistOnly: selectedCard.assistOnly ?? false }
      : !selectedCard.matchedRepos?.length &&
          data?.card?.matchedRepos?.length &&
          data.card.updatedAt === selectedCard.updatedAt
        ? { ...selectedCard, matchedRepos: data.card.matchedRepos }
        : selectedCard;
  const detail = data?.detail;
  const detailError = data?.detailError || error;
  const sync = SYNC_STATUS[card.externalSyncStatus];
  const linkedStoryId = detail?.linkedStoryId?.toString();
  const mappedCard =
    linkedStoryId && !card.meegleStoryId ? { ...card, meegleStoryId: linkedStoryId } : card;
  const project = resolveBugProjectMapping(mappedCard, projects);
  const relevantRepos = resolveBugRelevantRepos(card, project);
  const boundRepos = project?.boundRepos ?? [];
  const storyName = detail?.linkedStoryName || card.meegleStoryName || project?.meegleStoryName;
  const storyId = linkedStoryId || card.meegleStoryId || project?.meegleStoryId;
  const storyUrl = project?.meegleStoryUrl;
  const fields = detail?.displayFields ?? [];
  const assignees = detail?.operators?.map(userName).filter(Boolean).join(", ");
  const operators =
    selectedCard.currentOperatorNames?.join(", ") ||
    detail?.currentOperators?.map(userName).filter(Boolean).join(", ");
  const description =
    detail?.cleanDescription ??
    card.description.replace(/<!--[\s\S]*?-->|!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, "").trim();
  const images = new Map<string, number>();
  for (const [index, url] of (detail?.imageUrls ?? []).entries()) {
    if (isBugLink(url) && !images.has(url)) images.set(url, index);
  }
  const decisionQuestions = [...new Set(card.decisionQuestions)];
  const canRetriage = canOperate && card.columnStatus !== "resolved";
  const legacyResolution =
    card.columnStatus === "resolved" &&
    !card.rootCauseFinal &&
    !card.solutionFinal &&
    card.resolutionReasonFinal;
  const hasTriage =
    card.evidenceRefs.length > 0 ||
    card.triageSummary ||
    card.boundaryReason ||
    decisionQuestions.length > 0 ||
    card.rootCauseFinal ||
    card.solutionFinal ||
    legacyResolution ||
    card.externalSyncError;

  async function retriage() {
    if (!canRetriage || triaging) return;
    setTriaging(true);
    try {
      await investigateBug(card.id, true);
      refresh();
      await refreshBugBoard();
      toastManager.add({ type: "success", title: gt`Bug re-triaged` });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: gt`Could not re-triage bug`,
        description: cause instanceof Error ? cause.message : String(cause),
      });
    }
    setTriaging(false);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-4xl" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{card.title}</DialogTitle>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Badge variant="outline">{sourceColumnLabel}</Badge>
            {fields.filter(isHeaderField).map((field) => (
              <Badge key={field.fieldKey} variant="secondary" className="max-w-full">
                <span className="text-muted-foreground">{field.fieldName}</span>
                <span className="truncate">{field.valueText}</span>
              </Badge>
            ))}
            <Badge variant={sync.variant}>{m(sync.label)}</Badge>
            <Badge variant="secondary">{m(BOUNDARY[card.boundaryVerdict])}</Badge>
            <BugIssueLink card={card} />
          </div>
        </DialogHeader>
        <BugDetailTabs card={mappedCard} projects={projects}>
          {loading && (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner aria-hidden />
              <T>Loading Feishu details…</T>
            </div>
          )}
          {!detail && (detailError || (!loading && card.meegleWorkItemId)) && (
            <Alert variant="warning" size="compact">
              <AlertTitle>
                <T>Feishu details unavailable. Showing local bug data.</T>
              </AlertTitle>
              {detailError && <AlertDescription>{detailError}</AlertDescription>}
            </Alert>
          )}
          <div className="space-y-4 text-sm wrap-anywhere">
            <section className="space-y-2 rounded-lg border border-border bg-muted/35 p-3">
              <div className="flex items-center gap-2">
                <h3 className="flex-1 font-medium">
                  <T>Feishu Project</T>
                </h3>
                {refreshing && (
                  <span
                    role="status"
                    className="text-xs text-muted-foreground"
                  >{gt`Refreshing…`}</span>
                )}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt`Refresh`}
                  disabled={loading || refreshing}
                  onClick={refresh}
                >
                  <RefreshCwIcon aria-hidden />
                </Button>
              </div>
              {detail && detailError && (
                <p role="status" className="text-xs text-muted-foreground">
                  <T>Refresh failed.</T> {detailError}
                </p>
              )}
              <dl className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
                <DetailField label={gt`Reporter`}>
                  {userName(detail?.reporter) || card.reporter}
                </DetailField>
                <DetailField label={gt`Status`}>
                  {detail?.statusName || detail?.statusKey}
                </DetailField>
                <DetailField label={gt`Current operators`}>{operators}</DetailField>
                <DetailField label={gt`Assignees`}>
                  {assignees !== operators && assignees}
                </DetailField>
                {(storyName || storyId) && (
                  <DetailField label={gt`Linked story`}>
                    <div className="flex flex-wrap items-center gap-1">
                      {storyUrl && isBugLink(storyUrl) ? (
                        <Button
                          variant="outline"
                          size="xs-multiline"
                          render={<a href={storyUrl} target="_blank" rel="noreferrer" />}
                        >
                          {storyName || `#${storyId}`}
                          <ArrowUpRightIcon aria-hidden />
                        </Button>
                      ) : (
                        storyName || `#${storyId}`
                      )}
                      {storyName && storyId && <Badge variant="secondary">#{storyId}</Badge>}
                    </div>
                  </DetailField>
                )}
                {fields
                  .filter((field) => !isHeaderField(field))
                  .map((field) => (
                    <DetailField key={field.fieldKey} label={field.fieldName || field.fieldKey}>
                      {field.valueText}
                    </DetailField>
                  ))}
                {(relevantRepos.length > 0 || boundRepos.length > 0) && (
                  <DetailField label={gt`Mapped repositories`}>
                    {relevantRepos.length > 0 && (
                      <BugRepoList repos={relevantRepos} targetBranch={project?.targetBranch} />
                    )}
                    {boundRepos.length > relevantRepos.length && (
                      <Collapsible>
                        <CollapsibleTrigger
                          render={<Button variant="ghost-muted" size="xs-multiline" />}
                        >
                          <ChevronDownIcon aria-hidden className="in-aria-expanded:rotate-180" />
                          {gt`All story repositories (${{ count: boundRepos.length }})`}
                        </CollapsibleTrigger>
                        <CollapsiblePanel>
                          <div className="ms-3 mt-1 border-s border-border ps-3">
                            <BugRepoList repos={boundRepos} targetBranch={project?.targetBranch} />
                          </div>
                        </CollapsiblePanel>
                      </Collapsible>
                    )}
                  </DetailField>
                )}
              </dl>
            </section>
            {(description || images.size > 0) && (
              <section className="space-y-2">
                <h3 className="font-medium">
                  <T>Description</T>
                </h3>
                {description && <p className="whitespace-pre-wrap">{description}</p>}
                {images.size > 0 && <BugDetailImages bugId={card.id} images={images} />}
              </section>
            )}
            {(hasTriage || canRetriage) && (
              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">
                    <T>Local triage</T>
                  </h3>
                  {canRetriage && (
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={triaging}
                      aria-busy={triaging}
                      onClick={() => void retriage()}
                    >
                      {triaging ? <Spinner aria-hidden /> : <RefreshCwIcon aria-hidden />}
                      <T>Re-triage</T>
                    </Button>
                  )}
                </div>
                {card.triageSummary && <p className="whitespace-pre-wrap">{card.triageSummary}</p>}
                {card.boundaryReason && card.boundaryReason !== card.triageSummary && (
                  <p className="whitespace-pre-wrap text-muted-foreground">{card.boundaryReason}</p>
                )}
                {decisionQuestions.length > 0 && (
                  <div>
                    <h4 className="text-xs text-muted-foreground">
                      <T>Decision questions</T>
                    </h4>
                    <ul className="list-disc space-y-1 ps-4">
                      {decisionQuestions.map((question) => (
                        <li key={question}>{question}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {card.evidenceRefs.length > 0 && (
                  <ul className="list-disc ps-4 wrap-anywhere">
                    {[...new Set(card.evidenceRefs)].map((ref) => (
                      <li key={ref}>{ref}</li>
                    ))}
                  </ul>
                )}
                {card.rootCauseFinal && (
                  <div>
                    <p className="text-xs text-muted-foreground">
                      <T>Root cause</T>
                    </p>
                    <p className="whitespace-pre-wrap">{card.rootCauseFinal}</p>
                  </div>
                )}
                {card.solutionFinal && (
                  <div>
                    <p className="text-xs text-muted-foreground">
                      <T>Solution</T>
                    </p>
                    <p className="whitespace-pre-wrap">{card.solutionFinal}</p>
                  </div>
                )}
                {legacyResolution && (
                  <div>
                    <p className="text-xs text-muted-foreground">
                      <T>Resolution reason</T>
                    </p>
                    <p className="whitespace-pre-wrap">{legacyResolution}</p>
                  </div>
                )}
                {card.externalSyncError && (
                  <p className="text-destructive-foreground">{card.externalSyncError}</p>
                )}
              </section>
            )}
            <BugLinks card={card} canOperate={canOperate} showPickers />
            {detail && <BugComments comments={detail.comments ?? []} />}
          </div>
        </BugDetailTabs>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            <T>Close</T>
          </Button>
          <Button onClick={() => onStartThread(mappedCard)}>
            <MessageSquarePlusIcon aria-hidden />
            {card.assistOnly ? <T>Help analyze</T> : <T>Open investigation chat</T>}
          </Button>
          {canResolve && (
            <Button variant="outline" onClick={onResolve}>
              {card.externalSyncStatus === "sync_failed" ? (
                <T>Retry Feishu sync</T>
              ) : (
                <T>Resolve</T>
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function BugDetailTabs({
  card,
  projects,
  children,
}: {
  card: BugCardRecord;
  projects: readonly BugProjectConfig[];
  children: React.ReactNode;
}) {
  const gt = useGT();
  return (
    <DialogPanel>
      <Tabs.Root defaultValue="details">
        <Tabs.List className="mb-3 flex gap-2 text-sm">
          <Tabs.Tab
            value="details"
            className="rounded-md px-2 py-1 aria-selected:bg-muted"
          >{gt`Details`}</Tabs.Tab>
          <Tabs.Tab
            value="conversation"
            className="rounded-md px-2 py-1 aria-selected:bg-muted"
          >{gt({
            context: "Related main chat for a bug or work item",
          })`Conversation`}</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="conversation">
          <DetailConversation card={card} projects={projects} />
        </Tabs.Panel>
        <Tabs.Panel value="details">{children}</Tabs.Panel>
      </Tabs.Root>
    </DialogPanel>
  );
}
