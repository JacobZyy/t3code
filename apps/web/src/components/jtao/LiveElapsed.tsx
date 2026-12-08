import { useSyncExternalStore } from "react";

import { computeLiveElapsedMs, formatDurationMs } from "./format";

let tickNowMs = Date.now();
let tickInterval: number | null = null;
const tickListeners = new Set<() => void>();

function subscribeSecondTick(listener: () => void): () => void {
  tickListeners.add(listener);
  if (tickInterval === null && typeof window !== "undefined") {
    tickNowMs = Date.now();
    tickInterval = window.setInterval(() => {
      tickNowMs = Date.now();
      for (const fn of tickListeners) fn();
    }, 1000);
  }
  return () => {
    tickListeners.delete(listener);
    if (tickListeners.size === 0 && tickInterval !== null && typeof window !== "undefined") {
      window.clearInterval(tickInterval);
      tickInterval = null;
    }
  };
}

function readSecondTick(): number {
  return tickNowMs;
}

function subscribeNoop(): () => void {
  return () => {};
}

export function LiveElapsed(props: {
  readonly startedAt?: string | undefined;
  readonly baseElapsedMs?: number | undefined;
  readonly active?: boolean | undefined;
  readonly prefix?: string | undefined;
  readonly className?: string | undefined;
  readonly emptyLabel?: string | undefined;
}) {
  const isTicking = Boolean(props.active && props.startedAt);
  const nowMs = useSyncExternalStore(
    isTicking ? subscribeSecondTick : subscribeNoop,
    readSecondTick,
    readSecondTick,
  );
  const elapsedMs = computeLiveElapsedMs(
    props.startedAt,
    props.baseElapsedMs ?? 0,
    isTicking,
    nowMs,
  );
  if (elapsedMs <= 0 && !isTicking) {
    return props.emptyLabel !== undefined ? (
      <span className={props.className}>{props.emptyLabel}</span>
    ) : null;
  }
  return (
    <span className={props.className}>
      {props.prefix ?? ""}
      {formatDurationMs(elapsedMs)}
    </span>
  );
}
