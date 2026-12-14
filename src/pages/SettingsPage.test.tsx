import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Model, ProcRouteStatus, RuntimeStatus } from "../bindings";
import type { DesktopState } from "../api/desktop";
import { ApplyResultProvider } from "../components/ApplyResultSnackbar";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false, invoke: mockInvoke }));
vi.mock("../bindings", () => ({
  commands: {
    getModel: vi.fn(),
    getStatus: vi.fn(),
    procrouteStatus: vi.fn(),
    updateStatus: vi.fn(),
  },
}));

import { commands } from "../bindings";
import { DiagnosticsPage } from "./DiagnosticsPage";
import { SettingsPage } from "./SettingsPage";

const MODEL = {
  subscriptions: [],
  manual_nodes: [],
  node_groups: [],
  exits: [],
  listeners: [
    {
      id: "sys",
      name: "系统代理",
      listener_type: "Mixed",
      listen: "127.0.0.1",
      port: 7881,
      auth: null,
      exit: null,
      user_enabled: true,
      routing: { rules: [{ matcher: "DomainSuffix", value: "a.com", action: "Direct" }], unmatched: "Proxy" },
      managed: { mode: "Rule" },
    },
  ],
  settings: { controller_port: 9090, delay_test_url: "https://x.test", node_monitor: { enabled: false, members: [] } },
  process_routing: { exit_prompt: true, rules: [] },
} as unknown as Model;

const DESKTOP = {
  preferences: {
    listener_id: "sys",
    exit_id: null,
    capture_mode: "System",
    close_to_tray: true,
    taskbar_status: { enabled: true, mode: "Rotate", traffic: "Values" },
    skip_app_reset_prompt: false,
  },
  connection: null,
  requested: null,
  error: null,
  core_service_available: false,
  auto_tun: null,
  tun_block_reason: null,
  taskbar_status_supported: true,
} as unknown as DesktopState;

function renderPage(initialEntry = "/settings") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ApplyResultProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <div id="routa-portal-root" />
          <Routes>
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/diagnostics" element={<DiagnosticsPage />} />
          </Routes>
        </MemoryRouter>
      </ApplyResultProvider>
    </QueryClientProvider>,
  );
}

describe("SettingsPage system proxy section", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke.mockImplementation(async (cmd: string) =>
      cmd === "desktop_state" ? structuredClone(DESKTOP) : structuredClone(DESKTOP),
    );
    vi.mocked(commands.getModel).mockResolvedValue(MODEL);
    vi.mocked(commands.getStatus).mockResolvedValue({ core: "Running", monitor: { targets: [] } } as unknown as RuntimeStatus);
    vi.mocked(commands.procrouteStatus).mockResolvedValue({} as never);
    vi.mocked(commands.updateStatus).mockResolvedValue({} as never);
  });

  it("shows the port and rule count, and saves a new port on blur", async () => {
    renderPage();
    const input = await screen.findByLabelText("系统代理端口");
    await waitFor(() => expect(input).toHaveValue("7881"));
    expect(screen.getByText("1 条规则")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "7999" } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("set_system_proxy_port", { port: 7999 }),
    );
  });

  it("reverts the field when saving the port fails", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "set_system_proxy_port") throw { code: "InvalidPortRange" };
      return structuredClone(DESKTOP);
    });
    renderPage();
    const input = await screen.findByLabelText("系统代理端口");
    await waitFor(() => expect(input).toHaveValue("7881"));
    fireEvent.change(input, { target: { value: "7999" } });
    fireEvent.blur(input);
    await waitFor(() => expect(input).toHaveValue("7881"));
  });

  it("keeps TUN DNS mode and diagnostics service actions enabled when TUN/process routing are supported even if guard_state is Unsupported", async () => {
    const unixDesktop: DesktopState = {
      ...DESKTOP,
      platform: "linux",
      capabilities: {
        process_routing: true,
        tun: true,
        taskbar_status: false,
        tray_available: true,
        app_translocated: false,
      },
    };
    mockInvoke.mockResolvedValue(structuredClone(unixDesktop));
    vi.mocked(commands.getStatus).mockResolvedValue({
      core: "Running",
      monitor: { targets: [] },
      effective_listeners: ["sys"],
      failed_listeners: [],
      tun_mode: "Off",
      tun_route_warning: null,
    } as unknown as RuntimeStatus);
    vi.mocked(commands.procrouteStatus).mockResolvedValue({
      component: "Stopped",
      tun_ready: false,
      guard_state: "Unsupported",
      actions: {},
      interruption: null,
    } as unknown as ProcRouteStatus);

    const view = renderPage("/settings?tab=network");
    expect(await screen.findByText("TUN DNS 模式")).toBeInTheDocument();
    expect(screen.queryByText("清理残留规则")).toBeNull();
    view.unmount();

    renderPage("/diagnostics");
    expect(await screen.findByText("未发现冲突")).toBeInTheDocument();
    // Only the "系统级阻断" (guard) row shows "本平台不支持"; "TUN 路由冲突" no longer does.
    expect(screen.getAllByText("本平台不支持")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "启动组件" })).toBeInTheDocument();
  });
});