// Legacy CLI and shared Tauri manifest builders. Release workflows use release-channels.mjs.
// Usage: node scripts/updater-manifest.mjs <assets-dir> [--require-all]
// Env:   GITHUB_REPOSITORY, GITHUB_REF_NAME (the tag), RELEASE_NOTES_FILE (optional)
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";

// Prefix for latest-proxy.json. The client also rotates through the other mirrors and
// GitHub itself if this one fails (src-tauri/src/updater/download.rs).
export const MIRROR = "https://gh-proxy.org/";

// Exact package-format platform keys (never emit bare `linux-x86_64`, so `.deb` and `.rpm`
// installations can never download the wrong package format).
export const PLATFORM_ASSET_RULES = [
  {
    key: "windows-x86_64-nsis",
    aliases: ["windows-x86_64"],
    match: (n) => n.endsWith("_x64-setup.exe") && !n.endsWith("_x64-offline-setup.exe"),
    label: "_x64-setup.exe 安装包",
  },
  {
    key: "darwin-aarch64",
    aliases: [],
    match: (n) => /(?:_|-)aarch64\.app\.tar\.gz$/i.test(n),
    label: "aarch64.app.tar.gz 更新包",
  },
  {
    key: "darwin-x86_64",
    aliases: [],
    match: (n) => /(?:_-?|_|-)x(?:86_)?64\.app\.tar\.gz$/i.test(n),
    label: "x64.app.tar.gz 更新包",
  },
  {
    key: "linux-x86_64-deb",
    aliases: [],
    match: (n) => n.endsWith("_amd64.deb"),
    label: "_amd64.deb 安装包",
  },
  {
    key: "linux-x86_64-rpm",
    aliases: [],
    match: (n) => n.endsWith(".x86_64.rpm"),
    label: ".x86_64.rpm 安装包",
  },
];

export function buildManifest({ tag, notes, publishedAt, setupUrl, signature }, mirrorPrefix = "") {
  const platform = { url: mirrorPrefix + setupUrl, signature };
  return {
    version: tag.replace(/^v/, ""),
    notes,
    pub_date: publishedAt,
    platforms: {
      "windows-x86_64-nsis": { ...platform },
      "windows-x86_64": { ...platform },
    },
  };
}

function matchesTagVersion(name, version, key) {
  if (!version) return true;
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (key === "linux-x86_64-rpm") {
    return new RegExp(`(?:^|[_-])${escaped}-\\d+\\.x86_64\\.rpm$`).test(name);
  }
  return new RegExp(`(?:^|[_-])${escaped}(?:_|-(?=aarch64|x(?:86_)?64))`, "i").test(name);
}

/**
 * Picks all available platform updater assets matching `tag` and their exact `.sig` files.
 * When `requireAll` is true, every entry in `PLATFORM_ASSET_RULES` must be present.
 */
export function pickPlatformAssets(tag, names, { requireAll = false, targets } = {}) {
  const version = String(tag || "").replace(/^v/, "");
  const found = {};
  for (const rule of PLATFORM_ASSET_RULES) {
    if (targets && !targets.includes(rule.key.split("-")[0])) continue;
    const asset = names.find((n) => rule.match(n) && matchesTagVersion(n, version, rule.key));
    if (!asset) {
      if (targets || requireAll || rule.key === "windows-x86_64-nsis") {
        throw new Error(`${tag} 的发布文件中找不到 ${rule.label}`);
      }
      continue;
    }
    const sig = names.find((n) => n === `${asset}.sig`);
    if (!sig) {
      throw new Error(`${tag} 的发布文件中找不到 ${asset}.sig 签名文件`);
    }
    found[rule.key] = { asset, sig, aliases: rule.aliases };
  }
  return found;
}

/** Picks the Windows NSIS updater installer and its exact .sig from asset names. */
export function pickAssets(tag, names) {
  const picked = pickPlatformAssets(tag, names, { requireAll: false });
  const win = picked["windows-x86_64-nsis"];
  return { setup: win.asset, sig: win.sig };
}

export function buildMultiPlatformManifest(
  { tag, notes, publishedAt, entries },
  mirrorPrefix = "",
) {
  const platforms = {};
  for (const [key, { url, signature, aliases = [] }] of Object.entries(entries)) {
    const item = { url: mirrorPrefix + url, signature };
    platforms[key] = { ...item };
    for (const alias of aliases) {
      platforms[alias] = { ...item };
    }
  }
  return {
    version: tag.replace(/^v/, ""),
    notes,
    pub_date: publishedAt,
    platforms,
  };
}

function main() {
  const args = process.argv.slice(2);
  const requireAll = args.includes("--require-all");
  const dir = args.find((a) => !a.startsWith("-"));
  const repo = process.env.GITHUB_REPOSITORY;
  const tag = process.env.GITHUB_REF_NAME;
  if (!dir || !repo || !tag) {
    throw new Error(
      "用法：node scripts/updater-manifest.mjs <assets-dir> [--require-all]，并设置 GITHUB_REPOSITORY 和 GITHUB_REF_NAME",
    );
  }

  const picked = pickPlatformAssets(tag, readdirSync(dir), { requireAll });
  const entries = {};
  for (const [key, { asset, sig, aliases }] of Object.entries(picked)) {
    entries[key] = {
      url: `https://github.com/${repo}/releases/download/${tag}/${asset}`,
      signature: readFileSync(join(dir, sig), "utf8").trim(),
      aliases,
    };
  }
  const notesFile = process.env.RELEASE_NOTES_FILE;
  const input = {
    tag,
    notes: notesFile ? readFileSync(notesFile, "utf8").trim() : "",
    publishedAt: new Date().toISOString(),
    entries,
  };
  writeFileSync(join(dir, "latest.json"), JSON.stringify(buildMultiPlatformManifest(input), null, 2));
  writeFileSync(
    join(dir, "latest-proxy.json"),
    JSON.stringify(buildMultiPlatformManifest(input, MIRROR), null, 2),
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
