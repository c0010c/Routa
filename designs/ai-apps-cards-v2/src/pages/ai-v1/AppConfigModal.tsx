import { useMemo, useState } from 'react';
import {
  Button,
  Collapsible,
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
  IconChevronDown,
  IconChevronRight,
  IconFolderOpen,
  IconInfoCircle,
  IconPlus,
  IconRefresh,
} from '@douyinfe/semi-icons';
import { useRouta } from '../../store/RoutaStore';
import type { AiAppItem, AppConfigDraft, FaultPolicy, ProcessRule } from '../../types/routa';
import { fileName, ruleLabel } from '../../lib/refs';
import { AiAppIcon } from '../../components/AiAppIcons';
import { getWindowBodyContainer } from '../../components/Primitives';
import { ACCENT_PRESETS, brandOf } from './shared';

const SAMPLE_EXE_PATHS = [
  'C:\\Users\\Q\\AppData\\Local\\Programs\\Telegram Desktop\\Telegram.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Users\\Q\\AppData\\Local\\Programs\\kiro\\Kiro.exe',
];

function inferLaunchPathFromRule(rule: ProcessRule): string {
  const pathEntry = rule.processes.find((p) => p.kind === 'Path');
  if (pathEntry) return pathEntry.value;
  if (rule.learned.length > 0) return rule.learned[0];
  return '';
}

export function AppConfigModal({
  visible,
  editingApp,
  fromRule,
  onCancel,
  onSaved,
}: {
  visible: boolean;
  editingApp?: AiAppItem | null;
  fromRule?: ProcessRule | null;
  onCancel: () => void;
  onSaved?: (appId: string, convertedFromRule?: boolean) => void;
}) {
  const {
    runningProcesses,
    interfaces,
    processRules,
    saveAppConfig,
    resetBuiltinApp,
  } = useRouta();

  const isEdit = Boolean(editingApp);
  const isBuiltinEdit = Boolean(editingApp && editingApp.source !== 'custom');

  const [sourceRuleId, setSourceRuleId] = useState<string | null>(fromRule?.id ?? null);
  const [name, setName] = useState(() =>
    editingApp ? editingApp.name : fromRule ? ruleLabel(fromRule) : '',
  );
  const [accentColor, setAccentColor] = useState(() =>
    editingApp ? brandOf(editingApp).hex : ACCENT_PRESETS[0].hex,
  );
  const [launchPath, setLaunchPath] = useState(() =>
    editingApp ? (editingApp.launch_path ?? '') : fromRule ? inferLaunchPathFromRule(fromRule) : '',
  );
  const [processes, setProcesses] = useState<string[]>(() => {
    if (editingApp) return [...editingApp.processes];
    if (fromRule) return Array.from(new Set(fromRule.processes.map((p) => fileName(p.value))));
    return [];
  });
  const [procInput, setProcInput] = useState('');
  const [testUrl, setTestUrl] = useState(() => editingApp?.test_url ?? '');
  const [onFault, setOnFault] = useState<FaultPolicy>(() =>
    editingApp?.on_fault ?? fromRule?.on_fault ?? 'Block',
  );
  const [resetOnChange, setResetOnChange] = useState<boolean>(() =>
    editingApp?.reset_on_change ?? fromRule?.reset_on_change ?? true,
  );
  const [iface, setIface] = useState<string>(
    () => editingApp?.interface ?? fromRule?.interface ?? '',
  );
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sampleIdx, setSampleIdx] = useState(0);

  const importableRules = useMemo(
    () => processRules.filter((r) => !r.ai_app),
    [processRules],
  );

  const addProcess = (raw: string) => {
    const clean = fileName(raw.trim());
    if (!clean) return;
    const normalized = clean.toLowerCase().endsWith('.exe') ? clean : `${clean}.exe`;
    if (processes.some((p) => p.toLowerCase() === normalized.toLowerCase())) {
      setProcInput('');
      return;
    }
    setProcesses((prev) => [...prev, normalized]);
    setProcInput('');
    setError(null);
  };

  const handleImportRule = (ruleId: string) => {
    if (!ruleId) {
      setSourceRuleId(null);
      return;
    }
    const r = importableRules.find((x) => x.id === ruleId);
    if (!r) return;
    setSourceRuleId(r.id);
    setName(ruleLabel(r));
    setProcesses(Array.from(new Set(r.processes.map((p) => fileName(p.value)))));
    setLaunchPath(inferLaunchPathFromRule(r));
    setOnFault(r.on_fault);
    setResetOnChange(r.reset_on_change);
    setIface(r.interface ?? '');
    setError(null);
  };

  const handleBrowseMockExe = () => {
    const chosen = SAMPLE_EXE_PATHS[sampleIdx % SAMPLE_EXE_PATHS.length];
    setSampleIdx((i) => i + 1);
    setLaunchPath(chosen);
    const exeName = fileName(chosen);
    if (!name.trim()) setName(exeName.replace(/\.exe$/i, ''));
    if (!processes.some((p) => p.toLowerCase() === exeName.toLowerCase())) {
      setProcesses((prev) => [...prev, exeName]);
    }
    setError(null);
  };

  const handleSubmit = () => {
    if (!name.trim()) {
      setError('请填写应用名称');
      return;
    }
    if (processes.length === 0) {
      setError('请至少添加一个关联进程（.exe）');
      return;
    }
    if (testUrl.trim() && !/^https:\/\/.+\..+/.test(testUrl.trim())) {
      setError('测速地址须为有效的 https:// 地址，或留空使用全局设置');
      return;
    }

    const activeRule = sourceRuleId ? processRules.find((r) => r.id === sourceRuleId) : null;
    const draft: AppConfigDraft = {
      name: name.trim(),
      accent_color: accentColor,
      launch_path: launchPath.trim(),
      processes,
      test_url: testUrl.trim(),
      on_fault: onFault,
      reset_on_change: resetOnChange,
      interface: iface || null,
      node: activeRule?.node ?? null,
      enabled: activeRule?.user_enabled ?? false,
    };

    const savedId = saveAppConfig(draft, {
      editingId: editingApp?.id,
      fromRuleId: !isEdit && sourceRuleId ? sourceRuleId : undefined,
    });
    onSaved?.(savedId, Boolean(!isEdit && sourceRuleId));
    onCancel();
  };

  const title = isEdit
    ? `配置应用 · ${editingApp!.name}`
    : fromRule
      ? `转为应用 · ${ruleLabel(fromRule)}`
      : '添加应用';

  return (
    <Modal
      visible={visible}
      title={title}
      onCancel={onCancel}
      width={540}
      className="routa-fixed-modal routa-modal-h-lg"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div>
            {isBuiltinEdit && editingApp?.customized && (
              <Button
                theme="borderless"
                type="tertiary"
                icon={<IconRefresh size="small" />}
                onClick={() => {
                  resetBuiltinApp(editingApp.id);
                  onCancel();
                }}
              >
                恢复默认
              </Button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button className="routa-btn-neutral" onClick={onCancel}>
              取消
            </Button>
            <Button theme="solid" type="primary" onClick={handleSubmit}>
              {isEdit ? '保存配置' : sourceRuleId ? '转换并添加' : '添加应用'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="v2-modal-form">
        {/* Quick import from Process Routing when creating new app */}
        {!isEdit && !fromRule && importableRules.length > 0 && (
          <div className="v2-import-bar">
            <span className="v2-import-label">从进程分流导入</span>
            <Select
              size="small"
              placeholder="选择现有规则一键转换（可选）"
              showClear
              value={sourceRuleId ?? undefined}
              onChange={(v) => handleImportRule(String(v ?? ''))}
              style={{ flex: 1 }}
              optionList={importableRules.map((r) => ({
                value: r.id,
                label: `${ruleLabel(r)}（${r.processes.length} 个进程）`,
              }))}
            />
          </div>
        )}

        {fromRule && (
          <div className="v2-convert-banner">
            确认后将从「进程分流」移出规则「{ruleLabel(fromRule)}」，并保留已选节点与开关状态。
          </div>
        )}

        {/* Name + Icon Preview + Accent Color */}
        <div className="v2-form-row-head">
          <div
            className="v2-icon-preview"
            style={{ boxShadow: `0 6px 16px rgba(${brandOf({ id: editingApp?.id ?? 'custom', accent_color: accentColor }).rgb}, 0.24)` }}
          >
            <AiAppIcon
              id={editingApp?.id ?? 'custom-preview'}
              name={name || 'App'}
              accentColor={accentColor}
              size={48}
            />
          </div>
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <div className="v2-form-label">应用名称</div>
              <Input
                placeholder="例如：Telegram、Kiro、Cherry Studio"
                value={name}
                onChange={(v) => {
                  setName(v);
                  setError(null);
                }}
              />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="v2-form-label" style={{ marginBottom: 0 }}>
                微光色
              </span>
              <div className="v2-swatch-row">
                {ACCENT_PRESETS.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    title={c.name}
                    aria-label={`选择微光色 ${c.name}`}
                    className={`v2-swatch ${accentColor.toLowerCase() === c.hex.toLowerCase() ? 'active' : ''}`}
                    style={{ background: c.hex }}
                    onClick={() => setAccentColor(c.hex)}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Launch program path (optional) */}
        <div className="v2-form-block">
          <div className="v2-form-label-row">
            <span className="v2-form-label">启动程序（可选）</span>
            <Tooltip content="填写 .exe 路径后可在卡片上一键启动或切到前台；留空则仅作为代理开关卡使用。">
              <IconInfoCircle size="small" className="v2-help-icon" />
            </Tooltip>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Input
              placeholder="例如：C:\Users\...\App.exe，留空则不显示启动按钮"
              value={launchPath}
              showClear
              onChange={(v) => setLaunchPath(v)}
              style={{ flex: 1 }}
            />
            <Button
              className="routa-btn-neutral"
              icon={<IconFolderOpen size="small" />}
              onClick={handleBrowseMockExe}
            >
              选择程序
            </Button>
          </div>
        </div>

        {/* Processes */}
        <div className="v2-form-block">
          <div className="v2-form-label-row">
            <span className="v2-form-label">关联进程</span>
            <Tooltip content="这些进程的网络连接将通过该应用的出口节点转发，仅需填写 .exe 进程名。">
              <IconInfoCircle size="small" className="v2-help-icon" />
            </Tooltip>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Input
              placeholder="输入进程名回车添加，如 Telegram.exe"
              value={procInput}
              onChange={setProcInput}
              onEnterPress={() => addProcess(procInput)}
              style={{ flex: 1 }}
            />
            <Button
              className="routa-btn-neutral"
              icon={<IconPlus size="small" />}
              disabled={!procInput.trim()}
              onClick={() => addProcess(procInput)}
            >
              添加
            </Button>
          </div>

          {processes.length > 0 && (
            <div className="v2-proc-tags">
              {processes.map((p) => (
                <Tag
                  key={p}
                  closable
                  size="large"
                  color="blue"
                  type="light"
                  onClose={() => setProcesses((prev) => prev.filter((x) => x !== p))}
                >
                  {p}
                </Tag>
              ))}
            </div>
          )}

          {/* Quick pick from running processes */}
          <div className="v2-quick-procs">
            <span className="v2-quick-procs-label">运行中进程：</span>
            {runningProcesses.slice(0, 6).map((rp) => {
              const added = processes.some((p) => p.toLowerCase() === rp.name.toLowerCase());
              return (
                <button
                  key={rp.pid}
                  type="button"
                  disabled={added}
                  className={`v2-quick-proc-chip ${added ? 'added' : ''}`}
                  onClick={() => addProcess(rp.name)}
                >
                  {added ? '✓ ' : '+ '}
                  {rp.name}
                </button>
              );
            })}
          </div>
        </div>

        {/* Test URL */}
        <div className="v2-form-block">
          <div className="v2-form-label-row">
            <span className="v2-form-label">测速地址（可选）</span>
            <Tooltip content="使用该应用自己的服务地址测延迟，能准确反映节点是否被该服务封锁；留空则使用全局测速地址。">
              <IconInfoCircle size="small" className="v2-help-icon" />
            </Tooltip>
          </div>
          <Input
            placeholder="例如：https://claude.ai（留空使用全局默认）"
            value={testUrl}
            showClear
            onChange={(v) => {
              setTestUrl(v);
              setError(null);
            }}
          />
        </div>

        {/* Collapsible Advanced Settings */}
        <div className="v2-adv-box">
          <button
            type="button"
            className="v2-adv-toggle"
            onClick={() => setAdvancedOpen((v) => !v)}
          >
            {advancedOpen ? <IconChevronDown size="small" /> : <IconChevronRight size="small" />}
            <span>高级选项</span>
            <span className="v2-adv-summary">
              {onFault === 'Block' ? '故障阻断' : '故障直连'}
              {resetOnChange ? ' · 切换断连' : ''}
            </span>
          </button>
          <Collapsible isOpen={advancedOpen}>
            <div className="v2-adv-body">
              <div className="v2-adv-item">
                <div className="v2-form-label-row">
                  <span className="v2-form-label">代理不可用时</span>
                  <Tooltip content="选阻断可防止内核停止或异常时应用裸连泄露真实 IP。">
                    <IconInfoCircle size="small" className="v2-help-icon" />
                  </Tooltip>
                </div>
                <RadioGroup
                  type="button"
                  buttonSize="small"
                  value={onFault}
                  onChange={(e) => setOnFault(e.target.value as FaultPolicy)}
                >
                  <Radio value="Block">阻断联网（推荐）</Radio>
                  <Radio value="Direct">回退直连</Radio>
                </RadioGroup>
              </div>

              <div className="v2-adv-item-inline">
                <div className="v2-form-label-row" style={{ marginBottom: 0 }}>
                  <span className="v2-form-label" style={{ marginBottom: 0 }}>
                    切换节点或关闭时断开旧连接
                  </span>
                  <Tooltip content="开启后可让应用立即走新节点，避免复用旧 TCP 连接。">
                    <IconInfoCircle size="small" className="v2-help-icon" />
                  </Tooltip>
                </div>
                <Switch
                  size="small"
                  checked={resetOnChange}
                  onChange={(checked) => setResetOnChange(checked)}
                />
              </div>

              <div className="v2-adv-item">
                <div className="v2-form-label">出站网卡</div>
                <Select
                  size="small"
                  style={{ width: '100%' }}
                  value={iface}
                  onChange={(v) => setIface(String(v ?? ''))}
                  optionList={[
                    { value: '', label: '系统默认网卡' },
                    ...interfaces.map((i) => ({ value: i.guid, label: i.friendly_name })),
                  ]}
                />
              </div>
            </div>
          </Collapsible>
        </div>

        {error && (
          <Typography.Text type="danger" size="small">
            {error}
          </Typography.Text>
        )}
      </div>
    </Modal>
  );
}
