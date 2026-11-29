//! Which agent a send goes to: the one in the tab herdr shows now. When that tab shows
//! none or several, herdr comes to the front with a picker and the person chooses.

use crate::R;
use crate::herdr::{self, Agent, Host};
use crate::state::{self, Picker};
use std::io::{BufRead, Write};
use std::thread::sleep;
use std::time::{Duration, Instant};

const PICKER_TIMEOUT: Duration = Duration::from_secs(120);

pub fn resolve() -> R<(Host, String)> {
    let (host, agents) = herdr::find()?;
    if agents.all.is_empty() {
        return Err("no agents are running in herdr".into());
    }
    match agents.in_view.as_slice() {
        [one] => Ok((host, one.clone())),
        _ => ask(host).map(|t| (host, t)),
    }
}

/// Show the picker and wait for the answer. From a browser outside herdr, herdr desktop
/// comes to the front so the picker is seen, and the browser comes back afterwards.
fn ask(host: Host) -> R<String> {
    let browser = (host == Host::Desktop).then(herdr::raise_desktop).flatten();
    let picked = ask_shown(host);
    if let Some(app) = browser {
        herdr::raise_app(&app);
    }
    picked
}

fn ask_shown(host: Host) -> R<String> {
    state::update(|s| s.picker = Some(Picker::Pending))?;
    if let Err(e) = herdr::open_picker(host) {
        state::update(|s| s.picker = None)?;
        return Err(format!("could not open the agent picker ({e}); show the agent's tab in herdr and send again").into());
    }
    let deadline = Instant::now() + PICKER_TIMEOUT;
    let answer = loop {
        match state::load()?.picker {
            Some(Picker::Chosen(t)) => break Ok(t),
            Some(Picker::Pending) if Instant::now() < deadline => sleep(Duration::from_millis(200)),
            Some(Picker::Pending) => break Err("no agent chosen in time".into()),
            Some(Picker::Cancelled) | None => break Err("no agent chosen".into()),
        }
    };
    state::update(|s| s.picker = None)?;
    answer
}

/// The picker's answer (herdr desktop's picker runs `agentmark picked [AGENT]`).
pub fn picked(agent: Option<String>) -> R<()> {
    state::update(|s| match agent {
        Some(a) => s.picker = Some(Picker::Chosen(a)),
        None if s.picker == Some(Picker::Pending) => s.picker = Some(Picker::Cancelled),
        None => {}
    })
}

fn picker_lines(agents: &[Agent]) -> String {
    let mut out = String::from("Send to which agent?\n\n");
    for (i, a) in agents.iter().enumerate() {
        out.push_str(&format!("  {}. {:<14} {:<12} {:<9} {}\n", i + 1, a.id, a.kind, a.status, a.place));
    }
    out.push_str("\nType its number and press Enter (Enter alone cancels): ");
    out
}

fn choice(line: &str, n: usize) -> Option<usize> {
    line.trim().parse::<usize>().ok().filter(|&i| (1..=n).contains(&i)).map(|i| i - 1)
}

/// The picker in the herdr terminal server, in its popup pane.
pub fn run_tui_picker() -> R<()> {
    let agents = herdr::tui_agents()?;
    print!("{}", picker_lines(&agents));
    std::io::stdout().flush()?;
    let mut line = String::new();
    std::io::stdin().lock().read_line(&mut line)?;
    picked(choice(&line, agents.len()).map(|i| agents[i].id.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_choice_is_a_listed_number() {
        assert_eq!(choice("2\n", 3), Some(1));
        assert_eq!(choice(" 1 ", 1), Some(0));
        assert_eq!(choice("4", 3), None);
        assert_eq!(choice("0", 3), None);
        assert_eq!(choice("\n", 3), None);
        assert_eq!(choice("x", 3), None);
    }
}
