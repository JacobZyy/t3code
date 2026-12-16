import { useRef, useState } from "react";
import { useGT } from "gt-react";
import {
  DEFAULT_CLIENT_SETTINGS,
  type ChatAvatarPreset,
  type ChatBubbleAvatars,
  type ChatBubbleRoleOverrides,
  type ChatBubbleSkin,
  type ChatBubbleSkinPreset,
} from "@t3tools/contracts/settings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { encodeAvatarDataUrl } from "~/lib/avatarImage";
import { ChatAvatar, ChatMessageAvatarRow } from "../chat/ChatAvatar";
import { ChatAvatarPresetIcon } from "../chat/chatAvatarPresets";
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

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

type CustomAvatar = Extract<ChatBubbleAvatars["user"], ChatBubbleAvatars["assistant"]>;

function AvatarPicker({
  role,
  source,
  change,
  changeAssistant,
}: {
  changeAssistant?: (next: ChatBubbleAvatars["assistant"]) => void;
  role: ChatBubbleRole;
  source: ChatBubbleAvatars[ChatBubbleRole];
  change: (next: CustomAvatar | null) => void;
}) {
  const gt = useGT();
  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [failed, setFailed] = useState(false);
  const apply = useStableCallback(change);
  const names: Record<ChatAvatarPreset, string> = {
    cat: gt`Cat`,
    dog: gt`Dog`,
    fox: gt`Fox`,
    bunny: gt`Bunny`,
    bear: gt`Bear`,
    panda: gt`Panda`,
    astronaut: gt`Astronaut`,
    robot: gt`Robot`,
    sparkle: gt`Sparkle`,
    ghost: gt`Ghost`,
  };
  function select(next: CustomAvatar | null) {
    request.current++;
    setFailed(false);
    apply(next);
  }
  async function upload(file: File) {
    const id = ++request.current;
    setFailed(false);
    const dataUrl = await encodeAvatarDataUrl(file).catch(() => null);
    if (id !== request.current || !fileInput.current) return;
    if (dataUrl) apply({ kind: "image", dataUrl });
    else setFailed(true);
  }
  function selectAssistant(kind: "mascot" | "provider") {
    request.current++;
    setFailed(false);
    changeAssistant?.({ kind });
  }
  const original = source.kind === "default" || source.kind === "provider";
  const label = role === "user" ? gt`User` : gt`Assistant`;
  const textLabel = gt`Emoji or initials`;
  return (
    <fieldset
      className="min-w-0 space-y-2 rounded-lg border p-3 focus-within:border-primary"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        const file = event.dataTransfer.files[0];
        if (file) void upload(file);
      }}
      onPaste={(event) => {
        const file = event.clipboardData.files[0];
        if (!file) return;
        event.preventDefault();
        void upload(file);
      }}
    >
      <legend className="px-1 text-xs font-medium">{label}</legend>
      <div className="flex flex-wrap items-center gap-1">
        <Button
          size="xs"
          variant={original ? "default" : "outline"}
          aria-pressed={original}
          onClick={() => (changeAssistant ? selectAssistant("provider") : select(null))}
        >
          {role === "user" ? gt`Default` : gt`Provider`}
        </Button>
        {changeAssistant && (
          <Button
            size="xs"
            variant={source.kind === "mascot" ? "default" : "outline"}
            aria-pressed={source.kind === "mascot"}
            onClick={() => selectAssistant("mascot")}
          >
            <span className="size-5 overflow-hidden rounded-full">
              <ChatAvatar source={{ kind: "mascot" }} />
            </span>
            {gt`Model Chibi`}
          </Button>
        )}
        <Button
          size="xs"
          variant={source.kind === "hidden" ? "default" : "outline"}
          aria-pressed={source.kind === "hidden"}
          onClick={() => select({ kind: "hidden" })}
        >{gt`Hide`}</Button>
        <Button size="xs" variant="ghost" onClick={() => select(null)}>
          {source.kind === "image" ? gt`Clear` : gt`Reset`}
        </Button>
      </div>
      <div className="grid grid-cols-5 gap-1">
        {(Object.keys(names) as ChatAvatarPreset[]).map((preset) => (
          <button
            type="button"
            key={preset}
            aria-label={names[preset]}
            aria-pressed={source.kind === "preset" && source.preset === preset}
            className="grid place-items-center rounded-md border border-transparent py-1 hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary/5"
            onClick={() => select({ kind: "preset", preset })}
          >
            <ChatAvatarPresetIcon preset={preset} className="size-7" />
          </button>
        ))}
      </div>
      <Input
        aria-label={textLabel}
        placeholder={textLabel}
        maxLength={32}
        value={source.kind === "text" ? source.text : ""}
        onChange={(event) => {
          const text = Array.from(
            graphemes.segment(event.target.value.trim()),
            (part) => part.segment,
          )
            .slice(0, 2)
            .join("");
          select(text ? { kind: "text", text } : null);
        }}
      />
      <input
        ref={fileInput}
        hidden
        type="file"
        accept="image/*,.heic,.heif"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Button
          size="xs"
          variant="outline"
          onClick={() => fileInput.current?.click()}
        >{gt`Upload`}</Button>
        {gt`Drop or paste an image`}
      </div>
      {failed && (
        <p
          role="alert"
          className="text-xs text-destructive"
        >{gt`Could not load this image. Try a smaller PNG or JPEG.`}</p>
      )}
    </fieldset>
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
  const [resetVersion, setResetVersion] = useState(0);
  const { avatars } = skin;
  function updateAvatars(patch: Partial<ChatBubbleAvatars>) {
    onChange({ ...skin, avatars: { ...avatars, ...patch } });
  }
  function avatar(speaker: ChatBubbleRole) {
    const source = avatars[speaker];
    return avatars.visibility === "never" || source.kind === "hidden" ? null : (
      <ChatAvatar source={source} />
    );
  }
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
            setResetVersion((version) => version + 1);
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
          <ChatMessageAvatarRow
            preview={skin}
            speaker="user"
            avatar={avatar("user")}
            startsWithBubble
          >
            {" "}
            <ChatBubbleSkinFrame
              preview={skin}
              speaker="user"
              className="ml-auto rounded-2xl bg-message p-3 text-message-foreground"
            >{gt`How do I run the tests?`}</ChatBubbleSkinFrame>
          </ChatMessageAvatarRow>
          <ChatMessageAvatarRow
            preview={skin}
            speaker="assistant"
            avatar={avatar("assistant")}
            startsWithBubble
          >
            {" "}
            <ChatBubbleSkinFrame
              preview={skin}
              speaker="assistant"
              className="mr-auto w-fit max-w-[88%] rounded-2xl rounded-tl-md border border-border/85 bg-muted/55 dark:bg-card/90 px-3.5 py-2.5 shadow-xs text-card-foreground"
            >
              {gt`Try this command:`} <code className="rounded bg-current/10 px-1">vp test</code>
            </ChatBubbleSkinFrame>
          </ChatMessageAvatarRow>
        </div>
        <div className="space-y-3">
          <h3 className="text-sm font-medium">{gt`Avatars`}</h3>
          <div className="grid grid-cols-2 gap-3">
            <Choice
              label={gt`Visibility`}
              value={avatars.visibility}
              options={{ bubbles: gt`Bubble chats`, always: gt`All chats`, never: gt`Off` }}
              change={(visibility) => updateAvatars({ visibility })}
            />
            <Choice
              label={gt`Shape`}
              value={avatars.shape}
              options={{ circle: gt`Circle`, rounded: gt`Rounded`, square: gt`Square` }}
              change={(shape) => updateAvatars({ shape })}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2" key={resetVersion}>
            <AvatarPicker
              role="user"
              source={avatars.user}
              change={(next) => updateAvatars({ user: next ?? defaults.avatars.user })}
            />
            <AvatarPicker
              role="assistant"
              source={avatars.assistant}
              changeAssistant={(assistant) => updateAvatars({ assistant })}
              change={(next) => updateAvatars({ assistant: next ?? defaults.avatars.assistant })}
            />
          </div>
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
