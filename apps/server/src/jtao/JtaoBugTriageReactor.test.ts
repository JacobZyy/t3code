import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, type OrchestrationV2ServerCommand } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import {
  makePersistenceLayers,
  makeThread,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Bridge from "./JtaoBridgeRuntime.ts";
import * as Triage from "./JtaoBugTriageReactor.ts";

const Link = Schema.Struct({
  bugId: Schema.String,
  threadId: Schema.String,
  environmentId: Schema.String,
  projectId: Schema.String,
  title: Schema.String,
});
const decodeLink = Schema.decodeUnknownSync(Link);

it.effect("rechecks stale snapshots, isolates teammates and reuses manual investigations", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const at = DateTime.makeUnsafe("2026-03-24T12:00:00Z");
    const origin = "http://127.0.0.1:4321";
    const commands: OrchestrationV2ServerCommand[] = [];
    const links: (typeof Link.Type)[] = [];
    const snapshot = () => ({
      triageMode: "t3_thread",
      projects: [
        {
          id: "p",
          name: "Story",
          enabled: true,
          workspaceRoot: "/repo",
          storyWorkspaceRoot: "/story",
          meegleStoryId: "1",
          meegleProjectKey: "x",
          feishuChatIds: [],
        },
      ],
      cards: ["assist", "mine", "next"].map((id) => ({
        id,
        projectId: "p",
        assignedToMe: id !== "assist",
        title: id,
        meegleId: "123",
        columnStatus: "triaging",
        boundaryVerdict: "unknown",
        threadLinks: links.filter((link) => link.bugId === id),
      })),
    });
    const stale = JSON.stringify(snapshot());
    const ready = yield* Deferred.make<void>();
    let failure: Response | undefined;
    const fetch: typeof globalThis.fetch = async (url, init) => {
      if (String(url).endsWith("/events"))
        return new Response("event: snapshot\ndata: " + stale + "\n\n");
      if (String(url).endsWith("/overview")) {
        const current = snapshot();
        if (!links.length) current.cards.pop();
        return Response.json(current);
      }
      expect(String(url)).toBe(origin + "/api/bugs/threads/link");
      if (failure) return failure;
      links.push(decodeLink(await new Response(init?.body).json()));
      return Response.json({});
    };
    const layer = Layer.effect(
      Triage.JtaoBugTriageReactor,
      Triage.make(
        {
          update: () => Effect.die("Unexpected project update"),
          bootstrap: (input) => {
            expect(input.workspaceRoot).toBe("/story");
            expect(input.trackedFolders).toEqual([{ name: "repo", path: "/repo" }]);
            return Effect.succeed({
              created: true,
              project: {
                ...input,
                id: input.projectId,
                defaultModelSelection: null,
                scripts: [],
                createdAt: DateTime.formatIso(at),
                updatedAt: DateTime.formatIso(at),
                deletedAt: null,
              },
            });
          },
        },
        {
          dispatch: (command) =>
            Effect.gen(function* () {
              commands.push(command);
              if (command.type === "thread.create")
                yield* store
                  .apply(
                    threadCreatedEvent(
                      command.commandId,
                      makeThread(command.threadId, at, { projectId: command.projectId }),
                    ),
                  )
                  .pipe(Effect.orDie);
              if (commands.length === 4) yield* Deferred.succeed(ready, undefined);
              return { storedEvents: [], sequence: commands.length };
            }),
        },
      ),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeCrypto.layerSecureRandom,
          FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
          Layer.succeed(Bridge.JtaoBridgeRuntime, {
            restart: Effect.succeed(origin),
            ensureBackend: Effect.succeed(origin),
          }),
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getDescriptor: Effect.die("Unexpected descriptor request"),
            getEnvironmentId: Effect.succeed(EnvironmentId.make("env")),
          }),
          ServerSettings.layerTest(),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, store),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* Triage.JtaoBugTriageReactor;
      yield* service.start();
      yield* Deferred.await(ready);
      expect(links.map((link) => link.bugId)).toEqual(["mine", "next"]);
      expect(commands[0]).toMatchObject({
        type: "thread.create",
        title: "#123 mine",
        threadId: expect.stringMatching(/^thread:bug:/),
      });
      expect(commands[1]).toMatchObject({
        type: "message.dispatch",
        text: expect.stringContaining("bug_record_triage"),
        dispatchMode: { type: "start_immediately" },
      });
      for (const [response, message] of [
        [Response.json({ error: "Unknown binding" }, { status: 409 }), "Unknown binding"],
        [new Response("bad gateway", { status: 502 }), "Bad Gateway"],
      ] as const) {
        failure = response;
        const before = commands.length;
        const error = yield* Effect.flip(service.investigate({ bugId: "assist" }));
        expect(error.message).toContain(message);
        const created = commands[before];
        if (created?.type !== "thread.create") throw new Error("Expected a new investigation");
        expect(commands.slice(before)).toMatchObject([
          { type: "thread.create", threadId: expect.stringMatching(/^thread:bug:/) },
          { type: "thread.delete", threadId: created.threadId },
        ]);
      }
      failure = undefined;
      const [a, b] = yield* Effect.all(
        [service.investigate({ bugId: "assist" }), service.investigate({ bugId: "assist" })],
        { concurrency: "unbounded" },
      );
      expect(a.created).not.toBe(b.created);
      expect(a.threadId).toBe(b.threadId);
      expect(commands).toHaveLength(10);
      yield* service.investigate({ bugId: "assist", extraContext: "new evidence" });
      yield* service.investigate({ bugId: "assist", retriage: true });
      expect(commands.slice(10)).toMatchObject([
        { threadId: a.threadId, text: expect.stringContaining("new evidence") },
        { threadId: a.threadId, type: "message.dispatch" },
      ]);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(makePersistenceLayers().layerStores)),
);
