import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AppRoutingPauseButton, AppRoutingPauseDialog } from "./AppRoutingPause";

const { change, showError, handlers, routing } = vi.hoisted(() => ({
  change: vi.fn(), showError: vi.fn(),
  handlers: new Map<string, (event: { payload: string[] }) => void>(),
  routing: { pause: "Active", rules: [{ user_enabled: true }] },
}));
vi.mock("../bindings", () => ({ commands: { setAppRoutingPause: change } }));
vi.mock("../api/client", () => ({
  useModel: () => ({ data: { process_routing: routing } }),
  unwrap: (result: { data: string[] }) => result.data,
  errorMessage: String,
}));
vi.mock("../api/procroute", () => ({ useProcRouteStatus: () => ({ data: { guard_state: "Active" } }) }));
vi.mock("./ApplyResultSnackbar", () => ({ useApplyResult: () => ({ showError }) }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (event: { payload: string[] }) => void) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  },
}));

beforeEach(() => {
  routing.pause = "Active";
  change.mockReset();
});

it.each([[false, "保持阻断并暂停"], [true, "本次暂停解除阻断"]] as const)(
  "passes the explicit pause choice %s without disabling individual rules", async (allow, label) => {
    change.mockResolvedValueOnce({ data: ["浏览器"] }).mockResolvedValueOnce({ data: [] });
    render(<><AppRoutingPauseButton /><AppRoutingPauseDialog /></>);
    fireEvent.click(screen.getByRole("button", { name: "暂停全部应用分流" }));
    fireEvent.click(await screen.findByRole("button", { name: label }));
    await waitFor(() => expect(change.mock.calls).toEqual([[true, null], [true, allow]]));
  },
);

it("cancels a tray confirmation and resumes a persisted pause directly", async () => {
  routing.pause = "AllowDirect";
  change.mockResolvedValue({ data: [] });
  render(<><AppRoutingPauseButton /><AppRoutingPauseDialog /></>);
  act(() => handlers.get("confirm-routing-pause")!({ payload: ["浏览器"] }));
  fireEvent.click(await screen.findByRole("button", { name: "取消" }));
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "恢复应用分流" }));
  await waitFor(() => expect(change).toHaveBeenCalledWith(false, null));
});
