// Verre's local MCP adapter for the installed Codex Computer Use runtime.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const bin = dirname(process.execPath);
process.env.CODEX_CLI_PATH = resolve(bin, "../../codex.exe");
const require = createRequire(process.execPath);
const { sky } = await import(pathToFileURL(require.resolve("@oai/sky")).href);
const legacy = process.platform === "win32" && Number(release().split(".")[2]) === 18363;
const capture = join(dirname(fileURLToPath(import.meta.url)), "Capture1909.exe");
const run = promisify(execFile);
const pending = new Map();
let canAsk = false;
let busy = false;
let observed;
const windows = new Map();
const send = frame => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
const text = value => ({ type: "text", text: String(value) });

// Forward Sky's per-app decision to the actual MCP client. No implicit or persistent grants.
globalThis.nodeRepl = {
  config: {},
  createElicitation({ message, meta }) {
    if (!canAsk || !busy) throw Error("Application approval requires an interactive MCP client");
    const id = randomUUID();
    return new Promise(resolve => {
      const done = result => {
        clearTimeout(timer);
        pending.delete(id);
        resolve({ action: result?.action === "accept" ? "accept" : "decline" });
      };
      const timer = setTimeout(() => done(null), 90_000);
      pending.set(id, done);
      send({ id, method: "elicitation/create", params: {
        mode: "form", message, requestedSchema: { type: "object", properties: {} },
        _meta: { ...meta, persist: [] },
      } });
    });
  },
};

const string = { type: "string", minLength: 1 };
const integer = { type: "integer" };
const target = { window: string };
const frame = { observation: string };
function tool(name, description, properties) {
  return { name, description, inputSchema: { type: "object", properties,
    required: Object.keys(properties), additionalProperties: false } };
}
const tools = [
  tool("list_windows", "List desktop windows and temporary selection IDs.", {}),
  tool("activate_window", "Activate one window selected from list_windows.", target),
  tool("get_window_state", "Observe a selected window. Returns its screenshot and a single-use observation ID.", target),
  tool("click", "Click once in the observed window using pixel coordinates from its screenshot.", { ...frame, x: integer, y: integer }),
  tool("type_text", "Type text into the focused control of the observed window.", { ...frame, text: string }),
  tool("press_key", "Press a keyboard chord in the observed window.", { ...frame, key: string }),
  tool("scroll", "Scroll at a screenshot position by a signed vertical pixel delta.", { ...frame, x: integer, y: integer, delta: integer }),
];

async function select(id) {
  const saved = windows.get(id);
  if (!saved) throw Error("Select a window from the latest list");
  const match = (await sky.list_windows()).filter(w => w.id === saved.id && w.app === saved.app);
  if (match.length !== 1) throw Error("Window no longer available");
  return sky.get_window({ id: match[0].id, app: match[0].app });
}

async function call(name, args) {
  const schema = tools.find(t => t.name === name)?.inputSchema;
  if (!schema || !args || Object.keys(args).length !== schema.required.length ||
      !schema.required.every(k => schema.properties[k].type === "integer" ?
        Number.isSafeInteger(args[k]) : typeof args[k] === "string" && args[k].length)) {
    throw Error("Invalid tool arguments");
  }
  const previous = observed;
  observed = undefined;
  if (name === "list_windows") {
    windows.clear();
    const entries = (await sky.list_windows()).map(w => {
      const window = randomUUID();
      windows.set(window, w);
      return { window, app: w.app, title: w.title };
    });
    return [text(JSON.stringify(entries))];
  }
  if (name === "activate_window") {
    await sky.activate_window({ window: await select(args.window) });
    return [text("Activated")];
  }
  if (name === "get_window_state") {
    const window = await select(args.window);
    // Sky must authorize and observe this window before any Windows capture.
    const state = await sky.get_window_state({ window, include_screenshot: true, include_text: false });
    const shot = state.screenshots[0];
    if (!shot || state.window.id !== window.id || state.window.app !== window.app) throw Error("No stable Sky observation");
    let [, mimeType, data] = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(shot.url) ?? [];
    if (legacy) {
      // On 1909 use a free-threaded Windows.Graphics.Capture frame pool for the
      // exact same HWND. Reject changed geometry instead of guessing coordinates.
      const result = await run(capture, [String(window.id), window.app.replace(/^process:/i, "")],
        { windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024 }).catch(error => {
        if (error.killed) throw Error("Windows capture timed out. Observe the window again.");
        throw Error(error.stderr?.trim() || "Windows capture failed. Check Capture1909.exe and the selected window.");
      });
      data = result.stdout.trim();
      mimeType = "image/png";
      const header = Buffer.from(data.slice(0, 32), "base64");
      if (header.length < 24 || header.readUInt32BE(16) !== shot.width || header.readUInt32BE(20) !== shot.height) {
        throw Error("Window dimensions changed. Observe again.");
      }
    }
    if (!data || !mimeType) throw Error("Unsupported screenshot");
    const observation = randomUUID();
    observed = { observation, window: args.window, shot: { id: shot.id, width: shot.width, height: shot.height }, at: Date.now() };
    return [text(JSON.stringify({ observation, width: shot.width, height: shot.height })), { type: "image", data, mimeType }];
  }
  if (!previous || previous.observation !== args.observation || Date.now() - previous.at > 120000) {
    throw Error("Observe the window again before acting");
  }
  const window = await select(previous.window);
  if (name === "type_text") await sky.type_text({ window, text: args.text });
  else if (name === "press_key") await sky.press_key({ window, key: args.key });
  else {
    const { x, y } = args;
    if (!(x >= 0 && y >= 0 && x < previous.shot.width && y < previous.shot.height)) throw Error("Outside the screenshot");
    const point = { window, screenshotId: previous.shot.id, x, y };
    if (name === "click") await sky.click(point);
    else await sky.scroll({ ...point, scrollX: 0, scrollY: args.delta });
  }
  return [text("Done. Observe again before the next action.")];
}

// 启动短期守护进程记录操作前的指针，操作结束或宿主管道断开时复核。
// 只在本机 1909 启用。检测不可用时不启动桌面操作，操作后异常不重放输入。
async function guardedCall(name, args) {
  if (!legacy) return call(name, args);
  const child = spawn(join(dirname(capture), "CursorGuard.exe"), ["--watch"],
    { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
  const exited = new Promise(resolve => {
    child.once("error", () => resolve(false));
    child.once("close", code => resolve(code === 0));
  });
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  try {
    const ready = await Promise.race([output.next(), exited]);
    if (ready?.value !== "ready") throw Error("CursorGuard.exe unavailable. Desktop action was not started.");
    return await call(name, args);
  } finally {
    child.stdin.end();
    if (!await exited) console.error("Cursor guard check failed. Verify the system pointer.");
  }
}

const input = createInterface({ input: process.stdin });
input.on("close", () => process.exit(0));
for await (const line of input) {
  let rpc;
  try { rpc = JSON.parse(line); } catch { continue; }
  const { id, method, params } = rpc;
  if (!method) { pending.get(id)?.(rpc.result); continue; }
  if (method === "notifications/cancelled") {
    if (busy && busy.id === params.requestId) for (const done of pending.values()) done(null);
    continue;
  }
  if (id == null) continue;
  const reply = result => send({ id, result });
  if (method === "initialize") {
    canAsk = !!params.capabilities?.elicitation;
    reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: "verre-computer", version: "0.7.4" } });
  } else if (method === "tools/list") reply({ tools });
  else if (method === "ping") reply({});
  else if (method !== "tools/call") send({ id, error: { code: -32601, message: "Unknown method" } });
  else if (busy) reply({ isError: true, content: [text("Finish the current desktop action first")] });
  else {
    busy = { id };
    // Keep reading stdio while an interactive approval is pending.
    guardedCall(params.name, params.arguments ?? {}).then(content => reply({ content }), error =>
      reply({ isError: true, content: [text(error.stderr?.trim() || error.message)] })
    ).finally(() => { busy = false; });
  }
}
