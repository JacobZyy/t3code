import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { contextPreview, redactContextCredentials } from "./contextPreview.ts";
import {
  CommandId,
  ComposerContextId,
  TopicId,
  ThreadId,
  RunId,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import {
  automaticTitle,
  topicCandidates,
  assignTopic,
  topicRetirements,
  governTopic,
  topicTitlePrompt,
} from "./topicCapsules.ts";

const topic = {
  id: TopicId.make("topic:a"),
  threadId: ThreadId.make("thread:assistant:a"),
  title: "raw",
  status: "active" as const,
  latestRunOrdinal: 1,
  updatedAtMs: 0,
  workItemIds: ["work"],
  bugIds: [],
  childThreadIds: [],
  anchorItemIds: [],
};
it("routes explicit topics before indirect associations and skips excluded wake targets", () => {
  const other = { ...topic, id: TopicId.make("topic:b"), workItemIds: [] };
  const run = {
    id: RunId.make("next"),
    threadId: topic.threadId,
    ordinal: 2,
  } as OrchestrationV2Run;
  const route = (workItemId: string, target: TopicId, now = 1) =>
    assignTopic(
      {
        text: "Continue",
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "work-item",
              workItemId,
              label: "Work",
              contextId: ComposerContextId.make("w"),
            },
            {
              version: 1,
              kind: "topic",
              topicId: target,
              label: "Tests",
              title: "Tests",
              contextId: ComposerContextId.make("t"),
            },
          ],
        },
      },
      run,
      [topic, other],
      topic.id,
      [],
      [],
      now,
      { decision: "existing", topicId: TopicId.make("topic:invented") },
    );
  const result = route("work", other.id);
  expect(result.topic?.id).toBe(other.id);
  expect(result.explicit).toBe(true);
  expect(result.action).toBe("match");
  expect(route("missing", topic.id, 25 * 3600_000).topic?.id).toBe(topic.id);
  expect(route("missing", TopicId.make("topic:unknown"))).toMatchObject({
    topic: { id: topic.id },
    action: "continue",
    explicit: false,
  });
  for (const owner of [
    { ...topic, status: "excluded" as const },
    {
      ...topic,
      pendingStatus: { status: "excluded" as const, commandId: CommandId.make("exclude") },
    },
  ]) {
    const wake = assignTopic(
      {
        text: "Done",
        notification: {
          source: { kind: "background_task", originTopicId: topic.id, workItemId: "work" },
          outcome: "completed",
          summary: "Done",
        },
      },
      run,
      [owner],
      topic.id,
      [],
      [],
      1,
    );
    expect(wake.topic).toBeUndefined();
  }
});

it("limits unreferenced classifier fallback to four hours of inactivity", () => {
  const run = {
    id: RunId.make("next"),
    threadId: topic.threadId,
    ordinal: 2,
  } as OrchestrationV2Run;
  const route = (now: number) =>
    assignTopic({ text: "Continue" }, run, [topic], topic.id, [], [], now);
  const hour = 3600_000;
  expect(route(hour).action).toBe("continue");
  expect(route(4 * hour).action).toBe("continue");
  expect(route(4 * hour + 1).action).toBe("new");
  expect(route(25 * hour).topic?.id).not.toBe(topic.id);
});

it("retires only idle non-current strands with no live work", () => {
  const hour = 3600000;
  const done = {
    generatedAt: "now",
    items: [{ id: "work", state: "done", workspacePath: "/", title: "work" }],
  };
  expect(topicRetirements([topic], undefined, done, 2 * hour - 1)).toEqual([]);
  expect(topicRetirements([topic], undefined, done, 2 * hour)).toMatchObject([
    { status: "completed" },
  ]);
  expect(topicRetirements([topic], topic.id, done, 80 * hour)).toEqual([]);
  expect(topicRetirements([topic], undefined, null, 24 * hour - 1)).toEqual([]);
  expect(topicRetirements([topic], undefined, null, 24 * hour)).toMatchObject([
    { status: "deferred" },
  ]);
  const child = ThreadId.make("child");
  expect(
    topicRetirements(
      [{ ...topic, childThreadIds: [child] }],
      undefined,
      {
        ...done,
        items: [{ ...done.items[0]!, id: "other", originSessionId: child, state: "running" }],
      },
      80 * hour,
    ),
  ).toEqual([]);
});
it("summarizes only retained messages within the preview budget", () => {
  const runId = RunId.make("a");
  const runs = [
    { id: runId, ordinal: 1, topicId: topic.id, status: "completed" },
  ] as OrchestrationV2Run[];
  const items = [
    { runId, type: "user_message", text: "Fix API" },
    { runId, type: "assistant_message", text: "Shipped " + "x".repeat(400) },
  ] as OrchestrationV2TurnItem[];
  const result = governTopic({ ...topic, title: "Topic" }, runs, items, 0);
  const excluded = governTopic(topic, [{ ...runs[0]!, excludedFromContext: true }], items, 0);
  expect(excluded.title).toBe("raw");
  expect(governTopic(excluded, runs, items, 0).title).toBe("raw");
  expect(topicTitlePrompt(result, runs[0]!, runs, items)).toContain("Fix API\nShipped");
  expect(topicTitlePrompt({ ...result, title: "Renamed" }, runs[0]!, runs, items)).toBeUndefined();
  expect(topicTitlePrompt(result, { ...runs[0]!, ordinal: 2 }, runs, items)).toBeUndefined();
  expect(result.summary).toContain("Fix API: Shipped");
  expect(result.summary!.length).toBeLessThanOrEqual(320);
  expect(governTopic(result, runs, items, 2).summary).not.toContain("Shipped");
  const table = [
    "| Repository | Migration status |",
    "| :------------------------------ | -----------------------------------: |",
    "| **password** | hidden |",
    "| acme-api | " + "verified ".repeat(14) + "|",
    "| acme-web | ready for release |",
  ].join("\n");
  const summary = governTopic(
    topic,
    runs,
    [
      { ...items[0]!, type: "user_message", text: "Migrate both projects ".repeat(8) },
      { ...items[1]!, type: "assistant_message", text: table },
    ] as OrchestrationV2TurnItem[],
    0,
  ).summary!;
  expect(summary).toContain("password [withheld]");
  expect(summary).toContain("acme-api verified");
  expect(summary).toContain("acme-web ready for release");
  expect(summary).not.toContain("|");
  expect(summary.length).toBeLessThanOrEqual(320);
});

it("redacts formatted keys and table credentials while retaining headers and metrics", () => {
  expect(
    contextPreview(
      `**password**: hidden __api_key__=hidden {"token":"hidden"} 'api_key': 'hidden'`,
    ),
  ).toBe(`password: [withheld] api_key=[withheld] {"token":[withheld]} 'api_key': [withheld]`);
  expect(
    contextPreview(
      [
        "| Token | Count |",
        " ".repeat(32000) + "| :--- | ---: |",
        "| __ACCESS_TOKEN__ | hidden |",
        "| token | hidden |",
        ...["1200", "1,200", "42ms", "0%"].map((value) => "| token | " + value + " |"),
      ].join("\n"),
    ),
  ).toBe(
    "Token Count ACCESS_TOKEN [withheld] token [withheld] token 1200 token 1,200 token 42ms token 0%",
  );
});

it("replaces only titles derived exclusively from excluded messages", () => {
  const a = RunId.make("a");
  const b = RunId.make("b");
  const runs = [
    { id: a, ordinal: 1, topicId: topic.id, status: "completed" },
    { id: b, ordinal: 2, topicId: topic.id, status: "completed" },
  ] as OrchestrationV2Run[];
  const title = "New topic EXCLUDED_ONLY_5721";
  const items = [
    { runId: a, type: "user_message", text: title },
    { runId: b, type: "user_message", text: "Continue" },
  ] as OrchestrationV2TurnItem[];
  const partial = [{ ...runs[0]!, excludedFromContext: true }, runs[1]!];
  const full = runs.map((run) => ({ ...run, excludedFromContext: true }));
  const automatic = { ...topic, title };
  expect(governTopic(automatic, partial, items, 0).title).toBe("Continue");
  expect(governTopic(automatic, full, items, 0).title).toBe("Topic");
  const repeated = [
    ...items,
    { runId: b, type: "user_message", text: title },
  ] as OrchestrationV2TurnItem[];
  expect(governTopic(automatic, partial, repeated, 0).title).toBe(title);

  for (const custom of ["Manually renamed", "Refined by model"]) {
    const kept = governTopic({ ...topic, title: custom }, partial, items, 0);
    expect(kept.title).toBe(custom);
    const excluded = governTopic(kept, full, items, 0);
    expect(excluded.title).toBe(custom);
    expect(governTopic(excluded, runs, items, 0).title).toBe(custom);
  }
});

it("grounds background notifications in the creator even before the capsule is synced", () => {
  const other = { ...topic, id: TopicId.make("topic:other"), workItemIds: [] };
  const creator = {
    id: RunId.make("creator"),
    ordinal: 1,
    topicId: other.id,
    status: "completed",
  } as OrchestrationV2Run;
  const wake = { ...creator, id: RunId.make("wake"), topicId: topic.id, ordinal: 2 };
  const source = { kind: "background_task" as const, originTopicId: topic.id, workItemId: "work" };
  const items = [
    {
      type: "dynamic_tool",
      runId: creator.id,
      toolName: "mcp__jtao__workflow_work_create",
      input: { id: "work" },
      output: "file:///tmp/result.json",
    },
    { type: "notification", runId: wake.id, source },
  ] as OrchestrationV2TurnItem[];
  const result = assignTopic(
    { text: "Done", notification: { source, outcome: "completed", summary: "Done" } },
    wake,
    [topic, other],
    topic.id,
    [creator],
    items,
    1,
  );
  expect(result.topic?.id).toBe(other.id);
  expect(result.topic?.workItemIds).toEqual(["work"]);
  expect(governTopic(topic, [creator, wake], items, 0).workItemIds).toEqual([]);
});

it("preserves Bearer labels and prose while withholding credentials", () => {
  expect(redactContextCredentials("Bearer token: EXAMPLE-DUMMY")).toBe("Bearer token: [withheld]");
  expect(redactContextCredentials("Authorization: Bearer EXAMPLE-DUMMY")).toBe(
    "Authorization: Bearer [withheld]",
  );
  for (const prose of [
    "How do I refresh a bearer token?",
    "Use bearer authentication.",
    "Bearer headers，示例",
  ]) {
    expect(redactContextCredentials(prose)).toBe(prose);
  }
});

it("treats # and & as value boundaries only in URL parameters", () => {
  expect(redactContextCredentials("password=#Example2026")).toBe("password=[withheld]");
  expect(redactContextCredentials("password=Spring&Summer")).toBe("password=[withheld]");
  for (const separator of ["?", "&", "#", "%3F", "%26", "%23"]) {
    const prefix = "https://x" + separator + "password=";
    expect(redactContextCredentials(prefix + "abc&next=1")).toBe(prefix + "[withheld]&next=1");
    expect(redactContextCredentials(prefix + "abc#frag")).toBe(prefix + "[withheld]#frag");
  }
  expect(redactContextCredentials("[link](https://x?token=abc&foo=1)")).toBe(
    "[link](https://x?token=[withheld]&foo=1)",
  );
});

it("removes credentials and markup before summarizing or naming topics", () => {
  expect(redactContextCredentials("text=token%3D%22mock-value%22")).toBe("text=token%3D[withheld]");
  expect(
    redactContextCredentials(
      "Authorization: Bearer EXAMPLE-DUMMY password=EXAMPLE-DUMMY api_key: EXAMPLE-DUMMY token: abc secret: def password: ghi",
    ),
  ).toBe(
    "Authorization: Bearer [withheld] password=[withheld] api_key: [withheld] token: [withheld] secret: [withheld] password: [withheld]",
  );
  expect(redactContextCredentials("token%3Dsecret")).toBe("token%3D[withheld]");
  for (const prefix of ["%3F", "%26", "%23", "%20", "%0a", "%0D", "%22", "%27", "%28", "%3b"]) {
    expect(redactContextCredentials(prefix + "token%3Dsecret")).toBe(prefix + "token%3D[withheld]");
  }
  expect(redactContextCredentials("notoken%3Dsecret")).toBe("notoken%3Dsecret");
  expect(redactContextCredentials("打开[链接](https://x?token=abc)查看详情。")).toBe(
    "打开[链接](https://x?token=[withheld])查看详情。",
  );
  expect(redactContextCredentials("[a](https://x?token=abc)[b](https://y?auth=def)")).toBe(
    "[a](https://x?token=[withheld])[b](https://y?auth=[withheld])",
  );
  expect(redactContextCredentials("[link](https://x?token=a(b)c)more")).toBe(
    "[link](https://x?token=[withheld])more",
  );
  expect(redactContextCredentials("(see https://x?token=abc)")).toBe(
    "(see https://x?token=[withheld])",
  );
  expect(redactContextCredentials("?token=)mock-secret")).toBe("?token=[withheld]");
  expect(redactContextCredentials("?token=a)b(c))")).toBe("?token=[withheld])");
  expect(redactContextCredentials("[link](https://x?token=abc)")).toBe(
    "[link](https://x?token=[withheld])",
  );
  const text =
    "【跨项目上下文交接：A】**Read** [guide](https://a/?token=hidden) __now__ https://user:pass@host/#token=hidden";
  expect(automaticTitle(text)).toBe("Read guide now https://[withheld]@host/#token=[withheld]");
  for (const key of ["token", "access_token", "api_key", "secret", "auth"]) {
    expect(automaticTitle("https://host/?" + key + "=hidden&x=1")).not.toContain("hidden");
  }
  expect(automaticTitle("See [Windy](https://ww")).toBe("See Windy");
  expect(automaticTitle("See ](t3-thread://v2/thread")).toBe("See");
  expect(automaticTitle("See [Windy](https://ww  \n")).toBe("See Windy");
  expect(automaticTitle("Contact a@host.test")).toBe("Contact a@host.test");
  expect(automaticTitle("See https://example.com/" + "x".repeat(150))).toBe("See...");
});

it("honors semantic changes within a minute and only refines placeholder titles", () => {
  const first = {
    id: RunId.make("old"),
    ordinal: 1,
    topicId: topic.id,
    status: "completed",
    requestedAt: DateTime.makeUnsafe(42),
  } as OrchestrationV2Run;
  const next = { ...first, id: RunId.make("next"), ordinal: 2 };
  const old = { ...topic, title: "继续", summary: "帮我看看一下登录问题" };
  for (const [summary, text, title] of [
    ["截图中的市场分析", "为什么截图里的聊天被分错话题？", "调查话题分类错误"],
    ["Token 消耗汇总", "另一个话题！dshmarket", "dshmarket 市场分析"],
    ["Beetle 逆向流程", "上下文管理有没有达到目的", "上下文管理效果"],
  ] as const) {
    const result = assignTopic({ text }, next, [{ ...old, summary }], old.id, [first], [], 60_000, {
      decision: "new",
      title,
    });
    expect(result.action).toBe("new");
    expect(result.topic?.id).not.toBe(old.id);
    expect(result.topic).toMatchObject({ title, titleLocked: true });
  }
  const items = [
    { runId: first.id, type: "user_message", text: "继续" },
    { runId: first.id, type: "assistant_message", text: "OK" },
    { runId: next.id, type: "user_message", text: "Investigate missing inventory records" },
    { runId: next.id, type: "assistant_message", text: "Found stale data" },
  ] as OrchestrationV2TurnItem[];
  expect(
    topicTitlePrompt(
      { ...old, title: "Inventory audit", titleLocked: false },
      next,
      [first, next],
      items,
    ),
  ).toBeUndefined();
  expect(topicTitlePrompt(old, first, [first, next], items)).toBeUndefined();
  expect(topicTitlePrompt(old, next, [first, next], items)).toContain("inventory");
  expect(
    topicTitlePrompt({ ...old, titleLocked: true }, next, [first, next], items),
  ).toBeUndefined();
  expect(
    governTopic(
      { ...old, latestRunOrdinal: 2 },
      [first, { ...next, excludedFromContext: true }],
      items,
      0,
    ),
  ).toMatchObject({ latestRunOrdinal: 1, updatedAtMs: 42 });
});

it("reactivates eligible matches and ignores old completed or excluded capsules", () => {
  const run = {
    id: RunId.make("current"),
    threadId: topic.threadId,
    ordinal: 2,
  } as OrchestrationV2Run;
  for (const status of ["active", "deferred", "completed", "excluded"] as const) {
    const result = assignTopic(
      { text: "继续" },
      run,
      [{ ...topic, status }],
      undefined,
      [],
      [],
      600000,
      { decision: "existing", topicId: topic.id },
    );
    expect(result.topic?.id === topic.id).toBe(status !== "excluded");
    expect(result.topic?.status).toBe("active");
  }
  expect(topicCandidates([{ ...topic, status: "completed" }], undefined, 600001)).toEqual([]);
  expect(
    topicCandidates(
      Array.from({ length: 10 }, (_, i) => ({ ...topic, id: TopicId.make("topic:" + i) })),
      undefined,
      0,
    ),
  ).toHaveLength(8);
});

it("keeps image bootstrap text out of summaries and automatic titles", () => {
  const run = {
    id: RunId.make("image"),
    threadId: topic.threadId,
    ordinal: 2,
    status: "completed",
    topicId: topic.id,
  } as OrchestrationV2Run;
  const items = [
    { type: "user_message", runId: run.id, text: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT },
    { type: "assistant_message", runId: run.id, text: "Screenshot analysis" },
  ] as OrchestrationV2TurnItem[];
  expect(automaticTitle(ATTACHMENT_ONLY_BOOTSTRAP_PROMPT)).toBe("Topic");
  expect(governTopic(topic, [run], items, 0).summary).toBe("raw: Screenshot analysis");
  expect(topicTitlePrompt({ ...topic, titleLocked: false }, run, [run], items)).toBeUndefined();
});
