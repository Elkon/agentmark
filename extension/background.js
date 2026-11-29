// AgentMark's background: starts annotate mode on the tab the user picked, captures that
// tab for the screenshot, and opens the copy window on pages without a clipboard API.
// It talks to nothing outside the browser.
const api = globalThis.browser ?? chrome;
let pending = null; // { text, dataUrl } for the copy window

api.contextMenus.removeAll(() => {
  api.contextMenus.create({ id: "annotate", title: "Annotate for an agent…", contexts: ["page", "selection", "link", "image"] });
});

function flag(tab, error) {
  api.action.setBadgeBackgroundColor({ tabId: tab.id, color: "#cf222e" });
  api.action.setBadgeText({ tabId: tab.id, text: "!" });
  api.action.setTitle({ tabId: tab.id, title: `AgentMark can't run here: ${error}` });
  setTimeout(() => api.action.setBadgeText({ tabId: tab.id, text: "" }), 4000);
}

async function annotate(tab) {
  if (!tab?.id) return;
  try {
    await api.scripting.executeScript({ target: { tabId: tab.id }, files: ["prompt.js", "annotate.js"] });
  } catch (e) {
    flag(tab, e?.message ?? String(e));
  }
}

api.action.onClicked.addListener(annotate);
api.commands.onCommand.addListener((command, tab) => command === "annotate" && annotate(tab));
api.contextMenus.onClicked.addListener((info, tab) => info.menuItemId === "annotate" && annotate(tab));

api.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== api.runtime.id) return;
  switch (msg?.agentmark) {
    case "capture": // from annotate.js, once its toolbar is hidden
      if (!sender.tab) return;
      api.tabs.captureVisibleTab(sender.tab.windowId, { format: "png" }).then(
        (dataUrl) => reply({ dataUrl }),
        (e) => reply({ error: e?.message ?? String(e) }),
      );
      return true;
    case "review": // the page couldn't copy: hand it to the copy window
      pending = { text: String(msg.text ?? ""), dataUrl: msg.dataUrl ?? null };
      api.windows.create({ url: api.runtime.getURL("copy.html"), type: "popup", width: 620, height: 720 });
      reply({ ok: true });
      return;
    case "pending": // from copy.html
      reply(pending);
      return;
  }
});
