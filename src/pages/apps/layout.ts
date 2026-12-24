export const layoutKey = "routa.apps.layout.v1";

export interface AppLayout {
  order: string[];
  pinned: string[];
}

export function readLayout(): AppLayout {
  try {
    const data = JSON.parse(localStorage.getItem(layoutKey) ?? "null");
    const ids = (value: unknown): value is string[] =>
      Array.isArray(value) && value.every(id => typeof id === "string");
    if (ids(data?.order) && ids(data?.pinned)) return data;
  } catch {
    // A missing or unreadable preference must never block the apps page.
  }
  return { order: [], pinned: [] };
}

// Reconcile against the full inventory, never the current search results.
export function reconcileLayout(saved: AppLayout, ids: string[]): AppLayout {
  const known = new Set(ids);
  return {
    order: [...new Set([...saved.order, ...ids])].filter(id => known.has(id)),
    pinned: [...new Set(saved.pinned)].filter(id => known.has(id)),
  };
}

export function moveCard(
  layout: AppLayout,
  id: string,
  destination: "pinned" | "order" | "restore",
  target?: string,
  after = false,
  visible?: { has(id: string): boolean },
): AppLayout {
  if (target === id || !layout.order.includes(id)) return layout;
  // Pinning only changes the overlay list. Unpinning reveals the original slot.
  const next = { order: layout.order, pinned: layout.pinned.filter(item => item !== id) };
  if (destination === "restore") return next;
  const list = next[destination].filter(item => item !== id);
  const index = target === undefined ? list.length : list.indexOf(target);
  if (index < 0) return layout;
  list.splice(index + Number(after), 0, id);
  // A move across only invisible cards must not change their restore positions.
  if (layout.pinned.includes(id) === (destination === "pinned")) {
    const pinned = new Set(layout.pinned);
    const shown = (item: string) =>
      (!visible || visible.has(item)) && (destination === "pinned" || !pinned.has(item));
    const before = layout[destination].filter(shown);
    if (list.filter(shown).every((item, i) => item === before[i])) return layout;
  }
  next[destination] = list;
  return next;
}
