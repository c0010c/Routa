import { useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import appI18n, { isRtlLocale } from "../i18n";
import {
  Button,
  Card,
  Checkbox,
  Collapsible,
  Input,
  Popover,
  Radio,
  RadioGroup,
  Select,
  Switch,
  Tag,
  Typography,
} from "@douyinfe/semi-ui-19";
import {
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconDelete,
  IconFolder,
} from "@douyinfe/semi-icons";
import {
  commands,
  type FaultPolicy,
  type NetInterface,
  type ProcessEntry,
  type ProcessRule,
} from "../bindings";
import { errorMessage as formatError } from "../api/client";
import { useRunningProcesses } from "../api/procroute";
import {
  chipLabel,
  cleanEntry,
  defaultKind,
  entryError,
  fileName,
  foldProcessKey,
  groupsOf,
  isWindowsPlatform,
  sameProcessValue,
  selectableOutboundInterfaces,
  type ProcessGroup,
} from "../lib/processRule";
import { InfoButton, scrollExpandedIntoView } from "./Primitives";

export function FormFieldLabel({
  htmlFor,
  children,
  tip,
  tipLabel,
}: {
  htmlFor?: string;
  children: string;
  tip?: string;
  tipLabel?: string;
}) {
  const { t } = useTranslation("common");
  const textNode = (
    <Typography.Text strong size="small">
      {children}
    </Typography.Text>
  );
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
      {htmlFor ? <label htmlFor={htmlFor}>{textNode}</label> : textNode}
      {tip && <InfoButton content={tip} label={tipLabel ?? t("routingForm.tipLabel", { label: children })} />}
    </div>
  );
}

/** 将输入框原始文本规范化为 ProcessEntry（仅 Windows 自动补全 .exe）。 */
export function normalizeProcessInput(raw: string): ProcessEntry | null {
  const win = isWindowsPlatform();
  const clean = win ? cleanEntry(raw) : raw.trim().replace(/^["']|["']$/g, "").trim();
  if (!clean) return null;
  const kind = defaultKind(clean);
  if (kind === "Path") return { kind: "Path", value: clean };
  let v = fileName(clean);
  if (win && !/\.exe$/i.test(v)) {
    v = `${v}.exe`;
  }
  return { kind: "Name", value: v };
}

/**
 * 经后端 `resolve_process_input` 展开 `.app` / `.desktop`、纠偏软链并拦截 `#!` 脚本；
 * 单测未注入该命令时平滑回退到前端 `normalizeProcessInput`。
 */
export async function resolveProcessEntries(
  raw: string,
  forApp: boolean,
): Promise<{ ok: true; entries: ProcessEntry[] } | { ok: false; error: string }> {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, entries: [] };
  const resolver = (commands as { resolveProcessInput?: typeof commands.resolveProcessInput })
    .resolveProcessInput;
  if (typeof resolver === "function") {
    const res = await resolver(trimmed, forApp);
    if (res && typeof res === "object" && "status" in res) {
      if (res.status === "error") {
        return { ok: false, error: formatError(res.error) };
      }
      return { ok: true, entries: res.data };
    }
  }
  const single = normalizeProcessInput(trimmed);
  return { ok: true, entries: single ? [single] : [] };
}

export function mergeValidatedEntries(
  incoming: ProcessEntry[],
  current: ProcessEntry[],
  others: ProcessRule[],
): { next: ProcessEntry[]; added: number; error: string | null } {
  if (incoming.length === 0) {
    return { next: current, added: 0, error: null };
  }
  const acc = [...current];
  let added = 0;
  let firstError: string | null = null;
  for (const rawEntry of incoming) {
    let v = rawEntry.value.trim();
    if (
      rawEntry.kind === "Name" &&
      isWindowsPlatform() &&
      !/\.exe$/i.test(v) &&
      !/[\\/:]/.test(v)
    ) {
      v = `${v}.exe`;
    }
    const normalized: ProcessEntry = { kind: rawEntry.kind, value: v };
    if (
      incoming.length > 1 &&
      acc.some(
        (x) =>
          x.kind === normalized.kind &&
          (x.kind === "Path"
            ? sameProcessValue(x.value, normalized.value)
            : sameProcessValue(fileName(x.value), fileName(normalized.value))),
      )
    ) {
      continue;
    }
    const msg = entryError(normalized, acc, others);
    if (msg) {
      if (!firstError) firstError = msg;
      continue;
    }
    acc.push(normalized);
    added += 1;
  }
  if (added === 0 && firstError) {
    return { next: current, added: 0, error: firstError };
  }
  return { next: acc, added, error: null };
}

function shortenPath(path: string, maxLen = 40): string {
  if (path.length <= maxLen) return path;
  const head = Math.max(10, Math.floor((maxLen - 1) / 2) - 2);
  const tail = maxLen - head - 1;
  return `${path.slice(0, head)}…${path.slice(-tail)}`;
}

function ProcessGroupChipPopover({
  group,
  entries,
  runningPaths,
  onAddEntry,
  onChangeEntries,
}: {
  group: ProcessGroup;
  entries: ProcessEntry[];
  runningPaths: string[];
  onAddEntry: (e: ProcessEntry) => string | null;
  onChangeEntries: (next: ProcessEntry[]) => void;
}) {
  const { t, i18n } = useTranslation("common");
  const [offlinePathInput, setOfflinePathInput] = useState("");
  const [localErr, setLocalErr] = useState("");
  const [addingPath, setAddingPath] = useState(false);
  const inFlightRef = useRef(false);

  const candidatePaths = Array.from(new Set([...group.paths, ...runningPaths]));

  const commitPath = async () => {
    if (inFlightRef.current || !offlinePathInput.trim()) return;
    inFlightRef.current = true;
    setAddingPath(true);
    try {
      const resolved = await resolveProcessEntries(offlinePathInput, false);
      if (!resolved.ok) {
        setLocalErr(resolved.error);
        return;
      }
      if (resolved.entries.length === 0) return;
      if (resolved.entries.every((e) => e.kind !== "Path")) {
        setLocalErr(
          appI18n.t(
            isWindowsPlatform()
              ? "common:processRule.notFullPath"
              : "common:processRule.notUnixFullPath",
          ),
        );
        return;
      }
      const matching = resolved.entries.filter(
        (e) => e.kind === "Path" && foldProcessKey(fileName(e.value)) === group.key,
      );
      if (matching.length === 0) {
        setLocalErr(
          appI18n.t("validation:exePathProblem.GuardFileNameMismatch", {
            expected: group.name,
          }),
        );
        return;
      }
      const errMsg = onAddEntry(matching[0]);
      if (errMsg) {
        setLocalErr(errMsg);
      } else {
        setLocalErr("");
        setOfflinePathInput("");
      }
    } catch (e) {
      setLocalErr(formatError(e));
    } finally {
      inFlightRef.current = false;
      setAddingPath(false);
    }
  };

  return (
    <Popover
      trigger="click"
      position={isRtlLocale(i18n.language) ? "bottomRight" : "bottomLeft"}
      onVisibleChange={(vis) => {
        if (!vis) setLocalErr("");
      }}
      content={
        <div
          style={{ width: 344, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}
        >
          <Typography.Text strong size="small">
            {t("routingForm.matchScopeTitle", { name: group.name })}
          </Typography.Text>
          <Checkbox
            checked={group.hasName}
            disabled={group.hasName && group.paths.length === 0}
            onChange={(e) => {
              const checked = Boolean(e.target.checked);
              if (checked) {
                const errMsg = onAddEntry({ kind: "Name", value: group.name });
                if (errMsg) setLocalErr(errMsg);
                else setLocalErr("");
              } else {
                onChangeEntries(
                  entries.filter(
                    (x) =>
                      !(x.kind === "Name" && foldProcessKey(fileName(x.value)) === group.key),
                  ),
                );
              }
            }}
          >
            {t("routingForm.allLocations")}
          </Checkbox>
          {candidatePaths.map((cp) => {
            const active = group.paths.some((x) => sameProcessValue(x, cp));
            return (
              <Checkbox
                key={cp}
                checked={active}
                disabled={active && !group.hasName && group.paths.length === 1}
                onChange={(e) => {
                  if (e.target.checked) {
                    const errMsg = onAddEntry({ kind: "Path", value: cp });
                    if (errMsg) setLocalErr(errMsg);
                    else setLocalErr("");
                  } else {
                    onChangeEntries(
                      entries.filter(
                        (x) =>
                          !(x.kind === "Path" && sameProcessValue(x.value, cp)),
                      ),
                    );
                  }
                }}
              >
                <span
                  style={{
                    fontSize: 12,
                    fontFamily: "Consolas, monospace",
                    wordBreak: "break-all",
                  }}
                >
                  {cp}
                </span>
              </Checkbox>
            );
          })}
          <div style={{ display: "flex", gap: 6, paddingTop: 4 }}>
            <Input
              size="small"
              placeholder={t("routingForm.pastePathPlaceholder", { name: group.name })}
              value={offlinePathInput}
              onChange={(v) => {
                setOfflinePathInput(v);
                setLocalErr("");
              }}
              onEnterPress={() => void commitPath()}
            />
            <Button size="small" loading={addingPath} onClick={() => void commitPath()}>
              {t("routingForm.addPath")}
            </Button>
          </div>
          {localErr && (
            <Typography.Text type="danger" size="small">
              {localErr}
            </Typography.Text>
          )}
          <div style={{ borderTop: "1px solid var(--semi-color-border)", paddingTop: 6 }}>
            <Button
              size="small"
              type="danger"
              theme="borderless"
              icon={<IconDelete />}
              onClick={() =>
                onChangeEntries(
                  entries.filter((x) => foldProcessKey(fileName(x.value)) !== group.key),
                )
              }
            >
              {t("routingForm.removeProcess", { name: group.name })}
            </Button>
          </div>
        </div>
      }
    >
      <span style={{ display: "inline-flex", maxWidth: "100%" }}>
        <Tag
          size="large"
          color={group.paths.length > 0 ? "blue" : "white"}
          type="light"
          closable
          onClose={(_v, e) => {
            e?.stopPropagation();
            onChangeEntries(
              entries.filter((x) => foldProcessKey(fileName(x.value)) !== group.key),
            );
          }}
          style={{
            cursor: "pointer",
            maxWidth: "100%",
            background:
              group.paths.length > 0
                ? "var(--semi-color-primary-light-default)"
                : "var(--semi-color-bg-0)",
            border:
              group.paths.length > 0
                ? "1px solid var(--semi-color-primary-light-active)"
                : "1px solid var(--semi-color-border)",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4, minWidth: 0, maxWidth: "100%" }}>
            {group.paths.length > 0 && (
              <IconFolder size="extra-small" style={{ color: "var(--semi-color-primary)", flexShrink: 0 }} />
            )}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {chipLabel(group)}
            </span>
            <IconChevronDown size="extra-small" style={{ color: "var(--semi-color-text-2)", flexShrink: 0 }} />
          </span>
        </Tag>
      </span>
    </Popover>
  );
}

/**
 * 统一进程选择器（应用与进程分流共用）：
 * - 输入进程名或路径 + 添加 + 运行中（带目录路径区分同名） + 选文件
 * - 固定高度（70px）标签区内部滚动，彻底避免添加/删除导致布局跳动
 */
export function ProcessEntriesField({
  label,
  entries,
  others,
  forApp = false,
  inputVal,
  onInputChange,
  inputRef,
  hasError = false,
  errorMessage,
  onClearError,
  onChange,
}: {
  label: string;
  entries: ProcessEntry[];
  others: ProcessRule[];
  forApp?: boolean;
  inputVal: string;
  onInputChange: (v: string) => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  hasError?: boolean;
  errorMessage?: string;
  onClearError?: () => void;
  onChange: (entries: ProcessEntry[]) => void;
}) {
  const { t } = useTranslation("common");
  const uid = useId();
  const { data: runningProcesses = [] } = useRunningProcesses();
  const [err, setErr] = useState("");
  const [pickingFile, setPickingFile] = useState(false);
  const [addingText, setAddingText] = useState(false);
  const addingTextRef = useRef(false);
  const groups = useMemo(() => groupsOf(entries), [entries]);

  const dedupedRunning = useMemo(() => {
    const map = new Map<string, (typeof runningProcesses)[number]>();
    for (const p of runningProcesses) {
      const k = foldProcessKey(p.exe_path);
      if (!map.has(k)) map.set(k, p);
    }
    return Array.from(map.values());
  }, [runningProcesses]);

  const validateAndAddBatch = (incoming: ProcessEntry[]): string | null => {
    const { next, added, error } = mergeValidatedEntries(incoming, entries, others);
    if (error) return error;
    onClearError?.();
    if (added > 0) {
      onChange(next);
    }
    return null;
  };

  const validateAndAdd = (e: ProcessEntry): string | null => validateAndAddBatch([e]);

  const addEntries = (incoming: ProcessEntry[]): boolean => {
    const msg = validateAndAddBatch(incoming);
    setErr(msg ?? "");
    return msg === null;
  };

  const addEntry = (e: ProcessEntry): boolean => addEntries([e]);

  const handleAddText = async () => {
    if (addingTextRef.current) return;
    addingTextRef.current = true;
    setAddingText(true);
    try {
      const resolved = await resolveProcessEntries(inputVal, forApp);
      if (!resolved.ok) {
        setErr(resolved.error);
        return;
      }
      if (resolved.entries.length === 0) return;
      if (addEntries(resolved.entries)) {
        onInputChange("");
      }
    } catch (e) {
      setErr(formatError(e));
    } finally {
      addingTextRef.current = false;
      setAddingText(false);
    }
  };

  const handlePickFile = async () => {
    if (typeof commands.pickExeFile !== "function") return;
    setPickingFile(true);
    try {
      const res = await commands.pickExeFile();
      if (res.status === "error") {
        setErr(formatError(res.error));
        return;
      }
      if (!res.data) return;
      const expanded = forApp ? res.data.app_processes : res.data.rule_processes;
      if (Array.isArray(expanded) && expanded.length > 0) {
        addEntries(expanded);
        return;
      }
      const pickedPath = res.data.exe_path || res.data.path;
      if (pickedPath) {
        if (forApp) {
          const exeName = fileName(res.data.exe_name || res.data.name || pickedPath);
          addEntry({ kind: "Name", value: exeName });
        } else {
          addEntry({ kind: "Path", value: pickedPath });
        }
      }
    } catch (e) {
      setErr(formatError(e));
    } finally {
      setPickingFile(false);
    }
  };

  const showEmptyError = hasError && groups.length === 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <FormFieldLabel
        htmlFor={`${uid}-proc`}
        tip={t("routingForm.processTip")}
        tipLabel={t("routingForm.processTipLabel")}
      >
        {label}
      </FormFieldLabel>

      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <Input
          ref={inputRef}
          id={`${uid}-proc`}
          name="process-name"
          placeholder={t("routingForm.processInputPlaceholder")}
          value={inputVal}
          validateStatus={err || showEmptyError ? "error" : "default"}
          onChange={(v) => {
            onInputChange(v);
            setErr("");
            if (hasError) onClearError?.();
          }}
          onEnterPress={() => void handleAddText()}
          style={{ flex: 1, minWidth: 0 }}
        />
        <Button
          theme="light"
          type="tertiary"
          loading={addingText}
          disabled={!inputVal.trim()}
          onClick={() => void handleAddText()}
          style={{ flexShrink: 0 }}
        >
          {t("actions.add")}
        </Button>
        <Select
          filter
          placeholder={t("routingForm.runningPlaceholder")}
          style={{ width: 108, flexShrink: 0 }}
          dropdownStyle={{ width: 300 }}
          value={undefined as string | undefined}
          onChange={(val) => {
            const p = dedupedRunning.find((x) => x.exe_path === String(val ?? ""));
            if (!p) return;
            const nameTaken = others.some((r) =>
              r.processes.some(
                (e) => e.kind === "Name" && sameProcessValue(e.value, p.name),
              ),
            );
            const hasNameLocal = entries.some(
              (e) => e.kind === "Name" && sameProcessValue(e.value, p.name),
            );
            addEntry({
              kind: nameTaken || hasNameLocal ? "Path" : "Name",
              value: nameTaken || hasNameLocal ? p.exe_path : p.name,
            });
          }}
        >
          {dedupedRunning.map((p) => {
            const added = entries.some(
              (e) =>
                sameProcessValue(e.value, p.name) ||
                sameProcessValue(e.value, p.exe_path),
            );
            return (
              <Select.Option key={p.exe_path} value={p.exe_path} label={p.name}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    width: "100%",
                    minWidth: 0,
                  }}
                >
                  <div style={{ minWidth: 0, display: "flex", flexDirection: "column" }}>
                    <Typography.Text size="small" strong ellipsis>
                      {p.name}
                    </Typography.Text>
                    <Typography.Text
                      size="small"
                      type="tertiary"
                      ellipsis
                      style={{ fontSize: 11, fontFamily: "Consolas, monospace" }}
                    >
                      {shortenPath(p.exe_path, 38)}
                    </Typography.Text>
                  </div>
                  {added && (
                    <Typography.Text
                      size="small"
                      style={{ color: "var(--semi-color-primary)", flexShrink: 0 }}
                    >
                      ✓
                    </Typography.Text>
                  )}
                </div>
              </Select.Option>
            );
          })}
        </Select>
        <Button
          loading={pickingFile}
          onClick={() => void handlePickFile()}
          style={{ flexShrink: 0 }}
        >
          {t("routingForm.pickFile")}
        </Button>
      </div>

      {err && (
        <Typography.Text type="danger" size="small">
          {err}
        </Typography.Text>
      )}

      <Card
        bordered
        style={{
          background: showEmptyError
            ? "var(--semi-color-danger-light-default)"
            : "var(--semi-color-fill-0)",
          borderColor: showEmptyError
            ? "var(--semi-color-danger)"
            : "var(--semi-color-border)",
        }}
        bodyStyle={{
          height: 68,
          overflowY: "auto",
          overflowX: "hidden",
          padding: "8px 10px",
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          alignItems: "flex-start",
          alignContent: "flex-start",
        }}
      >
        {groups.length === 0 ? (
          <Typography.Text
            type={showEmptyError ? "danger" : "tertiary"}
            size="small"
            style={{ lineHeight: "24px" }}
          >
            {showEmptyError ? (errorMessage ?? t("routingForm.atLeastOneProcess")) : t("routingForm.noProcessAdded")}
          </Typography.Text>
        ) : (
          groups.map((g) => (
            <ProcessGroupChipPopover
              key={g.key}
              group={g}
              entries={entries}
              runningPaths={dedupedRunning
                .filter((p) => sameProcessValue(p.name, g.name))
                .map((p) => p.exe_path)}
              onAddEntry={validateAndAdd}
              onChangeEntries={onChange}
            />
          ))
        )}
      </Card>
    </div>
  );
}

/**
 * 统一折叠式高级选项（应用与进程分流共用）：
 * - 代理不可用时（默认回退直连，不支持阻断的平台自动隐藏）
 * - 断开旧连接
 * - 出站网卡
 */
export function RoutingAdvancedSection({
  supportsBlock,
  onFault,
  onFaultChange,
  resetOnChange,
  onResetOnChange,
  resetLabel,
  resetTip,
  iface,
  onIfaceChange,
  interfaces,
  open,
  onToggle,
}: {
  supportsBlock: boolean;
  onFault: FaultPolicy;
  onFaultChange: (v: FaultPolicy) => void;
  resetOnChange: boolean;
  onResetOnChange: (v: boolean) => void;
  resetLabel: string;
  resetTip: string;
  iface: string;
  onIfaceChange: (v: string) => void;
  interfaces: NetInterface[];
  open: boolean;
  onToggle: () => void;
}) {
  const { t, i18n } = useTranslation("common");
  const uid = useId();
  const containerRef = useRef<HTMLDivElement>(null);

  const summaryParts: string[] = [];
  if (supportsBlock) {
    summaryParts.push(onFault === "Block" ? t("routingForm.summaryFaultBlock") : t("routingForm.summaryFaultDirect"));
  }
  if (resetOnChange) {
    summaryParts.push(t("routingForm.summaryResetOnChange"));
  }
  if (iface) {
    const nic = interfaces.find((i) => i.guid === iface);
    if (nic?.friendly_name) summaryParts.push(nic.friendly_name);
  }
  const summary = summaryParts.length > 0 ? summaryParts.join(" · ") : t("routingForm.summaryDefault");

  const handleToggle = () => {
    const next = !open;
    onToggle();
    if (next) {
      scrollExpandedIntoView(containerRef.current);
    }
  };

  return (
    <div ref={containerRef}>
      <Card bordered bodyStyle={{ padding: 0, overflow: "hidden" }}>
        <Button
          block
          theme="borderless"
          type="tertiary"
          aria-expanded={open}
          onClick={handleToggle}
          style={{
            justifyContent: "flex-start",
            height: 40,
            padding: "0 12px",
            background: "var(--semi-color-fill-0)",
            borderRadius: 0,
          }}
        >
          <span
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              width: "100%",
            }}
          >
            {open ? (
              <IconChevronDown size="small" />
            ) : isRtlLocale(i18n.language) ? (
              <IconChevronLeft size="small" />
            ) : (
              <IconChevronRight size="small" />
            )}
            <Typography.Text strong size="small">
              {t("routingForm.advancedOptions")}
            </Typography.Text>
            <Typography.Text
              type="tertiary"
              size="small"
              style={{ marginInlineStart: "auto", fontWeight: 400 }}
            >
              {summary}
            </Typography.Text>
          </span>
        </Button>
        <Collapsible isOpen={open}>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 14,
              padding: "14px 16px",
              borderTop: "1px solid var(--semi-color-border)",
            }}
          >
            {supportsBlock && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <FormFieldLabel
                  tip={t("routingForm.faultPolicyTip")}
                  tipLabel={t("routingForm.faultPolicyTipLabel")}
                >
                  {t("routingForm.onFaultLabel")}
                </FormFieldLabel>
                <RadioGroup
                  type="button"
                  value={onFault}
                  onChange={(e) => onFaultChange(e.target.value as FaultPolicy)}
                >
                  <Radio value="Direct">{t("routingForm.faultDirect")}</Radio>
                  <Radio value="Block">{t("routingForm.faultBlock")}</Radio>
                </RadioGroup>
              </div>
            )}

            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <FormFieldLabel
                htmlFor={`${uid}-reset-conn`}
                tip={resetTip}
                tipLabel={t("routingForm.resetConnTipLabel")}
              >
                {resetLabel}
              </FormFieldLabel>
              <Switch
                id={`${uid}-reset-conn`}
                size="small"
                checked={resetOnChange}
                onChange={(checked) => onResetOnChange(checked)}
              />
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <FormFieldLabel htmlFor={`${uid}-iface`}>{t("routingForm.outboundInterface")}</FormFieldLabel>
              <Select
                id={`${uid}-iface`}
                style={{ width: "100%" }}
                value={iface}
                onChange={(v) => onIfaceChange(String(v ?? ""))}
                optionList={[
                  { value: "", label: t("routingForm.defaultInterface") },
                  ...selectableOutboundInterfaces(interfaces).map((i) => ({
                    value: i.guid,
                    label: i.friendly_name,
                  })),
                ]}
              />
            </div>
          </div>
        </Collapsible>
      </Card>
    </div>
  );
}
