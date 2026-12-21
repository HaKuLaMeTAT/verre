"""Create a portable desktop ZIP and independently installable Windows host ZIPs."""

import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


def package(output, root, files):
    paths = sorted(files)
    for name in paths:
        path = root / name
        if not path.is_file() or not path.resolve().is_relative_to(root.resolve()):
            raise ValueError(f"Missing or invalid package file: {path}")
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
        for name in paths:
            archive.write(root / name, name)
    with ZipFile(output) as archive:
        if bad := archive.testzip():
            raise ValueError(f"Invalid ZIP entry: {bad}")
    print(f"{output} ({len(paths)} files)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", type=Path, help="Clean folder with the EXE and LICENSE")
    parser.add_argument("output", type=Path)
    parser.add_argument("--hosts", type=Path, help="Prebuilt host folders, if available")
    parser.add_argument("--release", default="0.7.10-R23")
    args = parser.parse_args()
    prefix = f"Verre-{args.release}"
    files = ["verre-desktop.exe", "LICENSE"]
    if (args.stage / "verification.md").is_file():
        files.append("verification.md")
    package(args.output / f"{prefix}-portable-x64.zip", args.stage, files)
    if not args.hosts:
        return
    browser = args.hosts / "browser-host"
    if browser.is_dir():
        cli = "browser-host/node_modules/@playwright/mcp/cli.js"
        files = ["browser-host/package.json", "browser-host/package-lock.json", cli]
        files.extend(
            path.relative_to(args.hosts).as_posix()
            for path in (browser / "node_modules").rglob("*")
            if path.is_file() and path != args.hosts / cli
        )
        package(args.output / f"{prefix}-browser-host-x64.zip", args.hosts, files)
    if (args.hosts / "computer-host").is_dir():
        names = ("Capture1909.exe", "CursorGuard.exe", "host.mjs", "runtime.txt")
        package(
            args.output / f"{prefix}-computer-host-x64.zip",
            args.hosts,
            [f"computer-host/{name}" for name in names],
        )


if __name__ == "__main__":
    main()
