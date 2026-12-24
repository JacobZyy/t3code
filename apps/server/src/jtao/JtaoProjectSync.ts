import { CommandId, ProjectId, type Project, type ProjectTrackedFolder } from "@t3tools/contracts";
import {
  buildBugStoryProjectPlan,
  normalizeRepoPath,
  type BugProjectConfig as Story,
} from "@t3tools/shared/jtaoBugProject";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { FetchHttpClient } from "effect/http";
import type * as ProjectService from "../project/ProjectService.ts";
import { WorkspaceRootNotExistsError } from "../workspace/WorkspacePaths.ts";
import {
  JTAO_BRIDGE_SYNC_COMMAND_PREFIX,
  type ProjectLifecycleEvent,
} from "./ProjectReactivation.ts";

type StoryPlan = NonNullable<ReturnType<typeof buildBugStoryProjectPlan>>;
interface ObservedStory {
  readonly id: string;
  readonly archived: boolean;
  readonly version: string;
  readonly updated: number;
  readonly awaitingEcho?: boolean;
  readonly awaitingOppositeEcho?: boolean;
  readonly syncedLocalUpdatedAt?: string | undefined;
}
const isBridgeStoryArchived = (p: Story) => p.archived === true || !p.enabled;
const storyObservation = (story: Story, version = "") => ({
  id: story.id,
  archived: isBridgeStoryArchived(story),
  version,
  updated: Date.parse(story.updatedAt ?? ""),
});

const encodeVersion = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const missingRoot = Schema.is(WorkspaceRootNotExistsError);

type Snapshot = { readonly projects: readonly Story[] };

function isStaleSnapshot(snapshot: Snapshot, observed: ReadonlyMap<string, ObservedStory>) {
  return snapshot.projects.some((story) => {
    const previous = observed.get(normalizeRepoPath(story.storyWorkspaceRoot ?? ""));
    if (!previous) return false;
    return (
      (previous.awaitingEcho && previous.archived !== isBridgeStoryArchived(story)) ||
      previous.updated > Date.parse(story.updatedAt ?? "")
    );
  });
}

type ProjectAccess = Pick<
  ProjectService.ProjectService["Service"],
  "update" | "getById" | "getByWorkspaceRoot" | "getShell" | "create"
>;
type LatestDeletedAt = (workspaceRoot: string) => Effect.Effect<string | null>;

const makeStoryProjects = Effect.fn("JtaoProjectSync.makeStoryProjects")(function* (
  projects: ProjectAccess,
) {
  const uuid = (yield* SecureRandom.SecureRandom).uuidV4();
  const fileSystem = yield* FileSystem.FileSystem;
  const syncId = uuid.pipe(
    Effect.map((id) => CommandId.make(JTAO_BRIDGE_SYNC_COMMAND_PREFIX + id)),
  );
  const lookup = (root: string) =>
    projects.getByWorkspaceRoot(normalizeRepoPath(root)).pipe(
      Effect.catchIf(
        (error) => missingRoot(error.cause),
        () => Effect.succeedNone,
      ),
    );
  const withExistingFolders = (
    workspaceRoot: string,
    tracked: readonly ProjectTrackedFolder[],
    folders: readonly ProjectTrackedFolder[],
    write: (
      folders: readonly ProjectTrackedFolder[],
    ) => Effect.Effect<Project, ProjectService.ProjectServiceError>,
  ) =>
    write(folders).pipe(
      Effect.catchTags({
        ProjectInvalidError: Effect.fn("JtaoProjectSync.retryFolders")(function* (
          error: ProjectService.ProjectInvalidError,
        ) {
          const seen = new Set<string>();
          for (const path of [workspaceRoot, ...tracked.map((folder) => folder.path)]) {
            seen.add(yield* fileSystem.realPath(path).pipe(Effect.orElseSucceed(() => path)));
          }
          const existing: ProjectTrackedFolder[] = [];
          for (const folder of folders) {
            const real = yield* fileSystem
              .realPath(folder.path)
              .pipe(Effect.orElseSucceed(() => null));
            if (!real || seen.has(real)) continue;
            const info = yield* fileSystem.stat(real).pipe(Effect.orElseSucceed(() => null));
            if (info?.type !== "Directory") continue;
            seen.add(real);
            existing.push(folder);
          }
          if (existing.length === folders.length) return yield* error;
          return yield* write(existing);
        }),
      }),
    );

  const ensureStoryProject = Effect.fn("JtaoProjectSync.ensureStoryProject")(function* (
    plan: StoryPlan,
    project: Project | undefined,
  ) {
    const commandId = yield* syncId;
    if (!project) {
      const projectId = ProjectId.make(yield* uuid);
      return yield* withExistingFolders(
        plan.workspaceRoot,
        [],
        plan.trackedFolders,
        (trackedFolders) =>
          projects.create({
            ...plan,
            trackedFolders,
            projectId,
            commandId,
            createWorkspaceRootIfMissing: true,
          }),
      );
    }
    const tracked = new Set(
      project.trackedFolders?.map((folder) => normalizeRepoPath(folder.path)),
    );
    const missing = plan.trackedFolders.filter(
      (folder) => !tracked.has(normalizeRepoPath(folder.path)),
    );
    const shell = Option.getOrUndefined(yield* projects.getShell(project.id));
    const rename = shell && !shell.hasCustomTitle && shell.title !== plan.title;
    return yield* withExistingFolders(
      plan.workspaceRoot,
      project.trackedFolders ?? [],
      missing,
      (trackFolders) =>
        project.archivedAt == null && !rename && !trackFolders.length
          ? Effect.succeed(project)
          : projects.update({
              projectId: project.id,
              commandId,
              ...(project.archivedAt != null ? { archived: false } : {}),
              ...(rename ? { title: plan.title } : {}),
              ...(trackFolders.length ? { trackFolders } : {}),
            }),
    );
  });
  return { lookup, ensureStoryProject, syncId };
});

function preferLocal(
  project: Project,
  story: Story,
  previous: ObservedStory | undefined,
  retry: boolean,
) {
  const archived = isBridgeStoryArchived(story);
  const localArchived = project.archivedAt != null;
  if (localArchived === archived) return false;
  const updated = Date.parse(story.updatedAt ?? "");
  const localUpdated = Date.parse(project.updatedAt);
  // An earlier POST can land after Undo, even if either response was lost.
  if (
    previous?.id === story.id &&
    previous.awaitingEcho &&
    (previous.archived === archived || (retry && previous.awaitingOppositeEcho))
  )
    return true;
  if (retry) return !(updated > localUpdated);
  if (previous?.syncedLocalUpdatedAt === project.updatedAt) return false;
  return Number.isFinite(updated) ? localUpdated > updated : localArchived;
}

const makeArchiveSync = Effect.fn("JtaoProjectSync.makeArchiveSync")(function* <E, F>(
  projects: ProjectAccess,
  overview: () => Effect.Effect<Snapshot, E>,
  post: (path: string, body: object) => Effect.Effect<void, F>,
) {
  const retryArchive = new Set<string>();
  const projectSyncGate = yield* Semaphore.make(1);
  const pendingT3ArchiveSync = new Map<ProjectId, boolean>();
  const observedProjects = new Map<string, ObservedStory>();
  const pushArchive = Effect.fn("JtaoProjectSync.pushArchive")(function* (
    story: Story,
    archived: boolean,
  ) {
    const root = normalizeRepoPath(story.storyWorkspaceRoot ?? "");
    if (isBridgeStoryArchived(story) === archived) {
      retryArchive.delete(root);
      return;
    }
    retryArchive.add(root);
    const previous = observedProjects.get(root);
    observedProjects.set(root, {
      ...(previous ?? storyObservation(story)),
      archived,
      awaitingEcho: true,
      awaitingOppositeEcho:
        previous?.id === story.id &&
        !!previous.awaitingEcho &&
        (previous.archived !== archived || !!previous.awaitingOppositeEcho),
    });
    yield* post("/api/bugs/projects/archive", { projectId: story.id, archived }).pipe(
      Effect.timeout("5 seconds"),
    );
    retryArchive.delete(root);
  });
  const syncProjectLifecycle = Effect.fn("JtaoProjectSync.syncProjectLifecycle")(function* (
    event: ProjectLifecycleEvent,
  ) {
    const project = Option.getOrUndefined(
      yield* projects.getById(event.projectId, { includeDeleted: true }),
    );
    if (!project) return;
    const desiredArchived =
      event.type === "deleted" || project.deletedAt !== null || project.archivedAt != null;
    const root = normalizeRepoPath(project.workspaceRoot);
    pendingT3ArchiveSync.set(project.id, desiredArchived);
    yield* Effect.gen(function* () {
      const story = (yield* overview()).projects.find(
        (p) => normalizeRepoPath(p.storyWorkspaceRoot ?? "") === root,
      );
      if (story) yield* pushArchive(story, desiredArchived);
    }).pipe(
      Effect.timeout("5 seconds"),
      Effect.ensuring(Effect.sync(() => pendingT3ArchiveSync.delete(project.id))),
    );
  }, projectSyncGate.withPermit);

  return {
    projectSyncGate,
    observedProjects,
    pendingT3ArchiveSync,
    retryArchive,
    pushArchive,
    syncProjectLifecycle,
  };
});

export const makeProjectSync = Effect.fn("JtaoProjectSync.make")(function* <E, F>(
  projects: ProjectAccess,
  latestDeletedAt: LatestDeletedAt,
  overview: () => Effect.Effect<Snapshot, E>,
  post: (path: string, body: object) => Effect.Effect<void, F>,
) {
  const { lookup, ensureStoryProject, syncId } = yield* makeStoryProjects(projects);
  const deletedAfterBinding = Effect.fn("JtaoProjectSync.deletedAfterBinding")(function* (
    plan: StoryPlan,
    story: Story,
  ) {
    const deleted = yield* latestDeletedAt(plan.workspaceRoot);
    return deleted !== null && !(Date.parse(story.updatedAt ?? "") >= Date.parse(deleted));
  });
  let initialized = false;
  const {
    projectSyncGate,
    observedProjects,
    pendingT3ArchiveSync,
    retryArchive,
    pushArchive,
    syncProjectLifecycle,
  } = yield* makeArchiveSync(projects, overview, post);
  const reconcileStory = Effect.fn("JtaoProjectSync.reconcileStory")(function* (
    story: Story,
    plan: StoryPlan,
    initial: boolean,
    pendingWrites: ReadonlyMap<ProjectId, boolean>,
  ) {
    const root = normalizeRepoPath(plan.workspaceRoot);
    const previous = observedProjects.get(root);
    const archived = isBridgeStoryArchived(story);
    const retry = retryArchive.has(root);
    const version = encodeVersion([story.id, story.updatedAt, plan]);
    if (
      !initial &&
      previous?.archived === archived &&
      previous.version === version &&
      !previous.awaitingEcho &&
      !retry
    )
      return;
    const project = Option.getOrUndefined(yield* lookup(plan.workspaceRoot));
    if (project && pendingWrites.get(project.id) === !archived && !retry) return;
    const observed = storyObservation(story, version);
    if (project && preferLocal(project, story, previous, retry)) {
      observed.archived = project.archivedAt != null;
    } else if (!archived && !project && (yield* deletedAfterBinding(plan, story))) {
      observed.archived = true;
    }
    const awaitingEcho = observed.archived !== archived;
    if (awaitingEcho) yield* pushArchive(story, observed.archived);
    else retryArchive.delete(root);

    let syncedLocalUpdatedAt = previous?.syncedLocalUpdatedAt;
    if (!observed.archived) {
      const ensured = yield* ensureStoryProject(plan, project);
      if (ensured !== project) syncedLocalUpdatedAt = ensured.updatedAt;
    } else if (project && project.archivedAt == null) {
      const updated = yield* projects.update({
        projectId: project.id,
        commandId: yield* syncId,
        archived: true,
      });
      syncedLocalUpdatedAt = updated.updatedAt;
    }
    observedProjects.set(root, { ...observed, awaitingEcho, syncedLocalUpdatedAt });
  });
  const reconcileProjects = Effect.fn("JtaoProjectSync.reconcileProjects")(function* (
    snapshot: Snapshot,
    initial: boolean,
    pendingWrites: ReadonlyMap<ProjectId, boolean>,
  ) {
    initialized = true;
    const seen = new Set<string>();
    const unavailableIds = new Set<string>();
    for (const story of snapshot.projects) {
      const plan = buildBugStoryProjectPlan(story);
      if (!plan) {
        unavailableIds.add(story.id);
        continue;
      }
      const root = normalizeRepoPath(plan.workspaceRoot);
      seen.add(root);
      yield* reconcileStory(story, plan, initial, pendingWrites).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not sync Bridge story", story.id, cause),
        ),
      );
    }
    for (const [root, previous] of observedProjects) {
      if (seen.has(root) || unavailableIds.has(previous.id)) continue;
      retryArchive.delete(root);
      yield* Effect.gen(function* () {
        if (!previous.archived) {
          const project = Option.getOrUndefined(yield* lookup(root));
          if (project && project.archivedAt == null)
            yield* projects.update({
              projectId: project.id,
              commandId: yield* syncId,
              archived: true,
            });
        }
        observedProjects.delete(root);
      }).pipe(
        Effect.catch((cause) => Effect.logWarning("Could not archive removed Bridge story", cause)),
      );
    }
  });
  const syncProjects = Effect.fn("JtaoProjectSync.syncProjects")(
    function* () {
      yield* reconcileProjects(yield* overview(), !initialized, pendingT3ArchiveSync);
    },
    projectSyncGate.withPermit,
    (effect) =>
      effect.pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.catch((cause) => Effect.logWarning("Could not sync Bridge projects", cause)),
      ),
  );

  const inspectProjects = Effect.fn("JtaoProjectSync.inspect")(function* (
    snapshot: Snapshot,
    initial: boolean,
  ) {
    // Capture in-flight writes before waiting for the gate that clears them.
    const pendingWrites = new Map(pendingT3ArchiveSync);
    yield* projectSyncGate.withPermit(
      Effect.gen(function* () {
        const stale = isStaleSnapshot(snapshot, observedProjects);
        const current = stale ? yield* overview().pipe(Effect.timeout("5 seconds")) : snapshot;
        yield* reconcileProjects(current, initial, pendingWrites);
      }),
    );
  });
  const forInvestigation = Effect.fn("JtaoProjectSync.forInvestigation")(function* (
    plan: StoryPlan,
    story: Story,
  ) {
    const current = Option.getOrUndefined(yield* lookup(plan.workspaceRoot));
    if (isBridgeStoryArchived(story) || current?.archivedAt != null) return;
    if (!current && (yield* deletedAfterBinding(plan, story))) return;
    const ensured = yield* ensureStoryProject(plan, current);
    if (ensured !== current) {
      const root = normalizeRepoPath(plan.workspaceRoot);
      observedProjects.set(root, {
        ...(observedProjects.get(root) ?? storyObservation(story)),
        syncedLocalUpdatedAt: ensured.updatedAt,
      });
    }
    return ensured;
  }, projectSyncGate.withPermit);
  return { syncProjects, syncProjectLifecycle, inspectProjects, forInvestigation };
});
