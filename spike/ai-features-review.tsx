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
  Alert, Box, Button, ButtonBase,Chip, CircularProgress, CssBaseline, Divider, FormControlLabel, FormHelperText, IconButton,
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
    <DialogShell title="AI 应用设置">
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

const NAV = ["概览", "代理", "进程分流", "订阅", "节点", "设置"];
const NAV_AI = ["概览", "AI 应用", "代理", "进程分流", "订阅", "节点", "设置"];

/** 完整版外壳：左侧导航沿用 Layout.tsx 的页面顺序。 */
function FullShell({ active, children, nav = NAV }: { active: string; children: ReactNode; nav?: string[] }) {
  return (
    <Paper variant="outlined" sx={{ display: "flex", overflow: "hidden", minHeight: 520 }}>
      <Box sx={{ width: 132, flexShrink: 0, bgcolor: "action.hover", py: 1.5 }}>
        {nav.map((n) => (
          <Box key={n} sx={{ px: 2, py: 0.9, fontSize: 14, position: "relative", fontWeight: n === active ? 600 : 400,
            bgcolor: n === active ? "action.selected" : "transparent", mx: 0.75, borderRadius: 1,
            "&::before": n === active ? { content: '""', position: "absolute", left: 0, top: 8, bottom: 8, width: 3, bgcolor: "primary.main", borderRadius: 2 } : {} }}>
            {n === "AI 应用" ? <><Mark n={7} />{n}</> : n}
          </Box>
        ))}
      </Box>
      <Box sx={{ flex: 1, minWidth: 0, p: 2.5 }}>{children}</Box>
    </Paper>
  );
}

function RuleList() {
  return (
    <Paper variant="outlined">
      {[["Chrome", "chrome.exe", "默认监听器 :7890"], ["Telegram", "Telegram.exe", "默认监听器 :7890"]].map(([n, p, l]) => (
        <Stack key={n} direction="row" spacing={1.5} sx={{ alignItems: "center", px: 2, py: 1.25, borderBottom: 1, borderColor: "divider" }}>
          <AppsOutlined fontSize="small" color="action" />
          <Box sx={{ flex: 1 }}><Typography variant="body2" sx={{ fontWeight: 600 }}>{n}</Typography><Typography variant="caption" color="text.secondary">{p}</Typography></Box>
          <Typography variant="caption" color="text.secondary">{l}</Typography>
          <Switch size="small" defaultChecked />
          <ChevronRightOutlined fontSize="small" color="action" />
        </Stack>
      ))}
    </Paper>
  );
}

function RoutingWithAi() {
  const [show, setShow] = useState(false);
  return (
    <FullShell active="进程分流" nav={NAV_AI}>
      <Stack direction="row" sx={{ alignItems: "center", mb: 2 }}>
        <Typography variant="h5" sx={{ flex: 1 }}>进程分流</Typography>
        <FormControlLabel control={<Switch size="small" checked={show} onChange={(e) => setShow(e.target.checked)} />}
          label={<Typography variant="body2"><Mark n={1} />显示 AI 应用的规则</Typography>} />
        <Button variant="contained" size="small">新建规则</Button>
      </Stack>
      {show ? (
        <Paper variant="outlined" sx={{ mb: 1.5, bgcolor: "action.hover" }}>
          <Stack direction="row" spacing={1.5} sx={{ alignItems: "center", px: 2, py: 1.25 }}>
            <AppIcon id="codex" size={24} />
            <Box sx={{ flex: 1 }}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>AI 应用 <Chip size="small" label="由 AI 应用管理" sx={{ height: 18, fontSize: 11, ml: 0.5 }} /></Typography>
              <Typography variant="caption" color="text.secondary">codex.exe、node.exe、ChatGPT.exe · AI 专线 :7881</Typography>
            </Box>
            <Button size="small"><Mark n={2} />在 AI 应用中编辑</Button>
          </Stack>
        </Paper>
      ) : (
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1 }}>
          <Mark n={3} />另有 1 条规则由「AI 应用」管理，已隐藏
        </Typography>
      )}
      <RuleList />
    </FullShell>
  );
}

function SimpleBefore() {
  return (
    <FullShell active="进程分流">
      <Stack direction="row" sx={{ alignItems: "center", mb: 2 }}>
        <Typography variant="h5" sx={{ flex: 1 }}>进程分流</Typography>
        <Button variant="contained" size="small">新建规则</Button>
      </Stack>
      <RuleList />
    </FullShell>
  );
}

type HomeState = "first" | "idle" | "on" | "blocked";

const APP_COLORS: Record<string, string> = {
  codex: "#10a37f", chatgpt: "#0d0d0d", claude: "#d97757", "claude-code": "#c15f3c", cursor: "#2b2b2b",
  vscode: "#007acc", windsurf: "#0b8a7a", gemini: "#4285f4",
};
const RUNNING = ["codex", "cursor", "claude-code"];
const presetOf = (id: string) => PRESETS.find((x) => x.id === id)!;

/** 字母图标占位：实际产品用内置的应用图标。 */
function AppIcon({ id, size = 44 }: { id: string; size?: number }) {
  return (
    <Box sx={{ width: size, height: size, borderRadius: size > 50 ? 3 : 2, bgcolor: APP_COLORS[id], color: "#fff", flexShrink: 0,
      display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: size * 0.42 }}>
      {presetOf(id).label.replace(/[^A-Za-z]/g, "").slice(0, 1)}
    </Box>
  );
}

function BigButton({ state, onClick }: { state: HomeState; onClick: () => void }) {
  const on = state === "on";
  const blocked = state === "blocked";
  const ring = on ? "rgba(15,123,15,.15)" : blocked ? "rgba(196,43,28,.15)" : "rgba(0,103,192,.15)";
  return (
    <ButtonBase onClick={onClick} sx={{
      width: 124, height: 124, borderRadius: "50%", flexShrink: 0, flexDirection: "column", color: "#fff",
      fontSize: 22, fontWeight: 700, bgcolor: blocked ? "error.main" : on ? "success.main" : "primary.main",
      boxShadow: `0 0 0 10px ${ring}`,
    }}>
      {blocked ? "已断网" : on ? "加速中" : "加速"}
      <Typography sx={{ fontSize: 12, opacity: 0.85 }}>{blocked ? "点击重连" : on ? "00:42:18 · 点击停止" : "AI 专属通道"}</Typography>
    </ButtonBase>
  );
}

function AddAppDialog({ mine, onAdd }: { mine: string[]; onAdd: (id: string) => void }) {
  return (
    <DialogShell title="添加 AI 应用" actions={<Button variant="contained">完成</Button>}>
      <TextField size="small" fullWidth placeholder="搜索应用，或把 .exe 拖到这里" sx={{ mb: 1.5 }} />
      <Stack direction="row" spacing={1} sx={{ mb: 1 }}>
        {["全部", "聊天", "编程", "命令行"].map((c, i) => <Chip key={c} size="small" label={c} color={i === 0 ? "primary" : "default"} />)}
      </Stack>
      <Stack divider={<Divider flexItem />}>
        {PRESETS.map((p) => {
          const added = mine.includes(p.id);
          return (
            <Stack key={p.id} direction="row" spacing={1.5} sx={{ alignItems: "center", py: 1 }}>
              <AppIcon id={p.id} size={32} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>{p.label}</Typography>
                <Typography variant="caption" color={RUNNING.includes(p.id) ? "success.main" : "text.secondary"}>
                  {RUNNING.includes(p.id) ? "● 已安装 · 正在运行" : p.id === "windsurf" ? "未检测到" : "已安装"}
                </Typography>
              </Box>
              <Button size="small" variant={added ? "text" : "outlined"} disabled={added} onClick={() => onAdd(p.id)}>{added ? "已添加" : "添加"}</Button>
            </Stack>
          );
        })}
      </Stack>
      <Button size="small" startIcon={<InsertDriveFileOutlined />} sx={{ mt: 1 }}>手动选择程序…</Button>
    </DialogShell>
  );
}

function SimpleAfter() {
  const [state, setState] = useState<HomeState>("idle");
  const [mine, setMine] = useState<string[]>(["codex", "claude-code", "chatgpt"]);
  const [cur, setCur] = useState("codex");
  const [adding, setAdding] = useState(false);
  const first = state === "first";
  const on = state === "on";
  const blocked = state === "blocked";
  const tint = on ? "rgba(15,123,15,.08)" : blocked ? "rgba(196,43,28,.08)" : "rgba(0,103,192,.08)";
  return (
    <Box>
      <StatePicker value={state} onChange={setState} options={[["first", "首次打开"], ["idle", "未加速"], ["on", "加速中"], ["blocked", "节点断线"]]} />
      <FullShell active="AI 应用" nav={NAV_AI}>
      <Stack direction="row" sx={{ alignItems: "center", mb: 2 }}>
        <Typography variant="h5" sx={{ flex: 1 }}>AI 应用</Typography>
      </Stack>
      <Stack spacing={2}>
        {first ? (
          <Paper variant="outlined" sx={{ p: 3, textAlign: "center" }}>
            <SmartToyOutlined color="primary" sx={{ fontSize: 40 }} />
            <Typography sx={{ fontWeight: 600, fontSize: 18 }}><Mark n={1} />在本机找到 3 个 AI 应用</Typography>
            <Typography variant="body2" color="text.secondary">选好要加速的应用：只有它们走代理，其他软件照常直连。</Typography>
            <Stack direction="row" spacing={2} sx={{ justifyContent: "center", my: 2 }}>
              {RUNNING.map((id) => (
                <Stack key={id} spacing={0.5} sx={{ alignItems: "center", width: 96 }}>
                  <AppIcon id={id} size={56} />
                  <Typography variant="body2">{presetOf(id).label}</Typography>
                  <Switch size="small" defaultChecked />
                </Stack>
              ))}
            </Stack>
            <Button variant="contained" onClick={() => setState("idle")}>添加到我的 AI 应用</Button>
            <Box><Button size="small" sx={{ mt: 1 }} onClick={() => setAdding(true)}>没找到？从应用库添加</Button></Box>
          </Paper>
        ) : (
          <Paper variant="outlined" sx={{ p: 3, display: "flex", gap: 3, alignItems: "center", background: `linear-gradient(135deg, ${tint}, transparent 70%)` }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
                <AppIcon id={cur} size={56} />
                <Box>
                  <Typography sx={{ fontWeight: 700, fontSize: 20 }}><Mark n={2} />{presetOf(cur).label}</Typography>
                  <Typography variant="body2" color={blocked ? "error.main" : on ? "success.main" : "text.secondary"}>
                    {blocked ? "节点断线：已阻断 AI 流量，不会改走直连" : on ? `正在加速 ${mine.length} 个 AI 应用` : "未加速 · 当前直连"}
                  </Typography>
                </Box>
              </Stack>
              <Stack direction="row" spacing={1} sx={{ alignItems: "center", mt: 2 }}>
                <Typography variant="body2" color="text.secondary"><Mark n={3} />线路</Typography>
                <Select size="small" value="us" sx={{ minWidth: 220 }}>
                  <MenuItem value="us">美国 · 洛杉矶 01（推荐）</MenuItem>
                  <MenuItem value="jp">日本 · 东京 03</MenuItem>
                </Select>
              </Stack>
              <Stack direction="row" spacing={3} sx={{ mt: 2 }}>
                {([
                  ["延迟", on ? <DelayText result={{ ms: 210, tested_at: 1 }} tooltip={false} /> : "—"],
                  ["出口", on ? "🇺🇸 美国" : "—"],
                  ["AI 服务", on ? <Box component="span" sx={{ color: "success.main" }}>6/6 可用</Box> : blocked ? <Box component="span" sx={{ color: "error.main" }}>不可达</Box> : "—"],
                ] as [string, ReactNode][]).map(([k, v]) => (
                  <Box key={k}><Typography variant="caption" color="text.secondary">{k}</Typography><Box sx={{ fontWeight: 600 }}>{v}</Box></Box>
                ))}
              </Stack>
              <Typography variant="caption" color="text.secondary"><Mark n={4} />出口来自功能 2，AI 服务来自功能 3</Typography>
            </Box>
            <BigButton state={state} onClick={() => setState(on ? "idle" : "on")} />
          </Paper>
        )}
        <Box>
          <Stack direction="row" sx={{ alignItems: "center", mb: 1 }}>
            <Typography sx={{ fontWeight: 600, flex: 1 }}><Mark n={5} />我的 AI 应用</Typography>
            <Typography variant="caption" color="text.secondary">一键加速对列表里所有应用生效</Typography>
          </Stack>
          <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))", gap: 1.5 }}>
            {(first ? [] : mine).map((id) => {
              const sel = id === cur;
              return (
                <Paper key={id} variant="outlined" onClick={() => setCur(id)} sx={{ p: 1.5, cursor: "pointer", textAlign: "center", position: "relative",
                  borderColor: sel ? "primary.main" : "divider", outline: sel ? "1px solid" : "none", outlineColor: "primary.main" }}>
                  {(on || blocked) && <Box sx={{ position: "absolute", top: 6, right: 6, width: 8, height: 8, borderRadius: "50%", bgcolor: on ? "success.main" : "error.main" }} />}
                  <Box sx={{ display: "flex", justifyContent: "center" }}><AppIcon id={id} /></Box>
                  <Typography variant="body2" noWrap sx={{ fontWeight: 600, mt: 0.75 }}>{presetOf(id).label}</Typography>
                  <Typography variant="caption" color={blocked ? "error.main" : on || RUNNING.includes(id) ? "success.main" : "text.secondary"}>
                    {blocked ? "已阻断" : on ? "加速中" : RUNNING.includes(id) ? "正在运行" : "未运行"}
                  </Typography>
                  {id === "claude-code" && <Typography variant="caption" color="warning.main" sx={{ display: "block" }}>npm 版</Typography>}
                </Paper>
              );
            })}
            <Paper variant="outlined" onClick={() => setAdding(true)} sx={{ p: 1.5, cursor: "pointer", borderStyle: "dashed", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", color: "text.secondary", minHeight: 110 }}>
              <Typography sx={{ fontSize: 28, lineHeight: 1 }}>＋</Typography>
              <Typography variant="body2"><Mark n={6} />添加应用</Typography>
            </Paper>
          </Box>
        </Box>
        {adding && (
          <Box>
            <Stack direction="row" sx={{ alignItems: "center" }}>
              <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>点「添加应用」后弹出：</Typography>
              <Button size="small" onClick={() => setAdding(false)}>收起</Button>
            </Stack>
            <AddAppDialog mine={mine} onAdd={(id) => setMine((m) => [...m, id])} />
          </Box>
        )}
      </Stack>
      </FullShell>
    </Box>
  );
}

function PresetTab() {
  return <>
    <Section title="1-A 完整版 · 新增「AI 应用」菜单（参考 UU 加速器「我的游戏 + 一键加速」）" desc="左侧导航在「概览」下新增「AI 应用」页，进程分流页保持不变。AI 应用页由加速区和「我的 AI 应用」磁贴库组成，应用库和图标内置在 Routa 里。可切换四种状态。">
      <Compare width={760} before={<SimpleBefore />} after={<SimpleAfter />} notes={[
        "首次打开：对照内置应用库扫描本机已安装或正在运行的 AI 应用，默认全选，一步加入「我的 AI 应用」。",
        "加速区展示选中的应用和整体状态：未加速（直连）、加速中、节点断线已阻断（体现「断线即断网」）。进程分流总开关关闭时，点「加速」会自动打开它。",
        "线路：选择 AI 应用走的监听器 / 出口，按 AI 服务可用性推荐，对应 UU 的「区服 / 节点」。",
        "加速后显示延迟、出口地区、AI 服务可用数，把功能 2、3 的结果收拢到这里。",
        "「我的 AI 应用」磁贴：内置图标、名称、状态，加速中亮绿点；npm 安装的 CLI 标「npm 版」，点开进入 1-C 的应用设置。",
        "「添加应用」打开内置应用库：搜索、分类（聊天 / 编程 / 命令行）、已安装检测；库里没有的应用仍可手动选 exe。",
        "新菜单「AI 应用」放在「概览」之后，作为产品定位的主入口；「进程分流」菜单和页面不改动。",
      ]} />
    </Section>
    <Section title="1-B 进程分流页 · AI 应用规则默认隐藏" desc="AI 应用页生成的分流规则默认不在进程分流页显示，用户可以打开开关显示。点开关切换两种状态。">
      <Compare width={760} after={<RoutingWithAi />} notes={[
        "页头新增「显示 AI 应用的规则」开关，默认关闭；状态会被记住。",
        "显示时 AI 规则排在最前，带「由 AI 应用管理」标签，在这里只读，编辑跳转到 AI 应用页，避免两处改同一条规则。",
        "隐藏时留一行提示，说明有几条规则被隐藏，避免用户以为规则丢了。",
      ]} />
    </Section>
    <Section title="1-C 「AI 应用」页 → 点磁贴打开的应用设置" desc="在 AI 应用页点某个应用磁贴的「设置」时打开，不是进程分流页的对话框（进程分流保持不变）。可点芯片多选、反选；切换 Claude Code 安装方式和「按完整路径匹配」可看到 node.exe 提示的两种状态。">
      <Compare width={560} after={<RuleDialogAfter />} notes={[
        "顶部是内置应用芯片，可多选；正在运行的应用带绿点。选中后自动填好名称和进程，下面的进程框仍可手动改。",
        "同一个工具有多种安装方式时（Claude Code 原生 / npm），在模板下展开二选一，并根据正在运行的进程路径自动预选。",
        "以 node.exe 运行的 CLI：芯片标黄并给出警告，一键「改用完整路径」；完整路径指向 Routa 准备的专用 node.exe（见待决定问题 Q1）。",
        "同名进程合并提示：Claude 桌面版和 Claude Code 原生版都叫 claude.exe。",
        "AI 模板默认「组件故障时阻断」，与「断线即断网」定位一致；按进程名匹配时底层只能直连，所以模板会尽量引导到完整路径。",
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
  ["Q2 预设清单（已定：应用库和图标内置）", "首批收哪些工具（预览里 8 个）？内置清单随 Routa 版本更新。ChatGPT/Claude 桌面版路径带版本号，完整路径匹配需要随应用更新重新识别。"],
  ["Q3 出口 IP 检测服务", "用哪个服务（ipinfo.io / ip.sb / Cloudflare cdn-cgi/trace）？第三方服务会看到用户出口 IP，是否允许用户自定义或关闭？Cloudflare trace 能直接给出 Cloudflare 视角的地区，接近 AI 服务实际看到的地区。"],
  ["Q4 地区不一致时", "只提醒，还是提供「不一致即阻断」的严格模式？严格模式最贴合「出口固定」定位，但误判（IP 库不准）会让用户断网。"],
  ["Q5 AI 连通性的实现", "mihomo 的 delay 接口只看延迟和状态码，分不出「地区不支持 403」。要识别地区限制需要 Routa 后端经监听端口自己发请求并读响应体。是否接受这部分后端工作？还是第一版只做延迟 + 可达？"],
  ["Q6 节点列表默认测速目标", "默认继续用通用地址，还是在选了 AI 应用后默认切到 AI 服务？AI 服务测速对每个节点会发 N 个请求，订阅节点多时较慢，可能需要只测当前节点或限制并发。"],
  ["Q8 AI 应用与进程分流的关系（已定）", "AI 规则在进程分流页默认隐藏，可选显示，显示时只读；进程分流总开关关闭时，点「加速」会自动打开它。"],
  ["Q7 一键加速的粒度", "一键加速对「我的 AI 应用」整组生效，还是允许每个应用单独开关、单独选线路？（预览按整组画。）简洁版暂不考虑。"],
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
