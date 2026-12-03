import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import DnsOutlined from "@mui/icons-material/DnsOutlined";
import NetworkCheck from "@mui/icons-material/NetworkCheck";
import SwapVert from "@mui/icons-material/SwapVert";
import UnfoldLess from "@mui/icons-material/UnfoldLess";
import UnfoldMore from "@mui/icons-material/UnfoldMore";
import { invoke } from "@tauri-apps/api/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  Menu,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  errorMessage,
  isValidationError,
  useDeleteManualNode,
  useDeleteNodeGroup,
  useModel,
  useSaveExit,
  useSaveNodeGroup,
  useSelectGroupMember,
  useStatus,
  useTestDelays,
} from "../../../src/api/client";
import { clearMonitorFocus, useMonitorFocus } from "../../../src/api/monitorFocus";
import { settingsSaveMessage, useSettingsSave } from "../../../src/api/settings";
import type { ApplyOutcome, ManualNode, NodeGroup, NodeRef, ParsedProxy, ValidationError } from "../../../src/bindings";
import { useApplyResult } from "../../../src/components/ApplyResultSnackbar";
import { ConfirmDeleteDialog } from "../../../src/components/ConfirmDeleteDialog";
import { EmptyState } from "../../../src/components/EmptyState";
import { FixedCardGrid } from "../../../src/components/FixedCardGrid";
import { useInterface } from "../../../src/components/InterfaceProvider";
import { MonitorMark } from "../../../src/components/MonitorMark";
import { NodeCard } from "../../../src/components/NodeCard";
import { RowActions } from "../../../src/components/RowActions";
import { SearchField } from "../../../src/components/SearchField";
import { TailscaleStateChip } from "../../../src/components/TailscaleState";
import { visibleListeners } from "../../../src/lib/hidden";
import {
  EMPTY_MONITOR_STATUS,
  fetchInUseNodes,
  skippedMessage,
  targetsForNode,
  withNode,
  withoutNode,
} from "../../../src/lib/monitor";
import { expandMembers, nodeKey } from "../../../src/lib/refs";
import { fieldErrors, type FieldErrors } from "../../../src/lib/validation";
import { ManualNodeDialog, newManualNode, tailscaleFromRaw } from "../../../src/pages/ManualNodeDialog";
import { TailscaleDialog, newTailscaleNode } from "../../../src/pages/TailscaleDialog";
import { ListenerDialog, newListener } from "../dialogs/ListenerDialog";
import { FormDialog } from "../ui/FormDialog";
import { PageShell } from "../ui/Layout";

const FOCUS_MS = 3000;

function newNodeGroup(): NodeGroup {
  return { id: crypto.randomUUID(), name: "" };
}

/**
 * Upgraded NodeGroupDialog:
 * - Uses `size="sm"` (360px) instead of hollow 720px!
 * - Fixes field order: Group Name FIRST (with autoFocus), Members SECOND!
 * - Unified wording: "新建分组" / "编辑分组".
 */
function UpgradedNodeGroupDialog({ group, onClose }: { group: NodeGroup; onClose: () => void }) {
  const model = useModel();
  const save = useSaveNodeGroup();
  const [name, setName] = useState(group.name);
  const options = [
    ...(model.data?.subscriptions ?? []).flatMap((s) =>
      s.nodes.map((n) => ({
        ref: { subscription_id: s.id, name: n.name } as NodeRef,
        label: `${n.name} · ${s.name}`,
      })),
    ),
    ...(model.data?.manual_nodes ?? []).map((n) => ({
      ref: { manual_id: n.id } as NodeRef,
      label: `${n.name} · ${"Tailscale" in n.kind ? "Tailscale" : "手动"}`,
    })),
  ];
  const key = (r: NodeRef) => ("manual_id" in r ? `m:${r.manual_id}` : `s:${r.subscription_id}/${r.name}`);
  const initialMembers: NodeRef[] = [
    ...(group.members ?? []),
    ...(model.data?.manual_nodes ?? []).filter((n) => n.groups.includes(group.id)).map((n) => ({ manual_id: n.id })),
  ];
  const [members, setMembers] = useState<NodeRef[]>(initialMembers);
  const [dirty, setDirty] = useState(false);
  const [errs, setErrs] = useState<FieldErrors>({ form: [] });

  const submit = async () => {
    setErrs({ form: [] });
    try {
      await save.mutateAsync({ ...group, name: name.trim(), members });
      setDirty(false);
      onClose();
    } catch (e) {
      if (isValidationError(e)) setErrs(fieldErrors(e.errors));
    }
  };

  const isEdit = model.data?.node_groups.some((g) => g.id === group.id);
  return (
    <FormDialog size="sm" dirty={dirty} busy={save.isPending} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>{isEdit ? "编辑分组" : "新建分组"}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          {errs.form.length > 0 && (
            <Alert severity="error" role="alert">
              {errs.form.map((m) => (
                <div key={m}>{m}</div>
              ))}
            </Alert>
          )}
          <TextField
            size="small"
            label="分组名称"
            placeholder="例如：主力低延迟、美区解锁"
            autoFocus
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setErrs((x) => ({ ...x, name: undefined }));
              setDirty(true);
            }}
            error={!!errs.name}
            helperText={errs.name}
          />
          <Autocomplete
            multiple
            options={options}
            getOptionLabel={(o) => o.label}
            isOptionEqualToValue={(a, b) => key(a.ref) === key(b.ref)}
            value={options.filter((o) => members.some((r) => key(r) === key(o.ref)))}
            onChange={(_, v) => {
              setMembers(v.map((o) => o.ref));
              setDirty(true);
            }}
            renderInput={(p) => <TextField {...p} label="包含节点" />}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>取消</Button>
        <Button variant="contained" disabled={save.isPending || name.trim() === ""} onClick={() => void submit()}>
          保存分组
        </Button>
      </DialogActions>
    </FormDialog>
  );
}

function UpgradedBatchNodeDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<ParsedProxy[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const feedback = useApplyResult();

  const parse = async () => {
    setBusy(true);
    setError("");
    try {
      setPreview(await invoke<ParsedProxy[]>("parse_proxy_yaml_batch", { text }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const nodes: ManualNode[] = preview.map((p) => {
        const raw = p.raw as Record<string, string>;
        const name = String(raw.name);
        return {
          id: crypto.randomUUID(),
          name,
          groups: [],
          kind: raw.type === "tailscale" ? { Tailscale: tailscaleFromRaw(raw, name) } : { Proxy: { raw: p.raw } },
        };
      });
      const outcome = await invoke<ApplyOutcome>("save_manual_nodes", { nodes });
      feedback.show(outcome);
      await qc.invalidateQueries({ queryKey: ["model"] });
      await qc.invalidateQueries({ queryKey: ["status"] });
      onClose();
    } catch (e) {
      setError(
        Array.isArray(e)
          ? Object.values(fieldErrors(e as ValidationError[]))
              .flat()
              .filter(Boolean)
              .join("；")
          : errorMessage(e),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog size="md" dirty={text.trim().length > 0} busy={busy} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>批量导入 YAML 节点</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            label="粘贴节点 YAML"
            multiline
            minRows={8}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setPreview(null);
            }}
            placeholder="支持单个节点、节点列表或含 proxies: 顶层键的 Clash 配置片段"
            slotProps={{ htmlInput: { style: { fontFamily: "Consolas, monospace" } } }}
          />
          <Button variant="outlined" sx={{ alignSelf: "flex-start" }} disabled={busy || !text.trim()} onClick={() => void parse()}>
            解析预览
          </Button>
          {preview && (
            <Paper sx={{ p: 1.5, bgcolor: "action.hover" }}>
              <Typography variant="subtitle2" sx={{ mb: 0.75 }}>
                已识别 {preview.length} 个节点
              </Typography>
              {preview.map((p, i) => (
                <Typography key={i} variant="body2" color="text.secondary">
                  • {String((p.raw as Record<string, unknown>).name)} · {String((p.raw as Record<string, unknown>).type)}
                </Typography>
              ))}
            </Paper>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>取消</Button>
        <Button variant="contained" disabled={busy || !preview} onClick={() => void save()}>
          全部保存
        </Button>
      </DialogActions>
    </FormDialog>
  );
}

export function NodesPage() {
  const [batch, setBatch] = useState(false);
  const model = useModel(),
    runtime = useStatus(),
    test = useTestDelays(),
    delNode = useDeleteManualNode(),
    delGroup = useDeleteNodeGroup(),
    selectMember = useSelectGroupMember(),
    saveExit = useSaveExit();
  const [params, setParams] = useSearchParams();
  const desktop = useInterface()?.state;
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState(false);
  const [openOverride, setOpenOverride] = useState<Map<string, boolean>>(new Map());
  const [searchOverride, setSearchOverride] = useState<{ query: string; open: Map<string, boolean> }>({
    query: "",
    open: new Map(),
  });
  const saveSettings = useSettingsSave();
  const apply = useApplyResult();
  const focus = useMonitorFocus();
  const [highlight, setHighlight] = useState<{ key: string; lit: boolean; seq: number } | null>(null);
  const focusSeq = useRef(0);
  const sortDelays = useRef(runtime.data?.delays);
  if (!test.isPending) sortDelays.current = runtime.data?.delays;
  const loaded = !!model.data && !!runtime.data;

  useEffect(() => {
    if (!focus || typeof focus !== "object") return;
    setSearch("");
    if (params.has("source")) setParams({});
    setHighlight({ key: nodeKey(focus.Node), lit: true, seq: ++focusSeq.current });
    clearMonitorFocus();
  }, [focus, params, setParams]);

  useEffect(() => {
    if (!highlight || !loaded) return;
    const card = Array.from(document.querySelectorAll<HTMLElement>("[data-grid-key]")).find(
      (el) => el.dataset.gridKey === highlight.key,
    );
    card?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [highlight?.seq, loaded]);

  useEffect(() => {
    if (!highlight?.lit) return;
    const timer = setTimeout(() => setHighlight({ ...highlight, lit: false }), FOCUS_MS);
    return () => clearTimeout(timer);
  }, [highlight]);

  const [newMenu, setNewMenu] = useState<HTMLElement | null>(null);
  const [manual, setManual] = useState<ManualNode | null>(null);
  const [ts, setTs] = useState<ManualNode | null>(null);
  const [group, setGroup] = useState<NodeGroup | null>(null);
  const [proxy, setProxy] = useState<NodeRef | null>(null);
  const [deleting, setDeleting] = useState<{ name: string; run: () => Promise<unknown> } | null>(null);

  const m = model.data;
  const st = runtime.data;
  const monitor = st?.monitor ?? EMPTY_MONITOR_STATUS;

  const toggleMonitor = async (ref: NodeRef, watched: boolean) => {
    if (!m) return;
    const nm = m.settings.node_monitor;
    let settings;
    if (watched) settings = withoutNode(nm, m, ref);
    else {
      const inUse = !nm.enabled && nm.members.length === 0 ? await fetchInUseNodes() : { nodes: [], auto_exits: [] };
      if (inUse.auto_exits.length) apply.showMessage(skippedMessage(inUse.auto_exits), "info");
      settings = withNode(nm, ref, inUse.nodes);
    }
    saveSettings.mutate({ node_monitor: settings }, { onError: (e) => apply.showMessage(settingsSaveMessage(e), "error") });
  };

  const applyToDefaultProxy = async (ref: NodeRef, nodeName: string) => {
    if (!m) return;
    const defaultListener = m.listeners.find((l) => l.id === desktop?.preferences.listener_id);
    const exit = m.exits.find((e) => e.id === defaultListener?.exit);
    if (!defaultListener || !exit) {
      setProxy(ref);
      return;
    }
    try {
      if (typeof exit.kind === "object" && "Group" in exit.kind && exit.kind.Group.strategy === "Select") {
        await selectMember.mutateAsync(exit.id, ref);
      } else {
        await saveExit.mutateAsync({ ...exit, kind: { Node: { node: ref } } });
      }
      apply.showMessage(`默认代理「${defaultListener.name}」已切换到「${nodeName}」`, "success");
    } catch (e) {
      apply.showError(errorMessage(e));
    }
  };

  const source = params.get("source");
  const nodes = m
    ? [
        ...m.subscriptions.flatMap((s) =>
          s.nodes.map((n) => ({
            ref: { subscription_id: s.id, name: n.name } as NodeRef,
            name: n.name,
            source: s.name,
            sourceId: s.id,
            type: n.proxy_type,
            proxy: `${s.name}/${n.name}`,
            manual: undefined as ManualNode | undefined,
          })),
        ),
        ...m.manual_nodes.map((n) => ({
          ref: { manual_id: n.id } as NodeRef,
          name: n.name,
          source: "Tailscale" in n.kind ? "Tailscale" : "手动节点",
          sourceId: "",
          type: "Tailscale" in n.kind ? "Tailscale" : String((n.kind.Proxy.raw as Record<string, unknown>)?.type ?? "代理"),
          proxy: `手动/${n.name}`,
          manual: n,
        })),
      ]
    : [];

  const memberships = new Map(
    (m?.node_groups ?? []).map((g) => [g.id, new Set(expandMembers(m!, [{ group: { Custom: g.id } }]).map(nodeKey))]),
  );
  const customMembers = new Set(Array.from(memberships.values()).flatMap((ids) => Array.from(ids)));
  const grouped = m
    ? [
        ...m.node_groups.map((g) => ({
          id: g.id,
          name: g.name,
          group: g,
          nodes: nodes.filter((n) => memberships.get(g.id)?.has(nodeKey(n.ref))),
        })),
        ...m.subscriptions
          .map((subscription) => ({
            id: `subscription:${subscription.id}`,
            name: subscription.name,
            group: undefined as NodeGroup | undefined,
            nodes: nodes.filter((n) => n.sourceId === subscription.id && !customMembers.has(nodeKey(n.ref))),
          }))
          .filter((g) => g.nodes.length > 0),
        {
          id: "ungrouped",
          name: "未分组手动节点",
          group: undefined,
          nodes: nodes.filter((n) => "manual_id" in n.ref && !customMembers.has(nodeKey(n.ref))),
        },
      ].filter((g) => g.id !== "ungrouped" || g.nodes.length > 0)
    : [];

  const delay = (name: string) => {
    if (!st) return Infinity;
    const d = (sortDelays.current ?? st.delays)[name];
    return d?.stale ? Infinity : (d?.ms ?? Infinity);
  };

  const q = search.trim().toLowerCase();
  // Smart default expansion: expand custom groups, ungrouped manual nodes, AND the first subscription
  // when subscription count <= 2 so users immediately see node cards instead of collapsed bars!
  const firstSubId = grouped.find((g) => g.id.startsWith("subscription:"))?.id;
  const defaultOpen = (id: string) =>
    !id.startsWith("subscription:") || !!source || ((m?.subscriptions.length ?? 0) <= 2 && id === firstSubId);

  const searchOpen = searchOverride.query === q ? searchOverride.open : new Map<string, boolean>();
  const focusedSections = new Set(
    highlight ? grouped.filter((g) => g.nodes.some((n) => nodeKey(n.ref) === highlight.key)).map((g) => g.id) : [],
  );
  const isOpen = (id: string) =>
    focusedSections.has(id) || (q ? (searchOpen.get(id) ?? true) : (openOverride.get(id) ?? defaultOpen(id)));
  const setOpen = (entries: [string, boolean][]) => {
    setHighlight(null);
    return q
      ? setSearchOverride({ query: q, open: new Map([...searchOpen, ...entries]) })
      : setOpenOverride((old) => new Map([...old, ...entries]));
  };

  const sections = grouped.flatMap((g) => {
    let shown = g.nodes.filter(
      (n) => (!source || n.sourceId === source) && `${n.name} ${n.source} ${n.type} ${g.name}`.toLowerCase().includes(q),
    );
    if (sort) shown = [...shown].sort((a, b) => delay(a.proxy) - delay(b.proxy));
    if ((q || source) && !shown.length) return [];
    return [{ ...g, shown, open: isOpen(g.id) }];
  });

  const toggle = (id: string) => setOpen([[id, !isOpen(id)]]);
  const anyCollapsed = sections.some((g) => !g.open);
  const setAll = (open: boolean) => setOpen(grouped.map((g) => [g.id, open]));
  const create = (run: () => void) => () => {
    setNewMenu(null);
    run();
  };

  return (
    <PageShell
      title="节点"
      actions={
        <>
          <Button
            variant="contained"
            endIcon={<ArrowDropDownIcon />}
            aria-haspopup="menu"
            aria-expanded={newMenu !== null}
            onClick={(e) => setNewMenu(e.currentTarget)}
          >
            新增
          </Button>
          <Menu
            anchorEl={newMenu}
            open={newMenu !== null}
            onClose={() => setNewMenu(null)}
            anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
            transformOrigin={{ vertical: "top", horizontal: "right" }}
          >
            <MenuItem onClick={create(() => setManual(newManualNode()))}>新增手动节点</MenuItem>
            <MenuItem onClick={create(() => setTs(newTailscaleNode()))}>新增 Tailscale 实例</MenuItem>
            <MenuItem onClick={create(() => setBatch(true))}>批量导入 YAML</MenuItem>
            <Divider />
            <MenuItem onClick={create(() => setGroup(newNodeGroup()))}>新建分组</MenuItem>
          </Menu>
        </>
      }
      toolbar={
        nodes.length > 0 ? (
          <Stack spacing={1}>
            <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
              <SearchField
                label="搜索名称、来源、协议或分组"
                value={search}
                onChange={setSearch}
                sx={{ flex: 1, minWidth: 220 }}
              />
              <Button
                variant="outlined"
                startIcon={<NetworkCheck />}
                disabled={test.isPending}
                onClick={() => test.mutate(nodes.filter((n) => !source || n.sourceId === source).map((n) => n.proxy))}
              >
                {test.isPending ? "测量中…" : "测延迟"}
              </Button>
              <Tooltip title={sort ? "恢复默认排序" : "按延迟升序排序"}>
                <IconButton
                  aria-label="按延迟排序"
                  aria-pressed={sort}
                  color={sort ? "primary" : "default"}
                  onClick={() => setSort(!sort)}
                  sx={sort ? { bgcolor: "action.selected" } : undefined}
                >
                  <SwapVert />
                </IconButton>
              </Tooltip>
              <Tooltip title={anyCollapsed ? "全部展开" : "全部折叠"}>
                <IconButton aria-label={anyCollapsed ? "全部展开" : "全部折叠"} onClick={() => setAll(anyCollapsed)}>
                  {anyCollapsed ? <UnfoldMore /> : <UnfoldLess />}
                </IconButton>
              </Tooltip>
            </Stack>
            {source && m && (
              <Chip
                sx={{ alignSelf: "flex-start" }}
                label={`仅显示订阅：${m.subscriptions.find((s) => s.id === source)?.name ?? "已删除订阅"}`}
                onDelete={() => setParams({})}
              />
            )}
          </Stack>
        ) : undefined
      }
      footer={
        m ? (
          <Typography variant="caption" color="text.secondary">
            共 {nodes.length} 个可用节点（跨分组去重）
          </Typography>
        ) : undefined
      }
    >
      {!m || !st ? (
        <Typography color="text.secondary" sx={{ py: 6, textAlign: "center" }}>
          正在读取节点…
        </Typography>
      ) : nodes.length === 0 ? (
        <EmptyState
          icon={<DnsOutlined />}
          title="暂无可用节点"
          description="可先前往「订阅」添加机场订阅，或点击右上角「新增」手动录入单个节点 / Tailscale。"
          action={
            <Button variant="contained" onClick={() => setManual(newManualNode())}>
              新增手动节点
            </Button>
          }
        />
      ) : sections.length === 0 ? (
        <Typography sx={{ py: 6, textAlign: "center", color: "text.secondary" }}>未找到匹配的节点</Typography>
      ) : (
        sections.map(({ shown, open, ...g }) => (
          <Paper key={g.id} sx={{ mb: 1.5, overflow: "hidden" }}>
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                px: 1.5,
                height: 40,
                bgcolor: "action.hover",
              }}
            >
              <Button
                aria-expanded={open}
                onClick={() => toggle(g.id)}
                sx={{ flex: 1, justifyContent: "flex-start", fontSize: 13, color: "text.primary" }}
              >
                {open ? "▾" : "▸"} {g.name} · {shown.length}
              </Button>
              {g.id.startsWith("subscription:") && <Chip size="small" label="订阅" sx={{ mr: 1 }} />}
              {g.group && (
                <RowActions
                  label={g.name}
                  items={[
                    { label: "编辑分组", onClick: () => setGroup(g.group!) },
                    {
                      label: "删除分组",
                      danger: true,
                      onClick: () => setDeleting({ name: g.name, run: () => delGroup.mutateAsync(g.id) }),
                    },
                  ]}
                />
              )}
            </Box>
            {open && (
              <>
                <FixedCardGrid width={220} stretch animate sx={{ p: 1.5, gap: 1.5 }}>
                  {shown.map((n) => {
                    const mt = targetsForNode(monitor, n.ref);
                    return (
                      <NodeCard
                        key={nodeKey(n.ref)}
                        name={n.name}
                        source={n.source}
                        protocol={n.type}
                        delay={st.delays[n.proxy]}
                        gridKey={nodeKey(n.ref)}
                        testTarget={n.proxy}
                        testUrl={m.settings.delay_test_url}
                        running={st.core === "Running"}
                        pending={test.waiting(n.proxy, st.delays[n.proxy])}
                        monitorFocus={!!highlight?.lit && highlight.key === nodeKey(n.ref)}
                        status={
                          mt.some((t) => t.down) ? (
                            <MonitorMark targets={mt} />
                          ) : n.manual && "Tailscale" in n.manual.kind ? (
                            <TailscaleStateChip node={n.manual} compact />
                          ) : mt.length ? (
                            <MonitorMark targets={mt} />
                          ) : undefined
                        }
                        actions={[
                          {
                            label: "设为默认代理节点",
                            onClick: () => void applyToDefaultProxy(n.ref, n.name),
                          },
                          {
                            label: "用于新建代理",
                            onClick: () => setProxy(n.ref),
                          },
                          {
                            label: "测延迟",
                            disabled: test.isPending,
                            onClick: () => test.mutate([n.proxy]),
                          },
                          ...(n.manual
                            ? [
                                {
                                  label: "Tailscale" in n.manual.kind ? "登录与出口设置" : "编辑",
                                  onClick: () =>
                                    "Tailscale" in n.manual!.kind ? setTs(n.manual!) : setManual(n.manual!),
                                },
                                {
                                  label: "删除",
                                  danger: true,
                                  onClick: () =>
                                    setDeleting({
                                      name: n.name,
                                      run: () => delNode.mutateAsync(n.manual!.id),
                                    }),
                                },
                              ]
                            : []),
                          {
                            label: mt.length ? "移出监测" : "加入监测",
                            disabled: saveSettings.isPending,
                            onClick: () => void toggleMonitor(n.ref, mt.length > 0),
                          },
                        ]}
                      />
                    );
                  })}
                </FixedCardGrid>
                {!shown.length && (
                  <Typography sx={{ p: 4, textAlign: "center", color: "text.secondary" }}>该分组暂无节点</Typography>
                )}
              </>
            )}
          </Paper>
        ))
      )}

      {batch && <UpgradedBatchNodeDialog onClose={() => setBatch(false)} />}
      {manual && <ManualNodeDialog key={manual.id} node={manual} onClose={() => setManual(null)} />}
      {ts && <TailscaleDialog key={ts.id} node={ts} onClose={() => setTs(null)} />}
      {group && <UpgradedNodeGroupDialog key={group.id} group={group} onClose={() => setGroup(null)} />}
      {proxy && m && (
        <ListenerDialog
          listener={{
            ...newListener(visibleListeners(m)),
            name: nodes.find((n) => nodeKey(n.ref) === nodeKey(proxy))?.name ?? "新代理",
          }}
          initialNode={proxy}
          onClose={() => setProxy(null)}
        />
      )}
      {deleting && (
        <ConfirmDeleteDialog
          text={`确定删除「${deleting.name}」吗？仍被引用的节点需先解除引用。`}
          onConfirm={deleting.run}
          onClose={() => setDeleting(null)}
        />
      )}
    </PageShell>
  );
}
