//! The axum router: the API's routes, and the embedded UI as the fallback.
//!
//! The state is `Arc<H>`: the host, in the kit's `Send` shape, so every
//! handler's future is `Send`. The router is built per request; a fresh
//! instance may serve each one anyway.

use std::convert::Infallible;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::MatchedPath;
use axum::http::Request;
use axum::middleware::{self, Next};
use axum::response::Response;
use tower_service::Service;

use super::{csrf, routes, static_files};
use crate::Ambient;
use crate::assets::Asset;
use crate::kit::Host;

/// The routes. `/api/v1/…` and `/auth/…` join here; whatever matches none
/// goes to the static files. The CSRF middleware runs before every route
/// and the fallback.
pub fn router<H: Host + Ambient>(host: Arc<H>, assets: &'static [Asset]) -> Router {
    Router::new()
        .merge(routes::auth::routes::<H>())
        .merge(routes::read::<H>())
        .merge(routes::offen::routes::<H>())
        .merge(routes::chat::routes::<H>())
        .merge(routes::pulse::routes::<H>())
        .merge(routes::secrets::routes::<H>())
        .fallback(
            move |request: Request<Body>| async move { static_files::serve(assets, &request) },
        )
        .layer(middleware::from_fn(csrf::guard))
        .layer(middleware::from_fn(remember_route))
        .with_state(host)
}

/// Calls the router as a `tower_service::Service`; its error is
/// `Infallible`.
pub async fn call(mut router: Router, request: Request<Body>) -> Response {
    let result: Result<Response, Infallible> = router.call(request).await;
    match result {
        Ok(response) => response,
        Err(never) => match never {},
    }
}

/// Copies the matched route's template onto the response, for the log
/// line. The fallback has none.
async fn remember_route(request: Request<Body>, next: Next) -> Response {
    let route = request.extensions().get::<MatchedPath>().cloned();
    let mut response = next.run(request).await;
    if let Some(route) = route {
        response.extensions_mut().insert(route);
    }
    response
}
