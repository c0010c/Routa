import { useMemo, useState } from 'react';
import {
  Button,
  Card,
  Collapse,
  Empty,
  Input,
  Modal,
  Radio,
  RadioGroup,
  Select,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconDelete,
  IconEdit,
  IconPlus,
  IconSearch,
} from '@douyinfe/semi-icons';
import { useRouta, useTelemetry } from '../store/RoutaStore';
import type {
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
import { formatBytes, formatRate } from '../lib/format';
import { expandMembers, isNodeValid, memberKey, nodeKey, nodeLabel } from '../lib/refs';
import { DelayBadge } from '../components/DelayBadge';
import { ConfirmDeleteModal } from '../components/ConfirmModal';
import { NodePickerModal } from '../components/NodePickerModal';
import { getWindowBodyContainer, InlineAlert, PageFrame, PickerTrigger } from '../components/Primitives';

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
    if (!name.trim()) {
      setError('代理名称不能为空');
      return;
    }
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      setError('端口需在 1–65535 之间');
      return;
    }
    if (listeners.some((x) => x.id !== listener.id && x.port === p)) {
      setError(`端口 ${p} 已被其他代理占用`);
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
          setError('请选择一个出口节点');
          return;
        }
        kind = { Node: { node: singleNode } };
      } else {
        if (!members.length) {
          setError('请至少添加一个策略组成员');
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

  return (
    <>
      <Modal
        visible
        title={isEdit ? '编辑代理' : '新增代理'}
        onCancel={onClose}
        width={620}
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {error && <InlineAlert type="danger" description={error} />}

          <div>
            <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
              名称
            </Typography.Text>
            <Input placeholder="例如：日常混合" value={name} onChange={setName} />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
                端口
              </Typography.Text>
              <Input type="number" value={port} onChange={setPort} />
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
                    onClick={() => setPickingSingle(true)}
                  />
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

              <Collapse>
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
          )}

          <Collapse>
            <Collapse.Panel header="高级选项" itemKey="advanced">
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
    settings,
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

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return listeners.filter((l) => !q || `${l.name} ${l.port}`.toLowerCase().includes(q));
  }, [listeners, search]);

  return (
    <PageFrame
      title="代理"
      extra={
        <Button theme="solid" type="primary" icon={<IconPlus />} onClick={() => setEditing(newListener(listeners))}>
          新增代理
        </Button>
      }
      toolbar={
        <Input
          prefix={<IconSearch />}
          placeholder="搜索名称或端口"
          value={search}
          onChange={setSearch}
          showClear
          style={{ maxWidth: 360 }}
        />
      }
      footer={
        <Typography.Text type="tertiary" size="small" className="tabular-nums">
          {shown.length} / {listeners.length} 个代理
        </Typography.Text>
      }
    >
      {shown.length === 0 ? (
        <div style={{ height: '100%', minHeight: 280, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Empty description={search ? '未找到匹配代理' : '暂无代理，新增代理配置端口与去向'} />
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {shown.map((listener) => {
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
            const ifaceName = target?.interface
              ? interfaces.find((i) => i.guid === target.interface)?.friendly_name ?? '网卡不可用'
              : '系统默认网卡';

            const isActive = core === 'Running' && listener.user_enabled && !!target;
            const isSystemActive = connectionMode === 'System' && preferences.system_listener_id === listener.id;
            const delay = target ? delays[target.name] : undefined;
            const pending = target ? pendingDelays.has(target.name) : false;
            const rate = perListenerRate[listener.id] ?? { up: 0, down: 0 };
            const bytes = perListenerBytes[listener.id] ?? { up: 0, down: 0 };

            return (
              <Card
                key={listener.id}
                bodyStyle={{ padding: 0 }}
                style={{
                  borderRadius: 10,
                  border: '1px solid #e5e8ef',
                  overflow: 'hidden',
                  opacity: listener.user_enabled ? 1 : 0.72,
                }}
              >
                {/* Top row */}
                <div
                  style={{
                    padding: '12px 18px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ minWidth: 160 }}>
                    <div style={{ fontSize: 16, fontWeight: 600, color: '#0B1B33' }}>{listener.name}</div>
                    <Typography.Text type="tertiary" size="small" className="tabular-nums">
                      {listener.listen}:{listener.port} ·{' '}
                      {listener.listener_type === 'Socks'
                        ? 'SOCKS5'
                        : listener.listener_type === 'Http'
                          ? 'HTTP'
                          : 'Mixed'}
                    </Typography.Text>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <Tag size="small" color={!listener.user_enabled ? 'grey' : isActive ? 'green' : 'amber'}>
                      {!listener.user_enabled ? '已停用' : isActive ? '运行中' : '未生效'}
                    </Tag>

                    <Switch
                      size="small"
                      aria-label={`启用 ${listener.name}`}
                      checked={listener.user_enabled}
                      onChange={(checked) => toggleListenerEnabled(listener.id, checked)}
                    />

                    {listener.listener_type === 'Mixed' && (
                      <Button
                        size="small"
                        className={isSystemActive ? 'routa-btn-disconnect' : 'routa-btn-neutral'}
                        disabled={!listener.user_enabled || !target || core !== 'Running'}
                        onClick={() => setSystemListener(isSystemActive ? null : listener.id)}
                      >
                        {isSystemActive ? '关闭系统代理' : '设为系统代理'}
                      </Button>
                    )}

                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, paddingLeft: 8, borderLeft: '1px solid #e5e8ef' }}>
                      <Button
                        size="small"
                        theme="borderless"
                        type="tertiary"
                        icon={<IconEdit size="small" />}
                        onClick={() => setEditing(listener)}
                      >
                        编辑
                      </Button>
                      <Tooltip content="删除代理">
                        <Button
                          size="small"
                          theme="borderless"
                          type="tertiary"
                          className="routa-icon-danger"
                          aria-label={`删除代理 ${listener.name}`}
                          icon={<IconDelete size="small" />}
                          onClick={() => setDeleting(listener)}
                        />
                      </Tooltip>
                    </div>
                  </div>
                </div>

                {/* Body row */}
                <div
                  style={{
                    padding: '14px 18px',
                    borderTop: '1px solid #eef1f6',
                    display: 'grid',
                    gridTemplateColumns: 'minmax(220px, 1fr) minmax(0, 1.5fr)',
                    gap: 20,
                    alignItems: 'center',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                      <Typography.Text type="tertiary" size="small">
                        当前节点
                      </Typography.Text>
                      <Tag size="small" color="white" style={{ background: '#f1f4f9', color: '#475569' }}>
                        {strategy}
                      </Tag>
                      {listener.routing && (
                        <Tag size="small" color="blue">
                          规则分流
                        </Tag>
                      )}
                    </div>

                    {/* Only switchable exits show clickable dropdown affordance (P1-4) */}
                    {target && switchable ? (
                      <Button
                        theme="borderless"
                        style={{
                          padding: '2px 6px',
                          marginLeft: -6,
                          height: 'auto',
                          fontSize: 15.5,
                          fontWeight: 600,
                          color: nodeValid ? '#0071E6' : '#C42B1C',
                          maxWidth: '100%',
                        }}
                        icon={<IconChevronDown size="small" />}
                        iconPosition="right"
                        onClick={() => setChoosingExit({ listener, exit: target })}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {nodeName}
                        </span>
                      </Button>
                    ) : (
                      <div style={{ fontSize: 15.5, fontWeight: 600, color: '#0B1B33' }}>{nodeName}</div>
                    )}

                    <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginTop: 2 }}>
                      {[sourceName, ifaceName].filter(Boolean).join(' · ')}
                    </Typography.Text>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
                    <div>
                      <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 4 }}>
                        当前代理延迟
                      </Typography.Text>
                      <DelayBadge
                        kind="proxy"
                        result={delay}
                        pending={pending}
                        running={core === 'Running'}
                        disabled={!listener.user_enabled}
                        target={target?.name}
                        testUrl={settings.delay_test_url}
                        onClick={target && listener.user_enabled ? () => testDelays([target.name]) : undefined}
                      />
                    </div>

                    <div>
                      <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 4 }}>
                        上传速率
                      </Typography.Text>
                      <div className="tabular-nums" style={{ fontSize: 14.5, fontWeight: 600 }}>
                        {isActive ? formatRate(rate.up) : '—'}
                      </div>
                    </div>

                    <div>
                      <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 4 }}>
                        下载速率
                      </Typography.Text>
                      <div className="tabular-nums" style={{ fontSize: 14.5, fontWeight: 600 }}>
                        {isActive ? formatRate(rate.down) : '—'}
                      </div>
                    </div>

                    <div>
                      <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 4 }}>
                        累计流量
                      </Typography.Text>
                      <div className="tabular-nums" style={{ fontSize: 14.5, fontWeight: 600 }}>
                        {formatBytes(bytes.up + bytes.down)}
                      </div>
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {editing && <ListenerFormModal listener={editing} onClose={() => setEditing(null)} />}

      {choosingExit && (() => {
        const k = choosingExit.exit.kind;
        const isGroup = typeof k === 'object' && 'Group' in k;
        const current = isGroup ? k.Group.selected : typeof k === 'object' && 'Node' in k ? k.Node.node : null;
        const members = isGroup
          ? k.Group.members
          : [
              ...subscriptions.map((s): ExitMember => ({ group: { Subscription: s.id } })),
              ...manualNodes.map((n): ExitMember => ({ manual_id: n.id })),
            ];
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
          onConfirm={() => deleteListener(deleting.id)}
          onCancel={() => setDeleting(null)}
        />
      )}
    </PageFrame>
  );
}
