import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Card,
  Empty,
  Input,
  Select,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from "@douyinfe/semi-ui-19";
import {
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconPause,
  IconPlay,
  IconRefresh,
  IconSearch,
} from "@douyinfe/semi-icons";
import { useQuery } from "@tanstack/react-query";
import { desktopApi } from "../api/desktop";
import { errorMessage } from "../api/client";
import {
  filterCoreLogs,
  logTime,
  parseCoreLogs,
  type CoreLogEntry,
  type LogFilter,
  type LogLevel,
} from "../lib/coreLogs";
import { InlineAlert, PageFrame } from "../components/Primitives";

const LEVEL_TAG: Record<LogLevel, { label: string; color: "red" | "amber" | "blue" | "grey" }> = {
  error: { label: "错误", color: "red" },
  warning: { label: "警告", color: "amber" },
  info: { label: "信息", color: "blue" },
  debug: { label: "调试", color: "grey" },
  unknown: { label: "未知", color: "grey" },
};

function RawLogBlock({ raw }: { raw: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, []);
  return (
    <div
      ref={ref}
      style={{
        margin: "0 16px 12px",
        padding: "9px 12px 10px",
        background: "#f8fafc",
        borderRadius: 8,
        border: "1px solid #e5e8ef",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 4,
        }}
      >
        <Typography.Text type="tertiary" size="small">
          原始日志
        </Typography.Text>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            navigator.clipboard?.writeText(raw).catch(() => {});
            Toast.success({ content: "已复制原始日志", duration: 1.4, showClose: false });
          }}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            height: 22,
            padding: "0 7px",
            borderRadius: 5,
            border: "1px solid #dce2ec",
            background: "#ffffff",
            color: "#475569",
            fontSize: 11.5,
            cursor: "pointer",
          }}
        >
          <IconCopy size="extra-small" />
          <span>复制</span>
        </button>
      </div>
      <pre
        style={{
          margin: 0,
          fontSize: 12,
          lineHeight: 1.65,
          color: "#3b4656",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          fontFamily: "Consolas, monospace",
          userSelect: "text",
        }}
      >
        {raw}
      </pre>
    </div>
  );
}

export function LogsPage() {
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [levelFilter, setLevelFilter] = useState<LogFilter>("all");
  const [frozenLogs, setFrozenLogs] = useState<CoreLogEntry[] | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const logsQuery = useQuery({
    queryKey: ["core-log"],
    queryFn: desktopApi.logs,
    retry: false,
    refetchInterval: 3000,
  });

  const liveLogs = useMemo(() => parseCoreLogs(logsQuery.data ?? ""), [logsQuery.data]);
  const paused = frozenLogs !== null;
  const activeSource = frozenLogs ?? liveLogs;

  const pendingNewCount = useMemo(() => {
    if (!frozenLogs) return 0;
    if (frozenLogs.length === 0) return liveLogs.length;
    const lastId = frozenLogs[frozenLogs.length - 1].id;
    const idx = liveLogs.findIndex((entry) => entry.id === lastId);
    return idx >= 0 ? Math.max(0, liveLogs.length - 1 - idx) : liveLogs.length;
  }, [frozenLogs, liveLogs]);

  const pauseNow = () => {
    if (!frozenLogs) setFrozenLogs(liveLogs);
  };

  const resumeNow = () => {
    setFrozenLogs(null);
  };

  const visible = useMemo(
    () => filterCoreLogs([...activeSource].reverse(), levelFilter, deferredQuery),
    [activeSource, levelFilter, deferredQuery],
  );

  const toggleExpand = (id: string) => {
    const isOpening = !expandedIds.has(id);
    if (isOpening && !paused) pauseNow();
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <PageFrame title="日志" scrollable={false}>
      {logsQuery.isError && (
        <div style={{ marginBottom: 10, flexShrink: 0 }}>
          <InlineAlert type="danger" description={errorMessage(logsQuery.error)} />
        </div>
      )}

      <Card
        bodyStyle={{ padding: 0, display: "flex", flexDirection: "column", height: "100%" }}
        style={{
          flex: 1,
          minHeight: 0,
          borderRadius: 10,
          border: "1px solid #e5e8ef",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div
          style={{
            padding: "12px 16px",
            borderBottom: "1px solid #e5e8ef",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Typography.Text strong>内核日志</Typography.Text>
            <Typography.Text type="tertiary" size="small" className="tabular-nums">
              {visible.length} 条 · {paused ? "已暂停更新" : "最新在前"}
            </Typography.Text>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Button
              size="small"
              type={paused && pendingNewCount > 0 ? "primary" : "tertiary"}
              theme={paused && pendingNewCount > 0 ? "light" : undefined}
              className={paused && pendingNewCount > 0 ? undefined : "routa-btn-neutral"}
              icon={paused ? <IconPlay /> : <IconPause />}
              onClick={() => (paused ? resumeNow() : pauseNow())}
            >
              {paused
                ? pendingNewCount > 0
                  ? `继续更新 (+${pendingNewCount})`
                  : "继续更新"
                : "暂停更新"}
            </Button>
            <Button
              size="small"
              className="routa-btn-neutral"
              loading={logsQuery.isFetching && !paused}
              icon={<IconRefresh />}
              onClick={() => {
                setFrozenLogs(null);
                void logsQuery.refetch();
              }}
            >
              刷新
            </Button>
          </div>
        </div>

        <div
          style={{
            padding: "10px 16px",
            borderBottom: "1px solid #eef1f6",
            display: "flex",
            gap: 10,
            alignItems: "center",
            flexShrink: 0,
          }}
        >
          <Input
            prefix={<IconSearch />}
            placeholder="搜索日志消息"
            value={query}
            onChange={setQuery}
            showClear
            style={{ flex: 1 }}
          />
          <Select
            value={levelFilter}
            onChange={(v) => setLevelFilter(String(v) as LogFilter)}
            style={{ width: 150 }}
            optionList={[
              { value: "all", label: "全部级别" },
              { value: "problems", label: "警告与错误" },
              { value: "error", label: "错误" },
              { value: "warning", label: "警告" },
              { value: "info", label: "信息" },
              { value: "debug", label: "调试" },
            ]}
          />
        </div>

        <div
          className="routa-scroll-panel"
          style={{ flex: 1, minHeight: 0 }}
          onScroll={(e) => {
            if (!paused && e.currentTarget.scrollTop > 24) pauseNow();
          }}
        >
          {visible.length === 0 ? (
            <div
              style={{
                height: "100%",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 10,
              }}
            >
              <Empty description={query || levelFilter !== "all" ? "没有匹配的日志" : "暂无内核日志"} />
              {(query.trim() || levelFilter !== "all") && (
                <Button
                  size="small"
                  className="routa-btn-neutral"
                  onClick={() => {
                    setQuery("");
                    setLevelFilter("all");
                  }}
                >
                  清空筛选条件
                </Button>
              )}
            </div>
          ) : (
            visible.map((entry) => {
              const open = expandedIds.has(entry.id);
              const tag = LEVEL_TAG[entry.level];
              const timeLabel = logTime(entry.timestamp);
              const firstLine = entry.message.split("\n")[0] ?? entry.message;
              const routeMatch = firstLine.match(/^(.*?)\s+(?:match\s+\S+\s+using|using|via)\s+(.+)$/i);
              const mainMessage = routeMatch ? routeMatch[1] : firstLine;
              const matchedExit = routeMatch ? routeMatch[2] : null;
              return (
                <div key={entry.id} style={{ borderBottom: "1px solid #f1f4f9" }}>
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={open}
                    onClick={() => toggleExpand(entry.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleExpand(entry.id);
                      }
                    }}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "126px 56px minmax(0, 1fr) 20px",
                      gap: 12,
                      padding: "10px 16px",
                      alignItems: "center",
                      cursor: "pointer",
                    }}
                  >
                    <Typography.Text type="tertiary" size="small" className="tabular-nums">
                      {timeLabel}
                    </Typography.Text>
                    <Tag size="small" color={tag.color}>
                      {tag.label}
                    </Tag>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <span
                        className="routa-ellipsis"
                        style={{ fontSize: 13, flex: 1, minWidth: 0, color: "#0B1B33" }}
                      >
                        {mainMessage}
                      </span>
                      {matchedExit && (
                        <Tooltip content={matchedExit} position="left">
                          <span
                            style={{
                              flexShrink: 0,
                              maxWidth: 230,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              fontSize: 11.5,
                              fontWeight: 500,
                              color: "#3b4656",
                              background: "#f1f5f9",
                              border: "1px solid #e2e8f0",
                              borderRadius: 6,
                              padding: "1px 7px",
                            }}
                          >
                            → {matchedExit}
                          </span>
                        </Tooltip>
                      )}
                    </div>
                    <span style={{ color: "#8c96a6", display: "inline-flex" }}>
                      {open ? <IconChevronDown size="small" /> : <IconChevronRight size="small" />}
                    </span>
                  </div>
                  {open && <RawLogBlock raw={entry.raw} />}
                </div>
              );
            })
          )}
        </div>
      </Card>
    </PageFrame>
  );
}
