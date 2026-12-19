import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildMultiPlatformManifest, MIRROR, pickPlatformAssets } from "./updater-manifest.mjs";

const systems = { windows: "windows", darwin: "macos", linux: "linux" };
const targetOrder = ["windows", "darwin", "linux"];
const labels = { windows: "Windows", darwin: "macOS", linux: "Linux" };
const DOWNLOADS_START = "<!-- routa-downloads:start -->";
const DOWNLOADS_END = "<!-- routa-downloads:end -->";
const SAFE_ASSET_NAME = /^[A-Za-z0-9._-]+$/;
const INSTALLER_SUFFIX = /\.(?:exe|dmg|deb|rpm)$/i;
const read = path => readFileSync(path, "utf8").trim();
const json = path => JSON.parse(read(path));
const save = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");

function validateTargets(targets) {
  if (
    !Array.isArray(targets) ||
    !targets.length ||
    new Set(targets).size !== targets.length ||
    targets.some(t => !Object.hasOwn(systems, t))
  ) {
    throw new Error("Invalid release targets");
  }
}

function parseTargets(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("Invalid release targets");
  }
  const targets = raw.split(",");
  validateTargets(targets);
  return targets;
}

function isCarryOverInstaller(name) {
  return (
    typeof name === "string" &&
    SAFE_ASSET_NAME.test(name) &&
    !name.startsWith(".") &&
    !name.includes("..") &&
    name !== "SHA256SUMS.txt" &&
    !name.endsWith(".sig") &&
    !name.endsWith(".app.tar.gz") &&
    !name.endsWith(".json") &&
    INSTALLER_SUFFIX.test(name)
  );
}

function assetPriority(target, name) {
  if (target === "windows") {
    if (name.endsWith("_x64-setup.exe") && !name.endsWith("_x64-offline-setup.exe")) return 0;
    if (name.endsWith("_x64-offline-setup.exe")) return 1;
  } else if (target === "darwin") {
    if (/(?:_|-)aarch64\.dmg$/i.test(name)) return 0;
    if (/(?:_|-)x(?:86_)?64\.dmg$/i.test(name)) return 1;
  } else if (target === "linux") {
    if (name.endsWith("_amd64.deb") || name.endsWith(".deb")) return 0;
    if (name.endsWith(".x86_64.rpm") || name.endsWith(".rpm")) return 1;
  }
  return 2;
}

function sortTargetAssets(target, items, getName = item => item.name) {
  return [...items].sort((a, b) => {
    const diff = assetPriority(target, getName(a)) - assetPriority(target, getName(b));
    return diff !== 0 ? diff : getName(a).localeCompare(getName(b));
  });
}

function getTargetCarryOverEntry(index, target) {
  const entry = index[systems[target]];
  if (!entry?.tag_name || !Array.isArray(entry.assets)) return null;
  validateTag(entry.tag_name);
  const assets = sortTargetAssets(
    target,
    entry.assets.filter(a => isCarryOverInstaller(a?.name)),
  );
  if (!assets.length) return null;
  return { tag: entry.tag_name, assets };
}

export function getCarryOverAssets(targets, root, tag = "") {
  validateTargets(targets);
  if (tag && tag.includes("-")) return [];
  const indexPath = join(root, "downloads.json");
  if (!existsSync(indexPath)) return [];
  const index = json(indexPath);
  const items = [];
  for (const target of targetOrder) {
    if (targets.includes(target)) continue;
    const entry = getTargetCarryOverEntry(index, target);
    if (!entry) continue;
    for (const asset of entry.assets) {
      items.push({ target, tag: entry.tag, name: asset.name });
    }
  }
  return items;
}

export function buildDownloadsMarkdown({ tag, targets, repo, files, names = [], root }) {
  validateTargets(targets);
  const isPrerelease = Boolean(tag && tag.includes("-"));
  const indexPath = join(root, "downloads.json");
  const index = !isPrerelease && existsSync(indexPath) ? json(indexPath) : {};
  const releaseBase = `https://github.com/${repo}/releases/download/${tag}/`;
  const present = new Set(names);
  const rows = [];
  for (const target of targetOrder) {
    if (targets.includes(target)) {
      const assetNames = sortTargetAssets(
        target,
        (files[target] || []).filter(Boolean),
        name => name,
      );
      if (!assetNames.length) continue;
      const links = assetNames.map(name => `[${name}](${releaseBase}${name})`).join(", ");
      rows.push(`| ${labels[target]} | \`${tag}\` | ${links} |`);
    } else {
      if (isPrerelease) continue;
      const entry = getTargetCarryOverEntry(index, target);
      if (!entry) continue;
      const versionLink = `[\`${entry.tag}\`](https://github.com/${repo}/releases/tag/${entry.tag})`;
      const links = entry.assets.map(a => {
        const url = present.has(a.name)
          ? releaseBase + a.name
          : (a.browser_download_url || `https://github.com/${repo}/releases/download/${entry.tag}/${a.name}`);
        return `[${a.name}](${url})`;
      }).join(", ");
      rows.push(`| ${labels[target]} | ${versionLink} | ${links} |`);
    }
  }
  if (!rows.length) return "";
  return [
    DOWNLOADS_START,
    "## Downloads",
    "",
    "| Platform | Version | Assets |",
    "| --- | --- | --- |",
    ...rows,
    DOWNLOADS_END,
  ].join("\n");
}

export function stripDownloadsSection(notes) {
  if (!notes) return "";
  const normalized = notes.replace(/\r\n?/g, "\n");
  const pattern = new RegExp(`\\n*${DOWNLOADS_START}[\\s\\S]*?${DOWNLOADS_END}\\n*`, "g");
  return normalized.replace(pattern, "\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function validateTag(tag, previous) {
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)) {
    throw new Error("Expected stable vX.Y.Z");
  }
  if (!previous) return;
  const next = tag.slice(1).split(".").map(Number);
  const last = previous.slice(1).split(".").map(Number);
  const i = next.findIndex((n, i) => n !== last[i]);
  if (i < 0 || next[i] < last[i]) throw new Error(`${tag} must follow ${previous}`);
}

function checkPlan(tag, targets, root, draft) {
  validateTargets(targets);
  const indexPath = join(root, "downloads.json");
  const index = existsSync(indexPath) ? json(indexPath) : {};
  const full = targets.length === 3;
  if (!full && !index.latest) throw new Error("Publish a full migration release first");
  if (!tag.includes("-")) validateTag(tag, index.latest);
  else if (!draft) throw new Error("Stable releases only");

  return { index, indexPath, full };
}

export function updateChannels({ tag, targets, repo, assets, signatures, notes, date, root, draft }) {
  const { index, indexPath, full } = checkPlan(tag, targets, root, draft);
  const names = assets.map(a => a.name);
  const picked = pickPlatformAssets(tag, names, { targets });
  const version = tag.slice(1);
  const files = {
    windows: [`routa_${version}_x64-setup.exe`, `routa_${version}_x64-offline-setup.exe`],
    darwin: [`Routa_${version}_aarch64.dmg`, `Routa_${version}_x64.dmg`],
    linux: [picked["linux-x86_64-deb"]?.asset, picked["linux-x86_64-rpm"]?.asset],
  };
  for (const name of ["SHA256SUMS.txt", ...targets.flatMap(t => files[t])]) {
    if (!names.includes(name)) throw new Error(`Missing release asset: ${name}`);
  }
  const base = `https://github.com/${repo}/releases/download/${tag}/`;
  const entries = {};
  for (const [key, { asset, sig, aliases }] of Object.entries(picked)) {
    const signature = read(join(signatures, sig));
    const prefix = key.startsWith("darwin-") ? `Routa_${version}_` : `routa_${version}_`;
    const matchesVersion =
      asset.startsWith(prefix) || (!key.startsWith("darwin-") && asset.startsWith(`routa-${version}-`));
    if (!signature || !matchesVersion) throw new Error(`Invalid asset: ${asset}`);
    entries[key] = { url: base + asset, signature, aliases };
  }
  const cleanNotes = stripDownloadsSection(notes);
  function writePair(dir, subset) {
    mkdirSync(dir, { recursive: true });
    const input = { tag, notes: cleanNotes, publishedAt: date, entries: subset };
    save(join(dir, "latest.json"), buildMultiPlatformManifest(input));
    save(join(dir, "latest-proxy.json"), buildMultiPlatformManifest(input, MIRROR));
  }

  // Old clients always see a complete, signed release, even on a partial draft.
  const legacy = join(root, "legacy");
  if (draft) {
    save(join(draft, "targets.json"), targets);
    if (full) writePair(draft, entries);
    else for (const file of ["latest.json", "latest-proxy.json"]) {
      save(join(draft, file), json(join(legacy, file)));
    }
    return { downloadsMarkdown: buildDownloadsMarkdown({ tag, targets, repo, files, names, root }) };
  }

  if (full) writePair(legacy, entries);
  for (const target of targets) {
    const subset = Object.fromEntries(Object.entries(entries).filter(([key]) => key.startsWith(target + "-")));
    writePair(join(root, target), subset);
    const downloads = assets.filter(a => files[target].includes(a.name) || a.name === "SHA256SUMS.txt")
      .map(({ name, size }) => ({ name, size, browser_download_url: base + name }));
    index[systems[target]] = { tag_name: tag, assets: downloads };
  }
  save(indexPath, { ...index, latest: tag });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const repo = process.env.GITHUB_REPOSITORY;
  const root = "channels/stable";
  if (process.argv[2] === "check") {
    checkPlan(process.env.TAG, parseTargets(process.env.TARGETS), root, true);
  } else if (process.argv[2] === "carry-over") {
    const items = getCarryOverAssets(parseTargets(process.env.TARGETS), root, process.env.TAG);
    for (const { tag, name } of items) {
      process.stdout.write(`${tag}\t${name}\n`);
    }
  } else if (process.argv[2] === "draft") {
    const draft = "release-assets";
    const originalNotes = read("release-notes.md");
    const { downloadsMarkdown } = updateChannels({
      tag: process.env.TAG, targets: parseTargets(process.env.TARGETS), repo, root, draft,
      assets: readdirSync(draft).map(name => ({ name })), signatures: draft,
      notes: originalNotes, date: new Date().toISOString(),
    });
    if (downloadsMarkdown) {
      const body = stripDownloadsSection(originalNotes);
      const nextNotes = body ? `${body}\n\n${downloadsMarkdown}\n` : `${downloadsMarkdown}\n`;
      writeFileSync("release-notes.md", nextNotes);
    }
  } else {
    const release = json("release.json");
    if (release.draft || release.prerelease || release.tag_name !== process.env.TAG ||
        release.assets.some(a => a.state !== "uploaded")) throw new Error("Release not ready");
    updateChannels({
      tag: release.tag_name, targets: json("metadata/targets.json"), repo, root,
      assets: release.assets, signatures: "metadata", notes: release.body || "", date: release.published_at,
    });
  }
}
