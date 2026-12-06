import { useRef, useState } from "react";
import { Button, Collapse, Input, Modal, Select, Toast, Typography } from "@douyinfe/semi-ui-19";
import { IconArrowDown, IconArrowUp, IconDelete, IconPlus } from "@douyinfe/semi-icons";
import type { Listener, PortRule, RuleAction } from "../bindings";
import { errorMessage, isValidationError, useSaveListener, validationText } from "../api/client";
import { getWindowBodyContainer, InlineAlert, scrollExpandedIntoView } from "./Primitives";

export function isValidCidr(v: string): boolean {
  const m = v.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
  if (!m) return false;
  const octets = m.slice(1, 5).map(Number);
  const prefix = Number(m[5]);
  return octets.every((o) => o >= 0 && o <= 255) && prefix >= 0 && prefix <= 32;
}

/** Returns an error message for the first invalid rule, or null. */
export function validateRules(rules: PortRule[]): string | null {
  for (let i = 0; i < rules.length; i++) {
    const v = rules[i].value.trim();
    if (!v) return `第 ${i + 1} 条规则的匹配内容不能为空`;
    if (rules[i].matcher === "Ipv4Cidr" && !isValidCidr(v)) {
      return `第 ${i + 1} 条规则「${v}」不是有效的 IPv4 CIDR（例如 192.168.0.0/16）`;
    }
  }
  return null;
}

export function ListenerRoutingEditor({
  rules,
  unmatched,
  onRulesChange,
  onUnmatchedChange,
}: {
  rules: PortRule[];
  unmatched: RuleAction;
  onRulesChange: (rules: PortRule[]) => void;
  onUnmatchedChange: (action: RuleAction) => void;
}) {
  const [probeInput, setProbeInput] = useState("");
  const [probeResult, setProbeResult] = useState("");
  const verifyCollapseRef = useRef<HTMLDivElement>(null);

  const updateRules = (next: PortRule[]) => {
    onRulesChange(next);
    setProbeResult("");
  };

  const moveRule = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= rules.length) return;
    const copy = [...rules];
    [copy[index], copy[target]] = [copy[target], copy[index]];
    updateRules(copy);
  };

  const verifyRule = () => {
    const input = probeInput.trim().toLowerCase();
    if (!input) return;
    const match = rules.find((r) => {
      const v = r.value.trim().toLowerCase();
      if (!v) return false;
      if (r.matcher === "Domain") return input === v;
      if (r.matcher === "DomainSuffix") return input === v || input.endsWith(`.${v}`);
      if (!isValidCidr(v)) return false;
      const [ip, prefix] = v.split("/");
      const num = (s: string) => s.split(".").reduce((a, b) => (a * 256 + Number(b)) >>> 0, 0);
      const bits = Number(prefix);
      return (
        /^\d+\.\d+\.\d+\.\d+$/.test(input) &&
        (bits === 0 || num(input) >>> (32 - bits) === num(ip) >>> (32 - bits))
      );
    });
    const actText = { Proxy: "代理", Direct: "直连", Reject: "阻断" };
    setProbeResult(
      `${match ? `匹配 ${match.value}` : "未匹配规则"} → ${actText[match?.action ?? unmatched]}`,
    );
  };

  return (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <Typography.Text strong size="small">
              按顺序匹配规则
            </Typography.Text>
            <Button
              size="small"
              icon={<IconPlus />}
              onClick={() =>
                updateRules([
                  ...rules,
                  { matcher: "DomainSuffix", value: "", action: "Proxy" },
                ])
              }
            >
              添加规则
            </Button>
          </div>
          {rules.map((r, i) => (
            <div
              key={i}
              style={{
                display: "grid",
                gridTemplateColumns: "116px minmax(0, 1fr) 86px 26px 26px 28px",
                gap: 6,
                alignItems: "center",
              }}
            >
              <Select
                value={r.matcher}
                onChange={(v) =>
                  updateRules(
                    rules.map((x, j) =>
                      j === i ? { ...x, matcher: v as PortRule["matcher"] } : x,
                    ),
                  )
                }
                optionList={[
                  { value: "Domain", label: "完整域名" },
                  { value: "DomainSuffix", label: "域名后缀" },
                  { value: "Ipv4Cidr", label: "IPv4 CIDR" },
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
                  updateRules(
                    rules.map((x, j) => (j === i ? { ...x, action: v as RuleAction } : x)),
                  )
                }
                optionList={[
                  { value: "Proxy", label: "代理" },
                  { value: "Direct", label: "直连" },
                  { value: "Reject", label: "阻断" },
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
            <Typography.Text type="secondary" size="small" style={{ display: "block", marginBottom: 4 }}>
              未匹配去向
            </Typography.Text>
            <Select
              style={{ width: 160 }}
              value={unmatched}
              onChange={(v) => {
                onUnmatchedChange(v as RuleAction);
                setProbeResult("");
              }}
              optionList={[
                { value: "Proxy", label: "代理" },
                { value: "Direct", label: "直连" },
                { value: "Reject", label: "阻断" },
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
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <Input
                    placeholder="输入域名或 IPv4 地址后回车，例如 api.openai.com"
                    value={probeInput}
                    onChange={setProbeInput}
                    onEnterPress={verifyRule}
                    style={{ flex: 1 }}
                  />
                  <Button onClick={verifyRule}>
                    验证
                  </Button>
                </div>
                {probeResult && (
                  <Typography.Text strong style={{ display: "block", marginTop: 8, color: "#0071E6" }}>
                    {probeResult}
                  </Typography.Text>
                )}
              </Collapse.Panel>
            </Collapse>
          </div>
        </div>
  );
}

/** Edits only the routing rules of a listener (used for the managed 系统代理 entry). */
export function ListenerRulesModal({
  listener,
  onClose,
}: {
  listener: Listener;
  onClose: () => void;
}) {
  const save = useSaveListener();
  const [rules, setRules] = useState<PortRule[]>(listener.routing?.rules ?? []);
  const [unmatched, setUnmatched] = useState<RuleAction>(listener.routing?.unmatched ?? "Proxy");
  const [error, setError] = useState("");

  const submit = async () => {
    const ruleErr = validateRules(rules);
    if (ruleErr) {
      setError(ruleErr);
      return;
    }
    setError("");
    try {
      await save.mutateAsync({
        ...listener,
        routing: rules.length > 0 ? { rules, unmatched } : null,
      });
      Toast.success({ content: "已保存分流规则", duration: 1.6, showClose: false });
      onClose();
    } catch (e) {
      setError(isValidationError(e) ? validationText(e.errors) : errorMessage(e));
    }
  };

  return (
    <Modal
      visible
      title="系统代理 · 分流规则"
      width={580}
      className="routa-fixed-modal routa-modal-h-lg"
      getPopupContainer={getWindowBodyContainer}
      onCancel={save.isPending ? undefined : onClose}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button disabled={save.isPending} onClick={onClose}>
            取消
          </Button>
          <Button theme="solid" type="primary" loading={save.isPending} onClick={() => void submit()}>
            保存
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {error && <InlineAlert type="danger" description={error} />}
        <ListenerRoutingEditor
          rules={rules}
          unmatched={unmatched}
          onRulesChange={setRules}
          onUnmatchedChange={setUnmatched}
        />
      </div>
    </Modal>
  );
}