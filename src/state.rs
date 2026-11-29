//! Paths, the user's settings and `state.json`, which the native host and the picker share.

use crate::R;
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::path::{Path, PathBuf};

pub const PLUGIN_ID: &str = "agentmark";

pub fn home() -> Option<PathBuf> {
    std::env::home_dir().filter(|p| !p.as_os_str().is_empty())
}

fn env_dir(var: &str) -> Option<PathBuf> {
    std::env::var_os(var).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// herdr sets HERDR_PLUGIN_STATE_DIR for its plugin commands; a browser starting the native
/// host doesn't, so fall back to the path herdr uses.
pub fn state_dir() -> PathBuf {
    env_dir("HERDR_PLUGIN_STATE_DIR").unwrap_or_else(|| {
        let base = env_dir("XDG_STATE_HOME").or_else(|| home().map(|h| h.join(".local").join("state")));
        base.unwrap_or_default().join("herdr").join("plugins").join(PLUGIN_ID)
    })
}

pub fn config_dir() -> PathBuf {
    env_dir("HERDR_PLUGIN_CONFIG_DIR").unwrap_or_else(|| {
        let base = env_dir("XDG_CONFIG_HOME").or_else(|| home().map(|h| h.join(".config")));
        base.unwrap_or_default().join("herdr").join("plugins").join("config").join(PLUGIN_ID)
    })
}

/// This binary's real path, which the browsers and herdr desktop are told to run.
pub fn own_exe() -> std::io::Result<PathBuf> {
    fs::canonicalize(std::env::current_exe()?)
}

/// The plugin's checkout: from herdr, else `<root>/target/release/agentmark`.
pub fn plugin_root() -> R<PathBuf> {
    if let Some(root) = env_dir("HERDR_PLUGIN_ROOT") {
        return Ok(root);
    }
    let exe = own_exe()?;
    Ok(exe.ancestors().nth(3).ok_or("can't find the plugin's folder")?.to_path_buf())
}

/// `config.toml` in the config folder.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    /// `true`: what you send is submitted to the agent at once. Default (herdr desktop on
    /// macOS): it's pasted into the agent's input for you to add to and send.
    pub submit_sends: Option<bool>,
    /// The most characters of page text (a selection, a page) passed on.
    pub max_chars: Option<usize>,
}

pub const DEFAULT_MAX_CHARS: usize = 20_000;

impl Config {
    pub fn load() -> R<Config> {
        let path = config_dir().join("config.toml");
        match fs::read_to_string(&path) {
            Ok(s) => toml::from_str(&s).map_err(|e| format!("{}: {e}", path.display()).into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
            Err(e) => Err(format!("{}: {e}", path.display()).into()),
        }
    }
    pub fn max_chars(&self) -> usize {
        self.max_chars.unwrap_or(DEFAULT_MAX_CHARS)
    }
}

/// The picker, between the send that opened it and the person answering.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Picker {
    Pending,
    Chosen(String),
    Cancelled,
}

#[derive(Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct State {
    pub picker: Option<Picker>,
}

fn lock(dir: &Path) -> R<File> {
    fs::create_dir_all(dir)?;
    let f = File::options().create(true).truncate(false).write(true).open(dir.join("state.lock"))?;
    f.lock()?;
    Ok(f)
}

fn read(dir: &Path) -> R<State> {
    match fs::read_to_string(dir.join("state.json")) {
        Ok(s) => Ok(serde_json::from_str(&s).unwrap_or_default()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(State::default()),
        Err(e) => Err(e.into()),
    }
}

/// Read-modify-write under an exclusive lock; the write is atomic (tmp + rename).
pub fn update_in<T>(dir: &Path, f: impl FnOnce(&mut State) -> T) -> R<T> {
    let _guard = lock(dir)?;
    let mut s = read(dir)?;
    let out = f(&mut s);
    let tmp = dir.join("state.json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(&s)?)?;
    fs::rename(tmp, dir.join("state.json"))?;
    Ok(out)
}

pub fn load_in(dir: &Path) -> R<State> {
    let _guard = lock(dir)?;
    read(dir)
}

pub fn update<T>(f: impl FnOnce(&mut State) -> T) -> R<T> {
    update_in(&state_dir(), f)
}

pub fn load() -> R<State> {
    load_in(&state_dir())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_round_trips_through_disk() {
        let dir = std::env::temp_dir().join(format!("agentmark-state-{}", std::process::id()));
        update_in(&dir, |s| s.picker = Some(Picker::Chosen("m/t3".into()))).unwrap();
        assert_eq!(load_in(&dir).unwrap().picker, Some(Picker::Chosen("m/t3".into())));
        fs::remove_dir_all(dir).unwrap();
    }
}
