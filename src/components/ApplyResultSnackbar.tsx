import { Banner, semiGlobal, Toast } from "@douyinfe/semi-ui-19";
import { createRoot } from "react-dom/client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  type ReactNode,
} from "react";
import type { ApplyOutcome } from "../bindings";
import i18n, { isRtlLocale } from "../i18n";
import { applyOutcomeMessages } from "../lib/format";
import { getWindowBodyContainer } from "./Primitives";

export function ApplyResultSnackbar({
  outcome,
  onClose,
}: {
  outcome: ApplyOutcome | null;
  onClose?: () => void;
}) {
  const lines = outcome ? applyOutcomeMessages(outcome) : [];
  if (lines.length === 0) return null;
  const failed = outcome ? !("Reloaded" in outcome) : false;
  return (
    <Banner
      type={failed ? "danger" : "warning"}
      fullMode={false}
      bordered
      onClose={onClose}
      description={
        <div>
          {lines.map((l) => (
            <div key={l}>{l}</div>
          ))}
        </div>
      }
    />
  );
}

type Severity = "success" | "error" | "info";

interface ApplyResultApi {
  show: (outcome: ApplyOutcome) => void;
  showError: (message: string) => void;
  showMessage: (message: string, severity: Severity) => void;
}

const ApplyResultContext = createContext<ApplyResultApi>({
  show: () => {},
  showError: () => {},
  showMessage: () => {},
});

export function useApplyResult(): ApplyResultApi {
  return useContext(ApplyResultContext);
}

export const MAX_TOAST_COUNT = 3;
export const MAX_TOAST_DURATION = 2;

const EXTRA_TOAST_OPTS: Record<string, unknown> =
  import.meta.env.MODE === "test" ? { motion: false } : {};

semiGlobal.config.createRoot = createRoot;

const ROUTA_TOAST_PATCHED = Symbol.for("routa.toast.patched");
const activeToastIds: string[] = [];

function removeActiveToastId(id: string) {
  const idx = activeToastIds.indexOf(id);
  if (idx !== -1) activeToastIds.splice(idx, 1);
}

function clampToastDuration(duration: unknown): number {
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) {
    return MAX_TOAST_DURATION;
  }
  return Math.min(duration, MAX_TOAST_DURATION);
}

function patchRoutaToast() {
  const toastObj = Toast as unknown as Record<symbol, boolean>;
  if (toastObj[ROUTA_TOAST_PATCHED]) return;
  toastObj[ROUTA_TOAST_PATCHED] = true;

  const origCreate = Toast.create.bind(Toast);
  const origClose = Toast.close.bind(Toast);
  const origDestroyAll = Toast.destroyAll.bind(Toast);

  Toast.create = ((opts) => {
    // 若容器（如 #routa-portal-root）在热更新或重挂载后被替换，Semi 内部的 wrapperId 会悬空，
    // 配置 top/bottom 等定位时会因 querySelector 返回 null 报错导致后续 Toast 全部不可见。
    const wrapperId = Toast.getWrapperId?.();
    if (wrapperId && !document.getElementById(wrapperId)) {
      activeToastIds.length = 0;
      origDestroyAll();
    }

    const rawOpts = typeof opts === "string" ? { content: opts } : { ...opts };
    const origOnClose = rawOpts.onClose;
    let createdId = rawOpts.id;

    const id = origCreate({
      direction: isRtlLocale(i18n.language) ? "rtl" : "ltr",
      ...rawOpts,
      duration: clampToastDuration(rawOpts.duration),
      onClose: () => {
        if (createdId) removeActiveToastId(createdId);
        origOnClose?.();
      },
    });
    createdId = id;

    removeActiveToastId(id);
    activeToastIds.push(id);
    while (activeToastIds.length > MAX_TOAST_COUNT) {
      const oldestId = activeToastIds.shift();
      if (oldestId) origClose(oldestId);
    }
    return id;
  }) as typeof Toast.create;

  Toast.close = ((id: string) => {
    removeActiveToastId(id);
    origClose(id);
  }) as typeof Toast.close;

  Toast.destroyAll = (() => {
    activeToastIds.length = 0;
    origDestroyAll();
  }) as typeof Toast.destroyAll;
}

export function configureRoutaToast() {
  semiGlobal.config.createRoot = createRoot;
  patchRoutaToast();
  Toast.config({
    getPopupContainer: getWindowBodyContainer,
    top: 52,
    duration: 1.8,
  });
}

export function ApplyResultProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    configureRoutaToast();
    return () => {
      Toast.destroyAll();
    };
  }, []);

  const show = useCallback((outcome: ApplyOutcome) => {
    const lines = applyOutcomeMessages(outcome);
    if (lines.length === 0) return;
    const failed = !("Reloaded" in outcome);
    const content = <span style={{ whiteSpace: "pre-line" }}>{lines.join("\n")}</span>;
    if (failed) {
      Toast.error({ content, duration: MAX_TOAST_DURATION, showClose: true, ...EXTRA_TOAST_OPTS });
    } else {
      Toast.warning({ content, duration: MAX_TOAST_DURATION, showClose: true, ...EXTRA_TOAST_OPTS });
    }
  }, []);

  const showMessage = useCallback((text: string, severity: Severity) => {
    const content = <span style={{ whiteSpace: "pre-line" }}>{text}</span>;
    if (severity === "error") {
      Toast.error({ content, duration: MAX_TOAST_DURATION, showClose: true, ...EXTRA_TOAST_OPTS });
    } else if (severity === "info") {
      Toast.info({ content, duration: MAX_TOAST_DURATION, showClose: true, ...EXTRA_TOAST_OPTS });
    } else {
      Toast.success({ content, duration: 1.8, showClose: false, ...EXTRA_TOAST_OPTS });
    }
  }, []);

  const showError = useCallback((text: string) => {
    Toast.error({
      content: <span style={{ whiteSpace: "pre-line" }}>{text}</span>,
      duration: MAX_TOAST_DURATION,
      showClose: true,
      ...EXTRA_TOAST_OPTS,
    });
  }, []);

  const api = useMemo(() => ({ show, showError, showMessage }), [show, showError, showMessage]);

  return <ApplyResultContext.Provider value={api}>{children}</ApplyResultContext.Provider>;
}
