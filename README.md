# Vedex

[简体中文](docs/readme/README.zh-CN.md) · [Build for Windows](docs/windows-r3.md) · [Original Verre project](https://github.com/EveningStudy/verre)

**Vedex is my personal Windows fork of [Verre](https://github.com/EveningStudy/verre).** I built it as a lightweight alternative to Codex Desktop so I could switch between Codex and DeepSeek Harness (DSH) in the same project. Thanks to EveningStudy and the Verre contributors for the original app.

**0.8.1 R31** is my revision of [Verre v0.8.1](https://github.com/EveningStudy/verre/tree/v0.8.1). I select upstream changes for this Windows fork.

## Recent changes

- **R31 · Long conversations.** Vedex streams command output incrementally, keeps the editor steady while answers arrive and shares one recovery request when several message fragments go missing. Every turn remains reachable from the navigation rail.
- **R30 · Drafts and questions.** This revision adopts upstream image draft recovery, model list refresh and unread controls. Vedex keeps its question dialog and restores unfinished answers when you switch conversations. The context meter shows current usage, while cache hits cover the whole conversation.

In a Windows test with 3,002 prior prompts and a simulated Codex server, median time from Enter to the first visible text fell from 962 ms to 148 ms over six follow-up turns. This measures the desktop client. Cloud model latency was outside the test.

## Choosing between Vedex and Verre

Choose Vedex for local Windows work with Codex and DSH, fixed project order, cache statistics and scheduled follow-ups. Choose [Verre](https://github.com/EveningStudy/verre/releases) for remote approvals from a phone, voice input or custom agents.

| Workflow | Verre 0.8.1 | Vedex 0.8.1 R31 |
| --- | --- | --- |
| Agents and languages | 24 built-in agents, custom ACP commands and 8 UI languages | Codex, DSH, OpenCode and Pi only. English and Simplified Chinese. |
| Projects and archives | Sidebar groups for in-progress and archived threads. Inactive projects move to Older projects. | All projects stay listed, with optional manual ordering. No in-progress group. Archives move to Settings. |
| Input and replies | Shift+Enter for a line break and optional offline dictation | Alt+Enter for a line break. No dictation. Answer structured Codex questions in a dialog and read the questions and answers directly in history. |
| First DSH message | The standard ACP flow exposes more conversation options after sending. | Choose the model and reasoning effort before sending with the standard DSH profile. See DSH balance alongside Codex limits. |
| Pinned conversations | A separate Pinned group in the sidebar | Pinned and unread conversations stay in their original group. Pinned conversations appear once, at the top. |
| Computer Use | No dedicated Windows host toggle | Optional host for window screenshots, clicks and keyboard input, with a Windows 10 1909 capture adapter. |
| Browser / Chrome | No dedicated browser host toggles | Enable Edge and Chrome separately to navigate, interact with pages and take screenshots via Playwright MCP. |
| Scheduled work | No built-in local scheduler panel | Schedule Codex or DSH prompts in new or continuing conversations. |
| Access and updates | Device pairing, remote access and upstream updates | Local embedded service only. No pairing, remote access or upstream updater. Update manually. |

## Enabling Computer Use and Browser on Windows

These optional hosts work with Codex. Vedex runs without them. Extract the add-ons you need beside `Vedex.exe`.

- **Computer Use** needs `computer-host`. Check that `computer-host/runtime.txt` points to the local Codex resources directory. Codex can list and activate authorized windows, capture their contents and use the mouse and keyboard.
- **Browser (Edge)** and **Chrome** share `browser-host` and require Node.js and the selected browser. Codex can navigate, inspect page snapshots, click, fill forms and take screenshots. Each browser opens in isolation, without taking over existing tabs or reusing personal logins.

Under **Settings → Agents → Codex → Extra arguments**, select **+ Computer Use**, **+ Browser (Edge)** or **+ Chrome** and save. The change applies to newly started Codex processes. Codex requests approval for tool calls. Update host paths if you move the installation.

## Scheduled tasks

Open **Scheduled tasks → New task**. Enter a prompt and choose once, daily, weekdays (Monday through Friday), weekly or a fixed interval in minutes. Times are local. You can run a task immediately, pause it or inspect its run history.

| Conversation mode | What happens on each run |
| --- | --- |
| New conversation each time (default) | Each run starts independently. Existing R27 tasks keep this behavior. |
| Reuse task conversation | The first run creates a dedicated conversation. Later runs continue there, keeping context across follow-ups. |
| Use an existing conversation | Search resumable conversations by title, folder or ID. The prompt goes into the selected conversation using its agent, working directory and current settings. |

**Keep Vedex running**, including in the tray. Missed runs are skipped. A busy conversation or one waiting for input skips that run. An unavailable target fails the run without opening another conversation. Normal approvals still apply. Prompts are stored in plain text in `schedules.json` in the local data directory. Keep secrets out of them.

## Other workflow changes

### Projects and conversations

- **Keep projects in a fixed order.** All projects stay visible. Move one up or down from its **…** menu to save the order. New projects go last. The same menu can restore sorting by recent activity.
- **Keep the sidebar short.** There are no separate *In progress* or *Archived* groups. Search, open or restore archived conversations under **Settings → Threads → Archived**. Internal Codex `Guardian review` tasks are omitted from the conversation list, child counts and delegation cards.
- **Edit a stopped request.** Choose **Edit from here** on the last interrupted prompt. If the composer is empty and the full prompt can be recovered, it goes straight back into the composer. Vedex asks for confirmation for earlier messages, completed turns, existing drafts or background terminals whose status is active or unknown. Rolling back removes the selected turn and subsequent turns from history. **Changes to files on disk remain.**
- **Answer Codex questions in a dialog.** Structured questions open above the composer. Press **Esc** to put the dialog aside and reopen it later with your answers intact. Use **Alt+Enter** for a line break.

### Codex and DeepSeek

| Area | Vedex behavior |
| --- | --- |
| DSH model selection | With the standard ACP profile, choose the model and reasoning effort before sending the first message. Reading the local model catalog creates no empty conversation. |
| DSH history and balance | Read older v0 and v3 logs, including Zstandard-compressed files. Hide setup-only sessions. Show the available DSH balance alongside Codex limits. |
| Codex cache | Below the composer, see the conversation's cumulative cached input tokens divided by total input tokens, to two decimal places. Hover for the latest request. |
| Elapsed time | Each new turn starts its own clock, even if restored history lacks an end marker. Follow-ups in the same turn keep the original start time. |
| MCP approvals | Where Codex offers session approval, grant it for one tool on one MCP server in the current conversation only. |
| Activity and errors | The collapsed row summarizes commands, files and tool calls. Expand it for failed attempts, exit codes and output. Routine approvals and startup notices stay out of the way. Rejections, interruptions and configuration errors remain visible. |

**New quick chats** use a working directory specific to the agent. Existing conversations and folders you select explicitly keep their paths.

| Agent | Default Windows directory |
| --- | --- |
| Codex | `%USERPROFILE%\Documents\Codex\YYYY-MM-DD\new-chat`, then `new-chat-2`, `new-chat-3`, … |
| DSH | `%USERPROFILE%\Documents\DeepSeek` shared by new quick chats |

### Long sessions and Windows integration

- R31 limits the number of decorative timeline marks while keeping every turn accessible. It delivers the first message chunk immediately, batches adjacent text from the same item and streams terminal output incrementally. Concurrent recovery requests for one conversation share a snapshot.
- Codex reads independent project settings concurrently. The selected model, reasoning effort, approvals and context stay unchanged.
- Listing agents or browsing history leaves unused agents stopped. Selecting DSH starts the ACP handshake while you type. Separate conversations across projects can share the initialized process until idle release or manual disconnect.
- Vedex batches consecutive text fragments and progress updates from the same MCP call. Renames and archives appear immediately and revert if saving fails. Loaded messages stay visible during reconnection.
- History indexing reuses previously identified Codex rollout segments. Background scans reuse database results while the database and its WAL file remain unchanged.
- Minimizing the window or sending it to the tray pauses display timers and requests a lower WebView2 memory target. Background tasks and notifications continue.
- The portable app supports desktop notifications, interactive HTML and image previews.

## Building or switching from Verre

1. Follow the [Windows x64 build guide](docs/windows-r3.md) to produce `Vedex.exe`. The EXE bundles the WebView2 loader. Windows still needs the WebView2 runtime.
2. Quit Verre, including its tray process. Vedex reuses `%USERPROFILE%\.verre` or your existing `VERRE_HOME`. Keep your current profile and update any shortcuts or login entries that point to the old executable.

[MIT license](LICENSE) · [Third-party notices](apps/web/THIRD_PARTY_NOTICES.md)
