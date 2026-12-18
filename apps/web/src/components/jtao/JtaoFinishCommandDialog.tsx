import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { runFinishAction } from "./api";
import { refreshJtaoOverview } from "./jtaoStore";
import type { FinishAction, WorkspaceSummary } from "./types";

export function localCommands(workspace: WorkspaceSummary) {
  return (
    workspace.finishActions?.filter(
      (action) => action.kind === "command" && action.localExecutable,
    ) ?? []
  );
}

interface Selection {
  workspacePath: string;
  action: FinishAction;
}

export function useFinishCommand() {
  const [selection, setSelection] = useState<Selection>();
  return {
    open: (workspacePath: string, action: FinishAction) => setSelection({ workspacePath, action }),
    dialog: selection && (
      <JtaoFinishCommandDialog {...selection} onClose={() => setSelection(undefined)} />
    ),
  };
}

function JtaoFinishCommandDialog({
  workspacePath,
  action,
  onClose,
}: Selection & { onClose: () => void }) {
  const gt = useGT();
  const label = action.label || action.id;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof runFinishAction>>>();
  const [error, setError] = useState<string>();
  async function execute(mode: "preview" | "run") {
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    try {
      const response = await runFinishAction(workspacePath, action.id, mode);
      setResult(response);
    } catch (cause) {
      setError(String(cause));
    }
    setBusy(false);
    if (mode === "run") void refreshJtaoOverview();
  }
  const started = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Request one server preview per dialog, including under Strict Mode.
  useEffect(() => {
    if (action.hasPreview && !started.current) {
      started.current = true;
      void execute("preview");
    }
  }, [action.hasPreview, execute]);
  const previewStatus = result?.ok ? gt`Preview complete` : gt`Preview failed`;
  const runStatus = result?.ok ? gt`Command completed` : gt`Command failed`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-2 text-sm">
            <p className="wrap-anywhere font-mono text-xs text-muted-foreground">{workspacePath}</p>
            {busy && <p role="status">{gt`Running…`}</p>}
            {error && <p role="alert">{error}</p>}
            {result && (
              <>
                <p role={result.ok ? "status" : "alert"}>
                  {result.mode === "preview" ? previewStatus : runStatus}
                </p>
                <pre className="max-h-[45vh] overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
                  {result.output || gt`No output`}
                </pre>
              </>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{gt`Close`}</Button>
          {action.hasPreview && result?.mode !== "run" && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void execute("preview")}
            >{gt`Re-run preview`}</Button>
          )}
          {result?.mode !== "run" && (
            <Button
              disabled={busy || (!!action.hasPreview && !result?.ok)}
              onClick={() => void execute("run")}
            >
              {label}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
