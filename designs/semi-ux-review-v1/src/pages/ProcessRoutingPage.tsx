import { useEffect, useState } from 'react';
import { useDiffAnnotations } from '../components/DiffAnnotations';
import { useRouta } from '../store/RoutaStore';
import type { ProcessRule } from '../types/routa';
import { ruleLabel } from '../lib/refs';
import { ConfirmDeleteModal } from '../components/ConfirmModal';
import { NodePickerModal } from '../components/NodePickerModal';
import { AppConfigModal } from './ai/AppConfigModal';
import {
  ProcessRuleFormModal,
  RuleFlowsSideSheet,
  useProcessRoutingModel,
} from './process-routing/shared';
import { SchemePipeline } from './process-routing/SchemePipeline';
import './process-routing/process-routing.css';

export function ProcessRoutingPage() {
  const { changeProcessRuleNode, deleteProcessRule, setRoute } = useRouta();
  const { items } = useProcessRoutingModel();
  const { ruleModalSignal } = useDiffAnnotations();

  const [editing, setEditing] = useState<{ rule?: ProcessRule } | null>(null);

  useEffect(() => {
    if (ruleModalSignal > 0) {
      setEditing({});
    }
  }, [ruleModalSignal]);
  const [convertingRule, setConvertingRule] = useState<ProcessRule | null>(null);
  const [deleting, setDeleting] = useState<ProcessRule | null>(null);
  const [viewingRuleId, setViewingRuleId] = useState<string | null>(null);
  const [pickingForRule, setPickingForRule] = useState<ProcessRule | null>(null);

  const viewingVm = viewingRuleId ? items.find((vm) => vm.rule.id === viewingRuleId) ?? null : null;

  const callbacks = {
    onNewRule: () => setEditing({}),
    onEditRule: (rule: ProcessRule) => setEditing({ rule }),
    onDeleteRule: (rule: ProcessRule) => setDeleting(rule),
    onConvertToApp: (rule: ProcessRule) => setConvertingRule(rule),
    onPickNode: (rule: ProcessRule) => setPickingForRule(rule),
    onViewFlows: (ruleId: string) => setViewingRuleId(ruleId),
  };

  return (
    <div className="pr-page-host">
      <SchemePipeline {...callbacks} />

      {editing !== null && <ProcessRuleFormModal rule={editing.rule} onClose={() => setEditing(null)} />}

      {convertingRule && (
        <AppConfigModal
          visible
          fromRule={convertingRule}
          onCancel={() => setConvertingRule(null)}
          onSaved={() => setRoute('ai-apps')}
        />
      )}

      {pickingForRule && (
        <NodePickerModal
          visible
          title={`选择节点 · ${ruleLabel(pickingForRule)}`}
          value={pickingForRule.node}
          onCancel={() => setPickingForRule(null)}
          onPick={(node) => {
            changeProcessRuleNode(pickingForRule.id, node);
            setPickingForRule(null);
          }}
        />
      )}

      {deleting && (
        <ConfirmDeleteModal
          visible
          text={`确定删除规则「${ruleLabel(deleting)}」吗？它包含的 ${deleting.processes.length} 个进程都将不再分流。`}
          onConfirm={() => deleteProcessRule(deleting.id)}
          onCancel={() => setDeleting(null)}
        />
      )}

      <RuleFlowsSideSheet vm={viewingVm} onClose={() => setViewingRuleId(null)} />
    </div>
  );
}
