import { T, useGT } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { useId, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { fetchBugResolveFields, resolveBug } from "./bugApi";
import { useBugDialogData } from "./bugStore";
import type { BugCard, BugFieldOption, BugResolveFieldSpec } from "./bugTypes";

function leafOptions(
  options: readonly BugFieldOption[],
  prefix = "",
): { value: string; label: string }[] {
  return options.flatMap((option) => {
    const label = prefix ? `${prefix} / ${option.label}` : option.label;
    return option.children?.length
      ? leafOptions(option.children, label)
      : [{ value: option.id, label }];
  });
}

function resolutionField(field: BugResolveFieldSpec) {
  const { fieldType, currentValue } = field;
  const choices =
    fieldType === "select" || fieldType === "radio" || fieldType === "tree-select"
      ? leafOptions(field.options ?? [])
      : undefined;
  const current = typeof currentValue === "string" ? currentValue : "";
  const required = field.required !== false;
  const useReason = required && (fieldType === "multi-text" || fieldType === "text");
  const defaultValue = choices
    ? choices.find((option) => option.value === current)?.value
    : current;
  return { ...field, required, choices, useReason, defaultValue };
}

function ResolutionField({
  field,
  value,
  disabled,
  onChange,
}: {
  readonly field: ReturnType<typeof resolutionField>;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const id = useId();
  const { choices, required } = field;
  const missing = required && !value.trim();
  const TextControl = field.fieldType === "multi-text" ? Textarea : Input;
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{field.fieldName || field.fieldKey}</Label>
      {choices ? (
        <Select<string>
          items={choices}
          value={value || null}
          disabled={disabled}
          onValueChange={(next) => onChange(next ?? "")}
        >
          <SelectTrigger
            id={id}
            aria-required={required}
            aria-invalid={missing}
            aria-describedby={missing ? `${id}-hint` : undefined}
          >
            <SelectValue placeholder={gt`Select an option`} />
          </SelectTrigger>
          <SelectPopup>
            {choices.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : (
        <TextControl
          id={id}
          disabled={disabled}
          required={required}
          value={value}
          aria-describedby={missing ? `${id}-hint` : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {missing && (
        <p id={`${id}-hint`} className="text-xs text-destructive-foreground">
          {choices ? <T>Select an option to continue.</T> : <T>This field is required.</T>}
        </p>
      )}
    </div>
  );
}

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
  const retry = card.externalSyncStatus === "sync_failed";
  const [reason, setReason] = useState(
    (retry && card.resolutionReasonFinal) || card.resolutionReasonDraft,
  );
  const { loading, data, error: fieldsError } = useBugDialogData(card.id, fetchBugResolveFields);
  const [edits, setEdits] = useState(() => new Map<string, string>());
  const [transitionId, setTransitionId] = useState("");
  const [replyInChat, setReplyInChat] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canReply = card.sourceType === "lark_im" && card.sourceMessageId !== "";
  const hasFeishuIssue = Boolean(card.meegleWorkItemId);
  const specs = (data?.fields ?? []).map(resolutionField);
  const inputs = specs.map((field) => ({
    field,
    value: edits.get(field.fieldKey) ?? (field.defaultValue || (field.useReason ? reason : "")),
  }));
  const canSubmit =
    canResolve &&
    !saving &&
    !loading &&
    reason.trim() !== "" &&
    !inputs.some(({ field, value }) => field.required && !value.trim());

  async function confirmResolution() {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    const requestedTransition = transitionId.trim();
    const fields = inputs
      .filter(({ value }) => value.trim())
      .map(({ field, value }) => ({ fieldKey: field.fieldKey, fieldValue: value.trim() }));
    try {
      const resolved = await resolveBug({
        bugId: card.id,
        resolutionReason: reason.trim(),
        ...(fields.length ? { fields } : {}),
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
          <DialogTitle>{retry ? <T>Retry Feishu sync</T> : <T>Resolve Feishu bug</T>}</DialogTitle>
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
            {retry ? (
              <Alert variant="warning" size="compact">
                <AlertTitle>
                  <T>Feishu sync failed</T>
                </AlertTitle>
                {card.externalSyncError && (
                  <AlertDescription>{card.externalSyncError}</AlertDescription>
                )}
              </Alert>
            ) : (
              <div className="space-y-2 rounded-lg border border-border bg-muted/35 p-3">
                <h3 className="text-xs font-medium text-muted-foreground">
                  <T>Transition preview</T>
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="warning">{sourceColumnLabel}</Badge>
                  <ArrowRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
                  <Badge variant="success">{data?.targetStateName || <T>Resolved</T>}</Badge>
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
            )}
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
            {loading && (
              <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner aria-hidden />
                <T>Loading Feishu fields…</T>
              </div>
            )}
            {(fieldsError || data?.ok === false) && (
              <Alert variant="warning" size="compact">
                <AlertTitle>
                  <T>Could not load Feishu fields. You can still submit.</T>
                </AlertTitle>
                {fieldsError && <AlertDescription>{fieldsError}</AlertDescription>}
              </Alert>
            )}
            {inputs.map(({ field, value }) => (
              <ResolutionField
                key={field.fieldKey}
                field={field}
                value={value}
                disabled={saving}
                onChange={(next) =>
                  setEdits((current) => new Map(current).set(field.fieldKey, next))
                }
              />
            ))}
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
          <Button form={formId} type="submit" disabled={!canSubmit}>
            {saving && <Spinner />}
            {retry ? <T>Retry Feishu sync</T> : <T>Confirm resolution</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
