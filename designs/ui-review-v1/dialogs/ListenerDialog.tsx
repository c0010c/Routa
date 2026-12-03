import ArrowDownward from "@mui/icons-material/ArrowDownward";
import ArrowUpward from "@mui/icons-material/ArrowUpward";
import DeleteOutline from "@mui/icons-material/DeleteOutlined";
import AddOutlined from "@mui/icons-material/AddOutlined";
import {
  Alert,
  Box,
  Button,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  MenuItem,
  Paper,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import { useState } from "react";
import {
  errorMessage,
  isValidationError,
  useModel,
  useSaveProxy,
} from "../../../src/api/client";
import type {
  Exit,
  ExitKind,
  GroupStrategy,
  Listener,
  ListenerType,
  NodeRef,
  PortRule,
  RuleAction,
} from "../../../src/bindings";
import { InterfacePicker } from "../../../src/components/InterfacePicker";
import { MemberPicker } from "../../../src/components/MemberPicker";
import { NodePicker } from "../../../src/components/NodePicker";
import { HIDDEN_PORT_MAX, HIDDEN_PORT_MIN } from "../../../src/lib/hidden";
import { expandMembers, nodeKey, nodeLabel } from "../../../src/lib/refs";
import { fieldErrors, type FieldErrors } from "../../../src/lib/validation";
import { FormDialog } from "../ui/FormDialog";
import { HelpTip } from "../ui/HelpTip";
import { ListenerNodeDialog } from "./NodeDialogs";

function proposePort(existing: Listener[]) {
  if (!existing.length) return 7881;
  const max = Math.max(...existing.map((l) => l.port));
  const used = new Set(existing.map((l) => l.port));
  const inHidden = (p: number) => p >= HIDDEN_PORT_MIN && p <= HIDDEN_PORT_MAX;
  if (max < 65535) {
    const c = max + 1;
    return inHidden(c) ? HIDDEN_PORT_MAX + 1 : c;
  }
  for (let p = 1024; p <= 65535; p++) if (!used.has(p) && !inHidden(p)) return p;
  return 7881;
}

export function newListener(existing: Listener[]): Listener {
  return {
    id: crypto.randomUUID(),
    name: "",
    listener_type: "Mixed",
    listen: "127.0.0.1",
    port: proposePort(existing),
    auth: null,
    exit: null,
    user_enabled: true,
  };
}

const actions: [RuleAction, string][] = [
  ["Proxy", "代理"],
  ["Direct", "直连"],
  ["Reject", "阻断"],
];

export function ListenerDialog({
  listener,
  onClose,
  onSaved,
  initialNode,
}: {
  listener: Listener;
  onClose: () => void;
  onSaved?: (l: Listener) => void;
  initialNode?: NodeRef;
}) {
  const model = useModel();
  const [errs, setErrs] = useState<FieldErrors>({ form: [] });
  const [showPw, setShowPw] = useState(false);
  const save = useSaveProxy();
  const m = model.data;
  const [l, setL] = useState(listener);
  const [port, setPort] = useState(String(l.port));
  const ipv6Listen = l.listen.includes(":");
  const allowLan = !["127.0.0.1", "::1", "[::1]", "localhost"].includes(l.listen);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const markDirty = () => setDirty(true);

  const [target, setTarget] = useState<Exit>(
    () =>
      m?.exits.find((e) => e.id === l.exit) ?? {
        id: `proxy-${l.id}`,
        name: `代理-${l.id}`,
        interface: null,
        kind: initialNode ? { Node: { node: initialNode } } : "Direct",
      },
  );
  const [mode, setMode] = useState(l.routing ? "rules" : target.kind === "Direct" ? "direct" : "forward");
  const [kind, setKind] = useState<"Node" | "Group">(
    typeof target.kind === "object" && "Group" in target.kind ? "Group" : "Node",
  );
  const [node, setNode] = useState<NodeRef | null>(
    typeof target.kind === "object" && "Node" in target.kind ? target.kind.Node.node : (initialNode ?? null),
  );
  const [group, setGroup] = useState(
    typeof target.kind === "object" && "Group" in target.kind
      ? target.kind.Group
      : { strategy: "UrlTest" as GroupStrategy, members: [], selected: null },
  );
  const [rules, setRules] = useState<PortRule[]>(l.routing?.rules ?? []);
  const [unmatched, setUnmatched] = useState<RuleAction>(l.routing?.unmatched ?? "Proxy");
  const [choosingNode, setChoosingNode] = useState(false);
  const [probe, setProbe] = useState("");
  const [probeResult, setProbeResult] = useState("");

  const moveRule = (from: number, to: number) => {
    if (to < 0 || to >= rules.length) return;
    const copy = [...rules];
    const [item] = copy.splice(from, 1);
    copy.splice(to, 0, item);
    setRules(copy);
    markDirty();
  };

  const submit = async () => {
    if (!l.name.trim()) {
      setErrs({ form: [], name: "名称不能为空" });
      return;
    }
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      setError("端口需在 1–65535 之间");
      return;
    }
    let destination: ExitKind = "Direct";
    if (mode !== "direct") {
      if (kind === "Node") {
        if (!node) {
          setError("请选择节点");
          return;
        }
        destination = { Node: { node } };
      } else {
        if (!group.members.length) {
          setError("请选择策略成员");
          return;
        }
        if (
          group.strategy === "Select" &&
          group.selected &&
          m &&
          !expandMembers(m, group.members).some((r) => nodeKey(r) === nodeKey(group.selected!))
        ) {
          setError("当前节点需属于策略组成员");
          return;
        }
        destination = { Group: group };
      }
    }
    const next = {
      ...l,
      name: l.name.trim(),
      listen: allowLan ? (ipv6Listen ? "::" : "0.0.0.0") : ipv6Listen ? "::1" : "127.0.0.1",
      port: p,
      routing: mode === "rules" ? { rules: rules.filter((r) => r.value.trim() !== ""), unmatched } : null,
    };
    try {
      await save.mutateAsync(next, { ...target, kind: destination });
      setDirty(false);
      onSaved?.({ ...next, exit: `proxy-${l.id}` });
      onClose();
    } catch (e) {
      if (isValidationError(e)) setErrs(fieldErrors(e.errors));
      else setError(errorMessage(e));
    }
  };

  const verify = () => {
    const input = probe.trim().toLowerCase();
    if (!input) return;
    const match = rules.find((r) => {
      const v = r.value.toLowerCase();
      if (!v) return false;
      if (r.matcher === "Domain") return input === v;
      if (r.matcher === "DomainSuffix") return input === v || input.endsWith(`.${v}`);
      const [ip, prefix] = v.split("/");
      const num = (s: string) => s.split(".").reduce((a, b) => (a * 256 + Number(b)) >>> 0, 0);
      const bits = Number(prefix);
      return /^\d+\.\d+\.\d+\.\d+$/.test(input) && (bits === 0 || num(input) >>> (32 - bits) === num(ip) >>> (32 - bits));
    });
    setProbeResult(
      `${match ? `命中规则「${match.value}」` : "未命中规则（走默认去向）"} → ${actions.find(([a]) => a === (match?.action ?? unmatched))?.[1]}`,
    );
  };

  const isEdit = m?.listeners.some((x) => x.id === l.id);

  return (
    <>
      <FormDialog size="lg" dirty={dirty} busy={save.isPending} onClose={onClose} fullWidth maxWidth="sm">
        <DialogTitle>{isEdit ? "编辑代理" : "新增代理"}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {error && <Alert severity="error">{error}</Alert>}
            {errs.form.map((msg) => (
              <Alert severity="error" key={msg}>
                {msg}
              </Alert>
            ))}
            <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5}>
              <TextField
                label="名称"
                placeholder="例如：日常主力代理"
                value={l.name}
                error={!!errs.name}
                helperText={errs.name}
                onChange={(e) => {
                  setL({ ...l, name: e.target.value });
                  setErrs({ ...errs, name: undefined });
                  markDirty();
                }}
                sx={{ flex: 1 }}
              />
              <TextField
                label="端口"
                type="number"
                value={port}
                error={!!errs.port}
                helperText={errs.port}
                onChange={(e) => {
                  setPort(e.target.value);
                  setErrs({ ...errs, port: undefined });
                  setError("");
                  markDirty();
                }}
                sx={{ width: { xs: "100%", sm: 120 } }}
              />
              <TextField
                select
                label="协议"
                value={l.listener_type}
                onChange={(e) => {
                  setL({ ...l, listener_type: e.target.value as ListenerType });
                  markDirty();
                }}
                sx={{ width: { xs: "100%", sm: 168 } }}
              >
                {[
                  ["Mixed", "Mixed (HTTP+Socks)"],
                  ["Http", "HTTP"],
                  ["Socks", "SOCKS5"],
                ].map(([v, t]) => (
                  <MenuItem key={v} value={v}>
                    {t}
                  </MenuItem>
                ))}
              </TextField>
            </Stack>

            <Box>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 0.75 }}>
                流量处理
              </Typography>
              <ToggleButtonGroup
                exclusive
                fullWidth
                size="small"
                value={mode}
                onChange={(_, v) => {
                  if (v) {
                    setMode(v);
                    markDirty();
                  }
                }}
              >
                {[
                  ["forward", "统一转发"],
                  ["rules", "规则分流"],
                  ["direct", "直连出口"],
                ].map(([v, t]) => (
                  <ToggleButton key={v} value={v}>
                    {t}
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
            </Box>

            {mode !== "direct" && (
              <Paper sx={{ p: 2, bgcolor: "background.default" }}>
                <Stack spacing={1.75}>
                  <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5}>
                    <TextField
                      select
                      label="出口类型"
                      value={kind}
                      onChange={(e) => {
                        setKind(e.target.value as "Node" | "Group");
                        markDirty();
                      }}
                      sx={{ flex: 1 }}
                    >
                      <MenuItem value="Node">固定单个节点</MenuItem>
                      <MenuItem value="Group">策略组（测速 / 容灾 / 手动）</MenuItem>
                    </TextField>
                    {kind === "Group" && (
                      <TextField
                        select
                        label="选路策略"
                        value={group.strategy}
                        onChange={(e) => {
                          setGroup({ ...group, strategy: e.target.value as GroupStrategy });
                          markDirty();
                        }}
                        sx={{ flex: 1 }}
                      >
                        {[
                          ["UrlTest", "自动测速"],
                          ["Fallback", "故障转移"],
                          ["LoadBalance", "负载均衡"],
                          ["Select", "手动选择"],
                        ].map(([v, t]) => (
                          <MenuItem key={v} value={v}>
                            {t}
                          </MenuItem>
                        ))}
                      </TextField>
                    )}
                  </Stack>

                  {kind === "Node" ? (
                    <NodePicker
                      value={node}
                      onChange={(v) => {
                        setNode(v);
                        markDirty();
                      }}
                    />
                  ) : (
                    <>
                      <MemberPicker
                        value={group.members}
                        onChange={(members) => {
                          setGroup({ ...group, members });
                          markDirty();
                        }}
                      />
                      {group.strategy === "Select" && (
                        <Button variant="outlined" fullWidth onClick={() => setChoosingNode(true)} sx={{ justifyContent: "space-between" }}>
                          <span>当前选中节点</span>
                          <strong>{group.selected && m ? nodeLabel(m, group.selected) : "点击选择节点"}</strong>
                        </Button>
                      )}
                    </>
                  )}
                </Stack>
              </Paper>
            )}

            {mode === "rules" && (
              <Paper sx={{ p: 2 }}>
                <Stack spacing={1.5}>
                  <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "center" }}>
                    <Typography variant="subtitle2">
                      分流规则（自上而下按顺序匹配）
                      <HelpTip label="分流规则说明">
                        越靠前的规则优先级越高。可使用右侧上下箭头调整匹配顺序；均未命中时按底部「未匹配去向」处理。
                      </HelpTip>
                    </Typography>
                    <Button
                      size="small"
                      startIcon={<AddOutlined />}
                      onClick={() => {
                        setRules([...rules, { matcher: "DomainSuffix", value: "", action: "Proxy" }]);
                        markDirty();
                      }}
                    >
                      添加规则
                    </Button>
                  </Stack>

                  {rules.length === 0 ? (
                    <Typography variant="caption" color="text.secondary" sx={{ py: 1.5, textAlign: "center" }}>
                      暂无自定义规则，所有流量将走下方「未匹配去向」。
                    </Typography>
                  ) : (
                    <Stack spacing={1}>
                      {rules.map((r, i) => (
                        <Stack
                          key={i}
                          direction="row"
                          spacing={1}
                          sx={{ alignItems: "center" }}
                        >
                          <TextField
                            select
                            aria-label="匹配类型"
                            value={r.matcher}
                            onChange={(e) => {
                              setRules(
                                rules.map((x, j) => (j === i ? { ...x, matcher: e.target.value as PortRule["matcher"] } : x)),
                              );
                              markDirty();
                            }}
                            sx={{ width: 124, flexShrink: 0 }}
                          >
                            {[
                              ["DomainSuffix", "域名后缀"],
                              ["Domain", "完整域名"],
                              ["Ipv4Cidr", "IPv4 网段"],
                            ].map(([v, t]) => (
                              <MenuItem key={v} value={v}>
                                {t}
                              </MenuItem>
                            ))}
                          </TextField>
                          <TextField
                            placeholder={
                              r.matcher === "Ipv4Cidr"
                                ? "192.168.0.0/16"
                                : r.matcher === "Domain"
                                  ? "api.openai.com"
                                  : "google.com"
                            }
                            value={r.value}
                            onChange={(e) => {
                              setRules(rules.map((x, j) => (j === i ? { ...x, value: e.target.value.trim() } : x)));
                              markDirty();
                            }}
                            sx={{ flex: 1, minWidth: 120 }}
                          />
                          <TextField
                            select
                            aria-label="处理动作"
                            value={r.action}
                            onChange={(e) => {
                              setRules(rules.map((x, j) => (j === i ? { ...x, action: e.target.value as RuleAction } : x)));
                              markDirty();
                            }}
                            sx={{ width: 92, flexShrink: 0 }}
                          >
                            {actions.map(([v, t]) => (
                              <MenuItem key={v} value={v}>
                                {t}
                              </MenuItem>
                            ))}
                          </TextField>
                          <Stack direction="row" spacing={0.25} sx={{ flexShrink: 0 }}>
                            <Tooltip title="上移优先级">
                              <span>
                                <IconButton size="small" disabled={i === 0} aria-label="上移规则" onClick={() => moveRule(i, i - 1)}>
                                  <ArrowUpward sx={{ fontSize: 16 }} />
                                </IconButton>
                              </span>
                            </Tooltip>
                            <Tooltip title="下移优先级">
                              <span>
                                <IconButton
                                  size="small"
                                  disabled={i === rules.length - 1}
                                  aria-label="下移规则"
                                  onClick={() => moveRule(i, i + 1)}
                                >
                                  <ArrowDownward sx={{ fontSize: 16 }} />
                                </IconButton>
                              </span>
                            </Tooltip>
                            <Tooltip title="移除此条">
                              <IconButton
                                size="small"
                                aria-label="移除规则"
                                onClick={() => {
                                  setRules(rules.filter((_, j) => j !== i));
                                  markDirty();
                                }}
                                sx={{ color: "text.secondary", "&:hover": { color: "error.main" } }}
                              >
                                <DeleteOutline sx={{ fontSize: 17 }} />
                              </IconButton>
                            </Tooltip>
                          </Stack>
                        </Stack>
                      ))}
                    </Stack>
                  )}

                  <TextField
                    select
                    label="未匹配流量去向"
                    value={unmatched}
                    onChange={(e) => {
                      setUnmatched(e.target.value as RuleAction);
                      markDirty();
                    }}
                  >
                    {actions.map(([v, t]) => (
                      <MenuItem key={v} value={v}>
                        {t}
                      </MenuItem>
                    ))}
                  </TextField>

                  <Box component="details">
                    <Box component="summary" sx={{ cursor: "pointer", fontSize: 12, color: "text.secondary" }}>
                      测试目标命中结果
                    </Box>
                    <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: "center" }}>
                      <TextField
                        placeholder="输入域名或 IPv4 回车测试，如 github.com"
                        value={probe}
                        onChange={(e) => setProbe(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            verify();
                          }
                        }}
                        sx={{ flex: 1 }}
                      />
                      <Button variant="outlined" onClick={verify} disabled={!probe.trim()}>
                        测试
                      </Button>
                    </Stack>
                    {probeResult && (
                      <Typography variant="caption" sx={{ display: "block", mt: 0.75, color: "primary.main", fontWeight: 500 }}>
                        {probeResult}
                      </Typography>
                    )}
                  </Box>
                </Stack>
              </Paper>
            )}

            <Box component="details">
              <Box component="summary" sx={{ cursor: "pointer", fontSize: 13, color: "text.secondary" }}>
                高级选项（局域网访问、绑定网卡、入站认证）
              </Box>
              <Stack spacing={2} sx={{ mt: 1.5 }}>
                <Stack direction="row" spacing={3} sx={{ flexWrap: "wrap" }}>
                  <FormControlLabel
                    label="启用代理"
                    control={
                      <Switch
                        checked={l.user_enabled}
                        onChange={(_, v) => {
                          setL({ ...l, user_enabled: v });
                          markDirty();
                        }}
                      />
                    }
                  />
                  <FormControlLabel
                    label="允许局域网设备连接"
                    control={
                      <Switch
                        checked={allowLan}
                        onChange={(_, v) => {
                          setL({
                            ...l,
                            listen: v ? (ipv6Listen ? "::" : "0.0.0.0") : ipv6Listen ? "::1" : "127.0.0.1",
                          });
                          markDirty();
                        }}
                      />
                    }
                  />
                  <FormControlLabel
                    label="入站账号认证"
                    control={
                      <Switch
                        checked={!!l.auth}
                        onChange={(_, v) => {
                          setL({ ...l, auth: v ? { username: "", password: "" } : null });
                          markDirty();
                        }}
                      />
                    }
                  />
                </Stack>
                <InterfacePicker
                  label="绑定出站网卡"
                  value={target.interface}
                  onChange={(value) => {
                    setTarget({ ...target, interface: value });
                    markDirty();
                  }}
                />
                {l.auth && (
                  <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5}>
                    <TextField
                      label="用户名"
                      value={l.auth.username}
                      onChange={(e) => {
                        setL({ ...l, auth: { ...l.auth!, username: e.target.value } });
                        markDirty();
                      }}
                      sx={{ flex: 1 }}
                    />
                    <TextField
                      label="密码"
                      type={showPw ? "text" : "password"}
                      slotProps={{
                        input: {
                          endAdornment: (
                            <Button size="small" onClick={() => setShowPw(!showPw)}>
                              {showPw ? "隐藏" : "显示"}
                            </Button>
                          ),
                        },
                      }}
                      value={l.auth.password}
                      onChange={(e) => {
                        setL({ ...l, auth: { ...l.auth!, password: e.target.value } });
                        markDirty();
                      }}
                      sx={{ flex: 1 }}
                    />
                  </Stack>
                )}
              </Stack>
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>取消</Button>
          <Button variant="contained" disabled={save.isPending} onClick={() => void submit()}>
            保存
          </Button>
        </DialogActions>
      </FormDialog>
      {choosingNode && (
        <ListenerNodeDialog
          exitId={target.id}
          listenerName={l.name || "新代理"}
          draft={{ members: group.members, selected: group.selected }}
          onSelect={(selected, members) => {
            setGroup({ ...group, members, selected });
            markDirty();
          }}
          onClose={() => setChoosingNode(false)}
        />
      )}
    </>
  );
}
