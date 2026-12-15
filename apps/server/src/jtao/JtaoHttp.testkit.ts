import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpRouter } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import type * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import type * as JtaoHttp from "./JtaoHttp.ts";

export const layer = Layer.mergeAll(EnvironmentAuth.layer, ProjectStore.layer).pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(Sqlite.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-jtao-http-" })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

export const serve = Effect.fn("JtaoHttpTest.serve")(function* (
  routes: typeof JtaoHttp.layer,
  fetch: typeof globalThis.fetch,
) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const read = yield* auth.issueSession({ scopes: [AuthOrchestrationReadScope] });
  const operate = yield* auth.issueSession({ scopes: [AuthOrchestrationOperateScope] });
  const sessions = { read, operate };
  const context = yield* Effect.context<
    EnvironmentAuth.EnvironmentAuth | SessionStore.SessionStore | ProjectStore.ProjectStoreV2
  >();
  const { handler, dispose } = HttpRouter.toWebHandler(
    routes.pipe(
      Layer.provideMerge(Layer.succeedContext(context)),
      Layer.provideMerge(
        FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
      ),
    ),
    { disableLogger: true },
  );
  yield* Effect.addFinalizer(() => Effect.promise(dispose));

  const request = (
    url: string,
    { as, ...init }: RequestInit & { as?: keyof typeof sessions } = {},
  ) =>
    Effect.promise(() => {
      const headers = new Headers(init.headers);
      if (as) headers.set("authorization", `Bearer ${sessions[as].token}`);
      return handler(new Request(url, { ...init, headers }));
    });

  return { request, revokeRead: auth.revokeSession(read.sessionId) };
});
