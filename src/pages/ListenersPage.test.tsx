import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Model, RuntimeStatus } from "../bindings";
import { ApplyResultProvider } from "../components/ApplyResultSnackbar";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false, invoke: vi.fn() }));
vi.mock("../bindings", () => ({
  commands: { getModel: vi.fn(), getStatus: vi.fn(), testDelays: vi.fn() },
}));

import { commands } from "../bindings";
import { ListenersPage } from "./ListenersPage";

const base = { listen: "127.0.0.1", auth: null, user_enabled: true, routing: null };
const MODEL = {
  subscriptions: [],
  manual_nodes: [],
  node_groups: [],
  exits: [{ id: "e1", name: "直连出口", interface: null, kind: "Direct" }],
  listeners: [
    { ...base, id: "sys", name: "系统代理", listener_type: "Mixed", port: 7881, exit: "e1", managed: { mode: "Rule" } },
    { ...base, id: "u1", name: "日常混合", listener_type: "Mixed", port: 7882, exit: "e1", managed: null },
    { ...base, id: "u2", name: "失效出口", listener_type: "Mixed", port: 7883, exit: "gone", managed: null },
  ],
  settings: {},
  process_routing: { exit_prompt: true, rules: [] },
} as unknown as Model;
const STATUS = {
  core: "Running",
  delays: {},
  interfaces: [],
  failed_listeners: [],
  effective_listeners: ["sys", "u1", "u2"],
  monitor: { targets: [], running: false, last_probe_at: null },
} as unknown as RuntimeStatus;

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ApplyResultProvider>
        <MemoryRouter>
          <div id="routa-portal-root" />
          <ListenersPage />
        </MemoryRouter>
      </ApplyResultProvider>
    </QueryClientProvider>,
  );
}

describe("ListenersPage managed system proxy", () => {
  beforeAll(() => {
    HTMLElement.prototype.scrollIntoView ??= vi.fn();
  });
  beforeEach(() => {
    vi.mocked(commands.getModel).mockResolvedValue(MODEL);
    vi.mocked(commands.getStatus).mockResolvedValue(STATUS);
  });

  it("hides the managed listener and excludes it from the counts", async () => {
    renderPage();
    expect(await screen.findByText("日常混合")).toBeInTheDocument();
    expect(screen.queryByText("系统代理")).toBeNull();
    expect(screen.queryByText("设为系统代理")).toBeNull();
    expect(screen.getByText("1 / 2 运行中")).toBeInTheDocument();
  });

  it("marks a listener whose exit no longer exists as not running", async () => {
    renderPage();
    await screen.findByText("失效出口");
    expect(screen.getAllByText("出口已失效，未启用")).toHaveLength(1);
    expect(screen.getAllByText("直连")).toHaveLength(1);
    expect(screen.getAllByText("未设置")).toHaveLength(1);
  });

  it("rejects a port taken by the system proxy", async () => {
    renderPage();
    await screen.findByText("日常混合");
    fireEvent.click(screen.getByRole("button", { name: /新增代理/ }));
    fireEvent.change(await screen.findByPlaceholderText("例如：日常混合"), { target: { value: "新代理" } });
    fireEvent.change(screen.getByDisplayValue("7884"), { target: { value: "7881" } });
    expect(screen.getByDisplayValue("7881")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByText("端口 7881 已被系统代理占用")).toBeInTheDocument());
  });

  it("filters listeners by bound exit node label and resets cleanly via FilterBar", async () => {
    renderPage();
    await screen.findByText("日常混合");

    const searchInput = screen.getByPlaceholderText(/搜索/);
    fireEvent.change(searchInput, { target: { value: "直连" } });

    await waitFor(() => {
      expect(screen.getByText("日常混合")).toBeInTheDocument();
      expect(screen.queryByText("失效出口")).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: "重置" }));
    await waitFor(() => {
      expect(screen.getByText("失效出口")).toBeInTheDocument();
    });
  });
});