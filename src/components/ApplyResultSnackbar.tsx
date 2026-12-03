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

const EXTRA_TOAST_OPTS: Record<string, unknown> =
  import.meta.env.MODE === "test" ? { motion: false } : {};

semiGlobal.config.createRoot = createRoot;

export function configureRoutaToast() {
  semiGlobal.config.createRoot = createRoot;
  Toast.config({
    getPopupContainer: getWindowBodyContainer,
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
      Toast.error({ content, duration: 0, showClose: true, ...EXTRA_TOAST_OPTS });
    } else {
      Toast.warning({ content, duration: 5, showClose: true, ...EXTRA_TOAST_OPTS });
    }
  }, []);

  const showMessage = useCallback((text: string, severity: Severity) => {
    const content = <span style={{ whiteSpace: "pre-line" }}>{text}</span>;
    if (severity === "error") {
      Toast.error({ content, duration: 0, showClose: true, ...EXTRA_TOAST_OPTS });
    } else if (severity === "info") {
      Toast.info({ content, duration: 10, showClose: true, ...EXTRA_TOAST_OPTS });
    } else {
      Toast.success({ content, duration: 1.8, showClose: false, ...EXTRA_TOAST_OPTS });
    }
  }, []);

  const showError = useCallback((text: string) => {
    Toast.error({
      content: <span style={{ whiteSpace: "pre-line" }}>{text}</span>,
      duration: 0,
      showClose: true,
      ...EXTRA_TOAST_OPTS,
    });
  }, []);

  const api = useMemo(() => ({ show, showError, showMessage }), [show, showError, showMessage]);

  return <ApplyResultContext.Provider value={api}>{children}</ApplyResultContext.Provider>;
}
