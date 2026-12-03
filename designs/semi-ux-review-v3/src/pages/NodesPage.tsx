import { useEffect, useState } from 'react';
import { useRouta } from '../store/RoutaStore';
import type { Listener, ManualNode, NodeGroup, NodeRef } from '../types/routa';
import { ListenerFormModal, newListener } from './ListenersPage';
import {
  BatchYamlModal,
  createEmptyManualNode,
  createEmptyNodeGroup,
  createEmptyTailscaleNode,
  DeleteNodeResourceModal,
  ManualNodeModal,
  NodeGroupModal,
  TailscaleModal,
  type DeleteTarget,
  type NodeModalCallbacks,
} from './nodes/shared';
import { SchemeGlowGrid } from './nodes/SchemeGlowGrid';
import './nodes/nodes.css';

export function NodesPage() {
  const { listeners, nodeSourceFilter } = useRouta();
  const [showBackToSubs, setShowBackToSubs] = useState(() => Boolean(nodeSourceFilter));
  const [editingManual, setEditingManual] = useState<ManualNode | null>(null);
  const [editingTs, setEditingTs] = useState<ManualNode | null>(null);
  const [editingGroup, setEditingGroup] = useState<NodeGroup | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [deletingTarget, setDeletingTarget] = useState<DeleteTarget | null>(null);
  const [creatingProxy, setCreatingProxy] = useState<{
    listener: Listener;
    initialNode: NodeRef;
  } | null>(null);

  useEffect(() => {
    if (nodeSourceFilter) {
      setShowBackToSubs(true);
    }
  }, [nodeSourceFilter]);

  const callbacks: NodeModalCallbacks = {
    showBackToSubs,
    onNewManual: () => setEditingManual(createEmptyManualNode()),
    onNewTailscale: () => setEditingTs(createEmptyTailscaleNode()),
    onImportYaml: () => setBatchOpen(true),
    onNewGroup: () => setEditingGroup(createEmptyNodeGroup()),
    onCreateProxyFromNode: (node) =>
      setCreatingProxy({
        listener: { ...newListener(listeners), name: node.name },
        initialNode: node.ref,
      }),
    onEditManual: (node) => setEditingManual(node),
    onEditTailscale: (node) => setEditingTs(node),
    onEditGroup: (group) => setEditingGroup(group),
    onRequestDeleteNode: (node) => setDeletingTarget({ kind: 'node', node }),
    onRequestDeleteGroup: (group) => setDeletingTarget({ kind: 'group', group }),
  };

  return (
    <div className="nd-page-host">
      <SchemeGlowGrid {...callbacks} />

      {editingManual && <ManualNodeModal node={editingManual} onClose={() => setEditingManual(null)} />}
      {editingTs && <TailscaleModal node={editingTs} onClose={() => setEditingTs(null)} />}
      {editingGroup && <NodeGroupModal group={editingGroup} onClose={() => setEditingGroup(null)} />}
      {batchOpen && <BatchYamlModal onClose={() => setBatchOpen(false)} />}
      {deletingTarget && (
        <DeleteNodeResourceModal target={deletingTarget} onClose={() => setDeletingTarget(null)} />
      )}
      {creatingProxy && (
        <ListenerFormModal
          listener={creatingProxy.listener}
          initialNode={creatingProxy.initialNode}
          onClose={() => setCreatingProxy(null)}
        />
      )}
    </div>
  );
}
