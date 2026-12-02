import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import type { Listener, ManualNode, NodeGroup, NodeRef } from "../bindings";
import { useModel } from "../api/client";
import { visibleListeners } from "../lib/hidden";
import { ListenerFormModal, newListener } from "./ListenersPage";
import {
  BatchYamlModal,
  DeleteNodeResourceModal,
  ManualNodeModal,
  NodeGroupModal,
  TailscaleModal,
  type DeleteTarget,
  type NodeModalCallbacks,
} from "./nodes/shared";
import { SchemeGlowGrid } from "./nodes/SchemeGlowGrid";
import "./nodes/nodes.css";

export function NodesPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { data: model } = useModel();
  const listeners = useMemo(() => (model ? visibleListeners(model) : []), [model]);

  const subParam = searchParams.get("sub");
  const [showBackToSubs, setShowBackToSubs] = useState(() => Boolean(subParam));

  useEffect(() => {
    if (subParam) {
      setShowBackToSubs(true);
    }
  }, [subParam]);

  const [manualModal, setManualModal] = useState<{
    open: boolean;
    node: ManualNode | null;
  }>({ open: false, node: null });
  const [tsModal, setTsModal] = useState<{
    open: boolean;
    node: ManualNode | null;
  }>({ open: false, node: null });
  const [groupModal, setGroupModal] = useState<{
    open: boolean;
    group: NodeGroup | null;
  }>({ open: false, group: null });
  const [batchOpen, setBatchOpen] = useState(false);
  const [deletingTarget, setDeletingTarget] = useState<DeleteTarget | null>(null);
  const [creatingProxy, setCreatingProxy] = useState<{
    listener: Listener;
    initialNode: NodeRef;
  } | null>(null);

  const callbacks: NodeModalCallbacks = {
    showBackToSubs,
    onBackToSubs: () => navigate("/subscriptions"),
    onNewManual: () => setManualModal({ open: true, node: null }),
    onNewTailscale: () => setTsModal({ open: true, node: null }),
    onImportYaml: () => setBatchOpen(true),
    onNewGroup: () => setGroupModal({ open: true, group: null }),
    onCreateProxyFromNode: (node) =>
      setCreatingProxy({
        listener: { ...newListener(listeners), name: node.name },
        initialNode: node.ref,
      }),
    onEditManual: (node) => setManualModal({ open: true, node }),
    onEditTailscale: (node) => setTsModal({ open: true, node }),
    onEditGroup: (group) => setGroupModal({ open: true, group }),
    onRequestDeleteNode: (node) => setDeletingTarget({ kind: "node", node }),
    onRequestDeleteGroup: (group) => setDeletingTarget({ kind: "group", group }),
  };

  return (
    <div className="nd-page-host">
      <SchemeGlowGrid
        {...callbacks}
        subFilter={subParam}
        onClearSubFilter={() => {
          if (searchParams.has("sub")) setSearchParams({});
        }}
      />

      {manualModal.open && (
        <ManualNodeModal
          node={manualModal.node}
          onClose={() => setManualModal({ open: false, node: null })}
        />
      )}
      {tsModal.open && (
        <TailscaleModal
          node={tsModal.node}
          onClose={() => setTsModal({ open: false, node: null })}
        />
      )}
      {groupModal.open && (
        <NodeGroupModal
          group={groupModal.group}
          onClose={() => setGroupModal({ open: false, group: null })}
        />
      )}
      {batchOpen && <BatchYamlModal onClose={() => setBatchOpen(false)} />}
      {deletingTarget && (
        <DeleteNodeResourceModal
          target={deletingTarget}
          onClose={() => setDeletingTarget(null)}
        />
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
