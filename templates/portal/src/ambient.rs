//! What a request uses from its host beside the kit's traits: the clocks,
//! secure randomness and the log sink.
//!
//! Time and randomness are inputs, so the request frame is tested with
//! fixed values. `crate::host` implements [`Ambient`] on the operating system; `fake`
//! implements it in memory, together with the kit's fake host, for tests
//! only: it exists under `cfg(test)` and with the `test-support` feature,
//! which the crate's own integration tests switch on.
//!
//! A local stand-in: when the kit grows a clock and an id source, they
//! fold into `kit::Host`.

use std::future::Future;

use crate::platform::wire::Capability;

/// The host's ambient services, in the kit's `Send` shape.
pub trait Ambient: Send + Sync + 'static {
    /// Milliseconds since the Unix epoch, from the wall clock. For ids and
    /// timestamps, never for durations.
    fn now_unix_ms(&self) -> u64;

    /// A monotonic instant in nanoseconds. For durations only.
    fn monotonic_ns(&self) -> u64;

    /// Fills all of `buf` with cryptographically secure random bytes, or
    /// fails. Never a partly filled buffer: a nonce or an id with
    /// predictable bytes is worse than none.
    fn fill_random(&self, buf: &mut [u8]) -> Result<(), NoRandomness>;

    /// Writes one line to the host's log. Only [`crate::log`] builds the
    /// lines.
    fn log(&self, line: &str);

    /// Waits `ns` nanoseconds on the monotonic clock: a short pause between
    /// two attempts, never a timeout.
    fn pause(&self, ns: u64) -> impl Future<Output = ()> + Send;

    /// Whether this portal asks the platform for `capability`: what
    /// `app.toml` says, on every host but a test's.
    fn asks_for(&self, capability: Capability) -> bool {
        crate::settings::asks_for(capability)
    }
}

/// Every host's monotonic clock is the platform clients' clock.
impl<T: Ambient> crate::platform::Clock for T {
    fn monotonic_ns(&self) -> u64 {
        Ambient::monotonic_ns(self)
    }
}

/// The host gave fewer secure random bytes than asked for. The request
/// fails closed: the frame answers 500 and logs the cause `random`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NoRandomness;

/// Fills `buf` from `source`, which returns up to the number of bytes
/// asked for. A short answer is asked again for the rest; an empty one
/// means the source is exhausted, and `buf` counts as unfilled.
pub fn fill_from<F>(buf: &mut [u8], mut source: F) -> Result<(), NoRandomness>
where
    F: FnMut(u64) -> Vec<u8>,
{
    let mut filled = 0;
    while filled < buf.len() {
        let want = u64::try_from(buf.len() - filled).unwrap_or(u64::MAX);
        let bytes = source(want);
        if bytes.is_empty() {
            return Err(NoRandomness);
        }
        for (slot, byte) in buf.iter_mut().skip(filled).zip(bytes) {
            *slot = byte;
            filled += 1;
        }
    }
    Ok(())
}

/// A host for native tests: the kit's [`FakeHost`](crate::kit::fake::FakeHost)
/// plus fixed clocks, counting randomness and a record of the log lines.
#[cfg(any(test, feature = "test-support"))]
pub mod fake {
    use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

    use std::future::Future;

    use super::{Ambient, NoRandomness, fill_from};
    use crate::kit::Host;
    use crate::kit::fake::{FakeBus, FakeConfig, FakeHost, FakeKv, FakeStream};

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
        pauses: Vec<u64>,
        next_byte: u8,
        /// How many random bytes are left; `None` for no limit.
        entropy: Option<usize>,
    }

    impl State {
        /// The next `want` bytes; with an entropy limit, at most 4 and
        /// only what is left of it.
        fn next_bytes(&mut self, want: u64) -> Vec<u8> {
            let mut n = usize::try_from(want).unwrap_or(usize::MAX);
            if let Some(left) = self.entropy.as_mut() {
                n = n.min(*left).min(4);
                *left -= n;
            }
            (0..n)
                .map(|_| {
                    let byte = self.next_byte;
                    self.next_byte = self.next_byte.wrapping_add(1);
                    byte
                })
                .collect()
        }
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

        /// The same host whose randomness runs dry after `bytes` bytes, in
        /// answers of at most 4 bytes: a host that returns fewer bytes
        /// than asked for.
        #[must_use]
        pub fn with_entropy(self, bytes: usize) -> Self {
            lock(&self.state).entropy = Some(bytes);
            self
        }

        /// The log lines written so far, oldest first.
        pub fn lines(&self) -> Vec<String> {
            lock(&self.lines).clone()
        }

        /// The pauses asked for so far, in nanoseconds, oldest first.
        pub fn pauses(&self) -> Vec<u64> {
            lock(&self.state).pauses.clone()
        }
    }

    impl Host for TestHost {
        type Config = FakeConfig;
        type Bus = FakeBus;
        type Kv = FakeKv;
        type Stream = FakeStream;

        fn config(&self) -> &FakeConfig {
            Host::config(&self.kit)
        }

        fn bus(&self) -> &FakeBus {
            Host::bus(&self.kit)
        }

        fn kv(&self, name: &str) -> FakeKv {
            Host::kv(&self.kit, name)
        }

        fn stream(&self, name: &str) -> FakeStream {
            Host::stream(&self.kit, name)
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

        /// Not random at all: the bytes 0, 1, 2, … across calls, until
        /// the entropy set by [`TestHost::with_entropy`] runs out.
        fn fill_random(&self, buf: &mut [u8]) -> Result<(), NoRandomness> {
            let mut state = lock(&self.state);
            fill_from(buf, |want| state.next_bytes(want))
        }

        fn log(&self, line: &str) {
            lock(&self.lines).push(line.to_owned());
        }

        /// Records the pause and returns at once.
        fn pause(&self, ns: u64) -> impl Future<Output = ()> + Send {
            lock(&self.state).pauses.push(ns);
            std::future::ready(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{NoRandomness, fill_from};

    #[test]
    fn short_answers_are_asked_again_until_the_buffer_is_full() {
        let mut next = 0u8;
        let mut asked = Vec::new();
        let mut buf = [0xaa; 10];
        let result = fill_from(&mut buf, |want| {
            asked.push(want);
            (0..want.min(3))
                .map(|_| {
                    next += 1;
                    next
                })
                .collect()
        });
        assert_eq!(result, Ok(()));
        assert_eq!(buf, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        assert_eq!(asked, [10, 7, 4, 1]);
    }

    #[test]
    fn an_exhausted_source_fails_instead_of_leaving_zeros() {
        let mut buf = [0u8; 16];
        let mut calls = 0;
        let result = fill_from(&mut buf, |_want| {
            calls += 1;
            if calls == 1 { vec![7; 5] } else { Vec::new() }
        });
        assert_eq!(result, Err(NoRandomness));

        let mut buf = [0u8; 16];
        assert_eq!(fill_from(&mut buf, |_| Vec::new()), Err(NoRandomness));
    }

    #[test]
    fn an_empty_buffer_asks_nothing() {
        let result = fill_from(&mut [], |_| -> Vec<u8> {
            panic!("asked the host for bytes")
        });
        assert_eq!(result, Ok(()));
    }
}
