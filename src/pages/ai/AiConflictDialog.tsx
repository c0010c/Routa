import WarningAmberOutlined from "@mui/icons-material/WarningAmberOutlined";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import type { AiAppView, AiConflict } from "../../bindings";

/** User process rules that own some of the app's processes; confirming disables them. */
export function AiConflictDialog({ app, conflicts, launch, onClose, onConfirm }: {
  app: AiAppView;
  conflicts: AiConflict[];
  launch: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const processes = [...new Set(conflicts.flatMap((c) => c.processes))];
  const shown = processes.length ? processes.join("、") : app.processes[0];
  return (
    <Dialog open onClose={onClose} slotProps={{ paper: { sx: { width: 460 } } }}>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <WarningAmberOutlined />
        <span>{shown} 已在其他规则中</span>
      </DialogTitle>
      <DialogContent sx={{ lineHeight: 1.7 }}>
        {conflicts.map((c) => (
          <Box key={c.rule_id} sx={{ "& + &": { mt: 2 } }}>
            <Typography sx={{ mb: 1.5 }}>
              {c.processes.join("、")} 已在「进程分流」的规则「{c.rule_name}」中，一个程序只能属于一条规则。
            </Typography>
            <Alert severity="warning" icon={false}>
              {c.others.length
                ? `禁用「${c.rule_name}」后，该规则里的 ${c.others.join("、")} 也会停止分流。以后可在「进程分流」页重新启用。`
                : `禁用「${c.rule_name}」后，以后可在「进程分流」页重新启用。`}
            </Alert>
          </Box>
        ))}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>取消</Button>
        <Button variant="contained" onClick={onConfirm}>
          {launch ? "禁用该规则，代理后启动" : "禁用该规则并开启"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
