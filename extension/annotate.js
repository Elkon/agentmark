// AgentMark: the user marks the page and writes notes; Send hands the notes, what they
// point at and a screenshot with the marks to herdr, for the agent in view. Four tools:
// - Element (E): click an element and comment on it;
// - Area (R): drag a box;
// - Arrow (A): drag an arrow; the element under its head is recorded;
// - Draw (D): draw freehand; click a drawing's number to add a note.
//
// With Record on (no tool picked, the page live) it writes down the user's steps (clicks
// and drags, fields, navigation) so the agent can reproduce them; inpage.js records console
// errors and failed requests from when AgentMark opens. Send can capture the whole page, scrolling through it.
//
// The menu (⋯) has Review, to read what Send will deliver first (an overview of the marks
// and notes, and the raw text the agent gets, from the herdr plugin), and Settings.
//
// Injected by background.js into the extension's isolated world: the page's own scripts
// can't reach these variables, and only trusted (real) input drives it. Element text is
// page content; herdr labels it as such in what the agent gets.
(() => {
  // Started again (the icon, the shortcut) while open: that closes it.
  if (globalThis.__agentmark) return globalThis.__agentmark.close();
  const api = globalThis.browser ?? chrome;
  const INK = "#d63384";
  const SVG = "http://www.w3.org/2000/svg";
  // icons/icon.svg: a speech bubble with a pen.
  const LOGO = `<svg viewBox="0 0 32 32" aria-hidden="true"><defs><mask id="am-gap" maskUnits="userSpaceOnUse" x="-4" y="-4" width="40" height="40">
    <rect x="-4" y="-4" width="40" height="40" fill="#fff"/><path transform="translate(8 20.5) rotate(-45)" d="M0 0L7 -3H26V3H7Z" fill="#000" stroke="#000" stroke-width="3.5" stroke-linejoin="round"/></mask></defs>
    <path mask="url(#am-gap)" d="M5 6h16a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3H13l-5.5 5v-5H5a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z" fill="none" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/>
    <g fill="#fff" transform="translate(8 20.5) rotate(-45)"><path d="M0 0L2.8 -1.2L2.8 1.2Z"/><path d="M3.8 -1.63L7 -3V3L3.8 1.63Z"/><rect x="8.2" y="-3" width="10.2" height="6"/>
    <rect x="19.6" y="-3" width="2.2" height="6"/><rect x="23" y="-3" width="3" height="6" rx="1.3"/></g></svg>`;

  const selector = (el) => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && parts.length < 6; e = e.parentElement) {
      if (e.id && document.querySelectorAll("#" + CSS.escape(e.id)).length === 1) {
        parts.unshift("#" + CSS.escape(e.id));
        break;
      }
      const tid = e.getAttribute("data-testid");
      if (tid && document.querySelectorAll(`[data-testid="${CSS.escape(tid)}"]`).length === 1) {
        parts.unshift(`[data-testid="${CSS.escape(tid)}"]`);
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
  // rgb()/rgba() as hex, the way it's written in code.
  const hex = (c) => {
    const m = /^rgba?\(([^)]+)\)$/.exec(c);
    if (!m) return c;
    const [r, g, b, a = 1] = m[1].split(/[\s,/]+/).map(Number);
    if (a === 0) return "transparent";
    const h = "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
    return a < 1 ? `${h} at ${Math.round(a * 100)}%` : h;
  };
  // Four sides as CSS shorthand; "" when all are zero.
  const sides = (s, prop) => {
    const v = ["top", "right", "bottom", "left"].map((d) => s.getPropertyValue(prop.replace("*", d)));
    if (v.every((x) => x === "0px")) return "";
    if (v.every((x) => x === v[0])) return v[0];
    return v[0] === v[2] && v[1] === v[3] ? `${v[0]} ${v[1]}` : v.join(" ");
  };
  // The computed styles an agent changes most, compact, defaults left out.
  const styleOf = (el) => {
    const s = getComputedStyle(el);
    const out = [`font ${s.fontSize}/${s.lineHeight} ${s.fontWeight} ${s.fontFamily.split(",")[0].replace(/["']/g, "").trim()}`, `color ${hex(s.color)}`];
    const bg = hex(s.backgroundColor);
    if (bg !== "transparent") out.push(`background ${bg}`);
    if (s.backgroundImage !== "none") out.push(s.backgroundImage.startsWith("url") ? "background image" : "background gradient");
    const pad = sides(s, "padding-*"), mar = sides(s, "margin-*");
    if (pad) out.push(`padding ${pad}`);
    if (mar) out.push(`margin ${mar}`);
    const bw = sides(s, "border-*-width");
    // Style and color of a side that has a border (often only the bottom one does).
    const side = ["top", "right", "bottom", "left"].find((d) => s.getPropertyValue(`border-${d}-width`) !== "0px");
    if (bw) out.push(`border ${bw} ${s.getPropertyValue(`border-${side}-style`)} ${hex(s.getPropertyValue(`border-${side}-color`))}`);
    const rad = s.borderRadius;
    if (rad && rad !== "0px") out.push(`radius ${rad}`);
    if (/flex|grid/.test(s.display)) {
      let lay = s.display;
      if (s.display.includes("flex")) lay += ` ${s.flexDirection}`;
      if (s.gap && s.gap !== "normal" && s.gap !== "0px") lay += ` gap ${s.gap}`;
      if (s.justifyContent !== "normal") lay += ` justify ${s.justifyContent}`;
      if (s.alignItems !== "normal") lay += ` align ${s.alignItems}`;
      out.push(lay);
    }
    if (s.position !== "static") out.push(`position ${s.position}`);
    if (s.opacity !== "1") out.push(`opacity ${s.opacity}`);
    if (s.boxShadow !== "none") out.push("shadow");
    if (s.textTransform !== "none") out.push(`text-transform ${s.textTransform}`);
    return clean(out.join(" · "), 400);
  };
  const testid = (el) => {
    const t = el.closest("[data-testid],[data-test-id],[data-test],[data-cy],[data-qa]");
    if (!t) return "";
    const [k, v] = [...t.attributes].map((a) => [a.name, a.value]).find(([k]) => /^data-(testid|test-id|test|cy|qa)$/.test(k));
    return clean(`${k}="${v}"`, 100);
  };
  // Finding an element again the way Playwright tests do, by role and accessible name or by
  // test id: "td:nth-of-type(2) > div > div > a" breaks with the page and can't be searched
  // for in the code, 'link "setup.rs"' can. The CSS path stays as a fallback.
  const INPUT_ROLES = { button: "button", submit: "button", reset: "button", image: "button", checkbox: "checkbox", radio: "radio",
    range: "slider", number: "spinbutton", search: "searchbox", email: "textbox", tel: "textbox", text: "textbox", url: "textbox", "": "textbox" };
  const TAG_ROLES = { button: "button", summary: "button", textarea: "textbox", h1: "heading", h2: "heading", h3: "heading", h4: "heading",
    h5: "heading", h6: "heading", nav: "navigation", main: "main", dialog: "dialog", option: "option", progress: "progressbar" };
  const roleOf = (el) => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.trim().split(/\s+/)[0];
    const tag = el.tagName.toLowerCase();
    if (tag === "a" || tag === "area") return el.hasAttribute("href") ? "link" : null;
    if (tag === "input") return INPUT_ROLES[(el.getAttribute("type") || "").toLowerCase()] ?? null;
    if (tag === "select") return el.multiple || el.size > 1 ? "listbox" : "combobox";
    if (tag === "img") return el.getAttribute("alt") === "" ? null : "img";
    if (el.isContentEditable && el === el.closest("[contenteditable]")) return "textbox";
    return TAG_ROLES[tag] ?? null;
  };
  // Roles whose name comes from their content (accname); the others only from labels.
  const NAMED_BY_CONTENT = /^(button|link|heading|tab|menuitem|menuitemcheckbox|menuitemradio|option|checkbox|radio|switch|treeitem|cell|row|columnheader|tooltip)$/;
  const nameOf = (el, role) => {
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const t = by.split(/\s+/).map((id) => document.getElementById(id)?.innerText ?? "").join(" ");
      if (t.trim()) return clean(t, 120);
    }
    const label = el.getAttribute("aria-label") || el.labels?.[0]?.innerText || (el.tagName === "IMG" ? el.getAttribute("alt") : "");
    if (label) return clean(label, 120);
    if (role && NAMED_BY_CONTENT.test(role)) {
      const t = el.tagName === "INPUT" ? el.value : el.innerText;
      if (clean(t, 121).length && clean(t, 121).length <= 120) return clean(t, 120);
    }
    return clean(el.getAttribute("title") || el.getAttribute("placeholder") || "", 120);
  };
  const visible = (e) => (e.checkVisibility ? e.checkVisibility() : e.getClientRects().length > 0);
  const CANDIDATES = "a,area,button,input,select,textarea,summary,h1,h2,h3,h4,h5,h6,img,nav,main,dialog,option,progress,[role],[contenteditable]";
  const ordinal = (i) => {
    const n = i + 1, teen = n % 100 >= 11 && n % 100 <= 13;
    return n + (teen ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th");
  };
  // { what: 'button "Save"', locator: 'getByRole("button", { name: "Save", exact: true })' },
  // or null when the element has neither a role nor a test id.
  const locate = (el) => {
    const q = JSON.stringify;
    const tid = el.getAttribute("data-testid");
    const role = roleOf(el);
    const name = role ? nameOf(el, role) : "";
    let what = role ? `${role}${name ? ` ${q(name)}` : ""}` : `<${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}>`;
    if (tid) what += ` [data-testid=${q(tid)}]`;
    if (tid && document.querySelectorAll(`[data-testid="${CSS.escape(tid)}"]`).length === 1) return { what, locator: `getByTestId(${q(tid)})` };
    if (!role) return null;
    const same = [...document.querySelectorAll(CANDIDATES)].filter((e) => roleOf(e) === role && visible(e) && nameOf(e, role) === name);
    const base = `getByRole(${q(role)}${name ? `, { name: ${q(name)}, exact: true }` : ""})`;
    const i = same.indexOf(el);
    if (same.length <= 1 || i < 0) return { what, locator: base };
    return { what: `${what} (the ${ordinal(i)} of ${same.length})`, locator: `${base}.nth(${i})` };
  };
  const describe = (el) => ({
    tag: el.tagName.toLowerCase(),
    id: el.id || "",
    classes: [...el.classList].slice(0, 4).join(" "),
    role: el.getAttribute("role") || "",
    name: clean(el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("placeholder") || el.getAttribute("title") || "", 80),
    selector: selector(el),
    text: clean(el.innerText || el.value || "", 300),
    rect: pageRect(el.getBoundingClientRect()),
    testid: testid(el),
    locator: locate(el)?.locator ?? "",
    style: styleOf(el),
  });
  // One line for a step: 'clicked link "setup.rs"', with its role and name an agent turns
  // into getByRole(); a CSS path only for what has no role ('clicked <canvas#cv> at …').
  const did = (verb, el, after = "") => {
    const found = locate(el);
    if (found) return `${verb} ${found.what}${after}`;
    const label = clean(el.innerText || el.getAttribute("title") || "", 50);
    return `${verb} <${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}>${label ? ` ${JSON.stringify(label)}` : ""}${after}  selector: ${selector(el)}`;
  };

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
    .opt { display: flex; align-items: center; gap: 6px; color: #d0d7de; font-size: 12px; cursor: pointer; padding: 0 2px; }
    .opt input { margin: 0; accent-color: #e6edf3; }
    .record { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; background: transparent; padding: 6px 8px; }
    .record:hover, .snap:hover { background: #32383f; }
    .snap { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; background: transparent; padding: 6px 8px; }
    .snap .ico { width: 16px; text-align: center; }
    .snap kbd { margin-left: auto; font: 11px/16px ui-monospace, SFMono-Regular, Menlo, monospace; color: #8c959f;
                border: 1px solid #424a53; border-radius: 4px; padding: 0 5px; }
    .record .dot { width: 10px; height: 10px; border-radius: 50%; background: #cf222e; margin: 0 3px; }
    .record.on { background: rgba(207,34,46,.18); }
    .record.on .dot { border-radius: 2px; animation: rec 1.2s ease-in-out infinite; }
    @keyframes rec { 50% { opacity: .35; } }
    .record kbd { margin-left: auto; font: 11px/16px ui-monospace, SFMono-Regular, Menlo, monospace; color: #8c959f;
                  border: 1px solid #424a53; border-radius: 4px; padding: 0 5px; }
    .rec { display: none; align-items: baseline; gap: 6px; color: #d0d7de; font-size: 12px; padding: 0 2px; }
    .rec .what { flex: 1; }
    .rec button { background: transparent; color: #8c959f; padding: 0 2px; font-size: 12px; text-decoration: underline; }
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
    .top { display: flex; align-items: center; gap: 7px; padding: 0 0 7px 4px; border-bottom: 1px solid #32383f; }
    .top svg { width: 16px; height: 16px; flex: none; }
    .top .name { flex: 1; font-weight: 600; color: #e6edf3; }
    .menu-btn { background: transparent; color: #d0d7de; padding: 1px 7px; font-size: 16px; line-height: 18px; letter-spacing: 1px; }
    .menu-btn:hover, .menu-btn.on { background: #32383f; filter: none; }
    .menu { position: absolute; top: 34px; right: 8px; min-width: 180px; white-space: nowrap; display: none; flex-direction: column; gap: 1px; padding: 4px;
            background: #2d333b; border: 1px solid #424a53; border-radius: 8px; box-shadow: 0 6px 18px rgba(0,0,0,.4); z-index: 1; }
    .menu button { background: transparent; text-align: left; padding: 6px 8px; display: flex; gap: 8px; }
    .menu button:hover { background: #3b434c; filter: none; }
    .menu button:disabled { background: transparent; }
    .menu .ico { width: 16px; text-align: center; color: #8c959f; }
    .panel { position: fixed; top: 10px; right: 230px; width: min(580px, calc(100vw - 250px)); max-height: calc(100vh - 20px);
             display: none; flex-direction: column; background: #24292f; color: #e6edf3; border-radius: 10px;
             box-shadow: 0 8px 28px rgba(0,0,0,.45); pointer-events: auto; overflow: hidden; }
    .phead { display: flex; align-items: center; gap: 10px; padding: 8px 8px 8px 12px; border-bottom: 1px solid #32383f; }
    .ptitle { font-weight: 600; }
    .tabs { display: flex; background: #161b22; border-radius: 7px; padding: 2px; margin-right: auto; }
    .tabs button { background: transparent; color: #8c959f; padding: 3px 12px; }
    .tabs button.on { background: #424a53; color: #fff; }
    .x { background: transparent; color: #8c959f; padding: 3px 8px; margin-left: auto; }
    .pbody { flex: 1; min-height: 0; overflow: auto; padding: 10px 12px 12px; }
    .pfoot { display: flex; align-items: center; gap: 6px; padding: 8px 12px; border-top: 1px solid #32383f; }
    .pfoot .info { margin-right: auto; color: #8c959f; font-size: 12px; }
    .sec { margin: 14px 0 6px; color: #8c959f; font-size: 11px; font-weight: 600; letter-spacing: .5px; text-transform: uppercase; }
    .sec:first-child { margin-top: 2px; }
    .muted { color: #8c959f; font-size: 12px; }
    .shot { display: block; width: 100%; height: auto; max-height: 360px; object-fit: contain; border: 1px solid #32383f; border-radius: 6px; background: #161b22; }
    .note { display: flex; gap: 8px; align-items: flex-start; padding: 6px; border-radius: 6px; cursor: pointer; }
    .note:hover { background: #32383f; }
    .num { flex: none; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px; background: ${INK}; color: #fff;
           font-size: 12px; font-weight: 700; display: flex; align-items: center; justify-content: center; }
    .note .what { color: #8c959f; font-size: 12px; overflow-wrap: anywhere; }
    .note .txt { color: #fff; white-space: pre-wrap; overflow-wrap: anywhere; }
    .note .txt.empty { color: #8c959f; font-style: italic; }
    ol.list, ul.list { margin: 0; padding-left: 24px; }
    .list li { font-size: 12px; color: #d0d7de; padding: 1px 0; overflow-wrap: anywhere; white-space: pre-wrap; }
    .list .err { color: #ff7b72; } .list .warn { color: #ffa657; }
    .legend { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-bottom: 8px; }
    .legend span { font-size: 11px; }
    .legend span::before { content: ""; display: inline-block; width: 8px; height: 8px; margin-right: 5px; border-radius: 2px; background: currentColor; }
    pre.raw { margin: 0; padding: 10px 12px; background: #161b22; border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere;
              color: #c9d1d9; user-select: text; }
    pre.raw, pre.raw * { font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; }
    pre.raw .t-num { color: #f778ba; font-weight: 700; } pre.raw .t-note { color: #fff; font-weight: 700; }
    pre.raw .t-sec { color: #fff; font-weight: 700; } .t-el { color: #ffa198; } .t-loc { color: #d2a8ff; } .t-code { color: #ffa657; }
    .t-text { color: #a5d6ff; } .t-style { color: #56d4dd; } .t-file { color: #79c0ff; text-decoration: underline; }
    .t-err { color: #ff7b72; } .t-warn { color: #ffa657; } .t-dim { color: #8b949e; } .t-note { color: #fff; }
    .set { display: flex; align-items: flex-start; gap: 9px; padding: 5px 2px; color: #e6edf3; cursor: pointer; }
    .set input[type=checkbox] { margin: 2px 0 0; accent-color: #e6edf3; }
    .set small { display: block; color: #8c959f; font-size: 11px; }
    .set.plain { cursor: default; align-items: center; flex-wrap: wrap; }
    input[type=number] { width: 70px; padding: 3px 6px; border: 1px solid #424a53; border-radius: 5px; background: #161b22; color: #fff; }
    .problem { padding: 8px 10px; border-radius: 6px; background: rgba(207,34,46,.15); color: #ffa198; font-size: 12px; margin-bottom: 8px; }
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
  <div class="bar"><div class="top">${LOGO}<span class="name">AgentMark</span><button class="menu-btn" title="Menu">⋯</button></div>
    <div class="menu"><button data-menu="overview"><span class="ico">☰</span>Review before sending</button><button data-menu="settings"><span class="ico">⚙</span>Settings</button></div>
    <div class="tools">
      <button data-tool="element" title="Click an element"><span class="ico">⬚</span>Element<kbd>E</kbd></button>
      <button data-tool="area" title="Drag a box, sent as its own screenshot"><span class="ico">▭</span>Area<kbd>R</kbd></button>
      <button data-tool="arrow" title="Drag from where to where"><span class="ico">↗</span>Arrow<kbd>A</kbd></button>
      <button data-tool="draw" title="Draw freehand"><span class="ico">✎</span>Draw<kbd>D</kbd></button>
    </div>
    <button class="record" title="Write down what you do on the page (clicks, drags, fields, pages) as steps to reproduce, sent with the notes"><span class="dot"></span><span class="rlabel">Record steps</span><kbd>S</kbd></button>
    <button class="snap" title="Send a screenshot of the whole page now, with nothing else needed (marks and notes go with it, if any)"><span class="ico">📷</span>Send screenshot<kbd>P</kbd></button>
    <label class="opt" title="Scroll through the page and capture all of it, not just what's visible"><input type="checkbox" class="whole">Screenshot the whole page</label>
    <div class="actions"><button class="undo" title="Undo the last mark (Ctrl/Cmd+Z)" disabled>Undo</button><button class="primary send" disabled title="Send notes and screenshot to the herdr agent in view (Ctrl/Cmd+Enter)">Send</button><button class="cancel" title="Close (Esc)">Cancel</button></div>
    <div class="rec" title="Sent with the notes, so the agent can reproduce what happened"><span class="what"></span><button class="clear" title="Forget the steps and errors recorded so far">Clear</button></div></div>
  <div class="panel"><div class="phead"><span class="ptitle"></span><div class="tabs"><button data-tab="overview">Overview</button><button data-tab="raw">Raw</button></div>
    <button class="x" title="Close (Esc)">✕</button></div><div class="pbody"></div><div class="pfoot"></div></div>
  <div class="toast"></div>
  <div class="edit"><div class="head"></div><textarea placeholder="What should change here?"></textarea>
    <div class="row"><span class="hint">Enter saves · Shift+Enter: new line</span><button class="del">Remove</button><button class="primary save">Save</button></div></div>`;
  const $ = (s) => root.querySelector(s);
  const hover = $(".hover"), marks = $(".marks"), bar = $(".bar"), sendBtn = $(".send"), undoBtn = $(".undo"), toast = $(".toast");
  const whole = $(".whole"), rec = $(".rec"), recWhat = $(".rec .what"), recordBtn = $(".record"), recordLabel = $(".record .rlabel");
  const ink = $("svg.ink"), shapes = $(".shapes");
  const edit = $(".edit"), head = $(".edit .head"), area = $("textarea");
  const menu = $(".menu"), menuBtn = $(".menu-btn"), panel = $(".panel"), ptitle = $(".ptitle"), tabs = $(".tabs"), pbody = $(".pbody"), pfoot = $(".pfoot");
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
  let capturing = false; // scrolling through the page for a whole-page screenshot

  // What the user does with Record on, and the console errors and failed requests inpage.js
  // hands over as they happen. With Record on they follow the tab to the next page
  // (background.js). Clear starts over.
  // The user's choices in Settings (what goes with the notes), kept by the browser.
  const prefs = { styles: true, code: true, console: true, requests: true, pageShots: true };
  api.storage.local.get("prefs").then((r) => Object.assign(prefs, r?.prefs), () => {});
  const savePrefs = () => api.storage.local.set({ prefs: { ...prefs } }).catch(() => {});

  let cleared = false, lastHref = location.href;
  const steps = [];
  const logs = { console: [], requests: [] };
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const showRec = () => {
    const parts = [];
    if (steps.length) parts.push(plural(steps.length, "step"));
    if (logs.console.length) parts.push(plural(logs.console.length, "error"));
    if (logs.requests.length) parts.push(plural(logs.requests.length, "failed request"));
    rec.style.display = parts.length ? "flex" : "none";
    recWhat.textContent = `Recorded: ${parts.join(" · ")}`;
    canSend();
  };
  // Marks, recorded steps, or just the whole page: any one is worth sending.
  const sendable = () => items.length > 0 || steps.length > 0;
  const canSend = () => (sendBtn.disabled = !sendable());
  // The recording, for the next page; null when there's none.
  const sync = () => api.runtime.sendMessage({ agentmark: "rec-sync", state: recording ? { steps, console: logs.console, requests: logs.requests } : null }).catch(() => {});
  const keep = (list, x, max) => {
    list.push(x);
    if (list.length > max) list.shift();
  };
  let syncTimer = 0;
  const syncSoon = () => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, 300);
  };
  // Each step is { text, shot? }; returns it, so it can still change (a count, a screenshot).
  const step = (text) => {
    const entry = { text };
    keep(steps, entry, 80);
    showRec();
    sync();
    return entry;
  };
  const restep = (entry, text) => {
    entry.text = text;
    syncSoon();
  };
  // A screenshot of each page the recording reaches (the agent sees the flow, not just the
  // end), saved by the herdr plugin; the step keeps its path. At most this many.
  const MAX_PAGE_SHOTS = 15;
  const pageShot = async (entry) => {
    if (steps.filter((s) => s.shot).length >= MAX_PAGE_SHOTS) return;
    await new Promise((r) => setTimeout(r, 800)); // let the page draw
    if (!prefs.pageShots || !recording || finished || capturing || !host.isConnected) return;
    host.style.visibility = "hidden";
    await frames(2);
    const res = await api.runtime.sendMessage({ agentmark: "page-shot" }).catch(() => null);
    host.style.visibility = "";
    if (res?.path) {
      entry.shot = res.path;
      sync();
    }
  };
  const onLog = (e) => {
    let r;
    try {
      r = JSON.parse(e.detail);
    } catch {
      return;
    }
    if (!r || typeof r !== "object") return;
    keep(e.type === "agentmark:console" ? logs.console : logs.requests, r, 50);
    showRec();
    if (recording) sync();
  };
  document.addEventListener("agentmark:console", onLog);
  document.addEventListener("agentmark:request", onLog);

  const cursor0 = document.documentElement.style.cursor;
  // Record: the page stays live and what the user does on it becomes steps. A tool stops it.
  let recording = false;
  const setRecording = (on) => {
    recording = on;
    sync();
    recordBtn.classList.toggle("on", on);
    recordLabel.textContent = on ? "Recording… (stop)" : "Record steps";
    if (on && tool) setTool(null);
    relabel();
  };
  const setTool = (t) => {
    tool = t;
    if (t && recording) setRecording(false);
    hover.style.display = "none";
    root.querySelectorAll(".tools button").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
    document.documentElement.style.cursor = !t || t === "element" ? cursor0 : "crosshair";
    relabel();
  };
  const relabel = () => {
    const n = items.length;
    undoBtn.disabled = n === 0;
    canSend();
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
    if (location.href !== lastHref) {
      lastHref = location.href;
      if (recording && !tool) pageShot(step(`went to ${location.href}`));
    }
    // Numbers stay on screen for marks scrolled away, except in a whole-page screenshot.
    const edge = capturing ? -Infinity : 2;
    for (const it of items) {
      if (it.kind === "element" && !it.el.isConnected) {
        const again = document.querySelector(it.info.selector);
        if (again) it.el = again;
      }
      if (it.box) place(it.box, screenRect(it));
      const a = anchor(it);
      Object.assign(it.badge.style, { left: Math.max(edge, a.x - 11) + "px", top: Math.max(edge, a.y - 11) + "px" });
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
    area.placeholder = "Note (optional)";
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
  // A note is optional: an element alone says "this one", like a box or an arrow.
  const save = () => {
    if (!editing) return;
    const { item } = editing;
    item.comment = area.value.trim();
    closeEditor();
    relabel();
  };
  const discard = () => {
    if (!editing) return;
    const { item, fresh } = editing;
    closeEditor();
    if (fresh) remove(item);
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
      openEditor(add("area", { kind: "area", rect, element: inside && describe(inside) }, { box: d.box, target: inside }), true);
    } else if (d.pts) {
      if (d.pts.length < 3) return d.shape.remove();
      add("draw", { kind: "draw", rect: bbox(d.pts) }, { shape: d.shape, pts: d.pts });
    } else {
      if (Math.hypot(x - d.x, y - d.y) < 10) return d.shape.remove();
      const target = pageElement(e.clientX, e.clientY);
      const info = { kind: "arrow", from: { x: Math.round(d.x), y: Math.round(d.y) }, to: { x: Math.round(x), y: Math.round(y) }, rect: bbox([[d.x, d.y], [x, y]]), element: target && describe(target) };
      openEditor(add("arrow", info, { shape: d.shape, target }), true);
    }
  };

  const ours = (e) => e.composedPath().includes(host);
  const block = (e) => {
    if (ours(e) || (!tool && !drag)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  // Canvases, SVGs, images and videos: where in them the user clicked or dragged matters
  // (a 3D view, a chart, a map), not just that they did.
  const SURFACE = "canvas,svg,img,video";
  const surfaceOf = (e) => (e.target instanceof Element ? e.target.closest(SURFACE) : null);
  // "at 412,230 of 900x600 CSS px (canvas px 824,460 of 1800x1200)"
  const spot = (el, e) => {
    const r = el.getBoundingClientRect();
    const x = Math.round(e.clientX - r.left), y = Math.round(e.clientY - r.top);
    return { x, y, r, canvas: el.tagName === "CANVAS" && r.width && r.height ? [Math.round((x * el.width) / r.width), Math.round((y * el.height) / r.height)] : null };
  };
  const spotText = (el, a, b) => {
    const size = `${Math.round(a.r.width)}x${Math.round(a.r.height)} CSS px`;
    const at = b ? `from ${a.x},${a.y} to ${b.x},${b.y}` : `at ${a.x},${a.y}`;
    const px = a.canvas && (el.width !== Math.round(a.r.width) || el.height !== Math.round(a.r.height))
      ? ` (canvas px ${b ? `${a.canvas} to ${b.canvas}` : a.canvas} of ${el.width}x${el.height})`
      : "";
    return ` ${at} of ${size}${px}`;
  };
  // A drag on a surface (turning a 3D view, panning a map) is a step of its own; the
  // click the browser fires after it isn't.
  let press = null, skipClick = false;
  const onDown = (e) => {
    if (ours(e)) return;
    showMenu(false);
    const surface = recording && !tool && e.isTrusted && e.button === 0 && surfaceOf(e);
    press = surface ? { el: surface, at: spot(surface, e) } : null;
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
    if (press && e.isTrusted && recording && !tool) {
      const end = spot(press.el, e);
      if (Math.hypot(end.x - press.at.x, end.y - press.at.y) > 5) {
        step(did("dragged on", press.el, spotText(press.el, press.at, end)));
        skipClick = true;
      }
    }
    press = null;
    block(e);
  };
  // A click on a field says nothing; what's put in it is recorded on change.
  const FIELD = /^(INPUT|SELECT|TEXTAREA)$/;
  const CLICKABLE = "a[href],button,summary,label,input,select,textarea,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=checkbox],[role=radio],[role=switch],[role=option],[role=treeitem],[role=combobox]";
  const onClick = (e) => {
    if (ours(e)) return;
    if (recording && !tool && e.isTrusted && e.target instanceof Element && !skipClick) {
      const t = e.target.closest(CLICKABLE);
      const surface = !t && surfaceOf(e);
      if (surface) step(did("clicked", surface, spotText(surface, spot(surface, e))));
      else if (t) {
        if (!FIELD.test(t.tagName) || /^(button|submit|reset|image)$/.test(t.type)) step(did("clicked", t));
      } else {
        // Not a control: worth a step only if the page shows it can be clicked.
        const c = e.target.closest("[onclick],[tabindex]:not([tabindex='-1'])") || (getComputedStyle(e.target).cursor === "pointer" ? e.target : null);
        if (c) step(did("clicked", c));
      }
    }
    skipClick = false;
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
  const onChange = (e) => {
    const t = e.target;
    if (!recording || tool || !e.isTrusted || ours(e) || !(t instanceof Element) || !FIELD.test(t.tagName)) return;
    let v;
    if (t.type === "password") v = "(a password, not recorded)";
    else if (t.type === "checkbox" || t.type === "radio") v = t.checked ? "checked" : "unchecked";
    else if (t.tagName === "SELECT") v = JSON.stringify(clean(t.selectedOptions[0]?.text, 60));
    else if (t.type === "file") v = plural(t.files?.length ?? 0, "file");
    else v = JSON.stringify(clean(t.value, 80));
    step(did("set", t, ` to ${v}`));
  };
  // Keys while recording: the page gets them all (Esc, letters an app uses as shortcuts)
  // and each becomes a step; a key held or pressed again is one step with a count.
  let lastKey = null; // { combo, n, t, entry }
  const keyStep = (e) => {
    if (/^(Shift|Control|Alt|Meta|CapsLock|Fn|Dead|Unidentified|Process)$/.test(e.key)) return;
    const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.metaKey && "Cmd", e.shiftKey && e.key.length > 1 && "Shift"].filter(Boolean);
    const combo = [...mods, e.key === " " ? "Space" : e.key].join("+");
    const now = Date.now();
    if (lastKey && lastKey.combo === combo && now - lastKey.t < 1500 && steps[steps.length - 1] === lastKey.entry) {
      lastKey.n++;
      lastKey.t = now;
      return restep(lastKey.entry, `pressed ${combo} (x${lastKey.n})`);
    }
    lastKey = { combo, n: 1, t: now, entry: step(`pressed ${combo}`) };
  };
  const onKey = (e) => {
    // The shadow root is closed, so composedPath() from window stops at the host.
    const inEditor = !!editing && root.activeElement === area;
    // A field of AgentMark's own (Settings): its keys are its own, Esc aside.
    const inOwnField = !inEditor && ours(e) && /^(INPUT|TEXTAREA|SELECT)$/.test(root.activeElement?.tagName ?? "");
    const mod = e.metaKey || e.ctrlKey;
    if (e.isTrusted && recording && !tool && !inEditor && !ours(e) && !(mod && e.key === "Enter")) {
      if (!typing(e)) keyStep(e);
      else if (e.key === "Enter" && !e.shiftKey) step(did("pressed Enter in", e.composedPath()[0]));
      return;
    }
    if (!e.isTrusted || (!tool && typing(e)) || (inOwnField && e.key !== "Escape")) return;
    if (e.key === "Enter" && mod) {
      e.preventDefault();
      if (editing) save();
      if (sendable()) finish("send");
    } else if (inEditor && e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (editing) discard();
      else if (view) closePanel();
      else if (menu.style.display === "flex") showMenu(false);
      else finish("cancel");
    } else if (!inEditor && mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undo();
    } else if (!inEditor && !mod && !e.altKey && e.key.toLowerCase() === "p") {
      e.preventDefault();
      finish("shot");
    } else if (!inEditor && !mod && !e.altKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      toggleRecord();
    } else if (!inEditor && !mod && !e.altKey && KEYS[e.key.toLowerCase()]) {
      e.preventDefault();
      setTool(KEYS[e.key.toLowerCase()]);
    } else if (!inEditor) {
      return; // leave other keys to the page
    }
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  sendBtn.addEventListener("click", (e) => e.isTrusted && (save(), sendable() && finish("send")));
  $(".cancel").addEventListener("click", (e) => e.isTrusted && finish("cancel"));
  // The screenshot alone: always the whole page, whether or not anything is marked.
  $(".snap").addEventListener("click", (e) => e.isTrusted && (save(), finish("shot")));
  undoBtn.addEventListener("click", (e) => e.isTrusted && undo());
  $(".save").addEventListener("click", (e) => e.isTrusted && save());
  $(".clear").addEventListener("click", (e) => {
    if (!e.isTrusted) return;
    cleared = true;
    steps.length = logs.console.length = logs.requests.length = 0;
    showRec();
    sync();
  });
  $(".del").addEventListener("click", (e) => {
    if (!e.isTrusted || !editing) return;
    const { item } = editing;
    closeEditor();
    remove(item);
  });
  root.querySelectorAll(".tools button").forEach((b) => b.addEventListener("click", (e) => e.isTrusted && setTool(tool === b.dataset.tool ? null : b.dataset.tool)));
  const toggleRecord = () => {
    setRecording(!recording);
    if (recording) pageShot(step(`started recording on ${location.href}`));
  };
  recordBtn.addEventListener("click", (e) => {
    if (!e.isTrusted) return;
    // Off the button, so Space and Enter go to the page rather than stop the recording.
    recordBtn.blur();
    toggleRecord();
  });

  // The menu (⋯) and its panel, left of the toolbar: Review (Overview, Raw) and Settings.
  // Built with text nodes only: notes and page text never become markup.
  const h = (tag, cls, ...kids) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    for (const k of kids.flat()) if (k != null && k !== false) n.append(k);
    return n;
  };
  const button = (cls, label, onClick) => {
    const b = h("button", cls, label);
    b.addEventListener("click", (e) => e.isTrusted && onClick(e));
    return b;
  };
  const showMenu = (on) => {
    menu.style.display = on ? "flex" : "none";
    menuBtn.classList.toggle("on", on);
    menu.querySelector("[data-menu=overview]").disabled = !sendable();
  };
  menuBtn.addEventListener("click", (e) => e.isTrusted && showMenu(menu.style.display !== "flex"));
  menu.querySelectorAll("button").forEach((b) => b.addEventListener("click", (e) => e.isTrusted && (showMenu(false), openPanel(b.dataset.menu))));
  root.addEventListener("pointerdown", (e) => {
    const path = e.composedPath();
    if (!path.includes(menu) && !path.includes(menuBtn)) showMenu(false);
  });
  tabs.querySelectorAll("button").forEach((b) => b.addEventListener("click", (e) => e.isTrusted && openPanel(b.dataset.tab)));
  $(".x").addEventListener("click", (e) => e.isTrusted && closePanel());

  let view = null; // "overview" | "raw" | "settings" while the panel is open
  let panelToken = 0; // a panel still loading when another opens leaves it alone
  const openPanel = (v) => {
    if (editing) save();
    view = v;
    const token = ++panelToken;
    const review = v !== "settings";
    ptitle.textContent = review ? "Review" : "Settings";
    tabs.style.display = review ? "flex" : "none";
    tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.tab === v));
    pbody.replaceChildren();
    pfoot.replaceChildren();
    panel.style.display = "flex";
    pbody.scrollTop = 0;
    ({ overview, raw, settings })[v](token);
  };
  const closePanel = () => {
    view = null;
    panelToken++;
    panel.style.display = "none";
  };
  const current = (token, v) => token === panelToken && view === v && !finished;
  const reviewFoot = (extra = []) => {
    const n = items.length;
    pfoot.append(
      h("span", "info", wantsWholePage() ? "Send captures the whole page" : "Send captures what's on screen"),
      ...extra,
      button("", "Close", closePanel),
      button("primary", n ? `Send ${n}` : "Send", () => (closePanel(), sendable() && finish("send"))),
    );
  };

  // What an item points at, in a few words.
  const itemWhat = (it) => {
    const d = it.kind === "element" ? it.info : it.info.element;
    const t = d && clean(d.text || d.name, 70);
    const el = d ? `<${d.tag}${d.id ? "#" + d.id : ""}>${t ? " " + t : ""}` : "";
    return it.kind === "element" ? el : `${TITLES[it.kind]}${el ? " → " + el : ""}`;
  };
  // From a note in Review to its mark: scrolled into view, its note open.
  const goTo = (it) => {
    closePanel();
    const r = screenRect(it);
    if (r.top < 0 || r.top + r.height > innerHeight) scrollBy({ top: r.top - innerHeight / 3, behavior: "instant" });
    requestAnimationFrame(() => openEditor(it, false));
  };
  // What's on screen with the marks, the controls out of the way, as a canvas: a data: URL
  // image would be refused on pages whose CSP leaves out data: for images.
  const snapshot = async () => {
    const hide = [bar, panel, edit, hover];
    const was = hide.map((n) => n.style.visibility);
    hide.forEach((n) => (n.style.visibility = "hidden"));
    await frames(2);
    const url = await shoot();
    hide.forEach((n, i) => (n.style.visibility = was[i]));
    if (!url) return null;
    try {
      const bin = atob(url.slice(url.indexOf(",") + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const img = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const c = h("canvas", "shot");
      Object.assign(c, { width: img.width, height: img.height });
      c.getContext("2d").drawImage(img, 0, 0);
      return c;
    } catch {
      return null;
    }
  };
  const turnedOff = () => h("div", "muted", "Not sent: turned off in Settings.");
  // Review, Overview: the page with the marks, each note with what it points at (a click
  // goes to it), and what was recorded.
  const overview = async (token) => {
    const shotBox = h("div", "", h("div", "muted", "Taking a picture of the page…"));
    pbody.append(h("div", "sec", "On screen now"), shotBox);
    const off = items.filter(outOfView).map((it) => items.indexOf(it) + 1);
    if (off.length) pbody.append(h("div", "muted", `${off.length === 1 ? "Mark" : "Marks"} ${off.join(", ")} ${off.length === 1 ? "is" : "are"} off screen, so Send captures the whole page.`));
    if (items.length) {
      pbody.append(h("div", "sec", `Notes (${items.length})`));
      items.forEach((it, i) => {
        const note = it.comment || "(no note: the mark says it)";
        const row = h("div", "note", h("span", "num", String(i + 1)), h("div", "", h("div", it.comment ? "txt" : "txt empty", note), h("div", "what", itemWhat(it))));
        row.title = "Show it on the page and edit the note";
        row.addEventListener("click", (e) => e.isTrusted && goTo(it));
        pbody.append(row);
      });
    }
    if (steps.length) {
      pbody.append(h("div", "sec", `Recorded steps (${steps.length})`),
        h("ol", "list", steps.map((s) => h("li", "", s.text, s.shot ? h("span", "muted", "  · screenshot") : null))));
    }
    if (logs.console.length) {
      pbody.append(h("div", "sec", `Console errors and warnings (${logs.console.length})`));
      pbody.append(prefs.console
        ? h("ul", "list", groupConsole(logs.console).map((c) => h("li", c.level === "warn" ? "warn" : "err", `${c.level}${c.count > 1 ? ` (x${c.count})` : ""}: ${c.text.split("\n")[0]}`)))
        : turnedOff());
    }
    if (logs.requests.length) {
      const { near, elsewhere } = groupRequests(logs.requests);
      pbody.append(h("div", "sec", `Failed requests (${logs.requests.length})`));
      if (!prefs.requests) pbody.append(turnedOff());
      else {
        pbody.append(h("ul", "list", near.map((r) => h("li", "", `${r.method ? r.method + " " : ""}${r.url} → `, h("span", "err", r.status ? String(r.status) : "failed"), `${r.what ? " " + r.what : ""}${r.count > 1 ? ` (x${r.count})` : ""}`))));
        const n = elsewhere.reduce((a, o) => a + o.count, 0);
        if (n) pbody.append(h("div", "muted", `Left out: ${n} to other sites (${elsewhere.slice(0, 4).map((o) => o.host).join(", ")}${elsewhere.length > 4 ? ", …" : ""}).`));
      }
    }
    reviewFoot();
    const canvas = await snapshot();
    if (!current(token, "overview")) return;
    shotBox.replaceChildren(canvas ?? h("div", "muted", "No picture: the browser didn't allow a screenshot of this page."));
  };

  // Review, Raw: the text the agent gets, as the herdr plugin writes it, colored by what each
  // part is. Screenshot files are named once Send saves them.
  const LEGEND = [["t-note", "Your notes"], ["t-el", "Element"], ["t-loc", "Locator"], ["t-code", "Code"], ["t-style", "Style"],
    ["t-text", "Page text"], ["t-file", "Files"], ["t-err", "Errors"], ["t-dim", "Details"]];
  const span = (cls, text) => h("span", cls, text);
  // Screenshot paths and "quoted" page text, in a run of text.
  const inline = (text, base = "") => {
    const out = [];
    let last = 0;
    const plain = (t) => t && out.push(base ? span(base, t) : t);
    for (const m of text.matchAll(/(\/[^\s()"]+\.png|<[^<>]*saved when you send>)|("(?:[^"\\]|\\.)*")/g)) {
      plain(text.slice(last, m.index));
      out.push(span(m[1] ? "t-file" : "t-text", m[0]));
      last = m.index + m[0].length;
    }
    plain(text.slice(last));
    return out;
  };
  const FIELDS = /^   (element at its center|pointing at|element|locator|code|text|style): (.*)$/;
  const FIELD_CLASS = { locator: "t-loc", code: "t-code", text: "t-text", style: "t-style" };
  // Follows the layout of annotation_prompt in src/deliver.rs.
  const colorize = (text) => {
    const pre = h("pre", "raw");
    let sec = "head", level = "t-err";
    for (const line of text.replace(/\n$/, "").split("\n")) {
      let m, out;
      if (line.startsWith("[AgentMark]")) out = [span("t-num", "[AgentMark]"), span("t-sec", line.slice(11))];
      else if (/^Steps the user took/.test(line)) (sec = "steps"), (out = [span("t-sec", line)]);
      else if (/^Console errors/.test(line)) (sec = "console"), (out = [span("t-sec", line)]);
      else if (/^Failed requests/.test(line)) (sec = "requests"), (out = [span("t-sec", line)]);
      else if (/^\(page px include scroll/.test(line)) out = [span("t-dim", line)];
      else if ((m = /^(\d+)\. (.*)$/.exec(line)) && (sec === "head" || sec === "notes")) {
        sec = "notes";
        out = [span("t-num", `${m[1]}.`), " ", span(m[2] === "(no note)" ? "t-dim" : "t-note", m[2])];
      } else if (sec === "head") out = inline(line, "t-dim");
      else if (sec === "notes" && (m = FIELDS.exec(line))) {
        const [, label, value] = m;
        const i = value.indexOf("  selector: ");
        const v = FIELD_CLASS[label] ? [span(FIELD_CLASS[label], value)] : i < 0 ? [span("t-el", value)] : [span("t-el", value.slice(0, i)), span("t-dim", value.slice(i))];
        out = ["   ", span("t-dim", `${label}: `), ...v];
      } else if (sec === "notes" && /^   (at x=|area the user boxed|arrow drawn|freehand drawing|screenshot of just this area)/.test(line)) out = inline(line, "t-dim");
      else if (sec === "notes" && line.startsWith("   ")) out = [span("t-note", line)]; // a note's next lines
      else if (sec === "steps" && (m = /^(\s+\d+\. )(.*)$/.exec(line))) out = [span("t-dim", m[1]), ...inline(m[2])];
      else if (sec === "console") {
        if ((m = /^ {2}(\w+)/.exec(line))) level = m[1] === "warn" ? "t-warn" : "t-err";
        out = [span(level, line)];
      } else if (sec === "requests" && (m = /^(.*?)( -> )(\S+)(.*)$/.exec(line))) out = [m[1], span("t-dim", m[2]), span("t-err", m[3]), span("t-dim", m[4])];
      else if (sec === "requests") out = [span("t-dim", line)];
      else out = [line];
      pre.append(...out, "\n");
    }
    return pre;
  };
  // What the extension hands the plugin, when the plugin can't write the text: JSON, colored.
  const jsonView = (v) => {
    const pre = h("pre", "raw");
    const text = JSON.stringify(v, null, 2);
    let last = 0;
    for (const m of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/g)) {
      pre.append(text.slice(last, m.index), span(m[2] ? "t-loc" : m[1] ? "t-text" : m[3] ? "t-style" : "t-code", m[0]));
      last = m.index + m[0].length;
    }
    pre.append(text.slice(last));
    return pre;
  };
  const tooOld = (res) => /unknown variant/i.test(res?.error ?? "");
  const native = (msg) => api.runtime.sendMessage({ agentmark: "native", ...msg }).catch((e) => ({ ok: false, error: e?.message ?? String(e) }));
  const raw = async (token) => {
    pbody.append(h("div", "muted", "Asking herdr for the text the agent will get…"));
    const annotation = await collect();
    const res = await native({ kind: "preview", annotation, whole: wantsWholePage() });
    if (!current(token, "raw")) return;
    pbody.replaceChildren();
    let text, pre;
    if (res?.ok && typeof res.text === "string") {
      text = res.text;
      pre = colorize(text);
      pbody.append(h("div", "legend", LEGEND.map(([c, l]) => span(c, l))), pre);
    } else {
      text = JSON.stringify(annotation, null, 2);
      pre = jsonView(annotation);
      pbody.append(h("div", "problem", tooOld(res)
        ? "AgentMark's herdr plugin is older than this extension and can't write the text here: update it (herdr plugin install Elkon/agentmark). Meanwhile, this is what the extension hands it:"
        : `herdr didn't answer (${res?.error || "no reply"}). This is what the extension hands it:`), pre);
    }
    const copy = button("", "Copy", async () => {
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = "Copied";
      } catch {
        // Not allowed here (a page served over http): select it for Cmd/Ctrl+C.
        const r = document.createRange();
        r.selectNodeContents(pre);
        getSelection().removeAllRanges();
        getSelection().addRange(r);
        copy.textContent = "Selected: press Cmd/Ctrl+C";
      }
    });
    reviewFoot([copy]);
  };

  // Settings: what goes with the notes (kept by the browser), and the herdr plugin's own
  // (its config.toml).
  const settings = async (token) => {
    const check = (on, label, help, change) => {
      const box = h("input");
      box.type = "checkbox";
      box.checked = on;
      box.addEventListener("change", () => change(box.checked));
      return h("label", "set", box, h("span", "", label, help ? h("small", "", help) : null));
    };
    const pref = (key, label, help) => check(!!prefs[key], label, help, (on) => ((prefs[key] = on), savePrefs()));
    const herdrBox = h("div", "", h("div", "muted", "Asking herdr…"));
    pbody.append(
      h("div", "sec", "Sent with your notes"),
      pref("styles", "Element styles", "Font, colors, spacing, borders, layout"),
      pref("code", "Where it is in the code", "Component and file, when the page runs in development (React, Vue, Svelte, Angular)"),
      pref("console", "Console errors and warnings"),
      pref("requests", "Failed requests"),
      pref("pageShots", "A screenshot of each page while recording"),
      h("div", "sec", "herdr"),
      herdrBox,
    );
    pfoot.append(h("span", "info", `AgentMark ${api.runtime.getManifest().version} · saved as you change them`), button("", "Close", closePanel));
    const show = (res) => {
      if (!current(token, "settings")) return;
      herdrBox.replaceChildren();
      if (!res?.ok) {
        return herdrBox.append(h("div", "problem", tooOld(res)
          ? "AgentMark's herdr plugin is older than this extension: update it (herdr plugin install Elkon/agentmark) to change these here."
          : `herdr didn't answer: ${res?.error || "no reply"}`));
      }
      const st = res.settings, shots = res.shots;
      const number = (key, min, max) => {
        const i = h("input");
        Object.assign(i, { type: "number", min, max, value: st[key] });
        i.addEventListener("change", () => {
          const n = Math.round(Number(i.value));
          if (n >= min && n <= max) native({ kind: "settings", set: { [key]: n } }).then(show);
          else i.value = st[key];
        });
        return i;
      };
      const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`);
      let armed = false;
      const del = button("", "Delete all", () => {
        if (!armed) return (armed = true), (del.textContent = `Delete ${plural(shots.count, "file")}?`);
        native({ kind: "settings", clearShots: true }).then(show);
      });
      del.disabled = !shots.count;
      herdrBox.append(
        check(!!st.submit_sends, "Send at once", "Off: on herdr desktop (macOS) it waits in the agent's input, for you to add to it and press Enter",
          (on) => native({ kind: "settings", set: { submit_sends: on } }).then(show)),
        h("div", "set plain", "Keep screenshots for", number("shots_keep_days", 1, 3650), "days, at most", number("shots_max_mb", 10, 100000), "MB"),
        h("div", "set plain", shots.count ? `Screenshots now: ${size(shots.bytes)} in ${plural(shots.count, "file")}` : "No screenshots kept now", del),
        h("div", "muted", String(shots.dir ?? "")),
      );
    };
    show(await native({ kind: "settings" }));
  };

  const opts = { capture: true };
  // Pointer events drive it: blocking pointerdown stops the page's compatibility mouse
  // events (mousedown, mousemove, mouseup) too, so those are only blocked.
  const evs = [
    ["pointermove", onMove], ["click", onClick], ["pointerdown", onDown], ["pointerup", onUp],
    ["mousedown", block], ["mouseup", block], ["mousemove", (e) => drag && block(e)],
    ["auxclick", block], ["dblclick", block], ["dragstart", block], ["selectstart", (e) => tool && !ours(e) && e.preventDefault()],
    ["keydown", onKey], ["change", onChange],
  ];
  for (const [t, f] of evs) addEventListener(t, f, opts);
  // The wheel on a canvas, map or image (zooming a 3D view): one step per gesture, with
  // where it started and how far it went. Passive: the page scrolls as usual.
  let lastWheel = null; // { el, dir, px, t, at, entry }
  const onWheel = (e) => {
    if (!recording || tool || !e.isTrusted || ours(e)) return;
    const surface = surfaceOf(e);
    if (!surface) return;
    const dir = e.ctrlKey ? (e.deltaY < 0 ? "pinched to zoom in" : "pinched to zoom out") : `turned the wheel ${e.deltaY < 0 ? "up" : "down"}`;
    const now = Date.now();
    const w = lastWheel;
    if (w && w.el === surface && w.dir === dir && now - w.t < 800 && steps[steps.length - 1] === w.entry) {
      w.px += Math.abs(e.deltaY);
      w.t = now;
      return restep(w.entry, did(dir + " on", surface, `${spotText(surface, w.at)}, ${Math.round(w.px)} px`));
    }
    const at = spot(surface, e);
    lastWheel = { el: surface, dir, px: Math.abs(e.deltaY), t: now, at, entry: step(did(dir + " on", surface, `${spotText(surface, at)}, ${Math.round(Math.abs(e.deltaY))} px`)) };
  };
  const wheelOpts = { capture: true, passive: true };
  addEventListener("wheel", onWheel, wheelOpts);

  const cleanup = () => {
    cancelAnimationFrame(raf);
    for (const [t, f] of evs) removeEventListener(t, f, opts);
    removeEventListener("wheel", onWheel, wheelOpts);
    document.removeEventListener("agentmark:console", onLog);
    document.removeEventListener("agentmark:request", onLog);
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
    // Sent or closed: the recording ends here, it doesn't follow to the next page.
    if (recording) {
      recording = false;
      sync();
    }
    if (how === "cancel") return cleanup();
    // Keep the marks on screen for the screenshot; hide the controls.
    for (const n of [bar, edit, hover, panel]) n.style.display = "none";
    document.documentElement.style.cursor = cursor0;
    const esc = (s) => String(s).replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;"));
    (async () => {
      // Two frames, so the page is painted without the toolbar before the capture.
      await frames(2);
      const annotation = await collect();
      // The whole page when asked, or when a mark is out of view; a failed capture still sends the notes.
      const page = how === "shot" || wantsWholePage() ? await capturePage() : null;
      const shot = page ? null : await shoot();
      if (page) annotation.page_h = page.page_h;
      root.querySelector(".layer").style.display = "none";
      toast.innerHTML = "Sending to herdr… If it asks which agent, pick one there.";
      toast.style.display = "block";
      // herdr may ask which agent first, when the view shows more than one.
      const slices = page?.slices.length ? page.slices : undefined;
      const res = await api.runtime.sendMessage({ agentmark: "send", annotation, dataUrl: shot ?? undefined, slices }).catch((e) => ({ error: e?.message ?? String(e) }));
      const notes = items.length ? (items.length === 1 ? "the mark" : `${items.length} marks`) : annotation.steps.length ? plural(annotation.steps.length, "recorded step") : "";
      const pic = slices ? "the whole page" : shot ? "the screenshot" : "";
      const what = notes && pic ? `${notes} and ${pic}` : notes ? `${notes} (no screenshot)` : pic || "nothing";
      if (res?.ok) say(`Sent ${what} to <b>${esc(res.agent)}</b>.`, 2500);
      else say(`Not sent: ${esc(res?.error || "no reply")}`, 9000);
    })();
  };

  // What Send delivers but the screenshot (Review shows it too): the marks and notes, where
  // each element is in the page's code, the recording, minus what Settings turned off.
  const collect = async () => {
    const annotation = {
      url: location.href,
      title: document.title,
      viewport: { w: innerWidth, h: innerHeight, scroll_x: Math.round(scrollX), scroll_y: Math.round(scrollY) },
      items: items.map((it, i) => ({ n: i + 1, comment: it.comment, ...JSON.parse(JSON.stringify(it.info)) })),
    };
    if (!prefs.styles) for (const a of annotation.items) [a, a.element].forEach((d) => d && delete d.style);
    let found = null;
    if (prefs.code || prefs.requests) {
      // From the page's own world: the code behind each marked element, and early failures.
      const targets = items.map((it) => it.el || it.target);
      targets.forEach((el, i) => el && el.setAttribute("data-agentmark-n", `${el.getAttribute("data-agentmark-n") ?? ""} ${i + 1}`.trim()));
      found = await api.runtime.sendMessage({ agentmark: "inspect", fromLoad: !cleared && prefs.requests }).catch(() => null);
      targets.forEach((el) => el && el.removeAttribute("data-agentmark-n"));
    }
    if (prefs.code) {
      annotation.items.forEach((a, i) => {
        const src = found?.sources?.[i + 1];
        if (src) (a.kind === "element" ? a : a.element ?? {}).source = src;
      });
    }
    const requests = prefs.requests ? groupRequests([...(found?.early ?? []), ...logs.requests]) : { near: [], elsewhere: [] };
    return Object.assign(annotation, { steps: steps.map((s) => ({ ...s })), console: prefs.console ? groupConsole(logs.console) : [], requests: requests.near, requests_elsewhere: requests.elsewhere });
  };
  // Send captures the whole page when asked, or when a mark is out of view.
  const wantsWholePage = () => whole.checked || items.some(outOfView);

  // A message repeated in a row is one line with a count.
  const groupConsole = (list) => {
    const out = [];
    for (const { level, text, page } of list) {
      const last = out[out.length - 1];
      if (last && last.level === level && last.text === text && last.page === page) last.count++;
      else out.push({ level, text, page, count: 1 });
    }
    return out.slice(-30);
  };
  // A site, roughly: the last two parts of the host name (three for co.uk and the like).
  const siteOf = (u) => {
    try {
      const parts = new URL(u).hostname.split(".");
      const n = parts.length > 2 && /^(co|com|net|org|gov|ac|edu)$/.test(parts[parts.length - 2]) && parts[parts.length - 1].length === 2 ? 3 : 2;
      return parts.slice(-n).join(".");
    } catch {
      return "";
    }
  };
  // The same request failing again and again (analytics an ad blocker stops, a poll) is one
  // line with a count; the query, which differs each time, is cut. Failures on other sites
  // than the page's are only counted, by host: mostly trackers, rarely the bug.
  const groupRequests = (list) => {
    const out = new Map(), elsewhere = new Map();
    for (const { method, url, status, what, page } of list) {
      if (siteOf(url) && siteOf(page || location.href) && siteOf(url) !== siteOf(page || location.href)) {
        const host = (() => { try { return new URL(url).hostname; } catch { return String(url); } })();
        elsewhere.set(host, (elsewhere.get(host) ?? 0) + 1);
        continue;
      }
      const base = String(url).split(/[?#]/)[0];
      const key = `${method} ${base} ${status} ${what} ${page}`;
      const g = out.get(key);
      if (g) {
        g.count++;
        if (g.url !== url) g.url = base + (String(url).length > base.length ? "?…" : "");
      } else out.set(key, { method, url: String(url).slice(0, 300), status, what: String(what ?? "").slice(0, 120), page, count: 1 });
    }
    return { near: [...out.values()].slice(-30), elsewhere: [...elsewhere].map(([host, count]) => ({ host, count })).sort((a, b) => b.count - a.count) };
  };
  const frames = (n) => new Promise((r) => {
    const f = () => (--n > 0 ? requestAnimationFrame(f) : r());
    requestAnimationFrame(f);
  });
  const shoot = () => api.runtime.sendMessage({ agentmark: "capture" }).then((r) => r?.dataUrl ?? null, () => null);
  const outOfView = (it) => {
    const r = screenRect(it);
    return r.top < 0 || r.top + r.height > innerHeight;
  };
  // At most this many screens: the agent reads the page in parts, and very long pages
  // (endless feeds) have to stop somewhere.
  const MAX_SCREENS = 10;
  // Scroll through the page a screen at a time. Fixed and sticky parts (headers, chat
  // buttons) show in the first screen only, not repeated down the page.
  const capturePage = async () => {
    const x0 = scrollX, y0 = scrollY;
    const pageH = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
    const slices = [], hidden = [];
    capturing = true;
    try {
      for (let i = 0; i < MAX_SCREENS; i++) {
        scrollTo({ left: x0, top: i * innerHeight, behavior: "instant" });
        await frames(2);
        if (i === 1) hideFixed(hidden);
        const y = Math.round(scrollY);
        if (slices.length && y <= slices[slices.length - 1].y) break; // the page ended
        const dataUrl = await shoot();
        if (!dataUrl) break;
        slices.push({ y, data_url: dataUrl });
        if (y + innerHeight >= pageH) break;
      }
    } finally {
      for (const [el, v, p] of hidden) el.style.setProperty("visibility", v, p);
      scrollTo({ left: x0, top: y0, behavior: "instant" });
      capturing = false;
    }
    return { slices, page_h: pageH };
  };
  const hideFixed = (hidden) => {
    for (const el of document.body?.querySelectorAll("*") ?? []) {
      const p = getComputedStyle(el).position;
      if (p !== "fixed" && p !== "sticky") continue;
      hidden.push([el, el.style.getPropertyValue("visibility"), el.style.getPropertyPriority("visibility")]);
      el.style.setProperty("visibility", "hidden", "important");
    }
  };

  // Closing while it sends does nothing: the send finishes, then it closes itself.
  globalThis.__agentmark = { cleanup, close: () => finish("cancel") };
  // Opened on a new page of a tab that was recording: carry on.
  api.runtime.sendMessage({ agentmark: "hello" }).then((st) => {
    if (!st || finished || !host.isConnected) return;
    steps.unshift(...st.steps);
    logs.console.unshift(...st.console);
    logs.requests.unshift(...st.requests);
    lastHref = location.href;
    setRecording(true);
    // Here, not in background.js: Firefox doesn't tell it the tab's address.
    pageShot(step(`opened ${location.href}`));
  }, () => {});
  setTool(null);
  raf = requestAnimationFrame(tick);
})();
