import { useMemo, useState } from "react";
import {
  Button,
  Empty,
  Input,
  Modal,
  Popover,
  Radio,
  RadioGroup,
  Select,
  SideSheet,
  Switch,
  Tag,
  Toast,
  Typography,
} from "@douyinfe/semi-ui-19";
import { IconDelete, IconPlus, IconRefresh, IconSearch } from "@douyinfe/semi-icons";
import { useNavigate } from "react-router-dom";
import type {
  FaultPolicy,
  NodeRef,
  ProcessEntry,
  ProcessRule,
} from "../bindings";
import {
  errorMessage,
  useModel,
  useStatus,
  useTestDelays,
} from "../api/client";
import {
  useDeleteProcessRule,
  useFlows,
  useProcRouteInstall,
  useProcRouteRetry,
  useProcRouteStatus,
  useRemoveLearnedPath,
  useRunningProcesses,
  useSaveProcessRuleConfirmed,
} from "../api/procroute";
import { desktopApi, useDesktopMutation } from "../api/desktop";
import { delayText, formatBytes } from "../lib/format";
import { nodeLabel, proxyNameOf } from "../lib/refs";
import { ConfirmDeleteModal } from "../components/ConfirmModal";
import { NodePickerModal } from "../components/NodePickerModal";
import {
  ActionMenu,
  getWindowBodyContainer,
  InfoButton,
  InlineAlert,
  PageFrame,
  PickerTrigger,
} from "../components/Primitives";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import "./process-routing/process-routing.css";

function ruleDisplayName(r: ProcessRule): string {
  return r.name.trim() || r.processes[0]?.value || "未命名规则";
}

function ProcessRuleModal({
  initial,
  onClose,
}: {
  initial: ProcessRule | null;
  onClose: () => void;
}) {
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: runningProcs = [] } = useRunningProcesses();
  const saveRule = useSaveProcessRuleConfirmed({ errorFeedback: "local" });
  const isEdit = Boolean(initial);

  const [name, setName] = useState(initial?.name ?? "");
  const [processes, setProcesses] = useState<ProcessEntry[]>(initial?.processes ?? []);
  const [procInput, setProcInput] = useState("");
  const [node, setNode] = useState<NodeRef | null>(initial?.node ?? null);
  const [iface, setIface] = useState<string | null>(initial?.interface ?? null);
  const [onFault, setOnFault] = useState<FaultPolicy>(initial?.on_fault ?? "Direct");
  const [resetOnChange, setResetOnChange] = useState(initial?.reset_on_change ?? true);
  const [userEnabled, setUserEnabled] = useState(initial?.user_enabled ?? true);
  const [pickingNode, setPickingNode] = useState(false);
  const [error, setError] = useState("");

  const addProcess = (raw: string) => {
    const v = raw.trim();
    if (!v) return;
    const isPath = v.includes("\\") || v.includes("/");
    const entry: ProcessEntry = { kind: isPath ? "Path" : "Name", value: v };
    if (!processes.some((p) => p.value.toLowerCase() === v.toLowerCase())) {
      setProcesses([...processes, entry]);
    }
    setProcInput("");
  };

  const handleSave = async () => {
    setError("");
    if (processes.length === 0) {
      setError("请至少添加一个进程名或完整路径");
      return;
    }
    if (!node) {
      setError("请选择出站节点");
      return;
    }
    const next: ProcessRule = {
      id: initial?.id ?? `pr-${Date.now()}`,
      name: name.trim(),
      processes,
      learned: initial?.learned ?? [],
      node,
      interface: iface,
      on_fault: onFault,
      reset_on_change: resetOnChange,
      user_enabled: userEnabled,
      ai_app: initial?.ai_app ?? null,
    };
    try {
      await saveRule.mutateAsync(next);
      Toast.success({
        content: isEdit ? "分流规则已更新" : "分流规则已创建",
        duration: 1.6,
        showClose: false,
      });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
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
      .slice(0, 10);
  }, [runningProcs]);

  return (
    <>
      <Modal
        visible
        title={isEdit ? `编辑分流规则 · ${ruleDisplayName(initial!)}` : "新建分流规则"}
        onCancel={saveRule.isPending ? undefined : onClose}
        width={580}
        className="routa-fixed-modal routa-modal-h-lg"
        getPopupContainer={getWindowBodyContainer}
        footer={
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button className="routa-btn-neutral" disabled={saveRule.isPending} onClick={onClose}>
              取消
            </Button>
            <Button
              theme="solid"
              type="primary"
              loading={saveRule.isPending}
              onClick={() => void handleSave()}
            >
              {isEdit ? "保存修改" : "创建规则"}
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {error && <InlineAlert type="danger" description={error} />}

          <div>
            <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
              规则名称
            </Typography.Text>
            <Input value={name} onChange={setName} placeholder="例如：开发工具（可选）" />
          </div>

          <div>
            <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
              进程列表（进程名或完整路径）
            </Typography.Text>
            <div style={{ display: "flex", gap: 8 }}>
              <Input
                value={procInput}
                onChange={setProcInput}
                placeholder="输入进程名如 Code.exe，回车添加"
                onEnterPress={() => addProcess(procInput)}
                style={{ flex: 1 }}
              />
              <Button className="routa-btn-neutral" onClick={() => addProcess(procInput)}>
                添加
              </Button>
            </div>
            {processes.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
                {processes.map((p) => (
                  <Tag
                    key={p.value}
                    closable
                    onClose={() => setProcesses(processes.filter((x) => x.value !== p.value))}
                  >
                    {p.value}
                  </Tag>
                ))}
              </div>
            )}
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
                    onClick={() => addProcess(p.name)}
                  >
                    + {p.name}
                  </Tag>
                ))}
              </div>
            )}
          </div>

          <div>
            <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
              出站节点
            </Typography.Text>
            <PickerTrigger
              label={node && model ? nodeLabel(model, node) : "选择出站节点"}
              hasValue={Boolean(node)}
              onClick={() => setPickingNode(true)}
            />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div>
              <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
                出站网卡
              </Typography.Text>
              <Select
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

            <div>
              <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
                故障策略
              </Typography.Text>
              <RadioGroup
                type="button"
                value={onFault}
                onChange={(e) => setOnFault(e.target.value as FaultPolicy)}
              >
                <Radio value="Direct">直连</Radio>
                <Radio value="Block">阻断</Radio>
              </RadioGroup>
            </div>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <Typography.Text size="small">规则变化时断开旧连接</Typography.Text>
            <Switch size="small" checked={resetOnChange} onChange={setResetOnChange} />
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <Typography.Text size="small">启用此规则</Typography.Text>
            <Switch size="small" checked={userEnabled} onChange={setUserEnabled} />
          </div>
        </div>
      </Modal>

      {pickingNode && (
        <NodePickerModal
          visible
          nested
          title="选择出站节点"
          value={node}
          onCancel={() => setPickingNode(false)}
          onPick={(n) => {
            setNode(n);
            setPickingNode(false);
          }}
        />
      )}
    </>
  );
}

export function ProcessRoutingPage() {
  const navigate = useNavigate();
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: procStatus } = useProcRouteStatus();
  const flows = useFlows();
  const testDelays = useTestDelays();
  const deleteRule = useDeleteProcessRule();
  const removeLearned = useRemoveLearnedPath();
  const installComp = useProcRouteInstall();
  const retryComp = useProcRouteRetry();
  const desktopMut = useDesktopMutation((fn: () => Promise<unknown>) => fn());
  const { showError } = useApplyResult();

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "enabled" | "block" | "disabled">("all");
  const [editing, setEditing] = useState<{ open: boolean; rule: ProcessRule | null }>({
    open: false,
    rule: null,
  });
  const [deleting, setDeleting] = useState<ProcessRule | null>(null);
  const [pickingFor, setPickingFor] = useState<ProcessRule | null>(null);
  const [flowsRule, setFlowsRule] = useState<ProcessRule | null>(null);

  const manualRules = useMemo(
    () => (model?.process_routing.rules ?? []).filter((r) => !r.ai_app),
    [model],
  );
  const coreRunning = status?.core === "Running";

  const counts = useMemo(
    () => ({
      all: manualRules.length,
      enabled: manualRules.filter((r) => r.user_enabled).length,
      block: manualRules.filter((r) => r.user_enabled && r.on_fault === "Block").length,
      disabled: manualRules.filter((r) => !r.user_enabled).length,
    }),
    [manualRules],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return manualRules.filter((r) => {
      if (filter === "enabled" && !r.user_enabled) return false;
      if (filter === "block" && !(r.user_enabled && r.on_fault === "Block")) return false;
      if (filter === "disabled" && r.user_enabled) return false;
      if (!q) return true;
      return `${ruleDisplayName(r)} ${r.processes.map((p) => p.value).join(" ")}`
        .toLowerCase()
        .includes(q);
    });
  }, [manualRules, filter, search]);

  const allRuleProxies = useMemo(() => {
    if (!model) return [];
    return Array.from(
      new Set(
        manualRules
          .map((r) => (r.node ? proxyNameOf(model, r.node) : null))
          .filter((p): p is string => Boolean(p)),
      ),
    );
  }, [manualRules, model]);

  const comp = procStatus?.component;
  const compBanner = useMemo(() => {
    if (!comp || comp === "Running") return null;
    if (comp === "NotInstalled") {
      return {
        type: "warning" as const,
        text: "进程分流组件尚未安装，启用分流规则前需安装系统分流服务（需要管理员授权）。",
        actionLabel: "立即安装",
        onAction: () => installComp.mutate(),
      };
    }
    if (comp === "NeedsUpdate") {
      return {
        type: "warning" as const,
        text: "进程分流组件有新版本可用，建议更新以保持分流规则正常工作。",
        actionLabel: "更新组件",
        onAction: () => installComp.mutate(),
      };
    }
    return {
      type: "danger" as const,
      text:
        typeof comp === "object" && "Error" in comp
          ? `进程分流组件异常：${comp.Error.message}`
          : "进程分流组件未运行，分流规则暂无法生效。",
      actionLabel: "重新连接",
      onAction: () => retryComp.mutate(),
    };
  }, [comp, installComp, retryComp]);

  const handleToggleRule = async (r: ProcessRule, enabled: boolean) => {
    try {
      await desktopMut.mutateAsync(() => desktopApi.setRuleEnabled(r.id, enabled));
    } catch (e) {
      showError(errorMessage(e));
    }
  };

  const handleChangeNode = async (r: ProcessRule, node: NodeRef) => {
    try {
      await desktopMut.mutateAsync(() => desktopApi.changeNode(r.id, node));
    } catch (e) {
      showError(errorMessage(e));
    }
  };

  const ruleFlows = useMemo(
    () => (flowsRule ? flows.filter((f) => f.rule_id === flowsRule.id) : []),
    [flows, flowsRule],
  );

  return (
    <PageFrame
      title={
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
            进程分流
          </Typography.Title>
          <InfoButton
            label="查看进程分流说明"
            content="按 Windows 进程名或完整路径直接劫持流量并转发至指定节点；支持故障阻断（防裸连）与自动学习路径。"
          />
        </div>
      }
      extra={
        <div style={{ display: "flex", gap: 8 }}>
          <Button
            className="routa-btn-neutral"
            icon={<IconRefresh />}
            disabled={!coreRunning || allRuleProxies.length === 0}
            onClick={() => testDelays.mutate(allRuleProxies)}
          >
            全部测速
          </Button>
          <Button
            theme="solid"
            type="primary"
            icon={<IconPlus />}
            onClick={() => setEditing({ open: true, rule: null })}
          >
            新建规则
          </Button>
        </div>
      }
      toolbar={
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {compBanner && (
            <InlineAlert
              type={compBanner.type}
              description={compBanner.text}
              action={
                <Button size="small" theme="solid" type="primary" onClick={compBanner.onAction}>
                  {compBanner.actionLabel}
                </Button>
              }
            />
          )}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <Input
              prefix={<IconSearch />}
              placeholder="搜索规则名称或进程"
              value={search}
              onChange={setSearch}
              showClear
              style={{ width: 240 }}
            />
            <RadioGroup
              type="button"
              value={filter}
              onChange={(e) => setFilter(e.target.value as typeof filter)}
            >
              <Radio value="all">全部 {counts.all}</Radio>
              <Radio value="enabled">已启用 {counts.enabled}</Radio>
              <Radio value="block">阻断保护 {counts.block}</Radio>
              <Radio value="disabled">已停用 {counts.disabled}</Radio>
            </RadioGroup>
          </div>
        </div>
      }
    >
      {filtered.length === 0 ? (
        <div style={{ padding: "64px 0", display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
          <Empty description={search.trim() || filter !== "all" ? "未找到匹配的分流规则" : "暂无进程分流规则"} />
          {(search.trim() || filter !== "all") && (
            <Button
              size="small"
              className="routa-btn-neutral"
              onClick={() => {
                setSearch("");
                setFilter("all");
              }}
            >
              清空筛选条件
            </Button>
          )}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {filtered.map((r) => {
            const act = procStatus?.actions[r.id];
            const proxy = model && r.node ? proxyNameOf(model, r.node) : null;
            const delay = proxy ? status?.delays[proxy] : undefined;
            const ruleFlowCount = flows.filter((f) => f.rule_id === r.id).length;
            const nodeText = model && r.node ? nodeLabel(model, r.node) : "未选节点";

            return (
              <div
                key={r.id}
                style={{
                  background: "#ffffff",
                  border: "1px solid #e5e8ef",
                  borderRadius: 12,
                  padding: "14px 18px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                  opacity: r.user_enabled ? 1 : 0.72,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0 }}>
                    <Typography.Text strong style={{ fontSize: 15 }}>
                      {ruleDisplayName(r)}
                    </Typography.Text>
                    <Tag
                      size="small"
                      color={
                        !r.user_enabled
                          ? "grey"
                          : act?.action === "Proxy"
                            ? "green"
                            : act?.action === "Failed"
                              ? "red"
                              : "blue"
                      }
                    >
                      {!r.user_enabled
                        ? "未启用"
                        : act?.action === "Proxy"
                          ? "已代理"
                          : act?.action === "Block"
                            ? "阻断中"
                            : act?.action === "Failed"
                              ? "异常"
                              : "待生效"}
                    </Tag>
                    {r.on_fault === "Block" && (
                      <Tag size="small" color="amber">
                        故障阻断
                      </Tag>
                    )}
                    {r.learned.length > 0 && (
                      <Popover
                        trigger="click"
                        position="bottomLeft"
                        content={
                          <div style={{ width: 340, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                            <Typography.Text strong size="small">
                              已学习路径（用于故障阻断防火墙）
                            </Typography.Text>
                            {r.learned.map((lp) => (
                              <div
                                key={lp}
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  fontSize: 12,
                                }}
                              >
                                <span
                                  title={lp}
                                  style={{
                                    flex: 1,
                                    minWidth: 0,
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {lp}
                                </span>
                                <Button
                                  size="small"
                                  theme="borderless"
                                  type="danger"
                                  icon={<IconDelete size="extra-small" />}
                                  onClick={() => removeLearned.mutate(r.id, lp)}
                                >
                                  移除
                                </Button>
                              </div>
                            ))}
                          </div>
                        }
                      >
                        <Button size="small" theme="borderless" style={{ height: 22, fontSize: 12 }}>
                          已学习 {r.learned.length} 个路径
                        </Button>
                      </Popover>
                    )}
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                    <Button
                      size="small"
                      theme="borderless"
                      onClick={() => setFlowsRule(r)}
                    >
                      {ruleFlowCount} 个连接
                    </Button>
                    <Switch
                      size="small"
                      aria-label={`启用规则 ${ruleDisplayName(r)}`}
                      checked={r.user_enabled}
                      onChange={(checked) => void handleToggleRule(r, checked)}
                    />
                    <ActionMenu
                      label={ruleDisplayName(r)}
                      items={[
                        {
                          label: "编辑规则",
                          onClick: () => setEditing({ open: true, rule: r }),
                        },
                        {
                          label: "转为应用",
                          onClick: () => navigate(`/ai-apps?fromRule=${encodeURIComponent(r.id)}`),
                        },
                        {
                          label: "删除规则",
                          danger: true,
                          dividerBefore: true,
                          onClick: () => setDeleting(r),
                        },
                      ]}
                    />
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {r.processes.map((p) => (
                      <Tag key={p.value} size="small" color="white" style={{ background: "#f4f6fa", color: "#475569" }}>
                        {p.value}
                      </Tag>
                    ))}
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <div style={{ width: 220 }}>
                      <PickerTrigger
                        label={nodeText}
                        hasValue={Boolean(r.node)}
                        onClick={() => setPickingFor(r)}
                      />
                    </div>
                    {proxy && coreRunning && (
                      <Button
                        size="small"
                        className="routa-btn-neutral tabular-nums"
                        onClick={() => testDelays.mutate([proxy])}
                      >
                        {delay ? delayText(delay) : "测速"}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing.open && (
        <ProcessRuleModal
          initial={editing.rule}
          onClose={() => setEditing({ open: false, rule: null })}
        />
      )}

      {pickingFor && (
        <NodePickerModal
          visible
          title={`切换节点 · ${ruleDisplayName(pickingFor)}`}
          value={pickingFor.node ?? null}
          onCancel={() => setPickingFor(null)}
          onPick={(node) => {
            const target = pickingFor;
            setPickingFor(null);
            void handleChangeNode(target, node);
          }}
        />
      )}

      <ConfirmDeleteModal
        visible={deleting !== null}
        title="删除进程分流规则"
        text={`确定要删除规则「${deleting ? ruleDisplayName(deleting) : ""}」吗？`}
        loading={deleteRule.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          await deleteRule.mutateAsync(deleting.id);
          setDeleting(null);
        }}
      />

      <SideSheet
        visible={flowsRule !== null}
        title={`实时连接 · ${flowsRule ? ruleDisplayName(flowsRule) : ""}`}
        onCancel={() => setFlowsRule(null)}
        width={480}
        getPopupContainer={getWindowBodyContainer}
      >
        {ruleFlows.length === 0 ? (
          <div style={{ padding: "48px 0" }}>
            <Empty description="当前规则暂无活动连接" />
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {ruleFlows.map((f, i) => (
              <div
                key={`${f.pid}-${f.host}-${f.port}-${i}`}
                style={{
                  padding: "10px 12px",
                  borderRadius: 8,
                  border: "1px solid #e5e8ef",
                  background: "#ffffff",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                  fontSize: 12.5,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <Typography.Text strong className="routa-ellipsis">
                    {f.host}:{f.port}
                  </Typography.Text>
                  <Tag size="small">{f.udp ? "UDP" : "TCP"}</Tag>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", color: "#647082" }}>
                  <span className="routa-ellipsis" title={f.exe_path ?? undefined}>
                    PID {f.pid} · {(f.exe_path ?? "未知进程").split(/[\\/]/).pop()}
                  </span>
                  <span className="tabular-nums" style={{ flexShrink: 0 }}>
                    ↑ {formatBytes(f.sent)} / ↓ {formatBytes(f.received)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </SideSheet>
    </PageFrame>
  );
}
