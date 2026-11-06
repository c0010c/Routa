import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { AiAppView, Model, ProcRouteStatus, RuntimeStatus } from "../bindings";

vi.mock("../bindings", () => ({
  commands: {
    getModel: vi.fn(),
    getStatus: vi.fn(),
    procrouteStatus: vi.fn(),
    procrouteInstall: vi.fn(),
    procrouteRetry: vi.fn(),
    saveProcessRoutingSettings: vi.fn(),
    aiAppsList: vi.fn(),
    aiAppSetEnabled: vi.fn(),
    aiAppSetTarget: vi.fn(),
    aiAppLaunch: vi.fn(),
    testDelays: vi.fn(),
  },
}));

import { commands } from "../bindings";
import { ApplyResultProvider } from "../components/ApplyResultSnackbar";
import { AiAppsPage } from "./AiApps";
import { AppCard } from "./ai/AppCard";

const model: Model = {
  subscriptions: [
    {
      id: "s1", name: "机场A", url: "u", update_interval_mins: null, fallback_exit: null,
      nodes: [{ name: "香港01", proxy_type: "vmess", raw: {} }], last_result: null,
    } as unknown as Model["subscriptions"][number],
  ],
  exits: [],
  listeners: [],
  settings: { autostart: false, core_path: null, controller_port: 19097, delay_test_interval_mins: 10, delay_test_url: "u" },
  manual_nodes: [{ id: "m1", name: "我的节点", groups: [], kind: { Proxy: { raw: { type: "ss" } } } } as unknown as Model["manual_nodes"][number]],
  node_groups: [],
  process_routing: { enabled: true, on_routa_exit: "Block", rules: [] },
  ai_apps: { apps: [] },
};

const procStatus: ProcRouteStatus = {
  component: "Running", actions: {}, last_interruption: null, conflicts: [], apply_errors: [], truncated_flows: false,
};

const runtime = {
  core: "Running", last_apply: null, health: { exits: {}, listeners: {} }, delays: {}, traffic: null, interfaces: [],
  failed_listeners: [], effective_listeners: [], startup_error: null, save_error: null, tailscale: {},
  tailscale_exit_errors: {}, tailscale_exit_retrying: {}, core_stop_reason: null, core_recovering: false,
} as unknown as RuntimeStatus;

const manual = { Node: { node: { manual_id: "m1" } } } as const;

const app = (o: Partial<AiAppView> = {}): AiAppView => ({
  id: "claude", name: "Claude", description: "AI 助手", icon: null, processes: ["claude.exe"],
  default_processes: ["claude.exe"], processes_customized: false, on_node_failure: "direct", default_on_node_failure: "direct",
  failure_customized: false, custom: false, installed: true, location: "C:\\Claude", location_manual: false,
  running: false, enabled: false, target: null, target_valid: false, launchable: true, ...o,
});

function renderPage(apps: AiAppView[], status: ProcRouteStatus = procStatus) {
  vi.mocked(commands.getModel).mockResolvedValue(model);
  vi.mocked(commands.getStatus).mockResolvedValue(runtime);
  vi.mocked(commands.procrouteStatus).mockResolvedValue(status);
  vi.mocked(commands.aiAppsList).mockResolvedValue(apps);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ApplyResultProvider>
        <MemoryRouter>
          <AiAppsPage />
        </MemoryRouter>
      </ApplyResultProvider>
    </QueryClientProvider>,
  );
}

describe("AiAppsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it("lists installed apps as cards and hides uninstalled ones", async () => {
    renderPage([app(), app({ id: "kiro", name: "Kiro", installed: false })]);
    expect(await screen.findByRole("button", { name: "Claude 详情" })).toBeInTheDocument();
    expect(screen.getByText("选择节点")).toBeInTheDocument();
    expect(screen.queryByText("Kiro")).not.toBeInTheDocument();
  });

  it("asks for a node when turning on an app without one, then enables it with that target", async () => {
    vi.mocked(commands.aiAppSetEnabled).mockResolvedValue({ status: "ok", data: null });
    renderPage([app({ id: "cursor", name: "Cursor" })]);
    fireEvent.click(await screen.findByRole("switch", { name: "代理 Cursor" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("为「Cursor」选择节点")).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", { name: "开启代理" });
    expect(confirm).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("radio", { name: "香港01 · 机场A" }));
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(commands.aiAppSetEnabled).toHaveBeenCalledWith("cursor", true, { Node: { node: { subscription_id: "s1", name: "香港01" } } }, []),
    );
    expect(await screen.findByText("已开启「Cursor」的代理")).toBeInTheDocument();
    expect(commands.aiAppLaunch).not.toHaveBeenCalled();
  });

  it("shows the conflict dialog and retries with the rule disabled", async () => {
    vi.mocked(commands.aiAppSetEnabled)
      .mockResolvedValueOnce({
        status: "error",
        error: { Conflict: { rules: [{ rule_id: "r1", rule_name: "开发工具", processes: ["Code.exe"], others: ["git.exe", "node.exe"] }] } },
      })
      .mockResolvedValueOnce({ status: "ok", data: null });
    renderPage([app({ id: "vscode", name: "VS Code", processes: ["Code.exe"], target: manual, target_valid: true })]);
    fireEvent.click(await screen.findByRole("switch", { name: "代理 VS Code" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Code.exe 已在其他规则中")).toBeInTheDocument();
    expect(within(dialog).getByText(/该规则里的 git\.exe、node\.exe 也会停止分流/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "禁用该规则并开启" }));
    await waitFor(() => expect(commands.aiAppSetEnabled).toHaveBeenLastCalledWith("vscode", true, null, ["r1"]));
    expect(commands.aiAppSetEnabled).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("已禁用规则「开发工具」，已开启「VS Code」的代理")).toBeInTheDocument();
  });

  it("launches only after enabling succeeds", async () => {
    vi.mocked(commands.aiAppSetEnabled).mockResolvedValueOnce({ status: "ok", data: null });
    vi.mocked(commands.aiAppLaunch).mockResolvedValue({ status: "ok", data: "Launched" });
    renderPage([app({ target: manual, target_valid: true })]);
    fireEvent.click(await screen.findByRole("button", { name: "启动 Claude" }));
    expect(await screen.findByText("已开启代理（我的节点）并启动「Claude」")).toBeInTheDocument();
    expect(commands.aiAppSetEnabled).toHaveBeenCalledWith("claude", true, null, []);
    expect(vi.mocked(commands.aiAppSetEnabled).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(commands.aiAppLaunch).mock.invocationCallOrder[0],
    );

    vi.mocked(commands.aiAppLaunch).mockClear();
    vi.mocked(commands.aiAppSetEnabled).mockResolvedValueOnce({ status: "error", error: { Invalid: { message: "没有可用的内部端口" } } });
    fireEvent.click(screen.getByRole("button", { name: "启动 Claude" }));
    expect(await screen.findByText("没有可用的内部端口")).toBeInTheDocument();
    expect(commands.aiAppLaunch).not.toHaveBeenCalled();
  });

  it("shows 节点已失效，暂按直连 or 节点已失效，已阻断 by the app policy when its target is invalid", async () => {
    renderPage([
      app({ id: "a", name: "甲", enabled: true, target: manual, target_valid: false, on_node_failure: "direct" }),
      app({ id: "b", name: "乙", enabled: true, target: manual, target_valid: false, on_node_failure: "block" }),
    ]);
    const a = await screen.findByRole("button", { name: "甲 详情" });
    expect(within(a).getByText("节点已失效，暂按直连")).toBeInTheDocument();
    const b = screen.getByRole("button", { name: "乙 详情" });
    expect(within(b).getByText("节点已失效，已阻断")).toBeInTheDocument();
  });

  it("offers to install the component instead of launching when it is missing", async () => {
    vi.mocked(commands.procrouteInstall).mockResolvedValue({ status: "ok", data: null });
    renderPage([app({ target: manual, target_valid: true })], { ...procStatus, component: "NotInstalled" });
    fireEvent.click(await screen.findByRole("button", { name: "启动 Claude" }));
    expect(await screen.findByText("需要先安装分流组件，「Claude」才能走代理")).toBeInTheDocument();
    expect(commands.aiAppLaunch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "安装分流组件" }));
    await waitFor(() => expect(commands.procrouteInstall).toHaveBeenCalled());
    expect(commands.aiAppLaunch).not.toHaveBeenCalled();
  });

  it("keeps the switch on after enabling until the refreshed list arrives", async () => {
    vi.mocked(commands.aiAppSetEnabled).mockResolvedValue({ status: "ok", data: null });
    renderPage([app({ target: manual, target_valid: true })]);
    const sw = await screen.findByRole("switch", { name: "代理 Claude" });
    let finish: (apps: AiAppView[]) => void = () => {};
    vi.mocked(commands.aiAppsList).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(sw);
    await waitFor(() => expect(commands.aiAppSetEnabled).toHaveBeenCalled());
    await waitFor(() => expect(commands.aiAppsList).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("switch", { name: "代理 Claude" })).toBeChecked();
    expect(screen.queryByText("已开启「Claude」的代理")).not.toBeInTheDocument();
    finish([app({ target: manual, target_valid: true, enabled: true })]);
    expect(await screen.findByText("已开启「Claude」的代理")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "代理 Claude" })).toBeChecked();
  });

  it("shows an error with a retry instead of the empty state when the list fails to load", async () => {
    vi.mocked(commands.aiAppsList).mockRejectedValueOnce(new Error("读取失败"));
    renderPage([app()]);
    expect(await screen.findByText("读取 AI 应用失败：读取失败")).toBeInTheDocument();
    expect(screen.queryByText("没有找到已安装的 AI 应用")).not.toBeInTheDocument();
    vi.mocked(commands.aiAppsList).mockResolvedValue([app()]);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "Claude 详情" })).toBeInTheDocument();
  });
});

describe("AppCard", () => {
  it("does not open details when a disabled switch or launch icon is clicked", () => {
    const onOpen = vi.fn();
    render(
      <AppCard
        app={app({ launchable: false })}
        line={{ kind: "pending" }}
        tooltip=""
        busy={false}
        on
        onToggle={vi.fn()}
        onLaunch={vi.fn()}
        onPickNode={vi.fn()}
        onOpen={onOpen}
      />,
    );
    const launch = screen.getByRole("button", { name: "启动 Claude" });
    expect(launch).toBeDisabled();
    // A disabled ButtonBase has pointer-events: none, so real clicks land on its wrapper.
    fireEvent.click(launch.parentElement!);
    fireEvent.click(screen.getByRole("switch", { name: "代理 Claude" }).closest(".MuiSwitch-root")!);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.getByLabelText("找不到「Claude」的程序位置，点卡片指定")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Claude 详情" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
