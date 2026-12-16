import type { ChatBubbleSkin } from "@t3tools/contracts/settings";
import type { ComponentProps } from "react";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { resolveChatBubbleSkin, type ChatBubbleRole } from "./chatBubbleSkins";
import { ChatBubbleSticker, ChatBubbleTail } from "./chatBubbleStickers";

const corners = ["topLeft", "topRight", "bottomLeft", "bottomRight"] as const;

type FrameProps = ComponentProps<"div"> & {
  speaker: ChatBubbleRole | null;
  grouped?: boolean;
  preview?: ChatBubbleSkin;
};

export function ChatBubbleSkinFrame({
  speaker,
  grouped,
  preview,
  className,
  children,
  style,
  ...props
}: FrameProps) {
  const settings = useClientSettings((settings) => settings.chatBubbleSkin);
  if (!speaker) {
    return (
      <div {...props} className={className} style={style}>
        {children}
      </div>
    );
  }

  const skin = resolveChatBubbleSkin(preview ?? settings, speaker, grouped);
  const tail = skin.tail;
  const hasStickers = corners.some((corner) => skin.corners[corner]);
  const content = skin.contentPill ? <div style={skin.contentPill}>{children}</div> : children;
  const frame = (
    <div
      {...props}
      className={cn(
        "relative w-fit min-w-0 max-w-full",
        className,
        speaker === "assistant" && (hasStickers || tail) && "max-w-full",
      )}
      style={{ ...skin.outerFrame, ...style }}
      data-chat-bubble-skin={skin.preset}
      data-bubble-ink={skin.contentPill?.color || skin.outerFrame.color ? "" : undefined}
    >
      {skin.innerCard ? (
        <div className={skin.contentPill ? undefined : "p-3"} style={skin.innerCard}>
          {content}
        </div>
      ) : (
        content
      )}
      {tail && <ChatBubbleTail {...tail} />}
      {corners.map((corner) => {
        const id = skin.corners[corner];
        return id ? <ChatBubbleSticker key={corner} id={id} corner={corner} /> : null;
      })}
    </div>
  );

  if (!hasStickers && !tail) return frame;
  return (
    <div
      className={cn(
        "min-w-0 max-w-full",
        speaker === "user" ? "flex w-full justify-end" : "w-fit max-w-[88%]",
        hasStickers ? "px-4 py-5" : tail && (tail.side === "left" ? "pl-3" : "pr-3"),
      )}
    >
      {frame}
    </div>
  );
}
