// Astra's drawings of the devices. <DeviceArtDefs> goes on the page once; each
// <DeviceArt> then only points at it.
import { Laptop, Monitor, Smartphone } from "lucide-react";
import { cn } from "../../lib/utils";
import type { Device } from "./model";

type Tint = "sky" | "peach" | "mint" | "rose";
type Look = "studio" | "mini" | "imac" | "warm" | "cool" | "phone";

/** Only the name says what kind of Mac it is; anything else is a laptop. */
function look(device: Device, tint: Tint): Look {
  if (device.kind === "phone") return "phone";
  if (/\bimac\b/i.test(device.name)) return "imac";
  if (/\bmini\b/i.test(device.name)) return "mini";
  if (/\bstudio\b/i.test(device.name)) return "studio";
  return tint === "peach" ? "warm" : "cool";
}
/** The hub is sky, phones rose, and the other Macs take turns. */
export function tintOf(device: Device, devices: Device[]): Tint {
  if (device.kind === "phone") return "rose";
  const place = devices.filter(({ kind }) => kind === "mac").indexOf(device);
  return place <= 0 ? "sky" : place % 2 ? "peach" : "mint";
}

export function DeviceArt({
  device,
  devices,
  className,
}: {
  device: Device;
  devices: Device[];
  className?: string;
}) {
  return (
    <svg className={cn("cd-art", className)} viewBox="0 0 200 128" aria-hidden="true">
      <use href={`#cd-${look(device, tintOf(device, devices))}`} />
    </svg>
  );
}
export function DeviceIcon({ device, className }: { device: Device; className?: string }) {
  const desktop = ["studio", "mini", "imac"].includes(look(device, "sky"));
  const Icon = device.kind === "phone" ? Smartphone : desktop ? Monitor : Laptop;
  return <Icon className={cn("size-4 shrink-0", className)} aria-hidden="true" />;
}

const Gradient = ({ id, colors, down }: { id: string; colors: string; down?: boolean }) => {
  const stops = colors.split(" ");
  return (
    <linearGradient id={`cd-${id}`} {...(down ? { x2: "0", y2: "1" } : {})}>
      {stops.map((color, index) => (
        <stop key={index} offset={index / (stops.length - 1)} stopColor={`#${color}`} />
      ))}
    </linearGradient>
  );
};

const TREES = Array.from({ length: 54 }, (_, i) => {
  const x = i * 2.8 + 25;
  const y = 109 - Math.abs(x - 101) * 0.32 + Math.sin(i * 0.31) * 3;
  const height = 2 + Math.cos(i * 7) * 2 + ((i * 71) % 7);
  return `M${x.toFixed(1)} ${(y - height).toFixed(1)}l-1.8 ${(height + 3).toFixed(1)}h3.6Z`;
}).join("");
const WARM = "89577e f99e75 ffdd87|e48764|b55855|803d50|4e2944|231d35".split("|");
const COOL = "458aaf 9fdad8 ffe4ad|78b6b3|438b91|1a626c|10465a|092f3a".split("|");

function Scenery({ id, cool }: { id: string; cool?: boolean }) {
  const [sky, ...hills] = cool ? COOL : WARM;
  const sun = cool ? 69 : 127;
  return (
    <>
      <linearGradient id={`cd-sky-${id}`} x2=".08" y2=".67">
        {sky.split(" ").map((color, index) => (
          <stop key={color} offset={0.5 * index} stopColor={`#${color}`} />
        ))}
      </linearGradient>
      <clipPath id={`cd-screen-${id}`}>
        <rect x="27" y="11" width="146" height="94" rx="3" />
      </clipPath>
      <g clipPath={`url(#cd-screen-${id})`}>
        <rect x="27" y="11" width="146" height="94" fill={`url(#cd-sky-${id})`} />
        <circle cx={sun} cy="45" r="31" fill="url(#cd-light)" />
        <circle cx={sun} cy="45" r="8" fill="#fff8cc" />
        <path
          fill={`#${hills[0]}`}
          d="M24 65l20-14 4 1 14-6 12 12 13-4 12 5 7-2 9 3 14-8 6 2 18-11 24 20v51H24Z"
        />
        <path
          fill={`#${hills[1]}`}
          d="M20 48l21-10 8 5 8 1 24 15 5-1 19 9 16-4 7 2 23-8 20 4 14 47H20Z"
        />
        <path
          fill={`#${hills[2]}`}
          d="M22 62l18-4 28 4 30 13 18-4 8 1 25-9 8-1 25-14v60H22Z"
        />
        <path
          fill={`#${hills[3]}`}
          d="M20 52l23 13 27 9 16 11 15-4 12 4 34-10 14-9 18-2v47H20Z"
        />
        <path fill={`#${hills[4]}`} d={`${TREES}M20 76q30 13 71 21l13 4 40-16 34-9v31H20Z`} />
        <path d="M26 10h81L49 105H26Z" fill="#fff" opacity=".064" />
      </g>
    </>
  );
}
const Book = ({ id, cool }: { id: string; cool?: boolean }) => (
  <g id={`cd-${id}`}>
    <rect
      x="23"
      y="7"
      width="154"
      height="104"
      rx="7"
      fill="#101115"
      stroke="#797778"
      strokeWidth="1.5"
    />
    <Scenery id={id} cool={cool} />
    <path d="M90 10h20v3q0 2-2 2H92q-2 0-2-2z" fill="#101115" />
    <path d="M5 109h190v3q-2 5-14 6H19q-12-1-14-6Z" fill="url(#cd-lip)" />
    <path d="M5 109h190v4H5z" fill="url(#cd-edge)" />
    <path d="M84 109h32q-1 3-5 3H89q-4 0-5-3" fill="url(#cd-notch)" />
    <path stroke="#16161b" strokeWidth="1.6" d="M25 119h16m118 0h16" />
  </g>
);
const Box = () => (
  <>
    <rect x="42" y="105" width="116" height="11" rx="5" fill="url(#cd-notch)" />
    <path
      d="M20 51l7-23q2-7 14-7h118q12 0 14 7l7 23v42q0 17-17 17H37q-17 0-17-17Z"
      fill="url(#cd-metal)"
      stroke="#a2a4a9"
      strokeWidth=".6"
    />
    <path
      d="M20 51l7-23q2-7 14-7h118q12 0 14 7l7 23q-2-7-19-7H39q-17 0-19 7Z"
      fill="url(#cd-top)"
    />
    <path d="M20 52q2-8 19-8h122q17 0 19 8" stroke="white" fill="none" opacity=".68" />
    <path fill="url(#cd-shade)" d="M20 52h160v41q0 17-17 17H37q-17 0-17-17Z" />
    <path stroke="#111317" strokeWidth="3.7" strokeLinecap="round" d="M43 86v7m9-7v7" />
    <path stroke="#242427" strokeWidth="2.4" d="M65 90h25" />
    <circle cx="153" cy="90" r="3" fill="#fcffff" opacity=".36" />
    <circle cx="153" cy="90" r="1.6" fill="white" />
  </>
);

export function DeviceArtDefs() {
  return (
    <svg aria-hidden="true" width="0" height="0" className="absolute">
      <defs>
        <Gradient
          id="metal"
          colors="888a91 c3c5ca e2e3e7 e9eaed e0e1e5 dedfe3 d4d5d9 c3c4cb 999ba2"
        />
        <Gradient id="top" colors="b9bbc0 ffffff eceef1 d7d8dc b6b7bb" />
        <Gradient id="shade" colors="ffffff00 34374022" down />
        <Gradient id="edge" colors="555458 efeef2 b5b5ba f6f6f7 bcbcc2 ededef 666568" />
        <Gradient id="lip" colors="faf9fa 77787d 414247" down />
        <Gradient id="notch" colors="151515 636265 29292c 494848 161516" />
        <Gradient id="coral" colors="fa956a ffded1 df6875" down />
        <Gradient id="red" colors="ffe7b4 f98369 c02d41 39152a" down />
        <Gradient id="pink" colors="ffdcc7 f67c84 8b1834 340f24" down />
        <radialGradient id="cd-light">
          <stop stopColor="#fff9af" />
          <stop offset="1" stopColor="#ffe681" stopOpacity="0" />
        </radialGradient>
        <Book id="warm" />
        <Book id="cool" cool />
        <g id="cd-studio">
          <Box />
        </g>
        <g id="cd-mini">
          <g transform="translate(16 42) scale(.84 .64)">
            <Box />
          </g>
        </g>
        <g id="cd-imac">
          <path fill="url(#cd-lip)" d="M85 86h30l3 32 9 3H73l9-3z" />
          <g transform="translate(-7 -8) scale(1.07 .98)">
            <rect x="23" y="7" width="154" height="112" rx="6" fill="#eceeef" />
            <Scenery id="imac" cool />
            <path fill="#86b5ce" d="M23 105h154v10q0 4-5 4H28q-5 0-5-4Z" />
          </g>
        </g>
        <g id="cd-phone">
          <rect
            x="68"
            y="2"
            width="64"
            height="122"
            rx="13"
            fill="url(#cd-edge)"
            stroke="#463a39"
          />
          <path stroke="#71544d" strokeWidth="1.8" d="M68 28v7m0 4v10m0 4v10m64-23v13" />
          <rect x="69" y="3" width="62" height="120" rx="12" fill="#100d12" />
          <clipPath id="cd-glass">
            <rect x="71.6" y="5.6" width="56.8" height="114.8" rx="10" />
          </clipPath>
          <g clipPath="url(#cd-glass)">
            <path d="M70 5h60v116H70Z" fill="url(#cd-coral)" />
            <ellipse
              cx="135"
              cy="54"
              rx="45"
              ry="66"
              fill="url(#cd-red)"
              transform="rotate(29 135 54)"
            />
            <ellipse
              cx="67"
              cy="102"
              rx="36"
              ry="86"
              fill="url(#cd-pink)"
              transform="rotate(28 67 102)"
            />
            <path fill="url(#cd-red)" d="M69 120Q77 55 129 46v82Z" />
            <ellipse cx="126" cy="121" rx="43" ry="48" fill="url(#cd-pink)" />
          </g>
          <rect x="90" y="9" width="20" height="5.8" rx="3" fill="#100d12" />
          <path stroke="white" strokeWidth="1.5" strokeLinecap="round" d="M91 117h18" />
        </g>
      </defs>
    </svg>
  );
}
