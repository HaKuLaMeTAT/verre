# Build the R22 desktop app on Windows x64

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

Quit any existing Verre instance, including the tray app. Copy just `target/release/verre-desktop.exe` into a separate folder and run it there. Keep the filename. The release build always uses the embedded UI. Keep the matching `browser-host` and `computer-host` folders beside the EXE to use the optional desktop tools.

The script packages the Microsoft loader from the locked webview2-com-sys 0.39.1 crate. Update its SDK path when upgrading that dependency. At launch the app caches the loader under `VERRE_HOME` (default `~/.verre`) and compares it with the embedded bytes before loading it. The system WebView2 runtime is still required. App data stays outside the executable.

The R3 build started on Windows 10 1909 with WebView2 installed. The smoke test covered the embedded UI, archive and storage settings, and DeepSeek Harness detection. It did not send a live DeepSeek prompt through Verre.
