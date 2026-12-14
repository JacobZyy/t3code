import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import { Link, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, Link2Icon, MessageSquareIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useQuietThreadShell, useVisibleThreadShells } from "../../state/entities";
import { buildDraftThreadRouteParams, buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { linkBugThread, linkBugWorkItem, unlinkBugThread, unlinkBugWorkItem } from "./bugApi";
import type { BugCard, BugThreadLink } from "./bugTypes";
import { workItemKey } from "./format";
import { useJtaoOverview } from "./jtaoStore";
import { normalizeRepoPath } from "./t3Context";
import { updateBugLinks, useActiveSessionThread } from "./useT3JtaoBridge";

export function isBugLink(url: string) {
  return /^https?:\/\//i.test(url) && URL.canParse(url);
}

export function BugIssueLink({ card }: { readonly card: BugCard }) {
  const id = card.meegleWorkItemId;
  if (!isBugLink(card.meegleUrl)) return id ? <span>#{id}</span> : null;
  return (
    <Button
      variant="ghost-muted"
      size="micro"
      render={<a href={card.meegleUrl} target="_blank" rel="noreferrer" />}
    >
      {id ? `#${id}` : <T>Feishu issue</T>}
      <ArrowUpRightIcon aria-hidden />
    </Button>
  );
}

function BugLinkRow({
  children,
  unlinkLabel,
  onUnlink,
}: {
  readonly children: ReactNode;
  readonly unlinkLabel: string;
  readonly onUnlink: (() => Promise<BugCard>) | null;
}) {
  const gt = useGT();
  const [pending, setPending] = useState(false);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] grid-flow-col items-center gap-1">
      {children}
      {onUnlink && (
        <Button
          size="xs"
          variant="ghost-muted"
          aria-label={unlinkLabel}
          title={unlinkLabel}
          disabled={pending}
          onClick={async () => {
            setPending(true);
            await updateBugLinks(onUnlink());
            setPending(false);
          }}
        >
          {pending ? gt`Unlinking…` : gt`Unlink`}
        </Button>
      )}
    </div>
  );
}

function useDraftTitle(draftId: DraftId | null) {
  return useComposerDraftStore((state) =>
    draftId
      ? state.getComposerDraft(draftId)?.prompt.trim().split("\n", 1)[0]?.slice(0, 100)
      : null,
  );
}

function threadLinkKey(link: BugThreadLink) {
  return scopedThreadKey(scopeThreadRef(link.environmentId, link.threadId));
}

function LinkedThread({ link, canManage }: { link: BugThreadLink; canManage: boolean }) {
  const gt = useGT();
  const router = useRouter();
  const { bugId, environmentId, threadId } = link;
  const ref = scopeThreadRef(environmentId, threadId);
  const shell = useQuietThreadShell(ref);
  const live = shell && !shell.archivedAt && !shell.deletedAt;
  const draftId = useComposerDraftStore((state) => {
    if (live) return null;
    const id = state.getDraftIdByRef(ref);
    return id && !state.getDraftSession(id)?.promotedTo ? id : null;
  });
  const draftTitle = useDraftTitle(draftId);
  const title =
    (live ? shell.title.trim() : draftTitle) || link.title.trim() || threadId.slice(0, 8);

  function openThread() {
    if (live) {
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(ref),
      });
    } else if (draftId) {
      void router.navigate({ to: "/draft/$draftId", params: buildDraftThreadRouteParams(draftId) });
    } else {
      toastManager.add({ type: "warning", title: gt`Thread not found or archived` });
    }
  }

  return (
    <BugLinkRow
      unlinkLabel={gt`Unlink thread ${{ title }}`}
      onUnlink={canManage ? () => unlinkBugThread({ bugId, environmentId, threadId }) : null}
    >
      <Button variant="outline" size="xs-multiline" onClick={openThread} title={title}>
        <MessageSquareIcon aria-hidden />
        <span className="line-clamp-2 min-w-0 flex-1 text-start wrap-anywhere">{title}</span>
      </Button>
    </BugLinkRow>
  );
}

function ThreadChoices({ card }: { card: BugCard }) {
  const gt = useGT();
  const threads = useVisibleThreadShells();
  const { serverShell, draftThread, draftId } = useActiveSessionThread();
  const draftTitle = useDraftTitle(draftId);
  const current =
    serverShell ??
    (draftThread && !draftThread.promotedTo
      ? {
          environmentId: draftThread.environmentId,
          projectId: draftThread.projectId,
          id: draftThread.threadId,
          title: draftTitle,
          archivedAt: null,
          deletedAt: null,
        }
      : null);
  const seen = new Set(card.linkedThreads?.map(threadLinkKey));
  const recent = filterSearchableThreads(threads).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  const choices = (current ? [current, ...recent] : recent)
    .filter((thread) => {
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      if (thread.archivedAt || thread.deletedAt || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20);

  if (!choices.length)
    return (
      <MenuItem disabled>
        <T>No active threads found.</T>
      </MenuItem>
    );
  return choices.map((thread) => {
    const { environmentId, id: threadId, projectId } = thread;
    const title = thread.title?.trim() || gt`Untitled thread`;
    return (
      <MenuItem
        key={scopedThreadKey(scopeThreadRef(environmentId, threadId))}
        title={title}
        onClick={() =>
          void updateBugLinks(
            linkBugThread({
              bugId: card.id,
              environmentId,
              threadId,
              projectId,
              // Keep unsent composer text local.
              title: thread === current && !serverShell ? card.title : title,
            }),
          )
        }
      >
        <MenuItemLabel>{title}</MenuItemLabel>
        {thread === current && (
          <span className="shrink-0 text-xs text-muted-foreground">
            <T>Current thread</T>
          </span>
        )}
      </MenuItem>
    );
  });
}

function WorkItemChoices({ card }: { card: BugCard }) {
  const { snapshot, connection, error } = useJtaoOverview({ eager: true });
  const linked = new Set(
    card.linkedWorkItems.map((link) =>
      workItemKey(normalizeRepoPath(link.workspacePath), link.workItemId),
    ),
  );
  const items = snapshot?.items.filter(
    (item) => !linked.has(workItemKey(normalizeRepoPath(item.workspacePath), item.id)),
  );
  if (!items?.length) {
    const loading = !snapshot && (connection === "idle" || connection === "connecting");
    return (
      <MenuItem disabled>
        {loading ? <T>Loading…</T> : error || <T>No work items available</T>}
      </MenuItem>
    );
  }
  return items.map((item) => (
    <MenuItem
      key={workItemKey(item.workspacePath, item.id)}
      title={item.title || item.id}
      onClick={() =>
        void updateBugLinks(
          linkBugWorkItem({
            bugId: card.id,
            workspacePath: item.workspacePath,
            workItemId: item.id,
            title: item.title,
            state: item.state,
            branch: item.commit?.branch ?? item.primaryBranch ?? "",
            commitHash: item.commit?.hash ?? "",
          }),
        )
      }
    >
      <MenuItemLabel>{item.title || item.id}</MenuItemLabel>
      <span className="truncate text-xs text-muted-foreground">
        {item.projectLabel || item.workspacePath}
      </span>
    </MenuItem>
  ));
}

function LinkSection({
  title,
  pickerLabel,
  picker,
  children,
}: {
  readonly title: ReactNode;
  readonly pickerLabel: string;
  readonly picker: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="space-y-1.5 border-t border-border pt-2">
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-medium text-muted-foreground">
        <h4>{title}</h4>
        {picker && (
          <Menu>
            <MenuTrigger render={<Button variant="ghost" size="xs" />}>
              <PlusIcon aria-hidden />
              {pickerLabel}
            </MenuTrigger>
            <MenuPopup align="end">
              <div className="max-h-72 w-80 max-w-[calc(100vw-3rem)] overflow-y-auto">{picker}</div>
            </MenuPopup>
          </Menu>
        )}
      </div>
      {children}
    </div>
  );
}

export function BugLinks({
  card,
  canOperate,
  showPickers = false,
}: {
  readonly card: BugCard;
  readonly canOperate: boolean;
  readonly showPickers?: boolean;
}) {
  const gt = useGT();
  const canManage = canOperate && showPickers;
  const { linkedThreads = [], linkedWorkItems } = card;
  return (
    <>
      {(canManage || linkedThreads.length > 0) && (
        <LinkSection
          title={<T>Linked threads</T>}
          pickerLabel={gt`Link existing thread`}
          picker={canManage && <ThreadChoices card={card} />}
        >
          {linkedThreads.map((link) => (
            <LinkedThread key={threadLinkKey(link)} link={link} canManage={canManage} />
          ))}
        </LinkSection>
      )}
      {(canManage || linkedWorkItems.length > 0) && (
        <LinkSection
          title={<T>Linked work items</T>}
          pickerLabel={gt`Link existing work item`}
          picker={canManage && <WorkItemChoices card={card} />}
        >
          {linkedWorkItems.map(({ workspacePath, workItemId, title }) => (
            <BugLinkRow
              key={workItemKey(workspacePath, workItemId)}
              unlinkLabel={gt`Unlink work item ${{ title: title || workItemId }}`}
              onUnlink={
                canManage
                  ? () => unlinkBugWorkItem({ bugId: card.id, workspacePath, workItemId })
                  : null
              }
            >
              <Button
                variant="outline"
                size="xs-multiline"
                render={
                  <Link to="/jtao" search={{ workspace: workspacePath, workItem: workItemId }} />
                }
                title={title || workItemId}
              >
                <Link2Icon aria-hidden />
                <span className="line-clamp-2 min-w-0 flex-1 text-start wrap-anywhere">
                  {title || workItemId}
                </span>
              </Button>
            </BugLinkRow>
          ))}
        </LinkSection>
      )}
    </>
  );
}
