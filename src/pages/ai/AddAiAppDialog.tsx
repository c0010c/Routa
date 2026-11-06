import FolderOpenOutlined from "@mui/icons-material/FolderOpenOutlined";
import {
  alpha, Box, Button, ButtonBase, DialogActions, DialogContent, DialogTitle, Stack, TextField, ToggleButton, ToggleButtonGroup,
  Typography,
} from "@mui/material";
import { useState, type ReactNode } from "react";
import { aiProbe, useAiAddCustom, useAiApps, useAiSave } from "../../api/aiApps";
import { errorMessage } from "../../api/client";
import { useRunningProcesses } from "../../api/procroute";
import type { AiAppView, RunningProcess } from "../../bindings";
import { useApplyResult } from "../../components/ApplyResultSnackbar";
import { FormDialog } from "../../components/FormDialog";
import { pickExe } from "./AiAppDialog";
import { AppAvatar } from "./AppCard";
import { ProcessChips } from "./ProcessChips";

type Tab = "custom" | "builtin";

/** A picked program: where it is and what the probe suggested. */
interface Picked {
  path: string;
  icon: string | null;
}

const lower = (s: string) => s.toLowerCase();
const stem = (file: string) => file.replace(/\.exe$/i, "");

/** One selectable row with an avatar, a title and a caption. */
function Pick({ avatar, title, caption, selected, onClick }: {
  avatar: ReactNode; title: string; caption: string; selected?: boolean; onClick: () => void;
}) {
  return (
    <ButtonBase
      onClick={onClick}
      aria-pressed={selected}
      sx={(t) => ({
        width: "100%", justifyContent: "flex-start", gap: 1.5, textAlign: "left", borderRadius: 1.5, px: 1.5, py: 1.25,
        border: 1, borderColor: "divider", boxSizing: "border-box",
        "&:hover": { bgcolor: "action.hover" },
        ...(selected && { borderColor: "primary.main", boxShadow: `inset 0 0 0 1px ${t.palette.primary.main}`, bgcolor: alpha(t.palette.primary.main, 0.06) }),
      })}
    >
      {avatar}
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" noWrap>{title}</Typography>
        <Typography variant="caption" color="text.secondary" noWrap component="div">{caption}</Typography>
      </Box>
    </ButtonBase>
  );
}

/** Running programs not already covered by a listed app, one per file name. */
function candidates(running: RunningProcess[], listed: AiAppView[]) {
  const owned = new Set(listed.flatMap((a) => a.processes.map(lower)));
  const seen = new Set<string>();
  return running.filter((p) => {
    const k = lower(p.name);
    if (owned.has(k) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function AddAiAppDialog({ onClose }: { onClose: () => void }) {
  const apps = useAiApps();
  const running = useRunningProcesses();
  const addCustom = useAiAddCustom();
  const save = useAiSave();
  const feedback = useApplyResult();
  const [chosenTab, setTab] = useState<Tab>("custom");
  // 添加其他程序
  const [picked, setPicked] = useState<Picked | null>(null);
  const [name, setName] = useState("");
  const [procs, setProcs] = useState<string[]>([]);
  const [procErr, setProcErr] = useState<string | null>(null);
  // 指定内置应用位置
  const [builtinId, setBuiltinId] = useState<string | null>(null);
  const [builtinPath, setBuiltinPath] = useState("");

  const all = apps.data ?? [];
  const offered = candidates(running.data ?? [], all.filter((a) => a.installed));
  const undetected = all.filter((a) => !a.custom && !a.installed);
  // Every built-in app detected: the built-in tab would be empty, so it isn't offered.
  const tab: Tab = undetected.length ? chosenTab : "custom";
  const builtin = undetected.find((a) => a.id === builtinId) ?? null;
  const busy = addCustom.isPending || save.isPending;

  async function use(path: string, fallback?: RunningProcess) {
    const r = await aiProbe(path).catch((e: unknown) => ({ status: "error" as const, error: errorMessage(e) }));
    if (r.status === "ok") {
      setPicked({ path, icon: r.data.icon });
      setName(r.data.name);
      setProcs(r.data.processes);
    } else if (fallback) {
      // A running program whose file can't be read still works by its process name.
      setPicked({ path, icon: null });
      setName(stem(fallback.name));
      setProcs([fallback.name]);
    } else {
      feedback.showError(r.error);
      return;
    }
    setProcErr(null);
  }

  async function chooseFile() {
    try {
      const p = await pickExe();
      if (p) await use(p);
    } catch (e) {
      feedback.showError(errorMessage(e));
    }
  }

  async function browseBuiltin() {
    try {
      const p = await pickExe();
      if (p) setBuiltinPath(p);
    } catch (e) {
      feedback.showError(errorMessage(e));
    }
  }

  async function confirm() {
    try {
      if (tab === "custom") {
        if (!picked) return;
        if (!procs.length) {
          setProcErr("至少保留一个进程");
          return;
        }
        const n = name.trim();
        await addCustom.mutateAsync(picked.path, n, procs);
        feedback.showMessage(`已添加「${n}」，打开开关即可代理`, "success");
      } else {
        if (!builtin) return;
        await save.mutateAsync(builtin.id, null, builtin.default_processes, builtin.default_on_node_failure, builtinPath.trim());
        feedback.showMessage(`已添加「${builtin.name}」，打开开关即可代理`, "success");
      }
      onClose();
    } catch {
      // Reported by the hook; keep the dialog open for corrections.
    }
  }

  const can = tab === "custom" ? !!picked && !!name.trim() : !!builtin && !!builtinPath.trim();

  let body;
  if (tab === "builtin")
    body = (
      <>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1 }}>
          以下内置应用没有被自动检测到。选择一个并指定它的位置：
        </Typography>
        <Stack spacing={1}>
          {undetected.map((a) => (
            <Pick
              key={a.id}
              avatar={<AppAvatar app={a} size={32} />}
              title={a.name}
              caption={a.description}
              selected={a.id === builtinId}
              onClick={() => {
                setBuiltinId(a.id);
                setBuiltinPath("");
              }}
            />
          ))}
        </Stack>
        <TextField
          label="程序位置"
          size="small"
          fullWidth
          sx={{ mt: 2 }}
          value={builtinPath}
          placeholder="exe 或安装目录"
          disabled={!builtin}
          onChange={(e) => setBuiltinPath(e.target.value)}
          helperText="代理规则使用内置清单的默认值，之后可以修改。"
          slotProps={{
            input: {
              endAdornment: (
                <Button size="small" sx={{ flexShrink: 0 }} disabled={!builtin} onClick={() => void browseBuiltin()}>
                  浏览…
                </Button>
              ),
            },
          }}
        />
      </>
    );
  else if (!picked)
    body = (
      <>
        <ButtonBase
          onClick={() => void chooseFile()}
          sx={{
            width: "100%", justifyContent: "flex-start", gap: 1.5, p: 2, borderRadius: 1.5, border: 1, borderStyle: "dashed",
            borderColor: "divider", color: "text.secondary", "&:hover": { bgcolor: "action.hover", color: "text.primary" },
          }}
        >
          <FolderOpenOutlined />
          <Box sx={{ textAlign: "left" }}>
            <Typography variant="body2" sx={{ color: "text.primary", fontWeight: 500 }}>选择程序（.exe）</Typography>
            <Typography variant="caption">也可以从正在运行的程序中选择</Typography>
          </Box>
        </ButtonBase>
        {offered.length > 0 && (
          <>
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1.5, mb: 1 }}>
              正在运行：
            </Typography>
            <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1 }}>
              {offered.map((p) => (
                <Pick
                  key={p.exe_path || p.name}
                  avatar={<AppAvatar app={{ id: p.name, name: stem(p.name), icon: null }} size={32} />}
                  title={stem(p.name)}
                  caption={p.name}
                  onClick={() => void use(p.exe_path, p)}
                />
              ))}
            </Box>
          </>
        )}
      </>
    );
  else
    body = (
      <Stack spacing={2.5}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
          <AppAvatar app={{ id: picked.path, name: name || stem(picked.path), icon: picked.icon }} size={48} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            {picked.icon && (
              <Typography variant="caption" color="text.secondary" component="div">
                图标已从程序中提取
              </Typography>
            )}
            <Typography sx={{ fontSize: 13, wordBreak: "break-all" }}>{picked.path}</Typography>
          </Box>
          <Button
            size="small"
            onClick={() => {
              setPicked(null);
              setProcs([]);
              setProcErr(null);
            }}
          >
            重新选择
          </Button>
        </Box>
        <TextField label="名称" size="small" value={name} onChange={(e) => setName(e.target.value)} />
        <ProcessChips
          value={procs}
          onChange={(v) => {
            setProcs(v);
            if (v.length) setProcErr(null);
          }}
          error={procErr}
          onError={setProcErr}
          helper="已自动填入该程序；同一应用的其他进程（如后台服务）可继续添加，回车确认。"
        />
      </Stack>
    );

  return (
    <FormDialog
      onClose={onClose}
      maxWidth={false}
      sx={{ "& .MuiDialog-paper": { width: 600, maxWidth: "calc(100vw - 40px)", height: 560 } }}
    >
      <DialogTitle>添加应用</DialogTitle>
      {undetected.length > 0 && (
        <Box sx={{ px: 3, pb: 1.5, flexShrink: 0 }}>
          <ToggleButtonGroup exclusive size="small" value={tab} onChange={(_, v: Tab | null) => v && setTab(v)}>
            <ToggleButton value="custom">添加其他程序</ToggleButton>
            <ToggleButton value="builtin">指定内置应用位置</ToggleButton>
          </ToggleButtonGroup>
        </Box>
      )}
      <DialogContent sx={{ pt: 0, scrollbarGutter: "stable" }}>{body}</DialogContent>
      <DialogActions>
        <Button onClick={onClose}>取消</Button>
        <Button variant="contained" disabled={!can || busy} onClick={() => void confirm()}>
          添加
        </Button>
      </DialogActions>
    </FormDialog>
  );
}
