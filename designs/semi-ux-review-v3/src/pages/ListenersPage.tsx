import { useEffect, useMemo, useRef, useState } from 'react';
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
} from '@douyinfe/semi-ui';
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
} from '@douyinfe/semi-icons';
import { useRouta, useTelemetry } from '../store/RoutaStore';
import type {
  DelayResult,
  Exit,
  ExitKind,
  ExitMember,
  GroupStrategy,
  Listener,
  ListenerType,
  NodeRef,
  PortRule,
  RuleAction,
} from '../types/routa';
import { delayText, delayTone, formatBytes, formatRate } from '../lib/format';
import { expandMembers, isNodeValid, memberKey, nodeKey, nodeLabel } from '../lib/refs';
import { ConfirmDeleteModal } from '../components/ConfirmModal';
import { DiffBadge, useDiffAnnotations } from '../components/DiffAnnotations';
import { NodePickerModal } from '../components/NodePickerModal';
import { getWindowBodyContainer, InlineAlert, PageFrame, PickerTrigger, scrollExpandedIntoView } from '../components/Primitives';

const STRATEGY_LABEL = {
  UrlTest: '自动测速',
  Fallback: '故障转移',
  LoadBalance: '负载均衡',
  Select: '手动选择',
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
    name: '',
    listener_type: 'Mixed',
    listen: '127.0.0.1',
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
  value,
  onChange,
}: {
  value: ExitMember[];
  onChange: (members: ExitMember[]) => void;
}) {
  const { subscriptions, manualNodes, nodeGroups, delays } = useRouta();

  const optionGroups = useMemo(() => {
    return [
      {
        label: '订阅整组',
        children: subscriptions.map((s) => ({
          key: `gs:${s.id}`,
          member: { group: { Subscription: s.id } } as ExitMember,
          label: `${s.name}（整组 · ${s.nodes.length}）`,
        })),
      },
      {
        label: '自建分组',
        children: nodeGroups.map((g) => ({
          key: `gc:${g.id}`,
          member: { group: { Custom: g.id } } as ExitMember,
          label: `${g.name}（整组 · ${expandMembers(subscriptions, manualNodes, nodeGroups, [{ group: { Custom: g.id } }]).length}）`,
        })),
      },
      ...subscriptions.map((s) => ({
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
        label: '手动节点',
        children: manualNodes.map((n) => ({
          key: `m:${n.id}`,
          member: { manual_id: n.id } as ExitMember,
          label: n.name,
        })),
      },
    ];
  }, [subscriptions, manualNodes, nodeGroups, delays]);

  const flat = useMemo(() => optionGroups.flatMap((g) => g.children), [optionGroups]);
  const selectedKeys = value.map(memberKey);

  return (
    <Select
      multiple
      filter
      placeholder="选择节点或整组作为策略成员"
      style={{ width: '100%' }}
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
  const { exits, listeners, subscriptions, manualNodes, nodeGroups, interfaces, saveProxy } = useRouta();
  const isEdit = listeners.some((x) => x.id === listener.id);
  const existingExit = exits.find((e) => e.id === listener.exit) ?? {
    id: `proxy-${listener.id}`,
    name: `代理-${listener.id}`,
    interface: null,
    kind: initialNode ? ({ Node: { node: initialNode } } as ExitKind) : ('Direct' as ExitKind),
  };

  const [name, setName] = useState(listener.name);
  const [port, setPort] = useState(String(listener.port));
  const [listenerType, setListenerType] = useState<ListenerType>(listener.listener_type);
  const [userEnabled, setUserEnabled] = useState(listener.user_enabled);
  const [allowLan, setAllowLan] = useState(!['127.0.0.1', '::1', 'localhost'].includes(listener.listen));
  const [iface, setIface] = useState<string | null>(existingExit.interface);
  const [authEnabled, setAuthEnabled] = useState(!!listener.auth);
  const [username, setUsername] = useState(listener.auth?.username ?? '');
  const [password, setPassword] = useState(listener.auth?.password ?? '');

  const [mode, setMode] = useState<'rules' | 'forward' | 'direct'>(
    listener.routing ? 'rules' : existingExit.kind === 'Direct' ? 'direct' : 'forward',
  );
  const [destKind, setDestKind] = useState<'Node' | 'Group'>(
    typeof existingExit.kind === 'object' && 'Group' in existingExit.kind ? 'Group' : 'Node',
  );
  const [singleNode, setSingleNode] = useState<NodeRef | null>(
    typeof existingExit.kind === 'object' && 'Node' in existingExit.kind
      ? existingExit.kind.Node.node
      : initialNode ?? null,
  );
  const [strategy, setStrategy] = useState<GroupStrategy>(
    typeof existingExit.kind === 'object' && 'Group' in existingExit.kind
      ? existingExit.kind.Group.strategy
      : 'UrlTest',
  );
  const [members, setMembers] = useState<ExitMember[]>(
    typeof existingExit.kind === 'object' && 'Group' in existingExit.kind
      ? existingExit.kind.Group.members
      : [],
  );
  const [selectedInGroup, setSelectedInGroup] = useState<NodeRef | null>(
    typeof existingExit.kind === 'object' && 'Group' in existingExit.kind
      ? existingExit.kind.Group.selected
      : null,
  );

  const [rules, setRules] = useState<PortRule[]>(listener.routing?.rules ?? []);
  const [unmatched, setUnmatched] = useState<RuleAction>(listener.routing?.unmatched ?? 'Proxy');
  const [probeInput, setProbeInput] = useState('');
  const [probeResult, setProbeResult] = useState('');
  const [pickingSingle, setPickingSingle] = useState(false);
  const [pickingGroupNode, setPickingGroupNode] = useState(false);
  const [error, setError] = useState('');
  const [nameErr, setNameErr] = useState('');
  const [portErr, setPortErr] = useState('');
  const [destErr, setDestErr] = useState('');

  const nameInputRef = useRef<HTMLInputElement>(null);
  const portInputRef = useRef<HTMLInputElement>(null);

  const updateRules = (next: PortRule[]) => {
    setRules(next);
    setProbeResult('');
  };

  const moveRule = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= rules.length) return;
    const copy = [...rules];
    [copy[index], copy[target]] = [copy[target], copy[index]];
    updateRules(copy);
  };

  // Keep selectedInGroup valid when members shrink (P1-4)
  const handleMembersChange = (nextMembers: ExitMember[]) => {
    setMembers(nextMembers);
    if (destErr) setDestErr('');
    if (selectedInGroup) {
      const expanded = expandMembers(subscriptions, manualNodes, nodeGroups, nextMembers);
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
      if (r.matcher === 'Domain') return input === v;
      if (r.matcher === 'DomainSuffix') return input === v || input.endsWith(`.${v}`);
      if (!isValidCidr(v)) return false;
      const [ip, prefix] = v.split('/');
      const num = (s: string) => s.split('.').reduce((a, b) => (a * 256 + Number(b)) >>> 0, 0);
      const bits = Number(prefix);
      return /^\d+\.\d+\.\d+\.\d+$/.test(input) && (bits === 0 || num(input) >>> (32 - bits) === num(ip) >>> (32 - bits));
    });
    const actText = { Proxy: '代理', Direct: '直连', Reject: '阻断' };
    setProbeResult(`${match ? `匹配 ${match.value}` : '未匹配规则'} → ${actText[match?.action ?? unmatched]}`);
  };

  const submit = () => {
    setError('');
    setNameErr('');
    setPortErr('');
    setDestErr('');

    if (!name.trim()) {
      setNameErr('请输入代理名称');
      nameInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      nameInputRef.current?.focus();
      return;
    }
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      setPortErr('端口需在 1–65535 之间');
      portInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      portInputRef.current?.focus();
      return;
    }
    if (listeners.some((x) => x.id !== listener.id && x.port === p)) {
      setPortErr(`端口 ${p} 已被其他代理占用`);
      portInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      portInputRef.current?.focus();
      return;
    }

    if (mode === 'rules') {
      for (let i = 0; i < rules.length; i++) {
        const v = rules[i].value.trim();
        if (!v) {
          setError(`第 ${i + 1} 条规则的匹配内容不能为空`);
          return;
        }
        if (rules[i].matcher === 'Ipv4Cidr' && !isValidCidr(v)) {
          setError(`第 ${i + 1} 条规则「${v}」不是有效的 IPv4 CIDR（例如 192.168.0.0/16）`);
          return;
        }
      }
    }

    let kind: ExitKind = 'Direct';
    if (mode !== 'direct') {
      if (destKind === 'Node') {
        if (!singleNode) {
          setDestErr('请选择一个出口节点');
          return;
        }
        kind = { Node: { node: singleNode } };
      } else {
        if (!members.length) {
          setDestErr('请至少添加一个策略组成员');
          return;
        }
        kind = {
          Group: {
            strategy,
            members,
            selected: strategy === 'Select' ? selectedInGroup : null,
          },
        };
      }
    }

    const nextListener: Listener = {
      ...listener,
      name: name.trim(),
      port: p,
      listener_type: listenerType,
      listen: allowLan ? '0.0.0.0' : '127.0.0.1',
      user_enabled: userEnabled,
      auth: authEnabled ? { username, password } : null,
      routing: mode === 'rules' ? { rules, unmatched } : null,
    };

    const nextExit: Exit = {
      ...existingExit,
      interface: iface,
      kind,
    };

    saveProxy(nextListener, nextExit);
    onClose();
  };

  const expandedGroupMembers = useMemo(
    () => expandMembers(subscriptions, manualNodes, nodeGroups, members),
    [subscriptions, manualNodes, nodeGroups, members],
  );

  const advSummary = `${allowLan ? '0.0.0.0 局域网' : '仅本机'} · ${authEnabled ? '账号认证' : '无认证'}`;
  const verifyCollapseRef = useRef<HTMLDivElement>(null);
  const advCollapseRef = useRef<HTMLDivElement>(null);

  return (
    <>
      <Modal
        visible
        title={
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span>{isEdit ? '编辑代理' : '新增代理'}</span>
            <DiffBadge id={4} position="bottomLeft" />
          </div>
        }
        onCancel={onClose}
        width={580}
        className="routa-fixed-modal routa-modal-h-lg"
        getPopupContainer={getWindowBodyContainer}
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button className="routa-btn-neutral" onClick={onClose}>
              取消
            </Button>
            <Button theme="solid" type="primary" onClick={submit}>
              保存
            </Button>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {error && <InlineAlert type="danger" description={error} />}

          <div>
            <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
              名称
            </Typography.Text>
            <Input
              ref={nameInputRef}
              placeholder="例如：日常混合"
              value={name}
              validateStatus={nameErr ? 'error' : 'default'}
              onChange={(v) => {
                setName(v);
                if (nameErr) setNameErr('');
              }}
            />
            {nameErr && (
              <Typography.Text type="danger" size="small" style={{ display: 'block', marginTop: 4 }}>
                {nameErr}
              </Typography.Text>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
                端口
              </Typography.Text>
              <Input
                ref={portInputRef}
                type="number"
                value={port}
                validateStatus={portErr ? 'error' : 'default'}
                onChange={(v) => {
                  setPort(v);
                  if (portErr) setPortErr('');
                }}
              />
              {portErr && (
                <Typography.Text type="danger" size="small" style={{ display: 'block', marginTop: 4 }}>
                  {portErr}
                </Typography.Text>
              )}
            </div>
            <div>
              <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
                协议
              </Typography.Text>
              <Select
                style={{ width: '100%' }}
                value={listenerType}
                onChange={(v) => setListenerType(v as ListenerType)}
                optionList={[
                  { value: 'Mixed', label: 'Mixed（HTTP + SOCKS5）' },
                  { value: 'Http', label: 'HTTP' },
                  { value: 'Socks', label: 'SOCKS5' },
                ]}
              />
            </div>
          </div>

          <div>
            <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
              流量处理
            </Typography.Text>
            <RadioGroup
              type="button"
              value={mode}
              onChange={(e) => setMode(e.target.value as 'rules' | 'forward' | 'direct')}
            >
              <Radio value="rules">规则分流</Radio>
              <Radio value="forward">统一转发</Radio>
              <Radio value="direct">直连</Radio>
            </RadioGroup>
          </div>

          {mode !== 'direct' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 12, borderRadius: 8, background: '#f8fafc', border: '1px solid #e5e8ef' }}>
              <div>
                <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
                  去向类型
                </Typography.Text>
                <Select
                  style={{ width: '100%' }}
                  value={destKind}
                  onChange={(v) => setDestKind(v as 'Node' | 'Group')}
                  optionList={[
                    { value: 'Node', label: '单个节点' },
                    { value: 'Group', label: '策略组' },
                  ]}
                />
              </div>

              {destKind === 'Node' ? (
                <div>
                  <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
                    目标节点
                  </Typography.Text>
                  <PickerTrigger
                    label={singleNode ? nodeLabel(subscriptions, manualNodes, singleNode) : '选择节点'}
                    hasValue={!!singleNode}
                    error={!!destErr}
                    onClick={() => setPickingSingle(true)}
                  />
                  {destErr && (
                    <Typography.Text type="danger" size="small" style={{ display: 'block', marginTop: 4 }}>
                      {destErr}
                    </Typography.Text>
                  )}
                </div>
              ) : (
                <>
                  <div>
                    <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
                      策略
                    </Typography.Text>
                    <Select
                      style={{ width: '100%' }}
                      value={strategy}
                      onChange={(v) => setStrategy(v as GroupStrategy)}
                      optionList={[
                        { value: 'UrlTest', label: '自动测速' },
                        { value: 'Fallback', label: '故障转移' },
                        { value: 'LoadBalance', label: '负载均衡' },
                        { value: 'Select', label: '手动选择' },
                      ]}
                    />
                  </div>
                  <div>
                    <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
                      策略成员
                    </Typography.Text>
                    <MemberMultiSelect value={members} onChange={handleMembersChange} />
                    {destErr && (
                      <Typography.Text type="danger" size="small" style={{ display: 'block', marginTop: 4 }}>
                        {destErr}
                      </Typography.Text>
                    )}
                  </div>
                  {strategy === 'Select' && (
                    <div>
                      <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
                        当前选中节点
                      </Typography.Text>
                      <PickerTrigger
                        label={selectedInGroup ? nodeLabel(subscriptions, manualNodes, selectedInGroup) : '选择节点'}
                        hasValue={!!selectedInGroup}
                        onClick={() => setPickingGroupNode(true)}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {mode === 'rules' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <Typography.Text strong size="small">
                  按顺序匹配规则
                </Typography.Text>
                <Button
                  size="small"
                  className="routa-btn-neutral"
                  icon={<IconPlus />}
                  onClick={() => updateRules([...rules, { matcher: 'DomainSuffix', value: '', action: 'Proxy' }])}
                >
                  添加规则
                </Button>
              </div>
              {rules.map((r, i) => (
                <div
                  key={i}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '116px minmax(0, 1fr) 86px 26px 26px 28px',
                    gap: 6,
                    alignItems: 'center',
                  }}
                >
                  <Select
                    value={r.matcher}
                    onChange={(v) =>
                      updateRules(
                        rules.map((x, j) => (j === i ? { ...x, matcher: v as PortRule['matcher'] } : x)),
                      )
                    }
                    optionList={[
                      { value: 'Domain', label: '完整域名' },
                      { value: 'DomainSuffix', label: '域名后缀' },
                      { value: 'Ipv4Cidr', label: 'IPv4 CIDR' },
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
                      updateRules(rules.map((x, j) => (j === i ? { ...x, action: v as RuleAction } : x)))
                    }
                    optionList={[
                      { value: 'Proxy', label: '代理' },
                      { value: 'Direct', label: '直连' },
                      { value: 'Reject', label: '阻断' },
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
                <Typography.Text type="secondary" size="small" style={{ display: 'block', marginBottom: 4 }}>
                  未匹配去向
                </Typography.Text>
                <Select
                  style={{ width: 160 }}
                  value={unmatched}
                  onChange={(v) => {
                    setUnmatched(v as RuleAction);
                    setProbeResult('');
                  }}
                  optionList={[
                    { value: 'Proxy', label: '代理' },
                    { value: 'Direct', label: '直连' },
                    { value: 'Reject', label: '阻断' },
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
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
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
                      <Typography.Text strong style={{ display: 'block', marginTop: 8, color: '#0071E6' }}>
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
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', paddingRight: 8 }}>
                    <span>高级选项</span>
                    <span style={{ fontSize: 12, fontWeight: 400, color: '#647082' }}>{advSummary}</span>
                  </div>
                }
                itemKey="advanced"
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>启用代理</span>
                    <Switch checked={userEnabled} onChange={setUserEnabled} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>允许局域网设备连接（0.0.0.0）</span>
                    <Switch checked={allowLan} onChange={setAllowLan} />
                  </div>
                  <div>
                    <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                      出站网卡
                    </Typography.Text>
                    <Select
                      style={{ width: '100%' }}
                      value={iface ?? ''}
                      onChange={(v) => setIface(v ? String(v) : null)}
                      optionList={[
                        { value: '', label: '系统默认网卡' },
                        ...interfaces.map((i) => ({ value: i.guid, label: i.friendly_name })),
                      ]}
                    />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>启用账号密码认证</span>
                    <Switch checked={authEnabled} onChange={setAuthEnabled} />
                  </div>
                  {authEnabled && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                      <Input placeholder="用户名" value={username} onChange={setUsername} />
                      <Input placeholder="密码" mode="password" value={password} onChange={setPassword} />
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
            setDestErr('');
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
  isSystemActive: boolean;
  canBeSystem: boolean;
  delay?: DelayResult;
  delayPending: boolean;
  upRate: number;
  downRate: number;
  totalBytes: number;
}

function copyEndpoint(endpoint: string) {
  navigator.clipboard?.writeText(endpoint).catch(() => {});
  Toast.success(`已复制地址 ${endpoint}`);
}

function EndpointChip({ endpoint, protoLabel }: { endpoint: string; protoLabel: string }) {
  return (
    <Tooltip content="点击复制本地监听地址">
      <button
        type="button"
        className="lr-endpoint-chip tabular-nums"
        onClick={(e) => {
          e.stopPropagation();
          copyEndpoint(endpoint);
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
  const canClick = Boolean(vm.target && vm.listener.user_enabled && coreRunning && !vm.delayPending);
  const text = vm.delayPending
    ? '测速中'
    : !vm.listener.user_enabled
      ? '—'
      : !coreRunning
        ? '未运行'
        : vm.delay
          ? delayText(vm.delay)
          : '测速';
  const tone =
    vm.delayPending || !vm.listener.user_enabled || !coreRunning || !vm.delay || vm.delay.stale
      ? 'muted'
      : delayTone(vm.delay.ms);
  const color =
    tone === 'green' ? '#0F8A43' : tone === 'amber' ? '#B45309' : tone === 'red' ? '#C42B1C' : '#5B677A';

  return (
    <button
      type="button"
      className="lr-delay-btn tabular-nums"
      disabled={!canClick}
      aria-label={canClick ? `重新测量 ${vm.listener.name} 延迟，当前 ${text}` : `${vm.listener.name} 延迟 ${text}`}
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
    <div className={`lr-exit-pill ${dim ? 'dim' : ''} ${!vm.nodeValid ? 'err' : ''}`}>
      {vm.target && vm.switchable ? (
        <button type="button" className="lr-exit-main" onClick={onPick}>
          <span className="lr-exit-name">{vm.nodeName}</span>
          <IconChevronDown size="small" className="lr-chev" />
        </button>
      ) : (
        <span className="lr-exit-static">
          <span className="lr-exit-name">{vm.nodeName}</span>
        </span>
      )}
      {vm.target && vm.listener.user_enabled && (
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
  const sysDisabled = !vm.listener.user_enabled || !vm.target || !coreRunning;
  return (
    <Dropdown
      trigger="click"
      clickToHide
      position="bottomRight"
      render={
        <Dropdown.Menu>
          {vm.canBeSystem && (
            <Dropdown.Item disabled={sysDisabled} onClick={onToggleSystem}>
              {vm.isSystemActive ? '取消系统代理' : '设为系统代理'}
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
  const {
    listeners,
    exits,
    subscriptions,
    manualNodes,
    delays,
    pendingDelays,
    testDelays,
    core,
    connectionMode,
    preferences,
    interfaces,
    toggleListenerEnabled,
    setSystemListener,
    selectGroupMember,
    changeFixedExitNode,
    deleteListener,
  } = useRouta();
  const { perListenerRate, perListenerBytes } = useTelemetry();

  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Listener | null>(null);
  const [deleting, setDeleting] = useState<Listener | null>(null);
  const [choosingExit, setChoosingExit] = useState<{ listener: Listener; exit: Exit } | null>(null);
  const { demoSignal, clearDemoSignal } = useDiffAnnotations();

  useEffect(() => {
    if (demoSignal.kind === 'edit-proxy') {
      clearDemoSignal();
      setEditing(listeners[0] ?? newListener(listeners));
    }
  }, [demoSignal, clearDemoSignal, listeners]);

  const allItems = useMemo<ListenerVM[]>(() => {
    return listeners.map((listener) => {
      const target = exits.find((e) => e.id === listener.exit);
      const kind = target?.kind;
      const group = kind && typeof kind === 'object' && 'Group' in kind ? kind.Group : null;
      const manualGroup = group?.strategy === 'Select';
      const fixedNode = kind && typeof kind === 'object' && 'Node' in kind ? kind.Node.node : null;
      const switchable = manualGroup || !!fixedNode;

      const strategy = group
        ? STRATEGY_LABEL[group.strategy]
        : kind === 'Direct'
          ? '直连'
          : kind
            ? '固定节点'
            : '未设置';

      const selected = (manualGroup ? group?.selected : null) ?? fixedNode;
      const nodeValid = !selected || isNodeValid(subscriptions, manualNodes, selected);
      const nodeName = selected
        ? nodeLabel(subscriptions, manualNodes, selected)
        : group
          ? manualGroup
            ? '尚未选择'
            : '由内核自动选择'
          : strategy;

      const sourceName = selected
        ? 'subscription_id' in selected
          ? subscriptions.find((s) => s.id === selected.subscription_id)?.name ?? ''
          : '手动节点'
        : '';
      const customIfaceName = target?.interface
        ? interfaces.find((i) => i.guid === target.interface)?.friendly_name ?? '网卡不可用'
        : null;

      const isActive = core === 'Running' && listener.user_enabled && !!target;
      const isSystemActive = connectionMode === 'System' && preferences.system_listener_id === listener.id;
      const rate = perListenerRate[listener.id] ?? { up: 0, down: 0 };
      const bytes = perListenerBytes[listener.id] ?? { up: 0, down: 0 };

      return {
        listener,
        target,
        protoLabel:
          listener.listener_type === 'Socks'
            ? 'SOCKS5'
            : listener.listener_type === 'Http'
              ? 'HTTP'
              : 'Mixed',
        endpoint: `${listener.listen}:${listener.port}`,
        strategy,
        switchable,
        nodeName,
        nodeValid,
        sourceName,
        customIfaceName,
        isActive,
        isSystemActive,
        canBeSystem: listener.listener_type === 'Mixed',
        delay: target ? delays[target.name] : undefined,
        delayPending: target ? pendingDelays.has(target.name) : false,
        upRate: rate.up,
        downRate: rate.down,
        totalBytes: bytes.up + bytes.down,
      };
    });
  }, [
    listeners,
    exits,
    subscriptions,
    manualNodes,
    interfaces,
    core,
    connectionMode,
    preferences.system_listener_id,
    delays,
    pendingDelays,
    perListenerRate,
    perListenerBytes,
  ]);

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter((vm) =>
      `${vm.listener.name} ${vm.listener.port} ${vm.endpoint} ${vm.protoLabel}`.toLowerCase().includes(q),
    );
  }, [allItems, search]);

  const runningCount = allItems.filter((x) => x.isActive).length;
  const sysItem = allItems.find((x) => x.isSystemActive);
  const subtitle = sysItem
    ? `${runningCount} / ${listeners.length} 运行中 · 系统代理：${sysItem.listener.name}`
    : `${runningCount} / ${listeners.length} 运行中`;

  const coreRunning = core === 'Running';

  return (
    <PageFrame
      title="代理"
      subtitle={subtitle}
      extra={
        <>
          <DiffBadge id={4} position="bottomRight" />
          <Button theme="solid" type="primary" icon={<IconPlus />} onClick={() => setEditing(newListener(listeners))}>
            新增代理
          </Button>
        </>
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
            height: '100%',
            minHeight: 280,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
          }}
        >
          <Empty description={search ? '未找到匹配代理' : '暂无代理，点击右上角新增'} />
          {search.trim() && (
            <Button size="small" className="routa-btn-neutral" onClick={() => setSearch('')}>
              清空筛选条件
            </Button>
          )}
        </div>
      ) : (
        <div className="lr-stack">
          {items.map((vm) => {
            const { listener } = vm;
            const enabled = listener.user_enabled;
            const dotColor = !enabled ? '#94A3B8' : vm.isActive ? '#12A150' : '#D97706';
            const extras = [vm.strategy, vm.sourceName, vm.customIfaceName].filter(Boolean);

            return (
              <div
                key={listener.id}
                className={`lr-pipe-card ${vm.isSystemActive ? 'is-sys' : ''} ${!enabled ? 'is-off' : ''}`}
              >
                {vm.isSystemActive && <div className="lr-sys-glow" aria-hidden />}

                <div className="lr-pipe-head">
                  <div className="lr-pipe-id">
                    <span className="lr-status-dot" style={{ background: dotColor }} />
                    <span className="lr-name">{listener.name}</span>
                    {vm.isSystemActive && (
                      <span className="lr-sys-badge">
                        <IconGlobe size="extra-small" />
                        系统代理
                      </span>
                    )}
                    {listener.routing && <span className="lr-soft-tag">规则分流</span>}
                    <EndpointChip endpoint={vm.endpoint} protoLabel={vm.protoLabel} />
                  </div>

                  <div className="lr-head-controls">
                    {!enabled && <span className="lr-off-hint">已停用</span>}
                    <ListenerActionsMenu
                      vm={vm}
                      coreRunning={coreRunning}
                      onToggleSystem={() => setSystemListener(vm.isSystemActive ? null : listener.id)}
                      onEdit={() => setEditing(listener)}
                      onDelete={() => setDeleting(listener)}
                    />
                    <Switch
                      size="small"
                      aria-label={`启用 ${listener.name}`}
                      checked={enabled}
                      onChange={(checked) => toggleListenerEnabled(listener.id, checked)}
                    />
                  </div>
                </div>

                {enabled && (
                  <div className="lr-pipe-body">
                    <div className="lr-pipe-exit">
                      <ExitPill
                        vm={vm}
                        coreRunning={coreRunning}
                        onPick={() => vm.target && setChoosingExit({ listener, exit: vm.target })}
                        onTest={() => vm.target && testDelays([vm.target.name])}
                      />
                      {extras.length > 0 && <span className="lr-meta-sub">{extras.join(' · ')}</span>}
                    </div>

                    <div className="lr-telemetry tabular-nums">
                      <span className="lr-rate-item" title="上传速率">
                        <IconArrowUp size="extra-small" className="lr-arrow-up" />
                        {vm.isActive ? formatRate(vm.upRate) : '—'}
                      </span>
                      <span className="lr-rate-item" title="下载速率">
                        <IconArrowDown size="extra-small" className="lr-arrow-down" />
                        {vm.isActive ? formatRate(vm.downRate) : '—'}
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

      {choosingExit && (() => {
        const k = choosingExit.exit.kind;
        const isGroup = typeof k === 'object' && 'Group' in k;
        const current = isGroup ? k.Group.selected : typeof k === 'object' && 'Node' in k ? k.Node.node : null;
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
            onPick={(node) => {
              if (isGroup) selectGroupMember(choosingExit.exit.id, node);
              else changeFixedExitNode(choosingExit.exit.id, node);
              setChoosingExit(null);
              testDelays([choosingExit.exit.name]);
            }}
          />
        );
      })()}

      {deleting && (
        <ConfirmDeleteModal
          visible
          text={`确定删除代理「${deleting.name}」吗？引用它的订阅备用连接将取消；进程分流引用需先解除。`}
          onConfirm={() => {
            deleteListener(deleting.id);
            setDeleting(null);
          }}
          onCancel={() => setDeleting(null)}
        />
      )}
    </PageFrame>
  );
}
