// oxlint-disable effecttsgo/node-builtin-import -- Workspace discovery checks local workflow database paths synchronously before requesting scans.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { requestUrl } from "../requestUrl.ts";
import * as JtaoRuntime from "./JtaoRuntime.ts";

const JTAO_ROUTE_PREFIX = "/api/jtao";

const ALLOWED_GET_PATHS = new Set([
  "/overview",
  "/worktrees/health",
  "/events",
  "/workitems/log",
  "/config/workspace-policy",
  "/deploy/status",
  "/deploy/config",
]);
const ALLOWED_POST_PATHS = new Set([
  "/workitems/start",
  "/workitems/stop",
  "/workitems/resume",
  "/workitems/cancel",
  "/workitems/push",
  "/workitems/archive",
  "/workspaces/scan",
  "/worktrees/prune",
  "/workspaces/push",
  "/workspaces/finish-action",
  "/workitems/mark-released",
  "/config/workspace-policy",
  "/deploy/install",
  "/deploy/restart",
  "/deploy/config",
]);

const DROPPED_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "transfer-encoding",
  "connection",
  "set-cookie",
  "clear-site-data",
  "access-control-allow-origin",
  "access-control-allow-methods",
  "access-control-allow-headers",
]);

export const authenticateRequest = Effect.fnUntraced(function* (
  scope: typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      failEnvironmentAuthInvalid(
        EnvironmentAuth.serverAuthCredentialReason(error),
        EnvironmentAuth.serverAuthDpopFailureReason(error),
      ),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      failEnvironmentInternal("internal_error", error),
    ),
  );
  if (!session.scopes.includes(scope)) {
    return yield* failEnvironmentScopeRequired(scope);
  }
  return session;
});

export function jsonResponse(payload: unknown, status = 200) {
  return HttpServerResponse.text(JSON.stringify(payload), {
    status,
    contentType: "application/json; charset=utf-8",
    headers: {
      "cache-control": "no-store, no-transform",
      "x-content-type-options": "nosniff",
    },
  });
}

function hasJtaoWorkflowDb(workspaceRoot: string): boolean {
  const trimmed = workspaceRoot.trim();
  if (!trimmed) return false;
  try {
    const dbPath = NodePath.join(NodePath.resolve(trimmed), ".jtao", "workflow", "workflow.db");
    return NodeFS.statSync(dbPath).isFile();
  } catch {
    return false;
  }
}

export function resolveJtaoUpstreamPath(pathname: string): string | null {
  if (!pathname.startsWith(JTAO_ROUTE_PREFIX)) return null;
  const suffix = pathname.slice(JTAO_ROUTE_PREFIX.length);
  if (!suffix.startsWith("/") || suffix.includes("..")) return null;
  return suffix;
}

const proxyToBackend = Effect.fn("jtao.proxy")(function* (input: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly upstreamUrl: string;
  readonly invalidated: Effect.Effect<void>;
}) {
  const httpClient = yield* HttpClient.HttpClient;
  const method = input.request.method === "POST" ? "POST" : "GET";

  const headersToForward: Record<string, string> = {};
  const accept = input.request.headers.accept;
  if (accept) headersToForward.accept = accept;

  const upstreamRequest = HttpClientRequest.make(method)(input.upstreamUrl).pipe(
    HttpClientRequest.setHeaders(headersToForward),
    method === "GET"
      ? (self) => self
      : HttpClientRequest.bodyStream(input.request.stream, {
          contentType: input.request.headers["content-type"] ?? "application/json",
        }),
  );

  const response = yield* httpClient.execute(upstreamRequest).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        jsonResponse(
          {
            error: `无法连接本地 jtao 服务：${error instanceof Error ? error.message : String(error)}`,
          },
          502,
        ),
      ),
    ),
  );

  if (HttpServerResponse.isHttpServerResponse(response)) {
    return response;
  }

  const responseHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(response.headers)) {
    const lower = name.toLowerCase();
    if (DROPPED_RESPONSE_HEADERS.has(lower) || value === undefined) continue;
    responseHeaders[lower] = value;
  }
  responseHeaders["cache-control"] = "no-store, no-transform";
  responseHeaders["x-accel-buffering"] = "no";
  responseHeaders["x-content-type-options"] = "nosniff";
  responseHeaders["content-security-policy"] = "default-src 'none'; sandbox";

  return HttpServerResponse.stream(response.stream.pipe(Stream.interruptWhen(input.invalidated)), {
    status: response.status,
    headers: responseHeaders,
    ...(responseHeaders["content-type"] ? { contentType: responseHeaders["content-type"] } : {}),
  });
});

const encodeScanRequest = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      rootDir: Schema.String,
      maxDepth: Schema.Number,
    }),
  ),
);

const syncFromT3Projects = Effect.fn("jtao.syncFromT3Projects")(function* (backendUrl: string) {
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const httpClient = yield* HttpClient.HttpClient;
  const projects = yield* projectStore.listShells().pipe(Effect.orElseSucceed(() => []));

  const candidates = new Set<string>();
  for (const project of projects) {
    if (project.archivedAt) continue;
    if (hasJtaoWorkflowDb(project.workspaceRoot)) {
      candidates.add(NodePath.resolve(project.workspaceRoot));
    }
    for (const folder of project.trackedFolders ?? []) {
      if (hasJtaoWorkflowDb(folder.path)) {
        candidates.add(NodePath.resolve(folder.path));
      }
    }
  }

  const registered: string[] = [];
  for (const rootDir of candidates) {
    const req = HttpClientRequest.post(`${backendUrl}/api/workspaces/scan`).pipe(
      HttpClientRequest.bodyText(encodeScanRequest({ rootDir, maxDepth: 1 }), "application/json"),
    );
    const ok = yield* httpClient.execute(req).pipe(
      Effect.map((res) => res.status >= 200 && res.status < 300),
      Effect.orElseSucceed(() => false),
    );
    if (ok) registered.push(rootDir);
  }

  return jsonResponse({
    checked: projects.length,
    discovered: registered.length,
    workspaces: registered,
  });
});

const DeployStatus = Schema.Struct({
  deployTargets: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.optional(Schema.String),
      syncState: Schema.String,
    }),
  ),
});

const makeHandler = Effect.fn("jtao.httpHandler")(function* (
  runtime: JtaoRuntime.JtaoRuntimeService,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = requestUrl(request);
  if (Option.isNone(url)) {
    return jsonResponse({ error: "Bad Request" }, 400);
  }

  const suffix = resolveJtaoUpstreamPath(url.value.pathname);
  if (suffix === null) {
    return jsonResponse({ error: "Not Found" }, 404);
  }

  if (suffix === "/status") {
    if (request.method !== "GET") {
      return jsonResponse({ error: "Method Not Allowed" }, 405);
    }
    yield* authenticateRequest(AuthOrchestrationReadScope);
    const start = url.value.searchParams.get("start") === "1";
    const status = yield* runtime.getStatus({ start });
    return jsonResponse(status, 200);
  }

  if (suffix === "/restart") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "Method Not Allowed" }, 405);
    }
    yield* authenticateRequest(AuthOrchestrationOperateScope);
    const { backendUrl } = yield* runtime.getStatus();
    if (backendUrl) {
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.withScope,
        HttpClient.filterStatusOk,
      );
      const status = yield* client.get(`${backendUrl}/api/deploy/status`).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(DeployStatus)),
        Effect.timeout("10 seconds"),
        Effect.scoped,
        Effect.orElseSucceed(() => null),
      );
      if (!status) {
        return jsonResponse(
          { error: "Cannot verify deployment status. Retry restarting jtao later." },
          503,
        );
      }
      const running = status.deployTargets
        .filter((target) => target.syncState === "running")
        .map((target) => target.label || target.id);
      if (running.length) {
        return jsonResponse(
          { error: `Cannot restart jtao while deployments are running: ${running.join(", ")}.` },
          409,
        );
      }
    }
    const result = yield* runtime.restart;
    return jsonResponse(result.status, result.ok ? 200 : 503);
  }

  if (suffix === "/workspaces/sync-from-t3") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "Method Not Allowed" }, 405);
    }
    yield* authenticateRequest(AuthOrchestrationOperateScope);
    const ensured = yield* runtime.ensureBackend;
    if (!ensured.ok) {
      return jsonResponse(
        { error: ensured.status.error ?? "jtao service unavailable", status: ensured.status },
        503,
      );
    }
    return yield* syncFromT3Projects(ensured.backendUrl);
  }

  const isGetAllowed = ALLOWED_GET_PATHS.has(suffix);
  const isPostAllowed = ALLOWED_POST_PATHS.has(suffix);
  if (!isGetAllowed && !isPostAllowed) {
    return jsonResponse({ error: "Not Found" }, 404);
  }

  if (request.method === "GET") {
    if (!isGetAllowed) return jsonResponse({ error: "Method Not Allowed" }, 405);
  } else if (request.method === "POST") {
    if (!isPostAllowed) return jsonResponse({ error: "Method Not Allowed" }, 405);
  } else {
    return jsonResponse({ error: "Method Not Allowed" }, 405);
  }

  const session = yield* authenticateRequest(
    request.method === "POST" ? AuthOrchestrationOperateScope : AuthOrchestrationReadScope,
  );

  const ensured = yield* runtime.ensureBackend;
  if (!ensured.ok) {
    return jsonResponse(
      { error: ensured.status.error ?? "jtao service unavailable", status: ensured.status },
      503,
    );
  }

  const sessions = yield* SessionStore.SessionStore;
  const invalidated = sessions.awaitInvalidation(session.sessionId).pipe(Effect.ignore);
  const upstreamUrl = `${ensured.backendUrl}/api${suffix}${url.value.search}`;
  return yield* proxyToBackend({
    request,
    upstreamUrl,
    invalidated,
  });
});

export const routeLayer = Layer.unwrap(
  Effect.map(JtaoRuntime.JtaoRuntime, (runtime) =>
    HttpRouter.add("*", `${JTAO_ROUTE_PREFIX}/*`, makeHandler(runtime)),
  ),
);

export const layer = routeLayer.pipe(Layer.provide(JtaoRuntime.layer));
