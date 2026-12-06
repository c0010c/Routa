import { renderHook } from "@testing-library/react";
import type { AppView, DesktopState, Model, RuntimeStatus } from "../bindings";
import { collectOverviewProblems, resolveDefaultListenerId, resolveOverviewSummary } from "./overviewModel";
import { deriveStatus } from "../pages/apps/shared";
import { toggleMonitorMembers, useNodeInventory } from "../pages/nodes/shared";

describe("UI interaction alignment regressions", () => {
  it("offers 自动换端口 for port conflicts and warns on NotInstalled only when routing rules are enabled", () => {
    const baseModel = {
      subscriptions: [],
      process_routing: { pause: "Active", exit_prompt: true, rules: [] },
    } as unknown as Model;
    const status = {
      core: "Running",
      failed_listeners: [{ id: "l1", name: "主代理", port: 7890 }],
      monitor: { targets: [] },
    } as unknown as RuntimeStatus;

    const noRuleProblems = collectOverviewProblems({
      model: baseModel,
      status,
      component: "NotInstalled",
    });
    expect(noRuleProblems.find((p) => p.id === "port-l1")?.actionLabel).toBe("自动换端口");
    expect(noRuleProblems.find((p) => p.id === "procroute-component")).toBeUndefined();

    const activeRuleProblems = collectOverviewProblems({
      model: {
        ...baseModel,
        process_routing: {
          pause: "Active", exit_prompt: true,
          rules: [{ id: "r1", user_enabled: true } as Model["process_routing"]["rules"][number]],
        },
      },
      status,
      component: "NotInstalled",
    });
    expect(activeRuleProblems.find((p) => p.id === "procroute-component")?.title).toBe(
      "服务组件未安装",
    );
  });

  it("keeps app in 生效中 until component is Running and rule action is confirmed Proxy", () => {
    const app = {
      id: "claude",
      name: "Claude",
      enabled: true,
      rule_id: "app-claude",
      held: [],
    } as unknown as AppView;

    expect(deriveStatus(app, undefined, "Running", undefined)).toMatchObject({
      tone: "pending",
      label: "生效中",
    });
    expect(deriveStatus(app, {}, "Running", "Running")).toMatchObject({
      tone: "pending",
      label: "生效中",
    });
    expect(
      deriveStatus(
        app,
        { "app-claude": { action: "Pending", reason: null, up_bps: 0, down_bps: 0 } },
        "Running",
        "Running",
      ),
    ).toMatchObject({
      tone: "pending",
      label: "生效中",
    });
    expect(
      deriveStatus(
        app,
        { "app-claude": { action: "Proxy", reason: null, up_bps: 0, down_bps: 0 } },
        "Running",
        "Running",
      ),
    ).toMatchObject({
      tone: "ok",
      label: "已加速",
    });
  });

  it("unrolls only the affected group when removing a group-monitored node", () => {
    const model = {
      subscriptions: [
        {
          id: "s1",
          name: "Sub 1",
          nodes: [
            { name: "HK 01", proxy_type: "ss", server: "1.1.1.1" },
            { name: "HK 02", proxy_type: "ss", server: "1.1.1.2" },
          ],
        },
        {
          id: "s2",
          name: "Sub 2",
          nodes: [{ name: "SG 01", proxy_type: "ss", server: "2.2.2.2" }],
        },
      ],
      manual_nodes: [],
      node_groups: [],
    } as unknown as Model;

    const initial = [{ group: { Subscription: "s1" } }, { group: { Subscription: "s2" } }];
    const { watched, nextMembers } = toggleMonitorMembers(model, initial, {
      subscription_id: "s1",
      name: "HK 01",
    });

    expect(watched).toBe(true);
    expect(nextMembers).toEqual([
      { subscription_id: "s1", name: "HK 02" },
      { group: { Subscription: "s2" } },
    ]);
  });

  it("allows a saved TUN exit without a listener while system proxy still requires one", () => {
    const model = { listeners: [], exits: [{ id: "exit", name: "直连", kind: "Direct" }] } as unknown as Model;
    const status = { core: "Running", tun_mode: "Off", delays: {} } as RuntimeStatus;
    const summary = resolveOverviewSummary({ model, status, defaultListenerId: null, defaultExitId: "exit" });
    expect(summary.tunReason).toBe("");
    expect(summary.systemReason).not.toBe("");
    expect(summary.exit?.id).toBe("exit");
  });

  it("resolves defaultListenerId from preferences.listener_id only", () => {
    const prefs = { listener_id: "lis-sys" } as DesktopState["preferences"];
    expect(resolveDefaultListenerId({ preferences: prefs })).toBe("lis-sys");
    expect(resolveDefaultListenerId({ preferences: { ...prefs, listener_id: null } })).toBeNull();
    expect(resolveDefaultListenerId(undefined)).toBeNull();
  });

  it("shows Direct mode as 直连 and disables node switching", () => {
    const mk = (mode: "Rule" | "Global" | "Direct") =>
      ({
        listeners: [
          { id: "sys", name: "系统代理", port: 7881, listener_type: "Mixed", user_enabled: true, exit: "e1", managed: { mode } },
          { id: "u1", name: "用户", port: 7882, listener_type: "Mixed", user_enabled: true, exit: "e1", managed: null },
        ],
        exits: [{ id: "e1", name: "出口", kind: { Node: { node: { name: "HK" } } } }],
        subscriptions: [],
        manual_nodes: [],
        node_groups: [],
      }) as unknown as Model;
    const status = { core: "Running", tun_mode: "Off", delays: {}, effective_listeners: ["sys", "u1"] } as unknown as RuntimeStatus;
    const direct = resolveOverviewSummary({ model: mk("Direct"), status, defaultListenerId: "sys" });
    expect(direct.nodeLabel).toBe("直连");
    expect(direct.sourceLabel).toBe("所有流量不经过代理");
    expect(direct.switchable).toBe(false);
    expect(direct.effectiveCount).toBe(1);
    expect(resolveOverviewSummary({ model: mk("Rule"), status, defaultListenerId: "sys" }).modeLabel).toBe("按规则分流");
    expect(resolveOverviewSummary({ model: mk("Global"), status, defaultListenerId: "sys" }).modeLabel).toBe("全部流量走此节点");
  });

  it("freezes sortDelays throughout an active batch probe even when untested nodes stream in", () => {
    const model = {
      subscriptions: [],
      manual_nodes: [],
      node_groups: [],
      exits: [],
      listeners: [],
      process_routing: { pause: "Active", exit_prompt: true, rules: [] },
      settings: { node_monitor: { members: [] } },
    } as unknown as Model;

    const initialDelays = { "Sub/HK 01": { ms: 180, tested_at: 100 } };
    const streamedDelays = {
      "Sub/HK 01": { ms: 180, tested_at: 100 },
      "Sub/SG 01": { ms: 42, tested_at: 200 },
    };

    const { result, rerender } = renderHook(
      ({ delays, testing }) =>
        useNodeInventory({
          model,
          status: { delays, monitor: { targets: [] } } as unknown as RuntimeStatus,
          waiting: () => false,
          testing,
        }),
      { initialProps: { delays: initialDelays as Record<string, { ms: number; tested_at: number }>, testing: false } },
    );

    expect(result.current.sortDelays).toBe(initialDelays);

    // Batch probe starts and previously untested node lands with waiting() === false
    rerender({ delays: streamedDelays, testing: true });
    expect(result.current.sortDelays).toBe(initialDelays);

    // Once batch probe finishes, sortDelays updates to the full measured set
    rerender({ delays: streamedDelays, testing: false });
    expect(result.current.sortDelays).toBe(streamedDelays);
  });
});
