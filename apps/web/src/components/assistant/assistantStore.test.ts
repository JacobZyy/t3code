import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "~/lib/storage";
import { makeThreadFixture } from "~/test-fixtures";
import {
  ASSISTANT_STORAGE_KEY,
  MAX_ASSISTANT_MESSAGES,
  appendAssistantMessage,
  appendUserMessage,
  attachThreadToMessage,
  clearScope,
  getAssistantScope,
  parseAssistantStore,
  resetAssistantStoreForTests,
  subscribeAssistantStore,
  syncThreadMilestone,
  upsertRadarEntry,
} from "./assistantStore";
import { ASSISTANT_INBOX_SCOPE, type AssistantThreadLink } from "./assistantTypes";
import {
  isAssistantPath,
  parseAssistantRouteSearch,
  readLastAssistantHref,
  rememberAssistantHref,
} from "./routeState";
import { useSendAssistantMessage } from "./useAssistantActions";
import { assistantThreadMilestone } from "./useAssistantThreadSync";

const native = vi.hoisted(() => ({
  startTurn:
    vi.fn<
      (command: { environmentId: EnvironmentId; input: StartThreadTurnInput }) => Promise<unknown>
    >(),
  readThreadShell: vi.fn<() => ReturnType<typeof makeThreadFixture> | null>(),
  providers: vi.fn<() => Map<EnvironmentId, ServerProvider[]>>(),
}));
vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => native.startTurn,
}));
vi.mock("~/state/environments", () => ({ useEnvironmentProviders: native.providers }));
vi.mock("~/state/entities", () => ({
  readProject: () => ({ defaultModelSelection: null }),
  readThreadShell: native.readThreadShell,
  useServerConfigs: () => new Map([[environmentId, { settings }]]),
}));

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("project");
const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  projectSettingsOverrides: { [projectId]: { defaultRuntimeMode: "approval-required" } },
};
const project = scopedProjectKey({ environmentId, projectId });
const remote = EnvironmentId.make("remote");
const otherProject = scopedProjectKey({ environmentId: remote, projectId });
const link: AssistantThreadLink = {
  environmentId,
  projectId,
  threadId: ThreadId.make("thread"),
  title: "Check login",
  status: "launching",
  updatedAt: "2026-12-01T12:00:00.000Z",
};

function launch(scope = project, thread = link) {
  const user = appendUserMessage(scope, "Check login");
  const ack = appendAssistantMessage(scope, "Started", [thread]);
  upsertRadarEntry(scope, { ...thread, latestSummary: "", spawnedByMessageId: user.id });
  return { user, ack };
}

const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: link.updatedAt,
  models: [{ slug: "test-model", name: "Test model", isCustom: false, capabilities: {} }],
  slashCommands: [],
  skills: [],
};

function sender(providers = [provider]) {
  native.providers.mockReturnValue(new Map([[environmentId, providers]]));
  native.startTurn.mockResolvedValue(AsyncResult.success(undefined));
  let send!: ReturnType<typeof useSendAssistantMessage>;
  renderToStaticMarkup(
    createElement(function Sender() {
      send = useSendAssistantMessage();
      return null;
    }),
  );
  return send;
}

describe("assistant shell", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createMemoryStorage());
  });

  afterEach(() => {
    resetAssistantStoreForTests();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  });

  it("records the user immediately and publishes the chip with the radar row after one atomic launch", async () => {
    const send = sender();
    const turn = Promise.withResolvers<unknown>();
    native.startTurn.mockReturnValueOnce(turn.promise);
    const sending = send({
      scopeKey: project,
      projectRef: { environmentId, projectId },
      text: "Check\nlogin",
    });
    const pending = getAssistantScope(project);
    expect(pending.messages.map((message) => message.role)).toEqual(["user"]);
    expect(pending.radar).toEqual([]);
    const changed = vi.fn();
    const unsubscribe = subscribeAssistantStore(changed);
    turn.resolve(AsyncResult.success(undefined));
    await sending;
    unsubscribe();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(native.startTurn).toHaveBeenCalledTimes(1);
    const { messages, radar } = getAssistantScope(project);
    const modelSelection = { instanceId: "codex", model: "test-model" };
    expect(native.startTurn.mock.calls[0]?.[0]).toMatchObject({
      environmentId,
      input: {
        threadId: radar[0]?.threadId,
        message: {
          role: "user",
          text: "Check\nlogin",
          attachments: [],
          messageId: expect.any(String),
        },
        titleSeed: "Check login",
        modelSelection,
        bootstrap: {
          createThread: {
            title: "Check login",
            projectId,
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt: messages[0]?.createdAt,
          },
        },
      },
    });
    expect(radar[0]?.spawnedByMessageId).toBe(messages[0]?.id);
    expect(messages[1]?.linkedThreads?.[0]?.threadId).toBe(radar[0]?.threadId);
  });

  it("steers active threads, resumes idle threads and ignores the prior completion while launching", async () => {
    const { user } = launch();
    const send = sender();
    const target = makeThreadFixture({
      environmentId,
      projectId,
      id: link.threadId,
      interactionMode: "plan",
    });
    const request = {
      scopeKey: project,
      projectRef: { environmentId, projectId },
      targetThreadRef: { environmentId, threadId: link.threadId },
      text: "Continue",
    };
    const done = { ...link, status: "done", latestSummary: "First result" } as const;
    syncThreadMilestone(project, done, "original");
    native.readThreadShell.mockReturnValue(target);
    await send(request);
    syncThreadMilestone(project, done, "original");
    expect(getAssistantScope(project).radar[0]?.status).toBe("launching");
    const run = RunId.make("next");
    native.readThreadShell.mockReturnValue(
      presentThreadShell(environmentId, {
        ...target.source,
        activeRunId: run,
        latestRunId: run,
        status: "running",
      }),
    );
    await send(request);
    const turns = native.startTurn.mock.calls.map(([command]) => command.input);
    expect(turns.map((turn) => turn.dispatchMode)).toEqual(["auto", "steer"]);
    for (const turn of turns) {
      expect(turn).toMatchObject({ threadId: link.threadId, interactionMode: "plan" });
      expect(turn.bootstrap).toBeUndefined();
      expect(turn.titleSeed).toBeUndefined();
    }
    expect(getAssistantScope(project).radar).toMatchObject([
      { status: "running", spawnedByMessageId: user.id },
    ]);
  });

  it("keeps missing projects, providers and dispatch failures local without phantom links", async () => {
    const request = { scopeKey: project, projectRef: { environmentId, projectId }, text: "Check" };
    const send = sender();
    await send({ ...request, projectRef: null });
    native.readThreadShell.mockReturnValue(makeThreadFixture({ environmentId: remote, projectId }));
    await send({ ...request, targetThreadRef: { environmentId: remote, threadId: link.threadId } });
    await sender([])(request);
    expect(native.startTurn).not.toHaveBeenCalled();
    native.startTurn.mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Denied"))));
    await send(request);
    native.startTurn.mockRejectedValueOnce(new Error("Offline"));
    await send(request);
    const scope = getAssistantScope(project);
    expect(scope.radar).toEqual([]);
    expect(
      scope.messages
        .filter((message) => message.role === "assistant")
        .map((message) => message.text),
    ).toEqual([
      "Choose a project first",
      "This thread is no longer available",
      "Enable a provider in Settings to send a message",
      "Denied",
      "Offline",
    ]);
  });

  it("restores linked messages and clears only the requested environment and project", () => {
    const { user, ack } = launch();
    const sibling = scopedProjectKey({ environmentId, projectId: ProjectId.make("sibling") });
    const siblingMessage = appendUserMessage(sibling, "Same environment, different project");
    launch(otherProject, { ...link, environmentId: remote });
    const note = appendUserMessage(ASSISTANT_INBOX_SCOPE, "A separate question");
    const remoteState = getAssistantScope(otherProject);
    resetAssistantStoreForTests();
    expect(getAssistantScope(project)).toEqual({
      messages: [user, ack],
      radar: [{ ...link, latestSummary: "", spawnedByMessageId: user.id }],
    });
    syncThreadMilestone(project, { ...link, status: "done", latestSummary: "Fixed" });
    expect(getAssistantScope(otherProject)).toEqual(remoteState);
    clearScope(project);
    resetAssistantStoreForTests();
    expect(getAssistantScope(project)).toEqual({ messages: [], radar: [] });
    expect(getAssistantScope(sibling).messages).toEqual([siblingMessage]);
    expect(getAssistantScope(otherProject)).toEqual(remoteState);
    expect(getAssistantScope(ASSISTANT_INBOX_SCOPE).messages).toEqual([note]);
  });

  it("recovers corrupt JSON and rejects invalid nested links without losing valid scopes", () => {
    localStorage.setItem(ASSISTANT_STORAGE_KEY, "{");
    const { ack } = launch();
    const valid = getAssistantScope(project);
    const invalid = { ...ack, linkedThreads: [{ ...link, status: "unknown" }] };
    localStorage.setItem(
      ASSISTANT_STORAGE_KEY,
      JSON.stringify({
        [project]: valid,
        [otherProject]: { messages: [invalid], radar: [] },
        inbox: { messages: [], radar: [link] },
      }),
    );
    resetAssistantStoreForTests();
    expect(getAssistantScope(project)).toEqual(valid);
    expect(getAssistantScope(otherProject).messages).toEqual([]);
    expect(getAssistantScope(ASSISTANT_INBOX_SCOPE).radar).toEqual([]);
  });

  it("keeps the conversation usable when reads or writes fail", () => {
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("Storage disabled");
      },
      setItem() {
        throw new Error("Storage full");
      },
    });
    const { user, ack } = launch();
    expect(getAssistantScope(project).messages).toEqual([user, ack]);
    expect(getAssistantScope(project).radar).toHaveLength(1);
  });

  it("bounds restored and appended history per scope while keeping unfinished work", () => {
    const { user } = launch();
    const waiting = { ...link, status: "waiting_user", latestSummary: "Choose a branch" } as const;
    syncThreadMilestone(project, waiting, "request");
    const note = appendUserMessage(ASSISTANT_INBOX_SCOPE, "Keep");
    const messages = Array.from({ length: MAX_ASSISTANT_MESSAGES + 2 }, (_, i) => ({
      ...user,
      id: String(i),
    }));
    const restored = parseAssistantStore(JSON.stringify({ [project]: { messages, radar: [] } }));
    expect(restored.get(project)?.messages).toEqual(messages.slice(2));
    for (const message of messages) appendUserMessage(project, message.id);
    resetAssistantStoreForTests();
    syncThreadMilestone(project, waiting, "request");
    expect(getAssistantScope(project).messages.map((item) => item.text)).toEqual(
      messages.slice(2).map((item) => item.id),
    );
    expect(getAssistantScope(ASSISTANT_INBOX_SCOPE).messages).toEqual([note]);
    syncThreadMilestone(project, { ...link, status: "done", latestSummary: "Ready" }, "run");
    expect(getAssistantScope(project).messages.at(-1)?.text).toBe("Ready");
    expect(getAssistantScope(project).messages).toHaveLength(MAX_ASSISTANT_MESSAGES);
  });

  it("upserts one radar row per environment and updates only the matching chips", () => {
    const inbox = ASSISTANT_INBOX_SCOPE;
    const { user, ack } = launch(inbox);
    const second = { ...link, environmentId: remote };
    attachThreadToMessage(inbox, ack.id, second);
    attachThreadToMessage(inbox, ack.id, second);
    const entry = { ...second, spawnedByMessageId: user.id, latestSummary: "" };
    upsertRadarEntry(inbox, entry);
    upsertRadarEntry(inbox, { ...entry, status: "running" });
    const current = getAssistantScope(inbox);
    expect(current.radar.map((item) => item.status)).toEqual(["launching", "running"]);
    syncThreadMilestone(inbox, {
      ...link,
      projectId: ProjectId.make("wrong"),
      status: "done",
      latestSummary: "Ignore",
    });
    expect(getAssistantScope(inbox)).toBe(current);
    const done = { ...second, status: "done", latestSummary: "Remote result" } as const;
    syncThreadMilestone(inbox, done);
    const { messages, radar } = getAssistantScope(inbox);
    expect(messages[1]?.linkedThreads).toEqual([link, done]);
    expect(radar[1]).toEqual({ ...done, spawnedByMessageId: user.id });
    clearScope(inbox);
    syncThreadMilestone(inbox, done);
    expect(getAssistantScope(inbox).messages).toHaveLength(0);
  });

  it("ignores streaming text and timestamp changes but follows native title changes", () => {
    launch();
    const changed = vi.fn();
    const unsubscribe = subscribeAssistantStore(changed);
    const running = { ...link, status: "running", title: "Login redirect" } as const;
    syncThreadMilestone(project, running);
    const snapshot = getAssistantScope(project);
    for (const text of ["Che", "Checking", "Checking logs"]) {
      syncThreadMilestone(project, {
        ...running,
        updatedAt: "2026-12-01T12:01:00Z",
        latestSummary: text,
      });
    }
    expect(changed).toHaveBeenCalledTimes(1);
    expect(getAssistantScope(project)).toBe(snapshot);
    expect(snapshot.messages).toHaveLength(2);
    expect(snapshot.messages[1]?.linkedThreads?.[0]).toMatchObject(running);
    expect(snapshot.radar[0]?.latestSummary).toBe("");
    unsubscribe();
  });

  it("posts once per request, failure and completion, including after a reload", () => {
    launch();
    const waiting = { ...link, status: "waiting_user", latestSummary: "Pick a branch" } as const;
    syncThreadMilestone(project, waiting, "question");
    syncThreadMilestone(project, waiting, "question");
    syncThreadMilestone(project, { ...link, status: "running" });
    const failed = { ...link, status: "error", latestSummary: "No access" } as const;
    syncThreadMilestone(project, failed, "run-1");
    syncThreadMilestone(project, failed, "run-1");
    const done = { ...link, status: "done", latestSummary: "Complete" } as const;
    syncThreadMilestone(project, done, "run-2");
    resetAssistantStoreForTests();
    const updated = { ...done, title: "Final title", latestSummary: "Fixed\n  login" };
    syncThreadMilestone(project, updated, "run-2");
    const state = getAssistantScope(project);
    syncThreadMilestone(project, { ...updated, updatedAt: "2026-12-01T12:10:00Z" }, "run-2");
    expect(getAssistantScope(project)).toBe(state);
    expect(state.messages.map((message) => message.text)).toEqual([
      "Check login",
      "Started",
      "Pick a branch",
      "No access",
      "Fixed login",
    ]);
    expect(state.radar[0]).toMatchObject({
      title: "Final title",
      status: "done",
      latestSummary: "Fixed login",
    });
    for (const message of state.messages.slice(1)) {
      expect(message.linkedThreads?.[0]).toMatchObject({
        status: "done",
        latestSummary: "Fixed login",
      });
    }
    syncThreadMilestone(project, updated, "run-3");
    syncThreadMilestone(project, updated, "run-3");
    expect(getAssistantScope(project).messages).toHaveLength(6);
  });
});

it("derives milestones from native requests and final answers without echoing the prompt", () => {
  const { source } = makeThreadFixture();
  const run = RunId.make("run");
  const shell = { ...source, latestRunId: run, activeRunId: run, status: "running" } as const;
  const latest = { id: MessageId.make("answer"), updatedAt: source.updatedAt, text: "Answer" };
  const read = (overrides: Partial<typeof source>) =>
    assistantThreadMilestone(presentThreadShell(environmentId, { ...shell, ...overrides }));
  expect(read({ latestVisibleMessage: { ...latest, role: "assistant" } }).link).toMatchObject({
    status: "running",
  });
  const id = RuntimeRequestId.make("question");
  expect(
    read({
      status: "waiting",
      pendingRuntimeRequest: { id, kind: "user_input", createdAt: source.updatedAt },
      latestVisibleMessage: { ...latest, role: "assistant", text: "Which branch?" },
    }),
  ).toMatchObject({
    eventId: id,
    link: { status: "waiting_user", latestSummary: "Which branch?" },
  });
  expect(
    assistantThreadMilestone(makeThreadFixture({ hasPendingApprovals: true })).link.status,
  ).toBe("waiting_user");
  const end = { status: "completed", activeRunId: null } as const;
  expect(
    read({ ...end, latestVisibleMessage: { ...latest, role: "user" } }).link.latestSummary,
  ).toBe("Thread completed");
  expect(read({ ...end, latestVisibleMessage: { ...latest, role: "assistant" } })).toMatchObject({
    eventId: run,
    link: { status: "done", latestSummary: "Answer" },
  });
  expect(
    read({ activeRunId: null, status: "failed", lastError: "Authentication expired" }).link,
  ).toMatchObject({ status: "error", latestSummary: "Authentication expired" });
});

it("remembers only assistant locations and discards invalid search values", () => {
  expect(
    parseAssistantRouteSearch({
      project: " local:project ",
      thread: " t ",
      env: " local ",
      unrelated: true,
    }),
  ).toEqual({ project, thread: "t", env: "local" });
  expect(parseAssistantRouteSearch({ project: ["p"], thread: " ", env: 4 })).toEqual({});
  expect(isAssistantPath("/assistant/")).toBe(true);
  expect(isAssistantPath("/assistants")).toBe(false);
  const href = "/assistant?project=local%3Aproject&env=local&thread=t#details";
  rememberAssistantHref(href);
  rememberAssistantHref("/jtao?project=other");
  expect(readLastAssistantHref()).toBe(href);
  rememberAssistantHref("/assistant");
});
