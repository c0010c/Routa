import ChevronRight from "@mui/icons-material/ChevronRight";
import ExpandMore from "@mui/icons-material/ExpandMore";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Checkbox,
  FormControlLabel,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useId, useMemo, useRef, useState } from "react";
import { errorMessage } from "../../../src/api/client";
import { desktopApi } from "../../../src/api/desktop";
import { SearchField } from "../../../src/components/SearchField";
import {
  connectionApp,
  createConnectionSampler,
  groupConnections,
  sumConnections,
} from "../../../src/lib/connections";
import { formatBytes, formatRate } from "../../../src/lib/format";
import { PageShell } from "../ui/Layout";

export function ConnectionsPage() {
  const id = useId();
  const [grouped, setGrouped] = useState(true);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const sampler = useRef(createConnectionSampler());

  const connections = useQuery({
    queryKey: ["connections", "live"],
    queryFn: async () => {
      try {
        return sampler.current.sample(await desktopApi.connections(), performance.now());
      } catch (err) {
        sampler.current.reset();
        throw err;
      }
    },
    retry: false,
    refetchInterval: 2000,
  });

  const rows = connections.data ?? [];
  const stale = connections.isError;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => `${r.process} ${r.target} ${r.node} ${r.listener} ${r.protocol}`.toLowerCase().includes(q));
  }, [rows, query]);

  const groups = groupConnections(filtered);
  const headings = grouped
    ? ["应用 / 目标", "协议", "节点 / 代理", "上传速度", "下载速度"]
    : ["应用", "目标", "节点 / 代理", "上传速度", "下载速度"];

  const toggleCollapse = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const renderTraffic = (traffic: ReturnType<typeof sumConnections>) =>
    (
      [
        [traffic.uploadRate, traffic.uploaded],
        [traffic.downloadRate, traffic.downloaded],
      ] as const
    ).map(([rate, total], idx) => (
      <TableCell key={idx} align="right" sx={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
        <Typography component="div" sx={{ fontSize: 13, fontWeight: 500 }}>
          {stale || rate === null ? "—" : formatRate(rate)}
        </Typography>
        <Typography component="div" variant="caption" color="text.secondary" sx={{ fontSize: 11 }}>
          累计 {formatBytes(total)}
        </Typography>
      </TableCell>
    ));

  return (
    <PageShell
      title="活动连接"
      subtitle={
        filtered.length === rows.length ? `当前共 ${rows.length} 个连接` : `显示 ${filtered.length} / ${rows.length} 个连接`
      }
      actions={
        <FormControlLabel
          sx={{ mr: 0 }}
          control={<Checkbox size="small" checked={grouped} onChange={(_, c) => setGrouped(c)} />}
          label={<Typography variant="body2">按应用分组</Typography>}
        />
      }
      toolbar={
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          <SearchField label="搜索应用、目标域名、协议或节点" value={query} onChange={setQuery} sx={{ maxWidth: 380 }} />
          {connections.error && (
            <Alert
              severity="error"
              action={
                <Button onClick={() => void connections.refetch()} disabled={connections.isFetching}>
                  重试
                </Button>
              }
            >
              {errorMessage(connections.error)}
            </Alert>
          )}
        </Box>
      }
      scroll={false}
    >
      <Paper sx={{ height: "calc(100dvh - 168px)", minHeight: 320, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <TableContainer sx={{ flex: 1, minHeight: 0, overflow: "auto", scrollbarGutter: "stable" }}>
          <Table
            stickyHeader
            size="small"
            aria-label="活动连接"
            sx={{ tableLayout: "fixed", minWidth: 640, "& td": { px: 1.5, py: 1 }, "& th": { px: 1.5, whiteSpace: "nowrap" } }}
          >
            <colgroup>
              {(grouped ? [40, 9, 21, 15, 15] : [18, 31, 21, 15, 15]).map((w, i) => (
                <col key={i} style={{ width: `${w}%` }} />
              ))}
            </colgroup>
            <TableHead>
              <TableRow>
                {headings.map((label, i) => (
                  <TableCell key={label} align={i >= headings.length - 2 ? "right" : "left"}>
                    {label}
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            {grouped ? (
              groups.map((group, index) => {
                const open = !collapsed.has(group.key);
                const bodyId = `${id}-app-${index}`;
                return (
                  <Fragment key={group.key}>
                    <TableBody>
                      <TableRow sx={{ bgcolor: "action.hover" }}>
                        <TableCell colSpan={3} sx={{ p: "0 !important" }}>
                          <ButtonBase
                            onClick={() => toggleCollapse(group.key)}
                            aria-expanded={open}
                            aria-controls={bodyId}
                            title={group.rows[0].process || "未识别应用"}
                            sx={{ width: "100%", justifyContent: "flex-start", gap: 0.75, px: 1.5, py: 1.1, minHeight: 46 }}
                          >
                            {open ? <ExpandMore fontSize="small" /> : <ChevronRight fontSize="small" />}
                            <Box component="span" sx={{ fontSize: 13, fontWeight: 600 }}>
                              {group.name}
                            </Box>
                            <Typography component="span" variant="caption" color="text.secondary">
                              {group.rows.length} 个连接
                            </Typography>
                          </ButtonBase>
                        </TableCell>
                        {renderTraffic(sumConnections(group.rows))}
                      </TableRow>
                    </TableBody>
                    <TableBody id={bodyId} hidden={!open} sx={{ display: open ? "table-row-group" : "none" }}>
                      {group.rows.map((row) => (
                        <TableRow key={row.id} hover>
                          <TableCell data-selectable="true" sx={{ pl: "42px !important", overflowWrap: "anywhere" }}>
                            {row.target}
                          </TableCell>
                          <TableCell>{row.protocol || "—"}</TableCell>
                          <TableCell sx={{ overflowWrap: "anywhere" }}>
                            <Typography component="div" sx={{ fontSize: 12 }}>
                              {row.node || "节点未确认"}
                            </Typography>
                            <Typography component="div" variant="caption" color="text.secondary" sx={{ fontSize: 11 }}>
                              {row.listener || "—"}
                            </Typography>
                          </TableCell>
                          {renderTraffic(row)}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Fragment>
                );
              })
            ) : (
              <TableBody>
                {filtered.map((row) => (
                  <TableRow key={row.id} hover>
                    <TableCell title={row.process} sx={{ overflowWrap: "anywhere" }}>
                      {connectionApp(row.process).name}
                    </TableCell>
                    <TableCell data-selectable="true" sx={{ overflowWrap: "anywhere" }}>
                      {row.target}
                    </TableCell>
                    <TableCell sx={{ overflowWrap: "anywhere" }}>
                      <Typography component="div" sx={{ fontSize: 12 }}>
                        {row.node || "节点未确认"}
                      </Typography>
                      <Typography component="div" variant="caption" color="text.secondary" sx={{ fontSize: 11 }}>
                        {row.listener || "—"}
                      </Typography>
                    </TableCell>
                    {renderTraffic(row)}
                  </TableRow>
                ))}
              </TableBody>
            )}
            {!filtered.length && (
              <TableBody>
                <TableRow>
                  <TableCell colSpan={headings.length} sx={{ height: 220, textAlign: "center", color: "text.secondary" }}>
                    {connections.isLoading ? "正在读取连接…" : stale ? "连接读取失败，请重试" : query ? "没有匹配的连接" : "当前没有活动连接"}
                  </TableCell>
                </TableRow>
              </TableBody>
            )}
          </Table>
        </TableContainer>
      </Paper>
    </PageShell>
  );
}
