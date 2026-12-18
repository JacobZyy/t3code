import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  buildSidebarProjectPickerEntries,
  buildSidebarProjectSnapshots,
} from "./sidebarProjectGrouping";

it("only resolves archived project groups when requested", () => {
  const environmentId = EnvironmentId.make("local");
  const id = ProjectId.make("done");
  const timestamp = "2026-01-01T00:00:00.000Z";
  const groups = buildSidebarProjectSnapshots({
    projects: [
      {
        id,
        environmentId,
        title: "done",
        workspaceRoot: "/done",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: timestamp,
        updatedAt: timestamp,
        archivedAt: timestamp,
      },
    ],
    settings: { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: {} },
    primaryEnvironmentId: environmentId,
    resolveEnvironmentLabel: () => null,
  });
  const input = { groups, preferredProjectRef: null };
  expect(buildSidebarProjectPickerEntries(input)).toEqual([]);
  expect(buildSidebarProjectPickerEntries({ ...input, includeArchived: true })).toMatchObject([
    { group: { archived: true }, targetProject: { id, environmentId } },
  ]);
});
