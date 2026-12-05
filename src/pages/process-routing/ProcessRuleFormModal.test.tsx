import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ProcessRule } from "../../bindings";
import { ProcessRuleFormModal } from "./shared";

const capability = vi.hoisted(() => ({ guard_state: "Inactive" }));
const save = vi.hoisted(() => vi.fn().mockResolvedValue(null));
vi.mock("../../api/client", () => ({
  useModel: () => ({ data: undefined }),
  useStatus: () => ({ data: undefined }),
}));
vi.mock("../../api/procroute", () => ({
  useProcRouteStatus: () => ({ data: capability }),
  useRunningProcesses: () => ({ data: [] }),
  useSaveProcessRuleConfirmed: () => ({ mutateAsync: save }),
}));

it("saves a direct target with the direct fault policy when editing a protected node rule", async () => {
  const rule: ProcessRule = {
    id: "test", name: "编辑器", processes: [{ kind: "Name", value: "editor.exe" }],
    learned: [], target: { Node: { manual_id: "original" } }, interface: null,
    interface_name: null, on_fault: "Block", user_enabled: true,
    reset_on_change: false, app_id: null,
  };
  render(<ProcessRuleFormModal rule={rule} onClose={() => {}} />);
  fireEvent.click(screen.getByText("直连", { exact: true }));
  expect(screen.queryByText("阻断（断网保护）")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ...rule, target: "Direct", on_fault: "Direct" }));
});

it("hides blocking on unsupported platforms and saves a node rule with direct fallback", async () => {
  capability.guard_state = "Unsupported";
  try {
    const rule: ProcessRule = {
      id: "test", name: "编辑器", processes: [{ kind: "Name", value: "editor.exe" }],
      learned: [], target: { Node: { manual_id: "node" } }, interface: null,
      interface_name: null, on_fault: "Block", user_enabled: true, reset_on_change: false, app_id: null,
    };
    render(<ProcessRuleFormModal rule={rule} onClose={() => {}} />);
    expect(screen.queryByText("阻断（断网保护）")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ ...rule, on_fault: "Direct" }));
  } finally {
    capability.guard_state = "Inactive";
  }
});
