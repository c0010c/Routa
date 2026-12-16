import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildMultiPlatformManifest, MIRROR, pickPlatformAssets } from "./updater-manifest.mjs";

const systems = { windows: "windows", darwin: "macos", linux: "linux" };
const read = path => readFileSync(path, "utf8").trim();
const json = path => JSON.parse(read(path));
const save = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");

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
  if (!targets.length || new Set(targets).size !== targets.length ||
      targets.some(t => !Object.hasOwn(systems, t))) throw new Error("Invalid release targets");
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
  function writePair(dir, subset) {
    mkdirSync(dir, { recursive: true });
    const input = { tag, notes, publishedAt: date, entries: subset };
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
    return;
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
    checkPlan(process.env.TAG, process.env.TARGETS.split(","), root, true);
  } else if (process.argv[2] === "draft") {
    const draft = "release-assets";
    updateChannels({
      tag: process.env.TAG, targets: process.env.TARGETS.split(","), repo, root, draft,
      assets: readdirSync(draft).map(name => ({ name })), signatures: draft,
      notes: read("release-notes.md"), date: new Date().toISOString(),
    });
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
