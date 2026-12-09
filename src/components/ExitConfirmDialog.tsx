import { Button, Checkbox, Modal, Typography } from "@douyinfe/semi-ui-19";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { commands } from "../bindings";
import { errorMessage } from "../api/client";
import { useDisableRoutingAndQuit, useSetExitPrompt } from "../api/procroute";
import { useApplyResult } from "./ApplyResultSnackbar";
import { modalFixedProps } from "./Primitives";

/**
 * Shown when quitting (tray 退出 or window close with close_to_tray=false) finds enabled
 * block rules (Rust emits "confirm-exit" with their names): quitting would cut those programs off.
 * 「退出并暂时放行」 calls `set_exit_unblock(true)` so rules are unblocked for this exit only
 * and automatically resume on next launch.
 */
export function ExitConfirmDialog() {
  const { t } = useTranslation("common");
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
    reg(listen("exit-error", (e) => showError(errorMessage(e.payload))));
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
      {...modalFixedProps("delete")}
      visible
      title={t("exitDialog.title")}
      onCancel={close}
      width={520}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button onClick={close}>
            {t("exitDialog.cancel")}
          </Button>
          <Button disabled={busy} onClick={() => void quit()}>
            {t("exitDialog.quitDirectly")}
          </Button>
          <Button
            theme="solid"
            type="primary"
            disabled={busy}
            loading={busy}
            onClick={() => void disableThenQuit()}
          >
            {t("exitDialog.disableAndQuit")}
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Typography.Text style={{ lineHeight: 1.65 }}>
          {t("exitDialog.body")}
          <strong>{(names ?? []).join(t("exitDialog.listSep"))}</strong>
        </Typography.Text>
        <Typography.Text type="secondary" size="small">
          {t("exitDialog.hint")}
        </Typography.Text>
        <Checkbox checked={dontAsk} onChange={(e) => setDontAsk(Boolean(e.target.checked))}>
          {t("exitDialog.dontAskAgain")}
        </Checkbox>
        {dontAsk && <Typography.Text type="secondary" size="small">{t("exitDialog.dontAskHint")}</Typography.Text>}
      </div>
    </Modal>
  );
}
