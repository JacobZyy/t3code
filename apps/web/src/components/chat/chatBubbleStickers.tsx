import type { ChatBubbleCorner } from "./chatBubbleSkins";

const star = <path d="m0-9 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z" />;
const tulip = <path d="M0 8Q-8 7-7-7L-2-4 1-9 4-4 8-6Q8 7 0 8Z" />;
const apple = (
  <g>
    <path className="fill-sticker-apple" d="M0-9C-14-16-17 5-7 12Q-4 14 0 12C14 18 19-16 0-9Z" />
    <path fill="none" d="M0-8Q0-14-4-17" />
    <path className="fill-sticker-leaf" d="M0-11Q1-19 11-17Q9-10 0-11Z" />
    <path className="stroke-sticker-shine" strokeWidth="3" d="M-7-4Q-9-2-8 1" />
    <ellipse className="fill-sticker-blush" stroke="none" cx="5" cy="6" rx="4" ry="2" />
  </g>
);
const bow = (
  <g className="fill-sticker-ribbon">
    <path d="M-4 0Q-5 8-14 13L-7 12-5 17 1 4 8 16 10 10 16 11 5-1Z" />
    <path d="M0 0Q-21-21-19 1T0 2Q20 21 19-1T0 0Z" />
    <path fill="none" d="m-9-2 7 3m5 0 7-4" />
    <rect x="-4" y="-5" width="9" height="11" rx="4" className="fill-sticker-petal" />
  </g>
);
const flower = (
  <g>
    {[0, 72, 144, 216, 288].map((angle) => (
      <path
        key={angle}
        transform={`rotate(${angle})`}
        className="fill-sticker-petal"
        d="M0 1Q-17-11-5-19L0-15 5-19Q17-11 0 1Z"
      />
    ))}
    <circle r="5" className="fill-sticker-gold" />
    <path className="stroke-sticker-ribbon" d="M0-6V-9M6-2 9-3M-6-2-9-3M-4 5-6 8M4 5 6 8" />
  </g>
);

const stickers = {
  bouquet: (
    <>
      <path className="fill-sticker-sky" d="M6 30 34 13 54 24 35 46 15 51Z" />
      <path
        className="fill-sticker-leaf"
        d="M29 46Q14 40 16 21Q27 27 29 39Q30 22 49 18Q44 35 29 46Z"
      />
      <g transform="translate(15 23) rotate(-30)" className="fill-sticker-blush">
        {tulip}
      </g>
      <g transform="translate(28 14)" className="fill-sticker-gold">
        {tulip}
      </g>
      <g transform="translate(40 22) rotate(26)" className="fill-sticker-ribbon">
        {tulip}
      </g>
      <path className="fill-sticker-blue" d="M5 29Q24 32 38 47L30 60Z" />
      <path className="fill-sticker-sky" d="M52 27Q35 29 20 49L39 60Z" />
      <path className="stroke-sticker-shine" d="m15 36 7 3m14-3 9-4" />
      <g transform="translate(30 46) scale(.53)" strokeWidth="3">
        {bow}
      </g>
      <g transform="translate(53 11) rotate(15) scale(.85)" className="fill-sticker-gold">
        {star}
      </g>
    </>
  ),
  ribbon: (
    <>
      <g transform="translate(28 26) rotate(-14) scale(1.23)">{bow}</g>
      <g transform="translate(28 26) scale(.45)" strokeWidth="3">
        {flower}
      </g>
      <g transform="translate(49 47) rotate(12)" className="fill-sticker-mint">
        {star}
      </g>
      <path d="M51 8v8m-4-4h8" className="stroke-sticker-tan" />
    </>
  ),
  apples: (
    <>
      <g transform="translate(20 31) rotate(-15) scale(1.22)">{apple}</g>
      <g transform="translate(42 39) rotate(13) scale(1.17)">{apple}</g>
      <g transform="translate(51 13) rotate(10)" className="fill-sticker-gold">
        {star}
      </g>
    </>
  ),
  puppy: (
    <>
      <path className="fill-sticker-cream" d="M13 30C13 14 50 11 52 32Q59 55 32 54T13 30Z" />
      <path
        className="fill-sticker-tan"
        d="M15 22C6 21-2 46 8 47Q17 47 18 26ZM48 20Q59 20 62 38C62 50 50 48 47 26Z"
      />
      <path className="fill-sticker-straw" d="M15 18Q14 3 31 3Q48 3 48 18Z" />
      <path className="fill-sticker-ribbon" d="M15 13Q30 9 48 13L49 20H14Z" />
      <path className="fill-sticker-straw" d="M6 22C5 13 55 11 58 20C62 29 5 31 6 22Z" />
      <path
        className="stroke-sticker-tan"
        strokeWidth="1.5"
        d="m13 21 2 2m4-3 2 2m4-3 2 2m4-3 2 2m4-2 2 2"
      />
      <g transform="translate(48 16) rotate(18) scale(.52)" strokeWidth="3">
        {bow}
      </g>
      <g className="fill-sticker-ink" stroke="none">
        <ellipse cx="23" cy="35" rx="2.1" ry="3" />
        <ellipse cx="41" cy="35" rx="2.1" ry="3" />
        <path d="M28 39Q32 36 36 39Q32 45 28 39Z" />
      </g>
      <path className="fill-sticker-blush" d="M29 44Q32 54 35 44" />
      <path fill="none" d="M26 43Q30 47 32 41Q34 47 38 43" />
      <path className="stroke-sticker-blush" strokeWidth="4" d="M18 41h4m20 0h4" />
      {[19, 45].map((x) => (
        <g key={x} transform={`translate(${x} 54)`}>
          <path className="fill-sticker-cream" d="M-8 0C-8-10 8-10 8 0S-8 9-8 0Z" />
          <path d="M-3 3v3m6-3v3" strokeWidth="1.5" />
        </g>
      ))}
    </>
  ),
  tape: (
    <g transform="rotate(-18 32 32)">
      <path
        className="fill-sticker-gold stroke-sticker-tan"
        fillOpacity=".9"
        d="M5 20H59L56 24 59 29 56 34 59 39 56 44H5L8 39 5 34 8 29 5 24Z"
      />
      <path className="stroke-sticker-cream" strokeWidth="4" d="m13 39 8-14m20 14 8-14" />
      <g transform="translate(31 32)" className="fill-sticker-cream">
        {star}
      </g>
    </g>
  ),
  pixelStar: (
    <g shapeRendering="crispEdges" stroke="none">
      <path
        className="fill-sticker-pixel"
        d="M26 2H38V10H44V20H62V32H56V38H50V48H56V60H42V54H36V50H28V54H22V60H8V48H14V38H8V32H2V20H20V10H26Z"
      />
      <path
        className="fill-sticker-gold"
        d="M30 8H34V16H39V26H56V30H50V34H44V48H49V54H44V49H38V44H26V49H20V54H15V48H20V34H14V30H8V26H25V16H30Z"
      />
      <path className="stroke-sticker-pixel" strokeWidth="4" d="M27 29v7m10-7v7" />
    </g>
  ),
  blossom: (
    <>
      <g transform="translate(27 26) rotate(14)" className="stroke-sticker-seal">
        {flower}
      </g>
      <g transform="translate(43 43) rotate(20) scale(.88)">{bow}</g>
    </>
  ),
  circuit: (
    <g fill="none" strokeWidth="5" strokeLinejoin="miter">
      <path className="stroke-sticker-neon" d="M5 54H36L55 35V7" />
      <path className="stroke-sticker-circuit" d="M13 44H31L45 30V15M21 34 35 20" />
      <path className="fill-sticker-neon" stroke="none" d="M43 57 58 42V57Z" />
    </g>
  ),
  seal: (
    <g transform="rotate(-7 32 32)" className="stroke-sticker-seal" fill="none" strokeWidth="4">
      <rect x="9" y="8" width="46" height="48" rx="4" />
      <path d="M17 17H47M32 13V32M17 24H47V31H17V24M24 31V20M40 20V31M16 39H48M17 48H47M32 39V48M22 35H42" />
    </g>
  ),
};

export type ChatBubbleStickerId = keyof typeof stickers;

function isSticker(id: string): id is ChatBubbleStickerId {
  return Object.hasOwn(stickers, id);
}

const positions = {
  topLeft: "top-0 left-0 -translate-x-1/3 -translate-y-1/2",
  topRight: "top-0 right-0 translate-x-1/3 -translate-y-1/2",
  bottomLeft: "bottom-0 left-0 -translate-x-1/3 translate-y-1/2",
  bottomRight: "right-0 bottom-0 translate-x-1/3 translate-y-1/2",
};

export function ChatBubbleSticker({ id, corner }: { id: string; corner: ChatBubbleCorner }) {
  if (!isSticker(id)) {
    return (
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute select-none text-xl ${positions[corner]}`}
      >
        {id}
      </span>
    );
  }
  const size = id === "puppy" ? "size-12" : id === "tape" ? "size-10" : "size-8";
  return (
    <svg
      aria-hidden="true"
      className={`pointer-events-none absolute select-none stroke-sticker-ink ${positions[corner]} ${size}`}
      viewBox="0 0 64 64"
      strokeWidth="2.2"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {stickers[id]}
    </svg>
  );
}

export function ChatBubbleTail({
  side,
  fill,
  stroke,
}: {
  side: "left" | "right";
  fill: string;
  stroke: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 14 16"
      className={`pointer-events-none absolute select-none bottom-2 h-4 w-3.5 ${side === "right" ? "-right-3" : "-left-3 -scale-x-100"}`}
    >
      <path fill={fill} stroke={stroke} d="M1 1Q5 10 13 13Q7 16 1 14" />
    </svg>
  );
}
