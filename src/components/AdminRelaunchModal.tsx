import { useState } from "react";
import { Button, Modal, Typography } from "@douyinfe/semi-ui-19";
import { commands } from "../bindings";
import { getWindowBodyContainer, InlineAlert } from "./Primitives";

export function AdminRelaunchModal({
  visible,
  onCancel,
}: {
  visible: boolean;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    setBusy(true);
    setError(null);
    const res = await commands.relaunchAsAdmin(true);
    if (res.status === "error") {
      setError(res.error);
      setBusy(false);
    }
  };

  return (
    <Modal
      visible={visible}
      title="需要管理员权限"
      onCancel={busy ? undefined : onCancel}
      width={460}
      className="routa-fixed-modal routa-modal-h-delete"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button className="routa-btn-neutral" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          <Button
            theme="solid"
            type="primary"
            loading={busy}
            onClick={() => void handleConfirm()}
          >
            以管理员身份重启
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Typography.Text style={{ lineHeight: 1.65 }}>
          开启 TUN 虚拟网卡需要管理员权限。是否以管理员身份重启 Routa，并在重启后自动开启 TUN 接管？
        </Typography.Text>
        <Typography.Text type="tertiary" size="small">
          系统将弹出 UAC 提权确认，重启期间本地代理会短暂中断。
        </Typography.Text>
        {error && <InlineAlert type="danger" description={error} />}
      </div>
    </Modal>
  );
}
