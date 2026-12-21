import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EventId, ProjectId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as JtaoOverviewService from "./JtaoOverviewService.ts";
import * as JtaoRuntime from "./JtaoRuntime.ts";

const backendUrl = "http://127.0.0.1:43121";
const status = {
  available: true,
  running: true,
  mode: "external",
  binaryPath: null,
  backendUrl,
} as const;
const backend = { ok: true, status, backendUrl } as const;
const at = "2026-03-24T00:00:00.000Z";

const makeOverview = Effect.fn("JtaoOverviewTest.make")(function* (
  client: HttpClient.HttpClient,
  runtime: Pick<JtaoRuntime.JtaoRuntimeService, "getStatus" | "ensureBackend"> = {
    getStatus: () => Effect.succeed(status),
    ensureBackend: Effect.succeed(backend),
  },
) {
  const context = yield* Layer.build(
    JtaoOverviewService.layer.pipe(
      Layer.provide([
        Layer.succeed(HttpClient.HttpClient, client),
        Layer.succeed(JtaoRuntime.JtaoRuntime, { ...runtime, restart: runtime.ensureBackend }),
      ]),
    ),
  );
  return Context.get(context, JtaoOverviewService.JtaoOverviewService);
});

const platform = Layer.merge(
  NodeServices.layer,
  ProjectStore.layer.pipe(Layer.provide(Sqlite.layerMemory)),
);

it.layer(platform)("JtaoOverviewService", (it) => {
  it.effect("stays dormant until a tracked workflow belongs to an active project", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folder = yield* fs.makeTempDirectoryScoped();
      const workflow = path.join(folder, ".jtao", "workflow");
      yield* fs.makeDirectory(workflow, { recursive: true });
      yield* fs.writeFileString(path.join(workflow, "workflow.db"), "");
      const projects = yield* ProjectStore.ProjectStoreV2;
      const projectId = ProjectId.make("project");
      const event = {
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: at,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
      } as const;
      yield* projects.apply({
        ...event,
        sequence: 1,
        eventId: EventId.make("created"),
        type: "project.created",
        payload: {
          projectId,
          title: "Project",
          workspaceRoot: path.join(folder, "other"),
          trackedFolders: [{ path: folder, name: "Tracked" }],
          defaultModelSelection: null,
          scripts: [],
          createdAt: at,
          updatedAt: at,
        },
      });
      const setArchived = (archived: boolean) =>
        projects.apply({
          ...event,
          sequence: archived ? 2 : 3,
          eventId: EventId.make(archived ? "archived" : "restored"),
          type: "project.meta-updated",
          payload: { projectId, archivedAt: archived ? at : null, updatedAt: at },
        });
      yield* setArchived(true);
      const getStatus = vi.fn(() =>
        Effect.succeed({ ...status, mode: "managed" as const, running: false, backendUrl: null }),
      );
      const start = vi.fn(() => backend);
      const activation = yield* Deferred.make<void>();
      const connected = yield* Deferred.make<void>();
      const service = yield* makeOverview(
        HttpClient.make(() =>
          Deferred.succeed(connected, undefined).pipe(Effect.andThen(Effect.never)),
        ),
        { getStatus, ensureBackend: Effect.sync(start) },
      ).pipe(Effect.provideService(ServerActivation.ServerActivation, Deferred.await(activation)));
      expect(getStatus).not.toHaveBeenCalled();
      yield* Deferred.succeed(activation, undefined);
      yield* TestClock.adjust("1 minute");
      expect(getStatus).toHaveBeenCalledExactlyOnceWith({ start: false });
      expect(start).not.toHaveBeenCalled();
      expect(yield* service.latest).toBeNull();

      yield* setArchived(false);
      yield* Effect.all([service.ensureStarted(), service.ensureStarted()], { concurrency: 2 });
      yield* Deferred.await(connected);
      expect(getStatus).toHaveBeenCalledTimes(2);
      expect(start).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("publishes complete overview frames and replays the latest to late subscribers", () =>
    Effect.gen(function* () {
      const item = {
        id: "work-1",
        originTopicId: "topic-7",
        title: "任务",
        workspacePath: "/repo",
        state: "running",
      };
      const first: JtaoOverviewService.OverviewSnapshot = {
        generatedAt: at,
        items: [item],
        counts: { running: 1 },
      };
      const last = { generatedAt: at, items: [{ ...item, state: "done", doneNodes: 2 }] };
      const events = new TransformStream<Uint8Array, Uint8Array>();
      const writer = events.writable.getWriter();
      const service = yield* makeOverview(
        HttpClient.make((request, url) => {
          expect(url.href).toBe(`${backendUrl}/api/events`);
          expect(request.headers.accept).toBe("text/event-stream");
          return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(events.readable)));
        }),
      );
      const received = yield* service.snapshots.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );
      const text = [
        `: ping\r\nevent: other\r\ndata: ${JSON.stringify({ generatedAt: at, items: [] })}\r\n\r\n`,
        "event: overview\ndata: {broken\n\n",
        'event: overview\ndata: {"items":null}\n\n',
        `event: overview\r\ndata: ${JSON.stringify(first, null, 2).replaceAll("\n", "\r\ndata: ")}\r\n\r\n`,
        `event: overview\ndata: ${JSON.stringify(last)}\n\n`,
      ].join("");
      const bytes = new TextEncoder().encode(text);
      const split = bytes.findIndex((byte) => byte >= 128) + 1;
      yield* Effect.promise(() => writer.write(bytes.subarray(0, split)));
      yield* Effect.promise(() => writer.write(bytes.subarray(split)));
      expect(yield* Fiber.join(received)).toEqual([first, last]);
      expect(yield* service.latest).toEqual(last);
      expect(yield* Stream.runHead(service.snapshots)).toEqual(Option.some(last));
    }),
  );

  it.effect("caps backoff at thirty seconds and resets it after receiving a snapshot", () =>
    Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis;
      const attempts: number[] = [];
      const closed = yield* Deferred.make<void>();
      const snapshot = { generatedAt: at, items: [] };
      const service = yield* makeOverview(
        HttpClient.make((request, _url, signal) =>
          Effect.gen(function* () {
            attempts.push((yield* Clock.currentTimeMillis) - startedAt);
            if (attempts.length === 7) {
              signal.addEventListener("abort", () => Deferred.doneUnsafe(closed, Effect.void));
              const body = `event: overview\ndata: ${JSON.stringify(snapshot)}\n\n`;
              return HttpClientResponse.fromWeb(request, new Response(body));
            }
            return HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }));
          }),
        ),
      );
      yield* TestClock.adjust("90 seconds");
      expect(attempts).toEqual([0, 2_000, 6_000, 14_000, 30_000, 60_000, 90_000]);
      yield* Deferred.await(closed);
      yield* TestClock.adjust("2 seconds");
      expect(attempts.at(-1)).toBe(92_000);
      expect(yield* service.latest).toEqual(snapshot);
    }),
  );
});
