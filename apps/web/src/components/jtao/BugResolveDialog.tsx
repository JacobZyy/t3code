import { T, useGT } from "gt-react";
import { ArrowRightIcon, ChevronDownIcon, RefreshCwIcon } from "lucide-react";
import { useId, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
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
import { BugFieldCascader } from "./BugFieldCascader";
import { resolveBug } from "./bugApi";
import { useBugResolveFields } from "./bugStore";
import type { BugCard, BugFieldOption, BugResolveFieldSpec } from "./bugTypes";

function leafOptions(options: readonly BugFieldOption[], prefix = ""): BugFieldOption[] {
  return options.flatMap((option) => {
    const label = prefix ? `${prefix} / ${option.label}` : option.label;
    return option.children?.length
      ? leafOptions(option.children, label)
      : [{ id: option.id, label }];
  });
}

function resolutionField(field: BugResolveFieldSpec) {
  const { fieldType } = field;
  const options = field.options ?? [];
  const selectable = fieldType === "select" || fieldType === "radio" || fieldType === "tree-select";
  const cascading =
    fieldType === "tree-select" || options.some((option) => option.children?.length);
  return {
    ...field,
    required: field.required !== false,
    text: fieldType === "multi-text" || fieldType === "text",
    cascading,
    options,
    leaves: selectable ? (cascading ? leafOptions(options) : options) : undefined,
  };
}

function RequiredMark() {
  return (
    <span aria-hidden className="text-muted-foreground">
      *
    </span>
  );
}

function ResolutionField({
  field,
  value,
  disabled,
  submitted,
  onChange,
}: {
  readonly field: ReturnType<typeof resolutionField>;
  readonly value: string;
  readonly disabled: boolean;
  readonly submitted: boolean;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const id = useId();
  const [touched, setTouched] = useState(false);
  const { leaves, required } = field;
  const missing = (submitted || touched) && required && !value.trim();
  const TextControl = field.fieldType === "multi-text" ? Textarea : Input;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <Label htmlFor={id}>
        <span className="wrap-anywhere">{field.fieldName || field.fieldKey}</span>
        {required && <RequiredMark />}
      </Label>
      {leaves && field.cascading ? (
        <BugFieldCascader
          id={id}
          options={field.options}
          leaves={leaves}
          value={value}
          disabled={disabled}
          invalid={missing}
          onBlur={() => setTouched(true)}
          onChange={onChange}
        />
      ) : leaves ? (
        <Select<string>
          items={leaves.map((option) => ({ value: option.id, label: option.label }))}
          value={value || null}
          disabled={disabled}
          onOpenChange={(open) => {
            if (!open) setTouched(true);
          }}
          onValueChange={(next) => onChange(next ?? "")}
        >
          <SelectTrigger
            id={id}
            aria-required={required}
            aria-invalid={missing || undefined}
            aria-describedby={missing ? `${id}-hint` : undefined}
            onBlur={(event) => {
              if (event.currentTarget.getAttribute("aria-expanded") !== "true") setTouched(true);
            }}
          >
            <SelectValue placeholder={gt`Select an option`} />
          </SelectTrigger>
          <SelectPopup>
            {leaves.map((option) => (
              <SelectItem key={option.id} value={option.id}>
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
          aria-invalid={missing || undefined}
          aria-describedby={missing ? `${id}-hint` : undefined}
          onBlur={() => setTouched(true)}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {missing && (
        <p id={`${id}-hint`} className="text-xs text-destructive-foreground">
          {leaves ? <T>Select an option to continue.</T> : <T>This field is required.</T>}
        </p>
      )}
    </div>
  );
}

export function BugResolveDialog({
  card,
  cachedFields,
  sourceColumnLabel,
  canResolve,
  onClose,
  onResolved,
}: {
  readonly card: BugCard;
  readonly cachedFields: readonly BugResolveFieldSpec[] | undefined;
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
  const {
    loading,
    fields,
    targetStateName,
    error: fieldsError,
    refresh,
  } = useBugResolveFields(card.id, card.meegleProjectKey, cachedFields);
  const [edits, setEdits] = useState(() => new Map<string, string>());
  const [reasonTouched, setReasonTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [transitionId, setTransitionId] = useState("");
  const [replyInChat, setReplyInChat] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canReply = card.sourceType === "lark_im" && card.sourceMessageId !== "";
  const hasFeishuIssue = Boolean(card.meegleWorkItemId);
  const specs = fields.map(resolutionField).filter((field) => !field.text || field.required);
  const primaryTextField = specs.find((field) => field.text);
  const inputs = specs.map((field) => {
    if (field === primaryTextField) return { field, value: reason };
    const current = typeof field.currentValue === "string" ? field.currentValue : "";
    const value = edits.get(field.fieldKey) ?? current;
    const valid = !field.leaves || field.leaves.some((option) => option.id === value);
    return { field, value: valid ? value : "" };
  });
  const extraInputs = inputs.filter(({ field }) => field !== primaryTextField);
  const missingReason = (reasonTouched || submitted) && !reason.trim();
  const canSubmit = canResolve && !saving && !loading;
  const refreshButton = (
    <Button
      variant="ghost-muted"
      size="icon-xs"
      aria-label={gt`Refresh Feishu fields`}
      title={gt`Refresh Feishu fields`}
      disabled={saving || loading}
      onClick={refresh}
    >
      <RefreshCwIcon aria-hidden />
    </Button>
  );

  async function confirmResolution() {
    if (!canSubmit) return;
    setSubmitted(true);
    if (!reason.trim() || inputs.some(({ field, value }) => field.required && !value.trim())) {
      return;
    }
    setSaving(true);
    setError(null);
    const requestedTransition = transitionId.trim();
    const resolvedFields = inputs
      .filter(({ value }) => value.trim())
      .map(({ field, value }) => ({ fieldKey: field.fieldKey, fieldValue: value.trim() }));
    try {
      const resolved = await resolveBug({
        bugId: card.id,
        resolutionReason: reason.trim(),
        ...(resolvedFields.length ? { fields: resolvedFields } : {}),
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
      <DialogPopup className="max-w-2xl" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{retry ? <T>Retry Feishu sync</T> : <T>Resolve Feishu bug</T>}</DialogTitle>
          <DialogDescription>
            <span className="wrap-anywhere">{card.title}</span>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel scrollFade={false}>
          <form
            className="min-w-0 space-y-4 wrap-anywhere"
            id={formId}
            noValidate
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
                  <Badge variant="success">{targetStateName || <T>Resolved</T>}</Badge>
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
            <div className="grid grid-cols-1 gap-1.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Label htmlFor={`${formId}-reason`}>
                  <T>Resolution reason</T>
                  <RequiredMark />
                </Label>
                {primaryTextField && (
                  <span id={`${formId}-also-fills`} className="text-xs text-muted-foreground">
                    {gt`Also fills ${{ field: primaryTextField.fieldName || primaryTextField.fieldKey }}`}
                  </span>
                )}
                {!extraInputs.length && (hasFeishuIssue || card.meegleProjectKey) && refreshButton}
              </div>
              <Textarea
                id={`${formId}-reason`}
                value={reason}
                aria-invalid={missingReason || undefined}
                aria-describedby={
                  missingReason
                    ? `${formId}-reason-hint`
                    : primaryTextField
                      ? `${formId}-also-fills`
                      : undefined
                }
                onBlur={() => setReasonTouched(true)}
                onChange={(event) => setReason(event.target.value)}
                disabled={saving}
                rows={3}
                required
              />
              {missingReason && (
                <p id={`${formId}-reason-hint`} className="text-xs text-destructive-foreground">
                  <T>This field is required.</T>
                </p>
              )}
            </div>
            {loading && (
              <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner aria-hidden />
                <T>Loading Feishu fields…</T>
              </div>
            )}
            {fieldsError !== undefined && (
              <Alert variant="warning" size="compact">
                <AlertTitle>
                  <T>Could not load Feishu fields. You can still submit.</T>
                </AlertTitle>
                {fieldsError && <AlertDescription>{fieldsError}</AlertDescription>}
              </Alert>
            )}
            {extraInputs.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center gap-1">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    <T>Feishu fields</T>
                  </h3>
                  {refreshButton}
                </div>
                {extraInputs.map(({ field, value }) => (
                  <ResolutionField
                    key={field.fieldKey}
                    field={field}
                    value={value}
                    submitted={submitted}
                    disabled={saving}
                    onChange={(next) =>
                      setEdits((current) => new Map(current).set(field.fieldKey, next))
                    }
                  />
                ))}
              </div>
            )}
            {hasFeishuIssue && (
              <Collapsible>
                <CollapsibleTrigger render={<Button variant="ghost-muted" size="sm-multiline" />}>
                  <ChevronDownIcon aria-hidden className="in-aria-expanded:rotate-180" />
                  <T>Advanced options</T>
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <div className="grid grid-cols-1 gap-1.5 pt-2">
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
                        Leave blank to automatically use the “Resolved” transition in Feishu
                        Project.
                      </T>
                    </p>
                  </div>
                </CollapsiblePanel>
              </Collapsible>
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
