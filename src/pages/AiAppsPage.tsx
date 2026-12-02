import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Checkbox,
  Collapse,
  Empty,
  Input,
  Modal,
  Radio,
  RadioGroup,
  Select,
  Switch,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from "@douyinfe/semi-ui-19";
import {
  IconAlertTriangle,
  IconExternalOpen,
  IconPlay,
  IconPlus,
  IconRefresh,
} from "@douyinfe/semi-icons";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  commands,
  type AiAppConfigDraft,
  type AiAppConflict,
  type AiAppView,
  type FaultPolicy,
  type NodeRef,
} from "../bindings";
import { errorMessage, useModel, useStatus } from "../api/client";
import {
  useAiApps,
  useDisableAiApp,
  useEnableAiApp,
  useLaunchAiApp,
} from "../api/aiApps";
import { desktopApi, useDesktopMutation, useDesktopState } from "../api/desktop";
import { useRunningProcesses } from "../api/procroute";
import { nodeLabel, proxyNameOf } from "../lib/refs";
import { NodePickerModal } from "../components/NodePickerModal";
import {
  ActionMenu,
  getWindowBodyContainer,
  InlineAlert,
  PageFrame,
  PickerTrigger,
} from "../components/Primitives";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import "./ai/ai-cards.css";

function AppConfigModal({
  initial,
  fromRuleId,
  onClose,
}: {
  initial: AiAppView | null;
  fromRuleId?: string | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: runningProcs = [] } = useRunningProcesses();

  const manualRules = useMemo(
    () => (model?.process_routing.rules ?? []).filter((r) => !r.ai_app),
    [model],
  );
  const prefillRule = useMemo(
    () => (fromRuleId ? manualRules.find((r) => r.id === fromRuleId) ?? null : null),
    [fromRuleId, manualRules],
  );

  const [selectedFromRule, setSelectedFromRule] = useState<string>(prefillRule?.id ?? "");
  const [name, setName] = useState(
    initial?.name ?? prefillRule?.name ?? "",
  );
  const [launchPath, setLaunchPath] = useState(initial?.launch_path ?? "");
  const [processesText, setProcessesText] = useState(
    (initial?.processes ?? prefillRule?.processes.map((p) => p.value) ?? []).join("\n"),
  );
  const [testUrl, setTestUrl] = useState(initial?.test_url ?? "");
  const [onFault, setOnFault] = useState<FaultPolicy>(
    initial?.on_fault ?? prefillRule?.on_fault ?? "Block",
  );
  const [resetOnChange, setResetOnChange] = useState(
    initial?.reset_on_change ?? prefillRule?.reset_on_change ?? true,
  );
  const [iface, setIface] = useState<string | null>(
    initial?.interface ?? prefillRule?.interface ?? null,
  );
  const [pickingExe, setPickingExe] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleImportFromRule = (ruleId: string) => {
    setSelectedFromRule(ruleId);
    const rule = manualRules.find((r) => r.id === ruleId);
    if (!rule) return;
    setName(rule.name || rule.processes[0]?.value || "");
    setProcessesText(rule.processes.map((p) => p.value).join("\n"));
    setOnFault(rule.on_fault);
    setResetOnChange(rule.reset_on_change);
    setIface(rule.interface ?? null);
  };

  const handleBrowseExe = async () => {
    setPickingExe(true);
    try {
      const res = await commands.pickExeFile();
      if (res.status === "error") {
        setError(res.error);
        return;
      }
      if (res.data) {
        setLaunchPath(res.data.path);
        if (!name.trim() && res.data.name) {
          setName(res.data.name.replace(/\.exe$/i, ""));
        }
        const cur = processesText
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (res.data.name && !cur.some((p) => p.toLowerCase() === res.data!.name.toLowerCase())) {
          setProcessesText([...cur, res.data.name].join("\n"));
        }
      }
    } finally {
      setPickingExe(false);
    }
  };

  const handleQuickAddProc = (procName: string) => {
    const cur = processesText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!cur.some((p) => p.toLowerCase() === procName.toLowerCase())) {
      setProcessesText([...cur, procName].join("\n"));
    }
    if (!name.trim()) setName(procName.replace(/\.exe$/i, ""));
  };

  const handleSave = async () => {
    setError("");
    const processes = processesText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!name.trim()) {
      setError("请输入应用名称");
      return;
    }
    if (processes.length === 0) {
      setError("请至少填写一个进程名（每行一个，如 app.exe）");
      return;
    }

    const draft: AiAppConfigDraft = {
      id: initial?.id ?? null,
      name: name.trim(),
      launch_path: launchPath.trim() || null,
      processes,
      test_url: testUrl.trim() || null,
      on_fault: onFault,
      reset_on_change: resetOnChange,
      interface: iface,
      from_rule_id: !initial && selectedFromRule ? selectedFromRule : null,
    };

    setSaving(true);
    try {
      const res = await commands.saveAiAppConfig(draft);
      if (res.status === "error") {
        setError(res.error);
        return;
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["aiApps"] }),
        qc.invalidateQueries({ queryKey: ["model"] }),
        qc.invalidateQueries({ queryKey: ["procroute"] }),
      ]);
      Toast.success({
        content: initial ? "应用配置已保存" : "应用已添加",
        duration: 1.6,
        showClose: false,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const uniqueRunning = useMemo(() => {
    const seen = new Set<string>();
    return runningProcs
      .filter((p) => {
        const k = p.name.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 12);
  }, [runningProcs]);

  return (
    <Modal
      visible
      title={initial ? `编辑应用配置 · ${initial.name}` : "添加应用"}
      onCancel={saving ? undefined : onClose}
      width={580}
      className="routa-fixed-modal routa-modal-h-lg"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button className="routa-btn-neutral" disabled={saving} onClick={onClose}>
            取消
          </Button>
          <Button
            theme="solid"
            type="primary"
            loading={saving}
            onClick={() => void handleSave()}
          >
            {initial ? "保存配置" : "添加应用"}
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {error && <InlineAlert type="danger" description={error} />}

        {!initial && manualRules.length > 0 && (
          <div>
            <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
              从进程分流转换（可选）
            </Typography.Text>
            <Select
              style={{ width: "100%" }}
              placeholder="选择一条已有进程分流规则转为应用"
              showClear
              value={selectedFromRule || undefined}
              onChange={(v) => handleImportFromRule(v ? String(v) : "")}
              optionList={manualRules.map((r) => ({
                value: r.id,
                label: `${r.name || r.processes[0]?.value || r.id}（${r.processes.length} 个进程）`,
              }))}
            />
          </div>
        )}

        <div>
          <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
            应用名称
          </Typography.Text>
          <Input value={name} onChange={setName} placeholder="例如：Cursor" />
        </div>

        <div>
          <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
            启动程序路径（.exe，可选）
          </Typography.Text>
          <div style={{ display: "flex", gap: 8 }}>
            <Input
              value={launchPath}
              onChange={setLaunchPath}
              placeholder="留空则仅按进程名代理（内置商店应用自动识别）"
              style={{ flex: 1 }}
            />
            <Button
              className="routa-btn-neutral"
              loading={pickingExe}
              onClick={() => void handleBrowseExe()}
            >
              浏览…
            </Button>
          </div>
        </div>

        <div>
          <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
            关联进程名（每行一个）
          </Typography.Text>
          <Input
            value={processesText}
            onChange={setProcessesText}
            placeholder="例如：Cursor.exe"
          />
          {uniqueRunning.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
              <Typography.Text type="tertiary" size="small" style={{ width: "100%" }}>
                运行中进程快捷添加：
              </Typography.Text>
              {uniqueRunning.map((p) => (
                <Tag
                  key={p.pid}
                  size="small"
                  color="white"
                  style={{ cursor: "pointer", border: "1px solid #dce2ec" }}
                  onClick={() => handleQuickAddProc(p.name)}
                >
                  + {p.name}
                </Tag>
              ))}
            </div>
          )}
        </div>

        <Collapse>
          <Collapse.Panel
            itemKey="adv"
            header={
              <span style={{ fontSize: 13 }}>
                高级选项{" "}
                <span style={{ color: "#8c96a6", fontWeight: 400, marginLeft: 6 }}>
                  {onFault === "Block" ? "故障阻断" : "故障直连"} ·{" "}
                  {resetOnChange ? "切换断连" : "保持连接"}
                </span>
              </span>
            }
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 4 }}>
              <div>
                <Typography.Text size="small" type="secondary" style={{ display: "block", marginBottom: 4 }}>
                  专用测速 URL（留空使用全局测速地址）
                </Typography.Text>
                <Input
                  size="small"
                  value={testUrl}
                  onChange={setTestUrl}
                  placeholder="https://api.openai.com/v1/models"
                />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <Typography.Text size="small">节点/内核故障策略</Typography.Text>
                <RadioGroup
                  type="button"
                  buttonSize="small"
                  value={onFault}
                  onChange={(e) => setOnFault(e.target.value as FaultPolicy)}
                >
                  <Radio value="Block">阻断防泄漏</Radio>
                  <Radio value="Direct">回退直连</Radio>
                </RadioGroup>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <Typography.Text size="small">切换节点时断开旧连接</Typography.Text>
                <Switch size="small" checked={resetOnChange} onChange={setResetOnChange} />
              </div>
              <div>
                <Typography.Text size="small" type="secondary" style={{ display: "block", marginBottom: 4 }}>
                  出站网卡
                </Typography.Text>
                <Select
                  size="small"
                  style={{ width: "100%" }}
                  value={iface ?? "__auto__"}
                  onChange={(v) => setIface(v === "__auto__" ? null : String(v))}
                  optionList={[
                    { value: "__auto__", label: "系统默认网卡" },
                    ...(status?.interfaces ?? []).map((n) => ({
                      value: n.guid,
                      label: n.friendly_name,
                    })),
                  ]}
                />
              </div>
            </div>
          </Collapse.Panel>
        </Collapse>
      </div>
    </Modal>
  );
}

export function AiAppsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: desktop } = useDesktopState();
  const { data: aiApps = [] } = useAiApps();
  const enableAiApp = useEnableAiApp();
  const disableAiApp = useDisableAiApp();
  const launchAiApp = useLaunchAiApp();
  const desktopMut = useDesktopMutation((fn: () => Promise<unknown>) => fn());
  const { showError } = useApplyResult();

  const [configModal, setConfigModal] = useState<{
    open: boolean;
    app: AiAppView | null;
    fromRuleId?: string | null;
  }>({ open: false, app: null });
  const [pickingFor, setPickingFor] = useState<AiAppView | null>(null);
  const [conflictModal, setConflictModal] = useState<{
    app: AiAppView;
    node: NodeRef;
    conflicts: AiAppConflict[];
  } | null>(null);
  const [skipResetPrompt, setSkipResetPrompt] = useState(false);
  const [testingDelayId, setTestingDelayId] = useState<string | null>(null);
  const [appDelays, setAppDelays] = useState<Record<string, string>>({});

  useEffect(() => {
    const fromRule = searchParams.get("fromRule");
    if (fromRule) {
      setConfigModal({ open: true, app: null, fromRuleId: fromRule });
      setSearchParams({});
    }
  }, [searchParams, setSearchParams]);

  const coreRunning = status?.core === "Running";
  const visibleApps = useMemo(() => aiApps.filter((a) => !a.hidden), [aiApps]);
  const installedApps = useMemo(() => visibleApps.filter((a) => a.installed), [visibleApps]);
  const uninstalledApps = useMemo(() => visibleApps.filter((a) => !a.installed), [visibleApps]);
  const hiddenApps = useMemo(() => aiApps.filter((a) => a.hidden), [aiApps]);

  const requestEnable = async (app: AiAppView, node: NodeRef) => {
    const res = await commands.aiAppConflicts(app.id);
    const conflicts = res.status === "ok" ? res.data : [];
    const needResetConfirm = app.running && !desktop?.preferences.skip_ai_reset_prompt;
    if (conflicts.length > 0 || needResetConfirm) {
      setSkipResetPrompt(false);
      setConflictModal({ app, node, conflicts });
      return;
    }
    enableAiApp.mutate(app.id, node);
  };

  const confirmEnable = async () => {
    if (!conflictModal) return;
    const { app, node } = conflictModal;
    if (skipResetPrompt && desktop) {
      await desktopMut.mutateAsync(() =>
        desktopApi.preferences({ ...desktop.preferences, skip_ai_reset_prompt: true }),
      );
    }
    setConflictModal(null);
    enableAiApp.mutate(app.id, node);
  };

  const handleTestDelay = async (app: AiAppView) => {
    if (!model || !app.node) return;
    const proxy = proxyNameOf(model, app.node);
    if (!proxy) return;
    setTestingDelayId(app.id);
    try {
      const res = await commands.testAiAppDelay(app.id, proxy);
      if (res.status === "error") {
        showError(res.error);
      } else {
        setAppDelays((prev) => ({
          ...prev,
          [app.id]: res.data.ms != null ? `${res.data.ms} ms` : "超时",
        }));
      }
    } finally {
      setTestingDelayId(null);
    }
  };

  const handleDeleteOrHide = async (app: AiAppView) => {
    const res = await commands.deleteOrHideAiApp(app.id);
    if (res.status === "error") {
      showError(res.error);
      return;
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["aiApps"] }),
      qc.invalidateQueries({ queryKey: ["model"] }),
    ]);
    Toast.success({
      content: app.source === "custom" ? `已删除应用「${app.name}」` : `已隐藏应用「${app.name}」`,
      duration: 1.6,
      showClose: false,
    });
  };

  const handleRestore = async (app: AiAppView) => {
    const res = await commands.restoreHiddenAiApp(app.id);
    if (res.status === "error") {
      showError(res.error);
      return;
    }
    await qc.invalidateQueries({ queryKey: ["aiApps"] });
    Toast.success({ content: `已恢复应用「${app.name}」`, duration: 1.6, showClose: false });
  };

  const handleResetBuiltin = async (app: AiAppView) => {
    const res = await commands.resetBuiltinAiApp(app.id);
    if (res.status === "error") {
      showError(res.error);
      return;
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["aiApps"] }),
      qc.invalidateQueries({ queryKey: ["model"] }),
    ]);
    Toast.success({ content: `已恢复「${app.name}」默认配置`, duration: 1.6, showClose: false });
  };

  return (
    <PageFrame
      title="应用"
      extra={
        <Button
          theme="solid"
          type="primary"
          icon={<IconPlus />}
          onClick={() => setConfigModal({ open: true, app: null })}
        >
          添加应用
        </Button>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        {installedApps.length === 0 ? (
          <div style={{ padding: "48px 0" }}>
            <Empty description="暂未检测到已安装的应用，可点击右上角「添加应用」手动配置" />
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 14 }}>
            {installedApps.map((app) => {
              const hasConflict = app.enabled && app.held.length > 0;
              const nodeName = model && app.node ? nodeLabel(model, app.node) : "选择节点";
              return (
                <div key={app.id} className="routa-ai-tile">
                  <div style={{ position: "absolute", top: 10, right: 10, display: "flex", alignItems: "center", gap: 4 }}>
                    <ActionMenu
                      label={app.name}
                      items={[
                        {
                          label: "编辑配置",
                          onClick: () => setConfigModal({ open: true, app }),
                        },
                        ...(app.source === "builtin" && app.customized
                          ? [
                              {
                                label: "恢复默认配置",
                                onClick: () => void handleResetBuiltin(app),
                              },
                            ]
                          : []),
                        {
                          label: app.source === "custom" ? "删除应用" : "隐藏应用",
                          danger: app.source === "custom",
                          dividerBefore: true,
                          onClick: () => void handleDeleteOrHide(app),
                        },
                      ]}
                    />
                  </div>

                  {app.icon ? (
                    <img src={app.icon} alt="" width={42} height={42} style={{ borderRadius: 10 }} />
                  ) : (
                    <div
                      style={{
                        width: 42,
                        height: 42,
                        borderRadius: 10,
                        background: "#eef5ff",
                        color: "#0071e6",
                        fontSize: 18,
                        fontWeight: 700,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {app.name.slice(0, 1).toUpperCase()}
                    </div>
                  )}

                  <div style={{ textAlign: "center", width: "100%" }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
                      <Typography.Text strong style={{ fontSize: 15 }}>
                        {app.name}
                      </Typography.Text>
                      {app.running && (
                        <Tag size="small" color="green">
                          运行中
                        </Tag>
                      )}
                    </div>
                    {hasConflict && (
                      <div style={{ marginTop: 6 }}>
                        <button
                          type="button"
                          className="routa-conflict-pill"
                          onClick={() => app.node && void requestEnable(app, app.node)}
                        >
                          <IconAlertTriangle size="extra-small" />
                          <span>规则冲突 · 点击移交</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <div style={{ width: "100%" }}>
                    <PickerTrigger
                      label={nodeName}
                      hasValue={Boolean(app.node)}
                      onClick={() => setPickingFor(app)}
                    />
                  </div>

                  <div
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingTop: 6,
                      borderTop: "1px solid #f1f4f9",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      {app.can_launch ? (
                        <Tooltip content="启动或置前应用">
                          <Button
                            size="small"
                            className="routa-btn-neutral"
                            icon={<IconPlay size="extra-small" />}
                            onClick={() => launchAiApp.mutate(app.id)}
                          >
                            打开
                          </Button>
                        </Tooltip>
                      ) : (
                        <Button
                          size="small"
                          theme="borderless"
                          onClick={() => setConfigModal({ open: true, app })}
                        >
                          绑定启动程序
                        </Button>
                      )}
                      {app.node && coreRunning && (
                        <Button
                          size="small"
                          theme="borderless"
                          loading={testingDelayId === app.id}
                          icon={<IconRefresh size="extra-small" />}
                          onClick={() => void handleTestDelay(app)}
                        >
                          {appDelays[app.id] ?? "测速"}
                        </Button>
                      )}
                    </div>

                    <Switch
                      size="small"
                      className={hasConflict ? "routa-switch-pending" : undefined}
                      aria-label={`启用 ${app.name}`}
                      checked={app.enabled}
                      disabled={enableAiApp.isPending || disableAiApp.isPending}
                      onChange={(checked) => {
                        if (checked) {
                          if (!app.node) {
                            setPickingFor(app);
                            return;
                          }
                          void requestEnable(app, app.node);
                        } else {
                          disableAiApp.mutate(app.id);
                        }
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {uninstalledApps.length > 0 && (
          <div>
            <Typography.Text type="tertiary" size="small" style={{ display: "block", marginBottom: 10 }}>
              未安装的预设应用（{uninstalledApps.length}）
            </Typography.Text>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 12 }}>
              {uninstalledApps.map((app) => (
                <div key={app.id} className="routa-ai-tile uninstalled">
                  {app.icon && <img src={app.icon} alt="" width={36} height={36} style={{ borderRadius: 8 }} />}
                  <Typography.Text strong>{app.name}</Typography.Text>
                  <Button
                    size="small"
                    className="routa-btn-neutral"
                    icon={<IconExternalOpen size="extra-small" />}
                    onClick={() =>
                      void commands.openAiAppDownload(app.id).then((r) => {
                        if (r.status === "error") showError(errorMessage(r.error));
                      })
                    }
                  >
                    前往下载
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}

        {hiddenApps.length > 0 && (
          <Collapse>
            <Collapse.Panel itemKey="hidden" header={`已隐藏的内置应用（${hiddenApps.length}）`}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, paddingTop: 4 }}>
                {hiddenApps.map((app) => (
                  <Tag key={app.id} size="large" color="white" style={{ border: "1px solid #e5e8ef", padding: "4px 10px" }}>
                    <span style={{ marginRight: 8 }}>{app.name}</span>
                    <Button
                      size="small"
                      theme="borderless"
                      type="primary"
                      style={{ padding: 0, height: 18 }}
                      onClick={() => void handleRestore(app)}
                    >
                      恢复
                    </Button>
                  </Tag>
                ))}
              </div>
            </Collapse.Panel>
          </Collapse>
        )}
      </div>

      {configModal.open && (
        <AppConfigModal
          initial={configModal.app}
          fromRuleId={configModal.fromRuleId}
          onClose={() => setConfigModal({ open: false, app: null })}
        />
      )}

      {pickingFor && (
        <NodePickerModal
          visible
          title={`选择节点 · ${pickingFor.name}`}
          value={pickingFor.node}
          onCancel={() => setPickingFor(null)}
          onPick={(node) => {
            const target = pickingFor;
            setPickingFor(null);
            void requestEnable(target, node);
          }}
        />
      )}

      <Modal
        visible={conflictModal !== null}
        title={
          conflictModal && conflictModal.conflicts.length > 0
            ? "移交进程规则冲突"
            : `启用 ${conflictModal?.app.name ?? ""}`
        }
        onCancel={() => setConflictModal(null)}
        width={480}
        className="routa-fixed-modal"
        getPopupContainer={getWindowBodyContainer}
        footer={
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button className="routa-btn-neutral" onClick={() => setConflictModal(null)}>
              取消
            </Button>
            <Button theme="solid" type="primary" onClick={() => void confirmEnable()}>
              {conflictModal && conflictModal.conflicts.length > 0 ? "确认移交并启用" : "确认启用"}
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {conflictModal && conflictModal.conflicts.length > 0 && (
            <InlineAlert
              type="warning"
              description={`以下进程正由手动进程分流规则接管，确认后将移交给「${conflictModal.app.name}」管理：${conflictModal.conflicts.map((c) => `${c.process}（来自「${c.rule_name}」）`).join("、")}`}
            />
          )}
          {conflictModal?.app.running && (
            <>
              <Typography.Text style={{ lineHeight: 1.6 }}>
                「{conflictModal.app.name}」当前正在运行，切换代理规则时会断开现有连接以确保流量走新节点。
              </Typography.Text>
              <Checkbox
                checked={skipResetPrompt}
                onChange={(e) => setSkipResetPrompt(Boolean(e.target.checked))}
              >
                下次不再提示
              </Checkbox>
            </>
          )}
        </div>
      </Modal>
    </PageFrame>
  );
}
