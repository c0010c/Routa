import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  DndContext, DragOverlay, PointerSensor, useDndContext, useDraggable, useDroppable,
  useDndMonitor, useSensor, useSensors, type CollisionDetection, type DragEndEvent,
} from "@dnd-kit/core";
import { IconHandle, IconPin } from "@douyinfe/semi-icons";
import { Button, Space, Toast, Tooltip, Typography } from "@douyinfe/semi-ui-19";
import { useTranslation } from "react-i18next";
import { isRtlLocale } from "../../i18n";
import { layoutKey, moveCard, readLayout, reconcileLayout, type AppLayout } from "./layout";
import { locateDrop, measureGrid, type Area, type Drop } from "./drop";
import { CardGlow } from "./variants";
import type { CardProps } from "./shared";
import "./AppCardGrid.css";

function PinTarget({ host }: { host: HTMLDivElement | null }) {
  const { t } = useTranslation("apps");
  const { active, collisions } = useDndContext();
  const { setNodeRef } = useDroppable({ id: 0 });
  const hit = collisions?.[0]?.data;
  if (!host || !active) return null;
  return createPortal(
    <div ref={setNodeRef} className="app-pin-target" data-empty-area="pinned"
      data-over={!!hit?.shortcut} style={{ visibility: hit?.near ? "visible" : "hidden" }}>
      <IconPin size="large" />
      {t(hit?.shortcut ? "card.releasePin" : "card.dragPin")}
    </div>, host,
  );
}

const Tile = memo(function Tile({ card, pinned, disabled, previous, next, save }: {
  card: CardProps; pinned: boolean; disabled: boolean; previous?: string; next?: string;
  save: (id: string, destination: Area | "restore", target?: string, after?: boolean) => void;
}) {
  const { t } = useTranslation("apps");
  const id = card.app.id;
  const { setNodeRef, setActivatorNodeRef, listeners, isDragging } = useDraggable({ id, disabled });
  const label = t("card.drag", { name: card.app.name });
  const content = useMemo(() => {
    const handle = (
      <span ref={setActivatorNodeRef} {...listeners} aria-disabled={disabled} tabIndex={-1}
        className="app-grip" aria-label={label} title={disabled ? undefined : label}>
        <IconHandle />
      </span>
    );
    const area = pinned ? "pinned" : "order";
    return <CardGlow {...card} pinned={pinned} onPin={() => save(id, pinned ? "restore" : "pinned")}
      onEarlier={!disabled && previous ? () => save(id, area, previous) : undefined}
      onLater={!disabled && next ? () => save(id, area, next, true) : undefined}
      dragHandle={disabled
      ? <Tooltip content={t("card.dragDisabled")}>{handle}</Tooltip> : handle} />;
  }, [card, pinned, id, previous, next, save, disabled, setActivatorNodeRef, listeners, label, t]);
  return (
    <div className="app-tile" data-slot={id} data-moving={isDragging}>
      <div ref={setNodeRef} style={{ height: "100%" }}>{content}</div>
    </div>
  );
});

function FloatingCard({ cards }: { cards: Map<string, CardProps> }) {
  const { active } = useDndContext();
  const card = active && cards.get(String(active.id));
  const copy = useMemo(() => card && (
    <div inert className="app-floating-card">
      <CardGlow {...card} dragHandle={<span className="app-grip"><IconHandle /></span>} />
    </div>
  ), [card]);
  return createPortal(
    <DragOverlay dropAnimation={null} transition="none" style={{ pointerEvents: "none", willChange: "transform" }}>
      {copy}
    </DragOverlay>,
    document.body,
  );
}
function Preview({ render }: {
  render: (id: string | null, drop?: Drop) => ReactNode;
}) {
  const { active, collisions } = useDndContext();
  const hit = collisions?.[0]?.data;
  const drop: Drop | undefined = hit?.shortcut ? undefined : hit?.drop;
  const id = active ? String(active.id) : null;
  const root = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, { left: number; top: number }>());
  const release = useRef<{ id: string; left: number; top: number; duration: number } | null>(null);
  function finish({ active, collisions }: DragEndEvent, cancelled: boolean) {
    const rect = active.rect.current.translated;
    if (!rect) return;
    release.current = {
      id: String(active.id), left: rect.left, top: rect.top,
      duration: cancelled || !collisions?.[0]?.data?.drop ? 140 : 120,
    };
  }
  useDndMonitor({
    onDragEnd: event => finish(event, false),
    onDragCancel: event => finish(event, true),
  });
  const { area, target, after } = drop ?? {};
  // Pointer motion inside a single insertion slot only updates the overlay.
  const children = useMemo(() => render(id, area && { area, target, after }), [render, id, area, target, after]);

  useLayoutEffect(() => {
    const landing = release.current;
    release.current = null;
    if ((!id && !landing) || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      positions.current.clear();
      return;
    }
    const next = new Map<string, { left: number; top: number }>();
    // Relative positions exclude scrolling. The overlay uses viewport coordinates.
    const origin = root.current!.getBoundingClientRect();
    for (const node of root.current!.querySelectorAll<HTMLElement>("[data-slot]")) {
      const key = node.dataset.slot!;
      const rect = node.getBoundingClientRect();
      const pos = { left: rect.left - origin.left, top: rect.top - origin.top };
      if (id) next.set(key, pos);
      const landingHere = landing?.id === key;
      const old = landingHere ? landing : positions.current.get(key);
      if (!old || key === id) continue;
      const dx = old.left - (landingHere ? rect.left : pos.left);
      const dy = old.top - (landingHere ? rect.top : pos.top);
      if (dx || dy) node.firstElementChild?.animate?.([
        { transform: `translate(${dx}px,${dy}px)` }, { transform: "none" },
      ], { duration: landing?.duration ?? 160, easing: "ease-out" });
    }
    positions.current = next;
  }, [children, id]);

  return <div ref={root} className="app-card-areas" data-dragging={!!id}>{children}</div>;
}

function EmptyOrder({ children }: { children: ReactNode }) {
  const { t } = useTranslation("apps");
  const { setNodeRef } = useDroppable({ id: 1 });
  return <div ref={setNodeRef}>{children ?? <div className="app-drop-empty">{t("card.unpin")}</div>}</div>;
}

export function AppCardGrid({ cards, ids, filtered, pinHost }: {
  cards: CardProps[]; ids: string[]; filtered: boolean; pinHost: HTMLDivElement | null;
}) {
  const { t, i18n } = useTranslation("apps");
  const [saved, setSaved] = useState(readLayout);
  const layout = reconcileLayout(saved, ids);
  const byId = new Map(cards.map(card => [card.app.id, card]));
  const sensors = useSensors(useSensor(PointerSensor));
  const grid = useRef<ReturnType<typeof measureGrid> | null>(null);
  const near = useRef(false);
  const undo = useRef<string | null>(null);

  function dismissUndo() {
    if (undo.current !== null) Toast.close(undo.current);
    undo.current = null;
  }
  useEffect(() => dismissUndo, []);

  function write(next: AppLayout) {
    try {
      localStorage.setItem(layoutKey, JSON.stringify(next));
      setSaved(next);
      return true;
    } catch {
      Toast.warning(t("card.saveFailed"));
      return false;
    }
  }

  function save(id: string, destination: Area | "restore", target?: string, after?: boolean) {
    const next = moveCard(layout, id, destination, target, after, byId);
    if (next === layout || JSON.stringify(next) === JSON.stringify(layout)) return;
    dismissUndo();
    if (!write(next) || next.pinned.includes(id) === layout.pinned.includes(id)) return;
    const message = destination === "restore" ? "card.restored"
      : destination === "pinned" ? "card.didPin" : "card.unpinnedMoved";
    const toast = Toast.success({
      duration: 4,
      content: (
        <Space>
          {t(message, { name: byId.get(id)!.app.name })}
          <Button size="small" theme="borderless" onClick={() => {
            if (undo.current !== toast) return;
            dismissUndo();
            write(layout);
          }}>{t("card.undo")}</Button>
        </Space>
      ),
    });
    undo.current = toast;
  }

  const detect: CollisionDetection = ({ pointerCoordinates: point, active, droppableRects }) => {
    if (!point || !grid.current || filtered) return [];
    const pin = layout.pinned.includes(String(active.id)) ? undefined : droppableRects.get(0);
    const hit = locateDrop(grid.current, point.x, point.y, isRtlLocale(i18n.language), pin, near.current, droppableRects.get(1));
    near.current = hit.near;
    if (!hit.drop && !hit.near) return [];
    return [{ id: hit.drop?.target ?? (hit.drop?.area === "order" ? 1 : 0), data: hit }];
  };

  function render(id: string | null, drop?: Drop) {
    const preview = id && drop ? moveCard(layout, id, drop.area, drop.target, drop.after, byId) : layout;
    const pinned = new Set(preview.pinned);
    function area(key: Area) {
      const top = key === "pinned";
      const shown = preview[key].filter(item => byId.has(item) && (top || !pinned.has(item)));
      const original = grid.current?.zones.find(zone => zone.area === key);
      if (!shown.length && !(id && top && original)) return null;
      const reserve = id && original && (top || original.growth);
      return (
        <div data-area={key} style={{ minHeight: reserve ? original.rect.height + (original.growth ?? 0) : undefined }}
          ref={node => {
            // Keep added rows until release so leaving one cannot move the next zone under the pointer.
            if (!node || !original || drop?.area !== key || shown.length <= original.slots.length) return;
            original.growth = Math.max(original.growth ?? 0, node.getBoundingClientRect().height - original.rect.height);
          }}>
          {top && (
            <Space spacing={8} style={{ marginBottom: 8 }}>
              <IconPin style={{ color: "var(--semi-color-primary)" }} />
              <Typography.Text strong>{t("card.pinned")}</Typography.Text>
              <Typography.Text size="small" type="tertiary">{shown.length}</Typography.Text>
            </Space>
          )}
          <div className="app-card-grid">
            {shown.map((item, index) => (
              <Tile key={item} card={byId.get(item)!} pinned={top} disabled={filtered}
                previous={shown[index - 1]} next={shown[index + 1]} save={save} />
            ))}
          </div>
        </div>
      );
    }
    const allPinned = id && cards.every(card => layout.pinned.includes(card.app.id));
    return <>{area("pinned")}{allPinned ? <EmptyOrder>{area("order")}</EmptyOrder> : area("order")}</>;
  }

  return (
    <DndContext sensors={sensors} collisionDetection={detect}
      onDragStart={({ activatorEvent }) => {
        const root = (activatorEvent.target as HTMLElement).closest<HTMLElement>(".app-card-areas");
        near.current = false;
        grid.current = root && measureGrid(root, (activatorEvent as PointerEvent).clientY);
      }}
      onDragCancel={() => { grid.current = null; }}
      onDragEnd={({ active, collisions, delta }) => {
        grid.current = null;
        const id = String(active.id);
        const drop: Drop | undefined = collisions?.[0]?.data?.drop;
        if (!drop || filtered || !byId.has(id) || Math.hypot(delta.x, delta.y) < 2) return;
        save(id, drop.area, drop.target, drop.after);
      }}
    >
      <Preview render={render} />
      <PinTarget host={pinHost} />
      <FloatingCard cards={byId} />
    </DndContext>
  );
}
