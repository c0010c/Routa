import { ProcessRoutingStatusPill } from "../../components/ProcessRoutingAlerts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Card,
  Empty,
  Input,
  Popover,
  Radio,
  RadioGroup,
  Switch,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from "@douyinfe/semi-ui-19";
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
import { ActionMenu, PageFrame, PickerTrigger } from "../../components/Primitives";
import { useApplyResult } from "../../components/ApplyResultSnackbar";
import {
  GuardStatusBadge,
  HelpInfoPopover,
  LearnedPathsPopover,
  ProcessChip,
  ProcessDelayButton,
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
        <div
          style={{
            width: 340,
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
              {ruleLabel} · 全部进程（{allGroups.length}）
            </Typography.Text>
            <Typography.Text type="tertiary" size="small">
              已折叠 {hiddenCount} 项
            </Typography.Text>
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              maxHeight: 240,
              overflowY: "auto",
            }}
          >
            {allGroups.map((g) => {
              const scopeLines = [
                ...(g.hasName ? ["所有位置（按进程名）"] : []),
                ...g.paths,
              ];
              return (
                <div
                  key={g.key}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    padding: "4px 6px",
                    borderRadius: "var(--semi-border-radius-small)",
                    background: "var(--semi-color-fill-0)",
                    border: "1px solid var(--semi-color-border)",
                  }}
                >
                  <Tag
                    size="small"
                    color={g.paths.length > 0 ? "blue" : "grey"}
                    style={{ flexShrink: 0, maxWidth: 168 }}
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
                  <Typography.Text
                    type="tertiary"
                    size="small"
                    title={scopeLines.join("\n")}
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      minWidth: 0,
                      textAlign: "right",
                    }}
                  >
                    {g.paths.length > 0 ? g.paths[0] : "按进程名匹配"}
                  </Typography.Text>
                </div>
              );
            })}
          </div>
        </div>
      }
    >
      <span style={{ display: "inline-flex", flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
        <Button
          size="small"
          theme="light"
          type="tertiary"
          className="tabular-nums"
          aria-label={`还有 ${hiddenCount} 个进程，点击查看全部 ${allGroups.length} 个进程`}
          style={{ height: 22, padding: "0 8px", fontSize: 12, fontWeight: 600 }}
        >
          +{hiddenCount}
        </Button>
      </span>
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
      const chipWidths = Array.from(chipEls).map((el) =>
        Math.ceil(el.getBoundingClientRect().width),
      );
      const overflowEl = measure.querySelector<HTMLElement>("[data-m-overflow]");
      const overflowW = overflowEl
        ? Math.ceil(overflowEl.getBoundingClientRect().width)
        : 34;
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
    <div
      ref={containerRef}
      style={{
        position: "relative",
        flex: "1 1 220px",
        minWidth: 160,
        height: 24,
        overflow: "hidden",
        display: "flex",
        alignItems: "center",
      }}
    >
      <div
        ref={measureRef}
        aria-hidden="true"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          display: "flex",
          flexWrap: "nowrap",
          alignItems: "center",
          gap: 6,
          visibility: "hidden",
          pointerEvents: "none",
          height: 0,
          overflow: "hidden",
          whiteSpace: "nowrap",
        }}
      >
        {groups.map((g) => (
          <span key={g.key} data-m-chip style={{ display: "inline-flex", maxWidth: 248 }}>
            <Tag size="small" color={g.paths.length > 0 ? "blue" : "grey"} style={{ maxWidth: 248 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                {g.paths.length > 0 && <IconFolder size="extra-small" />}
                <span>{chipLabel(g)}</span>
              </span>
            </Tag>
          </span>
        ))}
        <span data-m-overflow style={{ display: "inline-flex" }}>
          <Button
            size="small"
            theme="light"
            type="tertiary"
            className="tabular-nums"
            style={{ height: 22, padding: "0 8px", fontSize: 12, fontWeight: 600 }}
          >
            +{Math.max(9, groups.length)}
          </Button>
        </span>
        {hasLearned && (
          <span data-m-learned style={{ display: "inline-flex" }}>
            <Button
              size="small"
              theme="outline"
              type="tertiary"
              className="tabular-nums"
              icon={<IconChevronDown size="extra-small" />}
              iconPosition="right"
              style={{ height: 22, padding: "0 8px", fontSize: 12 }}
            >
              已学习 {rule.learned.length} 个路径
            </Button>
          </span>
        )}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          flexWrap: "nowrap",
          gap: 6,
          minWidth: 0,
          width: "100%",
          overflow: "hidden",
        }}
      >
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
    if (filterTab === "disabled")
      return searchMatched.filter((x) => !x.rule.user_enabled);
    return searchMatched;
  }, [searchMatched, filterTab]);

  const subtitle =
    stats.totalCount === 0
      ? "按程序或安装路径单独指定出口节点与故障保护策略"
      : `${stats.totalCount} 条规则 · ${stats.liveCount} 条代理生效 · ${stats.blockCount} 条阻断保护 · ${stats.totalFlows} 个活跃连接`;

  const renderCard = (vm: ProcessRuleVM) => {
    const { rule } = vm;
    const dotColor = !rule.user_enabled
      ? "var(--semi-color-text-3)"
      : vm.guardTone === "ok"
        ? "var(--semi-color-success)"
        : vm.guardTone === "block"
          ? "var(--semi-color-primary)"
          : vm.guardTone === "err"
            ? "var(--semi-color-danger)"
            : "var(--semi-color-warning)";

    const nodeHasError = Boolean(!rule.target || !vm.nodeValid);
    const pickerEl = (
      <span style={{ flex: 1, minWidth: 0, display: "flex" }}>
        <PickerTrigger
          label={`${vm.nodeName}${!vm.nodeValid ? "（节点失效）" : ""}`}
          placeholder="未选择节点"
          hasValue={!!rule.target}
          error={nodeHasError}
          ariaLabel={`切换规则 ${vm.label} 的节点`}
          onClick={() => onPickNode(rule)}
          style={{
            background: nodeHasError ? undefined : "transparent",
          }}
        />
      </span>
    );

    const exitControl = (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 2,
          width: 284,
          maxWidth: "100%",
          flexShrink: 0,
          paddingRight: rule.target !== "Direct" ? 4 : 0,
          borderRadius: "var(--semi-border-radius-small)",
          background: nodeHasError
            ? "var(--semi-color-danger-light-default)"
            : "var(--semi-color-fill-0)",
          opacity: rule.user_enabled ? 1 : 0.68,
        }}
      >
        {vm.nodeSource ? (
          <Tooltip content={`来源：${vm.nodeSource}`}>{pickerEl}</Tooltip>
        ) : (
          pickerEl
        )}
        {rule.target !== "Direct" && (
          <ProcessDelayButton
            vm={vm}
            coreRunning={coreRunning}
            showDivider
            onTest={() => vm.proxyName && testDelays.mutate([vm.proxyName])}
          />
        )}
      </div>
    );

    const borderColor =
      vm.cardTone === "err"
        ? "var(--semi-color-danger-light-active)"
        : vm.cardTone === "warn"
          ? "var(--semi-color-warning-light-active)"
          : undefined;

    return (
      <Card
        key={rule.id}
        bordered
        shadows="hover"
        style={{
          borderColor,
          opacity: rule.user_enabled ? 1 : 0.82,
        }}
        bodyStyle={{
          padding: "12px 18px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            minHeight: 28,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              minWidth: 0,
              flex: 1,
              overflow: "hidden",
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: dotColor,
                flexShrink: 0,
              }}
            />
            <Typography.Text
              strong
              title={vm.label}
              style={{
                fontSize: 15,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                minWidth: 0,
              }}
            >
              {vm.label}
            </Typography.Text>
            <GuardStatusBadge vm={vm} showDot={false} />
            {rule.on_fault === "Block" && (
              <Tag size="small" shape="circle" color="indigo" style={{ flexShrink: 0 }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <ShieldIcon size={12} />
                  <span>故障阻断</span>
                </span>
              </Tag>
            )}
            {vm.customIfaceName && (
              <Tag
                size="small"
                color={vm.interfaceUnavailable ? "amber" : "grey"}
                style={{ flexShrink: 0, maxWidth: 160 }}
              >
                <span
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  网卡 · {vm.customIfaceName}
                  {vm.interfaceUnavailable ? "（不可用）" : ""}
                </span>
              </Tag>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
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
            <Switch
              size="small"
              aria-label={`启用规则 ${vm.label}`}
              checked={rule.user_enabled}
              loading={togglingId === rule.id}
              disabled={togglingId === rule.id}
              onChange={(checked) => void handleToggleRule(rule.id, checked)}
            />
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            flexWrap: "wrap",
            minHeight: 34,
          }}
        >
          <SingleLineProcessChips
            vm={vm}
            onRemoveLearnedPath={(id, lp) => {
              void removeLearnedPath
                .mutateAsync(id, lp)
                .then(() => {
                  Toast.info({
                    content: "已移除记录路径",
                    duration: 1.6,
                    showClose: false,
                  });
                })
                .catch(() => {});
            }}
          />

          <div
            aria-hidden="true"
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              color: vm.isLive
                ? "var(--semi-color-primary)"
                : "var(--semi-color-text-3)",
              flexShrink: 0,
            }}
          >
            <PipeArrowIcon />
          </div>

          {exitControl}

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 10,
              minWidth: 164,
              marginLeft: "auto",
              flexShrink: 0,
            }}
          >
            {rule.user_enabled && (
              <div
                className="tabular-nums"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-end",
                  fontSize: 12,
                  lineHeight: 1.35,
                  minWidth: 80,
                }}
              >
                {vm.isLive ? (
                  <>
                    <Typography.Text
                      strong
                      size="small"
                      style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
                    >
                      <IconArrowDown
                        size="extra-small"
                        style={{ color: "var(--semi-color-primary)" }}
                      />
                      {formatRate(vm.downBps)}
                    </Typography.Text>
                    <Typography.Text
                      type="tertiary"
                      size="small"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 3,
                        fontSize: 11.5,
                      }}
                    >
                      <IconArrowUp size="extra-small" />
                      {formatRate(vm.upBps)}
                    </Typography.Text>
                  </>
                ) : (
                  <Typography.Text type="tertiary" size="small">
                    —
                  </Typography.Text>
                )}
              </div>
            )}

            {!rule.user_enabled ? (
              <Typography.Text
                type="tertiary"
                size="small"
                style={{ minWidth: 76, textAlign: "right", padding: "0 4px" }}
              >
                已停用
              </Typography.Text>
            ) : vm.isLive && vm.flows.length > 0 ? (
              <Button
                size="small"
                theme="light"
                type="primary"
                className="tabular-nums"
                icon={<IconChevronRight size="extra-small" />}
                iconPosition="right"
                style={{ minWidth: 76 }}
                onClick={() => onViewFlows(rule.id)}
              >
                {vm.flows.length} 个连接
              </Button>
            ) : !vm.isLive && vm.flows.length > 0 ? (
              <Button
                size="small"
                theme="borderless"
                type="tertiary"
                className="tabular-nums"
                icon={<IconChevronRight size="extra-small" />}
                iconPosition="right"
                style={{ minWidth: 76 }}
                onClick={() => onViewFlows(rule.id)}
              >
                历史 {vm.flows.length} 连接
              </Button>
            ) : (
              <Button
                size="small"
                theme="borderless"
                type="tertiary"
                className="tabular-nums"
                style={{ minWidth: 76 }}
                onClick={() => onViewFlows(rule.id)}
              >
                暂无连接
              </Button>
            )}
          </div>
        </div>
      </Card>
    );
  };

  return (
    <PageFrame
      title={
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
            进程分流
          </Typography.Title>
          <HelpInfoPopover />
          <ProcessRoutingStatusPill />
        </div>
      }
      subtitle={subtitle}
      extra={
        <>
          <Button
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
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
            <Input
              prefix={<IconSearch />}
              placeholder="搜索规则、进程或出口节点"
              value={search}
              onChange={setSearch}
              showClear
              style={{ width: 270 }}
            />
            <RadioGroup
              type="button"
              value={filterTab}
              aria-label="按规则状态筛选"
              onChange={(e) => setFilterTab(e.target.value as FilterTab)}
            >
              <Radio value="all">
                <span className="tabular-nums">全部 {counts.all}</span>
              </Radio>
              <Radio value="enabled">
                <span className="tabular-nums">已启用 {counts.enabled}</span>
              </Radio>
              <Radio value="block">
                <span className="tabular-nums">阻断保护 {counts.block}</span>
              </Radio>
              <Radio value="disabled">
                <span className="tabular-nums">已停用 {counts.disabled}</span>
              </Radio>
            </RadioGroup>
          </div>
      }
    >
      {shown.length === 0 ? (
        <Card
          bordered
          bodyStyle={{
            minHeight: 280,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
          }}
        >
          <Empty
            description={items.length === 0 ? "还没有进程分流规则" : "没有匹配的规则"}
          />
          {items.length === 0 ? (
            <Button size="small" theme="solid" type="primary" onClick={onNewRule}>
              新建第一条规则
            </Button>
          ) : (
            <Button
              size="small"
              onClick={() => {
                setSearch("");
                setFilterTab("all");
              }}
            >
              清空筛选条件
            </Button>
          )}
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 11, paddingBottom: 16 }}>
          {shown.map(renderCard)}
        </div>
      )}
    </PageFrame>
  );
}
