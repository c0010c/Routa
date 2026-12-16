import { isInterfaceUsable } from "../../lib/interfaces";
import { resolveDesktopCapabilities } from "../../lib/processRule";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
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
  formatBackendText,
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
import { useDesktopState } from "../../api/desktop";
import {
  delayText,
  delayTone,
  delayToneColor,
  formatBytes,
  formatDuration,
  formatRate,
} from "../../lib/format";
import {
  chipLabel,
  fileName,
  groupsOf,
  isAppRule,
  isGuardSupported,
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
  mergeValidatedEntries,
  ProcessEntriesField,
  resolveProcessEntries,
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
  const { t } = useTranslation("processRouting");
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
          ? t("model.direct")
          : model && rNode
            ? nodeLabel(model, rNode)
            : t("model.noNode");
      const nodeSource = rNode
        ? "subscription_id" in rNode
          ? (model?.subscriptions.find((s) => s.id === rNode.subscription_id)?.name ??
            t("model.sourceSubscription"))
          : t("model.sourceManual")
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
      let guardText = t("model.guardDisabled");
      let guardReason: string | null = null;

      if (!rule.user_enabled) {
        guardTone = "off";
        guardText = t("model.guardDisabled");
      } else if (!coreRunning || !compRunning) {
        if (rule.on_fault === "Block") {
          if (view?.action === "Block") {
            guardTone = "block";
            guardText = t("model.guardBlockedProtected");
          } else {
            guardTone = "warn";
            guardText = t("model.guardBlockPending");
          }
        } else if (!coreRunning) {
          guardTone = typeof core === "object" && core !== null ? "err" : "warn";
          guardText =
            core === "Starting"
              ? t("model.guardCoreStartingDirect")
              : t("model.guardCoreStoppedDirect");
        } else {
          guardTone = typeof component === "object" && component !== null ? "err" : "warn";
          guardText =
            component === "OwnedByOtherUser"
              ? t("model.guardCompOwnedDirect")
              : t("model.guardCompNotReadyDirect");
        }
      } else if (!rule.target || !nodeValid) {
        guardTone = "err";
        guardText = !rNode ? t("model.guardNoNode") : t("model.guardNodeInvalid");
      } else if (!view) {
        guardTone = "warn";
        guardText = t("model.guardUnknown");
      } else {
        guardReason = view.reason ? formatBackendText(view.reason) : null;
        const map: Record<string, { text: string; tone: ProcessRuleVM["guardTone"] }> = {
          Proxy: { text: t("model.actionProxy"), tone: "ok" },
          Direct: { text: t("model.actionDirect"), tone: "warn" },
          Block: { text: t("model.actionBlock"), tone: "err" },
          Pending: { text: t("model.actionPending"), tone: "off" },
          Failed: { text: t("model.actionFailed"), tone: "err" },
          Unknown: { text: t("model.actionUnknown"), tone: "warn" },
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
  }, [model, status, procStatus, flows, testDelays, t]);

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
  const { t } = useTranslation("processRouting");
  const disabled = !vm.rule.user_enabled || !vm.proxyName;
  const canClick = !disabled && coreRunning && !vm.delayPending;

  const text = vm.delayPending
    ? t("delay.testing")
    : !vm.rule.user_enabled
      ? "—"
      : !vm.proxyName
        ? "—"
        : !coreRunning
          ? t("delay.stopped")
          : vm.delay?.stale
            ? t("delay.stale")
            : vm.delay?.error
              ? t("delay.unreachable")
              : vm.delay
                ? delayText(vm.delay)
                : t("delay.test");

  const tone =
    vm.delayPending ||
    !vm.rule.user_enabled ||
    !vm.proxyName ||
    !coreRunning ||
    !vm.delay ||
    vm.delay.stale
      ? "muted"
      : delayTone(vm.delay.ms);

  const color = delayToneColor(tone);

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
            ? t("delay.ariaRetest", { name: vm.label, text })
            : t("delay.ariaValue", { name: vm.label, text })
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
  const { t } = useTranslation("processRouting");
  const { data: model } = useModel();
  const { data: procStatus } = useProcRouteStatus();
  const guardSupported = isGuardSupported(undefined, procStatus?.guard_state);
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
            {t("help.title")}
          </Typography.Text>
          <Typography.Text size="small" type="secondary" style={{ lineHeight: 1.55 }}>
            <Typography.Text strong size="small">
              {t("help.dnsLabel")}
            </Typography.Text>
            {model?.settings.dns_mode === "System"
              ? t("help.dnsSystem")
              : t("help.dnsFakeIp")}
          </Typography.Text>
          <Typography.Text size="small" type="secondary" style={{ lineHeight: 1.55 }}>
            <Typography.Text strong size="small">
              {t("help.resetLabel")}
            </Typography.Text>
            {t("help.resetDesc")}
          </Typography.Text>
          {guardSupported && (
            <Typography.Text size="small" type="secondary" style={{ lineHeight: 1.55 }}>
              <Typography.Text strong size="small">
                {t("help.blockLabel")}
              </Typography.Text>
              {t("help.blockDesc")}
            </Typography.Text>
          )}
        </div>
      }
    >
      <span style={{ display: "inline-flex" }}>
        <Button
          size="small"
          theme="borderless"
          type="tertiary"
          aria-label={t("help.ariaButton")}
          icon={<IconInfoCircle size="small" />}
        />
      </span>
    </Popover>
  );
}

/** 内核未运行时的就近恢复横幅（组件异常由 ProcessRoutingAlerts 统一处理） */
export function CoreStoppedBanner() {
  const { t } = useTranslation("processRouting");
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
          ? t("alerts.bannerStarting")
          : crashed
            ? t("alerts.bannerCrashed", {
                code: core.Crashed.exit_code ?? t("alerts.bannerUnknownCode"),
              })
            : t("alerts.bannerStopped")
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
            {crashed ? t("alerts.restartCore") : t("alerts.startCore")}
          </Button>
        )
      }
    />
  );
}

/** 统一引擎状态预警横幅：单条合并呈现，避免内核与组件同时异常时双横幅叠加挤压首屏 */
export function RoutingEngineAlerts() {
  const { t } = useTranslation("processRouting");
  const { data: status } = useStatus();
  const { data: desktop } = useDesktopState();
  const { data: procStatus } = useProcRouteStatus();
  const coreCtrl = useCoreControl();
  const installComp = useProcRouteInstall();
  const retryComp = useProcRouteRetry();

  const core = status?.core;
  const component = procStatus?.component;
  const coreBad = Boolean(core && core !== "Running");
  const compBad = Boolean(component && component !== "Running");
  const effectiveCaps = resolveDesktopCapabilities(desktop?.capabilities);
  const processRoutingSupported =
    effectiveCaps?.process_routing ?? procStatus?.guard_state !== "Unsupported";
  if (!processRoutingSupported)
    return <InlineAlert type="info" description={t("alerts.unsupportedBanner")} />;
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
        ? t("alerts.installComp")
        : component === "NeedsUpdate"
          ? t("alerts.updateComp")
          : component === "Stopped"
            ? t("alerts.startComp")
            : compError
              ? t("alerts.repairComp")
              : null;
    const componentBusy = installComp.isPending || retryComp.isPending;

    return (
      <InlineAlert
        type={coreCrashed || compError ? "danger" : "warning"}
        description={
          coreStarting
            ? t("alerts.bothStarting")
            : coreCrashed
              ? t("alerts.bothCrashed")
              : t("alerts.bothStopped")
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
                {coreCrashed ? t("alerts.restartCore") : t("alerts.startCore")}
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
  const { t } = useTranslation("processRouting");
  const scopeText = [...(g.hasName ? [t("overflow.allLocations")] : []), ...g.paths].join("\n");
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
  const { t } = useTranslation("processRouting");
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
              {t("learned.title", { count: paths.length })}
            </Typography.Text>
            <Typography.Text type="tertiary" size="small">
              {t("learned.subtitle")}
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
                  {t("learned.remove")}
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
          {t("learned.button", { count: paths.length })}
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
  emptyDescription,
}: {
  flows: Flow[];
  compact?: boolean;
  emptyDescription?: string;
}) {
  const { t } = useTranslation("processRouting");
  const resolvedEmptyDescription = emptyDescription ?? t("flows.empty");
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
        title: t("flows.colProcess"),
        dataIndex: "exe_path",
        width: compact ? "17%" : "15%",
        render: (_: unknown, row: FlowRow) => {
          const exePath = row.exe_path ?? t("flows.unknownProcess");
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
        title: t("flows.colPid"),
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
        title: t("flows.colDestination"),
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
        title: t("flows.colProtocol"),
        dataIndex: "udp",
        width: compact ? "9%" : "8%",
        render: (_: unknown, row: FlowRow) => (
          <Tag size="small" color="grey">
            {row.udp ? "UDP" : "TCP"}
          </Tag>
        ),
      },
      {
        title: t("flows.colAge"),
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
        title: t("flows.colUpload"),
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
        title: t("flows.colDownload"),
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
    [compact, t],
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
        <Empty description={resolvedEmptyDescription} />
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
  const { t } = useTranslation("processRouting");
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
      title={vm ? t("flows.title", { name: vm.label }) : ""}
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
                  : t("flows.liveTrafficInactive")}
              </Typography.Text>
            </div>

            <RadioGroup
              type="button"
              buttonSize="small"
              value={protoFilter}
              onChange={(e) => setProtoFilter(e.target.value as "all" | "tcp" | "udp")}
            >
              <Radio value="all">
                <span className="tabular-nums">{t("flows.filterAll", { count: vm.flows.length })}</span>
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
            {t("flows.hint")}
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
                  ? t("flows.empty")
                  : t("flows.emptyProto", { proto: protoFilter.toUpperCase() })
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
  const { t } = useTranslation("processRouting");
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: procStatus } = useProcRouteStatus();
  const supportsBlock = isGuardSupported(undefined, procStatus?.guard_state);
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
  const [resolvingSubmit, setResolvingSubmit] = useState(false);
  const submittingRef = useRef(false);
  const isSubmitting = resolvingSubmit || saveRule.isPending;

  const autoPlaceholder = processes.length
    ? ruleLabel({ name: "", processes })
    : t("form.ruleNamePlaceholder");

  const submit = async () => {
    if (submittingRef.current || saveRule.isPending) return;
    submittingRef.current = true;
    setResolvingSubmit(true);
    try {
      // 提交前自动收口输入框里尚未按回车的进程文本（含 .app 展开与脚本校验），避免静默丢弃
      let finalProcesses = processes;
      if (procInput.trim()) {
        const resolved = await resolveProcessEntries(procInput, false);
        if (!resolved.ok) {
          setProcError(resolved.error);
          procRef.current?.focus();
          return;
        }
        if (resolved.entries.length > 0) {
          const merged = mergeValidatedEntries(resolved.entries, processes, others);
          if (merged.error) {
            setProcError(merged.error);
            procRef.current?.focus();
            return;
          }
          finalProcesses = merged.next;
          setProcesses(finalProcesses);
          setProcInput("");
        }
      }

      if (!finalProcesses.length) {
        setProcError(t("form.processesRequired"));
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

      await saveRule.mutateAsync(nextRule);
      Toast.success({
        content: rule ? t("toast.ruleUpdated") : t("toast.ruleCreated"),
        duration: 1.6,
        showClose: false,
      });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      submittingRef.current = false;
      setResolvingSubmit(false);
    }
  };

  return (
    <>
      <Modal
        {...modalFixedProps("lg")}
        visible
        title={rule ? t("form.titleEdit") : t("form.titleCreate")}
        onCancel={isSubmitting ? undefined : onClose}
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
            <div style={{ minWidth: 0, flex: 1, textAlign: "start" }}>
              {error ? (
                <Typography.Text type="danger" size="small" role="alert">
                  {error}
                </Typography.Text>
              ) : (
                <Checkbox
                  checked={enabled}
                  onChange={(e) => setEnabled(Boolean(e.target.checked))}
                >
                  {t("form.enableRule")}
                </Checkbox>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
              <Button disabled={isSubmitting} onClick={onClose}>
                {t("actions.cancel")}
              </Button>
              <Button
                theme="solid"
                type="primary"
                loading={isSubmitting}
                disabled={!procStatus}
                onClick={() => void submit()}
              >
                {t("actions.save")}
              </Button>
            </div>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {/* 1. 匹配进程 */}
          <div style={{ flexShrink: 0 }}>
            <ProcessEntriesField
              label={t("form.processesLabel")}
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
            <FormFieldLabel>{t("form.exitNodeLabel")}</FormFieldLabel>
            <PickerTrigger
              label={model && node ? nodeLabel(model, node) : ""}
              placeholder={nodeError ? t("form.exitNodeRequired") : t("form.exitNodePlaceholder")}
              hasValue={!!node}
              error={nodeError}
              ariaLabel={t("form.exitNodeAria")}
              onClick={() => setPickingNode(true)}
            />
            {nodeError && (
              <Typography.Text type="danger" size="small">
                {t("form.exitNodeRequired")}
              </Typography.Text>
            )}
          </div>

          {/* 3. 规则名称 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }}>
            <FormFieldLabel>{t("form.ruleNameLabel")}</FormFieldLabel>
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
              resetLabel={t("form.resetLabel")}
              resetTip={t("form.resetTip")}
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
          title={t("form.nodePickerTitle")}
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
