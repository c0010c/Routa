import { useDeferredValue, useEffect, useMemo, useState } from "react";
import {
  Button,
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
  TextArea,
  Toast,
  Tooltip,
  Typography,
} from "@douyinfe/semi-ui-19";
import {
  IconExpand,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconShrink,
  IconSort,
} from "@douyinfe/semi-icons";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  commands,
  type ManualNode,
  type NodeGroup,
  type NodeRef,
  type TailnetPeer,
} from "../bindings";
import {
  errorMessage,
  isValidationError,
  useDeleteNodeGroup,
  useModel,
  useSaveManualNode,
  useSaveNodeGroup,
  useSaveSettings,
  useStatus,
  useTestDelays,
  validationText,
} from "../api/client";
import { clearMonitorFocus, useMonitorFocus } from "../api/monitorFocus";
import { visibleExits, visibleListeners } from "../lib/hidden";
import { nodeKey, nodeLabel } from "../lib/refs";
import { ConfirmDeleteModal } from "../components/ConfirmModal";
import { NodePickerModal } from "../components/NodePickerModal";
import {
  ActionMenu,
  getWindowBodyContainer,
  InlineAlert,
  PageFrame,
  PickerTrigger,
} from "../components/Primitives";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import { ListenerFormModal, newListener } from "./ListenersPage";
import {
  buildRawNodeSections,
  matchesSearch,
  NodeFilterChips,
  NodeGlowCard,
  NodeSectionHeader,
  sortNodesByDelay,
  testableProxies,
  toggleMonitorMembers,
  useNodeInventory,
  type NodeVM,
} from "./nodes/shared";
import "./nodes/nodes.css";

function ManualNodeModal({
  initial,
  onClose,
}: {
  initial: ManualNode | null;
  onClose: () => void;
}) {
  const { data: model } = useModel();
  const saveManual = useSaveManualNode({ errorFeedback: "local" });
  const isEdit = Boolean(initial);

  const initialYaml =
    initial && typeof initial.kind === "object" && "Proxy" in initial.kind
      ? JSON.stringify(initial.kind.Proxy.raw, null, 2)
      : "";

  const [name, setName] = useState(initial?.name ?? "");
  const [groups, setGroups] = useState<string[]>(initial?.groups ?? []);
  const [shareLink, setShareLink] = useState("");
  const [yamlText, setYamlText] = useState(initialYaml);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState("");

  const rawNameOf = (raw: unknown): string =>
    raw && typeof raw === "object" && "name" in raw
      ? String((raw as Record<string, unknown>).name ?? "")
      : "";

  const handleParseShare = async () => {
    if (!shareLink.trim()) return;
    setError("");
    setParsing(true);
    try {
      const res = await commands.parseShareLink(shareLink.trim());
      if (res.status === "error") {
        setError(res.error);
      } else {
        const parsedName = rawNameOf(res.data.raw);
        if (!name.trim() && parsedName) setName(parsedName);
        setYamlText(JSON.stringify(res.data.raw, null, 2));
        Toast.success({ content: "已解析分享链接", duration: 1.5, showClose: false });
      }
    } finally {
      setParsing(false);
    }
  };

  const handleSave = async () => {
    setError("");
    if (!yamlText.trim()) {
      setError("请先填写代理 YAML 配置或粘贴分享链接解析");
      return;
    }
    const parsed = await commands.parseProxyYaml(yamlText);
    if (parsed.status === "error") {
      setError(parsed.error);
      return;
    }
    const finalName = name.trim() || rawNameOf(parsed.data.raw);
    if (!finalName) {
      setError("请输入节点名称");
      return;
    }
    const node: ManualNode = {
      id: initial?.id ?? `man-${Date.now()}`,
      name: finalName,
      groups,
      kind: { Proxy: { raw: parsed.data.raw } },
    };
    try {
      await saveManual.mutateAsync(node);
      Toast.success({
        content: isEdit ? "节点已更新" : "手动节点已添加",
        duration: 1.6,
        showClose: false,
      });
      onClose();
    } catch (e) {
      setError(isValidationError(e) ? validationText(e.errors) : errorMessage(e));
    }
  };

  return (
    <Modal
      visible
      title={isEdit ? `编辑手动节点 · ${initial?.name}` : "新增手动节点"}
      onCancel={saveManual.isPending ? undefined : onClose}
      width={600}
      className="routa-fixed-modal routa-modal-h-lg"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button className="routa-btn-neutral" disabled={saveManual.isPending} onClick={onClose}>
            取消
          </Button>
          <Button
            theme="solid"
            type="primary"
            loading={saveManual.isPending}
            onClick={() => void handleSave()}
          >
            {isEdit ? "保存修改" : "添加节点"}
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {error && <InlineAlert type="danger" description={error} />}

        <div>
          <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
            分享链接自动填写（支持 vless / vmess / trojan / ss / hysteria2）
          </Typography.Text>
          <div style={{ display: "flex", gap: 8 }}>
            <Input
              value={shareLink}
              onChange={setShareLink}
              placeholder="粘贴分享链接，如 vless://..."
              style={{ flex: 1 }}
            />
            <Button
              className="routa-btn-neutral"
              loading={parsing}
              onClick={() => void handleParseShare()}
            >
              解析
            </Button>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <div>
            <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
              节点名称
            </Typography.Text>
            <Input value={name} onChange={setName} placeholder="留空则使用配置内名称" />
          </div>
          <div>
            <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
              所属分组
            </Typography.Text>
            <Select
              multiple
              style={{ width: "100%" }}
              placeholder="可选，选择自建分组"
              value={groups}
              onChange={(v) => setGroups(Array.isArray(v) ? v.map(String) : [])}
              optionList={(model?.node_groups ?? []).map((g) => ({
                value: g.id,
                label: g.name,
              }))}
            />
          </div>
        </div>

        <div>
          <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
            代理 YAML 配置
          </Typography.Text>
          <TextArea
            value={yamlText}
            onChange={setYamlText}
            rows={10}
            placeholder={"name: 香港自建\ntype: vless\nserver: example.com\nport: 443\n..."}
            style={{ fontFamily: "Consolas, monospace", fontSize: 12.5 }}
          />
        </div>
      </div>
    </Modal>
  );
}

function TailscaleModal({
  initial,
  onClose,
}: {
  initial: ManualNode | null;
  onClose: () => void;
}) {
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const saveManual = useSaveManualNode({ errorFeedback: "local" });
  const isEdit = Boolean(initial);
  const existingTs =
    initial && typeof initial.kind === "object" && "Tailscale" in initial.kind
      ? initial.kind.Tailscale
      : null;

  const [step, setStep] = useState(0);
  const [name, setName] = useState(initial?.name ?? "");
  const [hostname, setHostname] = useState(existingTs?.hostname ?? "mihomo-ts");
  const [authMode, setAuthMode] = useState<"browser" | "key">(
    existingTs?.auth_key ? "key" : "browser",
  );
  const [authKey, setAuthKey] = useState(existingTs?.auth_key ?? "");
  const [exitNode, setExitNode] = useState(existingTs?.exit_node ?? "");
  const [udp, setUdp] = useState(existingTs?.udp ?? true);
  const [ephemeral, setEphemeral] = useState(existingTs?.ephemeral ?? false);
  const [iface, setIface] = useState<string | null>(existingTs?.interface ?? null);
  const [groups, setGroups] = useState<string[]>(initial?.groups ?? []);
  const [peers, setPeers] = useState<TailnetPeer[]>([]);
  const [loadingPeers, setLoadingPeers] = useState(false);
  const [error, setError] = useState("");

  const proxyKey = name.trim() ? `手动/${name.trim()}` : null;
  const tsRuntime = proxyKey ? status?.tailscale[proxyKey] : undefined;
  const loginUrl =
    tsRuntime && typeof tsRuntime === "object" && "NeedsLogin" in tsRuntime
      ? tsRuntime.NeedsLogin.url
      : null;
  const loggedInIp =
    tsRuntime && typeof tsRuntime === "object" && "LoggedIn" in tsRuntime
      ? tsRuntime.LoggedIn.ip
      : null;

  const handleLoadPeers = async () => {
    setLoadingPeers(true);
    setError("");
    try {
      const res = await commands.tailnetPeers();
      if (res.status === "error") setError(res.error);
      else setPeers(res.data);
    } finally {
      setLoadingPeers(false);
    }
  };

  const handleSave = async () => {
    setError("");
    if (!name.trim()) {
      setError("请输入实例名称");
      return;
    }
    const node: ManualNode = {
      id: initial?.id ?? `man-ts-${Date.now()}`,
      name: name.trim(),
      groups,
      kind: {
        Tailscale: {
          hostname: hostname.trim() || "mihomo-ts",
          exit_node: exitNode.trim(),
          ephemeral,
          udp,
          auth_key: authMode === "key" && authKey.trim() ? authKey.trim() : null,
          interface: iface,
        },
      },
    };
    try {
      await saveManual.mutateAsync(node);
      Toast.success({
        content: isEdit ? "Tailscale 实例已更新" : "Tailscale 实例已创建",
        duration: 1.6,
        showClose: false,
      });
      onClose();
    } catch (e) {
      setError(isValidationError(e) ? validationText(e.errors) : errorMessage(e));
    }
  };

  return (
    <Modal
      visible
      title={isEdit ? `Tailscale 实例 · ${initial?.name}` : "新建 Tailscale 实例"}
      onCancel={saveManual.isPending ? undefined : onClose}
      width={600}
      className="routa-fixed-modal routa-modal-h-lg"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
          <Button
            className="routa-btn-neutral"
            disabled={step === 0 || saveManual.isPending}
            onClick={() => setStep((s) => Math.max(0, s - 1))}
          >
            上一步
          </Button>
          <div style={{ display: "flex", gap: 8 }}>
            <Button className="routa-btn-neutral" disabled={saveManual.isPending} onClick={onClose}>
              取消
            </Button>
            {step < 2 ? (
              <Button
                theme="solid"
                type="primary"
                onClick={() => {
                  if (step === 0 && !name.trim()) {
                    setError("请输入实例名称");
                    return;
                  }
                  setError("");
                  setStep((s) => s + 1);
                }}
              >
                下一步
              </Button>
            ) : (
              <Button
                theme="solid"
                type="primary"
                loading={saveManual.isPending}
                onClick={() => void handleSave()}
              >
                保存实例
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <Steps type="basic" size="small" current={step} onChange={setStep}>
          <Steps.Step title="命名配置" />
          <Steps.Step title="登录授权" />
          <Steps.Step title="出口与验证" />
        </Steps>

        {error && <InlineAlert type="danger" description={error} />}

        {step === 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
                节点显示名称
              </Typography.Text>
              <Input value={name} onChange={setName} placeholder="例如：公司内网 Mac mini" />
            </div>
            <div>
              <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
                所属分组
              </Typography.Text>
              <Select
                multiple
                style={{ width: "100%" }}
                value={groups}
                onChange={(v) => setGroups(Array.isArray(v) ? v.map(String) : [])}
                optionList={(model?.node_groups ?? []).map((g) => ({
                  value: g.id,
                  label: g.name,
                }))}
              />
            </div>
            <Collapse>
              <Collapse.Panel
                itemKey="adv"
                header={
                  <span style={{ fontSize: 13 }}>
                    高级选项{" "}
                    <span style={{ color: "#8c96a6", fontWeight: 400, marginLeft: 6 }}>
                      {hostname} · {udp ? "UDP 开启" : "UDP 关闭"}
                    </span>
                  </span>
                }
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 4 }}>
                  <div>
                    <Typography.Text size="small" type="secondary" style={{ display: "block", marginBottom: 4 }}>
                      Tailnet 主机名
                    </Typography.Text>
                    <Input size="small" value={hostname} onChange={setHostname} />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <Typography.Text size="small">允许 UDP 转发</Typography.Text>
                    <Switch size="small" checked={udp} onChange={setUdp} />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <Typography.Text size="small">临时节点（Ephemeral）</Typography.Text>
                    <Switch size="small" checked={ephemeral} onChange={setEphemeral} />
                  </div>
                  <div>
                    <Typography.Text size="small" type="secondary" style={{ display: "block", marginBottom: 4 }}>
                      绑定网卡
                    </Typography.Text>
                    <Select
                      size="small"
                      style={{ width: "100%" }}
                      value={iface ?? "__auto__"}
                      onChange={(v) => setIface(v === "__auto__" ? null : String(v))}
                      optionList={[
                        { value: "__auto__", label: "系统默认网卡" },
                        ...(status?.interfaces ?? []).map((n) => ({
                          value: n.guid,
                          label: n.friendly_name,
                        })),
                      ]}
                    />
                  </div>
                </div>
              </Collapse.Panel>
            </Collapse>
          </div>
        )}

        {step === 1 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
                授权方式
              </Typography.Text>
              <RadioGroup
                type="button"
                value={authMode}
                onChange={(e) => setAuthMode(e.target.value as "browser" | "key")}
              >
                <Radio value="browser">浏览器授权</Radio>
                <Radio value="key">Auth Key</Radio>
              </RadioGroup>
            </div>

            {authMode === "key" ? (
              <div>
                <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
                  Tailscale Auth Key
                </Typography.Text>
                <Input
                  mode="password"
                  value={authKey}
                  onChange={setAuthKey}
                  placeholder="tskey-auth-..."
                />
              </div>
            ) : (
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: "#f8fafc",
                  border: "1px solid #e5e8ef",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                {loggedInIp ? (
                  <InlineAlert type="success" description={`已登录 Tailnet，分配 IP：${loggedInIp}`} />
                ) : loginUrl ? (
                  <>
                    <Typography.Text size="small">
                      内核已生成 Tailscale 授权链接，点击下方按钮在浏览器中完成登录：
                    </Typography.Text>
                    <Button
                      size="small"
                      theme="solid"
                      type="primary"
                      style={{ alignSelf: "flex-start" }}
                      onClick={() => void commands.openLoginUrl(loginUrl)}
                    >
                      打开浏览器授权
                    </Button>
                  </>
                ) : (
                  <Typography.Text size="small" type="secondary">
                    保存实例后内核会自动请求登录链接；届时可点击节点卡片上的「去登录」完成浏览器授权。
                  </Typography.Text>
                )}
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <Typography.Text size="small" strong>
                  Exit Node（可选，留空仅访问 Tailnet 内网）
                </Typography.Text>
                <Button
                  size="small"
                  className="routa-btn-neutral"
                  loading={loadingPeers}
                  onClick={() => void handleLoadPeers()}
                >
                  获取 Tailnet 节点
                </Button>
              </div>
              <Input
                value={exitNode}
                onChange={setExitNode}
                placeholder="输入 Exit Node 主机名或 Tailnet IP（留空表示仅内网）"
              />
            </div>

            {peers.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {peers
                  .filter((p) => p.exit_node_option)
                  .map((p) => (
                    <button
                      key={p.dns_name || p.host_name}
                      type="button"
                      onClick={() => setExitNode(p.ips[0] ?? p.host_name)}
                      style={{
                        border: "1px solid #e5e8ef",
                        background: "#ffffff",
                        borderRadius: 8,
                        padding: "8px 10px",
                        display: "flex",
                        justifyContent: "space-between",
                        cursor: "pointer",
                        textAlign: "left",
                      }}
                    >
                      <span style={{ fontWeight: 600, fontSize: 13 }}>{p.host_name}</span>
                      <span className="tabular-nums" style={{ fontSize: 12, color: "#647082" }}>
                        {p.ips[0] ?? ""} {p.online ? "· 在线" : "· 离线"}
                      </span>
                    </button>
                  ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

function ImportYamlModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [yamlText, setYamlText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const handleImport = async () => {
    setError("");
    if (!yamlText.trim()) {
      setError("请粘贴代理 YAML 列表");
      return;
    }
    setBusy(true);
    try {
      const parsed = await commands.parseProxyYamlBatch(yamlText);
      if (parsed.status === "error") {
        setError(parsed.error);
        return;
      }
      const nodes: ManualNode[] = parsed.data.map((p, i) => {
        const rawName =
          p.raw && typeof p.raw === "object" && "name" in p.raw
            ? String((p.raw as Record<string, unknown>).name ?? "")
            : "";
        return {
          id: `man-${Date.now()}-${i}`,
          name: rawName || `导入节点 ${i + 1}`,
          groups: [],
          kind: { Proxy: { raw: p.raw } },
        };
      });
      const saved = await commands.saveManualNodes(nodes);
      if (saved.status === "error") {
        setError(validationText(saved.error));
        return;
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["model"] }),
        qc.invalidateQueries({ queryKey: ["status"] }),
      ]);
      Toast.success({
        content: `已批量导入 ${nodes.length} 个手动节点`,
        duration: 1.8,
        showClose: false,
      });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      visible
      title="批量导入 YAML 节点"
      onCancel={busy ? undefined : onClose}
      width={600}
      className="routa-fixed-modal routa-modal-h-md"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button className="routa-btn-neutral" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button theme="solid" type="primary" loading={busy} onClick={() => void handleImport()}>
            导入节点
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {error && <InlineAlert type="danger" description={error} />}
        <Typography.Text type="secondary" size="small">
          支持粘贴 mihomo 的 <code>proxies:</code> 片段或单个/多个 YAML 节点对象。
        </Typography.Text>
        <TextArea
          value={yamlText}
          onChange={setYamlText}
          rows={12}
          placeholder={"proxies:\n  - name: 节点A\n    type: vless\n    ..."}
          style={{ fontFamily: "Consolas, monospace", fontSize: 12.5 }}
        />
      </div>
    </Modal>
  );
}

function NodeGroupModal({
  initial,
  onClose,
}: {
  initial: NodeGroup | null;
  onClose: () => void;
}) {
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const saveGroup = useSaveNodeGroup({ errorFeedback: "local" });
  const { allNodes } = useNodeInventory({ model, status });
  const isEdit = Boolean(initial);

  const [name, setName] = useState(initial?.name ?? "");
  const [memberKeys, setMemberKeys] = useState<string[]>(
    (initial?.members ?? []).map(nodeKey),
  );
  const [error, setError] = useState("");

  const handleSave = async () => {
    setError("");
    if (!name.trim()) {
      setError("请输入分组名称");
      return;
    }
    const members = memberKeys
      .map((k) => allNodes.find((n) => n.key === k)?.ref)
      .filter((r): r is NodeRef => Boolean(r));
    try {
      await saveGroup.mutateAsync({
        id: initial?.id ?? `grp-${Date.now()}`,
        name: name.trim(),
        members,
      });
      Toast.success({
        content: isEdit ? "分组已更新" : "分组已创建",
        duration: 1.6,
        showClose: false,
      });
      onClose();
    } catch (e) {
      setError(isValidationError(e) ? validationText(e.errors) : errorMessage(e));
    }
  };

  return (
    <Modal
      visible
      title={isEdit ? `编辑分组 · ${initial?.name}` : "新建分组"}
      onCancel={saveGroup.isPending ? undefined : onClose}
      width={520}
      className="routa-fixed-modal routa-modal-h-sm"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button className="routa-btn-neutral" disabled={saveGroup.isPending} onClick={onClose}>
            取消
          </Button>
          <Button
            theme="solid"
            type="primary"
            loading={saveGroup.isPending}
            onClick={() => void handleSave()}
          >
            {isEdit ? "保存修改" : "创建分组"}
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {error && <InlineAlert type="danger" description={error} />}
        <div>
          <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
            分组名称
          </Typography.Text>
          <Input value={name} onChange={setName} placeholder="例如：港新主力组" />
        </div>
        <div>
          <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
            包含节点
          </Typography.Text>
          <Select
            multiple
            filter
            style={{ width: "100%" }}
            placeholder="搜索并选择节点加入该分组"
            value={memberKeys}
            onChange={(v) => setMemberKeys(Array.isArray(v) ? v.map(String) : [])}
            optionList={allNodes.map((n) => ({
              value: n.key,
              label: `${n.name}（${n.sourceName}）`,
            }))}
          />
        </div>
      </div>
    </Modal>
  );
}

export function NodesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const testDelays = useTestDelays();
  const saveSettings = useSaveSettings();
  const deleteGroup = useDeleteNodeGroup();
  const monitorFocus = useMonitorFocus();
  const { showError } = useApplyResult();

  const { allNodes, sortDelays, countFailures } = useNodeInventory({
    model,
    status,
    waiting: testDelays.waiting,
  });
  const coreRunning = status?.core === "Running";

  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [groupFilter, setGroupFilter] = useState<string>(() => {
    const sub = searchParams.get("sub");
    return sub ? `sub:${sub}` : "all";
  });
  const [sortByDelay, setSortByDelay] = useState(false);
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [highlightKey, setHighlightKey] = useState<string | null>(null);

  const [manualModal, setManualModal] = useState<{ open: boolean; node: ManualNode | null }>({
    open: false,
    node: null,
  });
  const [tsModal, setTsModal] = useState<{ open: boolean; node: ManualNode | null }>({
    open: false,
    node: null,
  });
  const [yamlOpen, setYamlOpen] = useState(false);
  const [groupModal, setGroupModal] = useState<{ open: boolean; group: NodeGroup | null }>({
    open: false,
    group: null,
  });
  const [newProxyNode, setNewProxyNode] = useState<NodeRef | null>(null);
  const [deletingNode, setDeletingNode] = useState<ManualNode | null>(null);
  const [deleteReplacement, setDeleteReplacement] = useState<NodeRef | null>(null);
  const [pickingDeleteRep, setPickingDeleteRep] = useState(false);
  const [deleteNodeBusy, setDeleteNodeBusy] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState<NodeGroup | null>(null);

  // Consume monitor-focus from notification click: expand section, scroll & highlight card.
  useEffect(() => {
    if (!monitorFocus || typeof monitorFocus !== "object" || !("Node" in monitorFocus)) return;
    const ref = monitorFocus.Node;
    const targetKey = nodeKey(ref);
    setSearch("");
    setGroupFilter("all");
    const targetSecId = "subscription_id" in ref ? `sub:${ref.subscription_id}` : "manual";
    setOpenMap((m) => ({ ...m, [targetSecId]: true }));
    setHighlightKey(targetKey);
    clearMonitorFocus();

    const scrollTimer = window.setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-node-key="${CSS.escape(targetKey)}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 120);
    const clearTimer = window.setTimeout(() => setHighlightKey(null), 3500);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [monitorFocus]);

  const hasSearch = Boolean(deferredSearch.trim());

  const allRawSections = useMemo(
    () =>
      buildRawNodeSections({
        nodes: allNodes,
        nodeGroups: model?.node_groups ?? [],
        subscriptions: model?.subscriptions ?? [],
        includeEmpty: true,
      }),
    [allNodes, model],
  );

  const sectionsWithMatches = useMemo(
    () =>
      allRawSections.map((sec) => ({
        ...sec,
        matched: hasSearch
          ? sec.nodes.filter((n) => matchesSearch(n, deferredSearch, sec.name, true))
          : sec.nodes,
      })),
    [allRawSections, hasSearch, deferredSearch],
  );

  const effectiveFilter = useMemo(() => {
    if (groupFilter === "all") return "all";
    return allRawSections.some((s) => s.id === groupFilter) ? groupFilter : "all";
  }, [groupFilter, allRawSections]);

  const isSingleSection = effectiveFilter !== "all";
  const allPillCount = useMemo(() => {
    if (!hasSearch) return allNodes.length;
    return new Set(sectionsWithMatches.flatMap((s) => s.matched.map((n) => n.key))).size;
  }, [hasSearch, allNodes.length, sectionsWithMatches]);

  const sections = useMemo(() => {
    const base = isSingleSection
      ? sectionsWithMatches.filter((s) => s.id === effectiveFilter)
      : sectionsWithMatches;

    return base.flatMap((sec) => {
      if (hasSearch && sec.matched.length === 0) return [];
      const shown = sortByDelay ? sortNodesByDelay(sec.matched, sortDelays) : sec.matched;
      const open = isSingleSection ? true : hasSearch ? true : (openMap[sec.id] ?? true);
      return [{ ...sec, nodes: shown, open, failCount: countFailures(shown) }];
    });
  }, [sectionsWithMatches, isSingleSection, effectiveFilter, hasSearch, sortByDelay, sortDelays, openMap, countFailures]);

  const customPills = sectionsWithMatches.filter((s) => s.kind === "custom");
  const sourcePills = sectionsWithMatches.filter((s) => s.kind !== "custom");
  const targetProxies = useMemo(
    () => testableProxies(sections.flatMap((s) => s.nodes)),
    [sections],
  );
  const anyPending = targetProxies.some((p) => testDelays.waiting(p, status?.delays[p]));
  const anyCollapsed = !isSingleSection && sections.some((s) => !s.open);

  const handleToggleMonitor = async (n: NodeVM) => {
    if (!model) return;
    const nm = model.settings.node_monitor;
    const { watched, nextMembers } = toggleMonitorMembers(nm.members, n.ref);
    await saveSettings.mutateAsync({
      ...model.settings,
      node_monitor: { ...nm, enabled: true, members: nextMembers },
    });
    Toast.success({
      content: watched ? `已将「${n.name}」移出监测` : `已将「${n.name}」加入监测`,
      duration: 1.6,
      showClose: false,
    });
  };

  const handleConfirmDeleteNode = async () => {
    if (!deletingNode) return;
    setDeleteNodeBusy(true);
    try {
      const res = await commands.deleteManualNodeReplacing(deletingNode.id, deleteReplacement);
      if (res.status === "error") {
        showError(validationText(res.error));
        return;
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["model"] }),
        qc.invalidateQueries({ queryKey: ["status"] }),
      ]);
      Toast.success({ content: `已删除节点「${deletingNode.name}」`, duration: 1.6, showClose: false });
      setDeletingNode(null);
      setDeleteReplacement(null);
    } finally {
      setDeleteNodeBusy(false);
    }
  };

  const deletingNodeUsages = useMemo(() => {
    if (!deletingNode || !model) return [];
    const isTarget = (r: NodeRef) => "manual_id" in r && r.manual_id === deletingNode.id;
    const used: string[] = [];
    const exits = visibleExits(model);
    const listeners = visibleListeners(model);
    for (const ex of exits) {
      if (
        typeof ex.kind === "object" &&
        ("Node" in ex.kind
          ? isTarget(ex.kind.Node.node)
          : ex.kind.Group.members.some((m) => !("group" in m) && isTarget(m)))
      ) {
        listeners.filter((l) => l.exit === ex.id).forEach((l) => used.push(`代理「${l.name}」`));
      }
    }
    model.process_routing.rules
      .filter((r) => r.node && isTarget(r.node))
      .forEach((r) => used.push(`规则「${r.name || r.processes[0]?.value || "分流规则"}」`));
    return Array.from(new Set(used));
  }, [deletingNode, model]);

  const listeners = useMemo(() => (model ? visibleListeners(model) : []), [model]);

  return (
    <PageFrame
      title="节点"
      extra={
        <Dropdown
          trigger="click"
          clickToHide
          position="bottomRight"
          render={
            <Dropdown.Menu>
              <Dropdown.Item onClick={() => setManualModal({ open: true, node: null })}>
                新增手动节点
              </Dropdown.Item>
              <Dropdown.Item onClick={() => setTsModal({ open: true, node: null })}>
                新增 Tailscale 实例
              </Dropdown.Item>
              <Dropdown.Item onClick={() => setYamlOpen(true)}>导入 YAML</Dropdown.Item>
              <Dropdown.Divider />
              <Dropdown.Item onClick={() => setGroupModal({ open: true, group: null })}>
                新建分组
              </Dropdown.Item>
            </Dropdown.Menu>
          }
        >
          <span style={{ display: "inline-flex" }}>
            <Button theme="solid" type="primary" icon={<IconPlus />}>
              新增
            </Button>
          </span>
        </Dropdown>
      }
      toolbar={
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <Input
              prefix={<IconSearch />}
              placeholder="搜索节点、来源、协议或地址"
              value={search}
              onChange={setSearch}
              showClear
              style={{ flex: 1, minWidth: 220, maxWidth: 360 }}
            />
            <Button
              icon={<IconRefresh />}
              className="routa-btn-neutral"
              loading={anyPending}
              disabled={!coreRunning || targetProxies.length === 0}
              onClick={() => testDelays.mutate(targetProxies)}
            >
              {anyPending ? "测量中…" : "测延迟"}
            </Button>
            <Tooltip content={sortByDelay ? "恢复默认排序" : "按延迟排序"}>
              <span style={{ display: "inline-flex" }}>
                <Button
                  icon={<IconSort />}
                  aria-label={sortByDelay ? "恢复默认排序" : "按延迟排序"}
                  type={sortByDelay ? "primary" : "tertiary"}
                  theme={sortByDelay ? "light" : "borderless"}
                  className={sortByDelay ? undefined : "routa-btn-neutral"}
                  onClick={() => setSortByDelay((s) => !s)}
                />
              </span>
            </Tooltip>
            <Tooltip content={anyCollapsed ? "全部展开" : "全部折叠"}>
              <span style={{ display: "inline-flex" }}>
                <Button
                  icon={anyCollapsed ? <IconExpand /> : <IconShrink />}
                  aria-label={anyCollapsed ? "全部展开" : "全部折叠"}
                  type="tertiary"
                  disabled={isSingleSection || sections.length === 0}
                  className="routa-btn-neutral"
                  onClick={() => {
                    const next: Record<string, boolean> = {};
                    sections.forEach((s) => {
                      next[s.id] = anyCollapsed;
                    });
                    setOpenMap((prev) => ({ ...prev, ...next }));
                  }}
                />
              </span>
            </Tooltip>
          </div>

          {allRawSections.length > 0 && (
            <NodeFilterChips
              effectiveFilter={effectiveFilter}
              hasSearch={hasSearch}
              allCount={allPillCount}
              customPills={customPills}
              sourcePills={sourcePills}
              onSelect={(id) => {
                const next = id !== "all" && effectiveFilter === id ? "all" : id;
                setGroupFilter(next);
                if (searchParams.has("sub")) setSearchParams({});
              }}
            />
          )}
        </div>
      }
    >
      {sections.length === 0 ? (
        <div style={{ padding: "64px 0", display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
          <Empty description={hasSearch ? "未找到匹配节点" : "暂无节点，请先添加订阅或手动节点"} />
          {hasSearch && (
            <Button size="small" className="routa-btn-neutral" onClick={() => setSearch("")}>
              清空筛选条件
            </Button>
          )}
        </div>
      ) : (
        <div className="nd-a-sections">
          {sections.map((sec) => {
            const secProxies = testableProxies(sec.nodes);
            const secPending = secProxies.some((p) =>
              testDelays.waiting(p, status?.delays[p]),
            );
            return (
              <section key={sec.id} className="nd-a-section">
                <NodeSectionHeader
                  section={sec}
                  open={sec.open}
                  coreRunning={coreRunning}
                  secPending={secPending}
                  onToggle={() =>
                    !isSingleSection &&
                    setOpenMap((m) => ({ ...m, [sec.id]: !sec.open }))
                  }
                  onTestGroup={(p) => testDelays.mutate(p)}
                  extraTool={
                    sec.kind === "custom" && sec.group ? (
                      <ActionMenu
                        label={sec.group.name}
                        items={[
                          {
                            label: "编辑分组",
                            onClick: () => setGroupModal({ open: true, group: sec.group! }),
                          },
                          {
                            label: "删除分组",
                            danger: true,
                            dividerBefore: true,
                            onClick: () => setDeletingGroup(sec.group!),
                          },
                        ]}
                      />
                    ) : undefined
                  }
                />

                {sec.open && (
                  <div className="nd-a-grid">
                    {sec.nodes.map((n) => (
                      <NodeGlowCard
                        key={`${sec.id}:${n.key}`}
                        node={n}
                        showSource={sec.kind === "custom"}
                        coreRunning={coreRunning}
                        highlighted={highlightKey === n.key}
                        onTestDelay={() => testDelays.mutate([n.proxy])}
                        onTailscaleSetup={
                          n.manual && n.sourceKind === "tailscale"
                            ? () => setTsModal({ open: true, node: n.manual! })
                            : undefined
                        }
                        actions={
                          <ActionMenu
                            label={n.name}
                            items={[
                              {
                                label: "用于新代理",
                                onClick: () => setNewProxyNode(n.ref),
                              },
                              {
                                label: "测延迟",
                                disabled: !coreRunning || !n.canTestDelay,
                                onClick: () => testDelays.mutate([n.proxy]),
                              },
                              {
                                label: n.monitored ? "移出监测" : "加入监测",
                                onClick: () => void handleToggleMonitor(n),
                              },
                              ...(n.manual
                                ? [
                                    {
                                      label:
                                        n.sourceKind === "tailscale"
                                          ? "登录与出口设置"
                                          : "编辑节点",
                                      dividerBefore: true,
                                      onClick: () =>
                                        n.sourceKind === "tailscale"
                                          ? setTsModal({ open: true, node: n.manual! })
                                          : setManualModal({ open: true, node: n.manual! }),
                                    },
                                    {
                                      label: "删除节点",
                                      danger: true,
                                      onClick: () => {
                                        setDeleteReplacement(null);
                                        setDeletingNode(n.manual!);
                                      },
                                    },
                                  ]
                                : []),
                            ]}
                          />
                        }
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {manualModal.open && (
        <ManualNodeModal
          initial={manualModal.node}
          onClose={() => setManualModal({ open: false, node: null })}
        />
      )}

      {tsModal.open && (
        <TailscaleModal
          initial={tsModal.node}
          onClose={() => setTsModal({ open: false, node: null })}
        />
      )}

      {yamlOpen && <ImportYamlModal onClose={() => setYamlOpen(false)} />}

      {groupModal.open && (
        <NodeGroupModal
          initial={groupModal.group}
          onClose={() => setGroupModal({ open: false, group: null })}
        />
      )}

      {newProxyNode && (
        <ListenerFormModal
          listener={newListener(listeners)}
          initialNode={newProxyNode}
          onClose={() => setNewProxyNode(null)}
        />
      )}

      <Modal
        visible={deletingNode !== null}
        title="删除手动节点"
        onCancel={deleteNodeBusy ? undefined : () => setDeletingNode(null)}
        width={480}
        className="routa-fixed-modal"
        getPopupContainer={getWindowBodyContainer}
        footer={
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button
              className="routa-btn-neutral"
              disabled={deleteNodeBusy}
              onClick={() => setDeletingNode(null)}
            >
              取消
            </Button>
            <Button
              theme="solid"
              type="danger"
              loading={deleteNodeBusy}
              onClick={() => void handleConfirmDeleteNode()}
            >
              确认删除
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <Typography.Text>
            确定要删除手动节点「<strong>{deletingNode?.name}</strong>」吗？
          </Typography.Text>
          {deletingNodeUsages.length > 0 && (
            <>
              <InlineAlert
                type="warning"
                description={`该节点正被以下配置使用：${deletingNodeUsages.join("、")}。可选择替代节点一并切换，留空则将对应出口改为直连或停用规则。`}
              />
              <PickerTrigger
                label={
                  deleteReplacement && model
                    ? nodeLabel(model, deleteReplacement)
                    : "选择替代节点（可选）"
                }
                hasValue={Boolean(deleteReplacement)}
                onClick={() => setPickingDeleteRep(true)}
              />
            </>
          )}
        </div>
      </Modal>

      {pickingDeleteRep && (
        <NodePickerModal
          visible
          nested
          title="选择替代节点"
          value={deleteReplacement}
          onCancel={() => setPickingDeleteRep(false)}
          onPick={(node) => {
            setDeleteReplacement(node);
            setPickingDeleteRep(false);
          }}
        />
      )}

      <ConfirmDeleteModal
        visible={deletingGroup !== null}
        title="删除分组"
        text={`确定要删除自建分组「${deletingGroup?.name ?? ""}」吗？不会删除分组内引用的节点本身。`}
        loading={deleteGroup.isPending}
        onCancel={() => setDeletingGroup(null)}
        onConfirm={async () => {
          if (!deletingGroup) return;
          await deleteGroup.mutateAsync(deletingGroup.id);
          setDeletingGroup(null);
        }}
      />
    </PageFrame>
  );
}
