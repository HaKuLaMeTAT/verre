import { Clock3Icon, PauseIcon, PlayIcon, PlusIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { client } from "~/api/client";
import type { Schedule, ScheduleChange, ScheduleSpec } from "~/api/protocol";
import type { ConfigOption, ThreadSummary } from "~/api/types";
import { useT } from "~/i18n";
import { randomId } from "~/lib/utils";
import { actions, useStore } from "~/state/store";
import { errorMessage } from "~/state/toast";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle, Tip } from "./ui/overlay";

export function useSchedules(connected: boolean) {
  const [tasks, setTasks] = useState<Schedule[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!connected) return;
    let generation = 0;
    const refresh = async () => {
      const n = ++generation;
      try {
        const result = await client().request("schedules.list", {});
        if (generation === n) {
          setTasks(result);
          setError("");
        }
      } catch (e) {
        if (generation === n) setError(errorMessage(e));
      }
    };
    const stop = client().onEvent((e) => {
      if (e.event === "schedules.changed" || e.event === "app.resync") void refresh();
    });
    void refresh();
    return () => { generation++; stop(); };
  }, [connected]);
  const hidden = useMemo(() => new Set(tasks.flatMap((task) => [task.spec.mode === "reuse" ? task.spec.target : null, ...task.runs.filter((r) => !r.external).map((r) => r.threadId)])), [tasks]);
  return { tasks, hidden, error };
}

const field = "mt-1 block w-full min-w-0 rounded-lg border bg-background px-2.5 py-2 text-sm text-foreground focus:ring-2 focus:ring-ring";
const kinds = ["once", "daily", "weekdays", "weekly", "interval"] as const;
const dayName = (day: number) => new Date(2023, 0, 1 + day).toLocaleDateString(undefined, { weekday: "short" });
const stamp = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });

function createSpec(): ScheduleSpec {
  const d = new Date(Date.now() + 3600000);
  return {
    id: randomId(), mode: "new", target: null, name: "", prompt: "", cwd: "", agentId: "codex", model: "", effort: "",
    kind: "daily", weekday: d.getDay(), minutes: 60, time: "09:00",
    date: new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10),
  };
}

function Editor({ initial, busy, save, cancel }: {
  initial: ScheduleSpec; busy: boolean; save: (spec: ScheduleSpec) => void; cancel: () => void;
}) {
  const t = useT();
  const projects = useStore((s) => s.projects);
  const [s, set] = useState(initial);
  const [targets, setTargets] = useState<ThreadSummary[]>([]);
  const [query, setQuery] = useState("");
  const existing = s.mode === "existing";
  const bound = s.mode === "reuse" && !!s.target;
  const [options, setOptions] = useState<ConfigOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const update = (patch: Partial<ScheduleSpec>) => set((old) => ({ ...old, ...patch }));
  useEffect(() => {
    let current = true;
    setOptions([]);
    setError("");
    setLoading(false);
    if (existing) {
      setLoading(true);
      setTargets([]);
      const load = async () => {
        let cursor: string | undefined;
        const results: ThreadSummary[] = [];
        do {
          const page = await client().request("threads.list", { agentIds: ["codex", "deepseek"], limit: 500, cursor });
          if (!current) return;
          results.push(...page.threads.filter((v) => v.cwd && v.resumable && !v.internal && !v.archived && !v.parent));
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
        setTargets(results);
      };
      void load().catch((e) => { if (current) setError(errorMessage(e)); })
        .finally(() => { if (current) setLoading(false); });
      return () => { current = false; };
    }
    if (bound || !s.cwd.trim()) return;
    const timer = setTimeout(() => {
      setLoading(true);
      client().request("agents.options", {
        agentId: s.agentId, cwd: s.cwd.trim(), selected: s.model ? { model: s.model } : {},
      }).then((r) => {
        if (current) setOptions(r.options);
      }).catch((e) => {
        if (current) setError(errorMessage(e));
      }).finally(() => { if (current) setLoading(false); });
    }, 400);
    return () => { current = false; clearTimeout(timer); };
  }, [existing, bound, s.agentId, s.cwd, s.model]);
  const option = (key: "model" | "effort") => {
    const choices = options.find((o) => o.category === (key === "model" ? "model" : "thought_level"))?.choices ?? [];
    return <label>{t(`schedule.${key}`)}
      <select className={field} value={s[key]} onChange={(e) => update(key === "model" ? { model: e.target.value, effort: "" } : { effort: e.target.value })}>
        <option value="">{t("schedule.default")}</option>
        {s[key] && !choices.some((c) => c.value === s[key]) && <option value={s[key]}>{s[key]}</option>}
        {choices.filter((c) => !c.danger).map((c) => <option key={c.value} value={c.value}>{c.name}</option>)}
      </select>
    </label>;
  };
  const past = s.kind === "once" && new Date(s.date + "T" + s.time).getTime() <= Date.now();
  return <form className="grid gap-4 text-sm" onSubmit={(e) => {
    e.preventDefault();
    if (!past) save({ ...s, name: s.name.trim(), cwd: s.cwd.trim() });
  }}>
    <label>{t("schedule.name")}<input className={field} autoFocus required value={s.name} onChange={(e) => update({ name: e.target.value })} /></label>
    <label>{t("schedule.prompt")}<textarea className={field} required rows={4} value={s.prompt} onChange={(e) => update({ prompt: e.target.value })} /></label>
    <label>{t("schedule.mode")}
      <select className={field} value={s.mode} onChange={(e) => {
        const mode = e.target.value as ScheduleSpec["mode"];
        setQuery("");
        if (mode === initial.mode) {
          const { target, cwd, agentId, model, effort } = initial;
          update({ mode, target, cwd, agentId, model, effort });
        } else {
          update({ mode, target: null, ...(mode === "existing" ? { cwd: "", model: "", effort: "" } : {}) });
        }
      }}>
        {(["new", "reuse", "existing"] as const).map((mode) =>
          <option key={mode} value={mode}>{t(`schedule.mode.${mode}`)}</option>)}
      </select>
    </label>
    {existing && <div className="grid gap-2">
      <input className={field} type="search" aria-label={t("schedule.find")} placeholder={t("schedule.find")} value={query} onChange={(e) => setQuery(e.target.value)} />
      <label>{t("schedule.target")}
        <select className={field} required value={s.target ?? ""} onChange={(e) => {
          const v = targets.find((item) => item.id === e.target.value);
          if (v?.cwd && (v.agentId === "codex" || v.agentId === "deepseek")) {
            update({ target: v.id, agentId: v.agentId, cwd: v.cwd, model: "", effort: "" });
          } else update({ target: null, cwd: "" });
        }}>
          <option value="">{t("schedule.choose")}</option>
          {targets.filter((v) => v.id === s.target || [v.title, v.cwd, v.id].join(" ").toLowerCase().includes(query.trim().toLowerCase())).map((v) =>
            <option key={v.id} value={v.id}>{v.title} · {v.agentId === "codex" ? "Codex" : "DSH"} · {v.cwd} · {v.id.slice(-8)}</option>)}
        </select>
      </label>
      {s.target && !loading && !targets.some((v) => v.id === s.target) && <p className="text-destructive">{t("schedule.missing")}</p>}
    </div>}
    {existing || bound ? <div className="rounded-lg bg-muted p-3 text-xs">
      <p className="break-all">{s.target && [s.agentId === "codex" ? "Codex" : "DSH", s.cwd, s.target].join(" · ")}</p>
      {t("schedule.inherit")}
    </div> : <>
    <label>{t("schedule.cwd")}
      <input className={field} list="schedule-folders" required value={s.cwd} onChange={(e) => update({ cwd: e.target.value })} />
      <datalist id="schedule-folders">{projects.filter((p) => p.exists && !p.hidden).map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}</datalist>
    </label>
    <div className="grid gap-3 sm:grid-cols-[1fr_2fr_1fr]">
      <label>{t("schedule.agent")}<select className={field} value={s.agentId} onChange={(e) => update({ agentId: e.target.value as ScheduleSpec["agentId"], model: "", effort: "" })}>
        <option value="codex">Codex</option><option value="deepseek">DSH</option>
      </select></label>
      {option("model")}{option("effort")}
    </div>
    {s.mode === "reuse" && <p className="text-xs text-muted-foreground">{t("schedule.first")}</p>}
    </>}
    {(loading || error) && <p className="text-xs text-muted-foreground">{loading ? t("schedule.loading") : error}</p>}
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      <label>{t("schedule.frequency")}<select className={field} value={s.kind} onChange={(e) => update({ kind: e.target.value as ScheduleSpec["kind"] })}>
        {kinds.map((k) => <option key={k} value={k}>{k === "interval" ? t("schedule.intervalLabel") : t(`schedule.${k}`)}</option>)}
      </select></label>
      {s.kind === "weekly" && <label>{t("schedule.day")}<select className={field} value={s.weekday} onChange={(e) => update({ weekday: Number(e.target.value) })}>
        {Array.from({ length: 7 }, (_, i) => <option key={i} value={i}>{dayName(i)}</option>)}
      </select></label>}
      {s.kind === "once" && <label>{t("schedule.date")}<input type="date" className={field} required value={s.date} onChange={(e) => update({ date: e.target.value })} /></label>}
      {s.kind === "interval"
        ? <label>{t("schedule.minutes")}<input type="number" required min={1} max={525600} className={field} value={s.minutes || ""} onChange={(e) => update({ minutes: Number(e.target.value) })} /></label>
        : <label>{t("schedule.time")}<input type="time" className={field} required value={s.time} onChange={(e) => update({ time: e.target.value })} /></label>}
    </div>
    <p className="text-xs text-muted-foreground">{past ? t("schedule.future") : t("schedule.notice")}</p>
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" onClick={cancel}>{t("common.cancel")}</Button>
      <Button type="submit" disabled={busy || past || (existing && !targets.some((v) => v.id === s.target)) || !s.prompt.trim() || !s.name.trim()}>{t("schedule.save")}</Button>
    </div>
  </form>;
}

export function Schedules({ tasks, error }: { tasks: Schedule[]; error: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [editing, edit] = useState<ScheduleSpec | null>(null);
  const [confirm, remove] = useState("");
  const [failure, fail] = useState("");
  const [busy, wait] = useState(false);
  const change = async (params: ScheduleChange) => {
    wait(true);
    fail("");
    try {
      await client().request("schedules.change", params);
      edit(null);
      remove("");
    } catch (e) {
      fail(errorMessage(e));
    } finally { wait(false); }
  };
  const fresh = !tasks.some((task) => task.spec.id === editing?.id);
  const close = () => { edit(null); remove(""); fail(""); };
  return <>
    <Tip label={t("schedule.title")}>
      <button type="button" aria-label={t("schedule.title")} onClick={() => setOpen(true)}
        className="relative inline-flex size-8 items-center justify-center rounded-lg text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground">
        <Clock3Icon className="size-4" />
        {(error || tasks.some((task) => task.runs[0]?.status === "awaiting_input")) && (
          <span className="absolute end-1 top-1 size-2 rounded-full bg-warning" />
        )}
      </button>
    </Tip>
    <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) close(); }}>
      <DialogPopup className="max-h-[88vh] max-w-2xl" blur={false}>
        <div className="border-b p-5 pe-10">
          <DialogTitle>{editing ? t(fresh ? "schedule.new" : "schedule.edit") : t("schedule.title")}</DialogTitle>
          <DialogDescription className="mt-1">{t(editing && fresh ? "schedule.open" : "schedule.hint")}</DialogDescription>
        </div>
        {(error || failure) && <p role="alert" className="px-5 pt-3 text-sm text-destructive">{error || failure}</p>}
        <div className="min-h-0 overflow-auto p-5">
          {editing ? <Editor initial={editing} busy={busy} save={(spec) => void change({ action: fresh ? "create" : "edit", spec })} cancel={close} /> : <>
            <div className="flex items-center justify-between gap-4">
              <span className="text-sm text-muted-foreground">{tasks.length ? t("schedule.notice") : t("schedule.empty")}</span>
              <Button className="shrink-0" disabled={busy || !!error} onClick={() => edit(createSpec())}><PlusIcon />{t("schedule.new")}</Button>
            </div>
            {!error && tasks.map(({ spec: s, next, runs }) => {
              const last = runs[0];
              const running = last && ["queued", "starting", "running", "awaiting_input"].includes(last.status);
              const frequency = s.kind === "interval" ? t("schedule.interval", { n: s.minutes })
                : [t(`schedule.${s.kind}`), s.kind === "weekly" ? dayName(s.weekday) : s.kind === "once" ? s.date : "", s.time].filter(Boolean).join(" ");
              return <section key={s.id} className="mt-4 space-y-3 rounded-xl border p-4 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <strong className="truncate">{s.name}</strong>
                  <span className="text-xs text-muted-foreground">{frequency}</span>
                </div>
                <p className="truncate text-xs text-muted-foreground" title={s.cwd}>{[t(`schedule.mode.${s.mode}`), s.agentId === "codex" ? "Codex" : "DSH", s.model, s.effort, s.cwd].filter(Boolean).join(" · ")}</p>
                <p className="flex flex-wrap gap-x-4 text-xs">
                  <span>{t("schedule.next")}　{next ? stamp(next) : t("schedule.off")}</span>
                  {last && <span>{t("schedule.last")}　{stamp(last.at)} · {t(`schedule.${last.status}`)}</span>}
                </p>
                {confirm === s.id ? <div className="flex flex-wrap items-center gap-2">
                  {t("schedule.confirm")}
                  <Button variant="ghost" onClick={close}>{t("common.cancel")}</Button>
                  <Button variant="destructive" disabled={busy} onClick={() => void change({ action: "delete", id: s.id })}>{t("schedule.delete")}</Button>
                </div> : <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="outline" disabled={busy || running} onClick={() => void change({ action: "run", id: s.id })}><PlayIcon />{t("schedule.run")}</Button>
                  <Button size="sm" variant="ghost" disabled={busy || !!error} onClick={() => void change({ action: "toggle", id: s.id, enabled: !next })}>{next && <PauseIcon />}{t(next ? "schedule.pause" : "schedule.resume")}</Button>
                  <Button size="sm" variant="ghost" disabled={busy || running} onClick={() => edit(s)}>{t("schedule.edit")}</Button>
                  <Button size="sm" variant="ghost" disabled={busy || running} onClick={() => remove(s.id)}>{t("schedule.delete")}</Button>
                </div>}
                {last && <details open={last.status === "awaiting_input" || last.status === "failed"}>
                  <summary className="cursor-pointer text-xs text-muted-foreground">{t("schedule.history")} ({runs.length})</summary>
                  {runs.map((r) => <div className="mt-2 flex flex-wrap items-center gap-2 border-t pt-2 text-xs" key={r.at}>
                    {stamp(r.at)} · {t(`schedule.${r.status}`)}
                    {r.error && <span className="break-all text-destructive">{r.error}</span>}
                    {r.threadId && <Button size="sm" variant="outline" onClick={() => {
                      setOpen(false); close(); actions.navigate({ view: "thread", threadId: r.threadId! });
                    }}>{t("schedule.details")}</Button>}
                  </div>)}
                </details>}
              </section>;
            })}
          </>}
        </div>
      </DialogPopup>
    </Dialog>
  </>;
}
