import { useGT } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { copyTextSafe } from "../format";

export interface DetailCopy {
  readonly copiedKey: string | null;
  readonly onCopy: (key: string, label: string, value: string) => void;
}

export function useDetailCopy(): DetailCopy {
  const gt = useGT();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clear the copy feedback timer when the dialog closes
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onCopy = useStableCallback(async (key: string, label: string, value: string) => {
    if (!(await copyTextSafe(value))) {
      toastManager.add({ type: "error", title: gt`Could not copy ${{ label }}` });
      return;
    }
    toastManager.add({ type: "success", title: gt`Copied ${{ label }}` });
    setCopiedKey(key);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopiedKey(null), 1_800);
  });

  return { copiedKey, onCopy };
}

export function DetailCopyButton({
  copy,
  copyKey,
  label,
  value,
  showLabel = false,
}: {
  readonly copy: DetailCopy;
  readonly copyKey: string;
  readonly label: string;
  readonly value: string;
  readonly showLabel?: boolean;
}) {
  const gt = useGT();
  const copied = copy.copiedKey === copyKey;
  const description = copied ? gt`Copied ${{ label }}` : gt`Copy ${{ label }}`;
  const action = copied ? gt`Copied` : gt`Copy`;
  const button = (
    <Button
      size={showLabel ? "micro" : "icon-xs"}
      variant="ghost-muted"
      aria-label={description}
      onClick={() => copy.onCopy(copyKey, label, value)}
    >
      {copied ? (
        <CheckIcon className="size-3 text-success-foreground" />
      ) : (
        <CopyIcon className="size-3" />
      )}
      {showLabel && action}
    </Button>
  );
  if (showLabel) return button;
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipPopup>{description}</TooltipPopup>
    </Tooltip>
  );
}
