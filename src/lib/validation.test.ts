import { setDetectedPlatform } from "./processRule";
import { fieldErrors } from "./validation";

describe("fieldErrors", () => {
  it("places port conflicts on the port field, including the controller port", () => {
    expect(fieldErrors([{ PortConflict: { port: 7891, with: { Listener: "浏览器" } } }]).port).toBe(
      "端口 7891 已被「浏览器」占用",
    );
    expect(fieldErrors([{ PortConflict: { port: 19097, with: "Controller" } }]).port).toBe(
      "端口 19097 已被「控制端口」占用",
    );
  });

  it("places name errors on the name field", () => {
    expect(fieldErrors([{ DuplicateName: { kind: "Listener", name: "a" } }]).name).toContain("a");
    expect(fieldErrors([{ InvalidName: { name: "", reason: "Empty" } }]).name).toBe("名称不能为空");
  });

  it("puts dangling refs and interval errors at form level", () => {
    const r = fieldErrors([
      { DanglingRef: { target: { ListenerExit: { listener: "办公", exit_id: "e1" } } } },
      { IntervalOutOfRange: { field: "DelayTestIntervalMins", value: 0 } },
    ]);
    expect(r.name).toBeUndefined();
    expect(r.port).toBeUndefined();
    expect(r.form).toHaveLength(2);
    expect(r.form[0]).toContain("办公");
    expect(r.form[1]).toContain("测速间隔");
  });

  it("shows a config rejected by mihomo at form level", () => {
    const r = fieldErrors([{ CoreRejected: { message: "proxy 0: '' has unset fields: cipher" } }]);
    expect(r.name).toBeUndefined();
    expect(r.form).toEqual(["mihomo 拒绝了该配置：proxy 0: '' has unset fields: cipher"]);
  });

  it("puts process rule errors at form level", () => {
    const r = fieldErrors([
      { DuplicateProcessRule: { exe_path: "C:\\a.exe" } },
      { InvalidExePath: { exe_path: "a.exe", reason: "NotAbsoluteLocalPath" } },
      { EmptyProcessRule: { rule: "AI" } },
    ]);
    expect(r.name).toBeUndefined();
    expect(r.form).toEqual([
      "C:\\a.exe 已在其他规则中，同一个进程名或路径只能属于一条规则",
      "「a.exe」无效：必须是本地磁盘上的绝对路径（如 C:\\…）",
      "至少添加一个进程",
    ]);
  });

  it("explains a process owned by an app", () => {
    expect(fieldErrors([{ AppProcess: { exe_path: "chatgpt.exe", app: "ChatGPT" } }]).form).toEqual([
      "chatgpt.exe 已由应用「ChatGPT」管理，请在应用页操作",
    ]);
  });

  it("puts interface mismatch and invalid proxy at form level", () => {
    expect(fieldErrors([{ InterfaceMismatch: { exit: "E", node: "ts" } }]).form).toEqual([
      "出口「E」与 Tailscale「ts」的网卡不一致",
    ]);
    expect(fieldErrors([{ InvalidProxy: { name: "a", reason: "MissingType" } }]).form).toEqual(["节点「a」：缺少 type"]);
  });

  it("formats NotAbsoluteLocalPath with Unix copy on macOS/Linux", () => {
    setDetectedPlatform("macos");
    try {
      const r = fieldErrors([
        { InvalidExePath: { exe_path: "usr/bin/curl", reason: "NotAbsoluteLocalPath" } },
      ]);
      expect(r.form[0]).toContain("/");
      expect(r.form[0]).not.toContain("C:\\");
    } finally {
      setDetectedPlatform(undefined);
    }
  });

  it("returns an empty form list when there are no errors", () => {
    expect(fieldErrors([])).toEqual({ form: [] });
  });
});
