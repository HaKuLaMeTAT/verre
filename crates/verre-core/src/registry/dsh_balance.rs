use std::{
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

use verre_agent_api::{
    process::{Process, SpawnSpec},
    Result, WireLog,
};
use verre_proto::rpc::DshBalance;

use crate::{internal, Core};

#[derive(Default)]
pub(crate) struct BalanceCache {
    last: Option<(std::sync::Weak<super::Registry>, Instant, DshBalance)>,
}

impl Core {
    pub(crate) async fn dsh_balance(&self) -> Result<DshBalance> {
        let mut cache = self.dsh_balance.lock().await;
        let registry = self.registry();
        let unavailable = || internal("DSH balance card unavailable");
        let settings = self.home.settings();
        let config = settings.agents.get("deepseek");
        if config.is_some_and(|c| !c.enabled)
            || settings.custom_acp_agents.iter().any(|a| a.id == "deepseek")
        {
            return Err(unavailable());
        }
        if let Some((owner, time, balance)) = &cache.last {
            if owner.ptr_eq(&Arc::downgrade(&registry)) && time.elapsed() < Duration::from_secs(60) {
                return Ok(balance.clone());
            }
        }
        cache.last = None;
        let home = registry.history_paths.get("deepseek").and_then(|p| p.first())
            .filter(|p| p.is_absolute()).ok_or_else(unavailable)?;
        let binary = super::binary_override(config).map(super::resolve_binary)
            .or_else(|| super::detection::acp("dsh")).ok_or_else(unavailable)?;
        let bin = binary.parent().filter(|p| p.is_absolute()).ok_or_else(unavailable)?;
        let package = bin.join("node_modules/@deepseek-ai/dsh/package.json");
        let node = bin.join(if cfg!(windows) { "node.exe" } else { "node" });
        if !package.is_file() || !node.is_file()
            || !home.join("profiles/web/node_modules/dsh-plugin-balance-card/package.json").is_file()
        {
            return Err(unavailable());
        }

        // Use DSH's installed web card and credential service. Keep its scratch stats
        // separate from the real profile. Only accept the card's projected fields.
        let scratch = tempfile::tempdir_in(self.home.root()).map_err(|_| unavailable())?;
        let mut spec = SpawnSpec::new(node);
        spec.cwd = Some(PathBuf::from(bin));
        spec.env.insert("DSH_HOME".into(), scratch.path().into());
        spec.args.extend([
            "-e".into(), include_str!("dsh_balance.cjs").into(),
            package.into_os_string(), home.as_os_str().into(),
        ]);
        let (process, mut output) = Process::spawn(spec, Arc::new(WireLog::new(0)))
            .map_err(|_| unavailable())?;
        let value = tokio::time::timeout(Duration::from_secs(20), async {
            while let Some(Ok(line)) = output.recv().await {
                if let Some(raw) = line.strip_prefix("VERRE_BALANCE ") {
                    return serde_json::from_str::<DshBalance>(raw).ok();
                }
            }
            None
        }).await;
        let _ = process.kill().await;
        let balance = value.ok().flatten().ok_or_else(unavailable)?;
        if !Arc::ptr_eq(&registry, &self.registry()) {
            return Err(unavailable());
        }
        cache.last = Some((Arc::downgrade(&registry), Instant::now(), balance.clone()));
        Ok(balance)
    }
}
