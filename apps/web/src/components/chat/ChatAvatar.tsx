import { useAtomValue } from "@effect/atom-react";
import {
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import type { ChatBubbleAvatars, ChatBubbleSkin } from "@t3tools/contracts/settings";
import { BotIcon, UserIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "../../state/server";
import { ChatAvatarPresetIcon } from "./chatAvatarPresets";
import { resolveChatBubbleSkin, type ChatBubbleRole } from "./chatBubbleSkins";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

export function ChatAvatar({
  source,
  children,
}: {
  source: ChatBubbleAvatars["user" | "assistant"];
  children?: ReactNode;
}) {
  if (source.kind === "image")
    return <img src={source.dataUrl} alt="" className="size-full object-cover" />;
  if (source.kind === "preset")
    return <ChatAvatarPresetIcon preset={source.preset} className="size-full" />;
  if (source.kind === "hidden") return null;
  if (source.kind === "text") return <span className="text-sm font-semibold">{source.text}</span>;
  return (
    children ??
    (source.kind === "provider" ? <BotIcon className="size-5" /> : <UserIcon className="size-5" />)
  );
}

export function UserChatAvatar({ guestName }: { guestName?: string | undefined }) {
  const source = useClientSettings((settings) => settings.chatBubbleSkin.avatars.user);
  if (guestName !== undefined)
    return (
      <span className="grid size-full place-items-center bg-guest-surface text-sm font-semibold text-guest-foreground">
        {Array.from(guestName)[0]?.toUpperCase()}
      </span>
    );
  return <ChatAvatar source={source} />;
}

function ProviderAvatar({
  environmentId,
  instanceId,
}: {
  environmentId: EnvironmentId;
  instanceId: ProviderInstanceId;
}) {
  const providers = serverEnvironment.providersValueAtom(environmentId);
  const driver = useAtomValue(
    providers,
    (list) => list?.find((p) => p.instanceId === instanceId)?.driver,
  );
  const name = useAtomValue(
    providers,
    (list) => list?.find((p) => p.instanceId === instanceId)?.displayName,
  );
  const iconUrl = useAtomValue(
    providers,
    (list) => list?.find((p) => p.instanceId === instanceId)?.iconUrl,
  );
  return (
    <ProviderInstanceIcon
      driverKind={driver ?? ProviderDriverKind.make(instanceId)}
      displayName={name ?? instanceId}
      acpRegistryIconUrl={iconUrl}
      iconClassName="size-5"
    />
  );
}

export function AssistantChatAvatar({
  environmentId,
  providerInstanceId,
}: {
  environmentId: EnvironmentId;
  providerInstanceId: ProviderInstanceId | undefined;
}) {
  const source = useClientSettings((settings) => settings.chatBubbleSkin.avatars.assistant);
  return (
    <ChatAvatar source={source}>
      {providerInstanceId ? (
        <ProviderAvatar environmentId={environmentId} instanceId={providerInstanceId} />
      ) : (
        <BotIcon className="size-5" />
      )}
    </ChatAvatar>
  );
}

export function ChatMessageAvatarRow({
  speaker,
  avatar,
  groupedWithPrevious,
  preview,
  startsWithBubble,
  children,
}: {
  speaker: ChatBubbleRole;
  avatar: ReactNode;
  groupedWithPrevious?: boolean | undefined;
  preview?: ChatBubbleSkin;
  startsWithBubble: boolean;
  children: ReactNode;
}) {
  const current = useClientSettings((settings) => settings.chatBubbleSkin);
  const skin = preview ?? current;
  if (!avatar) return children;
  const shape = skin.avatars.shape;
  const offset =
    startsWithBubble &&
    !groupedWithPrevious &&
    Object.values(resolveChatBubbleSkin(skin, speaker).corners).some(Boolean);
  return (
    <div className={cn("flex min-w-0 items-start gap-2", speaker === "user" && "flex-row-reverse")}>
      {groupedWithPrevious ? (
        <span aria-hidden className="w-8 shrink-0" />
      ) : (
        <span
          aria-hidden
          data-chat-avatar={speaker}
          className={cn(
            "grid size-8 shrink-0 place-items-center overflow-hidden bg-muted text-foreground",
            shape === "circle" && "rounded-full",
            shape === "rounded" && "rounded-lg",
            offset && "mt-5",
          )}
        >
          {avatar}
        </span>
      )}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
