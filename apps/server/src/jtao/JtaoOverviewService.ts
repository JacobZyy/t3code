import { TopicId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { FetchHttpClient, HttpClient } from "effect/http";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as JtaoRuntime from "./JtaoRuntime.ts";

const INITIAL_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 30_000;

const WorkItemProgress = Schema.StructWithRest(
  Schema.Struct({
    id: Schema.String,
    workspacePath: Schema.String,
    title: Schema.String,
    state: Schema.String,
    originTopicId: Schema.optional(TopicId),
    originClient: Schema.optional(Schema.String),
    originSessionId: Schema.optional(Schema.String),
    archived: Schema.optional(Schema.Boolean),
    statusLine: Schema.optional(Schema.String),
    updatedAt: Schema.optional(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
const OverviewSnapshot = Schema.StructWithRest(
  Schema.Struct({
    generatedAt: Schema.String,
    items: Schema.Array(WorkItemProgress),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
export type OverviewSnapshot = typeof OverviewSnapshot.Type;
const decodeSnapshot = Schema.decodeOption(Schema.fromJsonString(OverviewSnapshot));

function overviewFrameReader() {
  let event = "";
  let data: string[] = [];
  return (line: string) => {
    if (line === "") {
      const snapshot =
        event === "overview" ? Option.getOrNull(decodeSnapshot(data.join("\n"))) : null;
      event = "";
      data = [];
      return snapshot;
    }
    if (line.startsWith("event:")) event = line.slice(6).trim();
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /u, ""));
    return null;
  };
}

export class JtaoOverviewService extends Context.Service<
  JtaoOverviewService,
  {
    readonly latest: Effect.Effect<OverviewSnapshot | null>;
    readonly snapshots: Stream.Stream<OverviewSnapshot>;
    readonly ensureStarted: () => Effect.Effect<void>;
  }
>()("t3/jtao/JtaoOverviewService") {}

const make = Effect.gen(function* () {
  const runtime = yield* JtaoRuntime.JtaoRuntime;
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.withScope,
    HttpClient.filterStatusOk,
  );
  const latest = yield* SubscriptionRef.make<OverviewSnapshot | null>(null);
  const requested = yield* Latch.make(true);

  const shouldStart = Effect.fn("JtaoOverviewService.shouldStart")(function* () {
    const status = yield* runtime.getStatus({ start: false });
    if (status.mode === "external" || status.running) return true;

    const store = yield* ProjectStore.ProjectStoreV2;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const projects = yield* store.listShells().pipe(Effect.orElseSucceed(() => []));
    for (const project of projects) {
      if (project.archivedAt) continue;
      const folders = project.trackedFolders ?? [];
      for (const root of [project.workspaceRoot, ...folders.map((folder) => folder.path)]) {
        if (!root.trim()) continue;
        const db = path.join(root.trim(), ".jtao", "workflow", "workflow.db");
        const info = yield* fs.stat(db).pipe(Effect.orElseSucceed(() => null));
        if (info?.type === "File") return true;
      }
    }
    return false;
  });

  let backoffMs = INITIAL_BACKOFF_MS;
  const listen = Effect.fn("JtaoOverviewService.listen")(
    function* () {
      const backend = yield* runtime.ensureBackend;
      if (!backend.ok) return;
      const response = yield* client
        .get(`${backend.backendUrl}/api/events`, { headers: { accept: "text/event-stream" } })
        .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }));

      yield* response.stream.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.map(overviewFrameReader()),
        Stream.filter((snapshot) => snapshot !== null),
        Stream.runForEach((snapshot) => {
          backoffMs = INITIAL_BACKOFF_MS;
          return SubscriptionRef.set(latest, snapshot);
        }),
      );
    },
    Effect.scoped,
    Effect.ignore,
  );

  yield* forkParked(
    Effect.gen(function* () {
      // A dormant server only checks again on demand. One fiber owns all connections and retries.
      do {
        yield* requested.await;
        yield* requested.close;
      } while (!(yield* shouldStart()));

      for (;;) {
        yield* listen();
        yield* Effect.sleep(Duration.millis(backoffMs));
        backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
      }
    }),
  );

  return JtaoOverviewService.of({
    latest: SubscriptionRef.get(latest),
    snapshots: SubscriptionRef.changes(latest).pipe(Stream.filter((snapshot) => snapshot !== null)),
    ensureStarted: Effect.fn("JtaoOverviewService.ensureStarted")(() =>
      Effect.asVoid(requested.open),
    ),
  });
});

export const layer = Layer.effect(JtaoOverviewService, make);
