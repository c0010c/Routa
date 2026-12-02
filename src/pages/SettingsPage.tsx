import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Card,
  Input,
  Select,
  Switch,
  Tabs,
  Toast,
  Typography,
} from "@douyinfe/semi-ui-19";
import { IconChevronRight, IconFolderOpen, IconRefresh } from "@douyinfe/semi-icons";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  commands,
  type ExitMember,
  type Settings,
  type TaskbarStatusMode,
  type TaskbarTraffic,
} from "../bindings";
import {
  errorMessage,
  useModel,
  useOpenLogDir,
  useSaveSettings,
  useStatus,
} from "../api/client";
import { desktopApi, useDesktopMutation, useDesktopState } from "../api/desktop";
import {
  useProcRouteCleanup,
  useProcRouteUninstall,
  useSetExitPrompt,
} from "../api/procroute";
import { checkUpdate, installUpdate, useUpdate } from "../api/update";
import { visibleListeners } from "../lib/hidden";
import { expandMembers, memberKey } from "../lib/refs";
import { ConfirmDeleteModal } from "../components/ConfirmModal";
import { InfoButton, InlineAlert, PageFrame } from "../components/Primitives";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import pkg from "../../package.json";

function SettingRow({
  title,
  info,
  desc,
  control,
}: {
  title: string;
  info?: string;
  desc?: string;
  control: React.ReactNode;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
        padding: "12px 0",
        borderBottom: "1px solid #f1f4f9",
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <Typography.Text strong style={{ fontSize: 13.5 }}>
            {title}
          </Typography.Text>
          {info && <InfoButton content={info} />}
        </div>
        {desc && (
          <Typography.Text type="tertiary" size="small" style={{ display: "block", marginTop: 2 }}>
            {desc}
          </Typography.Text>
        )}
      </div>
      <div style={{ flexShrink: 0 }}>{control}</div>
    </div>
  );
}

function formatClock(unix: number | null | undefined): string {
  if (!unix) return "—";
  const d = new Date(unix * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function SettingsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const { showError } = useApplyResult();

  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: desktop } = useDesktopState();
  const { data: update } = useUpdate();
  const saveSettings = useSaveSettings();
  const setExitPrompt = useSetExitPrompt();
  const openLogDir = useOpenLogDir();
  const cleanupRules = useProcRouteCleanup();
  const uninstallComp = useProcRouteUninstall();
  const desktopMut = useDesktopMutation((fn: () => Promise<unknown>) => fn());

  const activeTab = searchParams.get("tab") ?? "general";

  const [delayUrl, setDelayUrl] = useState("");
  const [controllerPort, setControllerPort] = useState("9090");
  const [probing, setProbing] = useState(false);
  const [addingInUse, setAddingInUse] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [confirmUninstall, setConfirmUninstall] = useState(false);

  useEffect(() => {
    if (model) {
      setDelayUrl(model.settings.delay_test_url);
      setControllerPort(String(model.settings.controller_port));
    }
  }, [model]);

  const settings = model?.settings;
  const prefs = desktop?.preferences;
  const listeners = useMemo(() => (model ? visibleListeners(model) : []), [model]);

  const updateSettingsPatch = async (patch: Partial<Settings>) => {
    if (!settings) return;
    await saveSettings.mutateAsync({ ...settings, ...patch });
  };

  const updatePrefsPatch = async (patch: Partial<NonNullable<typeof prefs>>) => {
    if (!prefs) return;
    await desktopMut.mutateAsync(() => desktopApi.preferences({ ...prefs, ...patch }));
  };

  // Full NodeMonitor member options (whole subscription groups, custom groups, individual nodes)
  const monitorOptionGroups = useMemo(() => {
    if (!model) return [];
    return [
      {
        label: "订阅整组",
        children: model.subscriptions.map((s) => ({
          key: `gs:${s.id}`,
          member: { group: { Subscription: s.id } } as ExitMember,
          label: `${s.name}（整组 · ${s.nodes.length}）`,
        })),
      },
      {
        label: "自建分组",
        children: model.node_groups.map((g) => ({
          key: `gc:${g.id}`,
          member: { group: { Custom: g.id } } as ExitMember,
          label: `${g.name}（整组 · ${expandMembers(model, [{ group: { Custom: g.id } }]).length}）`,
        })),
      },
      ...model.subscriptions.map((s) => ({
        label: s.name,
        children: s.nodes.map((n) => ({
          key: `s:${s.id}/${n.name}`,
          member: { subscription_id: s.id, name: n.name } as ExitMember,
          label: n.name,
        })),
      })),
      {
        label: "手动节点",
        children: model.manual_nodes.map((n) => ({
          key: `m:${n.id}`,
          member: { manual_id: n.id } as ExitMember,
          label: n.name,
        })),
      },
    ];
  }, [model]);

  const flatMonitorOptions = useMemo(
    () => monitorOptionGroups.flatMap((g) => g.children),
    [monitorOptionGroups],
  );

  const handleToggleMonitor = async (enabled: boolean) => {
    if (!settings) return;
    let members = settings.node_monitor.members;
    // First enable with empty list: auto-prefill currently in-use nodes (accepted behavior).
    if (enabled && members.length === 0) {
      const res = await commands.monitorInUseNodes();
      if (res.status === "ok" && res.data.nodes.length > 0) {
        members = res.data.nodes;
      }
    }
    await updateSettingsPatch({
      node_monitor: { ...settings.node_monitor, enabled, members },
    });
  };

  const handleAddInUseNodes = async () => {
    if (!settings) return;
    setAddingInUse(true);
    try {
      const res = await commands.monitorInUseNodes();
      if (res.status === "error") return;
      const existing = new Set(settings.node_monitor.members.map(memberKey));
      const added = res.data.nodes.filter((n) => !existing.has(memberKey(n)));
      if (added.length === 0) {
        Toast.info({ content: "当前正在使用的节点均已在监测列表中", duration: 1.6, showClose: false });
        return;
      }
      await updateSettingsPatch({
        node_monitor: {
          ...settings.node_monitor,
          members: [...settings.node_monitor.members, ...added],
        },
      });
      Toast.success({
        content: `已加入 ${added.length} 个正在使用的节点`,
        duration: 1.6,
        showClose: false,
      });
    } finally {
      setAddingInUse(false);
    }
  };

  const handleProbeNow = async () => {
    setProbing(true);
    try {
      await commands.monitorProbeNow();
      void qc.invalidateQueries({ queryKey: ["status"] });
    } finally {
      setProbing(false);
    }
  };

  const handleSaveCorePort = async () => {
    const p = Number(controllerPort);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      showError("控制端口需在 1–65535 之间");
      return;
    }
    await updateSettingsPatch({ controller_port: p });
    Toast.success({ content: "控制端口已保存", duration: 1.5, showClose: false });
  };

  const mon = status?.monitor;
  const monPauseText =
    mon?.paused_reason === "CoreNotRunning"
      ? "mihomo 内核未运行，节点监测已暂停"
      : mon?.network_down
        ? "检测到本机网络离线，节点监测已暂停"
        : mon?.paused_reason === "ConfigNotApplied"
          ? "新配置尚未生效，节点监测暂缓探测"
          : null;

  const monOk = (mon?.targets ?? []).filter((t) => t.probed && !t.down).length;
  const monDown = (mon?.targets ?? []).filter((t) => t.down).length;
  const taskbarModeVal =
    prefs?.taskbar_status.mode === "Rotate"
      ? "Rotate"
      : prefs?.taskbar_status.mode && typeof prefs.taskbar_status.mode === "object"
        ? prefs.taskbar_status.mode.Fixed
        : "Rotate";

  return (
    <PageFrame title="设置" scrollable={false}>
      <Tabs
        className="routa-tabs"
        activeKey={activeTab}
        onChange={(k) => setSearchParams({ tab: k })}
        style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}
        contentStyle={{ flex: 1, minHeight: 0, overflowY: "auto", paddingTop: 14 }}
      >
        {/* Tab 1: 常规 */}
        <Tabs.TabPane tab="常规" itemKey="general">
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Card style={{ borderRadius: 12, border: "1px solid #e5e8ef" }} bodyStyle={{ padding: "8px 20px" }}>
              <Typography.Text type="tertiary" size="small" style={{ display: "block", paddingTop: 8 }}>
                启动与窗口
              </Typography.Text>
              <SettingRow
                title="开机自启"
                info="登录 Windows 后自动在后台启动 Routa"
                control={
                  <Switch
                    checked={settings?.autostart ?? false}
                    onChange={(v) => void updateSettingsPatch({ autostart: v })}
                  />
                }
              />
              <SettingRow
                title="启动后自动连接"
                info="启动 Routa 后自动恢复上次的系统代理或 TUN 接管"
                control={
                  <Switch
                    checked={prefs?.auto_connect ?? false}
                    onChange={(v) => void updatePrefsPatch({ auto_connect: v })}
                  />
                }
              />
              <SettingRow
                title="关闭窗口时"
                control={
                  <Select
                    style={{ width: 160 }}
                    value={prefs?.close_to_tray ? "tray" : "quit"}
                    onChange={(v) => void updatePrefsPatch({ close_to_tray: v === "tray" })}
                    optionList={[
                      { value: "tray", label: "最小化到托盘" },
                      { value: "quit", label: "退出程序" },
                    ]}
                  />
                }
              />
            </Card>

            <Card style={{ borderRadius: 12, border: "1px solid #e5e8ef" }} bodyStyle={{ padding: "8px 20px" }}>
              <Typography.Text type="tertiary" size="small" style={{ display: "block", paddingTop: 8 }}>
                任务栏
              </Typography.Text>
              <SettingRow
                title="任务栏状态栏"
                info="在 Windows 任务栏嵌入实时速率与代理状态悬浮条"
                desc={
                  desktop && !desktop.taskbar_status_supported
                    ? "当前系统环境不支持嵌入任务栏状态栏"
                    : desktop?.connection
                      ? "已开启系统接管，状态栏优先显示接管流量"
                      : undefined
                }
                control={
                  <Switch
                    disabled={desktop ? !desktop.taskbar_status_supported : false}
                    checked={prefs?.taskbar_status.enabled ?? false}
                    onChange={(v) =>
                      prefs &&
                      void updatePrefsPatch({
                        taskbar_status: { ...prefs.taskbar_status, enabled: v },
                      })
                    }
                  />
                }
              />
              {prefs?.taskbar_status.enabled && desktop?.taskbar_status_supported && (
                <>
                  <SettingRow
                    title="显示样式"
                    control={
                      <Select
                        style={{ width: 160 }}
                        value={prefs.taskbar_status.traffic}
                        onChange={(v) =>
                          void updatePrefsPatch({
                            taskbar_status: {
                              ...prefs.taskbar_status,
                              traffic: v as TaskbarTraffic,
                            },
                          })
                        }
                        optionList={[
                          { value: "Values", label: "数值" },
                          { value: "Chart", label: "折线图" },
                        ]}
                      />
                    }
                  />
                  <SettingRow
                    title="显示模式"
                    control={
                      <Select
                        style={{ width: 180 }}
                        value={taskbarModeVal}
                        onChange={(v) => {
                          const mode: TaskbarStatusMode =
                            v === "Rotate" ? "Rotate" : { Fixed: String(v) };
                          void updatePrefsPatch({
                            taskbar_status: { ...prefs.taskbar_status, mode },
                          });
                        }}
                        optionList={[
                          { value: "Rotate", label: "轮播全部活跃代理" },
                          ...listeners.map((l) => ({
                            value: l.id,
                            label: `固定 · ${l.name}`,
                          })),
                        ]}
                      />
                    }
                  />
                </>
              )}
            </Card>
          </div>
        </Tabs.TabPane>

        {/* Tab 2: 网络与内核（完整保留已验收 NodeMonitor 能力） */}
        <Tabs.TabPane tab="网络与内核" itemKey="network">
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Card style={{ borderRadius: 12, border: "1px solid #e5e8ef" }} bodyStyle={{ padding: "8px 20px" }}>
              <Typography.Text type="tertiary" size="small" style={{ display: "block", paddingTop: 8 }}>
                测速
              </Typography.Text>
              <SettingRow
                title="自动测速"
                control={
                  <Select
                    style={{ width: 160 }}
                    value={settings?.delay_test_interval_mins ?? 0}
                    onChange={(v) =>
                      void updateSettingsPatch({
                        delay_test_interval_mins: Number(v) > 0 ? Number(v) : null,
                      })
                    }
                    optionList={[
                      { value: 0, label: "关闭" },
                      { value: 5, label: "每 5 分钟" },
                      { value: 10, label: "每 10 分钟" },
                      { value: 30, label: "每 30 分钟" },
                      { value: 60, label: "每 60 分钟" },
                    ]}
                  />
                }
              />
              <SettingRow
                title="测速 URL"
                control={
                  <Input
                    style={{ width: 320 }}
                    value={delayUrl}
                    onChange={setDelayUrl}
                    onBlur={() => {
                      if (settings && delayUrl.trim() && delayUrl !== settings.delay_test_url) {
                        void updateSettingsPatch({ delay_test_url: delayUrl.trim() });
                      }
                    }}
                  />
                }
              />
            </Card>

            <Card style={{ borderRadius: 12, border: "1px solid #e5e8ef" }} bodyStyle={{ padding: "12px 20px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Typography.Text strong>节点监测</Typography.Text>
                  <InfoButton content="定时探测选定节点或整组可用性，连续失败达到阈值时发送系统通知；点击通知可直接定位到节点卡片。" />
                </div>
                <Switch
                  checked={settings?.node_monitor.enabled ?? false}
                  onChange={(v) => void handleToggleMonitor(v)}
                />
              </div>

              {monPauseText && (
                <div style={{ margin: "8px 0" }}>
                  <InlineAlert type="warning" description={monPauseText} />
                </div>
              )}

              {settings && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                      <Typography.Text size="small" type="secondary">
                        监测目标（{settings.node_monitor.members.length} 项，支持整组与单节点）
                      </Typography.Text>
                      <Button
                        size="small"
                        className="routa-btn-neutral"
                        loading={addingInUse}
                        onClick={() => void handleAddInUseNodes()}
                      >
                        加入正在使用的节点
                      </Button>
                    </div>
                    <Select
                      multiple
                      filter
                      style={{ width: "100%" }}
                      placeholder="选择要监测的订阅整组、自建分组或单个节点"
                      value={settings.node_monitor.members.map(memberKey)}
                      onChange={(vals) => {
                        const keys = Array.isArray(vals) ? vals.map(String) : [];
                        const nextMembers = keys
                          .map((k) => flatMonitorOptions.find((o) => o.key === k)?.member)
                          .filter((m): m is ExitMember => Boolean(m));
                        void updateSettingsPatch({
                          node_monitor: { ...settings.node_monitor, members: nextMembers },
                        });
                      }}
                    >
                      {monitorOptionGroups.map((g) =>
                        g.children.length > 0 ? (
                          <Select.OptGroup key={g.label} label={g.label}>
                            {g.children.map((c) => (
                              <Select.Option key={c.key} value={c.key}>
                                {c.label}
                              </Select.Option>
                            ))}
                          </Select.OptGroup>
                        ) : null,
                      )}
                    </Select>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
                    <div>
                      <Typography.Text size="small" type="secondary" style={{ display: "block", marginBottom: 4 }}>
                        探测间隔
                      </Typography.Text>
                      <Select
                        style={{ width: "100%" }}
                        value={settings.node_monitor.interval_secs}
                        onChange={(v) =>
                          void updateSettingsPatch({
                            node_monitor: {
                              ...settings.node_monitor,
                              interval_secs: Number(v),
                            },
                          })
                        }
                        optionList={[
                          { value: 60, label: "1 分钟" },
                          { value: 180, label: "3 分钟" },
                          { value: 300, label: "5 分钟" },
                          { value: 600, label: "10 分钟" },
                        ]}
                      />
                    </div>
                    <div>
                      <Typography.Text size="small" type="secondary" style={{ display: "block", marginBottom: 4 }}>
                        判定为不可用
                      </Typography.Text>
                      <Select
                        style={{ width: "100%" }}
                        value={settings.node_monitor.fail_threshold}
                        onChange={(v) =>
                          void updateSettingsPatch({
                            node_monitor: {
                              ...settings.node_monitor,
                              fail_threshold: Number(v),
                            },
                          })
                        }
                        optionList={[
                          { value: 1, label: "连续失败 1 次" },
                          { value: 2, label: "连续失败 2 次" },
                          { value: 3, label: "连续失败 3 次" },
                          { value: 5, label: "连续失败 5 次" },
                        ]}
                      />
                    </div>
                    <div>
                      <Typography.Text size="small" type="secondary" style={{ display: "block", marginBottom: 4 }}>
                        延迟上限
                      </Typography.Text>
                      <Select
                        style={{ width: "100%" }}
                        value={settings.node_monitor.latency_limit_ms ?? 0}
                        onChange={(v) =>
                          void updateSettingsPatch({
                            node_monitor: {
                              ...settings.node_monitor,
                              latency_limit_ms: Number(v) > 0 ? Number(v) : null,
                            },
                          })
                        }
                        optionList={[
                          { value: 0, label: "不限制" },
                          { value: 500, label: "500 ms" },
                          { value: 800, label: "800 ms" },
                          { value: 1500, label: "1500 ms" },
                        ]}
                      />
                    </div>
                  </div>

                  <SettingRow
                    title="恢复时通知"
                    control={
                      <Switch
                        size="small"
                        checked={settings.node_monitor.notify_recovery}
                        onChange={(v) =>
                          void updateSettingsPatch({
                            node_monitor: { ...settings.node_monitor, notify_recovery: v },
                          })
                        }
                      />
                    }
                  />

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      paddingTop: 4,
                      fontSize: 12.5,
                    }}
                  >
                    <div className="tabular-nums" style={{ color: "#647082" }}>
                      <strong style={{ color: "#0B1B33" }}>{monOk} 正常</strong>
                      {monDown > 0 && <span style={{ color: "#C42B1C" }}> · {monDown} 不可用</span>}
                      {" · "}上次探测 {formatClock(mon?.last_run)} · 下次探测{" "}
                      {formatClock(mon?.next_run)}
                    </div>
                    <Button
                      size="small"
                      className="routa-btn-neutral"
                      icon={<IconRefresh size="extra-small" />}
                      loading={probing}
                      disabled={status?.core !== "Running"}
                      onClick={() => void handleProbeNow()}
                    >
                      立即探测
                    </Button>
                  </div>
                </div>
              )}
            </Card>

            <Card style={{ borderRadius: 12, border: "1px solid #e5e8ef" }} bodyStyle={{ padding: "8px 20px" }}>
              <Typography.Text type="tertiary" size="small" style={{ display: "block", paddingTop: 8 }}>
                内核
              </Typography.Text>
              <SettingRow
                title="内置 mihomo 内核"
                desc="随 Routa 提供并自动管理"
                control={
                  <Button
                    size="small"
                    className="routa-btn-neutral"
                    icon={<IconFolderOpen size="small" />}
                    onClick={() => openLogDir.mutate()}
                  >
                    打开日志目录
                  </Button>
                }
              />
              <SettingRow
                title="控制端口"
                control={
                  <div style={{ display: "flex", gap: 8 }}>
                    <Input
                      style={{ width: 110 }}
                      value={controllerPort}
                      onChange={setControllerPort}
                    />
                    <Button
                      size="small"
                      className="routa-btn-neutral"
                      onClick={() => void handleSaveCorePort()}
                    >
                      保存
                    </Button>
                  </div>
                }
              />
            </Card>
          </div>
        </Tabs.TabPane>

        {/* Tab 3: 进程分流 */}
        <Tabs.TabPane tab="进程分流" itemKey="procroute">
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Card style={{ borderRadius: 12, border: "1px solid #e5e8ef" }} bodyStyle={{ padding: "8px 20px" }}>
              <Typography.Text type="tertiary" size="small" style={{ display: "block", paddingTop: 8 }}>
                确认提示
              </Typography.Text>
              <SettingRow
                title="退出时阻断提示"
                desc="存在已启用的故障阻断规则时，退出前弹出确认"
                control={
                  <Switch
                    checked={model?.process_routing.exit_prompt ?? true}
                    onChange={(v) => setExitPrompt.mutate(v)}
                  />
                }
              />
              <SettingRow
                title="AI 应用断开连接前提示"
                desc="切换正在运行的 AI 应用代理节点前询问确认"
                control={
                  <Switch
                    checked={!(prefs?.skip_ai_reset_prompt ?? false)}
                    onChange={(v) => void updatePrefsPatch({ skip_ai_reset_prompt: !v })}
                  />
                }
              />
            </Card>

            <Card style={{ borderRadius: 12, border: "1px solid #e5e8ef" }} bodyStyle={{ padding: "8px 20px" }}>
              <Typography.Text type="tertiary" size="small" style={{ display: "block", paddingTop: 8 }}>
                分流组件维护
              </Typography.Text>
              <SettingRow
                title="清理残留阻断规则"
                desc="清除可能残留的 Windows 防火墙阻断策略（需管理员授权）"
                control={
                  <Button
                    size="small"
                    className="routa-btn-warn"
                    loading={cleanupRules.isPending}
                    onClick={() => setConfirmCleanup(true)}
                  >
                    清理规则
                  </Button>
                }
              />
              <SettingRow
                title="卸载分流组件"
                desc="移除系统级进程分流服务与驱动（需管理员授权）"
                control={
                  <Button
                    size="small"
                    type="danger"
                    theme="light"
                    loading={uninstallComp.isPending}
                    onClick={() => setConfirmUninstall(true)}
                  >
                    卸载
                  </Button>
                }
              />
            </Card>
          </div>
        </Tabs.TabPane>

        {/* Tab 4: 关于 */}
        <Tabs.TabPane tab="关于" itemKey="about">
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Card style={{ borderRadius: 12, border: "1px solid #e5e8ef" }} bodyStyle={{ padding: "8px 20px" }}>
              <Typography.Text type="tertiary" size="small" style={{ display: "block", paddingTop: 8 }}>
                版本与更新
              </Typography.Text>
              <SettingRow
                title={`Routa v${update?.current_version ?? pkg.version}`}
                desc={
                  update?.state.kind === "Ready"
                    ? `新版本 v${update.state.version} 已就绪`
                    : update?.state.kind === "Unsupported"
                      ? "当前为开发版或绿色解压版，不支持自动更新"
                      : "已是最新版本"
                }
                control={
                  <div style={{ display: "flex", gap: 8 }}>
                    <Button
                      size="small"
                      className="routa-btn-neutral"
                      loading={checkingUpdate}
                      disabled={update?.state.kind === "Unsupported"}
                      onClick={async () => {
                        setCheckingUpdate(true);
                        try {
                          await checkUpdate();
                          void qc.invalidateQueries({ queryKey: ["update"] });
                        } catch (e) {
                          showError(errorMessage(e));
                        } finally {
                          setCheckingUpdate(false);
                        }
                      }}
                    >
                      检查更新
                    </Button>
                    {update?.state.kind === "Ready" && (
                      <Button
                        size="small"
                        theme="solid"
                        type="primary"
                        loading={installingUpdate}
                        onClick={async () => {
                          setInstallingUpdate(true);
                          try {
                            await installUpdate();
                          } catch (e) {
                            setInstallingUpdate(false);
                            showError(errorMessage(e));
                          }
                        }}
                      >
                        立即升级
                      </Button>
                    )}
                  </div>
                }
              />
            </Card>

            <Card style={{ borderRadius: 12, border: "1px solid #e5e8ef" }} bodyStyle={{ padding: "8px 20px" }}>
              <Typography.Text type="tertiary" size="small" style={{ display: "block", paddingTop: 8 }}>
                支持与链接
              </Typography.Text>
              <SettingRow
                title="故障诊断"
                desc="检查内核、端口、订阅与进程分流组件健康状态"
                control={
                  <Button
                    size="small"
                    theme="borderless"
                    icon={<IconChevronRight size="small" />}
                    iconPosition="right"
                    onClick={() => navigate("/diagnostics")}
                  >
                    打开
                  </Button>
                }
              />
              <SettingRow
                title="官网"
                desc="www.routa.cn"
                control={
                  <Button
                    size="small"
                    className="routa-btn-neutral"
                    onClick={() =>
                      void commands.openProjectLink("Website").then((r) => {
                        if (r.status === "error") showError(r.error);
                      })
                    }
                  >
                    访问
                  </Button>
                }
              />
              <SettingRow
                title="GitHub"
                desc="github.com/c0010c/Routa"
                control={
                  <Button
                    size="small"
                    className="routa-btn-neutral"
                    onClick={() =>
                      void commands.openProjectLink("GitHub").then((r) => {
                        if (r.status === "error") showError(r.error);
                      })
                    }
                  >
                    打开
                  </Button>
                }
              />
            </Card>
          </div>
        </Tabs.TabPane>
      </Tabs>

      <ConfirmDeleteModal
        visible={confirmCleanup}
        title="清理残留阻断规则"
        text="将清除系统中可能残留的 Routa 防火墙阻断策略，期间会请求管理员授权。"
        confirmLabel="确认清理"
        danger={false}
        loading={cleanupRules.isPending}
        onCancel={() => setConfirmCleanup(false)}
        onConfirm={async () => {
          await cleanupRules.mutateAsync();
          Toast.success({ content: "已清理残留阻断规则", duration: 1.8, showClose: false });
          setConfirmCleanup(false);
        }}
      />

      <ConfirmDeleteModal
        visible={confirmUninstall}
        title="卸载进程分流组件"
        text="卸载后应用与进程分流功能将不可用，需要时可重新安装。卸载过程会请求管理员授权。"
        confirmLabel="确认卸载"
        loading={uninstallComp.isPending}
        onCancel={() => setConfirmUninstall(false)}
        onConfirm={async () => {
          await uninstallComp.mutateAsync();
          Toast.success({ content: "已卸载进程分流组件", duration: 1.8, showClose: false });
          setConfirmUninstall(false);
        }}
      />
    </PageFrame>
  );
}
