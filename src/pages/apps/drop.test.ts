import { locateDrop, nearestSlot } from "./drop";

const slots = [
  { id: "a", rect: new DOMRect(0, 100, 100, 100) },
  { id: "b", rect: new DOMRect(112, 100, 100, 100) },
  { id: "c", rect: new DOMRect(0, 212, 100, 100) },
];

describe("app card drop positions", () => {
  it("clips the live empty order target to the viewport on all sides", () => {
    const grid = {
      scroller: document.createElement("div"), scroll: 0, startY: 180,
      bounds: new DOMRect(20, 100, 200, 100), zones: [],
    };
    const empty = new DOMRect(10, 90, 220, 120);
    const at = (x: number, y: number) => locateDrop(grid, x, y, false, undefined, false, empty).drop;
    expect(at(100, 195)).toEqual({ area: "order" });
    expect(at(19, 150)).toBeUndefined();
    expect(at(221, 150)).toBeUndefined();
    expect(at(100, 99)).toBeUndefined();
    expect(at(100, 201)).toBeUndefined();
  });

  it("keeps an added row and the shifted order slots aligned while scrolling", () => {
    const grid = {
      scroller: document.createElement("div"), scroll: 0, startY: 250,
      bounds: new DOMRect(0, 0, 212, 600),
      zones: [
        { area: "pinned" as const, slots: slots.slice(0, 2), rect: new DOMRect(0, 80, 212, 120), growth: 112 },
        { area: "order" as const, slots: slots.slice(2), rect: new DOMRect(0, 212, 212, 100) },
      ],
    };
    const at = (y: number) => locateDrop(grid, 25, y, false, undefined, false).drop;
    expect(at(240)).toEqual({ area: "pinned", target: "b", after: true });
    expect(at(360)).toEqual({ area: "order", target: "c", after: false });
    grid.scroller.scrollTop = 100;
    expect(at(140)?.area).toBe("pinned");
    expect(at(260)?.target).toBe("c");
  });
  it("resolves both sides of a gap, adjacent rows, trailing space and RTL", () => {
    expect(nearestSlot(slots, 102, 140, false)).toEqual({ target: "a", after: true });
    expect(nearestSlot(slots, 110, 140, false)).toEqual({ target: "b", after: false });
    expect(nearestSlot(slots, 25, 205, false)).toEqual({ target: "a", after: false });
    expect(nearestSlot(slots, 25, 207, false)).toEqual({ target: "c", after: false });
    expect(nearestSlot(slots, 205, 270, false)).toEqual({ target: "c", after: true });
    expect(nearestSlot(slots, 110, 140, true)).toEqual({ target: "b", after: true });
    expect(nearestSlot([], 0, 0, false)).toEqual({});
  });

  it("separates the shortcut from row one and uses hysteresis near the top", () => {
    const grid = {
      scroller: document.createElement("div"), scroll: 0, startY: 300,
      bounds: new DOMRect(0, 100, 212, 400),
      zones: [{ area: "order" as const, slots, rect: new DOMRect(0, 100, 212, 212) }],
    };
    const pin = new DOMRect(0, 19, 212, 80);
    const at = (y: number, near = false) => locateDrop(grid, 25, y, false, pin, near);
    expect(at(230).near).toBe(false);
    expect(at(155).near).toBe(true);
    expect(at(190, true).near).toBe(true);
    expect(at(210, true).near).toBe(false);
    expect(at(100).drop?.target).toBe("a");
    expect(at(98).shortcut).toBe(true);
    expect(at(400).drop).toBeUndefined();
    grid.startY = 140;
    expect(at(140).near).toBe(false);
  });

  it("offers quick pinning only after the existing pinned area scrolls out", () => {
    const grid = {
      scroller: document.createElement("div"), scroll: 0, startY: 350,
      bounds: new DOMRect(0, 100, 212, 400),
      zones: [{ area: "pinned" as const, slots, rect: new DOMRect(0, 100, 212, 212) }],
    };
    const at = () => locateDrop(grid, 25, 60, false, new DOMRect(0, 19, 212, 80), false);
    expect(at().drop).toBeUndefined();
    grid.scroller.scrollTop = 215;
    expect(at().shortcut).toBe(true);
  });
});
