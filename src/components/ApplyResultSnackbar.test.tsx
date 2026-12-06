import { Toast } from "@douyinfe/semi-ui-19";
import { act, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { ApplyResultProvider, useApplyResult } from "./ApplyResultSnackbar";

function Show({ text, severity }: { text: string; severity: "success" | "error" | "info" }) {
  const { showMessage } = useApplyResult();
  useEffect(() => showMessage(text, severity), [showMessage, text, severity]);
  return null;
}

function ShowManyErrors({ count }: { count: number }) {
  const { showError } = useApplyResult();
  useEffect(() => {
    for (let i = 1; i <= count; i++) {
      showError(`错误提示 ${i}`);
    }
  }, [showError, count]);
  return null;
}

describe("ApplyResultProvider", () => {
  afterEach(() => {
    Toast.destroyAll();
    vi.useRealTimers();
  });

  it("caps toast duration at 2s and preserves line breaks via unified Toast", () => {
    vi.useFakeTimers();
    render(
      <ApplyResultProvider>
        <Show text={"第一行\n第二行"} severity="info" />
      </ApplyResultProvider>,
    );
    const textEl = screen.getByText(/第一行/);
    const toast = textEl.closest(".semi-toast")!;
    expect(toast).toHaveClass("semi-toast-info");
    expect(textEl).toHaveStyle({ whiteSpace: "pre-line" });

    act(() => vi.advanceTimersByTime(1500));
    expect(screen.getByText(/第一行/)).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(600));
    expect(screen.queryByText(/第一行/)).not.toBeInTheDocument();
  });

  it("limits simultaneous toasts to at most 3 and auto-dismisses errors within 2s", () => {
    vi.useFakeTimers();
    render(
      <ApplyResultProvider>
        <ShowManyErrors count={5} />
      </ApplyResultProvider>,
    );

    expect(document.querySelectorAll(".semi-toast")).toHaveLength(3);
    expect(screen.queryByText("错误提示 1")).not.toBeInTheDocument();
    expect(screen.queryByText("错误提示 2")).not.toBeInTheDocument();
    expect(screen.getByText("错误提示 3")).toBeInTheDocument();
    expect(screen.getByText("错误提示 4")).toBeInTheDocument();
    expect(screen.getByText("错误提示 5")).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(2100));
    expect(document.querySelectorAll(".semi-toast")).toHaveLength(0);
  });

  it("clamps direct Toast calls with duration 0 or > 2s to at most 2s", () => {
    vi.useFakeTimers();
    render(
      <ApplyResultProvider>
        <div />
      </ApplyResultProvider>,
    );

    act(() => {
      const noMotion = { motion: false } as Record<string, unknown>;
      Toast.error({ content: "持久错误", duration: 0, ...noMotion });
      Toast.info({ content: "超长提示", duration: 10, ...noMotion });
    });

    expect(screen.getByText("持久错误")).toBeInTheDocument();
    expect(screen.getByText("超长提示")).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(2100));
    expect(screen.queryByText("持久错误")).not.toBeInTheDocument();
    expect(screen.queryByText("超长提示")).not.toBeInTheDocument();
  });

  it("recovers cleanly when the portal wrapper is detached and positions below titlebar", () => {
    render(
      <ApplyResultProvider>
        <div id="routa-portal-root" />
      </ApplyResultProvider>,
    );
    const noMotion = { motion: false } as Record<string, unknown>;
    act(() => {
      Toast.info({ content: "第一次提示", ...noMotion });
    });
    const firstWrapper = document.querySelector(".semi-toast-wrapper") as HTMLElement | null;
    expect(firstWrapper).not.toBeNull();
    expect(firstWrapper?.style.top).toBe("52px");

    // 模拟热更新或容器重挂载导致旧 wrapper 被移出 DOM
    firstWrapper?.remove();

    act(() => {
      Toast.info({ content: "恢复后的提示", ...noMotion });
    });
    expect(screen.getByText("恢复后的提示")).toBeInTheDocument();
  });
});
