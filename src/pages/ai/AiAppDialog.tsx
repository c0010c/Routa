import FolderOpenOutlined from "@mui/icons-material/FolderOpenOutlined";
import PlayArrowRounded from "@mui/icons-material/PlayArrowRounded";
import RestartAlt from "@mui/icons-material/RestartAlt";
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, FormHelperText, Radio, RadioGroup,
  Stack, TextField, Typography,
} from "@mui/material";
import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { useAiOpenLocation, useAiRemove, useAiReset, useAiSave } from "../../api/aiApps";
import { errorMessage } from "../../api/client";
import type { AiAppView, NodeFailurePolicy } from "../../bindings";
import { useApplyResult } from "../../components/ApplyResultSnackbar";
import { FormDialog } from "../../components/FormDialog";
import { AppAvatar } from "./AppCard";
import { ProcessChips, sameProcesses } from "./ProcessChips";

export const EXE_FILTER = { filters: [{ name: "程序", extensions: ["exe"] }] };

/** Opens the system file dialog for one `.exe`; null when cancelled. */
export async function pickExe(): Promise<string | null> {
  const p = await open(EXE_FILTER);
  return typeof p === "string" ? p : null;
}

const POLICIES: [NodeFailurePolicy, string][] = [
  ["direct", "直连"],
  ["block", "阻断"],
];

function launchLabel(app: AiAppView) {
  return app.running ? "切换到它" : app.enabled ? "启动" : "代理并启动";
}

function RemoveDialog({ app, busy, onClose, onConfirm }: { app: AiAppView; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <Dialog open onClose={onClose} slotProps={{ paper: { sx: { width: 420 } } }}>
      <DialogTitle>从列表移除「{app.name}」？</DialogTitle>
      <DialogContent sx={{ lineHeight: 1.7 }}>
        {app.enabled ? "它的代理会一并关闭。" : ""}
        {app.custom ? "之后可以通过「添加应用」重新添加。" : "之后会恢复自动检测；没检测到时不再显示。"}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>取消</Button>
        <Button variant="contained" color="error" disabled={busy} onClick={onConfirm}>
          移除
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Details and settings of one app; the footer launches it through the page's proxy-then-launch flow. */
export function AiAppDialog({ app, onClose, onLaunch }: { app: AiAppView; onClose: () => void; onLaunch: () => void }) {
  const save = useAiSave();
  const reset = useAiReset();
  const remove = useAiRemove();
  const openLocation = useAiOpenLocation();
  const feedback = useApplyResult();
  const builtin = !app.custom;
  const [name, setName] = useState(app.name);
  const [location, setLocation] = useState(app.location ?? "");
  const [procs, setProcs] = useState(app.processes);
  const [fail, setFail] = useState<NodeFailurePolicy>(app.on_node_failure);
  const [adv, setAdv] = useState(false);
  const [procErr, setProcErr] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const modified = builtin && (!sameProcesses(procs, app.default_processes) || fail !== app.default_on_node_failure);
  const busy = save.isPending || reset.isPending || remove.isPending;

  async function browse() {
    try {
      const p = await pickExe();
      if (p) setLocation(p);
    } catch (e) {
      feedback.showError(errorMessage(e));
    }
  }

  async function doSave() {
    if (!procs.length) {
      setProcErr("至少保留一个进程");
      setAdv(true);
      return;
    }
    // null keeps the stored location; "" goes back to automatic detection.
    const loc = location.trim() === (app.location ?? "") ? null : location.trim();
    const shownName = app.custom ? name.trim() : app.name;
    try {
      await save.mutateAsync(app.id, app.custom ? name.trim() : null, procs, fail, loc);
      feedback.showMessage(app.enabled ? `已保存，「${shownName}」的新规则已生效` : "已保存", "success");
      onClose();
    } catch {
      // Reported by the hook; the dialog stays open for corrections.
    }
  }

  async function doReset() {
    try {
      await reset.mutateAsync(app.id);
      setProcs(app.default_processes);
      setFail(app.default_on_node_failure);
      setProcErr(null);
    } catch {
      // Reported by the hook.
    }
  }

  async function doRemove() {
    try {
      await remove.mutateAsync(app.id);
      feedback.showMessage(`已移除「${app.name}」`, "success");
      setRemoving(false);
      onClose();
    } catch {
      setRemoving(false);
    }
  }

  const locationHelp = builtin
    ? app.location_manual
      ? "手动指定。清空后恢复自动检测。"
      : "自动检测到。装在其他位置时可以手动指定。"
    : "图标从这个程序中提取。";

  return (
    <FormDialog
      onClose={onClose}
      maxWidth={false}
      sx={{ "& .MuiDialog-paper": { width: 560, maxWidth: "calc(100vw - 40px)", height: 540 } }}
    >
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
        <AppAvatar app={app} size={32} />
        <Box sx={{ minWidth: 0 }}>
          <Box sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{app.name}</Box>
          <Typography variant="caption" color="text.secondary" noWrap component="div">
            {app.description}
          </Typography>
        </Box>
      </DialogTitle>
      <DialogContent sx={{ scrollbarGutter: "stable" }}>
        <Stack spacing={2.5} sx={{ pt: 1 }}>
          {app.custom && <TextField label="名称" size="small" value={name} onChange={(e) => setName(e.target.value)} />}
          <TextField
            label="程序位置"
            size="small"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            helperText={locationHelp}
            slotProps={{
              input: {
                endAdornment: (
                  <Button size="small" sx={{ flexShrink: 0 }} onClick={() => void browse()}>
                    浏览…
                  </Button>
                ),
              },
            }}
          />
          <Box
            component="details"
            open={adv}
            sx={{ "& > summary": { cursor: "pointer", color: "text.secondary", fontSize: 14, userSelect: "none" } }}
          >
            <summary
              onClick={(e) => {
                e.preventDefault();
                setAdv((v) => !v);
              }}
            >
              高级选项
              {builtin && (
                <Typography component="span" variant="caption" color="text.secondary">
                  {modified ? "　已修改" : "　默认值来自远程清单"}
                </Typography>
              )}
            </summary>
            <Stack spacing={2.5} sx={{ pt: 1.5 }}>
              <ProcessChips
                value={procs}
                onChange={(v) => {
                  setProcs(v);
                  if (v.length) setProcErr(null);
                }}
                defaults={builtin ? app.default_processes : undefined}
                error={procErr}
                onError={setProcErr}
                helper="按进程名匹配：同名程序装在哪里都会被代理。输入后回车添加。"
              />
              <Box>
                <Typography id="ai-fail-label" sx={{ fontSize: 12, color: "text.secondary", mb: 0.5 }}>
                  节点失效时
                </Typography>
                <RadioGroup row aria-labelledby="ai-fail-label" value={fail} onChange={(e) => setFail(e.target.value as NodeFailurePolicy)}>
                  {POLICIES.map(([v, l]) => (
                    <FormControlLabel
                      key={v}
                      value={v}
                      control={<Radio size="small" />}
                      label={
                        <>
                          {l}
                          {builtin && v === app.default_on_node_failure && (
                            <Typography component="span" variant="caption" color="text.secondary">
                              （默认）
                            </Typography>
                          )}
                        </>
                      }
                    />
                  ))}
                </RadioGroup>
                <FormHelperText sx={{ mx: 0 }}>
                  节点被删除或订阅中不再有该节点时。直连：应用照常可用但不经代理；阻断：应用断网，直到重新选择节点。
                </FormHelperText>
              </Box>
              {modified && (
                <Alert
                  severity="info"
                  icon={false}
                  action={
                    <Button
                      size="small"
                      color="inherit"
                      startIcon={<RestartAlt />}
                      disabled={busy}
                      sx={{ whiteSpace: "nowrap", flexShrink: 0 }}
                      onClick={() => void doReset()}
                    >
                      恢复默认
                    </Button>
                  }
                >
                  已修改内置设置。远程清单更新时，改过的项不再跟随更新。
                </Alert>
              )}
            </Stack>
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ gap: 0.5 }}>
        <Button
          startIcon={<PlayArrowRounded />}
          disabled={!app.launchable}
          onClick={() => {
            onClose();
            onLaunch();
          }}
        >
          {launchLabel(app)}
        </Button>
        <Button startIcon={<FolderOpenOutlined />} onClick={() => openLocation.mutate(app.id)}>
          打开所在位置
        </Button>
        {(app.custom || app.location_manual) && (
          <Button color="error" onClick={() => setRemoving(true)}>
            从列表移除
          </Button>
        )}
        <Box sx={{ flex: 1 }} />
        <Button onClick={onClose}>取消</Button>
        <Button variant="contained" disabled={busy} onClick={() => void doSave()}>
          保存
        </Button>
      </DialogActions>
      {removing && <RemoveDialog app={app} busy={remove.isPending} onClose={() => setRemoving(false)} onConfirm={() => void doRemove()} />}
    </FormDialog>
  );
}
