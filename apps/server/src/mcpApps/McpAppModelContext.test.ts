import { ThreadId, TurnItemId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import * as McpAppModelContext from "./McpAppModelContext.ts";

const database = NodeSqliteClient.layer({ filename: ":memory:" });
const layer = it.layer(
  Layer.merge(database, McpAppModelContext.layer.pipe(Layer.provide(database))),
);

const threadId = ThreadId.make("thread-context");
const forkId = ThreadId.make("thread-context-fork");

const insertAppItem = (itemId: string, runId: string, runStatus: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${runId}, ${threadId}, ${runId.length}, 'codex', ${runStatus}, '2026-01-01', '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
      VALUES (${itemId}, ${threadId}, ${runId}, 0, 'dynamic_tool', 'completed', '2026-01-01', '{}')
    `;
  });

const set = (thread: ThreadId, itemId: string, text: string) =>
  Effect.gen(function* () {
    const store = yield* McpAppModelContext.McpAppModelContext;
    yield* store.set({
      threadId: thread,
      itemId: TurnItemId.make(itemId),
      server: "todos",
      tool: "list_todos",
      text,
    });
  });

const texts = (thread: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* McpAppModelContext.McpAppModelContext;
    const entries = yield* store.forThread(thread);
    return entries.map((entry) => entry.text);
  });

layer("McpAppModelContext", (it) => {
  it.effect("sends only apps still in the thread's history, including a fork's", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      yield* insertAppItem("item-kept", "run-a", "completed");
      yield* insertAppItem("item-rolled-back", "run-bb", "rolled_back");
      yield* set(threadId, "item-kept", "kept");
      yield* set(threadId, "item-rolled-back", "from a rolled-back run");
      yield* set(threadId, "item-deleted", "from an item that is gone");

      yield* set(forkId, "item-kept", "from the fork");
      yield* set(forkId, "item-rolled-back", "inherited before the rollback");

      assert.deepEqual(yield* texts(threadId), ["kept"]);
      assert.deepEqual(yield* texts(forkId), ["from the fork", "inherited before the rollback"]);

      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json='{"excludedFromContext":true}' WHERE run_id='run-a'`;
      assert.deepEqual(yield* texts(threadId), []);
      assert.deepEqual(yield* texts(forkId), ["inherited before the rollback"]);
      yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json='{"excludedFromContext":false}' WHERE run_id='run-a'`;
      assert.deepEqual(yield* texts(threadId), ["kept"]);
      assert.deepEqual(yield* texts(forkId), ["from the fork", "inherited before the rollback"]);
      yield* sql`INSERT INTO orchestration_v2_projection_threads
(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
VALUES (${threadId},'project','context','codex','full-access','default','2026-01-01','2026-01-01','{"contextClearedAfterRunOrdinal":5}')`;
      assert.deepEqual(yield* texts(threadId), []);
      yield* set(threadId, "item-kept", "");
      assert.deepEqual(yield* texts(threadId), []);
    }),
  );

  it.effect("keeps notes across a scheduled fresh run and drops them after a /clear run", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const clearThreadId = ThreadId.make("thread-context-clear");
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('run-clear-base', ${clearThreadId}, 1, 'codex', 'completed', '2026-01-01', '{}')
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
        VALUES ('item-before-clear', ${clearThreadId}, 'run-clear-base', 0, 'dynamic_tool', 'completed', '2026-01-01', '{}')
      `;
      yield* set(clearThreadId, "item-before-clear", "kept-before-clear");
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
        VALUES (
          'msg-scheduled-item', ${clearThreadId}, 'run-clear-base', 1, 'user_message', 'completed',
          '2026-01-01', ${JSON.stringify({ messageId: "msg-scheduled", scheduledTaskId: "task-1" })}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES (
          'run-scheduled-fresh', ${clearThreadId}, 10, 'codex', 'completed', '2026-01-01',
          ${JSON.stringify({ freshContext: true, startedAt: "2026-01-01", userMessageId: "msg-scheduled" })}
        )
      `;
      assert.deepEqual(yield* texts(clearThreadId), ["kept-before-clear"]);

      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
        VALUES (
          'msg-clear-item', ${clearThreadId}, 'run-clear', 2, 'user_message', 'completed',
          '2026-01-01', ${JSON.stringify({ messageId: "msg-clear" })}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES (
          'run-clear', ${clearThreadId}, 11, 'codex', 'completed', '2026-01-01',
          ${JSON.stringify({ freshContext: true, startedAt: "2026-01-01", userMessageId: "msg-clear" })}
        )
      `;
      assert.deepEqual(yield* texts(clearThreadId), []);
    }),
  );

  it.effect("sends a provider each note under a key free of the server's free-text name", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const store = yield* McpAppModelContext.McpAppModelContext;
      const itemId = "turn-item:provider:codex:native-item:call-1";
      yield* insertAppItem(itemId, "run-key", "completed");
      yield* store.set({
        threadId,
        itemId: TurnItemId.make(itemId),
        server: "my tools>",
        tool: "list",
        text: "2 overdue",
      });

      const sent = yield* McpAppModelContext.forProvider(store, threadId);
      assert.deepEqual(
        sent.map(({ key, text }) => ({ key, text })),
        [{ key: "mcp_app_turn-item_provider_codex_native-item_call-1", text: "2 overdue" }],
      );
    }),
  );

  it.effect("drops inherited MCP notes in a forked thread when the source run is excluded", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const sourceThread = ThreadId.make("thread-source-exclude");
      const forkedThread = ThreadId.make("thread-fork-exclude");
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES
          ('run-src-1', ${sourceThread}, 1, 'codex', 'completed', '2026-01-01', '{"excludedFromContext":true}'),
          ('run-src-2', ${sourceThread}, 2, 'codex', 'completed', '2026-01-01', '{}')
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
        VALUES
          ('item-src-excluded', ${sourceThread}, 'run-src-1', 0, 'dynamic_tool', 'completed', '2026-01-01', '{}'),
          ('item-src-kept', ${sourceThread}, 'run-src-2', 1, 'dynamic_tool', 'completed', '2026-01-01', '{}')
      `;
      yield* set(forkedThread, "item-src-excluded", "secret note from excluded source run");
      yield* set(forkedThread, "item-src-kept", "kept note from source run");

      assert.deepEqual(yield* texts(forkedThread), ["kept note from source run"]);
    }),
  );

  it.effect(
    "respects source-thread contextClearedAfterRunOrdinal and freshContext boundaries on inherited MCP notes",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;
        const sourceThread = ThreadId.make("thread-source-cleared");
        const forkedThread = ThreadId.make("thread-fork-cleared");
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads
            (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
          VALUES
            (${sourceThread}, 'project', 'source', 'codex', 'full-access', 'default', '2026-01-01', '2026-01-01', '{"contextClearedAfterRunOrdinal":2}'),
            (${forkedThread}, 'project', 'fork', 'codex', 'full-access', 'default', '2026-01-01', '2026-01-01', '{}')
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs
            (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
          VALUES
            ('run-src-pre-1', ${sourceThread}, 1, 'codex', 'completed', '2026-01-01', '{}'),
            ('run-src-pre-2', ${sourceThread}, 2, 'codex', 'completed', '2026-01-01', '{}'),
            ('run-src-post-3', ${sourceThread}, 3, 'codex', 'completed', '2026-01-01', '{}'),
            ('run-src-post-4', ${sourceThread}, 4, 'codex', 'completed', '2026-01-01', '{}')
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items
            (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
          VALUES
            ('item-src-pre-1', ${sourceThread}, 'run-src-pre-1', 0, 'dynamic_tool', 'completed', '2026-01-01', '{}'),
            ('item-src-pre-2', ${sourceThread}, 'run-src-pre-2', 1, 'dynamic_tool', 'completed', '2026-01-01', '{}'),
            ('item-src-post-3', ${sourceThread}, 'run-src-post-3', 2, 'dynamic_tool', 'completed', '2026-01-01', '{}'),
            ('item-src-post-4', ${sourceThread}, 'run-src-post-4', 3, 'dynamic_tool', 'completed', '2026-01-01', '{}')
        `;
        yield* set(forkedThread, "item-src-pre-1", "before source watermark");
        yield* set(forkedThread, "item-src-pre-2", "at source watermark");
        yield* set(forkedThread, "item-src-post-3", "after source watermark");
        yield* set(forkedThread, "item-src-post-4", "after source fresh clear");

        assert.deepEqual(yield* texts(forkedThread), [
          "after source watermark",
          "after source fresh clear",
        ]);

        // A started non-scheduled freshContext run on the source thread also advances its boundary.
        yield* sql`
          UPDATE orchestration_v2_projection_runs
          SET payload_json = '{"freshContext":true,"startedAt":"2026-01-01","userMessageId":"msg-src-fresh"}'
          WHERE run_id = 'run-src-post-4'
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items
            (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
          VALUES
            ('msg-src-fresh-item', ${sourceThread}, 'run-src-post-4', 4, 'user_message', 'completed', '2026-01-01', '{"messageId":"msg-src-fresh"}')
        `;
        assert.deepEqual(yield* texts(forkedThread), ["after source fresh clear"]);
      }),
  );
});
