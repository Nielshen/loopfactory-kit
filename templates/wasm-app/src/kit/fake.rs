//! In-memory hosts for tests: no runtime, no NATS, no cluster.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::future::Future;
use std::pin::pin;
use std::rc::Rc;
use std::task::{Context, Poll, Waker};
use std::time::Duration;

use super::{Bus, Config, Host, KitError, Kv};

type Reply = Box<dyn Fn(&[u8]) -> Result<Vec<u8>, KitError>>;
/// Values by (bucket, key), shared by the handles of one host.
type Store = Rc<RefCell<BTreeMap<(String, String), Vec<u8>>>>;

/// Fixed configuration.
#[derive(Debug, Default, Clone)]
pub struct FakeConfig(pub BTreeMap<String, String>);

impl Config for FakeConfig {
    fn get(&self, key: &str) -> Result<Option<String>, KitError> {
        Ok(self.0.get(key).cloned())
    }
}

/// A bus that answers each subject with a function, and records the calls.
pub struct FakeBus {
    handlers: BTreeMap<String, Reply>,
    pub calls: RefCell<Vec<(String, Vec<u8>, Duration)>>,
}

impl std::fmt::Debug for FakeBus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FakeBus")
            .field("subjects", &self.handlers.keys().collect::<Vec<_>>())
            .finish_non_exhaustive()
    }
}

impl Default for FakeBus {
    fn default() -> Self {
        Self {
            handlers: BTreeMap::new(),
            calls: RefCell::new(Vec::new()),
        }
    }
}

impl FakeBus {
    pub fn on(
        mut self,
        subject: &str,
        reply: impl Fn(&[u8]) -> Result<Vec<u8>, KitError> + 'static,
    ) -> Self {
        self.handlers.insert(subject.to_string(), Box::new(reply));
        self
    }
}

impl Bus for FakeBus {
    async fn request(
        &self,
        subject: &str,
        body: Vec<u8>,
        timeout: Duration,
    ) -> Result<Vec<u8>, KitError> {
        self.calls
            .borrow_mut()
            .push((subject.to_string(), body.clone(), timeout));
        match self.handlers.get(subject) {
            Some(reply) => reply(&body),
            None => Err(KitError::NoResponders),
        }
    }
}

/// Buckets shared between the handles a [`FakeHost`] gives out. A bucket
/// not listed in `granted` is refused, as the platform refuses one the app
/// did not name in `app.toml`.
#[derive(Debug, Default, Clone)]
pub struct FakeKv {
    bucket: String,
    granted: bool,
    data: Store,
}

impl FakeKv {
    pub fn value(&self, key: &str) -> Option<Vec<u8>> {
        self.data
            .borrow()
            .get(&(self.bucket.clone(), key.to_string()))
            .cloned()
    }
}

impl Kv for FakeKv {
    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>, KitError> {
        if !self.granted {
            return Err(KitError::Denied(format!("bucket {}", self.bucket)));
        }
        Ok(self.value(key))
    }

    async fn put(&self, key: &str, value: Vec<u8>) -> Result<(), KitError> {
        if !self.granted {
            return Err(KitError::Denied(format!("bucket {}", self.bucket)));
        }
        self.data
            .borrow_mut()
            .insert((self.bucket.clone(), key.to_string()), value);
        Ok(())
    }
}

#[derive(Debug, Default)]
pub struct FakeHost {
    pub config: FakeConfig,
    pub bus: FakeBus,
    pub buckets: Vec<String>,
    data: Store,
}

impl FakeHost {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn config(mut self, key: &str, value: &str) -> Self {
        self.config.0.insert(key.to_string(), value.to_string());
        self
    }

    pub fn bucket(mut self, name: &str) -> Self {
        self.buckets.push(name.to_string());
        self
    }

    pub fn bus(mut self, bus: FakeBus) -> Self {
        self.bus = bus;
        self
    }

    /// What the app stored under `key` in `bucket`.
    pub fn kv_value(&self, bucket: &str, key: &str) -> Option<Vec<u8>> {
        self.data
            .borrow()
            .get(&(bucket.to_string(), key.to_string()))
            .cloned()
    }
}

impl Host for FakeHost {
    type Config = FakeConfig;
    type Bus = FakeBus;
    type Kv = FakeKv;

    fn config(&self) -> &FakeConfig {
        &self.config
    }

    fn bus(&self) -> &FakeBus {
        &self.bus
    }

    fn kv(&self, name: &str) -> FakeKv {
        FakeKv {
            bucket: name.to_string(),
            granted: self.buckets.iter().any(|b| b == name),
            data: Rc::clone(&self.data),
        }
    }
}

/// Runs a future whose every await is ready at once, as with the fakes
/// above. Gives up after many polls instead of hanging a test.
pub fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = pin!(future);
    let mut cx = Context::from_waker(Waker::noop());
    for _ in 0..10_000 {
        if let Poll::Ready(out) = future.as_mut().poll(&mut cx) {
            return out;
        }
    }
    #[allow(clippy::panic)]
    {
        panic!("future did not complete: block_on only drives futures that never wait")
    }
}
