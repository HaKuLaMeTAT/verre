// This preset only edits the visible extra-arguments field. Codex owns approvals.
const tools = [
  "browser_navigate", "browser_navigate_back", "browser_snapshot", "browser_click",
  "browser_type", "browser_press_key", "browser_select_option", "browser_take_screenshot",
  "browser_wait_for", "browser_tabs", "browser_close",
];

export type BrowserHost = "msedge" | "chrome";

function prefix(browser: BrowserHost) {
  return "mcp_servers.verre_" + (browser === "chrome" ? "chrome" : "browser") + "={command=";
}

function hostIndex(lines: string[], browser: BrowserHost) {
  return lines.findIndex((line, i) => lines[i - 1] === "-c" && line.startsWith(prefix(browser))
    && line.includes('default_tools_approval_mode="prompt"') && line.includes('"--isolated"'));
}

export function hasHost(args: string, browser: BrowserHost) {
  return hostIndex(args.split("\n"), browser) !== -1;
}

export function toggleHost(args: string, browser: BrowserHost, paths?: [string, string, string]) {
  const lines = args.split("\n");
  const i = hostIndex(lines, browser);
  if (i !== -1) {
    lines.splice(i - 1, 2);
    return lines.join("\n");
  }
  if (!paths) return args;
  const [node, cli, output] = paths;
  const command = [cli, "--browser", browser, "--isolated", "--sandbox", "--output-dir", output, "--idle-timeout", "300000"];
  const config = prefix(browser) + JSON.stringify(node) + ",args=" + JSON.stringify(command)
    + ',default_tools_approval_mode="prompt",enabled_tools=' + JSON.stringify(tools) + "}";
  return [args.trimEnd(), "-c", config].filter(Boolean).join("\n");
}
