import { Button, Checkbox, Modal, Typography } from "@douyinfe/semi-ui-19";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { commands } from "../bindings";
import { useDisableRoutingAndQuit, useSetExitPrompt } from "../api/procroute";
import { useApplyResult } from "./ApplyResultSnackbar";
import { getWindowBodyContainer } from "./Primitives";

/**
 * Shown when quitting (tray 退出 or window close with close_to_tray=false) finds enabled
 * block rules (Rust emits "confirm-exit" with their names): quitting would cut those programs off.
 * Preserves existing backend semantics: 「停用所有规则并退出」 disables rules persistently.
 */
export function ExitConfirmDialog() {
  const [names, setNames] = useState<string[] | null>(null);
  const [dontAsk, setDontAsk] = useState(false);
  const disableAndQuit = useDisableRoutingAndQuit();
  const setExitPrompt = useSetExitPrompt({ errorFeedback: "local" });
  const [busy, setBusy] = useState(false);
  const { showError } = useApplyResult();

  useEffect(() => {
    let disposed = false;
    const unlistens: (() => void)[] = [];
    const reg = (p: Promise<() => void>) =>
      p
        .then((u) => (disposed ? u() : unlistens.push(u)))
        .catch((e) => console.error("event subscription failed", e));
    reg(
      listen<string[]>("confirm-exit", (e) => {
        setNames(e.payload);
        setDontAsk(false);
        setBusy(false);
      }),
    );
    reg(listen<string>("exit-error", (e) => showError(e.payload)));
    return () => {
      disposed = true;
      unlistens.forEach((u) => u());
    };
  }, [showError]);

  const rememberChoice = async () => {
    if (!dontAsk) return;
    try {
      await setExitPrompt.mutateAsync(false);
    } catch (e) {
      console.error("set_exit_prompt failed", e);
    }
  };

  const quit = async () => {
    setBusy(true);
    await rememberChoice();
    await commands.quitApp();
  };

  const disableThenQuit = async () => {
    setBusy(true);
    try {
      await disableAndQuit.mutateAsync(dontAsk);
    } catch {
      setBusy(false);
    }
  };

  const close = () => setNames(null);

  if (names === null) return null;

  return (
    <Modal
      visible
      motion={false}
      title="退出 Routa？"
      onCancel={close}
      width={480}
      className="routa-fixed-modal routa-modal-h-delete"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button className="routa-btn-neutral" onClick={close}>
            取消
          </Button>
          <Button className="routa-btn-neutral" disabled={busy} onClick={() => void quit()}>
            仍然退出
          </Button>
          <Button
            theme="solid"
            type="primary"
            disabled={busy}
            loading={busy}
            onClick={() => void disableThenQuit()}
          >
            停用所有规则并退出
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Typography.Text style={{ lineHeight: 1.65 }}>
          {`下面这些规则选了阻断，退出后对应程序会断网，直到 Routa 再次运行：${(names ?? []).join("、")}`}
        </Typography.Text>
        <Typography.Text type="secondary" size="small">
          选择「停用所有规则并退出」后，下次启动时各条规则仍保持关闭。
        </Typography.Text>
        <Checkbox checked={dontAsk} onChange={(e) => setDontAsk(Boolean(e.target.checked))}>
          不再提示
        </Checkbox>
      </div>
    </Modal>
  );
}
