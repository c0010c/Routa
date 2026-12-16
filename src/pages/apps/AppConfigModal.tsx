import { useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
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
  detectDesktopPlatform,
  entryFromString,
  fileName,
  isGuardSupported,
  ruleLabel,
  ruleNode,
  sameProcessValue,
} from "../../lib/processRule";
import { expandMembers, nodeLabel } from "../../lib/refs";
import { AppIcon } from "../../components/AppIcons";
import { NodePickerModal } from "../../components/NodePickerModal";
import { InlineAlert, modalFixedProps, PickerTrigger } from "../../components/Primitives";
import {
  FormFieldLabel,
  mergeValidatedEntries,
  ProcessEntriesField,
  resolveProcessEntries,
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
  const { t } = useTranslation("apps");
  const qc = useQueryClient();
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: procStatus } = useProcRouteStatus();
  const supportsBlock = isGuardSupported(undefined, procStatus?.guard_state);

  const uid = useId();
  const isEdit = Boolean(editingApp);
  const isBuiltinEdit = Boolean(editingApp && editingApp.source !== "custom");
  const platform = detectDesktopPlatform();
  const launchPathPlaceholder =
    platform === "windows"
      ? "C:\\Program Files\\App\\App.exe"
      : platform === "macos"
        ? "/Applications/App.app"
        : "/usr/bin/app";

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
  const submittingRef = useRef(false);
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
        setErrors((e) => ({ ...e, submit: errorMessage(res.error) }));
        return;
      }
      if (res.data) {
        setLaunchPath(res.data.path);
        if (res.data.icon) setPickedIcon(res.data.icon);
        const displayBase = fileName(res.data.name || res.data.path).replace(
          /\.(exe|app|desktop)$/i,
          "",
        );
        if (!name.trim() && displayBase) {
          setName(displayBase);
        }
        const exeName = fileName(res.data.exe_name || res.data.name || res.data.path);
        const realExePath = res.data.exe_path || res.data.path;
        const pickedEntries: ProcessEntry[] =
          Array.isArray(res.data.app_processes) && res.data.app_processes.length > 0
            ? res.data.app_processes
            : exeName
              ? [{ kind: "Name", value: exeName }]
              : [];
        if (pickedEntries.length > 0) {
          setEntries((prev) => {
            const next = [...prev];
            for (const cand of pickedEntries) {
              const dup = next.some(
                (p) =>
                  (p.kind === cand.kind && sameProcessValue(p.value, cand.value)) ||
                  (cand.kind === "Name" &&
                    cand.value === exeName &&
                    sameProcessValue(p.value, realExePath)),
              );
              if (!dup) next.push(cand);
            }
            return next;
          });
        }
        setErrors((e) => ({ ...e, name: undefined, processes: undefined, submit: undefined }));
      }
    } catch (e) {
      setErrors((prev) => ({ ...prev, submit: errorMessage(e) }));
    } finally {
      setPickingExe(false);
    }
  };

  const handleSubmit = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSaving(true);
    try {
      // 提交前自动收口输入框里尚未按回车的进程文本（含 .app 展开与脚本校验），避免静默丢弃
      let finalEntries = entries;
      if (procInput.trim()) {
        const resolved = await resolveProcessEntries(procInput, true);
        if (!resolved.ok) {
          setErrors({ processes: resolved.error });
          procRef.current?.focus();
          return;
        }
        if (resolved.entries.length > 0) {
          const merged = mergeValidatedEntries(resolved.entries, entries, otherRules);
          if (merged.error) {
            setErrors({ processes: merged.error });
            procRef.current?.focus();
            return;
          }
          finalEntries = merged.next;
          setEntries(finalEntries);
          setProcInput("");
        }
      }

      const nextErrors: FieldErrors = {};
      if (!name.trim()) nextErrors.name = t("configModal.nameRequired");
      if (finalEntries.length === 0) nextErrors.processes = t("configModal.processesRequired");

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
        on_fault: !supportsBlock ? "Direct" : onFault,
        target,
        keep_enabled: Boolean(target && enableNow),
        reset_on_change: resetOnChange,
        interface: iface || null,
        from_rule_id: convertedRuleId,
      };

      setErrors({});
      const res = await commands.saveAppConfig(draft);
      if (res.status === "error") {
        setErrors({ submit: errorMessage(res.error) });
        return;
      }
      const savedId = res.data;

      let actuallyEnabled = false;
      if (!isEdit && target && enableNow) {
        const conflicts = await commands.appConflicts(savedId);
        if (conflicts.status === "error") {
          Toast.warning({ content: errorMessage(conflicts.error) });
        } else if (conflicts.data.length) {
          Toast.warning({ content: t("toast.savedConflict") });
        } else {
          const result = await commands.enableApp(savedId, target);
          if (result.status === "error") Toast.warning({ content: errorMessage(result.error) });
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
          ? t("toast.configSaved")
          : convertedRuleId
            ? t("toast.converted", { name: name.trim() })
            : t("toast.added", { name: name.trim() }),
        duration: 1.8,
        showClose: false,
      });
      onSaved?.(savedId, Boolean(convertedRuleId), !isEdit ? pickedNode : null, actuallyEnabled);
      onCancel();
    } catch (e) {
      setErrors({ submit: errorMessage(e) });
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  };

  const handleConfirmReset = async () => {
    if (!editingApp) return;
    setSaving(true);
    try {
      const res = await commands.resetBuiltinApp(editingApp.id);
      if (res.status === "error") {
        setErrors({ submit: errorMessage(res.error) });
        return;
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["apps"] }),
        qc.invalidateQueries({ queryKey: ["model"] }),
        qc.invalidateQueries({ queryKey: ["procroute"] }),
      ]);
      Toast.success({
        content: t("toast.resetDefault", { name: editingApp.name }),
        duration: 1.6,
        showClose: false,
      });
      setConfirmReset(false);
      onCancel();
    } catch (e) {
      setErrors((prev) => ({ ...prev, submit: errorMessage(e) }));
    } finally {
      setSaving(false);
    }
  };

  const titleText = isEdit
    ? t("configModal.titleEdit", { name: editingApp!.name })
    : fromRule
      ? t("configModal.titleConvert", { name: ruleLabel(fromRule) })
      : t("configModal.titleAdd");

  const modalTitle =
    !isEdit && !fromRule && importableRules.length > 0 ? (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          paddingInlineEnd: 28,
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
                  {t("configModal.importRuleOption", {
                    name: ruleLabel(r),
                    count: r.processes.length,
                  })}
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
            {t("configModal.importFromRule")}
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
            <div style={{ minWidth: 0, flex: 1, textAlign: "start" }}>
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
                  {t("configModal.restoreDefault")}
                </Button>
              ) : !isEdit ? (
                <Checkbox
                  checked={!!target && enableNow}
                  disabled={!target}
                  onChange={(e) => setEnableNow(Boolean(e.target.checked))}
                >
                  {t("configModal.enableNow")}
                </Checkbox>
              ) : null}
            </div>
            <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
              <Button disabled={saving} onClick={onCancel}>
                {t("actions.cancel")}
              </Button>
              <Button
                theme="solid"
                type="primary"
                loading={saving}
                disabled={!procStatus || (isEdit && editingApp?.enabled && !target)}
                onClick={() => void handleSubmit()}
              >
                {isEdit
                  ? t("configModal.submitEdit")
                  : sourceRuleId
                    ? t("configModal.submitConvert")
                    : t("configModal.submitAdd")}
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
                description={t("configModal.convertHint", { name: ruleLabel(fromRule) })}
              />
            </div>
          )}

          {/* 1. 应用名称 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }}>
            <FormFieldLabel htmlFor={`${uid}-name`}>{t("configModal.nameLabel")}</FormFieldLabel>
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
                placeholder={t("configModal.namePlaceholder")}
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
              tip={t("configModal.launchPathTip")}
              tipLabel={t("configModal.launchPathTipLabel")}
            >
              {t("configModal.launchPathLabel")}
            </FormFieldLabel>
            <div style={{ display: "flex", gap: 8 }}>
              <Input
                id={`${uid}-launch`}
                name="launch-path"
                placeholder={launchPathPlaceholder}
                value={launchPath}
                showClear
                onChange={(v) => setLaunchPath(v)}
                style={{ flex: 1 }}
              />
              <Button
                theme="light"
                type="tertiary"
                loading={pickingExe}
                icon={<IconFolderOpen size="small" />}
                onClick={() => void handleBrowseExe()}
                style={{ flexShrink: 0 }}
              >
                {t("configModal.browseExe")}
              </Button>
            </div>
          </div>

          {/* 3. 关联进程（与进程分流共用同一套支持路径的进程选择器） */}
          <div style={{ flexShrink: 0 }}>
            <ProcessEntriesField
              forApp
              label={t("configModal.processesLabel")}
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
            <FormFieldLabel>{t("configModal.exitNodeLabel")}</FormFieldLabel>
            <PickerTrigger
              label={nodeText}
              placeholder={t("configModal.exitNodePlaceholder")}
              hasValue={!!pickedNode}
              error={!!pickedNode && !nodeValid}
              ariaLabel={t("configModal.exitNodeAria")}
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
              resetLabel={t("configModal.resetLabel")}
              resetTip={t("configModal.resetTip")}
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
          title={t("configModal.nodePickerTitle")}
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
          title={t("resetModal.title", { name: editingApp.name })}
          width={420}
          {...modalFixedProps("delete")}
          onCancel={saving ? undefined : () => setConfirmReset(false)}
          footer={
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button disabled={saving} onClick={() => setConfirmReset(false)}>
                {t("actions.cancel")}
              </Button>
              <Button
                theme="solid"
                type="primary"
                loading={saving}
                onClick={() => void handleConfirmReset()}
              >
                {t("actions.restore")}
              </Button>
            </div>
          }
        >
          <Typography.Text style={{ lineHeight: 1.6 }}>
            {t("resetModal.bodyConfig", { name: editingApp.name })}
          </Typography.Text>
        </Modal>
      )}
    </>
  );
}
