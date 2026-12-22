//! The server's process: environment, log, signals, exit code. Everything
//! else is in the library.

use std::panic;
use std::process::ExitCode;
use std::sync::Arc;

use portal::assets::ASSETS;
use portal::env::Env;
use portal::host::{Native, System};
use portal::log::{self, Level};
use portal::server::{self, Limits, Stopped};
use tokio::signal::unix::{SignalKind, signal};

#[tokio::main]
async fn main() -> ExitCode {
    let system = System::start();
    log_panics(system);
    match run(system).await {
        Ok(Stopped::Drained) => ExitCode::SUCCESS,
        Ok(Stopped::Cut) => {
            log::event(&system, Level::Error, "server.cut");
            ExitCode::FAILURE
        }
        Err(why) => {
            log::event_with(&system, Level::Error, "server.not-started", &why);
            ExitCode::FAILURE
        }
    }
}

/// Runs the server to its end. An error is one of the start, in words for
/// the log.
async fn run(system: System) -> Result<Stopped, String> {
    let env = Env::read(variable).map_err(|e| e.to_string())?;
    let stop = stop_signal().map_err(|e| format!("no signal handler: {}", e.kind()))?;
    let host = Native::new(system, &env).await.map_err(|e| e.to_string())?;
    let listener = server::listen(env.listen)
        .await
        .map_err(|e| format!("BIND and PORT cannot be listened on: {}", e.kind()))?;
    log::event(&system, Level::Info, "server.started");
    let stopped = server::serve(listener, Arc::new(host), ASSETS, Limits::default(), stop).await;
    log::event(&system, Level::Info, "server.stopped");
    Ok(stopped)
}

/// A variable's value; one that is not UTF-8 counts as unset.
#[expect(
    clippy::disallowed_methods,
    reason = "the seam: the one place that reads the environment"
)]
fn variable(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

/// Resolves on the first SIGTERM, which Kubernetes sends, or SIGINT, which
/// Ctrl-C sends.
fn stop_signal() -> std::io::Result<impl Future<Output = ()> + Send> {
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    Ok(async move {
        tokio::select! {
            _ = terminate.recv() => {}
            _ = interrupt.recv() => {}
        }
    })
}

/// Logs where a panic happened, as a JSON line like every other. Not its
/// message: that can hold a value.
fn log_panics(system: System) {
    panic::set_hook(Box::new(move |info| {
        let place = info.location().map_or_else(
            || "unknown".to_owned(),
            |place| format!("{}:{}", place.file(), place.line()),
        );
        log::event_with(&system, Level::Error, "server.panic", &place);
    }));
}
