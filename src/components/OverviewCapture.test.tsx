import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AppRoutingIndicator, CaptureModeSegment, ProxyModeSegment } from "./OverviewShared";

it("keeps automatic TUN separate from the capture switch and opens the apps page", () => {
  render(<MemoryRouter><Routes>
    <Route path="/" element={<>
      <CaptureModeSegment connectionMode={null} systemReason="" tunReason="" onSelect={() => {}} />
      <AppRoutingIndicator autoTun={{ apps: 2 }} mode="Auto" count={2} />
    </>} />
    <Route path="/apps" element={<h1>应用规则列表</h1>} />
  </Routes></MemoryRouter>);
  expect(screen.getByRole("button", { name: "关闭" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "TUN" })).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(screen.getByRole("link", { name: "应用分流使用中 · 2 个应用" }));
  expect(screen.getByRole("heading", { name: "应用规则列表" })).toBeInTheDocument();
});

it("shows the number of user TUN routes and removes the label when paused", () => {
  const ui = (count: number) => <MemoryRouter>
    <AppRoutingIndicator autoTun={null} mode={{ User: "exit" }} count={count} />
  </MemoryRouter>;
  const view = render(ui(1));
  expect(screen.getByRole("link", { name: "含 1 个应用分流" })).toBeInTheDocument();
  view.rerender(ui(0));
  expect(screen.queryByRole("link")).toBeNull();
});

it("ProxyModeSegment reports the chosen mode and ignores the active one", () => {
  const onSelect = vi.fn();
  render(<ProxyModeSegment mode="Rule" onSelect={onSelect} />);
  expect(screen.getByRole("button", { name: "规则" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "规则" }));
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "直连" }));
  expect(onSelect).toHaveBeenCalledWith("Direct");
});

it("CaptureModeSegment overlays a spinner without replacing the label while switching", () => {
  render(
    <CaptureModeSegment
      connectionMode="System"
      switchingMode="Tun"
      systemReason=""
      tunReason=""
      onSelect={() => {}}
    />
  );
  const tunBtn = screen.getByRole("button", { name: "TUN" });
  expect(tunBtn).toHaveAttribute("aria-pressed", "true");
  expect(tunBtn).toHaveAttribute("aria-busy", "true");
  expect(tunBtn).toBeDisabled();
  expect(tunBtn.querySelector(".routa-capture-seg-spinner")).not.toBeNull();
  expect(screen.queryByText("开启中…")).toBeNull();
});