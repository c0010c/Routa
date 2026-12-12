// Builds the process-routing service (routa-procsvc, release) and copies it to
// src-tauri/binaries with the target-triple suffix Tauri's externalBin requires.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertMatch,
  coreDigestFor,
  defaultTargetTriple,
  hasBuildInfoMarker,
  protocolVersion,
  readBuildInfo,
  serviceExeFor,
  serviceReceipt,
  serviceReceiptFor,
  serviceSources,
  sha256,
} from "./build-artifacts.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tauriDir = join(root, "src-tauri");
const targetDir = join(tauriDir, "target", "procsvc-build");
const extraArgs = process.argv.slice(2);

export function resolveProcsvcBuildArgs(argv, env = process.env, host = defaultTargetTriple()) {
  const idx = argv.indexOf("--target");
  const cliTarget = idx >= 0 ? argv[idx + 1] : null;
  if (idx >= 0 && !cliTarget) {
    throw new Error("--target requires a target triple");
  }
  const envTarget = env.TAURI_ENV_TARGET_TRIPLE?.trim() || env.TARGET?.trim() || null;
  const explicitTarget = cliTarget || envTarget;
  const targetTriple = explicitTarget || host;
  const cargoArgs = [
    "build",
    "--release",
    "-p",
    "routa-procsvc",
    "--manifest-path",
    join(tauriDir, "Cargo.toml"),
    "--target-dir",
    targetDir,
    ...(env.CI && !argv.includes("--locked") ? ["--locked"] : []),
    ...(!cliTarget && explicitTarget ? ["--target", explicitTarget] : []),
    ...argv,
  ];
  const ext = targetTriple.includes("-windows-") ? ".exe" : "";
  const builtExe = explicitTarget
    ? join(targetDir, explicitTarget, "release", `routa-procsvc${ext}`)
    : join(targetDir, "release", `routa-procsvc${ext}`);
  return { targetTriple, explicitTarget, cargoArgs, builtExe, ext };
}

function main() {
  const hostTriple = defaultTargetTriple();
  const { targetTriple, cargoArgs, builtExe } = resolveProcsvcBuildArgs(extraArgs, process.env, hostTriple);
  const isWindows = targetTriple.includes("-windows-");

  // Fail fast with a clear hint before invoking cargo if mihomo.<triple>.sha256 was not fetched yet.
  coreDigestFor(targetTriple);

  execFileSync("cargo", cargoArgs, { cwd: root, stdio: "inherit" });

  const binDir = join(tauriDir, "binaries");
  mkdirSync(binDir, { recursive: true });
  const target = serviceExeFor(targetTriple);
  copyFileSync(builtExe, target);
  if (!isWindows) {
    chmodSync(target, 0o755);
  }

  let info;
  if (targetTriple === hostTriple) {
    info = readBuildInfo(target);
    assertMatch(info.protocolVersion, protocolVersion(), "新分流服务的协议版本不匹配");
  } else {
    if (!hasBuildInfoMarker(target)) {
      throw new Error(`交叉编译产物缺少构建信息标记：${target}`);
    }
    info = { format: "ROUTA_BUILD_INFO_V1", protocolVersion: protocolVersion() };
  }

  const receiptJson = JSON.stringify(
    { sourceSha256: serviceSources(targetTriple), exeSha256: sha256(target), ...info },
    null,
    2,
  );
  writeFileSync(serviceReceiptFor(targetTriple), receiptJson);
  if (isWindows && targetTriple === hostTriple) {
    writeFileSync(serviceReceipt, receiptJson);
  }
  console.log(`copied to ${target}`);
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main();
}
