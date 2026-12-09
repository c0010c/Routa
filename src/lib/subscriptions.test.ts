import type { Model, Subscription } from "../bindings";
import { applicationProblem, subscriptionHost, subscriptionProblem, subscriptionUsages } from "./subscriptions";
it("never exposes credentials or token paths in the source label", () => {
  expect(subscriptionHost("https://user:pass@example.test/token/secret?key=secret")).toBe("example.test");
});
it("does not claim the previous configuration survived a fail-closed outcome", () => {
  expect(applicationProblem({ FailedClosed: { error: "reload failed", uncut: 0 } })).toContain("相关代理已关闭");
  expect(applicationProblem({ FailedKeptPrevious: { error: "reload failed" } })).toContain("仍使用原配置");
  expect(applicationProblem({ NotRunning: { start_error: "stopped" } })).toBeNull();
});

it("only clears historical apply failures after a complete reload on a running core", () => {
  const apply = { FailedClosed: { error: "failed", uncut: 0 } };
  const sub = { last_result: { Ok: { node_count: 1 } }, info: { history: [{ apply }] } } as Subscription;
  const success = { Reloaded: { cut: 0, uncut: 0, failed_listeners: [] } };
  expect(subscriptionProblem(sub)).toContain("相关代理已关闭");
  expect(subscriptionProblem(sub, { core: "Stopped", last_apply: success })).toContain("相关代理已关闭");
  expect(subscriptionProblem(sub, { core: "Running", last_apply: apply })).toContain("相关代理已关闭");
  expect(subscriptionProblem(sub, { core: "Running", last_apply: { Reloaded: { ...success.Reloaded, uncut: 1 } } })).toContain("相关代理已关闭");
  expect(subscriptionProblem(sub, { core: "Running", last_apply: success })).toBeNull();
  expect(
    subscriptionProblem(
      {
        ...sub,
        last_result: {
          Failed: {
            reason: {
              code: "SubscriptionHttpFailed",
              params: {},
              detail: "HTTP 504",
              validation: [],
              exe_problem: null,
              causes: [],
            },
          },
        },
      },
      { core: "Running", last_apply: success },
    ),
  ).toBe("获取订阅失败：HTTP 504");
});

it("formats subscription usages with explicit resource type prefixes", () => {
  const n = { subscription_id: "s1", name: "HK 01" };
  const model = {
    listeners: [{ id: "l1", name: "主代理", exit: "e1" }],
    exits: [{ id: "e1", name: "默认出口", kind: { Node: { node: n } } }],
    process_routing: {
      exit_prompt: true,
      rules: [
        { id: "r1", name: "Claude", processes: [], learned: [], target: { Node: n }, app_id: "claude" },
        { id: "r2", name: "开发环境", processes: [], learned: [], target: { Node: n }, app_id: null },
      ],
    },
    node_groups: [{ id: "g1", name: "低延迟", members: [n] }],
    settings: { node_monitor: { members: [{ group: { Subscription: "s1" } }] } },
  } as unknown as Model;

  expect(subscriptionUsages(model, "s1")).toEqual([
    "代理「主代理」",
    "应用「Claude」",
    "分流规则「开发环境」",
    "节点组「低延迟」",
    "节点监测",
  ]);
});
