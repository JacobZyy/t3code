import type { ChatAvatarPreset } from "@t3tools/contracts/settings";
import type { ReactElement } from "react";

const ink = "var(--color-sticker-ink)";
const cream = "var(--color-sticker-cream)";
const pink = "var(--color-sticker-ribbon)";
const white = "var(--color-sticker-shine)";
const gold = "var(--color-sticker-gold)";
const dark = "var(--color-sticker-pixel)";
const blue = "var(--color-sticker-blue)";

function Face({ color = ink }: { color?: string }) {
  return (
    <g stroke={color}>
      <path d="M16 24v1m8-1v1" strokeWidth="3.5" />
      <path d="M18 28q2 2.5 4 0" fill="none" />
      <path d="M11 27h2m14 0h2" stroke="var(--color-sticker-blush)" strokeWidth="2.8" />
    </g>
  );
}

const art = {
  cat: (
    <>
      <path
        fill="var(--color-sticker-straw)"
        d="M6 19 7 6q1-2 9 6 4-1 8 0 8-8 9-6l1 13c9 22-37 22-28 0Z"
      />
      <path d="M17 12v4m6-4v4M3 24l5 1m24 0 5-1M3 30l5-2m24 0 5 2" />
      <Face />
    </>
  ),
  dog: (
    <>
      <path fill={cream} d="M7 23Q7 9 20 9t13 14c4 17-30 17-26 0Z" />
      <path
        fill="var(--color-sticker-tan)"
        d="M14 11C9 3-3 24 5 25q7 0 9-14Zm12 0c5-8 17 13 9 14q-7 0-9-14Z"
      />
      <path fill={pink} d="M17 28v4a3 3 0 0 0 6 0v-4" />
      <Face />
      <path d="M19 26h2l-1 1Z" />
    </>
  ),
  fox: (
    <>
      <path
        fill="var(--color-sticker-apple)"
        d="M4 23 7 5l10 8h6L33 5l3 18q-2 7-16 12Q6 30 4 23Z"
      />
      <path fill={cream} d="M4 23q8-5 16 3 8-8 16-3-2 7-16 12Q6 30 4 23Z" />
      <Face />
    </>
  ),
  bunny: (
    <>
      <path
        fill="var(--color-sticker-petal)"
        d="M11 17C0 1 16-5 18 15h4C24-5 40 1 29 17c18 24-36 24-18 0Z"
      />
      <path stroke={pink} strokeWidth="3" d="m11 8 3 7m15-7-3 7" />
      <Face />
    </>
  ),
  bear: (
    <>
      <path
        fill="var(--color-sticker-tan)"
        d="M7 17C-2 10 11 1 15 11q5-2 10 0c4-10 17-1 8 6 12 25-38 25-26 0Z"
      />
      <ellipse cx="20" cy="28" rx="6" ry="5" stroke="none" fill={cream} />
      <Face />
      <path d="M19 26h2" />
    </>
  ),
  panda: (
    <>
      <circle cx="10" cy="12" r="6" fill={dark} />
      <circle cx="30" cy="12" r="6" fill={dark} />
      <path fill={white} d="M5 24c1-20 29-20 30 0 1 15-31 15-30 0Z" />
      <path stroke={dark} strokeWidth="8" d="m12 24 2-3m14 3-2-3" />
      <path stroke={white} d="M14 22v1m12-1v1" />
      <path d="m17 27 3 2 3-2" />
    </>
  ),
  astronaut: (
    <>
      <rect x="3" y="16" width="34" height="10" rx="3" fill={blue} />
      <circle cx="20" cy="20" r="15" fill={white} />
      <rect x="8" y="11" width="24" height="19" rx="9" fill={dark} />
      <path stroke="var(--color-sticker-sky)" d="M12 18q1-3 4-3" />
      <g transform="translate(0 -3)">
        <Face color={white} />
      </g>
    </>
  ),
  robot: (
    <>
      <path d="M20 12V6" />
      <circle cx="20" cy="6" r="3" fill={gold} />
      <rect x="3" y="18" width="34" height="10" rx="2" fill={blue} />
      <rect x="6" y="12" width="28" height="21" rx="6" fill="var(--color-sticker-mint)" />
      <rect x="10" y="17" width="20" height="10" rx="4" fill={dark} />
      <path stroke={gold} strokeWidth="3" d="M15 21v2m10-2v2" />
      <path d="M18 30h4" />
    </>
  ),
  sparkle: (
    <>
      <path
        fill={gold}
        d="M18 5q2-5 4 0l4 9 9 4q5 2 0 4l-9 4-4 9q-2 5-4 0l-4-9-9-4q-5-2 0-4l9-4Z"
      />
      <path stroke={pink} d="M31 5v6m-3-3h6M8 29v5m-2-2h4" />
      <g transform="translate(4 1) scale(.8)">
        <Face />
      </g>
    </>
  ),
  ghost: (
    <>
      <path fill={white} d="M6 21c0-21 26-21 27-2q0 8 3 12-4 6-10 1-5 7-11 0-6 5-11 0Z" />
      <path fill={pink} d="m25 10-3-5 6 1 4-3 1 7-5-2Z" />
      <g transform="translate(-2 -3)">
        <Face color={dark} />
      </g>
    </>
  ),
} satisfies Record<ChatAvatarPreset, ReactElement>;

export function ChatAvatarPresetIcon({
  preset,
  className,
}: {
  preset: ChatAvatarPreset;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      viewBox="0 0 40 40"
      width="1em"
      height="1em"
      fill="none"
      stroke={ink}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {art[preset]}
    </svg>
  );
}
