# Changelog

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
