import Refresh from "@mui/icons-material/Refresh";
import { Box, Button, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { useState } from "react";
import { useModel, useStatus, useTestDelays } from "../../api/client";
import type { AiAppView, AiTarget, Model } from "../../bindings";
import { FixedCardGrid } from "../../components/FixedCardGrid";
import { FormDialog } from "../../components/FormDialog";
import { NodeCard } from "../../components/NodeCard";
import { SearchField } from "../../components/SearchField";
import { memberKey, proxyNameOf } from "../../lib/refs";
import { AppAvatar } from "./AppCard";

export type AiNodeMode = "pick" | "enable" | "launch";

/** Stable key of a target, shared with exit members (`s:` / `m:` nodes, `gs:` / `gc:` groups). */
export function aiTargetKey(t: AiTarget): string {
  return "Node" in t ? memberKey(t.Node.node) : memberKey({ group: t.Group.group });
}

interface Choice {
  key: string;
  name: string;
  source: string;
  protocol: string;
  target: AiTarget;
  /** Delay-table key; null for groups, which have no delay of their own. */
  proxy: string | null;
}

/** Subscriptions (each led by its 「自动选择」), then manual nodes, then node groups. */
function choiceGroups(m: Model): { title: string; items: Choice[] }[] {
  const subs = m.subscriptions.map((s) => ({
    title: s.name,
    items: [
      { key: `gs:${s.id}`, name: "自动选择", source: s.name, protocol: "自动", target: { Group: { group: { Subscription: s.id } } }, proxy: null },
      ...s.nodes.map((n): Choice => {
        const ref = { subscription_id: s.id, name: n.name };
        return { key: memberKey(ref), name: n.name, source: s.name, protocol: n.proxy_type, target: { Node: { node: ref } }, proxy: proxyNameOf(m, ref) };
      }),
    ],
  }));
  const manual = m.manual_nodes.map((n): Choice => {
    const ref = { manual_id: n.id };
    const tailscale = "Tailscale" in n.kind;
    const protocol = tailscale ? "Tailscale" : "Proxy" in n.kind ? String((n.kind.Proxy.raw as Record<string, unknown>)?.type ?? "代理") : "代理";
    return { key: memberKey(ref), name: n.name, source: tailscale ? "Tailscale" : "手动节点", protocol, target: { Node: { node: ref } }, proxy: proxyNameOf(m, ref) };
  });
  const groups = m.node_groups.map((g): Choice => ({
    key: `gc:${g.id}`, name: g.name, source: "节点组", protocol: "节点组", target: { Group: { group: { Custom: g.id } } }, proxy: null,
  }));
  return [...subs, { title: "手动节点", items: manual }, { title: "节点组", items: groups }];
}

const FOOTER: Record<AiNodeMode, { hint: string; confirm: string }> = {
  pick: { hint: "切换后新连接立即使用新节点", confirm: "确定" },
  enable: { hint: "选择节点后开启代理", confirm: "开启代理" },
  launch: { hint: "先开启代理，生效后再启动应用", confirm: "开启代理并启动" },
};

/** The previous node's name when it was a subscription node that disappeared. */
function lostNode(app: AiAppView): string | null {
  if (!app.target || app.target_valid || !("Node" in app.target)) return null;
  const n = app.target.Node.node;
  return "subscription_id" in n ? n.name : null;
}

export function AiNodeDialog({ app, initial, mode, onClose, onConfirm }: {
  app: AiAppView;
  initial: AiTarget | null;
  mode: AiNodeMode;
  onClose: () => void;
  onConfirm: (target: AiTarget) => void;
}) {
  const model = useModel();
  const status = useStatus();
  const test = useTestDelays();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(initial ? aiTargetKey(initial) : null);
  const m = model.data;
  const q = search.trim().toLowerCase();
  const groups = m ? choiceGroups(m) : [];
  const shown = groups
    .map((g) => ({ ...g, items: g.items.filter((c) => !q || `${c.name} ${c.source} ${c.protocol}`.toLowerCase().includes(q)) }))
    .filter((g) => g.items.length > 0);
  const proxies = shown.flatMap((g) => g.items.flatMap((c) => (c.proxy ? [c.proxy] : [])));
  const chosen = groups.flatMap((g) => g.items).find((c) => c.key === selected) ?? null;
  const lost = lostNode(app);
  const footer = FOOTER[mode];

  return (
    <FormDialog
      onClose={onClose}
      maxWidth={false}
      sx={{ "& .MuiDialog-paper": { width: 680, maxWidth: "calc(100vw - 40px)", height: 600 } }}
    >
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <AppAvatar app={app} size={28} />
        <Box component="span" sx={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          为「{app.name}」选择节点
        </Box>
        <Button
          size="small"
          startIcon={<Refresh sx={{ fontSize: 18 }} />}
          disabled={test.isPending || proxies.length === 0}
          onClick={() => test.mutate(proxies)}
        >
          测速
        </Button>
      </DialogTitle>
      <Box sx={{ px: 3, pb: 1, flexShrink: 0 }}>
        <SearchField label="搜索节点" value={search} onChange={setSearch} sx={{ width: "100%" }} />
        {lost && (
          <Typography variant="caption" sx={{ display: "block", color: "warning.main", mx: 1.75, mt: 0.5 }}>
            原节点「{lost}」已不在订阅中，请重新选择
          </Typography>
        )}
      </Box>
      <DialogContent sx={{ px: 3, pt: 0, scrollbarGutter: "stable" }}>
        {shown.map((g, i) => (
          <Box key={g.title} role="radiogroup" aria-label={g.title}>
            <Typography variant="caption" color="text.secondary" sx={{ display: "flex", gap: 1, mt: i === 0 ? 0.5 : 2, mb: 1 }}>
              <span>{g.title}</span>
              <span>{g.items.length}</span>
            </Typography>
            <FixedCardGrid width={190} stretch sx={{ gap: 1 }}>
              {g.items.map((c) => (
                <NodeCard
                  key={c.key}
                  name={c.name}
                  source={c.source}
                  protocol={c.protocol}
                  showDelay={c.proxy !== null}
                  delay={c.proxy ? status.data?.delays[c.proxy] : undefined}
                  running={status.data?.core === "Running"}
                  pending={test.isPending && !!c.proxy && !!test.variables?.[0]?.includes(c.proxy)}
                  selected={c.key === selected}
                  actions={[]}
                  onSelect={() => setSelected(c.key)}
                />
              ))}
            </FixedCardGrid>
          </Box>
        ))}
        {m && shown.length === 0 && (
          <Typography sx={{ py: 6, textAlign: "center", color: "text.secondary" }}>
            {q ? "没有匹配的节点" : "暂无可选节点，请先添加订阅或节点。"}
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Typography variant="caption" color="text.secondary" noWrap sx={{ flex: 1, minWidth: 0, pl: 1 }}>
          {footer.hint}
        </Typography>
        <Button onClick={onClose}>取消</Button>
        <Button variant="contained" disabled={!chosen} onClick={() => chosen && onConfirm(chosen.target)}>
          {footer.confirm}
        </Button>
      </DialogActions>
    </FormDialog>
  );
}
