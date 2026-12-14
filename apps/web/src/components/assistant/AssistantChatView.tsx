import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { threadFollowsConnection } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { part, plural, T, useGT } from "gt-react";
import { ArrowUpIcon, BotIcon, ReplyIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects, useQuietThreadShell, useQuietThreadShells } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { AssistantSessionChip } from "./AssistantSessionChip";
import { useAssistantScope } from "./assistantStore";
import {
  ASSISTANT_INBOX_SCOPE,
  type AssistantScopeKey,
  type AssistantThreadLink,
} from "./assistantTypes";
import { useSendAssistantMessage } from "./useAssistantActions";
import { useAssistantThreadSync } from "./useAssistantThreadSync";

function SessionCounts({ scopeKey, repos }: { scopeKey: AssistantScopeKey; repos: number }) {
  const gt = useGT();
  const shells = useQuietThreadShells();
  const { radar } = useAssistantScope(scopeKey);
  const active = new Set(
    radar.filter((link) => link.status !== "done" && link.status !== "error").map(threadKey),
  );
  for (const shell of shells) {
    if (scopeKey !== ASSISTANT_INBOX_SCOPE && scopedProjectKey(shell) !== scopeKey) continue;
    if (
      shell.archivedAt === null &&
      shell.deletedAt === null &&
      (threadFollowsConnection(shell) || shell.remoteWorking)
    ) {
      active.add(threadKey({ environmentId: shell.environmentId, threadId: shell.id }));
    }
  }
  const count = active.size;
  return (
    <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
      <span>{gt`${plural({ repos }, { one: part`${{ repos }} repo`, other: part`${{ repos }} repos` })}`}</span>
      <span aria-hidden>·</span>
      <span>{gt`${plural({ count }, { one: part`${{ count }} active session`, other: part`${{ count }} active sessions` })}`}</span>
    </div>
  );
}

function Conversation({
  scopeKey,
  followUp,
}: {
  scopeKey: AssistantScopeKey;
  followUp: (link: AssistantThreadLink) => void;
}) {
  const { messages } = useAssistantScope(scopeKey);
  if (!messages.length) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia>
            <BotIcon className="size-7 text-muted-foreground" strokeWidth={1.5} />
          </EmptyMedia>
          <EmptyTitle>
            <T>What would you like to work on?</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              Each message starts a separate local thread. Send another task while it runs, or
              follow up in the same thread.
            </T>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain">
      <div
        role="log"
        className="mx-auto flex min-h-full w-full max-w-3xl shrink-0 flex-col gap-6 px-5 py-6 text-sm leading-relaxed"
      >
        {messages.map((message) =>
          message.role === "user" ? (
            <p
              key={message.id}
              className="max-w-[85%] self-end rounded-2xl bg-message text-message-foreground px-4 py-2 whitespace-pre-wrap wrap-anywhere"
            >
              {message.text}
            </p>
          ) : (
            <div key={message.id} className="space-y-1.5">
              <p className="whitespace-pre-wrap wrap-anywhere">{message.text}</p>
              {message.linkedThreads?.map((link) => (
                <AssistantSessionChip key={threadKey(link)} link={link} followUp={followUp} />
              ))}
            </div>
          ),
        )}
      </div>
    </div>
  );
}

export function AssistantChatView({
  scopeKey,
  drawerOpen,
}: {
  scopeKey: AssistantScopeKey;
  drawerOpen: boolean;
}) {
  const gt = useGT();
  const projects = useProjects();
  const send = useSendAssistantMessage();
  useAssistantThreadSync(scopeKey);
  const [text, setText] = useState("");
  const [target, setTarget] = useState<AssistantThreadLink | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const inbox = scopeKey === ASSISTANT_INBOX_SCOPE;
  const options = projects.map((project) => ({
    project,
    key: scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
  }));
  const active = options.filter(({ project }) => project.archivedAt == null);
  const projectKey = inbox
    ? target
      ? scopedProjectKey(target)
      : (chosen ?? (active.length === 1 ? active[0]?.key : null))
    : scopeKey;
  const project = (inbox ? active : options).find(({ key }) => key === projectKey)?.project;
  const projectRef =
    project && project.archivedAt == null
      ? scopeProjectRef(project.environmentId, project.id)
      : null;
  const canOperate = useEnvironmentScope(
    projectRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const targetRef = target && scopeThreadRef(target.environmentId, target.threadId);
  const targetShell = useQuietThreadShell(targetRef);
  useOpenThreadFamily(targetRef, targetRef !== null && !targetShell);
  const canSend = canOperate && (!target || targetShell !== null) && !!text.trim();
  const repos = inbox
    ? active.reduce((total, item) => total + (item.project.trackedFolders?.length ?? 0), 0)
    : (project?.trackedFolders?.length ?? 0);

  function followUp(link: AssistantThreadLink | null) {
    setTarget(link);
    composer.current?.focus();
  }

  function submit() {
    if (!canSend) return;
    void send({ scopeKey, projectRef, text, targetThreadRef: targetRef });
    setText("");
    followUp(null);
  }

  return (
    <div
      {...workspaceAreaProps("assistant", 1)}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        drawerOpen && "@max-[46rem]/assistant:hidden",
      )}
    >
      <WorkspacePageHeader electron={isElectron} reserveNativeControls={isElectron && !drawerOpen}>
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {inbox ? gt`Global Inbox` : (project?.title ?? gt`Project unavailable`)}
        </h1>
        <SessionCounts scopeKey={scopeKey} repos={repos} />
      </WorkspacePageHeader>
      <Conversation scopeKey={scopeKey} followUp={followUp} />
      <div className="mx-auto w-full max-w-3xl space-y-2 px-5 pt-2 pb-5">
        {target ? (
          <div className="flex w-fit max-w-full items-center gap-1.5 rounded-full bg-muted py-0.5 pr-0.5 pl-3 text-xs text-muted-foreground">
            <ReplyIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">
              {targetShell
                ? gt`Following up on ${{ title: targetShell.title }}`
                : gt`Thread unavailable`}
            </span>
            <Button
              size="icon-xs-pill"
              variant="ghost-muted"
              aria-label={gt`Start a new task`}
              onClick={() => followUp(null)}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        ) : (
          inbox && (
            <Select
              value={project ? projectKey : null}
              onValueChange={setChosen}
              disabled={!active.length}
            >
              <SelectTrigger variant="ghost" size="compact" aria-label={gt`Choose a project`}>
                <SelectValue placeholder={gt`Choose a project`}>{project?.title}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {active.map(({ project, key }) => (
                  <SelectItem key={key} value={key}>
                    {project.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          )
        )}
        <div className="flex items-end gap-2">
          <Textarea
            rows={1}
            ref={composer}
            value={text}
            aria-label={gt`Message Assistant`}
            placeholder={
              !inbox && project?.archivedAt != null ? gt`Project archived` : gt`Message Assistant`
            }
            data-workspace-focus-default=""
            disabled={!inbox && !canOperate}
            onChange={(event) => setText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              submit();
            }}
          />
          <Button
            size="icon-sm-pill"
            aria-label={gt`Send message`}
            disabled={!canSend}
            onClick={submit}
          >
            <ArrowUpIcon aria-hidden />
          </Button>
        </div>
      </div>
    </div>
  );
}
