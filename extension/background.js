// AgentMark's background: starts annotate mode on the tab the user picked, captures that
// tab for the screenshot, and hands notes and screenshot to herdr. It talks only to the
// native host that AgentMark's herdr plugin registers, which puts them in the herdr agent
// in view; web pages can't reach that host.
const api = globalThis.browser ?? chrome;
// Chrome's service worker loads the in-page functions here; Firefox lists inpage.js before
// this file among its background scripts.
if (typeof agentmarkInspect === "undefined") importScripts("inpage.js");
const HOST = "io.github.elkon.agentmark"; // src/setup.rs
const MENUS = [
  ["annotate", "Annotate for herdr…", ["page", "selection", "link", "image"]],
  ["selection", "Send selection to herdr", ["selection"]],
  ["link", "Send link to herdr", ["link"]],
  ["page", "Send page text to herdr", ["page"]],
  ["screenshot", "Send screenshot to herdr", ["page", "selection", "link", "image"]],
];

api.contextMenus.removeAll(() => {
  for (const [id, title, contexts] of MENUS) api.contextMenus.create({ id, title, contexts });
});

// The browser's own wording when the host isn't registered, turned into what to do.
function explain(e) {
  const m = String(e?.message ?? e);
  if (/not found|no such native application|forbidden|disconnected port/i.test(m)) {
    return "AgentMark's herdr plugin isn't connected to this browser. Install it (herdr plugin install Elkon/agentmark) and restart herdr; for a browser installed since, run the action \"AgentMark: connect browsers\" in herdr.";
  }
  return m;
}

async function deliver(msg) {
  try {
    const res = await api.runtime.sendNativeMessage(HOST, msg);
    return res?.ok ? { ok: true, agent: res.agent } : { ok: false, error: res?.error || "no reply from herdr" };
  } catch (e) {
    return { ok: false, error: explain(e) };
  }
}

function badge(tab, res) {
  const ok = res.ok;
  api.action.setBadgeBackgroundColor({ tabId: tab.id, color: ok ? "#24292f" : "#cf222e" });
  api.action.setBadgeText({ tabId: tab.id, text: ok ? "✓" : "!" });
  api.action.setTitle({ tabId: tab.id, title: ok ? `Sent to herdr agent ${res.agent}` : `AgentMark: ${res.error}` });
  setTimeout(() => {
    api.action.setBadgeText({ tabId: tab.id, text: "" });
    api.action.setTitle({ tabId: tab.id, title: "" });
  }, 6000);
}

async function annotate(tab) {
  if (!tab?.id) return;
  try {
    await api.scripting.executeScript({ target: { tabId: tab.id }, files: ["annotate.js"] });
  } catch (e) {
    return badge(tab, { ok: false, error: `can't run on this page: ${e?.message ?? e}` });
  }
  // Console errors and failed requests, from now on. Without it the notes still go.
  api.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", func: agentmarkRecord }).catch(() => {});
}

// A recording (Record in the toolbar) follows its tab from page to page. The toolbar sends
// its state here after every change; session storage keeps it while the service worker
// sleeps. When a new page loads in that tab, AgentMark opens there again and carries on.
const recKey = (tabId) => `rec:${tabId}`;
async function recGet(tabId) {
  return (await api.storage.session.get(recKey(tabId)))[recKey(tabId)] ?? null;
}
function recSet(tabId, state) {
  return state ? api.storage.session.set({ [recKey(tabId)]: state }) : api.storage.session.remove(recKey(tabId));
}
api.tabs.onRemoved.addListener((tabId) => recSet(tabId, null));
api.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== "complete") return;
  const state = await recGet(tabId);
  if (!state) return;
  // Some sites report a load for an in-page navigation too, with AgentMark still open there
  // (it notes those itself); opening it again would close it.
  const open = await api.scripting.executeScript({ target: { tabId }, func: () => !!globalThis.__agentmark }).then(([r]) => r?.result, () => false);
  if (open) return;
  // Pages no extension may touch (the browser's own) are skipped; the next one carries on.
  await api.scripting.executeScript({ target: { tabId }, world: "MAIN", func: agentmarkRecord }).catch(() => {});
  await api.scripting.executeScript({ target: { tabId }, files: ["annotate.js"] }).catch(() => {});
});

// Chrome allows two captures a second; a whole page takes several in a row.
let lastCapture = 0;
async function capture(windowId) {
  const wait = lastCapture + 550 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  try {
    return await api.tabs.captureVisibleTab(windowId, { format: "png" });
  } finally {
    lastCapture = Date.now();
  }
}

// The right-click sends that need no marks: what to send for each.
async function grab(kind, tab, info) {
  if (kind === "screenshot") return { data_url: await capture(tab.windowId) };
  if (kind === "link") return { text: info.linkUrl };
  if (kind === "selection" && info.selectionText) return { text: info.selectionText };
  const [{ result }] = await api.scripting.executeScript({
    target: { tabId: tab.id },
    func: (k) => (k === "selection" ? String(getSelection()) : document.body.innerText),
    args: [kind],
  });
  return { text: result };
}

async function send(kind, tab, info) {
  let res;
  try {
    res = await deliver({ kind, url: tab.url, title: tab.title, ...(await grab(kind, tab, info)) });
  } catch (e) {
    res = { ok: false, error: e?.message ?? String(e) };
  }
  badge(tab, res);
}

api.action.onClicked.addListener(annotate);
api.commands.onCommand.addListener((command, tab) => command === "annotate" && annotate(tab));
api.contextMenus.onClicked.addListener((info, tab) =>
  info.menuItemId === "annotate" ? annotate(tab) : send(info.menuItemId, tab, info));

api.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== api.runtime.id || !sender.tab) return;
  switch (msg?.agentmark) {
    case "capture": // from annotate.js, once its toolbar is hidden
      capture(sender.tab.windowId).then(
        (dataUrl) => reply({ dataUrl }),
        (e) => reply({ error: e?.message ?? String(e) }),
      );
      return true;
    case "hello": // from annotate.js as it opens: the recording to carry on, if any
      recGet(sender.tab.id).then(reply, () => reply(null));
      return true;
    case "rec-sync": // from annotate.js: the recording now, or null when it's over
      recSet(sender.tab.id, msg.state ?? null).then(() => reply(true), () => reply(false));
      return true;
    case "page-shot": // from annotate.js while recording: keep a screenshot of this page for its step
      capture(sender.tab.windowId)
        .then((dataUrl) => api.runtime.sendNativeMessage(HOST, { kind: "shot", url: sender.tab.url ?? "", data_url: dataUrl }))
        .then((res) => reply(res?.ok ? { path: res.path } : null), () => reply(null));
      return true;
    case "inspect": // from annotate.js at Send: the marked elements' code, and early failures
      api.scripting.executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] }, world: "MAIN", func: agentmarkInspect, args: [msg.fromLoad] })
        .then(([r]) => reply(r?.result ?? null), () => reply(null));
      return true;
    case "native": // from annotate.js: the text Send would deliver (Review), the plugin's settings
      if (msg.kind !== "preview" && msg.kind !== "settings") return;
      api.runtime.sendNativeMessage(HOST, { kind: msg.kind, url: sender.tab.url ?? "", annotation: msg.annotation, whole: msg.whole, set: msg.set, clear_shots: msg.clearShots })
        .then((res) => reply(res ?? { ok: false, error: "no reply from herdr" }), (e) => reply({ ok: false, error: explain(e) }));
      return true;
    case "send": { // from annotate.js: the notes, and the screenshot (or the whole page's) if taken
      const v = msg.annotation;
      deliver({ kind: "annotations", url: v.url, title: v.title, annotation: v, data_url: msg.dataUrl ?? undefined, slices: msg.slices ?? undefined }).then(reply);
      return true;
    }
  }
});
