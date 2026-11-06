import { describe, expect, it } from "vitest";
import type { AiAppView, Model } from "../bindings";
import { aiRuleId, nodeLine, nodeTooltip, shownApps, targetLabel } from "./aiApps";

const app = (o: Partial<AiAppView> = {}): AiAppView => ({
  id: "claude", name: "Claude", description: "AI 助手", icon: null, processes: ["claude.exe", "node.exe"],
  default_processes: [], processes_customized: false, on_node_failure: "direct", default_on_node_failure: "direct",
  failure_customized: false, custom: false, installed: true, location: null, location_manual: false,
  running: false, enabled: false, target: null, target_valid: false, launchable: true, ...o,
});

const model = {
  subscriptions: [{ id: "s1", name: "机场A", nodes: [{ name: "香港01" }] }],
  manual_nodes: [{ id: "m1", name: "我的节点" }],
  node_groups: [{ id: "g1", name: "常用组" }],
} as unknown as Model;

describe("aiRuleId", () => {
  it("prefixes the app id", () => expect(aiRuleId("x")).toBe("ai-app:x"));
});

describe("nodeLine", () => {
  const base = { pending: false, launching: false, label: null };
  const t = { Node: { node: { manual_id: "m1" } } } as AiAppView["target"];
  it("pending first", () => expect(nodeLine(app(), { ...base, pending: true, launching: true })).toEqual({ kind: "pending" }));
  it("launching", () => expect(nodeLine(app(), { ...base, launching: true })).toEqual({ kind: "launching" }));
  it("dead when enabled and target invalid", () =>
    expect(nodeLine(app({ enabled: true, target: t, target_valid: false, on_node_failure: "block" }), base)).toEqual({ kind: "dead", policy: "block" }));
  it("none without target", () => expect(nodeLine(app(), base)).toEqual({ kind: "none" }));
  it("missing when enabled but no longer installed", () => {
    expect(nodeLine(app({ enabled: true, installed: false, target: t, target_valid: true }), base)).toEqual({ kind: "missing" });
    // A dead node still wins.
    expect(nodeLine(app({ enabled: true, installed: false, target: t }), base)).toEqual({ kind: "dead", policy: "direct" });
  });
  it("node with label", () =>
    expect(nodeLine(app({ enabled: true, target: t, target_valid: true }), { ...base, label: "我的节点" })).toEqual({ kind: "node", label: "我的节点", on: true }));
});

describe("targetLabel", () => {
  it("subscription node", () => expect(targetLabel(model, { Node: { node: { subscription_id: "s1", name: "香港01" } } })).toBe("香港01"));
  it("manual node", () => expect(targetLabel(model, { Node: { node: { manual_id: "m1" } } })).toBe("我的节点"));
  it("custom group", () => expect(targetLabel(model, { Group: { group: { Custom: "g1" } } })).toBe("常用组"));
  it("subscription auto", () => expect(targetLabel(model, { Group: { group: { Subscription: "s1" } } })).toBe("机场A（自动选择）"));
  it("stale references", () => {
    expect(targetLabel(model, { Node: { node: { manual_id: "zz" } } })).toBeNull();
    expect(targetLabel(model, { Node: { node: { subscription_id: "s1", name: "没有" } } })).toBeNull();
    expect(targetLabel(model, { Group: { group: { Custom: "zz" } } })).toBeNull();
    expect(targetLabel(model, { Group: { group: { Subscription: "zz" } } })).toBeNull();
  });
});

describe("shownApps", () => {
  it("keeps installed apps and switched-on ones that went missing", () => {
    const list = [app({ id: "a" }), app({ id: "b", installed: false }), app({ id: "c", installed: false, enabled: true })];
    expect(shownApps(list).map((a) => a.id)).toEqual(["a", "c"]);
  });
});

describe("nodeTooltip", () => {
  it("leads with 未检测到该应用 when not installed", () =>
    expect(nodeTooltip(app({ installed: false, enabled: true })).split("\n")[0]).toBe("未检测到该应用"));
  it("omits speed when disabled", () => {
    const s = nodeTooltip(app(), { up: 1024, down: 2048 });
    expect(s).toContain("AI 助手");
    expect(s).toContain("claude.exe、node.exe");
    expect(s).not.toContain("↑");
  });
  it("shows speed when enabled", () =>
    expect(nodeTooltip(app({ enabled: true }), { up: 1024, down: 2048 })).toContain("↑ 1 KB/s ↓ 2 KB/s"));
});
