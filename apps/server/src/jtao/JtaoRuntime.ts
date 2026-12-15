// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- The CLI launcher resolves executables and manages startup and shutdown deadlines in Node child process callbacks.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export type JtaoUnavailableReason =
  | "binary_missing"
  | "ui_subcommand_unsupported"
  | "invalid_external_url"
  | "start_failed";

export interface JtaoStatus {
  readonly available: boolean;
  readonly running: boolean;
  readonly mode: "managed" | "external" | "unavailable";
  readonly binaryPath: string | null;
  readonly backendUrl: string | null;
  readonly reason?: JtaoUnavailableReason;
  readonly error?: string;
  readonly hint?: string;
}

export type JtaoEnsureResult =
  | { readonly ok: true; readonly status: JtaoStatus; readonly backendUrl: string }
  | { readonly ok: false; readonly status: JtaoStatus };

const LISTENING_URL_PATTERN =
  /jtao ui listening on (http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):\d+)/i;
const STARTUP_TIMEOUT_MS = 6_000;
const SHUTDOWN_KILL_DELAY_MS = 10_000;
const EXTRA_HOME_BIN_DIRS = [
  ".local/bin",
  ".cargo/bin",
  "go/bin",
  ".volta/bin",
  ".fnm/current/bin",
  ".npm-global/bin",
  ".bun/bin",
] as const;
const EXTRA_SYSTEM_BIN_DIRS = [
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
  "/usr/local/bin",
  "/usr/local/go/bin",
] as const;

export function parseListeningUrl(chunk: string): string | null {
  const match = LISTENING_URL_PATTERN.exec(chunk);
  return match?.[1] ? match[1].replace(/\/+$/, "") : null;
}

export function isLoopbackBackendUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildAugmentedPath(
  existingPath: string | undefined,
  homeDir: string,
  existsDir: (dir: string) => boolean = isDirectorySync,
): string {
  const delimiter = NodePath.delimiter;
  const entries = (existingPath ?? "")
    .split(delimiter)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const seen = new Set(entries);
  const appendIfDir = (candidate: string) => {
    if (!seen.has(candidate) && existsDir(candidate)) {
      seen.add(candidate);
      entries.push(candidate);
    }
  };
  if (homeDir) {
    for (const rel of EXTRA_HOME_BIN_DIRS) {
      appendIfDir(NodePath.join(homeDir, rel));
    }
  }
  for (const sysDir of EXTRA_SYSTEM_BIN_DIRS) {
    appendIfDir(sysDir);
  }
  return entries.join(delimiter);
}

function isDirectorySync(dir: string): boolean {
  try {
    return NodeFS.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function isExecutableFileSync(filePath: string): boolean {
  try {
    const stat = NodeFS.statSync(filePath);
    if (!stat.isFile()) return false;
    NodeFS.accessSync(filePath, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveJtaoBinary(options?: {
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly isExecutable?: (filePath: string) => boolean;
  readonly existsDir?: (dir: string) => boolean;
}): string | null {
  const env = options?.env ?? process.env;
  const homeDir = options?.homeDir ?? NodeOS.homedir();
  const isExec = options?.isExecutable ?? isExecutableFileSync;
  const existsDir = options?.existsDir ?? isDirectorySync;

  const explicit = env.JTAO_BIN?.trim();
  if (explicit) {
    const resolved = explicit.startsWith("~/")
      ? NodePath.join(homeDir, explicit.slice(2))
      : NodePath.resolve(explicit);
    if (isExec(resolved)) return resolved;
  }

  const candidates: string[] = [];
  if (homeDir) {
    candidates.push(NodePath.join(homeDir, ".local", "bin", "jtao"));
    candidates.push(NodePath.join(homeDir, "go", "bin", "jtao"));
  }
  candidates.push("/opt/homebrew/bin/jtao", "/usr/local/bin/jtao");

  for (const candidate of candidates) {
    if (isExec(candidate)) return candidate;
  }

  const augmented = buildAugmentedPath(env.PATH, homeDir, existsDir);
  for (const dir of augmented.split(NodePath.delimiter)) {
    if (!dir) continue;
    const candidate = NodePath.join(dir, "jtao");
    if (isExec(candidate)) return candidate;
  }

  return null;
}

export function classifyJtaoStartFailure(
  output: string,
  exitCode: number | null,
  binaryPath: string,
): JtaoStatus {
  const trimmed = output.trim();
  if (/unknown command\s+"ui"/i.test(trimmed)) {
    return {
      available: false,
      running: false,
      mode: "unavailable",
      binaryPath,
      backendUrl: null,
      reason: "ui_subcommand_unsupported",
      error: trimmed || 'unknown command "ui" for "jtao"',
      hint: "当前 jtao 二进制版本过旧，不支持 `jtao ui`。请在 jtao 仓库执行 `make install` 更新。",
    };
  }
  return {
    available: false,
    running: false,
    mode: "unavailable",
    binaryPath,
    backendUrl: null,
    reason: "start_failed",
    error: trimmed || `jtao ui 启动失败${exitCode !== null ? `（退出码 ${exitCode}）` : ""}`,
    hint: "请检查 jtao 可执行文件是否正常，或设置 JTAO_BIN / JTAO_UI_BACKEND 环境变量。",
  };
}

interface ManagedBackend {
  readonly backendUrl: string;
  readonly binaryPath: string;
  readonly child: NodeChildProcess.ChildProcess;
}

export interface JtaoRuntimeService {
  readonly ensureBackend: Effect.Effect<JtaoEnsureResult>;
  readonly getStatus: (options?: { readonly start?: boolean }) => Effect.Effect<JtaoStatus>;
  readonly restart: Effect.Effect<JtaoEnsureResult>;
}

export class JtaoRuntime extends Context.Service<JtaoRuntime, JtaoRuntimeService>()(
  "t3/jtao/JtaoRuntime",
) {}

function terminateChild(child: NodeChildProcess.ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.killed) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      resolve();
    };
    child.once("exit", finish);
    child.once("error", finish);
    const killTimer = setTimeout(() => {
      if (child.exitCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {}
      }
      finish();
    }, SHUTDOWN_KILL_DELAY_MS);
    killTimer.unref?.();
    try {
      child.kill("SIGTERM");
    } catch {
      finish();
    }
  });
}

function spawnManagedJtao(
  binaryPath: string,
  onExit: (child: NodeChildProcess.ChildProcess) => void,
): Promise<
  | { readonly ok: true; readonly backend: ManagedBackend }
  | { readonly ok: false; readonly status: JtaoStatus }
> {
  return new Promise((resolve) => {
    const homeDir = NodeOS.homedir();
    const child = NodeChildProcess.spawn(binaryPath, ["ui", "--no-open", "--addr", "127.0.0.1:0"], {
      env: {
        ...process.env,
        PATH: buildAugmentedPath(process.env.PATH, homeDir),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let settled = false;
    let outputBuffer = "";
    const appendOutput = (data: Buffer | string) => {
      const text = typeof data === "string" ? data : data.toString("utf8");
      if (outputBuffer.length < 16_384) {
        outputBuffer += text;
      }
      const listeningUrl = parseListeningUrl(outputBuffer);
      if (listeningUrl && !settled) {
        settled = true;
        clearTimeout(timeout);
        child.stdout?.removeListener("data", appendOutput);
        child.stderr?.removeListener("data", appendOutput);
        // Drain streams so a chatty child never blocks on a full stdout/stderr pipe.
        child.stdout?.resume();
        child.stderr?.resume();
        resolve({
          ok: true,
          backend: { backendUrl: listeningUrl, binaryPath, child },
        });
      }
    };

    const fail = (status: JtaoStatus) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      void terminateChild(child);
      resolve({ ok: false, status });
    };

    const timeout = setTimeout(() => {
      fail({
        available: false,
        running: false,
        mode: "unavailable",
        binaryPath,
        backendUrl: null,
        reason: "start_failed",
        error: outputBuffer.trim() || `等待 jtao ui 监听超时（${STARTUP_TIMEOUT_MS}ms）`,
        hint: "请确认 `~/.local/bin/jtao ui --no-open --addr 127.0.0.1:0` 可正常启动。",
      });
    }, STARTUP_TIMEOUT_MS);
    timeout.unref?.();

    child.stdout?.on("data", appendOutput);
    child.stderr?.on("data", appendOutput);
    child.once("error", (err) => {
      onExit(child);
      fail({
        available: false,
        running: false,
        mode: "unavailable",
        binaryPath,
        backendUrl: null,
        reason: "start_failed",
        error: err.message,
        hint: "无法拉起 jtao 进程，请检查二进制权限或设置 JTAO_BIN。",
      });
    });
    child.once("exit", (code) => {
      onExit(child);
      if (!settled) {
        fail(classifyJtaoStartFailure(outputBuffer, code, binaryPath));
      }
    });
  });
}

const make = Effect.acquireRelease(
  Effect.sync(() => {
    let managed: ManagedBackend | null = null;
    let inflightStart: Promise<JtaoEnsureResult> | null = null;
    let lastErrorStatus: JtaoStatus | null = null;
    let disposed = false;

    const clearIfCurrent = (child: NodeChildProcess.ChildProcess) => {
      if (managed?.child === child) {
        managed = null;
      }
    };

    const readExternalUrl = (): JtaoEnsureResult | null => {
      const raw = process.env.JTAO_UI_BACKEND?.trim();
      if (!raw) return null;
      const origin = isLoopbackBackendUrl(raw);
      if (!origin) {
        return {
          ok: false,
          status: {
            available: false,
            running: false,
            mode: "unavailable",
            binaryPath: null,
            backendUrl: null,
            reason: "invalid_external_url",
            error: `JTAO_UI_BACKEND 仅允许本机 loopback 地址：${raw}`,
            hint: "请将 JTAO_UI_BACKEND 设为 http://127.0.0.1:<port> 或取消该环境变量。",
          },
        };
      }
      return {
        ok: true,
        backendUrl: origin,
        status: {
          available: true,
          running: true,
          mode: "external",
          binaryPath: null,
          backendUrl: origin,
        },
      };
    };

    const ensureBackendPromise = (): Promise<JtaoEnsureResult> => {
      if (disposed) {
        return Promise.resolve({
          ok: false,
          status: {
            available: false,
            running: false,
            mode: "unavailable",
            binaryPath: null,
            backendUrl: null,
            reason: "start_failed",
            error: "T3 Code server is shutting down.",
          },
        });
      }

      const external = readExternalUrl();
      if (external) {
        lastErrorStatus = external.ok ? null : external.status;
        return Promise.resolve(external);
      }

      if (managed && managed.child.exitCode === null && !managed.child.killed) {
        return Promise.resolve({
          ok: true,
          backendUrl: managed.backendUrl,
          status: {
            available: true,
            running: true,
            mode: "managed",
            binaryPath: managed.binaryPath,
            backendUrl: managed.backendUrl,
          },
        });
      }

      if (inflightStart) {
        return inflightStart;
      }

      const startPromise = (async (): Promise<JtaoEnsureResult> => {
        const binaryPath = resolveJtaoBinary();
        if (!binaryPath) {
          const status: JtaoStatus = {
            available: false,
            running: false,
            mode: "unavailable",
            binaryPath: null,
            backendUrl: null,
            reason: "binary_missing",
            error: "未找到 jtao 可执行文件",
            hint: "请在 jtao 仓库执行 `make install` 安装到 ~/.local/bin/jtao，或设置 JTAO_BIN。",
          };
          lastErrorStatus = status;
          return { ok: false, status };
        }

        const started = await spawnManagedJtao(binaryPath, clearIfCurrent);
        if (!started.ok) {
          lastErrorStatus = started.status;
          return { ok: false, status: started.status };
        }

        if (disposed) {
          await terminateChild(started.backend.child);
          return {
            ok: false,
            status: {
              available: false,
              running: false,
              mode: "unavailable",
              binaryPath,
              backendUrl: null,
              reason: "start_failed",
              error: "T3 Code server is shutting down.",
            },
          };
        }

        managed = started.backend;
        lastErrorStatus = null;
        return {
          ok: true,
          backendUrl: started.backend.backendUrl,
          status: {
            available: true,
            running: true,
            mode: "managed",
            binaryPath: started.backend.binaryPath,
            backendUrl: started.backend.backendUrl,
          },
        };
      })().finally(() => {
        if (inflightStart === startPromise) {
          inflightStart = null;
        }
      });

      inflightStart = startPromise;
      return startPromise;
    };

    const stopCurrent = async () => {
      const current = managed;
      managed = null;
      if (current) {
        await terminateChild(current.child);
      }
    };

    const service: JtaoRuntimeService = {
      ensureBackend: Effect.promise(ensureBackendPromise),
      getStatus: (options) =>
        Effect.promise(async () => {
          if (options?.start) {
            const ensured = await ensureBackendPromise();
            return ensured.status;
          }
          const external = readExternalUrl();
          if (external) return external.status;
          if (managed && managed.child.exitCode === null && !managed.child.killed) {
            return {
              available: true,
              running: true,
              mode: "managed",
              binaryPath: managed.binaryPath,
              backendUrl: managed.backendUrl,
            };
          }
          if (lastErrorStatus) return lastErrorStatus;
          const binaryPath = resolveJtaoBinary();
          if (!binaryPath) {
            return {
              available: false,
              running: false,
              mode: "unavailable",
              binaryPath: null,
              backendUrl: null,
              reason: "binary_missing",
              error: "未找到 jtao 可执行文件",
              hint: "请在 jtao 仓库执行 `make install` 安装到 ~/.local/bin/jtao，或设置 JTAO_BIN。",
            };
          }
          return {
            available: true,
            running: false,
            mode: "managed",
            binaryPath,
            backendUrl: null,
          };
        }),
      restart: Effect.promise(async () => {
        await stopCurrent();
        lastErrorStatus = null;
        return ensureBackendPromise();
      }),
    };

    return {
      service,
      dispose: async () => {
        disposed = true;
        await stopCurrent();
      },
    };
  }),
  (handle) => Effect.promise(handle.dispose),
).pipe(Effect.map((handle) => handle.service));

export const layer = Layer.effect(JtaoRuntime, make);
