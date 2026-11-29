//! AgentMark for herdr: the native host the AgentMark browser extension talks to. It takes
//! the notes and the screenshot of a page the user marked up and puts them in the herdr agent
//! the user has in view.
//!
//! - `native`: the browser's side (one request, one reply);
//! - `target`: which agent, and the picker when that isn't clear;
//! - `deliver`: what the agent gets, and getting it there;
//! - `herdr`: herdr desktop and the herdr terminal server;
//! - `setup`: connecting the browsers and herdr desktop, at herdr's startup;
//! - `state`: paths, settings and the state the picker shares.

mod deliver;
mod herdr;
mod native;
mod setup;
mod state;
mod target;

pub type R<T> = Result<T, Box<dyn std::error::Error>>;

const USAGE: &str = "agentmark: herdr's side of the AgentMark browser extension

  agentmark connect        let the extension reach herdr from every browser here
  agentmark picker         the agent picker (herdr opens it when it needs one)
  agentmark picked [AGENT] the picker's answer (none: cancelled)

Browsers start it as their native host; herdr runs `agentmark startup` when it starts.";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Err(e) = run(&args) {
        eprintln!("agentmark: {e}");
        std::process::exit(1);
    }
}

fn run(args: &[String]) -> R<()> {
    if native::started_by_browser(args) {
        return native::run();
    }
    match args.first().map(String::as_str) {
        Some("startup" | "connect") => println!("{}", setup::connect()?),
        Some("picker") => target::run_tui_picker()?,
        Some("picked") => target::picked(args.get(1).cloned())?,
        _ => println!("{USAGE}"),
    }
    Ok(())
}
