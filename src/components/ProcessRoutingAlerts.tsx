import { Button } from "@douyinfe/semi-ui-19";
import {
  useProcRouteInstall,
  useProcRouteRetry,
  useProcRouteStatus,
} from "../api/procroute";
import { useStatus } from "../api/client";
import { InlineAlert } from "./Primitives";

export function ProcessRoutingAlerts() {
  const { data: status } = useStatus();
  const { data: procStatus } = useProcRouteStatus();
  const installComp = useProcRouteInstall();
  const retryComp = useProcRouteRetry();

  const component = procStatus?.component;
  const componentBusy = installComp.isPending || retryComp.isPending;

  if (procStatus?.guard_state === "Unsupported") return null;
  if (!component || component === "Running") {
    const warnings: string[] = [];
    if (status?.tun_route_warning) warnings.push(status.tun_route_warning);
    if (procStatus && typeof procStatus.guard_state === "object") {
      warnings.push(`系统级阻断已降级：${procStatus.guard_state.Degraded.reason}`);
    }
    if (component === "Running" && status && status.tun_mode !== "Off" && !procStatus?.tun_ready) {
      warnings.push("TUN 网卡尚未就绪");
    }
    return warnings.length ? <InlineAlert type="warning" description={warnings.join("；")} /> : null;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {component === "NotInstalled" && (
        <InlineAlert
          type="info"
          description="进程分流需要先安装服务组件（需要管理员授权），装好后规则才会生效。"
          action={
            <Button
              size="small"
              theme="solid"
              type="primary"
              loading={componentBusy}
              onClick={() => installComp.mutate()}
            >
              安装组件
            </Button>
          }
        />
      )}
      {component === "NeedsUpdate" && (
        <InlineAlert
          type="warning"
          description="分流服务与当前程序版本不匹配。更新需要管理员权限，期间进程分流会短暂中断。"
          action={
            <Button
              size="small"
              theme="solid"
              type="warning"
              loading={componentBusy}
              onClick={() => installComp.mutate()}
            >
              更新组件
            </Button>
          }
        />
      )}
      {component === "Stopped" && (
        <InlineAlert
          type="warning"
          description="服务组件已停止，已启用的规则暂时无法生效。"
          action={
            <Button
              size="small"
              theme="solid"
              type="warning"
              loading={componentBusy}
              onClick={() => retryComp.mutate()}
            >
              启动组件
            </Button>
          }
        />
      )}
      {typeof component === "object" && "Error" in component && (
        <InlineAlert
          type="danger"
          description={`服务组件异常：${component.Error.message}`}
          action={
            <>
              <Button
                size="small"
                className="routa-btn-neutral"
                loading={componentBusy}
                onClick={() => retryComp.mutate()}
              >
                重试
              </Button>
              <Button
                size="small"
                theme="solid"
                type="danger"
                loading={componentBusy}
                onClick={() => installComp.mutate()}
              >
                修复组件
              </Button>
            </>
          }
        />
      )}
      {component === "OwnedByOtherUser" && (
        <InlineAlert
          type="warning"
          description="服务组件被其他 Windows 用户占用，请在该用户下卸载组件后重试。"
        />
      )}
    </div>
  );
}
