import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Card,
  Empty,
  Input,
  Select,
  Tag,
  Toast,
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
import { InlineAlert, PageFrame } from "../components/Primitives";

interface ParsedLog {
  id: string;
  timestamp: string;
  level: "error" | "warning" | "info" | "debug";
  message: string;
  raw: string;
}

const LEVEL_TAG = {
  error: { label: "错误", color: "red" as const },
  warning: { label: "警告", color: "amber" as const },
  info: { label: "信息", color: "blue" as const },
  debug: { label: "调试", color: "grey" as const },
};

function parseLogText(text: string): ParsedLog[] {
  if (!text.trim()) return [];
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  return lines.map((raw, idx) => {
    const timeMatch = raw.match(/time="([^"]+)"/);
    const levelMatch = raw.match(/level=(\w+)/);
    const msgMatch = raw.match(/msg="((?:\\.|[^"\\])*)"/);
    const rawLevel = (levelMatch?.[1] ?? "info").toLowerCase();
    const level: ParsedLog["level"] =
      rawLevel === "error" || rawLevel === "fatal"
        ? "error"
        : rawLevel === "warning" || rawLevel === "warn"
          ? "warning"
          : rawLevel === "debug"
            ? "debug"
            : "info";
    const message = msgMatch ? msgMatch[1].replace(/\\"/g, '"') : raw;
    return {
      id: `${idx}-${raw.slice(0, 32)}`,
      timestamp: timeMatch?.[1] ?? "",
      level,
      message,
      raw,
    };
  });
}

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
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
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
  const [levelFilter, setLevelFilter] = useState<string>("all");
  const [paused, setPaused] = useState(false);
  const [frozenLogs, setFrozenLogs] = useState<ParsedLog[] | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const logsQuery = useQuery({
    queryKey: ["core-log"],
    queryFn: desktopApi.logs,
    enabled: !paused,
    retry: false,
    refetchInterval: !paused ? 3000 : false,
  });

  const liveLogs = useMemo(() => parseLogText(logsQuery.data ?? ""), [logsQuery.data]);
  const activeSource = paused && frozenLogs ? frozenLogs : liveLogs;

  const pauseNow = () => {
    setFrozenLogs(liveLogs);
    setPaused(true);
  };

  const resumeNow = () => {
    setPaused(false);
    setFrozenLogs(null);
    void logsQuery.refetch();
  };

  const visible = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return [...activeSource].reverse().filter((entry) => {
      const matchLevel =
        levelFilter === "all" ||
        (levelFilter === "problems"
          ? entry.level === "error" || entry.level === "warning"
          : entry.level === levelFilter);
      const matchQuery =
        !q || `${entry.message} ${entry.timestamp} ${entry.raw}`.toLowerCase().includes(q);
      return matchLevel && matchQuery;
    });
  }, [activeSource, levelFilter, deferredQuery]);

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
              className="routa-btn-neutral"
              icon={paused ? <IconPlay /> : <IconPause />}
              onClick={() => (paused ? resumeNow() : pauseNow())}
            >
              {paused ? "继续更新" : "暂停更新"}
            </Button>
            <Button
              size="small"
              className="routa-btn-neutral"
              loading={logsQuery.isFetching}
              icon={<IconRefresh />}
              onClick={() => {
                setPaused(false);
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
            onChange={(v) => setLevelFilter(String(v))}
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
            <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10 }}>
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
              const date = entry.timestamp ? new Date(entry.timestamp) : null;
              const timeLabel =
                date && !Number.isNaN(date.getTime())
                  ? `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}:${String(date.getSeconds()).padStart(2, "0")}`
                  : "—";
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
                    <span className="routa-ellipsis" style={{ fontSize: 13, color: "#0B1B33" }}>
                      {entry.message}
                    </span>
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
