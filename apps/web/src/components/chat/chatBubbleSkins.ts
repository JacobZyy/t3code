import type {
  ChatBubbleRoleOverrides,
  ChatBubbleSkin,
  ChatBubbleSkinPreset,
} from "@t3tools/contracts";
import type { CSSProperties } from "react";
import type { ChatBubbleStickerId } from "./chatBubbleStickers";

export type ChatBubbleRole = "user" | "assistant";
export type ChatBubbleCorner = "topLeft" | "topRight" | "bottomLeft" | "bottomRight";

export interface ChatBubbleLayers {
  readonly outerFrame: CSSProperties;
  readonly innerCard?: CSSProperties;
  readonly contentPill?: CSSProperties;
  readonly corners: Partial<Record<ChatBubbleCorner, ChatBubbleStickerId>>;
  readonly tail?: { fill: string; stroke: string };
}

const pixelOutline = encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges">' +
    '<path fill="#443263" fill-rule="evenodd" d="M3 0H13V1H15V3H16V13H15V15H13V16H3V15H1V13H0V3H1V1H3ZM3 1V2H2V3H1V13H2V14H3V15H13V14H14V13H15V3H14V2H13V1Z"/>' +
    '<path fill="#bc98ff" d="M3 1H13V2H3ZM1 3H2V13H1ZM14 3H15V13H14ZM3 14H13V15H3Z"/></svg>',
);

const sky = "light-dark(#b7e6ff,#20466b)";
const skyEdge = "light-dark(#75b7e0,#619cc3)";

export const CHAT_BUBBLE_SKINS: Readonly<Record<ChatBubbleSkinPreset, ChatBubbleLayers>> = {
  default: { outerFrame: {}, corners: {} },
  "chalkboard-pup": {
    outerFrame: {
      backgroundColor: "#1F2020",
      borderRadius: 20,
      padding: 6,
      boxShadow: "0 4px 10px light-dark(#36241830,#0008)",
    },
    innerCard: {
      backgroundColor: "#fff",
      border: "1.5px solid #446E4C",
      borderRadius: 15,
      padding: 4,
    },
    contentPill: {
      backgroundColor: "#FFF7E3",
      borderRadius: 11,
      color: "#5A3918",
      padding: "4px 12px",
    },
    corners: { topLeft: "bouquet", topRight: "ribbon", bottomLeft: "apples", bottomRight: "puppy" },
  },
  "classic-qq": {
    outerFrame: {
      backgroundImage: `linear-gradient(light-dark(#fff,#365e87),${sky} 85%)`,
      border: `1px solid ${skyEdge}`,
      borderRadius: 16,
      boxShadow: "inset 0 2px 1px light-dark(#fff,#ffffff38), 0 2px 3px #163e5e1a",
      color: "light-dark(#103758,#eefaff)",
    },
    corners: {},
    tail: { fill: sky, stroke: skyEdge },
  },
  "paper-note": {
    outerFrame: {
      backgroundColor: "light-dark(#fff4cf,#423526)",
      color: "light-dark(#674527,#ffefcb)",
      border: "1.5px dashed light-dark(#b48d51,#d8b67a)",
      borderRadius: 7,
      boxShadow: "2px 3px 0 light-dark(#9c70212b,#0004)",
    },
    corners: { topLeft: "tape" },
  },
  "pixel-retro": {
    outerFrame: {
      backgroundColor: "light-dark(#eee6ff,#29203e)",
      backgroundClip: "padding-box",
      color: "light-dark(#35234e,#f4edff)",
      border: "8px solid transparent",
      borderImage: `url("data:image/svg+xml,${pixelOutline}") 4 / 8px stretch`,
      borderRadius: 0,
    },
    corners: { topRight: "pixelStar" },
  },
  "sakura-candy": {
    outerFrame: {
      backgroundImage:
        "linear-gradient(145deg,light-dark(#fff8fc,#56384d),light-dark(#ffd8e7,#402338))",
      color: "light-dark(#74274b,#ffecf5)",
      border: "1px solid light-dark(#f097b8,#d281a6)",
      borderRadius: 20,
      padding: 3,
    },
    innerCard: { border: "1px solid light-dark(#fff,#f0b3ce88)", borderRadius: 16 },
    corners: { topRight: "blossom" },
  },
  "cyber-neon": {
    outerFrame: {
      backgroundColor: "light-dark(#e6f9ff,#10162b)",
      color: "light-dark(#12284b,#d9fbff)",
      border: "1px solid light-dark(#00849b,#30f6ff)",
      borderRadius: 3,
      boxShadow: "3px 3px 0 light-dark(#b62886,#ff49b9), inset 3px 0 light-dark(#00849b,#30f6ff)",
    },
    corners: { bottomRight: "circuit" },
  },
  "mint-gradient": {
    outerFrame: {
      backgroundImage:
        "linear-gradient(120deg,light-dark(#e1fff2,#123c37),light-dark(#edfaff,#173344)), linear-gradient(120deg,#29c997,#86edce,#58baf2)",
      backgroundClip: "padding-box, border-box",
      backgroundOrigin: "border-box",
      border: "2px solid transparent",
      borderRadius: 18,
      color: "light-dark(#10473d,#e0fff9)",
    },
    corners: {},
  },
  "ink-scroll": {
    outerFrame: {
      backgroundColor: "light-dark(#f7f4e9,#262927)",
      color: "light-dark(#282e2a,#f4f1e1)",
      border: "3px double light-dark(#626b61,#a5afa2)",
      borderRadius: 6,
    },
    corners: { bottomRight: "seal" },
  },
};

const cornerNames = {
  "top-left": "topLeft",
  "top-right": "topRight",
  "bottom-left": "bottomLeft",
  "bottom-right": "bottomRight",
} as const;
const radii = { compact: 6, rounded: 16, pill: 999 };

function overrideLayers(base: ChatBubbleLayers, options: ChatBubbleRoleOverrides) {
  const { radius, surfaceColor, borderColor, textColor, pendant, pendantPosition, pendantEmoji } =
    options;
  const outerFrame = { ...base.outerFrame };
  const innerCard = base.innerCard && { ...base.innerCard };
  const contentPill = base.contentPill && { ...base.contentPill };
  if (radius && radius !== "preset") {
    outerFrame.borderRadius = radii[radius];
    if (innerCard) innerCard.borderRadius = Math.max(2, radii[radius] - 4);
    if (contentPill) contentPill.borderRadius = Math.max(2, radii[radius] - 8);
    if (outerFrame.borderImage) outerFrame.borderImage = "none";
  }
  const surface = contentPill ?? outerFrame;
  if (textColor) surface.color = textColor;
  if (surfaceColor) {
    surface.backgroundImage = "none";
    surface.backgroundColor = surfaceColor;
  }
  if (borderColor) {
    const frame = contentPill && innerCard ? innerCard : outerFrame;
    if (!frame.border) frame.border = "1px solid";
    frame.borderImage = "none";
    frame.borderColor = borderColor;
    if (frame.backgroundClip === "padding-box, border-box") frame.backgroundClip = "padding-box";
  }
  let corners: Partial<Record<ChatBubbleCorner, string>> = base.corners;
  if (pendant === "none") {
    corners = {};
  } else if (pendant && pendant !== "preset") {
    corners = {
      [cornerNames[pendantPosition ?? "top-right"]]:
        pendantEmoji || (pendant === "emoji" ? "" : pendant),
    };
  }
  return { outerFrame, innerCard, contentPill, corners };
}

export function resolveChatBubbleSkin(
  settings: ChatBubbleSkin,
  role: ChatBubbleRole,
  grouped = false,
) {
  const options = settings.separateRoleMode ? (settings[role] ?? settings.shared) : settings.shared;
  const preset = options?.preset ?? settings.preset;
  const base = CHAT_BUBBLE_SKINS[preset];
  const layers = options ? overrideLayers(base, options) : base;
  const showTail = options?.tail === "on" || (options?.tail !== "off" && base.tail);
  const side: "left" | "right" = role === "user" ? "right" : "left";
  return {
    preset,
    ...layers,
    tail:
      !grouped && showTail
        ? {
            side,
            fill:
              options?.surfaceColor ??
              base.tail?.fill ??
              base.outerFrame.backgroundColor ??
              "var(--message-surface)",
            stroke: options?.borderColor ?? base.tail?.stroke ?? "currentColor",
          }
        : undefined,
  };
}
