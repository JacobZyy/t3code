import { T, useGT } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { useId, useState } from "react";

import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { resolveBug } from "./bugApi";
import type { BugCard } from "./bugTypes";

export function BugResolveDialog({
  card,
  sourceColumnLabel,
  canResolve,
  onClose,
  onResolved,
}: {
  readonly card: BugCard;
  readonly sourceColumnLabel: string;
  readonly canResolve: boolean;
  readonly onClose: () => void;
  readonly onResolved: () => void;
}) {
  const gt = useGT();
  const formId = useId();
  const [reason, setReason] = useState(card.resolutionReasonDraft);
  const [transitionId, setTransitionId] = useState("");
  const [replyInChat, setReplyInChat] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canReply = card.sourceType === "lark_im" && card.sourceMessageId !== "";
  const hasFeishuIssue = Boolean(card.meegleWorkItemId);

  async function confirmResolution() {
    if (!canResolve || saving || !reason.trim()) return;
    setSaving(true);
    setError(null);
    const requestedTransition = transitionId.trim();
    try {
      const resolved = await resolveBug({
        bugId: card.id,
        resolutionReason: reason.trim(),
        ...(hasFeishuIssue && requestedTransition ? { transitionId: requestedTransition } : {}),
        replyInChat: canReply && replyInChat,
      });
      if (resolved.externalSyncStatus === "sync_failed") {
        toastManager.add({
          type: "error",
          title: gt`Bug resolved locally. Feishu sync failed.`,
          description: resolved.externalSyncError,
        });
      }
      onResolved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (saving) details.cancel();
        else if (!open) onClose();
      }}
    >
      <DialogPopup showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>
            <T>Resolve Feishu bug</T>
          </DialogTitle>
          <DialogDescription>{card.title}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="space-y-4"
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void confirmResolution();
            }}
          >
            <div className="space-y-2 rounded-lg border border-border bg-muted/35 p-3">
              <h3 className="text-xs font-medium text-muted-foreground">
                <T>Transition preview</T>
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="warning">{sourceColumnLabel}</Badge>
                <ArrowRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
                <Badge variant="success">
                  <T>Resolved</T>
                </Badge>
                {hasFeishuIssue && (
                  <span className="text-xs text-muted-foreground">#{card.meegleWorkItemId}</span>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {hasFeishuIssue ? (
                  <T>
                    Save the reason to the linked Feishu issue and apply its workflow transition.
                  </T>
                ) : (
                  <T>Save the resolution on this board.</T>
                )}
              </p>
            </div>
            {card.verifyGuide && (
              <div className="space-y-1">
                <h3 className="text-sm font-medium">
                  <T>Retest guide</T>
                </h3>
                <p className="text-sm whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                  {card.verifyGuide}
                </p>
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-reason`}>
                <T>Resolution reason</T>
              </Label>
              <Textarea
                id={`${formId}-reason`}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                disabled={saving}
                rows={3}
                required
              />
            </div>
            {hasFeishuIssue && (
              <div className="grid gap-1.5">
                <Label htmlFor={`${formId}-transition`}>
                  <T>Feishu transition ID (optional)</T>
                </Label>
                <Input
                  id={`${formId}-transition`}
                  aria-describedby={`${formId}-transition-help`}
                  value={transitionId}
                  onChange={(event) => setTransitionId(event.target.value)}
                  disabled={saving}
                  placeholder={gt`Detect automatically`}
                />
                <p id={`${formId}-transition-help`} className="text-xs text-muted-foreground">
                  <T>
                    Leave blank to automatically use the “Resolved” transition in Feishu Project.
                  </T>
                </p>
              </div>
            )}
            {canReply && (
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor={`${formId}-reply`}>
                  <T>Reply in the Feishu group</T>
                </Label>
                <Switch
                  id={`${formId}-reply`}
                  checked={replyInChat}
                  onCheckedChange={setReplyInChat}
                  disabled={saving}
                />
              </div>
            )}
            {!canResolve && !saving && (
              <Alert variant="warning">
                <AlertDescription>
                  <T>This bug can’t be resolved right now.</T>
                </AlertDescription>
              </Alert>
            )}
            {error && (
              <Alert variant="error">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            <T>Cancel</T>
          </Button>
          <Button form={formId} type="submit" disabled={!canResolve || saving || !reason.trim()}>
            {saving && <Spinner />}
            <T>Confirm resolution</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
