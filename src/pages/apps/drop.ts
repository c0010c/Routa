export type Area = "pinned" | "order";
export type Slot = { id: string; rect: DOMRect };
export type Drop = { area: Area; target?: string; after?: boolean };

// Measure the original slots once. Animated or reordered cards must never
// change the destination under a stationary pointer.
export function nearestSlot(slots: Slot[], x: number, y: number, rtl: boolean) {
  let best: Slot | undefined;
  let rowDistance = Infinity;
  let columnDistance = Infinity;
  for (const slot of slots) {
    const r = slot.rect;
    const dx = Math.max(r.left - x, 0, x - r.right);
    const dy = Math.max(r.top - y, 0, y - r.bottom);
    // A short last row owns its trailing whitespace, even if a card
    // one row above is closer in absolute distance.
    if (dy < rowDistance || (dy === rowDistance && dx < columnDistance)) {
      rowDistance = dy;
      columnDistance = dx;
      best = slot;
      if (!dx && !dy) break;
    }
  }
  if (!best) return {};
  const { left, width } = best.rect;
  return { target: best.id, after: (x > left + width / 2) !== rtl };
}

type Grid = {
  zones: { area: Area; rect: DOMRect; slots: Slot[]; growth?: number }[];
  scroller: HTMLElement;
  scroll: number;
  bounds: DOMRect;
  startY: number;
};

export function measureGrid(root: HTMLElement, startY: number): Grid {
  let scroller = root.parentElement!;
  while (scroller.parentElement && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) {
    scroller = scroller.parentElement;
  }
  const zones = Array.from(root.querySelectorAll<HTMLElement>("[data-area]"), node => ({
    area: node.dataset.area as Area,
    growth: 0,
    rect: node.getBoundingClientRect(),
    slots: Array.from(node.querySelectorAll<HTMLElement>("[data-slot]"), tile => ({
      id: tile.dataset.slot!, rect: tile.getBoundingClientRect(),
    })),
  }));
  return { zones, scroller, scroll: scroller.scrollTop, bounds: scroller.getBoundingClientRect(), startY };
}

type Bounds = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

export function locateDrop(
  grid: Grid, x: number, y: number, rtl: boolean,
  pin: Bounds | undefined,
  wasNear: boolean,
  emptyOrder?: Bounds,
): { drop?: Drop; near: boolean; shortcut?: boolean } {
  const { bounds, zones, startY } = grid;
  const offset = grid.scroller.scrollTop - grid.scroll;
  const py = y + offset;
  const top = zones.find(zone => zone.area === "pinned");
  const shift = top?.growth ?? 0;
  const eligible = pin && (!top || top.rect.bottom + shift - offset <= bounds.top)
    && x >= pin.left && x <= pin.right && y >= pin.top;
  if (eligible && y <= pin.bottom) return { near: true, shortcut: true, drop: { area: "pinned" } };
  const near = !!eligible && y < pin.bottom + (wasNear ? 100 : 60) && (wasNear || y < startY - 6);
  if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return { near };
  for (const { area, rect, slots, growth = 0 } of zones) {
    const localY = area === "order" ? py - shift : py;
    if (x < rect.left || x > rect.right || localY < rect.top || localY > rect.bottom + growth) continue;
    // The extra row has no original slots. It is the insertion point after the last visible card.
    const position = localY > rect.bottom
      ? { target: slots[slots.length - 1]?.id, after: true }
      : nearestSlot(slots, x, localY, rtl);
    return { near, drop: { area, ...position } };
  }
  // The live empty target can extend beyond the scroller. Only its visible part accepts drops.
  if (emptyOrder && x >= emptyOrder.left && x <= emptyOrder.right
    && y >= emptyOrder.top && y <= emptyOrder.bottom) {
    return { near, drop: { area: "order" } };
  }
  return { near };
}
