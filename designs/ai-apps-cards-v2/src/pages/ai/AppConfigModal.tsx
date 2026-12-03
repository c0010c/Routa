import { useId, useMemo, useRef, useState } from 'react';
import {
  Button,
  Collapsible,
  Input,
  Modal,
  Popconfirm,
  Radio,
  RadioGroup,
  Select,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconFolderOpen,
  IconInfoCircle,
  IconPlus,
  IconRefresh,
} from '@douyinfe/semi-icons';
import { useRouta } from '../../store/RoutaStore';
import type { AiAppItem, AppConfigDraft, FaultPolicy, NodeRef, ProcessRule } from '../../types/routa';
import { fileName, nodeLabel, ruleLabel } from '../../lib/refs';
import { AiAppIcon } from '../../components/AiAppIcons';
import { NodePickerModal } from '../../components/NodePickerModal';
import { getWindowBodyContainer, PickerTrigger } from '../../components/Primitives';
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

function HelpTip({ label, content }: { label: string; content: string }) {
  return (
    <Tooltip content={content}>
      <button type="button" className="v3-help-btn" aria-label={`${label}说明`}>
        <IconInfoCircle size="small" />
      </button>
    </Tooltip>
  );
}

interface FieldErrors {
  name?: string;
  processes?: string;
  testUrl?: string;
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
    subscriptions,
    manualNodes,
    saveAppConfig,
    resetBuiltinApp,
  } = useRouta();

  const uid = useId();
  const nameId = `${uid}-name`;
  const pathId = `${uid}-path`;
  const procId = `${uid}-proc`;
  const urlId = `${uid}-url`;

  const nameRef = useRef<HTMLInputElement>(null);
  const procRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const advEndRef = useRef<HTMLDivElement>(null);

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
  const [node, setNode] = useState<NodeRef | null>(() =>
    editingApp ? editingApp.node : fromRule?.node ?? null,
  );
  const [enableNow, setEnableNow] = useState<boolean>(() =>
    editingApp ? editingApp.enabled : Boolean(fromRule ? fromRule.user_enabled && fromRule.node : false),
  );
  const [pickingNode, setPickingNode] = useState(false);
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
  const [errors, setErrors] = useState<FieldErrors>({});
  const [sampleIdx, setSampleIdx] = useState(0);

  const importableRules = useMemo(
    () => processRules.filter((r) => !r.ai_app),
    [processRules],
  );

  const activeSourceRule = useMemo(
    () => (sourceRuleId ? processRules.find((r) => r.id === sourceRuleId) ?? fromRule ?? null : null),
    [fromRule, processRules, sourceRuleId],
  );

  const hasPathDowngrade = useMemo(
    () => Boolean(activeSourceRule?.processes.some((p) => p.kind === 'Path')),
    [activeSourceRule],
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
    setErrors((prev) => ({ ...prev, processes: undefined }));
  };

  const handleImportRule = (ruleId: string) => {
    if (!ruleId) {
      // Cleanly reset imported draft fields so clearing never leaves conflicting processes behind (P0-3)
      setSourceRuleId(null);
      setName('');
      setProcesses([]);
      setLaunchPath('');
      setNode(null);
      setEnableNow(false);
      setOnFault('Block');
      setResetOnChange(true);
      setIface('');
      setErrors({});
      return;
    }
    const r = importableRules.find((x) => x.id === ruleId);
    if (!r) return;
    setSourceRuleId(r.id);
    setName(ruleLabel(r));
    setProcesses(Array.from(new Set(r.processes.map((p) => fileName(p.value)))));
    setLaunchPath(inferLaunchPathFromRule(r));
    setNode(r.node);
    setEnableNow(Boolean(r.user_enabled && r.node));
    setOnFault(r.on_fault);
    setResetOnChange(r.reset_on_change);
    setIface(r.interface ?? '');
    setErrors({});
  };

  const handleBrowseMockExe = () => {
    const chosen = SAMPLE_EXE_PATHS[sampleIdx % SAMPLE_EXE_PATHS.length];
    setSampleIdx((i) => i + 1);
    setLaunchPath(chosen);
    const exeName = fileName(chosen);
    if (!name.trim()) {
      setName(exeName.replace(/\.exe$/i, ''));
      setErrors((prev) => ({ ...prev, name: undefined }));
    }
    if (!processes.some((p) => p.toLowerCase() === exeName.toLowerCase())) {
      setProcesses((prev) => [...prev, exeName]);
      setErrors((prev) => ({ ...prev, processes: undefined }));
    }
  };

  const handleToggleAdvanced = () => {
    setAdvancedOpen((prev) => {
      const next = !prev;
      if (next) {
        setTimeout(() => {
          advEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }, 190);
      }
      return next;
    });
  };

  const handleSubmit = () => {
    const nextErrors: FieldErrors = {};
    // If user typed a process name in input box without pressing Enter/+添加, auto-commit it thoughtfully
    let finalProcesses = processes;
    if (procInput.trim()) {
      const clean = fileName(procInput.trim());
      if (clean) {
        const normalized = clean.toLowerCase().endsWith('.exe') ? clean : `${clean}.exe`;
        if (!processes.some((p) => p.toLowerCase() === normalized.toLowerCase())) {
          finalProcesses = [...processes, normalized];
          setProcesses(finalProcesses);
        }
        setProcInput('');
      }
    }

    if (!name.trim()) {
      nextErrors.name = '请填写应用名称';
    }
    if (finalProcesses.length === 0) {
      nextErrors.processes = '请至少添加一个关联进程（.exe）';
    }
    if (testUrl.trim() && !/^https:\/\/.+\..+/.test(testUrl.trim())) {
      nextErrors.testUrl = '须为有效的 https:// 地址，或留空使用全局默认';
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      const targetEl = nextErrors.name
        ? nameRef.current
        : nextErrors.processes
          ? procRef.current
          : urlRef.current;
      targetEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetEl?.focus();
      return;
    }

    const draft: AppConfigDraft = {
      name: name.trim(),
      accent_color: accentColor,
      launch_path: launchPath.trim(),
      processes: finalProcesses,
      test_url: testUrl.trim(),
      on_fault: onFault,
      reset_on_change: resetOnChange,
      interface: iface || null,
      node: isEdit ? editingApp?.node ?? null : node,
      enabled: isEdit ? editingApp?.enabled ?? false : Boolean(node && enableNow),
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
    <>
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
                <Popconfirm
                  title={`确定将「${editingApp.name}」恢复为预置默认配置吗？`}
                  content="自定义的启动程序、关联进程与测速地址将被还原。"
                  okText="恢复默认"
                  cancelText="取消"
                  onConfirm={() => {
                    resetBuiltinApp(editingApp.id);
                    onCancel();
                  }}
                >
                  <Button theme="borderless" type="tertiary" icon={<IconRefresh size="small" />}>
                    恢复默认
                  </Button>
                </Popconfirm>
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
        <div className="v3-modal-form">
          {/* Quick import from Process Routing when creating new app */}
          {!isEdit && !fromRule && importableRules.length > 0 && (
            <div className="v3-import-bar">
              <span className="v3-import-label">从进程分流转换</span>
              <Select
                size="small"
                aria-label="从进程分流选择规则转换"
                placeholder="选择现有规则一键转为应用（可选）"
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

          {activeSourceRule && !isEdit && (
            <div className={`v3-convert-banner ${hasPathDowngrade ? 'warn' : ''}`}>
              <div>
                确认后将从「进程分流」移出规则「{ruleLabel(activeSourceRule)}」，不会产生重复冲突。
              </div>
              {hasPathDowngrade && (
                <div className="v3-convert-warn-line">
                  <IconAlertTriangle size="small" style={{ flexShrink: 0, marginTop: 2 }} />
                  <span>原规则含指定路径程序，转为应用后将按同名 .exe 在所有位置生效。</span>
                </div>
              )}
            </div>
          )}

          {/* Name + Icon Preview + Accent Color (Accent Color only for custom apps so builtin brand icons stay truthful) */}
          <div className="v3-form-row-head">
            <div
              className="v3-icon-preview"
              style={{
                boxShadow: `0 6px 16px rgba(${brandOf({
                  id: editingApp?.id ?? 'custom',
                  accent_color: isBuiltinEdit ? editingApp?.accent_color : accentColor,
                }).rgb}, 0.22)`,
              }}
            >
              <AiAppIcon
                id={editingApp?.id ?? 'custom-preview'}
                name={name || 'App'}
                accentColor={accentColor}
                size={46}
              />
            </div>
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              <div>
                <label htmlFor={nameId} className="v3-form-label">
                  应用名称
                </label>
                <Input
                  id={nameId}
                  name="app_name"
                  ref={nameRef}
                  validateStatus={errors.name ? 'error' : 'default'}
                  placeholder="例如：Telegram、Kiro、开发工具"
                  value={name}
                  onChange={(v) => {
                    setName(v);
                    if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
                  }}
                />
                {errors.name && <div className="v3-field-error">{errors.name}</div>}
              </div>

              {!isBuiltinEdit && (
                <div className="v3-swatch-bar">
                  <span className="v3-swatch-label">微光色</span>
                  <div className="v3-swatch-row" role="group" aria-label="微光色选择">
                    {ACCENT_PRESETS.map((c) => {
                      const active = accentColor.toLowerCase() === c.hex.toLowerCase();
                      return (
                        <button
                          key={c.hex}
                          type="button"
                          title={c.name}
                          aria-label={`微光色：${c.name}`}
                          aria-pressed={active}
                          className={`v3-swatch-hit ${active ? 'active' : ''}`}
                          onClick={() => setAccentColor(c.hex)}
                        >
                          <span className="v3-swatch-dot" style={{ background: c.hex }} />
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Processes (Required core field placed prominently) */}
          <div className="v3-form-block">
            <div className="v3-form-label-row">
              <label htmlFor={procId} className="v3-form-label">
                关联进程
              </label>
              <HelpTip
                label="关联进程"
                content="这些进程的网络连接将走该应用的出口节点；输入纯程序名可自动补全 .exe。"
              />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Input
                id={procId}
                name="process_input"
                ref={procRef}
                validateStatus={errors.processes ? 'error' : 'default'}
                placeholder="输入进程名回车添加，如 Telegram.exe"
                value={procInput}
                onChange={(v) => {
                  setProcInput(v);
                  if (errors.processes) setErrors((prev) => ({ ...prev, processes: undefined }));
                }}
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
            {errors.processes && <div className="v3-field-error">{errors.processes}</div>}

            {processes.length > 0 && (
              <div className="v3-proc-tags">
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

            <div className="v3-quick-procs">
              <span className="v3-quick-procs-label">运行中：</span>
              {runningProcesses.slice(0, 5).map((rp) => {
                const added = processes.some((p) => p.toLowerCase() === rp.name.toLowerCase());
                return (
                  <button
                    key={rp.pid}
                    type="button"
                    disabled={added}
                    className={`v3-quick-proc-chip ${added ? 'added' : ''}`}
                    onClick={() => addProcess(rp.name)}
                  >
                    {added ? '✓ ' : '+ '}
                    {rp.name}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Launch program path (optional) */}
          <div className="v3-form-block">
            <div className="v3-form-label-row">
              <label htmlFor={pathId} className="v3-form-label">
                启动程序（可选）
              </label>
              <HelpTip
                label="启动程序"
                content="绑定 .exe 路径后可在卡片上一键启动或切到前台；留空则仅作为分流卡片使用。"
              />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Input
                id={pathId}
                name="launch_path"
                placeholder="例如：C:\Users\...\App.exe，留空则仅作分流卡"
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

          {/* Outbound node (when creating) + Test URL compact two-col or full-width */}
          {!isEdit ? (
            <div className="v3-two-col">
              <div className="v3-form-block">
                <div className="v3-form-label-row" style={{ justifyContent: 'space-between' }}>
                  <span className="v3-form-label">出口节点（可选）</span>
                  {node && (
                    <label className="v3-enable-inline">
                      <span>立即开启</span>
                      <Switch
                        size="small"
                        aria-label="创建后立即开启代理"
                        checked={enableNow}
                        onChange={setEnableNow}
                      />
                    </label>
                  )}
                </div>
                <PickerTrigger
                  label={node ? nodeLabel(subscriptions, manualNodes, node) : '选择出口节点'}
                  placeholder="暂不选择（直连）"
                  hasValue={!!node}
                  ariaLabel="选择新应用的出口节点"
                  onClick={() => setPickingNode(true)}
                />
              </div>

              <div className="v3-form-block">
                <div className="v3-form-label-row">
                  <label htmlFor={urlId} className="v3-form-label">
                    测速地址（可选）
                  </label>
                  <HelpTip
                    label="测速地址"
                    content="填该应用自身服务地址可反映节点是否被目标服务封锁；留空用全局默认。"
                  />
                </div>
                <Input
                  id={urlId}
                  name="test_url"
                  ref={urlRef}
                  validateStatus={errors.testUrl ? 'error' : 'default'}
                  placeholder="https://...（默认全局）"
                  value={testUrl}
                  showClear
                  onChange={(v) => {
                    setTestUrl(v);
                    if (errors.testUrl) setErrors((prev) => ({ ...prev, testUrl: undefined }));
                  }}
                />
                {errors.testUrl && <div className="v3-field-error">{errors.testUrl}</div>}
              </div>
            </div>
          ) : (
            <div className="v3-form-block">
              <div className="v3-form-label-row">
                <label htmlFor={urlId} className="v3-form-label">
                  测速地址（可选）
                </label>
                <HelpTip
                  label="测速地址"
                  content="使用该应用自身的服务地址测延迟，能准确反映节点是否被该服务封锁；留空使用全局默认。"
                />
              </div>
              <Input
                id={urlId}
                name="test_url"
                ref={urlRef}
                validateStatus={errors.testUrl ? 'error' : 'default'}
                placeholder="例如：https://claude.ai（留空使用全局默认）"
                value={testUrl}
                showClear
                onChange={(v) => {
                  setTestUrl(v);
                  if (errors.testUrl) setErrors((prev) => ({ ...prev, testUrl: undefined }));
                }}
              />
              {errors.testUrl && <div className="v3-field-error">{errors.testUrl}</div>}
            </div>
          )}

          {/* Collapsible Advanced Settings with auto-scroll into view */}
          <div className="v3-adv-box">
            <button
              type="button"
              aria-expanded={advancedOpen}
              className="v3-adv-toggle"
              onClick={handleToggleAdvanced}
            >
              {advancedOpen ? <IconChevronDown size="small" /> : <IconChevronRight size="small" />}
              <span>高级选项</span>
              <span className="v3-adv-summary">
                {onFault === 'Block' ? '故障阻断' : '故障直连'}
                {resetOnChange ? ' · 切换断连' : ''}
              </span>
            </button>
            <Collapsible isOpen={advancedOpen}>
              <div className="v3-adv-body">
                <div className="v3-adv-item">
                  <div className="v3-form-label-row">
                    <span className="v3-form-label">代理不可用时</span>
                    <HelpTip
                      label="代理不可用策略"
                      content="选阻断可防止内核停止或异常时应用裸连泄露真实 IP。"
                    />
                  </div>
                  <RadioGroup
                    type="button"
                    buttonSize="small"
                    aria-label="代理不可用时策略"
                    value={onFault}
                    onChange={(e) => setOnFault(e.target.value as FaultPolicy)}
                  >
                    <Radio value="Block">阻断联网（推荐）</Radio>
                    <Radio value="Direct">回退直连</Radio>
                  </RadioGroup>
                </div>

                <div className="v3-adv-item-inline">
                  <div className="v3-form-label-row">
                    <span className="v3-form-label">切换节点或关闭时断开旧连接</span>
                    <HelpTip
                      label="断开旧连接"
                      content="开启后可让应用立即切换至新节点，避免复用旧 TCP 长连接。"
                    />
                  </div>
                  <Switch
                    size="small"
                    aria-label="切换节点或关闭时断开旧连接"
                    checked={resetOnChange}
                    onChange={(checked) => setResetOnChange(checked)}
                  />
                </div>

                <div className="v3-adv-item" ref={advEndRef}>
                  <span className="v3-form-label">出站网卡</span>
                  <Select
                    size="small"
                    aria-label="出站网卡"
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
        </div>
      </Modal>

      {pickingNode && (
        <NodePickerModal
          visible
          nested
          title={`选择节点 · ${name.trim() || '新应用'}`}
          value={node}
          onCancel={() => setPickingNode(false)}
          onPick={(picked) => {
            setNode(picked);
            setEnableNow(true);
            setPickingNode(false);
          }}
        />
      )}
    </>
  );
}
