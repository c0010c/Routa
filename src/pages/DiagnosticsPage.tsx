import { Button, Card, Tag, Typography } from "@douyinfe/semi-ui-19";
import { IconArrowLeft, IconFolderOpen, IconRefresh } from "@douyinfe/semi-icons";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useCoreControl, useModel, useOpenLogDir, useStatus } from "../api/client";
import { useProcRouteInstall, useProcRouteRetry, useProcRouteStatus } from "../api/procroute";
import { useDesktopState } from "../api/desktop";
import { applyOutcomeMessages } from "../lib/format";
import { PageFrame } from "../components/Primitives";

interface CheckItem {
  id: string;
  title: string;
  status: "ok" | "warn" | "error";
  detail: string;
  action?: { label: string; onClick: () => void };
}

export function DiagnosticsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: desktop } = useDesktopState();
  const { data: procStatus } = useProcRouteStatus();
  const coreCtrl = useCoreControl();
  const openLogDir = useOpenLogDir();
  const installComp = useProcRouteInstall();
  const retryComp = useProcRouteRetry();

  const coreRunning = status?.core === "Running";
  const failedSubs = (model?.subscriptions ?? []).filter(
    (s) => s.last_result && "Failed" in s.last_result,
  );
  const failedPorts = status?.failed_listeners ?? [];
  const downMonitors = (status?.monitor.targets ?? []).filter((t) => t.down);
  const applyMsgs = status?.last_apply ? applyOutcomeMessages(status.last_apply) : [];

  const checks: CheckItem[] = [
    {
      id: "core",
      title: "mihomo 内核状态",
      status: coreRunning ? "ok" : "error",
      detail: coreRunning
        ? `运行正常（控制端口 :${model?.settings.controller_port ?? 9090}）`
        : status?.core === "Starting"
          ? "正在启动…"
          : "内核未运行或已异常退出",
      action: !coreRunning
        ? { label: "启动内核", onClick: () => coreCtrl.start.mutate() }
        : undefined,
    },
    {
      id: "ports",
      title: "本地代理端口监听",
      status: failedPorts.length === 0 ? "ok" : "error",
      detail:
        failedPorts.length === 0
          ? `全部启用端口监听正常（有效 ${status?.effective_listeners.length ?? 0} 个）`
          : `端口被占用：${failedPorts.map((f) => `${f.name} (:${f.port})`).join("、")}`,
      action:
        failedPorts.length > 0
          ? { label: "前往代理页", onClick: () => navigate("/listeners") }
          : undefined,
    },
    {
      id: "apply",
      title: "配置生效状态",
      status: applyMsgs.length === 0 ? "ok" : "warn",
      detail: applyMsgs.length === 0 ? "当前配置已完整应用到内核" : applyMsgs.join("；"),
    },
    {
      id: "procroute",
      title: "进程分流组件",
      status:
        procStatus?.component === "Running"
          ? "ok"
          : procStatus?.component === "NotInstalled"
            ? "warn"
            : "error",
      detail:
        procStatus?.component === "Running"
          ? "分流服务运行正常"
          : procStatus?.component === "NotInstalled"
            ? "尚未安装进程分流组件"
            : typeof procStatus?.component === "object" && "Error" in procStatus.component
              ? procStatus.component.Error.message
              : "进程分流组件未运行",
      action:
        procStatus?.component === "NotInstalled"
          ? { label: "立即安装", onClick: () => installComp.mutate() }
          : procStatus?.component && procStatus.component !== "Running"
            ? { label: "重新连接", onClick: () => retryComp.mutate() }
            : undefined,
    },
    {
      id: "subs",
      title: "订阅同步健康度",
      status: failedSubs.length === 0 ? "ok" : "warn",
      detail:
        failedSubs.length === 0
          ? `共 ${model?.subscriptions.length ?? 0} 个订阅，均同步正常`
          : `${failedSubs.length} 个订阅同步失败：${failedSubs.map((s) => s.name).join("、")}`,
      action:
        failedSubs.length > 0
          ? { label: "前往订阅页", onClick: () => navigate("/subscriptions") }
          : undefined,
    },
    {
      id: "monitor",
      title: "节点监测与管理员权限",
      status: downMonitors.length === 0 ? "ok" : "warn",
      detail: `${downMonitors.length === 0 ? "监测节点均正常" : `${downMonitors.length} 个监测节点不可用`} · 当前${desktop?.is_admin ? "已具备" : "未具备"}管理员权限`,
    },
  ];

  const handleRecheck = () => {
    void Promise.all([
      qc.invalidateQueries({ queryKey: ["model"] }),
      qc.invalidateQueries({ queryKey: ["status"] }),
      qc.invalidateQueries({ queryKey: ["procroute"] }),
      qc.invalidateQueries({ queryKey: ["desktop"] }),
    ]);
  };

  return (
    <PageFrame
      title={
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <Button
            size="small"
            theme="borderless"
            icon={<IconArrowLeft />}
            aria-label="返回"
            onClick={() => navigate(-1)}
          />
          <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
            故障诊断
          </Typography.Title>
        </div>
      }
      extra={
        <div style={{ display: "flex", gap: 8 }}>
          <Button
            className="routa-btn-neutral"
            icon={<IconFolderOpen />}
            onClick={() => openLogDir.mutate()}
          >
            打开内核日志目录
          </Button>
          <Button theme="solid" type="primary" icon={<IconRefresh />} onClick={handleRecheck}>
            重新检查
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {checks.map((item) => (
          <Card
            key={item.id}
            style={{ borderRadius: 12, border: "1px solid #e5e8ef" }}
            bodyStyle={{
              padding: "14px 18px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Typography.Text strong>{item.title}</Typography.Text>
                <Tag
                  size="small"
                  color={
                    item.status === "ok"
                      ? "green"
                      : item.status === "warn"
                        ? "amber"
                        : "red"
                  }
                >
                  {item.status === "ok" ? "正常" : item.status === "warn" ? "注意" : "异常"}
                </Tag>
              </div>
              <Typography.Text type="secondary" size="small" style={{ display: "block", marginTop: 4 }}>
                {item.detail}
              </Typography.Text>
            </div>
            {item.action && (
              <Button size="small" className="routa-btn-neutral" onClick={item.action.onClick}>
                {item.action.label}
              </Button>
            )}
          </Card>
        ))}
      </div>
    </PageFrame>
  );
}
