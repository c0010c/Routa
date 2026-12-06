import type {
  AiAppConflict,
  AiAppItem,
  ExitMember,
  Listener,
  ManualNode,
  NodeGroup,
  NodeRef,
  ProcessEntry,
  ProcessRule,
  Subscription,
} from '../types/routa';

export function nodeKey(ref: NodeRef): string {
  return 'manual_id' in ref
    ? `m:${ref.manual_id}`
    : `s:${ref.subscription_id}/${ref.name}`;
}

export function memberKey(mem: ExitMember): string {
  if ('group' in mem) {
    return 'Subscription' in mem.group
      ? `gs:${mem.group.Subscription}`
      : `gc:${mem.group.Custom}`;
  }
  return nodeKey(mem);
}

export function isNodeValid(
  subs: Subscription[],
  manuals: ManualNode[],
  ref: NodeRef | null | undefined,
): boolean {
  if (!ref) return false;
  if ('manual_id' in ref) {
    return manuals.some((n) => n.id === ref.manual_id);
  }
  const sub = subs.find((s) => s.id === ref.subscription_id);
  return !!sub && sub.nodes.some((n) => n.name === ref.name);
}

export function nodeLabel(
  subs: Subscription[],
  manuals: ManualNode[],
  ref: NodeRef | null | undefined,
): string {
  if (!ref) return '未选择';
  if ('manual_id' in ref) {
    return manuals.find((n) => n.id === ref.manual_id)?.name ?? '节点已失效（请重选）';
  }
  const sub = subs.find((s) => s.id === ref.subscription_id);
  if (!sub || !sub.nodes.some((n) => n.name === ref.name)) {
    return '节点已失效（请重选）';
  }
  return ref.name;
}

export function proxyNameOf(
  subs: Subscription[],
  manuals: ManualNode[],
  ref: NodeRef,
): string | null {
  if ('manual_id' in ref) {
    const m = manuals.find((n) => n.id === ref.manual_id);
    return m ? `手动/${m.name}` : null;
  }
  const s = subs.find((x) => x.id === ref.subscription_id);
  if (!s || !s.nodes.some((n) => n.name === ref.name)) return null;
  return `${s.name}/${ref.name}`;
}

export function expandMembers(
  subs: Subscription[],
  manuals: ManualNode[],
  groups: NodeGroup[],
  members: ExitMember[],
): NodeRef[] {
  const seen = new Set<string>();
  const out: NodeRef[] = [];
  const push = (ref: NodeRef) => {
    const k = nodeKey(ref);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(ref);
    }
  };
  for (const m of members) {
    if ('group' in m) {
      const grp = m.group;
      if ('Subscription' in grp) {
        const sub = subs.find((s) => s.id === grp.Subscription);
        sub?.nodes.forEach((n) => push({ subscription_id: sub.id, name: n.name }));
      } else {
        const gid = grp.Custom;
        const g = groups.find((x) => x.id === gid);
        g?.members.forEach(push);
        manuals
          .filter((n) => n.groups.includes(gid))
          .forEach((n) => push({ manual_id: n.id }));
      }
    } else {
      push(m);
    }
  }
  return out;
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function middleEllipsis(text: string, maxLen = 46): string {
  if (text.length <= maxLen) return text;
  const keepStart = Math.floor((maxLen - 1) * 0.45);
  const keepEnd = maxLen - 1 - keepStart;
  return `${text.slice(0, keepStart)}…${text.slice(-keepEnd)}`;
}

export function ruleLabel(rule: Pick<ProcessRule, 'name' | 'processes'>): string {
  if (rule.name.trim()) return rule.name.trim();
  const names = Array.from(new Set(rule.processes.map((p) => fileName(p.value))));
  if (names.length === 0) return '未命名规则';
  return names.length === 1 ? names[0] : `${names[0]} 等 ${names.length} 个`;
}

export interface ProcessGroupItem {
  key: string;
  name: string;
  hasName: boolean;
  paths: string[];
}

export function groupsOfProcesses(entries: ProcessEntry[]): ProcessGroupItem[] {
  const out: ProcessGroupItem[] = [];
  for (const e of entries) {
    const name = fileName(e.value);
    const key = name.toLowerCase();
    let g = out.find((x) => x.key === key);
    if (!g) {
      g = { key, name, hasName: false, paths: [] };
      out.push(g);
    }
    if (e.kind === 'Name') g.hasName = true;
    else g.paths.push(e.value);
  }
  return out;
}

export function processChipLabel(g: ProcessGroupItem): string {
  if (g.paths.length === 0) return g.name;
  if (g.hasName) return `${g.name} + ${g.paths.length} 个位置`;
  return g.paths.length > 1 ? `${g.name} · ${g.paths.length} 个位置` : g.name;
}

/** Single Source of Truth: dynamically derive AI App conflicts from enabled manual processRules. */
export function deriveAiAppConflicts(app: AiAppItem, processRules: ProcessRule[]): AiAppConflict[] {
  const procSet = new Set(app.processes.map((p) => p.toLowerCase()));
  const out: AiAppConflict[] = [];
  for (const r of processRules) {
    if (!r.user_enabled) continue;
    for (const e of r.processes) {
      const pname = fileName(e.value);
      if (procSet.has(pname.toLowerCase())) {
        out.push({
          rule_id: r.id,
          rule_name: ruleLabel(r),
          process: pname,
          removes_rule: r.processes.length <= 1,
        });
      }
    }
  }
  return out;
}

/** Scans listeners, manual process rules, AI apps, custom node groups, and node monitor (P0-3). */
export function subscriptionUsages(
  subId: string,
  listeners: Listener[],
  exits: { id: string; kind: any; hidden?: boolean }[],
  rules: ProcessRule[],
  aiApps: AiAppItem[],
  nodeGroups: NodeGroup[],
  monitorMembers: ExitMember[],
): string[] {
  const isSubNode = (n: NodeRef) => 'subscription_id' in n && n.subscription_id === subId;
  const isSubMem = (m: ExitMember) =>
    'group' in m ? 'Subscription' in m.group && m.group.Subscription === subId : isSubNode(m);
  const used = new Set<string>();
  for (const exit of exits) {
    if (exit.hidden) continue;
    const k = exit.kind;
    if (
      typeof k === 'object' &&
      ('Node' in k
        ? isSubNode(k.Node.node)
        : k.Group.members.some(isSubMem) || (!!k.Group.selected && isSubNode(k.Group.selected)))
    ) {
      listeners.filter((l) => l.exit === exit.id).forEach((l) => used.add(`代理「${l.name}」`));
    }
  }
  rules.filter((r) => r.node && isSubNode(r.node)).forEach((r) => used.add(`规则「${ruleLabel(r)}」`));
  aiApps.filter((a) => a.node && isSubNode(a.node)).forEach((a) => used.add(`AI 应用「${a.name}」`));
  nodeGroups.filter((g) => g.members.some(isSubMem)).forEach((g) => used.add(`节点组「${g.name}」`));
  if (monitorMembers.some(isSubMem)) used.add('节点监测');
  return Array.from(used);
}
