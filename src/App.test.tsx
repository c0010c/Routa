import { render, screen, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import type { DesktopState } from "./api/desktop";
import pkg from "../package.json";
import App from "./App";

vi.mock("./api/events", () => ({ useRuntimeEvents: () => {} }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(),
}));
vi.mock("./bindings", () => ({
  commands: {
    getModel: () => new Promise(() => {}),
    getStatus: () => new Promise(() => {}),
    updateStatus: () => new Promise(() => {}),
  },
}));

const desktop: DesktopState = {
  preferences: {
    mode: "Full",
    listener_id: null,
    exit_id: null,
    system_listener_id: null,
    capture_mode: "System",
    auto_connect: false,
    close_to_tray: true,
    taskbar_status: { enabled: true, mode: "Rotate", traffic: "Values" },
    managed_rules: [],
    selected_apps: [],
    skip_app_reset_prompt: false,
  },
  connection: null,
  requested: null,
  error: null,
  is_admin: false,
  system_listener_id: null,
  taskbar_status_supported: true,
};

beforeEach(() => {
  vi.mocked(invoke).mockResolvedValue(structuredClone(desktop));
  window.location.hash = "#/";
  Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: 1200 });
});

describe("App", () => {
  it("renders the grouped navigation items in the new AppShell", async () => {
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "主导航" });
    const labels = within(nav)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(labels).toEqual([
      "概览",
      "代理",
      "应用",
      "进程分流",
      "订阅",
      "节点",
      "连接",
      "日志",
      "设置",
    ]);
  });

  it("shows the brand lockup in titlebar and version in sidebar", async () => {
    render(<App />);
    await screen.findByRole("navigation", { name: "主导航" });
    expect(screen.getByRole("img", { name: "Routa" })).toBeInTheDocument();
    expect(screen.getByText(`v${pkg.version}`)).toBeInTheDocument();
  });

  it("marks only the current page as aria-current=page", async () => {
    window.location.hash = "#/";
    render(<App />);
    const buttons = within(
      await screen.findByRole("navigation", { name: "主导航" }),
    ).getAllByRole("button");
    const selected = buttons
      .filter((b) => b.getAttribute("aria-current") === "page")
      .map((b) => b.textContent);
    expect(selected).toEqual(["概览"]);
  });

  it("ignores legacy mode=null and enters the unified workspace directly", async () => {
    const legacy = structuredClone(desktop);
    legacy.preferences.mode = null;
    vi.mocked(invoke).mockResolvedValue(legacy);
    render(<App />);
    expect(await screen.findByRole("navigation", { name: "主导航" })).toBeInTheDocument();
    expect(screen.queryByText("先选一种使用方式")).not.toBeInTheDocument();
  });
});
