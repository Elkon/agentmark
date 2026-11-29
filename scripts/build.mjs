// Builds the browser packages from extension/ into dist/:
//   agentmark-<version>-chrome.zip    Chrome, Edge, Brave (and the Chrome Web Store)
//   agentmark-<version>-firefox.xpi   Firefox, LibreWolf (and addons.mozilla.org)
// No dependencies: Node 18+ and the `zip` command.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "extension");
const dist = join(root, "dist");
const manifest = JSON.parse(readFileSync(join(src, "manifest.json"), "utf8"));

export const GECKO_ID = "agentmark@elkon.github.io";

/** Firefox's MV3 differs: a background script instead of a service worker, and an id. */
export function firefoxManifest(m) {
  const f = structuredClone(m);
  f.background = { scripts: ["background.js"] };
  f.browser_specific_settings = {
    gecko: {
      id: GECKO_ID,
      // 128: ClipboardItem with images; the ESR that LibreWolf and Firefox share.
      strict_min_version: "128.0",
      data_collection_permissions: { required: ["none"] },
    },
  };
  return f;
}

function pack(name, m, out) {
  const dir = join(dist, name);
  rmSync(dir, { recursive: true, force: true });
  cpSync(src, dir, { recursive: true, filter: (p) => !p.endsWith(".svg") && !p.endsWith(".DS_Store") });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(m, null, 2) + "\n");
  rmSync(join(dist, out), { force: true });
  execFileSync("zip", ["-q", "-X", "-r", join(dist, out), "."], { cwd: dir });
  console.log(`dist/${out}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(dist, { recursive: true });
  pack("chrome", manifest, `agentmark-${manifest.version}-chrome.zip`);
  pack("firefox", firefoxManifest(manifest), `agentmark-${manifest.version}-firefox.xpi`);
}
