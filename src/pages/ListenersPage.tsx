import { useMemo, useRef, useState } from "react";
import {
  Button,
  Collapse,
  Dropdown,
  Empty,
  Input,
  Modal,
  Radio,
  RadioGroup,
  Select,
  Switch,
  Toast,
  Tooltip,
  Typography,
} from "@douyinfe/semi-ui-19";
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconCopy,
  IconDelete,
  IconGlobe,
  IconMore,
  IconPlus,
  IconSearch,
} from "@douyinfe/semi-icons";
import type {
  Exit,
  ExitKind,
  ExitMember,
  GroupStrategy,
  Listener,
  ListenerType,
  Model,
  NodeRef,
  PortRule,
  RuleAction,
} from "../bindings";
import {
  errorMessage,
  isValidationError,
  useDeleteListener,
  useModel,
  useSaveExit,
  useSaveListener,
  useSaveProxy,
  useSelectGroupMember,
  useStatus,
  useTestDelays,
  useTraffic,
  validationText,
} from "../api/client";
import { desktopApi, useDesktopMutation, useDesktopState } from "../api/desktop";
import { delayText, delayTone, formatBytes, formatRate } from "../lib/format";
import { visibleExits, visibleListeners } from "../lib/hidden";
import { expandMembers, memberKey, nodeKey, nodeLabel, proxyNameOf } from "../lib/refs";
import { ConfirmDeleteModal } from "../components/ConfirmModal";
import { NodePickerModal } from "../components/NodePickerModal";
import {
  getWindowBodyContainer,
  InlineAlert,
  PageFrame,
  PickerTrigger,
  scrollExpandedIntoView,
} from "../components/Primitives";
import { useApplyResult } from "../components/ApplyResultSnackbar";

const STRATEGY_LABEL = {
  UrlTest: "自动测速",
  Fallback: "故障转移",
  LoadBalance: "负载均衡",
  Select: "手动选择",
} as const;

const TYPE_LABEL = {
  Mixed: "Mixed",
  Http: "HTTP",
  Socks: "SOCKS5",
} as const;

function proposePort(existing: Listener[]): number {
  const used = new Set(existing.map((l) => l.port));
  for (let p = 7881; p <= 65535; p++) {
    if (!used.has(p)) return p;
  }
  return 7881;
}

export function newListener(existing: Listener[]): Listener {
  return {
    id: `lis-${Date.now()}`,
    name: "",
    listener_type: "Mixed",
    listen: "127.0.0.1",
    port: proposePort(existing),
    auth: null,
    exit: null,
    user_enabled: true,
    routing: null,
  };
}

function isValidCidr(v: string): boolean {
  const m = v.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
  if (!m) return false;
  const octets = m.slice(1, 5).map(Number);
  const prefix = Number(m[5]);
  return octets.every((o) => o >= 0 && o <= 255) && prefix >= 0 && prefix <= 32;
}

function MemberMultiSelect({
  model,
  delays,
  value,
  onChange,
}: {
  model: Model | undefined;
  delays: Partial<Record<string, { ms: number | null }>>;
  value: ExitMember[];
  onChange: (members: ExitMember[]) => void;
}) {
  const optionGroups = useMemo(() => {
    if (!model) return [];
    return [
      {
        label: "订阅整组",
        children: model.subscriptions.map((s) => ({
          key: `gs:${s.id}`,
          member: { group: { Subscription: s.id } } as ExitMember,
          label: `${s.name}（整组 · ${s.nodes.length}）`,
        })),
      },
      {
        label: "自建分组",
        children: model.node_groups.map((g) => ({
          key: `gc:${g.id}`,
          member: { group: { Custom: g.id } } as ExitMember,
          label: `${g.name}（整组 · ${expandMembers(model, [{ group: { Custom: g.id } }]).length}）`,
        })),
      },
      ...model.subscriptions.map((s) => ({
        label: s.name,
        children: s.nodes.map((n) => {
          const proxy = `${s.name}/${n.name}`;
          const ms = delays[proxy]?.ms;
          return {
            key: `s:${s.id}/${n.name}`,
            member: { subscription_id: s.id, name: n.name } as ExitMember,
            label: ms != null ? `${n.name} (${ms} ms)` : n.name,
          };
        }),
      })),
      {
        label: "手动节点",
        children: model.manual_nodes.map((n) => ({
          key: `m:${n.id}`,
          member: { manual_id: n.id } as ExitMember,
          label: n.name,
        })),
      },
    ];
  }, [model, delays]);

  const flat = useMemo(() => optionGroups.flatMap((g) => g.children), [optionGroups]);
  const selectedKeys = value.map(memberKey);

  return (
    <Select
      multiple
      filter
      placeholder="选择节点或整组作为策略成员"
      style={{ width: "100%" }}
      value={selectedKeys}
      onChange={(vals) => {
        const keys = Array.isArray(vals) ? vals.map(String) : [];
        const next = keys
          .map((k) => flat.find((o) => o.key === k)?.member)
          .filter((m): m is ExitMember => !!m);
        onChange(next);
      }}
    >
      {optionGroups.map((g) =>
        g.children.length > 0 ? (
          <Select.OptGroup key={g.label} label={g.label}>
            {g.children.map((c) => (
              <Select.Option key={c.key} value={c.key}>
                {c.label}
              </Select.Option>
            ))}
          </Select.OptGroup>
        ) : null,
      )}
    </Select>
  );
}

export function ListenerFormModal({
  listener,
  initialNode,
  onClose,
}: {
  listener: Listener;
  initialNode?: NodeRef;
  onClose: () => void;
}) {
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const saveProxy = useSaveProxy({ errorFeedback: "local" });

  const listeners = useMemo(() => (model ? visibleListeners(model) : []), [model]);
  const exits = useMemo(() => (model ? visibleExits(model) : []), [model]);
  const isEdit = listeners.some((x) => x.id === listener.id);
  const existingExit: Exit = exits.find((e) => e.id === listener.exit) ?? {
    id: `proxy-${listener.id}`,
    name: `代理-${listener.id}`,
    interface: null,
    kind: initialNode ? ({ Node: { node: initialNode } } as ExitKind) : ("Direct" as ExitKind),
  };

  const [name, setName] = useState(listener.name);
  const [port, setPort] = useState(String(listener.port));
  const [listenerType, setListenerType] = useState<ListenerType>(listener.listener_type);
  const [userEnabled, setUserEnabled] = useState(listener.user_enabled);
  const [allowLan, setAllowLan] = useState(
    !["127.0.0.1", "::1", "localhost"].includes(listener.listen),
  );
  const [iface, setIface] = useState<string | null>(existingExit.interface);
  const [authEnabled, setAuthEnabled] = useState(Boolean(listener.auth));
  const [username, setUsername] = useState(listener.auth?.username ?? "");
  const [password, setPassword] = useState(listener.auth?.password ?? "");

  const [mode, setMode] = useState<"rules" | "forward" | "direct">(
    listener.routing ? "rules" : existingExit.kind === "Direct" ? "direct" : "forward",
  );
  const [destKind, setDestKind] = useState<"Node" | "Group">(
    typeof existingExit.kind === "object" && "Group" in existingExit.kind ? "Group" : "Node",
  );
  const [singleNode, setSingleNode] = useState<NodeRef | null>(
    typeof existingExit.kind === "object" && "Node" in existingExit.kind
      ? existingExit.kind.Node.node
      : (initialNode ?? null),
  );
  const [strategy, setStrategy] = useState<GroupStrategy>(
    typeof existingExit.kind === "object" && "Group" in existingExit.kind
      ? existingExit.kind.Group.strategy
      : "UrlTest",
  );
  const [members, setMembers] = useState<ExitMember[]>(
    typeof existingExit.kind === "object" && "Group" in existingExit.kind
      ? existingExit.kind.Group.members
      : [],
  );
  const [selectedInGroup, setSelectedInGroup] = useState<NodeRef | null>(
    typeof existingExit.kind === "object" && "Group" in existingExit.kind
      ? existingExit.kind.Group.selected
      : null,
  );

  const [rules, setRules] = useState<PortRule[]>(listener.routing?.rules ?? []);
  const [unmatched, setUnmatched] = useState<RuleAction>(listener.routing?.unmatched ?? "Proxy");
  const [probeInput, setProbeInput] = useState("");
  const [probeResult, setProbeResult] = useState("");
  const [pickingSingle, setPickingSingle] = useState(false);
  const [pickingGroupNode, setPickingGroupNode] = useState(false);
  const [error, setError] = useState("");
  const [nameErr, setNameErr] = useState("");
  const [portErr, setPortErr] = useState("");
  const [destErr, setDestErr] = useState("");

  const nameInputRef = useRef<HTMLInputElement>(null);
  const portInputRef = useRef<HTMLInputElement>(null);
  const advRef = useRef<HTMLDivElement>(null);

  const updateRules = (next: PortRule[]) => {
    setRules(next);
    setProbeResult("");
  };

  const moveRule = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= rules.length) return;
    const copy = [...rules];
    [copy[index], copy[target]] = [copy[target], copy[index]];
    updateRules(copy);
  };

  const handleMembersChange = (nextMembers: ExitMember[]) => {
    setMembers(nextMembers);
    if (destErr) setDestErr("");
    if (selectedInGroup && model) {
      const expanded = expandMembers(model, nextMembers);
      if (!expanded.some((r) => nodeKey(r) === nodeKey(selectedInGroup))) {
        setSelectedInGroup(null);
      }
    }
  };

  const verifyRule = () => {
    const input = probeInput.trim().toLowerCase();
    if (!input) return;
    const match = rules.find((r) => {
      const v = r.value.trim().toLowerCase();
      if (!v) return false;
      if (r.matcher === "Domain") return input === v;
      if (r.matcher === "DomainSuffix") return input === v || input.endsWith(`.${v}`);
      if (!isValidCidr(v)) return false;
      const [ip, prefix] = v.split("/");
      const num = (s: string) => s.split(".").reduce((a, b) => (a * 256 + Number(b)) >>> 0, 0);
      const bits = Number(prefix);
      return (
        /^\d+\.\d+\.\d+\.\d+$/.test(input) &&
        (bits === 0 || num(input) >>> (32 - bits) === num(ip) >>> (32 - bits))
      );
    });
    const actText = { Proxy: "代理", Direct: "直连", Reject: "阻断" };
    setProbeResult(
      `${match ? `匹配 ${match.value}` : "未匹配规则"} → ${actText[match?.action ?? unmatched]}`,
    );
  };

  const submit = async () => {
    setError("");
    setNameErr("");
    setPortErr("");
    setDestErr("");

    if (!name.trim()) {
      setNameErr("请输入代理名称");
      nameInputRef.current?.focus();
      return;
    }
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      setPortErr("端口需在 1–65535 之间");
      portInputRef.current?.focus();
      return;
    }
    if (listeners.some((x) => x.id !== listener.id && x.port === p)) {
      setPortErr(`端口 ${p} 已被其他代理占用`);
      portInputRef.current?.focus();
      return;
    }

    if (mode === "rules") {
      for (let i = 0; i < rules.length; i++) {
        const v = rules[i].value.trim();
        if (!v) {
          setError(`第 ${i + 1} 条规则的匹配内容不能为空`);
          return;
        }
        if (rules[i].matcher === "Ipv4Cidr" && !isValidCidr(v)) {
          setError(`第 ${i + 1} 条规则「${v}」不是有效的 IPv4 CIDR（例如 192.168.0.0/16）`);
          return;
        }
      }
    }

    let kind: ExitKind = "Direct";
    if (mode !== "direct") {
      if (destKind === "Node") {
        if (!singleNode) {
          setDestErr("请选择一个出口节点");
          return;
        }
        kind = { Node: { node: singleNode } };
      } else {
        if (!members.length) {
          setDestErr("请至少添加一个策略组成员");
          return;
        }
        kind = {
          Group: {
            strategy,
            members,
            selected: strategy === "Select" ? selectedInGroup : null,
          },
        };
      }
    }

    const nextExit: Exit = {
      ...existingExit,
      name: isEdit ? existingExit.name : `代理-${name.trim()}`,
      interface: iface,
      kind,
    };

    const nextListener: Listener = {
      ...listener,
      name: name.trim(),
      port: p,
      listener_type: listenerType,
      listen: allowLan ? "0.0.0.0" : "127.0.0.1",
      user_enabled: userEnabled,
      auth: authEnabled ? { username, password } : null,
      exit: nextExit.id,
      routing: mode === "rules" ? { rules, unmatched } : null,
    };

    try {
      await saveProxy.mutateAsync(nextListener, nextExit);
      onClose();
    } catch (e) {
      if (isValidationError(e)) {
        setError(validationText(e.errors));
      } else {
        setError(errorMessage(e));
      }
    }
  };

  const singleNodeLabel =
    singleNode && model ? nodeLabel(model, singleNode) : "选择出口节点";
  const groupNodeLabel =
    selectedInGroup && model ? nodeLabel(model, selectedInGroup) : "默认（第一个可用节点）";

  return (
    <>
      <Modal
        visible
        title={isEdit ? `编辑代理 · ${listener.name}` : "新增代理"}
        onCancel={saveProxy.isPending ? undefined : onClose}
        width={620}
        className="routa-fixed-modal routa-modal-h-lg"
        getPopupContainer={getWindowBodyContainer}
        footer={
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button
              className="routa-btn-neutral"
              disabled={saveProxy.isPending}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              theme="solid"
              type="primary"
              loading={saveProxy.isPending}
              onClick={() => void submit()}
            >
              {isEdit ? "保存修改" : "创建代理"}
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {error && <InlineAlert type="danger" description={error} />}

          <div style={{ display: "grid", gridTemplateColumns: "1.4fr 0.7fr 0.9fr", gap: 12 }}>
            <div>
              <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
                名称
              </Typography.Text>
              <Input
                ref={nameInputRef}
                value={name}
                onChange={(v) => {
                  setName(v);
                  if (nameErr) setNameErr("");
                }}
                placeholder="例如：日常混合"
                validateStatus={nameErr ? "error" : "default"}
              />
              {nameErr && (
                <Typography.Text type="danger" size="small">
                  {nameErr}
                </Typography.Text>
              )}
            </div>

            <div>
              <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
                端口
              </Typography.Text>
              <Input
                ref={portInputRef}
                value={port}
                onChange={(v) => {
                  setPort(v);
                  if (portErr) setPortErr("");
                }}
                placeholder="7881"
                validateStatus={portErr ? "error" : "default"}
              />
              {portErr && (
                <Typography.Text type="danger" size="small">
                  {portErr}
                </Typography.Text>
              )}
            </div>

            <div>
              <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
                协议
              </Typography.Text>
              <Select
                style={{ width: "100%" }}
                value={listenerType}
                onChange={(v) => setListenerType(v as ListenerType)}
                optionList={[
                  { value: "Mixed", label: "Mixed" },
                  { value: "Socks", label: "SOCKS5" },
                  { value: "Http", label: "HTTP" },
                ]}
              />
            </div>
          </div>

          <div>
            <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
              流量处理
            </Typography.Text>
            <RadioGroup
              type="button"
              value={mode}
              onChange={(e) => setMode(e.target.value as "rules" | "forward" | "direct")}
            >
              <Radio value="forward">统一转发</Radio>
              <Radio value="rules">规则分流</Radio>
              <Radio value="direct">直连</Radio>
            </RadioGroup>
          </div>

          {mode !== "direct" && (
            <div
              style={{
                padding: 14,
                borderRadius: 10,
                background: "#f8fafc",
                border: "1px solid #e5e8ef",
                display: "flex",
                flexDirection: "column",
                gap: 12,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <Typography.Text size="small" strong>
                  出口方式
                </Typography.Text>
                <RadioGroup
                  type="button"
                  buttonSize="small"
                  value={destKind}
                  onChange={(e) => {
                    setDestKind(e.target.value as "Node" | "Group");
                    setDestErr("");
                  }}
                >
                  <Radio value="Node">单节点</Radio>
                  <Radio value="Group">策略组</Radio>
                </RadioGroup>
              </div>

              {destKind === "Node" ? (
                <div>
                  <PickerTrigger
                    label={singleNodeLabel}
                    hasValue={Boolean(singleNode)}
                    error={Boolean(destErr)}
                    onClick={() => setPickingSingle(true)}
                  />
                  {destErr && (
                    <Typography.Text type="danger" size="small" style={{ marginTop: 4, display: "block" }}>
                      {destErr}
                    </Typography.Text>
                  )}
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "150px 1fr", gap: 10 }}>
                    <Select
                      value={strategy}
                      onChange={(v) => setStrategy(v as GroupStrategy)}
                      optionList={[
                        { value: "Select", label: "手动选择" },
                        { value: "UrlTest", label: "自动测速" },
                        { value: "Fallback", label: "故障转移" },
                        { value: "LoadBalance", label: "负载均衡" },
                      ]}
                    />
                    <MemberMultiSelect
                      model={model}
                      delays={status?.delays ?? {}}
                      value={members}
                      onChange={handleMembersChange}
                    />
                  </div>
                  {strategy === "Select" && members.length > 0 && (
                    <div>
                      <Typography.Text type="secondary" size="small" style={{ display: "block", marginBottom: 4 }}>
                        当前选用节点
                      </Typography.Text>
                      <PickerTrigger
                        label={groupNodeLabel}
                        hasValue={Boolean(selectedInGroup)}
                        onClick={() => setPickingGroupNode(true)}
                      />
                    </div>
                  )}
                  {destErr && (
                    <Typography.Text type="danger" size="small">
                      {destErr}
                    </Typography.Text>
                  )}
                </div>
              )}
            </div>
          )}

          {mode === "rules" && (
            <div
              style={{
                padding: 14,
                borderRadius: 10,
                background: "#f8fafc",
                border: "1px solid #e5e8ef",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <Typography.Text size="small" strong>
                  端口分流规则（自上而下匹配）
                </Typography.Text>
                <Button
                  size="small"
                  className="routa-btn-neutral"
                  icon={<IconPlus />}
                  onClick={() =>
                    updateRules([
                      ...rules,
                      { matcher: "DomainSuffix", value: "", action: "Direct" },
                    ])
                  }
                >
                  添加规则
                </Button>
              </div>

              {rules.map((r, i) => (
                <div
                  key={i}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "110px 1fr 88px auto",
                    gap: 6,
                    alignItems: "center",
                  }}
                >
                  <Select
                    size="small"
                    value={r.matcher}
                    onChange={(v) => {
                      const next = [...rules];
                      next[i] = { ...r, matcher: v as PortRule["matcher"] };
                      updateRules(next);
                    }}
                    optionList={[
                      { value: "DomainSuffix", label: "域名后缀" },
                      { value: "Domain", label: "精确域名" },
                      { value: "Ipv4Cidr", label: "IPv4 CIDR" },
                    ]}
                  />
                  <Input
                    size="small"
                    value={r.value}
                    placeholder="如 cn 或 192.168.0.0/16"
                    onChange={(v) => {
                      const next = [...rules];
                      next[i] = { ...r, value: v };
                      updateRules(next);
                    }}
                  />
                  <Select
                    size="small"
                    value={r.action}
                    onChange={(v) => {
                      const next = [...rules];
                      next[i] = { ...r, action: v as RuleAction };
                      updateRules(next);
                    }}
                    optionList={[
                      { value: "Proxy", label: "代理" },
                      { value: "Direct", label: "直连" },
                      { value: "Reject", label: "阻断" },
                    ]}
                  />
                  <div style={{ display: "inline-flex", gap: 2 }}>
                    <Button
                      size="small"
                      theme="borderless"
                      disabled={i === 0}
                      icon={<IconArrowUp size="extra-small" />}
                      onClick={() => moveRule(i, -1)}
                    />
                    <Button
                      size="small"
                      theme="borderless"
                      disabled={i === rules.length - 1}
                      icon={<IconArrowDown size="extra-small" />}
                      onClick={() => moveRule(i, 1)}
                    />
                    <Button
                      size="small"
                      theme="borderless"
                      className="routa-icon-danger"
                      icon={<IconDelete size="extra-small" />}
                      onClick={() => updateRules(rules.filter((_, idx) => idx !== i))}
                    />
                  </div>
                </div>
              ))}

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <Typography.Text size="small" type="secondary">
                  未匹配规则的流量
                </Typography.Text>
                <Select
                  size="small"
                  style={{ width: 110 }}
                  value={unmatched}
                  onChange={(v) => setUnmatched(v as RuleAction)}
                  optionList={[
                    { value: "Proxy", label: "走代理" },
                    { value: "Direct", label: "直连" },
                    { value: "Reject", label: "阻断" },
                  ]}
                />
              </div>

              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <Input
                  size="small"
                  value={probeInput}
                  onChange={setProbeInput}
                  placeholder="输入域名或 IPv4 测试匹配结果"
                  onEnterPress={verifyRule}
                  style={{ flex: 1 }}
                />
                <Button size="small" className="routa-btn-neutral" onClick={verifyRule}>
                  测试匹配
                </Button>
              </div>
              {probeResult && (
                <Typography.Text size="small" type="secondary">
                  {probeResult}
                </Typography.Text>
              )}
            </div>
          )}

          <div ref={advRef}>
            <Collapse
              onChange={(keys) => {
                if (Array.isArray(keys) && keys.length > 0) {
                  scrollExpandedIntoView(advRef.current);
                }
              }}
            >
              <Collapse.Panel
                itemKey="adv"
                header={
                  <span style={{ fontSize: 13 }}>
                    高级选项{" "}
                    <span style={{ color: "#8c96a6", fontWeight: 400, marginLeft: 6 }}>
                      {allowLan ? "允许局域网" : "仅本机"} · {authEnabled ? "已设认证" : "无认证"}
                    </span>
                  </span>
                }
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 4 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <Typography.Text size="small">启用此代理</Typography.Text>
                    <Switch size="small" checked={userEnabled} onChange={setUserEnabled} />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <Typography.Text size="small">允许局域网设备连接（0.0.0.0）</Typography.Text>
                    <Switch size="small" checked={allowLan} onChange={setAllowLan} />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <Typography.Text size="small">启用用户名密码认证</Typography.Text>
                    <Switch size="small" checked={authEnabled} onChange={setAuthEnabled} />
                  </div>
                  {authEnabled && (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                      <Input
                        size="small"
                        value={username}
                        onChange={setUsername}
                        placeholder="用户名"
                      />
                      <Input
                        size="small"
                        mode="password"
                        value={password}
                        onChange={setPassword}
                        placeholder="密码"
                      />
                    </div>
                  )}
                  <div>
                    <Typography.Text size="small" type="secondary" style={{ display: "block", marginBottom: 4 }}>
                      出站网卡
                    </Typography.Text>
                    <Select
                      size="small"
                      style={{ width: "100%" }}
                      value={iface ?? "__auto__"}
                      onChange={(v) => setIface(v === "__auto__" ? null : String(v))}
                      optionList={[
                        { value: "__auto__", label: "系统默认网卡" },
                        ...(status?.interfaces ?? []).map((n) => ({
                          value: n.guid,
                          label: `${n.friendly_name}${n.is_up ? "" : "（未连接）"}`,
                        })),
                      ]}
                    />
                  </div>
                </div>
              </Collapse.Panel>
            </Collapse>
          </div>
        </div>
      </Modal>

      {pickingSingle && (
        <NodePickerModal
          visible
          nested
          title="选择出口节点"
          value={singleNode}
          onCancel={() => setPickingSingle(false)}
          onPick={(node) => {
            setSingleNode(node);
            setDestErr("");
            setPickingSingle(false);
          }}
        />
      )}

      {pickingGroupNode && (
        <NodePickerModal
          visible
          nested
          title="选择当前节点"
          value={selectedInGroup}
          members={members}
          onCancel={() => setPickingGroupNode(false)}
          onPick={(node) => {
            setSelectedInGroup(node);
            setPickingGroupNode(false);
          }}
        />
      )}
    </>
  );
}

export function ListenersPage() {
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: desktop } = useDesktopState();
  const traffic = useTraffic();
  const saveListener = useSaveListener();
  const deleteListener = useDeleteListener();
  const saveExit = useSaveExit();
  const selectGroupMember = useSelectGroupMember();
  const testDelays = useTestDelays();
  const desktopMut = useDesktopMutation((fn: () => Promise<unknown>) => fn());
  const { showError } = useApplyResult();

  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Listener | null>(null);
  const [deleting, setDeleting] = useState<Listener | null>(null);
  const [pickingFor, setPickingFor] = useState<{
    listener: Listener;
    exit: Exit;
    members?: ExitMember[];
    current: NodeRef | null;
  } | null>(null);

  const listeners = useMemo(() => (model ? visibleListeners(model) : []), [model]);
  const exits = useMemo(() => (model ? visibleExits(model) : []), [model]);
  const failedIds = useMemo(
    () => new Set((status?.failed_listeners ?? []).map((f) => f.id)),
    [status],
  );
  const effectiveIds = useMemo(
    () => new Set(status?.effective_listeners ?? []),
    [status],
  );
  const coreRunning = status?.core === "Running";
  const systemListenerId =
    desktop?.connection === "System" ? desktop.system_listener_id : null;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return listeners;
    return listeners.filter((l) =>
      `${l.name} ${l.port} ${l.listener_type}`.toLowerCase().includes(q),
    );
  }, [listeners, search]);

  const handleCopyEndpoint = (l: Listener) => {
    const host = l.listen === "0.0.0.0" ? "127.0.0.1" : l.listen;
    const text = `${host}:${l.port}`;
    navigator.clipboard?.writeText(text).catch(() => {});
    Toast.success({ content: `已复制 ${text}`, duration: 1.5, showClose: false });
  };

  const handleFixPort = async (l: Listener) => {
    const nextPort = proposePort(listeners);
    try {
      await saveListener.mutateAsync({ ...l, port: nextPort });
      Toast.success({ content: `已更换为端口 :${nextPort}`, duration: 1.8, showClose: false });
    } catch (e) {
      showError(errorMessage(e));
    }
  };

  const handleSetSystemProxy = async (l: Listener, enable: boolean) => {
    try {
      if (enable) {
        await desktopMut.mutateAsync(() => desktopApi.systemListener(l.id));
      } else {
        await desktopMut.mutateAsync(() => desktopApi.connect(null));
      }
    } catch (e) {
      showError(errorMessage(e));
    }
  };

  const handlePickNode = async (node: NodeRef) => {
    if (!pickingFor) return;
    const { exit } = pickingFor;
    setPickingFor(null);
    try {
      if (typeof exit.kind === "object" && "Group" in exit.kind) {
        await selectGroupMember.mutateAsync(exit.id, node);
      } else {
        await saveExit.mutateAsync({ ...exit, kind: { Node: { node } } });
      }
      if (coreRunning) {
        testDelays.mutate([exit.name]);
      }
    } catch (e) {
      showError(errorMessage(e));
    }
  };

  return (
    <PageFrame
      title="代理"
      extra={
        <Button
          theme="solid"
          type="primary"
          icon={<IconPlus />}
          onClick={() => setEditing(newListener(listeners))}
        >
          新增代理
        </Button>
      }
      toolbar={
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Input
            prefix={<IconSearch />}
            placeholder="搜索代理名称或端口"
            value={search}
            onChange={setSearch}
            showClear
            style={{ width: 260 }}
          />
        </div>
      }
    >
      {filtered.length === 0 ? (
        <div
          style={{
            padding: "64px 0",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 10,
          }}
        >
          <Empty description={search.trim() ? "未找到匹配代理" : "暂无本地代理"} />
          {search.trim() && (
            <Button size="small" className="routa-btn-neutral" onClick={() => setSearch("")}>
              清空筛选条件
            </Button>
          )}
        </div>
      ) : (
        <div className="lr-stack">
          {filtered.map((l) => {
            const exit = exits.find((e) => e.id === l.exit);
            const isSys = systemListenerId === l.id;
            const isFailed = failedIds.has(l.id);
            const active = coreRunning && effectiveIds.has(l.id) && !isFailed;
            const rate = traffic?.per_listener_rate[l.id] ?? { up: 0, down: 0 };
            const total = traffic?.totals.per_listener[l.id] ?? { up: 0, down: 0 };

            let exitText = "未配置出口";
            let switchable = false;
            let currentRef: NodeRef | null = null;
            let groupMembers: ExitMember[] | undefined;
            let proxyKey: string | null = null;

            if (model && exit) {
              if (exit.kind === "Direct") {
                exitText = "直连";
              } else if ("Node" in exit.kind) {
                currentRef = exit.kind.Node.node;
                exitText = nodeLabel(model, currentRef);
                proxyKey = proxyNameOf(model, currentRef);
                switchable = true;
              } else {
                const g = exit.kind.Group;
                groupMembers = g.members;
                if (g.strategy === "Select") {
                  currentRef = g.selected;
                  exitText = currentRef ? nodeLabel(model, currentRef) : "未选择节点";
                  proxyKey = currentRef ? proxyNameOf(model, currentRef) : exit.name;
                  switchable = true;
                } else {
                  exitText = `${STRATEGY_LABEL[g.strategy]}（${g.members.length} 项）`;
                  proxyKey = exit.name;
                }
              }
            }

            const delay = proxyKey ? status?.delays[proxyKey] : undefined;
            const pending = testDelays.waiting(proxyKey, delay);
            const delayToneKey =
              !coreRunning || !delay || delay.stale ? "muted" : delayTone(delay.ms);
            const delayColor =
              delayToneKey === "green"
                ? "#0F7B0F"
                : delayToneKey === "amber"
                  ? "#B45309"
                  : delayToneKey === "red"
                    ? "#C42B1C"
                    : "#647082";

            const canSetSys =
              coreRunning && l.user_enabled && l.listener_type === "Mixed" && !l.auth && !isFailed;

            return (
              <div
                key={l.id}
                className={`lr-pipe-card ${isSys ? "is-sys" : ""} ${!l.user_enabled ? "is-off" : ""}`}
              >
                <div className="lr-pipe-head">
                  <div className="lr-pipe-id">
                    <span
                      className="lr-status-dot"
                      style={{
                        background: isFailed ? "#C42B1C" : active ? "#0F7B0F" : "#CBD5E1",
                      }}
                    />
                    <span className="lr-name">{l.name}</span>
                    {isSys && (
                      <span className="lr-sys-badge">
                        <IconGlobe size="extra-small" />
                        <span>系统代理</span>
                      </span>
                    )}
                    {l.routing && <span className="lr-soft-tag">规则分流</span>}
                    {!l.user_enabled && <span className="lr-soft-tag">已停用</span>}
                    <Tooltip content="点击复制代理地址">
                      <button
                        type="button"
                        className="lr-endpoint-chip tabular-nums"
                        onClick={() => handleCopyEndpoint(l)}
                      >
                        <span>:{l.port}</span>
                        <span className="lr-endpoint-proto">{TYPE_LABEL[l.listener_type]}</span>
                        <IconCopy size="extra-small" className="lr-endpoint-copy" />
                      </button>
                    </Tooltip>
                    {isFailed && (
                      <Button
                        size="small"
                        type="danger"
                        theme="light"
                        onClick={() => void handleFixPort(l)}
                      >
                        端口冲突 · 自动换端口
                      </Button>
                    )}
                  </div>

                  <div className="lr-head-controls">
                    <Switch
                      size="small"
                      aria-label={`启用 ${l.name}`}
                      checked={l.user_enabled}
                      onChange={(checked) => saveListener.mutate({ ...l, user_enabled: checked })}
                    />
                    <Dropdown
                      trigger="click"
                      clickToHide
                      position="bottomRight"
                      render={
                        <Dropdown.Menu>
                          {isSys ? (
                            <Dropdown.Item onClick={() => void handleSetSystemProxy(l, false)}>
                              取消系统代理
                            </Dropdown.Item>
                          ) : (
                            <Dropdown.Item
                              disabled={!canSetSys}
                              onClick={() => void handleSetSystemProxy(l, true)}
                            >
                              设为系统代理
                            </Dropdown.Item>
                          )}
                          <Dropdown.Item onClick={() => setEditing(l)}>编辑代理</Dropdown.Item>
                          <Dropdown.Divider />
                          <Dropdown.Item type="danger" onClick={() => setDeleting(l)}>
                            删除代理
                          </Dropdown.Item>
                        </Dropdown.Menu>
                      }
                    >
                      <button
                        type="button"
                        className="lr-more-btn"
                        aria-label={`${l.name}更多操作`}
                      >
                        <IconMore size="small" />
                      </button>
                    </Dropdown>
                  </div>
                </div>

                <div className="lr-pipe-body">
                  <div className="lr-pipe-exit">
                    <div className={`lr-exit-pill ${!l.user_enabled ? "dim" : ""}`}>
                      {switchable && exit ? (
                        <button
                          type="button"
                          className="lr-exit-main"
                          onClick={() =>
                            setPickingFor({
                              listener: l,
                              exit,
                              members: groupMembers,
                              current: currentRef,
                            })
                          }
                        >
                          <span className="lr-exit-name" title={exitText}>
                            {exitText}
                          </span>
                          <IconChevronDown size="extra-small" className="lr-chev" />
                        </button>
                      ) : (
                        <span className="lr-exit-static">
                          <span className="lr-exit-name" title={exitText}>
                            {exitText}
                          </span>
                        </span>
                      )}

                      {proxyKey && (
                        <button
                          type="button"
                          className="lr-delay-btn tabular-nums"
                          style={{ color: delayColor }}
                          disabled={!coreRunning || pending}
                          onClick={() => testDelays.mutate([proxyKey!])}
                        >
                          {pending
                            ? "测速中"
                            : !coreRunning
                              ? "—"
                              : delay
                                ? delayText(delay)
                                : "测速"}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="lr-telemetry tabular-nums">
                    <span className="lr-rate-item">
                      <span className="lr-arrow-down">↓</span>
                      <span>{active ? formatRate(rate.down) : "—"}</span>
                    </span>
                    <span className="lr-rate-item">
                      <span className="lr-arrow-up">↑</span>
                      <span>{active ? formatRate(rate.up) : "—"}</span>
                    </span>
                    <span className="lr-sep" />
                    <span className="lr-total-item">
                      累计 {formatBytes(total.up + total.down)}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && <ListenerFormModal listener={editing} onClose={() => setEditing(null)} />}

      {pickingFor && (
        <NodePickerModal
          visible
          title={`切换节点 · ${pickingFor.listener.name}`}
          value={pickingFor.current}
          currentValue={pickingFor.current}
          members={pickingFor.members}
          hintText="单击卡片立即切换并生效"
          onCancel={() => setPickingFor(null)}
          onPick={(node) => void handlePickNode(node)}
        />
      )}

      <ConfirmDeleteModal
        visible={deleting !== null}
        title="删除代理"
        text={`确定要删除代理「${deleting?.name ?? ""}」（:${deleting?.port ?? ""}）吗？`}
        warningNote={
          deleting && systemListenerId === deleting.id
            ? "该代理当前正在作为系统代理使用，删除后系统代理将关闭。"
            : undefined
        }
        loading={deleteListener.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          await deleteListener.mutateAsync(deleting.id);
          setDeleting(null);
        }}
      />
    </PageFrame>
  );
}
