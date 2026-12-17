import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { isLoopbackBackendUrl } from "./JtaoRuntime.ts";

const LISTENING_URL = /^jtao-bridge listening on (http:\/\/127\.0\.0\.1:\d+)$/;
const UNAVAILABLE_MESSAGES = {
  binary_missing: "Could not find jtao-bridge. Install it or set JTAO_BRIDGE_BIN.",
  invalid_external_url: "JTAO_BRIDGE_URL must be an HTTP(S) loopback URL.",
  start_failed: "Could not start jtao-bridge.",
  startup_timeout: "Timed out waiting for jtao-bridge to listen.",
} as const;

class JtaoBridgeUnavailableError extends Schema.TaggedError<
  JtaoBridgeUnavailableError,
  { readonly brand: unique symbol }
>()("JtaoBridgeUnavailableError", {
  reason: Schema.Literals([
    "binary_missing",
    "invalid_external_url",
    "start_failed",
    "startup_timeout",
  ]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return UNAVAILABLE_MESSAGES[this.reason];
  }
}

export class JtaoBridgeRuntime extends Context.Service<
  JtaoBridgeRuntime,
  {
    readonly ensureBackend: Effect.Effect<string, JtaoBridgeUnavailableError>;
    readonly restart: Effect.Effect<string, JtaoBridgeUnavailableError>;
  }
>()("t3/jtao/JtaoBridgeRuntime") {}

const make = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  const externalUrl = env.JTAO_BRIDGE_URL?.trim();
  if (externalUrl) {
    const origin = isLoopbackBackendUrl(externalUrl);
    const ensureBackend = origin
      ? Effect.succeed(origin)
      : Effect.fail(new JtaoBridgeUnavailableError({ reason: "invalid_external_url" }));
    return JtaoBridgeRuntime.of({ ensureBackend, restart: ensureBackend });
  }

  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const cwd = yield* HostProcess.WorkingDirectory;
  const platform = yield* HostProcess.Platform;
  const resolveExecutable = yield* SpawnExecutableResolution;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const runtimeScope = yield* Effect.scope;
  const startupLock = yield* Semaphore.make(1);

  const resolveBinary = async () => {
    const explicit = env.JTAO_BRIDGE_BIN?.trim();
    if (explicit) {
      const candidate = explicit.startsWith("~/")
        ? path.join(home, explicit.slice(2))
        : path.resolve(cwd, explicit);
      return resolveExecutable(candidate, platform, env);
    }

    // The dev runner launches the server from apps/server.
    const repo = cwd.endsWith(path.join(path.sep, "apps", "server"))
      ? path.resolve(cwd, "../..")
      : cwd;
    return (
      (await resolveExecutable(path.join(home, ".local/bin/jtao-bridge"), platform, env)) ??
      resolveExecutable(path.resolve(repo, "../jtao-bridge/bin/jtao-bridge"), platform, env)
    );
  };

  const start = Effect.fn("JtaoBridgeRuntime.start")(function* (binaryPath: string) {
    const child = yield* spawner
      .spawn(
        ChildProcess.make(binaryPath, ["serve", "--addr", "127.0.0.1:0"], {
          extendEnv: true,
          env: { JTAO_BRIDGE_TRIAGE_MODE: env.JTAO_BRIDGE_TRIAGE_MODE ?? "t3_thread" },
          stdin: "ignore",
          stderr: "ignore",
          forceKillAfter: "1.5 seconds",
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) => new JtaoBridgeUnavailableError({ reason: "start_failed", cause }),
        ),
      );
    const listening = yield* Deferred.make<string, JtaoBridgeUnavailableError>();
    yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => {
        const reportedUrl = LISTENING_URL.exec(line)?.[1];
        const origin = reportedUrl && isLoopbackBackendUrl(reportedUrl);
        if (!origin) return Effect.void;
        return Deferred.succeed(listening, origin);
      }),
      Effect.matchEffect({
        onFailure: (cause) =>
          Deferred.fail(
            listening,
            new JtaoBridgeUnavailableError({ reason: "start_failed", cause }),
          ),
        onSuccess: () =>
          Deferred.fail(listening, new JtaoBridgeUnavailableError({ reason: "start_failed" })),
      }),
      Effect.forkScoped,
    );
    const origin = yield* Deferred.await(listening).pipe(
      Effect.timeoutOrElse({
        duration: "6 seconds",
        orElse: () => Effect.fail(new JtaoBridgeUnavailableError({ reason: "startup_timeout" })),
      }),
    );
    return { child, origin };
  });

  let managed:
    | { child: ChildProcessSpawner.ChildProcessHandle; origin: string; scope: Scope.Closeable }
    | undefined;

  const restart = Effect.fn("JtaoBridgeRuntime.restart")(function* () {
    if (managed) {
      const current = managed;
      managed = undefined;
      yield* Scope.close(current.scope, Exit.void);
    }

    const binary = yield* Effect.promise(resolveBinary);
    if (!binary) return yield* new JtaoBridgeUnavailableError({ reason: "binary_missing" });

    const scope = yield* Scope.fork(runtimeScope);
    return yield* start(binary).pipe(
      Scope.provide(scope),
      Effect.map((backend) => {
        managed = { ...backend, scope };
        return backend.origin;
      }),
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
    );
  });

  const ensureBackend = Effect.fn("JtaoBridgeRuntime.ensureBackend")(function* () {
    if (managed && (yield* managed.child.isRunning.pipe(Effect.orElseSucceed(() => false)))) {
      return managed.origin;
    }
    return yield* restart();
  });

  return JtaoBridgeRuntime.of({
    ensureBackend: startupLock.withPermit(ensureBackend()),
    restart: startupLock.withPermit(restart()),
  });
});

export const layer = Layer.effect(JtaoBridgeRuntime, make);
