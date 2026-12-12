// Prepares platform sidecar binaries in strict order:
// 1. Fetch & verify pinned mihomo core (writes mihomo.<triple>.sha256)
// 2. Build routa-procsvc (embeds mihomo.<triple>.sha256 and writes build receipt)
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultTargetTriple, root } from "./build-artifacts.mjs";

export function parsePrebuildArgs(argv, env = process.env) {
  let explicitTarget = null;
  const cargoExtra = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--target") {
      explicitTarget = argv[++i];
      if (!explicitTarget) throw new Error("--target requires a target triple");
    } else {
      cargoExtra.push(arg);
    }
  }
  if (env.CI && !explicitTarget) {
    throw new Error("prebuild requires an explicit `--target <triple>` argument in CI");
  }
  const targetTriple = explicitTarget || env.TAURI_ENV_TARGET_TRIPLE?.trim() || env.TARGET?.trim() || defaultTargetTriple();
  return { targetTriple, cargoExtra };
}

function main() {
  const { targetTriple, cargoExtra } = parsePrebuildArgs(process.argv.slice(2));
  execFileSync(
    process.execPath,
    [join(root, "scripts/fetch-mihomo.mjs"), "--target", targetTriple],
    { cwd: root, stdio: "inherit" },
  );
  execFileSync(
    process.execPath,
    [join(root, "scripts/build-procsvc.mjs"), "--target", targetTriple, ...cargoExtra],
    { cwd: root, stdio: "inherit" },
  );
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main();
}
