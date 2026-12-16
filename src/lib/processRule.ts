import type {
  DesktopCapabilities,
  DesktopPlatform,
  NetInterface,
  NodeRef,
  ProcessEntry,
  ProcessKind,
  ProcessRule,
} from "../bindings";
import i18n from "../i18n";

export interface DesktopBootstrap {
  platform: DesktopPlatform;
  capabilities: DesktopCapabilities;
}

declare global {
  interface Window {
    __ROUTA_DESKTOP_BOOTSTRAP__?: DesktopBootstrap;
  }
}

export function getDesktopBootstrap(): DesktopBootstrap | undefined {
  if (typeof window === "undefined") return undefined;
  return window.__ROUTA_DESKTOP_BOOTSTRAP__;
}

export function resolveDesktopCapabilities(
  caps?: DesktopCapabilities,
): DesktopCapabilities | undefined {
  return caps ?? getDesktopBootstrap()?.capabilities;
}

/** 排除 Routa 自身创建的虚拟 TUN 网卡（`RoutaTun` / `utun1989`），避免出站绑定回环。 */
export function isOwnTunInterface(nic: Pick<NetInterface, "friendly_name" | "mihomo_name">): boolean {
  const f = nic.friendly_name.trim().toLowerCase();
  const m = nic.mihomo_name.trim().toLowerCase();
  return f === "routatun" || m === "routatun" || f === "utun1989" || m === "utun1989";
}

export function selectableOutboundInterfaces(interfaces: NetInterface[]): NetInterface[] {
  return interfaces.filter((i) => !isOwnTunInterface(i));
}

let detectedPlatformOverride: DesktopPlatform | undefined;
let detectedGuardOverride: boolean | undefined;

/** 由应用根组件在拿到后端 `desktop_state.platform` 后同步（单测也可按需覆盖与重置）。 */
export function setDetectedPlatform(platform: DesktopPlatform | undefined): void {
  detectedPlatformOverride = platform;
}

/** 由应用根组件在拿到后端 `desktop_state.capabilities.guard` 后同步（单测也可按需覆盖与重置）。 */
export function setDetectedGuardSupport(supported: boolean | undefined): void {
  detectedGuardOverride = supported;
}

/**
 * 首帧无跳动判定当前平台是否支持系统级阻断（Guard）：
 * 1. 若 `guardState === "Unsupported"`（如单测显式注入），恒返回 `false`；
 * 2. 优先读取同步的 `desktop.capabilities.guard` 或 `App` 已同步的全局能力缓存；
 * 3. 首帧 `desktop_state` 尚未返回前：若有 `guardState` 则按其判定，否则按平台首帧默认值（Windows `true`，macOS `false`）。
 */
export function isGuardSupported(desktopCapGuard?: boolean, guardState?: unknown): boolean {
  if (guardState === "Unsupported") return false;
  if (typeof desktopCapGuard === "boolean") return desktopCapGuard;
  if (typeof detectedGuardOverride === "boolean") return detectedGuardOverride;
  const bootGuard = getDesktopBootstrap()?.capabilities?.guard;
  if (typeof bootGuard === "boolean") return bootGuard;
  if (guardState !== undefined && guardState !== null) return true;
  return detectDesktopPlatform() === "windows";
}

/** 解析当前桌面运行平台：显式参数 > 后端同步值 > 窗口初始化注入 > 真实 WebView UA（忽略 jsdom 宿主 UA 以保持单测确定性）。 */
export function detectDesktopPlatform(platform?: DesktopPlatform): DesktopPlatform {
  if (platform) return platform;
  if (detectedPlatformOverride) return detectedPlatformOverride;
  const bootPlatform = getDesktopBootstrap()?.platform;
  if (bootPlatform) return bootPlatform;
  if (typeof navigator === "undefined") return "windows";
  const ua = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();
  if (ua.includes("jsdom")) return "windows";
  if (ua.includes("mac")) return "macos";
  if (ua.includes("linux")) return "linux";
  return "windows";
}

/** 检测当前是否为 Windows 运行环境。 */
export function isWindowsPlatform(platform?: DesktopPlatform): boolean {
  return detectDesktopPlatform(platform) === "windows";
}

/** Linux 文件系统区分大小写；Windows 与默认 macOS（APFS）按大小写不敏感匹配。 */
export function isCaseSensitivePlatform(platform?: DesktopPlatform): boolean {
  return detectDesktopPlatform(platform) === "linux";
}

export function foldProcessKey(value: string, platform?: DesktopPlatform): string {
  return isCaseSensitivePlatform(platform) ? value : value.toLowerCase();
}

export function sameProcessValue(a: string, b: string, platform?: DesktopPlatform): boolean {
  return foldProcessKey(a, platform) === foldProcessKey(b, platform);
}

/** 进程（进程名或完整路径）的文件名部分。 */
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function ruleNode(rule?: ProcessRule | null): NodeRef | null {
  return rule?.target && rule.target !== "Direct" ? rule.target.Node : null;
}

/** 由「应用」页管理的规则：进程分流页不显示、不可编辑。 */
export const isAppRule = (r: ProcessRule) => r.app_id != null;

/** 输入框里的原始文本 -> 条目值：去引号、`/` 换成 `\`（Windows）、去首尾空白。 */
export function cleanEntry(raw: string): string {
  return raw.trim().replace(/^"|"$/g, "").replace(/\//g, "\\").trim();
}

/** 看起来像路径就按路径，否则按进程名。 */
export function defaultKind(raw: string): ProcessKind {
  return /[\\/:]/.test(raw) ? "Path" : "Name";
}

/** 将应用配置里的进程字符串解析为 ProcessEntry（兼容历史纯进程名与路径）。 */
export function entryFromString(raw: string): ProcessEntry {
  const v = raw.trim();
  const kind = defaultKind(v);
  return { kind, value: kind === "Path" ? v : fileName(v) };
}

/** 一个程序（按文件名）在规则里的所有条目。 */
export interface ProcessGroup {
  key: string;
  name: string;
  hasName: boolean;
  paths: string[];
}

export function groupsOf(entries: ProcessEntry[], platform?: DesktopPlatform): ProcessGroup[] {
  const out: ProcessGroup[] = [];
  for (const e of entries) {
    const name = fileName(e.value);
    const key = foldProcessKey(name, platform);
    let g = out.find((x) => x.key === key);
    if (!g) out.push((g = { key, name, hasName: false, paths: [] }));
    if (e.kind === "Name") g.hasName = true;
    else g.paths.push(e.value);
  }
  return out;
}

export function chipLabel(g: ProcessGroup): string {
  if (g.paths.length === 0) return g.name;
  if (g.hasName) return i18n.t("common:processRule.chipNameAndPaths", { name: g.name, count: g.paths.length });
  return g.paths.length > 1
    ? i18n.t("common:processRule.chipPaths", { name: g.name, count: g.paths.length })
    : g.name;
}

/** 规则的显示名：名称为空时按程序分组，多个程序时写成「a.exe 等 3 个」。 */
export function ruleLabel(rule: Pick<ProcessRule, "name" | "processes">, platform?: DesktopPlatform): string {
  if (rule.name.trim()) return rule.name.trim();
  const gs = groupsOf(rule.processes, platform);
  if (gs.length === 0) return i18n.t("common:processRule.unnamedRule");
  return gs.length === 1
    ? gs[0].name
    : i18n.t("common:processRule.multiProcessLabel", { first: gs[0].name, count: gs.length });
}

/** 冲突：进程名和进程名、同一个路径和同一个路径。进程名和路径不冲突（路径优先）。 */
const overlaps = (a: ProcessEntry, b: ProcessEntry, platform?: DesktopPlatform) =>
  a.kind === b.kind &&
  (a.kind === "Path"
    ? sameProcessValue(a.value, b.value, platform)
    : sameProcessValue(fileName(a.value), fileName(b.value), platform));

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 校验一个条目。`entries` 是本规则全部条目（可含 `e` 自身，按引用排除）；`others` 是其他规则（含停用）。 */
export function entryError(
  e: ProcessEntry,
  entries: ProcessEntry[],
  others: ProcessRule[],
  platform?: DesktopPlatform,
): string | undefined {
  const v = e.value.trim();
  if (hasControlChars(v)) return i18n.t("validation:exePathProblem.ControlChars");

  if (isWindowsPlatform(platform)) {
    // 只收本地盘符路径：UNC（\\server\share）与 \\?\ 之类的设备路径服务端也会拒收。
    if (e.kind === "Path" && !/^[a-zA-Z]:\\/.test(v)) return i18n.t("common:processRule.notFullPath");
    if (!/\.exe$/i.test(v)) return i18n.t("common:processRule.notExe", { name: fileName(v) });
    if (e.kind === "Path" && /[,;]/.test(v)) return i18n.t("validation:exePathProblem.InvalidChars");
    if (e.kind === "Name" && /[,;*?"]/.test(v)) return i18n.t("validation:exePathProblem.ProcessNameInvalidChars");
  } else if (e.kind === "Path") {
    if (!v.startsWith("/") || v === "/" || v.endsWith("/")) {
      return i18n.t("common:processRule.notUnixFullPath");
    }
    if (/[,;]/.test(v)) return i18n.t("validation:exePathProblem.InvalidChars");
  } else {
    if (!v) return i18n.t("validation:exePathProblem.ProcessNameEmpty");
    if (/[\\/:]/.test(v)) return i18n.t("validation:exePathProblem.ProcessNameContainsPathUnix");
    if (/[,;*?"]/.test(v)) return i18n.t("validation:exePathProblem.ProcessNameInvalidChars");
  }

  if (entries.some((x) => x !== e && overlaps(x, e, platform))) {
    return i18n.t("common:processRule.alreadyInRule");
  }
  const owner = others.find((r) => r.processes.some((x) => overlaps(x, e, platform)));
  if (owner)
    return e.kind === "Name"
      ? i18n.t("common:processRule.nameConflict", { rule: ruleLabel(owner, platform) })
      : i18n.t("common:processRule.pathConflict", { rule: ruleLabel(owner, platform) });
  return undefined;
}

const isActive = (r: ProcessRule) => r.user_enabled;

/** 其他启用规则里，用路径单独接管了这个程序某些位置的规则（路径优先）。 */
export function pathOwners(
  name: string,
  others: ProcessRule[],
  platform?: DesktopPlatform,
): { rule: ProcessRule; path: string }[] {
  return others
    .filter((r) => isActive(r))
    .flatMap((r) =>
      r.processes
        .filter((x) => x.kind === "Path" && sameProcessValue(fileName(x.value), name, platform))
        .map((x) => ({ rule: r, path: x.value })),
    );
}

/** 按进程名阻断时会自动记录位置的程序名。 */
export function learningNames(rule: Pick<ProcessRule, "on_fault" | "processes">, platform?: DesktopPlatform): string[] {
  return rule.on_fault === "Block"
    ? groupsOf(rule.processes, platform)
        .filter((g) => g.hasName)
        .map((g) => g.name)
    : [];
}

/** 不会记录的位置：属于其他启用规则的路径。 */
export function skippedOf(rule: ProcessRule, others: ProcessRule[], platform?: DesktopPlatform) {
  return learningNames(rule, platform).flatMap((n) => pathOwners(n, others, platform));
}

/** 保存后新增的"会记录位置"的程序名（用于保存前提示）。 */
export function newlyLearning(
  before: ProcessRule | undefined,
  after: ProcessRule,
  platform?: DesktopPlatform,
): string[] {
  const prev = before ? learningNames(before, platform) : [];
  return learningNames(after, platform).filter((n) => !prev.some((x) => sameProcessValue(x, n, platform)));
}

/** 启用且故障时阻断的规则。 */
export function blockingRules(rules: ProcessRule[]): ProcessRule[] {
  return rules.filter((r) => isActive(r) && r.on_fault === "Block");
}
