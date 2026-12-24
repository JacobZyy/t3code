import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as SessionStore from "../auth/SessionStore.ts";
import { requestUrl } from "../requestUrl.ts";
import * as BugTriage from "./JtaoBugTriageReactor.ts";
import * as JtaoBridgeRuntime from "./JtaoBridgeRuntime.ts";
import { authenticateRequest, jsonResponse } from "./JtaoHttp.ts";

const ROUTE_PREFIX = "/api/jtao-bridge";
const ALLOWED_GET_PATHS = new Set([
  "/health",
  "/bugs/overview",
  "/bugs/detail",
  "/bugs/image",
  "/bugs/resolve-fields",
  "/bugs/events",
  "/bugs/config",
  "/bot/register/status",
]);
const PROJECT_POST_PATHS = new Set([
  "/bugs/config",
  "/bugs/projects/bind",
  "/bugs/projects/unbind",
  "/bugs/projects/archive",
]);
const ALLOWED_POST_PATHS = new Set([
  ...PROJECT_POST_PATHS,
  "/bugs/sync",
  "/bugs/triage",
  "/bugs/dispatch-fix",
  "/bugs/move",
  "/bugs/resolve",
  "/bugs/threads/link",
  "/bugs/threads/unlink",
  "/bugs/workitems/link",
  "/bugs/workitems/unlink",
  "/bot/toggle",
  "/bot/register/start",
]);

const handler = Effect.fn("JtaoBridgeHttp.handle")(
  function* (
    runtime: JtaoBridgeRuntime.JtaoBridgeRuntime["Service"],
    triage: BugTriage.JtaoBugTriageReactor["Service"],
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = requestUrl(request);
    if (Option.isNone(url)) return jsonResponse({ error: "Bad Request" }, 400);

    const path = url.value.pathname.slice(ROUTE_PREFIX.length);
    if (path === "/bugs/investigate") {
      if (request.method !== "POST") return jsonResponse({ error: "Method Not Allowed" }, 405);
      yield* authenticateRequest(AuthOrchestrationOperateScope);
      const input = yield* request.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(BugTriage.Investigation)),
        Effect.option,
      );
      if (Option.isNone(input))
        return jsonResponse({ error: "Invalid investigation request." }, 400);
      return yield* triage.investigate(input.value).pipe(
        Effect.match({
          onFailure: (error) => jsonResponse({ error: error.message }, 502),
          onSuccess: (result) => jsonResponse(result),
        }),
      );
    }
    if (path === "/restart") {
      if (request.method !== "POST") return jsonResponse({ error: "Method Not Allowed" }, 405);
      yield* authenticateRequest(AuthOrchestrationOperateScope);
      const backendUrl = yield* runtime.restart;
      return jsonResponse({ ok: true, backendUrl });
    }

    const canRead = ALLOWED_GET_PATHS.has(path);
    const canOperate = ALLOWED_POST_PATHS.has(path);
    if (!canRead && !canOperate) return jsonResponse({ error: "Not Found" }, 404);

    const { method } = request;
    if (!((method === "GET" && canRead) || (method === "POST" && canOperate))) {
      return jsonResponse({ error: "Method Not Allowed" }, 405);
    }

    const session = yield* authenticateRequest(
      method === "GET" ? AuthOrchestrationReadScope : AuthOrchestrationOperateScope,
    );
    const origin = yield* runtime.ensureBackend;
    const upstream = HttpClientRequest.make(method)(`${origin}/api${path}${url.value.search}`);
    const accept = request.headers.accept;
    const upstreamRequest = upstream.pipe(
      accept ? HttpClientRequest.setHeader("accept", accept) : (self) => self,
      method === "POST"
        ? HttpClientRequest.bodyStream(request.stream, {
            contentType: request.headers["content-type"] ?? "application/json",
          })
        : (self) => self,
    );
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);
    const response = yield* client
      .execute(upstreamRequest)
      .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }));

    const ok = response.status >= 200 && response.status < 300;
    if (ok && method === "POST" && PROJECT_POST_PATHS.has(path)) {
      yield* triage.syncProjects().pipe(Effect.timeout("3 seconds"), Effect.ignore);
    }
    const sessions = yield* SessionStore.SessionStore;
    const invalidated = sessions.awaitInvalidation(session.sessionId).pipe(Effect.ignore);
    const contentType = response.headers["content-type"];
    const cacheImage = path === "/bugs/image" && ok;
    return HttpServerResponse.stream(response.stream.pipe(Stream.interruptWhen(invalidated)), {
      status: response.status,
      ...(contentType ? { contentType } : {}),
      headers: {
        ...(cacheImage
          ? { "cache-control": "private, max-age=300", vary: "Authorization, Cookie" }
          : { "cache-control": "no-store, no-transform" }),
        "x-accel-buffering": "no",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      },
    });
  },
  Effect.catchTags({
    JtaoBridgeUnavailableError: ({ message, reason }) =>
      Effect.succeed(jsonResponse({ error: message, reason }, 503)),
    HttpClientError: () =>
      Effect.succeed(jsonResponse({ error: "Could not connect to jtao-bridge." }, 502)),
  }),
);

export const layer = Layer.unwrap(
  Effect.map(
    Effect.all([JtaoBridgeRuntime.JtaoBridgeRuntime, BugTriage.JtaoBugTriageReactor]),
    ([runtime, triage]) => HttpRouter.add("*", `${ROUTE_PREFIX}/*`, handler(runtime, triage)),
  ),
).pipe(Layer.provide(JtaoBridgeRuntime.layer));
