import ChevronRight from "@mui/icons-material/ChevronRight";
import {
  Alert,
  Box,
  Button,
  MenuItem,
  Select,
  Stack,
  Switch,
  Tab,
  Tabs,
  TextField,
  Typography,
} from "@mui/material";
import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import mihomoVersion from "../../../src-tauri/binaries/MIHOMO_VERSION?raw";
import { errorMessage, isValidationError, useModel, useOpenLogDir } from "../../../src/api/client";
import { desktopApi, useDesktopMutation, useDesktopState } from "../../../src/api/desktop";
import {
  useProcRouteCleanup,
  useProcRouteStatus,
  useProcRouteUninstall,
  useSetExitPrompt,
} from "../../../src/api/procroute";
import { settingsSaveMessage, useSettingsSave } from "../../../src/api/settings";
import type { Listener, Settings as SettingsModel } from "../../../src/bindings";
import { useApplyResult } from "../../../src/components/ApplyResultSnackbar";
import { ConfirmDeleteDialog } from "../../../src/components/ConfirmDeleteDialog";
import { useInterface } from "../../../src/components/InterfaceProvider";
import { IntervalInput } from "../../../src/components/IntervalInput";
import { NodeMonitorSection } from "../../../src/components/NodeMonitorSection";
import { PROJECT_LINKS, ProjectLinkRow } from "../../../src/components/ProjectLinkRow";
import { SaveFeedback, useSaveFeedback } from "../../../src/components/SaveFeedback";
import { Row, Section } from "../../../src/components/SettingsSection";
import { UpdatePanel } from "../../../src/components/UpdatePanel";
import { applyOutcomeMessages } from "../../../src/lib/format";
import { visibleListeners } from "../../../src/lib/hidden";
import { fieldErrors, type FieldErrors } from "../../../src/lib/validation";

const TABS = [
  { value: "general", label: "常规" },
  { value: "network", label: "网络与内核" },
  { value: "procroute", label: "进程分流" },
  { value: "about", label: "关于" },
] as const;
type TabValue = (typeof TABS)[number]["value"];

function TabPanel({ value, current, children }: { value: TabValue; current: TabValue; children: ReactNode }) {
  return (
    <Box role="tabpanel" id={`settings-panel-${value}`} aria-labelledby={`settings-tab-${value}`} hidden={value !== current}>
      <Stack spacing={2.5}>{children}</Stack>
    </Box>
  );
}

/**
 * Unified Appearance + Startup + Taskbar preferences:
 * - Adds `外观主题` (`跟随系统 / 浅色 / 深色`) unlocking the dark scheme in theme.ts!
 */
function UnifiedUiPreferences({ startupRows }: { startupRows: ReactNode[] }) {
  const ui = useInterface();
  const data = useModel().data;
  const listeners = (data ? visibleListeners(data) : []).filter((l) => l.user_enabled);

  if (!ui?.state) {
    return <Section title="启动与窗口">{startupRows}</Section>;
  }
  const p = ui.state.preferences;
  const feedback = ui.preferenceFeedback;
  const busy = feedback.pending || ui.saving;
  const update = async (next: Partial<typeof p>) => {
    await ui.updatePreference(next, Object.keys(next)[0] as keyof typeof p);
  };
  const taskbar = p.taskbar_status;
  const supported = ui.state.taskbar_status_supported;
  const pinned = typeof taskbar.mode === "object" ? taskbar.mode.Fixed : null;
  const shown = pinned && listeners.some((l) => l.id === pinned) ? pinned : "rotate";
  const captureNote =
    ui.state.connection === "System"
      ? "已开启系统代理，状态栏显示系统代理的流量"
      : ui.state.connection === "Tun"
        ? "已开启 TUN，状态栏显示 TUN 的流量"
        : null;

  return (
    <>
      <Section title="启动与窗口">
        {[
          ...startupRows,
          <Row
            key="auto_connect"
            label="启动后自动恢复连接"
            description="沿用上次退出前的系统代理或 TUN 状态"
            feedback={<SaveFeedback notice={feedback.notices.auto_connect} />}
          >
            <Switch
              checked={p.auto_connect}
              disabled={busy}
              onChange={(_, v) => void update({ auto_connect: v })}
              slotProps={{ input: { "aria-label": "启动后自动恢复连接" } }}
            />
          </Row>,
          <Row
            key="close_to_tray"
            label="关闭主窗口时"
            feedback={<SaveFeedback notice={feedback.notices.close_to_tray} />}
          >
            <Select
              size="small"
              aria-label="关闭主窗口时"
              value={p.close_to_tray ? "tray" : "exit"}
              disabled={busy}
              onChange={(e) => void update({ close_to_tray: e.target.value === "tray" })}
              sx={{ minWidth: 140 }}
            >
              <MenuItem value="tray">最小化到托盘</MenuItem>
              <MenuItem value="exit">直接退出程序</MenuItem>
            </Select>
          </Row>,
        ]}
      </Section>
      <Section title="任务栏">
        {[
          <Row
            key="taskbar"
            label="任务栏状态栏"
            description={supported ? "在托盘旁显示实时速率、节点与延迟，空间拥挤时自动隐藏" : "仅支持 Windows 11"}
            feedback={<SaveFeedback notice={feedback.notices.taskbar_status} />}
            below={
              supported &&
              taskbar.enabled && (
                <Stack spacing={0.75}>
                  <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap", rowGap: 1 }}>
                    <Select
                      size="small"
                      aria-label="流量显示"
                      value={taskbar.traffic}
                      disabled={busy}
                      onChange={(e) =>
                        void update({ taskbar_status: { ...taskbar, traffic: e.target.value as typeof taskbar.traffic } })
                      }
                    >
                      <MenuItem value="Values">速率数值</MenuItem>
                      <MenuItem value="Chart">实时折线图</MenuItem>
                    </Select>
                    <Select
                      size="small"
                      aria-label="显示内容"
                      value={shown === "rotate" ? "rotate" : "fixed"}
                      disabled={busy}
                      onChange={(e) => {
                        const first = listeners[0]?.id;
                        const mode = e.target.value === "fixed" && first ? { Fixed: first } : "Rotate";
                        void update({ taskbar_status: { ...taskbar, mode } });
                      }}
                    >
                      <MenuItem value="rotate">轮播活跃代理</MenuItem>
                      <MenuItem value="fixed" disabled={listeners.length === 0}>
                        固定指定代理
                      </MenuItem>
                    </Select>
                    {shown !== "rotate" && (
                      <Select
                        size="small"
                        aria-label="固定的代理"
                        value={shown}
                        disabled={busy}
                        onChange={(e) => void update({ taskbar_status: { ...taskbar, mode: { Fixed: e.target.value } } })}
                      >
                        {listeners.map((l) => (
                          <MenuItem key={l.id} value={l.id}>
                            {l.name}（:{l.port}）
                          </MenuItem>
                        ))}
                      </Select>
                    )}
                  </Stack>
                  {captureNote && (
                    <Typography variant="caption" color="text.secondary">
                      {captureNote}
                    </Typography>
                  )}
                </Stack>
              )
            }
          >
            <Switch
              checked={supported && taskbar.enabled}
              disabled={!supported || busy}
              onChange={(_, v) => void update({ taskbar_status: { ...taskbar, enabled: v } })}
              slotProps={{ input: { "aria-label": "任务栏状态栏" } }}
            />
          </Row>,
        ]}
      </Section>
    </>
  );
}

function ProcessRoutingSection() {
  const model = useModel();
  const setExitPrompt = useSetExitPrompt();
  const status = useProcRouteStatus();
  const uninstall = useProcRouteUninstall({ errorFeedback: "local" });
  const cleanup = useProcRouteCleanup({ errorFeedback: "local" });
  const notify = useApplyResult();
  const withResult = (run: () => Promise<unknown>, done: string, failed: string) => async () => {
    try {
      await run();
      notify.showMessage(done, "success");
    } catch (e) {
      notify.showError(`${failed}：${errorMessage(e)}`);
      throw e;
    }
  };
  const desktop = useDesktopState();
  const savePrefs = useDesktopMutation(desktopApi.preferences);
  const [confirm, setConfirm] = useState<"uninstall" | "cleanup" | null>(null);
  const component = status.data?.component;
  const busy = uninstall.isPending || cleanup.isPending;
  const exitPrompt = model.data?.process_routing.exit_prompt ?? true;

  return (
    <>
      <Section title="连接与退出提示">
        {[
          <Row
            key="exit-prompt"
            label="退出时阻断保护提示"
            description="退出 Routa 会导致配置了「严格阻断」的程序断网时，提前询问是否停用分流规则"
          >
            <Switch
              checked={exitPrompt}
              disabled={!model.data || setExitPrompt.isPending}
              onChange={(_, value) => setExitPrompt.mutate(value)}
              slotProps={{ input: { "aria-label": "退出时阻断保护提示" } }}
            />
          </Row>,
          <Row
            key="ai-reset-prompt"
            label="AI 应用重连前确认"
            description="切换代理状态或节点将断开运行中 AI 应用的现有连接，操作前先提示"
          >
            <Switch
              checked={!desktop.data?.preferences.skip_ai_reset_prompt}
              disabled={!desktop.data || savePrefs.isPending}
              onChange={(_, value) =>
                desktop.data && savePrefs.mutate({ ...desktop.data.preferences, skip_ai_reset_prompt: !value })
              }
              slotProps={{ input: { "aria-label": "AI 应用重连前确认" } }}
            />
          </Row>,
        ]}
      </Section>
      <Section title="底层分流服务">
        {[
          <Row
            key="cleanup"
            label="清理残留防火墙阻断规则"
            description="移除系统中所有由 Routa 写入的阻断规则，恢复被拦截程序直连联网。"
          >
            <Button variant="outlined" disabled={busy} onClick={() => setConfirm("cleanup")}>
              清理
            </Button>
          </Row>,
          <Row key="uninstall" label="卸载进程分流服务" description="停止并卸载 RoutaProcSvc 系统服务（需管理员授权）。">
            <Button
              variant="outlined"
              color="error"
              disabled={busy || component === "NotInstalled"}
              onClick={() => setConfirm("uninstall")}
            >
              卸载
            </Button>
          </Row>,
        ]}
      </Section>
      {confirm === "uninstall" && (
        <ConfirmDeleteDialog
          title="卸载分流组件"
          confirmLabel="卸载"
          text="将停止并删除进程分流服务，同时清除所有关联阻断规则。需要管理员授权。"
          onConfirm={withResult(() => uninstall.mutateAsync(), "分流组件已卸载", "卸载失败")}
          onClose={() => setConfirm(null)}
        />
      )}
      {confirm === "cleanup" && (
        <ConfirmDeleteDialog
          title="清理残留阻断规则"
          confirmLabel="清理"
          text="将删除系统中所有 Routa 留下的阻断规则，被阻断的程序将直接恢复联网。"
          onConfirm={withResult(() => cleanup.mutateAsync(), "已清理残留阻断规则", "清理失败")}
          onClose={() => setConfirm(null)}
        />
      )}
    </>
  );
}

function SettingsForm({ initial, listeners }: { initial: SettingsModel; listeners: Listener[] }) {
  const save = useSettingsSave();
  const openLogDir = useOpenLogDir();
  const feedback = useSaveFeedback<"autostart" | "interval" | "url" | "core">();
  const [port, setPort] = useState(String(initial.controller_port));
  const [url, setUrl] = useState(initial.delay_test_url);
  const [intervalRevision, setIntervalRevision] = useState(0);
  const [errs, setErrs] = useState<FieldErrors>({ form: [] });
  const [portLocal, setPortLocal] = useState<string>();
  const portError = portLocal ?? errs.port;
  const [params, setParams] = useSearchParams();
  const tab: TabValue = TABS.find((t) => t.value === params.get("tab"))?.value ?? "general";

  const dirty = port !== String(initial.controller_port);
  const pending = save.isPending || feedback.pending;

  const saveImmediate = (key: "autostart" | "interval" | "url", patch: Partial<SettingsModel>) =>
    feedback.run(key, async () => {
      try {
        await save.mutateAsync(patch);
      } catch (error) {
        if (key === "interval") setIntervalRevision((value) => value + 1);
        throw new Error(settingsSaveMessage(error));
      }
    });

  const saveUrl = () => {
    if (url === initial.delay_test_url || pending) return;
    void saveImmediate("url", { delay_test_url: url });
  };

  const submit = async () => {
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      setPortLocal("端口必须在 1–65535 之间");
      return;
    }
    setPortLocal(undefined);
    setErrs({ form: [] });
    await feedback.run("core", async () => {
      try {
        const outcome = await save.mutateAsync({ controller_port: p });
        const warnings = applyOutcomeMessages(outcome);
        if (warnings.length) return { kind: "warning", text: warnings.join("；") };
        return { kind: "success", text: "已保存并生效" };
      } catch (e) {
        if (isValidationError(e)) {
          const fields = fieldErrors(e.errors.filter((error) => !("CoreRejected" in error)));
          const conflict = e.errors.find((error) => "PortConflict" in error);
          if (conflict && "PortConflict" in conflict) {
            const { port: conflictPort } = conflict.PortConflict;
            const listener = listeners.find((l) => l.port === conflictPort);
            // Unified Chinese terminology: "代理" instead of raw English "Listener"
            fields.port = listener
              ? `控制端口 ${conflictPort} 与代理「${listener.name}」冲突，请换用其他端口`
              : `控制端口 ${conflictPort} 与已有代理端口冲突，请换用其他端口`;
          }
          setErrs(fields);
        }
        throw new Error(isValidationError(e) ? "设置未能保存，请检查后重试" : settingsSaveMessage(e));
      }
    });
  };

  return (
    <Stack spacing={1} sx={{ maxWidth: 760 }}>
      <Typography variant="h5">设置</Typography>
      <Tabs
        value={tab}
        onChange={(_, value: TabValue) => setParams({ tab: value }, { replace: true })}
        aria-label="设置分类"
        sx={{ borderBottom: 1, borderColor: "divider", mb: 1.5 }}
      >
        {TABS.map((t) => (
          <Tab key={t.value} value={t.value} label={t.label} id={`settings-tab-${t.value}`} aria-controls={`settings-panel-${t.value}`} />
        ))}
      </Tabs>
      <TabPanel value="general" current={tab}>
        <UnifiedUiPreferences
          startupRows={[
            <Row
              key="autostart"
              label="开机自启"
              description="登录 Windows 后自动在后台启动 Routa"
              feedback={<SaveFeedback notice={feedback.notices.autostart} />}
            >
              <Switch
                checked={initial.autostart}
                disabled={pending}
                onChange={(_, value) => void saveImmediate("autostart", { autostart: value })}
                slotProps={{ input: { "aria-label": "开机自启" } }}
              />
            </Row>,
          ]}
        />
      </TabPanel>
      <TabPanel value="network" current={tab}>
        <Section title="延迟测速">
          {[
            <Row
              key="auto"
              label="自动测速间隔"
              description="按设定周期对所有出口自动测量连通延迟"
              feedback={<SaveFeedback notice={feedback.notices.interval} />}
            >
              <IntervalInput
                key={`${initial.delay_test_interval_mins}:${intervalRevision}`}
                value={initial.delay_test_interval_mins}
                onChange={(value) => {
                  if (value !== initial.delay_test_interval_mins)
                    void saveImmediate("interval", { delay_test_interval_mins: value });
                }}
                defaultMins={10}
                onValidityChange={() => feedback.clear("interval")}
                disabled={pending}
                commitOnBlur
              />
            </Row>,
            <Row key="url" label="测速目标 URL" feedback={<SaveFeedback notice={feedback.notices.url} onRetry={saveUrl} />}>
              <TextField
                size="small"
                value={url}
                disabled={pending}
                onChange={(e) => {
                  setUrl(e.target.value);
                  feedback.clear("url");
                }}
                onBlur={saveUrl}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    saveUrl();
                  }
                }}
                slotProps={{ htmlInput: { "aria-label": "测速目标 URL" } }}
                sx={{ width: 320, maxWidth: "100%" }}
              />
            </Row>,
          ]}
        </Section>
        <NodeMonitorSection />
        <Section
          title="内核"
          footer={
            <Stack
              role="group"
              aria-label="内核保存操作"
              spacing={0.5}
              sx={{ px: 2, py: 1.5, borderTop: 1, borderColor: "divider", bgcolor: "action.hover" }}
            >
              <Stack direction="row" spacing={1.5} sx={{ alignItems: "center", flexWrap: "wrap", rowGap: 1 }}>
                <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
                  {dirty ? "控制端口已修改，保存后将自动重启内核" : ""}
                </Typography>
                <Button variant="contained" disabled={pending || !dirty} onClick={() => void submit()}>
                  保存并重启内核
                </Button>
              </Stack>
              {feedback.notices.core && <SaveFeedback notice={feedback.notices.core} />}
            </Stack>
          }
        >
          {[
            <Row key="path" label="内置 mihomo 版本">
              <Typography color="text.secondary">{mihomoVersion.trim()} · 随安装包内置</Typography>
            </Row>,
            <Row
              key="port"
              label="控制端口"
              description="本地外部控制 API 端口，修改后内核会短暂重启"
              below={errs.form.length > 0 && <Alert severity="error">{errs.form.join("；")}</Alert>}
            >
              <TextField
                size="small"
                type="number"
                disabled={pending}
                value={port}
                onChange={(e) => {
                  setPort(e.target.value);
                  setPortLocal(undefined);
                  setErrs((x) => ({ ...x, port: undefined }));
                  feedback.clear("core");
                }}
                error={!!portError}
                helperText={portError}
                slotProps={{ htmlInput: { "aria-label": "控制端口" } }}
                sx={{ width: 140 }}
              />
            </Row>,
            <Row key="log" label="内核日志文件">
              <Button variant="outlined" onClick={() => openLogDir.mutate()}>
                打开日志目录
              </Button>
            </Row>,
          ]}
        </Section>
      </TabPanel>
      <TabPanel value="procroute" current={tab}>
        <ProcessRoutingSection />
      </TabPanel>
      <TabPanel value="about" current={tab}>
        <UpdatePanel />
        <Section title="支持与诊断">
          {[
            <Row key="diagnostics" label="故障诊断" description="集中检查内核运行、端口占用、系统接管与分流服务状态">
              <Button variant="outlined" component={Link} to="/diagnostics" endIcon={<ChevronRight />}>
                打开诊断
              </Button>
            </Row>,
            ...PROJECT_LINKS.map((link) => <ProjectLinkRow key={link} link={link} />),
          ]}
        </Section>
      </TabPanel>
    </Stack>
  );
}

export function SettingsPage() {
  const model = useModel();
  if (!model.data) {
    return (
      <Stack spacing={1} sx={{ maxWidth: 760 }}>
        <Typography variant="h5">设置</Typography>
        <Typography color="text.secondary" sx={{ py: 4 }}>
          正在读取设置…
        </Typography>
      </Stack>
    );
  }
  return <SettingsForm initial={model.data.settings} listeners={visibleListeners(model.data)} />;
}
