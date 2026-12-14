import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpRouter } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { vi } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as JtaoBridgeHttp from "./JtaoBridgeHttp.ts";
import * as JtaoBridgeRuntime from "./JtaoBridgeRuntime.ts";

const origin = "http://127.0.0.1:43120";
const installedBinary = "/home/tester/.local/bin/jtao-bridge";
const siblingBinary = "/projects/jtao-bridge/bin/jtao-bridge";

const layerPlatform = (env: NodeJS.ProcessEnv) =>
  Layer.mergeAll(
    Path.layer,
    Layer.mock(ChildProcessSpawner.ChildProcessSpawner)({}),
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
            layerPlatform({ JTAO_BRIDGE_BIN: bin }),
            Layer.succeed(HostProcess.HomeDirectory, "/home/tester"),
            Layer.succeed(HostProcess.WorkingDirectory, "/projects/t3code/apps/server"),
            Layer.succeed(SpawnExecutableResolution, (candidate) =>
              installed.has(candidate) ? candidate : undefined,
            ),
            Layer.mock(ChildProcessSpawner.ChildProcessSpawner)({ spawn }),
          ),
        ),
      );
      const urls = yield* JtaoBridgeRuntime.JtaoBridgeRuntime.use(({ ensureBackend }) =>
        Effect.all([ensureBackend, ensureBackend], { concurrency: "unbounded" }),
      ).pipe(Effect.provide(layerRuntime));

      expect(urls).toEqual([origin, origin]);
      expect(spawn).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ command: selected, args: ["serve", "--addr", "127.0.0.1:0"] }),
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
  invalidated: Effect.Effect<void> = Effect.never,
  platform = layerPlatform({ JTAO_BRIDGE_URL: origin }),
) =>
  HttpRouter.toWebHandler(
    JtaoBridgeHttp.layer.pipe(
      Layer.provide(platform),
      Layer.provideMerge(
        Layer.mergeAll(
          FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
          Layer.mock(EnvironmentAuth.EnvironmentAuth)({
            authenticateHttpRequest: (request) => {
              const credential = request.headers.authorization;
              if (credential !== "Bearer read" && credential !== "Bearer operate") {
                return Effect.fail(new EnvironmentAuth.ServerAuthMissingCredentialError());
              }
              return Effect.succeed({
                sessionId: AuthSessionId.make("bridge-test"),
                subject: "tester",
                method: "bearer-access-token",
                scopes: [
                  credential === "Bearer read"
                    ? AuthOrchestrationReadScope
                    : AuthOrchestrationOperateScope,
                ],
              });
            },
          }),
          Layer.mock(SessionStore.SessionStore, {
            cookieName: "test",
            legacyCookieName: undefined,
            awaitInvalidation: () => invalidated,
          }),
        ),
      ),
    ),
    { disableLogger: true },
  );

describe("JtaoBridgeHttp", () => {
  it("restricts local restarts to operators and uses the replacement bridge's port", async () => {
    const lifecycle: string[] = [];
    let nextPort = 43120;
    let installed = true;
    const platform = Layer.mergeAll(
      layerPlatform({ JTAO_BRIDGE_BIN: installedBinary }),
      Layer.succeed(SpawnExecutableResolution, (candidate) => (installed ? candidate : undefined)),
      Layer.mock(ChildProcessSpawner.ChildProcessSpawner)({
        spawn: () => {
          const port = nextPort++;
          lifecycle.push(`start ${port}`);
          return Effect.acquireRelease(Effect.succeed(bridgeChild(port)), () =>
            Effect.sync(() => lifecycle.push(`stop ${port}`)),
          );
        },
      }),
    );
    const upstream = vi.fn<typeof globalThis.fetch>(async (url) => Response.json(String(url)));
    const { handler, dispose } = bridgeRouter(upstream, Effect.never, platform);
    const url = "https://t3.test/api/jtao-bridge/restart";
    const restart = () =>
      handler(new Request(url, { method: "POST", headers: { authorization: "Bearer operate" } }));
    const read = { authorization: "Bearer read" };
    const health = async () => {
      const response = await handler(
        new Request("https://t3.test/api/jtao-bridge/health", { headers: read }),
      );
      expect(response.status).toBe(200);
      return response.json();
    };
    try {
      expect((await handler(new Request(url))).status).toBe(405);
      expect((await handler(new Request(url, { method: "POST" }))).status).toBe(401);
      expect((await handler(new Request(url, { method: "POST", headers: read }))).status).toBe(403);
      expect(lifecycle).toEqual([]);

      expect((await restart()).status).toBe(200);
      const response = await restart();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, backendUrl: "http://127.0.0.1:43121" });
      expect(lifecycle).toEqual(["start 43120", "stop 43120", "start 43121"]);
      expect(upstream).not.toHaveBeenCalled();
      expect(await health()).toBe("http://127.0.0.1:43121/api/health");

      installed = false;
      const unavailable = await restart();
      expect(unavailable.status).toBe(503);
      expect(await unavailable.json()).toMatchObject({ reason: "binary_missing" });
      expect(lifecycle).toEqual(["start 43120", "stop 43120", "start 43121", "stop 43121"]);
      expect(upstream).toHaveBeenCalledTimes(1);

      installed = true;
      expect(await health()).toBe("http://127.0.0.1:43122/api/health");
    } finally {
      await dispose();
    }
    expect(lifecycle.slice(-2)).toEqual(["start 43122", "stop 43122"]);
  });

  it("enforces scopes and forwards the path, query, and body with ambient credentials stripped", async () => {
    const upstream = vi.fn<typeof globalThis.fetch>(async (_url, init) =>
      Response.json({ body: await new Response(init?.body).text() }, { status: 201 }),
    );
    const { handler, dispose } = bridgeRouter(upstream);
    const url = "https://t3.test/api/jtao-bridge/bugs/config?project=web";
    try {
      expect((await handler(new Request(url))).status).toBe(401);
      for (const [method, credentials] of [
        ["GET", "operate"],
        ["POST", "read"],
      ] as const) {
        const request = new Request(url, {
          method,
          headers: { authorization: `Bearer ${credentials}` },
        });
        expect((await handler(request)).status).toBe(403);
      }
      expect(upstream).not.toHaveBeenCalled();

      const read = await handler(new Request(url, { headers: { authorization: "Bearer read" } }));
      expect(read.status).toBe(201);
      await read.text();

      const body = '{"botEnabled":false}';
      const response = await handler(
        new Request(url, {
          method: "POST",
          body,
          headers: {
            accept: "application/json",
            authorization: "Bearer operate",
            cookie: "session=secret",
            "content-type": "application/json",
          },
        }),
      );
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ body });
      expect(upstream.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
        [`${origin}/api/bugs/config?project=web`, "GET"],
        [`${origin}/api/bugs/config?project=web`, "POST"],
      ]);
      const headers = new Headers(upstream.mock.calls[1]?.[1]?.headers);
      expect(headers.get("authorization")).toBeNull();
      expect(headers.get("cookie")).toBeNull();
    } finally {
      await dispose();
    }
  });

  it.each([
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
      allowed: "operate",
      denied: "read",
      responseStatus: 200,
    })),
  ])(
    "authorizes and proxies $method $path",
    async ({ path, method, allowed, denied, responseStatus }) => {
      const payload = { path };
      const upstream = vi.fn<typeof globalThis.fetch>(async () =>
        Response.json(payload, { status: responseStatus }),
      );
      const { handler, dispose } = bridgeRouter(upstream);
      const url = `https://t3.test/api/jtao-bridge${path}`;
      try {
        expect((await handler(new Request(url, { method }))).status).toBe(401);
        expect(
          (
            await handler(
              new Request(url, { method, headers: { authorization: `Bearer ${denied}` } }),
            )
          ).status,
        ).toBe(403);
        expect(
          (await handler(new Request(url, { method: method === "GET" ? "POST" : "GET" }))).status,
        ).toBe(405);
        expect(upstream).not.toHaveBeenCalled();

        const response = await handler(
          new Request(url, {
            method,
            headers: { authorization: `Bearer ${allowed}` },
            ...(method === "POST" ? { body: "{}" } : {}),
          }),
        );
        expect(response.status).toBe(responseStatus);
        expect(await response.json()).toEqual(payload);
        expect(upstream.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
          [`${origin}/api${path}`, method],
        ]);
      } finally {
        await dispose();
      }
    },
  );

  it("streams the requested bug image unchanged to a read-scoped session", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
    const upstream = vi.fn<typeof globalThis.fetch>(
      async () => new Response(png, { headers: { "content-type": "image/png" } }),
    );
    const { handler, dispose } = bridgeRouter(upstream);
    const path = "/bugs/image?bugId=42&index=0";
    const url = `https://t3.test/api/jtao-bridge${path}`;
    try {
      expect((await handler(new Request(url))).status).toBe(401);
      expect((await handler(new Request(url, { method: "POST" }))).status).toBe(405);
      expect(upstream).not.toHaveBeenCalled();

      const response = await handler(
        new Request(url, { headers: { authorization: "Bearer read" } }),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
      expect(String(upstream.mock.calls[0]![0])).toBe(`${origin}/api${path}`);
    } finally {
      await dispose();
    }
  });

  it("closes an event stream and releases the upstream request on session invalidation", async () => {
    const invalidation = Promise.withResolvers<void>();
    const event = new TextEncoder().encode("event: snapshot\ndata: {}\n\n");
    const upstream = vi.fn<typeof globalThis.fetch>(
      async () =>
        new Response(new ReadableStream({ start: (controller) => controller.enqueue(event) }), {
          headers: { "content-type": "text/event-stream", "set-cookie": "upstream=secret" },
        }),
    );
    const { handler, dispose } = bridgeRouter(
      upstream,
      Effect.promise(() => invalidation.promise),
    );
    try {
      const response = await handler(
        new Request("https://t3.test/api/jtao-bridge/bugs/events", {
          headers: { authorization: "Bearer read" },
        }),
      );
      expect(response.headers.get("content-type")).toBe("text/event-stream");
      expect(response.headers.get("set-cookie")).toBeNull();
      const reader = response.body!.getReader();
      expect(await reader.read()).toEqual({ value: event, done: false });
      invalidation.resolve();
      expect((await reader.read()).done).toBe(true);
      expect(upstream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    } finally {
      invalidation.resolve();
      await dispose();
    }
  });
});
