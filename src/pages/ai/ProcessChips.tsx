import { Box, Chip, FormHelperText, InputBase, Typography } from "@mui/material";
import { useId, useState } from "react";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whether two process lists hold the same names, ignoring order and case. */
export function sameProcesses(a: string[], b: string[]) {
  const norm = (l: string[]) => [...new Set(l.map((p) => p.toLowerCase()))].sort().join("\n");
  return norm(a) === norm(b);
}

/** Process names as chips; Enter adds the typed `.exe`, Backspace in an empty input removes the last. */
export function ProcessChips({ value, onChange, defaults, error, onError, helper }: {
  value: string[];
  onChange: (v: string[]) => void;
  /** Catalog processes; others are outlined as changed. */
  defaults?: string[];
  error: string | null;
  onError: (e: string | null) => void;
  helper: string;
}) {
  const [input, setInput] = useState("");
  const id = useId();

  function add() {
    const v = input.trim();
    if (!v) return;
    if (!/\.exe$/i.test(v) || v.length <= 4) onError(`${v} 不是 .exe 程序`);
    else if (value.some((p) => same(p, v))) onError(`${v} 已经在列表里`);
    else {
      onChange([...value, v]);
      onError(null);
      setInput("");
    }
  }

  return (
    <Box>
      <Typography component="label" htmlFor={id} sx={{ display: "block", fontSize: 13, mb: 0.75 }}>
        代理的进程
      </Typography>
      <Box
        sx={{
          display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.75, minHeight: 40, px: 1, py: 0.75,
          border: 1, borderRadius: 1, borderColor: error ? "error.main" : "divider", boxSizing: "border-box",
          "&:focus-within": { borderColor: error ? "error.main" : "primary.main" },
        }}
      >
        {value.map((p) => {
          const changed = !!defaults && !defaults.some((d) => same(d, p));
          return (
            <Chip
              key={p}
              size="small"
              label={p}
              title={p}
              onDelete={() => onChange(value.filter((x) => x !== p))}
              sx={changed ? { outline: 1, outlineStyle: "dashed", outlineColor: "primary.main" } : undefined}
            />
          );
        })}
        <InputBase
          id={id}
          value={input}
          placeholder={value.length ? "" : "如 app.exe，回车添加"}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            } else if (e.key === "Backspace" && !input && value.length) onChange(value.slice(0, -1));
          }}
          sx={{ flex: 1, minWidth: 120, fontSize: 14 }}
        />
      </Box>
      <FormHelperText error={!!error} sx={{ mx: 1.75 }}>
        {error ?? helper}
      </FormHelperText>
    </Box>
  );
}
