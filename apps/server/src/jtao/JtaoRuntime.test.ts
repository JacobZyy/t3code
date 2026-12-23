import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

import * as JtaoHttpTest from "./JtaoHttp.testkit.ts";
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

it.layer(JtaoHttpTest.layer, { excludeTestServices: true })("JtaoHttp deploy proxy", (it) => {
  it.effect("checks current deployments before allowing a jtao restart", () =>
    Effect.gen(function* () {
      const origin = "http://127.0.0.1:43121";
      const upstream = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          Response.json({
            deployTargets: [
              { id: "app", label: "T3 Code", syncState: "running" },
              { id: "worker", label: "", syncState: "running" },
              { id: "idle", syncState: "synced" },
            ],
          }),
        )
        .mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 500 }))
        .mockResolvedValueOnce(Response.json({ deployTargets: [] }));
      const { request } = yield* JtaoHttpTest.serve(JtaoHttp.layer, upstream);
      const url = "https://t3.test/api/jtao/restart";
      const restart = request(url, { method: "POST", as: "operate" });
      vi.stubEnv("JTAO_UI_BACKEND", origin);
      try {
        expect((yield* request(url, { method: "POST", as: "read" })).status).toBe(403);
        expect(upstream).not.toHaveBeenCalled();
        const conflict = yield* restart;
        expect(conflict.status).toBe(409);
        expect(String(upstream.mock.calls[0]?.[0])).toBe(`${origin}/api/deploy/status`);
        const message = yield* Effect.promise(() => conflict.text());
        expect(message).toContain("T3 Code");
        expect(message).toContain("worker");
        expect(message).not.toContain("idle");
        expect((yield* restart).status).toBe(503);
        expect((yield* restart).status).toBe(200);
      } finally {
        vi.unstubAllEnvs();
      }
    }),
  );

  it.effect("passes through a guarded worktree removal refusal", () =>
    Effect.gen(function* () {
      const refusal = { code: "head-changed", error: "Worktree removal refused (head-changed)" };
      const upstream = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(Response.json(refusal, { status: 409 }));
      const { request } = yield* JtaoHttpTest.serve(JtaoHttp.layer, upstream);
      const body = JSON.stringify({
        workspacePath: "/repo",
        workItemId: "task",
        runId: "run",
        nodeId: "node",
        path: "/wt",
        expectedHead: "abc",
        confirm: true,
      });
      vi.stubEnv("JTAO_UI_BACKEND", "http://127.0.0.1:43121");
      try {
        const response = yield* request("https://t3.test/api/jtao/worktrees/force-remove", {
          method: "POST",
          as: "operate",
          headers: { "content-type": "application/json" },
          body,
        });
        expect(response.status).toBe(409);
        expect(yield* Effect.promise(() => response.json())).toEqual(refusal);
        expect(
          yield* Effect.promise(() => new Response(upstream.mock.calls[0]?.[1]?.body).text()),
        ).toBe(body);
      } finally {
        vi.unstubAllEnvs();
      }
    }),
  );

  it.effect.each([
    { method: "GET", path: "/deploy/status" },
    { method: "GET", path: "/worktrees/health" },
    { method: "POST", path: "/worktrees/prune" },
    { method: "POST", path: "/worktrees/force-remove" },
    { method: "GET", path: "/deploy/config" },
    { method: "POST", path: "/deploy/install" },
    { method: "POST", path: "/deploy/restart" },
    { method: "POST", path: "/deploy/config" },
  ])("authorizes and forwards $method $path", ({ method, path }) =>
    Effect.gen(function* () {
      const origin = "http://127.0.0.1:43121";
      const upstream = vi.fn<typeof globalThis.fetch>(async (url, init) =>
        Response.json({
          url: String(url),
          method: init?.method,
          body: await new Response(init?.body).text(),
        }),
      );
      const { request } = yield* JtaoHttpTest.serve(JtaoHttp.layer, upstream);
      const url = `https://t3.test/api/jtao${path}?target=bridge`;
      const body = method === "POST" ? '{"target":"bridge"}' : "";
      vi.stubEnv("JTAO_UI_BACKEND", origin);
      try {
        expect((yield* request(url, { method })).status).toBe(401);
        const forbidden = yield* request(url, {
          method,
          as: method === "GET" ? "operate" : "read",
        });
        expect(forbidden.status).toBe(403);
        if (path !== "/deploy/config") {
          const wrongMethod = yield* request(url, { method: method === "GET" ? "POST" : "GET" });
          expect(wrongMethod.status).toBe(405);
        }
        expect(upstream).not.toHaveBeenCalled();

        const response = yield* request(url, {
          method,
          as: method === "GET" ? "read" : "operate",
          headers: { "content-type": "application/json" },
          ...(body ? { body } : {}),
        });
        expect(response.status).toBe(200);
        expect(yield* Effect.promise(() => response.json())).toEqual({
          url: `${origin}/api${path}?target=bridge`,
          method,
          body,
        });
      } finally {
        vi.unstubAllEnvs();
      }
    }),
  );
});
