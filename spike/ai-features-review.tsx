// Design preview only: AI 应用预设 / 出口 IP 检测 / AI 服务连通性。
// Not imported by the product entry or build. All data is mocked.
// Open: pnpm dev → http://localhost:1420/spike/ai-features-review.html
import AppsOutlined from "@mui/icons-material/AppsOutlined";
import ChevronRightOutlined from "@mui/icons-material/ChevronRightOutlined";
import InsertDriveFileOutlined from "@mui/icons-material/InsertDriveFileOutlined";
import LanguageOutlined from "@mui/icons-material/LanguageOutlined";
import Refresh from "@mui/icons-material/Refresh";
import SmartToyOutlined from "@mui/icons-material/SmartToyOutlined";
import {
  Alert, Box, Button, Chip, CircularProgress, CssBaseline, Divider, FormControlLabel, FormHelperText, IconButton,
  MenuItem, Paper, Radio, RadioGroup, Select, Stack, Switch, Tab, Tabs, TextField, ThemeProvider, ToggleButton,
  ToggleButtonGroup, Tooltip, Typography,
} from "@mui/material";
import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { DelayResult } from "../src/bindings";
import { DelayText } from "../src/components/DelayText";
import { NodeCard } from "../src/components/NodeCard";
import { theme } from "../src/theme";

/* ───────────────────────── 通用：标号、对比框 ───────────────────────── */

function Mark({ n }: { n: number }) {
  return (
    <Box component="span" aria-label={`改动 ${n}`} sx={{
      display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
      width: 18, height: 18, borderRadius: "50%", bgcolor: "#d13438", color: "#fff",
      fontSize: 11, fontWeight: 700, lineHeight: 1, verticalAlign: "middle", mx: 0.5,
    }}>{n}</Box>
  );
}

function Frame({ title, tone, children, width }: { title: string; tone: "before" | "after"; children: ReactNode; width?: number }) {
  return (
    <Box sx={{ flex: 1, minWidth: 0, maxWidth: width }}>
      <Typography variant="caption" sx={{ fontWeight: 700, color: tone === "after" ? "primary.main" : "text.secondary", letterSpacing: 1 }}>
        {title}
      </Typography>
      <Box sx={{ mt: 0.5, p: 2, borderRadius: 2, bgcolor: "background.default", border: "1px dashed", borderColor: tone === "after" ? "primary.main" : "divider" }}>
        {children}
      </Box>
    </Box>
  );
}

function Compare({ before, after, notes, width }: { before?: ReactNode; after: ReactNode; notes: ReactNode[]; width?: number }) {
  return (
    <Stack spacing={2}>
      <Stack direction={{ xs: "column", lg: "row" }} spacing={3} sx={{ alignItems: "flex-start" }}>
        {before && <Frame title="改动前（现状）" tone="before" width={width}>{before}</Frame>}
        <Frame title="改动后" tone="after" width={width}>{after}</Frame>
      </Stack>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography variant="subtitle2" gutterBottom>改动说明</Typography>
        <Stack spacing={1}>
          {notes.map((n, i) => (
            <Stack key={i} direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
              <Mark n={i + 1} />
              <Typography variant="body2">{n}</Typography>
            </Stack>
          ))}
        </Stack>
      </Paper>
    </Stack>
  );
}

function StatePicker<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: "center", mb: 1.5, flexWrap: "wrap" }}>
      <Typography variant="caption" color="text.secondary">切换状态：</Typography>
      <ToggleButtonGroup size="small" exclusive value={value} onChange={(_, v) => v && onChange(v)}>
        {options.map(([v, label]) => <ToggleButton key={v} value={v} sx={{ py: 0.25, px: 1.25 }}>{label}</ToggleButton>)}
      </ToggleButtonGroup>
    </Stack>
  );
}

function Section({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <Box sx={{ mb: 6 }}>
      <Typography variant="h6" sx={{ fontWeight: 600 }}>{title}</Typography>
      {desc && <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{desc}</Typography>}
      {children}
    </Box>
  );
}

/** 模拟的对话框外壳（不是 modal，便于并排对比）。 */
function DialogShell({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <Paper elevation={8} sx={{ borderRadius: 2, overflow: "hidden" }}>
      <Typography sx={{ px: 3, pt: 2.5, pb: 1, fontSize: 20, fontWeight: 600 }}>{title}</Typography>
      <Box sx={{ px: 3, pb: 2 }}>{children}</Box>
      <Stack direction="row" spacing={1} sx={{ justifyContent: "flex-end", px: 3, py: 2, bgcolor: "action.hover" }}>
        {actions ?? <><Button>取消</Button><Button variant="contained">保存</Button></>}
      </Stack>
    </Paper>
  );
}

/* ───────────────────────── 1. AI 应用预设 ───────────────────────── */

type Preset = {
  id: string; label: string; processes: string[]; note?: string;
  /** 以 node.exe 运行，需要完整路径匹配 */
  node?: boolean;
  variants?: { id: string; label: string; processes: string[]; node?: boolean }[];
};

// 进程名依据：各工具 Windows 版安装后的可执行文件名。标 * 的需在实机上再核对一次（见 docs 待决定问题）。
const PRESETS: Preset[] = [
  { id: "codex", label: "Codex", processes: ["codex.exe"], note: "Codex CLI（npm 安装也是由 node 拉起原生 codex.exe 发请求）和 Codex 桌面版" },
  { id: "chatgpt", label: "ChatGPT 桌面版", processes: ["ChatGPT.exe"] },
  { id: "claude", label: "Claude 桌面版", processes: ["claude.exe"], note: "与 Claude Code 原生版同名 claude.exe，按进程名匹配时两者会一起命中" },
  {
    id: "claude-code", label: "Claude Code", processes: ["claude.exe"],
    variants: [
      { id: "native", label: "原生安装（推荐）", processes: ["claude.exe"] },
      { id: "npm", label: "npm 安装", processes: ["node.exe"], node: true },
    ],
  },
  { id: "cursor", label: "Cursor", processes: ["Cursor.exe"], note: "编辑器、AI 对话和扩展进程都是 Cursor.exe" },
  { id: "vscode", label: "VS Code（Copilot）", processes: ["Code.exe"] },
  { id: "windsurf", label: "Windsurf", processes: ["Windsurf.exe"] },
  { id: "gemini", label: "Gemini CLI", processes: ["node.exe"], node: true },
];

const NODE_PATH = "C:\\Users\\me\\AppData\\Local\\Routa\\ai-node\\node.exe";

function RuleDialogBefore() {
  return (
    <DialogShell title="新建分流规则">
      <Stack spacing={2} sx={{ mt: 1 }}>
        <TextField label="规则名称（可选）" size="small" placeholder="例如：AI 工具" helperText="不填时用第一个进程名代替" />
        <TextField label="进程" size="small" placeholder="如 ChatGPT.exe，回车添加" helperText="可添加多个，输入进程名后回车，也可以从正在运行的程序中选择。" />
        <Alert severity="info" variant="outlined" sx={{ py: 0 }}>按进程名匹配：同名程序装在哪里都会被分流；组件故障时只能直连。需要更严格时，在高级选项里打开「按完整路径匹配」。</Alert>
        <Select size="small" value="l1"><MenuItem value="l1">AI 专线（混合 :7881）</MenuItem></Select>
        <FormControlLabel control={<Switch defaultChecked />} label="启用" />
        <Typography variant="body2" color="text.secondary">▸ 高级选项</Typography>
      </Stack>
    </DialogShell>
  );
}

function RuleDialogAfter() {
  const [picked, setPicked] = useState<string[]>(["codex", "claude-code"]);
  const [ccVariant, setCcVariant] = useState("npm");
  const [fullPath, setFullPath] = useState(false);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const chosen = PRESETS.filter((p) => picked.includes(p.id)).map((p) => {
    const v = p.variants?.find((x) => x.id === ccVariant);
    return v ? { ...p, processes: v.processes, node: v.node } : p;
  });
  const procs = [...new Set(chosen.flatMap((p) => p.processes))];
  const nodeUsers = chosen.filter((p) => p.node);
  const shown = procs.map((p) => (p === "node.exe" && fullPath ? NODE_PATH : p));
  const claudeBoth = picked.includes("claude") && picked.includes("claude-code") && ccVariant === "native";
  return (
    <DialogShell title="新建分流规则">
      <Stack spacing={2} sx={{ mt: 1 }}>
        <Box>
          <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.75 }}>
            <Mark n={1} />从 AI 应用开始（可多选）
          </Typography>
          <Stack direction="row" sx={{ flexWrap: "wrap", gap: 0.75 }}>
            {PRESETS.map((p) => (
              <Chip key={p.id} label={p.label} size="small" clickable onClick={() => toggle(p.id)}
                color={picked.includes(p.id) ? "primary" : "default"} variant={picked.includes(p.id) ? "filled" : "outlined"}
                icon={p.id === "codex" || p.id === "cursor" ? <Box component="span" sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: "success.main", ml: "8px !important" }} /> : undefined} />
            ))}
          </Stack>
          <FormHelperText sx={{ mx: 0 }}>绿点表示正在运行。选中后自动填好名称和进程，仍可手动增删。</FormHelperText>
        </Box>
        {picked.includes("claude-code") && (
          <Box sx={{ pl: 1.5, borderLeft: 3, borderColor: "divider" }}>
            <Typography variant="caption" color="text.secondary"><Mark n={2} />Claude Code 的安装方式</Typography>
            <RadioGroup row value={ccVariant} onChange={(e) => setCcVariant(e.target.value)}>
              <FormControlLabel value="native" control={<Radio size="small" />} label={<Typography variant="body2">原生安装（claude.exe）</Typography>} />
              <FormControlLabel value="npm" control={<Radio size="small" />} label={<Typography variant="body2">npm 安装（node.exe）</Typography>} />
            </RadioGroup>
            <FormHelperText sx={{ mx: 0, mt: 0 }}>已自动识别：正在运行的 claude 来自 npm（%APPDATA%\npm）。</FormHelperText>
          </Box>
        )}
        <TextField label="规则名称（可选）" size="small" value={chosen.length ? "AI 工具" : ""} helperText={chosen.length ? `由模板生成：${chosen.map((c) => c.label).join("、")}` : "不填时用第一个进程名代替"} />
        <Box>
          <Typography variant="caption" color="text.secondary">进程</Typography>
          <Paper variant="outlined" sx={{ p: 1, display: "flex", flexWrap: "wrap", gap: 0.5, minHeight: 40 }}>
            {shown.map((p) => (
              <Chip key={p} size="small" label={p} title={p}
                color={p === "node.exe" ? "warning" : "default"} variant={p === "node.exe" ? "outlined" : "filled"} />
            ))}
          </Paper>
        </Box>
        {nodeUsers.length > 0 && (
          fullPath ? (
            <Alert severity="success" variant="outlined">
              <Mark n={3} />已按完整路径匹配 node.exe。Routa 为 {nodeUsers.map((n) => n.label).join("、")} 准备了一份独立的 node.exe，
              只有用它启动的 CLI 会走代理，其他 Node 程序不受影响。
              <Box sx={{ mt: 0.5, fontFamily: "monospace", fontSize: 12 }}>{NODE_PATH}</Box>
            </Alert>
          ) : (
            <Alert severity="warning" action={<Button color="inherit" size="small" onClick={() => setFullPath(true)}>改用完整路径</Button>}>
              <Mark n={3} />{nodeUsers.map((n) => n.label).join("、")} 以 node.exe 运行。按进程名匹配会把电脑上所有 Node 程序
              （前端开发服务器、构建工具等）一起分流。建议改用完整路径匹配一个专用的 node.exe。
            </Alert>
          )
        )}
        {claudeBoth && (
          <Alert severity="info" variant="outlined" sx={{ py: 0 }}>
            <Mark n={4} />Claude 桌面版和 Claude Code 都叫 claude.exe，按进程名匹配时会一起命中，已合并为一项。要分开走不同代理，请打开完整路径匹配。
          </Alert>
        )}
        <Select size="small" value="l1"><MenuItem value="l1">AI 专线（混合 :7881）</MenuItem></Select>
        <Box>
          <FormControlLabel control={<Switch checked={fullPath} onChange={(e) => setFullPath(e.target.checked)} />} label="按完整路径匹配" />
          <FormControlLabel control={<Switch defaultChecked />} label="组件故障时阻断（AI 模板默认）" />
          <FormHelperText sx={{ mx: 0, mt: 0 }}><Mark n={5} />AI 模板默认「断线即断网」：完整路径匹配时组件故障也阻断，不会悄悄直连。</FormHelperText>
        </Box>
      </Stack>
    </DialogShell>
  );
}

function SimpleBefore() {
  return (
    <Stack spacing={1.5}>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography variant="body2" color="text.secondary">当前代理</Typography>
        <Typography sx={{ fontWeight: 600 }}>美国 · 洛杉矶 01</Typography>
      </Paper>
      <Paper variant="outlined" sx={{ p: 1.5, display: "flex", alignItems: "center", gap: 1.5 }}>
        <AppsOutlined color="action" />
        <Box sx={{ flex: 1 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>指定应用</Typography>
          <Typography variant="caption" color="text.secondary">只让选中的应用走代理 · 未选择</Typography>
        </Box>
        <ChevronRightOutlined color="action" />
      </Paper>
    </Stack>
  );
}

function SimpleAfter() {
  const [sel, setSel] = useState<string[]>(["codex", "claude-code"]);
  const tiles = PRESETS.filter((p) => p.id !== "windsurf");
  const running = ["codex", "cursor", "claude-code"];
  return (
    <Stack spacing={1.5}>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography variant="body2" color="text.secondary">当前代理</Typography>
        <Typography sx={{ fontWeight: 600 }}>美国 · 洛杉矶 01</Typography>
      </Paper>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <SmartToyOutlined color="primary" />
          <Typography sx={{ fontWeight: 600, flex: 1 }}><Mark n={1} />你用哪些 AI 工具？</Typography>
          <Typography variant="caption" color="text.secondary">只有选中的走代理</Typography>
        </Stack>
        <Box sx={{ mt: 1.5, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: 1 }}>
          {tiles.map((p) => {
            const on = sel.includes(p.id);
            return (
              <Paper key={p.id} variant="outlined" onClick={() => setSel((s) => (on ? s.filter((x) => x !== p.id) : [...s, p.id]))}
                sx={{ p: 1, cursor: "pointer", borderColor: on ? "primary.main" : "divider", bgcolor: on ? "action.selected" : "background.paper" }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>{p.label}</Typography>
                <Typography variant="caption" color={running.includes(p.id) ? "success.main" : "text.secondary"}>
                  {running.includes(p.id) ? "● 正在运行" : "未运行"}
                </Typography>
              </Paper>
            );
          })}
        </Box>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", mt: 1.5 }}>
          <Button variant="contained" size="small" disabled={!sel.length}><Mark n={2} />只让这 {sel.length} 个走代理</Button>
          <Button size="small">其他应用…</Button>
          <Box sx={{ flex: 1 }} />
          {sel.includes("claude-code") && <Typography variant="caption" color="warning.main"><Mark n={3} />Claude Code 用 npm 安装，将使用专用 node.exe</Typography>}
        </Stack>
      </Paper>
    </Stack>
  );
}

function PresetTab() {
  return <>
    <Section title="1-A 完整版 · 进程分流 → 新建分流规则" desc="点模板芯片可多选、反选；切换 Claude Code 安装方式和「按完整路径匹配」可看到 node.exe 提示的两种状态。">
      <Compare width={560} before={<RuleDialogBefore />} after={<RuleDialogAfter />} notes={[
        "对话框顶部新增「从 AI 应用开始」模板芯片，可多选；正在运行的工具带绿点。选中后自动填名称和进程，下面的进程框仍可手动改。",
        "同一个工具有多种安装方式时（Claude Code 原生 / npm），在模板下展开二选一，并根据正在运行的进程路径自动预选。",
        "以 node.exe 运行的 CLI：芯片标黄并给出警告，一键「改用完整路径」；完整路径指向 Routa 准备的专用 node.exe（见待决定问题 Q1）。",
        "同名进程合并提示：Claude 桌面版和 Claude Code 原生版都叫 claude.exe。",
        "AI 模板默认「组件故障时阻断」，与「断线即断网」定位一致；按进程名匹配时底层只能直连，所以模板会尽量引导到完整路径。",
      ]} />
    </Section>
    <Section title="1-B 简洁版 · 首屏「你用哪些 AI 工具」" desc="替换原来的「指定应用」入口行；首次进入简洁版或尚未选择应用时显示为展开卡片，已选择后收起为一行摘要。">
      <Compare width={560} before={<SimpleBefore />} after={<SimpleAfter />} notes={[
        "首屏直接列出 AI 工具磁贴（显示是否正在运行），点选即可，不需要理解进程名。",
        "主按钮一步生成分流规则并切到「指定应用」模式；「其他应用…」仍进入原来的应用选择。",
        "需要专用 node.exe 的情况只用一行说明带过，细节放在完整版。",
      ]} />
    </Section>
  </>;
}

/* ───────────────────────── 2. 出口 IP 检测 ───────────────────────── */

type IpState = "idle" | "checking" | "ok" | "failed" | "mismatch";

function IpLine({ state, compact = false }: { state: IpState; compact?: boolean }) {
  const body: Record<IpState, ReactNode> = {
    idle: <Typography variant="body2" color="text.secondary">未检测</Typography>,
    checking: <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}><CircularProgress size={12} /><Typography variant="body2" color="text.secondary">检测中…（经 :7881 访问检测服务）</Typography></Stack>,
    ok: <Typography variant="body2"><b>203.0.113.27</b> · 🇺🇸 美国 加利福尼亚 · AS-EXAMPLE</Typography>,
    failed: <Typography variant="body2" color="error.main">检测失败：检测服务 8 秒未响应（代理不通或检测服务被拦截）</Typography>,
    mismatch: <Typography variant="body2" color="warning.main"><b>198.51.100.4</b> · 🇭🇰 中国香港 — 与预期「美国」不一致</Typography>,
  };
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: "center", minHeight: 28 }}>
      <LanguageOutlined fontSize="small" color={state === "mismatch" ? "warning" : state === "failed" ? "error" : "action"} />
      <Box sx={{ flex: 1, minWidth: 0 }}>{body[state]}</Box>
      {!compact && state !== "checking" && <Typography variant="caption" color="text.secondary">{state === "idle" ? "" : "2 分钟前"}</Typography>}
      <Tooltip title="重新检测出口 IP"><span><IconButton size="small" disabled={state === "checking"}><Refresh fontSize="small" /></IconButton></span></Tooltip>
    </Stack>
  );
}

function OverviewCardBefore() {
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Stack direction="row" sx={{ justifyContent: "space-between" }}><Typography sx={{ fontWeight: 600 }}>AI 专线</Typography><Chip size="small" color="success" label="运行中" /></Stack>
      <Typography variant="body2" color="text.secondary">混合 127.0.0.1:7881 → 美国 · 洛杉矶 01</Typography>
      <Stack direction="row" spacing={1} sx={{ mt: 1 }}><Typography variant="body2">延迟</Typography><DelayText result={{ ms: 182, tested_at: 1 }} /></Stack>
    </Paper>
  );
}

function OverviewCardAfter({ state }: { state: IpState }) {
  return (
    <Stack spacing={1.5}>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Stack direction="row" sx={{ justifyContent: "space-between" }}><Typography sx={{ fontWeight: 600 }}>AI 专线</Typography><Chip size="small" color="success" label="运行中" /></Stack>
        <Typography variant="body2" color="text.secondary">混合 127.0.0.1:7881 → 美国 · 洛杉矶 01 · 规则「AI 工具」</Typography>
        <Stack direction="row" spacing={1} sx={{ mt: 1 }}><Typography variant="body2">延迟</Typography><DelayText result={{ ms: 182, tested_at: 1 }} /></Stack>
        <Divider sx={{ my: 1 }} />
        <Typography variant="caption" color="text.secondary"><Mark n={1} />出口 IP</Typography>
        <IpLine state={state} />
        {state === "mismatch" && (
          <Alert severity="warning" sx={{ mt: 1 }} action={<Stack><Button color="inherit" size="small">换节点</Button><Button color="inherit" size="small">修改预期</Button></Stack>}>
            <Mark n={3} />AI 流量正从香港出口。部分 AI 服务不支持该地区，可能触发风控或拒绝访问。
          </Alert>
        )}
        {state === "failed" && (
          <Alert severity="error" variant="outlined" sx={{ mt: 1 }} action={<Button color="inherit" size="small">重试</Button>}>
            <Mark n={4} />拿不到出口 IP 不代表 AI 不可用：可先看下方「AI 服务连通性」。仍失败时检查节点或换检测服务。
          </Alert>
        )}
      </Paper>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, mb: 1 }}><Mark n={2} />按流量区分</Typography>
        <Stack divider={<Divider flexItem />} spacing={0.5}>
          {[
            ["规则「AI 工具」→ AI 专线 :7881", state],
            ["系统代理 → 默认监听器 :7890", "ok" as IpState],
            ["下载 :7882（SOCKS）", "idle" as IpState],
          ].map(([label, s]) => (
            <Box key={label}>
              <Typography variant="caption" color="text.secondary">{label}</Typography>
              <IpLine state={s as IpState} compact />
            </Box>
          ))}
        </Stack>
      </Paper>
    </Stack>
  );
}

function ExpectedRegion() {
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Typography sx={{ fontWeight: 600, mb: 1 }}>监听器「AI 专线」· 编辑</Typography>
      <Stack spacing={1.5}>
        <TextField size="small" label="名称" value="AI 专线" />
        <Box>
          <Typography variant="body2" sx={{ mb: 0.5 }}><Mark n={1} />预期出口地区</Typography>
          <Select size="small" value="US" fullWidth>
            <MenuItem value="">不限制</MenuItem><MenuItem value="US">美国</MenuItem><MenuItem value="JP">日本</MenuItem><MenuItem value="SG">新加坡</MenuItem>
          </Select>
          <FormHelperText sx={{ mx: 0 }}>出口不在这些地区时提醒你。可多选。</FormHelperText>
        </Box>
        <Box>
          <FormControlLabel control={<Switch />} label={<Typography variant="body2"><Mark n={2} />不一致时阻断这个监听器</Typography>} />
          <FormHelperText sx={{ mx: 0, mt: 0 }}>更严格的「出口固定」：地区不对就断网，等你换节点后再恢复。</FormHelperText>
        </Box>
        <Box>
          <Typography variant="body2" sx={{ mb: 0.5 }}><Mark n={3} />自动检测</Typography>
          <Select size="small" value="change" fullWidth>
            <MenuItem value="change">切换节点和启动时</MenuItem><MenuItem value="30">每 30 分钟</MenuItem><MenuItem value="manual">仅手动</MenuItem>
          </Select>
        </Box>
      </Stack>
    </Paper>
  );
}

function ExitIpTab() {
  const [state, setState] = useState<IpState>("ok");
  return <>
    <Section title="2-A 完整版概览 · 代理卡片上的出口 IP" desc="出口 IP 按「监听端口」检测：Routa 通过该端口访问检测服务，得到的就是走这个端口的 AI 流量的出口。分流规则显示它所指向的端口的结果。">
      <StatePicker value={state} onChange={setState} options={[["idle", "未检测"], ["checking", "检测中"], ["ok", "正常"], ["failed", "失败"], ["mismatch", "地区不一致"]]} />
      <Compare width={520} before={<OverviewCardBefore />} after={<OverviewCardAfter state={state} />} notes={[
        "代理卡片新增「出口 IP」一行：IP · 地区 · 运营商，右侧显示检测时间和刷新按钮；检测中按钮禁用并显示进度。",
        "「按流量区分」列表：每个分流规则和监听端口各一行，同一端口只测一次，规则复用结果。",
        "地区与预期不一致：黄色警告 + 「换节点 / 修改预期」两个动作。",
        "检测失败：区分于 AI 不可用，引导看连通性测试结果。",
      ]} />
    </Section>
    <Section title="2-B 监听器设置 · 预期出口地区">
      <Compare width={520} after={<ExpectedRegion />} notes={[
        "新字段「预期出口地区」，默认不限制；设置后才会出现「不一致」状态。",
        "可选的严格模式：不一致即阻断（是否要做见待决定问题 Q4）。",
        "自动检测时机：默认在切换节点和启动时检测，避免定时请求第三方服务。",
      ]} />
    </Section>
  </>;
}

/* ───────────────────────── 3. AI 服务连通性 ───────────────────────── */

type Svc = { id: string; label: string; host: string };
const SERVICES: Svc[] = [
  { id: "openai", label: "OpenAI API", host: "api.openai.com" },
  { id: "chatgpt", label: "ChatGPT", host: "chatgpt.com" },
  { id: "anthropic", label: "Anthropic API", host: "api.anthropic.com" },
  { id: "claude", label: "Claude", host: "claude.ai" },
  { id: "cursor", label: "Cursor", host: "api2.cursor.sh" },
  { id: "gemini", label: "Gemini API", host: "generativelanguage.googleapis.com" },
];
type SvcResult = { ms: number | null; kind: "ok" | "timeout" | "region" | "pending" };
type Scenario = "ok" | "partial" | "testing";
const RESULTS: Record<Scenario, Record<string, SvcResult>> = {
  ok: { openai: { ms: 210, kind: "ok" }, chatgpt: { ms: 236, kind: "ok" }, anthropic: { ms: 198, kind: "ok" }, claude: { ms: 241, kind: "ok" }, cursor: { ms: 305, kind: "ok" }, gemini: { ms: 188, kind: "ok" } },
  partial: { openai: { ms: 380, kind: "region" }, chatgpt: { ms: 402, kind: "region" }, anthropic: { ms: null, kind: "timeout" }, claude: { ms: 520, kind: "region" }, cursor: { ms: 610, kind: "ok" }, gemini: { ms: 290, kind: "ok" } },
  testing: Object.fromEntries(SERVICES.map((s) => [s.id, { ms: null, kind: "pending" }])),
};
const dr = (r: SvcResult): DelayResult | undefined =>
  r.kind === "pending" ? undefined : { ms: r.kind === "timeout" ? null : r.ms, tested_at: 1_762_300_000, error: r.kind === "timeout" ? "Timeout" : null };

function SvcStatus({ r }: { r: SvcResult }) {
  if (r.kind === "region") return <Chip size="small" color="warning" variant="outlined" label="地区不支持 403" />;
  if (r.kind === "timeout") return <Chip size="small" color="error" variant="outlined" label="不可达" />;
  if (r.kind === "pending") return <Chip size="small" variant="outlined" label="测量中" />;
  return <Chip size="small" color="success" variant="outlined" label="可用" />;
}

function ServicePanel({ sc }: { sc: Scenario }) {
  const res = RESULTS[sc];
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Stack direction="row" sx={{ alignItems: "center", mb: 1 }}>
        <Typography sx={{ fontWeight: 600, flex: 1 }}><Mark n={1} />AI 服务连通性 · AI 专线 :7881</Typography>
        <Button size="small" startIcon={<Refresh />} disabled={sc === "testing"}>全部重测</Button>
      </Stack>
      <Stack divider={<Divider flexItem />}>
        {SERVICES.map((s) => (
          <Stack key={s.id} direction="row" spacing={1} sx={{ alignItems: "center", py: 0.75 }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>{s.label}</Typography>
              <Typography variant="caption" color="text.secondary">{s.host}</Typography>
            </Box>
            <SvcStatus r={res[s.id]} />
            <Box sx={{ width: 72, textAlign: "right" }}><DelayText result={dr(res[s.id])} pending={res[s.id].kind === "pending"} target={s.host} /></Box>
          </Stack>
        ))}
      </Stack>
      {sc === "partial" && (
        <Alert severity="warning" sx={{ mt: 1 }}><Mark n={2} />OpenAI、ChatGPT、Claude 返回「地区不支持」：网络是通的，但出口地区被服务拒绝。请换到支持的地区节点。</Alert>
      )}
    </Paper>
  );
}

function aiSummary(sc: Scenario) {
  const r = Object.values(RESULTS[sc]);
  return { ok: r.filter((x) => x.kind === "ok").length, total: r.length };
}

function AiBadge({ sc }: { sc: Scenario }) {
  const { ok, total } = aiSummary(sc);
  if (sc === "testing") return <span>AI …</span>;
  return <Box component="span" sx={{ color: ok === total ? "success.main" : "warning.main", fontWeight: 600 }}>AI {ok}/{total}</Box>;
}

function NodesBefore() {
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 1 }}>
      <NodeCard name="美国 · 洛杉矶 01" source="订阅 · Example" protocol="vless" delay={{ ms: 168, tested_at: 1 }} actions={[]} current />
      <NodeCard name="香港 · 02" source="订阅 · Example" protocol="trojan" delay={{ ms: 42, tested_at: 1 }} actions={[]} />
      <NodeCard name="日本 · 东京 03" source="订阅 · Example" protocol="ss" delay={{ ms: 96, tested_at: 1 }} actions={[]} />
      <NodeCard name="新加坡 · 01" source="订阅 · Example" protocol="vmess" delay={{ ms: null, tested_at: 1, error: "Timeout" }} actions={[]} />
    </Box>
  );
}

function NodesAfter({ sc }: { sc: Scenario }) {
  const [mode, setMode] = useState("ai");
  return (
    <Stack spacing={1}>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
        <Typography variant="caption" color="text.secondary"><Mark n={1} />测速目标</Typography>
        <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_, v) => v && setMode(v)}>
          <ToggleButton value="general" sx={{ py: 0 }}>通用</ToggleButton>
          <ToggleButton value="ai" sx={{ py: 0 }}>AI 服务</ToggleButton>
        </ToggleButtonGroup>
      </Stack>
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 1 }}>
        <NodeCard name="美国 · 洛杉矶 01" source="订阅 · Example" protocol="vless" delay={{ ms: mode === "ai" ? 210 : 168, tested_at: 1 }} actions={[]} status={<AiBadge sc="ok" />} pending={sc === "testing"} />
        <NodeCard name="香港 · 02" source="订阅 · Example" protocol="trojan" delay={{ ms: mode === "ai" ? 380 : 42, tested_at: 1 }} actions={[]} status={<AiBadge sc="partial" />} pending={sc === "testing"} />
        <NodeCard name="日本 · 东京 03" source="订阅 · Example" protocol="ss" delay={{ ms: mode === "ai" ? 260 : 96, tested_at: 1 }} actions={[]} status={<AiBadge sc="ok" />} pending={sc === "testing"} />
        <NodeCard name="新加坡 · 01" source="订阅 · Example" protocol="vmess" delay={{ ms: null, tested_at: 1, error: "Timeout" }} actions={[]} status={<Box component="span" sx={{ color: "error.main", fontWeight: 600 }}>AI 0/6</Box>} />
      </Box>
      <FormHelperText><Mark n={2} />卡片右下角「AI 4/6」= 6 个 AI 服务中可用的个数；悬停显示每个服务的结果。「AI 服务」模式下卡片上的延迟是到 api.openai.com 等的平均延迟。</FormHelperText>
    </Stack>
  );
}

function TrayPreview({ sc }: { sc: Scenario }) {
  const { ok, total } = aiSummary(sc);
  const bad = sc === "partial";
  return (
    <Stack spacing={1.5}>
      <Paper sx={{ p: 1, px: 1.5, bgcolor: "#1f1f1f", color: "#fff", display: "inline-flex", alignItems: "center", gap: 1, alignSelf: "flex-start", borderRadius: 1 }}>
        <Box sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: bad ? "#fce100" : "#6ccb5f" }} />
        <Typography sx={{ fontSize: 12 }}><Mark n={1} />Routa · 美国 · AI {sc === "testing" ? "…" : `${ok}/${total}`}</Typography>
      </Paper>
      <Paper variant="outlined" sx={{ p: 1.5, fontSize: 12, whiteSpace: "pre-line", fontFamily: "Segoe UI", alignSelf: "flex-start" }}>
        {`托盘悬停提示：\nRouta · 已连接 · AI 专线\n出口 203.0.113.27 · 美国\nAI 服务 ${ok}/${total} 可用${bad ? "（OpenAI、Claude 地区不支持）" : ""}`}
      </Paper>
    </Stack>
  );
}

function SettingsUrl() {
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Typography sx={{ fontWeight: 600, mb: 1 }}>设置 → 测速</Typography>
      <Stack spacing={1.5}>
        <TextField size="small" label="通用测速地址" value="https://www.gstatic.com/generate_204" />
        <Box>
          <Typography variant="body2"><Mark n={2} />AI 服务检测</Typography>
          <Stack direction="row" sx={{ flexWrap: "wrap", gap: 0.5, mt: 0.5 }}>
            {SERVICES.map((s) => <Chip key={s.id} size="small" label={s.host} onDelete={() => {}} />)}
            <Chip size="small" variant="outlined" label="＋ 自定义" />
          </Stack>
          <FormHelperText sx={{ mx: 0 }}>默认跟随你在分流规则里选的 AI 应用（选了 Codex 就测 OpenAI）。返回 401/404 也算「可达」，返回地区限制则标为「地区不支持」。</FormHelperText>
        </Box>
        <FormControlLabel control={<Switch defaultChecked />} label={<Typography variant="body2">节点列表默认按 AI 服务测速</Typography>} />
      </Stack>
    </Paper>
  );
}

function ConnectivityTab() {
  const [sc, setSc] = useState<Scenario>("partial");
  return <>
    <StatePicker value={sc} onChange={setSc} options={[["ok", "全部可用"], ["partial", "部分地区不支持 / 不可达"], ["testing", "测量中"]]} />
    <Section title="3-A 代理卡片 / 详情 · AI 服务连通性面板">
      <Compare width={560} after={<ServicePanel sc={sc} />} notes={[
        "每个 AI 服务一行：服务名 + 域名、状态（可用 / 地区不支持 / 不可达 / 测量中）、延迟（复用 DelayText，悬停看详情）。",
        "「地区不支持」与「不可达」分开：前者网络通但被拒，提示换地区节点；与出口 IP 检测的「地区不一致」相互印证。",
      ]} />
    </Section>
    <Section title="3-B 节点列表 · 测速目标与 AI 可用数">
      <Compare width={560} before={<NodesBefore />} after={<NodesAfter sc={sc} />} notes={[
        "节点列表顶部新增「测速目标：通用 / AI 服务」切换。",
        "节点卡片（真实 NodeCard 组件）的状态位显示「AI 可用数/总数」，颜色表示全部可用、部分可用或全部不可用。",
      ]} />
    </Section>
    <Section title="3-C 任务栏状态栏 / 托盘 / 设置">
      <Compare width={560} after={<Stack spacing={2}><TrayPreview sc={sc} /><SettingsUrl /></Stack>} notes={[
        "任务栏状态栏追加「AI 4/6」，有服务不可用时圆点变黄；悬停提示列出出口和不可用的服务。",
        "设置里的测速地址拆成「通用」和「AI 服务」两组；AI 服务列表默认跟随已选的 AI 应用。",
      ]} />
    </Section>
  </>;
}

/* ───────────────────────── 待决定问题 ───────────────────────── */

const QUESTIONS: [string, string][] = [
  ["Q1 node.exe 怎么处理", "A. Routa 复制一份专用 node.exe 并改写 CLI 的启动脚本（体验好，但会动用户的 npm 环境）；B. 只提示用户改用原生安装 / 手动指定 node 路径（不动环境）；C. 按命令行参数匹配（需要 WinDivert 服务支持读取命令行，工作量最大）。预览按 A 画的。"],
  ["Q2 预设清单与维护", "首批收哪些工具（预览里 8 个）？进程名写死在前端，还是放到可在线更新的清单里？ChatGPT/Claude 桌面版是 MSIX/Squirrel 安装，路径带版本号，完整路径匹配需要随更新重新识别。"],
  ["Q3 出口 IP 检测服务", "用哪个服务（ipinfo.io / ip.sb / Cloudflare cdn-cgi/trace）？第三方服务会看到用户出口 IP，是否允许用户自定义或关闭？Cloudflare trace 能直接给出 Cloudflare 视角的地区，接近 AI 服务实际看到的地区。"],
  ["Q4 地区不一致时", "只提醒，还是提供「不一致即阻断」的严格模式？严格模式最贴合「出口固定」定位，但误判（IP 库不准）会让用户断网。"],
  ["Q5 AI 连通性的实现", "mihomo 的 delay 接口只看延迟和状态码，分不出「地区不支持 403」。要识别地区限制需要 Routa 后端经监听端口自己发请求并读响应体。是否接受这部分后端工作？还是第一版只做延迟 + 可达？"],
  ["Q6 节点列表默认测速目标", "默认继续用通用地址，还是在选了 AI 应用后默认切到 AI 服务？AI 服务测速对每个节点会发 N 个请求，订阅节点多时较慢，可能需要只测当前节点或限制并发。"],
  ["Q7 简洁版入口位置", "「你用哪些 AI 工具」放在简洁版首屏常驻卡片，还是只放在首次引导（Welcome）里、之后收进「指定应用」？"],
];

function QuestionsTab() {
  return (
    <Stack spacing={1.5} sx={{ maxWidth: 900 }}>
      {QUESTIONS.map(([q, a]) => (
        <Paper key={q} variant="outlined" sx={{ p: 2 }}>
          <Typography sx={{ fontWeight: 600 }}>{q}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{a}</Typography>
        </Paper>
      ))}
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography sx={{ fontWeight: 600 }}>进程名依据（需实机核对）</Typography>
        <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
          {PRESETS.map((p) => (
            <Typography component="li" variant="body2" key={p.id}>
              {p.label}：{(p.variants ? p.variants.map((v) => `${v.label} ${v.processes.join("/")}`) : p.processes).join("；")}{p.note ? ` — ${p.note}` : ""}
            </Typography>
          ))}
        </Box>
      </Paper>
    </Stack>
  );
}

/* ───────────────────────── 页面 ───────────────────────── */

const TABS = [
  { id: "preset", label: "1 · AI 应用预设", el: <PresetTab /> },
  { id: "ip", label: "2 · 出口 IP 检测", el: <ExitIpTab /> },
  { id: "svc", label: "3 · AI 服务连通性", el: <ConnectivityTab /> },
  { id: "q", label: "待决定问题", el: <QuestionsTab /> },
];

function Review() {
  const initial = Math.max(0, TABS.findIndex((t) => t.id === new URLSearchParams(location.search).get("tab")));
  const [tab, setTab] = useState(initial);
  return (
    <Box sx={{ minHeight: "100vh", bgcolor: "background.paper" }}>
      <Box sx={{ px: 4, pt: 3, borderBottom: 1, borderColor: "divider", position: "sticky", top: 0, bgcolor: "background.paper", zIndex: 10 }}>
        <Typography variant="h5">Routa · AI 功能交互预览</Typography>
        <Typography variant="body2" color="text.secondary">仅设计预览，数据为模拟。红色数字标号对应下方「改动说明」。</Typography>
        <Tabs value={tab} onChange={(_, v) => { setTab(v); history.replaceState(null, "", `?tab=${TABS[v].id}`); }} sx={{ mt: 1 }}>
          {TABS.map((t) => <Tab key={t.id} label={t.label} />)}
        </Tabs>
      </Box>
      <Box sx={{ p: 4 }}>{TABS[tab].el}</Box>
    </Box>
  );
}

createRoot(document.getElementById("root")!).render(
  <ThemeProvider theme={theme} defaultMode="light">
    <CssBaseline enableColorScheme />
    <Review />
  </ThemeProvider>,
);
