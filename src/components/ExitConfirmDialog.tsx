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
 * 「退出并暂时放行」 calls `set_exit_unblock(true)` so rules are unblocked for this exit only
 * and automatically resume on next launch.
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
            保持阻断并退出
          </Button>
          <Button
            theme="solid"
            type="primary"
            disabled={busy}
            loading={busy}
            onClick={() => void disableThenQuit()}
          >
            本次退出解除阻断
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Typography.Text style={{ lineHeight: 1.65 }}>
          以下规则开启了故障阻断，退出后对应程序会断网直到 Routa 再次运行：
          <strong>{(names ?? []).join("、")}</strong>
        </Typography.Text>
        <Typography.Text type="secondary" size="small">
          选择「本次退出解除阻断」后，退出期间相关程序可正常直连，下次启动 Routa 时自动恢复阻断保护。
        </Typography.Text>
        <Checkbox checked={dontAsk} onChange={(e) => setDontAsk(Boolean(e.target.checked))}>
          不再提示
        </Checkbox>
        {dontAsk && <Typography.Text type="secondary" size="small">可在设置的「进程分流」中重新开启「暂停或退出时提示」。</Typography.Text>}
      </div>
    </Modal>
  );
}
