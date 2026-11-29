//! What herdr runs at startup (and the "connect browsers" action): register this program as
//! the native host of every browser on this computer, for the AgentMark extension only, and
//! install herdr desktop's agent picker. It writes only what changed.

use crate::R;
use crate::herdr;
use crate::state;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

/// The name the extension asks for (extension/background.js).
pub const HOST_NAME: &str = "io.github.elkon.agentmark";
/// The extension: its Chrome id, pinned by the key in its manifest, and its Firefox id.
const CHROME_ID: &str = "gcjhgedingjpphdncdagkfhloppdhnng";
const GECKO_ID: &str = "agentmark@elkon.github.io";

struct Browser {
    name: &'static str,
    firefox: bool,
    /// Its folder under ~/Library/Application Support (macOS) and under ~ (Linux).
    mac: &'static str,
    linux: &'static str,
}

const BROWSERS: &[Browser] = &[
    Browser { name: "Chrome", firefox: false, mac: "Google/Chrome", linux: ".config/google-chrome" },
    Browser { name: "Chromium", firefox: false, mac: "Chromium", linux: ".config/chromium" },
    Browser { name: "Brave", firefox: false, mac: "BraveSoftware/Brave-Browser", linux: ".config/BraveSoftware/Brave-Browser" },
    Browser { name: "Edge", firefox: false, mac: "Microsoft Edge", linux: ".config/microsoft-edge" },
    Browser { name: "Vivaldi", firefox: false, mac: "Vivaldi", linux: ".config/vivaldi" },
    Browser { name: "Firefox", firefox: true, mac: "Mozilla", linux: ".mozilla" },
    Browser { name: "LibreWolf", firefox: true, mac: "LibreWolf", linux: ".librewolf" },
    Browser { name: "Zen", firefox: true, mac: "zen", linux: ".zen" },
];

const DESKTOP_MODS: &[&str] = &["agentmark-picker"];
const BIN_PLACEHOLDER: &str = "\"__AGENTMARK_BIN__\"";

/// The browser's own folder, if it's installed (it made that folder), and where it looks
/// for native hosts.
fn host_dir(home: &Path, b: &Browser) -> (PathBuf, PathBuf) {
    if cfg!(target_os = "macos") {
        let dir = home.join("Library/Application Support").join(b.mac);
        (dir.clone(), dir.join("NativeMessagingHosts"))
    } else {
        let dir = home.join(b.linux);
        let sub = if b.firefox { "native-messaging-hosts" } else { "NativeMessagingHosts" };
        (dir.clone(), dir.join(sub))
    }
}

/// The native host's manifest: Firefox names the extensions allowed to start it by id,
/// Chrome by origin.
fn host_manifest(exe: &Path, firefox: bool) -> Value {
    let mut m = json!({
        "name": HOST_NAME,
        "description": "AgentMark: puts what you mark up in your browser into the herdr agent in view",
        "path": exe,
        "type": "stdio",
    });
    if firefox {
        m["allowed_extensions"] = json!([GECKO_ID]);
    } else {
        m["allowed_origins"] = json!([format!("chrome-extension://{CHROME_ID}/")]);
    }
    m
}

/// Write `body` to `path` unless it's there already. Returns whether it wrote.
fn write_if_changed(path: &Path, body: &[u8]) -> R<bool> {
    if fs::read(path).is_ok_and(|old| old == body) {
        return Ok(false);
    }
    fs::create_dir_all(path.parent().ok_or("no parent folder")?)?;
    fs::write(path, body)?;
    Ok(true)
}

fn connect_browsers(home: &Path, exe: &Path) -> R<Vec<&'static str>> {
    let mut done = Vec::new();
    for b in BROWSERS {
        let (dir, hosts) = host_dir(home, b);
        if !dir.is_dir() {
            continue;
        }
        let body = serde_json::to_vec_pretty(&host_manifest(exe, b.firefox))?;
        write_if_changed(&hosts.join(format!("{HOST_NAME}.json")), &body)?;
        done.push(b.name);
    }
    Ok(done)
}

/// Herdr.app's home folder (its mods live there).
fn desktop_home(home: &Path) -> PathBuf {
    std::env::var_os("HERDR_APP_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".config/herdr-app"))
}

/// Copy the desktop mods into Herdr.app's home with this binary's path in them. Returns
/// None when herdr desktop isn't installed.
fn install_desktop(home: &Path, exe: &Path) -> R<Option<()>> {
    let app_home = desktop_home(home);
    if !app_home.is_dir() {
        return Ok(None);
    }
    let bin = serde_json::to_string(&exe.display().to_string())?;
    let root = state::plugin_root()?;
    for name in DESKTOP_MODS {
        let dst = app_home.join("mods").join(name);
        let mut changed = false;
        let src = root.join("desktop").join(name);
        for entry in fs::read_dir(&src).map_err(|e| format!("{}: {e}", src.display()))? {
            let path = entry?.path();
            let file = path.file_name().ok_or("bad mod file")?;
            let mut body = fs::read(&path)?;
            if file == "main.js" {
                body = String::from_utf8(body)?.replace(BIN_PLACEHOLDER, &bin).into_bytes();
            }
            changed |= write_if_changed(&dst.join(file), &body)?;
        }
        if changed {
            herdr::run("herdr-app", &["check", &dst.display().to_string()]).map_err(|e| format!("mod {name} failed its check: {e}"))?;
        }
    }
    Ok(Some(()))
}

pub fn connect() -> R<String> {
    let home = state::home().ok_or("no home folder")?;
    let exe = state::own_exe()?;
    let browsers = connect_browsers(&home, &exe)?;
    let mut msg = if browsers.is_empty() {
        "AgentMark: found no browser to connect (Chrome, Chromium, Brave, Edge, Vivaldi, Firefox, LibreWolf, Zen)".to_string()
    } else {
        format!("AgentMark: connected {}", browsers.join(", "))
    };
    if install_desktop(&home, &exe)?.is_some() {
        msg.push_str("; agent picker installed in herdr desktop");
    }
    Ok(msg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_agentmark_may_start_the_host() {
        let exe = Path::new("/p/target/release/agentmark");
        let ff = host_manifest(exe, true);
        assert_eq!(ff["allowed_extensions"], json!(["agentmark@elkon.github.io"]));
        assert!(ff.get("allowed_origins").is_none());
        let cr = host_manifest(exe, false);
        assert_eq!(cr["allowed_origins"], json!(["chrome-extension://gcjhgedingjpphdncdagkfhloppdhnng/"]));
        assert_eq!((cr["name"].as_str(), cr["path"].as_str()), (Some(HOST_NAME), Some("/p/target/release/agentmark")));
    }

    #[test]
    fn only_installed_browsers_are_connected() {
        let home = std::env::temp_dir().join(format!("agentmark-home-{}", std::process::id()));
        let (chrome_dir, _) = host_dir(&home, &BROWSERS[0]);
        let (lw_dir, lw_hosts) = host_dir(&home, &BROWSERS[6]);
        fs::create_dir_all(&chrome_dir).unwrap();
        fs::create_dir_all(&lw_dir).unwrap();
        let exe = Path::new("/p/agentmark");
        assert_eq!(connect_browsers(&home, exe).unwrap(), ["Chrome", "LibreWolf"]);
        let m: Value = serde_json::from_slice(&fs::read(lw_hosts.join(format!("{HOST_NAME}.json"))).unwrap()).unwrap();
        assert_eq!(m["allowed_extensions"][0], GECKO_ID);
        let f = lw_hosts.join(format!("{HOST_NAME}.json"));
        assert!(!write_if_changed(&f, &fs::read(&f).unwrap()).unwrap(), "an unchanged file isn't rewritten");
        fs::remove_dir_all(home).unwrap();
    }
}
