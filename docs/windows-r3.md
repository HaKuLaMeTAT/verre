# Build Vedex R24 on Windows x64

Run these commands in PowerShell from the repository root. Use the GNU Rust toolchain (tested with Rust 1.100.1), MinGW-w64 gcc and ar, Python 3, Node 24 and pnpm. The web build must finish before Cargo embeds its assets.

~~~powershell
pnpm.cmd --dir apps/web install --frozen-lockfile
pnpm.cmd --dir apps/web build
cargo fetch --locked --target x86_64-pc-windows-gnu
python scripts/embed-webview2.py
$env:CARGO_PROFILE_RELEASE_LTO = 'false'
$env:CARGO_PROFILE_RELEASE_CODEGEN_UNITS = '16'
cargo rustc --locked --release -p verre-desktop --bin verre-desktop -- -L "native=$PWD\target\loader-r3"
~~~

Exit the existing Verre or Vedex instance, including the tray app. Copy `target/release/verre-desktop.exe` to the destination as `Vedex.exe`. Both names select the normal profile. The original application identifier and VERRE_HOME are retained for compatibility. The release build always uses the embedded UI. Keep the matching `browser-host` and `computer-host` folders beside the EXE to use the optional desktop tools.

### Package the portable app and optional hosts

Stage `Vedex.exe` and `LICENSE` in a clean directory. Add `verification.md` if needed. Use a separate staging directory for the prebuilt hosts. The browser directory contains the Playwright MCP npm package files and installed dependencies. The Computer Use directory contains the host script, capture and cursor helpers, and a runtime.txt pointing to the local Codex resources. Check the path before distribution.

~~~powershell
python scripts/package-windows.py .\stage .\release --hosts .\addons
~~~

Omit `--hosts` for the main ZIP alone. Extract each optional ZIP into the directory containing the EXE. Browser and Chrome share the browser host. Existing Codex arguments may reference absolute paths, so keep those directories when updating in place. No host is registered by unpacking it.

The loader script packages the Microsoft loader from the locked webview2-com-sys 0.39.1 crate. Update its SDK path when upgrading that dependency. At launch the app caches the loader under `VERRE_HOME` (default `~/.verre`) and compares it with the embedded bytes before loading it. The system WebView2 runtime is still required. App data stays outside the executable.

The R3 build started on Windows 10 1909 with WebView2 installed. The smoke test covered the embedded UI, archive and storage settings, and DeepSeek Harness detection. It did not send a live DeepSeek prompt through Verre.
