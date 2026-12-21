use std::{
    collections::BTreeMap,
    sync::Arc,
    time::{Duration, Instant},
};

use verre_agent_api::{process::Process, WireLog};
use verre_proto::{rpc::AgentOptionsResult, ConfigOption};

use super::Registry;
use crate::home::Home;

#[derive(serde::Deserialize)]
pub(super) struct Catalog {
    model: ConfigOption,
    reasoning: BTreeMap<String, ConfigOption>,
}

impl Catalog {
    fn options(&self, selected: Option<&str>) -> AgentOptionsResult {
        let mut model = self.model.clone();
        if let Some(value) = selected.filter(|v| model.choices.iter().any(|c| c.value == *v)) {
            model.current_value = value.to_owned();
        }
        let effort = self.reasoning.get(&model.current_value);
        let mut options = vec![model];
        options.extend(effort.cloned());
        AgentOptionsResult {
            options,
            commands: Vec::new(),
            needs_session: false,
        }
    }
}

impl Registry {
    // A registry belongs to one agent configuration. Share one short-lived read
    // across folders and model changes without persisting speculative session data.
    pub(crate) async fn dsh_options(
        &self,
        home: &Home,
        selected: Option<&str>,
    ) -> Option<AgentOptionsResult> {
        let mut cache = self.dsh_catalog.lock().await;
        if let Some((time, catalog)) = cache.as_ref() {
            if time.elapsed() < Duration::from_secs(600) {
                return Some(catalog.options(selected));
            }
        }
        let catalog = self.read_dsh_catalog(home).await?;
        let options = catalog.options(selected);
        *cache = Some((Instant::now(), catalog));
        Some(options)
    }

    async fn read_dsh_catalog(&self, home: &Home) -> Option<Catalog> {
        let settings = home.settings();
        let config = settings.agents.get("deepseek");
        if settings.custom_acp_agents.iter().any(|a| a.id == "deepseek")
            || config.is_some_and(|c| !c.extra_args.is_empty())
        {
            return None;
        }
        let profile = self.history_paths.get("deepseek")?.first()?;
        let binary = super::binary_override(config)
            .map(super::resolve_binary)
            .or_else(|| super::detection::acp("dsh"))?;
        let bin = binary.parent()?;
        let package = bin.join("node_modules/@deepseek-ai/dsh/package.json");
        let node = bin.join(if cfg!(windows) { "node.exe" } else { "node" });
        if !profile.is_absolute() || !bin.is_absolute() || !package.is_file() || !node.is_file() {
            return None;
        }

        let scratch = tempfile::tempdir_in(home.root()).ok()?;
        let mut spec = super::launch_spec(node, config);
        spec.cwd = Some(bin.to_owned());
        spec.env.insert("DSH_HOME".into(), scratch.path().into());
        spec.args.extend([
            "-e".into(),
            include_str!("dsh_options.cjs").into(),
            package.into_os_string(),
            profile.as_os_str().into(),
        ]);
        let (process, mut output) = Process::spawn(spec, Arc::new(WireLog::new(0))).ok()?;
        let read = async {
            let mut result = None;
            while let Some(Ok(line)) = output.recv().await {
                if let Some(raw) = line.strip_prefix("VERRE_DSH_OPTIONS ") {
                    result = serde_json::from_str(raw).ok();
                }
            }
            if !process.wait().await.ok()?.success() {
                return None;
            }
            result
        };
        match tokio::time::timeout(Duration::from_secs(8), read).await {
            Ok(result) => result,
            Err(_) => {
                let _ = process.kill().await;
                None
            }
        }
    }
}
