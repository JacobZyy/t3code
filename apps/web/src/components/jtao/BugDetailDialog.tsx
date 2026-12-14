import { msg, T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, ImageIcon, MessageSquarePlusIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { formatFullTimestamp, parseTimestampDate } from "../../timestampFormat";
import { OpenMediaLink } from "../media/OpenMediaLink";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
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
import { fetchBugDetail, fetchBugImage } from "./bugApi";
import { useBugDialogData } from "./bugStore";
import type {
  BugCardRecord,
  BugCommentItem,
  BugDisplayField,
  BugMeegleUser,
  BugProjectConfig,
} from "./bugTypes";
import { BugIssueLink, BugLinks, isBugLink } from "./BugLinks";
import { normalizeRepoPath } from "./t3Context";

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

function mappedProject(
  projects: readonly BugProjectConfig[],
  card: BugCardRecord,
  storyId?: string,
) {
  const workspace = normalizeRepoPath(card.workspaceRoot);
  const matches = projects.filter((project) => {
    if (!project.enabled) return false;
    if (card.meegleProjectKey && card.meegleProjectKey !== project.meegleProjectKey) return false;
    if (storyId && project.meegleStoryId && project.meegleStoryId !== storyId) return false;
    if (workspace) {
      return (
        normalizeRepoPath(project.workspaceRoot) === workspace ||
        project.boundRepos?.some(
          (repo) => repo.workspaceRoot && normalizeRepoPath(repo.workspaceRoot) === workspace,
        )
      );
    }
    return Boolean(card.meegleProjectKey) || project.feishuChatIds.includes(card.sourceChatId);
  });
  const story = matches.filter((project) => storyId && project.meegleStoryId === storyId);
  if (story.length === 1) return story[0];
  return matches.length === 1 ? matches[0] : undefined;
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
  const [src, setSrc] = useState<string | null>();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The bridge request and its object URL live only while this screenshot is mounted.
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void fetchBugImage(bugId, index, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSrc(null);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [bugId, index]);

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
          onError={() => setSrc(null)}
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
  const { loading, data, error } = useBugDialogData(selectedCard.id, fetchBugDetail);
  // Link changes don't bump the bug timestamp. Prefer the streaming overview on ties.
  const card =
    data?.card && Date.parse(data.card.updatedAt) > Date.parse(selectedCard.updatedAt)
      ? { ...selectedCard, ...data.card }
      : selectedCard;
  const detail = data?.detail;
  const detailError = data?.detailError || error;
  const sync = SYNC_STATUS[card.externalSyncStatus];
  const project = mappedProject(projects, card, detail?.linkedStoryId?.toString());
  const storyName = detail?.linkedStoryName || project?.meegleStoryName;
  const storyId = detail?.linkedStoryId || project?.meegleStoryId;
  const storyUrl = project?.meegleStoryUrl;
  const fields = detail?.displayFields ?? [];
  const assignees = detail?.operators?.map(userName).filter(Boolean).join(", ");
  const operators = detail?.currentOperators?.map(userName).filter(Boolean).join(", ");
  const description = detail?.cleanDescription ?? card.description;
  const images = new Map<string, number>();
  for (const [index, url] of (detail?.imageUrls ?? []).entries()) {
    if (isBugLink(url) && !images.has(url)) images.set(url, index);
  }
  const decisionQuestions = [...new Set(card.decisionQuestions)];
  const hasTriage =
    card.triageSummary ||
    card.boundaryReason ||
    decisionQuestions.length > 0 ||
    card.resolutionReasonFinal ||
    card.externalSyncError;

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
        <DialogPanel>
          {loading && (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner aria-hidden />
              <T>Loading Feishu details…</T>
            </div>
          )}
          {(detailError || (!loading && !detail && card.meegleWorkItemId)) && (
            <Alert variant="warning" size="compact">
              <AlertTitle>
                <T>Feishu details unavailable. Showing local bug data.</T>
              </AlertTitle>
              {detailError && <AlertDescription>{detailError}</AlertDescription>}
            </Alert>
          )}
          <div className="space-y-4 text-sm wrap-anywhere">
            <section className="space-y-2 rounded-lg border border-border bg-muted/35 p-3">
              <h3 className="font-medium">
                <T>Feishu Project</T>
              </h3>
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
                <DetailField label={gt`Mapped repositories`}>
                  {project?.boundRepos?.length ? (
                    <ul>
                      {project.boundRepos.map((repo) => (
                        <li key={`${repo.name}:${repo.branch ?? ""}`}>
                          <span>{repo.name}</span>{" "}
                          <code className="text-xs text-muted-foreground">
                            {repo.branch || project.targetBranch}
                          </code>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    [card.workspaceRoot || project?.workspaceRoot, project?.targetBranch]
                      .filter(Boolean)
                      .join(" · ")
                  )}
                </DetailField>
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
            {hasTriage && (
              <section className="space-y-2">
                <h3 className="font-medium">
                  <T>Local triage</T>
                </h3>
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
                {card.resolutionReasonFinal && (
                  <div>
                    <p className="text-xs text-muted-foreground">
                      <T>Resolution reason</T>
                    </p>
                    <p className="whitespace-pre-wrap">{card.resolutionReasonFinal}</p>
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
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            <T>Close</T>
          </Button>
          <Button variant="outline" onClick={() => onStartThread(card)}>
            <MessageSquarePlusIcon aria-hidden />
            <T>Intervene in a T3 thread</T>
          </Button>
          {canResolve && (
            <Button onClick={onResolve}>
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
