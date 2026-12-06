import { useId, useMemo, useRef, useState } from "react";
import {
  Button,
  Checkbox,
  Dropdown,
  Input,
  Modal,
  Toast,
  Typography,
} from "@douyinfe/semi-ui-19";
import { IconChevronDown, IconFolderOpen, IconRefresh } from "@douyinfe/semi-icons";
import { useQueryClient } from "@tanstack/react-query";
import {
  commands,
  type AppConfigDraft,
  type AppView,
  type FaultPolicy,
  type NodeRef,
  type ProcessEntry,
  type ProcessRule,
} from "../../bindings";
import { errorMessage, useModel, useStatus } from "../../api/client";
import { useProcRouteStatus } from "../../api/procroute";
import {
  entryError,
  entryFromString,
  fileName,
  isWindowsPlatform,
  ruleLabel,
  ruleNode,
} from "../../lib/processRule";
import { expandMembers, nodeLabel } from "../../lib/refs";
import { AppIcon } from "../../components/AppIcons";
import { NodePickerModal } from "../../components/NodePickerModal";
import { InlineAlert, modalFixedProps, PickerTrigger } from "../../components/Primitives";
import {
  FormFieldLabel,
  normalizeProcessInput,
  ProcessEntriesField,
  RoutingAdvancedSection,
} from "../../components/RoutingFormParts";

function inferLaunchPathFromRule(rule: ProcessRule): string {
  const pathEntry = rule.processes.find((p) => p.kind === "Path");
  if (pathEntry) return pathEntry.value;
  if (rule.learned.length > 0) return rule.learned[0];
  return "";
}

interface FieldErrors {
  name?: string;
  processes?: string;
  submit?: string;
}

export function AppConfigModal({
  visible,
  editingApp,
  fromRule,
  onCancel,
  onSaved,
}: {
  visible: boolean;
  editingApp?: AppView | null;
  fromRule?: ProcessRule | null;
  onCancel: () => void;
  onSaved?: (
    appId: string,
    convertedFromRule?: boolean,
    preselectedNode?: NodeRef | null,
    enabledNow?: boolean,
  ) => void;
}) {
  const qc = useQueryClient();
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: procStatus } = useProcRouteStatus();
  const supportsBlock = !!procStatus && procStatus.guard_state !== "Unsupported";

  const uid = useId();
  const isEdit = Boolean(editingApp);
  const isBuiltinEdit = Boolean(editingApp && editingApp.source !== "custom");
  const isWin = isWindowsPlatform();

  const nameRef = useRef<HTMLInputElement>(null);
  const procRef = useRef<HTMLInputElement>(null);

  const [sourceRuleId, setSourceRuleId] = useState<string | null>(fromRule?.id ?? null);
  const [name, setName] = useState(() =>
    editingApp ? editingApp.name : fromRule ? ruleLabel(fromRule) : "",
  );
  const [launchPath, setLaunchPath] = useState(() =>
    editingApp
      ? (editingApp.launch_path ?? "")
      : fromRule
        ? inferLaunchPathFromRule(fromRule)
        : "",
  );
  const [pickedIcon, setPickedIcon] = useState<string | undefined>(undefined);
  const [entries, setEntries] = useState<ProcessEntry[]>(() => {
    if (editingApp) return editingApp.processes.map(entryFromString);
    if (fromRule) return [...fromRule.processes];
    return [];
  });
  const [procInput, setProcInput] = useState("");
  const [onFault, setOnFault] = useState<FaultPolicy>(
    () => editingApp?.on_fault ?? fromRule?.on_fault ?? "Direct",
  );
  const [resetOnChange, setResetOnChange] = useState<boolean>(
    () => editingApp?.reset_on_change ?? fromRule?.reset_on_change ?? true,
  );
  const [iface, setIface] = useState<string>(
    () => editingApp?.interface ?? fromRule?.interface ?? "",
  );
  const [pickedNode, setPickedNode] = useState<NodeRef | null>(
    () => editingApp?.node ?? ruleNode(fromRule),
  );
  const target: AppConfigDraft["target"] = pickedNode ? { Node: pickedNode } : null;
  const [enableNow, setEnableNow] = useState<boolean>(() =>
    Boolean(fromRule ? fromRule.user_enabled && ruleNode(fromRule) : true),
  );
  const [pickingNode, setPickingNode] = useState(false);
  const [pickingExe, setPickingExe] = useState(false);
  const [saving, setSaving] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [confirmReset, setConfirmReset] = useState(false);

  const processRules = model?.process_routing.rules ?? [];
  const importableRules = useMemo(
    () => processRules.filter((r) => !r.app_id),
    [processRules],
  );
  const otherRules = useMemo(
    () =>
      processRules.filter(
        (r) => r.id !== sourceRuleId && (!editingApp || r.app_id !== editingApp.id),
      ),
    [processRules, sourceRuleId, editingApp],
  );

  const handleImportRule = (ruleId: string) => {
    const r = importableRules.find((x) => x.id === ruleId);
    if (!r) return;
    setSourceRuleId(r.id);
    setName(ruleLabel(r));
    setEntries([...r.processes]);
    setLaunchPath(inferLaunchPathFromRule(r));
    setOnFault(r.on_fault);
    setResetOnChange(r.reset_on_change);
    setIface(r.interface ?? "");
    const rn = ruleNode(r);
    setPickedNode(rn);
    setEnableNow(Boolean(r.user_enabled && rn));
    setErrors({});
  };

  const handleBrowseExe = async () => {
    if (typeof commands.pickExeFile !== "function") return;
    setPickingExe(true);
    try {
      const res = await commands.pickExeFile();
      if (res.status === "error") {
        setErrors((e) => ({ ...e, submit: res.error }));
        return;
      }
      if (res.data) {
        setLaunchPath(res.data.path);
        if (res.data.icon) setPickedIcon(res.data.icon);
        const exeName = fileName(res.data.name || res.data.path);
        if (!name.trim() && exeName) {
          setName(exeName.replace(/\.exe$/i, ""));
        }
        if (
          exeName &&
          !entries.some(
            (p) =>
              p.value.toLowerCase() === exeName.toLowerCase() ||
              p.value.toLowerCase() === res.data!.path.toLowerCase(),
          )
        ) {
          setEntries((prev) => [...prev, { kind: "Name", value: exeName }]);
        }
        setErrors((e) => ({ ...e, name: undefined, processes: undefined, submit: undefined }));
      }
    } finally {
      setPickingExe(false);
    }
  };

  const handleSubmit = async () => {
    // 提交前自动收口输入框里尚未按回车的进程文本，避免静默丢弃
    let finalEntries = entries;
    if (procInput.trim()) {
      const pending = normalizeProcessInput(procInput);
      if (pending) {
        const msg = entryError(pending, entries, otherRules);
        if (msg) {
          setErrors({ processes: msg });
          procRef.current?.focus();
          return;
        }
        finalEntries = [...entries, pending];
        setEntries(finalEntries);
        setProcInput("");
      }
    }

    const nextErrors: FieldErrors = {};
    if (!name.trim()) nextErrors.name = "请填写应用名称";
    if (finalEntries.length === 0) nextErrors.processes = "请至少添加一个关联进程";

    if (nextErrors.name || nextErrors.processes) {
      setErrors(nextErrors);
      const focusTarget = nextErrors.name ? nameRef.current : procRef.current;
      focusTarget?.scrollIntoView({ behavior: "smooth", block: "center" });
      focusTarget?.focus();
      return;
    }

    const convertedRuleId = !isEdit && sourceRuleId ? sourceRuleId : null;
    const draft: AppConfigDraft = {
      id: editingApp?.id ?? null,
      name: name.trim(),
      launch_path: launchPath.trim() || null,
      processes: finalEntries.map((e) => e.value),
      test_url: editingApp?.test_url?.trim() || null,
      on_fault: !supportsBlock ? "Direct" : onFault,
      target,
      keep_enabled: Boolean(target && enableNow),
      reset_on_change: resetOnChange,
      interface: iface || null,
      from_rule_id: convertedRuleId,
    };

    setSaving(true);
    setErrors({});
    try {
      const res = await commands.saveAppConfig(draft);
      if (res.status === "error") {
        setErrors({ submit: res.error });
        return;
      }
      const savedId = res.data;

      let actuallyEnabled = false;
      if (!isEdit && target && enableNow) {
        const conflicts = await commands.appConflicts(savedId);
        if (conflicts.status === "error") {
          Toast.warning({ content: conflicts.error });
        } else if (conflicts.data.length) {
          Toast.warning({ content: "已保存分流目标，请在卡片上确认移交同名进程后启用。" });
        } else {
          const result = await commands.enableApp(savedId, target);
          if (result.status === "error") Toast.warning({ content: result.error });
          else actuallyEnabled = true;
        }
      }

      await Promise.all([
        qc.invalidateQueries({ queryKey: ["apps"] }),
        qc.invalidateQueries({ queryKey: ["model"] }),
        qc.invalidateQueries({ queryKey: ["procroute"] }),
        qc.invalidateQueries({ queryKey: ["status"] }),
      ]);

      Toast.success({
        content: isEdit
          ? "应用配置已保存"
          : convertedRuleId
            ? `已转为应用「${name.trim()}」`
            : `已添加应用「${name.trim()}」`,
        duration: 1.8,
        showClose: false,
      });
      onSaved?.(savedId, Boolean(convertedRuleId), !isEdit ? pickedNode : null, actuallyEnabled);
      onCancel();
    } catch (e) {
      setErrors({ submit: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmReset = async () => {
    if (!editingApp) return;
    setSaving(true);
    try {
      const res = await commands.resetBuiltinApp(editingApp.id);
      if (res.status === "error") {
        setErrors({ submit: res.error });
        return;
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["apps"] }),
        qc.invalidateQueries({ queryKey: ["model"] }),
        qc.invalidateQueries({ queryKey: ["procroute"] }),
      ]);
      Toast.success({
        content: `已恢复「${editingApp.name}」默认配置`,
        duration: 1.6,
        showClose: false,
      });
      setConfirmReset(false);
      onCancel();
    } finally {
      setSaving(false);
    }
  };

  const titleText = isEdit
    ? `配置应用 · ${editingApp!.name}`
    : fromRule
      ? `转为应用 · ${ruleLabel(fromRule)}`
      : "添加应用";

  const modalTitle =
    !isEdit && !fromRule && importableRules.length > 0 ? (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          paddingRight: 28,
        }}
      >
        <span>{titleText}</span>
        <Dropdown
          trigger="click"
          clickToHide
          position="bottomRight"
          render={
            <Dropdown.Menu>
              {importableRules.map((r) => (
                <Dropdown.Item key={r.id} onClick={() => handleImportRule(r.id)}>
                  {`${ruleLabel(r)}（${r.processes.length} 个进程）`}
                </Dropdown.Item>
              ))}
            </Dropdown.Menu>
          }
        >
          <Button
            size="small"
            theme="borderless"
            type="primary"
            icon={<IconChevronDown size="extra-small" />}
            iconPosition="right"
            style={{ fontWeight: 500 }}
          >
            从分流规则导入
          </Button>
        </Dropdown>
      </div>
    ) : (
      titleText
    );

  const nodeText = model && pickedNode ? nodeLabel(model, pickedNode) : "";
  const nodeValid =
    !pickedNode || !model || expandMembers(model, [pickedNode]).length > 0;

  return (
    <>
      <Modal
        visible={visible}
        title={modalTitle}
        onCancel={saving ? undefined : onCancel}
        width={560}
        {...modalFixedProps("lg")}
        footer={
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <div style={{ minWidth: 0, flex: 1, textAlign: "left" }}>
              {errors.submit ? (
                <Typography.Text type="danger" size="small" role="alert">
                  {errors.submit}
                </Typography.Text>
              ) : isBuiltinEdit && editingApp?.customized ? (
                <Button
                  theme="borderless"
                  type="tertiary"
                  disabled={saving}
                  icon={<IconRefresh size="small" />}
                  onClick={() => setConfirmReset(true)}
                >
                  恢复默认
                </Button>
              ) : !isEdit ? (
                <Checkbox
                  checked={!!target && enableNow}
                  disabled={!target}
                  onChange={(e) => setEnableNow(Boolean(e.target.checked))}
                >
                  立即启用
                </Checkbox>
              ) : null}
            </div>
            <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
              <Button disabled={saving} onClick={onCancel}>
                取消
              </Button>
              <Button
                theme="solid"
                type="primary"
                loading={saving}
                disabled={!procStatus || (isEdit && editingApp?.enabled && !target)}
                onClick={() => void handleSubmit()}
              >
                {isEdit ? "保存配置" : sourceRuleId ? "转换并添加" : "添加应用"}
              </Button>
            </div>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {fromRule && (
            <div style={{ flexShrink: 0 }}>
              <InlineAlert
                type="info"
                description={`确认后将从「进程分流」移出规则「${ruleLabel(fromRule)}」，并保留已选节点与开关状态。`}
              />
            </div>
          )}

          {/* 1. 应用名称 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }}>
            <FormFieldLabel htmlFor={`${uid}-name`}>应用名称</FormFieldLabel>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div style={{ flexShrink: 0, display: "inline-flex" }}>
                <AppIcon
                  id={editingApp?.id ?? "custom-preview"}
                  name={name || "App"}
                  icon={pickedIcon ?? editingApp?.icon}
                  size={38}
                />
              </div>
              <Input
                ref={nameRef}
                id={`${uid}-name`}
                name="app-name"
                placeholder="例如：Telegram、Cursor"
                value={name}
                validateStatus={errors.name ? "error" : "default"}
                onChange={(v) => {
                  setName(v);
                  if (errors.name || errors.submit) {
                    setErrors((e) => ({ ...e, name: undefined, submit: undefined }));
                  }
                }}
                style={{ flex: 1 }}
              />
            </div>
            {errors.name && (
              <Typography.Text type="danger" size="small">
                {errors.name}
              </Typography.Text>
            )}
          </div>

          {/* 2. 启动程序 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }}>
            <FormFieldLabel
              htmlFor={`${uid}-launch`}
              tip="选程序后自动填充名称与进程，并支持从卡片直接启动或切到前台。"
              tipLabel="启动程序说明"
            >
              启动程序
            </FormFieldLabel>
            <div style={{ display: "flex", gap: 8 }}>
              <Input
                id={`${uid}-launch`}
                name="launch-path"
                placeholder={
                  isWin ? "C:\\Program Files\\App\\App.exe" : "/Applications/App.app"
                }
                value={launchPath}
                showClear
                onChange={(v) => setLaunchPath(v)}
                style={{ flex: 1 }}
              />
              {isWin && (
                <Button
                  theme="light"
                  type="tertiary"
                  loading={pickingExe}
                  icon={<IconFolderOpen size="small" />}
                  onClick={() => void handleBrowseExe()}
                  style={{ flexShrink: 0 }}
                >
                  选择程序
                </Button>
              )}
            </div>
          </div>

          {/* 3. 关联进程（与进程分流共用同一套支持路径的进程选择器） */}
          <div style={{ flexShrink: 0 }}>
            <ProcessEntriesField
              label="关联进程"
              entries={entries}
              others={otherRules}
              inputVal={procInput}
              onInputChange={setProcInput}
              inputRef={procRef}
              hasError={Boolean(errors.processes)}
              errorMessage={errors.processes}
              onClearError={() =>
                setErrors((e) => ({ ...e, processes: undefined, submit: undefined }))
              }
              onChange={(next) => {
                setEntries(next);
                if (next.length > 0 && errors.processes) {
                  setErrors((e) => ({ ...e, processes: undefined, submit: undefined }));
                }
              }}
            />
          </div>

          {/* 4. 出口节点 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }}>
            <FormFieldLabel>出口节点</FormFieldLabel>
            <PickerTrigger
              label={nodeText}
              placeholder="选择出口节点（可选）"
              hasValue={!!pickedNode}
              error={!!pickedNode && !nodeValid}
              ariaLabel="选择出口节点"
              onClick={() => setPickingNode(true)}
            />
          </div>

          {/* 5. 高级选项（默认折叠，与进程分流完全一致） */}
          <div style={{ flexShrink: 0 }}>
            <RoutingAdvancedSection
              supportsBlock={supportsBlock}
              onFault={onFault}
              onFaultChange={setOnFault}
              resetOnChange={resetOnChange}
              onResetOnChange={setResetOnChange}
              resetLabel="切换节点或关闭时断开旧连接"
              resetTip="开启后应用会立即走新节点，避免复用旧 TCP 连接。"
              iface={iface}
              onIfaceChange={setIface}
              interfaces={status?.interfaces ?? []}
              open={advancedOpen}
              onToggle={() => setAdvancedOpen((v) => !v)}
            />
          </div>
        </div>
      </Modal>

      {pickingNode && (
        <NodePickerModal
          visible
          nested
          title="选择出口节点"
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
          {...modalFixedProps("delete")}
          onCancel={saving ? undefined : () => setConfirmReset(false)}
          footer={
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button disabled={saving} onClick={() => setConfirmReset(false)}>
                取消
              </Button>
              <Button
                theme="solid"
                type="primary"
                loading={saving}
                onClick={() => void handleConfirmReset()}
              >
                确认恢复
              </Button>
            </div>
          }
        >
          <Typography.Text style={{ lineHeight: 1.6 }}>
            将还原「{editingApp.name}」的名称、启动程序、关联进程及高级选项为内置默认值，已选出口节点与分流开关状态会保留。
          </Typography.Text>
        </Modal>
      )}
    </>
  );
}
