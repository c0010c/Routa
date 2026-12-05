import { AppRoutingPauseButton } from "../../components/AppRoutingPause";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button, Empty, Input, Popover, Switch, Toast, Tooltip, Typography } from "@douyinfe/semi-ui-19";
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconChevronRight,
  IconFolder,
  IconPlus,
  IconRefresh,
  IconSearch,
} from "@douyinfe/semi-icons";
import type { ProcessRule } from "../../bindings";
import { errorMessage, useStatus, useTestDelays } from "../../api/client";
import { desktopApi, useDesktopMutation } from "../../api/desktop";
import { useRemoveLearnedPath } from "../../api/procroute";
import { formatRate } from "../../lib/format";
import { chipLabel } from "../../lib/processRule";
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

/** 进程溢出 Popover：展示规则下全部进程与路径范围 */
function OverflowProcessesPopover({
  ruleLabel,
  hiddenCount,
  allGroups,
}: {
  ruleLabel: string;
  hiddenCount: number;
  allGroups: ProcessRuleVM["groups"];
}) {
  return (
    <Popover
      trigger="click"
      clickToHide
      position="bottomLeft"
      content={
        <div className="pr-overflow-popover" onClick={(e) => e.stopPropagation()}>
          <div className="pr-overflow-popover-head">
            <Typography.Text strong size="small">
              {ruleLabel} · 全部进程（{allGroups.length}）
            </Typography.Text>
            <Typography.Text type="tertiary" size="small">
              已折叠 {hiddenCount} 项
            </Typography.Text>
          </div>
          <div className="pr-overflow-popover-list">
            {allGroups.map((g) => {
              const scopeLines = [...(g.hasName ? ["所有位置（按进程名）"] : []), ...g.paths];
              return (
                <div key={g.key} className="pr-overflow-popover-row">
                  <span className={`pr-soft-tag ${g.paths.length > 0 ? "path" : ""}`}>
                    {g.paths.length > 0 && <IconFolder size="extra-small" />}
                    <span>{chipLabel(g)}</span>
                  </span>
                  <span className="pr-overflow-popover-scope" title={scopeLines.join("\n")}>
                    {g.paths.length > 0 ? g.paths[0] : "按进程名匹配"}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      }
    >
      <button
        type="button"
        className="pr-overflow-trigger tabular-nums"
        aria-label={`还有 ${hiddenCount} 个进程，点击查看全部 ${allGroups.length} 个进程`}
        onClick={(e) => e.stopPropagation()}
      >
        +{hiddenCount}
      </button>
    </Popover>
  );
}

/**
 * 固定单行进程标签区：通过隐藏测量层 + ResizeObserver 精确计算当前宽度下可完整展示的标签数量，
 * 超出部分收敛为 +N 溢出胶囊，同时始终为「已学习路径」按钮预留空间，避免裁切或换行。
 */
function SingleLineProcessChips({
  vm,
  onRemoveLearnedPath,
}: {
  vm: ProcessRuleVM;
  onRemoveLearnedPath: (ruleId: string, path: string) => void;
}) {
  const { rule, groups } = vm;
  const hasLearned = rule.on_fault === "Block" && rule.learned.length > 0;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const [visibleCount, setVisibleCount] = useState<number>(groups.length);

  const groupsSig = useMemo(
    () => groups.map((g) => `${g.key}:${g.paths.length}:${g.hasName ? 1 : 0}`).join("|"),
    [groups],
  );

  useLayoutEffect(() => {
    const container = containerRef.current;
    const measure = measureRef.current;
    if (!container || !measure) return;

    const GAP = 6;

    const recalc = () => {
      const containerWidth = container.clientWidth - 2;
      if (containerWidth <= 0) return;

      const chipEls = measure.querySelectorAll<HTMLElement>("[data-m-chip]");
      const chipWidths = Array.from(chipEls).map((el) => Math.ceil(el.getBoundingClientRect().width));
      const overflowEl = measure.querySelector<HTMLElement>("[data-m-overflow]");
      const overflowW = overflowEl ? Math.ceil(overflowEl.getBoundingClientRect().width) : 34;
      const learnedEl = measure.querySelector<HTMLElement>("[data-m-learned]");
      const learnedW = learnedEl ? Math.ceil(learnedEl.getBoundingClientRect().width) : 0;

      const fits = (count: number, needOverflow: boolean) => {
        let used = 0;
        const place = (w: number): boolean => {
          const next = used === 0 ? w : used + GAP + w;
          if (next > containerWidth) return false;
          used = next;
          return true;
        };

        for (let i = 0; i < count; i += 1) {
          if (!place(chipWidths[i] ?? 80)) return false;
        }
        if (needOverflow && !place(overflowW)) return false;
        if (hasLearned && learnedW > 0 && !place(learnedW)) return false;
        return true;
      };

      if (fits(groups.length, false)) {
        setVisibleCount(groups.length);
        return;
      }

      let best = 0;
      for (let k = groups.length - 1; k >= 0; k -= 1) {
        if (fits(k, true)) {
          best = k;
          break;
        }
      }
      setVisibleCount(best);
    };

    recalc();
    const ro = new ResizeObserver(recalc);
    ro.observe(container);
    return () => ro.disconnect();
  }, [groups.length, groupsSig, hasLearned, rule.learned.length]);

  const hiddenCount = Math.max(0, groups.length - visibleCount);

  return (
    <div ref={containerRef} className="pr-a-procs pr-procs-fixed">
      <div ref={measureRef} className="pr-procs-measure" aria-hidden="true">
        {groups.map((g) => (
          <span
            key={g.key}
            data-m-chip
            className={`pr-soft-tag ${g.paths.length > 0 ? "path" : ""}`}
          >
            {g.paths.length > 0 && <IconFolder size="extra-small" />}
            <span>{chipLabel(g)}</span>
          </span>
        ))}
        <span data-m-overflow className="pr-overflow-trigger tabular-nums">
          +{Math.max(9, groups.length)}
        </span>
        {hasLearned && (
          <span data-m-learned className="pr-learned-trigger tabular-nums">
            <span>已学习 {rule.learned.length} 个路径</span>
            <IconChevronDown size="extra-small" />
          </span>
        )}
      </div>

      <div className="pr-procs-visible">
        {groups.slice(0, visibleCount).map((g) => (
          <ProcessChip key={g.key} g={g} />
        ))}
        {hiddenCount > 0 && (
          <OverflowProcessesPopover
            ruleLabel={vm.label}
            hiddenCount={hiddenCount}
            allGroups={groups}
          />
        )}
        {hasLearned && (
          <LearnedPathsPopover
            ruleId={rule.id}
            paths={rule.learned}
            onRemove={onRemoveLearnedPath}
          />
        )}
      </div>
    </div>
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

    const exitMainBtn = (
      <button
        type="button"
        className={`pr-exit-main ${!rule.target ? "empty" : ""} ${rule.target && !vm.nodeValid ? "err" : ""}`}
        aria-label={`切换规则 ${vm.label} 的节点`}
        onClick={() => onPickNode(rule)}
      >
        <span className="pr-exit-name">{vm.nodeName}{!vm.nodeValid ? "（节点失效）" : ""}</span>
        <IconChevronDown size="small" style={{ color: "#647082", flexShrink: 0 }} />
      </button>
    );

    const exitPill = (
      <div
        className={`pr-exit-pill ${!rule.user_enabled ? "dim" : ""} ${!rule.target || !vm.nodeValid ? "err" : ""}`}
      >
        {vm.nodeSource ? (
          <Tooltip content={`来源：${vm.nodeSource}`}>{exitMainBtn}</Tooltip>
        ) : (
          exitMainBtn
        )}

        {rule.target !== "Direct" && <ProcessDelayButton
          vm={vm}
          coreRunning={coreRunning}
          showDivider
          onTest={() => vm.proxyName && testDelays.mutate([vm.proxyName])}
        />}
      </div>
    );

    return (
      <article
        key={rule.id}
        className={`pr-a-card tone-${vm.cardTone} ${!rule.user_enabled ? "is-off" : ""}`}
      >
        <div className="pr-a-head">
          <div className="pr-a-id">
            <span className="pr-status-dot" style={{ background: dotColor }} />
            <span className="pr-a-name" title={vm.label}>
              {vm.label}
            </span>
            <GuardStatusBadge vm={vm} showDot={false} />
            {rule.on_fault === "Block" && (
              <span className="pr-fault-badge block">
                <ShieldIcon size={12} />
                <span>故障阻断</span>
              </span>
            )}
            {vm.customIfaceName && (
              <span className="pr-soft-tag pr-iface-tag" style={{ fontSize: 11.5 }}>
                网卡 · {vm.customIfaceName}{vm.interfaceUnavailable ? "（不可用）" : ""}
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
          <SingleLineProcessChips
            vm={vm}
            onRemoveLearnedPath={(id, lp) => {
              void removeLearnedPath
                .mutateAsync(id, lp)
                .then(() => {
                  Toast.info({ content: "已移除记录路径", duration: 1.6, showClose: false });
                })
                .catch(() => {});
            }}
          />

          <div className={`pr-a-pipe-arrow ${vm.isLive ? "live" : ""}`} aria-hidden="true">
            <PipeArrowIcon />
          </div>

          <div className="pr-a-node-col">{exitPill}</div>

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
          <AppRoutingPauseButton />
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
