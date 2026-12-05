import { isInterfaceUsable } from "../../lib/interfaces";
import { useMemo, useState } from "react";
import {
  Button,
  Checkbox,
  Empty,
  Input,
  Modal,
  Popover,
  Radio,
  RadioGroup,
  Select,
  SideSheet,
  Spin,
  Switch,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from "@douyinfe/semi-ui-19";
import {
  IconChevronDown,
  IconDelete,
  IconFolder,
  IconInfoCircle,
  IconPlay,
} from "@douyinfe/semi-icons";
import type {
  DelayResult,
  FaultPolicy,
  Flow,
  NodeRef,
  ProcessEntry,
  ProcessRule,
} from "../../bindings";
import {
  errorMessage,
  useCoreControl,
  useModel,
  useStatus,
  useTestDelays,
} from "../../api/client";
import {
  useFlows,
  useProcRouteInstall,
  useProcRouteRetry,
  useProcRouteStatus,
  useRunningProcesses,
  useSaveProcessRuleConfirmed,
} from "../../api/procroute";
import {
  delayText,
  delayTone,
  formatBytes,
  formatDuration,
  formatRate,
} from "../../lib/format";
import {
  chipLabel,
  cleanEntry,
  defaultKind,
  entryError,
  fileName,
  groupsOf,
  isAppRule,
  ruleNode,
  ruleLabel,
  type ProcessGroup,
} from "../../lib/processRule";
import { expandMembers, nodeLabel, proxyNameOf } from "../../lib/refs";
import { NodePickerModal } from "../../components/NodePickerModal";
import { ProcessRoutingAlerts } from "../../components/ProcessRoutingAlerts";
import {
  getWindowBodyContainer,
  InfoButton,
  InlineAlert,
  PickerTrigger,
} from "../../components/Primitives";

function middleEllipsis(text: string, maxLen = 40): string {
  if (text.length <= maxLen) return text;
  const keep = Math.max(8, Math.floor((maxLen - 1) / 2));
  return `${text.slice(0, keep)}…${text.slice(-keep)}`;
}

export function ShieldIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0, display: "block" }}
    >
      <path
        d="M8 1.6L2.8 3.7v4.1c0 3.3 2.2 5.9 5.2 6.7 3-.8 5.2-3.4 5.2-6.7V3.7L8 1.6Z"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      <path
        d="M5.7 8.1l1.6 1.5 3.1-3.2"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface ProcessRuleVM {
  rule: ProcessRule;
  label: string;
  groups: ProcessGroup[];
  hasPathSpecific: boolean;
  nodeValid: boolean;
  nodeName: string;
  nodeSource: string;
  proxyName: string | null;
  delay?: DelayResult;
  delayPending: boolean;
  customIfaceName: string | null;
  interfaceUnavailable: boolean;
  guardTone: "ok" | "block" | "warn" | "err" | "off";
  guardText: string;
  guardReason: string | null;
  isLive: boolean;
  cardTone: "ok" | "block" | "warn" | "err" | "off";
  flows: Flow[];
  upBps: number;
  downBps: number;
  totalBytes: number;
}

export function useProcessRoutingModel() {
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: procStatus } = useProcRouteStatus();
  const flows = useFlows();
  const testDelays = useTestDelays();

  const items = useMemo<ProcessRuleVM[]>(() => {
    const core = status?.core;
    const component = procStatus?.component;
    const coreRunning = core === "Running";
    const compRunning = component === "Running";
    const manualRules = (model?.process_routing.rules ?? []).filter((r) => !isAppRule(r));
    const interfaces = status?.interfaces ?? [];

    return manualRules.map((rule) => {
      const label = ruleLabel(rule);
      const groups = groupsOf(rule.processes);
      const hasPathSpecific = rule.processes.some((p) => p.kind === "Path");
      const rNode = ruleNode(rule);
      const nodeValid =
        !rNode || !model || expandMembers(model, [rNode]).length > 0;
      const nodeName = rule.target === "Direct" ? "直连" : model && rNode ? nodeLabel(model, rNode) : "未选择节点";
      const nodeSource = rNode
        ? "subscription_id" in rNode
          ? (model?.subscriptions.find((s) => s.id === rNode.subscription_id)?.name ??
            "订阅节点")
          : "手动节点"
        : "";
      const proxyName =
        model && rNode && nodeValid ? proxyNameOf(model, rNode) : null;
      const delay = proxyName ? status?.delays[proxyName] : undefined;
      const delayPending = testDelays.waiting(proxyName, delay);

      const nic = interfaces.find(i => i.guid === rule.interface);
      const customIfaceName = rule.interface ? nic?.friendly_name ?? rule.interface_name ?? rule.interface : null;
      const interfaceUnavailable = Boolean(status && rule.interface && (!nic || !isInterfaceUsable(nic)));

      const view = procStatus?.actions[rule.id];
      let guardTone: ProcessRuleVM["guardTone"] = "off";
      let guardText = "未启用";
      let guardReason: string | null = null;

      if (!rule.user_enabled) {
        guardTone = "off";
        guardText = "未启用";
      } else if (model && model.process_routing.pause && model.process_routing.pause !== "Active") {
        guardReason = view?.reason ?? null;
        guardText = "分流已暂停";
        if (model.process_routing.pause === "KeepBlocked" && rule.on_fault === "Block") {
          guardTone = view?.action === "Block" ? "block" : "warn";
          guardText = view?.action === "Block" ? "已暂停 · 已阻断" : "已暂停 · 阻断待确认";
        }
      } else if (!coreRunning || !compRunning) {
        if (rule.on_fault === "Block") {
          if (view?.action === "Block") {
            guardTone = "block";
            guardText = "已阻断 · 防裸连";
          } else {
            guardTone = "warn";
            guardText = "阻断待确认";
          }
        } else if (!coreRunning) {
          guardTone = typeof core === "object" && core !== null ? "err" : "warn";
          guardText = core === "Starting" ? "启动中 · 暂直连" : "内核未运行 · 直连";
        } else {
          guardTone = typeof component === "object" && component !== null ? "err" : "warn";
          guardText =
            component === "OwnedByOtherUser" ? "组件被占用 · 直连" : "组件未就绪 · 直连";
        }
      } else if (!rule.target || !nodeValid) {
        guardTone = "err";
        guardText = !rNode ? "未配节点" : "节点失效";
      } else if (!view) {
        guardTone = "warn";
        guardText = "状态未知";
      } else {
        guardReason = view.reason;
        const map: Record<string, { text: string; tone: ProcessRuleVM["guardTone"] }> = {
          Proxy: { text: "已代理", tone: "ok" },
          Direct: { text: "已直连", tone: "warn" },
          Block: { text: "已阻断", tone: "err" },
          Pending: { text: "应用中", tone: "off" },
          Failed: { text: "应用失败", tone: "err" },
          Unknown: { text: "状态未知", tone: "warn" },
        };
        const cfg = map[view.action] ?? { text: view.action, tone: "off" as const };
        const directReady = rule.target === "Direct" && view.action === "Direct" && !view.reason && procStatus?.tun_ready;
        guardTone = directReady ? "ok" : cfg.tone;
        guardText = cfg.text;
      }

      const isLive =
        rule.user_enabled &&
        coreRunning &&
        compRunning &&
        !!procStatus?.tun_ready && !interfaceUnavailable && nodeValid &&
        (view?.action === "Proxy" || (rule.target === "Direct" && view?.action === "Direct" && !view.reason));

      const cardTone: ProcessRuleVM["cardTone"] = !rule.user_enabled
        ? "off"
        : guardTone === "err"
          ? "err"
          : guardTone === "block"
            ? "block"
            : guardTone === "warn"
              ? "warn"
              : rule.on_fault === "Block"
                ? "block"
                : "ok";

      const ruleFlows = flows.filter((f) => f.rule_id === rule.id);
      const upBps = isLive ? (view?.up_bps ?? 0) : 0;
      const downBps = isLive ? (view?.down_bps ?? 0) : 0;
      const totalBytes = ruleFlows.reduce((sum, f) => sum + f.sent + f.received, 0);

      return {
        rule,
        label,
        groups,
        hasPathSpecific,
        nodeValid,
        nodeName,
        nodeSource,
        proxyName,
        delay,
        delayPending,
        customIfaceName,
        interfaceUnavailable,
        guardTone,
        guardText,
        guardReason,
        isLive,
        cardTone,
        flows: ruleFlows,
        upBps,
        downBps,
        totalBytes,
      };
    });
  }, [model, status, procStatus, flows, testDelays]);

  const stats = useMemo(() => {
    const enabledCount = items.filter((x) => x.rule.user_enabled).length;
    const liveCount = items.filter((x) => x.isLive).length;
    const blockCount = items.filter(
      (x) => x.rule.user_enabled && x.rule.on_fault === "Block",
    ).length;
    const totalFlows = items.reduce((s, x) => s + x.flows.length, 0);
    const totalUpBps = items.reduce((s, x) => s + x.upBps, 0);
    const totalDownBps = items.reduce((s, x) => s + x.downBps, 0);
    const testableProxies = Array.from(
      new Set(
        items.filter((x) => x.rule.user_enabled && x.proxyName).map((x) => x.proxyName!),
      ),
    );
    const allProxies = Array.from(
      new Set(items.filter((x) => x.proxyName).map((x) => x.proxyName!)),
    );
    return {
      totalCount: items.length,
      enabledCount,
      liveCount,
      blockCount,
      totalFlows,
      totalUpBps,
      totalDownBps,
      testableProxies: testableProxies.length > 0 ? testableProxies : allProxies,
    };
  }, [items]);

  return { items, stats };
}

/** 严格无 Tooltip 与 title 属性的延迟测速按钮 */
export function ProcessDelayButton({
  vm,
  coreRunning,
  showDivider = false,
  onTest,
}: {
  vm: ProcessRuleVM;
  coreRunning: boolean;
  showDivider?: boolean;
  onTest: () => void;
}) {
  const disabled = !vm.rule.user_enabled || !vm.proxyName;
  const canClick = !disabled && coreRunning && !vm.delayPending;

  const text = vm.delayPending
    ? "测速中"
    : !vm.rule.user_enabled
      ? "—"
      : !vm.proxyName
        ? "—"
        : !coreRunning
          ? "未运行"
          : vm.delay?.stale
            ? "待重测"
            : vm.delay?.error ? "测速不可达" : vm.delay ? delayText(vm.delay) : "测速";

  const tone =
    vm.delayPending ||
    !vm.rule.user_enabled ||
    !vm.proxyName ||
    !coreRunning ||
    !vm.delay ||
    vm.delay.stale
      ? "muted"
      : delayTone(vm.delay.ms);

  const color =
    tone === "green"
      ? "#0F8A43"
      : tone === "amber"
        ? "#B45309"
        : tone === "red"
          ? "#C42B1C"
          : "#5B677A";

  return (
    <>
      {showDivider && <span className="pr-exit-divider" aria-hidden="true" />}
      <button
        type="button"
        className="pr-delay-btn tabular-nums"
        disabled={!canClick}
        aria-label={
          canClick ? `重新测量 ${vm.label} 节点延迟，当前 ${text}` : `${vm.label} 延迟 ${text}`
        }
        style={{ color }}
        onClick={(e) => {
          e.stopPropagation();
          if (canClick) onTest();
        }}
      >
        {vm.delayPending ? <Spin size="small" /> : text}
      </button>
    </>
  );
}

/** 按需展示分流说明（符合 AGENTS.md 减少常驻说明规则） */
export function HelpInfoPopover() {
  const { data: model } = useModel();
  return (
    <Popover
      trigger="click"
      clickToHide
      position="bottomLeft"
      content={
        <div className="pr-help-popover">
          <div className="pr-help-title">进程分流行为说明</div>
          <div className="pr-help-item">
            <strong>TUN DNS：</strong>
            {model?.settings.dns_mode === "System" ? "使用系统 DNS，本地 DNS 可看到应用查询的域名。"
              : "使用 Fake-IP。局域网、联网检测和时间同步域名返回真实地址。"}
          </div>
          <div className="pr-help-item">
            <strong>换节点与连接重置：</strong>
            支持直接切换节点；若规则开启了「规则变化时断开旧连接」，已有 TCP 连接会断开并立即重连到新节点。
          </div>
          <div className="pr-help-item">
            <strong>故障阻断保护：</strong>
            启用后，Routa 会自动记录曾命中的程序路径；当 Routa 退出或组件异常时，系统防火墙将继续拦截这些路径防止裸连。
          </div>
        </div>
      }
    >
      <button
        type="button"
        className="pr-help-btn"
        aria-label="查看分流说明与连接行为"
      >
        <IconInfoCircle size="small" />
      </button>
    </Popover>
  );
}

/** 内核未运行时的就近恢复横幅（组件异常由 ProcessRoutingAlerts 统一处理） */
export function CoreStoppedBanner() {
  const { data: status } = useStatus();
  const coreCtrl = useCoreControl();
  const core = status?.core;
  if (!core || core === "Running") return null;
  const starting = core === "Starting";
  const crashed = typeof core === "object" && core !== null && "Crashed" in core;

  return (
    <InlineAlert
      type={crashed ? "danger" : "warning"}
      description={
        starting
          ? "mihomo 内核正在启动中，进程分流规则即将恢复生效…"
          : crashed
            ? `mihomo 内核异常退出（退出码 ${core.Crashed.exit_code ?? "未知"}），规则暂无法通过代理转发。`
            : "mihomo 内核当前已停止，进程分流规则暂时无法转发流量。"
      }
      action={
        !starting && (
          <Button
            size="small"
            theme="solid"
            type={crashed ? "danger" : "primary"}
            loading={coreCtrl.start.isPending || coreCtrl.restart.isPending}
            icon={<IconPlay size="small" />}
            onClick={() => (crashed ? coreCtrl.restart.mutate() : coreCtrl.start.mutate())}
          >
            {crashed ? "重启内核" : "启动内核"}
          </Button>
        )
      }
    />
  );
}

/** 统一引擎状态预警横幅：单条合并呈现，避免内核与组件同时异常时双横幅叠加挤压首屏 */
export function RoutingEngineAlerts() {
  const { data: status } = useStatus();
  const { data: procStatus } = useProcRouteStatus();
  const coreCtrl = useCoreControl();
  const installComp = useProcRouteInstall();
  const retryComp = useProcRouteRetry();

  const core = status?.core;
  const component = procStatus?.component;
  const coreBad = Boolean(core && core !== "Running");
  const compBad = Boolean(component && component !== "Running");
  if (procStatus?.guard_state === "Unsupported") return <InlineAlert type="info" description="当前平台暂不支持应用分流。" />;
  if (!coreBad && !compBad) {
    return <ProcessRoutingAlerts />;
  }

  if (coreBad && compBad && component) {
    const coreStarting = core === "Starting";
    const coreCrashed = typeof core === "object" && core !== null;
    const compError = typeof component === "object" && component !== null && "Error" in component;
    const compActionText =
      component === "NotInstalled"
        ? "安装组件"
        : component === "NeedsUpdate"
          ? "更新组件"
          : component === "Stopped"
            ? "启动组件"
            : compError
              ? "修复组件"
              : null;
    const componentBusy = installComp.isPending || retryComp.isPending;

    return (
      <InlineAlert
        type={coreCrashed || compError ? "danger" : "warning"}
        description={
          `mihomo 内核${coreStarting ? "正在启动" : coreCrashed ? "异常退出" : "未运行"}且服务组件未就绪，规则暂无法转发。`
        }
        action={
          <>
            {!coreStarting && (
              <Button
                size="small"
                theme="solid"
                type={coreCrashed ? "danger" : "primary"}
                loading={coreCtrl.start.isPending || coreCtrl.restart.isPending}
                icon={<IconPlay size="small" />}
                onClick={() =>
                  coreCrashed ? coreCtrl.restart.mutate() : coreCtrl.start.mutate()
                }
              >
                {coreCrashed ? "重启内核" : "启动内核"}
              </Button>
            )}
            {compActionText && (
              <Button
                size="small"
                className="routa-btn-neutral"
                loading={componentBusy}
                onClick={() =>
                  component === "Stopped" || compError
                    ? retryComp.mutate()
                    : installComp.mutate()
                }
              >
                {compActionText}
              </Button>
            )}
          </>
        }
      />
    );
  }

  if (compBad) return <ProcessRoutingAlerts />;
  return <CoreStoppedBanner />;
}

export function GuardStatusBadge({
  vm,
  showDot = true,
}: {
  vm: ProcessRuleVM;
  showDot?: boolean;
}) {
  return (
    <span className={`pr-guard-pill ${vm.guardTone}`}>
      {showDot &&
        (vm.guardTone === "block" ? (
          <ShieldIcon size={11} />
        ) : (
          <span
            className="pr-status-dot"
            style={{
              background:
                vm.guardTone === "ok"
                  ? "#12A150"
                  : vm.guardTone === "warn"
                    ? "#D97706"
                    : vm.guardTone === "err"
                      ? "#C42B1C"
                      : "#94A3B8",
            }}
          />
        ))}
      <span>{vm.guardText}</span>
      {vm.guardReason && <span style={{ opacity: 0.8 }}>· {vm.guardReason}</span>}
    </span>
  );
}

export function ProcessChip({ g }: { g: ProcessGroup }) {
  const scopeText = [...(g.hasName ? ["所有位置（按进程名）"] : []), ...g.paths].join("\n");
  return (
    <Tooltip content={scopeText}>
      <span className={`pr-soft-tag ${g.paths.length > 0 ? "path" : ""}`}>
        {g.paths.length > 0 && <IconFolder size="extra-small" />}
        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{chipLabel(g)}</span>
      </span>
    </Tooltip>
  );
}

/** 固定高度友好的学习路径 Popover，避免卡片/列表高度跳动 */
export function LearnedPathsPopover({
  ruleId,
  paths,
  onRemove,
}: {
  ruleId: string;
  paths: string[];
  onRemove: (ruleId: string, path: string) => void;
}) {
  if (paths.length === 0) return null;
  return (
    <Popover
      trigger="click"
      clickToHide
      position="bottomLeft"
      content={
        <div className="pr-learned-popover" onClick={(e) => e.stopPropagation()}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Typography.Text strong size="small">
              已自动记录的程序位置（{paths.length}）
            </Typography.Text>
            <Typography.Text type="tertiary" size="small">
              故障阻断保护范围
            </Typography.Text>
          </div>
          <div className="pr-learned-list">
            {paths.map((lp) => (
              <div key={lp} className="pr-learned-row">
                <Tooltip content={lp}>
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {middleEllipsis(lp, 40)}
                  </span>
                </Tooltip>
                <Button
                  size="small"
                  theme="borderless"
                  type="danger"
                  style={{ flexShrink: 0, height: 22, padding: "0 6px", fontSize: 12 }}
                  onClick={() => onRemove(ruleId, lp)}
                >
                  移除
                </Button>
              </div>
            ))}
          </div>
        </div>
      }
    >
      <button
        type="button"
        className="pr-learned-trigger tabular-nums"
        onClick={(e) => e.stopPropagation()}
      >
        <span>已学习 {paths.length} 个路径</span>
        <IconChevronDown size="extra-small" />
      </button>
    </Popover>
  );
}

/** 固定布局连接观测表格，杜绝横向溢出 */
export function RuleFlowsTable({
  flows,
  compact = false,
  emptyDescription = "当前没有代理连接",
}: {
  flows: Flow[];
  compact?: boolean;
  emptyDescription?: string;
}) {
  if (flows.length === 0) {
    return (
      <div
        style={{
          height: "100%",
          minHeight: 240,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Empty description={emptyDescription} />
      </div>
    );
  }

  return (
    <table className={`pr-flows-table ${compact ? "compact" : ""}`}>
      <thead>
        <tr>
          <th style={{ width: compact ? "17%" : "15%" }}>进程</th>
          <th style={{ width: compact ? "10%" : "9%", textAlign: "right" }}>PID</th>
          <th style={{ width: compact ? "29%" : "32%" }}>目标地址</th>
          <th style={{ width: compact ? "9%" : "8%" }}>协议</th>
          <th style={{ width: compact ? "12%" : "12%", textAlign: "right" }}>持续</th>
          <th style={{ width: compact ? "11.5%" : "12%", textAlign: "right" }}>上传</th>
          <th style={{ width: compact ? "11.5%" : "12%", textAlign: "right" }}>下载</th>
        </tr>
      </thead>
      <tbody>
        {flows.map((row, idx) => {
          const target = `${row.host}:${row.port}`;
          const exePath = row.exe_path ?? "未知进程";
          const procName = fileName(exePath);
          return (
            <tr key={`${row.pid}-${row.host}-${row.port}-${row.udp}-${idx}`}>
              <td>
                <Tooltip content={exePath}>
                  <span
                    className="pr-flow-ellipsis"
                    style={{ fontWeight: 500, color: "#0b1b33" }}
                  >
                    {procName}
                  </span>
                </Tooltip>
              </td>
              <td className="tabular-nums" style={{ textAlign: "right", color: "#4b5668" }}>
                {row.pid}
              </td>
              <td>
                <Tooltip content={target}>
                  <span
                    className="pr-flow-ellipsis"
                    style={{ fontFamily: "Consolas, monospace", fontSize: 12, color: "#1e293b" }}
                  >
                    {target}
                  </span>
                </Tooltip>
              </td>
              <td>
                <Tag
                  size="small"
                  color="white"
                  style={{ background: "#f1f4f9", color: "#475569" }}
                >
                  {row.udp ? "UDP" : "TCP"}
                </Tag>
              </td>
              <td
                className="tabular-nums"
                style={{ textAlign: "right", color: "#4b5668", whiteSpace: "nowrap" }}
              >
                {row.age_ms != null ? formatDuration(row.age_ms) : "—"}
              </td>
              <td
                className="tabular-nums"
                style={{ textAlign: "right", color: "#3b4656", whiteSpace: "nowrap" }}
              >
                {formatBytes(row.sent)}
              </td>
              <td
                className="tabular-nums"
                style={{
                  textAlign: "right",
                  color: "#0b1b33",
                  fontWeight: 500,
                  whiteSpace: "nowrap",
                }}
              >
                {formatBytes(row.received)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function RuleFlowsSideSheet({
  vm,
  onClose,
}: {
  vm: ProcessRuleVM | null;
  onClose: () => void;
}) {
  const [protoFilter, setProtoFilter] = useState<"all" | "tcp" | "udp">("all");

  const filteredFlows = useMemo(() => {
    if (!vm) return [];
    if (protoFilter === "tcp") return vm.flows.filter((f) => !f.udp);
    if (protoFilter === "udp") return vm.flows.filter((f) => f.udp);
    return vm.flows;
  }, [vm, protoFilter]);

  return (
    <SideSheet
      title={vm ? `${vm.label} · 实时命中连接` : ""}
      visible={!!vm}
      onCancel={onClose}
      width={780}
      bodyStyle={{
        padding: "16px 20px",
        display: "flex",
        flexDirection: "column",
        height: "100%",
      }}
      getPopupContainer={getWindowBodyContainer}
    >
      {vm && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 12,
            height: "100%",
            minHeight: 0,
          }}
        >
          <div
            style={{
              padding: "10px 14px",
              borderRadius: 10,
              background: "#f8fafc",
              border: "1px solid #e5e8ef",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
              flexShrink: 0,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <GuardStatusBadge vm={vm} />
              <span style={{ fontSize: 12.5, fontWeight: 600, color: "#0b1b33" }}>
                {vm.nodeName}
              </span>
              <span className="tabular-nums" style={{ fontSize: 12, color: "#647082" }}>
                {vm.isLive
                  ? `↓ ${formatRate(vm.downBps)} · ↑ ${formatRate(vm.upBps)}`
                  : "实时流量 —"}
              </span>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {(["all", "tcp", "udp"] as const).map((k) => {
                const active = protoFilter === k;
                const count =
                  k === "all"
                    ? vm.flows.length
                    : k === "tcp"
                      ? vm.flows.filter((f) => !f.udp).length
                      : vm.flows.filter((f) => f.udp).length;
                const text = k === "all" ? "全部" : k.toUpperCase();
                return (
                  <button
                    key={k}
                    type="button"
                    className={`pr-filter-chip ${active ? "active" : ""}`}
                    style={{ height: 24, padding: "0 9px" }}
                    onClick={() => setProtoFilter(k)}
                  >
                    <span>{text}</span>
                    <span className="pr-filter-count tabular-nums">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <Typography.Text type="tertiary" size="small" style={{ flexShrink: 0 }}>
            显示 mihomo 当前记录的该规则进程连接。
          </Typography.Text>

          <div
            className="routa-scroll-panel"
            style={{
              flex: 1,
              minHeight: 0,
              border: "1px solid #eef1f6",
              borderRadius: 10,
              background: "#ffffff",
            }}
          >
            <RuleFlowsTable
              flows={filteredFlows}
              emptyDescription={
                vm.flows.length === 0
                  ? "当前没有代理连接"
                  : `当前没有 ${protoFilter.toUpperCase()} 连接`
              }
            />
          </div>
        </div>
      )}
    </SideSheet>
  );
}

function ProcessGroupChipPopover({
  group,
  entries,
  runningPaths,
  onAddEntry,
  onChangeEntries,
}: {
  group: ProcessGroup;
  entries: ProcessEntry[];
  runningPaths: string[];
  onAddEntry: (e: ProcessEntry) => string | null;
  onChangeEntries: (next: ProcessEntry[]) => void;
}) {
  const [offlinePathInput, setOfflinePathInput] = useState("");
  const [localErr, setLocalErr] = useState("");

  const candidatePaths = Array.from(new Set([...group.paths, ...runningPaths]));

  const commitPath = () => {
    const p = cleanEntry(offlinePathInput);
    if (!p) return;
    const errMsg = onAddEntry({ kind: "Path", value: p });
    if (errMsg) {
      setLocalErr(errMsg);
    } else {
      setLocalErr("");
      setOfflinePathInput("");
    }
  };

  return (
    <Popover
      trigger="click"
      position="bottomLeft"
      onVisibleChange={(vis) => {
        if (!vis) setLocalErr("");
      }}
      content={
        <div
          style={{ width: 344, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}
        >
          <Typography.Text strong size="small">
            {group.name} 匹配范围
          </Typography.Text>
          <Checkbox
            checked={group.hasName}
            disabled={group.hasName && group.paths.length === 0}
            onChange={(e) => {
              const checked = Boolean(e.target.checked);
              if (checked) {
                const errMsg = onAddEntry({ kind: "Name", value: group.name });
                if (errMsg) setLocalErr(errMsg);
                else setLocalErr("");
              } else {
                onChangeEntries(
                  entries.filter(
                    (x) =>
                      !(x.kind === "Name" && fileName(x.value).toLowerCase() === group.key),
                  ),
                );
              }
            }}
          >
            所有位置（按进程名）
          </Checkbox>
          {candidatePaths.map((cp) => {
            const active = group.paths.some((x) => x.toLowerCase() === cp.toLowerCase());
            return (
              <Checkbox
                key={cp}
                checked={active}
                disabled={active && !group.hasName && group.paths.length === 1}
                onChange={(e) => {
                  if (e.target.checked) {
                    const errMsg = onAddEntry({ kind: "Path", value: cp });
                    if (errMsg) setLocalErr(errMsg);
                    else setLocalErr("");
                  } else {
                    onChangeEntries(
                      entries.filter(
                        (x) => !(x.kind === "Path" && x.value.toLowerCase() === cp.toLowerCase()),
                      ),
                    );
                  }
                }}
              >
                <span
                  style={{
                    fontSize: 11.5,
                    fontFamily: "Consolas, monospace",
                    wordBreak: "break-all",
                  }}
                >
                  {cp}
                </span>
              </Checkbox>
            );
          })}
          <div style={{ display: "flex", gap: 6, paddingTop: 4 }}>
            <Input
              size="small"
              placeholder={`粘贴 ${group.name} 完整路径…`}
              value={offlinePathInput}
              onChange={(v) => {
                setOfflinePathInput(v);
                setLocalErr("");
              }}
              onEnterPress={commitPath}
            />
            <Button size="small" className="routa-btn-neutral" onClick={commitPath}>
              添加路径
            </Button>
          </div>
          {localErr && (
            <Typography.Text type="danger" size="small">
              {localErr}
            </Typography.Text>
          )}
          <div style={{ borderTop: "1px solid #eef1f6", paddingTop: 6 }}>
            <Button
              size="small"
              type="danger"
              theme="borderless"
              icon={<IconDelete />}
              onClick={() =>
                onChangeEntries(
                  entries.filter((x) => fileName(x.value).toLowerCase() !== group.key),
                )
              }
            >
              移除 {group.name}
            </Button>
          </div>
        </div>
      }
    >
      <span style={{ display: "inline-flex" }}>
        <Tag
          size="large"
          closable
          onClose={(_v, e) => {
            e?.stopPropagation();
            onChangeEntries(
              entries.filter((x) => fileName(x.value).toLowerCase() !== group.key),
            );
          }}
          style={{ cursor: "pointer", background: "#ffffff", border: "1px solid #dce2ec" }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            {group.paths.length > 0 && <IconFolder size="small" style={{ color: "#0071E6" }} />}
            {chipLabel(group)}
            <IconChevronDown size="extra-small" style={{ color: "#8c96a6" }} />
          </span>
        </Tag>
      </span>
    </Popover>
  );
}

export function ProcessEntriesEditor({
  entries,
  others,
  hasError = false,
  onClearError,
  onChange,
}: {
  entries: ProcessEntry[];
  others: ProcessRule[];
  hasError?: boolean;
  onClearError?: () => void;
  onChange: (entries: ProcessEntry[]) => void;
}) {
  const { data: runningProcesses = [] } = useRunningProcesses();
  const [inputVal, setInputVal] = useState("");
  const [err, setErr] = useState("");
  const groups = useMemo(() => groupsOf(entries), [entries]);

  const dedupedRunning = useMemo(() => {
    const map = new Map<string, (typeof runningProcesses)[number]>();
    for (const p of runningProcesses) {
      const k = p.exe_path.toLowerCase();
      if (!map.has(k)) map.set(k, p);
    }
    return Array.from(map.values());
  }, [runningProcesses]);

  const validateAndAdd = (e: ProcessEntry): string | null => {
    let v = e.value.trim();
    if (e.kind === "Name" && !/\.exe$/i.test(v) && !/[\\/:]/.test(v)) {
      v = `${v}.exe`;
    }
    const normalized: ProcessEntry = { kind: e.kind, value: v };
    const msg = entryError(normalized, entries, others);
    if (msg) return msg;
    onClearError?.();
    onChange([...entries, normalized]);
    return null;
  };

  const addEntry = (e: ProcessEntry): boolean => {
    const msg = validateAndAdd(e);
    setErr(msg ?? "");
    return msg === null;
  };

  const handleAddText = () => {
    const clean = cleanEntry(inputVal);
    if (!clean) return;
    const kind = defaultKind(clean);
    if (addEntry({ kind, value: kind === "Path" ? clean : fileName(clean) })) {
      setInputVal("");
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <Typography.Text strong size="small">
            进程列表
          </Typography.Text>
          <InfoButton
            label="查看进程匹配范围说明"
            content={
              "所有位置（按进程名）：同名程序装在哪里都会命中。\n指定位置（按路径）：只命中特定安装路径。\n输入纯程序名可自动补全 .exe。"
            }
          />
        </div>

        <Select
          size="small"
          filter
          placeholder="+ 从运行中进程选择…"
          style={{ width: 184 }}
          value={undefined as string | undefined}
          onChange={(val) => {
            const p = dedupedRunning.find((x) => x.exe_path === String(val ?? ""));
            if (!p) return;
            const nameTaken = others.some((r) =>
              r.processes.some(
                (e) => e.kind === "Name" && e.value.toLowerCase() === p.name.toLowerCase(),
              ),
            );
            addEntry({
              kind: nameTaken ? "Path" : "Name",
              value: nameTaken ? p.exe_path : p.name,
            });
          }}
        >
          {dedupedRunning.map((p) => (
            <Select.Option key={p.exe_path} value={p.exe_path}>
              {p.name}
            </Select.Option>
          ))}
        </Select>
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <Input
          placeholder="输入程序名（如 python）或完整 .exe 路径，回车添加"
          value={inputVal}
          validateStatus={err ? "error" : "default"}
          onChange={(v) => {
            setInputVal(v);
            setErr("");
          }}
          onEnterPress={handleAddText}
          style={{ flex: 1 }}
        />
        <Button className="routa-btn-neutral" style={{ flexShrink: 0 }} onClick={handleAddText}>
          添加
        </Button>
      </div>

      {err && (
        <Typography.Text type="danger" size="small" style={{ marginTop: -2 }}>
          {err}
        </Typography.Text>
      )}

      <div
        style={{
          minHeight: 46,
          padding: 8,
          borderRadius: 8,
          background: hasError && groups.length === 0 ? "#fff7f7" : "#f8fafc",
          border: `1px solid ${hasError && groups.length === 0 ? "#c42b1c" : "#e5e8ef"}`,
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          alignItems: "center",
          transition: "border-color 140ms ease, background-color 140ms ease",
        }}
      >
        {groups.length === 0 ? (
          <Typography.Text type={hasError ? "danger" : "tertiary"} size="small">
            {hasError
              ? "请至少添加一个进程（可从运行中进程选择，或直接输入程序名）"
              : "暂未添加任何进程（添加后点击标签可细调按名称/按路径匹配）"}
          </Typography.Text>
        ) : (
          groups.map((g) => (
            <ProcessGroupChipPopover
              key={g.key}
              group={g}
              entries={entries}
              runningPaths={dedupedRunning
                .filter((p) => p.name.toLowerCase() === g.name.toLowerCase())
                .map((p) => p.exe_path)}
              onAddEntry={validateAndAdd}
              onChangeEntries={onChange}
            />
          ))
        )}
      </div>
    </div>
  );
}

/** 固定高度的进程分流新建/编辑弹窗（符合 AGENTS.md 固定高度与零校验跳动规范） */
export function ProcessRuleFormModal({
  rule,
  onClose,
}: {
  rule?: ProcessRule;
  onClose: () => void;
}) {
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: procStatus } = useProcRouteStatus();
  const supportsBlock = !!procStatus && procStatus.guard_state !== "Unsupported";
  const saveRule = useSaveProcessRuleConfirmed({ errorFeedback: "local" });

  const others = useMemo(
    () => (model?.process_routing.rules ?? []).filter((x) => x.id !== rule?.id),
    [model, rule?.id],
  );
  const interfaces = status?.interfaces ?? [];

  const [name, setName] = useState(rule?.name ?? "");
  const [processes, setProcesses] = useState<ProcessEntry[]>(rule?.processes ?? []);
  const [direct, setDirect] = useState(rule?.target === "Direct");
  const [node, setNode] = useState<NodeRef | null>(ruleNode(rule));
  const [iface, setIface] = useState<string | null>(rule?.interface ?? null);
  const [enabled, setEnabled] = useState(rule?.user_enabled ?? true);
  const [onFault, setOnFault] = useState<FaultPolicy>(rule?.on_fault ?? "Direct");
  const [resetOnChange, setResetOnChange] = useState(rule?.reset_on_change ?? false);
  const [pickingNode, setPickingNode] = useState(false);
  const [error, setError] = useState("");
  const [procError, setProcError] = useState(false);
  const [nodeError, setNodeError] = useState(false);

  const autoPlaceholder = processes.length
    ? ruleLabel({ name: "", processes })
    : "例如：AI 工具";

  const submit = async () => {
    if (!processes.length) {
      setProcError(true);
      setNodeError(false);
      setError("请至少添加一个匹配进程");
      return;
    }
    if (!direct && !node) {
      setProcError(false);
      setNodeError(true);
      setError("请选择一个出口节点");
      return;
    }
    setProcError(false);
    setNodeError(false);
    setError("");

    const nextRule: ProcessRule = {
      id: rule?.id ?? `rule-${Date.now()}`,
      name: name.trim(),
      processes,
      learned: rule?.learned ?? [],
      target: direct ? "Direct" : node ? { Node: node } : null,
      interface: iface,
      interface_name: interfaces.find((nic) => nic.guid === iface)?.mihomo_name ?? null,
      on_fault: direct || !supportsBlock ? "Direct" : onFault,
      reset_on_change: resetOnChange,
      user_enabled: enabled,
      app_id: null,
    };

    try {
      await saveRule.mutateAsync(nextRule);
      Toast.success({
        content: rule ? "分流规则已更新" : "分流规则已创建",
        duration: 1.6,
        showClose: false,
      });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <>
      <Modal
        visible
        title={rule ? "编辑分流规则" : "新建分流规则"}
        onCancel={saveRule.isPending ? undefined : onClose}
        width={600}
        className="routa-fixed-modal routa-modal-h-lg"
        getPopupContainer={getWindowBodyContainer}
        footer={
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <div style={{ minWidth: 0, textAlign: "left" }}>
              {error && (
                <span role="alert" style={{ fontSize: 12.5, color: "#c42b1c", fontWeight: 500 }}>
                  {error}
                </span>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
              <Button
                className="routa-btn-neutral"
                disabled={saveRule.isPending}
                onClick={onClose}
              >
                取消
              </Button>
              <Button
                theme="solid"
                type="primary"
                loading={saveRule.isPending}
                disabled={!procStatus}
                onClick={() => void submit()}
              >
                保存
              </Button>
            </div>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 15 }}>
          <div>
            <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
              规则名称（可选）
            </Typography.Text>
            <Input placeholder={autoPlaceholder} value={name} onChange={setName} />
          </div>

          <ProcessEntriesEditor
            entries={processes}
            others={others}
            hasError={procError}
            onClearError={() => {
              setProcError(false);
              if (error === "请至少添加一个匹配进程") setError("");
            }}
            onChange={(next) => {
              setProcesses(next);
              if (next.length > 0 && procError) {
                setProcError(false);
                setError("");
              }
            }}
          />

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div>
              <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                分流目标
              </Typography.Text>
              <RadioGroup type="button" value={direct ? "direct" : "node"}
                onChange={(e) => {
                  setDirect(e.target.value === "direct");
                  if (e.target.value === "direct") setOnFault("Direct");
                  setNodeError(false);
                  if (error === "请选择一个出口节点") setError("");
                }}>
                <Radio value="node">节点</Radio><Radio value="direct">直连</Radio>
              </RadioGroup>
              {!direct && <PickerTrigger
                label={
                  model && node
                    ? nodeLabel(model, node)
                    : nodeError
                      ? "请选择出口节点"
                      : "选择节点"
                }
                hasValue={!!node}
                error={nodeError}
                onClick={() => setPickingNode(true)}
              />}
            </div>
            <div>
              <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                出站网卡
              </Typography.Text>
              <Select
                style={{ width: "100%" }}
                value={iface ?? ""}
                onChange={(v) => setIface(v ? String(v) : null)}
                optionList={[
                  { value: "", label: "系统默认网卡" },
                  ...interfaces.map((i) => ({ value: i.guid, label: i.friendly_name })),
                ]}
              />
            </div>
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              padding: "10px 12px",
              borderRadius: 8,
              background: "#f8fafc",
              border: "1px solid #e5e8ef",
            }}
          >
            <span style={{ fontWeight: 500 }}>启用此规则</span>
            <Switch checked={enabled} onChange={setEnabled} />
          </div>

          {!direct && supportsBlock && <div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
              <Typography.Text strong size="small">
                Routa 或组件不可用时（故障策略）
              </Typography.Text>
              <InfoButton
                label="查看故障策略说明"
                content="选阻断后，当 Routa 退出或内核/服务组件故障时，系统防火墙会继续拦截已记录位置的联网，避免流量裸连泄露。"
              />
            </div>
            <RadioGroup
              type="button"
              value={onFault}
              onChange={(e) => setOnFault(e.target.value as FaultPolicy)}
            >
              <Radio value="Direct">直连（正常联网）</Radio>
              <Radio value="Block">阻断（断网保护）</Radio>
            </RadioGroup>
          </div>}

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              padding: "10px 12px",
              borderRadius: 8,
              background: "#f8fafc",
              border: "1px solid #e5e8ef",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span>规则变化时断开旧连接</span>
              <InfoButton
                label="查看断开旧连接说明"
                content="换节点、停用或删除规则时，断开匹配的已有连接，让程序按新规则重连。"
              />
            </div>
            <Switch checked={resetOnChange} onChange={setResetOnChange} />
          </div>
        </div>
      </Modal>

      {pickingNode && (
        <NodePickerModal
          visible
          nested
          title="选择规则节点"
          value={node}
          onCancel={() => setPickingNode(false)}
          onPick={(n) => {
            setNode(n);
            setNodeError(false);
            if (error === "请选择一个出口节点") setError("");
            setPickingNode(false);
          }}
        />
      )}
    </>
  );
}
