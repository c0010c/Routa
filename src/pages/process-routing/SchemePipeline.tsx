import { ProcessRoutingStatusPill } from "../../components/ProcessRoutingAlerts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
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
import { desktopApi, useDesktopMutation, useDesktopState } from "../../api/desktop";
import { useProcRouteStatus, useRemoveLearnedPath } from "../../api/procroute";
import { formatRate } from "../../lib/format";
import { chipLabel, isGuardSupported } from "../../lib/processRule";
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
  const { t } = useTranslation("processRouting");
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
              {t("overflow.title", { name: ruleLabel, count: allGroups.length })}
            </Typography.Text>
            <Typography.Text type="tertiary" size="small">
              {t("overflow.collapsed", { count: hiddenCount })}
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
                ...(g.hasName ? [t("overflow.allLocations")] : []),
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
                      textAlign: "end",
                    }}
                  >
                    {g.paths.length > 0 ? g.paths[0] : t("overflow.matchByName")}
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
          aria-label={t("overflow.ariaMore", { hidden: hiddenCount, total: allGroups.length })}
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
  guardSupported,
  onRemoveLearnedPath,
}: {
  vm: ProcessRuleVM;
  guardSupported: boolean;
  onRemoveLearnedPath: (ruleId: string, path: string) => void;
}) {
  const { t } = useTranslation("processRouting");
  const { rule, groups } = vm;
  const hasLearned = guardSupported && rule.on_fault === "Block" && rule.learned.length > 0;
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
  }, [groups.length, groupsSig, hasLearned, rule.learned.length, t]);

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
              {t("learned.button", { count: rule.learned.length })}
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
  const { t } = useTranslation("processRouting");
  const { data: status } = useStatus();
  const { data: desktop } = useDesktopState();
  const { data: procStatus } = useProcRouteStatus();
  const guardSupported = isGuardSupported(
    desktop?.capabilities?.guard,
    procStatus?.guard_state,
  );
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
      ? t("subtitle.empty")
      : guardSupported
        ? t("subtitle.summary", {
            total: stats.totalCount,
            live: stats.liveCount,
            block: stats.blockCount,
            flows: stats.totalFlows,
          })
        : t("subtitle.summaryNoGuard", {
            total: stats.totalCount,
            live: stats.liveCount,
            flows: stats.totalFlows,
          });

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
          label={vm.nodeValid ? vm.nodeName : t("card.invalidNode", { name: vm.nodeName })}
          placeholder={t("card.noNodePlaceholder")}
          hasValue={!!rule.target}
          error={nodeHasError}
          ariaLabel={t("card.pickNodeAria", { name: vm.label })}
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
          paddingInlineEnd: rule.target !== "Direct" ? 4 : 0,
          borderRadius: "var(--semi-border-radius-small)",
          background: nodeHasError
            ? "var(--semi-color-danger-light-default)"
            : "var(--semi-color-fill-0)",
          opacity: rule.user_enabled ? 1 : 0.68,
        }}
      >
        {vm.nodeSource ? (
          <Tooltip content={t("card.nodeSource", { source: vm.nodeSource })}>{pickerEl}</Tooltip>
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
            {guardSupported && rule.on_fault === "Block" && (
              <Tag size="small" shape="circle" color="indigo" style={{ flexShrink: 0 }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <ShieldIcon size={12} />
                  <span>{t("card.failCloseTag")}</span>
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
                  {vm.interfaceUnavailable
                    ? t("card.ifaceTagUnavailable", { name: vm.customIfaceName })
                    : t("card.ifaceTag", { name: vm.customIfaceName })}
                </span>
              </Tag>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <ActionMenu
              label={vm.label}
              items={[
                { label: t("card.menuEdit"), onClick: () => onEditRule(rule) },
                { label: t("card.menuConvertToApp"), onClick: () => onConvertToApp(rule) },
                {
                  label: t("card.menuDelete"),
                  danger: true,
                  dividerBefore: true,
                  onClick: () => onDeleteRule(rule),
                },
              ]}
            />
            <Switch
              size="small"
              aria-label={t("card.enableSwitchAria", { name: vm.label })}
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
            guardSupported={guardSupported}
            onRemoveLearnedPath={(id, lp) => {
              void removeLearnedPath
                .mutateAsync(id, lp)
                .then(() => {
                  Toast.info({
                    content: t("toast.learnedRemoved"),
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
              marginInlineStart: "auto",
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
                style={{ minWidth: 76, textAlign: "end", padding: "0 4px" }}
              >
                {t("card.disabled")}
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
                {t("card.liveFlows", { count: vm.flows.length })}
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
                {t("card.pastFlows", { count: vm.flows.length })}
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
                {t("card.noFlows")}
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
            {t("title")}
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
            {anyPending ? t("actions.testing") : t("actions.testAll")}
          </Button>
          <Button theme="solid" type="primary" icon={<IconPlus />} onClick={onNewRule}>
            {t("actions.newRule")}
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
              placeholder={t("toolbar.searchPlaceholder")}
              value={search}
              onChange={setSearch}
              showClear
              style={{ width: 270 }}
            />
            <RadioGroup
              type="button"
              value={filterTab}
              aria-label={t("toolbar.filterAria")}
              onChange={(e) => setFilterTab(e.target.value as FilterTab)}
            >
              <Radio value="all">
                <span className="tabular-nums">{t("toolbar.tabAll", { count: counts.all })}</span>
              </Radio>
              <Radio value="enabled">
                <span className="tabular-nums">{t("toolbar.tabEnabled", { count: counts.enabled })}</span>
              </Radio>
              {guardSupported && (
                <Radio value="block">
                  <span className="tabular-nums">{t("toolbar.tabBlock", { count: counts.block })}</span>
                </Radio>
              )}
              <Radio value="disabled">
                <span className="tabular-nums">{t("toolbar.tabDisabled", { count: counts.disabled })}</span>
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
            description={items.length === 0 ? t("empty.noRules") : t("empty.noMatch")}
          />
          {items.length === 0 ? (
            <Button size="small" theme="solid" type="primary" onClick={onNewRule}>
              {t("actions.createFirst")}
            </Button>
          ) : (
            <Button
              size="small"
              onClick={() => {
                setSearch("");
                setFilterTab("all");
              }}
            >
              {t("actions.clearFilters")}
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
