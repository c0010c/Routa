// Manual convenience wrapper: runs prebuild (fetch-mihomo + build-procsvc) then builds frontend.
// Note: tauri.conf.json's beforeBuildCommand uses build-frontend.mjs directly so CI/Release
// cross-compilation prepares target binaries explicitly ahead of `tauri build`.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { root } from "./build-artifacts.mjs";

const extraArgs = process.argv.slice(2);

execFileSync(process.execPath, [join(root, "scripts/prebuild.mjs"), ...extraArgs], {
  cwd: root,
  stdio: "inherit",
});

execFileSync(process.execPath, [join(root, "scripts/build-frontend.mjs")], {
  cwd: root,
  stdio: "inherit",
});
