import { EnvironmentId } from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { ProjectionStoreV2 } from "../src/orchestration-v2/ProjectionStore.ts";
import { McpInvocationContext } from "../src/mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../src/mcp/OrchestratorMcpService.ts";
import { ThreadManagementService } from "../src/orchestration-v2/ThreadManagementService.ts";
import { ThreadLaunchService } from "../src/orchestration-v2/ThreadLaunchService.ts";
import { GitVcsDriver } from "../src/vcs/GitVcsDriver.ts";
import { ProviderRegistry } from "../src/provider/ProviderRegistry.ts";
import { ProviderAdapterRegistryV2 } from "../src/orchestration-v2/ProviderAdapterRegistry.ts";
import { ProjectService } from "../src/project/ProjectService.ts";
import { SecretRequests } from "../src/secrets/SecretRequests.ts";
import { ScheduledTaskService } from "../src/scheduledTasks/ScheduledTaskService.ts";
import { RemoteDelegation } from "../src/peer/RemoteDelegation.ts";
import * as ServerSettings from "../src/serverSettings.ts";

export function threadHistoryLayer(store: ProjectionStoreV2["Service"]) {
  const dependencies = Layer.mergeAll(
    NodeCrypto.layer,
    ServerSettings.layerTest(),
    Layer.succeed(McpInvocationContext, {
      environmentId: EnvironmentId.make("local"),
      requestNamespace: "recall",
      thread: undefined,
      client: undefined,
      capabilities: new Set(["orchestration"] as const),
      issuedAt: 1,
    }),
    Layer.mock(ThreadManagementService)({
      getThreadShell: (id) => store.getThreadShell(id).pipe(Effect.orDie),
      getRunCount: (id) => store.getRunCount(id).pipe(Effect.orDie),
      getProjectThreadRecords: ({ threadId }, fields, filter) =>
        store.getThreadRecords(threadId, fields, filter).pipe(Effect.orDie),
      getThreadRecords: (id, fields, filter) =>
        store.getThreadRecords(id, fields, filter).pipe(Effect.orDie),
      getTimelinePage: (id, options) => store.getTimelinePage(id, options).pipe(Effect.orDie),
    }),
    Layer.mock(ThreadLaunchService)({}),
    Layer.mock(GitVcsDriver)({}),
    Layer.mock(ProviderRegistry)({}),
    Layer.mock(ProviderAdapterRegistryV2)({}),
    Layer.mock(ProjectService)({}),
    Layer.mock(SecretRequests)({}),
    Layer.mock(ScheduledTaskService)({}),
    Layer.mock(RemoteDelegation)({}),
  );

  return OrchestratorMcpService.layer.pipe(Layer.provideMerge(dependencies));
}
