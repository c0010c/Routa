// Downloads the pinned mihomo release for the target triple and extracts it into src-tauri/binaries.
// Windows keeps `mihomo-x86_64-pc-windows-msvc.exe` (required by RoutaProcSvc / WFP / verify-installer).
// Unix targets extract as `routa-mihomo-<triple>` with mode 0o755 to avoid distro `/usr/bin/mihomo` collisions.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { coreDigest } from "./build-artifacts.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const binDir = join(root, "src-tauri", "binaries");
export const MIHOMO_VERSION = readFileSync(join(binDir, "MIHOMO_VERSION"), "utf8").trim();

// Exact asset names and SHA-256 digests pinned to MIHOMO_VERSION (v1.19.33).
// Update all entries together when bumping MIHOMO_VERSION.
export const MIHOMO_TARGETS = {
  "x86_64-pc-windows-msvc": {
    assetName: `mihomo-windows-amd64-${MIHOMO_VERSION}.zip`,
    archiveFormat: "zip",
    archiveEntry: "mihomo-windows-amd64.exe",
    archiveSha256: "6ab2180875f9f6fff8b19386d760daec257f66b45f72b3afc650634272fa837a",
    binSha256: () => coreDigest(),
    outputFile: "mihomo-x86_64-pc-windows-msvc.exe",
    executable: false,
  },
  "x86_64-unknown-linux-gnu": {
    assetName: `mihomo-linux-amd64-compatible-${MIHOMO_VERSION}.gz`,
    archiveFormat: "gz",
    archiveSha256: "386508bfb1c72c43b6a0eda73708ecdce82546581b0ebcb16366c53757c622b6",
    outputFile: "routa-mihomo-x86_64-unknown-linux-gnu",
    executable: true,
  },
  "x86_64-apple-darwin": {
    assetName: `mihomo-darwin-amd64-compatible-${MIHOMO_VERSION}.gz`,
    archiveFormat: "gz",
    archiveSha256: "eefe967b74312f70b64efa0dfa54929d00c7af8e94416e1b12df09863a40f35b",
    outputFile: "routa-mihomo-x86_64-apple-darwin",
    executable: true,
  },
  "aarch64-apple-darwin": {
    assetName: `mihomo-darwin-arm64-${MIHOMO_VERSION}.gz`,
    archiveFormat: "gz",
    archiveSha256: "060b64b0f2c9a310831db0fe4adb2878de67bfa606c311813c1f13966aa504b6",
    outputFile: "routa-mihomo-aarch64-apple-darwin",
    executable: true,
  },
};

export function defaultTargetTriple(platform = process.platform, arch = process.arch) {
  if (platform === "win32" && arch === "x64") return "x86_64-pc-windows-msvc";
  if (platform === "linux" && arch === "x64") return "x86_64-unknown-linux-gnu";
  if (platform === "darwin" && arch === "arm64") return "aarch64-apple-darwin";
  if (platform === "darwin" && arch === "x64") return "x86_64-apple-darwin";
  throw new Error(`unsupported host platform/arch: ${platform}/${arch}`);
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function parseArgs(argv) {
  let targetTriple = process.env.MIHOMO_TARGET || null;
  let localArchive = process.env.MIHOMO_ARCHIVE || process.env.MIHOMO_ZIP || null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--target") {
      targetTriple = argv[++i];
      if (!targetTriple) throw new Error("--target requires a target triple");
    } else if (arg === "--zip" || arg === "--archive") {
      localArchive = argv[++i];
      if (!localArchive) throw new Error(`${arg} requires a path`);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return {
    targetTriple: targetTriple || defaultTargetTriple(),
    localArchive,
  };
}

function isAlreadyInstalled(targetPath, receiptPath, spec) {
  if (!existsSync(targetPath)) return false;
  const currentHash = sha256(readFileSync(targetPath));
  if (spec.binSha256) {
    return currentHash === spec.binSha256();
  }
  if (!existsSync(receiptPath)) return false;
  try {
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    return (
      receipt.version === MIHOMO_VERSION &&
      receipt.archiveSha256 === spec.archiveSha256 &&
      receipt.binSha256 === currentHash
    );
  } catch {
    return false;
  }
}

async function download(url, attempts = 5) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      console.log(`downloading ${url} (attempt ${i}/${attempts})`);
      const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(900_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      lastErr = e;
      console.warn(`attempt ${i} failed: ${e.message ?? e}`);
      await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
  throw new Error(`download failed after ${attempts} attempts: ${lastErr}`);
}

async function main() {
  const { targetTriple, localArchive } = parseArgs(process.argv.slice(2));
  const spec = MIHOMO_TARGETS[targetTriple];
  if (!spec) {
    throw new Error(
      `unsupported target triple '${targetTriple}'. Supported: ${Object.keys(MIHOMO_TARGETS).join(", ")}`,
    );
  }

  mkdirSync(binDir, { recursive: true });
  const targetPath = join(binDir, spec.outputFile);
  const receiptPath = `${targetPath}.fetch.json`;

  const procsvcDigestPath = join(root, "src-tauri", "procsvc", `mihomo.${targetTriple}.sha256`);
  if (isAlreadyInstalled(targetPath, receiptPath, spec)) {
    if (spec.archiveFormat === "gz" && !existsSync(procsvcDigestPath)) {
      writeFileSync(procsvcDigestPath, `${sha256(readFileSync(targetPath))}\n`);
    }
    console.log(`mihomo ${MIHOMO_VERSION} (${targetTriple}) already present, skipping`);
    return;
  }

  const url = `https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/${spec.assetName}`;
  const archive = localArchive ? readFileSync(resolve(localArchive)) : await download(url);
  const archiveDigest = sha256(archive);
  if (archiveDigest !== spec.archiveSha256) {
    throw new Error(`archive sha256 mismatch for ${spec.assetName}: expected ${spec.archiveSha256}, got ${archiveDigest}`);
  }

  if (spec.archiveFormat === "zip") {
    const work = mkdtempSync(join(tmpdir(), "mihomo-"));
    try {
      const zipPath = join(work, "mihomo.zip");
      writeFileSync(zipPath, archive);
      // Use Windows' bundled bsdtar explicitly: bare `tar` in Git Bash is GNU tar, which cannot extract zip.
      const bsdtar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
      execFileSync(bsdtar, ["-xf", zipPath, "-C", work], { stdio: "inherit" });
      const extracted = join(work, spec.archiveEntry);
      if (!existsSync(extracted)) throw new Error(`${spec.archiveEntry} not found in archive`);
      const exeDigest = sha256(readFileSync(extracted));
      const expectedBin = spec.binSha256();
      if (exeDigest !== expectedBin) {
        throw new Error(`exe sha256 mismatch: expected ${expectedBin}, got ${exeDigest}`);
      }
      copyFileSync(extracted, targetPath);
      console.log(`installed ${targetPath}`);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  } else if (spec.archiveFormat === "gz") {
    const binary = gunzipSync(archive);
    const binDigest = sha256(binary);
    writeFileSync(targetPath, binary);
    if (spec.executable) {
      chmodSync(targetPath, 0o755);
    }
    writeFileSync(procsvcDigestPath, `${binDigest}\n`);
    writeFileSync(
      receiptPath,
      JSON.stringify({ version: MIHOMO_VERSION, targetTriple, archiveSha256: spec.archiveSha256, binSha256: binDigest }, null, 2),
    );
    console.log(`installed ${targetPath}`);
  } else {
    throw new Error(`unsupported archive format: ${spec.archiveFormat}`);
  }
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((e) => {
    console.error(e.message ?? e);
    process.exit(1);
  });
}
