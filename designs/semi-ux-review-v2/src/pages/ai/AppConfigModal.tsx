import { useId, useMemo, useRef, useState } from 'react';
import {
  Button,
  Checkbox,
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
import { fileName, isNodeValid, nodeLabel, ruleLabel } from '../../lib/refs';
import { AiAppIcon } from '../../components/AiAppIcons';
import { DiffBadge } from '../../components/DiffAnnotations';
import { NodePickerModal } from '../../components/NodePickerModal';
import { getWindowBodyContainer, PickerTrigger } from '../../components/Primitives';
import { ACCENT_PRESETS, brandOf } from './shared';
import './ai-cards.css';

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

function HelpTip({ content, label }: { content: string; label: string }) {
  return (
    <Tooltip content={content}>
      <button type="button" className="v2-help-btn" aria-label={label}>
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
  const isEdit = Boolean(editingApp);
  const isBuiltinEdit = Boolean(editingApp && editingApp.source !== 'custom');

  const nameRef = useRef<HTMLInputElement>(null);
  const procRef = useRef<HTMLInputElement>(null);
  const testUrlRef = useRef<HTMLInputElement>(null);
  const advRef = useRef<HTMLDivElement>(null);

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
  const [pickedNode, setPickedNode] = useState<NodeRef | null>(() => fromRule?.node ?? null);
  const [enableNow, setEnableNow] = useState<boolean>(() => Boolean(fromRule?.user_enabled && fromRule?.node));
  const [pickingNode, setPickingNode] = useState(false);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [confirmReset, setConfirmReset] = useState(false);
  const [sampleIdx, setSampleIdx] = useState(0);

  const importableRules = useMemo(
    () => processRules.filter((r) => !r.ai_app),
    [processRules],
  );

  const activeSourceRule = useMemo(
    () => (sourceRuleId ? processRules.find((r) => r.id === sourceRuleId) ?? fromRule ?? null : fromRule ?? null),
    [sourceRuleId, processRules, fromRule],
  );
  const hasPathRuleDowngrade = Boolean(activeSourceRule?.processes.some((p) => p.kind === 'Path'));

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
    setErrors((e) => ({ ...e, processes: undefined }));
  };

  const handleImportRule = (ruleId: string) => {
    if (!ruleId) {
      setSourceRuleId(null);
      setName('');
      setProcesses([]);
      setLaunchPath('');
      setOnFault('Block');
      setResetOnChange(true);
      setIface('');
      setPickedNode(null);
      setEnableNow(false);
      setErrors({});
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
    setPickedNode(r.node);
    setEnableNow(Boolean(r.user_enabled && r.node));
    setErrors({});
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
    setErrors((e) => ({ ...e, name: undefined, processes: undefined }));
  };

  const toggleAdvanced = () => {
    const next = !advancedOpen;
    setAdvancedOpen(next);
    if (next) {
      setTimeout(() => {
        advRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      }, 180);
    }
  };

  const handleSubmit = () => {
    const nextErrors: FieldErrors = {};
    if (!name.trim()) nextErrors.name = '请填写应用名称';
    if (processes.length === 0) nextErrors.processes = '请至少添加一个关联进程（.exe）';
    if (testUrl.trim() && !/^https:\/\/.+\..+/.test(testUrl.trim())) {
      nextErrors.testUrl = '测速地址须为有效的 https:// 链接，或留空';
    }

    if (nextErrors.name || nextErrors.processes || nextErrors.testUrl) {
      setErrors(nextErrors);
      const target = nextErrors.name
        ? nameRef.current
        : nextErrors.processes
          ? procRef.current
          : testUrlRef.current;
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target?.focus();
      return;
    }

    const draft: AppConfigDraft = {
      name: name.trim(),
      accent_color: accentColor,
      launch_path: launchPath.trim(),
      processes,
      test_url: testUrl.trim(),
      on_fault: onFault,
      reset_on_change: resetOnChange,
      interface: iface || null,
      node: !isEdit ? pickedNode : undefined,
      enabled: !isEdit ? Boolean(enableNow && pickedNode) : undefined,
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

  const nodeText = pickedNode ? nodeLabel(subscriptions, manualNodes, pickedNode) : '';
  const nodeValid = isNodeValid(subscriptions, manualNodes, pickedNode);

  return (
    <>
      <Modal
        visible={visible}
        title={
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span>{title}</span>
            <DiffBadge id={2} position="bottomLeft" />
            <DiffBadge id={11} position="bottomLeft" />
          </div>
        }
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
                  onClick={() => setConfirmReset(true)}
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
          {!isEdit && !fromRule && importableRules.length > 0 && (
            <div className="v2-import-bar">
              <label htmlFor={`${uid}-import`} className="v2-import-label">
                从进程分流转换
              </label>
              <Select
                id={`${uid}-import`}
                size="small"
                placeholder="选择现有规则一键导入（可选）"
                showClear
                value={sourceRuleId ?? undefined}
                onChange={(v) => handleImportRule(v ? String(v) : '')}
                style={{ flex: 1 }}
                optionList={importableRules.map((r) => ({
                  value: r.id,
                  label: `${ruleLabel(r)}（${r.processes.length} 个进程）`,
                }))}
              />
            </div>
          )}

          {(fromRule || hasPathRuleDowngrade) && (
            <div>
              {fromRule && (
                <div className="v2-convert-banner">
                  确认后将从「进程分流」移出规则「{ruleLabel(fromRule)}」，并保留已选节点与开关状态。
                </div>
              )}
              {hasPathRuleDowngrade && (
                <div className="v2-convert-warn">
                  <IconAlertTriangle size="small" style={{ flexShrink: 0, marginTop: 1 }} />
                  <span>原规则含指定路径程序，转为应用后将按同名 .exe 在所有位置生效。</span>
                </div>
              )}
            </div>
          )}

          <div className="v2-form-row-head">
            <div
              className="v2-icon-preview"
              style={{
                boxShadow: `0 6px 16px rgba(${brandOf({ id: editingApp?.id ?? 'custom', accent_color: accentColor }).rgb}, 0.24)`,
              }}
            >
              <AiAppIcon
                id={editingApp?.id ?? 'custom-preview'}
                name={name || 'App'}
                accentColor={accentColor}
                size={46}
              />
            </div>
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="v2-form-block">
                <label htmlFor={`${uid}-name`} className="v2-form-label">
                  应用名称
                </label>
                <Input
                  ref={nameRef}
                  id={`${uid}-name`}
                  name="app-name"
                  size="small"
                  placeholder="例如：Telegram、Kiro、Cherry Studio"
                  value={name}
                  validateStatus={errors.name ? 'error' : 'default'}
                  onChange={(v) => {
                    setName(v);
                    if (errors.name) setErrors((e) => ({ ...e, name: undefined }));
                  }}
                />
                {errors.name && <span className="v2-field-error">{errors.name}</span>}
              </div>

              {!isBuiltinEdit && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="v2-form-label">微光色</span>
                  <div className="v2-swatch-row" role="group" aria-label="选择卡片微光色">
                    {ACCENT_PRESETS.map((c) => {
                      const active = accentColor.toLowerCase() === c.hex.toLowerCase();
                      return (
                        <button
                          key={c.hex}
                          type="button"
                          title={c.name}
                          aria-label={`微光色 ${c.name}`}
                          aria-pressed={active}
                          className={`v2-swatch-hit ${active ? 'active' : ''}`}
                          onClick={() => setAccentColor(c.hex)}
                        >
                          <span className="v2-swatch-dot" style={{ background: c.hex }} />
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="v2-form-block">
            <div className="v2-form-label-row">
              <label htmlFor={`${uid}-launch`} className="v2-form-label">
                启动程序（可选）
              </label>
              <HelpTip
                label="启动程序说明"
                content="填写 .exe 路径后可在卡片上一键启动或切到前台；留空则仅作为代理开关卡使用。"
              />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Input
                id={`${uid}-launch`}
                name="launch-path"
                size="small"
                placeholder="例如：C:\Program Files\App\App.exe"
                value={launchPath}
                showClear
                onChange={(v) => setLaunchPath(v)}
                style={{ flex: 1 }}
              />
              <Button
                size="small"
                className="routa-btn-neutral"
                icon={<IconFolderOpen size="small" />}
                onClick={handleBrowseMockExe}
              >
                选择程序
              </Button>
            </div>
          </div>

          <div className="v2-form-block">
            <div className="v2-form-label-row">
              <label htmlFor={`${uid}-proc`} className="v2-form-label">
                关联进程
              </label>
              <HelpTip
                label="关联进程说明"
                content="这些进程的网络连接将通过该应用的出口节点转发，仅需填写 .exe 进程名。"
              />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Input
                ref={procRef}
                id={`${uid}-proc`}
                name="process-name"
                size="small"
                placeholder="输入进程名回车添加，如 Telegram.exe"
                value={procInput}
                validateStatus={errors.processes ? 'error' : 'default'}
                onChange={(v) => {
                  setProcInput(v);
                  if (errors.processes) setErrors((e) => ({ ...e, processes: undefined }));
                }}
                onEnterPress={() => addProcess(procInput)}
                style={{ flex: 1 }}
              />
              <Button
                size="small"
                className="routa-btn-neutral"
                icon={<IconPlus size="small" />}
                disabled={!procInput.trim()}
                onClick={() => addProcess(procInput)}
              >
                添加
              </Button>
            </div>
            {errors.processes && <span className="v2-field-error">{errors.processes}</span>}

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

            <div className="v2-quick-procs">
              <span className="v2-quick-procs-label">运行中：</span>
              {runningProcesses.slice(0, 3).map((rp) => {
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

          {!isEdit && (
            <div className="v2-form-block">
              <div className="v2-form-label-row">
                <label htmlFor={`${uid}-node`} className="v2-form-label">
                  出口节点（可选）
                </label>
                <HelpTip
                  label="出口节点说明"
                  content="创建时可直接绑定节点并启用代理，也可留空稍后在卡片上选择。"
                />
              </div>
              <div className="v2-node-setup-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <PickerTrigger
                    label={nodeText}
                    placeholder="暂不指定（稍后选择）"
                    hasValue={!!pickedNode}
                    error={!!pickedNode && !nodeValid}
                    ariaLabel="选择初始出口节点"
                    onClick={() => setPickingNode(true)}
                  />
                </div>
                {pickedNode ? (
                  <Checkbox
                    id={`${uid}-enable-now`}
                    checked={enableNow}
                    onChange={(e) => setEnableNow(Boolean(e.target.checked))}
                  >
                    立即开启代理
                  </Checkbox>
                ) : (
                  <Tooltip content="请先选择出口节点">
                    <span style={{ display: 'inline-flex', cursor: 'not-allowed' }}>
                      <Checkbox id={`${uid}-enable-now`} checked={false} disabled>
                        立即开启代理
                      </Checkbox>
                    </span>
                  </Tooltip>
                )}
              </div>
            </div>
          )}

          <div className="v2-form-block">
            <div className="v2-form-label-row">
              <label htmlFor={`${uid}-testurl`} className="v2-form-label">
                测速地址（可选）
              </label>
              <HelpTip
                label="测速地址说明"
                content="使用该应用自己的服务地址测延迟，能准确反映节点是否可用；留空则使用全局测速地址。"
              />
            </div>
            <Input
              ref={testUrlRef}
              id={`${uid}-testurl`}
              name="test-url"
              size="small"
              placeholder="例如：https://claude.ai"
              value={testUrl}
              showClear
              validateStatus={errors.testUrl ? 'error' : 'default'}
              onChange={(v) => {
                setTestUrl(v);
                if (errors.testUrl) setErrors((e) => ({ ...e, testUrl: undefined }));
              }}
            />
            {errors.testUrl && <span className="v2-field-error">{errors.testUrl}</span>}
          </div>

          <div className="v2-adv-box" ref={advRef}>
            <button
              type="button"
              className="v2-adv-toggle"
              aria-expanded={advancedOpen}
              onClick={toggleAdvanced}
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
                    <HelpTip
                      label="故障策略说明"
                      content="选阻断可防止内核停止或异常时应用裸连泄露真实 IP。"
                    />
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
                  <div className="v2-form-label-row">
                    <label htmlFor={`${uid}-reset-conn`} className="v2-form-label">
                      切换节点或关闭时断开旧连接
                    </label>
                    <HelpTip
                      label="断开旧连接说明"
                      content="开启后可让应用立即走新节点，避免复用旧 TCP 连接。"
                    />
                  </div>
                  <Switch
                    id={`${uid}-reset-conn`}
                    size="small"
                    checked={resetOnChange}
                    onChange={(checked) => setResetOnChange(checked)}
                  />
                </div>

                <div className="v2-adv-item">
                  <label htmlFor={`${uid}-iface`} className="v2-form-label">
                    出站网卡
                  </label>
                  <Select
                    id={`${uid}-iface`}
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
        </div>
      </Modal>

      {pickingNode && (
        <NodePickerModal
          visible
          nested
          title="选择初始出口节点"
          value={pickedNode}
          onCancel={() => setPickingNode(false)}
          onPick={(node) => {
            setPickedNode(node);
            setEnableNow(true);
            setPickingNode(false);
          }}
        />
      )}

      {confirmReset && editingApp && (
        <Modal
          visible
          title={`恢复默认 · ${editingApp.name}`}
          width={420}
          className="routa-fixed-modal routa-nested-modal"
          getPopupContainer={getWindowBodyContainer}
          onCancel={() => setConfirmReset(false)}
          footer={
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button className="routa-btn-neutral" onClick={() => setConfirmReset(false)}>
                取消
              </Button>
              <Button
                theme="solid"
                type="primary"
                onClick={() => {
                  resetBuiltinApp(editingApp.id);
                  setConfirmReset(false);
                  onCancel();
                }}
              >
                确认恢复
              </Button>
            </div>
          }
        >
          <Typography.Text style={{ lineHeight: 1.6 }}>
            将还原「{editingApp.name}」的名称、启动程序、关联进程、测速地址及高级选项为内置默认值，已选出口节点与代理开关状态会保留。
          </Typography.Text>
        </Modal>
      )}
    </>
  );
}
