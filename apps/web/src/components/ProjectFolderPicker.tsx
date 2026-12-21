import {
  isUnrepresentablePickedProjectPath,
  isWindowsPlatform,
} from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId, ProjectTrackedFolder } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";
import { desktopLocalBackendId } from "../connection/desktopLocal";
import { ensureLocalApi } from "../localApi";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { resolveTrackedFolderInput } from "./settings/trackedFolders.logic";
import { Button } from "./ui/button";

export function ProjectFolderPicker(props: {
  environmentId: EnvironmentId;
  platform: string;
  initialPath: string;
  disabled: boolean;
  onPick: (folders: readonly ProjectTrackedFolder[]) => void;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primary = usePrimaryEnvironmentId();
  const environment = environments.find((entry) => entry.environmentId === props.environmentId);
  const backend = environment && desktopLocalBackendId(environment.entry.target);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  if (
    !window.desktopBridge?.pickFolders ||
    !environment ||
    (!backend && primary !== props.environmentId) ||
    (isWindowsPlatform(navigator.platform) && props.platform === "Linux")
  )
    return null;

  async function browse() {
    setPending(true);
    setError("");
    try {
      const paths = await ensureLocalApi().dialogs.pickFolders({
        ...(backend ? { targetEnvironmentId: backend } : {}),
        ...(props.initialPath ? { initialPath: props.initialPath } : {}),
      });
      const folders: ProjectTrackedFolder[] = [];
      for (const query of new Set(paths)) {
        const folder = resolveTrackedFolderInput({
          query,
          platform: props.platform,
          listedDirectoryPath: null,
          exactEntryPath: null,
        });
        if (!folder || isUnrepresentablePickedProjectPath(query, props.platform)) {
          setError(
            gt`This folder's name ends in whitespace, which project paths cannot keep. Rename the folder, then choose it again.`,
          );
          return;
        }
        folders.push(folder);
      }
      if (folders.length) props.onPick(folders);
    } catch {
      setError(gt`Failed to add folder`);
    }
  }
  return (
    <>
      <Button
        variant="outline"
        type="button"
        disabled={props.disabled || pending}
        onClick={() => void browse().finally(() => setPending(false))}
      >{gt`Browse…`}</Button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
