//! What a request uses from its host beside the kit's traits: the clocks,
//! secure randomness and the log sink.
//!
//! Time and randomness are inputs, so the request frame is tested with
//! fixed values. `crate::host` implements [`Ambient`] on WASI; [`fake`]
//! implements it in memory, together with the kit's fake host.
//!
//! A local stand-in: when the kit grows a clock and an id source, they
//! fold into `kit::Host`.

/// The host's ambient services, in the kit's `Send` shape.
pub trait Ambient: Send + Sync + 'static {
    /// Milliseconds since the Unix epoch, from the wall clock. For ids and
    /// timestamps, never for durations.
    fn now_unix_ms(&self) -> u64;

    /// A monotonic instant in nanoseconds. For durations only.
    fn monotonic_ns(&self) -> u64;

    /// Fills `buf` with cryptographically secure random bytes.
    fn fill_random(&self, buf: &mut [u8]);

    /// Writes one line to the host's log. Only [`crate::log`] builds the
    /// lines.
    fn log(&self, line: &str);
}

/// A host for native tests: the kit's [`FakeHost`](crate::kit::fake::FakeHost)
/// plus fixed clocks, counting randomness and a record of the log lines.
#[cfg(not(target_arch = "wasm32"))]
pub mod fake {
    use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

    use super::Ambient;
    use crate::kit::Host;
    use crate::kit::fake::{FakeBus, FakeConfig, FakeHost, FakeKv};

    /// The wall clock of every test host: 2026-12-18T09:30:00.250Z.
    pub const NOW_UNIX_MS: u64 = 1_797_586_200_250;
    /// How far the monotonic clock moves on every read: 2 ms.
    pub const TICK_NS: u64 = 2_000_000;

    /// See the [module](self).
    #[derive(Debug, Default)]
    pub struct TestHost {
        /// The kit's fake: config, bus, key-value.
        pub kit: FakeHost,
        lines: Arc<Mutex<Vec<String>>>,
        state: Arc<Mutex<State>>,
    }

    #[derive(Debug, Default)]
    struct State {
        monotonic_ns: u64,
        next_byte: u8,
    }

    fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(PoisonError::into_inner)
    }

    impl TestHost {
        /// A test host around the kit's fake `kit`.
        pub fn new(kit: FakeHost) -> Self {
            Self {
                kit,
                ..Self::default()
            }
        }

        /// The log lines written so far, oldest first.
        pub fn lines(&self) -> Vec<String> {
            lock(&self.lines).clone()
        }
    }

    impl Host for TestHost {
        type Config = FakeConfig;
        type Bus = FakeBus;
        type Kv = FakeKv;

        fn config(&self) -> &FakeConfig {
            Host::config(&self.kit)
        }

        fn bus(&self) -> &FakeBus {
            Host::bus(&self.kit)
        }

        fn kv(&self, name: &str) -> FakeKv {
            Host::kv(&self.kit, name)
        }
    }

    impl Ambient for TestHost {
        fn now_unix_ms(&self) -> u64 {
            NOW_UNIX_MS
        }

        fn monotonic_ns(&self) -> u64 {
            let mut state = lock(&self.state);
            state.monotonic_ns += TICK_NS;
            state.monotonic_ns
        }

        /// Not random at all: the bytes 0, 1, 2, … across calls.
        fn fill_random(&self, buf: &mut [u8]) {
            let mut state = lock(&self.state);
            for byte in buf {
                *byte = state.next_byte;
                state.next_byte = state.next_byte.wrapping_add(1);
            }
        }

        fn log(&self, line: &str) {
            lock(&self.lines).push(line.to_string());
        }
    }
}
