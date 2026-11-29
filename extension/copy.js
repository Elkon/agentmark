// The copy window, for pages without a clipboard API: shows what will be copied and
// copies it on the user's click (an extension page may use the clipboard).
const api = globalThis.browser ?? chrome;
const $ = (id) => document.getElementById(id);

const toBlob = (dataUrl) => {
  const [head, b64] = dataUrl.split(",");
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: head.slice(5).split(";")[0] });
};

(async () => {
  const data = await api.runtime.sendMessage({ agentmark: "pending" });
  if (!data) {
    $("status").textContent = "Nothing to copy: annotate a page again.";
    $("status").className = "error";
    document.querySelectorAll("button").forEach((b) => (b.disabled = true));
    return;
  }
  $("prompt").textContent = data.text;
  if (data.dataUrl) $("shot").src = data.dataUrl;
  else $("image").disabled = true;

  const copy = async (parts, what) => {
    const item = {};
    if (parts.includes("text")) item["text/plain"] = new Blob([data.text], { type: "text/plain" });
    if (parts.includes("image") && data.dataUrl) item["image/png"] = toBlob(data.dataUrl);
    try {
      await navigator.clipboard.write([new ClipboardItem(item)]);
      $("status").className = "";
      $("status").textContent = `Copied ${what}.`;
      if (parts.length === 2) setTimeout(() => window.close(), 1200);
    } catch (e) {
      $("status").className = "error";
      $("status").textContent = `Could not copy: ${e?.message ?? e}`;
    }
  };
  $("copy").onclick = () => copy(["text", "image"], data.dataUrl ? "the notes and the screenshot" : "the notes");
  $("text").onclick = () => copy(["text"], "the notes");
  $("image").onclick = () => copy(["image"], "the screenshot");
})();
