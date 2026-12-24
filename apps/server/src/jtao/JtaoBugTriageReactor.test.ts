import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import { TestClock } from "effect/testing";
import { CommandId } from "@t3tools/contracts";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import { OrchestrationEventStore } from "../persistence/OrchestrationEventStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectEnrichment from "../project/ProjectEnrichmentService.ts";
import * as ProjectFavicon from "../project/ProjectFaviconResolver.ts";
import * as Projects from "../project/ProjectService.ts";
import * as RepositoryIdentity from "../project/RepositoryIdentityResolver.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import {
  makePersistenceLayers,
  makeMessage,
  messageUpdatedEvent,
  makeThread,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Bridge from "./JtaoBridgeRuntime.ts";
import * as Triage from "./JtaoBugTriageReactor.ts";
import { makeProjectSync } from "./JtaoProjectSync.ts";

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
    const resume = yield* Deferred.make<void>();
    const reopened = yield* Deferred.make<void>();
    const posts: unknown[] = [];
    const received = Promise.withResolvers<void>();
    let archived = false;
    let resolved = false;
    const snapshot = () => ({
      projects: [
        {
          id: "p",
          name: "Story",
          enabled: !resolved,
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
        columnStatus: resolved && id === "mine" ? "resolved" : "triaging",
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
      if (String(url).endsWith("/move") || String(url).endsWith("/projects/archive")) {
        posts.push([String(url), await new Response(init?.body).json()]);
        if (posts.length === 2) received.resolve();
        return Response.json({});
      }
      expect(String(url)).toBe(origin + "/api/bugs/threads/link");
      if (failure) return failure;
      links.push(decodeLink(await new Response(init?.body).json()));
      return Response.json({});
    };
    const parent = (id: ProjectId) => ({
      id,
      workspaceRoot: "/story",
      title: "Story",
      trackedFolders: [{ name: "repo", path: "/repo" }],
      defaultModelSelection: null,
      scripts: [],
      createdAt: DateTime.formatIso(at),
      updatedAt: DateTime.formatIso(at),
      deletedAt: null,
      archivedAt: archived ? DateTime.formatIso(at) : null,
    });
    const layer = Layer.effect(
      Triage.JtaoBugTriageReactor,
      Triage.make(
        {
          getByWorkspaceRoot: () => Effect.succeedSome(parent(ProjectId.make("story"))),
          getShell: (id) => Effect.succeedSome(parent(id)),
          create: () => Effect.die("Unexpected duplicate project"),
          getById: (id) => Effect.succeedSome(parent(id)),
          update: (input) =>
            Effect.gen(function* () {
              expect(input.archived).toBe(false);
              expect(input.projectId).toBe(links[0]?.projectId);
              archived = false;
              yield* Deferred.succeed(reopened, undefined);
              return parent(input.projectId);
            }),
          bootstrap: () => Effect.die("Unexpected bootstrap"),
        },
        {
          streamDomainEvents: Stream.fromEffect(
            Deferred.await(resume).pipe(
              Effect.map(() =>
                messageUpdatedEvent(
                  "resume",
                  makeMessage(ThreadId.make(links[0]!.threadId), MessageId.make("resume"), at, {
                    role: "user",
                  }),
                ),
              ),
            ),
          ),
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
        Stream.fromEffect(
          Deferred.await(reopened).pipe(
            Effect.map(() => ({
              type: "unarchived" as const,
              projectId: ProjectId.make(links[0]!.projectId),
            })),
          ),
        ),
        () => Effect.succeed(null),
      ),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeCrypto.layerSecureRandom,
          NodeFileSystem.layer,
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
        text: expect.stringMatching(
          /bug_record_triage 分别记录有证据支持的.*rootCauseDraft.*solutionDraft.*留空.*只有人工/,
        ),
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
      archived = true;
      resolved = true;
      yield* Deferred.succeed(resume, undefined);
      yield* Effect.promise(() => received.promise);
      expect(posts).toContainEqual([
        origin + "/api/bugs/move",
        { bugId: "mine", targetColumn: "triaging" },
      ]);
      expect(posts).toContainEqual([
        origin + "/api/bugs/projects/archive",
        { projectId: "p", archived: false },
      ]);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(makePersistenceLayers().layerStores)),
);

const projectLayer = Layer.mergeAll(
  RuntimeLayer.layerProjectService,
  ProjectionStore.layer,
  RuntimeLayer.layerEventInfrastructure,
  ProjectStore.layer,
  Layer.succeed(ServerEnvironment.ServerEnvironment, {
    getDescriptor: Effect.die("unexpected descriptor"),
    getEnvironmentId: Effect.succeed(EnvironmentId.make("local")),
  }),
  Layer.succeed(Bridge.JtaoBridgeRuntime, {
    ensureBackend: Effect.succeed("http://127.0.0.1:4321"),
    restart: Effect.die("unexpected restart"),
  }),
).pipe(
  Layer.provide(ProjectEnrichment.layer),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(
    Layer.succeed(RepositoryIdentity.RepositoryIdentityResolver, {
      resolve: () => Effect.succeed(null),
    }),
  ),
  Layer.provide(
    Layer.succeed(ProjectFavicon.ProjectFaviconResolver, {
      resolvePath: () => Effect.succeed(null),
      invalidate: () => Effect.void,
    }),
  ),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "story-project-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const decodeArchive = Schema.decodeUnknownSync(
  Schema.Struct({ projectId: Schema.String, archived: Schema.Boolean }),
);
const makeBinding = Effect.fn("makeBinding")(function* (
  archiveResponse?: Promise<void> | "failOnce",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* fs.makeTempDirectoryScoped();
  const root = path.join(folder, "story");
  const story = {
    id: "s",
    name: "Checkout",
    enabled: true,
    archived: false,
    storyWorkspaceRoot: root,
    workspaceRoot: root + "/",
    meegleProjectKey: "commerce",
    meegleStoryId: "42",
    feishuChatIds: [],
    updatedAt: "2026-03-20T00:00:00Z",
    boundRepos: Array<{ name: string; workspaceRoot: string }>(),
  };
  const snapshot = { projects: [story], cards: [] };
  const posts = yield* Queue.unbounded<boolean>();
  let reads = 0;
  const channel = new TransformStream<Uint8Array, Uint8Array>();
  const writer = channel.writable.getWriter();
  const emit = (data: typeof snapshot) =>
    Effect.promise(() =>
      writer.write(new TextEncoder().encode("data: " + JSON.stringify(data) + "\n\n")),
    );
  const fetch: typeof globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/overview")) {
      reads++;
      return Response.json(snapshot);
    }
    if (String(url).endsWith("/events")) return new Response(channel.readable);
    expect(String(url)).toMatch(/\/projects\/archive$/);
    const body = decodeArchive(await new Response(init?.body).json());
    expect(body.projectId).toBe(story.id);
    Queue.offerUnsafe(posts, body.archived);
    if (archiveResponse === "failOnce") {
      archiveResponse = undefined;
      return new Response(null, { status: 503 });
    }
    story.archived = body.archived;
    story.enabled = !body.archived;
    if (body.archived && archiveResponse) {
      await archiveResponse;
      throw new Error("Archive response dropped");
    }
    return Response.json({});
  };
  const layer = Layer.effect(
    Triage.JtaoBugTriageReactor,
    Triage.makeFromStores({
      streamDomainEvents: Stream.empty,
      dispatch: () => Effect.die("Unexpected triage"),
    }),
  ).pipe(
    Layer.provide(
      FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
    ),
  );
  const projects = yield* Projects.ProjectService;
  const read = projects.getByWorkspaceRoot(root).pipe(Effect.map(Option.getOrThrow));
  const service = yield* Triage.JtaoBugTriageReactor.pipe(Effect.provide(layer));
  return {
    fs,
    path,
    folder,
    root,
    story,
    snapshot,
    posts,
    projects,
    read,
    service,
    layer,
    emit,
    overviewReads: () => reads,
  };
});

it.effect(
  "materializes zero-bug Feishu bindings, retries missing repos and preserves custom titles",
  () =>
    Effect.gen(function* () {
      const { fs, path, folder, story, snapshot, projects, read, service } = yield* makeBinding();
      const repo = (name: string) => ({ name, workspaceRoot: path.join(folder, name) });
      const empty = {
        ...story,
        id: "zero",
        storyWorkspaceRoot: path.join(folder, "empty"),
        workspaceRoot: path.join(folder, "empty"),
      };
      snapshot.projects.push(empty);
      yield* fs.makeDirectory(repo("api").workspaceRoot);
      yield* fs.makeDirectory(repo("web").workspaceRoot);
      yield* fs.makeDirectory(story.storyWorkspaceRoot);
      yield* fs.symlink(story.storyWorkspaceRoot, repo("self").workspaceRoot);
      yield* fs.symlink(repo("api").workspaceRoot, repo("alias").workspaceRoot);
      story.boundRepos = [
        repo("api"),
        repo("web"),
        repo("missing"),
        repo("api"),
        repo("self"),
        repo("alias"),
      ];
      yield* service.syncProjects();
      const project = yield* read;
      expect(project.trackedFolders?.map((f) => f.name)).toEqual(["api", "web"]);
      expect(
        Option.getOrThrow(yield* projects.getByWorkspaceRoot(empty.workspaceRoot)).trackedFolders,
      ).toEqual([]);
      story.name = "Checkout v2";
      yield* service.syncProjects();
      story.name = "Checkout v3";
      yield* service.syncProjects();
      expect((yield* read).title).toBe(story.name);
      yield* projects.update({
        projectId: project.id,
        commandId: CommandId.make("manual"),
        title: "Mine",
      });
      yield* fs.makeDirectory(repo("missing").workspaceRoot);
      story.name = "Renamed";
      story.boundRepos = [repo("missing")];
      yield* service.syncProjects();
      expect(yield* read).toMatchObject({
        id: project.id,
        title: "Mine",
        trackedFolders: [{ name: "api" }, { name: "web" }, { name: "missing" }],
      });
      story.enabled = false;
      yield* service.syncProjects();
      expect((yield* read).archivedAt).toBeTruthy();
      story.enabled = true;
      yield* service.syncProjects();
      expect(yield* read).toMatchObject({ id: project.id, archivedAt: null });
      Reflect.deleteProperty(story, "storyWorkspaceRoot");
      yield* service.syncProjects();
      expect((yield* read).archivedAt).toBeNull();
      snapshot.projects.shift();
      yield* service.syncProjects();
      expect((yield* read).archivedAt).toBeTruthy();
    }).pipe(Effect.provide(projectLayer)),
);

it.effect("compares offline edits and requires a newer binding after deletion", () =>
  Effect.gen(function* () {
    const { story, projects, read, root, service, layer, posts } = yield* makeBinding();
    yield* TestClock.setTime(Date.parse("2026-03-24T00:00:00Z"));
    yield* service.syncProjects();
    const projectId = (yield* read).id;
    const restart = Triage.JtaoBugTriageReactor.use((s) => s.syncProjects()).pipe(
      Effect.provide(layer),
    );
    yield* projects.update({ projectId, commandId: CommandId.make("archive"), archived: true });
    yield* restart;
    expect(yield* Queue.take(posts)).toBe(true);
    story.archived = false;
    story.enabled = true;
    story.updatedAt = "2026-03-25T00:00:00Z";
    yield* restart;
    expect(yield* read).toMatchObject({ id: projectId, archivedAt: null });
    yield* TestClock.setTime(Date.parse("2026-03-26T00:00:00Z"));
    yield* projects.delete({ projectId, commandId: CommandId.make("delete") });
    yield* restart;
    expect(Option.isNone(yield* projects.getByWorkspaceRoot(root))).toBe(true);
    expect(story.archived).toBe(true);
    story.archived = false;
    story.enabled = true;
    story.updatedAt = "2026-03-27T00:00:00Z";
    yield* service.syncProjects();
    expect((yield* read).id).not.toBe(projectId);
  }).pipe(Effect.provide(projectLayer)),
);

it.effect("retries a failed lifecycle POST on an unchanged snapshot", () =>
  Effect.gen(function* () {
    const { service, projects, posts, read, story } = yield* makeBinding("failOnce");
    const store = yield* OrchestrationEventStore;
    const afterSequence = yield* store.latestApplicationSequence;
    yield* TestClock.setTime(Date.parse("2026-03-26T00:00:00Z"));
    yield* service.start();
    yield* store.streamApplicationEvents({ afterSequence }).pipe(Stream.runHead);
    const projectId = (yield* read).id;
    yield* projects.update({ projectId, commandId: CommandId.make("archive"), archived: true });
    expect(yield* Queue.take(posts)).toBe(true);
    expect(story.archived).toBe(false);
    yield* service.syncProjects();
    expect(story.archived).toBe(true);
    expect((yield* read).archivedAt).toBeTruthy();
  }).pipe(Effect.provide(projectLayer)),
);

const syncTime = (second: number) => Date.parse("2026-03-26T00:00:00Z") + second * 1000;

it.effect("applies a Bridge restore dated before T3 processed the archive", () =>
  Effect.gen(function* () {
    const { service, story, read, posts } = yield* makeBinding();
    yield* service.syncProjects();
    story.archived = true;
    story.updatedAt = DateTime.formatIso(DateTime.makeUnsafe(syncTime(10)));
    yield* TestClock.setTime(syncTime(12));
    yield* service.syncProjects();
    expect((yield* read).archivedAt).toBeTruthy();
    story.archived = false;
    story.updatedAt = DateTime.formatIso(DateTime.makeUnsafe(syncTime(11)));
    yield* TestClock.setTime(syncTime(13));
    yield* service.syncProjects();
    expect((yield* read).archivedAt).toBeNull();
    expect(story.archived).toBe(false);
    expect(yield* Queue.size(posts)).toBe(0);
  }).pipe(Effect.provide(projectLayer)),
);

it.effect("keeps Undo across a delayed archive after a dropped POST or a 503 Undo", () =>
  Effect.gen(function* () {
    for (const failure of ["dropped archive", "503 Undo"]) {
      yield* TestClock.setTime(syncTime(0));
      const { projects, story, snapshot, read } = yield* makeBinding();
      const failedPost = failure === "dropped archive" ? 1 : 2;
      const posts: boolean[] = [];
      const sync = yield* makeProjectSync(
        projects,
        () => Effect.succeed(null),
        () => Effect.succeed(snapshot),
        (_, body) => {
          const { archived } = decodeArchive(body);
          posts.push(archived);
          if (posts.length === failedPost) return Effect.fail(failure);
          story.archived = archived;
          return Effect.void;
        },
      );
      yield* sync.syncProjects();
      const projectId = (yield* read).id;
      for (const archived of [true, false]) {
        yield* TestClock.setTime(syncTime(archived ? 10 : 11));
        const type = archived ? "archived" : "unarchived";
        const commandId = CommandId.make(failure + type);
        yield* projects.update({ projectId, commandId, archived });
        yield* sync.syncProjectLifecycle({ projectId, type }).pipe(Effect.ignore);
      }
      expect(posts).toEqual(failure === "dropped archive" ? [true] : [true, false]);
      yield* TestClock.setTime(syncTime(12));
      story.archived = true;
      story.updatedAt = DateTime.formatIso(DateTime.makeUnsafe(syncTime(12)));
      yield* sync.inspectProjects(snapshot, false);
      yield* sync.syncProjects();
      expect((yield* read).archivedAt).toBeNull();
      expect(story.archived).toBe(false);
    }
  }).pipe(Effect.provide(projectLayer)),
);

it.effect("archives the old workspace when a Bridge binding moves", () =>
  Effect.gen(function* () {
    const { service, projects, story, folder, path } = yield* makeBinding();
    const legacy = path.join(folder, "project-legacy");
    const current = path.join(folder, "story-42");
    story.storyWorkspaceRoot = legacy;
    story.workspaceRoot = legacy;
    yield* service.syncProjects();
    story.storyWorkspaceRoot = current;
    story.workspaceRoot = current;
    yield* service.syncProjects();
    expect(Option.getOrThrow(yield* projects.getByWorkspaceRoot(legacy)).archivedAt).toBeTruthy();
    expect(Option.getOrThrow(yield* projects.getByWorkspaceRoot(current)).archivedAt).toBeNull();
  }).pipe(Effect.provide(projectLayer)),
);

it.effect("keeps newer local archive and Undo across stale live snapshots", () =>
  Effect.gen(function* () {
    const { service, projects, read, story } = yield* makeBinding();
    yield* TestClock.setTime(Date.parse("2026-03-26T00:00:00Z"));
    yield* service.syncProjects();
    const projectId = (yield* read).id;
    yield* TestClock.setTime(syncTime(10));
    yield* projects.update({ projectId, commandId: CommandId.make("archive"), archived: true });
    story.updatedAt = "2026-03-21T00:00:00Z";
    yield* service.syncProjects();
    expect(story.archived).toBe(true);
    expect((yield* read).archivedAt).toBeTruthy();
    yield* projects.update({ projectId, commandId: CommandId.make("undo"), archived: false });
    yield* service.syncProjects();
    expect((yield* read).archivedAt).toBeNull();
    expect(story.archived).toBe(false);
  }).pipe(Effect.provide(projectLayer)),
);

it.effect("propagates T3 archive, undo and deletion without deleting the story", () =>
  Effect.gen(function* () {
    const release = Promise.withResolvers<void>();
    const { service, projects, posts, read, story, snapshot, emit, folder, path, overviewReads } =
      yield* makeBinding(release.promise);
    const store = yield* OrchestrationEventStore;
    yield* TestClock.setTime(Date.parse("2026-03-26T00:00:00Z"));
    const afterSequence = yield* store.latestApplicationSequence;
    yield* service.start();
    const events = (cursor: number) =>
      store
        .streamApplicationEvents({ afterSequence: cursor })
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
    const created = yield* events(afterSequence);
    expect(created).toMatchObject({ type: "project.created" });
    const projectId = (yield* read).id;
    story.updatedAt = "2026-03-26T00:00:00Z";
    story.archived = true;
    yield* emit(snapshot);
    const archived = yield* events(created.sequence);
    expect(archived).toMatchObject({
      type: "project.meta-updated",
      payload: { projectId, archivedAt: expect.any(String) },
    });
    story.archived = false;
    yield* emit(snapshot);
    expect(yield* events(archived.sequence)).toMatchObject({
      type: "project.meta-updated",
      payload: { projectId, archivedAt: null },
    });
    yield* projects.update({ projectId, commandId: CommandId.make("archive"), archived: true });
    expect(yield* Queue.take(posts)).toBe(true);
    // Only the initial snapshot and the user archive should require an overview.
    expect(overviewReads()).toBe(2);
    const delayed = { ...story };
    yield* projects.update({ projectId, commandId: CommandId.make("undo"), archived: false });
    release.resolve();
    expect(yield* Queue.take(posts)).toBe(false);
    const cursor = yield* store.latestApplicationSequence;
    const secondRoot = path.join(folder, "second");
    const second = {
      ...story,
      id: "second",
      storyWorkspaceRoot: secondRoot,
      workspaceRoot: secondRoot,
    };
    snapshot.projects.push(second);
    yield* emit({ cards: [], projects: [delayed, second] });
    expect(yield* events(cursor)).toMatchObject({
      type: "project.created",
      payload: { workspaceRoot: secondRoot },
    });
    expect((yield* read).archivedAt).toBeNull();
    yield* projects.delete({ projectId, commandId: CommandId.make("delete") });
    expect(yield* Queue.take(posts)).toBe(true);
    expect(story.archived).toBe(true);
  }).pipe(Effect.provide(projectLayer)),
);
