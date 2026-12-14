//! Reconcile persistent application blocks and TUN-interface permits.
//! Each Guard operation commits atomically. Keep a record only after it succeeds.
use crate::engine::{ConnKiller, Guard};
use routa_procsvc_proto::{Action, FaultPolicy, ProcessKind, RuleSpec, RuleStatus, RuleStatusReason};
use std::collections::{BTreeMap, BTreeSet};

pub fn exe_key(path: &str) -> String {
    #[cfg(windows)]
    {
        path.trim().replace('/', "\\").to_lowercase()
    }
    #[cfg(target_os = "macos")]
    {
        path.trim().to_lowercase()
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        path.trim().to_string()
    }
}

pub fn guard_exes(r: &RuleSpec) -> Vec<&str> {
    if r.on_fault != FaultPolicy::Block {
        return vec![];
    }
    match r.kind {
        ProcessKind::Path => vec![r.exe_path.as_str()],
        ProcessKind::Name => r.guard_paths.iter().map(String::as_str).collect(),
    }
}

pub struct Reconciler<G: Guard, K: ConnKiller> {
    guard: G,
    killer: K,
    current: Vec<RuleSpec>,
    blocks: BTreeMap<String, String>,
    permits: BTreeMap<String, u64>,
    luid: Option<u64>,
    status: Vec<RuleStatus>,
    pending_resets: BTreeMap<String, String>,
}

impl<G: Guard, K: ConnKiller> Reconciler<G, K> {
    pub fn new(guard: G, killer: K) -> Self {
        Self {
            guard,
            killer,
            current: vec![],
            blocks: Default::default(),
            permits: Default::default(),
            luid: None,
            status: vec![],
            pending_resets: Default::default(),
        }
    }
    pub fn guard(&mut self) -> &mut G {
        &mut self.guard
    }
    // Keep any previously installed block until a failed transition has completed.
    pub fn protected_keys(&self) -> std::collections::HashSet<String> {
        self.blocks
            .keys()
            .cloned()
            .chain(self.current.iter().flat_map(guard_exes).map(exe_key))
            .collect()
    }
    #[cfg(test)]
    pub fn current(&self) -> &[RuleSpec] {
        &self.current
    }
    pub fn status(&self) -> Vec<RuleStatus> {
        self.status.clone()
    }
    pub fn tun_interface_changed(&self) -> bool {
        self.current
            .iter()
            .any(|r| r.action == Action::Tun && r.on_fault == FaultPolicy::Block)
            && self.guard.tun_luid() != self.luid
    }
    pub fn apply(&mut self, rules: Vec<RuleSpec>) -> Vec<String> {
        self.update(rules, false)
    }
    pub fn retry(&mut self, rules: Vec<RuleSpec>) -> Vec<String> {
        self.update(rules, true)
    }

    fn update(&mut self, rules: Vec<RuleSpec>, retry: bool) -> Vec<String> {
        let mut wanted = BTreeMap::new();
        let mut errors = Vec::new();
        self.luid = self.guard.tun_luid();
        for r in &rules {
            for exe in guard_exes(r) {
                let permit = if r.action == Action::Tun {
                    self.luid
                } else {
                    None
                };
                wanted.insert(exe_key(exe), (exe, permit));
            }
        }

        // Establish all new blocks before releasing anything, including on path changes.
        for (key, (exe, _)) in &wanted {
            if !self.blocks.contains_key(key) {
                match self.guard.ensure_block(exe) {
                    Ok(()) => {
                        self.blocks.insert(key.clone(), (*exe).to_owned());
                    }
                    Err(e) => errors.push(format!("failed to add block filter for {exe}: {e}")),
                }
            }
        }
        for (key, luid) in self.permits.clone() {
            if wanted.get(&key).and_then(|(_, p)| *p) != Some(luid) {
                let exe = &self.blocks[&key];
                match self.guard.revoke(exe) {
                    Ok(()) => {
                        self.permits.remove(&key);
                    }
                    Err(e) => errors.push(format!("failed to revoke TUN permit for {exe}: {e}")),
                }
            }
        }
        if errors.is_empty() {
            for (key, (exe, permit)) in &wanted {
                if let Some(luid) = permit {
                    if self.permits.get(key) != Some(luid) {
                        match self.guard.permit_tun(exe, *luid) {
                            Ok(()) => {
                                self.permits.insert(key.clone(), *luid);
                            }
                            Err(e) => errors.push(format!("failed to add TUN permit for {exe}: {e}")),
                        }
                    }
                }
            }
        }
        if errors.is_empty() {
            for (key, exe) in self.blocks.clone() {
                if !wanted.contains_key(&key) {
                    match self.guard.remove_block(&exe) {
                        Ok(()) => {
                            self.blocks.remove(&key);
                        }
                        Err(e) => errors.push(format!("failed to remove block filter for {exe}: {e}")),
                    }
                }
            }
        }
        // A name rule may protect several executable paths. If one path failed,
        // revoke permits for its siblings before reporting the rule as blocked.
        if !errors.is_empty() {
            for r in &rules {
                let paths = guard_exes(r);
                if paths.iter().any(|e| {
                    let key = exe_key(e);
                    !self.blocks.contains_key(&key)
                        || self.permits.get(&key).copied() != wanted[&key].1
                }) {
                    for exe in paths {
                        let key = exe_key(exe);
                        if self.permits.contains_key(&key) {
                            match self.guard.revoke(exe) {
                                Ok(()) => {
                                    self.permits.remove(&key);
                                }
                                Err(e) => errors.push(format!("failed to revoke permit for {exe}: {e}")),
                            }
                        }
                    }
                }
            }
        }
        let paths: Vec<_> = rules
            .iter()
            .filter(|r| r.kind == ProcessKind::Path)
            .map(|r| r.exe_path.clone())
            .collect();
        self.pending_resets.retain(|exe, _| {
            rules
                .iter()
                .any(|r| r.reset_on_change && r.exe_path == *exe)
        });
        let mut resets = BTreeSet::new();
        for (from, to) in [(&self.current, &rules), (&rules, &self.current)] {
            for r in from {
                if r.reset_on_change
                    && !to.iter().any(|o| {
                        o.id == r.id
                            && o.action == r.action
                            && exe_key(&o.exe_path) == exe_key(&r.exe_path)
                    })
                {
                    resets.insert(r.exe_path.clone());
                }
            }
        }
        if retry {
            resets.extend(self.pending_resets.keys().cloned());
        }
        for exe in resets {
            match self.killer.reset_ipv4_tcp(&exe, &paths) {
                Ok(_) => {
                    self.pending_resets.remove(&exe);
                }
                Err(e) => {
                    self.pending_resets.insert(exe, e);
                }
            }
        }
        errors.extend(
            self.pending_resets
                .iter()
                .map(|(exe, e)| format!("failed to reset existing connections for {exe}: {e}")),
        );
        self.status = rules
            .iter()
            .map(|r| {
                let keys: Vec<_> = guard_exes(r).into_iter().map(exe_key).collect();
                let (action, reason) = if keys.iter().any(|k| {
                    !self.blocks.contains_key(k)
                        || (self.permits.contains_key(k)
                            && (r.action != Action::Tun
                                || self.permits.get(k).copied() != self.luid))
                }) {
                    (None, Some(RuleStatusReason::GuardStateUnconfirmed))
                } else if r.action == Action::Tun
                    && self.luid.is_some()
                    && keys
                        .iter()
                        .all(|k| self.permits.get(k).copied() == self.luid)
                {
                    (
                        Some("Tun"),
                        (r.on_fault == FaultPolicy::Block && keys.is_empty())
                            .then_some(RuleStatusReason::WaitingForPath),
                    )
                } else if keys.iter().any(|k| self.permits.contains_key(k)) {
                    (None, Some(RuleStatusReason::PartialPathMismatch))
                } else if r.on_fault == FaultPolicy::Block && keys.is_empty() {
                    (None, Some(RuleStatusReason::NoBlockablePath))
                } else if r.on_fault == FaultPolicy::Block {
                    (
                        Some("Block"),
                        (r.action == Action::Tun).then_some(RuleStatusReason::TunNotReadyBlocked),
                    )
                } else {
                    (Some("Direct"), None)
                };
                RuleStatus {
                    id: r.id.clone(),
                    action: action.map(str::to_owned),
                    reason,
                }
            })
            .collect();
        self.current = rules;
        errors
    }
}
