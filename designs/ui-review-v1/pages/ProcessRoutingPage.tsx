import Add from "@mui/icons-material/Add";
import AppsOutlined from "@mui/icons-material/AppsOutlined";
import Close from "@mui/icons-material/Close";
import FolderOutlined from "@mui/icons-material/FolderOutlined";
import HubOutlined from "@mui/icons-material/HubOutlined";
import {
  Alert,
  Box,
  Button,
  Chip,
  DialogActions,
  DialogContent,
  DialogTitle,
  Drawer,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  IconButton,
  Paper,
  Radio,
  RadioGroup,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from "@mui/material";
import { useRef, useState } from "react";
import { errorMessage, isValidationError, useModel } from "../../../src/api/client";
import { desktopApi, useDesktopMutation } from "../../../src/api/desktop";
import {
  useDeleteProcessRule,
  useFlows,
  useProcRouteStatus,
  useRemoveLearnedPath,
  useRunningProcesses,
  useSaveProcessRuleConfirmed,
} from "../../../src/api/procroute";
import type { FaultPolicy, ProcessRule, RuleView, ValidationError } from "../../../src/bindings";
import { useApplyResult } from "../../../src/components/ApplyResultSnackbar";
import { ConfirmDeleteDialog } from "../../../src/components/ConfirmDeleteDialog";
import { EmptyState } from "../../../src/components/EmptyState";
import { InterfacePicker } from "../../../src/components/InterfacePicker";
import { LearnedLocations } from "../../../src/components/LearnedLocations";
import { ProcessEntriesField, type ProcessEntriesHandle } from "../../../src/components/ProcessEntriesField";
import { ProcessNodeSelect } from "../../../src/components/ProcessNodeSelect";
import { ProcessRoutingAlerts } from "../../../src/components/ProcessRoutingAlerts";
import { RowActions } from "../../../src/components/RowActions";
import { SearchField } from "../../../src/components/SearchField";
import { formatBytes, type Label } from "../../../src/lib/format";
import {
  chipLabel,
  fileName,
  groupsOf,
  isAiRule,
  learningNames,
  newlyLearning,
  ruleLabel,
  skippedOf,
  type ProcessGroup,
} from "../../../src/lib/processRule";
import { isTailscaleRef, nodeLabel } from "../../../src/lib/refs";
import { fieldErrors } from "../../../src/lib/validation";
import { FAULT_HELP, FAULT_LABEL, RESET_HINT } from "../../../src/pages/ProcessRuleDialog";
import { NodePickerDialog } from "../dialogs/NodeDialogs";
import { FormDialog } from "../ui/FormDialog";
import { HelpTip } from "../ui/HelpTip";
import { PageShell } from "../ui/Layout";

const MAX_CHIPS = 4;

function actionLabel(v: RuleView): Label {
  switch (v.action) {
    case "Proxy":
      return { text: "已代理", color: "success" };
    case "Direct":
      return { text: "已直连", color: "warning" };
    case "Block":
      return { text: "已阻断", color: "error" };
    case "Pending":
      return { text: "应用中", color: "default" };
    case "Failed":
      return { text: "应用失败", color: "error" };
    case "Unknown":
      return { text: "状态未知", color: "warning" };
    default:
      return { text: v.action, color: "default" };
  }
}

function formatDuration(ms: number | null): string {
  if (ms === null) return "—";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分 ${s % 60} 秒`;
  return `${Math.floor(m / 60)} 时 ${m % 60} 分`;
}

function GuardChips({ view, active }: { view: RuleView | undefined; active: boolean }) {
  if (!active) return <Chip size="small" label="未启用" />;
  if (!view) return <Chip size="small" label="状态未知" color="warning" />;
  const l = actionLabel(view);
  return (
    <Stack direction="row" spacing={0.5} sx={{ flexWrap: "wrap" }}>
      <Chip size="small" label={l.text} color={l.color} />
      {view.reason && <Chip size="small" variant="outlined" label={view.reason} data-selectable="true" />}
    </Stack>
  );
}

function ProcessChips({ rule }: { rule: ProcessRule }) {
  const groups = groupsOf(rule.processes);
  const extra = groups.slice(MAX_CHIPS);
  const tip = (g: ProcessGroup) => [...(g.hasName ? ["所有位置（按进程名）"] : []), ...g.paths].join("\n");
  return (
    <Stack direction="row" sx={{ flexWrap: "wrap", gap: 0.5, mt: 0.5 }}>
      {groups.slice(0, MAX_CHIPS).map((g) => (
        <Tooltip key={g.key} title={<Box sx={{ whiteSpace: "pre-line", wordBreak: "break-all" }}>{tip(g)}</Box>}>
          <Chip
            size="small"
            icon={g.paths.length ? <FolderOutlined /> : undefined}
            label={chipLabel(g)}
            sx={{ borderRadius: 1, height: 22 }}
          />
        </Tooltip>
      ))}
      {extra.length > 0 && (
        <Tooltip title={<Box sx={{ whiteSpace: "pre-line" }}>{extra.map(chipLabel).join("\n")}</Box>}>
          <Chip size="small" label={`+${extra.length}`} sx={{ borderRadius: 1, height: 22 }} />
        </Tooltip>
      )}
    </Stack>
  );
}

/**
 * Upgraded FlowsDrawer:
 * - Responsive width (`min(680px, calc(100vw - 48px))`) so it never crushes a 900px window.
 * - Fixed header with close button + stickyHeader scrolling table.
 */
function UpgradedFlowsDrawer({
  rule,
  truncated,
  onClose,
}: {
  rule: ProcessRule | null;
  truncated: boolean;
  onClose: () => void;
}) {
  const flows = useFlows();
  const rows = rule ? flows.filter((f) => f.rule_id === rule.id) : [];
  return (
    <Drawer
      anchor="right"
      open={rule !== null}
      onClose={onClose}
      slotProps={{
        paper: {
          sx: {
            width: "min(680px, calc(100vw - 48px))",
            height: "100dvh",
            display: "flex",
            flexDirection: "column",
          },
        },
      }}
    >
      {rule && (
        <>
          <Stack
            direction="row"
            sx={{
              px: 2.5,
              py: 1.75,
              borderBottom: 1,
              borderColor: "divider",
              alignItems: "center",
              justifyContent: "space-between",
              flexShrink: 0,
            }}
          >
            <Box sx={{ minWidth: 0 }}>
              <Stack direction="row" spacing={1} sx={{ alignItems: "baseline" }}>
                <Typography sx={{ fontSize: 18, fontWeight: 600 }}>{ruleLabel(rule)} · 实时连接</Typography>
                <Typography variant="caption" color="text.secondary">
                  {rows.length} 条
                </Typography>
                {truncated && (
                  <Typography variant="caption" sx={{ color: "warning.main" }}>
                    仅显示最近 400 条
                  </Typography>
                )}
              </Stack>
              <Typography variant="caption" color="text.secondary">
                仅列出正通过此规则代理的连接；直连与阻断连接不在此显示。
              </Typography>
            </Box>
            <IconButton aria-label="关闭连接抽屉" onClick={onClose} size="small">
              <Close fontSize="small" />
            </IconButton>
          </Stack>
          <TableContainer sx={{ flex: 1, minHeight: 0, overflowY: "auto", scrollbarGutter: "stable" }}>
            <Table stickyHeader size="small">
              <TableHead>
                <TableRow>
                  {["进程", "PID", "目标主机", "端口", "协议", "持续时间", "已上传", "已下载"].map((h) => (
                    <TableCell key={h}>{h}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} sx={{ py: 8, textAlign: "center", color: "text.secondary" }}>
                      当前没有正在代理的活动连接
                    </TableCell>
                  </TableRow>
                ) : (
                  rows.map((f) => (
                    <TableRow key={`${f.pid}-${f.host}-${f.port}-${f.udp ? "u" : "t"}-${f.age_ms ?? ""}`}>
                      <TableCell>
                        <Tooltip title={f.exe_path ?? ""}>
                          <span>{f.exe_path ? fileName(f.exe_path) : "—"}</span>
                        </Tooltip>
                      </TableCell>
                      <TableCell data-selectable="true">{f.pid}</TableCell>
                      <TableCell data-selectable="true" sx={{ wordBreak: "break-all" }}>
                        {f.host}
                      </TableCell>
                      <TableCell data-selectable="true">{f.port}</TableCell>
                      <TableCell>{f.udp ? "UDP" : "TCP"}</TableCell>
                      <TableCell>{formatDuration(f.age_ms)}</TableCell>
                      <TableCell>{formatBytes(f.sent)}</TableCell>
                      <TableCell>{formatBytes(f.received)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </>
      )}
    </Drawer>
  );
}

interface RuleErrors {
  processes?: string;
  node?: string;
  form: string[];
}

function ruleErrors(errors: ValidationError[]): RuleErrors {
  const out: RuleErrors = { form: [] };
  for (const e of errors) {
    const text = fieldErrors([e]);
    const msg = [...(text.name ? [text.name] : []), ...(text.port ? [text.port] : []), ...text.form].join("\n");
    if ("DuplicateProcessRule" in e || "InvalidExePath" in e || "EmptyProcessRule" in e) out.processes ??= msg;
    else out.form.push(msg);
  }
  return out;
}

function UpgradedProcessRuleDialog({ open, rule, onClose }: { open: boolean; rule?: ProcessRule; onClose: () => void }) {
  if (!open) return null;
  return <RuleForm rule={rule} onClose={onClose} />;
}

function RuleForm({ rule, onClose }: { rule?: ProcessRule; onClose: () => void }) {
  const model = useModel();
  const running = useRunningProcesses();
  const save = useSaveProcessRuleConfirmed({ errorFeedback: "local" });
  const removeLearned = useRemoveLearnedPath();
  const notify = useApplyResult();
  const m = model.data;
  const rules = (m?.process_routing.rules ?? []).filter((x) => !isAiRule(x));
  const others = rules.filter((x) => x.id !== rule?.id);

  const [r, setR] = useState<ProcessRule>(
    () =>
      rule ?? {
        id: crypto.randomUUID(),
        name: "",
        processes: [],
        learned: [],
        node: null,
        interface: null,
        on_fault: "Direct",
        reset_on_change: false,
        user_enabled: true,
        ai_app: null,
      },
  );
  const [dirty, setDirty] = useState(false);
  const [errs, setErrs] = useState<RuleErrors>({ form: [] });
  const [picking, setPicking] = useState(false);
  const entries = useRef<ProcessEntriesHandle>(null);

  const node = r.node ?? null;
  const tailscale = !!m && !!node && isTailscaleRef(m, node);
  const tailscaleNic = (() => {
    if (!m || !node || !tailscale || !("manual_id" in node)) return null;
    const kind = m.manual_nodes.find((x) => x.id === node.manual_id)?.kind;
    return kind && typeof kind === "object" && "Tailscale" in kind ? kind.Tailscale.interface : null;
  })();
  const block = r.on_fault === "Block";
  const skipped = block ? skippedOf(r, others) : [];
  const stored = rule && rules.find((x) => x.id === rule.id);
  const autoName = r.processes.length ? ruleLabel({ name: "", processes: r.processes }) : "";

  const submit = async () => {
    const processes = entries.current ? entries.current.commit() : r.processes;
    if (processes === null) {
      setErrs({ form: [] });
      return;
    }
    if (processes.length === 0) {
      setErrs({ form: [], processes: "至少添加一个进程" });
      return;
    }
    if (!node) {
      setErrs({ form: [], node: "请选择一个出口节点" });
      return;
    }
    setErrs({ form: [] });
    const next = { ...r, processes, name: r.name.trim(), interface: tailscale ? null : (r.interface ?? null) };
    try {
      await save.mutateAsync(next);
      const newly = next.user_enabled ? newlyLearning(rule, next) : [];
      if (newly.length) {
        notify.showMessage(`已开启按进程名阻断：${newly.join("、")} 联网时将自动记录路径`, "info");
      }
      setDirty(false);
      onClose();
    } catch (e) {
      setErrs(isValidationError(e) ? ruleErrors(e.errors) : { form: [errorMessage(e)] });
    }
  };

  return (
    <FormDialog size="lg" dirty={dirty} busy={save.isPending} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{rule ? "编辑分流规则" : "新建分流规则"}</DialogTitle>
      <DialogContent>
        <Stack spacing={2.25} sx={{ mt: 1 }}>
          {errs.form.length > 0 && (
            <Alert severity="error" role="alert">
              {errs.form.map((x) => (
                <div key={x}>{x}</div>
              ))}
            </Alert>
          )}
          <ProcessEntriesField
            ref={entries}
            entries={r.processes}
            others={others}
            running={running.data ?? []}
            error={errs.processes}
            onChange={(processes) => {
              setR((x) => ({ ...x, processes }));
              setErrs((x) => ({ ...x, processes: undefined }));
              setDirty(true);
            }}
          />
          <FormControl size="small" error={!!errs.node}>
            <Button
              variant="outlined"
              color={errs.node ? "error" : "inherit"}
              onClick={() => setPicking(true)}
              sx={{ justifyContent: "space-between", py: 1 }}
            >
              <span>出口节点</span>
              <strong>{node && m ? nodeLabel(m, node) : "点击选择节点"}</strong>
            </Button>
            {errs.node && <FormHelperText>{errs.node}</FormHelperText>}
          </FormControl>
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
              gap: 1.5,
            }}
          >
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 0.5 }}>
                规则名称（留空自动取首个进程名）
              </Typography>
              <input
                value={r.name}
                placeholder={autoName || "例如：工作浏览器"}
                onChange={(e) => {
                  setR({ ...r, name: e.target.value });
                  setDirty(true);
                }}
                style={{
                  width: "100%",
                  height: 40,
                  padding: "8px 12px",
                  borderRadius: 6,
                  border: "1px solid var(--mui-palette-divider)",
                  background: "transparent",
                  color: "inherit",
                  fontFamily: "inherit",
                  fontSize: 14,
                  boxSizing: "border-box",
                }}
              />
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 0.5 }}>
                出站网卡
              </Typography>
              <InterfacePicker
                value={tailscale ? tailscaleNic : (r.interface ?? null)}
                onChange={(v) => {
                  setR({ ...r, interface: v });
                  setDirty(true);
                }}
                disabled={tailscale}
              />
              {tailscale && <FormHelperText sx={{ mx: 0 }}>在 Tailscale 节点设置里修改</FormHelperText>}
            </Box>
          </Box>

          <FormControl>
            <FormLabel id="pr-fault" sx={{ fontSize: 13 }}>
              {FAULT_LABEL}
              <HelpTip label="故障策略说明">{FAULT_HELP}</HelpTip>
            </FormLabel>
            <RadioGroup
              row
              aria-labelledby="pr-fault"
              value={r.on_fault}
              onChange={(e) => {
                setR({ ...r, on_fault: e.target.value as FaultPolicy });
                setDirty(true);
              }}
            >
              <FormControlLabel value="Direct" control={<Radio size="small" />} label="回退直连" />
              <FormControlLabel value="Block" control={<Radio size="small" />} label="严格阻断（防漏流量）" />
            </RadioGroup>
            {skipped.length > 0 && (
              <FormHelperText sx={{ mx: 0, mt: 0 }}>
                {skipped.map((s) => `${fileName(s.path)} 在「${ruleLabel(s.rule)}」指定的位置`).join("、")} 不受此规则阻断。
              </FormHelperText>
            )}
            {block && stored && (
              <LearnedLocations
                rule={{ ...r, learned: stored.learned }}
                others={others}
                running={running.data ?? []}
                onRemove={(p) => removeLearned.mutate(r.id, p)}
              />
            )}
          </FormControl>

          <Stack direction="row" spacing={3} sx={{ flexWrap: "wrap" }}>
            <FormControlLabel
              control={
                <Switch
                  checked={r.user_enabled}
                  onChange={(e) => {
                    setR({ ...r, user_enabled: e.target.checked });
                    setDirty(true);
                  }}
                />
              }
              label="保存后立即启用"
            />
            <FormControlLabel
              control={
                <Switch
                  checked={r.reset_on_change}
                  onChange={(e) => {
                    setR({ ...r, reset_on_change: e.target.checked });
                    setDirty(true);
                  }}
                />
              }
              label={
                <span>
                  规则变更时断开旧连接
                  <HelpTip label="断开旧连接说明">{RESET_HINT}</HelpTip>
                </span>
              }
            />
          </Stack>

          {picking && (
            <NodePickerDialog
              title="选择出口节点"
              value={node}
              onClose={() => setPicking(false)}
              onPick={(n) => {
                setR((x) => ({ ...x, node: n, interface: m && isTailscaleRef(m, n) ? null : x.interface }));
                setErrs((x) => ({ ...x, node: undefined }));
                setDirty(true);
                setPicking(false);
              }}
            />
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>取消</Button>
        <Button variant="contained" disabled={save.isPending} onClick={() => void submit()}>
          保存规则
        </Button>
      </DialogActions>
    </FormDialog>
  );
}

export function ProcessRoutingPage() {
  const model = useModel();
  const status = useProcRouteStatus();
  const flows = useFlows();
  const setEnabled = useDesktopMutation((a: { id: string; enabled: boolean }) => desktopApi.setRuleEnabled(a.id, a.enabled));
  const [togglingIds, setTogglingIds] = useState<string[]>([]);
  const [toggleErrors, setToggleErrors] = useState<Record<string, string>>({});

  const toggle = async (id: string, enabled: boolean) => {
    if (togglingIds.includes(id)) return;
    setTogglingIds((v) => [...v, id]);
    setToggleErrors(({ [id]: _, ...rest }) => rest);
    try {
      await setEnabled.mutateAsync({ id, enabled });
    } catch (e) {
      setToggleErrors((v) => ({ ...v, [id]: errorMessage(e) }));
    } finally {
      setTogglingIds((v) => v.filter((x) => x !== id));
    }
  };

  const delRule = useDeleteProcessRule();
  const removeLearned = useRemoveLearnedPath();
  const running = useRunningProcesses();
  const [editing, setEditing] = useState<{ rule?: ProcessRule } | null>(null);
  const [deleting, setDeleting] = useState<ProcessRule | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const m = model.data;
  const s = status.data;
  const manual = (m?.process_routing.rules ?? []).filter((r) => !isAiRule(r));
  const viewingRule = manual.find((r) => r.id === viewing) ?? null;
  const q = search.trim().toLowerCase();
  const shown = manual.filter(
    (r) => !q || ruleLabel(r).toLowerCase().includes(q) || r.processes.some((p) => p.value.toLowerCase().includes(q)),
  );

  return (
    <PageShell
      title={
        <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
          <span>进程分流</span>
          <HelpTip label="进程分流说明">
            {"系统 DNS 客户端服务代发的域名解析不经过此分流，照常直连。\n换节点后对应程序的现有连接会重连；卸载组件与清理残留规则位于「设置 → 进程分流」。"}
          </HelpTip>
        </Stack>
      }
      actions={
        <Button variant="contained" startIcon={<Add />} disabled={!m} onClick={() => setEditing({})}>
          新建规则
        </Button>
      }
      toolbar={
        <Stack spacing={1.5}>
          {s && <ProcessRoutingAlerts status={s} />}
          {manual.length > 0 && (
            <SearchField label="搜索规则名称或进程名" value={search} onChange={setSearch} sx={{ maxWidth: 360 }} />
          )}
        </Stack>
      }
    >
      {!m || !s ? (
        <Typography color="text.secondary" sx={{ py: 6, textAlign: "center" }}>
          正在读取分流规则…
        </Typography>
      ) : manual.length === 0 ? (
        <EmptyState
          icon={<AppsOutlined />}
          title="还没有进程分流规则"
          description="指定任意 .exe 程序或目录路径走独立代理节点，应用本身无需配置代理。"
          action={
            <Button variant="contained" onClick={() => setEditing({})}>
              新建第一条规则
            </Button>
          }
        />
      ) : (
        <TableContainer component={Paper}>
          <Table stickyHeader size="small">
            <TableHead>
              <TableRow>
                {["规则与匹配进程", "出口节点", "状态", "活动连接", "启用", ""].map((h) => (
                  <TableCell key={h}>{h}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {shown.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} sx={{ py: 5, textAlign: "center", color: "text.secondary" }}>
                    没有匹配的规则
                  </TableCell>
                </TableRow>
              )}
              {shown.map((r) => {
                const view = s.actions[r.id];
                const name = ruleLabel(r);
                const flowCount = flows.filter((f) => f.rule_id === r.id).length;
                return (
                  <TableRow key={r.id} hover>
                    <TableCell sx={{ width: "36%" }}>
                      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                        <Typography variant="body2" sx={{ fontWeight: 600 }}>
                          {name}
                        </Typography>
                        {r.user_enabled && r.on_fault === "Block" && (
                          <Chip size="small" label="故障阻断" sx={{ height: 18, fontSize: 11 }} />
                        )}
                      </Stack>
                      <ProcessChips rule={r} />
                      {learningNames(r).length > 0 && (
                        <Box sx={{ mt: 0.5 }}>
                          <LearnedLocations
                            rule={r}
                            others={manual.filter((x) => x.id !== r.id)}
                            running={running.data ?? []}
                            onRemove={(p) => removeLearned.mutate(r.id, p)}
                          />
                        </Box>
                      )}
                    </TableCell>
                    <TableCell>
                      <ProcessNodeSelect rule={r} model={m} reason={view?.reason} />
                    </TableCell>
                    <TableCell>
                      <GuardChips view={view} active={r.user_enabled} />
                      {toggleErrors[r.id] && (
                        <Typography role="alert" variant="caption" color="error" sx={{ display: "block" }}>
                          {toggleErrors[r.id]}
                        </Typography>
                      )}
                    </TableCell>
                    {/* Explicit discoverable button for viewing live flows! */}
                    <TableCell>
                      <Button
                        size="small"
                        variant={flowCount > 0 ? "outlined" : "text"}
                        startIcon={<HubOutlined sx={{ fontSize: 15 }} />}
                        onClick={() => setViewing(r.id)}
                        sx={{ whiteSpace: "nowrap" }}
                      >
                        {flowCount > 0 ? `${flowCount} 连接` : "查看"}
                      </Button>
                    </TableCell>
                    <TableCell>
                      <Switch
                        size="small"
                        checked={r.user_enabled}
                        disabled={togglingIds.includes(r.id)}
                        slotProps={{ input: { "aria-label": `启用 ${name}` } }}
                        onChange={(_, checked) => void toggle(r.id, checked)}
                      />
                    </TableCell>
                    <TableCell align="right">
                      <RowActions
                        label={name}
                        items={[
                          { label: "查看实时连接", onClick: () => setViewing(r.id) },
                          { label: "编辑规则", onClick: () => setEditing({ rule: r }) },
                          { label: "删除规则", onClick: () => setDeleting(r), danger: true },
                        ]}
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      <UpgradedProcessRuleDialog
        key={editing?.rule?.id ?? "new"}
        open={editing !== null}
        rule={editing?.rule}
        onClose={() => setEditing(null)}
      />
      <UpgradedFlowsDrawer rule={viewingRule} truncated={s?.truncated_flows ?? false} onClose={() => setViewing(null)} />
      {deleting && (
        <ConfirmDeleteDialog
          text={`确定删除规则「${ruleLabel(deleting)}」吗？包含的 ${deleting.processes.length} 个进程将停止分流。`}
          onConfirm={() => delRule.mutateAsync(deleting.id)}
          onClose={() => setDeleting(null)}
        />
      )}
    </PageShell>
  );
}
