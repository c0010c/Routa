// Cross-platform Tauri beforeBuildCommand:
// - Windows target: builds routa-procsvc first, then builds the frontend.
// - Non-Windows target (macOS / Linux): skips Windows-only procsvc and builds the frontend.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { isWindowsTarget, root } from "./build-artifacts.mjs";

const extraArgs = process.argv.slice(2);

if (isWindowsTarget()) {
  execFileSync(process.execPath, [join(root, "scripts/build-procsvc.mjs"), ...extraArgs], {
    cwd: root,
    stdio: "inherit",
  });
}

execFileSync(process.execPath, [join(root, "scripts/build-frontend.mjs")], {
  cwd: root,
  stdio: "inherit",
});
