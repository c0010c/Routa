import { isInterfaceUsable } from "../../lib/interfaces";
import { useMemo, useRef, useState } from "react";
import {
  Button,
  Card,
  Checkbox,
  Empty,
  Input,
  Modal,
  Popover,
  Radio,
  RadioGroup,
  SideSheet,
  Spin,
  Table,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from "@douyinfe/semi-ui-19";
import {
  IconChevronDown,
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
  InlineAlert,
  modalFixedProps,
  PickerTrigger,
} from "../../components/Primitives";
import {
  FormFieldLabel,
  normalizeProcessInput,
  ProcessEntriesField,
  RoutingAdvancedSection,
} from "../../components/RoutingFormParts";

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
      const nodeName =
        rule.target === "Direct"
          ? "直连"
          : model && rNode
            ? nodeLabel(model, rNode)
            : "未选择节点";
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

      const nic = interfaces.find((i) => i.guid === rule.interface);
      const customIfaceName = rule.interface
        ? (nic?.friendly_name ?? rule.interface_name ?? rule.interface)
        : null;
      const interfaceUnavailable = Boolean(
        status && rule.interface && (!nic || !isInterfaceUsable(nic)),
      );

      const view = procStatus?.actions[rule.id];
      let guardTone: ProcessRuleVM["guardTone"] = "off";
      let guardText = "未启用";
      let guardReason: string | null = null;

      if (!rule.user_enabled) {
        guardTone = "off";
        guardText = "未启用";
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
            component === "OwnedByOtherUser"
              ? "组件被占用 · 直连"
              : "组件未就绪 · 直连";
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
        const directReady =
          rule.target === "Direct" &&
          view.action === "Direct" &&
          !view.reason &&
          procStatus?.tun_ready;
        guardTone = directReady ? "ok" : cfg.tone;
        guardText = cfg.text;
      }

      const isLive =
        rule.user_enabled &&
        coreRunning &&
        compRunning &&
        !!procStatus?.tun_ready &&
        !interfaceUnavailable &&
        nodeValid &&
        (view?.action === "Proxy" ||
          (rule.target === "Direct" && view?.action === "Direct" && !view.reason));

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
            : vm.delay?.error
              ? "测速不可达"
              : vm.delay
                ? delayText(vm.delay)
                : "测速";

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
      ? "var(--semi-color-success)"
      : tone === "amber"
        ? "var(--semi-color-warning)"
        : tone === "red"
          ? "var(--semi-color-danger)"
          : "var(--semi-color-text-2)";

  return (
    <>
      {showDivider && (
        <span
          aria-hidden="true"
          style={{
            width: 1,
            height: 16,
            background: "var(--semi-color-border)",
            flexShrink: 0,
            margin: "0 2px",
          }}
        />
      )}
      <Button
        size="small"
        theme="borderless"
        type="tertiary"
        className="tabular-nums"
        disabled={!canClick}
        aria-label={
          canClick
            ? `重新测量 ${vm.label} 节点延迟，当前 ${text}`
            : `${vm.label} 延迟 ${text}`
        }
        style={{
          minWidth: 58,
          height: 26,
          padding: "0 6px",
          fontSize: 12,
          fontWeight: 600,
          color,
          flexShrink: 0,
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (canClick) onTest();
        }}
      >
        {vm.delayPending ? <Spin size="small" /> : text}
      </Button>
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
        <div
          style={{
            width: 318,
            padding: "13px 15px",
            display: "flex",
            flexDirection: "column",
            gap: 9,
          }}
        >
          <Typography.Text strong size="normal">
            进程分流行为说明
          </Typography.Text>
          <Typography.Text size="small" type="secondary" style={{ lineHeight: 1.55 }}>
            <Typography.Text strong size="small">
              TUN DNS：
            </Typography.Text>
            {model?.settings.dns_mode === "System"
              ? "使用系统 DNS，本地 DNS 可看到应用查询的域名。"
              : "使用 Fake-IP。局域网、联网检测和时间同步域名返回真实地址。"}
          </Typography.Text>
          <Typography.Text size="small" type="secondary" style={{ lineHeight: 1.55 }}>
            <Typography.Text strong size="small">
              换节点与连接重置：
            </Typography.Text>
            支持直接切换节点；若规则开启了「规则变化时断开旧连接」，已有 TCP 连接会断开并立即重连到新节点。
          </Typography.Text>
          <Typography.Text size="small" type="secondary" style={{ lineHeight: 1.55 }}>
            <Typography.Text strong size="small">
              故障阻断保护：
            </Typography.Text>
            启用后，Routa 会自动记录曾命中的程序路径；当 Routa 退出或组件异常时，系统防火墙将继续拦截这些路径防止裸连。
          </Typography.Text>
        </div>
      }
    >
      <span style={{ display: "inline-flex" }}>
        <Button
          size="small"
          theme="borderless"
          type="tertiary"
          aria-label="查看分流说明与连接行为"
          icon={<IconInfoCircle size="small" />}
        />
      </span>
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
  if (procStatus?.guard_state === "Unsupported")
    return <InlineAlert type="info" description="当前平台暂不支持应用分流。" />;
  if (!coreBad && !compBad) {
    return <ProcessRoutingAlerts />;
  }

  if (coreBad && compBad && component) {
    const coreStarting = core === "Starting";
    const coreCrashed = typeof core === "object" && core !== null;
    const compError =
      typeof component === "object" && component !== null && "Error" in component;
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
        description={`mihomo 内核${coreStarting ? "正在启动" : coreCrashed ? "异常退出" : "未运行"}且服务组件未就绪，规则暂无法转发。`}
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
  const tagColor =
    vm.guardTone === "ok"
      ? "green"
      : vm.guardTone === "block"
        ? "indigo"
        : vm.guardTone === "warn"
          ? "amber"
          : vm.guardTone === "err"
            ? "red"
            : "grey";

  return (
    <Tag size="small" shape="circle" color={tagColor} style={{ flexShrink: 0 }}>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
        {showDot &&
          (vm.guardTone === "block" ? (
            <ShieldIcon size={11} />
          ) : (
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                background: "currentColor",
                flexShrink: 0,
              }}
            />
          ))}
        <span>{vm.guardText}</span>
        {vm.guardReason && <span style={{ opacity: 0.82 }}>· {vm.guardReason}</span>}
      </span>
    </Tag>
  );
}

export function ProcessChip({ g }: { g: ProcessGroup }) {
  const scopeText = [...(g.hasName ? ["所有位置（按进程名）"] : []), ...g.paths].join("\n");
  return (
    <Tooltip content={scopeText}>
      <span style={{ display: "inline-flex", maxWidth: 248 }}>
        <Tag
          size="small"
          color={g.paths.length > 0 ? "blue" : "grey"}
          style={{ maxWidth: 248 }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              maxWidth: "100%",
              overflow: "hidden",
            }}
          >
            {g.paths.length > 0 && (
              <IconFolder size="extra-small" style={{ flexShrink: 0 }} />
            )}
            <span
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {chipLabel(g)}
            </span>
          </span>
        </Tag>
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
        <div
          style={{
            width: 368,
            padding: "12px 14px",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
          onClick={(e) => e.stopPropagation()}
        >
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
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              maxHeight: 210,
              overflowY: "auto",
            }}
          >
            {paths.map((lp) => (
              <div
                key={lp}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "5px 8px",
                  borderRadius: "var(--semi-border-radius-small)",
                  background: "var(--semi-color-fill-0)",
                  border: "1px solid var(--semi-color-border)",
                  fontFamily: "Consolas, monospace",
                  fontSize: 12,
                  color: "var(--semi-color-text-0)",
                }}
              >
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
      <span style={{ display: "inline-flex" }} onClick={(e) => e.stopPropagation()}>
        <Button
          size="small"
          theme="outline"
          type="tertiary"
          className="tabular-nums"
          icon={<IconChevronDown size="extra-small" />}
          iconPosition="right"
          style={{ height: 22, padding: "0 8px", fontSize: 12 }}
        >
          已学习 {paths.length} 个路径
        </Button>
      </span>
    </Popover>
  );
}

type FlowRow = Flow & { _rowKey: string };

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
  const rows = useMemo<FlowRow[]>(
    () =>
      flows.map((row, idx) => ({
        ...row,
        _rowKey: `${row.pid}-${row.host}-${row.port}-${row.udp}-${idx}`,
      })),
    [flows],
  );

  const columns = useMemo(
    () => [
      {
        title: "进程",
        dataIndex: "exe_path",
        width: compact ? "17%" : "15%",
        render: (_: unknown, row: FlowRow) => {
          const exePath = row.exe_path ?? "未知进程";
          const procName = fileName(exePath);
          return (
            <Tooltip content={exePath}>
              <span
                style={{
                  display: "block",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontWeight: 500,
                  color: "var(--semi-color-text-0)",
                }}
              >
                {procName}
              </span>
            </Tooltip>
          );
        },
      },
      {
        title: "PID",
        dataIndex: "pid",
        width: compact ? "10%" : "9%",
        align: "right" as const,
        render: (_: unknown, row: FlowRow) => (
          <Typography.Text type="secondary" size="small" className="tabular-nums">
            {row.pid}
          </Typography.Text>
        ),
      },
      {
        title: "目标地址",
        dataIndex: "host",
        width: compact ? "29%" : "32%",
        render: (_: unknown, row: FlowRow) => {
          const target = `${row.host}:${row.port}`;
          return (
            <Tooltip content={target}>
              <span
                style={{
                  display: "block",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontFamily: "Consolas, monospace",
                  fontSize: 12,
                  color: "var(--semi-color-text-0)",
                }}
              >
                {target}
              </span>
            </Tooltip>
          );
        },
      },
      {
        title: "协议",
        dataIndex: "udp",
        width: compact ? "9%" : "8%",
        render: (_: unknown, row: FlowRow) => (
          <Tag size="small" color="grey">
            {row.udp ? "UDP" : "TCP"}
          </Tag>
        ),
      },
      {
        title: "持续",
        dataIndex: "age_ms",
        width: "12%",
        align: "right" as const,
        render: (_: unknown, row: FlowRow) => (
          <Typography.Text
            type="secondary"
            size="small"
            className="tabular-nums"
            style={{ whiteSpace: "nowrap" }}
          >
            {row.age_ms != null ? formatDuration(row.age_ms) : "—"}
          </Typography.Text>
        ),
      },
      {
        title: "上传",
        dataIndex: "sent",
        width: compact ? "11.5%" : "12%",
        align: "right" as const,
        render: (_: unknown, row: FlowRow) => (
          <Typography.Text
            type="secondary"
            size="small"
            className="tabular-nums"
            style={{ whiteSpace: "nowrap" }}
          >
            {formatBytes(row.sent)}
          </Typography.Text>
        ),
      },
      {
        title: "下载",
        dataIndex: "received",
        width: compact ? "11.5%" : "12%",
        align: "right" as const,
        render: (_: unknown, row: FlowRow) => (
          <Typography.Text
            strong
            size="small"
            className="tabular-nums"
            style={{ whiteSpace: "nowrap" }}
          >
            {formatBytes(row.received)}
          </Typography.Text>
        ),
      },
    ],
    [compact],
  );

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
    <Table
      size="small"
      pagination={false}
      dataSource={rows}
      rowKey="_rowKey"
      columns={columns}
      style={{ tableLayout: "fixed" }}
    />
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

  const tcpCount = vm ? vm.flows.filter((f) => !f.udp).length : 0;
  const udpCount = vm ? vm.flows.filter((f) => f.udp).length : 0;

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
          <Card
            bordered
            style={{ background: "var(--semi-color-fill-0)", flexShrink: 0 }}
            bodyStyle={{
              padding: "10px 14px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <GuardStatusBadge vm={vm} />
              <Typography.Text strong size="small">
                {vm.nodeName}
              </Typography.Text>
              <Typography.Text type="tertiary" size="small" className="tabular-nums">
                {vm.isLive
                  ? `↓ ${formatRate(vm.downBps)} · ↑ ${formatRate(vm.upBps)}`
                  : "实时流量 —"}
              </Typography.Text>
            </div>

            <RadioGroup
              type="button"
              buttonSize="small"
              value={protoFilter}
              onChange={(e) => setProtoFilter(e.target.value as "all" | "tcp" | "udp")}
            >
              <Radio value="all">
                <span className="tabular-nums">全部 {vm.flows.length}</span>
              </Radio>
              <Radio value="tcp">
                <span className="tabular-nums">TCP {tcpCount}</span>
              </Radio>
              <Radio value="udp">
                <span className="tabular-nums">UDP {udpCount}</span>
              </Radio>
            </RadioGroup>
          </Card>

          <Typography.Text type="tertiary" size="small" style={{ flexShrink: 0 }}>
            显示 mihomo 当前记录的该规则进程连接。
          </Typography.Text>

          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: "auto",
              border: "1px solid var(--semi-color-border)",
              borderRadius: "var(--semi-border-radius-medium)",
              background: "var(--semi-color-bg-0)",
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

/** 固定高度的进程分流新建/编辑弹窗（与 AppConfigModal 统一 560px 布局与共用组件） */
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

  const procRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(rule?.name ?? "");
  const [processes, setProcesses] = useState<ProcessEntry[]>(rule?.processes ?? []);
  const [procInput, setProcInput] = useState("");
  const [node, setNode] = useState<NodeRef | null>(ruleNode(rule));
  const [iface, setIface] = useState<string>(rule?.interface ?? "");
  const [enabled, setEnabled] = useState(rule?.user_enabled ?? true);
  const [onFault, setOnFault] = useState<FaultPolicy>(rule?.on_fault ?? "Direct");
  const [resetOnChange, setResetOnChange] = useState(rule?.reset_on_change ?? true);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [pickingNode, setPickingNode] = useState(false);
  const [error, setError] = useState("");
  const [procError, setProcError] = useState<string | undefined>(undefined);
  const [nodeError, setNodeError] = useState(false);

  const autoPlaceholder = processes.length
    ? ruleLabel({ name: "", processes })
    : "可选，留空自动命名";

  const submit = async () => {
    // 提交前自动收口输入框里尚未按回车的进程文本，避免静默丢弃
    let finalProcesses = processes;
    if (procInput.trim()) {
      const pending = normalizeProcessInput(procInput);
      if (pending) {
        const msg = entryError(pending, processes, others);
        if (msg) {
          setProcError(msg);
          procRef.current?.focus();
          return;
        }
        finalProcesses = [...processes, pending];
        setProcesses(finalProcesses);
        setProcInput("");
      }
    }

    if (!finalProcesses.length) {
      setProcError("请至少添加一个匹配进程");
      setNodeError(false);
      procRef.current?.focus();
      return;
    }
    if (!node) {
      setProcError(undefined);
      setNodeError(true);
      return;
    }
    setProcError(undefined);
    setNodeError(false);
    setError("");

    const nextRule: ProcessRule = {
      id: rule?.id ?? `rule-${Date.now()}`,
      name: name.trim(),
      processes: finalProcesses,
      learned: rule?.learned ?? [],
      target: { Node: node },
      interface: iface || null,
      interface_name: interfaces.find((nic) => nic.guid === iface)?.mihomo_name ?? null,
      on_fault: !supportsBlock ? "Direct" : onFault,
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
        {...modalFixedProps("lg")}
        visible
        title={rule ? "编辑分流规则" : "新建分流规则"}
        onCancel={saveRule.isPending ? undefined : onClose}
        width={560}
        footer={
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <div style={{ minWidth: 0, flex: 1, textAlign: "left" }}>
              {error ? (
                <Typography.Text type="danger" size="small" role="alert">
                  {error}
                </Typography.Text>
              ) : (
                <Checkbox
                  checked={enabled}
                  onChange={(e) => setEnabled(Boolean(e.target.checked))}
                >
                  启用此规则
                </Checkbox>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
              <Button disabled={saveRule.isPending} onClick={onClose}>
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
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {/* 1. 匹配进程 */}
          <div style={{ flexShrink: 0 }}>
            <ProcessEntriesField
              label="匹配进程"
              entries={processes}
              others={others}
              inputVal={procInput}
              onInputChange={setProcInput}
              inputRef={procRef}
              hasError={Boolean(procError)}
              errorMessage={procError}
              onClearError={() => setProcError(undefined)}
              onChange={(next) => {
                setProcesses(next);
                if (next.length > 0 && procError) {
                  setProcError(undefined);
                }
              }}
            />
          </div>

          {/* 2. 出口节点 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }}>
            <FormFieldLabel>出口节点</FormFieldLabel>
            <PickerTrigger
              label={model && node ? nodeLabel(model, node) : ""}
              placeholder={nodeError ? "请选择出口节点" : "选择出口节点"}
              hasValue={!!node}
              error={nodeError}
              ariaLabel="选择出口节点"
              onClick={() => setPickingNode(true)}
            />
            {nodeError && (
              <Typography.Text type="danger" size="small">
                请选择出口节点
              </Typography.Text>
            )}
          </div>

          {/* 3. 规则名称 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }}>
            <FormFieldLabel>规则名称</FormFieldLabel>
            <Input placeholder={autoPlaceholder} value={name} onChange={setName} />
          </div>

          {/* 4. 高级选项（默认折叠，与添加应用完全一致） */}
          <div style={{ flexShrink: 0 }}>
            <RoutingAdvancedSection
              supportsBlock={supportsBlock}
              onFault={onFault}
              onFaultChange={setOnFault}
              resetOnChange={resetOnChange}
              onResetOnChange={setResetOnChange}
              resetLabel="规则变化时断开旧连接"
              resetTip="换节点、停用或删除规则时，断开已有连接让程序按新规则重连。"
              iface={iface}
              onIfaceChange={setIface}
              interfaces={interfaces}
              open={advancedOpen}
              onToggle={() => setAdvancedOpen((v) => !v)}
            />
          </div>
        </div>
      </Modal>

      {pickingNode && (
        <NodePickerModal
          visible
          nested
          title="选择出口节点"
          value={node}
          onCancel={() => setPickingNode(false)}
          onPick={(n) => {
            setNode(n);
            setNodeError(false);
            setPickingNode(false);
          }}
        />
      )}
    </>
  );
}
