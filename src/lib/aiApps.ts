import type { AiAppView, AiTarget, Model, NodeFailurePolicy } from "../bindings";
import { formatRate } from "./format";
import { nodeLabel, resolves } from "./refs";

/** Prefix of the hidden listener / exit / process rule ids the backend generates for AI apps. */
export const AI_PREFIX = "ai-app:";

/** Id of the process rule (and listener) the backend generates for an AI app. */
export const aiRuleId = (id: string) => `${AI_PREFIX}${id}`;

export type NodeLine =
  | { kind: "pending" }
  | { kind: "launching" }
  | { kind: "dead"; policy: NodeFailurePolicy }
  | { kind: "none" }
  /** Switched on, but the app is no longer found on this machine. */
  | { kind: "missing" }
  | { kind: "node"; label: string; on: boolean };

export function nodeLine(app: AiAppView, opts: { pending: boolean; launching: boolean; label: string | null }): NodeLine {
  if (opts.pending) return { kind: "pending" };
  if (opts.launching) return { kind: "launching" };
  if (app.enabled && !app.target_valid) return { kind: "dead", policy: app.on_node_failure };
  if (app.enabled && !app.installed) return { kind: "missing" };
  if (!app.target) return { kind: "none" };
  return { kind: "node", label: opts.label ?? "", on: app.enabled };
}

/** Display name of an app's target; null when the reference no longer resolves. */
export function targetLabel(model: Model, t: AiTarget): string | null {
  if ("Node" in t) {
    const r = t.Node.node;
    if (!resolves(model, r)) return null;
    return nodeLabel(model, r);
  }
  const g = t.Group.group;
  if ("Subscription" in g) {
    const s = model.subscriptions.find((x) => x.id === g.Subscription);
    return s ? `${s.name}（自动选择）` : null;
  }
  return model.node_groups.find((x) => x.id === g.Custom)?.name ?? null;
}

export const NOT_FOUND = "未检测到该应用";

/** Cards shown on the page: installed apps, plus switched-on ones that went missing (so they can be turned off). */
export const shownApps = (apps: AiAppView[]) => apps.filter((a) => a.installed || a.enabled);

export function nodeTooltip(app: AiAppView, traffic?: { up: number; down: number }): string {
  const lines = [app.installed ? "" : NOT_FOUND, app.description, `进程：${app.processes.join("、")}`];
  if (app.enabled && traffic) lines.push(`↑ ${formatRate(traffic.up)} ↓ ${formatRate(traffic.down)}`);
  return lines.filter((l) => l !== "").join("\n");
}
