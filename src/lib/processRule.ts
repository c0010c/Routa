import type { DesktopPlatform, NodeRef, ProcessEntry, ProcessKind, ProcessRule } from "../bindings";
import i18n from "../i18n";

/** 进程（进程名或完整路径）的文件名部分。 */
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function ruleNode(rule?: ProcessRule | null): NodeRef | null {
  return rule?.target && rule.target !== "Direct" ? rule.target.Node : null;
}

/** 由「应用」页管理的规则：进程分流页不显示、不可编辑。 */
export const isAppRule = (r: ProcessRule) => r.app_id != null;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** 输入框里的原始文本 -> 条目值：去引号、`/` 换成 `\`、去首尾空白。 */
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

/** 检测当前是否为 Windows 运行环境（优先读取后端下发的 platform 字段，避免多源 UA 判断）。 */
export function isWindowsPlatform(platform?: DesktopPlatform): boolean {
  if (platform) return platform === "windows";
  if (typeof navigator === "undefined") return true;
  const ua = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();
  if (ua.includes("mac") || ua.includes("linux")) return false;
  return true;
}

/** 一个程序（按文件名）在规则里的所有条目。 */
export interface ProcessGroup {
  key: string;
  name: string;
  hasName: boolean;
  paths: string[];
}

export function groupsOf(entries: ProcessEntry[]): ProcessGroup[] {
  const out: ProcessGroup[] = [];
  for (const e of entries) {
    const name = fileName(e.value);
    const key = name.toLowerCase();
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
export function ruleLabel(rule: Pick<ProcessRule, "name" | "processes">): string {
  if (rule.name.trim()) return rule.name.trim();
  const gs = groupsOf(rule.processes);
  if (gs.length === 0) return i18n.t("common:processRule.unnamedRule");
  return gs.length === 1
    ? gs[0].name
    : i18n.t("common:processRule.multiProcessLabel", { first: gs[0].name, count: gs.length });
}

/** 冲突：进程名和进程名、同一个路径和同一个路径。进程名和路径不冲突（路径优先）。 */
const overlaps = (a: ProcessEntry, b: ProcessEntry) =>
  a.kind === b.kind && (a.kind === "Path" ? same(a.value, b.value) : same(fileName(a.value), fileName(b.value)));

/** 校验一个条目。`entries` 是本规则全部条目（可含 `e` 自身，按引用排除）；`others` 是其他规则（含停用）。 */
export function entryError(e: ProcessEntry, entries: ProcessEntry[], others: ProcessRule[]): string | undefined {
  const v = e.value.trim();
  // 只收本地盘符路径：UNC（\\server\share）与 \\?\ 之类的设备路径服务端也会拒收。
  if (e.kind === "Path" && !/^[a-zA-Z]:\\/.test(v)) return i18n.t("common:processRule.notFullPath");
  if (!/\.exe$/i.test(v)) return i18n.t("common:processRule.notExe", { name: fileName(v) });
  if (entries.some((x) => x !== e && overlaps(x, e))) return i18n.t("common:processRule.alreadyInRule");
  const owner = others.find((r) => r.processes.some((x) => overlaps(x, e)));
  if (owner)
    return e.kind === "Name"
      ? i18n.t("common:processRule.nameConflict", { rule: ruleLabel(owner) })
      : i18n.t("common:processRule.pathConflict", { rule: ruleLabel(owner) });
  return undefined;
}

const isActive = (r: ProcessRule) => r.user_enabled;

/** 其他启用规则里，用路径单独接管了这个程序某些位置的规则（路径优先）。 */
export function pathOwners(
  name: string,
  others: ProcessRule[],
): { rule: ProcessRule; path: string }[] {
  return others
    .filter((r) => isActive(r))
    .flatMap((r) =>
      r.processes
        .filter((x) => x.kind === "Path" && same(fileName(x.value), name))
        .map((x) => ({ rule: r, path: x.value })),
    );
}

/** 按进程名阻断时会自动记录位置的程序名。 */
export function learningNames(rule: Pick<ProcessRule, "on_fault" | "processes">): string[] {
  return rule.on_fault === "Block" ? groupsOf(rule.processes).filter((g) => g.hasName).map((g) => g.name) : [];
}

/** 不会记录的位置：属于其他启用规则的路径。 */
export function skippedOf(rule: ProcessRule, others: ProcessRule[]) {
  return learningNames(rule).flatMap((n) => pathOwners(n, others));
}

/** 保存后新增的"会记录位置"的程序名（用于保存前提示）。 */
export function newlyLearning(before: ProcessRule | undefined, after: ProcessRule): string[] {
  const prev = before ? learningNames(before) : [];
  return learningNames(after).filter((n) => !prev.some((x) => same(x, n)));
}

/** 启用且故障时阻断的规则。 */
export function blockingRules(rules: ProcessRule[]): ProcessRule[] {
  return rules.filter((r) => isActive(r) && r.on_fault === "Block");
}
