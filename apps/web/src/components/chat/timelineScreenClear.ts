import { create } from "zustand";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

interface ScreenClear {
  readonly id: string;
  readonly afterRowId: string | null;
}

const useScreens = create<Record<string, ScreenClear | undefined>>(() => ({}));
export function useScreenClear(threadKey: string) {
  return useScreens((screens) => screens[threadKey]);
}

let sequence = 0;
export function clearScreen(threadKey: string, afterRowId: string | null = null) {
  useScreens.setState({ [threadKey]: { id: `screen-clear:${++sequence}`, afterRowId } });
}

export function resolveScreenClear(threadKey: string, request: ScreenClear, afterRowId: string) {
  if (useScreens.getState()[threadKey] === request) {
    useScreens.setState({ [threadKey]: { ...request, afterRowId } });
  }
}

export function retireScreenClear(threadKey: string, id: string) {
  if (useScreens.getState()[threadKey]?.id === id) {
    useScreens.setState({ [threadKey]: undefined });
    return true;
  }
  return false;
}

export function screenBoundary(rows: readonly MessagesTimelineRow[]) {
  return rows.findLast((row) => row.kind !== "working" && row.kind !== "screen-clear")?.id ?? null;
}

export function withScreenClear(rows: MessagesTimelineRow[], clear: ScreenClear | undefined) {
  if (!clear?.afterRowId) return rows;
  const index = rows.findIndex((row) => row.id === clear.afterRowId);
  if (index < 0) return rows;
  const result = rows.slice();
  result.splice(index + 1, 0, { kind: "screen-clear", id: clear.id, createdAt: null });
  return result;
}
