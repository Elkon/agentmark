# Changelog

## 0.4.5 (2026-12-16)

- **📷 Send screenshot** (key **P**): its own button, sends the whole page right away, with nothing marked or written; marks and notes go with it if there are any.
- **Screenshot the whole page** stays as the option for Send; Send needs a mark or recorded steps again.

## 0.4.4 (2026-12-16)

- **Just the page**: tick **Screenshot the whole page** and Send, with nothing marked; the agent gets only the screenshot.
- **An element without a note**: a clicked element stays when its note is empty, and goes to the agent as `(no note)` with all its details. Notes are optional everywhere.
- Sending just the screenshot needs the plugin from this release.

## 0.4.3 (2026-11-30)

- The toolbar shows AgentMark's name and logo, with a **⋯** menu.
- **Review before sending** (in the menu): an **Overview** of what's on screen with the marks, the notes (click one to go to its mark), the steps and the errors; and the **Raw** text the agent will get, as the herdr plugin writes it, colored by what each part is, with Copy.
- **Settings** (in the menu): what goes with the notes (styles, code, console errors, failed requests, a screenshot of each page while recording), and the plugin's own: send at once, how long screenshots are kept and how much room they take, how much they take now, Delete all.
- Raw and the plugin's settings need the plugin from this release; with an older one AgentMark says to update it and shows what it hands over instead.

## 0.4.2 (2026-11-29)

- **Locators**: each marked element comes with one the agent can search for and use in a test, by test id or by role and name (`getByRole("button", { name: "Save", exact: true })`); steps name what they act on the same way (`clicked link "Go to cart"`). CSS paths only for what has no role.
- **Less noise in recordings**: clicks on what can't be clicked are left out; failed requests to other sites (analytics, ads) are only counted, by host.
- **Keys and the wheel**: while recording, keys outside fields (Esc, arrows, an app's shortcuts) go to the page and become steps; the wheel on a canvas, map or image is a step too.
- **A screenshot of each page** a recording reaches, up to 15, attached to its step.
- Screenshots are kept for 7 days and up to 500 MB together, both settable (`shots_keep_days`, `shots_max_mb`), instead of the last 40.

## 0.4.1 (2026-11-29)

- Fixed: in Firefox and LibreWolf, a recording that went on to a new page logged "opened undefined" instead of the page's address.

## 0.4.0 (2026-11-29)

- **Recording follows you across pages**: with Record on, links and page loads in the same tab don't end it; AgentMark opens again on the new page and carries on. The agent gets the whole flow, with "opened <address>" steps and each error or failed request marked with its page. This needs access to all websites, which the browser asks for when it installs or updates AgentMark.
- **A recording alone can be sent**, with no marks.
- The same request failing over and over (analytics an ad blocker stops, a poll) is one line with a count.

## 0.3.21 (2026-11-29)

- The toolbar icon and Alt+Shift+A close AgentMark when it's open.
- No more tips under the toolbar; the buttons still explain themselves on hover.

## 0.3.2 (2026-11-29)

- **Record** (● in the toolbar, or S): steps are written down only while it's on, not whenever the page is live. Console errors and failed requests are still noted from when AgentMark opens.
- Steps on a canvas, SVG, image or video say where: the point clicked, or where a drag started and ended, in CSS px and in the canvas's own pixels. A drag (turning a 3D view, panning a map) is a step of its own.

## 0.3.1 (2026-11-29)

- Fixed: in herdr desktop on macOS, text other than plain ASCII (accented letters, "·", "›") arrived garbled, and so did the clipboard AgentMark puts back after pasting. With a browser started from the Dock, pbcopy and pbpaste ran without a UTF-8 locale.
- A whole page comes in shorter parts when the window is tall, so the agent can still read them.
- The style line names the border that's there, not the top one.

## 0.3.0 (2026-11-29)

More for the agent with every note:

- **Where each marked element is in the code**: its component and source file, for React, Vue, Svelte and Angular pages in development and from dev plugins that write the source into the page.
- **Its main styles** (font, color, background, padding, margin, border, radius, layout) and its test id.
- **Steps to reproduce**: while AgentMark is open with no tool picked, it records your clicks, what you put in fields (never passwords) and moving to another address.
- **Console errors and failed requests** since you opened AgentMark, and in Chrome also the requests that failed before.
- **The whole page**: a new option captures all of it, scrolling through; it's used by itself when a mark is out of view. The agent gets it in parts it can read: two screens of a short window, one of a tall one.

## 0.2.1 (2026-11-29)

- Plainer colors: the active tool and Send are light gray, Save dark gray, the hover outline gray; no more orange or green.

## 0.2.0 (2026-11-29)

AgentMark is now for herdr users: it sends instead of copying, through its own herdr plugin.

- **The herdr plugin** (in this repo: `herdr plugin install Elkon/agentmark`) receives what the extension sends and puts it in the agent in the herdr tab you're looking at. When that tab shows none or several, herdr comes to the front and asks which one. The agent gets the notes as text and reads the screenshot, and a close-up of each boxed area, as files, also on another machine.
- At each herdr start the plugin connects the browsers it finds: Chrome, Chromium, Brave, Edge, Vivaldi, Firefox, LibreWolf, Zen.
- **Send** replaces Copy; a message on the page says which agent got it, or what went wrong.
- The right-click menu also sends the selected text, a link, the page's text or a screenshot.
- Removed: Copy and the copy window. A paste can't carry text and image together into a terminal.
- A new toolbar: the tools one under the other, then Undo, Send and Cancel, then a tip for the tool in use.
- Firefox and LibreWolf update AgentMark by themselves from the GitHub releases, once it's installed from a release `.xpi`.
- The Chrome id is pinned (`gcjhgedingjpphdncdagkfhloppdhnng`), so the plugin can accept only AgentMark.

## 0.1.0 (2026-11-29)

First release.

- Annotate any page with four tools: Element, Area, Arrow and Draw, each mark numbered and with an optional note.
- **Copy** puts the notes, as text for an agent, and a screenshot with the marks on the clipboard together.
- On pages without clipboard access (plain http, not localhost), a copy window shows both and copies them.
- Packages for Chrome (and Edge, Brave, Arc) and for Firefox and LibreWolf.
