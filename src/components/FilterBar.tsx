import {
  useCallback,
  useEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import { Button, Card, Empty, Input, Radio, RadioGroup } from "@douyinfe/semi-ui-19";
import { IconClose, IconSearch } from "@douyinfe/semi-icons";
import type { DesktopPlatform } from "../bindings";
import { detectDesktopPlatform } from "../lib/processRule";

export interface FilterSegmentOption {
  value: string;
  label: string;
}

/** Normalizes Windows `\` and Unix `/` path separators and folds case for cross-platform process search. */
export function normalizeSearchPath(text: string): string {
  return text.replace(/\\/g, "/").toLowerCase();
}

function isElementVisible(el: HTMLElement): boolean {
  let cur: HTMLElement | null = el;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (cur.getAttribute("aria-hidden") === "true") return false;
    const style = window.getComputedStyle(cur);
    if (style.display === "none" || style.visibility === "hidden") return false;
    cur = cur.parentElement;
  }
  return true;
}

function getOverlayZIndex(el: HTMLElement): number {
  let best: number | null = null;
  let cur: HTMLElement | null = el;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const raw = cur.style.zIndex || window.getComputedStyle(cur).zIndex;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isNaN(parsed)) {
      best = best === null ? parsed : Math.max(best, parsed);
    }
    cur = cur.parentElement;
  }
  return best ?? 1000;
}

const EXITING_OVERLAY_SELECTOR =
  '.semi-modal-content-animate-hide, .semi-modal-mask-animate-hide, [class*="semi-sidesheet-animation-content_hide"], [class*="semi-sidesheet-animation-mask_hide"]';

function isOverlayExiting(overlayRoot: HTMLElement): boolean {
  if (overlayRoot.matches(EXITING_OVERLAY_SELECTOR)) return true;
  if (overlayRoot.closest(EXITING_OVERLAY_SELECTOR)) return true;
  if (overlayRoot.querySelector(EXITING_OVERLAY_SELECTOR)) return true;
  return false;
}

/**
 * Finds the topmost visible (non-exiting) Modal or SideSheet overlay in the document.
 * When any overlay is visible, only a FilterBar mounted inside that topmost overlay may capture Ctrl/⌘+F.
 */
function getTopmostVisibleOverlay(): HTMLElement | null {
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>('.semi-modal-wrap, .semi-sidesheet, [role="dialog"]'),
  );
  const roots: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  for (const el of candidates) {
    if (!isElementVisible(el)) continue;
    const root = el.closest<HTMLElement>(".semi-modal-wrap, .semi-sidesheet") ?? el;
    if (!isElementVisible(root) || isOverlayExiting(root) || seen.has(root)) continue;
    seen.add(root);
    roots.push(root);
  }
  if (roots.length === 0) return null;

  let topmost = roots[0];
  let topmostZ = getOverlayZIndex(topmost);
  for (let i = 1; i < roots.length; i += 1) {
    const candidate = roots[i];
    const z = getOverlayZIndex(candidate);
    if (z >= topmostZ) {
      topmost = candidate;
      topmostZ = z;
    }
  }
  return topmost;
}

/**
 * Unified toolbar filter bar built 100% on Semi Design native components:
 * - Left group: `<Input composition showClear />` + contextual Reset (`<IconClose />`)
 * - Right group: optional `<RadioGroup type="button">` status segments and/or `rightControls`
 * - Optional `secondRow` slot for single-row collapsible group tabs
 */
export function FilterBar({
  search,
  onSearchChange,
  placeholder,
  inputRef: externalInputRef,
  platform,
  enableShortcut = true,
  segments,
  activeSegment = "all",
  segmentAriaLabel,
  onSegmentChange,
  hasExtraActiveFilter = false,
  resetLabel,
  onReset,
  rightControls,
  secondRow,
  searchMaxWidth,
}: {
  search: string;
  onSearchChange: (val: string) => void;
  placeholder: string;
  inputRef?: Ref<HTMLInputElement>;
  platform?: DesktopPlatform;
  enableShortcut?: boolean;
  segments?: FilterSegmentOption[];
  activeSegment?: string;
  segmentAriaLabel?: string;
  onSegmentChange?: (val: string) => void;
  hasExtraActiveFilter?: boolean;
  resetLabel?: string;
  onReset?: () => void;
  rightControls?: ReactNode;
  secondRow?: ReactNode;
  searchMaxWidth?: number;
}) {
  const { t } = useTranslation("common");
  const rootRef = useRef<HTMLDivElement>(null);
  const internalInputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef(false);
  const justEndedCompositionRef = useRef(false);
  const compositionResetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (compositionResetTimerRef.current !== null) {
        window.clearTimeout(compositionResetTimerRef.current);
      }
    };
  }, []);

  const setInputRef = useCallback(
    (node: HTMLInputElement | null) => {
      internalInputRef.current = node;
      if (!externalInputRef) return;
      if (typeof externalInputRef === "function") {
        externalInputRef(node);
      } else {
        (externalInputRef as { current: HTMLInputElement | null }).current = node;
      }
    },
    [externalInputRef],
  );

  const resolvedPlatform = detectDesktopPlatform(platform);

  useEffect(() => {
    if (!enableShortcut) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const isFind =
        resolvedPlatform === "macos"
          ? e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "f"
          : e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "f";
      if (!isFind) return;

      const rootEl = rootRef.current;
      if (!rootEl || !isElementVisible(rootEl)) return;

      const enclosingOverlay = rootEl.closest<HTMLElement>(
        '.semi-modal-wrap, .semi-sidesheet, [role="dialog"]',
      );
      if (enclosingOverlay && isOverlayExiting(enclosingOverlay)) return;

      const topOverlay = getTopmostVisibleOverlay();
      if (topOverlay && !topOverlay.contains(rootEl)) {
        return;
      }

      e.preventDefault();
      internalInputRef.current?.focus();
      internalInputRef.current?.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enableShortcut, resolvedPlatform]);

  const hasSegments = Boolean(segments && segments.length > 0 && onSegmentChange);
  const resolvedSearchMaxWidth = searchMaxWidth ?? (hasSegments ? 290 : 380);
  const isFiltered =
    Boolean(search.trim()) || activeSegment !== "all" || hasExtraActiveFilter;

  return (
    <div ref={rootRef} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          minHeight: 32,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flex: "1 1 220px",
            minWidth: 0,
          }}
        >
          <Input
            ref={setInputRef}
            prefix={<IconSearch />}
            placeholder={placeholder}
            aria-keyshortcuts={resolvedPlatform === "macos" ? "Meta+F" : "Control+F"}
            value={search}
            onChange={onSearchChange}
            showClear
            composition
            onCompositionStart={() => {
              if (compositionResetTimerRef.current !== null) {
                window.clearTimeout(compositionResetTimerRef.current);
                compositionResetTimerRef.current = null;
              }
              isComposingRef.current = true;
              justEndedCompositionRef.current = false;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
              justEndedCompositionRef.current = true;
              if (compositionResetTimerRef.current !== null) {
                window.clearTimeout(compositionResetTimerRef.current);
              }
              compositionResetTimerRef.current = window.setTimeout(() => {
                justEndedCompositionRef.current = false;
                compositionResetTimerRef.current = null;
              }, 0);
            }}
            onKeyDown={(e) => {
              const isEsc = e.key === "Escape" || e.keyCode === 27;
              // Guard against macOS WKWebView & Linux WebKitGTK (Fcitx5/IBus) IME candidate cancellation via Esc,
              // including engines that fire compositionend right before keydown(Escape) in the same keystroke.
              if (
                isComposingRef.current ||
                justEndedCompositionRef.current ||
                e.nativeEvent.isComposing ||
                e.keyCode === 229
              ) {
                justEndedCompositionRef.current = false;
                if (isEsc) e.stopPropagation();
                return;
              }
              if (isEsc && (search || e.currentTarget.value)) {
                e.stopPropagation();
                onSearchChange("");
              }
            }}
            style={{ flex: "1 1 160px", maxWidth: resolvedSearchMaxWidth }}
          />

          {isFiltered && onReset && (
            <Button
              theme="borderless"
              type="tertiary"
              icon={<IconClose size="small" aria-hidden />}
              onClick={onReset}
              style={{ flexShrink: 0, padding: "0 8px", fontWeight: 400 }}
            >
              {resetLabel ?? t("actions.reset")}
            </Button>
          )}
        </div>

        {(hasSegments || rightControls) && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexShrink: 0,
              flexWrap: "wrap",
            }}
          >
            {hasSegments && segments && onSegmentChange && (
              <RadioGroup
                type="button"
                value={activeSegment}
                aria-label={segmentAriaLabel}
                onChange={(e) => onSegmentChange(String(e.target.value))}
              >
                {segments.map((seg) => (
                  <Radio key={seg.value} value={seg.value}>
                    <span className="tabular-nums">{seg.label}</span>
                  </Radio>
                ))}
              </RadioGroup>
            )}
            {rightControls}
          </div>
        )}
      </div>

      {secondRow}
    </div>
  );
}

/**
 * Unified empty state container supporting both bordered Card surfaces (AppsPage, SchemePipeline)
 * and borderless scroll-filling surfaces (NodesPage, NodePickerModal, ListenersPage, SubscriptionsPage).
 */
export function FilterEmptyState({
  bordered = false,
  description,
  isFiltered = false,
  clearText,
  onClearFilters,
  primaryAction,
  style,
}: {
  bordered?: boolean;
  description: ReactNode;
  isFiltered?: boolean;
  clearText?: string;
  onClearFilters?: () => void;
  primaryAction?: ReactNode;
  style?: CSSProperties;
}) {
  const { t } = useTranslation("common");

  const actionNode =
    isFiltered && onClearFilters ? (
      <Button size="small" onClick={onClearFilters}>
        {clearText ?? t("actions.reset")}
      </Button>
    ) : (
      primaryAction
    );

  if (bordered) {
    return (
      <Card
        bordered
        style={{ borderRadius: "var(--semi-border-radius-large)" }}
        bodyStyle={{
          minHeight: 260,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          ...style,
        }}
      >
        <Empty description={description} />
        {actionNode}
      </Card>
    );
  }

  return (
    <div
      style={{
        minHeight: 260,
        height: "100%",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 12,
        ...style,
      }}
    >
      <Empty description={description} />
      {actionNode}
    </div>
  );
}
