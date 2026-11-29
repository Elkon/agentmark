// AgentMark's background: starts annotate mode on the tab the user picked, captures that
// tab for the screenshot, and hands notes and screenshot to herdr. It talks only to the
// native host that AgentMark's herdr plugin registers, which puts them in the herdr agent
// in view; web pages can't reach that host.
const api = globalThis.browser ?? chrome;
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
  api.action.setBadgeBackgroundColor({ tabId: tab.id, color: ok ? "#1a7f37" : "#cf222e" });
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
    badge(tab, { ok: false, error: `can't run on this page: ${e?.message ?? e}` });
  }
}

// The right-click sends that need no marks: what to send for each.
async function grab(kind, tab, info) {
  if (kind === "screenshot") return { data_url: await api.tabs.captureVisibleTab(tab.windowId, { format: "png" }) };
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
      api.tabs.captureVisibleTab(sender.tab.windowId, { format: "png" }).then(
        (dataUrl) => reply({ dataUrl }),
        (e) => reply({ error: e?.message ?? String(e) }),
      );
      return true;
    case "send": { // from annotate.js: the notes, and the screenshot if it was taken
      const v = msg.annotation;
      deliver({ kind: "annotations", url: v.url, title: v.title, annotation: v, data_url: msg.dataUrl ?? undefined }).then(reply);
      return true;
    }
  }
});
