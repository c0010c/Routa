import { useState } from "react";
import { Toast } from "@douyinfe/semi-ui-19";
import { useNavigate } from "react-router-dom";
import type { NodeRef, ProcessRule } from "../bindings";
import { errorMessage, useModel, useStatus, useTestDelays } from "../api/client";
import { desktopApi, useDesktopMutation } from "../api/desktop";
import { useDeleteProcessRule } from "../api/procroute";
import { ruleNode, ruleLabel } from "../lib/processRule";
import { proxyNameOf } from "../lib/refs";
import { ConfirmDeleteModal } from "../components/ConfirmModal";
import { NodePickerModal } from "../components/NodePickerModal";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import { AppConfigModal } from "./apps/AppConfigModal";
import {
  ProcessRuleFormModal,
  RuleFlowsSideSheet,
  useProcessRoutingModel,
} from "./process-routing/shared";
import { SchemePipeline } from "./process-routing/SchemePipeline";

export function ProcessRoutingPage() {
  const navigate = useNavigate();
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const testDelays = useTestDelays();
  const deleteRule = useDeleteProcessRule();
  const desktopMut = useDesktopMutation((fn: () => Promise<unknown>) => fn());
  const { showError } = useApplyResult();
  const { items } = useProcessRoutingModel();

  const [editing, setEditing] = useState<{ rule?: ProcessRule } | null>(null);
  const [convertingRule, setConvertingRule] = useState<ProcessRule | null>(null);
  const [deleting, setDeleting] = useState<ProcessRule | null>(null);
  const [viewingRuleId, setViewingRuleId] = useState<string | null>(null);
  const [pickingForRule, setPickingForRule] = useState<ProcessRule | null>(null);

  const viewingVm = viewingRuleId
    ? (items.find((vm) => vm.rule.id === viewingRuleId) ?? null)
    : null;

  const handlePickNode = async (rule: ProcessRule, node: NodeRef) => {
    setPickingForRule(null);
    try {
      await desktopMut.mutateAsync(() => desktopApi.changeNode(rule.id, node));
      Toast.success({ content: "规则出口节点已更新", duration: 1.6, showClose: false });
      if (status?.core === "Running" && model) {
        const proxy = proxyNameOf(model, node);
        if (proxy) testDelays.mutate([proxy]);
      }
    } catch (e) {
      showError(errorMessage(e));
    }
  };

  const callbacks = {
    onNewRule: () => setEditing({}),
    onEditRule: (rule: ProcessRule) => setEditing({ rule }),
    onDeleteRule: (rule: ProcessRule) => setDeleting(rule),
    onConvertToApp: (rule: ProcessRule) => setConvertingRule(rule),
    onPickNode: (rule: ProcessRule) => setPickingForRule(rule),
    onViewFlows: (ruleId: string) => setViewingRuleId(ruleId),
  };

  return (
    <div
      style={{
        position: "relative",
        height: "100%",
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
      }}
    >
      <SchemePipeline {...callbacks} />

      {editing !== null && (
        <ProcessRuleFormModal rule={editing.rule} onClose={() => setEditing(null)} />
      )}

      {convertingRule && (
        <AppConfigModal
          visible
          fromRule={convertingRule}
          onCancel={() => setConvertingRule(null)}
          onSaved={() => {
            setConvertingRule(null);
            navigate("/apps");
          }}
        />
      )}

      {pickingForRule && (
        <NodePickerModal
          visible
          title={`选择节点 · ${ruleLabel(pickingForRule)}`}
          value={ruleNode(pickingForRule)}
          onCancel={() => setPickingForRule(null)}
          onPick={(node) => void handlePickNode(pickingForRule, node)}
        />
      )}

      {deleting && (
        <ConfirmDeleteModal
          visible
          loading={deleteRule.isPending}
          text={`确定删除规则「${ruleLabel(deleting)}」吗？它包含的 ${deleting.processes.length} 个进程都将不再分流。`}
          onConfirm={async () => {
            await deleteRule.mutateAsync(deleting.id);
            setDeleting(null);
            Toast.success({ content: "已删除分流规则", duration: 1.6, showClose: false });
          }}
          onCancel={() => setDeleting(null)}
        />
      )}

      <RuleFlowsSideSheet
        vm={viewingVm}
        onClose={() => setViewingRuleId(null)}
      />
    </div>
  );
}
