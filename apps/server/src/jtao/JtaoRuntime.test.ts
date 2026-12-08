import { describe, expect, it } from "vite-plus/test";

import { resolveJtaoUpstreamPath } from "./JtaoHttp.ts";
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
      parseListeningUrl("jtao ui listening on http://127.0.0.1:51423 (2 registered workspace(s))\n"),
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
      isExecutable: (p) => p === "/Users/tester/custom/jtao" || p === "/Users/tester/.local/bin/jtao",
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
    expect(resolveJtaoUpstreamPath("/api/jtao/overview")).toBe("/overview");
    expect(resolveJtaoUpstreamPath("/api/jtao/workitems/start")).toBe("/workitems/start");
    expect(resolveJtaoUpstreamPath("/api/jtao/../secret")).toBeNull();
    expect(resolveJtaoUpstreamPath("/api/other")).toBeNull();
  });
});
