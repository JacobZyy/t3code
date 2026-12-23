import type { useGT } from "gt-react";

export function worktreeReason(gt: ReturnType<typeof useGT>, code: string) {
  switch (code) {
    case "primary-branch-changed":
      return {
        title: gt`Primary branch changed`,
        explanation: gt`The work was integrated into a different branch.`,
      };
    case "ignored-local-files":
      return {
        title: gt`Ignored local files`,
        explanation: gt`Git cannot restore these files after deletion.`,
      };
    case "active-lease":
    case "live-worker":
    case "active-worktree":
      return { title: gt`Worktree in use`, explanation: gt`Wait for the active worker to finish.` };
    case "unique-commits":
      return {
        title: gt`Unique commits`,
        explanation: gt`Some commits may be lost if you delete this worktree.`,
      };
    case "not-integrated":
      return {
        title: gt`Integration unverified`,
        explanation: gt`Check that the target branch contains these changes.`,
      };
    case "undelivered":
      return {
        title: gt`Work not delivered`,
        explanation: gt`This run has no recorded integration.`,
      };
    case "changes-detected":
      return {
        title: gt`Local changes`,
        explanation: gt`Save uncommitted changes before deleting.`,
      };
    case "hidden-index-changes":
      return { title: gt`Hidden changes`, explanation: gt`Git index flags may hide local edits.` };
    case "workflow-database":
      return {
        title: gt`Local workflow database`,
        explanation: gt`Deleting this worktree may erase workflow data.`,
      };
    case "no-workflow-database":
      return {
        title: gt`Workflow database missing`,
        explanation: gt`There is no workflow database to check in this workspace.`,
      };
    case "repository-mismatch":
    case "foreign-worktree":
    case "repository-check-failed":
      return {
        title: gt`Repository mismatch`,
        explanation: gt`The worktree could not be linked to this repository.`,
      };
    case "owner-mismatch":
    case "unowned-worktree":
      return {
        title: gt`Ownership unverified`,
        explanation: gt`The recorded run may not own this worktree.`,
      };
    case "integration-locked":
    case "lock-failed":
      return {
        title: gt`Integration lock unavailable`,
        explanation: gt`Try again when integration finishes.`,
      };
    case "worktree-locked":
      return { title: gt`Worktree locked`, explanation: gt`Check the Git lock before retrying.` };
    case "git-operation-in-progress":
      return {
        title: gt`Git operation in progress`,
        explanation: gt`Finish the Git operation before retrying.`,
      };
    case "local-workspace-files":
      return {
        title: gt`Extra workspace files`,
        explanation: gt`Review the other files in the worktree directory.`,
      };
    case "invalid-worktree":
    case "not-linked-worktree":
    case "registration-check-failed":
    case "registration-changed":
      return {
        title: gt`Worktree registration unverified`,
        explanation: gt`Check the path and Git worktree registration.`,
      };
    case "head-changed":
      return {
        title: gt`Worktree commit changed`,
        explanation: gt`Run safe prune again to review the latest commit.`,
      };
    case "state-changed":
    case "not-terminal":
    case "run-mismatch":
    case "node-mismatch":
    case "handle-mismatch":
    case "invalid-handle":
      return {
        title: gt`Run state unverified`,
        explanation: gt`Refresh the work item and check its run before retrying.`,
      };
    case "unknown-workspace":
    case "invalid-workspace":
      return {
        title: gt`Workspace unavailable`,
        explanation: gt`Check the registered workspace path.`,
      };
    case "confirmation-required":
    case "missing-fields":
      return {
        title: gt`Incomplete request`,
        explanation: gt`Run safe prune again and confirm the selection.`,
      };
    case "database-error":
    case "persistence-failed":
      return {
        title: gt`Workflow database error`,
        explanation: gt`Check the worktree and database before retrying.`,
      };
    case "lease-check-failed":
    case "activity-check-failed":
      return { title: gt`Activity unknown`, explanation: gt`The worktree may still be in use.` };
    case "head-check-failed":
    case "primary-check-failed":
    case "size-check-failed":
    case "detect-changes-error":
    case "stat-failed":
      return {
        title: gt`Worktree check failed`,
        explanation: gt`Check that the repository and files are accessible.`,
      };
    case "cancelled":
    case "remove-failed":
    case "parent-remove-failed":
    case "prune-failed":
    case "sweep-failed":
    case "strip-failed":
      return {
        title: gt`Cleanup failed`,
        explanation: gt`Check the remaining files before retrying.`,
      };
    default:
      return {
        title: gt`Worktree kept`,
        explanation: gt`Review this worktree before deleting it. Reason: ${{ code }}`,
      };
  }
}
