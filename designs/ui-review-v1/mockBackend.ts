// Browser-only interactive mock backend for Routa UI/UX review.
// Strictly conforms to src/bindings.ts types; never modifies src/ or src-tauri/.
import { mockIPC } from "@tauri-apps/api/mocks";
import { useSyncExternalStore } from "react";
import type {
  AiAppConflict,
  AiAppView,
  ApplyOutcome,
  CaptureMode,
  ComponentState,
  ConnectionInfo,
  DesktopState,
  Exit,
  Flow,
  Listener,
  ManualNode,
  Model,
  NetInterface,
  NodeGroup,
  NodeRef,
  ParsedProxy,
  ProcessRule,
  ProcRouteStatus,
  RuntimeStatus,
  Settings,
  Subscription,
  SubscriptionPreview,
  TailnetPeer,
  TrafficTick,
  UiPreferences,
  UpdateView,
  ValidationError,
} from "../../src/bindings";
import catalog from "../../presets/ai-apps.json";
import { resetTrafficStore, setTraffic } from "../../src/api/trafficStore";
import { resetFlowsStore, setFlows } from "../../src/api/procroute";
import { expandMembers, nodeKey, proxyNameOf } from "../../src/lib/refs";
import { subscriptionUsages } from "../../src/lib/subscriptions";

export type ScenarioId = "normal" | "onboarding" | "issues" | "update-ready";

interface ScenarioMeta {
  id: ScenarioId;
  label: string;
  summary: string;
}

export const SCENARIOS: ScenarioMeta[] = [
  { id: "normal", label: "日常运行态", summary: "系统代理已开启，含双订阅、多端口、AI 冲突移交与实时连接" },
  { id: "onboarding", label: "首次启动空态", summary: "0 节点 0 代理，体验三步快速上手引导与空态稳定性" },
  { id: "issues", label: "异常与冲突态", summary: "端口占用、分流组件待更新、订阅拉取失败与节点失效告警" },
  { id: "update-ready", label: "新版本就绪", summary: "侧边栏更新胶囊 + 底部更新条 + 设置页关于面板" },
];

const WINDSURF_ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0OCIgaGVpZ2h0PSI0OCIgdmlld0JveD0iMCAwIDQ4IDQ4Ij48cmVjdCB3aWR0aD0iNDgiIGhlaWdodD0iNDgiIHJ4PSIxMCIgZmlsbD0iIzAwNzlhYyIvPjx0ZXh0IHg9IjI0IiB5PSIzMiIgZm9udC1mYW1pbHk9IkFyaWFsLHNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iMjAiIGZvbnQtd2VpZ2h0PSJib2xkIiBmaWxsPSIjZmZmIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj5XPC90ZXh0Pjwvc3ZnPg==";

const EXTRA_APPS = [
  ...catalog.apps,
  {
    id: "windsurf",
    name: "Windsurf",
    icon: WINDSURF_ICON,
    download_url: "https://windsurf.com/download",
    test_url: "https://windsurf.com",
    on_fault: "Block" as const,
    install: [],
    processes: ["Windsurf.exe"],
  },
];

interface DemoStore {
  scenario: ScenarioId;
  model: Model;
  status: RuntimeStatus;
  desktop: DesktopState;
  component: ComponentState;
  update: UpdateView;
  runningApps: Set<string>;
  installedApps: Set<string>;
  deletedSubBackup: { token: string; sub: Subscription; prevModel: Model } | null;
  totalUp: number;
  totalDown: number;
}

const listeners = new Set<() => void>();
const notifyStore = () => listeners.forEach((fn) => fn());
const nowSec = () => Math.floor(Date.now() / 1000);

const RELOADED_OK: ApplyOutcome = { Reloaded: { cut: 0, uncut: 0, failed_listeners: [] } };

const DEMO_NICS: NetInterface[] = [
  {
    guid: "{NIC-ETH}",
    friendly_name: "以太网 · Intel I225-V",
    description: "Intel(R) Ethernet Controller I225-V",
    is_up: true,
    ipv4: ["192.168.1.28"],
    ipv6: [],
    mihomo_name: "以太网 · Intel I225-V",
  },
  {
    guid: "{NIC-WIFI}",
    friendly_name: "WLAN · Wi-Fi 6E",
    description: "Intel(R) Wi-Fi 6E AX211",
    is_up: true,
    ipv4: ["192.168.1.64"],
    ipv6: [],
    mihomo_name: "WLAN · Wi-Fi 6E",
  },
  {
    guid: "{NIC-USB}",
    friendly_name: "USB 共享网络",
    description: "Remote NDIS Compatible Device",
    is_up: false,
    ipv4: [],
    ipv6: [],
    mihomo_name: "USB 共享网络",
  },
];

function baseSettings(): Settings {
  return {
    autostart: true,
    core_path: null,
    controller_port: 19097,
    delay_test_interval_mins: 15,
    delay_test_url: "https://www.gstatic.com/generate_204",
    node_monitor: {
      enabled: true,
      members: [
        { subscription_id: "sub-main", name: "香港 · 专线 01" },
        { subscription_id: "sub-main", name: "日本 · 东京 01" },
        { manual_id: "m-vless" },
      ],
      interval_secs: 300,
      fail_threshold: 2,
      latency_limit_ms: 800,
      notify_recovery: true,
    },
  };
}

function basePreferences(listenerId: string | null = "l-main"): UiPreferences {
  return {

    capture_mode: "System",
    listener_id: listenerId,
    exit_id: listenerId ? `proxy-${listenerId}` : null,
    system_listener_id: listenerId,
    auto_connect: true,
    close_to_tray: true,
    skip_ai_reset_prompt: false,


    taskbar_status: {
      enabled: true,
      traffic: "Values",
      mode: "Rotate",
    },
  };
}

/** Ensures every enabled ProcessRule has a matching hidden Exit + hidden Listener so ruleExit() finds it. */
function syncHiddenRuleExits(m: Model, delays: RuntimeStatus["delays"]) {
  for (const r of m.process_routing.rules) {
    if (!r.node) continue;
    const key = nodeKey(r.node);
    const iface = r.interface ?? null;
    const existing = m.exits.find(
      (e) =>
        !!e.hidden &&
        typeof e.kind === "object" &&
        "Node" in e.kind &&
        nodeKey(e.kind.Node.node) === key &&
        (e.interface ?? null) === iface,
    );
    if (existing) continue;
    const exId = `hexit-${crypto.randomUUID().slice(0, 8)}`;
    const exName = `__pr_exit_${exId}`;
    const hlId = `hlisten-${crypto.randomUUID().slice(0, 8)}`;
    m.exits.push({
      id: exId,
      name: exName,
      interface: iface,
      hidden: true,
      kind: { Node: { node: r.node } },
    });
    m.listeners.push({
      id: hlId,
      name: `__pr_${hlId}`,
      listener_type: "Mixed",
      listen: "127.0.0.1",
      port: 37810 + m.listeners.filter((l) => l.hidden).length,
      auth: null,
      exit: exId,
      user_enabled: true,
      hidden: true,
    });
    delays[exName] = { ms: 56 + Math.floor(Math.random() * 80), tested_at: nowSec() - 120, error: null, stale: false };
  }
}

function buildScenario(scenario: ScenarioId): DemoStore {
  const ts = nowSec();
  if (scenario === "onboarding") {
    return {
      scenario,
      model: {
        subscriptions: [],
        manual_nodes: [],
        node_groups: [],
        exits: [],
        listeners: [],
        process_routing: { exit_prompt: true, rules: [] },
        settings: { ...baseSettings(), node_monitor: { ...baseSettings().node_monitor, enabled: false, members: [] } },
      },
      status: {
        core: "Running",
        core_recovering: false,
        core_stop_reason: null,
        effective_listeners: [],
        failed_listeners: [],
        delays: {},
        interfaces: DEMO_NICS,
        health: { exits: {}, listeners: {} },
        traffic: {
          total_rate: { up: 0, down: 0 },
          per_listener_rate: {},
          tun_rate: { up: 0, down: 0 },
          totals: { total: { up: 0, down: 0 }, per_listener: {} },
        },
        startup_error: null,
        save_error: null,
        last_apply: RELOADED_OK,
        tailscale: {},
        tailscale_exit_errors: {},
        tailscale_exit_retrying: {},
        monitor: {
          probing: false,
          paused_reason: null,
          network_down: false,
          last_run: null,
          next_run: null,
          targets: [],
        },
      },
      desktop: {
        preferences: basePreferences(null),
        connection: null,
        requested: null,
        system_listener_id: null,
        error: null,
        is_admin: false,
        taskbar_status_supported: true,
      },
      component: "Running",
      update: { state: { kind: "Idle" }, current_version: "0.8.6", last_checked_unix: ts - 1800 },
      runningApps: new Set(["chatgpt", "cursor"]),
      installedApps: new Set(["chatgpt", "claude", "cursor"]),
      deletedSubBackup: null,
      totalUp: 0,
      totalDown: 0,
    };
  }

  const subMainNodes = [
    { name: "香港 · 专线 01", proxy_type: "ss", ms: 28 },
    { name: "香港 · 专线 02", proxy_type: "ss", ms: 34 },
    { name: "香港 · BGP 03", proxy_type: "trojan", ms: 46 },
    { name: "日本 · 东京 01", proxy_type: "vless", ms: 58 },
    { name: "日本 · 东京 02", proxy_type: "vless", ms: 63 },
    { name: "日本 · 大阪 01", proxy_type: "vmess", ms: 71 },
    { name: "新加坡 · 狮城 01", proxy_type: "ss", ms: 79 },
    { name: "新加坡 · 狮城 02", proxy_type: "trojan", ms: 86 },
    { name: "美国 · 圣何塞 01", proxy_type: "vless", ms: 152 },
    { name: "美国 · 西雅图 02", proxy_type: "vless", ms: 168 },
    { name: "英国 · 伦敦 01", proxy_type: "vmess", ms: 215 },
    { name: "德国 · 法兰克福 01", proxy_type: "trojan", ms: null as number | null },
  ];

  const subBackupNodes = [
    { name: "台湾 · 台北 01", proxy_type: "ss", ms: 49 },
    { name: "韩国 · 首尔 01", proxy_type: "vless", ms: 65 },
    { name: "美国 · 洛杉矶 GIA", proxy_type: "trojan", ms: 144 },
  ];

  const subscriptions: Subscription[] = [
    {
      id: "sub-main",
      name: "北辰网络主力",
      url: "https://sub.beichen-cloud.example/api/v1/client/subscribe?token=demo8899",
      update_interval_mins: 720,
      fallback_exit: null,
      fallback_listener: null,
      last_updated: ts - 2400,
      last_result: { Ok: { node_count: subMainNodes.length } },
      info: {
        last_success: ts - 2400,
        history: [],
        usage: {
          upload: 18 * 1024 ** 3,
          download: 126 * 1024 ** 3,
          total: 500 * 1024 ** 3,
          expire: ts + 24 * 86400,
        },
      },
      nodes: subMainNodes.map(({ name, proxy_type }) => ({
        name,
        proxy_type,
        server: "edge.beichen.example",
        raw: { name, type: proxy_type, server: "edge.beichen.example", port: 443 },
      })),
    },
    {
      id: "sub-backup",
      name: "远山海外备用",
      url: "https://feed.yuanshan-net.example/sub/clash.yaml",
      update_interval_mins: 1440,
      fallback_exit: null,
      fallback_listener: null,
      last_updated: ts - 7200,
      last_result:
        scenario === "issues"
          ? { Failed: { reason: "连接超时（10s），直连无法访问订阅源" } }
          : { Ok: { node_count: subBackupNodes.length } },
      info: {
        last_success: ts - 86400,
        history: [],
        usage: {
          upload: 45 * 1024 ** 3,
          download: 142 * 1024 ** 3,
          total: 200 * 1024 ** 3,
          expire: ts + 2 * 86400,
        },
      },
      nodes: subBackupNodes.map(({ name, proxy_type }) => ({
        name,
        proxy_type,
        server: "sub.yuanshan.example",
        raw: { name, type: proxy_type, server: "sub.yuanshan.example", port: 443 },
      })),
    },
  ];

  const manualNodes: ManualNode[] = [
    {
      id: "m-vless",
      name: "自建 · 东京 REALITY",
      groups: ["g-low-latency"],
      kind: {
        Proxy: {
          raw: {
            name: "自建 · 东京 REALITY",
            type: "vless",
            server: "jp-edge.example.com",
            port: 443,
            uuid: "5f6d1c6a-9a4e-4d1c-823a-1b4d8f20e901",
            network: "tcp",
            tls: true,
            udp: true,
            flow: "xtls-rprx-vision",
            servername: "www.microsoft.com",
            "client-fingerprint": "chrome",
            "reality-opts": {
              "public-key": "mF0cW8rK5n2vJ9xP4qL7zB1dH6yT3wA8sE0uC2gI4oM",
              "short-id": "a1b2c3d4",
              "support-x25519mlkem768": true,
            },
          },
        },
      },
    },
    {
      id: "m-tailscale",
      name: "家里 NAS · Tailscale",
      groups: [],
      kind: {
        Tailscale: {
          hostname: "mihomo-home",
          exit_node: "home-router",
          ephemeral: false,
          udp: true,
          auth_key: null,
          interface: null,
        },
      },
    },
  ];

  const nodeGroups: NodeGroup[] = [
    {
      id: "g-low-latency",
      name: "主力低延迟",
      members: [
        { subscription_id: "sub-main", name: "香港 · 专线 01" },
        { subscription_id: "sub-main", name: "香港 · 专线 02" },
        { subscription_id: "sub-main", name: "日本 · 东京 01" },
      ],
    },
  ];

  const exits: Exit[] = [
    {
      id: "proxy-l-main",
      name: "代理-l-main",
      interface: null,
      kind: {
        Group: {
          strategy: "Select",
          members: [{ group: { Subscription: "sub-main" } }, { manual_id: "m-vless" }],
          selected: { subscription_id: "sub-main", name: "香港 · 专线 01" },
        },
      },
    },
    {
      id: "proxy-l-dev",
      name: "代理-l-dev",
      interface: null,
      kind: {
        Node: {
          node: { manual_id: "m-vless" },
        },
      },
    },
    {
      id: "proxy-l-auto",
      name: "代理-l-auto",
      interface: "{NIC-ETH}",
      kind: {
        Group: {
          strategy: "UrlTest",
          members: [{ group: { Custom: "g-low-latency" } }],
          selected: null,
        },
      },
    },
  ];

  const listenerList: Listener[] = [
    {
      id: "l-main",
      name: "日常主力代理",
      listener_type: "Mixed",
      listen: "127.0.0.1",
      port: 7881,
      auth: null,
      exit: "proxy-l-main",
      user_enabled: true,
      routing: {
        unmatched: "Proxy",
        rules: [
          { matcher: "DomainSuffix", value: "cn", action: "Direct" },
          { matcher: "DomainSuffix", value: "baidu.com", action: "Direct" },
          { matcher: "Ipv4Cidr", value: "192.168.0.0/16", action: "Direct" },
          { matcher: "Domain", value: "ads.example.net", action: "Reject" },
        ],
      },
    },
    {
      id: "l-dev",
      name: "开发终端专用",
      listener_type: "Socks",
      listen: "127.0.0.1",
      port: 7882,
      auth: null,
      exit: "proxy-l-dev",
      user_enabled: true,
      routing: null,
    },
    {
      id: "l-auto",
      name: "局域网自动测速",
      listener_type: "Mixed",
      listen: "0.0.0.0",
      port: 7890,
      auth: null,
      exit: "proxy-l-auto",
      user_enabled: scenario !== "issues",
      routing: null,
    },
  ];

  const rules: ProcessRule[] = [
    {
      id: "rule-browser",
      name: "研发与查阅浏览器",
      processes: [
        { kind: "Name", value: "chrome.exe" },
        { kind: "Name", value: "firefox.exe" },
        { kind: "Name", value: "claude-ssh-proxy.exe" },
      ],
      learned: [],
      node: { subscription_id: "sub-main", name: "日本 · 东京 01" },
      interface: null,
      on_fault: "Direct",
      reset_on_change: false,
      user_enabled: true,
      ai_app: null,
    },
    {
      id: "rule-git",
      name: "命令行与代码同步",
      processes: [
        { kind: "Name", value: "git.exe" },
        { kind: "Name", value: "ssh.exe" },
        { kind: "Path", value: "C:\\Program Files\\nodejs\\node.exe" },
      ],
      learned: ["C:\\Program Files\\Git\\mingw64\\bin\\git.exe", "C:\\Windows\\System32\\OpenSSH\\ssh.exe"],
      node: { manual_id: "m-vless" },
      interface: null,
      on_fault: "Block",
      reset_on_change: true,
      user_enabled: true,
      ai_app: null,
    },
    {
      id: "ai-chatgpt",
      name: "ChatGPT",
      processes: [
        { kind: "Name", value: "ChatGPT.exe" },
        { kind: "Name", value: "Codex.exe" },
      ],
      learned: ["C:\\Program Files\\WindowsApps\\OpenAI.ChatGPT\\ChatGPT.exe"],
      node: { subscription_id: "sub-main", name: "美国 · 圣何塞 01" },
      interface: null,
      on_fault: "Block",
      reset_on_change: true,
      user_enabled: true,
      ai_app: "chatgpt",
    },
    {
      id: "ai-claude",
      name: "Claude",
      processes: [
        { kind: "Name", value: "claude.exe" },
        { kind: "Name", value: "cowork-svc.exe" },
      ],
      learned: ["C:\\Users\\Q\\AppData\\Local\\AnthropicClaude\\claude.exe"],
      node: { subscription_id: "sub-main", name: "美国 · 西雅图 02" },
      interface: null,
      on_fault: "Block",
      reset_on_change: true,
      user_enabled: true,
      ai_app: "claude",
    },
  ];

  const delays: RuntimeStatus["delays"] = {
    "代理-l-main": { ms: 28, tested_at: ts - 90, error: null, stale: false },
    "代理-l-dev": { ms: 52, tested_at: ts - 90, error: null, stale: false },
    "代理-l-auto": { ms: 31, tested_at: ts - 120, error: null, stale: false },
    "手动/自建 · 东京 REALITY": { ms: 52, tested_at: ts - 100, error: null, stale: false },
    "手动/家里 NAS · Tailscale": { ms: 19, tested_at: ts - 100, error: null, stale: false },
  };
  for (const n of subMainNodes) {
    delays[`北辰网络主力/${n.name}`] = {
      ms: n.ms,
      tested_at: ts - 180,
      error: n.ms === null ? "Timeout" : null,
      stale: false,
    };
  }
  for (const n of subBackupNodes) {
    delays[`远山海外备用/${n.name}`] = {
      ms: n.ms,
      tested_at: ts - 600,
      error: null,
      stale: false,
    };
  }

  const modelObj: Model = {
    subscriptions,
    manual_nodes: manualNodes,
    node_groups: nodeGroups,
    exits,
    listeners: listenerList,
    process_routing: { exit_prompt: true, rules },
    settings: baseSettings(),
  };
  syncHiddenRuleExits(modelObj, delays);

  const totalUp = 428 * 1024 ** 2;
  const totalDown = 3.64 * 1024 ** 3;
  const failedList = scenario === "issues" ? [{ id: "l-dev", name: "开发终端专用", port: 7882 }] : [];

  return {
    scenario,
    model: modelObj,
    status: {
      core: "Running",
      core_recovering: false,
      core_stop_reason: null,
      effective_listeners: modelObj.listeners
        .filter((l) => l.user_enabled && !failedList.some((f) => f.id === l.id))
        .map((l) => l.id),
      failed_listeners: failedList,
      delays,
      interfaces: DEMO_NICS,
      health: {
        exits: {
          "proxy-l-main": { status: "Ok", effective_members: [], missing_members: [], interface: null },
          "proxy-l-dev": { status: "Ok", effective_members: [], missing_members: [], interface: null },
          "proxy-l-auto": { status: "Ok", effective_members: [], missing_members: [], interface: DEMO_NICS[0] },
        },
        listeners: {
          "l-main": "Active",
          "l-dev": "Active",
          "l-auto": scenario === "issues" ? "DisabledByUser" : "Active",
        },
      },
      traffic: {
        total_rate: { up: 68 * 1024, down: 1480 * 1024 },
        per_listener_rate: {
          "l-main": { up: 42 * 1024, down: 1120 * 1024 },
          "l-dev": { up: 18 * 1024, down: 240 * 1024 },
          "l-auto": { up: 8 * 1024, down: 120 * 1024 },
        },
        tun_rate: { up: 0, down: 0 },
        totals: {
          total: { up: totalUp, down: totalDown },
          per_listener: {
            "l-main": { up: 290 * 1024 ** 2, down: 2.8 * 1024 ** 3 },
            "l-dev": { up: 112 * 1024 ** 2, down: 680 * 1024 ** 2 },
            "l-auto": { up: 26 * 1024 ** 2, down: 180 * 1024 ** 2 },
          },
        },
      },
      startup_error: null,
      save_error: null,
      last_apply: { Reloaded: { cut: 0, uncut: 0, failed_listeners: failedList } },
      tailscale: {
        "手动/家里 NAS · Tailscale": { LoggedIn: { ip: "100.86.12.9" } },
      },
      tailscale_exit_errors: {},
      tailscale_exit_retrying: {},
      monitor: {
        probing: false,
        paused_reason: null,
        network_down: false,
        last_run: ts - 120,
        next_run: ts + 180,
        targets: [
          {
            proxy: "北辰网络主力/香港 · 专线 01",
            node: { subscription_id: "sub-main", name: "香港 · 专线 01" },
            label: "香港 · 专线 01",
            used_by: ["日常主力代理"],
            probed: true,
            down: false,
            down_since: null,
            not_applied: false,
            fails: 0,
            last_ms: 28,
            last_failure: null,
          },
          {
            proxy: "北辰网络主力/日本 · 东京 01",
            node: { subscription_id: "sub-main", name: "日本 · 东京 01" },
            label: "日本 · 东京 01",
            used_by: ["研发与查阅浏览器"],
            probed: true,
            down: scenario === "issues",
            down_since: scenario === "issues" ? ts - 600 : null,
            not_applied: false,
            fails: scenario === "issues" ? 2 : 0,
            last_ms: scenario === "issues" ? null : 58,
            last_failure: scenario === "issues" ? "Timeout" : null,
          },
          {
            proxy: "手动/自建 · 东京 REALITY",
            node: { manual_id: "m-vless" },
            label: "自建 · 东京 REALITY",
            used_by: ["开发终端专用", "命令行与代码同步"],
            probed: true,
            down: false,
            down_since: null,
            not_applied: false,
            fails: 0,
            last_ms: 52,
            last_failure: null,
          },
        ],
      },
    },
    desktop: {
      preferences: basePreferences("l-main"),
      connection: "System",
      requested: "System",
      system_listener_id: "l-main",
      error: null,
      is_admin: false,
      taskbar_status_supported: true,
    },
    component: scenario === "issues" ? "NeedsUpdate" : "Running",
    update:
      scenario === "update-ready"
        ? {
            state: {
              kind: "Ready",
              version: "0.9.0",
              notes: "统一桌面体验，优化弹窗三档定高与概览快捷换节点。",
            },
            current_version: "0.8.6",
            last_checked_unix: ts - 120,
          }
        : {
            state: { kind: "Idle" },
            current_version: "0.8.6",
            last_checked_unix: ts - 1800,
          },
    runningApps: new Set(["chatgpt", "claude"]),
    installedApps: new Set(["chatgpt", "claude", "cursor"]),
    deletedSubBackup: null,
    totalUp,
    totalDown,
  };
}

let store: DemoStore = buildScenario("normal");

function syncFlowsAndTraffic() {
  if (store.scenario === "onboarding" || store.status.core !== "Running") {
    resetTrafficStore();
    resetFlowsStore();
    return;
  }
  const jitter = 0.75 + Math.random() * 0.5;
  const up = Math.round(54 * 1024 * jitter);
  const down = Math.round(1360 * 1024 * jitter);
  store.totalUp += up * 2;
  store.totalDown += down * 2;
  const tick: TrafficTick = {
    total_rate: { up, down },
    per_listener_rate: {
      "l-main": { up: Math.round(up * 0.65), down: Math.round(down * 0.74) },
      "l-dev": { up: Math.round(up * 0.25), down: Math.round(down * 0.18) },
      "l-auto": { up: Math.round(up * 0.1), down: Math.round(down * 0.08) },
    },
    tun_rate: { up: 0, down: 0 },
    totals: {
      total: { up: store.totalUp, down: store.totalDown },
      per_listener: {
        "l-main": { up: Math.round(store.totalUp * 0.68), down: Math.round(store.totalDown * 0.76) },
        "l-dev": { up: Math.round(store.totalUp * 0.24), down: Math.round(store.totalDown * 0.18) },
        "l-auto": { up: Math.round(store.totalUp * 0.08), down: Math.round(store.totalDown * 0.06) },
      },
    },
  };
  store.status.traffic = tick;
  setTraffic(tick, true);

  const sampleFlows: Flow[] = [
    {
      rule_id: "rule-browser",
      pid: 14820,
      exe_path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      host: "github.com",
      port: 443,
      udp: false,
      age_ms: 194000,
      sent: 420 * 1024,
      received: 6.4 * 1024 ** 2,
    },
    {
      rule_id: "rule-browser",
      pid: 14820,
      exe_path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      host: "api.anthropic.com",
      port: 443,
      udp: false,
      age_ms: 48000,
      sent: 96 * 1024,
      received: 812 * 1024,
    },
    {
      rule_id: "rule-browser",
      pid: 21044,
      exe_path: "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
      host: "news.ycombinator.com",
      port: 443,
      udp: true,
      age_ms: 25000,
      sent: 28 * 1024,
      received: 184 * 1024,
    },
    {
      rule_id: "rule-git",
      pid: 9932,
      exe_path: "C:\\Program Files\\Git\\mingw64\\bin\\git.exe",
      host: "ssh.github.com",
      port: 443,
      udp: false,
      age_ms: 12000,
      sent: 64 * 1024,
      received: 1.2 * 1024 ** 2,
    },
  ];
  setFlows(sampleFlows);
}

function buildProcRouteStatus(): ProcRouteStatus {
  const actions: ProcRouteStatus["actions"] = {};
  for (const r of store.model.process_routing.rules) {
    if (!r.user_enabled) continue;
    if (store.component !== "Running") {
      actions[r.id] = {
        action: r.on_fault === "Block" ? "Block" : "Pending",
        reason: store.component === "NeedsUpdate" ? "等待更新分流组件" : "分流组件未运行",
        up_bps: 0,
        down_bps: 0,
      };
    } else if (store.scenario === "issues" && r.id === "ai-chatgpt") {
      actions[r.id] = {
        action: "Failed",
        reason: "出口节点连接超时，已按故障策略阻断直连",
        up_bps: 0,
        down_bps: 0,
      };
    } else {
      actions[r.id] = {
        action: "Proxy",
        reason: null,
        up_bps: 12 * 1024,
        down_bps: 240 * 1024,
      };
    }
  }
  return {
    component: store.component,
    last_interruption:
      store.scenario === "issues"
        ? { at_unix: nowSec() - 900, reason: "分流服务升级后等待确认重启" }
        : null,
    conflicts: [],
    apply_errors: store.scenario === "issues" ? ["规则「ChatGPT」关联节点连续探测超时"] : [],
    truncated_flows: false,
    actions,
  };
}

let liveConnBytes = 1;
function buildConnections(): ConnectionInfo[] {
  if (store.scenario === "onboarding" || store.status.core !== "Running") return [];
  liveConnBytes += 1;
  return [
    {
      id: "c-1",
      process: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      target: "github.com:443",
      protocol: "TCP",
      listener: "日常主力代理 :7881",
      node: "香港 · 专线 01",
      uploaded: 180 * 1024 + liveConnBytes * 12 * 1024,
      downloaded: 4.2 * 1024 ** 2 + liveConnBytes * 340 * 1024,
    },
    {
      id: "c-2",
      process: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      target: "collector.github.com:443",
      protocol: "UDP",
      listener: "日常主力代理 :7881",
      node: "香港 · 专线 01",
      uploaded: 42 * 1024 + liveConnBytes * 4 * 1024,
      downloaded: 320 * 1024 + liveConnBytes * 28 * 1024,
    },
    {
      id: "c-3",
      process: "C:\\Program Files\\WindowsApps\\OpenAI.ChatGPT\\ChatGPT.exe",
      target: "ab.chatgpt.com:443",
      protocol: "TCP",
      listener: "AI 分流 · ChatGPT",
      node: "美国 · 圣何塞 01",
      uploaded: 94 * 1024 + liveConnBytes * 8 * 1024,
      downloaded: 1.4 * 1024 ** 2 + liveConnBytes * 96 * 1024,
    },
    {
      id: "c-4",
      process: "C:\\Users\\Q\\AppData\\Local\\AnthropicClaude\\claude.exe",
      target: "api.claude.ai:443",
      protocol: "TCP",
      listener: "AI 分流 · Claude",
      node: "美国 · 西雅图 02",
      uploaded: 65 * 1024 + liveConnBytes * 6 * 1024,
      downloaded: 910 * 1024 + liveConnBytes * 72 * 1024,
    },
    {
      id: "c-5",
      process: "C:\\Program Files\\Git\\mingw64\\bin\\git.exe",
      target: "objects.githubusercontent.com:443",
      protocol: "TCP",
      listener: "开发终端专用 :7882",
      node: "自建 · 东京 REALITY",
      uploaded: 32 * 1024 + liveConnBytes * 3 * 1024,
      downloaded: 8.6 * 1024 ** 2 + liveConnBytes * 520 * 1024,
    },
  ];
}

function buildLogs(): string {
  const iso = (offsetSec: number) => new Date((nowSec() - offsetSec) * 1000).toISOString();
  const lines = [
    `time="${iso(180)}" level=info msg="[Inbound] Mixed(::1/127.0.0.1:7881) listening"`,
    `time="${iso(145)}" level=info msg="[TCP] 127.0.0.1:54312 --> github.com:443 match DomainSuffix(github.com) using 代理-l-main[香港 · 专线 01]"`,
    `time="${iso(96)}" level=info msg="[TCP] 127.0.0.1:54388 --> www.baidu.com:443 match DomainSuffix(baidu.com) using DIRECT"`,
    `time="${iso(52)}" level=warning msg="[DNS] resolve ads.example.net blocked by rule Reject"`,
    ...(store.scenario === "issues"
      ? [`time="${iso(14)}" level=error msg="[Inbound] start SOCKS5 127.0.0.1:7882 failed: bind: Only one usage of each socket address is normally permitted."`]
      : [`time="${iso(8)}" level=info msg="[UDP] 127.0.0.1:60812 --> ab.chatgpt.com:443 using __pr_exit[美国 · 圣何塞 01]"`]),
  ];
  return lines.join("\n");
}

function recomputeHealth() {
  const activeListeners = store.model.listeners.filter((l) => l.user_enabled).map((l) => l.id);
  store.status.effective_listeners = activeListeners.filter(
    (id) => !store.status.failed_listeners.some((f) => f.id === id),
  );
  const listenerHealth: RuntimeStatus["health"]["listeners"] = {};
  for (const l of store.model.listeners) {
    if (l.hidden) continue;
    listenerHealth[l.id] = !l.user_enabled ? "DisabledByUser" : l.exit ? "Active" : "NoExit";
  }
  store.status.health.listeners = listenerHealth;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function setScenario(next: ScenarioId) {
  store = buildScenario(next);
  syncFlowsAndTraffic();
  notifyStore();
}

export function setAdminMode(isAdmin: boolean) {
  store.desktop = { ...store.desktop, is_admin: isAdmin };
  notifyStore();
}

export function resetScenario() {
  setScenario(store.scenario);
}

export function usePrototypeStore() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => store,
  );
}

let initialized = false;

export function initMockBackend() {
  if (initialized) return;
  initialized = true;
  syncFlowsAndTraffic();
  setInterval(() => {
    if (store.status.core === "Running") syncFlowsAndTraffic();
  }, 2200);

  mockIPC(
    async (command, payload) => {
      const args = (payload ?? {}) as Record<string, any>;
      switch (command) {
        case "get_model":
          return structuredClone(store.model);
        case "get_status":
          return structuredClone(store.status);
        case "desktop_state":
          return structuredClone(store.desktop);
        case "procroute_status":
          return structuredClone(buildProcRouteStatus());
        case "update_status":
        case "get_update_status":
          return structuredClone(store.update);
        case "update_check":
        case "check_update":
          await sleep(350);
          store.update = { ...store.update, last_checked_unix: nowSec() };
          notifyStore();
          return structuredClone(store.update);
        case "update_install":
        case "install_update":
          await sleep(400);
          store.update = {
            state: { kind: "Idle" },
            current_version: "0.9.0",
            last_checked_unix: nowSec(),
          };
          notifyStore();
          return null;
        case "get_connection_details":
          return buildConnections();
        case "read_core_log":
          return buildLogs();
        case "open_project_link":
        case "open_login_url":
        case "open_log_dir":
        case "open_ai_app_download":
          return null;
        case "reset_traffic":
          store.totalUp = 0;
          store.totalDown = 0;
          syncFlowsAndTraffic();
          return null;
        case "core_start":
          await sleep(250);
          store.status.core = "Running";
          syncFlowsAndTraffic();
          notifyStore();
          return null;
        case "core_stop":
          await sleep(200);
          store.status.core = "Stopped";
          resetTrafficStore();
          notifyStore();
          return null;
        case "core_restart":
          await sleep(350);
          store.status.core = "Running";
          syncFlowsAndTraffic();
          notifyStore();
          return null;
        case "group_now": {
          const names = (args.names ?? []) as string[];
          const out: Record<string, string> = {};
          for (const name of names) {
            const exit = store.model.exits.find((e) => e.name === name);
            if (!exit || typeof exit.kind !== "object" || !("Group" in exit.kind)) continue;
            const g = exit.kind.Group;
            const chosen = g.selected ?? expandMembers(store.model, g.members)[0];
            if (chosen) {
              const pName = proxyNameOf(store.model, chosen);
              if (pName) out[name] = pName.split("/").slice(1).join("/") || pName;
            }
          }
          return out;
        }
        case "bind_default_listener": {
          store.desktop.preferences = {
            ...store.desktop.preferences,
            listener_id: args.id ?? null,
            exit_id: args.id ? `proxy-${args.id}` : null,
          };
          notifyStore();
          return structuredClone(store.desktop.preferences);
        }
        case "set_desktop_connection": {
          await sleep(220);
          const mode = (args.mode ?? null) as CaptureMode | null;
          store.desktop = {
            ...store.desktop,
            requested: mode,
            connection: mode,
            system_listener_id: mode === "System" ? store.desktop.preferences.listener_id : null,
          };
          notifyStore();
          return structuredClone(store.desktop);
        }
        case "set_system_proxy_listener": {
          await sleep(200);
          const id = args.id as string;
          store.desktop = {
            ...store.desktop,
            preferences: { ...store.desktop.preferences, listener_id: id, exit_id: `proxy-${id}`, system_listener_id: id },
            requested: "System",
            connection: "System",
            system_listener_id: id,
          };
          notifyStore();
          return structuredClone(store.desktop);
        }
        case "relaunch_as_admin": {
          await sleep(250);
          store.desktop = {
            ...store.desktop,
            is_admin: true,
            ...(args.connectTun ? { requested: "Tun", connection: "Tun", system_listener_id: null } : {}),
          };
          notifyStore();
          return null;
        }
        case "save_ui_preferences": {
          await sleep(140);
          store.desktop.preferences = { ...store.desktop.preferences, ...(args.input as UiPreferences) };
          notifyStore();
          return structuredClone(store.desktop.preferences);
        }
        case "save_settings": {
          await sleep(180);
          const next = (args.s ?? { ...store.model.settings, ...(args.patch ?? {}) }) as Settings;
          const conflict = store.model.listeners.find((l) => !l.hidden && l.port === next.controller_port);
          if (conflict) {
            const err: ValidationError[] = [{ PortConflict: { port: next.controller_port, with: conflict.name } }];
            throw err;
          }
          store.model.settings = next;
          notifyStore();
          return RELOADED_OK;
        }
        case "monitor_in_use_nodes":
        case "in_use_monitor_nodes": {
          const nodes: NodeRef[] = [];
          const auto_exits: string[] = [];
          for (const l of store.model.listeners.filter((x) => !x.hidden && x.user_enabled)) {
            const exit = store.model.exits.find((e) => e.id === l.exit);
            if (!exit || exit.kind === "Direct") continue;
            if ("Node" in exit.kind) nodes.push(exit.kind.Node.node);
            else if (exit.kind.Group.strategy === "Select" && exit.kind.Group.selected) nodes.push(exit.kind.Group.selected);
            else auto_exits.push(l.name);
          }
          return { nodes, auto_exits };
        }
        case "monitor_probe_now": {
          store.status.monitor.probing = true;
          notifyStore();
          await sleep(450);
          store.status.monitor.probing = false;
          store.status.monitor.last_run = nowSec();
          store.status.monitor.next_run = nowSec() + store.model.settings.node_monitor.interval_secs;
          notifyStore();
          return null;
        }
        case "test_delays": {
          const names = ((args.proxyNames ?? args.names) ?? []) as string[];
          await sleep(320);
          const ts = nowSec();
          const results: [string, RuntimeStatus["delays"][string]][] = [];
          for (const name of names) {
            const base = 26 + Math.floor(Math.random() * 95);
            const entry = { ms: base, tested_at: ts, error: null, stale: false };
            store.status.delays[name] = entry;
            results.push([name, entry]);
          }
          notifyStore();
          return results;
        }
        case "save_proxy": {
          await sleep(200);
          const l = args.l as Listener;
          const target = args.target as Exit;
          const nextListener = { ...l, exit: target.id };
          const idx = store.model.listeners.findIndex((x) => x.id === l.id);
          if (idx >= 0) store.model.listeners[idx] = nextListener;
          else store.model.listeners.push(nextListener);
          const eIdx = store.model.exits.findIndex((x) => x.id === target.id);
          if (eIdx >= 0) store.model.exits[eIdx] = target;
          else store.model.exits.push(target);
          if (!store.desktop.preferences.listener_id) {
            store.desktop.preferences.listener_id = nextListener.id;
            store.desktop.preferences.exit_id = target.id;
          }
          recomputeHealth();
          notifyStore();
          return RELOADED_OK;
        }
        case "save_listener": {
          const l = args.l as Listener;
          const idx = store.model.listeners.findIndex((x) => x.id === l.id);
          if (idx >= 0) store.model.listeners[idx] = l;
          else store.model.listeners.push(l);
          recomputeHealth();
          notifyStore();
          return RELOADED_OK;
        }
        case "delete_listener": {
          const id = args.id as string;
          store.model.listeners = store.model.listeners.filter((x) => x.id !== id);
          if (store.desktop.preferences.listener_id === id) {
            const fallback = store.model.listeners.find((x) => !x.hidden);
            store.desktop.preferences.listener_id = fallback?.id ?? null;
          }
          recomputeHealth();
          notifyStore();
          return RELOADED_OK;
        }
        case "save_exit": {
          const e = args.e as Exit;
          const idx = store.model.exits.findIndex((x) => x.id === e.id);
          if (idx >= 0) store.model.exits[idx] = e;
          else store.model.exits.push(e);
          notifyStore();
          return RELOADED_OK;
        }
        case "select_group_member": {
          await sleep(160);
          const exitId = (args.exit ?? args.exitId) as string;
          const exit = store.model.exits.find((x) => x.id === exitId);
          if (exit && typeof exit.kind === "object" && "Group" in exit.kind) {
            exit.kind.Group.selected = args.member as NodeRef;
          }
          notifyStore();
          return RELOADED_OK;
        }
        case "list_running_processes":
          return [
            { pid: 14820, name: "chrome.exe", exe_path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" },
            { pid: 16204, name: "Code.exe", exe_path: "C:\\Users\\Q\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe" },
            { pid: 18912, name: "Cursor.exe", exe_path: "C:\\Users\\Q\\AppData\\Local\\Programs\\cursor\\Cursor.exe" },
            { pid: 22100, name: "Telegram.exe", exe_path: "C:\\Users\\Q\\AppData\\Roaming\\Telegram Desktop\\Telegram.exe" },
            { pid: 24508, name: "Discord.exe", exe_path: "C:\\Users\\Q\\AppData\\Local\\Discord\\app-1.0.9168\\Discord.exe" },
            { pid: 9932, name: "git.exe", exe_path: "C:\\Program Files\\Git\\mingw64\\bin\\git.exe" },
            { pid: 11208, name: "WeChat.exe", exe_path: "C:\\Program Files\\Tencent\\WeChat\\WeChat.exe" },
          ];
        case "ai_apps_list": {
          const manualRules = store.model.process_routing.rules.filter((r) => !r.ai_app);
          const views: AiAppView[] = EXTRA_APPS.map((app) => {
            const rule = store.model.process_routing.rules.find((r) => r.ai_app === app.id);
            const held: AiAppConflict[] = app.processes.flatMap((proc) => {
              const holder = manualRules.find((mr) =>
                mr.processes.some((p) => p.value.toLowerCase().endsWith(proc.toLowerCase())),
              );
              return holder
                ? [{ process: proc, rule_id: holder.id, rule_name: holder.name || holder.id, removes_rule: holder.processes.length === 1 }]
                : [];
            });
            return {
              id: app.id,
              name: app.name,
              icon: app.icon,
              download_url: app.download_url,
              installed: store.installedApps.has(app.id),
              running: store.runningApps.has(app.id),
              enabled: rule?.user_enabled ?? false,
              rule_id: rule?.id ?? null,
              node: rule?.node ?? null,
              held,
            };
          });
          return views;
        }
        case "ai_app_conflicts": {
          const appId = args.appId as string;
          const app = EXTRA_APPS.find((a) => a.id === appId);
          if (!app) return [];
          const conflicts: AiAppConflict[] = [];
          for (const mr of store.model.process_routing.rules.filter((r) => !r.ai_app)) {
            for (const p of mr.processes) {
              if (app.processes.some((ap) => p.value.toLowerCase().endsWith(ap.toLowerCase()))) {
                conflicts.push({
                  process: p.value,
                  rule_id: mr.id,
                  rule_name: mr.name || mr.id,
                  removes_rule: mr.processes.length === 1,
                });
              }
            }
          }
          return conflicts;
        }
        case "enable_ai_app": {
          await sleep(220);
          const appId = args.appId as string;
          const node = args.node as NodeRef;
          const app = EXTRA_APPS.find((a) => a.id === appId)!;
          store.model.process_routing.rules = store.model.process_routing.rules
            .map((mr) =>
              mr.ai_app
                ? mr
                : {
                    ...mr,
                    processes: mr.processes.filter(
                      (p) => !app.processes.some((ap) => p.value.toLowerCase().endsWith(ap.toLowerCase())),
                    ),
                  },
            )
            .filter((mr) => mr.ai_app || mr.processes.length > 0);
          const existing = store.model.process_routing.rules.find((r) => r.ai_app === appId);
          if (!existing) {
            store.model.process_routing.rules.push({
              id: `ai-${appId}`,
              name: app.name,
              processes: app.processes.map((v) => ({ kind: "Name" as const, value: v })),
              learned: [],
              node,
              interface: null,
              on_fault: "Block",
              reset_on_change: true,
              user_enabled: true,
              ai_app: appId,
            });
          } else {
            existing.user_enabled = true;
            existing.node = node;
            existing.processes = app.processes.map((v) => ({ kind: "Name" as const, value: v }));
          }
          syncHiddenRuleExits(store.model, store.status.delays);
          notifyStore();
          return null;
        }
        case "disable_ai_app": {
          await sleep(160);
          const r = store.model.process_routing.rules.find((x) => x.ai_app === args.appId);
          if (r) r.user_enabled = false;
          notifyStore();
          return null;
        }
        case "launch_ai_app": {
          await sleep(240);
          store.runningApps.add(args.appId as string);
          notifyStore();
          return "Launched";
        }
        case "test_ai_app_delay":
        case "measure_ai_app": {
          await sleep(320);
          const proxyName = (args.proxyName as string | undefined) ?? `__pr_exit_${args.appId}`;
          const res = { ms: 95 + Math.floor(Math.random() * 70), tested_at: nowSec(), error: null, stale: false };
          store.status.delays[proxyName] = res;
          notifyStore();
          return res;
        }
        case "change_process_node": {
          await sleep(180);
          const r = store.model.process_routing.rules.find((x) => x.id === args.id);
          if (r) {
            r.node = args.node as NodeRef;
            syncHiddenRuleExits(store.model, store.status.delays);
          }
          notifyStore();
          return null;
        }
        case "set_process_rule_enabled": {
          await sleep(140);
          const r = store.model.process_routing.rules.find((x) => x.id === args.id);
          if (r) r.user_enabled = Boolean(args.enabled);
          notifyStore();
          return null;
        }
        case "save_process_rule_confirmed": {
          await sleep(200);
          const rule = args.rule as ProcessRule;
          const idx = store.model.process_routing.rules.findIndex((x) => x.id === rule.id);
          if (idx >= 0) store.model.process_routing.rules[idx] = rule;
          else store.model.process_routing.rules.push(rule);
          syncHiddenRuleExits(store.model, store.status.delays);
          notifyStore();
          return RELOADED_OK;
        }
        case "delete_process_rule": {
          store.model.process_routing.rules = store.model.process_routing.rules.filter((x) => x.id !== args.id);
          notifyStore();
          return RELOADED_OK;
        }
        case "remove_learned_process_path": {
          const r = store.model.process_routing.rules.find((x) => x.id === args.id);
          if (r) r.learned = r.learned.filter((p) => p !== args.path);
          notifyStore();
          return null;
        }
        case "procroute_install":
        case "procroute_retry":
          await sleep(350);
          store.component = "Running";
          notifyStore();
          return null;
        case "procroute_cleanup":
          await sleep(250);
          return null;
        case "procroute_uninstall":
          await sleep(300);
          store.component = "NotInstalled";
          notifyStore();
          return null;
        case "set_exit_prompt":
          store.model.process_routing.exit_prompt = Boolean(args.enabled);
          notifyStore();
          return null;
        case "preview_subscription": {
          await sleep(420);
          const s = args.s as Subscription;
          if (/fail|timeout/i.test(s.url) || (store.scenario === "issues" && s.id === "sub-backup" && !s.fallback_listener)) {
            throw "连接超时：直连无法拉取该订阅，请尝试配置备用代理";
          }
          const existing = store.model.subscriptions.find((x) => x.id === s.id);
          const freshNodes: Subscription["nodes"] = existing
            ? [
                ...existing.nodes.slice(0, Math.max(1, existing.nodes.length - 1)),
                {
                  name: "新加坡 · 新增高速 03",
                  proxy_type: "vless",
                  server: "sg3.example.com",
                  raw: { name: "新加坡 · 新增高速 03", type: "vless" },
                },
              ]
            : [
                { name: "香港 · 极速 01", proxy_type: "vless", server: "hk1.example.com", raw: { name: "香港 · 极速 01", type: "vless" } },
                { name: "日本 · 东京 01", proxy_type: "ss", server: "jp1.example.com", raw: { name: "日本 · 东京 01", type: "ss" } },
                { name: "新加坡 · 01", proxy_type: "trojan", server: "sg1.example.com", raw: { name: "新加坡 · 01", type: "trojan" } },
                { name: "美国 · 硅谷 01", proxy_type: "vless", server: "us1.example.com", raw: { name: "美国 · 硅谷 01", type: "vless" } },
              ];
          const removed = existing ? existing.nodes.filter((o) => !freshNodes.some((f) => f.name === o.name)).map((o) => o.name) : [];
          const added = freshNodes.filter((f) => !existing?.nodes.some((o) => o.name === f.name)).map((f) => f.name);
          const preview: SubscriptionPreview = {
            subscription: {
              ...s,
              nodes: freshNodes,
              last_updated: nowSec(),
              last_result: { Ok: { node_count: freshNodes.length } },
              info: s.info ?? {
                last_success: nowSec(),
                history: [],
                usage: { upload: 4 * 1024 ** 3, download: 28 * 1024 ** 3, total: 200 * 1024 ** 3, expire: nowSec() + 30 * 86400 },
              },
            },
            base: existing?.id ?? "",
            added,
            removed,
            affected: [],
            skipped_tailscale: 0,
            via_proxy: Boolean(s.fallback_listener),
          };
          return preview;
        }
        case "commit_subscription_preview": {
          await sleep(220);
          const preview = args.preview as SubscriptionPreview;
          const idx = store.model.subscriptions.findIndex((x) => x.id === preview.subscription.id);
          if (idx >= 0) store.model.subscriptions[idx] = preview.subscription;
          else store.model.subscriptions.push(preview.subscription);
          for (const n of preview.subscription.nodes) {
            const key = `${preview.subscription.name}/${n.name}`;
            if (!store.status.delays[key]) {
              store.status.delays[key] = { ms: 38 + Math.floor(Math.random() * 65), tested_at: nowSec(), error: null, stale: false };
            }
          }
          notifyStore();
          return RELOADED_OK;
        }
        case "save_subscription": {
          await sleep(160);
          const sub = args.s as Subscription;
          const idx = store.model.subscriptions.findIndex((x) => x.id === sub.id);
          if (idx >= 0) store.model.subscriptions[idx] = sub;
          else store.model.subscriptions.push(sub);
          notifyStore();
          return RELOADED_OK;
        }
        case "delete_subscription_replacing": {
          await sleep(220);
          const id = args.id as string;
          const replacement = (args.replacement ?? null) as NodeRef | null;
          const prevModel = structuredClone(store.model);
          const sub = store.model.subscriptions.find((x) => x.id === id)!;
          store.model.subscriptions = store.model.subscriptions.filter((x) => x.id !== id);
          if (replacement && subscriptionUsages(prevModel, id).length) {
            for (const ex of store.model.exits) {
              if (typeof ex.kind === "object" && "Node" in ex.kind && "subscription_id" in ex.kind.Node.node && ex.kind.Node.node.subscription_id === id) {
                ex.kind.Node.node = replacement;
              }
            }
          }
          const token = crypto.randomUUID();
          store.deletedSubBackup = { token, sub, prevModel };
          notifyStore();
          return { token, outcome: RELOADED_OK };
        }
        case "restore_subscription": {
          await sleep(180);
          if (store.deletedSubBackup && store.deletedSubBackup.token === args.token) {
            store.model = store.deletedSubBackup.prevModel;
            store.deletedSubBackup = null;
          }
          notifyStore();
          return RELOADED_OK;
        }
        case "save_manual_node": {
          await sleep(180);
          const n = (args.n ?? args.node) as ManualNode;
          const idx = store.model.manual_nodes.findIndex((x) => x.id === n.id);
          if (idx >= 0) store.model.manual_nodes[idx] = n;
          else store.model.manual_nodes.push(n);
          store.status.delays[`手动/${n.name}`] = { ms: 48, tested_at: nowSec(), error: null, stale: false };
          notifyStore();
          return RELOADED_OK;
        }
        case "save_manual_nodes": {
          await sleep(220);
          const nodes = args.nodes as ManualNode[];
          store.model.manual_nodes.push(...nodes);
          notifyStore();
          return RELOADED_OK;
        }
        case "delete_manual_node": {
          const id = args.id as string;
          const targetKey = nodeKey({ manual_id: id });
          const used = store.model.exits.some(
            (e) => !e.hidden && typeof e.kind === "object" && "Node" in e.kind && nodeKey(e.kind.Node.node) === targetKey,
          );
          if (used) {
            const err: ValidationError[] = [{ DanglingRef: { what: "该手动节点仍被代理或分流规则引用" } }];
            throw err;
          }
          store.model.manual_nodes = store.model.manual_nodes.filter((x) => x.id !== id);
          notifyStore();
          return RELOADED_OK;
        }
        case "save_node_group": {
          await sleep(160);
          const g = (args.g ?? args.group) as NodeGroup;
          const idx = store.model.node_groups.findIndex((x) => x.id === g.id);
          if (idx >= 0) store.model.node_groups[idx] = g;
          else store.model.node_groups.push(g);
          notifyStore();
          return RELOADED_OK;
        }
        case "delete_node_group": {
          store.model.node_groups = store.model.node_groups.filter((x) => x.id !== args.id);
          notifyStore();
          return RELOADED_OK;
        }
        case "parse_share_link": {
          const link = String(args.text ?? "").trim();
          if (link.startsWith("vless://")) {
            return {
              raw: {
                name: "分享导入 · 东京 REALITY",
                type: "vless",
                server: "share-jp.example.com",
                port: 443,
                uuid: "5f6d1c6a-9a4e-4d1c-823a-1b4d8f20e901",
                network: "tcp",
                tls: true,
                udp: true,
                flow: "xtls-rprx-vision",
                servername: "www.apple.com",
                "client-fingerprint": "chrome",
                "reality-opts": {
                  "public-key": "mF0cW8rK5n2vJ9xP4qL7zB1dH6yT3wA8sE0uC2gI4oM",
                  "short-id": "1a2b",
                },
              },
              stripped: [],
            };
          }
          throw "请输入有效的 vless:// / ss:// / trojan:// 分享链接";
        }
        case "parse_proxy_yaml": {
          const text = String(args.text ?? "").trim();
          const nameMatch = text.match(/name:\s*([^\r\n]+)/);
          const typeMatch = text.match(/type:\s*([^\r\n]+)/);
          if (!typeMatch) throw "缺少 type 字段";
          return {
            raw: {
              name: nameMatch?.[1]?.trim().replace(/^["']|["']$/g, "") || "YAML 节点",
              type: typeMatch[1].trim(),
              server: "yaml.example.com",
              port: 443,
            },
            stripped: [],
          };
        }
        case "parse_proxy_yaml_batch": {
          const text = String(args.text ?? "").trim();
          if (!text) throw "请输入 YAML 内容";
          const items: ParsedProxy[] = [
            { raw: { name: "批量导入 · 香港 01", type: "ss", server: "hk1.example.com", port: 8388 }, stripped: [] },
            { raw: { name: "批量导入 · 新加坡 01", type: "trojan", server: "sg1.example.com", port: 443 }, stripped: [] },
          ];
          return items;
        }
        case "tailnet_peers": {
          const peers: TailnetPeer[] = [
            {
              host_name: "home-router",
              dns_name: "home-router.example.ts.net",
              ips: ["100.86.0.1"],
              online: true,
              exit_node_option: true,
            },
            {
              host_name: "office-gw",
              dns_name: "office-gw.example.ts.net",
              ips: ["100.86.0.2"],
              online: true,
              exit_node_option: true,
            },
          ];
          return peers;
        }
        case "retry_tailscale_exit_nodes":
          return RELOADED_OK;
        default:
          if (command.startsWith("plugin:")) return null;
          console.warn("[Prototype Mock] Unhandled command:", command, args);
          return null;
      }
    },
    { shouldMockEvents: true },
  );
}
