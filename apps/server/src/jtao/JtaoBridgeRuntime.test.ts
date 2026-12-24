import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { vi } from "vite-plus/test";

import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Triage from "./JtaoBugTriageReactor.ts";
import * as JtaoBridgeHttp from "./JtaoBridgeHttp.ts";
import * as JtaoBridgeRuntime from "./JtaoBridgeRuntime.ts";
import * as JtaoHttpTest from "./JtaoHttp.testkit.ts";

const origin = "http://127.0.0.1:43120";
const installedBinary = "/home/tester/.local/bin/jtao-bridge";
const siblingBinary = "/projects/jtao-bridge/bin/jtao-bridge";

const layerPlatform = (
  env: NodeJS.ProcessEnv,
  spawn: ChildProcessSpawner.ChildProcessSpawner["Service"]["spawn"] = () =>
    Effect.die("An external bridge must not spawn a process"),
) =>
  Layer.mergeAll(
    Path.layer,
    Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, ChildProcessSpawner.make(spawn)),
    Layer.succeed(HostProcess.Environment, env),
  );

const bridgeChild = (port: number) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    isRunning: Effect.succeed(true),
    stdout: Stream.encodeText(
      Stream.make("starting\njtao-bridge listening on http://127.0.0.1:", `${port}\n`),
    ),
    exitCode: Effect.never,
    exitStatus: Effect.never,
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

describe("JtaoBridgeRuntime", () => {
  it.effect.each([
    { name: "the override", bin: "~/custom/bridge", selected: "/home/tester/custom/bridge" },
    { name: "the local install", bin: undefined, selected: installedBinary },
    { name: "the sibling checkout", bin: undefined, selected: siblingBinary },
  ])("starts $name once for simultaneous requests and releases it", ({ bin, selected }) =>
    Effect.gen(function* () {
      const release = vi.fn();
      const spawn = vi.fn((_command: ChildProcess.Command) =>
        Effect.acquireRelease(Effect.succeed(bridgeChild(43120)), () => Effect.sync(release)),
      );
      const installed = new Set(
        bin ? [selected, installedBinary, siblingBinary] : [selected, siblingBinary],
      );
      const layerRuntime = JtaoBridgeRuntime.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerPlatform({ JTAO_BRIDGE_BIN: bin }, spawn),
            Layer.succeed(HostProcess.HomeDirectory, "/home/tester"),
            Layer.succeed(HostProcess.WorkingDirectory, "/projects/t3code/apps/server"),
            Layer.succeed(SpawnExecutableResolution, (candidate) =>
              installed.has(candidate) ? candidate : undefined,
            ),
          ),
        ),
      );
      const urls = yield* JtaoBridgeRuntime.JtaoBridgeRuntime.use(({ ensureBackend }) =>
        Effect.all([ensureBackend, ensureBackend], { concurrency: "unbounded" }),
      ).pipe(Effect.provide(layerRuntime));

      expect(urls).toEqual([origin, origin]);
      expect(spawn).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          options: expect.objectContaining({
            extendEnv: true,
          }),
          command: selected,
          args: ["serve", "--addr", "127.0.0.1:0"],
        }),
      );
      expect(release).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("uses the configured loopback URL without resolving or spawning a binary", () =>
    Effect.gen(function* () {
      const runtime = yield* JtaoBridgeRuntime.JtaoBridgeRuntime;
      expect(yield* runtime.ensureBackend).toBe(origin);
      expect(yield* runtime.restart).toBe(origin);
    }).pipe(
      Effect.provide(
        JtaoBridgeRuntime.layer.pipe(
          Layer.provide(
            layerPlatform({ JTAO_BRIDGE_URL: `${origin}/`, JTAO_BRIDGE_BIN: "/missing" }),
          ),
        ),
      ),
    ),
  );

  it.effect("rejects a configured URL outside loopback", () =>
    Effect.gen(function* () {
      const runtime = yield* JtaoBridgeRuntime.JtaoBridgeRuntime;
      expect((yield* Effect.flip(runtime.ensureBackend)).reason).toBe("invalid_external_url");
      expect((yield* Effect.flip(runtime.restart)).reason).toBe("invalid_external_url");
    }).pipe(
      Effect.provide(
        JtaoBridgeRuntime.layer.pipe(
          Layer.provide(layerPlatform({ JTAO_BRIDGE_URL: "https://bridge.example.com" })),
        ),
      ),
    ),
  );
});

const bridgeRouter = (
  fetch: typeof globalThis.fetch,
  platform = layerPlatform({ JTAO_BRIDGE_URL: origin }),
  triage = Layer.succeed(Triage.JtaoBugTriageReactor, {
    start: () => Effect.void,
    syncProjects: () => Effect.void,
    investigate: () => Effect.die("Unexpected investigation"),
  }),
) =>
  JtaoHttpTest.serve(
    JtaoBridgeHttp.layer.pipe(Layer.provide(platform), Layer.provide(triage)),
    fetch,
  );

it.layer(JtaoHttpTest.layer, { excludeTestServices: true })("JtaoBridgeHttp", (it) => {
  it.effect("only syncs projects after successful Bridge mutations", () =>
    Effect.gen(function* () {
      const syncProjects = vi.fn(() => Effect.void);
      let status = 201;
      const { request } = yield* bridgeRouter(
        async () => Response.json({}, { status }),
        undefined,
        Layer.succeed(Triage.JtaoBugTriageReactor, {
          start: () => Effect.void,
          syncProjects,
          investigate: () => Effect.die("Unexpected investigation"),
        }),
      );
      const send = (path: string) =>
        request("https://t3.test/api/jtao-bridge/bugs/" + path, {
          method: "POST",
          as: "operate",
          body: "{}",
        });
      for (const path of ["projects/bind", "projects/archive", "projects/unbind", "config"]) {
        syncProjects.mockClear();
        expect((yield* send(path)).status).toBe(201);
        expect(syncProjects).toHaveBeenCalledTimes(1);
      }
      yield* send("move");
      for (status of [409, 503]) expect((yield* send("projects/bind")).status).toBe(status);
      expect(syncProjects).toHaveBeenCalledTimes(1);
    }),
  );
  it.effect("authenticates and handles investigation locally", () =>
    Effect.gen(function* () {
      const result = {
        bugId: "b",
        environmentId: "env",
        threadId: ThreadId.make("thread:bug:x"),
        projectId: ProjectId.make("p"),
        created: false,
      };
      const investigate = vi.fn(() => Effect.succeed(result));
      const upstream = vi.fn<typeof globalThis.fetch>();
      const { request } = yield* bridgeRouter(
        upstream,
        undefined,
        Layer.succeed(Triage.JtaoBugTriageReactor, {
          start: () => Effect.void,
          syncProjects: () => Effect.void,
          investigate,
        }),
      );
      const url = "https://t3.test/api/jtao-bridge/bugs/investigate";
      const input = { bugId: "b", retriage: true, extraContext: "details" };
      const post = { method: "POST", body: JSON.stringify(input) };
      expect((yield* request(url, { ...post, as: "read" })).status).toBe(403);
      expect((yield* request(url, { ...post, as: "operate", body: "{}" })).status).toBe(400);
      const response = yield* request(url, { ...post, as: "operate" });
      expect(yield* Effect.promise(() => response.json())).toEqual(result);
      expect(investigate).toHaveBeenCalledExactlyOnceWith(input);
      expect(upstream).not.toHaveBeenCalled();
    }),
  );
  it.effect("restricts local restarts to operators and uses the replacement bridge's port", () =>
    Effect.gen(function* () {
      const lifecycle: string[] = [];
      let nextPort = 43120;
      let installed = true;
      const platform = Layer.mergeAll(
        layerPlatform({ JTAO_BRIDGE_BIN: installedBinary }, () => {
          const port = nextPort++;
          lifecycle.push(`start ${port}`);
          return Effect.acquireRelease(Effect.succeed(bridgeChild(port)), () =>
            Effect.sync(() => lifecycle.push(`stop ${port}`)),
          );
        }),
        Layer.succeed(SpawnExecutableResolution, (candidate) =>
          installed ? candidate : undefined,
        ),
      );
      const upstream = vi.fn<typeof globalThis.fetch>(async (url) => Response.json(String(url)));
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { request } = yield* bridgeRouter(upstream, platform);
          const url = "https://t3.test/api/jtao-bridge/restart";
          const restart = request(url, { method: "POST", as: "operate" });
          const health = Effect.gen(function* () {
            const response = yield* request("https://t3.test/api/jtao-bridge/health", {
              as: "read",
            });
            expect(response.status).toBe(200);
            return yield* Effect.promise(() => response.json());
          });

          expect((yield* request(url)).status).toBe(405);
          expect((yield* request(url, { method: "POST" })).status).toBe(401);
          expect((yield* request(url, { method: "POST", as: "read" })).status).toBe(403);
          expect(lifecycle).toEqual([]);

          expect((yield* restart).status).toBe(200);
          const response = yield* restart;
          expect(response.status).toBe(200);
          expect(yield* Effect.promise(() => response.json())).toEqual({
            ok: true,
            backendUrl: "http://127.0.0.1:43121",
          });
          expect(lifecycle).toEqual(["start 43120", "stop 43120", "start 43121"]);
          expect(upstream).not.toHaveBeenCalled();
          expect(yield* health).toBe("http://127.0.0.1:43121/api/health");

          installed = false;
          const unavailable = yield* restart;
          expect(unavailable.status).toBe(503);
          expect(yield* Effect.promise(() => unavailable.json())).toMatchObject({
            reason: "binary_missing",
          });
          expect(lifecycle).toEqual(["start 43120", "stop 43120", "start 43121", "stop 43121"]);
          expect(upstream).toHaveBeenCalledTimes(1);

          installed = true;
          expect(yield* health).toBe("http://127.0.0.1:43122/api/health");
        }),
      );
      expect(lifecycle.slice(-2)).toEqual(["start 43122", "stop 43122"]);
    }),
  );

  it.effect(
    "enforces scopes and forwards the path, query, and body with ambient credentials stripped",
    () =>
      Effect.gen(function* () {
        const upstream = vi.fn<typeof globalThis.fetch>(async (_url, init) =>
          Response.json({ body: await new Response(init?.body).text() }, { status: 201 }),
        );
        const { request } = yield* bridgeRouter(upstream);
        const url = "https://t3.test/api/jtao-bridge/bugs/config?project=web";

        expect((yield* request(url)).status).toBe(401);
        expect((yield* request(url, { method: "GET", as: "operate" })).status).toBe(403);
        expect((yield* request(url, { method: "POST", as: "read" })).status).toBe(403);
        expect(upstream).not.toHaveBeenCalled();

        const read = yield* request(url, { as: "read" });
        expect(read.status).toBe(201);
        yield* Effect.promise(() => read.text());

        const body = '{"botEnabled":false}';
        const response = yield* request(url, {
          method: "POST",
          as: "operate",
          body,
          headers: {
            accept: "application/json",
            cookie: "session=secret",
            "content-type": "application/json",
          },
        });
        expect(response.status).toBe(201);
        expect(yield* Effect.promise(() => response.json())).toEqual({ body });
        expect(upstream.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
          [`${origin}/api/bugs/config?project=web`, "GET"],
          [`${origin}/api/bugs/config?project=web`, "POST"],
        ]);
        const headers = new Headers(upstream.mock.calls[1]?.[1]?.headers);
        expect(headers.get("authorization")).toBeNull();
        expect(headers.get("cookie")).toBeNull();
      }),
  );

  it.effect.each([
    {
      path: "/bugs/detail?bugId=42",
      method: "GET",
      allowed: "read",
      denied: "operate",
      responseStatus: 200,
    },
    {
      path: "/bugs/resolve-fields?bugId=42",
      method: "GET",
      allowed: "read",
      denied: "operate",
      responseStatus: 200,
    },
    {
      path: "/bot/register/status",
      method: "GET",
      allowed: "read",
      denied: "operate",
      responseStatus: 200,
    },
    {
      path: "/bot/register/start",
      method: "POST",
      allowed: "operate",
      denied: "read",
      responseStatus: 202,
    },
    {
      path: "/bugs/projects/bind",
      method: "POST",
      allowed: "operate",
      denied: "read",
      responseStatus: 200,
    },
    {
      path: "/bugs/projects/unbind",
      method: "POST",
      allowed: "operate",
      denied: "read",
      responseStatus: 200,
    },
    ...[
      "/bugs/projects/archive",
      "/bugs/threads/link",
      "/bugs/threads/unlink",
      "/bugs/workitems/link",
      "/bugs/workitems/unlink",
    ].map((path) => ({
      path,
      method: "POST",
      allowed: "operate" as const,
      denied: "read" as const,
      responseStatus: 200,
    })),
  ] as const)(
    "authorizes and proxies $method $path",
    ({ path, method, allowed, denied, responseStatus }) =>
      Effect.gen(function* () {
        const payload = { path };
        const upstream = vi.fn<typeof globalThis.fetch>(async () =>
          Response.json(payload, { status: responseStatus }),
        );
        const { request } = yield* bridgeRouter(upstream);
        const url = `https://t3.test/api/jtao-bridge${path}`;
        expect((yield* request(url, { method })).status).toBe(401);
        expect((yield* request(url, { method, as: denied })).status).toBe(403);
        expect((yield* request(url, { method: method === "GET" ? "POST" : "GET" })).status).toBe(
          405,
        );
        expect(upstream).not.toHaveBeenCalled();

        const response = yield* request(url, {
          method,
          as: allowed,
          ...(method === "POST" ? { body: "{}" } : {}),
        });
        expect(response.status).toBe(responseStatus);
        expect(yield* Effect.promise(() => response.json())).toEqual(payload);
        expect(upstream.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
          [`${origin}/api${path}`, method],
        ]);
      }),
  );

  it.effect("streams the requested bug image unchanged to a read-scoped session", () =>
    Effect.gen(function* () {
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
      const upstream = vi.fn<typeof globalThis.fetch>(
        async () => new Response(png, { headers: { "content-type": "image/png" } }),
      );
      const { request } = yield* bridgeRouter(upstream);
      const path = "/bugs/image?bugId=42&index=0";
      const url = `https://t3.test/api/jtao-bridge${path}`;
      expect((yield* request(url)).status).toBe(401);
      expect((yield* request(url, { method: "POST" })).status).toBe(405);
      expect(upstream).not.toHaveBeenCalled();

      const response = yield* request(url, { as: "read" });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toBe("private, max-age=300");
      expect(new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()))).toEqual(png);
      expect(String(upstream.mock.calls[0]![0])).toBe(`${origin}/api${path}`);
    }),
  );

  it.effect(
    "closes an event stream and releases the upstream request on session invalidation",
    () =>
      Effect.gen(function* () {
        const event = new TextEncoder().encode("event: snapshot\ndata: {}\n\n");
        const upstream = vi.fn<typeof globalThis.fetch>(
          async () =>
            new Response(new ReadableStream({ start: (controller) => controller.enqueue(event) }), {
              headers: { "content-type": "text/event-stream", "set-cookie": "upstream=secret" },
            }),
        );
        const { request, revokeRead } = yield* bridgeRouter(upstream);
        const response = yield* request("https://t3.test/api/jtao-bridge/bugs/events", {
          as: "read",
        });
        expect(response.headers.get("content-type")).toBe("text/event-stream");
        expect(response.headers.get("set-cookie")).toBeNull();
        const reader = response.body!.getReader();
        expect(yield* Effect.promise(() => reader.read())).toEqual({ value: event, done: false });
        expect(yield* revokeRead).toBe(true);
        expect((yield* Effect.promise(() => reader.read())).done).toBe(true);
        expect(upstream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      }),
  );
});
