import InfoOutlined from "@mui/icons-material/InfoOutlined";
import { Box, IconButton, Tooltip } from "@mui/material";
import type { ReactNode } from "react";

/**
 * Keyboard-accessible ⓘ tooltip icon button.
 * Replaces bare non-focusable SVGs and tabIndex={-1} icons so secondary explanations
 * stay tucked away (per AGENTS.md) while remaining reachable via Tab + hover.
 */
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip title={<Box sx={{ whiteSpace: "pre-line", lineHeight: 1.55 }}>{children}</Box>}>
      <IconButton
        size="small"
        aria-label={label}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        sx={{
          p: 0.35,
          ml: 0.5,
          color: "text.secondary",
          verticalAlign: "middle",
          "&:hover": { color: "text.primary" },
        }}
      >
        <InfoOutlined sx={{ fontSize: 15 }} />
      </IconButton>
    </Tooltip>
  );
}
