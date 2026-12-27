// Where the map puts its devices, lines and numbers.
interface Point {
  x: number;
  y: number;
}
interface Size {
  width: number;
  height: number;
}
const RING = [
  [0.5, 0.5],
  [0, 0.2],
  [1, 0.2],
  [0.5, 1],
  [0.5, 0],
  [0, 0.8],
  [1, 0.8],
];
const SPOTS: Record<number, number[][]> = {
  1: [[0.5, 0.5]],
  2: [
    [0.08, 0.5],
    [0.92, 0.5],
  ],
  3: [
    [0.5, 0],
    [0, 1],
    [1, 1],
  ],
  4: [
    [0.5, 0],
    [0, 0.5],
    [1, 0.5],
    [0.5, 1],
  ],
};

/** Up to four devices keep their place; with more, the selected one takes the middle. */
export function layout(count: number, selected: number, size: Size, narrow: boolean) {
  const star = count > 4;
  const compact = narrow || size.width < 600;
  const node: Size = compact
    ? {
        width: Math.min(narrow && star ? 104 : 116, size.width * 0.31),
        height: star ? 96 : 104,
      }
    : { width: Math.min(164, Math.max(120, size.width * 0.2)), height: star ? 122 : 138 };
  let spots = SPOTS[count] || RING.slice(0, count);
  if (count > RING.length)
    spots = [
      [0.5, 0.5],
      ...Array.from({ length: count - 1 }, (_, index) => {
        const angle = (index / (count - 1)) * 2 * Math.PI - Math.PI / 2;
        return [0.5 + Math.cos(angle) / 2, 0.5 + Math.sin(angle) / 2];
      }),
    ];
  if (star) {
    spots = [...spots];
    [spots[0], spots[selected]] = [spots[selected], spots[0]];
  }
  const pad = compact ? 9 : Math.min(32, size.width * 0.039);
  const left = node.width / 2 + pad;
  const top = node.height / 2 + pad;
  const points = spots.map(([x, y]) => ({
    x: left + x * Math.max(0, size.width - 2 * left),
    y: top + y * Math.max(0, size.height - 2 * top),
  }));
  return { node, points };
}

interface Link {
  from: string;
  to: string;
  /** Places in `points`. */
  a: number;
  b: number;
  /** The other direction is on too, so each bends its own way. */
  both: boolean;
}
export function routes(links: Link[], points: Point[], node: Size, narrow: boolean) {
  const halfWidth = node.width / 2;
  const halfHeight = node.height / 2;
  const lines = links.flatMap(({ from, to, a, b, both }) => {
    const [p, q] = [points[a], points[b]];
    if (!p || !q) return [];
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const length = Math.hypot(dx, dy) || 1;
    const across = { x: -dy / length, y: dx / length };
    const bend = both ? (narrow ? 29 : 37) : 0;
    const tip = both ? Math.min(15, halfWidth * 0.28) : 0;
    const at = (part: number, off: number): Point => ({
      x: p.x + part * dx + across.x * off,
      y: p.y + part * dy + across.y * off,
    });
    // How far along the line leaves the edge of the box it starts from.
    const exit = (way: number) =>
      Math.min(
        0.48,
        dx ? (halfWidth + 2 - way * Math.sign(dx) * across.x * tip) / Math.abs(dx) : 1,
        dy ? (halfHeight + 2 - way * Math.sign(dy) * across.y * tip) / Math.abs(dy) : 1
      );
    const start = at(exit(1), tip);
    const end = at(1 - exit(-1), tip);
    const pull = at(0.5, 2 * bend - tip);
    const along = (t: number): Point => ({
      x: (1 - t) ** 2 * start.x + 2 * t * (1 - t) * pull.x + t ** 2 * end.x,
      y: (1 - t) ** 2 * start.y + 2 * t * (1 - t) * pull.y + t ** 2 * end.y,
    });
    return [
      {
        from,
        to,
        along,
        angle: (Math.atan2(dy, dx) * 180) / Math.PI,
        path: `M${start.x} ${start.y}Q${pull.x} ${pull.y} ${end.x} ${end.y}`,
      },
    ];
  });
  // Each number sits on its own line, near the middle, clear of the boxes, the
  // other numbers and, where there's room, the other lines.
  const used: Point[] = [];
  const close = (at: Point, other: Point, x: number, y: number) =>
    Math.abs(at.x - other.x) < x && Math.abs(at.y - other.y) < y;
  return lines.map(({ along, ...line }, index) => {
    const spots = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82].map(along);
    const free = spots.filter(
      (at) =>
        !points.some((point) => close(at, point, halfWidth + 22, halfHeight + 16)) &&
        !used.some((chip) => close(at, chip, 60, 34))
    );
    const alone = (at: Point) =>
      !lines.some(
        (other, place) =>
          place !== index &&
          Array.from({ length: 25 }, (_, step) => other.along(step / 24)).some((point) =>
            close(at, point, 30, 17)
          )
      );
    const chip = free.find(alone) || free[0] || spots[0];
    used.push(chip);
    return { ...line, chip };
  });
}
