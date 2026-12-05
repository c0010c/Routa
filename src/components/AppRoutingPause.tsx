import { Button, Modal, Typography } from "@douyinfe/semi-ui-19";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { commands } from "../bindings";
import { errorMessage, unwrap, useModel } from "../api/client";
import { useProcRouteStatus } from "../api/procroute";
import { useApplyResult } from "./ApplyResultSnackbar";
import { getWindowBodyContainer } from "./Primitives";

const confirmation = "routa-confirm-routing-pause";

export function AppRoutingPauseButton() {
  const { data: model } = useModel();
  const { showError } = useApplyResult();
  const [busy, setBusy] = useState(false);
  const { data: status } = useProcRouteStatus();
  if (status?.guard_state === "Unsupported") return null;
  const routing = model?.process_routing;
  const paused = (routing?.pause ?? "Active") !== "Active";
  const toggle = async () => {
    setBusy(true);
    try {
      const names = unwrap(await commands.setAppRoutingPause(!paused, null));
      if (names.length) window.dispatchEvent(new CustomEvent(confirmation, { detail: names }));
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return <Button className="routa-btn-neutral" loading={busy}
    disabled={!paused && !routing?.rules.some((rule) => rule.user_enabled)}
    title={paused ? (routing?.pause === "KeepBlocked" ? "已暂停，防泄漏规则保持阻断" : "已暂停，本次已解除阻断") : undefined}
    onClick={() => void toggle()}>
    {paused ? "恢复应用分流" : "暂停全部应用分流"}
  </Button>;
}

export function AppRoutingPauseDialog() {
  const { showError } = useApplyResult();
  const [names, setNames] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const local = (event: Event) => setNames((event as CustomEvent<string[]>).detail);
    window.addEventListener(confirmation, local);
    const listeners = isTauri() ? [
      listen<string[]>("confirm-routing-pause", (event) => setNames(event.payload)),
      listen<string>("routing-pause-error", (event) => showError(event.payload)),
    ].map((listener) => listener.catch((e) => { console.error("暂停分流事件订阅失败", e); return () => {}; })) : [];
    return () => {
      window.removeEventListener(confirmation, local);
      for (const listener of listeners) void listener.then((off) => off()).catch(console.error);
    };
  }, [showError]);
  const pause = async (allowDirect: boolean) => {
    setBusy(true);
    try {
      unwrap(await commands.setAppRoutingPause(true, allowDirect));
      setNames([]);
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (!names.length) return null;
  return <Modal visible title="暂停全部应用分流？" width={480}
    className="routa-fixed-modal routa-modal-h-delete" getPopupContainer={getWindowBodyContainer}
    onCancel={() => { if (!busy) setNames([]); }}
    footer={<div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
      <Button disabled={busy} onClick={() => setNames([])}>取消</Button>
      <Button disabled={busy} onClick={() => void pause(true)}>本次暂停解除阻断</Button>
      <Button theme="solid" type="primary" loading={busy} onClick={() => void pause(false)}>保持阻断并暂停</Button>
    </div>}>
    <Typography.Paragraph>以下规则启用了防泄漏。所选处理方式会保留到恢复应用分流。</Typography.Paragraph>
    <Typography.Text>{names.join("、")}</Typography.Text>
  </Modal>;
}
