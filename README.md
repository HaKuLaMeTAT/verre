# Vedex

[简体中文](docs/readme/README.zh-CN.md) · [Build for Windows](docs/windows-r3.md) · [Original Verre project](https://github.com/EveningStudy/verre)

**Vedex is my personal Windows fork of [Verre](https://github.com/EveningStudy/verre).** I built it as a lightweight alternative to Codex Desktop so I could switch between Codex and DeepSeek Harness (DSH) in the same project. Thanks to EveningStudy and the Verre contributors for the original app.

**0.7.10 R24** is based on [Verre v0.7.10](https://github.com/EveningStudy/verre/tree/8ba145ceded18ff0203c31eaa35f4496a03d6038). The `R24` suffix tracks my own revisions. I bring in selected upstream changes and maintain this fork independently. For the official app and its releases, visit [Verre](https://github.com/EveningStudy/verre/releases).

## What I changed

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

- Listing agents or browsing history leaves unused agents stopped. Selecting DSH starts the ACP handshake while you type. Separate conversations across projects can share the initialized process until idle release or manual disconnect.
- Vedex batches consecutive text fragments and progress updates from the same MCP call. Renames and archives appear immediately and revert if saving fails. Loaded messages stay visible during reconnection.
- Minimizing the window or sending it to the tray pauses display timers and requests a lower WebView2 memory target. Background tasks and notifications continue.
- The portable app supports desktop notifications, interactive HTML and image previews. Browser and Chrome share an optional browser host. The separate Computer Use host includes a capture adapter for Windows 10 1909.

## What I left out

The interface is available in **English and Simplified Chinese**. The four agents are **Codex, DeepSeek Harness, OpenCode and Pi**. I removed custom agent registration, dictation, device pairing, remote access and the upstream updater. The desktop connects to its embedded service over loopback. Updates are manual.

## Building or switching from Verre

1. Follow the [Windows x64 build guide](docs/windows-r3.md) to produce `Vedex.exe`. The EXE bundles the WebView2 loader. Windows still needs the WebView2 runtime.
2. Quit Verre, including its tray process. Vedex reuses `%USERPROFILE%\.verre` or your existing `VERRE_HOME`. Keep your current profile and update any shortcuts or login entries that point to the old executable.
3. The main package works on its own. If you use the optional hosts, keep `browser-host` and `computer-host` beside the EXE. Enable them through Codex's extra arguments and update absolute paths if you move the installation.

[MIT license](LICENSE) · [Third-party notices](apps/web/THIRD_PARTY_NOTICES.md)
