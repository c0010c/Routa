import Close from "@mui/icons-material/Close";
import { Box, Button, Dialog, IconButton, Stack, Typography, type DialogProps } from "@mui/material";
import { useEffect, useState } from "react";

export type FormDialogSize = "sm" | "md" | "lg";

const HEIGHT_BY_SIZE: Record<FormDialogSize, number> = {
  sm: 360,
  md: 540,
  lg: 700,
};

/**
 * Upgraded FormDialog:
 * 1. Three fixed-height tiers (`sm`: 360px, `md`: 540px, `lg`: 700px) so compact dialogs don't look hollow,
 *    while every dialog keeps a stable height across tab switches, collapses, and async loads.
 * 2. Removes the hazardous `.MuiDialogContent-root .MuiStack-root { flexDirection: "column" }` override
 *    that broke horizontal Stack rows inside dialogs.
 * 3. Optional `dirty` protection: accidental backdrop/Escape dismissal prompts inline in the fixed footer
 *    without shifting dialog height.
 */
export function FormDialog({
  onClose,
  children,
  sx,
  busy = false,
  dirty = false,
  size = "lg",
  ...rest
}: Omit<DialogProps, "open" | "onClose"> & {
  onClose: () => void;
  busy?: boolean;
  dirty?: boolean;
  size?: FormDialogSize;
}) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    if (!dirty) setConfirmDiscard(false);
  }, [dirty]);

  const requestClose = () => {
    if (busy) return;
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  return (
    <Dialog
      open
      {...rest}
      onClose={requestClose}
      sx={[
        {
          "& .MuiDialog-paper": {
            height: HEIGHT_BY_SIZE[size],
            maxHeight: "calc(100dvh - 40px)",
            m: "20px",
            display: "flex",
            flexDirection: "column",
            position: "relative",
          },
          "& .MuiDialogTitle-root": { flexShrink: 0, pr: 6 },
          "& .MuiDialogContent-root": {
            overflowY: "auto",
            scrollbarGutter: "stable",
            flex: 1,
            minHeight: 0,
            px: 3,
            py: 1.5,
          },
          "& .MuiDialogActions-root": {
            flexShrink: 0,
            px: 2.5,
            py: 1.5,
            minHeight: 60,
            borderTop: 1,
            borderColor: "divider",
          },
        },
        ...(Array.isArray(sx) ? sx : sx ? [sx] : []),
      ]}
    >
      {children}
      {confirmDiscard && (
        <Box
          role="alert"
          sx={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            minHeight: 60,
            px: 2.5,
            py: 1,
            bgcolor: "background.paper",
            borderTop: 1,
            borderColor: "warning.main",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.5,
            zIndex: 3,
          }}
        >
          <Typography variant="body2" sx={{ color: "warning.main", fontWeight: 500 }}>
            有未保存的修改，确定放弃吗？
          </Typography>
          <Stack direction="row" spacing={1}>
            <Button size="small" onClick={() => setConfirmDiscard(false)}>
              继续编辑
            </Button>
            <Button size="small" color="error" variant="contained" onClick={onClose}>
              放弃修改
            </Button>
          </Stack>
        </Box>
      )}
      <IconButton
        aria-label="关闭"
        disabled={busy}
        onClick={requestClose}
        sx={{ position: "absolute", right: 12, top: 12 }}
      >
        <Close fontSize="small" />
      </IconButton>
    </Dialog>
  );
}
