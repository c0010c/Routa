import { Button, Modal, Popover, Select, SideSheet } from "@douyinfe/semi-ui-19";
import { IconHome } from "@douyinfe/semi-icons";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

function SemiCompatHarness() {
  const [modalOpen, setModalOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [value, setValue] = useState("a");
  const getContainer = () =>
    document.getElementById("routa-portal-root") ?? document.body;

  return (
    <div>
      <div id="routa-portal-root" />
      <Button icon={<IconHome />} onClick={() => setModalOpen(true)}>
        打开弹窗
      </Button>
      <Button onClick={() => setSheetOpen(true)}>打开抽屉</Button>
      <Popover
        trigger="click"
        content={<div>气泡说明内容</div>}
        getPopupContainer={getContainer}
      >
        <button type="button">触发气泡</button>
      </Popover>
      <Select
        value={value}
        onChange={(v) => setValue(String(v))}
        getPopupContainer={getContainer}
        optionList={[
          { value: "a", label: "选项A" },
          { value: "b", label: "选项B" },
        ]}
      />
      <Modal
        visible={modalOpen}
        title="兼容测试弹窗"
        onCancel={() => setModalOpen(false)}
        getPopupContainer={getContainer}
      >
        <div>弹窗正文</div>
      </Modal>
      <SideSheet
        visible={sheetOpen}
        title="兼容测试抽屉"
        onCancel={() => setSheetOpen(false)}
        getPopupContainer={getContainer}
      >
        <div>抽屉正文</div>
      </SideSheet>
    </div>
  );
}

describe("Semi Design 19 compatibility", () => {
  it("renders Modal, Popover, Select, and SideSheet inside custom portal container", async () => {
    render(<SemiCompatHarness />);

    fireEvent.click(screen.getByText("打开弹窗"));
    await waitFor(() => {
      expect(screen.getByText("兼容测试弹窗")).toBeInTheDocument();
      expect(screen.getByText("弹窗正文")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("打开抽屉"));
    await waitFor(() => {
      expect(screen.getByText("兼容测试抽屉")).toBeInTheDocument();
      expect(screen.getByText("抽屉正文")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("触发气泡"));
    await waitFor(() => {
      expect(screen.getByText("气泡说明内容")).toBeInTheDocument();
    });

    expect(screen.getByText("选项A")).toBeInTheDocument();
  });
});
