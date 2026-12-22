use std::{
    collections::BTreeMap,
    path::Path,
    sync::{
        atomic::{AtomicI64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use crate::{bad_request, home, now, Core};
use chrono::{Datelike, Local, NaiveDate, NaiveTime, TimeZone, Weekday};
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;
use verre_agent_api::Result;
use verre_proto::{
    rpc::{NotifyParams, ServerEvent, ThreadStartParams},
    ContentBlock, ThreadStatus,
};

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Once,
    Daily,
    Weekdays,
    Weekly,
    Interval,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Spec {
    id: String,
    name: String,
    agent_id: String,
    cwd: String,
    prompt: String,
    model: String,
    effort: String,
    kind: Kind,
    date: String,
    time: String,
    weekday: u8,
    minutes: u32,
}

impl Spec {
    fn validate(&self) -> Result<()> {
        if !matches!(self.agent_id.as_str(), "codex" | "deepseek")
            || self.name.trim().is_empty()
            || self.prompt.trim().is_empty()
            || !Path::new(&self.cwd).is_absolute()
            || self.weekday > 6
            || !(1..=525600).contains(&self.minutes)
            || self.id.is_empty()
            || self.id.len() > 80
        {
            return Err(bad_request("Invalid schedule"));
        }
        crate::files::directory(Path::new(&self.cwd))?;
        Ok(())
    }

    fn next(&self, after: i64) -> Result<Option<i64>> {
        if self.kind == Kind::Interval {
            return Ok(Some(after + i64::from(self.minutes) * 60000));
        }
        let time = NaiveTime::parse_from_str(&self.time, "%H:%M")
            .map_err(|_| bad_request("Invalid time"))?;
        let mut day = if self.kind == Kind::Once {
            NaiveDate::parse_from_str(&self.date, "%Y-%m-%d")
                .map_err(|_| bad_request("Invalid date"))?
        } else {
            Local.timestamp_millis_opt(after).unwrap().date_naive()
        };
        for _ in 0..15 {
            let matches = match self.kind {
                Kind::Weekdays => !matches!(day.weekday(), Weekday::Sat | Weekday::Sun),
                Kind::Weekly => day.weekday().num_days_from_sunday() == u32::from(self.weekday),
                _ => true,
            };
            if matches {
                if let Some(at) = Local.from_local_datetime(&day.and_time(time)).earliest() {
                    if at.timestamp_millis() > after {
                        return Ok(Some(at.timestamp_millis()));
                    }
                }
            }
            if self.kind == Kind::Once {
                return Ok(None);
            }
            day = day.succ_opt().ok_or_else(|| bad_request("Invalid date"))?;
        }
        Err(bad_request("Invalid schedule"))
    }

    fn params(&self) -> ThreadStartParams {
        let mut options = BTreeMap::new();
        if !self.model.is_empty() {
            options.insert("model".into(), self.model.clone());
        }
        if !self.effort.is_empty() {
            let key = if self.agent_id == "codex" {
                "effort"
            } else {
                "reasoning_effort"
            };
            options.insert(key.into(), self.effort.clone());
        }
        ThreadStartParams {
            agent_id: self.agent_id.clone(),
            cwd: self.cwd.clone(),
            content: vec![ContentBlock::Text {
                text: self.prompt.clone(),
            }],
            options,
            client_message_id: None,
            recover_only: None,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    at: i64,
    thread_id: Option<String>,
    status: String,
    error: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Task {
    spec: Spec,
    next: Option<i64>,
    runs: Vec<Run>,
}

impl Task {
    fn busy(&self) -> bool {
        self.runs.first().is_some_and(|r| {
            matches!(
                r.status.as_str(),
                "queued" | "starting" | "running" | "awaiting_input"
            )
        })
    }
    fn enqueue(&mut self, at: i64) -> Result<()> {
        if self.busy() {
            return Err(bad_request("Task already running"));
        }
        self.runs.insert(
            0,
            Run {
                at,
                thread_id: None,
                status: "queued".into(),
                error: None,
            },
        );
        self.runs.truncate(100);
        Ok(())
    }
    fn advance(&mut self, at: i64, startup: bool) -> Result<()> {
        if let Some(due) = self.next.filter(|d| *d <= at) {
            self.next = if self.spec.kind == Kind::Interval {
                let step = i64::from(self.spec.minutes) * 60000;
                if step == 0 {
                    return Err(bad_request("Invalid schedule interval"));
                }
                Some(at + step - (at - due) % step)
            } else {
                self.spec.next(at)?
            };
            if !startup && at - due < 15000 && !self.busy() {
                self.enqueue(at)?;
            }
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(crate) enum Change {
    Create { spec: Spec },
    Edit { spec: Spec },
    Toggle { id: String, enabled: bool },
    Delete { id: String },
    Run { id: String },
}

pub(crate) struct Scheduler {
    tasks: Mutex<Result<Vec<Task>>>,
    wake: Notify,
    deadline: AtomicI64,
}

impl Scheduler {
    pub(crate) fn load(root: &Path) -> Self {
        let path = root.join("schedules.json");
        let tasks = (|| {
            let mut tasks: Vec<Task> = home::read(&path)?.unwrap_or_default();
            let at = now();
            let mut dirty = false;
            for t in &mut tasks {
                if t.busy() {
                    t.runs[0].status = "interrupted".into();
                    dirty = true;
                }
                if t.next.is_some_and(|d| d <= at) {
                    t.advance(at, true)?;
                    dirty = true;
                }
            }
            if dirty {
                home::write(&path, &tasks)?;
            }
            Ok(tasks)
        })();
        Self {
            tasks: Mutex::new(tasks),
            wake: Notify::new(),
            deadline: AtomicI64::new(i64::MAX),
        }
    }

    pub(crate) fn list(&self) -> Result<Vec<Task>> {
        self.tasks.lock().unwrap().clone()
    }

    // A suspended Windows timer can lag wall time. Reuse existing maintenance ticks.
    pub(crate) fn check_clock(&self) {
        let due = self.deadline.load(Ordering::Relaxed);
        if due != i64::MAX && due <= now() {
            self.wake.notify_one();
        }
    }
}

impl Core {
    fn update_tasks(&self, change: impl FnOnce(&mut Vec<Task>) -> Result<bool>) -> Result<()> {
        let mut guard = self.schedules.tasks.lock().unwrap();
        let mut tasks = guard.clone()?;
        if !change(&mut tasks)? {
            return Ok(());
        }
        if let Err(error) = home::write(&self.home.root().join("schedules.json"), &tasks) {
            // Stop dispatching if we cannot prove the reservation reached disk.
            *guard = Err(error.clone());
            drop(guard);
            self.publish(ServerEvent::SchedulesChanged {});
            self.schedules.wake.notify_one();
            return Err(error);
        }
        *guard = Ok(tasks);
        drop(guard);
        self.publish(ServerEvent::SchedulesChanged {});
        Ok(())
    }

    pub(crate) fn change_schedule(&self, change: Change) -> Result<()> {
        self.update_tasks(|tasks| {
            let at = now();
            let future = |s: &Spec| {
                s.next(at)?
                    .ok_or_else(|| bad_request("Choose a future time"))
            };
            let id = match &change {
                Change::Create { spec } | Change::Edit { spec } => &spec.id,
                Change::Toggle { id, .. } | Change::Run { id } | Change::Delete { id } => id,
            };
            let index = tasks.iter().position(|t| t.spec.id == *id);
            if let Change::Create { spec } = change {
                spec.validate()?;
                if index.is_some() {
                    return Err(bad_request("Duplicate schedule"));
                }
                tasks.push(Task {
                    next: Some(future(&spec)?),
                    spec,
                    runs: vec![],
                });
                return Ok(true);
            }
            let i = index.ok_or_else(|| bad_request("Unknown schedule"))?;
            let task = &mut tasks[i];
            match change {
                Change::Run { .. } => task.enqueue(at)?,
                Change::Toggle { enabled, .. } => {
                    task.next = if enabled {
                        Some(future(&task.spec)?)
                    } else {
                        None
                    }
                }
                _ if task.busy() => return Err(bad_request("Task already running")),
                Change::Edit { spec } => {
                    spec.validate()?;
                    if task.next.is_some() {
                        task.next = Some(future(&spec)?);
                    }
                    task.spec = spec;
                }
                Change::Delete { .. } => {
                    tasks.remove(i);
                }
                Change::Create { .. } => unreachable!(),
            }
            Ok(true)
        })?;
        self.schedules.wake.notify_one();
        Ok(())
    }

    pub(crate) async fn schedule_worker(self: Arc<Self>) {
        let mut launches = tokio::task::JoinSet::new();
        loop {
            let mut pending = vec![];
            let mut due = i64::MAX;
            let result = self.update_tasks(|tasks| {
                let at = now();
                let mut dirty = false;
                for t in tasks {
                    if t.next.is_some_and(|d| d <= at) {
                        t.advance(at, false)?;
                        dirty = true;
                    }
                    if let Some(d) = t.next {
                        due = due.min(d);
                    }
                    if !t.busy() {
                        continue;
                    }
                    let r = &mut t.runs[0];
                    if r.status == "queued" {
                        r.status = "starting".into();
                        pending.push(t.spec.clone());
                        dirty = true;
                    } else if let Some(id) = &r.thread_id {
                        let status = match self.sessions.get(id).map(|s| s.summary().status) {
                            Some(ThreadStatus::Running) => "running",
                            Some(ThreadStatus::AwaitingInput) => "awaiting_input",
                            Some(ThreadStatus::Idle) => "completed",
                            Some(ThreadStatus::Error) => "failed",
                            None => "interrupted",
                        };
                        if status != r.status {
                            r.status = status.into();
                            dirty = true;
                        }
                        if t.busy() {
                            due = due.min(at + 5000);
                        }
                    }
                }
                Ok(dirty)
            });
            if let Err(e) = result {
                self.home.log(&format!("Schedule unavailable: {e}"));
                self.schedules.deadline.store(i64::MAX, Ordering::Relaxed);
                self.schedules.wake.notified().await;
                continue;
            }
            // Persist the reservation before invoking an agent, never replay it on restart.
            for spec in pending {
                let core = self.clone();
                launches.spawn(async move {
                    let started = match spec.validate() {
                        Ok(()) => core.start(spec.params()).await,
                        Err(error) => Err(error),
                    };
                    if let Some(error) = started
                        .as_ref()
                        .err()
                        .filter(|_| core.home.settings().notifications.on_error)
                    {
                        core.notify(NotifyParams {
                            title: spec.name.clone(),
                            body: error.message.chars().take(180).collect(),
                            thread_id: None,
                        });
                    }
                    let saved = core.update_tasks(|tasks| {
                        let t = tasks
                            .iter_mut()
                            .find(|t| t.spec.id == spec.id)
                            .ok_or_else(|| bad_request("Unknown schedule"))?;
                        let r = &mut t.runs[0];
                        match started {
                            Ok((summary, _)) => {
                                r.thread_id = Some(summary.id);
                                r.status = "running".into();
                            }
                            Err(e) => {
                                r.status = "failed".into();
                                r.error = Some(e.message);
                            }
                        }
                        Ok(true)
                    });
                    if let Err(e) = saved {
                        core.home.log(&format!("Cannot save schedule result: {e}"));
                    }
                });
            }
            self.schedules.deadline.store(due, Ordering::Relaxed);
            tokio::select! {
                _=self.schedules.wake.notified()=>{},
                _=tokio::time::sleep(Duration::from_millis(due.saturating_sub(now()).max(0) as u64)),if due!=i64::MAX=>{},
                result=launches.join_next(),if !launches.is_empty()=>{if let Some(Err(e))=result{self.home.log(&format!("Scheduled start failed: {e}"));}}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn date(day: u32) -> i64 {
        Local
            .with_ymd_and_hms(2026, 12, day, 9, 0, 0)
            .earliest()
            .unwrap()
            .timestamp_millis()
    }

    fn task(kind: Kind) -> Task {
        Task {
            spec: Spec {
                id: "t".into(),
                name: "Check".into(),
                agent_id: "codex".into(),
                cwd: "".into(),
                prompt: "literal prompt".into(),
                model: String::new(),
                effort: String::new(),
                kind,
                date: "2026-12-21".into(),
                time: "09:00".into(),
                weekday: 1,
                minutes: 10,
            },
            next: Some(date(21)),
            runs: vec![],
        }
    }

    #[test]
    fn calendar_uses_local_time_and_exclusive_deadlines() {
        assert_eq!(
            task(Kind::Daily).spec.next(date(18)).unwrap(),
            Some(date(19))
        );
        assert_eq!(
            task(Kind::Weekdays).spec.next(date(18)).unwrap(),
            Some(date(21))
        );
        assert_eq!(
            task(Kind::Weekly).spec.next(date(21)).unwrap(),
            Some(date(28))
        );
        let mut once = task(Kind::Once);
        once.advance(date(21), false).unwrap();
        assert!(once.next.is_none() && once.busy());
        assert!(once.enqueue(date(22)).is_err());
    }

    #[test]
    fn no_catchup_and_no_overlapping_turns() {
        let mut t = task(Kind::Interval);
        let at = date(21);
        t.advance(at + 21 * 60000, false).unwrap();
        assert_eq!(t.next, Some(at + 30 * 60000));
        assert!(t.runs.is_empty());
        t.advance(at + 30 * 60000, false).unwrap();
        t.runs[0].status = "awaiting_input".into();
        t.advance(at + 40 * 60000, false).unwrap();
        assert_eq!(t.runs.len(), 1);
        assert_eq!(t.next, Some(at + 50 * 60000));
    }

    #[cfg(windows)]
    #[test]
    fn transient_reader_does_not_lose_a_reservation() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("schedules.json");
        home::write(&path, &vec![task(Kind::Daily)]).unwrap();
        let handle = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(90));
            drop(handle);
        });
        let mut t = task(Kind::Daily);
        t.enqueue(100).unwrap();
        home::write(&path, &vec![t]).unwrap();
        release.join().unwrap();
        let saved: Vec<Task> = home::read(&path).unwrap().unwrap();
        assert_eq!(saved[0].runs.len(), 1);
        assert_eq!(saved[0].runs[0].at, 100);
    }

    #[test]
    fn restart_skips_missed_occurrences_and_never_replays_claims() {
        let dir = tempfile::tempdir().unwrap();
        let mut t = task(Kind::Once);
        t.next = Some(1);
        t.enqueue(1).unwrap();
        home::write(&dir.path().join("schedules.json"), &vec![t]).unwrap();
        let tasks = Scheduler::load(dir.path()).list().unwrap();
        assert_eq!(tasks[0].next, None);
        assert_eq!(tasks[0].runs[0].status, "interrupted");
        assert!(!tasks[0].busy());
    }

    #[test]
    fn agent_options_only_include_explicit_selections() {
        let mut spec = task(Kind::Daily).spec;
        assert!(spec.params().options.is_empty());
        spec.model = "selected".into();
        spec.effort = "high".into();
        assert_eq!(spec.params().options["effort"], "high");
        spec.agent_id = "deepseek".into();
        let params = spec.params();
        assert_eq!(params.options.len(), 2);
        assert_eq!(params.options["reasoning_effort"], "high");
        assert_eq!(params.options["model"], "selected");
        assert!(matches!(&params.content[0],ContentBlock::Text{text} if text=="literal prompt"));
    }
}
