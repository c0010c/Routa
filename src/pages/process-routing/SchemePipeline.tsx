import { useMemo, useState } from "react";
import { Button, Empty, Input, Switch, Toast, Typography } from "@douyinfe/semi-ui-19";
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconChevronRight,
  IconPlus,
  IconRefresh,
  IconSearch,
} from "@douyinfe/semi-icons";
import type { ProcessRule } from "../../bindings";
import { errorMessage, useStatus, useTestDelays } from "../../api/client";
import { desktopApi, useDesktopMutation } from "../../api/desktop";
import { useRemoveLearnedPath } from "../../api/procroute";
import { formatRate } from "../../lib/format";
import { ActionMenu, PageFrame } from "../../components/Primitives";
import { useApplyResult } from "../../components/ApplyResultSnackbar";
import {
  GuardStatusBadge,
  HelpInfoPopover,
  LearnedPathsPopover,
  ProcessChip,
  ProcessDelayButton,
  RoutingEngineAlerts,
  ShieldIcon,
  useProcessRoutingModel,
  type ProcessRuleVM,
} from "./shared";

type FilterTab = "all" | "enabled" | "block" | "disabled";

export interface SchemeCallbacks {
  onNewRule: () => void;
  onEditRule: (rule: ProcessRule) => void;
  onDeleteRule: (rule: ProcessRule) => void;
  onConvertToApp: (rule: ProcessRule) => void;
  onPickNode: (rule: ProcessRule) => void;
  onViewFlows: (ruleId: string) => void;
}

function PipeArrowIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 8h10.2M9.5 4.5L13 8l-3.5 3.5"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SchemePipeline({
  onNewRule,
  onEditRule,
  onDeleteRule,
  onConvertToApp,
  onPickNode,
  onViewFlows,
}: SchemeCallbacks) {
  const { data: status } = useStatus();
  const testDelays = useTestDelays();
  const removeLearnedPath = useRemoveLearnedPath();
  const desktopMut = useDesktopMutation((fn: () => Promise<unknown>) => fn());
  const { showError } = useApplyResult();
  const { items, stats } = useProcessRoutingModel();

  const [search, setSearch] = useState("");
  const [filterTab, setFilterTab] = useState<FilterTab>("all");
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const coreRunning = status?.core === "Running";
  const anyPending = stats.testableProxies.some((p) =>
    testDelays.waiting(p, status?.delays[p]),
  );

  const handleToggleRule = async (ruleId: string, enabled: boolean) => {
    setTogglingId(ruleId);
    try {
      await desktopMut.mutateAsync(() => desktopApi.setRuleEnabled(ruleId, enabled));
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setTogglingId(null);
    }
  };

  const searchMatched = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (vm) =>
        vm.label.toLowerCase().includes(q) ||
        vm.nodeName.toLowerCase().includes(q) ||
        vm.nodeSource.toLowerCase().includes(q) ||
        vm.rule.processes.some((p) => p.value.toLowerCase().includes(q)),
    );
  }, [items, search]);

  const counts = useMemo(
    () => ({
      all: searchMatched.length,
      enabled: searchMatched.filter((x) => x.rule.user_enabled).length,
      block: searchMatched.filter(
        (x) => x.rule.user_enabled && x.rule.on_fault === "Block",
      ).length,
      disabled: searchMatched.filter((x) => !x.rule.user_enabled).length,
    }),
    [searchMatched],
  );

  const shown = useMemo(() => {
    if (filterTab === "enabled") return searchMatched.filter((x) => x.rule.user_enabled);
    if (filterTab === "block")
      return searchMatched.filter(
        (x) => x.rule.user_enabled && x.rule.on_fault === "Block",
      );
    if (filterTab === "disabled") return searchMatched.filter((x) => !x.rule.user_enabled);
    return searchMatched;
  }, [searchMatched, filterTab]);

  const subtitle =
    stats.totalCount === 0
      ? "按程序或安装路径单独指定出口节点与故障保护策略"
      : `${stats.totalCount} 条规则 · ${stats.liveCount} 条代理生效 · ${stats.blockCount} 条阻断保护 · ${stats.totalFlows} 个活跃连接`;

  const renderCard = (vm: ProcessRuleVM) => {
    const { rule } = vm;
    const dotColor = !rule.user_enabled
      ? "#94A3B8"
      : vm.guardTone === "ok"
        ? "#12A150"
        : vm.guardTone === "block"
          ? "#4F46E5"
          : vm.guardTone === "err"
            ? "#C42B1C"
            : "#D97706";

    return (
      <article
        key={rule.id}
        className={`pr-a-card tone-${vm.cardTone} ${!rule.user_enabled ? "is-off" : ""}`}
      >
        <div className="pr-a-head">
          <div className="pr-a-id">
            <span className="pr-status-dot" style={{ background: dotColor }} />
            <span className="pr-a-name">{vm.label}</span>
            <GuardStatusBadge vm={vm} showDot={false} />
            {rule.on_fault === "Block" && (
              <span className="pr-fault-badge block">
                <ShieldIcon size={12} />
                <span>故障阻断</span>
              </span>
            )}
            {vm.customIfaceName && (
              <span className="pr-soft-tag" style={{ fontSize: 11.5 }}>
                网卡 · {vm.customIfaceName}
              </span>
            )}
          </div>

          <div className="pr-a-controls">
            <span className="pr-more-fade">
              <ActionMenu
                label={vm.label}
                items={[
                  { label: "编辑规则", onClick: () => onEditRule(rule) },
                  { label: "转为应用", onClick: () => onConvertToApp(rule) },
                  {
                    label: "删除规则",
                    danger: true,
                    dividerBefore: true,
                    onClick: () => onDeleteRule(rule),
                  },
                ]}
              />
            </span>
            <Switch
              size="small"
              aria-label={`启用规则 ${vm.label}`}
              checked={rule.user_enabled}
              disabled={togglingId === rule.id}
              onChange={(checked) => void handleToggleRule(rule.id, checked)}
            />
          </div>
        </div>

        <div className="pr-a-body">
          <div className="pr-a-procs">
            {vm.groups.map((g) => (
              <ProcessChip key={g.key} g={g} />
            ))}
            {rule.on_fault === "Block" && rule.learned.length > 0 && (
              <LearnedPathsPopover
                ruleId={rule.id}
                paths={rule.learned}
                onRemove={(id, lp) => {
                  void removeLearnedPath
                    .mutateAsync(id, lp)
                    .then(() => {
                      Toast.info({ content: "已移除记录路径", duration: 1.6, showClose: false });
                    })
                    .catch(() => {});
                }}
              />
            )}
          </div>

          <div className={`pr-a-pipe-arrow ${vm.isLive ? "live" : ""}`} aria-hidden="true">
            <PipeArrowIcon />
          </div>

          <div className="pr-a-node-col">
            <div
              className={`pr-exit-pill ${!rule.user_enabled ? "dim" : ""} ${!rule.node || !vm.nodeValid ? "err" : ""}`}
            >
              <button
                type="button"
                className={`pr-exit-main ${!rule.node ? "empty" : ""} ${rule.node && !vm.nodeValid ? "err" : ""}`}
                aria-label={`切换规则 ${vm.label} 的节点`}
                onClick={() => onPickNode(rule)}
              >
                <span className="pr-exit-name">{vm.nodeName}</span>
                <IconChevronDown size="small" style={{ color: "#647082", flexShrink: 0 }} />
              </button>

              <ProcessDelayButton
                vm={vm}
                coreRunning={coreRunning}
                showDivider
                onTest={() => vm.proxyName && testDelays.mutate([vm.proxyName])}
              />
            </div>

            {vm.nodeSource && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                <span className="pr-exit-source" title={vm.nodeSource}>
                  {vm.nodeSource}
                </span>
              </span>
            )}
          </div>

          <div className="pr-a-telemetry">
            {rule.user_enabled && (
              <div className="pr-a-rates tabular-nums">
                {vm.isLive ? (
                  <>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 3,
                        color: "#0b1b33",
                        fontWeight: 600,
                      }}
                    >
                      <IconArrowDown size="extra-small" style={{ color: "#0071E6" }} />
                      {formatRate(vm.downBps)}
                    </span>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 3,
                        fontSize: 11.5,
                        color: "#647082",
                      }}
                    >
                      <IconArrowUp size="extra-small" />
                      {formatRate(vm.upBps)}
                    </span>
                  </>
                ) : (
                  <span style={{ color: "#94A3B8" }}>—</span>
                )}
              </div>
            )}

            {!rule.user_enabled ? (
              <span className="pr-flow-static">已停用</span>
            ) : vm.isLive && vm.flows.length > 0 ? (
              <button
                type="button"
                className="pr-flow-btn has-flows tabular-nums"
                onClick={() => onViewFlows(rule.id)}
              >
                <span>{vm.flows.length} 个连接</span>
                <IconChevronRight size="extra-small" />
              </button>
            ) : !vm.isLive && vm.flows.length > 0 ? (
              <button
                type="button"
                className="pr-flow-quiet tabular-nums"
                onClick={() => onViewFlows(rule.id)}
              >
                <span>历史 {vm.flows.length} 连接</span>
                <IconChevronRight size="extra-small" />
              </button>
            ) : (
              <button
                type="button"
                className="pr-flow-quiet tabular-nums"
                onClick={() => onViewFlows(rule.id)}
              >
                <span>暂无连接</span>
              </button>
            )}
          </div>
        </div>
      </article>
    );
  };

  return (
    <PageFrame
      title={
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
            进程分流
          </Typography.Title>
          <HelpInfoPopover />
        </div>
      }
      subtitle={subtitle}
      extra={
        <>
          <Button
            className="routa-btn-neutral"
            icon={<IconRefresh />}
            loading={anyPending}
            disabled={!coreRunning || stats.testableProxies.length === 0}
            onClick={() => testDelays.mutate(stats.testableProxies)}
          >
            {anyPending ? "测速中…" : "全部测速"}
          </Button>
          <Button theme="solid" type="primary" icon={<IconPlus />} onClick={onNewRule}>
            新建规则
          </Button>
        </>
      }
      toolbar={
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <RoutingEngineAlerts />
          <div className="pr-toolbar-row">
            <Input
              prefix={<IconSearch />}
              placeholder="搜索规则、进程或出口节点"
              value={search}
              onChange={setSearch}
              showClear
              style={{ width: 270 }}
            />
            <div className="pr-filter-bar" role="group" aria-label="按规则状态筛选">
              {(
                [
                  { id: "all", label: "全部", count: counts.all },
                  { id: "enabled", label: "已启用", count: counts.enabled },
                  { id: "block", label: "阻断保护", count: counts.block },
                  { id: "disabled", label: "已停用", count: counts.disabled },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={filterTab === t.id}
                  className={`pr-filter-chip ${filterTab === t.id ? "active" : ""} ${t.count === 0 ? "is-zero" : ""}`}
                  onClick={() => setFilterTab(t.id)}
                >
                  <span>{t.label}</span>
                  <span className="pr-filter-count tabular-nums">{t.count}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      }
    >
      {shown.length === 0 ? (
        <div className="pr-empty-box">
          <Empty description={items.length === 0 ? "还没有进程分流规则" : "没有匹配的规则"} />
          {items.length === 0 ? (
            <Button size="small" theme="solid" type="primary" onClick={onNewRule}>
              新建第一条规则
            </Button>
          ) : (
            <Button
              size="small"
              className="routa-btn-neutral"
              onClick={() => {
                setSearch("");
                setFilterTab("all");
              }}
            >
              清空筛选条件
            </Button>
          )}
        </div>
      ) : (
        <div className="pr-a-stack">{shown.map(renderCard)}</div>
      )}
    </PageFrame>
  );
}
