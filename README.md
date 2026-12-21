# Vedex for Windows · R24

[简体中文](docs/readme/README.zh-CN.md) · [Build the single-file EXE](docs/windows-r3.md) · [Upstream Verre v0.7.10](https://github.com/EveningStudy/verre/tree/8ba145ceded18ff0203c31eaa35f4496a03d6038)

This fork changes how you organize projects, edit interrupted prompts and manage Codex and DeepSeek Harness (DSH) conversations. The changes below are relative to **Verre v0.7.10**. Upstream downloads do not include them. The Windows x64 build bundles the WebView2 loader and still requires the WebView2 runtime.

## Windows fork features

- **Moving from Verre.** Exit the old app, including the tray, and run `Vedex.exe` in the same directory. The app keeps the existing `~/.verre` profile, agent identities and optional host directories. Update shortcuts and any login entry pointing to the previous EXE.
- **Long conversations.** Batch adjacent text fragments and MCP progress from a single call. Tool results, errors and approvals retain their order. The desktop pauses display timers and requests a lower WebView2 memory target while minimized or in the tray. Background work and notifications remain active.
- **Agent startup.** List agents and disk history without starting unused agents. Selecting DSH starts its ACP handshake while you compose. Separate conversations can reuse the initialized process across projects until idle release or manual disconnect. Internal Codex Guardian review cards are hidden.
- The app supports English and Simplified Chinese. The available agents are Codex, DeepSeek Harness (DSH), OpenCode and Pi.
- The desktop UI talks to its embedded service over loopback. R22 removes dictation, device pairing, remote access, custom agents and the upstream updater. Install fork releases manually. Mock data is available only in development or explicit mock builds.

- Rename and archive update the view immediately. Failed saves restore the previous state. Edits queue per conversation, and long histories reuse unchanged search entries.
- Preview interactive HTML and images, receive notifications in portable builds and keep loaded content visible while reconnecting.
- Enable Browser, Chrome or Computer Use in the Codex extra arguments when needed. Extract the matching optional host ZIPs beside the executable. The main ZIP works on its own. Keep existing host folders if they are enabled. Refresh absolute paths after moving the folder. The capture adapter supports Windows 10 1909.
- The usage panel shows the available DSH balance alongside Codex limits.
- With the standard DSH ACP profile, choose the DeepSeek API model and reasoning effort before the first message. Verre reads the installed provider’s catalog without creating a throwaway conversation.
- Collapsed activity shows a short summary of commands, files, searches and tool calls. Expand the row to inspect failed attempts, exit codes and output. Interruptions and configuration errors remain visible.
- This build keeps the existing built-in agent list and supports custom ACP configuration.

## Conversations

- **Edit an interrupted prompt.** Stop the turn, then choose **Edit from here** on the latest prompt. If the composer is empty and the prompt can be restored in full, it returns directly to the composer. Earlier messages, completed turns and existing drafts still require confirmation. Rolling back removes the selected turn and later turns from history. It leaves file changes on disk.
- **Keep Codex connected.** Editing a live thread checks that thread’s background terminals and keeps the shared server attached. Verre asks before proceeding if it finds a terminal or cannot verify the result.
- **Answer questions in a dialog.** Verre enables structured questions in default mode for the Codex server it starts. Press **Esc** to keep your answers and reopen the dialog above the composer. Ordinary chat text never opens it.
- **Insert a line break** with **Alt+Enter**. **Shift+Enter** no longer inserts one.

## Sidebar and history

- All projects stay visible. Use **…** to move a project up or down. This saves the order across conversation updates and puts new projects last. The same menu restores recent-activity sorting.
- The sidebar omits the separate in-progress and archived sections. Open **Settings → Threads → Archived** to search, open or restore archived threads. Internal Codex `Guardian review` threads are excluded from child lists and counts.
- DSH history supports unversioned v0 and v3 logs, including Zstandard files and nested tool results. Setup-only legacy sessions are hidden from the default list. The original logs stay intact.

## Codex activity and approvals

| Feature | What changes |
| --- | --- |
| Cache hit rate | Below the composer, the session total shows cached input tokens divided by all input tokens, to two decimal places. Hover for the latest request and token counts. Missing totals show a dash. |
| Elapsed time | A new turn gets its own clock even when restored history lacks a turn boundary. Follow-ups within the same turn keep the original start time. |
| MCP approvals | When Codex offers session approval, allow the same tool on the same MCP server for this conversation only. |
| Notices | Low- and medium-risk automatic approvals are grouped in expandable details. Known startup banners are hidden. Rejections and configuration errors remain visible. |

## New quick chats on Windows

| Agent | Working directory |
| --- | --- |
| Codex | `%USERPROFILE%\Documents\Codex\YYYY-MM-DD\new-chat`, then `new-chat-2`, `new-chat-3`, … |
| DeepSeek Harness | Shared `%USERPROFILE%\Documents\DeepSeek` |

Existing conversations and explicitly selected project folders keep their paths.

[MIT license](LICENSE) · [Third-party notices](apps/web/THIRD_PARTY_NOTICES.md)
