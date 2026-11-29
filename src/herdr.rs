//! The two herdr front ends an agent can live in:
//! - `Desktop`: Herdr.app (`herdr-app` for its window, `hc` for herdr-core's terminals);
//! - `Tui`: the `herdr` terminal server (`herdr agent prompt`, plugin panes).

use crate::R;
use serde_json::Value;
use std::io::Read;
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

const CLI_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Host {
    Tui,
    Desktop,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Agent {
    /// What `hc send` / `herdr agent prompt` take: `t5`, `machine/t5`, a name or `w1:p2`.
    pub id: String,
    pub kind: String,
    pub status: String,
    /// Where it is, for the picker: the space or workspace.
    pub place: String,
    workspace: String,
}

/// The agents running, and those in the tab herdr shows now.
#[derive(Debug, Default, PartialEq)]
pub struct Agents {
    pub all: Vec<Agent>,
    pub in_view: Vec<String>,
}

/// Run a CLI with a deadline; parse stdout as JSON (Null when it isn't JSON).
pub fn run(bin: &str, args: &[&str]) -> R<Value> {
    let mut child = Command::new(bin)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("cannot run {bin}: {e}"))?;
    let mut out = child.stdout.take().expect("piped");
    let mut err = child.stderr.take().expect("piped");
    let out_t = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = out.read_to_string(&mut s);
        s
    });
    let err_t = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = err.read_to_string(&mut s);
        s
    });
    let deadline = Instant::now() + CLI_TIMEOUT;
    let status = loop {
        if let Some(st) = child.try_wait()? {
            break st;
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            return Err(format!("{bin} {} timed out", args.join(" ")).into());
        }
        sleep(Duration::from_millis(20));
    };
    let (stdout, stderr) = (out_t.join().unwrap_or_default(), err_t.join().unwrap_or_default());
    if !status.success() {
        let msg = if stderr.trim().is_empty() { stdout.trim() } else { stderr.trim() };
        return Err(format!("{bin} {}: {msg}", args.first().unwrap_or(&"")).into());
    }
    Ok(serde_json::from_str(&stdout).unwrap_or(Value::Null))
}

fn herdr(args: &[&str]) -> R<Value> {
    let bin = std::env::var("HERDR_BIN_PATH").ok().filter(|b| !b.is_empty()).unwrap_or_else(|| "herdr".into());
    run(&bin, args)
}

fn s(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or_default().to_string()
}

/// herdr desktop when its window answers, else the herdr terminal server.
pub fn find() -> R<(Host, Agents)> {
    if let Ok(ls) = run("herdr-app", &["ls"]) {
        return Ok((Host::Desktop, desktop_agents(&ls)));
    }
    let agents = tui_agents().map_err(|e| format!("herdr isn't running: neither herdr desktop nor the herdr server answered ({e})"))?;
    let ws = herdr(&["workspace", "list"])?;
    let focused = ws
        .pointer("/result/workspaces")
        .and_then(Value::as_array)
        .and_then(|w| w.iter().find(|w| w["focused"] == true))
        .map(|w| s(w, "workspace_id"));
    let in_view = agents.iter().filter(|a| Some(&a.workspace) == focused.as_ref()).map(|a| a.id.clone()).collect();
    Ok((Host::Tui, Agents { all: agents, in_view }))
}

/// `herdr agent list`: named agents go by their name.
pub fn tui_agents() -> R<Vec<Agent>> {
    Ok(parse_tui_agents(&herdr(&["agent", "list"])?))
}

fn parse_tui_agents(v: &Value) -> Vec<Agent> {
    v.pointer("/result/agents")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|a| {
            let pane = s(a, "pane_id");
            Agent {
                id: a["name"].as_str().filter(|n| !n.is_empty()).map(String::from).unwrap_or(pane),
                kind: s(a, "agent"),
                status: s(a, "agent_status"),
                place: s(a, "cwd"),
                workspace: s(a, "workspace_id"),
            }
        })
        .collect()
}

/// `herdr-app ls`: terminals that report a status are agents; those in the shown space's
/// shown tab are in view.
fn desktop_agents(ls: &Value) -> Agents {
    let is_agent = |t: &&Value| t["status"].is_string();
    let shown = |x: &&Value| x["active"] == true;
    let mut all = Vec::new();
    let mut in_view = Vec::new();
    for sp in ls["spaces"].as_array().into_iter().flatten() {
        for tab in sp["tabs"].as_array().into_iter().flatten() {
            for t in tab["terminals"].as_array().into_iter().flatten().filter(is_agent) {
                if shown(&sp) && shown(&tab) {
                    in_view.push(s(t, "terminal"));
                }
                all.push(Agent { id: s(t, "terminal"), kind: s(t, "app"), status: s(t, "status"), place: s(sp, "name"), workspace: s(sp, "id") });
            }
        }
    }
    Agents { all, in_view }
}

/// Put `text` in `target`'s input. With `submit` it's sent (pasted, then Enter); without, on
/// herdr desktop for macOS it's only pasted and the agent shown, so the person can add to it
/// and press Enter. Returns whether it was submitted.
pub fn prompt(host: Host, target: &str, text: &str, submit: bool) -> R<bool> {
    match host {
        Host::Tui => herdr(&["agent", "prompt", target, text]).map(|_| true),
        Host::Desktop if !submit && cfg!(target_os = "macos") => match paste_only(target, text) {
            Ok(()) => Ok(false),
            // Not shown anywhere (no pane): deliver it rather than lose it.
            Err(_) => run("hc", &["send", target, text]).map(|_| true),
        },
        Host::Desktop => run("hc", &["send", target, text]).map(|_| true),
    }
}

/// Paste without Enter: hc can only send (paste + Enter), so go through Herdr.app, which
/// pastes the clipboard into the focused terminal (bracketed, so lines stay one message).
/// The person's clipboard text comes back afterwards.
fn paste_only(target: &str, text: &str) -> R<()> {
    let arg = serde_json::json!({ "terminal": target }).to_string();
    // Show it first (another space or tab).
    drop(run("herdr-app", &["do", "agent.focus", &arg]));
    run("herdr-app", &["do", "pane.focus", &arg])?;
    let saved = Command::new("pbpaste").env("LANG", UTF8).output().ok().filter(|o| o.status.success() && !o.stdout.is_empty()).map(|o| o.stdout);
    pbcopy(text.as_bytes())?;
    let pasted = run("herdr-app", &["do", "terminal.paste"]);
    // Herdr reads the clipboard asynchronously; give it a moment before restoring.
    sleep(Duration::from_millis(400));
    if let Some(old) = saved {
        drop(pbcopy(&old));
    }
    pasted.map(drop)
}

/// pbcopy and pbpaste read and write text in the locale's encoding. A browser started from
/// the Dock gives its native host no LANG, and then they use Mac Roman: "·" became "¬∑".
const UTF8: &str = "en_US.UTF-8";

fn pbcopy(bytes: &[u8]) -> R<()> {
    use std::io::Write;
    let mut child = Command::new("pbcopy").env("LANG", UTF8).stdin(Stdio::piped()).spawn().map_err(|e| format!("cannot run pbcopy: {e}"))?;
    child.stdin.take().expect("piped").write_all(bytes)?;
    if !child.wait()?.success() {
        return Err("pbcopy failed".into());
    }
    Ok(())
}

/// Copy `local` beside `target` when it runs on another machine (`machine/t5`), which can't
/// open this computer's files. Returns the path the agent can read.
pub fn readable_path(host: Host, target: &str, local: &std::path::Path) -> R<String> {
    if host == Host::Desktop && target.contains('/') {
        let v = run("hc", &["put", "--json", target, &local.display().to_string()])?;
        return v["path"].as_str().map(String::from).ok_or_else(|| format!("hc put gave no path for {target}").into());
    }
    Ok(local.display().to_string())
}

pub fn open_picker(host: Host) -> R<()> {
    match host {
        Host::Tui => herdr(&["plugin", "pane", "open", "--plugin", crate::state::PLUGIN_ID, "--entrypoint", "picker"]).map(drop),
        Host::Desktop => run("herdr-app", &["do", "mod.open", "--name", "agentmark-picker"]).map(drop),
    }
}

/// macOS: bring herdr desktop to the front, so the picker it opens is seen. Returns the app
/// that started this process (the browser running its native host), to give the front back to.
pub fn raise_desktop() -> Option<String> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let browser = parent_app();
    if Command::new("open").args(["-b", "dev.herdr.app"]).status().is_ok_and(|s| s.success()) {
        sleep(Duration::from_millis(400));
    }
    browser
}

pub fn raise_app(app: &str) {
    drop(Command::new("open").arg("-a").arg(app).status());
}

/// The `.app` bundle of the parent process (LibreWolf.app for its native host).
fn parent_app() -> Option<String> {
    let ppid = std::os::unix::process::parent_id().to_string();
    let out = Command::new("ps").args(["-o", "comm=", "-p", &ppid]).output().ok()?;
    app_bundle(String::from_utf8_lossy(&out.stdout).trim())
}

fn app_bundle(exe: &str) -> Option<String> {
    let end = exe.find(".app/")? + ".app".len();
    Some(exe[..end].to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_agents_in_view_are_in_the_shown_tab_of_the_shown_space() {
        let ls = json!({ "spaces": [
            { "id": "a", "name": "~", "active": false, "tabs": [{ "active": true, "terminals": [{ "terminal": "t1", "status": "idle", "app": "claude" }] }] },
            { "id": "b", "name": "web", "active": true, "tabs": [
                { "active": false, "terminals": [{ "terminal": "m/t2", "status": "idle" }] },
                { "active": true, "terminals": [{ "terminal": "m/t3", "status": "working", "app": "pi" }, { "terminal": "m/t4", "status": null }] },
            ] },
        ] });
        let a = desktop_agents(&ls);
        assert_eq!(a.all.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["t1", "m/t2", "m/t3"]);
        assert_eq!(a.in_view, ["m/t3"]);
        assert_eq!((a.all[2].kind.as_str(), a.all[2].place.as_str()), ("pi", "web"));
    }

    #[test]
    fn tui_agents_go_by_name_when_they_have_one() {
        let v = json!({ "result": { "agents": [
            { "agent": "claude", "pane_id": "w1:p1", "workspace_id": "w1", "agent_status": "idle" },
            { "agent": "codex", "name": "reviewer", "pane_id": "w2:p1", "workspace_id": "w2" },
        ]}});
        let ids: Vec<_> = parse_tui_agents(&v).into_iter().map(|a| a.id).collect();
        assert_eq!(ids, ["w1:p1", "reviewer"]);
    }

    #[test]
    fn the_browser_bundle_comes_from_its_executable() {
        assert_eq!(app_bundle("/Applications/LibreWolf.app/Contents/MacOS/librewolf").as_deref(), Some("/Applications/LibreWolf.app"));
        assert_eq!(app_bundle("/usr/bin/python3"), None);
    }

    #[test]
    fn local_agents_read_files_where_they_are() {
        let p = std::path::Path::new("/tmp/shot.png");
        assert_eq!(readable_path(Host::Desktop, "t2", p).unwrap(), "/tmp/shot.png");
        assert_eq!(readable_path(Host::Tui, "w1:p2", p).unwrap(), "/tmp/shot.png");
    }
}
