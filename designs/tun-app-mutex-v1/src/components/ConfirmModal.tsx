import type { ReactNode } from 'react';
import { Button, Modal, Typography } from '@douyinfe/semi-ui';
import { getWindowBodyContainer, InlineAlert } from './Primitives';

export function ConfirmDeleteModal({
  visible,
  title = '确认删除',
  text,
  warningNote,
  confirmLabel = '删除',
  danger = true,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  title?: string;
  text: string;
  warningNote?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      visible={visible}
      title={title}
      onCancel={onCancel}
      width={440}
      className="routa-fixed-modal routa-modal-h-delete"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button className="routa-btn-neutral" onClick={onCancel}>
            取消
          </Button>
          <Button
            theme="solid"
            type={danger ? 'danger' : 'primary'}
            onClick={() => {
              onConfirm();
              onCancel();
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Typography.Text style={{ lineHeight: 1.65 }}>{text}</Typography.Text>
        {warningNote && <InlineAlert type="warning" description={warningNote} />}
      </div>
    </Modal>
  );
}

export function AdminRelaunchModal({
  visible,
  onCancel,
  onConfirm,
}: {
  visible: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal
      visible={visible}
      title="TUN 需要管理员权限"
      onCancel={onCancel}
      width={460}
      className="routa-fixed-modal routa-modal-h-delete"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button className="routa-btn-neutral" onClick={onCancel}>
            取消
          </Button>
          <Button theme="solid" type="primary" onClick={onConfirm}>
            以管理员身份重启并开启
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Typography.Text style={{ lineHeight: 1.65 }}>
          Routa 会以管理员身份重新启动，重启后自动开启 TUN。Windows 会请求授权；拒绝授权则保持当前状态。
        </Typography.Text>
        <InlineAlert
          type="info"
          description="原型演示：点击「以管理员身份重启并开启」将模拟提权并切换至 TUN 模式。"
        />
      </div>
    </Modal>
  );
}
