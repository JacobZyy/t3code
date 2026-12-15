import { useState } from "react";
import { useGT } from "gt-react";
import {
  DEFAULT_CLIENT_SETTINGS,
  type ChatBubbleRoleOverrides,
  type ChatBubbleSkin,
  type ChatBubbleSkinPreset,
} from "@t3tools/contracts/settings";
import { ChatBubbleSkinFrame } from "../chat/ChatBubbleSkinFrame";
import type { ChatBubbleRole } from "../chat/chatBubbleSkins";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsSection, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function Choice<K extends string>({
  label,
  value,
  options,
  change,
}: {
  label: string;
  value: K;
  options: Record<K, string>;
  change: (value: K) => void;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <div className="text-xs text-muted-foreground">{label}</div>
      <Select<K>
        value={value}
        onValueChange={(next) => {
          if (next) change(next);
        }}
      >
        <SelectTrigger aria-label={label} size="sm" className="w-full min-w-0">
          <SelectValue>{options[value]}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {(Object.keys(options) as K[]).map((key) => (
            <SelectItem key={key} value={key}>
              {options[key]}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function BubbleControls({
  options,
  update,
}: {
  options: ChatBubbleRoleOverrides;
  update: (value: ChatBubbleRoleOverrides) => void;
}) {
  const gt = useGT();
  const preset = gt`Preset`;
  const pendant = options.pendant ?? "preset";
  const colors = [
    ["surfaceColor", gt`Background color`, "#fff7e3"],
    ["borderColor", gt`Border color`, "#446e4c"],
    ["textColor", gt`Text color`, "#5a3918"],
  ] as const;
  return (
    <details>
      <summary className="cursor-pointer text-sm font-medium">{gt`Customize bubbles`}</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Choice
          label={gt`Bubble tail`}
          value={options.tail ?? "preset"}
          options={{ preset, on: gt`On`, off: gt`Off` }}
          change={(tail) => update({ ...options, tail })}
        />
        <Choice
          label={gt`Corner radius`}
          value={options.radius ?? "preset"}
          options={{ preset, compact: gt`Compact`, rounded: gt`Rounded`, pill: gt`Pill` }}
          change={(radius) => update({ ...options, radius })}
        />
        <Choice
          label={gt`Corner sticker`}
          value={pendant}
          options={{
            preset,
            none: gt`None`,
            puppy: gt`Puppy`,
            bouquet: gt`Bouquet`,
            ribbon: gt`Ribbon`,
            apples: gt`Apples`,
            tape: gt`Tape`,
            pixelStar: gt`Pixel star`,
            blossom: gt`Blossom`,
            circuit: gt`Circuit`,
            seal: gt`Ink stamp`,
            emoji: gt`Custom emoji`,
          }}
          change={(next) =>
            update({ ...options, pendant: next, pendantEmoji: next === "emoji" ? "✨" : "" })
          }
        />
        {pendant !== "none" && pendant !== "preset" && (
          <Choice
            label={gt`Sticker position`}
            value={options.pendantPosition ?? "top-right"}
            options={{
              "top-left": gt`Top left`,
              "top-right": gt`Top right`,
              "bottom-left": gt`Bottom left`,
              "bottom-right": gt`Bottom right`,
            }}
            change={(pendantPosition) => update({ ...options, pendantPosition })}
          />
        )}
        {pendant === "emoji" && (
          <Input
            aria-label={gt`Custom emoji`}
            maxLength={16}
            value={options.pendantEmoji ?? ""}
            onChange={(e) => update({ ...options, pendantEmoji: e.target.value })}
          />
        )}
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        {colors.map(([key, label, fallback]) => (
          <div key={key} className="flex items-center gap-2 text-xs">
            <label className="flex items-center gap-2">
              <input
                type="color"
                className="size-6 cursor-pointer"
                value={options[key] || fallback}
                onChange={(e) => update({ ...options, [key]: e.target.value })}
              />
              {label}
            </label>
            {options[key] && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  const next = { ...options };
                  delete next[key];
                  update(next);
                }}
              >{gt`Reset`}</Button>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}

export function ChatBubbleSkinSettings({
  skin,
  onChange,
}: {
  skin: ChatBubbleSkin;
  onChange: (value: ChatBubbleSkin) => void;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const [role, setRole] = useState<ChatBubbleRole>("user");
  const defaults = DEFAULT_CLIENT_SETTINGS.chatBubbleSkin;
  const key = skin.separateRoleMode ? role : "shared";
  const options = skin[key] ?? skin.shared ?? {};
  const presets: Record<ChatBubbleSkinPreset, string> = {
    default: gt`Default`,
    "chalkboard-pup": gt`Chalkboard pup`,
    "classic-qq": gt`Classic QQ`,
    "paper-note": gt`Paper note`,
    "pixel-retro": gt`Retro pixels`,
    "sakura-candy": gt`Sakura candy`,
    "cyber-neon": gt`Cyber neon`,
    "mint-gradient": gt`Mint gradient`,
    "ink-scroll": gt`Ink scroll`,
  };
  const separate = gt`Customize user and assistant separately`;
  const standard = gt`Enable assistant bubbles in standard chats`;
  return (
    <SettingsSection
      {...searchableSetting("chat-bubble-skin")}
      headerAction={
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setRole("user");
            onChange(defaults);
          }}
        >{gt`Reset to default`}</Button>
      }
    >
      <div className="space-y-4 p-4">
        <div
          className="flex flex-col gap-2 rounded-xl bg-muted/40 p-4 text-sm"
          data-bubble-preview=""
        >
          <ChatBubbleSkinFrame
            preview={skin}
            speaker="user"
            className="ml-auto rounded-2xl bg-message p-3 text-message-foreground"
          >{gt`How do I run the tests?`}</ChatBubbleSkinFrame>
          <ChatBubbleSkinFrame
            preview={skin}
            speaker="assistant"
            className="mr-auto rounded-2xl border border-border/75 bg-card p-3 text-card-foreground"
          >
            {gt`Try this command:`} <code className="rounded bg-current/10 px-1">vp test</code>
          </ChatBubbleSkinFrame>
        </div>
        <div className="flex items-center justify-between gap-3 text-sm">
          {separate}
          <Switch
            aria-label={separate}
            checked={!!skin.separateRoleMode}
            onCheckedChange={(separateRoleMode) => onChange({ ...skin, separateRoleMode })}
          />
        </div>
        {skin.separateRoleMode && (
          <div className="flex gap-2">
            {(["user", "assistant"] as const).map((id) => (
              <Button
                key={id}
                size="sm"
                variant={role === id ? "default" : "outline"}
                aria-pressed={role === id}
                onClick={() => setRole(id)}
              >
                {id === "user" ? gt`User` : gt`Assistant`}
              </Button>
            ))}
          </div>
        )}
        <div className="grid grid-cols-3 gap-2">
          {(Object.keys(presets) as ChatBubbleSkinPreset[]).map((preset) => (
            <button
              type="button"
              key={preset}
              aria-pressed={(options.preset ?? skin.preset) === preset}
              className="flex min-w-0 flex-col items-center justify-start rounded-xl border border-border px-1 pb-2 text-xs hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary/5"
              onClick={() =>
                onChange(
                  skin.separateRoleMode
                    ? { ...skin, [role]: { ...options, preset } }
                    : { ...skin, preset },
                )
              }
            >
              <div aria-hidden="true" className="flex h-16 scale-65 items-center justify-center">
                <ChatBubbleSkinFrame
                  speaker="assistant"
                  preview={{ ...defaults, preset }}
                  className="rounded-2xl border bg-card px-5 py-2 font-bold"
                >
                  •••
                </ChatBubbleSkinFrame>
              </div>
              {presets[preset]}
            </button>
          ))}
        </div>
        <BubbleControls options={options} update={(next) => onChange({ ...skin, [key]: next })} />
      </div>
      <SettingsRow
        title={standard}
        control={
          <Switch
            aria-label={standard}
            checked={skin.enableAssistantBubblesInChat}
            onCheckedChange={(enableAssistantBubblesInChat) =>
              onChange({ ...skin, enableAssistantBubblesInChat })
            }
          />
        }
      />
    </SettingsSection>
  );
}
