import { Banner } from "@douyinfe/semi-ui-19";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { ApplyOutcome } from "../bindings";
import { applyOutcomeMessages } from "../lib/format";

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
    <div
      style={{
        position: "fixed",
        bottom: 20,
        right: 20,
        zIndex: 1200,
        maxWidth: 460,
        boxShadow: "0 8px 24px rgba(11, 27, 51, 0.14)",
        borderRadius: 10,
        overflow: "hidden",
      }}
    >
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
    </div>
  );
}

type Severity = "success" | "error" | "info";

const AUTO_HIDE: Record<Severity, number | null> = { success: 4000, info: 10000, error: null };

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

export function ApplyResultProvider({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<
    | { kind: "apply"; outcome: ApplyOutcome }
    | { kind: "message"; text: string; severity: Severity }
    | null
  >(null);

  useEffect(() => {
    if (!notice || notice.kind !== "message") return;
    const ms = AUTO_HIDE[notice.severity];
    if (!ms) return;
    const timer = window.setTimeout(() => setNotice(null), ms);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const show = useCallback((outcome: ApplyOutcome) => {
    setNotice(applyOutcomeMessages(outcome).length > 0 ? { kind: "apply", outcome } : null);
  }, []);
  const showMessage = useCallback(
    (text: string, severity: Severity) => setNotice({ kind: "message", text, severity }),
    [],
  );
  const showError = useCallback(
    (text: string) => setNotice({ kind: "message", text, severity: "error" }),
    [],
  );
  const api = useMemo(() => ({ show, showError, showMessage }), [show, showError, showMessage]);

  return (
    <ApplyResultContext.Provider value={api}>
      {children}
      {notice?.kind === "apply" ? (
        <ApplyResultSnackbar outcome={notice.outcome} onClose={() => setNotice(null)} />
      ) : notice?.kind === "message" ? (
        <div
          style={{
            position: "fixed",
            bottom: 20,
            right: 20,
            zIndex: 1200,
            maxWidth: 460,
            boxShadow: "0 8px 24px rgba(11, 27, 51, 0.14)",
            borderRadius: 10,
            overflow: "hidden",
          }}
        >
          <Banner
            type={notice.severity === "error" ? "danger" : notice.severity}
            fullMode={false}
            bordered
            onClose={() => setNotice(null)}
            description={<span style={{ whiteSpace: "pre-line" }}>{notice.text}</span>}
          />
        </div>
      ) : null}
    </ApplyResultContext.Provider>
  );
}
