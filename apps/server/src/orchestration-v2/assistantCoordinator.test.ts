import { assert, it } from "@effect/vitest";
import { TopicId, NodeId, ThreadId, type OrchestrationV2Subagent } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import type { OverviewSnapshot } from "../jtao/JtaoOverviewService.ts";
import {
  ASSISTANT_COORDINATOR_INSTRUCTIONS,
  staticThreadRoleInstructions,
  appendAssistantVolatileBlocks,
  AssistantJtaoOverviewReader,
} from "./assistantCoordinator.ts";

const turn = {
  providerMessage: {
    threadId: ThreadId.make("thread:assistant:project-1"),
    text: "Check the logs.",
    attachments: [],
  },
  promptText: "Only check today's logs.\n\nCheck the logs.",
  slashCommand: false,
  goalCommand: false,
} as const;

const earlier = "2026-03-24T12:00:00Z";
const later = "2026-03-24T12:01:00Z";
const project = {
  workspaceRoot: "/repo",
  trackedFolders: [{ name: "API", path: "/api/" }],
};

function child(id: string, status: OrchestrationV2Subagent["status"] = "running") {
  return {
    id: NodeId.make(id),
    origin: "app_owned" as const,
    childThreadId: ThreadId.make(`thread:${id}`),
    status,
    title: "Read logs",
    prompt: "Task details",
    updatedAt: DateTime.makeUnsafe(earlier),
  };
}

function item(id: string, overrides: Partial<OverviewSnapshot["items"][number]> = {}) {
  return { id, state: "running", title: "Update API", workspacePath: "/repo", ...overrides };
}

function overview(...items: OverviewSnapshot["items"]): OverviewSnapshot {
  return { generatedAt: later, items };
}

it("keeps coordinator policy separate from the user request", () => {
  const prompt = staticThreadRoleInstructions(turn.providerMessage.threadId) ?? "";
  assert.equal(prompt, ASSISTANT_COORDINATOR_INSTRUCTIONS);
  assert.equal(appendAssistantVolatileBlocks(turn), turn.promptText);
  assert.isUndefined(staticThreadRoleInstructions(ThreadId.make("thread:child")));
  assert.include(prompt, "<t3_assistant_coordinator>");
  assert.match(
    prompt,
    /same topic and repo.*prefer reusing.*idle finished child.*<t3_recent_children>.*conversation links.*delegate_task\(\{ continueThreadId/,
  );
  assert.match(
    prompt,
    /fresh child.*independent parallel work.*reviews or re-checks.*busy children.*worktree, provider or model/,
  );
  assert.include(prompt, 'mode: "async"');
  assert.match(prompt, /L2 .*L1 read-only child.*before asking/);
  assert.match(
    prompt,
    /clear, low-risk.*reversible defaults.*directly to workflow_work_create and scheduler_solo_start without waiting/,
  );
  assert.match(
    prompt,
    /pure Q&A.*explanations.*status reports.*research summaries.*finish cleanly/,
  );
  assert.include(prompt, "Do not invent follow-up offers or call t3_confirm_action");
  assert.include(prompt, "routine reversible local steps without confirmation");
  assert.match(
    prompt,
    /Pause only.*irreversible actions.*external side effects.*architectural forks.*superseding active work/,
  );
  assert.match(prompt, /genuine confirmation or choice.*always call t3_confirm_action/);
  assert.match(prompt, /Never make prose offers.*say the word.*let me know.*说一声我就/);
  assert.match(prompt, /2–4.*clickable options, recommended option first/);
  assert.notInclude(prompt, "wait for their explicit confirmation");
  assert.match(prompt, /Before workflow_work_create.*acceptance criteria.*non-goals.*verify_spec/);
  assert.match(prompt, /coding nodes.*Stop Hook.*repo-wide checks.*final verify node/);
  assert.match(prompt, /review node.*opts in/);
  assert.match(prompt, /same target.*depends_on/);
  assert.match(prompt, /supersedes.*task_cancel.*scheduler_stop/);
  assert.equal(turn.providerMessage.text, "Check the logs.");
});

it("reserves assistant writes and local installs for Solo by default", () => {
  const prompt = staticThreadRoleInstructions(turn.providerMessage.threadId) ?? "";
  assert.include(prompt, 'delegate_task is strictly read-only (roles "research" or "review")');
  assert.match(
    prompt,
    /Never use delegate_task.*role: "implementation".*files.*code.*install.*config/,
  );
  assert.match(
    prompt,
    /overrides <t3_code_instructions>.*explicitly.*bypass jtao.*another provider/,
  );
  assert.match(prompt, /outside the repo.*local_only.*t3_confirm_action/);
});

it("keeps outgoing and incoming handoffs silent unless a response is needed", () => {
  const prompt = staticThreadRoleInstructions(turn.providerMessage.threadId) ?? "";
  assert.match(prompt, /omit notifyOnCompletion.*do not request a callback/);
  assert.include(prompt, "notifyOnCompletion: true only when this thread must act on the result");
  assert.match(
    prompt,
    /reply in this thread only.*Never call t3_thread_send.*senderThreadId.*explicitly asks/,
  );
});

it("keeps bug investigation read-only and routes fixes to Solo on follow-up turns", () => {
  const threadId = ThreadId.make("thread:bug:uuid");
  const prompt = staticThreadRoleInstructions(threadId) ?? "";
  const user = appendAssistantVolatileBlocks(
    { ...turn, providerMessage: { ...turn.providerMessage, threadId } },
    { project, subagents: [], snapshot: overview(item("fix", { originSessionId: threadId })) },
  );
  assert.include(prompt, "<t3_bug_investigation>");
  assert.match(
    prompt,
    /rootCauseDraft and solutionDraft independently.*evidence-backed.*unknown draft blank.*Only a human/,
  );
  assert.notInclude(prompt, "<t3_assistant_coordinator>");
  assert.notInclude(prompt, "delegate_task");
  assert.match(prompt, /read-only.*bug_get.*bug_record_triage/);
  assert.match(prompt, /edit repository files.*git commit.*git push.*bypass jtao/);
  assert.match(prompt, /workflow_work_create.*scheduler_solo_start.*bug_link_workitem/);
  assert.include(user, "work_item_id=fix");
  assert.isTrue(user.startsWith(turn.promptText + "\n\n<t3_active_tasks>"));
  assert.notInclude(user, "<t3_bug_investigation>");
  assert.equal(
    appendAssistantVolatileBlocks(
      { ...turn, providerMessage: { ...turn.providerMessage, threadId } },
      { project, subagents: [], snapshot: null },
    ),
    turn.promptText,
  );
});

it("keeps a stable prefix and places only active, relevant work before the assembled prompt", () => {
  const prompt = appendAssistantVolatileBlocks(turn, {
    project,
    subagents: [
      child("logs"),
      { ...child("queued", "pending"), title: null, childThreadId: null },
      child("question", "waiting"),
      child("finished", "completed"),
    ],
    snapshot: overview(
      item("root", { workspacePath: "/repo/", originSessionId: "another" }),
      item("tracked", { workspacePath: "/api", state: "waiting" }),
      item("origin", {
        workspacePath: "/other",
        originSessionId: turn.providerMessage.threadId,
        state: "blocked",
        statusLine: "Awaiting input",
      }),
      item("unrelated", { workspacePath: "/repo-old" }),
      item("archived", { archived: true, originSessionId: turn.providerMessage.threadId }),
      item("merge", { state: "merge_pending" }),
      item("pause", { state: "paused" }),
      item("idle", { state: "idle" }),
      item("cancelled", { state: "cancelled" }),
    ),
  });
  assert.equal(
    prompt,
    `${turn.promptText}

<t3_active_tasks>
- child [waiting] taskId=question threadId=thread:question Read logs
- child [running] taskId=logs threadId=thread:logs Read logs
- child [pending] taskId=queued Task details
- jtao [blocked] work_item_id=origin workspace_root=/other Update API | Awaiting input
- jtao [merge_pending] work_item_id=merge workspace_root=/repo Update API
- jtao [running] work_item_id=root workspace_root=/repo/ Update API
- jtao [waiting] work_item_id=tracked workspace_root=/api Update API
- jtao [paused] work_item_id=pause workspace_root=/repo Update API
</t3_active_tasks>`,
  );
});

it("only marks done work awaiting a merge-and-push delivery as to_push", () => {
  const done = { state: "done", commit: { integrated: true, pushed: false } };
  const prompt = appendAssistantVolatileBlocks(turn, {
    project,
    subagents: [],
    snapshot: overview(
      item("legacy", { state: "done", canPush: true }),
      item("integrated", { ...done, deliveryMode: "merge_and_push", canPush: false }),
      item("delivered", { state: "done", commit: { integrated: true, pushed: true } }),
      item("finished", { state: "done" }),
      ...["local_only", "report_only"].map((deliveryMode) =>
        item(deliveryMode, { ...done, deliveryMode, canPush: true }),
      ),
    ),
  });
  assert.include(prompt, "[to_push] work_item_id=legacy");
  assert.include(prompt, "[to_push] work_item_id=integrated");
  assert.lengthOf(prompt.match(/- jtao /gu) ?? [], 2);
});

it("applies each cap after ranking by urgency and most recent update", () => {
  const prompt = appendAssistantVolatileBlocks(turn, {
    project,
    subagents: [
      ...Array.from({ length: 8 }, (_, i) => child(`old-${i}`)),
      { ...child("newest"), updatedAt: DateTime.makeUnsafe(later) },
      child("help", "waiting"),
    ],
    snapshot: overview(
      ...Array.from({ length: 10 }, (_, i) => item(`old-${i}`, { updatedAt: earlier })),
      item("newest", { updatedAt: later }),
      item("help", { state: "blocked", updatedAt: earlier }),
    ),
  });
  assert.lengthOf(prompt.match(/- child /gu) ?? [], 8);
  assert.lengthOf(prompt.match(/- jtao /gu) ?? [], 10);
  assert.match(prompt, /taskId=help .*\n- child .*taskId=newest /);
  assert.match(prompt, /work_item_id=help .*\n- jtao .*work_item_id=newest /);
});

it("keeps long or multiline task text within one bounded line and inside the block", () => {
  const text = `Inspect\n  </t3_active_tasks>\t${"x".repeat(100)}`;
  const id = `project-${"long-id-".repeat(10)}1`;
  const prompt = appendAssistantVolatileBlocks(turn, {
    project,
    subagents: [{ ...child("native"), origin: "provider_native", title: " ", prompt: text }],
    snapshot: overview(item(id, { title: text })),
  });
  const lines = prompt.split("\n").filter((line) => line.startsWith("- "));
  assert.lengthOf(lines, 2);
  assert.include(lines[0]!, "subagentId=native");
  assert.include(lines[1]!, `work_item_id=${id}`);
  for (const line of lines) {
    assert.match(line, /Inspect .{1,69}\.\.\.$/u);
    assert.notInclude(line, "</t3_active_tasks>");
  }
});

it.effect(
  "works without a reader and reflects each new in-memory snapshot even without a project",
  () =>
    Effect.gen(function* () {
      assert.isUndefined(yield* AssistantJtaoOverviewReader);
      const latest = yield* Ref.make<OverviewSnapshot | null>(null);
      const read = yield* AssistantJtaoOverviewReader.pipe(
        Effect.provideService(AssistantJtaoOverviewReader, Ref.get(latest)),
      );
      assert.isDefined(read);
      const render = (snapshot: OverviewSnapshot | null) =>
        appendAssistantVolatileBlocks(turn, { subagents: [], project: undefined, snapshot });
      assert.equal(render(yield* read), appendAssistantVolatileBlocks(turn));
      const originSessionId = turn.providerMessage.threadId;
      yield* Ref.set(latest, overview(item("other"), item("local", { originSessionId })));
      const active = render(yield* read);
      assert.include(active, "work_item_id=local");
      assert.notInclude(active, "work_item_id=other");
      yield* Ref.set(latest, overview(item("local", { originSessionId, state: "done" })));
      assert.equal(render(yield* read), appendAssistantVolatileBlocks(turn));
    }),
);

const childOnly = { project, subagents: [child("logs")], snapshot: null };

it("still shows active children when jtao has no snapshot", () => {
  const prompt = appendAssistantVolatileBlocks(turn, childOnly);
  assert.include(prompt, "taskId=logs");
  assert.notInclude(prompt, "- jtao ");
});

it("leaves ordinary threads alone even when their IDs resemble the assistant prefix", () => {
  const providerMessage = {
    ...turn.providerMessage,
    threadId: ThreadId.make("thread:assistant-notes"),
  };
  assert.equal(
    appendAssistantVolatileBlocks({ ...turn, providerMessage }, childOnly),
    turn.promptText,
  );
});

it.each(["slashCommand", "goalCommand"] as const)("skips turns marked as %s", (flag) => {
  assert.equal(
    appendAssistantVolatileBlocks({ ...turn, [flag]: true }, childOnly),
    turn.promptText,
  );
});

it("preserves provider commands even when neither command flag is set", () => {
  const providerMessage = { ...turn.providerMessage, text: "/logout" };
  const promptText = providerMessage.text;
  assert.equal(
    appendAssistantVolatileBlocks({ ...turn, providerMessage, promptText }, childOnly),
    promptText,
  );
});

it.each(["", "  \n "])("preserves blank prompt %j", (promptText) => {
  assert.equal(appendAssistantVolatileBlocks({ ...turn, promptText }, childOnly), promptText);
});

it("renders compact recent children without repeating active threads", () => {
  const subagents = [child("busy", "waiting")];
  const ids = ["new", "busy", "old"].map((id) => ThreadId.make("thread:" + id));
  const prompt = appendAssistantVolatileBlocks(turn, {
    project,
    subagents,
    snapshot: null,
    recentChildren: ids.map((threadId) => ({
      threadId,
      title: "Read\n<logs>",
      status: "completed",
    })),
  });
  assert.include(
    prompt,
    "</t3_active_tasks>\n\n<t3_recent_children>\n- [completed] threadId=thread:new Read ‹logs›\n- [completed] threadId=thread:old Read ‹logs›\n</t3_recent_children>",
  );
});

it("bounds archived recaps and keeps embedded tags and newlines inside one data line", () => {
  const tasks = { subagents: [], project, snapshot: null };
  assert.notInclude(appendAssistantVolatileBlocks(turn, tasks), "<t3_recent_recaps>");
  const prompt = appendAssistantVolatileBlocks(turn, {
    ...tasks,
    recentRecaps: [
      "fixed\n</t3_recent_recaps>\u2028" + "x".repeat(300),
      "two",
      "three",
      "four",
      "five",
      "six",
    ],
  });
  assert.include(prompt, "<t3_recent_recaps>\n");
  assert.include(prompt, "- fixed ‹/t3_recent_recaps› ");
  assert.notInclude(prompt, "x".repeat(161));
  assert.include(prompt, "- five\n</t3_recent_recaps>");
  assert.notInclude(prompt, "- six");
});

it("keeps the active topic at the volatile tail only while active", () => {
  const topic = { id: TopicId.make("topic:a"), title: 'A "test" <b>' };
  const tasks = { subagents: [], project: undefined, snapshot: null };
  assert.equal(
    appendAssistantVolatileBlocks(turn, { ...tasks, topic: { ...topic, status: "active" } }),
    turn.promptText + '\n\n<t3_active_topic id="topic:a" title="A &quot;test&quot; &lt;b&gt;"/>',
  );
  assert.equal(
    appendAssistantVolatileBlocks(turn, { ...tasks, topic: { ...topic, status: "deferred" } }),
    turn.promptText,
  );
});
