import { toggleThreadArchive } from "../ThreadMenuActions";
import {
  BellIcon,
  BotIcon,
  ChevronDownIcon,
  FolderOpenIcon,
  HardDriveIcon,
  InfoIcon,
  KeyboardIcon,
  KeyRoundIcon,
  MessageSquareIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  SunIcon,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { client } from "~/api/client";
import { type DesktopHost, hasHost, toggleHost } from "./browserHost";
import type {
  AgentInfo,
  AgentSettings,
  BadgeClearMode,
  BadgeScope,
  NotificationMode,
  NotificationSettings,
  Settings,
  StorageKind,
  StoragePartKind,
  StorageStatus,
} from "~/api/types";
import { RpcFailure } from "~/api/protocol";
import { htmlLangTag, LOCALE_LABELS, LOCALES, useT } from "~/i18n";
import { canPickSystemFolder, getLaunchAtLogin, pickSystemFolder, setLaunchAtLogin, useDesktopChrome } from "~/lib/desktopChrome";
import { formatBytes, shortVersion } from "~/lib/format";
import {
  COMMANDS,
  type CommandId,
  bindingProblem,
  defaultBinding,
  formatShortcut,
  isBareShortcut,
  SEND_KEYS,
  type SendKey,
  shortcutFromEvent,
  useBinding,
} from "~/lib/keyboard";
import {
  hasPopup,
  hasSound,
  playNotificationChime,
  resolvedNotificationSettings,
  unlockNotificationAudio,
} from "~/lib/notifications";
import { cn, isMac } from "~/lib/utils";
import {
  type BypassMemoryScope,
  type ChatWidth,
  type FontScale,
  type FontStyle,
  type LanguagePref,
  type SidebarOrder,
  type ThemePref,
  type UsageDisplay,
  fontScaleForSize,
  MAX_CHAT_FONT_SIZE,
  MIN_CHAT_FONT_SIZE,
  setBypassMemoryScope,
  setChatFontSize,
  setChatWidth,
  setCodeWrap,
  setComposerShowContext,
  setComposerShowLimits,
  setFontMono,
  setFontSans,
  setFontScale,
  setFontStyle,
  setHideDisabledAgentHistory,
  setKeybinding,
  setLanguage,
  setPaperGrain,
  resetKeybindings,
  setSendKey,
  setSidebarActivityDays,
  setSidebarOrder,
  setTheme,
  setUsageDisplay,
  usePrefs,
} from "~/state/prefs";
import { type SettingsSection, actions, useCanManageHost, useDisplayedThreads, useIsLocalDesktop, useStore } from "~/state/store";
import { errorMessage, toast } from "~/state/toast";
import { AgentIcon } from "../AgentIcon";
import { FolderBrowser } from "../FolderBrowser";
import { SignInMethods } from "../SignIn";
import { limitBarTone, limitTone, rateLimitSource, resetLabel, shortLimitLabel, shownPercent, snapshotAge } from "../chat/RateLimits";
import { MobileSidebarButton } from "../Shell";
import { useHeaderChromeClass, useWindowDragProps } from "../WindowChrome";
import { ThemeGallery } from "./ThemeStudio";
import { FontPicker } from "./FontPicker";
import { useNow } from "../hooks";
import { Button } from "../ui/button";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
  Tip,
} from "../ui/overlay";
import { Badge, Input, Kbd, Label, Spinner, Switch, Textarea } from "../ui/primitives";
import { Segmented } from "../ui/segmented";

const SECTIONS: { id: SettingsSection; icon: typeof BotIcon }[] = [
  { id: "general", icon: SlidersHorizontalIcon },
  { id: "threads", icon: MessageSquareIcon },
  { id: "appearance", icon: PaletteIcon },
  { id: "notifications", icon: BellIcon },
  { id: "keyboard", icon: KeyboardIcon },
  { id: "agents", icon: BotIcon },
  { id: "storage", icon: HardDriveIcon },
  { id: "about", icon: InfoIcon },
];

export function SettingsView({ section }: { section: SettingsSection }) {
  const t = useT();
  const drag = useWindowDragProps();
  const chromeClass = useHeaderChromeClass("main-full");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header {...drag} className={cn("flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 px-(--workspace-gutter)", chromeClass)}>
        <MobileSidebarButton />
        <h1 className="text-sm font-medium">{t("settings.title")}</h1>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav className="flex shrink-0 gap-1 overflow-x-auto border-b px-(--workspace-gutter) pb-2 [scrollbar-width:none] md:w-52 md:flex-col md:border-b-0 md:px-3 md:pb-0">
          {SECTIONS.map(({ id, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={section === id ? "page" : undefined}
              onClick={() => actions.navigate({ view: "settings", section: id }, true)}
              className={cn(
                "flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-sm font-medium text-foreground/80 hover:bg-accent hover:text-foreground",
                section === id && "bg-accent text-foreground",
              )}
            >
              <Icon className="size-4 text-muted-foreground" />
              <span className="truncate">{t(`settings.${id}`)}</span>
            </button>
          ))}
        </nav>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-2xl px-(--workspace-gutter) pt-2 pb-16 md:pt-0">
            {section === "general" ? <GeneralSection /> : null}
            {section === "threads" ? <ThreadsSection /> : null}
            {section === "appearance" ? <AppearanceSection /> : null}
            {section === "notifications" ? <NotificationsSection /> : null}
            {section === "keyboard" ? <KeyboardSection /> : null}
            {section === "agents" ? <AgentsSection /> : null}
            {section === "storage" ? <StorageSection /> : null}
            {section === "about" ? <AboutSection /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function SectionTitle({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 className="text-base font-semibold">{title}</h2>
      {action}
    </div>
  );
}

function Group({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card/40 shadow-xs/5", className)}>{children}</div>;
}

function Row({ label, hint, labelId, children }: { label: ReactNode; hint?: ReactNode; labelId?: string; children?: ReactNode }) {
  return (
    <div className="@container">
      <div className="flex flex-col gap-3 px-4 py-3 @min-[32rem]:grid @min-[32rem]:grid-cols-[minmax(0,1fr)_auto] @min-[32rem]:items-center @min-[32rem]:gap-8">
        <div className="min-w-0">
          <div id={labelId} className="text-sm font-medium text-foreground">{label}</div>
          {hint ? <div className="mt-0.5 max-w-2xl text-pretty text-xs text-muted-foreground">{hint}</div> : null}
        </div>
        {children ? <div className="flex shrink-0 items-center gap-2 @max-[32rem]:self-end">{children}</div> : null}
      </div>
    </div>
  );
}

export function displayPath(path: string | null) {
  return path?.startsWith("\\\\?\\") ? path.slice(4) : (path ?? "");
}

function useSettings() {
  const settings = useStore((s) => s.settings);
  useEffect(() => {
    client()
      .request("settings.get", {})
      .then(actions.setSettings)
      .catch((error) => toast.error(errorMessage(error)));
  }, []);
  const update = async (patch: unknown) => {
    try {
      const next = await client().request("settings.update", { patch: patch as never });
      actions.setSettings(next);
      return next;
    } catch (error) {
      toast.error(errorMessage(error));
      return null;
    }
  };
  return { settings, update };
}

function AgentsSection() {
  const t = useT();
  const agents = useStore((s) => s.agents);
  const { settings, update } = useSettings();
  const [refreshing, setRefreshing] = useState(false);
  const [showMoreAgents, setShowMoreAgents] = useState(false);
  const listed = agents.filter((agent, index) => agents.findIndex((other) => other.id === agent.id) === index);
  const isPrimaryAgent = (agent: AgentInfo) =>
    agent.installed || Boolean(settings?.agents[agent.id]?.binaryPath);
  const installedAgents = listed.filter(isPrimaryAgent);
  const uninstalledAgents = listed.filter((agent) => !isPrimaryAgent(agent));
  const expandedMore = showMoreAgents || installedAgents.length === 0;
  return (
    <section>
      <SectionTitle
        title={t("settings.agents")}
        action={
          <Button
            size="sm"
            variant="outline"
            disabled={refreshing}
            onClick={() => {
              setRefreshing(true);
              actions
                .refreshAgents()
                .catch((error) => toast.error(errorMessage(error)))
                .finally(() => setRefreshing(false));
            }}
          >
            {refreshing ? <Spinner className="size-3.5" /> : <RefreshCwIcon />}
            {t("settings.refreshAgents")}
          </Button>
        }
      />
      <div className="flex flex-col gap-3">
        {installedAgents.map((agent) => (
          <AgentCard key={agent.id} agent={agent} settings={settings?.agents[agent.id]} onSave={update} readOnly={false} />
        ))}
      </div>
      {uninstalledAgents.length > 0 ? (
        <div className="mt-4">
          <button
            type="button"
            aria-expanded={expandedMore}
            onClick={() => setShowMoreAgents((open) => !open)}
            className="flex cursor-pointer items-center gap-2 rounded-md py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ChevronDownIcon className={cn("size-3.5 transition-transform", !expandedMore && "-rotate-90")} />
            {t("settings.moreAgents", { n: uninstalledAgents.length })}
          </button>
          {expandedMore ? (
            <div className="mt-2 flex flex-col gap-3">
              {uninstalledAgents.map((agent) => (
                <AgentCard key={agent.id} agent={agent} settings={settings?.agents[agent.id]} onSave={update} readOnly={false} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function AgentCard({
  agent,
  settings,
  onSave,
  readOnly,
}: {
  agent: AgentInfo;
  settings: AgentSettings | undefined;
  onSave: (patch: unknown) => Promise<Settings | null>;
  readOnly: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const canManage = useCanManageHost();
  const current: AgentSettings = settings ?? { enabled: true, binaryPath: null, extraArgs: [], env: {} };
  const [binary, setBinary] = useState(current.binaryPath ?? "");
  const [args, setArgs] = useState(current.extraArgs.join("\n"));
  const windows = useStore((s) => s.app?.platform === "windows");
  const [resolving, setResolving] = useState(false);
  const editHost = async (browser: DesktopHost) => {
    if (hasHost(args, browser)) {
      setArgs(toggleHost(args, browser));
      return;
    }
    setResolving(true);
    try {
      const paths = browser === "computer"
        ? await client().request("agents.computerPaths", {})
        : await client().request("agents.browserPaths", {});
      setArgs((value) => toggleHost(value, browser, paths));
    } catch {
      toast.error(t(browser === "computer" ? "settings.computerMissing" : "settings.browserMissing"));
    } finally {
      setResolving(false);
    }
  };
  const [env, setEnv] = useState(Object.entries(current.env).map(([k, v]) => `${k}=${v}`).join("\n"));

  useEffect(() => {
    setBinary(current.binaryPath ?? "");
    setArgs(current.extraArgs.join("\n"));
    setEnv(Object.entries(current.env).map(([k, v]) => `${k}=${v}`).join("\n"));
  }, [settings]);

  const provider = agent.auth.provider;
  const authBadge = provider && agent.auth.state !== "required" ? (
    <Badge variant="info">{t("settings.via", { provider })}</Badge>
  ) : agent.auth.state === "ok" ? (
    <Badge variant="success">{agent.auth.account ?? t("settings.authOk")}</Badge>
  ) : agent.auth.state === "required" ? (
      <Badge variant="warning">
        <KeyRoundIcon />
        {t("settings.authRequired")}
      </Badge>
    ) : null;

  const save = () => {
    const envMap: Record<string, string> = {};
    for (const line of env.split("\n")) {
      const index = line.indexOf("=");
      if (index > 0) envMap[line.slice(0, index).trim()] = line.slice(index + 1);
    }
    void onSave({
      agents: {
        [agent.id]: {
          enabled: current.enabled,
          binaryPath: binary.trim() || null,
          extraArgs: args.split("\n").map((a) => a.trim()).filter(Boolean),
          env: envMap,
        },
      },
    });
  };

  return (
    <Group>
      <div className="flex items-center gap-3 px-4 py-3">
        <AgentIcon agentId={agent.id} className="size-6" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{agent.name}</span>
            {agent.version ? <span className="text-xs tabular-nums text-muted-foreground" title={agent.version}>{shortVersion(agent.version)}</span> : null}
            {!current.enabled ? <Badge variant="secondary">{t("settings.disabled")}</Badge> : null}
            {agent.installed ? authBadge : <Badge variant="error">{t("settings.notInstalled")}</Badge>}
          </div>
          {provider ? (
            <div className="mt-0.5 truncate text-xs text-muted-foreground">
              {t("settings.routing", { provider })}
              {agent.auth.endpoint ? <span className="font-mono text-[11px]"> · {agent.auth.endpoint}</span> : null}
              {agent.auth.account ? <span className="text-muted-foreground/70"> · {t("settings.localSignIn", { account: agent.auth.account })}</span> : null}
            </div>
          ) : null}
          <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground" title={agent.path ?? undefined}>
            {displayPath(agent.path) || "—"}
          </div>
          {agent.error ? <div className="mt-0.5 text-xs text-destructive-foreground">{agent.error}</div> : null}
        </div>
        <Switch checked={current.enabled} disabled={!canManage} aria-label={t("settings.enabled")} onCheckedChange={(enabled) => void onSave({ agents: { [agent.id]: { enabled } } })} />
      </div>
      {agent.installed && agent.rateLimits && agent.rateLimits.length > 0 ? <AgentRateLimits agent={agent} /> : null}
      {agent.installed && (agent.auth.state === "required" || (agent.auth.state !== "ok" && agent.auth.methods.length > 0)) ? (
        <div className={cn("flex flex-col gap-2 px-4 py-2.5", agent.auth.state === "required" && "bg-warning-surface/50")}>
          <span className="text-xs text-muted-foreground">{t(agent.auth.state === "required" ? "composer.signInHint" : "settings.signInOptional", { agent: agent.name })}</span>
          <SignInMethods agent={agent} size="xs" />
        </div>
      ) : null}
      <button
        type="button"
        disabled={readOnly}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-4 py-2 text-left disabled:cursor-default disabled:opacity-60 text-xs font-medium text-muted-foreground hover:bg-accent/50 hover:text-foreground"
      >
        <ChevronDownIcon className={cn("size-3.5 transition-transform", !open && "-rotate-90")} />
        {t("settings.binaryOverride")} · {t("settings.extraArgs")} · {t("settings.env")}
      </button>
      {open ? (
        <div className="flex flex-col gap-3 px-4 py-3">
          <div className="flex flex-col gap-1.5">
            <Label>{t("settings.binaryOverride")}</Label>
            <Input value={binary} placeholder={agent.path ?? ""} onChange={(e) => setBinary(e.target.value)} className="font-mono text-xs sm:text-xs" />
            <span className="text-xs text-muted-foreground">{t("settings.binaryOverrideHint")}</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label>{t("settings.extraArgs")}</Label>
              <Textarea rows={3} value={args} onChange={(e) => setArgs(e.target.value)} />
              <span className="text-xs text-muted-foreground">{t("settings.extraArgsHint")}</span>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("settings.env")}</Label>
              <Textarea rows={3} value={env} onChange={(e) => setEnv(e.target.value)} />
              <span className="text-xs text-muted-foreground">{t("settings.envHint")}</span>
            </div>
          </div>
          {windows && agent.id === "codex" && !readOnly ? (
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2">
                {(["msedge", "chrome", "computer"] as const).map((browser) => (
                  <Button key={browser} size="sm" variant="outline" disabled={resolving}
                    aria-pressed={hasHost(args, browser)} onClick={() => void editHost(browser)}>
                    {hasHost(args, browser) ? "− " : "+ "}{browser === "computer" ? "Computer Use" : browser === "chrome" ? "Chrome" : "Browser (Edge)"}
                  </Button>
                ))}
              </div>
              <span className="text-xs text-muted-foreground">{t("settings.browserHint")}</span>
              <span className="text-xs text-muted-foreground">{t("settings.computerHint")}</span>
            </div>
          ) : null}
          <div className="flex justify-end">
            <Button size="sm" disabled={resolving} onClick={save}>
              {t("common.save")}
            </Button>
          </div>
        </div>
      ) : null}
    </Group>
  );
}

function AgentRateLimits({ agent }: { agent: AgentInfo }) {
  const t = useT();
  const display = usePrefs((s) => s.usageDisplay);
  const now = useNow(30_000);
  const { limits, updatedAt, provider, source } = rateLimitSource(null, agent);
  const labels = limits.map((limit) => limit.label);
  const age = snapshotAge(updatedAt, now, t);
  return (
    <div className="flex flex-col gap-1.5 px-4 py-2.5">
      {limits.map((limit) => {
        const percent = shownPercent(limit, display);
        const reset = resetLabel(limit, now, t);
        return (
          <div key={limit.label} className="flex flex-col gap-0.5">
            <div className="flex items-center gap-3 text-xs tabular-nums">
              <span className="w-24 min-w-0 truncate text-muted-foreground" title={limit.label}>
                {shortLimitLabel(limit.label, labels)}
              </span>
              <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                <div className={cn("h-full rounded-full", limitBarTone(limit))} style={{ width: `${percent}%` }} />
              </div>
              <span className={cn("w-20 shrink-0 text-right", limitTone(limit))}>
                {t(display === "used" ? "usage.used" : "usage.remaining", { n: percent })}
              </span>
              <span className="w-28 min-w-0 truncate text-right text-muted-foreground/80">{reset ?? ""}</span>
            </div>
            {limit.detail ? <div className="text-[11px] text-muted-foreground/75">{limit.detail}</div> : null}
          </div>
        );
      })}
      {age || source || provider ? (
        <div className="text-[11px] text-muted-foreground/80">
          {[source, age, provider ? t("usage.viaLocal", { provider }) : null].filter(Boolean).join(" · ")}
        </div>
      ) : null}
    </div>
  );
}

/** Off by default: each title is a model request on the user's account that the user did not type. */
function AutoTitleSetting() {
  const t = useT();
  const { settings, update } = useSettings();
  const local = useIsLocalDesktop();
  const agents = useStore((s) => s.agents);
  const [saving, setSaving] = useState(false);
  const capable = agents
    .filter((agent) => agent.installed && agent.capabilities.sessionManagement.autoTitle)
    .map((agent) => agent.name);
  const label = capable.length ? t("settings.autoTitleFor", { agents: capable.join(", ") }) : t("settings.autoTitle");
  return (
    <Row
      label={label}
      hint={capable.length ? t("settings.autoTitleHint", { agents: capable.join(", ") }) : t("settings.autoTitleNone")}
    >
      <Switch
        aria-label={label}
        checked={settings?.autoTitle ?? false}
        disabled={!settings || saving || !local || (!capable.length && !settings.autoTitle)}
        onCheckedChange={(autoTitle) => {
          setSaving(true);
          void update({ autoTitle }).finally(() => setSaving(false));
        }}
      />
    </Row>
  );
}

function CloseToTraySetting() {
  const t = useT();
  const { settings, update } = useSettings();
  const [saving, setSaving] = useState(false);
  const label = t("settings.keepRunning");
  return (
    <Row label={label} hint={t("settings.keepRunningHint")}>
      <Switch
        aria-label={label}
        checked={settings?.closeToTray ?? false}
        disabled={!settings || saving}
        onCheckedChange={(closeToTray) => {
          setSaving(true);
          void update({ closeToTray }).finally(() => setSaving(false));
        }}
      />
    </Row>
  );
}

function LaunchAtLoginSetting() {
  const t = useT();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void getLaunchAtLogin().then(setEnabled);
  }, []);
  if (enabled === null) return null;
  const label = t("settings.launchAtLogin");
  return (
    <Row label={label} hint={t("settings.launchAtLoginHint")}>
      <Switch
        aria-label={label}
        checked={enabled}
        disabled={saving}
        onCheckedChange={(next) => {
          setSaving(true);
          setLaunchAtLogin(next)
            .then(setEnabled)
            .catch((error) => toast.error(errorMessage(error)))
            .finally(() => setSaving(false));
        }}
      />
    </Row>
  );
}

const PRESET_DAYS = [7, 14, 30, 0];

function ActivityWindow() {
  const t = useT();
  const days = usePrefs((s) => s.sidebarActivityDays);
  const [custom, setCustom] = useState(!PRESET_DAYS.includes(days));
  const [draft, setDraft] = useState(String(days));
  useEffect(() => setDraft(String(days)), [days]);
  const commit = () => {
    const value = Math.round(Number(draft));
    if (Number.isFinite(value) && value > 0 && value !== days) setSidebarActivityDays(Math.min(value, 3650));
    else setDraft(String(days));
  };
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {custom ? (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Input
            type="number"
            min={1}
            max={3650}
            value={draft}
            aria-label={t("settings.activityCustomDays")}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => event.key === "Enter" && commit()}
            className="h-7 w-16 text-right tabular-nums sm:h-7"
          />
          {t("settings.activityDaysUnit")}
        </span>
      ) : null}
      <Segmented<string>
        value={custom ? "custom" : String(days)}
        onChange={(value) => {
          if (value === "custom") {
            setCustom(true);
            return;
          }
          setCustom(false);
          setSidebarActivityDays(Number(value));
        }}
        options={[
          { value: "7", label: t("settings.activityDays", { n: 7 }) },
          { value: "14", label: t("settings.activityDays", { n: 14 }) },
          { value: "30", label: t("settings.activityDays", { n: 30 }) },
          { value: "0", label: t("settings.activityAll") },
          { value: "custom", label: t("settings.activityCustom") },
        ]}
      />
    </div>
  );
}

const EDITORS = ["auto", "cursor", "code", "zed", "system"] as const;

function EditorSelect({ value, disabled, onChange }: { value: string | null; disabled: boolean; onChange: (value: string | null) => void }) {
  const t = useT();
  const current = value ?? "auto";
  const known = (EDITORS as readonly string[]).includes(current);
  const label = (id: string) => t(`settings.editor.${id as (typeof EDITORS)[number]}`);
  return (
    <Menu>
      <MenuTrigger disabled={disabled} render={<Button size="sm" variant="outline" className="min-w-32 justify-between" />}>
        <span className="truncate">{known ? label(current) : current}</span>
        <ChevronDownIcon className="size-3.5 opacity-70" />
      </MenuTrigger>
      <MenuPopup align="end" className="w-44">
        <MenuRadioGroup value={current} onValueChange={(next: string) => onChange(next === "auto" ? null : next)}>
          {EDITORS.map((id) => (
            <MenuRadioItem key={id} value={id}>
              {label(id)}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function LanguageSelect({ value, labelledBy, onChange }: { value: LanguagePref; labelledBy: string; onChange: (value: LanguagePref) => void }) {
  const t = useT();
  const valueId = useId();
  const currentLabel = value === "system" ? t("settings.languageSystem") : LOCALE_LABELS[value];
  return (
    <Menu>
      <MenuTrigger aria-labelledby={`${labelledBy} ${valueId}`} render={<Button size="sm" variant="outline" className="min-w-36 justify-between" />}>
        <span id={valueId} lang={value === "system" ? undefined : htmlLangTag(value)} className="truncate">
          {currentLabel}
        </span>
        <ChevronDownIcon className="size-3.5 opacity-70" />
      </MenuTrigger>
      <MenuPopup align="end" className="w-44">
        <MenuRadioGroup value={value} onValueChange={(next: string) => onChange(next as LanguagePref)}>
          <MenuRadioItem value="system">{t("settings.languageSystem")}</MenuRadioItem>
          {LOCALES.map((code) => (
            <MenuRadioItem key={code} value={code} lang={htmlLangTag(code)}>
              {LOCALE_LABELS[code]}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function GeneralSection() {
  const t = useT();
  const languageLabelId = useId();
  const language = usePrefs((s) => s.language);
  const { settings, update } = useSettings();
  const { embeddedCore } = useDesktopChrome();
  const canManage = useCanManageHost();
  const [idle, setIdle] = useState<string>("");
  useEffect(() => {
    if (settings) setIdle(String(settings.idleReleaseMinutes));
  }, [settings]);
  return (
    <section>
      <SectionTitle title={t("settings.general")} />
      <Group>
        <Row label={t("settings.language")} labelId={languageLabelId}>
          <LanguageSelect value={language} labelledBy={languageLabelId} onChange={setLanguage} />
        </Row>
      </Group>
      {!canManage ? <p className="mt-4 mb-2 text-xs text-muted-foreground">{t("settings.hostOnly")}</p> : null}
      <Group className={canManage ? "mt-4" : undefined}>
        <Row label={t("settings.externalEditor")} hint={t("settings.externalEditorHint")}>
          <EditorSelect value={settings?.externalEditor ?? null} disabled={false || !settings} onChange={(externalEditor) => void update({ externalEditor })} />
        </Row>
        <Row label={t("settings.idleRelease")} hint={t("settings.idleReleaseHint")}>
          <Input
            type="number"
            min={0}
            disabled={!canManage || !settings}
            value={idle}
            aria-label={t("settings.idleRelease")}
            onChange={(event) => setIdle(event.target.value)}
            onBlur={() => {
              const minutes = Math.max(0, Math.round(Number(idle) || 0));
              if (settings && minutes !== settings.idleReleaseMinutes) void update({ idleReleaseMinutes: minutes });
              else if (settings) setIdle(String(settings.idleReleaseMinutes));
            }}
            className="w-20 text-right tabular-nums"
          />
        </Row>
      </Group>
      {embeddedCore ? (
        <>
          <SubTitle>{t("settings.background")}</SubTitle>
          <Group>
            <LaunchAtLoginSetting />
            <CloseToTraySetting />
          </Group>
        </>
      ) : null}
    </section>
  );
}

function SubTitle({ children, first }: { children: ReactNode; first?: boolean }) {
  return <h3 className={cn("mb-2 text-sm font-medium text-muted-foreground", !first && "mt-6")}>{children}</h3>;
}

function ArchivedThreads() {
  const t = useT();
  const threads = useDisplayedThreads();
  const more = useStore((s) => s.threadsCursor);
  const loading = useStore((s) => s.loadingMore);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const archived = Object.values(threads)
    .filter((thread) => thread.archived && [thread.title, thread.cwd, thread.agentId].some((value) => value?.toLowerCase().includes(needle)))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return (
    <details className="mt-5">
      <summary className="cursor-pointer text-sm font-medium">{t("sidebar.archived")} ({archived.length})</summary>
      <div className="mt-3">
        <Input aria-label={t("sidebar.search")} placeholder={t("sidebar.search")} value={query} onChange={(event) => setQuery(event.target.value)} />
        <div className="max-h-80 overflow-y-auto">
          {archived.map((thread) => (
            <div key={thread.id} className="flex items-center gap-2 border-b border-border py-2">
              <button type="button" className="min-w-0 flex-1 text-start text-sm hover:underline"
                onClick={() => actions.navigate({ view: "thread", threadId: thread.id })}>
                <span className="block truncate">{thread.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{thread.agentId} · {thread.cwd}</span>
              </button>
              <Button size="sm" variant="outline" onClick={() => toggleThreadArchive(thread, t)}>{t("thread.unarchive")}</Button>
            </div>
          ))}
          {more && <Button size="sm" variant="outline" disabled={loading} onClick={() => void actions.loadMoreThreads()}>{t("sidebar.loadOlder")}</Button>}
        </div>
      </div>
    </details>
  );
}

function ThreadsSection() {
  const t = useT();
  const showLimits = usePrefs((s) => s.composerShowLimits);
  const usageDisplay = usePrefs((s) => s.usageDisplay);
  const showContext = usePrefs((s) => s.composerShowContext);
  const sidebarOrder = usePrefs((s) => s.sidebarOrder);
  const hideDisabled = usePrefs((s) => s.hideDisabledAgentHistory);
  const bypassMemoryScope = usePrefs((s) => s.bypassMemoryScope);
  const limitsMode: "off" | UsageDisplay = showLimits ? usageDisplay : "off";
  return (
    <section>
      <SectionTitle title={t("settings.threads")} />
      <SubTitle first>{t("settings.usageLimits")}</SubTitle>
      <Group>
        <Row label={t("settings.composerShowLimits")} hint={t("settings.composerShowLimitsHint")}>
          <Segmented<"off" | UsageDisplay>
            label={t("settings.composerShowLimits")}
            value={limitsMode}
            onChange={(value) => {
              setComposerShowLimits(value !== "off");
              if (value !== "off") setUsageDisplay(value);
            }}
            options={[
              { value: "off", label: t("settings.usageDisplay.off") },
              { value: "remaining", label: t("settings.usageDisplay.remaining") },
              { value: "used", label: t("settings.usageDisplay.used") },
            ]}
          />
        </Row>
        <Row label={t("settings.composerShowContext")}>
          <Switch checked={showContext} aria-label={t("settings.composerShowContext")} onCheckedChange={setComposerShowContext} />
        </Row>
      </Group>
      <SubTitle>{t("settings.sidebarHistory")}</SubTitle>
      <Group>
        <Row label={t("settings.sidebarOrder")}>
          <Segmented<SidebarOrder>
            value={sidebarOrder}
            onChange={setSidebarOrder}
            options={[
              { value: "projects", label: t("settings.sidebarOrder.projects") },
              { value: "quickChats", label: t("settings.sidebarOrder.quickChats") },
            ]}
          />
        </Row>
        <Row label={t("settings.activityWindow")} hint={t("settings.activityWindowHint")}>
          <ActivityWindow />
        </Row>
        <Row label={t("settings.hideDisabledHistory")} hint={t("settings.hideDisabledHistoryHint")}>
          <Switch checked={hideDisabled} aria-label={t("settings.hideDisabledHistory")} onCheckedChange={setHideDisabledAgentHistory} />
        </Row>
      </Group>
      <ArchivedThreads />
      <SubTitle>{t("settings.titles")}</SubTitle>
      <Group>
        <AutoTitleSetting />
      </Group>
      <SubTitle>{t("settings.permissions")}</SubTitle>
      <Group>
        <Row label={t("settings.bypassMemory")} hint={t("settings.bypassMemoryHint")}>
          <Segmented<BypassMemoryScope>
            value={bypassMemoryScope}
            onChange={setBypassMemoryScope}
            options={[
              { value: "project", label: t("settings.bypassMemory.project") },
              { value: "global", label: t("settings.bypassMemory.global") },
            ]}
          />
        </Row>
      </Group>
    </section>
  );
}

function FontFamilyRow({
  label,
  hint,
  value,
  requireMonospace,
  onChange,
}: {
  label: string;
  hint: string;
  value: string;
  requireMonospace?: boolean;
  onChange: (next: string) => void;
}) {
  const t = useT();
  const labelId = useId();
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setInvalid(false);
  }, [value]);

  return (
    <Row
      label={label}
      labelId={labelId}
      hint={invalid ? <span className="text-warning-foreground">{t(requireMonospace ? "settings.fontInvalidMono" : "settings.fontInvalid")}</span> : hint}
    >
      <FontPicker
        labelId={labelId}
        value={value}
        defaultLabel={t("settings.fontScale.default")}
        requireMonospace={requireMonospace}
        onChange={onChange}
        onInvalidChange={setInvalid}
      />
    </Row>
  );
}

function AppearanceSection() {
  const t = useT();
  const theme = usePrefs((s) => s.theme);
  const fontStyle = usePrefs((s) => s.fontStyle);
  const chatFontSize = usePrefs((s) => s.chatFontSize);
  const activeScale = fontScaleForSize(chatFontSize);
  const [sizeDraft, setSizeDraft] = useState<string | null>(null);
  const fontSans = usePrefs((s) => s.fontSans);
  const fontMono = usePrefs((s) => s.fontMono);
  const codeWrap = usePrefs((s) => s.codeWrap);
  const chatWidth = usePrefs((s) => s.chatWidth);
  const paperGrain = usePrefs((s) => s.paperGrain);

  const parseFontSizeDraft = (raw: string): number | null => {
    const ascii = raw
      .trim()
      .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
      .replace(/[，．,]/g, ".");
    if (!/^\d+(?:\.\d+)?$/.test(ascii)) return null;
    const parsed = Number(ascii);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const commitFontSize = (raw: string) => {
    const parsed = parseFontSizeDraft(raw);
    if (parsed !== null) setChatFontSize(parsed);
    setSizeDraft(null);
  };

  return (
    <section>
      <SectionTitle title={t("settings.appearance")} />
      <Group>
        <Row label={t("settings.theme")}>
          <Segmented<ThemePref>
            value={theme}
            onChange={setTheme}
            options={[
              { value: "light", label: t("settings.themeLight"), icon: SunIcon },
              { value: "dark", label: t("settings.themeDark"), icon: MoonIcon },
              { value: "system", label: t("settings.themeSystem"), icon: MonitorIcon },
            ]}
          />
        </Row>
      </Group>
      <ThemeGallery />
      <Group className="mt-3">
        <Row label={t("settings.paperGrain")} hint={t("settings.paperGrainHint")}>
          <Switch checked={paperGrain} aria-label={t("settings.paperGrain")} onCheckedChange={setPaperGrain} />
        </Row>
      </Group>
      <SubTitle>{t("settings.readingLayout")}</SubTitle>
      <Group>
        <Row label={t("settings.fontStyle")} hint={t("settings.fontStyleHint")}>
          <Segmented<FontStyle>
            value={fontStyle}
            onChange={setFontStyle}
            options={[
              { value: "sans", label: t("settings.font.sans") },
              { value: "serif", label: t("settings.font.serif") },
              { value: "mono", label: t("settings.font.mono") },
            ]}
          />
        </Row>
        <Row label={t("settings.fontScale")}>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Segmented<FontScale>
              value={(activeScale ?? "") as FontScale}
              onChange={(scale) => {
                setSizeDraft(null);
                setFontScale(scale);
              }}
              options={[
                { value: "compact", label: t("settings.fontScale.compact") },
                { value: "default", label: t("settings.fontScale.default") },
                { value: "large", label: t("settings.fontScale.large") },
                { value: "xlarge", label: t("settings.fontScale.xlarge") },
              ]}
            />
            <div className="flex items-center gap-1.5">
              <Input
                type="text"
                inputMode="decimal"
                value={sizeDraft ?? String(chatFontSize)}
                aria-label={`${t("settings.fontScale")} (${MIN_CHAT_FONT_SIZE}–${MAX_CHAT_FONT_SIZE} px)`}
                onChange={(event) => setSizeDraft(event.currentTarget.value)}
                onBlur={(event) => commitFontSize(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.blur();
                  } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault();
                    const parsed = sizeDraft !== null ? parseFontSizeDraft(sizeDraft) : null;
                    const start = parsed ?? chatFontSize;
                    const delta = event.key === "ArrowUp" ? 0.5 : -0.5;
                    setSizeDraft(null);
                    setChatFontSize(start + delta);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setSizeDraft(null);
                  }
                }}
                className="h-8 w-16 px-2 text-center text-xs tabular-nums"
              />
              <span className="text-xs text-muted-foreground">px</span>
            </div>
          </div>
        </Row>
        <Row label={t("settings.chatWidth")}>
          <Segmented<ChatWidth>
            value={chatWidth}
            onChange={setChatWidth}
            options={[
              { value: "standard", label: t("settings.chatWidth.standard") },
              { value: "wide", label: t("settings.chatWidth.wide") },
              { value: "full", label: t("settings.chatWidth.full") },
            ]}
          />
        </Row>
      </Group>
      <SubTitle>{t("settings.typographyCode")}</SubTitle>
      <Group>
        <FontFamilyRow
          label={t("settings.interfaceFont")}
          hint={t("settings.interfaceFontHint")}
          value={fontSans}
          onChange={setFontSans}
        />
        <FontFamilyRow
          label={t("settings.codeFont")}
          hint={t("settings.codeFontHint")}
          value={fontMono}
          requireMonospace
          onChange={setFontMono}
        />
        <Row label={t("settings.codeWrap")} hint={t("settings.codeWrapHint")}>
          <Switch checked={codeWrap} aria-label={t("settings.codeWrap")} onCheckedChange={setCodeWrap} />
        </Row>
      </Group>
    </section>
  );
}

function KeyboardSection() {
  const t = useT();
  const sendKey = usePrefs((s) => s.sendKey);
  const changed = usePrefs((s) => Object.keys(s.keybindings).length > 0);
  const desktop = useDesktopChrome().chrome !== "web";
  const mod = isMac ? "⌘" : "Ctrl";
  const sendLabel = (key: SendKey) => t(`settings.sendKey.${key}`, { mod });
  return (
    <section>
      <SectionTitle
        title={t("settings.keyboard")}
        action={
          changed ? (
            <Button size="sm" variant="outline" onClick={resetKeybindings}>
              <RotateCcwIcon />
              {t("settings.shortcutsResetAll")}
            </Button>
          ) : undefined
        }
      />
      <Group>
        <Row label={t("settings.sendKey")} hint={t("settings.sendKeyHint")}>
          <Menu>
            <MenuTrigger render={<Button size="sm" variant="outline" className="max-w-64 min-w-40 justify-between" />}>
              <span className="truncate">{sendLabel(sendKey)}</span>
              <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
            </MenuTrigger>
            <MenuPopup align="end" className="w-72">
              <MenuRadioGroup value={sendKey} onValueChange={(next) => setSendKey(next as SendKey)}>
                {SEND_KEYS.map((key) => (
                  <MenuRadioItem key={key} value={key}>
                    {sendLabel(key)}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
        </Row>
      </Group>
      <SubTitle>{t("settings.shortcuts")}</SubTitle>
      <p className="-mt-1 mb-2 text-xs text-muted-foreground">{t("settings.shortcutsHint")}</p>
      <Group>
        {COMMANDS.map((command) => (
          <ShortcutRow key={command.id} id={command.id} label={t(command.label)} />
        ))}
      </Group>
      <SubTitle>{t("settings.shortcutsFixed")}</SubTitle>
      <Group>
        <Row label={t("keys.answer")}>
          <Kbd>1–9</Kbd>
        </Row>
        <Row label={t("keys.jumpActive")}>
          <Kbd>{isMac ? "⌥1–9" : "Alt+1–9"}</Kbd>
        </Row>
        {desktop ? (
          <Row label={t("keys.zoom")}>
            <Kbd>{isMac ? "⌘=  ⌘−  ⌘0" : "Ctrl+=  Ctrl+−  Ctrl+0"}</Kbd>
          </Row>
        ) : null}
      </Group>
    </section>
  );
}

function ShortcutRow({ id, label }: { id: CommandId; label: string }) {
  const t = useT();
  const current = useBinding(id);
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const apply = useCallback(
    (shortcut: string) => {
      const found = bindingProblem(id, shortcut);
      if (found) {
        setProblem(
          found.kind === "modifier"
            ? t("settings.shortcutNeedsModifier", { mod: isMac ? "⌘" : "Ctrl" })
            : t("settings.shortcutConflict", { command: t(found.by) }),
        );
        return false;
      }
      setKeybinding(id, shortcut === defaultBinding(id) ? null : shortcut);
      setProblem(null);
      return true;
    },
    [id, t],
  );
  useEffect(() => {
    if (!recording) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      if (plain && event.key === "Escape" && id !== "stop") {
        setRecording(false);
        return;
      }
      if (plain && (event.key === "Backspace" || event.key === "Delete")) {
        setKeybinding(id, "");
        setRecording(false);
        setProblem(null);
        return;
      }
      const shortcut = shortcutFromEvent(event);
      if (!shortcut) return;
      if (apply(shortcut)) setRecording(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, id, apply]);
  const isDefault = current === defaultBinding(id);
  const hint = problem ?? (id === "stop" && isBareShortcut(current) ? t("keys.stopHint") : undefined);
  return (
    <Row label={label} hint={hint ? <span className={problem ? "text-destructive-foreground" : undefined}>{hint}</span> : undefined}>
      <div className="flex items-center gap-1">
        {!isDefault ? (
          <Tip label={t("settings.shortcutReset")}>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={t("settings.shortcutReset")}
              onClick={() => apply(defaultBinding(id))}
            >
              <RotateCcwIcon />
            </Button>
          </Tip>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          aria-pressed={recording}
          aria-label={`${label}: ${current ? formatShortcut(current) : t("settings.shortcutOff")}`}
          className={cn("min-w-28 justify-center tabular-nums", recording && "border-primary text-primary", !current && "text-muted-foreground")}
          onClick={() => {
            setProblem(null);
            setRecording((value) => !value);
          }}
          onBlur={() => setRecording(false)}
        >
          {recording ? t("settings.shortcutRecord") : current ? formatShortcut(current) : t("settings.shortcutOff")}
        </Button>
      </div>
    </Row>
  );
}

function NotificationsSection() {
  const t = useT();
  const { settings, update } = useSettings();
  const notif = resolvedNotificationSettings(settings);
  const canManage = useCanManageHost();
  const disabled = !canManage || !settings;
  const alertsOff = notif.mode === "off";
  const modes: NotificationMode[] = ["off", "notifications", "sound", "notifications_and_sound"];
  const modeLabel = (mode: NotificationMode) => t(`settings.notificationsMode.${mode}`);
  const patchNotif = (patch: Partial<NotificationSettings>) => void update({ notifications: patch });
  const testAlert = () => {
    if (alertsOff) {
      toast.info(t("settings.notificationsTestOff"));
      return;
    }
    if (hasSound(notif.mode)) {
      void playNotificationChime("complete").then((result) => {
        if (result === "failed") toast.error(t("settings.notificationsTestSoundFailed"));
        if (result === "scheduled" && notif.mode === "sound") toast.success(t("settings.notificationsTestSound"));
      });
    }
    if (hasPopup(notif.mode)) {
        void client()
          .request("app.notify", {
            title: t("app.name"),
            body: t("settings.notificationsTestBody"),
          })
          .catch((error) => toast.error(errorMessage(error)));
    }
  };
  return (
    <section>
      <SectionTitle
        title={t("settings.notifications")}
        action={
          <Button size="sm" variant="outline" onClick={testAlert}>
            <BellIcon />
            {t("settings.notificationsTest")}
          </Button>
        }
      />
      <Group>
        <Row label={t("settings.notificationsMode")} hint={t("settings.notificationsHint")}>
          <Menu>
            <MenuTrigger disabled={disabled} render={<Button size="sm" variant="outline" className="min-w-40 justify-between" />}>
              <span className="truncate">{modeLabel(notif.mode)}</span>
              <ChevronDownIcon className="size-3.5 opacity-70" />
            </MenuTrigger>
            <MenuPopup align="end" className="w-48">
              <MenuRadioGroup
                value={notif.mode}
                onValueChange={(next) => {
                  const mode = next as NotificationMode;
                  if (hasSound(mode)) unlockNotificationAudio();
                  patchNotif({ mode });
                }}
              >
                {modes.map((mode) => (
                  <MenuRadioItem key={mode} value={mode}>
                    {modeLabel(mode)}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
        </Row>
        {!alertsOff ? (
          <Row label={t("settings.notificationsBackgroundOnly")} hint={t("settings.notificationsBackgroundOnlyHint")}>
            <Switch
              checked={notif.backgroundOnly}
              disabled={disabled}
              aria-label={t("settings.notificationsBackgroundOnly")}
              onCheckedChange={(backgroundOnly) => patchNotif({ backgroundOnly })}
            />
          </Row>
        ) : null}
      </Group>
      {!alertsOff ? (
        <>
          <SubTitle>{t("settings.notificationsEvents")}</SubTitle>
          <Group>
            <Row label={t("settings.notificationsOnComplete")}>
              <Switch
                checked={notif.onComplete}
                disabled={disabled}
                aria-label={t("settings.notificationsOnComplete")}
                onCheckedChange={(onComplete) => patchNotif({ onComplete })}
              />
            </Row>
            <Row label={t("settings.notificationsOnInput")}>
              <Switch
                checked={notif.onInput}
                disabled={disabled}
                aria-label={t("settings.notificationsOnInput")}
                onCheckedChange={(onInput) => patchNotif({ onInput })}
              />
            </Row>
            <Row label={t("settings.notificationsOnError")}>
              <Switch
                checked={notif.onError}
                disabled={disabled}
                aria-label={t("settings.notificationsOnError")}
                onCheckedChange={(onError) => patchNotif({ onError })}
              />
            </Row>
          </Group>
        </>
      ) : null}
      <SubTitle>{t("settings.notificationsBadgeGroup")}</SubTitle>
      <Group>
        <Row label={t("settings.notificationsBadge")} hint={t("settings.notificationsBadgeHint")}>
          <Switch
            checked={notif.badgeEnabled}
            disabled={disabled}
            aria-label={t("settings.notificationsBadge")}
            onCheckedChange={(badgeEnabled) => patchNotif({ badgeEnabled })}
          />
        </Row>
        {notif.badgeEnabled ? (
          <>
            <Row label={t("settings.notificationsBadgeScope")}>
              <Segmented<BadgeScope>
                value={notif.badgeScope}
                disabled={disabled}
                onChange={(badgeScope) => patchNotif({ badgeScope })}
                options={[
                  { value: "attention", label: t("settings.notificationsBadgeScope.attention") },
                  { value: "needs_input", label: t("settings.notificationsBadgeScope.needs_input") },
                ]}
              />
            </Row>
            <Row label={t("settings.notificationsBadgeClear")}>
              <Segmented<BadgeClearMode>
                value={notif.badgeClear}
                disabled={disabled}
                onChange={(badgeClear) => patchNotif({ badgeClear })}
                options={[
                  { value: "on_thread_open", label: t("settings.notificationsBadgeClear.on_thread_open") },
                  { value: "on_window_focus", label: t("settings.notificationsBadgeClear.on_window_focus") },
                ]}
              />
            </Row>
          </>
        ) : null}
      </Group>
    </section>
  );
}

function StorageSection() {
  const t = useT();
  const local = useIsLocalDesktop();
  const status = useStore((s) => s.storage);
  const [error, setError] = useState<string | null>(null);
  const [changing, setChanging] = useState<StorageKind | null>(null);
  const [browsing, setBrowsing] = useState<StorageKind | null>(null);
  const [clearing, setClearing] = useState(false);
  const indexError = useStore((s) => s.app?.indexError);

  const refresh = () => {
    setError(null);
    actions.refreshStorage().catch((failure) => setError(errorMessage(failure)));
  };

  const clearDiagnostics = async () => {
    setClearing(true);
    try {
      actions.setStorage(await client().request("storage.clearDiagnostics", {}));
    } catch (failure) {
      toast.error(errorMessage(failure));
    } finally {
      setClearing(false);
    }
  };
  const connection = useStore((s) => s.connection);
  useEffect(() => {
    if (connection === "open") refresh();
  }, [connection]);

  const apply = async (kind: StorageKind, path: string | null) => {
    setChanging(kind);
    try {
      actions.setStorage(await client().request("storage.set", path ? { kind, path } : { kind }));
    } catch (failure) {
      toast.error(failure instanceof RpcFailure && failure.code === "bad_request" ? t("storage.unusable") : errorMessage(failure));
    } finally {
      setChanging(null);
    }
  };

  const change = async (kind: StorageKind, current: string) => {
    if (!canPickSystemFolder()) {
      setBrowsing(kind);
      return;
    }
    const path = await pickSystemFolder(current);
    if (path) await apply(kind, path);
  };

  if (!status) return error ? (
    <div className="flex items-center justify-between gap-3">
      <p role="alert" className="text-sm text-destructive-foreground">{error}</p>
      <Button size="sm" variant="outline" onClick={refresh}>{t("common.retry")}</Button>
    </div>
  ) : <Spinner className="mx-auto my-10 block text-muted-foreground" />;

  const locked = changing !== null;
  const chosen = (kind: StorageKind, folder: StorageStatus["quickChats"]) => ({
    busy: changing === kind,
    disabled: locked,
    onChange: () => void change(kind, folder.path),
    onReset: folder.custom ? () => void apply(kind, null) : undefined,
  });
  return (
    <section>
      <SectionTitle title={t("settings.storage")} />
      <Group>
        <Row label="Codex"><code className="text-xs">Documents/Codex/YYYY-MM-DD/new-chat</code></Row>
        <Row label="DeepSeek (DSH)"><code className="text-xs">Documents/DeepSeek</code></Row>
        <StorageRow label={t("storage.quickChats")} note={t("storage.quickChatsHint")} folder={status.quickChats} open={local} {...chosen("quick_chats", status.quickChats)} />
        {status.earlierQuickChats
          .filter((folder) => folder.bytes > 0)
          .map((folder) => (
            <StorageRow key={folder.path} label={t("storage.earlierQuickChats")} folder={folder} open={local} />
          ))}
        <StorageRow
          label={t("storage.data")}
          note={
            <span className="mt-1 flex flex-col gap-0.5">
              {status.dataParts.map((part) => (
                <span key={part.kind} className="flex flex-wrap items-baseline gap-x-1.5">
                  <span>
                    {t(STORAGE_PARTS[part.kind])}
                    <span className="tabular-nums"> · {formatBytes(part.bytes)}</span>
                  </span>
                  {part.kind === "diagnostics" ? (
                    <>
                      <span>{t("storage.diagnosticsHint")}</span>
                        <button
                          type="button"
                          className="text-foreground underline-offset-2 hover:underline disabled:opacity-50"
                          disabled={clearing}
                          onClick={() => void clearDiagnostics()}
                        >
                          {t("storage.clear")}
                        </button>
                    </>
                  ) : part.kind === "index" ? (
                    <span>{t("storage.indexHint")}</span>
                  ) : part.kind === "attachments" ? (
                    <span>{t("storage.attachmentsHint")}</span>
                  ) : null}
                </span>
              ))}
            </span>
          }
          folder={status.data}
          open={local}
        />
      </Group>
      {indexError ? (
        <p role="alert" className="mt-3 text-xs text-destructive-foreground [overflow-wrap:anywhere]">
          {t("storage.indexUnavailable")} {indexError}
        </p>
      ) : null}
      <FolderBrowser
        open={browsing !== null}
        onOpenChange={(open) => !open && setBrowsing(null)}
        onChoose={(path) => {
          if (browsing) void apply(browsing, path);
          setBrowsing(null);
        }}
      />
    </section>
  );
}

const STORAGE_PARTS = {
  index: "storage.index",
  diagnostics: "storage.diagnostics",
  attachments: "storage.attachments",
  browser: "storage.browser",
  other: "storage.other",
} as const satisfies Record<StoragePartKind, string>;

function StorageRow({
  label,
  note,
  folder,
  open,
  busy,
  disabled,
  onChange,
  onReset,
}: {
  label: string;
  note?: ReactNode;
  folder: StorageStatus["data"];
  open: boolean;
  busy?: boolean;
  disabled?: boolean;
  onChange?: () => void;
  onReset?: () => void;
}) {
  const t = useT();
  const path = displayPath(folder.path);
  return (
    <Row
      label={label}
      hint={
        <>
          <span className="block [overflow-wrap:anywhere]">
            <span className="font-mono">{path}</span>
            <span className="tabular-nums"> · {formatBytes(folder.bytes)}</span>
          </span>
          {note ? <span className="mt-0.5 block">{note}</span> : null}
        </>
      }
    >
      {open && folder.bytes > 0 ? (
        <Tip label={t("open.folder")}>
          <Button size="icon-sm" variant="ghost-muted" aria-label={t("open.folder")} onClick={() => void actions.openExternal(folder.path, "folder")}>
            <FolderOpenIcon />
          </Button>
        </Tip>
      ) : null}
      {onReset ? (
        <Tip label={t("storage.useDefault")}>
          <Button size="icon-sm" variant="ghost-muted" aria-label={t("storage.useDefault")} disabled={disabled} onClick={onReset}>
            <RotateCcwIcon />
          </Button>
        </Tip>
      ) : null}
      {onChange ? (
        <Button size="sm" variant="outline" disabled={disabled} onClick={onChange}>
          {busy ? <Spinner className="size-3.5" /> : null}
          {t("storage.change")}
        </Button>
      ) : null}
    </Row>
  );
}

function AboutSection() {
  const t = useT();
  const app = useStore((s) => s.app);
  return (
    <section>
      <SectionTitle title={t("settings.about")} />
      <Group>
        <Row label={t("settings.version")}>
          <span className="font-mono text-xs text-muted-foreground">{app?.version} R32</span>
        </Row>
        <Row label={t("settings.host")}>
          <span className="font-mono text-xs text-muted-foreground">
            {app?.hostname} · {app?.platform}
          </span>
        </Row>
        <Row label={t("settings.protocol")}>
          <span className="font-mono text-xs text-muted-foreground">v{app?.protocolVersion}</span>
        </Row>
      </Group>
    </section>
  );
}
