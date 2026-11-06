import { fieldErrors } from "./validation";

describe("fieldErrors", () => {
  it("places port conflicts on the port field, including the controller port", () => {
    expect(fieldErrors([{ PortConflict: { port: 7891, with: "浏览器" } }]).port).toBe(
      "端口 7891 已被「浏览器」占用",
    );
    expect(fieldErrors([{ PortConflict: { port: 19097, with: "控制端口" } }]).port).toBe(
      "端口 19097 已被「控制端口」占用",
    );
  });

  it("places name errors on the name field", () => {
    expect(fieldErrors([{ DuplicateName: { kind: "listener", name: "a" } }]).name).toContain("a");
    expect(fieldErrors([{ InvalidName: { name: "", reason: "名称不能为空" } }]).name).toBe("名称不能为空");
  });

  it("puts dangling refs and interval errors at form level", () => {
    const r = fieldErrors([
      { DanglingRef: { what: "Listener「办公」" } },
      { IntervalOutOfRange: { field: "测速间隔", value: 0 } },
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
      { DuplicateProcessRule: { exe_path: "C:\a.exe" } },
      { InvalidExePath: { exe_path: "a.exe", reason: "必须是绝对路径" } },
      { ListenerTypeNotAllowed: { listener: "办公" } },
      { TooManyProcessRules: { max: 32 } },
      { EmptyProcessRule: { rule: "AI" } },
      { ProcessNameCannotBlock: { rule: "AI" } },
    ]);
    expect(r.name).toBeUndefined();
    expect(r.form).toEqual([
      "C:\a.exe 已在其他规则中，一个程序只能属于一条规则",
      "「a.exe」无效：必须是绝对路径",
      "Listener「办公」是 HTTP 类型，不能用于进程分流",
      "启用的规则里最多一共 32 个进程",
      "至少添加一个进程",
      "按进程名匹配时，组件故障时只能直连；需要阻断请在高级选项里打开「按完整路径匹配」",
    ]);
  });

  it("puts interface mismatch and invalid proxy at form level", () => {
    expect(fieldErrors([{ InterfaceMismatch: { exit: "E", node: "ts" } }]).form).toEqual([
      "出口「E」与 Tailscale「ts」的网卡不一致",
    ]);
    expect(fieldErrors([{ InvalidProxy: { name: "a", reason: "缺少 type" } }]).form).toEqual(["节点「a」：缺少 type"]);
  });

  it("names the AI app that already proxies a program", () => {
    expect(fieldErrors([{ ProcessUsedByAiApp: { exe_path: "cursor.exe", app: "Cursor" } }]).form).toEqual([
      "cursor.exe 正由 AI 应用「Cursor」代理，请先在「AI 应用」页关闭",
    ]);
  });

  it("returns an empty form list when there are no errors", () => {
    expect(fieldErrors([])).toEqual({ form: [] });
  });
});
