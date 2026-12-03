import { useDeferredValue, useMemo, useState } from 'react';
import {
  Button,
  Card,
  Checkbox,
  Collapse,
  Dropdown,
  Empty,
  Input,
  Modal,
  Radio,
  RadioGroup,
  Select,
  Steps,
  Switch,
  Tag,
  TextArea,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import {
  IconActivity,
  IconArrowLeft,
  IconChevronDown,
  IconChevronRight,
  IconExpand,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconShrink,
  IconSort,
} from '@douyinfe/semi-icons';
import { useRouta } from '../store/RoutaStore';
import type { ManualNode, NodeGroup, NodeRef } from '../types/routa';
import { expandMembers, nodeKey } from '../lib/refs';
import { DelayBadge } from '../components/DelayBadge';
import { ConfirmDeleteModal } from '../components/ConfirmModal';
import { ActionMenu, getWindowBodyContainer, InlineAlert, PageFrame } from '../components/Primitives';

function ManualNodeModal({
  node,
  onClose,
}: {
  node: ManualNode;
  onClose: () => void;
}) {
  const { nodeGroups, manualNodes, saveManualNode } = useRouta();
  const isEdit = manualNodes.some((x) => x.id === node.id);
  const proxy = 'Proxy' in node.kind ? node.kind.Proxy : { protocol: 'vless', server: '', port: 443 };

  const [mode, setMode] = useState<'form' | 'yaml'>(proxy.yamlText ? 'yaml' : 'form');
  const [linkInput, setLinkInput] = useState('');
  const [linkErr, setLinkErr] = useState('');
  const [name, setName] = useState(node.name);
  const [protocol, setProtocol] = useState(proxy.protocol || 'vless');
  const [server, setServer] = useState(proxy.server || '');
  const [port, setPort] = useState(proxy.port ? String(proxy.port) : '443');
  const [uuid, setUuid] = useState(proxy.uuid ?? '');
  const [sni, setSni] = useState(proxy.sni ?? '');
  const [pbk, setPbk] = useState(proxy.pbk ?? '');
  const [sid, setSid] = useState(proxy.sid ?? '');
  const [yamlText, setYamlText] = useState(
    proxy.yamlText ?? '- name: 示例节点\n  type: vless\n  server: example.com\n  port: 443',
  );
  const [groups, setGroups] = useState<string[]>(node.groups);
  const [error, setError] = useState('');

  const parseShareLink = (text: string) => {
    setLinkInput(text);
    const trimmed = text.trim();
    if (!trimmed) {
      setLinkErr('');
      return;
    }
    if (!trimmed.startsWith('vless://')) {
      setLinkErr('仅支持 vless:// 分享链接自动填表，其他协议请切换至 YAML 模式');
      return;
    }
    try {
      const u = new URL(trimmed);
      if (!u.hostname) throw new Error('missing host');
      setProtocol('vless');
      setServer(u.hostname);
      setPort(u.port || '443');
      setUuid(u.username);
      setSni(u.searchParams.get('sni') ?? '');
      setPbk(u.searchParams.get('pbk') ?? '');
      setSid(u.searchParams.get('sid') ?? '');
      if (!name && u.hash) setName(decodeURIComponent(u.hash.slice(1)));
      setLinkErr('');
      Toast.success('已从分享链接解析节点参数');
    } catch {
      setLinkErr('链接格式无效，请检查是否包含完整主机名与参数');
    }
  };

  const submit = () => {
    setError('');
    if (!name.trim()) {
      setError('请输入节点名称');
      return;
    }
    if (mode === 'form') {
      if (!server.trim()) {
        setError('请输入服务器地址（域名或 IP）');
        return;
      }
      const p = Number(port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        setError('端口需为 1–65535 的整数');
        return;
      }
      if (protocol === 'vless' && !uuid.trim()) {
        setError('VLESS 节点需填写 UUID');
        return;
      }
    } else if (!yamlText.trim()) {
      setError('请粘贴节点 YAML 内容');
      return;
    }

    saveManualNode({
      ...node,
      name: name.trim(),
      groups,
      kind: {
        Proxy: {
          protocol,
          server: server.trim(),
          port: Number(port) || 443,
          uuid: uuid.trim(),
          sni: sni.trim(),
          pbk: pbk.trim(),
          sid: sid.trim(),
          yamlText: mode === 'yaml' ? yamlText : undefined,
        },
      },
    });
    onClose();
  };

  return (
    <Modal
      visible
      title={isEdit ? '编辑节点' : '新增节点'}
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
          <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 4 }}>
            分享链接自动填写（支持 vless://）
          </Typography.Text>
          <Input placeholder="粘贴 vless://... 分享链接可自动填入表单" value={linkInput} onChange={parseShareLink} />
          {linkErr && (
            <Typography.Text type="danger" size="small" style={{ display: 'block', marginTop: 4 }}>
              {linkErr}
            </Typography.Text>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Typography.Text strong size="small">
            配置方式
          </Typography.Text>
          <RadioGroup type="button" value={mode} onChange={(e) => setMode(e.target.value as 'form' | 'yaml')}>
            <Radio value="form">表单配置</Radio>
            <Radio value="yaml">YAML</Radio>
          </RadioGroup>
        </div>

        <div>
          <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 4 }}>
            名称
          </Typography.Text>
          <Input placeholder="例如：日本备用 VLESS" value={name} onChange={setName} />
        </div>

        {mode === 'form' ? (
          <>
            {/* Widened protocol column to 176px so 'VLESS + REALITY' never truncates (P0-10) */}
            <div style={{ display: 'grid', gridTemplateColumns: '176px minmax(0, 1fr) 96px', gap: 10 }}>
              <div>
                <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                  协议类型
                </Typography.Text>
                <Select
                  style={{ width: '100%' }}
                  value={protocol}
                  onChange={(v) => setProtocol(String(v))}
                  optionList={[
                    { value: 'vless', label: 'VLESS + REALITY' },
                    { value: 'socks5', label: 'SOCKS5' },
                    { value: 'http', label: 'HTTP' },
                  ]}
                />
              </div>
              <div>
                <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                  服务器
                </Typography.Text>
                <Input value={server} onChange={setServer} placeholder="example.com" />
              </div>
              <div>
                <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                  端口
                </Typography.Text>
                <Input value={port} onChange={setPort} />
              </div>
            </div>

            {protocol === 'vless' && (
              <>
                <div>
                  <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                    UUID
                  </Typography.Text>
                  <Input value={uuid} onChange={setUuid} style={{ fontFamily: 'Consolas, monospace' }} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                      SNI
                    </Typography.Text>
                    <Input value={sni} onChange={setSni} placeholder="www.microsoft.com" />
                  </div>
                  <div>
                    <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                      Short ID
                    </Typography.Text>
                    <Input value={sid} onChange={setSid} placeholder="可留空" />
                  </div>
                </div>
                <div>
                  <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                    Public Key
                  </Typography.Text>
                  <Input value={pbk} onChange={setPbk} style={{ fontFamily: 'Consolas, monospace' }} />
                </div>
              </>
            )}
          </>
        ) : (
          <div>
            <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
              mihomo 节点 YAML
            </Typography.Text>
            <TextArea rows={7} value={yamlText} onChange={setYamlText} style={{ fontFamily: 'Consolas, monospace' }} />
          </div>
        )}

        {nodeGroups.length > 0 && (
          <div>
            <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
              所属分组
            </Typography.Text>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              {nodeGroups.map((g) => (
                <Checkbox
                  key={g.id}
                  checked={groups.includes(g.id)}
                  onChange={(e) =>
                    setGroups((gs) => (e.target.checked ? [...gs, g.id] : gs.filter((x) => x !== g.id)))
                  }
                >
                  {g.name}
                </Checkbox>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

function NodeGroupModal({ group, onClose }: { group: NodeGroup; onClose: () => void }) {
  const { subscriptions, manualNodes, nodeGroups, saveNodeGroup } = useRouta();
  const isEdit = nodeGroups.some((g) => g.id === group.id);
  const [name, setName] = useState(group.name);
  const [members, setMembers] = useState<NodeRef[]>(group.members);

  const options = [
    ...subscriptions.flatMap((s) =>
      s.nodes.map((n) => ({
        ref: { subscription_id: s.id, name: n.name } as NodeRef,
        label: `${n.name} · ${s.name}`,
      })),
    ),
    ...manualNodes.map((n) => ({
      ref: { manual_id: n.id } as NodeRef,
      label: `${n.name} · 手动`,
    })),
  ];

  const submit = () => {
    if (!name.trim()) return;
    saveNodeGroup({ ...group, name: name.trim(), members });
    onClose();
  };

  return (
    <Modal
      visible
      title={isEdit ? '编辑分组' : '新建分组'}
      onCancel={onClose}
      width={480}
      className="routa-fixed-modal routa-modal-h-sm"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button className="routa-btn-neutral" onClick={onClose}>
            取消
          </Button>
          <Button theme="solid" type="primary" disabled={!name.trim()} onClick={submit}>
            保存
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
            分组名称
          </Typography.Text>
          <Input placeholder="例如：低延迟备用组" value={name} onChange={setName} />
        </div>
        <div>
          <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
            分组成员
          </Typography.Text>
          <Select
            multiple
            filter
            placeholder="选择节点加入分组"
            style={{ width: '100%' }}
            value={members.map(nodeKey)}
            onChange={(vals) => {
              const keys = Array.isArray(vals) ? vals.map(String) : [];
              setMembers(
                keys
                  .map((k) => options.find((o) => nodeKey(o.ref) === k)?.ref)
                  .filter((r): r is NodeRef => !!r),
              );
            }}
            optionList={options.map((o) => ({ value: nodeKey(o.ref), label: o.label }))}
          />
        </div>
      </div>
    </Modal>
  );
}

/** Tailscale Wizard with frozen isWizard, deferred commit, Auth Key branch, Back step & basic Steps (P0-2, P0-10). */
function TailscaleModal({ node, onClose }: { node: ManualNode; onClose: () => void }) {
  const { manualNodes, tailnetPeers, interfaces, saveManualNode } = useRouta();
  const [isWizard] = useState(() => !manualNodes.some((n) => n.id === node.id));
  const initial =
    'Tailscale' in node.kind
      ? node.kind.Tailscale
      : {
          hostname: 'mihomo-ts',
          exit_node: '',
          ephemeral: false,
          udp: true,
          auth_key: null,
          interface: null,
          login_state: 'NeedsLogin' as const,
        };

  const [step, setStep] = useState(0);
  const [name, setName] = useState(node.name);
  const [hostname, setHostname] = useState(initial.hostname);
  const [exitNode, setExitNode] = useState(initial.exit_node);
  const [loginMethod, setLoginMethod] = useState<'browser' | 'key'>(initial.auth_key ? 'key' : 'browser');
  const [authKey, setAuthKey] = useState(initial.auth_key ?? '');
  const [loggedIn, setLoggedIn] = useState(initial.login_state === 'LoggedIn');
  const [authBusy, setAuthBusy] = useState(false);
  const [udp, setUdp] = useState(initial.udp);
  const [ephemeral, setEphemeral] = useState(initial.ephemeral);
  const [iface, setIface] = useState<string | null>(initial.interface);
  const [probeMs, setProbeMs] = useState<number | null>(null);

  const step0Valid = name.trim() !== '' && (loginMethod === 'browser' || authKey.trim() !== '');

  const buildNode = (): ManualNode => ({
    ...node,
    name: name.trim() || 'Tailscale 实例',
    kind: {
      Tailscale: {
        hostname: hostname.trim() || 'mihomo-ts',
        exit_node: exitNode.trim(),
        ephemeral,
        udp,
        auth_key: loginMethod === 'key' ? authKey.trim() || null : null,
        interface: iface,
        login_state: loggedIn ? 'LoggedIn' : 'NeedsLogin',
        ip: loggedIn ? '100.64.0.42' : null,
      },
    },
  });

  const simulateAuth = () => {
    setAuthBusy(true);
    Toast.info(
      loginMethod === 'key'
        ? '正在使用 Auth Key 注册 Tailscale 实例…'
        : '已在浏览器打开 Tailscale 授权页，正在等待完成…',
    );
    setTimeout(() => {
      setAuthBusy(false);
      setLoggedIn(true);
      if (isWizard) setStep(2);
      Toast.success('Tailscale 登录授权成功');
    }, 550);
  };

  const simulateCheck = () => {
    setProbeMs(58 + Math.round(Math.random() * 25));
    Toast.success('出口节点连通性验证通过');
  };

  return (
    <Modal
      visible
      title={isWizard ? '新建 Tailscale 实例' : 'Tailscale 登录与出口设置'}
      onCancel={onClose}
      width={580}
      className="routa-fixed-modal routa-modal-h-lg"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            {isWizard && step > 0 && (
              <Button className="routa-btn-neutral" onClick={() => setStep(step - 1)}>
                上一步
              </Button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button className="routa-btn-neutral" onClick={onClose}>
              取消
            </Button>
            {isWizard && step === 0 && (
              <Button
                theme="solid"
                type="primary"
                disabled={!step0Valid}
                onClick={() => {
                  setStep(1);
                  if (loginMethod === 'key') simulateAuth();
                }}
              >
                下一步：登录授权
              </Button>
            )}
            {isWizard && step === 1 && (
              <Button theme="solid" type="primary" loading={authBusy} onClick={simulateAuth}>
                {loginMethod === 'key' ? '重试 Auth Key 登录' : '模拟完成浏览器授权'}
              </Button>
            )}
            {(!isWizard || step === 2) && (
              <Button
                theme="solid"
                type="primary"
                disabled={!name.trim()}
                onClick={() => {
                  saveManualNode(buildNode());
                  onClose();
                }}
              >
                保存完成
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {isWizard && (
          <Steps type="basic" size="small" current={step} style={{ marginBottom: 4 }}>
            <Steps.Step title="命名配置" />
            <Steps.Step title="登录授权" />
            <Steps.Step title="出口与验证" />
          </Steps>
        )}

        {(!isWizard || step === 0) && (
          <>
            <div>
              <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 4 }}>
                名称
              </Typography.Text>
              <Input
                placeholder="例如：家里 NAS、公司内网"
                value={name}
                onChange={(v) => {
                  setName(v);
                  if (isWizard) setHostname(`mihomo-${v.trim() || 'ts'}`);
                }}
              />
            </div>
            <div>
              <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
                登录方式
              </Typography.Text>
              <RadioGroup value={loginMethod} onChange={(e) => setLoginMethod(e.target.value as 'browser' | 'key')}>
                <Radio value="browser">浏览器授权（推荐）</Radio>
                <Radio value="key">使用 auth key</Radio>
              </RadioGroup>
            </div>
            {loginMethod === 'key' && (
              <Input mode="password" placeholder="tskey-auth-..." value={authKey} onChange={setAuthKey} />
            )}
            <Collapse>
              <Collapse.Panel header="高级选项" itemKey="ts-adv">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <Input addonBefore="机器名" value={hostname} onChange={setHostname} />
                  <Select
                    style={{ width: '100%' }}
                    value={iface ?? ''}
                    onChange={(v) => setIface(v ? String(v) : null)}
                    optionList={[
                      { value: '', label: '系统默认网卡' },
                      ...interfaces.map((i) => ({ value: i.guid, label: i.friendly_name })),
                    ]}
                  />
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>转发 UDP</span>
                    <Switch checked={udp} onChange={setUdp} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>临时节点（ephemeral）</span>
                    <Switch checked={ephemeral} onChange={setEphemeral} />
                  </div>
                </div>
              </Collapse.Panel>
            </Collapse>
          </>
        )}

        {isWizard && step === 1 && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              padding: 16,
              borderRadius: 10,
              background: '#f8fafc',
              border: '1px solid #e5e8ef',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Tag color={loggedIn ? 'green' : 'amber'}>{loggedIn ? '已登录' : '等待授权'}</Tag>
              <Typography.Text type="secondary" size="small">
                实例「{name}」· {loginMethod === 'key' ? 'Auth Key 验证' : '浏览器 OAuth 授权'}
              </Typography.Text>
            </div>
            {loginMethod === 'browser' && (
              <Typography.Text size="small">
                授权地址：
                <span style={{ fontFamily: 'Consolas, monospace', color: '#0071E6' }}>
                  https://login.tailscale.com/a/routa-demo-891a
                </span>
              </Typography.Text>
            )}
            <Typography.Text type="tertiary" size="small">
              授权完成后将自动进入下一步；中途取消不会产生孤儿节点。
            </Typography.Text>
          </div>
        )}

        {(!isWizard || step === 2) && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Typography.Text strong size="small">
              选择 Tailnet 出口节点（Exit Node）
            </Typography.Text>
            <RadioGroup direction="vertical" value={exitNode} onChange={(e) => setExitNode(String(e.target.value))}>
              {tailnetPeers.map((p) => (
                <Radio key={p.ips[0]} value={p.ips[0]}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <span>{p.host_name}</span>
                    <span style={{ fontFamily: 'Consolas, monospace', color: '#647082', fontSize: 12 }}>
                      {p.ips[0]}
                    </span>
                    <Tag size="small" color={p.online ? 'green' : 'grey'}>
                      {p.online ? '在线' : '离线'}
                    </Tag>
                  </span>
                </Radio>
              ))}
              <Radio value="">不使用出口节点（只访问 tailnet 内设备）</Radio>
            </RadioGroup>

            {exitNode && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 }}>
                <Button size="small" className="routa-btn-neutral" onClick={simulateCheck}>
                  应用并测速
                </Button>
                {probeMs !== null && <Tag color="green">出口节点已生效 · {probeMs} ms</Tag>}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Validated YAML importer without fake fallback node creation (P2-5). */
function BatchYamlModal({ onClose }: { onClose: () => void }) {
  const { saveManualNodesBatch } = useRouta();
  const [text, setText] = useState(
    'proxies:\n  - name: 新加坡专线\n    type: vless\n    server: sg-demo.example.com\n    port: 443\n  - name: 东京调试\n    type: socks5\n    server: 127.0.0.1\n    port: 10809',
  );
  const [parsed, setParsed] = useState<{ name: string; protocol: string; server: string; port: number }[] | null>(null);
  const [parseErr, setParseErr] = useState('');

  const handleParse = () => {
    setParseErr('');
    const names = Array.from(text.matchAll(/name:\s*(.+)/g)).map((m) => m[1].trim());
    const types = Array.from(text.matchAll(/type:\s*(.+)/g)).map((m) => m[1].trim());
    const servers = Array.from(text.matchAll(/server:\s*(.+)/g)).map((m) => m[1].trim());
    const ports = Array.from(text.matchAll(/port:\s*(\d+)/g)).map((m) => Number(m[1]));

    if (names.length === 0 || servers.length === 0) {
      setParsed(null);
      setParseErr('未识别到有效节点定义，请检查 YAML 是否包含 name、type、server 与 port 字段');
      return;
    }

    const list = names.map((n, i) => ({
      name: n,
      protocol: types[i] || 'vless',
      server: servers[i] || servers[0],
      port: ports[i] || 443,
    }));
    setParsed(list);
  };

  const handleSave = () => {
    if (!parsed?.length) return;
    saveManualNodesBatch(
      parsed.map((p, idx) => ({
        id: `man-${Date.now()}-${idx}`,
        name: p.name,
        groups: [],
        kind: { Proxy: { protocol: p.protocol, server: p.server, port: p.port } },
      })),
    );
    onClose();
  };

  return (
    <Modal
      visible
      title="导入 YAML"
      onCancel={onClose}
      width={560}
      className="routa-fixed-modal routa-modal-h-lg"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button className="routa-btn-neutral" onClick={onClose}>
            取消
          </Button>
          <Button theme="solid" type="primary" disabled={!parsed?.length} onClick={handleSave}>
            全部保存
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {parseErr && <InlineAlert type="danger" description={parseErr} />}
        <TextArea
          rows={9}
          value={text}
          onChange={(v) => {
            setText(v);
            setParsed(null);
            setParseErr('');
          }}
          style={{ fontFamily: 'Consolas, monospace' }}
        />
        <div>
          <Button className="routa-btn-neutral" disabled={!text.trim()} onClick={handleParse}>
            解析预览
          </Button>
        </div>
        {parsed && (
          <div style={{ padding: 12, borderRadius: 8, background: '#f8fafc', border: '1px solid #e5e8ef' }}>
            <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
              共解析 {parsed.length} 个节点
            </Typography.Text>
            {parsed.map((p, i) => (
              <div key={i} style={{ fontSize: 13, color: '#3b4656', padding: '2px 0' }}>
                {p.name} · {p.protocol} ({p.server}:{p.port})
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function NodesPage() {
  const {
    subscriptions,
    manualNodes,
    nodeGroups,
    delays,
    pendingDelays,
    testDelays,
    core,
    settings,
    nodeSourceFilter,
    setNodeSourceFilter,
    setRoute,
    updateSettings,
    deleteManualNode,
    deleteNodeGroup,
  } = useRouta();

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [sortByDelay, setSortByDelay] = useState(false);
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [editingManual, setEditingManual] = useState<ManualNode | null>(null);
  const [editingTs, setEditingTs] = useState<ManualNode | null>(null);
  const [editingGroup, setEditingGroup] = useState<NodeGroup | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [deleting, setDeleting] = useState<{ name: string; run: () => void } | null>(null);

  const allNodes = useMemo(
    () => [
      ...subscriptions.flatMap((s) =>
        s.nodes.map((n) => ({
          ref: { subscription_id: s.id, name: n.name } as NodeRef,
          key: `s:${s.id}/${n.name}`,
          name: n.name,
          source: s.name,
          sourceId: s.id,
          protocol: n.proxy_type,
          proxy: `${s.name}/${n.name}`,
          manual: undefined as ManualNode | undefined,
        })),
      ),
      ...manualNodes.map((n) => ({
        ref: { manual_id: n.id } as NodeRef,
        key: `m:${n.id}`,
        name: n.name,
        source: 'Tailscale' in n.kind ? 'Tailscale' : '手动节点',
        sourceId: '',
        protocol: 'Tailscale' in n.kind ? 'Tailscale' : n.kind.Proxy.protocol.toUpperCase(),
        proxy: `手动/${n.name}`,
        manual: n,
      })),
    ],
    [subscriptions, manualNodes],
  );

  // Map node key -> custom group names for flat subscription inspection (P1-6)
  const nodeGroupLabels = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const g of nodeGroups) {
      const refs = expandMembers(subscriptions, manualNodes, nodeGroups, [{ group: { Custom: g.id } }]);
      for (const r of refs) {
        const k = nodeKey(r);
        map.set(k, [...(map.get(k) ?? []), g.name]);
      }
    }
    return map;
  }, [nodeGroups, subscriptions, manualNodes]);

  const activeSub = nodeSourceFilter ? subscriptions.find((s) => s.id === nodeSourceFilter) : undefined;

  const groupedSections = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();

    // When filtering a single subscription from "查看节点", show ALL its nodes flat in one section (P1-6)
    if (nodeSourceFilter) {
      let list = allNodes.filter(
        (n) =>
          n.sourceId === nodeSourceFilter &&
          (!q || `${n.name} ${n.source} ${n.protocol}`.toLowerCase().includes(q)),
      );
      if (sortByDelay) {
        list = [...list].sort((a, b) => (delays[a.proxy]?.ms ?? Infinity) - (delays[b.proxy]?.ms ?? Infinity));
      }
      if (!list.length) return [];
      return [
        {
          id: `sub-flat:${nodeSourceFilter}`,
          name: activeSub?.name ?? '订阅节点',
          group: undefined as NodeGroup | undefined,
          isSub: true,
          shown: list,
          open: true,
        },
      ];
    }

    const memberships = new Map(
      nodeGroups.map((g) => [
        g.id,
        new Set(expandMembers(subscriptions, manualNodes, nodeGroups, [{ group: { Custom: g.id } }]).map(nodeKey)),
      ]),
    );
    const customMemberKeys = new Set(Array.from(memberships.values()).flatMap((s) => Array.from(s)));

    const rawSections = [
      ...nodeGroups.map((g) => ({
        id: g.id,
        name: g.name,
        group: g,
        isSub: false,
        nodes: allNodes.filter((n) => memberships.get(g.id)?.has(n.key)),
      })),
      ...subscriptions
        .map((s) => ({
          id: `sub:${s.id}`,
          name: s.name,
          group: undefined as NodeGroup | undefined,
          isSub: true,
          nodes: allNodes.filter((n) => n.sourceId === s.id && !customMemberKeys.has(n.key)),
        }))
        .filter((sec) => sec.nodes.length > 0),
      {
        id: 'ungrouped',
        name: '未分组手动节点',
        group: undefined as NodeGroup | undefined,
        isSub: false,
        nodes: allNodes.filter((n) => 'manual_id' in n.ref && !customMemberKeys.has(n.key)),
      },
    ].filter((sec) => sec.id !== 'ungrouped' || sec.nodes.length > 0 || allNodes.length === 0);

    return rawSections.flatMap((sec) => {
      let shown = sec.nodes.filter(
        (n) => !q || `${n.name} ${n.source} ${n.protocol} ${sec.name}`.toLowerCase().includes(q),
      );
      if (sortByDelay) {
        shown = [...shown].sort((a, b) => (delays[a.proxy]?.ms ?? Infinity) - (delays[b.proxy]?.ms ?? Infinity));
      }
      if (q && !shown.length) return [];
      const defaultOpen = !sec.isSub || !!q;
      const open = openMap[sec.id] ?? defaultOpen;
      return [{ ...sec, shown, open }];
    });
  }, [allNodes, nodeGroups, subscriptions, manualNodes, deferredSearch, nodeSourceFilter, activeSub, sortByDelay, delays, openMap]);

  const anyCollapsed = groupedSections.some((s) => !s.open);
  const anyPending = allNodes.some((n) => pendingDelays.has(n.proxy));

  const isMonitored = (ref: NodeRef) =>
    settings.node_monitor.members.some((m) => !('group' in m) && nodeKey(m) === nodeKey(ref));

  const toggleMonitor = (ref: NodeRef) => {
    const nm = settings.node_monitor;
    const watched = isMonitored(ref);
    const nextMembers = watched
      ? nm.members.filter((m) => 'group' in m || nodeKey(m) !== nodeKey(ref))
      : [...nm.members, ref];
    updateSettings({ node_monitor: { ...nm, enabled: true, members: nextMembers } });
    Toast.success(watched ? '已移出节点监测' : '已加入节点监测');
  };

  return (
    <PageFrame
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {nodeSourceFilter && (
            <Button
              size="small"
              className="routa-btn-neutral"
              icon={<IconArrowLeft size="small" />}
              onClick={() => setRoute('subscriptions')}
            >
              返回订阅
            </Button>
          )}
          <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
            {activeSub ? `节点 · ${activeSub.name}` : '节点'}
          </Typography.Title>
        </div>
      }
      extra={
        <Dropdown
          trigger="click"
          clickToHide
          position="bottomRight"
          render={
            <Dropdown.Menu>
              <Dropdown.Item
                onClick={() =>
                  setEditingManual({
                    id: `man-${Date.now()}`,
                    name: '',
                    groups: [],
                    kind: { Proxy: { protocol: 'vless', server: '', port: 443 } },
                  })
                }
              >
                新增手动节点
              </Dropdown.Item>
              <Dropdown.Item
                onClick={() =>
                  setEditingTs({
                    id: `man-ts-${Date.now()}`,
                    name: '',
                    groups: [],
                    kind: {
                      Tailscale: {
                        hostname: 'mihomo-ts',
                        exit_node: '',
                        ephemeral: false,
                        udp: true,
                        auth_key: null,
                        interface: null,
                        login_state: 'NeedsLogin',
                      },
                    },
                  })
                }
              >
                新增 Tailscale 实例
              </Dropdown.Item>
              <Dropdown.Item onClick={() => setBatchOpen(true)}>导入 YAML</Dropdown.Item>
              <Dropdown.Divider />
              <Dropdown.Item onClick={() => setEditingGroup({ id: `grp-${Date.now()}`, name: '', members: [] })}>
                新建分组
              </Dropdown.Item>
            </Dropdown.Menu>
          }
        >
          <Button theme="solid" type="primary" icon={<IconPlus />}>
            新增
          </Button>
        </Dropdown>
      }
      toolbar={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Input
              prefix={<IconSearch />}
              placeholder="搜索名称、来源、协议或分组"
              value={search}
              onChange={setSearch}
              showClear
              style={{ flex: 1, minWidth: 220 }}
            />
            <Button
              className="routa-btn-neutral"
              icon={<IconRefresh />}
              loading={anyPending}
              disabled={core !== 'Running'}
              onClick={() =>
                testDelays(
                  allNodes
                    .filter((n) => !nodeSourceFilter || n.sourceId === nodeSourceFilter)
                    .map((n) => n.proxy),
                )
              }
            >
              {anyPending ? '测量中…' : '测延迟'}
            </Button>
            <Tooltip content={sortByDelay ? '恢复默认排序' : '按延迟排序'}>
              <Button
                icon={<IconSort />}
                aria-label={sortByDelay ? '恢复默认排序' : '按延迟排序'}
                type={sortByDelay ? 'primary' : 'tertiary'}
                theme={sortByDelay ? 'light' : 'borderless'}
                className={sortByDelay ? undefined : 'routa-btn-neutral'}
                onClick={() => setSortByDelay((s) => !s)}
              />
            </Tooltip>
            {!nodeSourceFilter && (
              <Tooltip content={anyCollapsed ? '全部展开' : '全部折叠'}>
                <Button
                  icon={anyCollapsed ? <IconExpand /> : <IconShrink />}
                  aria-label={anyCollapsed ? '全部展开' : '全部折叠'}
                  type="tertiary"
                  className="routa-btn-neutral"
                  onClick={() => {
                    const next: Record<string, boolean> = {};
                    groupedSections.forEach((s) => (next[s.id] = anyCollapsed));
                    setOpenMap(next);
                  }}
                />
              </Tooltip>
            )}
          </div>
          {nodeSourceFilter && (
            <div>
              <Tag closable color="blue" onClose={() => setNodeSourceFilter(null)}>
                来源：{activeSub?.name ?? '已删除订阅'}（完整列表 · {activeSub?.nodes.length ?? 0} 个节点）
              </Tag>
            </div>
          )}
        </div>
      }
      footer={
        <Typography.Text type="tertiary" size="small" className="tabular-nums">
          共 {allNodes.length} 个节点（跨分组去重）
        </Typography.Text>
      }
    >
      {groupedSections.length === 0 ? (
        <div style={{ height: '100%', minHeight: 280, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Empty description="未找到匹配节点" />
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {groupedSections.map((sec) => (
            <Card
              key={sec.id}
              bodyStyle={{ padding: 0 }}
              style={{ borderRadius: 10, border: '1px solid #e5e8ef', overflow: 'hidden' }}
            >
              <div
                style={{
                  height: 42,
                  padding: '0 14px',
                  background: '#f8fafc',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  borderBottom: sec.open ? '1px solid #eef1f6' : 'none',
                }}
              >
                <button
                  type="button"
                  aria-expanded={sec.open}
                  onClick={() => !nodeSourceFilter && setOpenMap((m) => ({ ...m, [sec.id]: !sec.open }))}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    fontSize: 13.5,
                    fontWeight: 600,
                    color: '#0B1B33',
                    cursor: nodeSourceFilter ? 'default' : 'pointer',
                  }}
                >
                  {!nodeSourceFilter && (sec.open ? <IconChevronDown size="small" /> : <IconChevronRight size="small" />)}
                  <span>{sec.name}</span>
                  <Typography.Text type="tertiary" size="small" style={{ fontWeight: 400 }} className="tabular-nums">
                    · {sec.shown.length}
                  </Typography.Text>
                </button>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {sec.isSub && <Tag size="small" color="blue">订阅</Tag>}
                  {sec.group && (
                    <ActionMenu
                      label={sec.name}
                      items={[
                        { label: '编辑分组', onClick: () => setEditingGroup(sec.group!) },
                        {
                          label: '删除分组',
                          danger: true,
                          onClick: () => setDeleting({ name: sec.name, run: () => deleteNodeGroup(sec.id) }),
                        },
                      ]}
                    />
                  )}
                </div>
              </div>

              {sec.open && (
                <div
                  style={{
                    padding: 14,
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(226px, 1fr))',
                    gap: 10,
                  }}
                >
                  {sec.shown.map((n) => {
                    const d = delays[n.proxy];
                    const monitored = isMonitored(n.ref);
                    const isTs = n.manual && 'Tailscale' in n.manual.kind;
                    const tsState = isTs
                      ? (n.manual!.kind as { Tailscale: { login_state: 'LoggedIn' | 'NeedsLogin' | 'Failed' } }).Tailscale
                          .login_state
                      : null;
                    const tsTag =
                      tsState === 'LoggedIn'
                        ? { text: '已登录', color: 'green' as const }
                        : tsState === 'Failed'
                          ? { text: '异常', color: 'red' as const }
                          : { text: '待登录', color: 'amber' as const };
                    const groupTags = nodeSourceFilter ? nodeGroupLabels.get(n.key) ?? [] : [];

                    return (
                      <div key={n.key} className="routa-node-card">
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <Typography.Text strong ellipsis={{ showTooltip: true }} style={{ fontSize: 13.5 }}>
                            {n.name}
                          </Typography.Text>
                          <DelayBadge
                            result={d}
                            pending={pendingDelays.has(n.proxy)}
                            running={core === 'Running'}
                            testUrl={settings.delay_test_url}
                            target={n.proxy}
                            onClick={() => testDelays([n.proxy])}
                          />
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            <Tag size="small" color="white" style={{ background: '#f1f4f9', color: '#475569' }}>
                              {n.protocol}
                            </Tag>
                            {groupTags.length > 0 ? (
                              <Tag size="small" color="light-blue">
                                {groupTags[0]}
                              </Tag>
                            ) : (
                              <Typography.Text type="tertiary" size="small" ellipsis={{ showTooltip: true }}>
                                {n.source}
                              </Typography.Text>
                            )}
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            {isTs && <Tag size="small" color={tsTag.color}>{tsTag.text}</Tag>}
                            {monitored && (
                              <Tooltip content="已加入节点监测">
                                <IconActivity size="small" style={{ color: '#0071E6' }} />
                              </Tooltip>
                            )}
                            <ActionMenu
                              label={n.name}
                              items={[
                                { label: '测延迟', disabled: core !== 'Running', onClick: () => testDelays([n.proxy]) },
                                { label: monitored ? '移出监测' : '加入监测', onClick: () => toggleMonitor(n.ref) },
                                ...(n.manual
                                  ? [
                                      {
                                        label: isTs ? '登录与出口设置' : '编辑',
                                        dividerBefore: true,
                                        onClick: () => (isTs ? setEditingTs(n.manual!) : setEditingManual(n.manual!)),
                                      },
                                      {
                                        label: '删除',
                                        danger: true,
                                        onClick: () =>
                                          setDeleting({ name: n.name, run: () => deleteManualNode(n.manual!.id) }),
                                      },
                                    ]
                                  : []),
                              ]}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      {editingManual && <ManualNodeModal node={editingManual} onClose={() => setEditingManual(null)} />}
      {editingTs && <TailscaleModal node={editingTs} onClose={() => setEditingTs(null)} />}
      {editingGroup && <NodeGroupModal group={editingGroup} onClose={() => setEditingGroup(null)} />}
      {batchOpen && <BatchYamlModal onClose={() => setBatchOpen(false)} />}
      {deleting && (
        <ConfirmDeleteModal
          visible
          text={`确定删除「${deleting.name}」吗？被引用的节点需要先解除引用。`}
          onConfirm={deleting.run}
          onCancel={() => setDeleting(null)}
        />
      )}
    </PageFrame>
  );
}
