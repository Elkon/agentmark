// What AgentMark runs in the page's own world (scripting.executeScript, world MAIN): only
// there are the page's frameworks and its console, fetch and XHR within reach. Each
// function is sent on its own, so each is self-contained. Everything they return is page
// content: herdr marks it as untrusted for the agent.

/** From when AgentMark opens on a page: its console errors and warnings, uncaught errors,
 *  and requests that fail. Kept in the page until it reloads; a second call does nothing. */
function agentmarkRecord() {
  if (window.__agentmarkLog) return;
  const MAX = 50;
  // start: what the browser itself kept from before this moment is added at Send.
  const log = (window.__agentmarkLog = { console: [], requests: [], start: performance.now() });
  const abs = (u) => {
    try {
      return new URL(u, location.href).href;
    } catch {
      return String(u);
    }
  };
  const push = (list, kind, rec) => {
    list.push({ ...rec, t: Date.now() });
    if (list.length > MAX) list.shift();
    // Tells AgentMark's toolbar, which lives in another world, to count one more.
    document.dispatchEvent(new Event(`agentmark:${kind}`));
  };
  const str = (a) => {
    try {
      if (a instanceof Error) return a.stack || String(a);
      if (a && typeof a === "object") return JSON.stringify(a)?.slice(0, 300) ?? String(a);
      return String(a);
    } catch {
      return String(a);
    }
  };
  for (const level of ["error", "warn"]) {
    const orig = console[level];
    console[level] = function (...args) {
      push(log.console, "console", { level, text: args.map(str).join(" ").slice(0, 800) });
      return orig.apply(this, args);
    };
  }
  addEventListener("error", (e) => {
    const t = e.target;
    if (t && t !== window && (t.src || t.href)) {
      push(log.requests, "request", { method: "GET", url: String(t.src || t.href), status: 0, what: `${t.tagName.toLowerCase()} failed to load` });
    } else {
      const where = e.filename ? ` (${e.filename}:${e.lineno}:${e.colno})` : "";
      push(log.console, "console", { level: "error", text: (e.error?.stack || `${e.message}${where}`).slice(0, 800) });
    }
  }, true);
  addEventListener("unhandledrejection", (e) => push(log.console, "console", { level: "error", text: `Unhandled rejection: ${str(e.reason)}`.slice(0, 800) }));
  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = async function (input, init) {
      const method = String(init?.method || input?.method || "GET").toUpperCase();
      const url = abs(input?.url ?? input);
      try {
        const res = await origFetch.apply(this, arguments);
        if (!res.ok && res.type !== "opaque") push(log.requests, "request", { method, url, status: res.status, what: res.statusText });
        return res;
      } catch (err) {
        if (err?.name !== "AbortError") push(log.requests, "request", { method, url, status: 0, what: String(err?.message || err) });
        throw err;
      }
    };
  }
  const X = XMLHttpRequest.prototype, open = X.open, send = X.send;
  X.open = function (method, url) {
    this.__agentmark = { method: String(method).toUpperCase(), url: abs(url) };
    return open.apply(this, arguments);
  };
  X.send = function () {
    this.addEventListener("loadend", () => {
      const r = this.__agentmark;
      if (r && (this.status === 0 || this.status >= 400)) push(log.requests, "request", { ...r, status: this.status, what: this.status ? this.statusText : "network error" });
    });
    return send.apply(this, arguments);
  };
}

/** At Send: where each marked element (tagged data-agentmark-n) comes from in the page's
 *  code, and what went wrong since `since` (ms). `fromLoad` adds the failed requests the
 *  browser kept since the page loaded, before AgentMark was recording. */
function agentmarkInspect(since, fromLoad) {
  const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  // The first frame of a stack that's the app's code, not React's or a dependency's.
  const appFrame = (stack) => {
    for (const line of String(stack ?? "").split("\n")) {
      const m = line.match(/((?:https?|file|webpack[\w-]*):\/\/[^\s()]+?):(\d+):(\d+)\)?\s*$/);
      if (m && !/node_modules|react-dom|react\.development|jsx-dev-runtime|jsx-runtime|\/\.vite\/deps\//.test(m[1])) {
        return `${m[1].replace(/\?[^:]*$/, "")}:${m[2]}:${m[3]}`;
      }
    }
    return "";
  };
  const nameOf = (t) => (t && (t.displayName || t.name || t.render?.displayName || t.render?.name || t.type?.displayName || t.type?.name)) || "";
  const react = (el) => {
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
    if (!key) return null;
    const components = [];
    let file = "";
    for (let f = el[key]; f && components.length < 4; f = f.return) {
      const src = f._debugSource;
      if (!file && src?.fileName) file = `${src.fileName}:${src.lineNumber}${src.columnNumber ? ":" + src.columnNumber : ""}`;
      if (!file && f._debugStack) file = appFrame(f._debugStack.stack ?? f._debugStack);
      if (f.type && typeof f.type !== "string") {
        const n = nameOf(f.type);
        if (n && !/^(Fragment|Suspense|StrictMode|Provider|Consumer)$/.test(n)) components.unshift(n);
      }
    }
    return { framework: "React", components, file };
  };
  const vue = (el) => {
    let inst = null;
    for (let e = el; e && !inst; e = e.parentElement) inst = e.__vueParentComponent || null;
    if (inst) {
      const components = [];
      const file = inst.type?.__file || "";
      for (let i = inst; i && components.length < 4; i = i.parent) {
        const n = i.type?.name || i.type?.__name;
        if (n) components.unshift(n);
      }
      return { framework: "Vue", components, file };
    }
    for (let e = el; e; e = e.parentElement) {
      const vm = e.__vue__;
      if (!vm) continue;
      const components = [];
      for (let v = vm; v && components.length < 4; v = v.$parent) {
        const n = v.$options?.name || v.$options?._componentTag;
        if (n) components.unshift(n);
      }
      return { framework: "Vue", components, file: vm.$options?.__file || "" };
    }
    return null;
  };
  const svelte = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const loc = e.__svelte_meta?.loc;
      if (loc?.file) return { framework: "Svelte", components: [], file: `${loc.file}:${loc.line}:${loc.column}` };
    }
    return null;
  };
  const angular = (el) => {
    const ng = window.ng;
    if (!ng?.getOwningComponent) return null;
    const c = ng.getComponent?.(el) || ng.getOwningComponent(el);
    return c ? { framework: "Angular", components: [c.constructor?.name].filter(Boolean), file: "" } : null;
  };
  // Dev plugins that write the source into the DOM.
  const attrs = (el) => {
    const a = el.closest("[data-inspector-relative-path]");
    if (a) return `${a.dataset.inspectorRelativePath}:${a.dataset.inspectorLine}:${a.dataset.inspectorColumn}`;
    const v = el.closest("[data-v-inspector]");
    if (v) return v.dataset.vInspector;
    const astro = el.closest("[data-astro-source-file]");
    if (astro) return `${astro.dataset.astroSourceFile}:${astro.dataset.astroSourceLoc || ""}`;
    const sentry = el.closest("[data-sentry-source-file]");
    if (sentry) return sentry.dataset.sentrySourceFile;
    return "";
  };
  const sources = {};
  for (const el of document.querySelectorAll("[data-agentmark-n]")) {
    let s = null;
    try {
      s = react(el) || vue(el) || svelte(el) || angular(el);
    } catch {}
    const file = attrs(el);
    if (!s && !file) continue;
    s = s || { framework: "", components: [], file: "" };
    if (file && !s.file) s.file = file;
    sources[el.dataset.agentmarkN] = { framework: s.framework, components: s.components.map((c) => clip(c, 60)), file: clip(s.file, 300) };
  }

  const log = window.__agentmarkLog || { console: [], requests: [], start: Infinity };
  // Repeats of one message count once.
  const consoleOut = [];
  for (const r of log.console.filter((r) => r.t >= since)) {
    const last = consoleOut[consoleOut.length - 1];
    if (last && last.level === r.level && last.text === r.text) last.count++;
    else consoleOut.push({ level: r.level, text: r.text, count: 1 });
  }
  const requests = log.requests.filter((r) => r.t >= since).map(({ method, url, status, what }) => ({ method, url: clip(url, 300), status, what: clip(what, 120) }));
  if (fromLoad) {
    const seen = new Set(requests.map((r) => `${r.url} ${r.status}`));
    const entries = [...performance.getEntriesByType("navigation"), ...performance.getEntriesByType("resource")];
    for (const e of entries) {
      // responseStatus: Chrome 109+; other browsers leave it out, and so this out.
      if (!(e.responseStatus >= 400) || e.startTime >= log.start || seen.has(`${e.name} ${e.responseStatus}`)) continue;
      seen.add(`${e.name} ${e.responseStatus}`);
      requests.unshift({ method: "", url: clip(e.name, 300), status: e.responseStatus, what: `${e.initiatorType || "page"}, before AgentMark opened` });
    }
  }
  return { sources, console: consoleOut.slice(-30), requests: requests.slice(-30) };
}
