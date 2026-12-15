import { expect, it } from "vite-plus/test";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { CHAT_BUBBLE_SKINS, resolveChatBubbleSkin } from "./chatBubbleSkins";

const defaults = DEFAULT_CLIENT_SETTINGS.chatBubbleSkin;
it("resolves the chalkboard layers without changing the preset for the other speaker", () => {
  const skin = {
    ...defaults,
    preset: "chalkboard-pup",
    separateRoleMode: true,
    user: {
      surfaceColor: "#abcdef",
      pendant: "emoji",
      pendantEmoji: "⭐",
      pendantPosition: "top-left",
      radius: "compact",
    },
  } as const;
  expect(resolveChatBubbleSkin(skin, "user")).toMatchObject({
    contentPill: { backgroundColor: "#abcdef" },
    outerFrame: { borderRadius: 6 },
    corners: { topLeft: "⭐" },
  });
  expect(resolveChatBubbleSkin(skin, "assistant")).toMatchObject(
    CHAT_BUBBLE_SKINS["chalkboard-pup"],
  );
});
it("uses shared styling until separate role presets are enabled", () => {
  const skin = {
    ...defaults,
    shared: { textColor: "#123456" },
    assistant: { preset: "paper-note" },
  } as const;
  expect(resolveChatBubbleSkin(skin, "assistant").outerFrame.color).toBe("#123456");
  expect(resolveChatBubbleSkin({ ...skin, separateRoleMode: true }, "assistant").preset).toBe(
    "paper-note",
  );
});
it("mirrors tails and suppresses both preset and forced tails for grouped messages", () => {
  const skin = { ...defaults, preset: "classic-qq" } as const;
  expect(resolveChatBubbleSkin(skin, "assistant").tail?.side).toBe("left");
  expect(resolveChatBubbleSkin(skin, "user").tail?.side).toBe("right");
  expect(resolveChatBubbleSkin(skin, "user", true).tail).toBeUndefined();
  expect(
    resolveChatBubbleSkin({ ...defaults, shared: { tail: "on" } }, "user", true).tail,
  ).toBeUndefined();
});
