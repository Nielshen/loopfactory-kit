//! `delivery`: projects, their environments and what runs there, the
//! deploy history and the platform's notices. Every op is a read: it takes
//! `ifRev` and answers a `rev`.

use std::future::Future;

use serde::{Deserialize, Serialize};

use super::wire::{
    ActorRef, Check, DELIVERY_DEPLOYMENTS, DELIVERY_NOTICES, DELIVERY_PROJECT, DELIVERY_PROJECTS,
    Health, Link, Problem, Read, ReadRequest, Timestamp, check_all, is_https, require,
};
use super::{Clock, Platform, PlatformError};
use crate::kit::Host;

/// The `delivery` capability, in the kit's `Send` shape.
pub trait Delivery: Send + Sync + 'static {
    /// The organisation's projects with their environments.
    fn projects(
        &self,
        request: &ReadRequest,
    ) -> impl Future<Output = Result<Read<Projects>, PlatformError>> + Send;

    /// One project; `not-found` for one the caller cannot see.
    fn project(
        &self,
        request: &ProjectRequest,
    ) -> impl Future<Output = Result<Read<Project>, PlatformError>> + Send;

    /// Deploy history, newest first, by cursor.
    fn deployments(
        &self,
        request: &DeploymentsRequest,
    ) -> impl Future<Output = Result<Read<Deployments>, PlatformError>> + Send;

    /// The platform's status and maintenance notices.
    fn notices(
        &self,
        request: &ReadRequest,
    ) -> impl Future<Output = Result<Read<Notices>, PlatformError>> + Send;
}

impl<H: Host + Clock> Delivery for Platform<H> {
    async fn projects(&self, request: &ReadRequest) -> Result<Read<Projects>, PlatformError> {
        self.read(&DELIVERY_PROJECTS, request).await
    }

    async fn project(&self, request: &ProjectRequest) -> Result<Read<Project>, PlatformError> {
        self.read(&DELIVERY_PROJECT, request).await
    }

    async fn deployments(
        &self,
        request: &DeploymentsRequest,
    ) -> Result<Read<Deployments>, PlatformError> {
        self.read(&DELIVERY_DEPLOYMENTS, request).await
    }

    async fn notices(&self, request: &ReadRequest) -> Result<Read<Notices>, PlatformError> {
        self.read(&DELIVERY_NOTICES, request).await
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub enum ProjectKind {
    App,
    Platform,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub enum EnvironmentKind {
    Sandbox,
    Dev,
    Prod,
}

/// What runs in an environment: the image, and the commit it was built
/// from when the image says so.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Version {
    /// `sha256:` and 64 hex digits.
    pub digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Branch, or a release tag.
    #[serde(default, rename = "ref", skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
}

/// What a static website serves: the files of one release. It has no image
/// and no replicas.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Site {
    pub commit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Branch, or a release tag.
    #[serde(default, rename = "ref", skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
}

/// The workload's state, masked: never the cluster's own message text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct WorkloadStatus {
    pub ready: bool,
    /// A kebab-case reason code of an open list, such as `asleep`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Environment {
    /// Unique within its project: `dev`, `prod`, or a sandbox's name.
    pub name: String,
    pub kind: EnvironmentKind,
    pub health: Health,
    pub status: WorkloadStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<Version>,
    /// A static website's release; `version` is then absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<Site>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deployed_at: Option<Timestamp>,
    /// Commits on dev that this environment does not run yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub behind_dev: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Sandboxes end by themselves.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<Timestamp>,
}

impl Check for Environment {
    fn check(&self) -> Result<(), Problem> {
        require(self.url.as_deref().is_none_or(is_https), "url")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Project {
    pub id: String,
    pub kind: ProjectKind,
    pub name: String,
    pub health: Health,
    /// In any order; screens order them Sandboxen, dev, prod.
    pub environments: Vec<Environment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub links: Option<Vec<Link>>,
}

impl Check for Project {
    fn check(&self) -> Result<(), Problem> {
        check_all("environments", &self.environments)?;
        check_all("links", self.links.as_deref().unwrap_or_default())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Projects {
    pub items: Vec<Project>,
}

impl Check for Projects {
    fn check(&self) -> Result<(), Problem> {
        check_all("items", &self.items)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct ProjectRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub if_rev: Option<String>,
    pub project: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct DeploymentsRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub if_rev: Option<String>,
    /// One project; all projects without it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    /// An environment name; needs `project`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<String>,
    /// Only deployments at or after this time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<Timestamp>,
    /// The `nextCursor` of the previous page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    /// [`PAGE_DEFAULT_LIMIT`](super::wire::PAGE_DEFAULT_LIMIT) by default,
    /// [`PAGE_MAX_LIMIT`](super::wire::PAGE_MAX_LIMIT) at most.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub enum DeploymentOutcome {
    Succeeded,
    Failed,
    Progressing,
    RolledBack,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Deployment {
    pub id: String,
    pub project: String,
    pub env: String,
    pub at: Timestamp,
    pub outcome: DeploymentOutcome,
    pub version: Version,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<ActorRef>,
}

/// Newest first. `next_cursor` is absent on the last page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Deployments {
    pub items: Vec<Deployment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

impl Check for Deployments {
    fn check(&self) -> Result<(), Problem> {
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub enum NoticeTone {
    Info,
    Warn,
    Bad,
}

/// A status or maintenance notice of the platform.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Notice {
    pub id: String,
    pub tone: NoticeTone,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub starts_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ends_at: Option<Timestamp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<Link>,
}

impl Check for Notice {
    fn check(&self) -> Result<(), Problem> {
        self.link
            .as_ref()
            .map_or(Ok(()), Check::check)
            .map_err(|p| Problem(format!("link.{}", p.0)))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(missing_docs, reason = "a wire type of ops.v1.json, documented there")]
pub struct Notices {
    pub items: Vec<Notice>,
}

impl Check for Notices {
    fn check(&self) -> Result<(), Problem> {
        check_all("items", &self.items)
    }
}
