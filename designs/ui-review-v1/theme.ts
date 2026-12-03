import { createTheme } from "@mui/material/styles";

const numeric = { fontVariantNumeric: "tabular-nums" } as const;

export const reviewTheme = createTheme({
  cssVariables: true,
  colorSchemes: {
    light: {
      palette: {
        primary: { main: "#0067c0" },
        success: { main: "#0f7b0f", light: "#66851c" },
        warning: { main: "#9d5d00" },
        error: { main: "#c42b1c" },
        background: { default: "#f3f3f3", paper: "#ffffff" },
        divider: "#e5e5e5",
        text: { primary: "#1b1b1b", secondary: "#616161" },
      },
    },
  },
  shape: { borderRadius: 6 },
  typography: {
    fontFamily: '"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif',
    h5: { fontSize: 23, fontWeight: 600, letterSpacing: "-0.01em" },
    button: { textTransform: "none", fontWeight: 500 },
    body1: numeric,
    body2: numeric,
    caption: numeric,
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: (theme) => ({
        body: { userSelect: "none" },
        'input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [data-selectable="true"], [role="alert"]:not(.MuiAlert-root)': {
          userSelect: "text",
        },
        "::-webkit-scrollbar": { width: 12, height: 12 },
        "::-webkit-scrollbar-track, ::-webkit-scrollbar-corner": { background: "transparent" },
        "::-webkit-scrollbar-button": { display: "none" },
        "::-webkit-scrollbar-thumb": {
          minHeight: 40,
          border: "4px solid transparent",
          borderRadius: 6,
          backgroundClip: "content-box",
          backgroundColor: `rgb(${theme.vars.palette.text.primaryChannel} / 0.28)`,
        },
        "::-webkit-scrollbar-thumb:hover, ::-webkit-scrollbar-thumb:active": { borderWidth: 3 },
        "::-webkit-scrollbar-thumb:hover": {
          backgroundColor: `rgb(${theme.vars.palette.text.primaryChannel} / 0.45)`,
        },
        "::-webkit-scrollbar-thumb:active": {
          backgroundColor: `rgb(${theme.vars.palette.text.primaryChannel} / 0.55)`,
        },
      }),
    },
    MuiAlert: {
      styleOverrides: {
        message: ({ ownerState }) => ({
          userSelect: ownerState.severity === "error" || ownerState.severity === "warning" ? "text" : undefined,
        }),
      },
    },
    MuiFormHelperText: {
      styleOverrides: { root: { "&.Mui-error": { userSelect: "text" } } },
    },
    MuiPaper: {
      defaultProps: { variant: "outlined" },
      styleOverrides: { rounded: { borderRadius: 8 } },
    },
    MuiDialog: {
      defaultProps: { slotProps: { paper: { variant: "elevation", elevation: 8 } } },
      styleOverrides: { paper: { borderRadius: 8 } },
    },
    MuiMenu: { defaultProps: { slotProps: { paper: { variant: "elevation", elevation: 4 } } } },
    MuiPopover: { defaultProps: { slotProps: { paper: { variant: "elevation", elevation: 4 } } } },
    MuiDialogTitle: { styleOverrides: { root: { fontSize: 19, fontWeight: 600, padding: "18px 24px 12px" } } },
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: ({ theme }) => ({
          variants: [
            {
              props: { variant: "outlined", color: "primary" },
              style: { borderColor: theme.vars.palette.divider, color: theme.vars.palette.text.primary },
            },
          ],
        }),
      },
    },
    MuiChip: { defaultProps: { variant: "outlined", size: "small" } },
    MuiTextField: { defaultProps: { size: "small" } },
    MuiTableCell: {
      styleOverrides: {
        root: ({ theme }) => ({ borderColor: theme.vars.palette.divider }),
        head: ({ theme }) => ({ color: theme.vars.palette.text.secondary, fontWeight: 500, fontSize: 12 }),
      },
    },
    MuiListItemButton: {
      styleOverrides: {
        root: ({ theme }) => ({
          borderRadius: 6,
          position: "relative",
          "&.Mui-selected": {
            backgroundColor: theme.vars.palette.action.selected,
            "& .MuiListItemText-primary": { fontWeight: 600 },
            "&::before": {
              content: '""',
              position: "absolute",
              left: 0,
              top: 10,
              bottom: 10,
              width: 3,
              borderRadius: 3,
              backgroundColor: theme.vars.palette.primary.main,
            },
          },
        }),
      },
    },
  },
});
