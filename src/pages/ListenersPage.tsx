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
  DelayResult,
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
import { proposePort, TYPE_LABEL } from "../lib/overviewModel";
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
  const verifyCollapseRef = useRef<HTMLDivElement>(null);
  const advCollapseRef = useRef<HTMLDivElement>(null);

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
      nameInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      nameInputRef.current?.focus();
      return;
    }
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      setPortErr("端口需在 1–65535 之间");
      portInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      portInputRef.current?.focus();
      return;
    }
    if (listeners.some((x) => x.id !== listener.id && x.port === p)) {
      setPortErr(`端口 ${p} 已被其他代理占用`);
      portInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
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
      Toast.success({
        content: isEdit ? `已更新代理「${nextListener.name}」` : `已新增代理「${nextListener.name}」`,
        duration: 1.6,
        showClose: false,
      });
      onClose();
    } catch (e) {
      if (isValidationError(e)) {
        setError(validationText(e.errors));
      } else {
        setError(errorMessage(e));
      }
    }
  };

  const expandedGroupMembers = useMemo(
    () => (model ? expandMembers(model, members) : []),
    [model, members],
  );
  const singleNodeLabel = singleNode && model ? nodeLabel(model, singleNode) : "选择节点";
  const groupNodeLabel = selectedInGroup && model ? nodeLabel(model, selectedInGroup) : "选择节点";
  const advSummary = `${allowLan ? "0.0.0.0 局域网" : "仅本机"} · ${authEnabled ? "账号认证" : "无认证"}`;

  return (
    <>
      <Modal
        visible
        title={isEdit ? "编辑代理" : "新增代理"}
        onCancel={saveProxy.isPending ? undefined : onClose}
        width={580}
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
              保存
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {error && <InlineAlert type="danger" description={error} />}

          <div>
            <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
              名称
            </Typography.Text>
            <Input
              ref={nameInputRef}
              placeholder="例如：日常混合"
              value={name}
              validateStatus={nameErr ? "error" : "default"}
              onChange={(v) => {
                setName(v);
                if (nameErr) setNameErr("");
              }}
            />
            {nameErr && (
              <Typography.Text type="danger" size="small" style={{ display: "block", marginTop: 4 }}>
                {nameErr}
              </Typography.Text>
            )}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div>
              <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                端口
              </Typography.Text>
              <Input
                ref={portInputRef}
                type="number"
                value={port}
                validateStatus={portErr ? "error" : "default"}
                onChange={(v) => {
                  setPort(v);
                  if (portErr) setPortErr("");
                }}
              />
              {portErr && (
                <Typography.Text type="danger" size="small" style={{ display: "block", marginTop: 4 }}>
                  {portErr}
                </Typography.Text>
              )}
            </div>
            <div>
              <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                协议
              </Typography.Text>
              <Select
                style={{ width: "100%" }}
                value={listenerType}
                onChange={(v) => setListenerType(v as ListenerType)}
                optionList={[
                  { value: "Mixed", label: "Mixed（HTTP + SOCKS5）" },
                  { value: "Http", label: "HTTP" },
                  { value: "Socks", label: "SOCKS5" },
                ]}
              />
            </div>
          </div>

          <div>
            <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
              流量处理
            </Typography.Text>
            <RadioGroup
              type="button"
              value={mode}
              onChange={(e) => setMode(e.target.value as "rules" | "forward" | "direct")}
            >
              <Radio value="rules">规则分流</Radio>
              <Radio value="forward">统一转发</Radio>
              <Radio value="direct">直连</Radio>
            </RadioGroup>
          </div>

          {mode !== "direct" && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 12,
                padding: 12,
                borderRadius: 8,
                background: "#f8fafc",
                border: "1px solid #e5e8ef",
              }}
            >
              <div>
                <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                  去向类型
                </Typography.Text>
                <Select
                  style={{ width: "100%" }}
                  value={destKind}
                  onChange={(v) => {
                    setDestKind(v as "Node" | "Group");
                    setDestErr("");
                  }}
                  optionList={[
                    { value: "Node", label: "单个节点" },
                    { value: "Group", label: "策略组" },
                  ]}
                />
              </div>

              {destKind === "Node" ? (
                <div>
                  <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                    目标节点
                  </Typography.Text>
                  <PickerTrigger
                    label={singleNodeLabel}
                    hasValue={Boolean(singleNode)}
                    error={Boolean(destErr)}
                    onClick={() => setPickingSingle(true)}
                  />
                  {destErr && (
                    <Typography.Text type="danger" size="small" style={{ display: "block", marginTop: 4 }}>
                      {destErr}
                    </Typography.Text>
                  )}
                </div>
              ) : (
                <>
                  <div>
                    <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                      策略
                    </Typography.Text>
                    <Select
                      style={{ width: "100%" }}
                      value={strategy}
                      onChange={(v) => setStrategy(v as GroupStrategy)}
                      optionList={[
                        { value: "UrlTest", label: "自动测速" },
                        { value: "Fallback", label: "故障转移" },
                        { value: "LoadBalance", label: "负载均衡" },
                        { value: "Select", label: "手动选择" },
                      ]}
                    />
                  </div>
                  <div>
                    <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                      策略成员
                    </Typography.Text>
                    <MemberMultiSelect
                      model={model}
                      delays={status?.delays ?? {}}
                      value={members}
                      onChange={handleMembersChange}
                    />
                    {destErr && (
                      <Typography.Text type="danger" size="small" style={{ display: "block", marginTop: 4 }}>
                        {destErr}
                      </Typography.Text>
                    )}
                  </div>
                  {strategy === "Select" && (
                    <div>
                      <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                        当前选中节点
                      </Typography.Text>
                      <PickerTrigger
                        label={groupNodeLabel}
                        hasValue={Boolean(selectedInGroup)}
                        onClick={() => setPickingGroupNode(true)}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {mode === "rules" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <Typography.Text strong size="small">
                  按顺序匹配规则
                </Typography.Text>
                <Button
                  size="small"
                  className="routa-btn-neutral"
                  icon={<IconPlus />}
                  onClick={() =>
                    updateRules([
                      ...rules,
                      { matcher: "DomainSuffix", value: "", action: "Proxy" },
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
                    gridTemplateColumns: "116px minmax(0, 1fr) 86px 26px 26px 28px",
                    gap: 6,
                    alignItems: "center",
                  }}
                >
                  <Select
                    value={r.matcher}
                    onChange={(v) =>
                      updateRules(
                        rules.map((x, j) =>
                          j === i ? { ...x, matcher: v as PortRule["matcher"] } : x,
                        ),
                      )
                    }
                    optionList={[
                      { value: "Domain", label: "完整域名" },
                      { value: "DomainSuffix", label: "域名后缀" },
                      { value: "Ipv4Cidr", label: "IPv4 CIDR" },
                    ]}
                  />
                  <Input
                    placeholder="example.com 或 192.168.0.0/16"
                    value={r.value}
                    onChange={(v) =>
                      updateRules(rules.map((x, j) => (j === i ? { ...x, value: v.trim() } : x)))
                    }
                  />
                  <Select
                    value={r.action}
                    onChange={(v) =>
                      updateRules(
                        rules.map((x, j) => (j === i ? { ...x, action: v as RuleAction } : x)),
                      )
                    }
                    optionList={[
                      { value: "Proxy", label: "代理" },
                      { value: "Direct", label: "直连" },
                      { value: "Reject", label: "阻断" },
                    ]}
                  />
                  <Button
                    size="small"
                    theme="borderless"
                    type="tertiary"
                    aria-label="上移规则"
                    disabled={i === 0}
                    icon={<IconArrowUp size="small" />}
                    onClick={() => moveRule(i, -1)}
                  />
                  <Button
                    size="small"
                    theme="borderless"
                    type="tertiary"
                    aria-label="下移规则"
                    disabled={i === rules.length - 1}
                    icon={<IconArrowDown size="small" />}
                    onClick={() => moveRule(i, 1)}
                  />
                  <Button
                    size="small"
                    theme="borderless"
                    type="tertiary"
                    className="routa-icon-danger"
                    aria-label="移除规则"
                    icon={<IconDelete size="small" />}
                    onClick={() => updateRules(rules.filter((_, j) => j !== i))}
                  />
                </div>
              ))}

              <div>
                <Typography.Text type="secondary" size="small" style={{ display: "block", marginBottom: 4 }}>
                  未匹配去向
                </Typography.Text>
                <Select
                  style={{ width: 160 }}
                  value={unmatched}
                  onChange={(v) => {
                    setUnmatched(v as RuleAction);
                    setProbeResult("");
                  }}
                  optionList={[
                    { value: "Proxy", label: "代理" },
                    { value: "Direct", label: "直连" },
                    { value: "Reject", label: "阻断" },
                  ]}
                />
              </div>

              <div ref={verifyCollapseRef}>
                <Collapse
                  onChange={(keys) => {
                    if (Array.isArray(keys) ? keys.length > 0 : Boolean(keys)) {
                      scrollExpandedIntoView(verifyCollapseRef.current);
                    }
                  }}
                >
                  <Collapse.Panel header="验证规则" itemKey="verify">
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <Input
                        placeholder="输入域名或 IPv4 地址后回车，例如 api.openai.com"
                        value={probeInput}
                        onChange={setProbeInput}
                        onEnterPress={verifyRule}
                        style={{ flex: 1 }}
                      />
                      <Button className="routa-btn-neutral" onClick={verifyRule}>
                        验证
                      </Button>
                    </div>
                    {probeResult && (
                      <Typography.Text strong style={{ display: "block", marginTop: 8, color: "#0071E6" }}>
                        {probeResult}
                      </Typography.Text>
                    )}
                  </Collapse.Panel>
                </Collapse>
              </div>
            </div>
          )}

          <div ref={advCollapseRef}>
            <Collapse
              onChange={(keys) => {
                if (Array.isArray(keys) ? keys.length > 0 : Boolean(keys)) {
                  scrollExpandedIntoView(advCollapseRef.current);
                }
              }}
            >
              <Collapse.Panel
                header={
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      width: "100%",
                      paddingRight: 8,
                    }}
                  >
                    <span>高级选项</span>
                    <span style={{ fontSize: 12, fontWeight: 400, color: "#647082" }}>
                      {advSummary}
                    </span>
                  </div>
                }
                itemKey="advanced"
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>启用代理</span>
                    <Switch checked={userEnabled} onChange={setUserEnabled} />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>允许局域网设备连接（0.0.0.0）</span>
                    <Switch checked={allowLan} onChange={setAllowLan} />
                  </div>
                  <div>
                    <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
                      出站网卡
                    </Typography.Text>
                    <Select
                      style={{ width: "100%" }}
                      value={iface ?? ""}
                      onChange={(v) => setIface(v ? String(v) : null)}
                      optionList={[
                        { value: "", label: "系统默认网卡" },
                        ...(status?.interfaces ?? []).map((n) => ({
                          value: n.guid,
                          label: `${n.friendly_name}${n.is_up ? "" : "（未连接）"}`,
                        })),
                      ]}
                    />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>启用账号密码认证</span>
                    <Switch checked={authEnabled} onChange={setAuthEnabled} />
                  </div>
                  {authEnabled && (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                      <Input placeholder="用户名" value={username} onChange={setUsername} />
                      <Input
                        placeholder="密码"
                        mode="password"
                        value={password}
                        onChange={setPassword}
                      />
                    </div>
                  )}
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
          title="选择目标节点"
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
          title="选择策略组默认节点"
          value={selectedInGroup}
          members={expandedGroupMembers.length ? members : undefined}
          onCancel={() => setPickingGroupNode(false)}
          onPick={(node) => {
            setSelectedInGroup(node);
            if (!members.some((m) => memberKey(m) === nodeKey(node))) {
              setMembers([...members, node]);
            }
            setPickingGroupNode(false);
          }}
        />
      )}
    </>
  );
}

interface ListenerVM {
  listener: Listener;
  target: Exit | undefined;
  protoLabel: string;
  endpoint: string;
  strategy: string;
  switchable: boolean;
  nodeName: string;
  nodeValid: boolean;
  sourceName: string;
  customIfaceName: string | null;
  isActive: boolean;
  isPortFailed: boolean;
  isSystemActive: boolean;
  canBeSystem: boolean;
  proxyKey: string | null;
  delay?: DelayResult;
  delayPending: boolean;
  upRate: number;
  downRate: number;
  totalBytes: number;
}

function EndpointChip({ endpoint, protoLabel }: { endpoint: string; protoLabel: string }) {
  return (
    <Tooltip content="点击复制本地监听地址">
      <button
        type="button"
        className="lr-endpoint-chip tabular-nums"
        onClick={(e) => {
          e.stopPropagation();
          navigator.clipboard?.writeText(endpoint).catch(() => {});
          Toast.success({ content: `已复制地址 ${endpoint}`, duration: 1.5, showClose: false });
        }}
      >
        <span>{endpoint}</span>
        <span className="lr-endpoint-proto">{protoLabel}</span>
        <IconCopy size="extra-small" className="lr-endpoint-copy" />
      </button>
    </Tooltip>
  );
}

function DelayInline({
  vm,
  coreRunning,
  onTest,
}: {
  vm: ListenerVM;
  coreRunning: boolean;
  onTest: () => void;
}) {
  const canClick = Boolean(
    vm.proxyKey && vm.listener.user_enabled && coreRunning && !vm.delayPending,
  );
  const text = vm.delayPending
    ? "测速中"
    : !vm.listener.user_enabled
      ? "—"
      : !coreRunning
        ? "未运行"
        : vm.delay?.stale
          ? "待重测"
          : vm.delay
            ? delayText(vm.delay)
            : "测速";
  const tone =
    vm.delayPending || !vm.listener.user_enabled || !coreRunning || !vm.delay || vm.delay.stale
      ? "muted"
      : delayTone(vm.delay.ms);
  const color =
    tone === "green"
      ? "#0F8A43"
      : tone === "amber"
        ? "#B45309"
        : tone === "red"
          ? "#C42B1C"
          : "#5B677A";

  return (
    <button
      type="button"
      className="lr-delay-btn tabular-nums"
      disabled={!canClick}
      aria-label={
        canClick
          ? `重新测量 ${vm.listener.name} 延迟，当前 ${text}`
          : `${vm.listener.name} 延迟 ${text}`
      }
      style={{ color }}
      onClick={(e) => {
        e.stopPropagation();
        if (canClick) onTest();
      }}
    >
      {text}
    </button>
  );
}

function ExitPill({
  vm,
  coreRunning,
  onPick,
  onTest,
}: {
  vm: ListenerVM;
  coreRunning: boolean;
  onPick: () => void;
  onTest: () => void;
}) {
  const dim = !vm.listener.user_enabled;
  return (
    <div className={`lr-exit-pill ${dim ? "dim" : ""} ${!vm.nodeValid ? "err" : ""}`}>
      {vm.target && vm.switchable ? (
        <button type="button" className="lr-exit-main" onClick={onPick}>
          <span className="lr-exit-name" title={vm.nodeName}>
            {vm.nodeName}
          </span>
          <IconChevronDown size="small" className="lr-chev" />
        </button>
      ) : (
        <span className="lr-exit-static">
          <span className="lr-exit-name" title={vm.nodeName}>
            {vm.nodeName}
          </span>
        </span>
      )}
      {vm.proxyKey && vm.listener.user_enabled && (
        <DelayInline vm={vm} coreRunning={coreRunning} onTest={onTest} />
      )}
    </div>
  );
}

function ListenerActionsMenu({
  vm,
  coreRunning,
  onToggleSystem,
  onEdit,
  onDelete,
}: {
  vm: ListenerVM;
  coreRunning: boolean;
  onToggleSystem: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const sysDisabled =
    !vm.listener.user_enabled ||
    !vm.target ||
    !coreRunning ||
    Boolean(vm.listener.auth) ||
    vm.isPortFailed;
  return (
    <Dropdown
      trigger="click"
      clickToHide
      position="bottomRight"
      render={
        <Dropdown.Menu>
          {vm.canBeSystem && (
            <Dropdown.Item disabled={sysDisabled && !vm.isSystemActive} onClick={onToggleSystem}>
              {vm.isSystemActive ? "取消系统代理" : "设为系统代理"}
            </Dropdown.Item>
          )}
          <Dropdown.Item onClick={onEdit}>编辑代理</Dropdown.Item>
          <Dropdown.Divider />
          <Dropdown.Item type="danger" onClick={onDelete}>
            删除代理
          </Dropdown.Item>
        </Dropdown.Menu>
      }
    >
      <button
        type="button"
        className="lr-more-btn"
        aria-label={`${vm.listener.name} 更多操作`}
        onClick={(e) => e.stopPropagation()}
      >
        <IconMore size="small" />
      </button>
    </Dropdown>
  );
}

export function ListenersPage() {
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: desktop } = useDesktopState();
  const traffic = useTraffic();
  const saveListener = useSaveListener();
  const deleteListener = useDeleteListener({ errorFeedback: "local" });
  const saveExit = useSaveExit();
  const selectGroupMember = useSelectGroupMember();
  const testDelays = useTestDelays();
  const desktopMut = useDesktopMutation((fn: () => Promise<unknown>) => fn());
  const { showError } = useApplyResult();

  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Listener | null>(null);
  const [deleting, setDeleting] = useState<Listener | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [choosingExit, setChoosingExit] = useState<{ listener: Listener; exit: Exit } | null>(null);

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

  const allItems = useMemo<ListenerVM[]>(() => {
    return listeners.map((listener) => {
      const target = exits.find((e) => e.id === listener.exit);
      const kind = target?.kind;
      const group = kind && typeof kind === "object" && "Group" in kind ? kind.Group : null;
      const manualGroup = group?.strategy === "Select";
      const fixedNode = kind && typeof kind === "object" && "Node" in kind ? kind.Node.node : null;
      const switchable = manualGroup || Boolean(fixedNode);

      const strategy = group
        ? STRATEGY_LABEL[group.strategy]
        : kind === "Direct"
          ? "直连"
          : kind
            ? "固定节点"
            : "未设置";

      const selected = (manualGroup ? group?.selected : null) ?? fixedNode;
      const nodeValid = !model || !selected || expandMembers(model, [selected]).length > 0;
      const nodeName =
        selected && model
          ? nodeLabel(model, selected)
          : group
            ? manualGroup
              ? "尚未选择"
              : "由内核自动选择"
            : strategy;

      const sourceName =
        selected && model
          ? "subscription_id" in selected
            ? (model.subscriptions.find((s) => s.id === selected.subscription_id)?.name ?? "")
            : "手动节点"
          : "";
      const customIfaceName = target?.interface
        ? ((status?.interfaces ?? []).find((i) => i.guid === target.interface)?.friendly_name ??
          "网卡不可用")
        : null;

      const isPortFailed = failedIds.has(listener.id);
      const isActive = coreRunning && effectiveIds.has(listener.id) && !isPortFailed;
      const isSystemActive = systemListenerId === listener.id;
      const rate = traffic?.per_listener_rate[listener.id] ?? { up: 0, down: 0 };
      const bytes = traffic?.totals.per_listener[listener.id] ?? { up: 0, down: 0 };

      const proxyKey =
        model && selected
          ? proxyNameOf(model, selected)
          : target && target.kind !== "Direct"
            ? target.name
            : null;
      const delay =
        (proxyKey ? status?.delays[proxyKey] : undefined) ??
        (target ? status?.delays[target.name] : undefined);
      const delayPending = testDelays.waiting(proxyKey ?? target?.name, delay);

      return {
        listener,
        target,
        protoLabel: TYPE_LABEL[listener.listener_type],
        endpoint: `${listener.listen}:${listener.port}`,
        strategy,
        switchable,
        nodeName,
        nodeValid,
        sourceName,
        customIfaceName,
        isActive,
        isPortFailed,
        isSystemActive,
        canBeSystem: listener.listener_type === "Mixed",
        proxyKey,
        delay,
        delayPending,
        upRate: rate.up,
        downRate: rate.down,
        totalBytes: bytes.up + bytes.down,
      };
    });
  }, [
    listeners,
    exits,
    model,
    status,
    failedIds,
    effectiveIds,
    coreRunning,
    systemListenerId,
    traffic,
    testDelays,
  ]);

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter((vm) =>
      `${vm.listener.name} ${vm.listener.port} ${vm.endpoint} ${vm.protoLabel}`
        .toLowerCase()
        .includes(q),
    );
  }, [allItems, search]);

  const runningCount = allItems.filter((x) => x.isActive).length;
  const sysItem = allItems.find((x) => x.isSystemActive);
  const subtitle = sysItem
    ? `${runningCount} / ${listeners.length} 运行中 · 系统代理：${sysItem.listener.name}`
    : `${runningCount} / ${listeners.length} 运行中`;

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
        Toast.success({ content: `已将「${l.name}」设为系统代理`, duration: 1.6, showClose: false });
      } else {
        await desktopMut.mutateAsync(() => desktopApi.connect(null));
        Toast.info({ content: "已关闭系统代理", duration: 1.6, showClose: false });
      }
    } catch (e) {
      showError(errorMessage(e));
    }
  };

  const handlePickNode = async (node: NodeRef) => {
    if (!choosingExit) return;
    const { exit } = choosingExit;
    setChoosingExit(null);
    try {
      if (typeof exit.kind === "object" && "Group" in exit.kind) {
        await selectGroupMember.mutateAsync(exit.id, node);
      } else {
        await saveExit.mutateAsync({ ...exit, kind: { Node: { node } } });
      }
      if (model) {
        Toast.success({
          content: `已切换节点为「${nodeLabel(model, node)}」`,
          duration: 1.6,
          showClose: false,
        });
      }
      if (coreRunning) {
        const nextKey = (model ? proxyNameOf(model, node) : null) ?? exit.name;
        testDelays.mutate([nextKey]);
      }
    } catch (e) {
      showError(errorMessage(e));
    }
  };

  return (
    <PageFrame
      title="代理"
      subtitle={subtitle}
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
        <Input
          prefix={<IconSearch />}
          placeholder="搜索代理名称或端口"
          value={search}
          onChange={setSearch}
          showClear
          style={{ maxWidth: 320 }}
        />
      }
    >
      {items.length === 0 ? (
        <div
          style={{
            height: "100%",
            minHeight: 280,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
          }}
        >
          <Empty description={search.trim() ? "未找到匹配代理" : "暂无代理，点击右上角新增"} />
          {search.trim() && (
            <Button size="small" className="routa-btn-neutral" onClick={() => setSearch("")}>
              清空筛选条件
            </Button>
          )}
        </div>
      ) : (
        <div className="lr-stack">
          {items.map((vm) => {
            const { listener } = vm;
            const enabled = listener.user_enabled;
            const dotColor = !enabled
              ? "#94A3B8"
              : vm.isPortFailed
                ? "#C42B1C"
                : vm.isActive
                  ? "#12A150"
                  : "#D97706";
            const extras = [vm.strategy, vm.sourceName, vm.customIfaceName].filter(Boolean);

            return (
              <div
                key={listener.id}
                className={`lr-pipe-card ${vm.isSystemActive ? "is-sys" : ""} ${!enabled ? "is-off" : ""}`}
              >
                <div className="lr-pipe-head">
                  <div className="lr-pipe-id">
                    <span className="lr-status-dot" style={{ background: dotColor }} />
                    <span className="lr-name">{listener.name}</span>
                    {vm.isSystemActive && (
                      <span className="lr-sys-badge">
                        <IconGlobe size="extra-small" />
                        <span>系统代理</span>
                      </span>
                    )}
                    {listener.routing && <span className="lr-soft-tag">规则分流</span>}
                    <EndpointChip endpoint={vm.endpoint} protoLabel={vm.protoLabel} />
                    {vm.isPortFailed && (
                      <Button
                        size="small"
                        type="danger"
                        theme="light"
                        onClick={() => void handleFixPort(listener)}
                      >
                        端口冲突 · 自动换端口
                      </Button>
                    )}
                  </div>

                  <div className="lr-head-controls">
                    {!enabled && <span className="lr-off-hint">已停用</span>}
                    <ListenerActionsMenu
                      vm={vm}
                      coreRunning={coreRunning}
                      onToggleSystem={() =>
                        void handleSetSystemProxy(listener, !vm.isSystemActive)
                      }
                      onEdit={() => setEditing(listener)}
                      onDelete={() => {
                        setDeleteError(null);
                        setDeleting(listener);
                      }}
                    />
                    <Switch
                      size="small"
                      aria-label={`启用 ${listener.name}`}
                      checked={enabled}
                      onChange={(checked) =>
                        saveListener.mutate({ ...listener, user_enabled: checked })
                      }
                    />
                  </div>
                </div>

                {enabled && (
                  <div className="lr-pipe-body">
                    <div className="lr-pipe-exit">
                      <ExitPill
                        vm={vm}
                        coreRunning={coreRunning}
                        onPick={() =>
                          vm.target && setChoosingExit({ listener, exit: vm.target })
                        }
                        onTest={() => vm.proxyKey && testDelays.mutate([vm.proxyKey])}
                      />
                      {extras.length > 0 && (
                        <span className="lr-meta-sub">{extras.join(" · ")}</span>
                      )}
                    </div>

                    <div className="lr-telemetry tabular-nums">
                      <span className="lr-rate-item" title="上传速率">
                        <IconArrowUp size="extra-small" className="lr-arrow-up" />
                        {vm.isActive ? formatRate(vm.upRate) : "—"}
                      </span>
                      <span className="lr-rate-item" title="下载速率">
                        <IconArrowDown size="extra-small" className="lr-arrow-down" />
                        {vm.isActive ? formatRate(vm.downRate) : "—"}
                      </span>
                      <span className="lr-sep" />
                      <span className="lr-total-item" title="累计流量">
                        {formatBytes(vm.totalBytes)}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {editing && <ListenerFormModal listener={editing} onClose={() => setEditing(null)} />}

      {choosingExit &&
        (() => {
          const k = choosingExit.exit.kind;
          const isGroup = typeof k === "object" && "Group" in k;
          const current = isGroup
            ? k.Group.selected
            : typeof k === "object" && "Node" in k
              ? k.Node.node
              : null;
          const members: ExitMember[] | undefined = isGroup ? k.Group.members : undefined;
          return (
            <NodePickerModal
              visible
              title={`切换节点 · ${choosingExit.listener.name}`}
              value={current}
              currentValue={current}
              members={members}
              hintText="单击卡片立即切换"
              onCancel={() => setChoosingExit(null)}
              onPick={(node) => void handlePickNode(node)}
            />
          );
        })()}

      <ConfirmDeleteModal
        visible={deleting !== null}
        title="删除代理"
        text={`确定删除代理「${deleting?.name ?? ""}」吗？引用它的订阅备用连接将取消；进程分流引用需先解除。`}
        warningNote={
          deleting && systemListenerId === deleting.id
            ? "该代理当前正在作为系统代理使用，删除后系统代理将关闭。"
            : undefined
        }
        errorText={deleteError}
        loading={deleteListener.isPending}
        onCancel={() => {
          setDeleting(null);
          setDeleteError(null);
        }}
        onConfirm={async () => {
          if (!deleting) return;
          setDeleteError(null);
          try {
            const removedName = deleting.name;
            await deleteListener.mutateAsync(deleting.id);
            setDeleting(null);
            Toast.success({
              content: `已删除代理「${removedName}」`,
              duration: 1.6,
              showClose: false,
            });
          } catch (e) {
            setDeleteError(isValidationError(e) ? validationText(e.errors) : errorMessage(e));
          }
        }}
      />
    </PageFrame>
  );
}
