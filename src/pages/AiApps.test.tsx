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
    aiAppSave: vi.fn(),
    aiAppReset: vi.fn(),
    aiAppAddCustom: vi.fn(),
    aiAppProbe: vi.fn(),
    aiAppRemove: vi.fn(),
    aiAppOpenLocation: vi.fn(),
    listRunningProcesses: vi.fn(),
    testDelays: vi.fn(),
  },
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { open as openFile } from "@tauri-apps/plugin-dialog";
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

  it("keeps a switched-on app that is no longer detected, so it can be turned off", async () => {
    renderPage([app({ id: "kiro", name: "Kiro", installed: false, enabled: true, target: manual, target_valid: true })]);
    const card = await screen.findByRole("button", { name: "Kiro 详情" });
    expect(within(card).getByText("未检测到该应用")).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("switch", { name: "代理 Kiro" }));
    await waitFor(() => expect(commands.aiAppSetEnabled).toHaveBeenCalledWith("kiro", false, null, []));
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

describe("AiAppDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function openDetails(a: AiAppView) {
    renderPage([a]);
    fireEvent.click(await screen.findByRole("button", { name: `${a.name} 详情` }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByText("高级选项"));
    return dialog;
  }

  const procInput = (d: HTMLElement) => within(d).getByRole("textbox", { name: "代理的进程" });
  const enter = (el: HTMLElement, v: string) => {
    fireEvent.change(el, { target: { value: v } });
    fireEvent.keyDown(el, { key: "Enter" });
  };

  it("saves edited processes, policy and a browsed location", async () => {
    vi.mocked(commands.aiAppSave).mockResolvedValue({ status: "ok", data: null });
    vi.mocked(openFile).mockResolvedValue("D:\\Claude\\claude.exe");
    const dialog = await openDetails(app());
    expect(within(dialog).getByText(/默认值来自远程清单/)).toBeInTheDocument();
    enter(procInput(dialog), "claude-helper.exe");
    fireEvent.click(within(dialog).getByRole("radio", { name: /阻断/ }));
    expect(within(dialog).getByText(/已修改内置设置/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "浏览…" }));
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "程序位置" })).toHaveValue("D:\\Claude\\claude.exe"));
    expect(openFile).toHaveBeenCalledWith({ filters: [{ name: "程序", extensions: ["exe"] }] });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(commands.aiAppSave).toHaveBeenCalledWith("claude", null, ["claude.exe", "claude-helper.exe"], "block", "D:\\Claude\\claude.exe"),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("已保存")).toBeInTheDocument();
  });

  it("reports a failing file dialog instead of dropping it", async () => {
    vi.mocked(openFile).mockRejectedValueOnce(new Error("对话框打不开"));
    const dialog = await openDetails(app());
    fireEvent.click(within(dialog).getByRole("button", { name: "浏览…" }));
    expect(await screen.findByText("对话框打不开")).toBeInTheDocument();
  });

  it("names a renamed custom app by its new name after saving", async () => {
    vi.mocked(commands.aiAppSave).mockResolvedValue({ status: "ok", data: null });
    const dialog = await openDetails(app({ id: "custom-1", name: "旧名", custom: true, enabled: true, target: manual, target_valid: true }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "名称" }), { target: { value: " 新名 " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await screen.findByText("已保存，「新名」的新规则已生效")).toBeInTheDocument();
  });

  it("rejects non-exe and duplicate processes and an empty list", async () => {
    const dialog = await openDetails(app());
    enter(procInput(dialog), "claude");
    expect(within(dialog).getByText("claude 不是 .exe 程序")).toBeInTheDocument();
    enter(procInput(dialog), "Claude.exe");
    expect(within(dialog).getByText("Claude.exe 已经在列表里")).toBeInTheDocument();
    fireEvent.change(procInput(dialog), { target: { value: "" } });
    fireEvent.keyDown(procInput(dialog), { key: "Backspace" });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(within(dialog).getByText("至少保留一个进程")).toBeInTheDocument();
    expect(commands.aiAppSave).not.toHaveBeenCalled();
  });

  it("restores the catalog defaults through aiAppReset", async () => {
    vi.mocked(commands.aiAppReset).mockResolvedValue({ status: "ok", data: null });
    const dialog = await openDetails(
      app({ processes: ["claude.exe", "x.exe"], processes_customized: true, on_node_failure: "block", failure_customized: true }),
    );
    expect(within(dialog).getByText(/已修改$/)).toBeInTheDocument();
    expect(within(dialog).getByRole("radio", { name: /直连（默认）/ })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "恢复默认" }));
    await waitFor(() => expect(commands.aiAppReset).toHaveBeenCalledWith("claude"));
    await waitFor(() => expect(within(dialog).queryByText(/已修改内置设置/)).not.toBeInTheDocument());
    expect(within(dialog).getByRole("radio", { name: /直连/ })).toBeChecked();
  });

  it("removes a custom app after confirmation", async () => {
    vi.mocked(commands.aiAppRemove).mockResolvedValue({ status: "ok", data: null });
    renderPage([app({ id: "c1", name: "Ollama", custom: true, default_processes: [], location_manual: true })]);
    fireEvent.click(await screen.findByRole("button", { name: "Ollama 详情" }));
    fireEvent.click(await screen.findByRole("button", { name: "从列表移除" }));
    expect(await screen.findByText("从列表移除「Ollama」？")).toBeInTheDocument();
    expect(screen.getByText("之后可以通过「添加应用」重新添加。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "移除" }));
    await waitFor(() => expect(commands.aiAppRemove).toHaveBeenCalledWith("c1"));
  });

  it("hides 从列表移除 for an auto-detected built-in app", async () => {
    await openDetails(app());
    expect(screen.queryByRole("button", { name: "从列表移除" })).not.toBeInTheDocument();
    expect(screen.getByText("自动检测到。装在其他位置时可以手动指定。")).toBeInTheDocument();
  });
});

describe("AddAiAppDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(commands.listRunningProcesses).mockResolvedValue([
      { pid: 1, name: "claude.exe", exe_path: "C:\\Claude\\claude.exe" },
      { pid: 2, name: "Kimi.exe", exe_path: "C:\\Kimi\\Kimi.exe" },
    ]);
  });

  async function openAdd(apps: AiAppView[]) {
    renderPage(apps);
    await screen.findByRole("button", { name: "Claude 详情" });
    fireEvent.click(screen.getByRole("button", { name: "添加应用" }));
    return screen.findByRole("dialog");
  }

  it("adds a program picked with the file dialog", async () => {
    vi.mocked(openFile).mockResolvedValue("D:\\Ollama\\ollama app.exe");
    vi.mocked(commands.aiAppProbe).mockResolvedValue({ status: "ok", data: { name: "ollama app", icon: null, processes: ["ollama app.exe"] } });
    vi.mocked(commands.aiAppAddCustom).mockResolvedValue({ status: "ok", data: "custom-1" });
    const dialog = await openAdd([app()]);
    // Running processes already owned by a listed app are not offered.
    expect(await within(dialog).findByText("Kimi.exe")).toBeInTheDocument();
    expect(within(dialog).queryByText("claude.exe")).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: /选择程序（\.exe）/ }));
    await waitFor(() => expect(commands.aiAppProbe).toHaveBeenCalledWith("D:\\Ollama\\ollama app.exe"));
    const name = await within(dialog).findByRole("textbox", { name: "名称" });
    expect(name).toHaveValue("ollama app");
    fireEvent.change(name, { target: { value: "Ollama" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "添加" }));
    await waitFor(() => expect(commands.aiAppAddCustom).toHaveBeenCalledWith("D:\\Ollama\\ollama app.exe", "Ollama", ["ollama app.exe"]));
    expect(await screen.findByText("已添加「Ollama」，打开开关即可代理")).toBeInTheDocument();
  });

  it("offers no built-in tab when every built-in app is detected", async () => {
    const dialog = await openAdd([app()]);
    expect(await within(dialog).findByText("Kimi.exe")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "指定内置应用位置" })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "添加其他程序" })).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /选择程序（\.exe）/ })).toBeInTheDocument();
  });

  it("sets the location of an undetected built-in app", async () => {
    vi.mocked(openFile).mockResolvedValue("D:\\Apps\\Kiro\\Kiro.exe");
    vi.mocked(commands.aiAppSave).mockResolvedValue({ status: "ok", data: null });
    const kiro = app({
      id: "kiro", name: "Kiro", installed: false, processes: ["Kiro.exe"], default_processes: ["Kiro.exe"],
      default_on_node_failure: "block", location: null,
    });
    const dialog = await openAdd([app(), kiro]);
    fireEvent.click(within(dialog).getByRole("button", { name: "指定内置应用位置" }));
    const add = within(dialog).getByRole("button", { name: "添加" });
    expect(add).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: /Kiro/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "浏览…" }));
    await waitFor(() => expect(add).toBeEnabled());
    fireEvent.click(add);
    await waitFor(() => expect(commands.aiAppSave).toHaveBeenCalledWith("kiro", null, ["Kiro.exe"], "block", "D:\\Apps\\Kiro\\Kiro.exe"));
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
