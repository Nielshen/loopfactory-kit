//! The op table of protocol v1: the capabilities, every op of
//! `ops.v1.json` with its kind and status, and the subject each is
//! published on. Re-exported from [`super`], where the rest of the wire
//! lives.

use super::PROTOCOL;

/// The platform's capabilities an app may ask for, in the order of
/// `ops.v1.json` and of `[capabilities] platform` in `app.toml`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Capability {
    Identity,
    Delivery,
    Insight,
    Secrets,
}

impl Capability {
    pub const ALL: [Self; 4] = [Self::Identity, Self::Delivery, Self::Insight, Self::Secrets];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Identity => "identity",
            Self::Delivery => "delivery",
            Self::Insight => "insight",
            Self::Secrets => "secrets",
        }
    }
}

/// `login`: no session yet. `session`: about the caller's own session.
/// `read`: platform data, cacheable by `rev`. `write`: changes something at
/// once. `intent`: a write through the platform's confirm page (reserved).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpKind {
    Login,
    Session,
    Read,
    Write,
    Intent,
}

impl OpKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Login => "login",
            Self::Session => "session",
            Self::Read => "read",
            Self::Write => "write",
            Self::Intent => "intent",
        }
    }
}

/// `stable`: served. `reserved`: named so nobody takes the name; not
/// served, and this server never calls it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpStatus {
    Stable,
    Reserved,
}

impl OpStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Stable => "stable",
            Self::Reserved => "reserved",
        }
    }
}

/// One row of `ops.v1.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OpSpec {
    pub cap: Capability,
    /// The op within its capability; may span tokens (`session.get`).
    pub op: &'static str,
    pub kind: OpKind,
    pub status: OpStatus,
    /// The call carries `Lf-Session`.
    pub session: bool,
    /// The request takes `ifRev`, and the reply carries `rev`.
    pub if_rev: bool,
    /// The request takes `after` and `limit`; the reply has `nextCursor`.
    pub paged: bool,
    /// The request type's name in the protocol package.
    pub request: &'static str,
    /// The value type's name in the protocol package.
    pub value: &'static str,
}

impl OpSpec {
    /// `<cap>.<op>`, such as `identity.session.get`.
    pub fn id(&self) -> String {
        format!("{}.{}", self.cap.as_str(), self.op)
    }

    /// The subject the server publishes: `lf.cap.<cap>.v1.<op>`. The
    /// platform's import puts `<ns>.<app>` in front of `<op>`; the
    /// server never names its own namespace.
    pub fn subject(&self) -> String {
        format!("lf.cap.{}.{PROTOCOL}.{}", self.cap.as_str(), self.op)
    }
}

const fn stable(
    cap: Capability,
    op: &'static str,
    kind: OpKind,
    request: &'static str,
    value: &'static str,
) -> OpSpec {
    let read = matches!(kind, OpKind::Read);
    OpSpec {
        cap,
        op,
        kind,
        status: OpStatus::Stable,
        session: !matches!(kind, OpKind::Login),
        if_rev: read,
        paged: false,
        request,
        value,
    }
}

const fn reserved(
    cap: Capability,
    op: &'static str,
    request: &'static str,
    value: &'static str,
) -> OpSpec {
    OpSpec {
        cap,
        op,
        kind: OpKind::Intent,
        status: OpStatus::Reserved,
        session: true,
        if_rev: false,
        paged: false,
        request,
        value,
    }
}

use Capability::{Delivery, Identity, Insight, Secrets};

pub const IDENTITY_LOGIN_BEGIN: OpSpec = stable(
    Identity,
    "login.begin",
    OpKind::Login,
    "LoginBeginRequest",
    "LoginBegin",
);
pub const IDENTITY_LOGIN_COMPLETE: OpSpec = stable(
    Identity,
    "login.complete",
    OpKind::Login,
    "LoginCompleteRequest",
    "LoginComplete",
);
pub const IDENTITY_SESSION_GET: OpSpec = stable(
    Identity,
    "session.get",
    OpKind::Session,
    "SessionGetRequest",
    "Session",
);
pub const IDENTITY_LOGOUT: OpSpec = stable(
    Identity,
    "logout",
    OpKind::Session,
    "LogoutRequest",
    "Logout",
);
pub const DELIVERY_PROJECTS: OpSpec = stable(
    Delivery,
    "projects",
    OpKind::Read,
    "ProjectsRequest",
    "Projects",
);
pub const DELIVERY_PROJECT: OpSpec = stable(
    Delivery,
    "project",
    OpKind::Read,
    "ProjectRequest",
    "Project",
);
pub const DELIVERY_DEPLOYMENTS: OpSpec = OpSpec {
    paged: true,
    ..stable(
        Delivery,
        "deployments",
        OpKind::Read,
        "DeploymentsRequest",
        "Deployments",
    )
};
pub const DELIVERY_NOTICES: OpSpec = stable(
    Delivery,
    "notices",
    OpKind::Read,
    "NoticesRequest",
    "Notices",
);
pub const INSIGHT_MONITORING: OpSpec = stable(
    Insight,
    "monitoring",
    OpKind::Read,
    "MonitoringRequest",
    "Monitoring",
);
pub const INSIGHT_ALERTS: OpSpec =
    stable(Insight, "alerts", OpKind::Read, "AlertsRequest", "Alerts");
pub const INSIGHT_TASKS: OpSpec = stable(Insight, "tasks", OpKind::Read, "TasksRequest", "Tasks");
pub const INSIGHT_HEALTH: OpSpec = stable(
    Insight,
    "health",
    OpKind::Read,
    "HealthRequest",
    "HealthReport",
);
pub const SECRETS_SET: OpSpec = stable(
    Secrets,
    "set",
    OpKind::Write,
    "SetSecretRequest",
    "SetSecret",
);
pub const SECRETS_LIST: OpSpec = stable(
    Secrets,
    "list",
    OpKind::Read,
    "ListSecretsRequest",
    "SecretList",
);

/// Every op of v1, in the order of `ops.v1.json`, the reserved intents
/// included: a test holds this list equal to the file.
pub const OPS: [OpSpec; 22] = [
    IDENTITY_LOGIN_BEGIN,
    IDENTITY_LOGIN_COMPLETE,
    IDENTITY_SESSION_GET,
    IDENTITY_LOGOUT,
    DELIVERY_PROJECTS,
    DELIVERY_PROJECT,
    DELIVERY_DEPLOYMENTS,
    DELIVERY_NOTICES,
    INSIGHT_MONITORING,
    INSIGHT_ALERTS,
    INSIGHT_TASKS,
    INSIGHT_HEALTH,
    SECRETS_SET,
    SECRETS_LIST,
    reserved(
        Identity,
        "intent.create",
        "IntentCreateRequest",
        "IntentCreate",
    ),
    reserved(
        Identity,
        "intent.status",
        "IntentStatusRequest",
        "IntentStatus",
    ),
    reserved(
        Delivery,
        "intent.create",
        "IntentCreateRequest",
        "IntentCreate",
    ),
    reserved(
        Delivery,
        "intent.status",
        "IntentStatusRequest",
        "IntentStatus",
    ),
    reserved(
        Insight,
        "intent.create",
        "IntentCreateRequest",
        "IntentCreate",
    ),
    reserved(
        Insight,
        "intent.status",
        "IntentStatusRequest",
        "IntentStatus",
    ),
    reserved(
        Secrets,
        "intent.create",
        "IntentCreateRequest",
        "IntentCreate",
    ),
    reserved(
        Secrets,
        "intent.status",
        "IntentStatusRequest",
        "IntentStatus",
    ),
];
