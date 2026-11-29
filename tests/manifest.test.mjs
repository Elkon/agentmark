import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { firefoxManifest, GECKO_ID, UPDATE_URL, updatesJson } from "../scripts/build.mjs";

const manifest = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));

// AgentMark's herdr plugin lets in these two ids (src/setup.rs).
const CHROME_ID = "gcjhgedingjpphdncdagkfhloppdhnng";

test("the key pins the Chrome id herdr's native host allows", () => {
  const hex = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32);
  const id = [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
  assert.equal(id, CHROME_ID);
  assert.ok(manifest.permissions.includes("nativeMessaging"));
});

test("Firefox gets a background script, the id and no key", () => {
  const f = firefoxManifest(manifest);
  assert.deepEqual(f.background, { scripts: ["inpage.js", "background.js"] });
  assert.equal(f.browser_specific_settings.gecko.id, GECKO_ID);
  assert.equal(GECKO_ID, "agentmark@elkon.github.io");
  assert.deepEqual(f.browser_specific_settings.gecko.data_collection_permissions, { required: ["none"] });
  assert.equal(f.key, undefined);
  assert.ok(manifest.key, "the Chrome manifest keeps its key");
  assert.equal(f.version, manifest.version);
  assert.deepEqual(f.action.theme_icons[0], { size: 16, light: "icons/glyph-light-16.png", dark: "icons/glyph-dark-16.png" });
  assert.equal(manifest.action.theme_icons, undefined, "Chrome has no theme icons");
});

test("Firefox updates itself from the latest GitHub release", () => {
  assert.equal(firefoxManifest(manifest).browser_specific_settings.gecko.update_url, UPDATE_URL);
  assert.equal(UPDATE_URL, "https://github.com/Elkon/agentmark/releases/latest/download/updates.json");
  const [u] = updatesJson("1.2.3", Buffer.from("xpi")).addons[GECKO_ID].updates;
  assert.equal(u.version, "1.2.3");
  assert.equal(u.update_link, "https://github.com/Elkon/agentmark/releases/download/v1.2.3/agentmark-1.2.3-firefox.xpi");
  assert.match(u.update_hash, /^sha256:[0-9a-f]{64}$/);
});

test("every icon the manifests name exists", () => {
  const f = firefoxManifest(manifest);
  const paths = [
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...f.action.theme_icons.flatMap((t) => [t.light, t.dark]),
  ];
  for (const p of paths) assert.ok(existsSync(new URL(`../extension/${p}`, import.meta.url)), p);
});
