import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type {
  AppConflict,
  AppView,
  Model,
  NodeRef,
  ProcRouteStatus,
  RuntimeStatus,
} from "../bindings";
import type { DesktopState } from "../api/desktop";
import { ApplyResultProvider } from "../components/ApplyResultSnackbar";

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: mockInvoke,
}));

vi.mock("../bindings", () => ({
  commands: {
    getModel: vi.fn(),
    getStatus: vi.fn(),
    appsList: vi.fn(),
    procrouteStatus: vi.fn(),
    enableApp: vi.fn(),
    disableApp: vi.fn(),
    launchApp: vi.fn(),
    appConflicts: vi.fn(),
    testDelays: vi.fn(),
    coreStart: vi.fn(),
    coreStop: vi.fn(),
    coreRestart: vi.fn(),
    procrouteInstall: vi.fn(),
    procrouteRetry: vi.fn(),
    procrouteUninstall: vi.fn(),
    procrouteCleanup: vi.fn(),
    listRunningProcesses: vi.fn(),
    deleteOrHideApp: vi.fn(),
    restoreHiddenApp: vi.fn(),
    resetBuiltinApp: vi.fn(),
    saveAppConfig: vi.fn(),
    openAppDownload: vi.fn(),
    pickExeFile: vi.fn(),
    resolveProcessInput: vi.fn(),
  },
}));

import { commands } from "../bindings";
import { setDetectedPlatform } from "../lib/processRule";
import { layoutKey } from "./apps/layout";
import { AppsPage } from "./AppsPage";

const VALID_NODE: NodeRef = { manual_id: "m1" };
const INVALID_NODE: NodeRef = { manual_id: "missing-node" };

const BASE_MODEL = {
  subscriptions: [],
  manual_nodes: [
    {
      id: "m1",
      name: "香港 01",
      groups: [],
      kind: { Proxy: { raw: { type: "ss", name: "香港 01" } } },
    },
  ],
  node_groups: [],
  listeners: [],
  exits: [],
  settings: {
    controller_port: 9090,
    delay_test_url: "https://www.gstatic.com/generate_204",
    delay_test_timeout_ms: 5000,
    node_monitor: { enabled: false, members: [] },
  },
  process_routing: { exit_prompt: true, rules: [] },
} as unknown as Model;

const BASE_DESKTOP: DesktopState = {
  platform: "windows",
  capabilities: {
    process_routing: true,
    tun: true,
    guard: true,
    taskbar_status: true,
    tray_available: true,
    app_translocated: false,
  },
  preferences: {
    listener_id: null,
    exit_id: null,
    capture_mode: "System",
    close_to_tray: true,
    taskbar_status: { enabled: true, mode: "Rotate", traffic: "Values" },
    skip_app_reset_prompt: false,
    language: "Auto",
  },
  resolved_language: "ZhCn",
  connection: null,
  requested: null,
  error: null,
  core_service_available: false,
  auto_tun: null,
  tun_block_reason: null,
  taskbar_status_supported: true,
};

function makeApp(overrides: Partial<AppView> = {}): AppView {
  return {
    id: "claude",
    name: "Claude",
    icon: "",
    download_url: "https://claude.ai/download",
    installed: true,
    running: false,
    rule_id: null,
    enabled: false,
    node: null,
    target: null,
    held: [],
    source: "builtin",
    hidden: false,
    customized: false,
    can_launch: true,
    launch_path: "C:\\Apps\\Claude.exe",
    processes: ["claude.exe"],
    on_fault: "Block",
    reset_on_change: true,
    interface: null,
    ...overrides,
  };
}

function makeStatus(core: RuntimeStatus["core"] = "Running"): RuntimeStatus {
  return {
    core,
    core_version: "1.19.0",
    tun_mode: "Off",
    tun_app_count: 0,
    tun_route_warning: null,
    last_apply: null,
    health: { listeners: [], exits: [] },
    delays: {},
    traffic: null,
    interfaces: [],
    failed_listeners: [],
    effective_listeners: [],
    tun_ready: false,
    monitor: { targets: [], running: false, last_probe_at: null },
  } as unknown as RuntimeStatus;
}

function makeProcRoute(component: ProcRouteStatus["component"] = "Running"): ProcRouteStatus {
  return {
    component,
    tun_ready: component === "Running",
    guard_state: component === "Running" ? "Active" : "Inactive",
    actions: {},
    last_interruption: null,
    conflicts: [],
    apply_errors: [],
  };
}

function renderAppsPage(qc?: QueryClient) {
  const client =
    qc ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  return {
    qc: client,
    ...render(
      <QueryClientProvider client={client}>
        <ApplyResultProvider>
          <MemoryRouter initialEntries={["/apps"]}>
            <div id="routa-portal-root" />
            <Routes>
              <Route path="/apps" element={<AppsPage />} />
              <Route path="/diagnostics" element={<div>故障诊断页面</div>} />
            </Routes>
          </MemoryRouter>
        </ApplyResultProvider>
      </QueryClientProvider>,
    ),
  };
}

// PointerSensor keeps a document-level click guard for 50 ms, even after cancellation.
async function finishDrag(end: () => void) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    end();
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
  } finally {
    vi.useRealTimers();
  }
}

describe("AppsPage Scheme B launch semantics", () => {
  beforeAll(() => {
    HTMLElement.prototype.scrollIntoView ??= vi.fn();
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(0, 0, 0, 0);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke.mockResolvedValue(structuredClone(BASE_DESKTOP));
    vi.mocked(commands.getModel).mockResolvedValue(BASE_MODEL);
    vi.mocked(commands.getStatus).mockResolvedValue(makeStatus("Running"));
    vi.mocked(commands.procrouteStatus).mockResolvedValue(makeProcRoute("Running"));
    vi.mocked(commands.appsList).mockResolvedValue([]);
    vi.mocked(commands.appConflicts).mockResolvedValue({ status: "ok", data: [] });
    vi.mocked(commands.enableApp).mockResolvedValue({ status: "ok", data: null });
    vi.mocked(commands.disableApp).mockResolvedValue({ status: "ok", data: null });
    vi.mocked(commands.launchApp).mockResolvedValue({ status: "ok", data: "Launched" });
    vi.mocked(commands.testDelays).mockResolvedValue({
      status: "ok",
      data: [["手动/东京", { ms: 42, error: null, tested_at: 1000, stale: false }]],
    });
    vi.mocked(commands.coreStart).mockResolvedValue({ status: "ok", data: null });
    vi.mocked(commands.procrouteInstall).mockResolvedValue({ status: "ok", data: null });
    vi.mocked(commands.procrouteRetry).mockResolvedValue({ status: "ok", data: null });
    vi.mocked(commands.listRunningProcesses).mockResolvedValue([]);
  });

  it("saves a pointer drop after the target and restores it after reopening", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp(), makeApp({ id: "cursor", name: "Cursor" }),
    ]);
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.dataset.emptyArea === "pinned") return new DOMRect(10, 29, 580, 80);
      const grip = this.querySelector(".app-grip");
      if (grip && (this.classList.contains("app-tile") || this.parentElement?.classList.contains("app-tile"))) {
        return new DOMRect(grip.getAttribute("aria-label")?.includes("Cursor") ? 310 : 10, 110, 280, 150);
      }
      return new DOMRect(0, 0, 800, 600);
    });
    try {
      const first = renderAppsPage();
      const grip = await screen.findByLabelText("拖动 Claude 排序");
      fireEvent.pointerDown(grip, { isPrimary: true, button: 0, clientX: 24, clientY: 140 });
      const overlay = document.querySelector("[inert] .app-grip")?.closest("[inert]")?.parentElement;
      expect(overlay).toHaveStyle({ left: "10px", top: "110px" });
      fireEvent.pointerMove(document, { clientX: 27, clientY: 142 });
      expect(overlay?.style.transform).toContain("translate3d(3px, 2px, 0)");
      expect(screen.getByText("拖动到此处置顶")).not.toBeVisible();
      // Even the top few pixels of row one are reserved for sorting.
      fireEvent.pointerMove(document, { clientX: 520, clientY: 112 });
      expect(screen.getByText("拖动到此处置顶")).toBeVisible();
      expect(screen.queryByText("松开即可置顶")).not.toBeInTheDocument();
      await waitFor(() => expect(first.container.querySelector('.app-tile:last-child[data-moving="true"][data-slot="claude"]')).toBeTruthy());
      expect(localStorage.getItem(layoutKey)).toBeNull();
      await finishDrag(() => fireEvent.keyDown(document, { code: "Escape", key: "Escape" }));
      expect(first.container.querySelector(".app-tile")?.getAttribute("data-slot")).toBe("claude");
      expect(localStorage.getItem(layoutKey)).toBeNull();
      fireEvent.pointerDown(grip, { isPrimary: true, button: 0, clientX: 24, clientY: 140 });
      fireEvent.pointerMove(document, { clientX: 520, clientY: 112 });
      await finishDrag(() => fireEvent.pointerUp(document, { clientX: 520, clientY: 112 }));
      expect(JSON.parse(localStorage.getItem(layoutKey)!)).toEqual({ order: ["cursor", "claude"], pinned: [] });
      first.unmount();
      renderAppsPage();
      const [cursor] = await screen.findAllByLabelText(/^拖动 .* 排序$/);
      expect(cursor).toHaveAttribute("aria-label", "拖动 Cursor 排序");
      fireEvent.pointerDown(cursor, { isPrimary: true, button: 0, clientX: 24, clientY: 140 });
      fireEvent.pointerMove(document, { clientX: 45, clientY: 118 });
      const target = screen.getByText("拖动到此处置顶");
      expect(target).toBeVisible();
      expect(target.closest(".app-card-areas")).toBeNull();
      fireEvent.pointerMove(document, { clientX: 45, clientY: 68 });
      expect(screen.getByText("松开即可置顶")).toBeVisible();
      await finishDrag(() => fireEvent.pointerUp(document, { clientX: 45, clientY: 68 }));
      expect(await screen.findByText("已置顶")).toBeInTheDocument();
      expect(JSON.parse(localStorage.getItem(layoutKey)!)).toEqual({ order: ["cursor", "claude"], pinned: ["cursor"] });
      fireEvent.click(await screen.findByText("撤销"));
      expect(JSON.parse(localStorage.getItem(layoutKey)!)).toEqual({ order: ["cursor", "claude"], pinned: [] });
    } finally {
      rect.mockRestore();
      localStorage.removeItem(layoutKey);
    }
  });

  it("commits a drop on the new pinned row even when it overlaps the original order area", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([makeApp(), makeApp({ id: "cursor", name: "Cursor" })]);
    localStorage.setItem(layoutKey, JSON.stringify({ order: ["claude", "cursor"], pinned: ["claude"] }));
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.dataset.area === "pinned") {
        return new DOMRect(10, 100, 280, this.querySelectorAll("[data-slot]").length === 2 ? 342 : 180);
      }
      if (this.dataset.area === "order") return new DOMRect(10, 292, 280, 175);
      const slot = this.closest<HTMLElement>("[data-slot]");
      if (slot) return new DOMRect(10, slot.dataset.slot === "claude" ? 130 : 317, 280, 150);
      return new DOMRect(0, 0, 800, 600);
    });
    try {
      const view = renderAppsPage();
      const grip = await screen.findByLabelText("拖动 Cursor 排序");
      fireEvent.pointerDown(grip, { isPrimary: true, button: 0, clientX: 24, clientY: 350 });
      fireEvent.pointerMove(document, { clientX: 250, clientY: 180 });
      const preview = () => view.container.querySelector('[data-area="pinned"] [data-slot="cursor"]');
      expect(preview()).toBeTruthy();
      fireEvent.pointerMove(document, { clientX: 50, clientY: 360 });
      expect(preview()).toBeTruthy();
      await finishDrag(() => fireEvent.pointerUp(document, { clientX: 50, clientY: 360 }));
      expect(JSON.parse(localStorage.getItem(layoutKey)!).pinned).toEqual(["claude", "cursor"]);
    } finally {
      rect.mockRestore();
      localStorage.removeItem(layoutKey);
    }
  });

  it.each([
    { bottom: 600, unpins: true },
    { bottom: 300, unpins: false },
  ])("only accepts visible empty order drops at y=320 with viewport bottom $bottom", async ({ bottom, unpins }) => {
    vi.mocked(commands.appsList).mockResolvedValue([makeApp()]);
    localStorage.setItem(layoutKey, JSON.stringify({ order: ["claude"], pinned: ["claude"] }));
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.dataset.area === "pinned" || this.closest("[data-slot]")) return new DOMRect(10, 100, 280, 180);
      if (this.querySelector(":scope > .app-drop-empty, :scope > [data-area=order]")) return new DOMRect(10, 292, 280, 160);
      if (this.style.overflowY === "auto") return new DOMRect(0, 100, 800, bottom - 100);
      return new DOMRect(0, 0, 800, 600);
    });
    try {
      const view = renderAppsPage();
      const grip = await screen.findByLabelText("拖动 Claude 排序");
      fireEvent.pointerDown(grip, { isPrimary: true, button: 0, clientX: 24, clientY: 150 });
      expect(view.container.querySelector(".app-drop-empty")).toBeTruthy();
      fireEvent.pointerMove(document, { clientX: 50, clientY: 320 });
      const preview = view.container.querySelector('[data-area="order"] [data-slot="claude"]');
      await finishDrag(() => fireEvent.pointerUp(document, { clientX: 50, clientY: 320 }));
      expect(!!preview).toBe(unpins);
      expect(JSON.parse(localStorage.getItem(layoutKey)!)).toEqual({ order: ["claude"], pinned: unpins ? [] : ["claude"] });
      expect(!!view.container.querySelector('[data-area="pinned"]')).toBe(!unpins);
    } finally {
      rect.mockRestore();
      localStorage.removeItem(layoutKey);
    }
  });

  it.each([
    { key: "Enter", action: "置顶", area: "pinned" },
    { key: " ", action: "取消置顶", area: "order" },
  ])("restores keyboard focus to the relocated card after $action", async ({ key, action, area }) => {
    vi.mocked(commands.appsList).mockResolvedValue([makeApp(), makeApp({ id: "cursor", name: "Cursor" })]);
    const order = ["cursor", "claude"];
    localStorage.setItem(layoutKey, JSON.stringify({ order, pinned: area === "order" ? ["claude"] : [] }));
    try {
      const view = renderAppsPage();
      const trigger = await screen.findByRole("button", { name: "Claude 更多操作" });
      trigger.focus();
      fireEvent.keyDown(trigger, { key });
      const item = await screen.findByText(action);
      await waitFor(() => expect(item).toHaveFocus());
      fireEvent.keyDown(item, { key: "Enter" });
      const destination = view.container.querySelector<HTMLElement>(`[data-area="${area}"]`)!;
      const moved = within(destination).getByRole("button", { name: "Claude 更多操作" });
      expect(moved).not.toBe(trigger);
      await waitFor(() => expect(moved).toHaveFocus());
    } finally {
      localStorage.removeItem(layoutKey);
    }
  });

  it("moves cards using the keyboard menu without a second focusable drag button", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([makeApp(), makeApp({ id: "cursor", name: "Cursor" })]);
    try {
      renderAppsPage();
      const trigger = await screen.findByRole("button", { name: "Claude 更多操作" });
      const grip = screen.getByLabelText("拖动 Claude 排序");
      expect(grip.tabIndex).toBe(-1);
      expect(grip).not.toHaveAttribute("aria-describedby");
      trigger.focus();
      fireEvent.keyDown(trigger, { key: "Enter" });
      const later = await screen.findByText("后移");
      expect(screen.queryByText("前移")).toBeNull();
      await waitFor(() => expect(screen.getByText("置顶")).toHaveFocus());
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
      expect(later).toHaveFocus();
      fireEvent.keyDown(later, { key: "Enter" });
      expect(JSON.parse(localStorage.getItem(layoutKey)!)).toEqual({ order: ["cursor", "claude"], pinned: [] });
      await waitFor(() => expect(trigger).toHaveFocus());
    } finally {
      localStorage.removeItem(layoutKey);
    }
  });

  it("does not show an empty section when all pinned apps are hidden or uninstalled", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp(), makeApp({ id: "hidden", hidden: true }), makeApp({ id: "missing", installed: false }),
    ]);
    const saved = JSON.stringify({ order: ["claude", "hidden", "missing"], pinned: ["hidden", "missing"] });
    localStorage.setItem(layoutKey, saved);
    try {
      const view = renderAppsPage();
      const grip = await screen.findByLabelText("拖动 Claude 排序");
      fireEvent.pointerDown(grip, { isPrimary: true, button: 0, clientX: 24, clientY: 140 });
      expect(view.container.querySelector('[data-area="pinned"]')).toBeNull();
      await finishDrag(() => fireEvent.keyDown(document, { code: "Escape", key: "Escape" }));
      expect(localStorage.getItem(layoutKey)).toBe(saved);
    } finally {
      localStorage.removeItem(layoutKey);
    }
  });

  it("prioritizes the floating pin target over clipped cards after scrolling", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp(), makeApp({ id: "cursor", name: "Cursor" }),
    ]);
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.dataset.emptyArea === "pinned") return new DOMRect(10, 29, 580, 80);
      if (this.classList.contains("app-tile") || this.parentElement?.classList.contains("app-tile")) {
        const scroller = this.closest<HTMLElement>('[style*="overflow-y: auto"]');
        const y = this.querySelector('[aria-label="拖动 Claude 排序"]') ? 110 : 272;
        return new DOMRect(10, y - (scroller?.scrollTop ?? 0), 280, 150);
      }
      return new DOMRect(0, 0, 800, 600);
    });
    try {
      renderAppsPage();
      const grip = await screen.findByLabelText("拖动 Cursor 排序");
      const scroller = grip.closest<HTMLElement>('[style*="overflow-y: auto"]')!;
      scroller.scrollTop = 110;
      fireEvent.scroll(scroller);
      fireEvent.pointerDown(grip, { isPrimary: true, button: 0, clientX: 24, clientY: 192 });
      fireEvent.pointerMove(document, { clientX: 45, clientY: 68 });
      expect(screen.getByText("松开即可置顶")).toBeVisible();
      await finishDrag(() => fireEvent.pointerUp(document, { clientX: 45, clientY: 68 }));
      expect(JSON.parse(localStorage.getItem(layoutKey)!)).toEqual({ order: ["claude", "cursor"], pinned: ["cursor"] });
    } finally {
      rect.mockRestore();
      localStorage.removeItem(layoutKey);
    }
  });

  it("keeps the prior order and reports a failed pin when storage rejects the write", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([makeApp()]);
    renderAppsPage();
    fireEvent.click(await screen.findByRole("button", { name: "Claude 更多操作" }));
    const pin = await screen.findByText("置顶");
    const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    try {
      fireEvent.click(pin);
      expect(await screen.findByText("排序保存失败，已恢复原顺序")).toBeInTheDocument();
      expect(screen.queryByText("已置顶")).toBeNull();
      expect(localStorage.getItem(layoutKey)).toBeNull();
    } finally {
      storage.mockRestore();
    }
  });

  it("persists pins across remounts and restores the custom order on unpin", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp(), makeApp({ id: "cursor", name: "Cursor" }), makeApp({ id: "code", name: "Code" }),
    ]);
    localStorage.setItem(layoutKey, JSON.stringify({ order: ["code", "claude", "cursor"], pinned: [] }));
    const order = () => screen.getAllByLabelText(/^拖动 .* 排序$/).map(el => el.getAttribute("aria-label"));
    try {
      const first = renderAppsPage();
      fireEvent.click(await screen.findByRole("button", { name: "Claude 更多操作" }));
      fireEvent.click(await screen.findByText("置顶"), { detail: 1 });
      expect(await screen.findByText("已置顶")).toBeInTheDocument();
      await act(async () => { await new Promise(requestAnimationFrame); });
      expect(screen.getByRole("button", { name: "Claude 更多操作" })).not.toHaveFocus();
      first.unmount();
      renderAppsPage();
      await screen.findByText("已置顶");
      expect(order()).toEqual(["拖动 Claude 排序", "拖动 Code 排序", "拖动 Cursor 排序"]);
      fireEvent.click(screen.getByRole("button", { name: "Claude 更多操作" }));
      fireEvent.click(await screen.findByText("取消置顶"));
      await waitFor(() => expect(screen.queryByText("已置顶")).not.toBeInTheDocument());
      expect(order()).toEqual(["拖动 Code 排序", "拖动 Claude 排序", "拖动 Cursor 排序"]);
      expect(JSON.parse(localStorage.getItem(layoutKey)!)).toEqual({
        order: ["code", "claude", "cursor"], pinned: [],
      });
    } finally {
      localStorage.removeItem(layoutKey);
    }
  });

  it("enables a saved direct target from the card without selecting or probing a node", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([makeApp({ target: "Direct", on_fault: "Direct" })]);
    renderAppsPage();
    const toggle = await screen.findByLabelText("Claude 分流开关");
    fireEvent.click(toggle);
    await waitFor(() => expect(commands.enableApp).toHaveBeenCalledWith("claude", "Direct"));
    expect(commands.testDelays).not.toHaveBeenCalled();
  });

  it("edits an application fault policy and path process entries cleanly", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([makeApp({ target: { Node: VALID_NODE }, node: VALID_NODE })]);
    vi.mocked(commands.saveAppConfig).mockResolvedValue({ status: "ok", data: "claude" });
    renderAppsPage();
    fireEvent.click(await screen.findByRole("button", { name: "Claude 更多操作" }));
    fireEvent.click(await screen.findByText("编辑配置"));
    const dialog = await screen.findByRole("dialog");
    const procInput = within(dialog).getByPlaceholderText("输入进程名或完整路径，回车添加");
    fireEvent.change(procInput, { target: { value: "C:\\Apps\\helper.exe" } });
    fireEvent.click(within(dialog).getByText("高级选项"));
    expect(within(dialog).getByText("阻断联网")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByText("回退直连"));
    fireEvent.click(within(dialog).getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(commands.saveAppConfig).toHaveBeenCalledWith(expect.objectContaining({
      id: "claude",
      target: { Node: VALID_NODE },
      on_fault: "Direct",
      processes: ["claude.exe", "C:\\Apps\\helper.exe"],
    })));
    expect(commands.enableApp).not.toHaveBeenCalled();
  });

  it("hides the protection choice for app configurations when the platform lacks a guard", async () => {
    vi.mocked(commands.procrouteStatus).mockResolvedValue({ ...makeProcRoute(), guard_state: "Unsupported" });
    vi.mocked(commands.appsList).mockResolvedValue([makeApp({ node: VALID_NODE, target: { Node: VALID_NODE } })]);
    vi.mocked(commands.saveAppConfig).mockResolvedValue({ status: "ok", data: "claude" });
    renderAppsPage();
    fireEvent.click(await screen.findByRole("button", { name: "Claude 更多操作" }));
    fireEvent.click(await screen.findByText("编辑配置"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByText("高级选项"));
    expect(within(dialog).queryByText("阻断联网")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(commands.saveAppConfig).toHaveBeenCalledWith(expect.objectContaining({
      target: { Node: VALID_NODE }, on_fault: "Direct",
    })));
  });

  it("shows and clears a VPN route warning without changing application rules", async () => {
    const warning = {
      code: "TunRouteConflict" as const,
      params: { adapters: "Office VPN (10.0.0.2)" },
      detail: null,
      validation: [],
      exe_problem: null,
      causes: [],
    };
    const expectedText = "检测到其它 VPN 正在接管全局路由：Office VPN (10.0.0.2)";
    vi.mocked(commands.getStatus).mockResolvedValue({ ...makeStatus(), tun_mode: "Auto", tun_route_warning: warning });
    const { qc } = renderAppsPage();
    expect(await screen.findByText(expectedText)).toBeInTheDocument();
    act(() => { qc.setQueryData(["status"], { ...makeStatus(), tun_mode: "Auto" }); });
    await waitFor(() => expect(screen.queryByText(expectedText)).not.toBeInTheDocument());
    expect(commands.disableApp).not.toHaveBeenCalled();
  });

  it("preserves Direct semantics without shield or escape hatch", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp({ id: "direct-idle", name: "DirectIdle", on_fault: "Direct", enabled: false }),
      makeApp({
        id: "direct-on",
        name: "DirectOn",
        on_fault: "Direct",
        enabled: true,
        node: VALID_NODE,
      }),
      makeApp({
        id: "direct-run",
        name: "DirectRun",
        on_fault: "Direct",
        enabled: false,
        running: true,
      }),
    ]);

    renderAppsPage();

    expect(await screen.findByRole("button", { name: /直连启动/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /启动应用/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /切到前台/ })).toBeInTheDocument();
    expect(screen.queryByLabelText("已开启故障阻断保护")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /直连启动/ }));
    await waitFor(() => expect(commands.launchApp).toHaveBeenCalledWith("direct-idle"));
    expect(commands.enableApp).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "DirectIdle 更多操作" }));
    await waitFor(() => expect(screen.getByText("编辑配置")).toBeInTheDocument());
    expect(screen.queryByText("临时直连启动")).not.toBeInTheDocument();
  });

  it("renders Block CTA states, shield indicator, and conditional escape hatch", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp({ id: "b-nonode", name: "NoNodeApp", on_fault: "Block", node: null }),
      makeApp({ id: "b-badnode", name: "BadNodeApp", on_fault: "Block", node: INVALID_NODE }),
      makeApp({
        id: "b-off",
        name: "DisabledApp",
        on_fault: "Block",
        enabled: false,
        node: VALID_NODE,
      }),
      makeApp({
        id: "b-on",
        name: "EnabledApp",
        on_fault: "Block",
        enabled: true,
        node: VALID_NODE,
      }),
      makeApp({
        id: "b-run",
        name: "RunningApp",
        on_fault: "Block",
        enabled: true,
        running: true,
        node: VALID_NODE,
      }),
    ]);

    renderAppsPage();

    expect(await screen.findAllByRole("button", { name: /选节点并启动/ })).toHaveLength(2);
    expect(screen.getByRole("button", { name: /开代理并启动/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /启动应用/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /切到前台/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /直连启动/ })).not.toBeInTheDocument();
    expect(screen.getAllByLabelText("已开启故障阻断保护")).toHaveLength(5);

    // Enabled Block app should NOT expose 临时直连启动
    fireEvent.click(screen.getByRole("button", { name: "EnabledApp 更多操作" }));
    await waitFor(() => expect(screen.getByText("编辑配置")).toBeInTheDocument());
    expect(screen.queryByText("临时直连启动")).not.toBeInTheDocument();

    // Disabled & idle Block app exposes 临时直连启动 and launches without enabling proxy
    fireEvent.click(screen.getByRole("button", { name: "DisabledApp 更多操作" }));
    const escapeItem = await screen.findByText("临时直连启动");
    fireEvent.click(escapeItem);
    await waitFor(() => expect(commands.launchApp).toHaveBeenCalledWith("b-off"));
    expect(commands.enableApp).not.toHaveBeenCalled();
  });

  it("guides missing-node Block app through NodePickerModal -> enableApp -> launchApp", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp({ id: "claude", name: "Claude", on_fault: "Block", enabled: false, node: null }),
    ]);

    renderAppsPage();

    fireEvent.click(await screen.findByRole("button", { name: /选节点并启动/ }));
    expect(await screen.findByText("选择节点并启动 · Claude")).toBeInTheDocument();
    expect(screen.getByText("单击卡片将自动开启代理并启动应用")).toBeInTheDocument();

    const nodeOption = await screen.findByRole("option");
    fireEvent.click(nodeOption);

    await waitFor(() => expect(commands.enableApp).toHaveBeenCalledWith("claude", { Node: VALID_NODE }));
    await waitFor(() => expect(commands.launchApp).toHaveBeenCalledWith("claude"));
    expect(vi.mocked(commands.enableApp).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(commands.launchApp).mock.invocationCallOrder[0],
    );
  });

  it("shows 移交并启动 modal when Block app has rule conflicts before launching", async () => {
    const conflicts: AppConflict[] = [
      {
        rule_id: "manual-1",
        rule_name: "AI 手动规则",
        process: "claude.exe",
        removes_rule: true,
      },
    ];
    vi.mocked(commands.appConflicts).mockResolvedValue({ status: "ok", data: conflicts });
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp({
        id: "claude",
        name: "Claude",
        on_fault: "Block",
        enabled: true,
        rule_id: "app-claude",
        node: VALID_NODE,
        held: conflicts,
      }),
    ]);

    renderAppsPage();

    fireEvent.click(await screen.findByRole("button", { name: /启动应用/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("与进程分流规则冲突 · Claude")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "移交并启动" })).toBeInTheDocument();
    expect(commands.launchApp).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "移交并启动" }));
    await waitFor(() => expect(commands.enableApp).toHaveBeenCalledWith("claude", { Node: VALID_NODE }));
    await waitFor(() => expect(commands.launchApp).toHaveBeenCalledWith("claude"));
  });

  it("blocks launch via LaunchBlockedModal when core is stopped, fixes and auto-resumes", async () => {
    vi.mocked(commands.getStatus).mockResolvedValue(makeStatus("Stopped"));
    vi.mocked(commands.procrouteStatus).mockResolvedValue(makeProcRoute("Running"));
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp({
        id: "claude",
        name: "Claude",
        on_fault: "Block",
        enabled: false,
        node: VALID_NODE,
      }),
    ]);

    const { qc } = renderAppsPage();

    fireEvent.click(await screen.findByRole("button", { name: /开代理并启动/ }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeVisible();
    expect(dialog.closest(".semi-modal") ?? dialog).toHaveStyle({ height: "320px" });
    expect(within(dialog).getByText("代理未就绪 · Claude")).toBeInTheDocument();
    const fixBtn = within(dialog).getByRole("button", { name: "启动内核并启动应用" });
    expect(commands.launchApp).not.toHaveBeenCalled();

    // Update mocked status to Running when coreStart is triggered
    vi.mocked(commands.getStatus).mockResolvedValue(makeStatus("Running"));
    fireEvent.click(fixBtn);

    await waitFor(() => expect(commands.coreStart).toHaveBeenCalled());
    act(() => {
      qc.setQueryData(["status"], makeStatus("Running"));
    });

    await waitFor(() => expect(commands.enableApp).toHaveBeenCalledWith("claude", { Node: VALID_NODE }));
    await waitFor(() => expect(commands.launchApp).toHaveBeenCalledWith("claude"));
  });

  it("offers 修复组件并启动应用 or 恢复代理服务并启动 based on missing runtime pieces", async () => {
    vi.mocked(commands.getStatus).mockResolvedValue(makeStatus("Running"));
    vi.mocked(commands.procrouteStatus).mockResolvedValue(makeProcRoute("NotInstalled"));
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp({ id: "claude", name: "Claude", on_fault: "Block", enabled: false, node: VALID_NODE }),
    ]);

    const { qc } = renderAppsPage();
    fireEvent.click(await screen.findByRole("button", { name: /开代理并启动/ }));
    expect(await screen.findByRole("button", { name: "修复组件并启动应用" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    act(() => {
      qc.setQueryData(["status"], makeStatus("Stopped"));
      qc.setQueryData(["procroute"], makeProcRoute("Stopped"));
    });
    fireEvent.click(screen.getByRole("button", { name: /开代理并启动/ }));
    const restoreBtn = await screen.findByRole("button", { name: "恢复代理服务并启动" });
    vi.mocked(commands.getStatus).mockResolvedValue(makeStatus("Running"));
    vi.mocked(commands.procrouteStatus).mockResolvedValue(makeProcRoute("Running"));
    fireEvent.click(restoreBtn);

    await waitFor(() => {
      expect(commands.coreStart).toHaveBeenCalled();
      expect(commands.procrouteRetry).toHaveBeenCalled();
    });
  });

  it("offers 查看故障诊断 when component cannot be auto-fixed and cancels safely on UAC failure", async () => {
    vi.mocked(commands.getStatus).mockResolvedValue(makeStatus("Running"));
    vi.mocked(commands.procrouteStatus).mockResolvedValue(makeProcRoute("OwnedByOtherUser"));
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp({ id: "claude", name: "Claude", on_fault: "Block", enabled: false, node: VALID_NODE }),
    ]);

    const { qc } = renderAppsPage();
    fireEvent.click(await screen.findByRole("button", { name: /开代理并启动/ }));
    const diagBtn = await screen.findByRole("button", { name: "查看故障诊断" });
    fireEvent.click(diagBtn);
    expect(await screen.findByText("故障诊断页面")).toBeInTheDocument();

    // Verify UAC rejection on NotInstalled resets busy state and never launches
    vi.mocked(commands.procrouteInstall).mockResolvedValue({
      status: "error",
      error: {
        code: "UserCancelled",
        params: {},
        detail: null,
        validation: [],
        exe_problem: null,
        causes: [],
      },
    });
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.mocked(commands.procrouteStatus).mockResolvedValue(makeProcRoute("NotInstalled"));
    qc.clear();
    render(
      <QueryClientProvider client={qc2}>
        <ApplyResultProvider>
          <MemoryRouter initialEntries={["/apps"]}>
            <div id="routa-portal-root" />
            <Routes>
              <Route path="/apps" element={<AppsPage />} />
            </Routes>
          </MemoryRouter>
        </ApplyResultProvider>
      </QueryClientProvider>,
    );

    const launchBtn = await screen.findByRole("button", { name: /开代理并启动/ });
    fireEvent.click(launchBtn);
    fireEvent.click(await screen.findByRole("button", { name: "修复组件并启动应用" }));
    await waitFor(() => expect(commands.procrouteInstall).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: /开代理并启动/ })).toBeEnabled());
    expect(commands.enableApp).not.toHaveBeenCalled();
    expect(commands.launchApp).not.toHaveBeenCalled();
  });

  it("renders tiered status tags (代理中/直连中/未开启) with running text and omits source metadata", async () => {
    vi.mocked(commands.procrouteStatus).mockResolvedValue({
      ...makeProcRoute("Running"),
      actions: {
        "r-proxy": { action: "Proxy", reason: null, up_bps: 0, down_bps: 0 },
        "r-direct": { action: "Direct", reason: null, up_bps: 0, down_bps: 0 },
      },
    });
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp({
        id: "chrome",
        name: "Chrome Canary",
        source: "custom",
        enabled: true,
        running: true,
        rule_id: "r-proxy",
        node: VALID_NODE,
        target: { Node: VALID_NODE },
      }),
      makeApp({
        id: "wechat",
        name: "WeChat",
        source: "builtin",
        customized: true,
        enabled: true,
        running: false,
        rule_id: "r-direct",
        target: "Direct",
      }),
      makeApp({
        id: "claude",
        name: "Claude",
        source: "builtin",
        enabled: false,
        running: false,
      }),
    ]);

    renderAppsPage();

    expect(await screen.findByText("代理中")).toBeInTheDocument();
    expect(screen.getByText("直连中")).toBeInTheDocument();
    expect(screen.getByText("未开启")).toBeInTheDocument();
    expect(screen.getByText("运行中")).toBeInTheDocument();
    expect(screen.queryByText("已加速")).not.toBeInTheDocument();
    expect(screen.queryByText("内置预置")).not.toBeInTheDocument();
    expect(screen.queryByText("自定义")).not.toBeInTheDocument();
    expect(screen.queryByText("已修改")).not.toBeInTheDocument();
  });

  it("deduplicates nodes across enabled apps on 全部测速 and skips disabled apps", async () => {
    const NODE_SG: NodeRef = { manual_id: "m2" };
    const NODE_JP: NodeRef = { manual_id: "m3" };
    vi.mocked(commands.getModel).mockResolvedValue({
      ...BASE_MODEL,
      manual_nodes: [
        ...BASE_MODEL.manual_nodes,
        { id: "m2", name: "新加坡 02", groups: [], kind: { Proxy: { raw: { type: "ss", name: "新加坡 02" } } } },
        { id: "m3", name: "东京 03", groups: [], kind: { Proxy: { raw: { type: "ss", name: "东京 03" } } } },
      ],
    } as unknown as Model);

    // First verify 全部测速 is disabled when no apps have routing enabled
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp({ id: "chatgpt", name: "ChatGPT", enabled: false, node: VALID_NODE, target: { Node: VALID_NODE } }),
    ]);
    const { qc, unmount } = renderAppsPage();
    const initialBtn = await screen.findByRole("button", { name: /全部测速/ });
    await waitFor(() => expect(initialBtn).toBeDisabled());
    unmount();
    qc.clear();

    // Now render two enabled apps sharing 香港 01, one enabled app on 新加坡 02, and one disabled app on 东京 03
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp({ id: "chatgpt", name: "ChatGPT", enabled: true, node: VALID_NODE, target: { Node: VALID_NODE } }),
      makeApp({ id: "claude", name: "Claude", enabled: true, node: VALID_NODE, target: { Node: VALID_NODE } }),
      makeApp({ id: "chrome", name: "Chrome", enabled: true, node: NODE_SG, target: { Node: NODE_SG } }),
      makeApp({ id: "cursor", name: "Cursor", enabled: false, node: NODE_JP, target: { Node: NODE_JP } }),
    ]);

    let resolveBatch!: () => void;
    vi.mocked(commands.testDelays).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBatch = () =>
            resolve({
              status: "ok",
              data: [
                ["手动/香港 01", { ms: 105, error: null, tested_at: Math.floor(Date.now() / 1000) + 5, stale: false }],
                ["手动/新加坡 02", { ms: 210, error: null, tested_at: Math.floor(Date.now() / 1000) + 5, stale: false }],
              ],
            });
        }),
    );

    const { qc: qc2 } = renderAppsPage();
    await screen.findByText("ChatGPT");
    const testAllBtn = screen.getByRole("button", { name: /全部测速/ });
    await waitFor(() => expect(testAllBtn).toBeEnabled());

    fireEvent.click(testAllBtn);

    await waitFor(() => expect(commands.testDelays).toHaveBeenCalledTimes(1));
    expect(commands.testDelays).toHaveBeenCalledWith(["手动/香港 01", "手动/新加坡 02"]);

    const updatedStatus = {
      ...makeStatus("Running"),
      delays: {
        "手动/香港 01": { ms: 105, error: null, tested_at: Math.floor(Date.now() / 1000) + 5, stale: false },
        "手动/新加坡 02": { ms: 210, error: null, tested_at: Math.floor(Date.now() / 1000) + 5, stale: false },
      },
    };
    vi.mocked(commands.getStatus).mockResolvedValue(updatedStatus);
    await act(async () => {
      resolveBatch();
      qc2.setQueryData(["status"], updatedStatus);
    });

    await waitFor(() => expect(screen.getAllByText("105 ms")).toHaveLength(2));
    expect(screen.getByText("210 ms")).toBeInTheDocument();
  });

  it("shares pending state and single delay result across cards bound to the same node", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp({ id: "chatgpt", name: "ChatGPT", enabled: false, node: VALID_NODE, target: { Node: VALID_NODE } }),
      makeApp({ id: "claude", name: "Claude", enabled: true, node: VALID_NODE, target: { Node: VALID_NODE } }),
    ]);

    let resolveProbe!: () => void;
    vi.mocked(commands.testDelays).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveProbe = () =>
            resolve({
              status: "ok",
              data: [["手动/香港 01", { ms: 88, error: null, tested_at: Math.floor(Date.now() / 1000) + 5, stale: false }]],
            });
        }),
    );

    const { qc } = renderAppsPage();
    const chatgptBadge = await screen.findByRole("button", { name: /重新测量 ChatGPT 延迟/ });
    expect(screen.getByRole("button", { name: /重新测量 Claude 延迟/ })).toBeEnabled();

    fireEvent.click(chatgptBadge);

    await waitFor(() => expect(commands.testDelays).toHaveBeenCalledTimes(1));
    expect(commands.testDelays).toHaveBeenCalledWith(["手动/香港 01"]);

    // Both cards bound to 手动/香港 01 enter pending state together
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "ChatGPT 延迟 测速中" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Claude 延迟 测速中" })).toBeDisabled();
    });

    const updatedStatus = {
      ...makeStatus("Running"),
      delays: {
        "手动/香港 01": { ms: 88, error: null, tested_at: Math.floor(Date.now() / 1000) + 5, stale: false },
      },
    };
    vi.mocked(commands.getStatus).mockResolvedValue(updatedStatus);
    await act(async () => {
      resolveProbe();
      qc.setQueryData(["status"], updatedStatus);
    });

    await waitFor(() => expect(screen.getAllByText("88 ms")).toHaveLength(2));
  });

  it("renders the Browse button with Linux placeholder and populates picked app metadata on Linux", async () => {
    setDetectedPlatform("linux");
    try {
      vi.mocked(commands.pickExeFile).mockResolvedValue({
        status: "ok",
        data: {
          path: "/usr/share/applications/cursor.desktop",
          name: "Cursor.desktop",
          exe_name: "Cursor",
          exe_path: "/opt/Cursor/Cursor",
          icon: "data:image/png;base64,AAA",
          app_processes: [{ kind: "Name", value: "Cursor" }],
          rule_processes: [{ kind: "Path", value: "/opt/Cursor/Cursor" }],
        },
      });
      renderAppsPage();
      fireEvent.click(await screen.findByRole("button", { name: /添加应用/ }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByPlaceholderText("/usr/bin/app")).toBeInTheDocument();
      const browseBtn = within(dialog).getByRole("button", { name: /选择程序/ });
      fireEvent.click(browseBtn);
      await waitFor(() => expect(commands.pickExeFile).toHaveBeenCalledTimes(1));
      expect(within(dialog).getByDisplayValue("/usr/share/applications/cursor.desktop")).toBeInTheDocument();
      expect(within(dialog).getByDisplayValue("Cursor")).toBeInTheDocument();
      expect(within(dialog).getByText("Cursor")).toBeInTheDocument();
    } finally {
      setDetectedPlatform(undefined);
    }
  });

  it("populates all expanded macOS .app helper processes and surfaces shebang script errors", async () => {
    setDetectedPlatform("macos");
    try {
      vi.mocked(commands.pickExeFile).mockResolvedValueOnce({
        status: "ok",
        data: {
          path: "/Applications/ChatGPT.app",
          name: "ChatGPT",
          exe_name: "ChatGPT",
          exe_path: "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT",
          icon: null,
          app_processes: [
            { kind: "Name", value: "ChatGPT" },
            { kind: "Name", value: "ChatGPT Helper (Renderer)" },
          ],
          rule_processes: [
            { kind: "Path", value: "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT" },
            {
              kind: "Path",
              value:
                "/Applications/ChatGPT.app/Contents/Frameworks/ChatGPT Helper (Renderer).app/Contents/MacOS/ChatGPT Helper (Renderer)",
            },
          ],
        },
      });
      renderAppsPage();
      fireEvent.click(await screen.findByRole("button", { name: /添加应用/ }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByPlaceholderText("/Applications/App.app")).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole("button", { name: /选择程序/ }));
      await waitFor(() => expect(commands.pickExeFile).toHaveBeenCalledTimes(1));
      expect(within(dialog).getByText("ChatGPT")).toBeInTheDocument();
      expect(within(dialog).getByText("ChatGPT Helper (Renderer)")).toBeInTheDocument();

      vi.mocked(commands.pickExeFile).mockResolvedValueOnce({
        status: "error",
        error: {
          code: "AppInvalidProcess",
          params: { process: "/opt/homebrew/bin/gemini" },
          detail: null,
          validation: [],
          exe_problem: "ScriptNotSupported",
          causes: [],
        },
      });
      fireEvent.click(within(dialog).getByRole("button", { name: /选择程序/ }));
      await waitFor(() =>
        expect(within(dialog).getByRole("alert")).toHaveTextContent("不支持脚本文件（#!）"),
      );
    } finally {
      setDetectedPlatform(undefined);
    }
  });

  it("keeps header issues count in sync with toolbar 异常 tab, updates faceted counts, and penetrates uninstalled/hidden sections on 全部 search", async () => {
    vi.mocked(commands.appsList).mockResolvedValue([
      makeApp({
        id: "claude",
        name: "Claude",
        enabled: true,
        node: VALID_NODE,
        target: { Node: VALID_NODE },
        processes: ["C:\\Program Files\\Claude\\claude.exe"],
      }),
      makeApp({
        id: "broken-app",
        name: "BrokenNodeApp",
        enabled: true,
        node: INVALID_NODE,
        target: { Node: INVALID_NODE },
        processes: ["broken.exe"],
      }),
      makeApp({
        id: "idle-app",
        name: "IdleCursor",
        enabled: false,
        node: null,
        target: null,
        processes: ["Cursor.exe"],
      }),
      makeApp({
        id: "uninstalled-tg",
        name: "Telegram",
        installed: false,
        hidden: false,
        processes: ["Telegram.exe"],
      }),
      makeApp({
        id: "hidden-discord",
        name: "Discord",
        installed: true,
        hidden: true,
        source: "builtin",
        processes: ["Discord.exe"],
      }),
    ]);

    renderAppsPage();

    // P0-3: Header subtitle issues count matches toolbar 异常 tab count (invalid node included in both)
    expect(await screen.findByText(/1 个需处理/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "全部 3" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "已启用 2" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "异常 1" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "未开启 1" })).toBeInTheDocument();

    // Uninstalled and hidden sections visible by default on "all"
    expect(screen.getByText("Telegram")).toBeInTheDocument();
    expect(screen.getByText("Discord")).toBeInTheDocument();

    // Cross-platform slash-normalized path search updates faceted counts and hides non-matching bottom sections
    const searchInput = screen.getByPlaceholderText("搜索应用、进程或出口节点");
    fireEvent.change(searchInput, { target: { value: "Program Files/Claude" } });

    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "全部 1" })).toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "已启用 1" })).toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "异常 0" })).toBeInTheDocument();
    });
    expect(screen.getByText("Claude")).toBeInTheDocument();
    expect(screen.queryByText("BrokenNodeApp")).toBeNull();
    expect(screen.queryByText("Telegram")).toBeNull();
    expect(screen.queryByText("Discord")).toBeNull();

    // Searching a hidden app in "all" penetrates HiddenSection without false "没有匹配的应用"
    expect(screen.getByLabelText("拖动 Claude 排序")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByLabelText("拖动 Claude 排序").tabIndex).toBe(-1);
    fireEvent.change(searchInput, { target: { value: "Discord" } });
    await waitFor(() => {
      expect(screen.getByText("Discord")).toBeInTheDocument();
      expect(screen.getByText("已隐藏的内置应用")).toBeInTheDocument();
    });
    expect(screen.queryByText("没有匹配的应用")).toBeNull();
    expect(screen.queryByText("Telegram")).toBeNull();

    // Switching to 异常 segment hides bottom sections and shows BrokenNodeApp after reset + segment switch
    fireEvent.click(screen.getByRole("button", { name: "重置" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "全部 3" })).toBeInTheDocument());

    fireEvent.click(screen.getByRole("radio", { name: "异常 1" }));
    await waitFor(() => {
      expect(screen.getByText("BrokenNodeApp")).toBeInTheDocument();
      expect(screen.queryByText("Claude")).toBeNull();
      expect(screen.queryByText("Telegram")).toBeNull();
      expect(screen.queryByText("Discord")).toBeNull();
    });

    // Zero-match state displays FilterEmptyState and Clear Filters restores all
    fireEvent.change(searchInput, { target: { value: "non-existent-xyz" } });
    expect(await screen.findByText("没有匹配的应用")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "清空筛选条件" }));

    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "全部 3" })).toBeChecked();
      expect(screen.getByText("Claude")).toBeInTheDocument();
      expect(screen.getByText("Telegram")).toBeInTheDocument();
      expect(screen.getByText("Discord")).toBeInTheDocument();
    });
  });
});
