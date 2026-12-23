import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CableIcon, ServerIcon, UserIcon } from "lucide-react";
import { lazy, Suspense } from "react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { ChatAvatar } from "../chat/ChatAvatar";
import type { JtaoConnectionState } from "../jtao/types";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import { unscopedSettingsSearch } from "./mainAppLocation";

const CloudAvatar = lazy(() =>
  import("../clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.T3ConnectSidebarAvatar,
  })),
);

const statusColor = {
  live: "bg-success",
  connecting: "bg-warning",
  error: "bg-destructive",
  unavailable: "bg-muted-foreground/35",
  idle: "bg-muted-foreground/30",
};

function LocalAccount({ status }: { status: string }) {
  const gt = useGT();
  const source = useClientSettings((settings) => settings.chatBubbleSkin.avatars.user);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const navigate = useNavigate();
  const openSettings = (to: "/settings/connections" | "/settings/providers") => {
    void navigate({ to, search: unscopedSettingsSearch });
    if (isMobile) setOpenMobile(false);
  };
  return (
    <Menu>
      <MenuTrigger render={<Button size="icon" variant="ghost" aria-label={gt`Local Mode`} />}>
        <span className="grid size-7 place-items-center overflow-hidden rounded-full bg-muted">
          {source.kind === "hidden" ? <UserIcon /> : <ChatAvatar source={source} />}
        </span>
      </MenuTrigger>
      <MenuPopup side="right" align="end" width="content">
        <MenuGroup>
          <MenuGroupLabel>
            <T>Local Mode</T>
          </MenuGroupLabel>
          <div className="px-2 pb-1 text-xs text-muted-foreground">{status}</div>
          <MenuSeparator />
          <MenuItem onClick={() => openSettings("/settings/connections")}>
            <CableIcon />
            <T>Connections</T>
          </MenuItem>
          <MenuItem onClick={() => openSettings("/settings/providers")}>
            <ServerIcon />
            <T>Providers</T>
          </MenuItem>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

export function RailAccount({ connection }: { connection: JtaoConnectionState }) {
  const gt = useGT();
  const status = {
    live: gt`jtao sync is live`,
    connecting: gt`Connecting to jtao…`,
    error: gt`Reconnecting to jtao…`,
    unavailable: gt`jtao service unavailable`,
    idle: gt`jtao sync is idle`,
  }[connection];
  return (
    <SharedTooltipTrigger
      side="right"
      label={status}
      render={<div className="relative grid size-9 place-items-center" />}
    >
      {hasCloudPublicConfig() ? (
        <Suspense fallback={<UserIcon className="size-5" />}>
          <CloudAvatar compact />
        </Suspense>
      ) : (
        <LocalAccount status={status} />
      )}
      <span
        role="status"
        aria-label={status}
        data-jtao-connection={connection}
        className={cn(
          "pointer-events-none absolute right-1 bottom-1 size-2 rounded-full ring-2 ring-sidebar",
          statusColor[connection],
        )}
      />
    </SharedTooltipTrigger>
  );
}
