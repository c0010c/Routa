import { createRef, useState } from "react";
import { Modal, SideSheet } from "@douyinfe/semi-ui-19";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setDetectedPlatform } from "../lib/processRule";
import { NodeFilterChips, type NodeVM } from "../pages/nodes/shared";
import { FilterBar } from "./FilterBar";

describe("FilterBar & NodeFilterChips", () => {
  beforeAll(() => {
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(0, 0, 0, 0);
  });

  afterEach(() => {
    setDetectedPlatform(undefined);
  });

  it("focuses search on Ctrl+F (Windows/Linux) and Meta+F (macOS), forwards inputRef, and omits permanent suffix", () => {
    const ref = createRef<HTMLInputElement>();
    const { rerender } = render(
      <FilterBar
        inputRef={ref}
        search=""
        onSearchChange={() => {}}
        placeholder="搜索节点"
        platform="windows"
      />,
    );

    const input = screen.getByPlaceholderText("搜索节点");
    expect(ref.current).toBe(input);
    expect(input).toHaveAttribute("aria-keyshortcuts", "Control+F");
    expect(screen.queryByText("Ctrl+F")).toBeNull();

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(document.activeElement).toBe(input);

    input.blur();
    rerender(
      <FilterBar
        inputRef={ref}
        search=""
        onSearchChange={() => {}}
        placeholder="搜索节点"
        platform="macos"
      />,
    );
    expect(input).toHaveAttribute("aria-keyshortcuts", "Meta+F");
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(document.activeElement).not.toBe(input);

    fireEvent.keyDown(window, { key: "f", metaKey: true });
    expect(document.activeElement).toBe(input);
  });

  it("yields Ctrl+F when a form Modal or SideSheet is open, and routes Ctrl+F to the topmost nested modal FilterBar", () => {
    function OverlayHarness({
      formOpen,
      pickerOpen,
      sheetOpen,
    }: {
      formOpen: boolean;
      pickerOpen: boolean;
      sheetOpen: boolean;
    }) {
      const getContainer = () =>
        document.getElementById("routa-portal-root") ?? document.body;
      return (
        <div>
          <div id="routa-portal-root" />
          <FilterBar
            search=""
            onSearchChange={() => {}}
            placeholder="底层页面搜索"
            platform="windows"
          />
          <Modal
            visible={formOpen}
            title="编辑配置弹窗"
            getPopupContainer={getContainer}
          >
            <input placeholder="表单名称输入" />
          </Modal>
          <Modal
            visible={pickerOpen}
            title="嵌套选节点弹窗"
            zIndex={1050}
            getPopupContainer={getContainer}
          >
            <FilterBar
              search=""
              onSearchChange={() => {}}
              placeholder="顶层弹窗搜索"
              platform="windows"
            />
          </Modal>
          <SideSheet
            visible={sheetOpen}
            title="实时连接抽屉"
            getPopupContainer={getContainer}
          >
            <div>抽屉内容</div>
          </SideSheet>
        </div>
      );
    }

    const { rerender } = render(
      <OverlayHarness formOpen={true} pickerOpen={false} sheetOpen={false} />,
    );
    const pageInput = screen.getByPlaceholderText("底层页面搜索");
    const formInput = screen.getByPlaceholderText("表单名称输入");
    formInput.focus();

    // Form modal without FilterBar is open: page FilterBar must NOT steal focus
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(document.activeElement).toBe(formInput);
    expect(document.activeElement).not.toBe(pageInput);

    // Nested NodePickerModal (zIndex 1050) opens above form modal: topmost modal FilterBar wins
    rerender(<OverlayHarness formOpen={true} pickerOpen={true} sheetOpen={false} />);
    const pickerInput = screen.getByPlaceholderText("顶层弹窗搜索");
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(document.activeElement).toBe(pickerInput);

    // SideSheet open without modal: neither page FilterBar nor closed modal FilterBar may steal focus
    pickerInput.blur();
    rerender(<OverlayHarness formOpen={false} pickerOpen={false} sheetOpen={true} />);
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(document.activeElement).not.toBe(pageInput);
    expect(document.activeElement).not.toBe(pickerInput);

    // All overlays closed (including lingering exit-animation nodes in JSDOM): page FilterBar regains Ctrl+F
    rerender(<OverlayHarness formOpen={false} pickerOpen={false} sheetOpen={false} />);
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(document.activeElement).toBe(pageInput);
  });

  it("protects Esc during IME composition and clears search on normal Esc without bubbling", () => {
    const onSearchChange = vi.fn();
    const onParentKeyDown = vi.fn();

    render(
      <div onKeyDown={onParentKeyDown}>
        <FilterBar
          search="tokyo"
          onSearchChange={onSearchChange}
          placeholder="搜索"
        />
      </div>,
    );

    const input = screen.getByPlaceholderText("搜索");

    // IME isComposing Esc must NOT clear search
    const composingEsc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(composingEsc, "isComposing", { value: true });
    input.dispatchEvent(composingEsc);
    expect(onSearchChange).not.toHaveBeenCalled();

    // keyCode 229 Esc (WebKitGTK / WKWebView IME) must NOT clear search
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    expect(onSearchChange).not.toHaveBeenCalled();

    // Normal Esc clears search and stops propagation (preventing modal close)
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onSearchChange).toHaveBeenCalledWith("");
    expect(onParentKeyDown).not.toHaveBeenCalled();
  });

  it("prevents initial IME Esc cancellation (search === '') from closing an enclosing Semi Modal on WebKit", () => {
    const onModalCancel = vi.fn();
    const onSearchChange = vi.fn();
    const getContainer = () =>
      document.getElementById("routa-portal-root") ?? document.body;

    render(
      <div>
        <div id="routa-portal-root" />
        <Modal
          visible
          title="选节点弹窗"
          onCancel={onModalCancel}
          getPopupContainer={getContainer}
        >
          <FilterBar
            search=""
            onSearchChange={onSearchChange}
            placeholder="搜索候选节点"
          />
        </Modal>
      </div>,
    );

    const input = screen.getByPlaceholderText("搜索候选节点");
    input.focus();

    // Simulate WKWebView / WebKitGTK sequence: compositionstart -> compositionend -> keydown(Escape, keyCode=27, isComposing=false)
    // Note: Semi <Input composition /> flushes e.target.value ("") on compositionend, while FilterBar stops Esc from closing Modal
    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: "Escape", keyCode: 27 });

    expect(onModalCancel).not.toHaveBeenCalled();

    // Once composition has ended, a subsequent plain Esc on empty input closes the Modal normally
    fireEvent.keyDown(input, { key: "Escape", keyCode: 27 });
    expect(onModalCancel).toHaveBeenCalledTimes(1);
  });

  it("renders Semi Tabs in NodeFilterChips with locked 36px height, 0-match search muting, and re-click toggle", () => {
    function TabsHarness() {
      const [active, setActive] = useState("all");
      return (
        <NodeFilterChips
          effectiveFilter={active}
          hasSearch={true}
          allCount={2}
          customPills={[
            { id: "grp:ai", name: "AI 专线", matched: [{} as NodeVM, {} as NodeVM] },
          ]}
          sourcePills={[
            { id: "sub:empty", name: "零命中订阅", matched: [] },
          ]}
          onSelect={(id) => setActive(id !== "all" && active === id ? "all" : id)}
        />
      );
    }

    render(<TabsHarness />);
    const container = screen.getByRole("region", { name: "按自定义分组与订阅筛选" });
    expect(container).toHaveStyle({ height: "36px", overflow: "hidden" });

    const emptyLabel = screen.getByText("零命中订阅").closest("span[style]");
    const matchedLabel = screen.getByText("AI 专线").closest("span[style]");
    expect(emptyLabel).toHaveStyle({ opacity: "0.45" });
    expect(matchedLabel).toHaveStyle({ opacity: "1" });
    // Custom group icon lives inside the 5px-gapped flex wrapper alongside the label
    expect(matchedLabel?.querySelector("svg")).not.toBeNull();

    const aiTab = screen.getByRole("tab", { name: /AI 专线/ });
    const allTab = screen.getByRole("tab", { name: /全部/ });
    expect(allTab).toHaveAttribute("aria-selected", "true");

    fireEvent.click(aiTab);
    expect(aiTab).toHaveAttribute("aria-selected", "true");

    // Clicking active non-all tab toggles back to "all"
    fireEvent.click(aiTab);
    expect(allTab).toHaveAttribute("aria-selected", "true");
  });
});
