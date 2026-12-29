//! `mcps_list`: which of Yerminal's MCP servers each agent tool has. Read only: connecting and
//! removing are the page's alone and have no method here.

use serde_json::Value;

use super::{BridgeError, MethodRegistry, MethodResult};
use crate::mcps::{commands::checking, listing, Env};

pub const MCPS_LIST: &str = "mcps_list";

pub fn register<C: Clone + Send + Sync + 'static>(registry: &mut MethodRegistry<C>) {
    registry.register(MCPS_LIST, |_: C, _: Value| answer(checking(), Env::current));
}

pub(crate) async fn answer(
    checking: bool,
    env: impl FnOnce() -> Env + Send + 'static,
) -> MethodResult {
    tokio::task::spawn_blocking(move || serde_json::to_value(listing(checking, env)))
        .await
        .map_err(|_| BridgeError::internal("Checking MCPs failed"))?
        .map_err(|_| BridgeError::internal("Checking MCPs failed"))
}
