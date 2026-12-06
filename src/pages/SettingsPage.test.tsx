import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Model, RuntimeStatus } from "../bindings";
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
    auto_connect: false,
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

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ApplyResultProvider>
        <MemoryRouter>
          <div id="routa-portal-root" />
          <SettingsPage />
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
      if (cmd === "set_system_proxy_port") throw "端口 7999 已被占用";
      return structuredClone(DESKTOP);
    });
    renderPage();
    const input = await screen.findByLabelText("系统代理端口");
    await waitFor(() => expect(input).toHaveValue("7881"));
    fireEvent.change(input, { target: { value: "7999" } });
    fireEvent.blur(input);
    await waitFor(() => expect(input).toHaveValue("7881"));
  });
});