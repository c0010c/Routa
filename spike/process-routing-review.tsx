// Development-only browser fixtures. Uses production pages without touching the desktop app.
import { mockIPC } from "@tauri-apps/api/mocks";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Box, CssBaseline, MenuItem, TextField, ThemeProvider, Typography } from "@mui/material";
import { HashRouter, Route, Routes } from "react-router-dom";
import type { ComponentState, Model, NodeRef, ProcessRule, UiPreferences } from "../src/bindings";
import { theme } from "../src/theme";
import { Layout } from "../src/components/Layout";
import { ApplyResultProvider } from "../src/components/ApplyResultSnackbar";
import { AiAppsPage } from "../src/pages/AiApps";
import { ProcessRoutingPage } from "../src/pages/ProcessRouting";
import catalog from "../presets/ai-apps.json";

const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
let component: ComponentState = "Running";
let running = new Set(["chatgpt"]);
const rule = (id: string, name: string, process: string, node: string, ai: string | null = null): ProcessRule => ({
  id, name, ai_app: ai, processes: [{ kind: "Name", value: process }], learned: [], node: { manual_id: node },
  interface: null, on_fault: "Direct", reset_on_change: false, user_enabled: true,
});
const model: Model = {
  subscriptions: [], exits: [], listeners: [], node_groups: [],
  manual_nodes: ["日本 · 东京 01", "日本 · 东京 02", "新加坡 · 01"].map((name, i) => ({
    id: `n${i}`, name, groups: [], kind: { Proxy: { raw: { name, type: "ss", server: "example.test", port: 443, cipher: "aes-128-gcm", password: "demo" } } },
  })),
  process_routing: { exit_prompt: true, rules: [
    rule("manual-browser", "工作浏览器", "chrome.exe", "n0"), rule("manual-dev", "开发工具", "git.exe", "n2"),
    rule("ai-chatgpt", "ChatGPT", "ChatGPT.exe", "n1", "chatgpt"),
  ] },
  settings: { autostart: false, core_path: null, controller_port: 19097, delay_test_interval_mins: 10, delay_test_url: "https://example.test/", node_monitor: { enabled: false, members: [], interval_secs: 300, fail_threshold: 2, latency_limit_ms: 1000, notify_recovery: true } },
};
const preferences = { skip_app_reset_prompt: false } as unknown as UiPreferences;
function status() {
  return { component, last_interruption: null, conflicts: [], apply_errors: [], truncated_flows: false,
    actions: Object.fromEntries(model.process_routing.rules.filter(r => r.user_enabled).map(r => [r.id, {
      action: component === "Running" ? "Proxy" : "Pending", reason: component === "Running" ? "" : "等待分流组件恢复",
      guard_pending: [], guard_skipped: [],
    }])) };
}
mockIPC(async (command, payload) => {
  const args = payload as Record<string, any>;
  if (command === "get_model") return structuredClone(model);
  if (command === "get_status") return { core: "Running", delays: {}, interfaces: [], health: { exits: {}, listeners: {}, rules: {} } };
  if (command === "get_update_status") return { state: { kind: "Unsupported" }, current_version: "0.8.4", last_checked_unix: null };
  if (command === "procroute_status") return structuredClone(status());
  if (command === "list_running_processes") return [];
  if (command === "desktop_state") return { preferences, connection: null, requested: null, error: null, is_admin: false };
  if (command === "save_ui_preferences") return Object.assign(preferences, args.input);
  if (command === "ai_apps_list") return catalog.apps.map(a => {
    const r = model.process_routing.rules.find(r => r.ai_app === a.id);
    return { ...a, installed: true, running: running.has(a.id), enabled: r?.user_enabled ?? false, rule_id: r?.id ?? null, node: r?.node ?? null, held: [] };
  });
  if (command === "ai_app_conflicts") return [];
  if (command === "enable_ai_app") {
    const a = catalog.apps.find(a => a.id === args.appId)!;
    let r = model.process_routing.rules.find(r => r.ai_app === a.id);
    if (!r) { r = rule(`ai-${a.id}`, a.name, a.processes[0], "n0", a.id); model.process_routing.rules.push(r); }
    r.user_enabled = true; r.node = args.node as NodeRef;
    return null;
  }
  if (command === "disable_ai_app") { const r = model.process_routing.rules.find(r => r.ai_app === args.appId); if (r) r.user_enabled = false; return null; }
  if (command === "launch_ai_app") { running.add(args.appId); return "Launched"; }
  if (command === "set_process_rule_enabled") { const r = model.process_routing.rules.find(r => r.id === args.id)!; r.user_enabled = args.enabled; return; }
  if (command === "change_process_node") { const r = model.process_routing.rules.find(r => r.id === args.id)!; r.node = args.node; return; }
  if (command === "procroute_install" || command === "procroute_retry") { component = "Running"; return; }
  if (command.startsWith("plugin:")) return null;
  throw `组件验收环境未提供：${command}`;
}, { shouldMockEvents: true });

function Review() {
  const [scenario, setScenario] = useState("Running");
  return <><Layout><Routes><Route path="/ai-apps" element={<AiAppsPage />} /><Route path="*" element={<ProcessRoutingPage />} /></Routes></Layout>
    <Box sx={{ position: "fixed", bottom: 12, left: 208, display: "flex", gap: 2, alignItems: "center", zIndex: 2, bgcolor: "background.default" }}>
      <Typography variant="caption" color="text.secondary">正式组件验收 · 示例数据</Typography>
      <TextField select size="small" label="组件场景" value={scenario} sx={{ width: 132 }} onChange={async e => {
        const next = e.target.value; setScenario(next); component = next === "Error" ? { Error: { message: "无法连接分流服务（模拟）" } } : next as ComponentState;
        await qc.invalidateQueries({ queryKey: ["procroute"] });
      }}><MenuItem value="Running">正常</MenuItem><MenuItem value="NotInstalled">未安装</MenuItem><MenuItem value="Stopped">已停止</MenuItem><MenuItem value="Error">运行异常</MenuItem><MenuItem value="NeedsUpdate">需要更新</MenuItem></TextField>
    </Box></>;
}
createRoot(document.getElementById("root")!).render(<ThemeProvider theme={theme} defaultMode="light"><CssBaseline /><QueryClientProvider client={qc}><ApplyResultProvider><HashRouter><Review /></HashRouter></ApplyResultProvider></QueryClientProvider></ThemeProvider>);
