import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpRouter } from "effect/http";
import { describe, expect, it, vi } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as JtaoHttp from "./JtaoHttp.ts";
import {
  buildAugmentedPath,
  classifyJtaoStartFailure,
  isLoopbackBackendUrl,
  parseListeningUrl,
  resolveJtaoBinary,
} from "./JtaoRuntime.ts";

describe("JtaoRuntime helpers", () => {
  it("parses listening URL from jtao ui stdout", () => {
    expect(
      parseListeningUrl(
        "jtao ui listening on http://127.0.0.1:51423 (2 registered workspace(s))\n",
      ),
    ).toBe("http://127.0.0.1:51423");
    expect(parseListeningUrl("jtao ui listening on http://localhost:17330/")).toBe(
      "http://localhost:17330",
    );
    expect(parseListeningUrl("scanned /tmp: discovered 0 workspace(s)")).toBeNull();
  });

  it("allows only loopback external backend URLs", () => {
    expect(isLoopbackBackendUrl("http://127.0.0.1:17330/")).toBe("http://127.0.0.1:17330");
    expect(isLoopbackBackendUrl("http://localhost:17330")).toBe("http://localhost:17330");
    expect(isLoopbackBackendUrl("http://[::1]:17330")).toBe("http://[::1]:17330");
    expect(isLoopbackBackendUrl("http://192.168.1.2:17330")).toBeNull();
    expect(isLoopbackBackendUrl("https://example.com")).toBeNull();
    expect(isLoopbackBackendUrl("file:///tmp/jtao")).toBeNull();
  });

  it("resolves JTAO_BIN before default candidates and expands ~/", () => {
    const found = resolveJtaoBinary({
      env: { JTAO_BIN: "~/custom/jtao", PATH: "/usr/bin" },
      homeDir: "/Users/tester",
      isExecutable: (p) =>
        p === "/Users/tester/custom/jtao" || p === "/Users/tester/.local/bin/jtao",
      existsDir: () => false,
    });
    expect(found).toBe("/Users/tester/custom/jtao");

    const fallback = resolveJtaoBinary({
      env: { PATH: "/usr/bin" },
      homeDir: "/Users/tester",
      isExecutable: (p) => p === "/Users/tester/.local/bin/jtao",
      existsDir: () => false,
    });
    expect(fallback).toBe("/Users/tester/.local/bin/jtao");

    const missing = resolveJtaoBinary({
      env: { PATH: "/usr/bin" },
      homeDir: "/Users/tester",
      isExecutable: () => false,
      existsDir: () => false,
    });
    expect(missing).toBeNull();
  });

  it("deduplicates augmented PATH entries", () => {
    const existing = ["/usr/bin", "/opt/homebrew/bin"].join(":");
    const next = buildAugmentedPath(existing, "/Users/tester", (d) =>
      ["/Users/tester/.local/bin", "/opt/homebrew/bin", "/usr/local/bin"].includes(d),
    );
    expect(next.split(":")).toEqual([
      "/usr/bin",
      "/opt/homebrew/bin",
      "/Users/tester/.local/bin",
      "/usr/local/bin",
    ]);
  });

  it("classifies outdated jtao binary missing ui subcommand", () => {
    const status = classifyJtaoStartFailure(
      'error: unknown command "ui" for "jtao"\n',
      1,
      "/Users/tester/.local/bin/jtao",
    );
    expect(status.available).toBe(false);
    expect(status.reason).toBe("ui_subcommand_unsupported");
    expect(status.binaryPath).toBe("/Users/tester/.local/bin/jtao");
  });

  it("validates proxy upstream path resolution", () => {
    expect(JtaoHttp.resolveJtaoUpstreamPath("/api/jtao/overview")).toBe("/overview");
    expect(JtaoHttp.resolveJtaoUpstreamPath("/api/jtao/workitems/start")).toBe("/workitems/start");
    expect(JtaoHttp.resolveJtaoUpstreamPath("/api/jtao/../secret")).toBeNull();
    expect(JtaoHttp.resolveJtaoUpstreamPath("/api/other")).toBeNull();
  });
});

const deployRouter = (fetch: typeof globalThis.fetch) =>
  HttpRouter.toWebHandler(
    JtaoHttp.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
          Layer.mock(ProjectStore.ProjectStoreV2)({}),
          Layer.mock(SessionStore.SessionStore, {
            cookieName: "test",
            legacyCookieName: undefined,
            awaitInvalidation: () => Effect.never,
          }),
          Layer.mock(EnvironmentAuth.EnvironmentAuth)({
            authenticateHttpRequest: (request) => {
              const credential = request.headers.authorization;
              if (credential !== "Bearer read" && credential !== "Bearer operate") {
                return Effect.fail(new EnvironmentAuth.ServerAuthMissingCredentialError());
              }
              return Effect.succeed({
                sessionId: AuthSessionId.make("deploy-test"),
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
        ),
      ),
    ),
    { disableLogger: true },
  );

describe("JtaoHttp deploy proxy", () => {
  it.each([
    ["GET", "/deploy/status"],
    ["GET", "/deploy/config"],
    ["POST", "/deploy/install"],
    ["POST", "/deploy/restart"],
    ["POST", "/deploy/config"],
  ] as const)("authorizes and forwards %s %s", async (method, path) => {
    const origin = "http://127.0.0.1:43121";
    const upstream = vi.fn<typeof globalThis.fetch>(async (url, init) =>
      Response.json({
        url: String(url),
        method: init?.method,
        body: await new Response(init?.body).text(),
      }),
    );
    const { handler, dispose } = deployRouter(upstream);
    const url = `https://t3.test/api/jtao${path}?target=bridge`;
    const [allowed, denied] = method === "GET" ? ["read", "operate"] : ["operate", "read"];
    const body = method === "POST" ? '{"target":"bridge"}' : "";
    vi.stubEnv("JTAO_UI_BACKEND", origin);
    try {
      expect((await handler(new Request(url, { method }))).status).toBe(401);
      const forbidden = await handler(
        new Request(url, { method, headers: { authorization: `Bearer ${denied}` } }),
      );
      expect(forbidden.status).toBe(403);
      if (path !== "/deploy/config") {
        const wrongMethod = await handler(
          new Request(url, { method: method === "GET" ? "POST" : "GET" }),
        );
        expect(wrongMethod.status).toBe(405);
      }
      expect(upstream).not.toHaveBeenCalled();

      const response = await handler(
        new Request(url, {
          method,
          headers: { authorization: `Bearer ${allowed}`, "content-type": "application/json" },
          ...(body ? { body } : {}),
        }),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        url: `${origin}/api${path}?target=bridge`,
        method,
        body,
      });
    } finally {
      vi.unstubAllEnvs();
      await dispose();
    }
  });
});
