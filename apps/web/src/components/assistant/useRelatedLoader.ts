import { useEffect, useRef } from "react";
import { createRelatedConversationLoader } from "./relatedConversation";
export function useRelatedLoader(
  key: string | null,
  requestKey: string,
  load: (signal: AbortSignal) => Promise<void | false>,
) {
  const loader = useRef<ReturnType<typeof createRelatedConversationLoader> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Abort reads only when leaving the target.
  useEffect(() => {
    if (key === null) return;
    const current = createRelatedConversationLoader(load);
    loader.current = current;
    return () => current.dispose();
  }, [key, load]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Coalesce streaming updates while preserving in-flight reads.
  useEffect(() => {
    if (key !== null) loader.current?.refresh(requestKey);
  }, [key, requestKey]);
}
