// AgentMark: the user marks the page and writes notes; Send hands the notes, what they
// point at and a screenshot with the marks to herdr, for the agent in view. Four tools:
// - Element (E): click an element and comment on it;
// - Area (R): drag a box;
// - Arrow (A): drag an arrow; the element under its head is recorded;
// - Draw (D): draw freehand; click a drawing's number to add a note.
//
// Injected by background.js into the extension's isolated world, after prompt.js: the
// page's own scripts can't reach these variables, and only trusted (real) input drives
// it. Element text is page content; herdr labels it as such in what the agent gets.
(() => {
  if (globalThis.__agentmark) return;
  const api = globalThis.browser ?? chrome;
  const INK = "#d63384";
  const SVG = "http://www.w3.org/2000/svg";

  const selector = (el) => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && parts.length < 6; e = e.parentElement) {
      if (e.id && document.querySelectorAll("#" + CSS.escape(e.id)).length === 1) {
        parts.unshift("#" + CSS.escape(e.id));
        break;
      }
      const tag = e.tagName.toLowerCase();
      const sibs = e.parentElement ? [...e.parentElement.children].filter((c) => c.tagName === e.tagName) : [];
      parts.unshift(sibs.length > 1 ? `${tag}:nth-of-type(${sibs.indexOf(e) + 1})` : tag);
    }
    return parts.join(" > ");
  };
  const clean = (s, n) => (s || "").replace(/\s+/g, " ").trim().slice(0, n);
  const pageRect = (r) => ({ x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) });
  const describe = (el) => ({
    tag: el.tagName.toLowerCase(),
    id: el.id || "",
    classes: [...el.classList].slice(0, 4).join(" "),
    role: el.getAttribute("role") || "",
    name: clean(el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("placeholder") || el.getAttribute("title") || "", 80),
    selector: selector(el),
    text: clean(el.innerText || el.value || "", 300),
    rect: pageRect(el.getBoundingClientRect()),
  });

  // A run left over from before the extension reloaded lives in a world we can't reach;
  // taking its host away makes it clean up.
  document.querySelectorAll("[data-agentmark]").forEach((n) => n.remove());
  const host = document.createElement("div");
  host.dataset.agentmark = "";
  host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
  const root = host.attachShadow({ mode: "closed" });
  // A constructed stylesheet, not a <style> element: pages whose CSP forbids inline styles
  // (style-src 'self') would block that one and leave the toolbar unstyled.
  const css = `
    :host { all: initial; }
    * { box-sizing: border-box; font: 13px/1.35 system-ui, -apple-system, sans-serif; }
    .layer { position: fixed; inset: 0; pointer-events: none; }
    svg.ink { position: fixed; inset: 0; width: 100%; height: 100%; overflow: visible; }
    .hover { position: fixed; display: none; border: 2px solid #57606a; background: rgba(87,96,106,.10); border-radius: 3px; }
    .mark { position: fixed; border: 2px solid ${INK}; background: rgba(214,51,132,.08); border-radius: 3px; }
    .mark.area { border-style: dashed; background: transparent; border-radius: 0; }
    .badge { position: fixed; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px; background: ${INK}; color: #fff;
             font-weight: 700; display: flex; align-items: center; justify-content: center; box-shadow: 0 1px 3px rgba(0,0,0,.4);
             pointer-events: auto; cursor: pointer; }
    .bar { position: fixed; top: 10px; right: 10px; width: 210px; display: flex; flex-direction: column; gap: 8px;
           background: #24292f; color: #fff; padding: 8px; border-radius: 10px; box-shadow: 0 4px 14px rgba(0,0,0,.35);
           pointer-events: auto; }
    .toast { position: fixed; top: 10px; right: 10px; max-width: 380px; background: #24292f; color: #fff; padding: 8px 12px;
             border-radius: 8px; box-shadow: 0 4px 14px rgba(0,0,0,.35); pointer-events: none; white-space: normal; display: none; }
    .toast b { color: #fff; font-weight: 600; }
    .tools { display: flex; flex-direction: column; gap: 2px; }
    .tools button { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; background: transparent; padding: 6px 8px; }
    .tools button:hover { background: #32383f; }
    .tools button.on { background: #e6edf3; color: #1f2328; }
    .tools .ico { width: 16px; text-align: center; }
    .tools kbd { margin-left: auto; font: 11px/16px ui-monospace, SFMono-Regular, Menlo, monospace; color: #8c959f;
                 border: 1px solid #424a53; border-radius: 4px; padding: 0 5px; }
    .tools button.on kbd { color: #1f2328; border-color: rgba(31,35,40,.35); }
    .actions { display: flex; gap: 6px; border-top: 1px solid #32383f; padding-top: 8px; }
    .actions .send { flex: 1; }
    .tip { color: #8c959f; font-size: 12px; line-height: 1.4; }
    button { border: 0; border-radius: 6px; padding: 5px 10px; cursor: pointer; background: #424a53; color: #fff; }
    button.primary { background: #e6edf3; color: #1f2328; font-weight: 600; }
    button:hover { filter: brightness(1.12); }
    button:disabled, button.primary:disabled { background: #424a53; color: #8c959f; cursor: default; filter: none; }
    .edit { position: fixed; width: 340px; background: #fff; color: #1f2328; border-radius: 8px; padding: 8px;
            box-shadow: 0 6px 20px rgba(0,0,0,.35); pointer-events: auto; display: none; }
    .edit .head { font-weight: 600; margin-bottom: 6px; color: ${INK}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    textarea { width: 100%; height: 72px; resize: vertical; border: 1px solid #d0d7de; border-radius: 6px; padding: 6px; color: #1f2328; background: #fff; }
    .row { display: flex; gap: 6px; justify-content: flex-end; margin-top: 6px; }
    .row button { background: #eaeef2; color: #1f2328; }
    .row button.primary { background: #24292f; color: #fff; }
    .hint { color: #8c959f; font-size: 11px; margin-right: auto; align-self: center; }
`;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement("style");
    style.textContent = css;
    root.append(style);
  }
  root.innerHTML += `  <div class="layer"><svg class="ink"><defs><marker id="hb-head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
    <path d="M0 0 L10 5 L0 10 z" fill="${INK}"/></marker></defs><g class="shapes"></g></svg>
    <div class="hover"></div><div class="marks"></div></div>
  <div class="bar"><div class="tools">
      <button data-tool="element" title="Click an element"><span class="ico">⬚</span>Element<kbd>E</kbd></button>
      <button data-tool="area" title="Drag a box, sent as its own screenshot"><span class="ico">▭</span>Area<kbd>R</kbd></button>
      <button data-tool="arrow" title="Drag from where to where"><span class="ico">↗</span>Arrow<kbd>A</kbd></button>
      <button data-tool="draw" title="Draw freehand"><span class="ico">✎</span>Draw<kbd>D</kbd></button>
    </div>
    <div class="actions"><button class="undo" title="Undo the last mark (Ctrl/Cmd+Z)" disabled>Undo</button><button class="primary send" disabled title="Send notes and screenshot to the herdr agent in view (Ctrl/Cmd+Enter)">Send</button><button class="cancel" title="Close (Esc)">Cancel</button></div>
    <div class="tip"></div></div>
  <div class="toast"></div>
  <div class="edit"><div class="head"></div><textarea placeholder="What should change here?"></textarea>
    <div class="row"><span class="hint">Enter saves · Shift+Enter: new line</span><button class="del">Remove</button><button class="primary save">Save</button></div></div>`;
  const $ = (s) => root.querySelector(s);
  const hover = $(".hover"), marks = $(".marks"), bar = $(".bar"), tip = $(".tip"), sendBtn = $(".send"), undoBtn = $(".undo"), toast = $(".toast");
  const ink = $("svg.ink"), shapes = $(".shapes");
  const edit = $(".edit"), head = $(".edit .head"), area = $("textarea");
  document.documentElement.append(host);

  /**
   * kind: element | area | arrow | draw. Page coordinates (CSS px, scroll included) for
   * everything but elements, which are followed live.
   * @type {{kind: string, el?: Element, info: object, comment: string, box?: HTMLElement, shape?: SVGElement, badge: HTMLElement}[]}
   */
  const items = [];
  // No tool at first: the page works as usual until one is picked.
  let tool = null;
  let editing = null; // { item, fresh }
  let drag = null; // { x, y, shape?, box?, pts? } while drawing, page coords

  const cursor0 = document.documentElement.style.cursor;
  const setTool = (t) => {
    tool = t;
    hover.style.display = "none";
    root.querySelectorAll(".tools button").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
    document.documentElement.style.cursor = !t || t === "element" ? cursor0 : "crosshair";
    relabel();
  };
  const HELP = {
    null: "Pick a tool to start. Until then, the page works as usual.",
    element: "Click an element, then write what should change.",
    area: "Drag a box around part of the page.",
    arrow: "Drag from where to where.",
    draw: "Draw freehand, then click its number to add a note.",
  };
  const relabel = () => {
    const n = items.length;
    tip.textContent = HELP[tool] + (n ? " Click a number to edit its note." : "");
    sendBtn.disabled = undoBtn.disabled = n === 0;
    sendBtn.textContent = n ? `Send ${n}` : "Send";
    items.forEach((it, i) => (it.badge.textContent = String(i + 1)));
  };
  const place = (node, r) => Object.assign(node.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
  // Where an item is on screen now (viewport px), and where its number goes.
  const screenRect = (it) => {
    if (it.kind === "element") return it.el.getBoundingClientRect();
    const r = it.info.rect;
    return { left: r.x - scrollX, top: r.y - scrollY, width: r.w, height: r.h, right: r.x - scrollX + r.w, bottom: r.y - scrollY + r.h };
  };
  const anchor = (it) => {
    if (it.kind === "arrow") return { x: it.info.from.x - scrollX, y: it.info.from.y - scrollY };
    if (it.kind === "draw") return { x: it.pts[0][0] - scrollX, y: it.pts[0][1] - scrollY };
    const r = screenRect(it);
    return { x: r.left, y: r.top };
  };
  let raf = 0;
  const tick = () => {
    if (!host.isConnected) return finished ? cleanup() : finish("cancel");
    // The drawings live in page coordinates: scroll the canvas with the page.
    ink.setAttribute("viewBox", `${scrollX} ${scrollY} ${innerWidth} ${innerHeight}`);
    for (const it of items) {
      if (it.kind === "element" && !it.el.isConnected) {
        const again = document.querySelector(it.info.selector);
        if (again) it.el = again;
      }
      if (it.box) place(it.box, screenRect(it));
      const a = anchor(it);
      Object.assign(it.badge.style, { left: Math.max(2, a.x - 11) + "px", top: Math.max(2, a.y - 11) + "px" });
    }
    if (editing) placeEditor(screenRect(editing.item));
    raf = requestAnimationFrame(tick);
  };
  const placeEditor = (r) => {
    const w = 340, h = edit.offsetHeight || 150;
    let top = r.bottom + 8;
    if (top + h > innerHeight - 4) top = Math.max(4, r.top - h - 8);
    if (top + h > innerHeight - 4) top = Math.max(4, innerHeight - h - 4);
    const left = Math.min(Math.max(4, r.left), innerWidth - w - 4);
    Object.assign(edit.style, { left: left + "px", top: top + "px" });
  };

  const TITLES = { area: "area", arrow: "arrow", draw: "drawing" };
  const openEditor = (item, fresh) => {
    editing = { item, fresh };
    const d = item.info, n = items.indexOf(item) + 1;
    const el = item.kind === "element" ? d : d.element;
    const what = el ? `<${el.tag}${el.id ? "#" + el.id : ""}> ${el.text || el.name}` : "";
    head.textContent = item.kind === "element" ? `${n} · ${what}` : `${n} · ${TITLES[item.kind]}${what ? " → " + what : ""}`;
    area.placeholder = item.kind === "element" || item.kind === "area" ? "What should change here?" : "Note (optional)";
    area.value = item.comment;
    edit.style.display = "block";
    placeEditor(screenRect(item));
    setTimeout(() => area.focus(), 0);
  };
  const closeEditor = () => {
    editing = null;
    edit.style.display = "none";
  };
  const remove = (item) => {
    const i = items.indexOf(item);
    if (i >= 0) items.splice(i, 1);
    item.box && item.box.remove();
    item.shape && item.shape.remove();
    item.badge.remove();
    relabel();
  };
  // An element with no note says nothing; a box, an arrow or a drawing still does.
  const needsNote = (item) => item.kind === "element";
  const save = () => {
    if (!editing) return;
    const { item } = editing;
    item.comment = area.value.trim();
    closeEditor();
    if (!item.comment && needsNote(item)) remove(item);
    relabel();
  };
  const discard = () => {
    if (!editing) return;
    const { item, fresh } = editing;
    closeEditor();
    if (fresh || (!item.comment && needsNote(item))) remove(item);
  };
  const add = (kind, info, extra) => {
    const badge = document.createElement("div");
    badge.className = "badge";
    marks.append(badge);
    const item = { kind, info, comment: "", badge, ...extra };
    if (item.box) marks.prepend(item.box);
    badge.addEventListener("click", (e) => e.isTrusted && (editing && save(), openEditor(item, false)));
    items.push(item);
    relabel();
    return item;
  };
  const addElement = (el) => {
    const box = document.createElement("div");
    box.className = "mark";
    openEditor(add("element", { kind: "element", ...describe(el) }, { el, box }), true);
  };

  const svgEl = (name, attrs) => {
    const n = document.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const stroke = { stroke: INK, "stroke-width": 3, fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" };
  const bbox = (pts) => {
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x: Math.round(x), y: Math.round(y), w: Math.round(Math.max(...xs) - x), h: Math.round(Math.max(...ys) - y) };
  };
  const at = (e) => [e.clientX + scrollX, e.clientY + scrollY];
  // The topmost page element at a viewport point (our overlay lets the mouse through).
  const pageElement = (cx, cy) => {
    const el = document.elementFromPoint(cx, cy);
    return el && el !== host && el !== document.documentElement && el !== document.body ? el : null;
  };

  const startDrag = (e) => {
    const [x, y] = at(e);
    if (tool === "area") {
      const box = document.createElement("div");
      box.className = "mark area";
      marks.append(box);
      drag = { x, y, box };
    } else if (tool === "arrow") {
      drag = { x, y, shape: svgEl("line", { ...stroke, x1: x, y1: y, x2: x, y2: y, "marker-end": "url(#hb-head)" }) };
      shapes.append(drag.shape);
    } else if (tool === "draw") {
      drag = { x, y, pts: [[x, y]], shape: svgEl("polyline", { ...stroke, points: `${x},${y}` }) };
      shapes.append(drag.shape);
    }
  };
  const moveDrag = (e) => {
    const [x, y] = at(e);
    if (drag.box) {
      const r = bbox([[drag.x, drag.y], [x, y]]);
      place(drag.box, { left: r.x - scrollX, top: r.y - scrollY, width: r.w, height: r.h });
    } else if (drag.pts) {
      const last = drag.pts[drag.pts.length - 1];
      if (Math.hypot(x - last[0], y - last[1]) < 2) return;
      drag.pts.push([x, y]);
      drag.shape.setAttribute("points", drag.pts.map((p) => p.join(",")).join(" "));
    } else {
      drag.shape.setAttribute("x2", x);
      drag.shape.setAttribute("y2", y);
    }
  };
  const endDrag = (e) => {
    const d = drag;
    drag = null;
    const [x, y] = at(e);
    if (d.box) {
      const rect = bbox([[d.x, d.y], [x, y]]);
      if (rect.w < 8 || rect.h < 8) return d.box.remove();
      const inside = pageElement(rect.x - scrollX + rect.w / 2, rect.y - scrollY + rect.h / 2);
      openEditor(add("area", { kind: "area", rect, element: inside && describe(inside) }, { box: d.box }), true);
    } else if (d.pts) {
      if (d.pts.length < 3) return d.shape.remove();
      add("draw", { kind: "draw", rect: bbox(d.pts) }, { shape: d.shape, pts: d.pts });
    } else {
      if (Math.hypot(x - d.x, y - d.y) < 10) return d.shape.remove();
      const target = pageElement(e.clientX, e.clientY);
      const info = { kind: "arrow", from: { x: Math.round(d.x), y: Math.round(d.y) }, to: { x: Math.round(x), y: Math.round(y) }, rect: bbox([[d.x, d.y], [x, y]]), element: target && describe(target) };
      openEditor(add("arrow", info, { shape: d.shape }), true);
    }
  };

  const ours = (e) => e.composedPath().includes(host);
  const block = (e) => {
    if (ours(e) || (!tool && !drag)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  const onDown = (e) => {
    if (ours(e)) return;
    block(e);
    if (!e.isTrusted || e.button !== 0 || !tool || tool === "element") return;
    if (editing) save();
    startDrag(e);
  };
  const onMove = (e) => {
    if (drag) {
      block(e);
      return moveDrag(e);
    }
    if (ours(e) || editing || tool !== "element") {
      hover.style.display = "none";
      return;
    }
    const el = pageElement(e.clientX, e.clientY);
    if (!el) return (hover.style.display = "none");
    hover.style.display = "block";
    place(hover, el.getBoundingClientRect());
  };
  const onUp = (e) => {
    if (drag) {
      block(e);
      return e.isTrusted && endDrag(e);
    }
    block(e);
  };
  const onClick = (e) => {
    if (ours(e)) return;
    block(e);
    if (!e.isTrusted || tool !== "element") return;
    if (editing) save();
    const el = pageElement(e.clientX, e.clientY);
    if (!el) return;
    const existing = items.find((it) => it.el === el);
    existing ? openEditor(existing, false) : addElement(el);
  };
  const undo = () => {
    if (editing) closeEditor();
    if (items.length) remove(items[items.length - 1]);
  };
  const KEYS = { e: "element", r: "area", a: "arrow", d: "draw" };
  // With no tool the page is live: typing into its own fields keeps every key.
  const typing = (e) => {
    const t = e.composedPath()[0];
    return !!t && t !== host && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  };
  const onKey = (e) => {
    if (!e.isTrusted || (!tool && typing(e))) return;
    // The shadow root is closed, so composedPath() from window stops at the host.
    const inEditor = !!editing && root.activeElement === area;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Enter" && mod) {
      e.preventDefault();
      if (editing) save();
      if (items.length) finish("send");
    } else if (inEditor && e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      editing ? discard() : finish("cancel");
    } else if (!inEditor && mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undo();
    } else if (!inEditor && !mod && !e.altKey && KEYS[e.key.toLowerCase()]) {
      e.preventDefault();
      setTool(KEYS[e.key.toLowerCase()]);
    } else if (!inEditor) {
      return; // leave other keys to the page
    }
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  sendBtn.addEventListener("click", (e) => e.isTrusted && (save(), items.length && finish("send")));
  $(".cancel").addEventListener("click", (e) => e.isTrusted && finish("cancel"));
  undoBtn.addEventListener("click", (e) => e.isTrusted && undo());
  $(".save").addEventListener("click", (e) => e.isTrusted && save());
  $(".del").addEventListener("click", (e) => {
    if (!e.isTrusted || !editing) return;
    const { item } = editing;
    closeEditor();
    remove(item);
  });
  root.querySelectorAll(".tools button").forEach((b) => b.addEventListener("click", (e) => e.isTrusted && setTool(tool === b.dataset.tool ? null : b.dataset.tool)));

  const opts = { capture: true };
  // Pointer events drive it: blocking pointerdown stops the page's compatibility mouse
  // events (mousedown, mousemove, mouseup) too, so those are only blocked.
  const evs = [
    ["pointermove", onMove], ["click", onClick], ["pointerdown", onDown], ["pointerup", onUp],
    ["mousedown", block], ["mouseup", block], ["mousemove", (e) => drag && block(e)],
    ["auxclick", block], ["dblclick", block], ["dragstart", block], ["selectstart", (e) => tool && !ours(e) && e.preventDefault()],
    ["keydown", onKey],
  ];
  for (const [t, f] of evs) addEventListener(t, f, opts);

  const cleanup = () => {
    cancelAnimationFrame(raf);
    for (const [t, f] of evs) removeEventListener(t, f, opts);
    host.remove();
    document.documentElement.style.cursor = cursor0;
    delete globalThis.__agentmark;
  };
  // A short message where the toolbar was; the marks go away with it.
  const say = (html, ms = 4000) => {
    root.querySelector(".layer").style.display = "none";
    toast.innerHTML = html;
    toast.style.display = "block";
    setTimeout(cleanup, ms);
  };
  let finished = false;
  const finish = (how) => {
    if (finished) return;
    finished = true;
    for (const [t, f] of evs) removeEventListener(t, f, opts);
    if (how === "cancel") return cleanup();
    // Keep the marks on screen for the screenshot; hide the controls.
    bar.style.display = "none";
    edit.style.display = "none";
    hover.style.display = "none";
    document.documentElement.style.cursor = cursor0;
    const annotation = {
      url: location.href,
      title: document.title,
      viewport: { w: innerWidth, h: innerHeight, scroll_x: Math.round(scrollX), scroll_y: Math.round(scrollY) },
      items: items.map((it, i) => ({ n: i + 1, comment: it.comment, ...it.info })),
    };
    const esc = (s) => String(s).replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;"));
    (async () => {
      // Two frames, so the page is painted without the toolbar before the capture.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      // A failed capture still sends the notes.
      const shot = await api.runtime.sendMessage({ agentmark: "capture" }).catch(() => null);
      root.querySelector(".layer").style.display = "none";
      toast.innerHTML = "Sending to herdr… If it asks which agent, pick one there.";
      toast.style.display = "block";
      // herdr may ask which agent first, when the view shows more than one.
      const res = await api.runtime.sendMessage({ agentmark: "send", annotation, dataUrl: shot?.dataUrl }).catch((e) => ({ error: e?.message ?? String(e) }));
      const what = `${items.length === 1 ? "the note" : `${items.length} notes`}${shot?.dataUrl ? " and the screenshot" : " (no screenshot)"}`;
      if (res?.ok) say(`Sent ${what} to <b>${esc(res.agent)}</b>.`, 2500);
      else say(`Not sent: ${esc(res?.error || "no reply")}`, 9000);
    })();
  };

  globalThis.__agentmark = { cleanup };
  setTool(null);
  raf = requestAnimationFrame(tick);
})();
