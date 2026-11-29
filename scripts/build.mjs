// Builds the browser packages from extension/ into dist/:
//   agentmark-<version>-chrome.zip    Chrome, Edge, Brave (and the Chrome Web Store)
//   agentmark-<version>-firefox.xpi   Firefox, LibreWolf (and addons.mozilla.org)
//   updates.json                      where Firefox and LibreWolf look for a newer .xpi
// No dependencies: Node 18+ and the `zip` command.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "extension");
const dist = join(root, "dist");
const manifest = JSON.parse(readFileSync(join(src, "manifest.json"), "utf8"));

export const GECKO_ID = "agentmark@elkon.github.io";
const RELEASES = "https://github.com/Elkon/agentmark/releases";
// Each release carries updates.json, so this always names the newest one.
export const UPDATE_URL = `${RELEASES}/latest/download/updates.json`;

/** Firefox's MV3 differs: a background script instead of a service worker, and an id (the
 *  native host names it as allowed); Chrome's key, which pins its id, means nothing there. */
export function firefoxManifest(m) {
  const f = structuredClone(m);
  delete f.key;
  f.background = { scripts: ["inpage.js", "background.js"] };
  f.browser_specific_settings = {
    gecko: {
      id: GECKO_ID,
      // The ESR that LibreWolf and Firefox share.
      strict_min_version: "128.0",
      data_collection_permissions: { required: ["none"] },
      // Installed from a file, it updates itself from the GitHub releases.
      update_url: UPDATE_URL,
    },
  };
  // The toolbar icon follows the theme: the white glyph on dark toolbars, the dark one on
  // light toolbars. Chrome can't, so it keeps the glyph on its dark tile.
  f.action = {
    ...f.action,
    theme_icons: [16, 32].map((size) => ({ size, light: `icons/glyph-light-${size}.png`, dark: `icons/glyph-dark-${size}.png` })),
  };
  return f;
}

/** What Firefox reads at UPDATE_URL: the newest version, where it is, and its hash. */
export function updatesJson(version, xpi) {
  const update = {
    version,
    update_link: `${RELEASES}/download/v${version}/agentmark-${version}-firefox.xpi`,
    update_hash: `sha256:${createHash("sha256").update(xpi).digest("hex")}`,
  };
  return { addons: { [GECKO_ID]: { updates: [update] } } };
}

function pack(name, m, out) {
  const dir = join(dist, name);
  rmSync(dir, { recursive: true, force: true });
  // The SVG sources stay out, and so do the theme icons where the manifest doesn't use them.
  const skip = (p) => p.endsWith(".svg") || p.endsWith(".DS_Store") || (!m.action.theme_icons && /glyph-(light|dark)-/.test(p));
  cpSync(src, dir, { recursive: true, filter: (p) => !skip(p) });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(m, null, 2) + "\n");
  rmSync(join(dist, out), { force: true });
  execFileSync("zip", ["-q", "-X", "-r", join(dist, out), "."], { cwd: dir });
  console.log(`dist/${out}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(dist, { recursive: true });
  pack("chrome", manifest, `agentmark-${manifest.version}-chrome.zip`);
  const xpi = `agentmark-${manifest.version}-firefox.xpi`;
  pack("firefox", firefoxManifest(manifest), xpi);
  const updates = updatesJson(manifest.version, readFileSync(join(dist, xpi)));
  writeFileSync(join(dist, "updates.json"), JSON.stringify(updates, null, 2) + "\n");
  console.log("dist/updates.json");
}
