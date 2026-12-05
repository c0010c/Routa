import type { ComponentState, GuardState, ProcRouteStatus } from "../bindings";

export function serviceLabel(component?: ComponentState) {
  if (!component) return "检测中…";
  if (typeof component === "object") return `异常 · ${component.Error.message}`;
  return {
    Running: "运行中", NotInstalled: "未安装", Stopped: "已停止",
    NeedsUpdate: "需要更新", OwnedByOtherUser: "被其他用户占用",
  }[component];
}

export function guardLabel(guard?: GuardState) {
  if (!guard) return "检测中…";
  if (typeof guard === "object") return `降级 · ${guard.Degraded.reason}`;
  return { Active: "生效中", Inactive: "未启用", Unsupported: "本平台不支持" }[guard];
}

export function tunLabel(status?: ProcRouteStatus) {
  if (!status) return "检测中…";
  if (status.guard_state === "Unsupported") return "本平台不支持";
  return status.tun_ready ? "已就绪" : "未就绪";
}
