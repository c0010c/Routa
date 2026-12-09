//! Start either host with the lifecycle handle and controller used by the runtime and Applier.
use super::{random_secret, ApiFor};
use crate::config_gen::empty_config;
use crate::core::api::MihomoApi;
use crate::core::managed::{CoreChannel, ManagedCore};
use crate::core::process::{CoreHandleLike, CoreLauncher};
use async_trait::async_trait;
use std::{path::Path, sync::Arc};

pub(super) struct StartedCore {
    pub handle: Box<dyn CoreHandleLike + Send>,
    pub secret: String,
    pub managed: Option<ManagedCore>,
}

impl StartedCore {
    /// Construct the controller only after the runtime verifies the listening PID.
    pub fn controller(&self, port: u16, api_for: &ApiFor) -> Arc<dyn MihomoApi> {
        match &self.managed {
            Some(core) => Arc::new(core.clone()),
            None => api_for(port, self.secret.clone()),
        }
    }
}

#[async_trait]
pub(super) trait CoreHost {
    async fn start(&self, port: u16, config: &Path) -> Result<StartedCore, String>;
}

pub(super) struct LocalCoreHost {
    pub launcher: Arc<dyn CoreLauncher>,
}

#[async_trait]
impl CoreHost for LocalCoreHost {
    async fn start(&self, port: u16, config: &Path) -> Result<StartedCore, String> {
        let secret = random_secret();
        std::fs::write(config, empty_config(port, &secret))
            .map_err(|e| format!("failed to write mihomo config: {e}"))?;
        let handle = self.launcher.launch(config).await.map_err(|e| format!("failed to start mihomo: {e}"))?;
        Ok(StartedCore { handle, secret, managed: None })
    }
}

pub(super) struct ServiceCoreHost(pub Arc<dyn CoreChannel>);

#[async_trait]
impl CoreHost for ServiceCoreHost {
    async fn start(&self, port: u16, _config: &Path) -> Result<StartedCore, String> {
        let core = ManagedCore::start(self.0.clone(), port).await?;
        Ok(StartedCore {
            handle: Box::new(core.clone()),
            managed: Some(core),
            secret: String::new(),
        })
    }
}
