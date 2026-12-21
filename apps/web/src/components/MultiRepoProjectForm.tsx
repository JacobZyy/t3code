import {
  appendTrackedFolders,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId, ProjectTrackedFolder } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useId, useState } from "react";
import { ProjectFolderPicker } from "./ProjectFolderPicker";
import { resolveTrackedFolderInput } from "./settings/trackedFolders.logic";
import { Button } from "./ui/button";
import { DialogFooter, DialogHeader, DialogPanel, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

export function MultiRepoProjectForm(props: {
  environmentId: EnvironmentId;
  platform: string;
  onCancel: () => void;
  onCreate: (
    root: string,
    title: string,
    folders: readonly ProjectTrackedFolder[],
  ) => Promise<void>;
}) {
  const gt = useGT();
  const id = useId();
  const [title, setTitle] = useState("");
  const [root, setRoot] = useState("");
  const [query, setQuery] = useState("");
  const [tracked, setTracked] = useState<readonly ProjectTrackedFolder[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const resolve = (query: string) =>
    resolveTrackedFolderInput({
      query,
      listedDirectoryPath: null,
      exactEntryPath: null,
      platform: props.platform,
    });
  const primary = resolve(root);
  const folder = resolve(query);
  const folders = tracked.filter((item) => item.path !== primary?.path);
  const next = appendTrackedFolders(
    folders,
    folder && folder.path !== primary?.path ? [folder] : [],
  );
  const canAdd = next && next.length > folders.length;
  const canCreate = primary && next?.length && (!query.trim() || folder);
  const limitError = gt`Too many folders`;
  return (
    <form
      className="flex max-h-[min(75vh,26rem)] min-h-0 flex-col"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!canCreate || !primary || !next || busy) return;
        setBusy(true);
        await props.onCreate(primary.path, title.trim(), next).finally(() => setBusy(false));
      }}
    >
      <DialogHeader>
        <DialogTitle>{gt`Multi-repo project`}</DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="grid gap-2">
          <Label htmlFor={id + "-name"}>{gt`Project name`}</Label>
          <Input
            autoFocus
            id={id + "-name"}
            value={title}
            placeholder={primary ? inferProjectTitleFromPath(primary.path) : gt`Optional`}
            onChange={(event) => setTitle(event.currentTarget.value)}
          />
          <Label htmlFor={id + "-root"}>{gt`Primary folder`}</Label>
          <div className="flex gap-2">
            <Input
              id={id + "-root"}
              font="mono"
              placeholder="/path/to/project"
              value={root}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setRoot(value);
              }}
            />
            <ProjectFolderPicker
              environmentId={props.environmentId}
              platform={props.platform}
              initialPath={root}
              disabled={busy}
              onPick={(picked) => {
                const path = root.trim() ? primary?.path : picked[0]?.path;
                const combined = appendTrackedFolders(
                  folders,
                  picked.filter((item) => item.path !== path),
                );
                if (!combined) {
                  setError(limitError);
                  return;
                }
                if (!root.trim() && path) setRoot(path);
                setTracked(combined);
                setError("");
              }}
            />
          </div>
          <Label htmlFor={id + "-folder"}>{gt`Additional folders`}</Label>
          {folders.map((item) => (
            <div key={item.path} className="flex items-center justify-between gap-2">
              <span className="break-all font-mono text-sm">{item.path}</span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  setTracked(folders.filter((other) => other.path !== item.path));
                  setError("");
                }}
              >{gt`Remove`}</Button>
            </div>
          ))}
          <div className="flex gap-2">
            <Input
              id={id + "-folder"}
              font="mono"
              placeholder="/path/to/repository"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            <Button
              variant="outline"
              type="button"
              disabled={!canAdd}
              onClick={() => {
                if (next) {
                  setTracked(next);
                  setQuery("");
                  setError("");
                }
              }}
            >{gt`Add folder`}</Button>
          </div>
          {(!next || error) && <p role="alert">{error || limitError}</p>}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={props.onCancel}>{gt`Cancel`}</Button>
        <Button type="submit" disabled={!canCreate || busy}>{gt`Create project`}</Button>
      </DialogFooter>
    </form>
  );
}
