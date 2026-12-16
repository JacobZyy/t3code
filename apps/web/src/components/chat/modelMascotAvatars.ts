import antigravity from "../../assets/model-avatars/antigravity.webp";
import claude from "../../assets/model-avatars/claude.webp";
import codex from "../../assets/model-avatars/codex.webp";
import cursor from "../../assets/model-avatars/cursor.webp";
import deepseek from "../../assets/model-avatars/deepseek.webp";
import defaultMascot from "../../assets/model-avatars/default.webp";
import gemini from "../../assets/model-avatars/gemini.webp";
import glm from "../../assets/model-avatars/glm.webp";
import grok from "../../assets/model-avatars/grok.webp";
import kimi from "../../assets/model-avatars/kimi.webp";
import kiro from "../../assets/model-avatars/kiro.webp";
import minimax from "../../assets/model-avatars/minimax.webp";
import muse from "../../assets/model-avatars/muse.webp";
import opencode from "../../assets/model-avatars/opencode.webp";
import pi from "../../assets/model-avatars/pi.webp";
import qwen from "../../assets/model-avatars/qwen.webp";

const families = [
  [/claude|sonnet|opus|haiku/i, claude],
  [/gemini|gemma|neon|carbon|hydrogen/i, gemini],
  [/gpt|codex|(?:^|[^a-z0-9])o[134](?![a-z0-9])/i, codex],
  [/grok/i, grok],
  [/antigravity/i, antigravity],
  [/deepseek/i, deepseek],
  [/qwen|qwq/i, qwen],
  [/kimi|moonshot/i, kimi],
  [/glm|zhipu/i, glm],
  [/minimax/i, minimax],
  [/kiro|nova/i, kiro],
  [/muse|llama/i, muse],
  [/cursor/i, cursor],
] as const;

function familyMascot(name: string) {
  return families.find(([pattern]) => pattern.test(name))?.[1];
}

function providerMascot(id: string) {
  if (/^opencode(?:-|$)/i.test(id)) return opencode;
  if (/^pi(?:-|$)/i.test(id)) return pi;
  return familyMascot(id);
}

export function resolveModelMascot({
  model,
  driverKind,
  acpRegistryAgentId,
}: {
  model?: string | null | undefined;
  driverKind?: string | null | undefined;
  acpRegistryAgentId?: string | null | undefined;
}): string {
  return (
    (model ? familyMascot(model) : undefined) ??
    (acpRegistryAgentId ? providerMascot(acpRegistryAgentId) : undefined) ??
    (driverKind ? providerMascot(driverKind) : undefined) ??
    defaultMascot
  );
}
