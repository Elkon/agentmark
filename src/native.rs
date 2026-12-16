//! The browser's side: the AgentMark extension starts this program as its native host and
//! sends one request; it gets one reply. Wire format: a 4-byte native-endian length, then
//! UTF-8 JSON. Only the extension ids in setup.rs may start it; web pages can't reach it.

use crate::R;
use crate::state::Config;
use crate::deliver::Shot;
use crate::{deliver, state, target};
use base64::Engine;
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{Read, Write};

/// Chrome caps extension→host messages at 64 MiB.
const MAX_MSG: usize = 64 * 1024 * 1024;

/// Chrome starts a native host with the extension's origin; Firefox with the host
/// manifest's path and the add-on's id.
pub fn started_by_browser(args: &[String]) -> bool {
    args.first().is_some_and(|a| a.starts_with("chrome-extension://") || a.ends_with(".json"))
}

pub fn read_msg(r: &mut impl Read) -> R<Option<Value>> {
    let mut len = [0u8; 4];
    match r.read_exact(&mut len) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e.into()),
    }
    let n = u32::from_ne_bytes(len) as usize;
    if n > MAX_MSG {
        return Err(format!("native message too large: {n} bytes").into());
    }
    let mut buf = vec![0; n];
    r.read_exact(&mut buf)?;
    Ok(Some(serde_json::from_slice(&buf)?))
}

pub fn write_msg(w: &mut impl Write, v: &Value) -> R<()> {
    let body = serde_json::to_vec(v)?;
    w.write_all(&(body.len() as u32).to_ne_bytes())?;
    w.write_all(&body)?;
    w.flush()?;
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Annotations,
    /// A screenshot to keep for a recording's step; the reply names the file.
    Shot,
    /// The text `annotations` would deliver, to read before sending; delivers nothing.
    Preview,
    /// The plugin's settings and how much room the screenshots take; with `set`, change
    /// them; with `clear_shots`, delete the screenshots.
    Settings,
    Screenshot,
    Selection,
    Link,
    Page,
}

#[derive(Debug, Deserialize)]
struct Request {
    kind: Kind,
    #[serde(default)]
    url: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    data_url: Option<String>,
    /// For `annotations`: the extension's result (`{url, title, viewport, items, steps,
    /// console, requests}`).
    #[serde(default)]
    annotation: Option<Value>,
    /// For `annotations` of the whole page: one screenshot per screen, top to bottom.
    #[serde(default)]
    slices: Option<Vec<Slice>>,
    /// For `preview`: whether Send will capture the whole page.
    #[serde(default)]
    whole: bool,
    /// For `settings`: the ones to change.
    #[serde(default)]
    set: Option<Value>,
    #[serde(default)]
    clear_shots: bool,
}

#[derive(Debug, Deserialize)]
struct Slice {
    /// Where the screen starts on the page, in CSS px.
    y: f64,
    data_url: String,
}

fn png_of(data_url: Option<&str>) -> R<Vec<u8>> {
    let data = data_url.and_then(|d| d.strip_prefix("data:image/png;base64,")).ok_or("screenshot without PNG data")?;
    Ok(base64::engine::general_purpose::STANDARD.decode(data)?)
}

/// Check the request, find the agent, deliver. Returns the reply.
fn handle(msg: Value, cfg: &Config) -> R<Value> {
    let req: Request = serde_json::from_value(msg).map_err(|e| format!("bad request from the extension: {e}"))?;
    match req.kind {
        Kind::Shot => {
            let path = deliver::page_shot(&png_of(req.data_url.as_deref())?, cfg)?;
            return Ok(json!({ "ok": true, "path": path }));
        }
        Kind::Preview => {
            let v = req.annotation.ok_or("preview without data")?;
            return Ok(json!({ "ok": true, "text": deliver::preview(&v, req.whole, cfg)? }));
        }
        Kind::Settings => return settings(&req),
        _ => {}
    }
    let (agent, submitted) = deliver_to_agent(req, cfg)?;
    Ok(json!({ "ok": true, "agent": agent, "submitted": submitted }))
}

fn settings(req: &Request) -> R<Value> {
    if let Some(set) = &req.set {
        state::save_settings(set)?;
    }
    let dir = deliver::shots_dir();
    if req.clear_shots {
        deliver::clear_shots(&dir)?;
    }
    let (count, bytes) = deliver::shots_usage(&dir);
    Ok(json!({ "ok": true, "settings": Config::load()?.settings(), "shots": { "count": count, "bytes": bytes, "dir": dir } }))
}

/// Returns the agent and whether it was submitted.
fn deliver_to_agent(req: Request, cfg: &Config) -> R<(String, bool)> {
    match req.kind {
        Kind::Shot | Kind::Preview | Kind::Settings => Err("not a delivery".into()),
        Kind::Annotations => {
            let v = req.annotation.ok_or("annotations without data")?;
            // Marks, a recording, or just the screenshot.
            let empty = |k: &str| v[k].as_array().is_none_or(Vec::is_empty);
            // A failed capture still sends the notes.
            let shot = match &req.slices {
                Some(slices) if !slices.is_empty() => {
                    Some(Shot::Page(slices.iter().map(|s| Ok((s.y, png_of(Some(&s.data_url))?))).collect::<R<Vec<_>>>()?))
                }
                _ => png_of(req.data_url.as_deref()).ok().map(Shot::Visible),
            };
            if empty("items") && empty("steps") && shot.is_none() {
                return Err("no screenshot, annotations or recorded steps to send".into());
            }
            let (host, agent) = target::resolve()?;
            let submitted = deliver::annotations(host, &agent, &v, shot, cfg)?;
            Ok((agent, submitted))
        }
        Kind::Screenshot => {
            let png = png_of(req.data_url.as_deref())?;
            let (host, agent) = target::resolve()?;
            let submitted = deliver::screenshot(host, &agent, &req.url, &png, cfg)?;
            Ok((agent, submitted))
        }
        kind => {
            let body = req.text.unwrap_or_default();
            if body.trim().is_empty() {
                return Err("nothing to send".into());
            }
            let label = match kind {
                Kind::Selection => "selection",
                Kind::Link => "link",
                _ => "page",
            };
            let (host, agent) = target::resolve()?;
            let submitted = deliver::page_text(host, &agent, label, &req.url, &req.title, &body, cfg)?;
            Ok((agent, submitted))
        }
    }
}

/// Browsers started from the Dock hand their native hosts launchd's PATH
/// (/usr/bin:/bin:/usr/sbin:/sbin), where herdr-app, herdr and hc are missing.
fn widened_path(path: &str, home: Option<&str>) -> String {
    let mut dirs: Vec<String> = std::env::split_paths(path).map(|d| d.display().to_string()).collect();
    let extra = ["/.local/bin", "/.cargo/bin", "/bin"]
        .map(|d| home.map(|h| format!("{h}{d}")))
        .into_iter()
        .chain(["/opt/homebrew/bin", "/usr/local/bin"].map(|d| Some(d.to_string())))
        .flatten();
    for d in extra {
        if !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    dirs.join(":")
}

pub fn run() -> R<()> {
    let path = std::env::var("PATH").unwrap_or_default();
    let home = std::env::var("HOME").ok();
    // SAFETY: set before any thread is spawned.
    unsafe { std::env::set_var("PATH", widened_path(&path, home.as_deref())) };
    let mut stdin = std::io::stdin().lock();
    let mut stdout = std::io::stdout().lock();
    while let Some(msg) = read_msg(&mut stdin)? {
        let reply = Config::load().and_then(|cfg| handle(msg, &cfg)).unwrap_or_else(|e| json!({ "ok": false, "error": e.to_string() }));
        write_msg(&mut stdout, &reply)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browsers_are_told_apart_from_commands() {
        let a = |s: &[&str]| s.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert!(started_by_browser(&a(&["chrome-extension://gcjhgedingjpphdncdagkfhloppdhnng/"])));
        assert!(started_by_browser(&a(&["/Users/me/Library/Application Support/LibreWolf/NativeMessagingHosts/x.json", "agentmark@elkon.github.io"])));
        assert!(!started_by_browser(&a(&["startup"])));
        assert!(!started_by_browser(&[]));
    }

    #[test]
    fn a_dock_launched_path_gains_the_user_bins() {
        let p = widened_path("/usr/bin:/bin", Some("/Users/me"));
        assert_eq!(p, "/usr/bin:/bin:/Users/me/.local/bin:/Users/me/.cargo/bin:/Users/me/bin:/opt/homebrew/bin:/usr/local/bin");
        assert_eq!(widened_path(&p, Some("/Users/me")), p);
    }

    #[test]
    fn framing_round_trips() {
        let mut buf = Vec::new();
        write_msg(&mut buf, &json!({ "kind": "page", "url": "u" })).unwrap();
        assert_eq!(&buf[..4], &(buf.len() as u32 - 4).to_ne_bytes());
        let mut r = buf.as_slice();
        assert_eq!(read_msg(&mut r).unwrap(), Some(json!({ "kind": "page", "url": "u" })));
        assert_eq!(read_msg(&mut r).unwrap(), None);
    }

    #[test]
    fn oversized_and_unknown_requests_are_refused() {
        let mut r: &[u8] = &u32::MAX.to_ne_bytes();
        assert!(read_msg(&mut r).is_err());
        let e = handle(json!({ "kind": "cookies", "url": "u" }), &Config::default()).unwrap_err();
        assert!(e.to_string().contains("bad request"));
        let e = handle(json!({ "kind": "annotations", "url": "u", "annotation": { "items": [] } }), &Config::default()).unwrap_err();
        assert!(e.to_string().contains("no screenshot, annotations or recorded steps"));
    }
}
