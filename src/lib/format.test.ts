import {
  applyOutcomeMessages,
  delayColor,
  delayFailure,
  delayText,
  delayTone,
  delayToneBgColor,
  delayToneColor,
  exitStatusLabel,
  formatBytes,
  formatDuration,
  formatRate,
  listenerNotEffective,
  listenerStatusLabel,
} from "./format";
import type { RuntimeStatus } from "../bindings";

describe("formatBytes", () => {
  it("formats zero", () => expect(formatBytes(0)).toBe("0 B"));
  it("formats bytes", () => expect(formatBytes(512)).toBe("512 B"));
  it("formats KB", () => expect(formatBytes(1536)).toBe("1.5 KB"));
  it("drops trailing .0", () => expect(formatBytes(1024)).toBe("1 KB"));
  it("formats MB", () => expect(formatBytes(5 * 1024 * 1024)).toBe("5 MB"));
  it("formats GB", () => expect(formatBytes(1.5 * 1024 ** 3)).toBe("1.5 GB"));
  it("formats rate", () => expect(formatRate(2048)).toBe("2 KB/s"));
});

describe("listenerStatusLabel", () => {
  it("Active", () =>
    expect(listenerStatusLabel("Active", false)).toEqual({ text: "运行中", color: "success" }));
  it("DisabledByUser", () =>
    expect(listenerStatusLabel("DisabledByUser", false)).toEqual({ text: "已停用", color: "default" }));
  it("NoExit", () =>
    expect(listenerStatusLabel("NoExit", false)).toEqual({ text: "未接出口", color: "warning" }));
  it("NodeMissing", () =>
    expect(listenerStatusLabel({ ExitBroken: { exit_status: "NodeMissing" } }, false)).toEqual({
      text: "节点已失效，请重选",
      color: "error",
    }));
  it("AllMembersMissing", () =>
    expect(listenerStatusLabel({ ExitBroken: { exit_status: "AllMembersMissing" } }, false)).toEqual({
      text: "组内节点全部失效",
      color: "error",
    }));
  it("InterfaceUnavailable", () =>
    expect(listenerStatusLabel({ ExitBroken: { exit_status: "InterfaceUnavailable" } }, false)).toEqual({
      text: "网卡不可用",
      color: "error",
    }));
  it("port failure overrides Active", () =>
    expect(listenerStatusLabel("Active", true)).toEqual({ text: "端口被占用", color: "error" }));
  it("not-in-effect overrides Active and port failure, but not other states", () => {
    expect(listenerStatusLabel("Active", false, true)).toEqual({ text: "未生效", color: "warning" });
    expect(listenerStatusLabel("Active", true, true)).toEqual({ text: "未生效", color: "warning" });
    expect(listenerStatusLabel("DisabledByUser", false, true)).toEqual({ text: "已停用", color: "default" });
  });
});

describe("exitStatusLabel", () => {
  it("covers every status", () => {
    expect(exitStatusLabel("Ok")).toEqual({ text: "正常", color: "success" });
    expect(exitStatusLabel("NodeMissing")).toEqual({ text: "节点已失效", color: "error" });
    expect(exitStatusLabel("AllMembersMissing")).toEqual({ text: "组内节点全部失效", color: "error" });
    expect(exitStatusLabel("InterfaceUnavailable")).toEqual({ text: "网卡不可用", color: "error" });
  });
});

describe("applyOutcomeMessages", () => {
  it("is empty for a clean reload", () =>
    expect(applyOutcomeMessages({ Reloaded: { cut: 1, uncut: 0, failed_listeners: [] } })).toEqual([]));
  it("lists failed listeners one per line and uncut", () =>
    expect(
      applyOutcomeMessages({
        Reloaded: {
          cut: 0,
          uncut: 2,
          failed_listeners: [
            { id: "a", name: "办公", port: 7890 },
            { id: "b", name: "下载", port: 7891 },
          ],
        },
      }),
    ).toEqual([
      "监听器「办公」端口被占用，请更换端口",
      "监听器「下载」端口被占用，请更换端口",
      "部分连接未能关闭，请检查内核运行状态",
    ]));
  it("failure variants", () => {
    expect(applyOutcomeMessages({ FailedKeptPrevious: { error: "x" } })).toEqual(["已保存，但未生效，目前仍使用原配置"]);
    expect(applyOutcomeMessages({ NotRunning: { error: "x" } })).toEqual(["已保存，但内核未能启动，请检查设置后手动重试"]);
    expect(applyOutcomeMessages({ NotRunning: { error: "mihomo 未运行，配置将在内核启动后生效" } })).toEqual(["已保存，启动内核后生效"]);
    expect(applyOutcomeMessages({ FailedClosed: { error: "x", uncut: 1 } })).toEqual([
      "已保存，但未生效，代理端口已关闭，请检查配置后手动重试",
      "部分连接未能关闭，请检查内核运行状态",
    ]);
    expect(applyOutcomeMessages({ FailedCoreStopped: { error: "x" } })).toEqual([
      "已保存，但未生效，内核已停止，请检查配置后手动重试",
    ]);
  });
});

describe("listenerNotEffective", () => {
  const base: RuntimeStatus = {
    core: "Running",
    tun_mode: "Off",
    tun_app_count: 0,
    tun_route_warning: null,
    last_apply: null,
    health: { exits: {}, listeners: {} },
    delays: {},
    traffic: null,
    interfaces: [],
    failed_listeners: [],
    effective_listeners: ["l1"],
    startup_error: null,
    save_error: null,
    tailscale: {},
    tailscale_exit_errors: {},
    tailscale_exit_retrying: {},
    core_stop_reason: null,
    core_recovering: false, monitor: { last_run: null, next_run: null, probing: false, paused_reason: null, network_down: false, targets: [] },
  };
  it("is false for a listener in the config a running core holds", () => {
    expect(listenerNotEffective(base, "l1")).toBe(false);
    expect(listenerNotEffective({ ...base, last_apply: { Reloaded: { cut: 0, uncut: 0, failed_listeners: [] } } }, "l1")).toBe(false);
    expect(listenerNotEffective({ ...base, last_apply: { FailedKeptPrevious: { error: "x" } } }, "l1")).toBe(false);
  });
  it("is true when the core is not running or the last apply closed everything", () => {
    expect(listenerNotEffective({ ...base, core: "Stopped" }, "l1")).toBe(true);
    expect(listenerNotEffective({ ...base, core: "Starting" }, "l1")).toBe(true);
    expect(listenerNotEffective({ ...base, core: { Crashed: { exit_code: null } } }, "l1")).toBe(true);
    expect(listenerNotEffective({ ...base, last_apply: { FailedClosed: { error: "x", uncut: 0 } } }, "l1")).toBe(true);
    expect(listenerNotEffective({ ...base, last_apply: { FailedCoreStopped: { error: "x" } } }, "l1")).toBe(true);
  });
  it("is true when mihomo's current config lacks the listener", () => {
    // Retry from the fail-closed empty config rejected again.
    expect(
      listenerNotEffective({ ...base, last_apply: { FailedKeptPrevious: { error: "x" } }, effective_listeners: [] }, "l1"),
    ).toBe(true);
    // A newly added listener whose apply was rejected.
    expect(listenerNotEffective({ ...base, last_apply: { FailedKeptPrevious: { error: "x" } } }, "l2")).toBe(true);
  });
});

describe("delayColor", () => {
  it.each([
    [48, "success"],
    [249, "success"],
    [250, "primary"],
    [399, "primary"],
    [400, "warning"],
    [999, "warning"],
    [0, "error"],
    [null, "error"],
  ] as const)("%s ms -> %s", (ms, color) => expect(delayColor(ms)).toBe(color));
});

describe("delayFailure", () => {
  it.each([
    ["Timeout", "超时"],
    ["Failed", "连接失败"],
    ["NotFound", "未生效"],
    ["NoCore", "内核未运行"],
    [{ CoreUnreachable: "refused" }, "内核无响应"],
    [{ Other: "400: bad" }, "测量失败"],
    [null, "超时"],
    [undefined, "超时"],
  ] as const)("%j -> %s", (error, text) => expect(delayFailure(error).text).toBe(text));

  it("carries the raw message in the detail", () => {
    expect(delayFailure({ CoreUnreachable: "refused" }).detail).toContain("refused");
    expect(delayFailure({ Other: "400: bad" }).detail).toBe("400: bad");
  });
});

describe("delayText", () => {
  it("formats a number", () => expect(delayText({ ms: 42, tested_at: 0 })).toBe("42 ms"));
  it("labels a failure", () => expect(delayText({ ms: null, tested_at: 0, error: "Failed" })).toBe("连接失败"));
});

describe("delayTone", () => {
  it.each([
    [48, "green"],
    [203, "green"],
    [249, "green"],
    [250, "blue"],
    [255, "blue"],
    [399, "blue"],
    [400, "amber"],
    [1200, "amber"],
    [0, "red"],
    [null, "red"],
  ] as const)("%s ms -> %s", (ms, tone) => expect(delayTone(ms)).toBe(tone));

  it("maps tones to Semi Design CSS tokens", () => {
    expect(delayToneColor("green")).toBe("var(--semi-color-success)");
    expect(delayToneColor("blue")).toBe("var(--semi-color-primary)");
    expect(delayToneColor("amber")).toBe("var(--semi-color-warning)");
    expect(delayToneColor("red")).toBe("var(--semi-color-danger)");
    expect(delayToneColor("muted")).toBe("var(--semi-color-text-2)");
    expect(delayToneBgColor("blue")).toBe("var(--semi-color-primary-light-default)");
  });
});

describe("formatDuration", () => {
  it("formats seconds, minutes and hours", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(8500)).toBe("8 秒");
    expect(formatDuration(125_000)).toBe("2 分 5 秒");
    expect(formatDuration(3_720_000)).toBe("1 时 2 分");
  });
});
