import { Button } from '@douyinfe/semi-ui';
import { useRouta } from '../store/RoutaStore';
import { InlineAlert } from './Primitives';

export function ProcessRoutingAlerts() {
  const { component, componentBusy, installComponent, retryComponent } = useRouta();

  if (component === 'Running') return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {component === 'NotInstalled' && (
        <InlineAlert
          type="info"
          description="进程分流需要先安装分流组件（需要管理员授权），装好后规则才会生效。"
          action={
            <Button size="small" theme="solid" type="primary" loading={componentBusy} onClick={installComponent}>
              安装组件
            </Button>
          }
        />
      )}
      {component === 'NeedsUpdate' && (
        <InlineAlert
          type="warning"
          description="分流服务与当前程序版本不匹配。更新需要管理员权限，期间进程分流会短暂中断。"
          action={
            <Button size="small" theme="solid" type="warning" loading={componentBusy} onClick={installComponent}>
              更新组件
            </Button>
          }
        />
      )}
      {component === 'Stopped' && (
        <InlineAlert
          type="warning"
          description="分流组件已停止，已启用的规则暂时无法生效。"
          action={
            <Button size="small" theme="solid" type="warning" loading={componentBusy} onClick={retryComponent}>
              启动组件
            </Button>
          }
        />
      )}
      {typeof component === 'object' && 'Error' in component && (
        <InlineAlert
          type="danger"
          description={`分流组件异常：${component.Error.message}`}
          action={
            <>
              <Button size="small" className="routa-btn-neutral" loading={componentBusy} onClick={retryComponent}>
                重试
              </Button>
              <Button size="small" theme="solid" type="danger" loading={componentBusy} onClick={installComponent}>
                修复组件
              </Button>
            </>
          }
        />
      )}
      {component === 'OwnedByOtherUser' && (
        <InlineAlert
          type="warning"
          description="分流组件被其他 Windows 用户占用，请在该用户下卸载组件后重试。"
        />
      )}
    </div>
  );
}
