import { useMemo, useState } from 'react';
import {
  Button,
  Card,
  Checkbox,
  Collapse,
  Empty,
  Input,
  Modal,
  Popover,
  Radio,
  RadioGroup,
  Select,
  SideSheet,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import {
  IconChevronDown,
  IconChevronRight,
  IconDelete,
  IconFolder,
  IconInfoCircle,
  IconPlus,
  IconSearch,
} from '@douyinfe/semi-icons';
import { useRouta } from '../store/RoutaStore';
import { AppConfigModal } from './ai/AppConfigModal';
import type { FaultPolicy, NodeRef, ProcessEntry, ProcessRule } from '../types/routa';
import { formatBytes, formatDuration } from '../lib/format';
import {
  fileName,
  groupsOfProcesses,
  isNodeValid,
  middleEllipsis,
  nodeLabel,
  processChipLabel,
  proxyNameOf,
  ruleLabel,
} from '../lib/refs';
import { ConfirmDeleteModal } from '../components/ConfirmModal';
import { DelayBadge } from '../components/DelayBadge';
import { NodePickerModal } from '../components/NodePickerModal';
import { ProcessRoutingAlerts } from '../components/ProcessRoutingAlerts';
import {
  ActionMenu,
  getWindowBodyContainer,
  InlineAlert,
  PageFrame,
  PickerTrigger,
} from '../components/Primitives';

function GuardStatusTag({ ruleId, active }: { ruleId: string; active: boolean }) {
  const { ruleStatus, component, core } = useRouta();
  if (!active) return <Tag size="small" color="grey">未启用</Tag>;
  if (core !== 'Running') return <Tag size="small" color="amber">内核未运行</Tag>;
  if (component !== 'Running') return <Tag size="small" color="amber">组件未就绪</Tag>;
  const view = ruleStatus[ruleId];
  if (!view) return <Tag size="small" color="amber">状态未知</Tag>;
  const map = {
    Proxy: { text: '已代理', color: 'green' as const },
    Direct: { text: '已直连', color: 'amber' as const },
    Block: { text: '已阻断', color: 'red' as const },
    Pending: { text: '应用中', color: 'grey' as const },
    Failed: { text: '应用失败', color: 'red' as const },
    Unknown: { text: '状态未知', color: 'amber' as const },
  };
  const cfg = map[view.action] ?? { text: view.action, color: 'grey' as const };
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      <Tag size="small" color={cfg.color}>{cfg.text}</Tag>
      {view.reason && <Tag size="small" color="white" style={{ border: '1px solid #e5e8ef' }}>{view.reason}</Tag>}
    </div>
  );
}

function ProcessEntriesEditor({
  entries,
  others,
  onChange,
}: {
  entries: ProcessEntry[];
  others: ProcessRule[];
  onChange: (entries: ProcessEntry[]) => void;
}) {
  const { runningProcesses } = useRouta();
  const [inputVal, setInputVal] = useState('');
  const [offlinePathInput, setOfflinePathInput] = useState('');
  const [err, setErr] = useState('');
  const groups = useMemo(() => groupsOfProcesses(entries), [entries]);

  const addEntry = (e: ProcessEntry): boolean => {
    let v = e.value.trim();
    // Auto-append .exe for bare filenames (P1-5)
    if (e.kind === 'Name' && !/\.exe$/i.test(v) && !/[\\/:]/.test(v)) {
      v = `${v}.exe`;
    }
    if (e.kind === 'Path' && !/^[a-zA-Z]:\\/.test(v)) {
      setErr('指定路径需为完整盘符路径（例如 C:\\Program Files\\...\\app.exe）');
      return false;
    }
    if (!/\.exe$/i.test(v)) {
      setErr(`${fileName(v)} 不是 .exe 程序`);
      return false;
    }
    const normalized: ProcessEntry = { kind: e.kind, value: v };
    const dupLocal = entries.some(
      (x) =>
        x.kind === normalized.kind &&
        (normalized.kind === 'Path'
          ? x.value.toLowerCase() === v.toLowerCase()
          : fileName(x.value).toLowerCase() === fileName(v).toLowerCase()),
    );
    if (dupLocal) {
      setErr(`${fileName(v)} 已在当前规则中`);
      return false;
    }
    const conflictOwner = others.find((r) =>
      r.processes.some(
        (x) =>
          x.kind === normalized.kind &&
          (normalized.kind === 'Path'
            ? x.value.toLowerCase() === v.toLowerCase()
            : fileName(x.value).toLowerCase() === fileName(v).toLowerCase()),
      ),
    );
    if (conflictOwner) {
      setErr(`${fileName(v)} 已在规则「${ruleLabel(conflictOwner)}」中`);
      return false;
    }
    setErr('');
    onChange([...entries, normalized]);
    return true;
  };

  const handleAddText = () => {
    const clean = inputVal.trim().replace(/^"|"$/g, '').replace(/\//g, '\\').trim();
    if (!clean) return;
    const isPath = /[\\/:]/.test(clean);
    if (addEntry({ kind: isPath ? 'Path' : 'Name', value: isPath ? clean : fileName(clean) })) {
      setInputVal('');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <Typography.Text strong size="small">
          进程列表
        </Typography.Text>
        <Tooltip content={'所有位置（按进程名）：同名程序装在哪里都会命中。\n指定位置（按路径）：只命中特定安装路径。\n输入纯程序名可自动补全 .exe。'}>
          <IconInfoCircle size="small" style={{ color: '#8c96a6', cursor: 'help' }} />
        </Tooltip>
      </div>

      <div style={{ display: 'flex', gap: 8 }}>
        <Select
          filter
          placeholder="从运行中进程选择…"
          style={{ width: 210 }}
          value={undefined}
          onChange={(val) => {
            const p = runningProcesses.find((x) => x.exe_path === val);
            if (!p) return;
            const nameTaken = others.some((r) =>
              r.processes.some((e) => e.kind === 'Name' && e.value.toLowerCase() === p.name.toLowerCase()),
            );
            addEntry({ kind: nameTaken ? 'Path' : 'Name', value: nameTaken ? p.exe_path : p.name });
          }}
        >
          {runningProcesses.map((p) => (
            <Select.Option key={p.exe_path} value={p.exe_path}>
              {p.name}
            </Select.Option>
          ))}
        </Select>
        <Input
          placeholder="输入程序名（如 python）或完整路径，回车添加"
          value={inputVal}
          onChange={(v) => {
            setInputVal(v);
            setErr('');
          }}
          onEnterPress={handleAddText}
          style={{ flex: 1 }}
        />
        <Button className="routa-btn-neutral" onClick={handleAddText}>
          添加
        </Button>
      </div>

      {err && (
        <Typography.Text type="danger" size="small">
          {err}
        </Typography.Text>
      )}

      <div
        style={{
          minHeight: 44,
          padding: 8,
          borderRadius: 8,
          background: '#f8fafc',
          border: '1px solid #e5e8ef',
          display: 'flex',
          flexWrap: 'wrap',
          gap: 6,
          alignItems: 'center',
        }}
      >
        {groups.length === 0 ? (
          <Typography.Text type="tertiary" size="small">
            暂未添加任何进程（点击程序标签可细调按名称/按路径匹配）
          </Typography.Text>
        ) : (
          groups.map((g) => {
            const candidatePaths = Array.from(
              new Set([
                ...g.paths,
                ...runningProcesses
                  .filter((p) => p.name.toLowerCase() === g.name.toLowerCase())
                  .map((p) => p.exe_path),
              ]),
            );
            return (
              <Popover
                key={g.key}
                trigger="click"
                position="bottomLeft"
                content={
                  <div style={{ width: 340, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <Typography.Text strong size="small">
                      {g.name} 匹配范围
                    </Typography.Text>
                    <Checkbox
                      checked={g.hasName}
                      disabled={g.hasName && g.paths.length === 0}
                      onChange={(e) => {
                        const checked = Boolean(e.target.checked);
                        if (checked) addEntry({ kind: 'Name', value: g.name });
                        else
                          onChange(
                            entries.filter((x) => !(x.kind === 'Name' && fileName(x.value).toLowerCase() === g.key)),
                          );
                      }}
                    >
                      所有位置（按进程名）
                    </Checkbox>
                    {candidatePaths.map((cp) => {
                      const active = g.paths.some((x) => x.toLowerCase() === cp.toLowerCase());
                      return (
                        <Checkbox
                          key={cp}
                          checked={active}
                          disabled={active && !g.hasName && g.paths.length === 1}
                          onChange={(e) => {
                            if (e.target.checked) addEntry({ kind: 'Path', value: cp });
                            else
                              onChange(
                                entries.filter((x) => !(x.kind === 'Path' && x.value.toLowerCase() === cp.toLowerCase())),
                              );
                          }}
                        >
                          <span style={{ fontSize: 11.5, fontFamily: 'Consolas, monospace', wordBreak: 'break-all' }}>
                            {cp}
                          </span>
                        </Checkbox>
                      );
                    })}
                    {/* Manual path addition for offline apps (P1-5) */}
                    <div style={{ display: 'flex', gap: 6, paddingTop: 4 }}>
                      <Input
                        size="small"
                        placeholder={`粘贴 ${g.name} 完整路径…`}
                        value={offlinePathInput}
                        onChange={setOfflinePathInput}
                        onEnterPress={() => {
                          const p = offlinePathInput.trim().replace(/^"|"$/g, '');
                          if (p && addEntry({ kind: 'Path', value: p })) setOfflinePathInput('');
                        }}
                      />
                      <Button
                        size="small"
                        className="routa-btn-neutral"
                        onClick={() => {
                          const p = offlinePathInput.trim().replace(/^"|"$/g, '');
                          if (p && addEntry({ kind: 'Path', value: p })) setOfflinePathInput('');
                        }}
                      >
                        添加路径
                      </Button>
                    </div>
                    <div style={{ borderTop: '1px solid #eef1f6', paddingTop: 6 }}>
                      <Button
                        size="small"
                        type="danger"
                        theme="borderless"
                        icon={<IconDelete />}
                        onClick={() => onChange(entries.filter((x) => fileName(x.value).toLowerCase() !== g.key))}
                      >
                        移除 {g.name}
                      </Button>
                    </div>
                  </div>
                }
              >
                <Tag
                  size="large"
                  closable
                  onClose={(_v, e) => {
                    e?.stopPropagation();
                    onChange(entries.filter((x) => fileName(x.value).toLowerCase() !== g.key));
                  }}
                  style={{ cursor: 'pointer', background: '#ffffff', border: '1px solid #dce2ec' }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {g.paths.length > 0 && <IconFolder size="small" style={{ color: '#0071E6' }} />}
                    {processChipLabel(g)}
                    <IconChevronDown size="extra-small" style={{ color: '#8c96a6' }} />
                  </span>
                </Tag>
              </Popover>
            );
          })
        )}
      </div>
    </div>
  );
}

function ProcessRuleFormModal({
  rule,
  onClose,
}: {
  rule?: ProcessRule;
  onClose: () => void;
}) {
  const { processRules, subscriptions, manualNodes, interfaces, saveProcessRule } = useRouta();
  const others = processRules.filter((x) => x.id !== rule?.id);

  const [name, setName] = useState(rule?.name ?? '');
  const [processes, setProcesses] = useState<ProcessEntry[]>(rule?.processes ?? []);
  const [node, setNode] = useState<NodeRef | null>(rule?.node ?? null);
  const [iface, setIface] = useState<string | null>(rule?.interface ?? null);
  const [enabled, setEnabled] = useState(rule?.user_enabled ?? true);
  const [onFault, setOnFault] = useState<FaultPolicy>(rule?.on_fault ?? 'Direct');
  const [resetOnChange, setResetOnChange] = useState(rule?.reset_on_change ?? false);
  const [pickingNode, setPickingNode] = useState(false);
  const [error, setError] = useState('');

  const autoPlaceholder = processes.length ? ruleLabel({ name: '', processes }) : '例如：AI 工具';

  const submit = () => {
    setError('');
    if (!processes.length) {
      setError('请至少添加一个进程');
      return;
    }
    if (!node) {
      setError('请选择一个出口节点');
      return;
    }
    saveProcessRule({
      id: rule?.id ?? `rule-${Date.now()}`,
      name: name.trim(),
      processes,
      learned: rule?.learned ?? [],
      node,
      interface: iface,
      on_fault: onFault,
      reset_on_change: resetOnChange,
      user_enabled: enabled,
      ai_app: null,
    });
    onClose();
  };

  return (
    <>
      <Modal
        visible
        title={rule ? '编辑分流规则' : '新建分流规则'}
        onCancel={onClose}
        width={600}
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
              规则名称（可选）
            </Typography.Text>
            <Input placeholder={autoPlaceholder} value={name} onChange={setName} />
          </div>

          <ProcessEntriesEditor entries={processes} others={others} onChange={setProcesses} />

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
                节点
              </Typography.Text>
              <PickerTrigger
                label={node ? nodeLabel(subscriptions, manualNodes, node) : '选择节点'}
                hasValue={!!node}
                onClick={() => setPickingNode(true)}
              />
            </div>
            <div>
              <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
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
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '10px 12px',
              borderRadius: 8,
              background: '#f8fafc',
              border: '1px solid #e5e8ef',
            }}
          >
            <span>启用此规则</span>
            <Switch checked={enabled} onChange={setEnabled} />
          </div>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
              <Typography.Text strong size="small">
                Routa 或组件不可用时（故障阻断）
              </Typography.Text>
              <Tooltip content="选阻断后，当 Routa 退出或内核/分流组件故障时，系统防火墙会继续拦截已记录位置的联网，避免流量裸连泄露。">
                <IconInfoCircle size="small" style={{ color: '#8c96a6', cursor: 'help' }} />
              </Tooltip>
            </div>
            <RadioGroup value={onFault} onChange={(e) => setOnFault(e.target.value as FaultPolicy)}>
              <Radio value="Direct">直连（允许正常联网）</Radio>
              <Radio value="Block">阻断（断网保护）</Radio>
            </RadioGroup>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>规则变化时断开旧连接</span>
              <Tooltip content="仅对 IPv4 TCP 连接有效；换节点、停用或删除规则时会断开已有连接让其重连。">
                <IconInfoCircle size="small" style={{ color: '#8c96a6', cursor: 'help' }} />
              </Tooltip>
            </div>
            <Switch checked={resetOnChange} onChange={setResetOnChange} />
          </div>
        </div>
      </Modal>

      {pickingNode && (
        <NodePickerModal
          visible
          nested
          title="选择规则节点"
          value={node}
          onCancel={() => setPickingNode(false)}
          onPick={(n) => {
            setNode(n);
            setPickingNode(false);
          }}
        />
      )}
    </>
  );
}

export function ProcessRoutingPage() {
  const {
    processRules,
    subscriptions,
    manualNodes,
    delays,
    pendingDelays,
    testDelays,
    core,
    settings,
    flows,
    toggleProcessRule,
    changeProcessRuleNode,
    deleteProcessRule,
    removeLearnedPath,
    setRoute,
  } = useRouta();

  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<{ rule?: ProcessRule } | null>(null);
  const [convertingRule, setConvertingRule] = useState<ProcessRule | null>(null);
  const [deleting, setDeleting] = useState<ProcessRule | null>(null);
  const [viewingRuleId, setViewingRuleId] = useState<string | null>(null);
  const [pickingForRule, setPickingForRule] = useState<ProcessRule | null>(null);
  const [expandedLearned, setExpandedLearned] = useState<Set<string>>(() => new Set());

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return processRules.filter(
      (r) =>
        !q ||
        ruleLabel(r).toLowerCase().includes(q) ||
        r.processes.some((p) => p.value.toLowerCase().includes(q)),
    );
  }, [processRules, search]);

  const viewingRule = processRules.find((r) => r.id === viewingRuleId) ?? null;
  const viewingFlows = viewingRule ? flows.filter((f) => f.rule_id === viewingRule.id) : [];

  return (
    <PageFrame
      title="进程分流"
      scrollable={false}
      extra={
        <Button theme="solid" type="primary" icon={<IconPlus />} onClick={() => setEditing({})}>
          新建规则
        </Button>
      }
      toolbar={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <ProcessRoutingAlerts />
          <Input
            prefix={<IconSearch />}
            placeholder="搜索规则名称或进程"
            value={search}
            onChange={setSearch}
            showClear
            style={{ maxWidth: 360 }}
          />
        </div>
      }
      footer={
        <Collapse>
          <Collapse.Panel header="分流说明与连接行为" itemKey="help">
            <Typography.Text type="secondary" size="small" style={{ lineHeight: 1.7, display: 'block' }}>
              DNS 查询不经过分流：程序的域名解析由系统 DNS 服务代为发出，会照常直连。
              <br />
              节点可直接在行内更改，换节点后该程序的现有连接会断开重连。点击规则中的「连接」入口可查看实时代理流量。
            </Typography.Text>
          </Collapse.Panel>
        </Collapse>
      }
    >
      <Card
        bodyStyle={{ padding: 0, height: '100%', display: 'flex', flexDirection: 'column' }}
        style={{
          flex: 1,
          minHeight: 0,
          borderRadius: 10,
          border: '1px solid #e5e8ef',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div className="routa-scroll-panel" style={{ flex: 1, minHeight: 0 }}>
          {shown.length === 0 ? (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Empty description={processRules.length === 0 ? '还没有分流规则' : '没有匹配的规则'} />
            </div>
          ) : (
            <Table
              dataSource={shown}
              rowKey="id"
              pagination={false}
              size="small"
              onRow={(record) => ({
                style: { opacity: record?.user_enabled ? 1 : 0.62 },
              })}
              columns={[
                {
                  title: '规则',
                  dataIndex: 'name',
                  width: '38%',
                  render: (_, r) => {
                    const groups = groupsOfProcesses(r.processes);
                    const learnedOpen = expandedLearned.has(r.id);
                    const flowCount = flows.filter((f) => f.rule_id === r.id).length;
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <Typography.Text strong>{ruleLabel(r)}</Typography.Text>
                          {r.user_enabled && r.on_fault === 'Block' && (
                            <Tag size="small" color="amber">
                              不可用时阻断
                            </Tag>
                          )}
                          <Button
                            size="small"
                            theme="borderless"
                            type="tertiary"
                            style={{ padding: '0 4px', height: 20, fontSize: 12, color: '#0071E6' }}
                            icon={<IconChevronRight size="extra-small" />}
                            iconPosition="right"
                            onClick={() => setViewingRuleId(r.id)}
                          >
                            {flowCount > 0 ? `${flowCount} 个连接` : '查看连接'}
                          </Button>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                          {groups.slice(0, 4).map((g) => (
                            <Tooltip
                              key={g.key}
                              content={[...(g.hasName ? ['所有位置（按进程名）'] : []), ...g.paths].join('\n')}
                            >
                              <Tag size="small" color="white" style={{ background: '#f1f4f9', color: '#3b4656' }}>
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                  {g.paths.length > 0 && <IconFolder size="small" style={{ color: '#0071E6' }} />}
                                  {processChipLabel(g)}
                                </span>
                              </Tag>
                            </Tooltip>
                          ))}
                          {groups.length > 4 && <Tag size="small">+{groups.length - 4}</Tag>}
                        </div>
                        {r.on_fault === 'Block' && r.learned.length > 0 && (
                          <div>
                            <Button
                              size="small"
                              theme="borderless"
                              type="tertiary"
                              style={{ padding: 0, height: 20, fontSize: 12, color: '#647082' }}
                              onClick={() =>
                                setExpandedLearned((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(r.id)) next.delete(r.id);
                                  else next.add(r.id);
                                  return next;
                                })
                              }
                            >
                              {learnedOpen ? '收起记录位置 ▴' : `已自动记录 ${r.learned.length} 个位置 ▾`}
                            </Button>
                            {learnedOpen && (
                              <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 4 }}>
                                {r.learned.map((lp) => (
                                  <div
                                    key={lp}
                                    style={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'space-between',
                                      gap: 8,
                                      fontSize: 11.5,
                                      fontFamily: 'Consolas, monospace',
                                      background: '#f8fafc',
                                      padding: '3px 8px',
                                      borderRadius: 4,
                                      border: '1px solid #eef1f6',
                                    }}
                                  >
                                    <Tooltip content={lp}>
                                      <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                        {middleEllipsis(lp, 44)}
                                      </span>
                                    </Tooltip>
                                    <Button
                                      size="small"
                                      theme="borderless"
                                      type="danger"
                                      style={{ flexShrink: 0, padding: '0 4px', height: 20 }}
                                      onClick={() => removeLearnedPath(r.id, lp)}
                                    >
                                      移除
                                    </Button>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  },
                },
                {
                  title: '节点',
                  dataIndex: 'node',
                  width: '32%',
                  render: (_, r) => {
                    const valid = isNodeValid(subscriptions, manualNodes, r.node);
                    const label = r.node ? nodeLabel(subscriptions, manualNodes, r.node) : '未选择节点';
                    const proxy = r.node && valid ? proxyNameOf(subscriptions, manualNodes, r.node) : null;
                    const delay = proxy ? delays[proxy] : undefined;
                    return (
                      /* Fixed two-track grid (184px + 84px) eliminating jagged latency alignment (P1-5) */
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '184px 84px',
                          gap: 8,
                          alignItems: 'center',
                        }}
                      >
                        <PickerTrigger
                          label={label}
                          hasValue={!!r.node}
                          error={!r.node || !valid}
                          ariaLabel={`切换规则 ${ruleLabel(r)} 的节点`}
                          onClick={() => setPickingForRule(r)}
                        />
                        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                          {proxy ? (
                            <DelayBadge
                              kind="proxy"
                              result={delay}
                              pending={pendingDelays.has(proxy)}
                              running={core === 'Running'}
                              disabled={!r.user_enabled}
                              target={label}
                              testUrl={settings.delay_test_url}
                              onClick={r.user_enabled ? () => testDelays([proxy]) : undefined}
                            />
                          ) : (
                            <Typography.Text type="tertiary" size="small">
                              —
                            </Typography.Text>
                          )}
                        </div>
                      </div>
                    );
                  },
                },
                {
                  title: '状态',
                  dataIndex: 'status',
                  width: '14%',
                  render: (_, r) => <GuardStatusTag ruleId={r.id} active={r.user_enabled} />,
                },
                {
                  title: '启用',
                  dataIndex: 'user_enabled',
                  width: '9%',
                  render: (_, r) => (
                    <Switch
                      size="small"
                      aria-label={`启用规则 ${ruleLabel(r)}`}
                      checked={r.user_enabled}
                      onChange={(checked) => toggleProcessRule(r.id, checked)}
                    />
                  ),
                },
                {
                  title: '',
                  dataIndex: 'actions',
                  width: '7%',
                  align: 'right',
                  render: (_, r) => (
                    <ActionMenu
                      label={ruleLabel(r)}
                      items={[
                        { label: '查看连接', onClick: () => setViewingRuleId(r.id) },
                        { label: '编辑规则', onClick: () => setEditing({ rule: r }) },
                        { label: '转为应用', onClick: () => setConvertingRule(r) },
                        {
                          label: r.user_enabled ? '禁用规则' : '启用规则',
                          onClick: () => toggleProcessRule(r.id, !r.user_enabled),
                        },
                        { label: '删除规则', danger: true, dividerBefore: true, onClick: () => setDeleting(r) },
                      ]}
                    />
                  ),
                },
              ]}
            />
          )}
        </div>
      </Card>

      {editing !== null && <ProcessRuleFormModal rule={editing.rule} onClose={() => setEditing(null)} />}

      {convertingRule && (
        <AppConfigModal
          visible
          fromRule={convertingRule}
          onCancel={() => setConvertingRule(null)}
          onSaved={() => setRoute('ai-apps')}
        />
      )}

      {pickingForRule && (
        <NodePickerModal
          visible
          title={`选择节点 · ${ruleLabel(pickingForRule)}`}
          value={pickingForRule.node}
          onCancel={() => setPickingForRule(null)}
          onPick={(node) => {
            changeProcessRuleNode(pickingForRule.id, node);
            setPickingForRule(null);
          }}
        />
      )}

      {deleting && (
        <ConfirmDeleteModal
          visible
          text={`确定删除规则「${ruleLabel(deleting)}」吗？它包含的 ${deleting.processes.length} 个进程都将不再分流。`}
          onConfirm={() => deleteProcessRule(deleting.id)}
          onCancel={() => setDeleting(null)}
        />
      )}

      {/* Scoped 780px Flows SideSheet with merged target:port + right-aligned tabular numeric cols (P0-1, P0-10) */}
      <SideSheet
        title={viewingRule ? `${ruleLabel(viewingRule)} 的连接` : ''}
        visible={!!viewingRule}
        onCancel={() => setViewingRuleId(null)}
        width={780}
        bodyStyle={{ padding: '16px 20px' }}
        getPopupContainer={getWindowBodyContainer}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Typography.Text type="secondary" size="small">
            只列出正在被代理的连接，直连和被阻断的连接不在此展示。
          </Typography.Text>
          <Table
            size="small"
            pagination={false}
            rowKey={(r) => `${r?.pid}-${r?.host}-${r?.port}`}
            dataSource={viewingFlows}
            empty={<Empty description="当前没有代理连接" />}
            columns={[
              {
                title: '进程',
                dataIndex: 'exe_path',
                width: 96,
                render: (v) => (
                  <Tooltip content={String(v)}>
                    <Typography.Text ellipsis style={{ maxWidth: 82, display: 'block', fontSize: 12.5 }}>
                      {fileName(String(v))}
                    </Typography.Text>
                  </Tooltip>
                ),
              },
              {
                title: 'PID',
                dataIndex: 'pid',
                width: 64,
                align: 'right',
                render: (v) => <span className="tabular-nums" style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>{v}</span>,
              },
              {
                title: '目标地址',
                dataIndex: 'host',
                width: 210,
                render: (_, row) => {
                  const target = `${row.host}:${row.port}`;
                  return (
                    <Tooltip content={target}>
                      <Typography.Text
                        ellipsis
                        style={{ maxWidth: 194, display: 'block', fontFamily: 'Consolas, monospace', fontSize: 12 }}
                      >
                        {target}
                      </Typography.Text>
                    </Tooltip>
                  );
                },
              },
              {
                title: '协议',
                dataIndex: 'udp',
                width: 56,
                render: (u) => (
                  <Tag size="small" color="white" style={{ background: '#f1f4f9', color: '#475569' }}>
                    {u ? 'UDP' : 'TCP'}
                  </Tag>
                ),
              },
              {
                title: '持续时间',
                dataIndex: 'age_ms',
                width: 82,
                align: 'right',
                render: (ms) => (
                  <span className="tabular-nums" style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>
                    {formatDuration(ms)}
                  </span>
                ),
              },
              {
                title: '已上传',
                dataIndex: 'sent',
                width: 78,
                align: 'right',
                render: (n) => (
                  <span className="tabular-nums" style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>
                    {formatBytes(n)}
                  </span>
                ),
              },
              {
                title: '已下载',
                dataIndex: 'received',
                width: 78,
                align: 'right',
                render: (n) => (
                  <span className="tabular-nums" style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>
                    {formatBytes(n)}
                  </span>
                ),
              },
            ]}
          />
        </div>
      </SideSheet>
    </PageFrame>
  );
}
