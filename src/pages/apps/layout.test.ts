import { layoutKey, moveCard, readLayout, reconcileLayout } from "./layout";

describe("application card layout", () => {
  const initial = { order: ["a", "b", "c", "d"], pinned: ["c"] };

  it("preserves restore positions across visually unchanged drops in either direction", () => {
    expect(moveCard(initial, "b", "order", "d")).toBe(initial);
    expect(moveCard(initial, "d", "order", "b", true)).toBe(initial);
    expect(moveCard(initial, "c", "restore").order).toEqual(initial.order);
    const visible = new Set(["a", "d"]);
    expect(moveCard(initial, "a", "order", "d", false, visible)).toBe(initial);
    const pins = { ...initial, pinned: ["a", "b", "c", "d"] };
    expect(moveCard(pins, "d", "pinned", "a", true, visible)).toBe(pins);
    expect(moveCard(pins, "d", "pinned", "a", false, visible).pinned[0]).toBe("d");
  });

  it("preserves original positions through pinning and pinned reordering", () => {
    const pinned = moveCard(initial, "b", "pinned", "c");
    expect(pinned.pinned).toEqual(["b", "c"]);
    const sorted = moveCard(pinned, "b", "pinned", "c", true);
    expect(sorted.pinned).toEqual(["c", "b"]);
    expect(moveCard(sorted, "b", "restore")).toEqual(initial);
  });

  it("supports both insertion sides, dropping out of pins and empty targets", () => {
    const sorted = moveCard(initial, "a", "order", "d", true);
    expect(sorted.order).toEqual(["b", "c", "d", "a"]);
    const released = moveCard(sorted, "c", "order", "b");
    expect(released).toEqual({ order: ["c", "b", "d", "a"], pinned: [] });
    expect(moveCard(released, "a", "pinned").pinned).toEqual(["a"]);
    expect(moveCard(initial, "d", "order", "d")).toBe(initial);
  });

  it("drops stale and duplicate ids and appends new apps in inventory order", () => {
    expect(reconcileLayout({ order: ["b", "c", "b", "a"], pinned: ["b", "b", "c"] },
      ["a", "b", "x", "y"])).toEqual({ order: ["b", "a", "x", "y"], pinned: ["b"] });
  });

  it("recovers from invalid storage", () => {
    try {
      for (const value of ["{", '{"order":[1],"pinned":[]}']) {
        localStorage.setItem(layoutKey, value);
        expect(readLayout()).toEqual({ order: [], pinned: [] });
      }
    } finally {
      localStorage.removeItem(layoutKey);
    }
  });
});
