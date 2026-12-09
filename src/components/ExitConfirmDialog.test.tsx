import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const handlers = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  }),
}));

vi.mock("../bindings", () => ({
  commands: {
    setExitPrompt: vi.fn(),
    quitApp: vi.fn(),
    disableRoutingAndQuit: vi.fn(),
  },
}));

import { commands } from "../bindings";
import { ApplyResultProvider } from "./ApplyResultSnackbar";
import { ExitConfirmDialog } from "./ExitConfirmDialog";

function renderDialog() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ApplyResultProvider>
        <ExitConfirmDialog />
      </ApplyResultProvider>
    </QueryClientProvider>,
  );
}

async function ask(names: string[]) {
  await waitFor(() => expect(handlers.has("confirm-exit")).toBe(true));
  act(() => handlers.get("confirm-exit")!({ payload: names }));
  return screen.findByRole("dialog");
}

describe("ExitConfirmDialog", () => {
  beforeEach(() => {
    handlers.clear();
    vi.mocked(commands.setExitPrompt).mockReset().mockResolvedValue({ status: "ok", data: null });
    vi.mocked(commands.quitApp).mockReset().mockResolvedValue(undefined);
    vi.mocked(commands.disableRoutingAndQuit).mockReset().mockResolvedValue({ status: "ok", data: null });
  });

  it("lists the blocking rules after the event", async () => {
    renderDialog();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await ask(["游戏", "AI 工具"]);
    expect(screen.getByText("退出 Routa？")).toBeInTheDocument();
    expect(screen.getByText("游戏、AI 工具").tagName).toBe("STRONG");
    expect(
      screen.getByText(
        "选择「本次退出解除阻断」后，退出期间相关程序可正常直连，下次启动 Routa 时自动恢复阻断保护。",
      ),
    ).toBeInTheDocument();
  });

  it("不再提示 + 保持阻断并退出 turns the prompt off, then quits", async () => {
    renderDialog();
    await ask(["游戏"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "不再提示" }));
    fireEvent.click(screen.getByRole("button", { name: "保持阻断并退出" }));
    await waitFor(() => expect(commands.quitApp).toHaveBeenCalled());
    expect(commands.setExitPrompt).toHaveBeenCalledWith(false);
    expect(vi.mocked(commands.setExitPrompt).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(commands.quitApp).mock.invocationCallOrder[0],
    );
    expect(commands.disableRoutingAndQuit).not.toHaveBeenCalled();
  });

  it("本次退出解除阻断 temporarily unblocks routing and quits", async () => {
    renderDialog();
    await ask(["游戏"]);
    fireEvent.click(screen.getByRole("button", { name: "本次退出解除阻断" }));
    await waitFor(() => expect(commands.disableRoutingAndQuit).toHaveBeenCalledWith(false));
    expect(commands.setExitPrompt).not.toHaveBeenCalled();
    expect(commands.quitApp).not.toHaveBeenCalled();
  });

  it("不再提示 + 本次退出解除阻断 leaves saving the choice to the backend's successful exit", async () => {
    const expectedText = "进程分流尚未停用，暂不退出：分流服务未确认新的规则";
    vi.mocked(commands.disableRoutingAndQuit).mockResolvedValue({
      status: "error",
      error: {
        code: "ExitDisableUnconfirmed",
        params: {},
        detail: null,
        validation: [],
        exe_problem: null,
        causes: [],
      },
    });
    renderDialog();
    await ask(["游戏"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "不再提示" }));
    fireEvent.click(screen.getByRole("button", { name: "本次退出解除阻断" }));
    await waitFor(() => expect(commands.disableRoutingAndQuit).toHaveBeenCalledWith(true));
    expect(await screen.findByText(expectedText)).toBeInTheDocument();
    // Failed: the dialog stays open and the prompt is still on.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(commands.setExitPrompt).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with the reason when the disable did not take effect", async () => {
    const expectedText = "进程分流尚未停用，暂不退出：分流服务未确认新的规则";
    vi.mocked(commands.disableRoutingAndQuit).mockResolvedValue({
      status: "error",
      error: {
        code: "ExitDisableUnconfirmed",
        params: {},
        detail: null,
        validation: [],
        exe_problem: null,
        causes: [],
      },
    });
    renderDialog();
    await ask(["游戏"]);
    fireEvent.click(screen.getByRole("button", { name: "本次退出解除阻断" }));
    expect(await screen.findByText(expectedText)).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    const anyway = screen.getByRole("button", { name: "保持阻断并退出" });
    await waitFor(() => expect(anyway).toBeEnabled());
    fireEvent.click(anyway);
    await waitFor(() => expect(commands.quitApp).toHaveBeenCalled());
  });

  it("shows the tray's disable-and-quit failure", async () => {
    renderDialog();
    await waitFor(() => expect(handlers.has("exit-error")).toBe(true));
    act(() =>
      handlers.get("exit-error")!({
        payload: {
          code: "ExitDisableComponentError",
          causes: [{ code: "ServiceNotResponding" }],
        },
      }),
    );
    expect(
      await screen.findByText("进程分流尚未停用，暂不退出：分流服务没有响应"),
    ).toBeInTheDocument();
  });

  it("取消 only closes", async () => {
    renderDialog();
    await ask(["游戏"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "不再提示" }));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(commands.setExitPrompt).not.toHaveBeenCalled();
    expect(commands.quitApp).not.toHaveBeenCalled();
    expect(commands.disableRoutingAndQuit).not.toHaveBeenCalled();
  });
});
