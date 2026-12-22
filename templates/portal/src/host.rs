//! The process as the portal sees it: the operating system's clocks,
//! randomness and standard output ([`System`]), and with the environment
//! and NATS the kit's whole host ([`Native`]).

use std::io::Write as _;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::Ambient;
use crate::ambient::NoRandomness;
use crate::env::{Env, EnvConfig, EnvError};
use crate::kit::Host;
use crate::log;
use crate::nats::{Nats, NatsKv, NatsStream};

/// The operating system's part of the host.
#[derive(Debug, Clone, Copy)]
pub struct System {
    started: Instant,
}

impl System {
    /// Starts the monotonic clock at 0.
    #[expect(
        clippy::disallowed_methods,
        reason = "the seam: the one place that reads the monotonic clock's start"
    )]
    pub fn start() -> Self {
        Self {
            started: Instant::now(),
        }
    }
}

impl Ambient for System {
    #[expect(
        clippy::disallowed_methods,
        reason = "the seam: the one place that reads the wall clock"
    )]
    fn now_unix_ms(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| {
                u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
            })
    }

    fn monotonic_ns(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_nanos()).unwrap_or(u64::MAX)
    }

    fn fill_random(&self, buf: &mut [u8]) -> Result<(), NoRandomness> {
        getrandom::fill(buf).map_err(|_unavailable| NoRandomness)
    }

    fn log(&self, line: &str) {
        let mut stdout = std::io::stdout().lock();
        // One write per line, so lines of two threads never mix. A line that
        // cannot be written is lost: there is nowhere else to report it.
        drop(stdout.write_all(format!("{line}\n").as_bytes()));
    }

    async fn pause(&self, ns: u64) {
        tokio::time::sleep(Duration::from_nanos(ns)).await;
    }
}

/// The host of the running server.
#[derive(Debug)]
pub struct Native {
    system: System,
    config: EnvConfig,
    nats: Nats,
}

impl Native {
    /// The host on `env`. The connection to NATS comes up in the
    /// background; its events go to the log.
    pub async fn new(system: System, env: &Env) -> Result<Self, EnvError> {
        let events = Arc::new(move |level, event| log::event(&system, level, event));
        Ok(Self {
            system,
            config: env.config.clone(),
            nats: Nats::connect(&env.nats, events).await?,
        })
    }
}

impl Host for Native {
    type Config = EnvConfig;
    type Bus = Nats;
    type Kv = NatsKv;
    type Stream = NatsStream;

    fn config(&self) -> &EnvConfig {
        &self.config
    }

    fn bus(&self) -> &Nats {
        &self.nats
    }

    fn kv(&self, name: &str) -> NatsKv {
        self.nats.bucket(name)
    }

    fn stream(&self, name: &str) -> NatsStream {
        self.nats.stream(name)
    }
}

impl Ambient for Native {
    fn now_unix_ms(&self) -> u64 {
        self.system.now_unix_ms()
    }

    fn monotonic_ns(&self) -> u64 {
        Ambient::monotonic_ns(&self.system)
    }

    fn fill_random(&self, buf: &mut [u8]) -> Result<(), NoRandomness> {
        self.system.fill_random(buf)
    }

    fn log(&self, line: &str) {
        self.system.log(line);
    }

    async fn pause(&self, ns: u64) {
        self.system.pause(ns).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The ids, the nonces and the login's `state` rest on this.
    #[test]
    fn random_bytes_are_filled_whole_and_never_the_same() {
        let system = System::start();
        let mut seen = std::collections::BTreeSet::new();
        let mut each = [0_u8; 32];
        for _ in 0..64 {
            let mut bytes = [0_u8; 32];
            assert_eq!(system.fill_random(&mut bytes), Ok(()));
            for (all, byte) in each.iter_mut().zip(bytes) {
                *all |= byte;
            }
            assert!(seen.insert(bytes), "{bytes:?} twice");
        }
        // No place stays zero: 64 random bytes have every bit but by a
        // chance of 1 in 2^64.
        assert_eq!(each, [0xff; 32]);
    }

    #[test]
    fn the_clocks_run() {
        let system = System::start();
        let (wall, from) = (system.now_unix_ms(), Ambient::monotonic_ns(&system));
        // 2026-01-01, before this was written.
        assert!(wall > 1_767_225_600_000, "{wall}");
        assert!(Ambient::monotonic_ns(&system) >= from);
    }
}
