import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const browserPath = process.env.CHROME_PATH || (process.platform === "win32"
  ? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
  : process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "/usr/bin/google-chrome");
assert(existsSync(browserPath), "Set CHROME_PATH to a Chromium or Edge executable");

let fixturePath = process.env.VERRE_SMOKE_FIXTURE;
if (!fixturePath) {
  const cargo = spawnSync("cargo", [
    "test", "--locked", "-p", "verre-core", "--all-features", "--test", "websocket",
    "--no-run", "--message-format=json",
  ], { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] });
  if (cargo.error) throw cargo.error;
  const cargoMessages = cargo.stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  if (cargo.status !== 0) {
    for (const entry of cargoMessages) if (entry.message?.rendered) process.stderr.write(entry.message.rendered);
    throw new Error(`Cargo fixture build exited with ${cargo.status}`);
  }
  fixturePath = cargoMessages
    .find((entry) => entry.reason === "compiler-artifact" && entry.target.name === "websocket")?.executable;
}
assert(fixturePath, "Cargo did not produce the WebSocket fixture");

const fixture = spawn(fixturePath, ["--browser-fixture"], { cwd: root, stdio: ["pipe", "pipe", "inherit"] });
const fixtureExited = once(fixture, "exit");
const profile = mkdtempSync(join(tmpdir(), "verre-browser-"));
let browser;
let browserExited;
let socket;
let sessionId;
let send;
let testError;
async function waitFor(check, description, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await Promise.resolve().then(check).catch((error) => {
      if (!/^Runtime\.evaluate: (Inspected target navigated or closed|Cannot find default execution context)/.test(error.message)) throw error;
    });
    if (result) return result;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

try {
  const lines = createInterface({ input: fixture.stdout });
  const [url] = await once(lines, "line", { signal: AbortSignal.timeout(10_000) });
  const endpoint = new URL(url);
  browser = spawn(browserPath, [
    "--headless", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0",
    "--disable-back-forward-cache",
    `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore" });
  browserExited = once(browser, "exit");
  const portFile = join(profile, "DevToolsActivePort");
  const [port, devtools] = await waitFor(() => {
    if (!existsSync(portFile)) return null;
    try {
      const parts = readFileSync(portFile, "utf8").trim().split(/\r?\n/);
      return parts.length === 2 ? parts : null;
    } catch (error) {
      if (error.code === "EBUSY" || error.code === "ENOENT" || error.code === "EACCES") return null;
      throw error;
    }
  }, "Chromium");
  socket = new WebSocket(`ws://127.0.0.1:${port}${devtools}`);
  await once(socket, "open", { signal: AbortSignal.timeout(10_000) });
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const frame = JSON.parse(data);
    pending.get(frame.id)?.(frame);
  });
  send = (method, params = {}, target = sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timeoutError = new Error(`DevTools timed out on ${method}${params.type ? ` (${params.type})` : ""}`);
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(timeoutError);
    }, 8_000);
    pending.set(id, (frame) => {
      clearTimeout(timeout);
      pending.delete(id);
      if (frame.error) reject(new Error(`${method}: ${frame.error.message}`));
      else resolve(frame.result);
    });
    socket.send(JSON.stringify({ id, method, params, ...(target ? { sessionId: target } : {}) }));
  });

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  ({ sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }));
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Browser.grantPermissions", { origin: endpoint.origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] }, null);

  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const textOnScreen = (text) => waitFor(() => evaluate(`document.body?.innerText.includes(${JSON.stringify(text)})`), text);
  const visiblePoint = (selector, text) => {
    let previous;
    return waitFor(async () => {
      const point = await evaluate(`(() => {
        const element = [...document.querySelectorAll(${JSON.stringify(selector)})].find((node) =>
          !node.disabled && node.getAttribute("aria-disabled") !== "true" && node.getClientRects().length &&
          (${JSON.stringify(text ?? null)} === null || node.innerText.trim().startsWith(${JSON.stringify(text ?? "")})));
        if (!element) return null;
        element.scrollIntoView({ block: "nearest", behavior: "instant" });
        const bounds = element.getBoundingClientRect();
        const x = bounds.x + bounds.width / 2;
        const y = bounds.y + bounds.height / 2;
        return element.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
      })()`);
      const stationary = point && point.x === previous?.x && point.y === previous.y;
      previous = point;
      return stationary ? point : null;
    }, text ?? selector);
  };
  const click = async (selector, text) => {
    const point = await visiblePoint(selector, text);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point });
  };
  const tap = async (selector, text) => {
    const point = await visiblePoint(selector, text);
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const press = async (key, windowsVirtualKeyCode) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode });
  };
  const sendPrompt = async (text) => {
    await click("textarea");
    await send("Input.insertText", { text });
    await press("Enter", 13);
  };
  const { identifier: authFault } = await send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const fetch = window.fetch.bind(window);
    const timeout = window.setTimeout.bind(window);
    window.bootstrapAttempts = 0;
    window.setTimeout = (callback, delay, ...args) =>
      timeout(callback, window.bootstrapAttempts === 2 && delay === 15000 ? 300 : delay, ...args);
    window.fetch = (input, init) => {
      if (input === "/api/auth/local") {
        window.bootstrapAttempts++;
        if (window.bootstrapAttempts === 1) return Promise.resolve(new Response(null, { status: 503 }));
        if (window.bootstrapAttempts === 2) return Promise.reject(new TypeError("Temporary connection failure"));
        if (window.bootstrapAttempts === 3) return Promise.resolve({
          ok: true,
          status: 200,
          json: () => new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
          }),
        });
      }
      return fetch(input, init);
    };
  })()` });
  await send("Page.navigate", { url: new URL(`/new?agent=fake&lang=en${endpoint.hash}`, endpoint).href });
  await textOnScreen("Connection lost. Reconnecting…");
  assert.equal(await evaluate("location.hash"), "", "redact the local token before exchanging it");
  await click("button", "Retry");
  await waitFor(() => evaluate("window.bootstrapAttempts === 2 && Boolean([...document.querySelectorAll('button')].find((node) => node.innerText.trim() === 'Retry'))"), "retry after a network failure");
  await click("button", "Retry");
  await waitFor(() => evaluate("window.bootstrapAttempts === 3 && Boolean([...document.querySelectorAll('button')].find((node) => node.innerText.trim() === 'Retry'))"), "retry after a stalled authentication response");
  await click("button", "Retry");
  await textOnScreen("Sign in required");
  assert.equal(await evaluate("window.bootstrapAttempts"), 4);
  await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: authFault });

  await click("button", "Fake device code");
  await visiblePoint("a", "https://example.test/device");
  await textOnScreen("TEST-CODE");
  await click('button[aria-label="Copy"]');
  await waitFor(async () => (await evaluate("navigator.clipboard.readText()")) === "TEST-CODE", "copied device code");
  await visiblePoint("button", "Check now");
  const { targetId: providerTab } = await send("Target.createTarget", { url: "about:blank" }, null);
  const provider = await send("Target.attachToTarget", { targetId: providerTab, flatten: true }, null);
  await send("Page.bringToFront", {}, provider.sessionId);
  await waitFor(() => evaluate("!document.hasFocus()"), "left Verre to complete sign-in");
  const completed = once(lines, "line", { signal: AbortSignal.timeout(5000) });
  fixture.stdin.write("complete-sign-in\n");
  assert.deepEqual(await completed, ["sign-in completed"]);
  await send("Page.bringToFront");
  await visiblePoint("button", "Options…");
  await send("Target.closeTarget", { targetId: providerTab }, null);
  await send("Page.navigate", { url: new URL("/settings/notifications?lang=en", endpoint).href });
  const backgroundOnly = '[role="switch"][aria-label="Only when thread is in background"]';
  await click(backgroundOnly);
  await waitFor(() => evaluate(`document.querySelector(${JSON.stringify(backgroundOnly)})?.getAttribute("aria-checked") === "false"`),
    "notifications enabled for the current thread");
  const projectDraft = new URL("/new?agent=fake&lang=en", endpoint);
  projectDraft.searchParams.set("project", profile);
  const expectDraft = (value) => waitFor(() => evaluate(`document.querySelector("textarea[data-composer]")?.value === ${JSON.stringify(value)}`), `draft: ${value}`);
  const clearDraft = async () => {
    await evaluate(`document.querySelector("textarea[data-composer]").select()`);
    await press("Backspace", 8);
    await expectDraft("");
  };
  const selectQuickChat = async () => {
    await click('button[aria-label="Project"]');
    await click('[role="option"]', "Quick chat");
    await waitFor(() => evaluate(`document.querySelector('textarea[data-composer="new"]') !== null`), "quick chat selected");
  };
  await send("Page.navigate", { url: projectDraft.href });
  await click("textarea");
  await send("Input.insertText", { text: "Unsent project notes" });
  await click('button[aria-label="New thread"]');
  await expectDraft("");
  await click("textarea");
  await send("Input.insertText", { text: "Separate quick chat" });
  await send("Page.navigate", { url: projectDraft.href });
  await expectDraft("Unsent project notes");
  await selectQuickChat();
  await expectDraft("Separate quick chat");
  await clearDraft();
  await send("Page.navigate", { url: projectDraft.href });
  await expectDraft("Unsent project notes");
  await selectQuickChat();
  await expectDraft("Unsent project notes");
  const beforeDraftReload = await evaluate("performance.timeOrigin");
  await send("Page.reload");
  await waitFor(() => evaluate(`performance.timeOrigin !== ${beforeDraftReload}`), "new document for draft restoration");
  await expectDraft("Unsent project notes");
  await clearDraft();
  assert.equal(await evaluate('localStorage.getItem("verre:drafts")'), null, "moving a draft leaves no duplicate");
  await send("Page.navigate", { url: new URL("/new?agent=fake&lang=en", endpoint).href });
  await click("button", "Options…");
  assert.equal(await evaluate(`document.body.innerText.includes("Sign in required")`), false);
  await evaluate(`(() => {
    const transmit = WebSocket.prototype.send;
    window.completionNotifications = 0;
    WebSocket.prototype.send = function (message) {
      const request = JSON.parse(message);
      if (request.method === "app.notify" && request.params.body === "Finished") window.completionNotifications++;
      return transmit.call(this, message);
    };
  })()`);
  await visiblePoint('button[aria-label="Model"]', "Native");
  const imagePath = join(profile, "attachment.png");
  writeFileSync(imagePath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  const { root: documentNode } = await send("DOM.getDocument");
  const { nodeId: attachmentInput } = await send("DOM.querySelector", { nodeId: documentNode.nodeId, selector: 'input[type="file"]' });
  assert(attachmentInput, "The composer has an attachment input");
  await evaluate(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["test"], "remote-note.txt", { type: "text/plain" }));
    document.querySelector("textarea").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  })()`);
  await textOnScreen("Add other files from the desktop app on this machine.");
  await send("DOM.setFileInputFiles", { nodeId: attachmentInput, files: [imagePath] });
  await waitFor(() => evaluate(`document.querySelector('img[src^="data:image/png"]')?.naturalWidth === 1`), "attachment preview");
  await sendPrompt("Browser regression prompt");
  await textOnScreen("Confirm?");
  assert.equal(await evaluate("window.completionNotifications"), 0, "startup idle status cannot send a completion notification");
  await visiblePoint('button[aria-label="Stop"]');
  await waitFor(() => evaluate(`Boolean(document.querySelector('[role="img"][aria-label*="5h"][aria-label*="7d"]'))`), "both short rate-limit labels");
  await waitFor(() => evaluate(`document.querySelector('img[alt="Image"]')?.naturalWidth === 1`), "sent attachment");
  await textOnScreen("Fake stream");
  await click("textarea[data-composer]");
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "1", code: "Digit1", text: "1", windowsVirtualKeyCode: 49 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "1", code: "Digit1", windowsVirtualKeyCode: 49 });
  assert.equal(await evaluate(`document.querySelector("textarea[data-composer]").value`), "1", "a digit in an empty composer stays in the draft");
  await press("Backspace", 8);
  await evaluate(`document.querySelector("textarea[data-composer]").blur()`);
  await press("1", 49);
  await visiblePoint("[data-docked-request] button", "Always allow");
  assert.equal(await evaluate(`document.querySelector("[data-docked-request] kbd")?.offsetParent`), null, "approval shortcut badges stay hidden until focused");
  await evaluate(`document.querySelector("[data-docked-request] button").focus()`);
  assert(await evaluate(`document.querySelector("[data-docked-request] kbd")?.offsetParent !== null`), "approval shortcut badges show when focused");
  for (const flag of ["repeat", "isComposing", "ctrlKey", "altKey", "metaKey"]) {
    assert(await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true, cancelable: true, ${flag}: true }))`));
  }
  assert(await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "!", shiftKey: true, bubbles: true, cancelable: true }))`));
  await sendPrompt("Follow-up while approval is pending");
  await textOnScreen("Queued");
  await evaluate(`document.querySelector("[data-docked-request] button").focus()`);
  await press("2", 50);
  await waitFor(() => evaluate("window.completionNotifications === 1"), "one completion notification after the response");
  await textOnScreen("Follow-up while approval is pending");
  await waitFor(() => evaluate(`!document.body.innerText.includes("Queued")`), "the queued message to be delivered");
  await click('button[aria-label="Stop"]');
  await waitFor(() => evaluate(`!document.querySelector('button[aria-label="Stop"]')`), "queued turn cancelled");
  assert.equal(await evaluate("window.completionNotifications"), 1, "cancelling the queued turn cannot send a completion notification");
  await click('button[aria-label="Copy response"]');
  await waitFor(async () => (await evaluate("navigator.clipboard.readText()")) === "Fake stream", "copied response");
  const duration = await visiblePoint(".group\\/turn-footer span", "4s");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...duration });
  await textOnScreen("12 in · 7 out");
  await sendPrompt("Show a reviewable failure");
  await textOnScreen("Fake reviewable failure");
  const failedChat = 'button[aria-current="page"]:has([aria-label="Failed"])';
  const failedPoint = await visiblePoint(failedChat);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "right", clickCount: 1, ...failedPoint });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "right", clickCount: 1, ...failedPoint });
  await click('[role="menuitem"]', "Mark as viewed");
  await waitFor(() => evaluate(`!document.querySelector(${JSON.stringify(failedChat)})`), "failure reminder cleared");
  await textOnScreen("Fake reviewable failure");
  assert.equal(await evaluate("window.completionNotifications"), 1, "viewing a failure cannot send a completion notification");
  await evaluate(`(() => {
    const transmit = WebSocket.prototype.send;
    window.savedChosenModel = false;
    WebSocket.prototype.send = function (message) {
      try {
        const request = JSON.parse(message);
        if (request.method === "prefs.set" && request.params?.prefs?.agentOptions?.fake?.model === "chosen") {
          const id = request.id;
          const onMessage = (event) => {
            if (typeof event.data !== "string") return;
            const reply = JSON.parse(event.data);
            if (reply.id === id) {
              window.savedChosenModel = true;
              this.removeEventListener("message", onMessage);
            }
          };
          this.addEventListener("message", onMessage);
        }
      } catch {}
      return transmit.call(this, message);
    };
  })()`);
  await click('button[aria-label="Model"]');
  await click('[role="menuitemradio"]', "Chosen");
  await visiblePoint('button[aria-label="Model"]', "Chosen");
  await waitFor(() => evaluate("window.savedChosenModel === true"), "remembered model persisted to core");
  await send("Page.navigate", { url: new URL("/new?agent=fake&lang=en", endpoint).href });
  await visiblePoint("button", "Options…");
  await visiblePoint('button[aria-label="Permissions"]', "Review");
  await visiblePoint('button[aria-label="Model"]', "Chosen");
  await send("Page.navigate", { url: new URL("/t/fake%3Alive?lang=en", endpoint).href });
  await textOnScreen("Fake reviewable failure");
  await click("button", "Search");
  const paletteInput = '[role="dialog"] input';
  const searchFor = async (text) => {
    await evaluate(`document.querySelector(${JSON.stringify(paletteInput)}).select()`);
    await send("Input.insertText", { text });
  };
  await visiblePoint(paletteInput);
  await searchFor("Browser regression prompt");
  await waitFor(() => evaluate(`Boolean(document.querySelector('[role="dialog"] mark'))`), "matching thread in search");
  await searchFor("release");
  await press("Enter", 13);
  await textOnScreen("No matching threads");
  assert(await evaluate(`Boolean(document.querySelector('header [aria-label="Live"]'))`), "fast Enter cannot release the live agent");
  await searchFor("paper");
  await textOnScreen("No matching threads");
  assert.equal(await evaluate(`document.querySelector('[role="dialog"]').innerText.includes("Themes")`), false);
  await searchFor("＞theme");
  await textOnScreen("Themes");
  await searchFor(">release");
  await visiblePoint('[role="dialog"] button', "Release agent process");
  await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }))`);
  await visiblePoint(paletteInput);
  await press("Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('[role="dialog"]')`), "closed action search");
  await click('button[aria-label="More actions"]');
  await click('[role="menuitem"]', "Release agent process");
  await textOnScreen("Background work is still running");
  await click('[role="dialog"] button', "Cancel");
  await waitFor(() => evaluate(`!document.querySelector('[role="dialog"]')`), "dismissed release confirmation");
  await click('button[aria-label="More actions"]');
  await click('[role="menuitem"]', "Release agent process");
  await click('[role="dialog"] button', "Release and end them");
  await textOnScreen("Agent process released.");
  await click("button", "Missing & temporary folders");
  const projectPath = await waitFor(() => evaluate(`document.querySelector('[class~="group/project-folder"] button[title]')?.title`), "fixture workspace");
  await click('[class~="group/project-folder"] button[aria-label="More actions"]');
  await click('[role="menuitem"]', "Archive inactive chats");
  await textOnScreen("Archive inactive chats in workspace?");
  await click('[role="dialog"] button', "Cancel");
  await waitFor(() => evaluate('!document.querySelector(\'[role="dialog"]\')'), "cancelled bulk archive");
  await click('[class~="group/project-folder"] button[aria-label="More actions"]');
  await click('[role="menuitem"]', "Archive inactive chats");
  await click('[role="dialog"] button', "Archive");
  await textOnScreen("Chats archived:");
  await sendPrompt("Resume after releasing");
  await textOnScreen("Resume after releasing");
  await click('button[aria-label="Stop"]');
  await waitFor(() => evaluate(`!document.querySelector('button[aria-label="Stop"]')`), "resumed turn cancelled");
  const edits = () => evaluate(`document.querySelectorAll('button[aria-label="Edit from here"]').length`);
  const editable = await edits();
  await evaluate(`document.querySelector("textarea[data-composer]").focus()`);
  await send("Input.insertText", { text: "Unsent notes" });
  await evaluate(`[...document.querySelectorAll('button[aria-label="Edit from here"]')].at(-1).click()`);
  await textOnScreen("Edit from this message?");
  await click('[role="dialog"] button', "Edit");
  await visiblePoint('[role="dialog"] button', "Release and edit");
  await textOnScreen("Releasing it can end those processes");
  await click('[role="dialog"] button', "Cancel");
  await waitFor(() => evaluate(`!document.querySelector('[role="dialog"]')`), "cancelled editing with background work");
  assert.equal(await edits(), editable, "cancelling keeps the original conversation");
  assert.equal(await evaluate(`document.querySelector("textarea[data-composer]").value`), "Unsent notes", "cancelling keeps the original draft");
  assert(await evaluate(`Boolean(document.querySelector('header [aria-label="Live"]'))`), "cancelling keeps the session live");
  await evaluate(`[...document.querySelectorAll('button[aria-label="Edit from here"]')].at(-1).click()`);
  await click('[role="dialog"] button', "Edit");
  await click('[role="dialog"] button', "Release and edit");
  await waitFor(() => evaluate(`document.querySelector("textarea[data-composer]").value === "Resume after releasing\\n\\nUnsent notes"`), "the edited message above the original draft");
  await waitFor(async () => (await edits()) === editable - 1, "the edited message to leave the conversation");
  await waitFor(() => evaluate(`document.activeElement?.matches("textarea[data-composer]")`), "composer focus after editing");
  await textOnScreen("Follow-up while approval is pending");
  await press("Enter", 13);
  await waitFor(async () => (await edits()) === editable || evaluate(`Boolean(document.querySelector('button[aria-label="Stop"]'))`), "the edited message to be sent");
  await click('button[aria-label="Stop"]');
  await waitFor(() => evaluate(`!document.querySelector('button[aria-label="Stop"]')`), "edited turn cancelled");
  // Live idle threads must still expose the hover archive action and undo cleanly.
  await waitFor(
    () => evaluate(`Boolean(document.querySelector('header [aria-label="Live"]')) && !document.querySelector('button[aria-label="Stop"]')`),
    "live idle thread state before hover archive",
  );
  const liveRow = await visiblePoint('button[aria-current="page"]', "Agent title");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: liveRow.x, y: liveRow.y });
  await click('button[aria-current="page"] [role="button"][aria-label="Archive"]');
  await textOnScreen("Thread archived");
  await waitFor(() => evaluate(`Boolean([...document.querySelectorAll("header span")].find((node) => node.textContent?.trim() === "Archived"))`), "live idle thread archived via hover button");
  const undoPoint = await waitFor(
    () =>
      evaluate(`(() => {
        const toast = [...document.querySelectorAll("div")].find((node) =>
          node.classList.contains("dropdown-glass") && node.innerText.includes("Thread archived"));
        const btn = toast ? [...toast.querySelectorAll("button")].find((b) => b.innerText.trim() === "Undo") : null;
        if (!btn) return null;
        const rect = btn.getBoundingClientRect();
        return rect.width > 0 ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : null;
      })()`),
    "Undo button inside Thread archived toast",
  );
  await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...undoPoint });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...undoPoint });
  await waitFor(() => evaluate(`!([...document.querySelectorAll("header span")].find((node) => node.textContent?.trim() === "Archived"))`), "live idle thread restored via undo");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
  const promptCount = await edits();
  await sendPrompt("/btw 这是什么？");
  await waitFor(() => evaluate(`document.querySelector('[data-right-drawer="side"]')?.innerText.includes("Side answer: 这是什么？")`), "side answer");
  await evaluate(`document.querySelector('[data-right-drawer="side"] textarea').focus()`);
  await send("Input.insertText", { text: "And then?" });
  await press("Enter", 13);
  await waitFor(() => evaluate(`document.querySelector('[data-right-drawer="side"]').innerText.includes("Side answer: And then?")`), "second side question");
  assert.equal(await edits(), promptCount, "side questions stay out of the conversation");
  assert.equal(await evaluate(`document.querySelector("textarea[data-composer]").value`), "", "a side question clears the composer");
  await click('[data-right-drawer="side"] button[aria-label="Close"]');
  await waitFor(() => evaluate(`!document.querySelector("[data-right-drawer]")`), "closed side panel");
  await click("button", "Search");
  await click('[role="dialog"] input');
  await send("Input.insertText", { text: "Browser regression prompt" });
  await waitFor(() => evaluate(`document.querySelector('[role="dialog"] mark')?.textContent === "Browser regression prompt"`), "full-text search result");
  await click('[role="dialog"] button:has(mark)');
  await waitFor(() => evaluate(`!document.querySelector('[role="dialog"]')`), "closed search dialog");
  await click('button[aria-label="Settings"]');
  await waitFor(() => evaluate(`location.pathname.startsWith("/settings")`), "settings view");
  await send("Page.navigate", { url: new URL("/t/fake%3Ahistory?lang=en", endpoint).href });
  await textOnScreen("History line 450");
  await textOnScreen("Score by level");
  await textOnScreen("Relative count");
  await textOnScreen("62%");
  await textOnScreen("Only files in this conversation");
  await textOnScreen("Could not load this file.");
  await textOnScreen("This visualization can’t be previewed offline");
  assert.equal(await evaluate(`document.body.innerText.split("Could not load this file.").length - 1`), 1, "malformed chart JSON must not show load failure");
  assert.equal(await evaluate(`document.body.innerText.split("This visualization can’t be previewed offline").length - 1`), 2, "both non-chart HTML and malformed JSON fall back cleanly");
  assert.equal(await evaluate(`document.querySelectorAll('figure[data-chart="line"] circle').length`), 3, "missing measurements stay missing");
  assert.equal(await evaluate(`document.querySelectorAll('figure[data-chart="bar"] rect').length`), 3);
  assert.equal(await evaluate(`document.querySelectorAll("[data-chart]").length`), 3, "inline code must stay literal");
  assert.equal(await evaluate(`document.querySelector('sup[title="turn1view0, turn2search1"]')?.textContent`), "[1, 2]");
  assert.equal(await evaluate(`!!window.untrusted || performance.getEntriesByType("resource").some(entry => entry.name.endsWith("/must-not-load"))`), false);
  await evaluate(`document.querySelector('[data-chart="line"] svg').focus()`);
  await press("Home", 36);
  await textOnScreen("40%");
  await click("button", "View full image");
  await waitFor(() => evaluate(`document.querySelectorAll('[role="dialog"] [data-chart]').length === 2`), "expanded chart comparison");
  await press("Escape", 27);
  await waitFor(() => evaluate(`!document.querySelector('[role="dialog"]')`), "closed chart comparison");
  const timeline = await evaluate(`(() => {
    const box = document.querySelector("[data-item-id]").closest(".overflow-y-auto").getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`);
  const historyStart = `[...document.querySelectorAll("[data-item-id]")].some((node) => node.innerText.trim() === "History item 1")`;
  for (let wheel = 0; wheel < 120 && !(await evaluate(historyStart)); wheel++) {
    await send("Input.dispatchMouseEvent", { type: "mouseWheel", ...timeline, deltaX: 0, deltaY: -900 });
    await delay(40);
  }
  await waitFor(() => evaluate(historyStart), "scrolling up reaches the first item without the load button");
  assert.equal(await evaluate(`[...document.querySelectorAll("button")].some((node) => node.innerText.includes("Load older messages"))`), false);
  const renderedRows = () => evaluate(`document.querySelectorAll("main [data-row-id]").length`);
  assert(await renderedRows() <= 100, "the earliest page must not render the entire conversation");
  assert.equal(await evaluate(`document.body.innerText.includes("History line 450")`), false);
  const historyEnd = `document.body.innerText.includes("History line 450")`;
  for (let wheel = 0; wheel < 120 && !(await evaluate(historyEnd)); wheel++) {
    await send("Input.dispatchMouseEvent", { type: "mouseWheel", ...timeline, deltaX: 0, deltaY: 900 });
    await delay(40);
    assert(await renderedRows() <= 100, "scrolling forward keeps the rendered window bounded");
  }
  await textOnScreen("History line 450");
  // Advance to the final 100-row window while staying above BOTTOM_SLACK, then test entering
  // follow inside BOTTOM_SLACK (3-47px above end) and settling to exact bottom.
  for (let step = 0; step < 5 && !(await evaluate(`document.body.innerText.includes("Relative count")`)); step++) {
    await evaluate(`(() => { const el = document.querySelector("[data-item-id]").closest(".overflow-y-auto"); el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 160); })()`);
    await delay(100);
  }
  await textOnScreen("Relative count");
  assert.equal(await renderedRows(), 100, "tail window stays at 100 rows before exact-bottom follow");
  await evaluate(`(() => { const el = document.querySelector("[data-item-id]").closest(".overflow-y-auto"); el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 24); })()`);
  await delay(50);
  await send("Input.dispatchMouseEvent", { type: "mouseWheel", ...timeline, deltaX: 0, deltaY: 8 });
  await waitFor(() => evaluate(`![...document.querySelectorAll("button")].some((b) => b.innerText.includes("Jump to latest"))`), "re-entered follow inside bottom slack");
  await send("Input.dispatchMouseEvent", { type: "mouseWheel", ...timeline, deltaX: 0, deltaY: 120 });
  await waitFor(async () => await renderedRows() === 60, "settling at exact bottom trims the window cleanly");
  await send("Input.dispatchMouseEvent", { type: "mouseWheel", ...timeline, deltaX: 0, deltaY: -400 });
  await click("button", "Jump to latest");
  await waitFor(async () => await renderedRows() === 60, "jumping to the latest page trims the window");
  await textOnScreen("Score by level");
  await send("Page.navigate", { url: new URL("/t/fake%3Alive?lang=en", endpoint).href });
  await textOnScreen("Resume after releasing");
  const beforeHistoryReload = await evaluate("performance.timeOrigin");
  await send("Page.reload");
  await waitFor(() => evaluate(`performance.timeOrigin !== ${beforeHistoryReload}`), "reloaded live history");
  await textOnScreen("Fake stream");
  await textOnScreen("Follow-up while approval is pending");
  assert.equal(await evaluate(`document.body.innerText.split("Browser regression prompt").length - 1`), 1);
  await sendPrompt("Keep an active thread visible through filters");
  await waitFor(() => evaluate(`Boolean(document.querySelector('button[aria-label="Stop"]'))`), "running turn");
  // Switching away and back into an overflowing running thread must land pinned to the bottom.
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 360, deviceScaleFactor: 1, mobile: false });
  await click('button[aria-label="Settings"]');
  await waitFor(() => evaluate(`location.pathname.startsWith("/settings")`), "settings before returning to running thread");
  await click('button[class*="group/sidebar-row"]', "Agent title");
  await textOnScreen("Keep an active thread visible through filters");
  await waitFor(
    () =>
      evaluate(`(() => {
        const el = [...document.querySelectorAll("div")].find((d) =>
          d.className.includes("overflow-y-auto") && d.className.includes("overscroll-contain") && d.className.includes("flex-1"));
        if (!el) return false;
        const maxTop = el.scrollHeight - el.clientHeight;
        const dist = maxTop - el.scrollTop;
        const jump = [...document.querySelectorAll("button")].some((b) => b.innerText.includes("Jump to latest"));
        return maxTop > 80 && dist <= 2 && !jump;
      })()`),
    "overflowing running thread pinned to bottom after switching back",
  );
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor(() => evaluate("innerHeight === 900 && document.documentElement.clientHeight === 900"), "restored desktop viewport");
  await click('main header button[aria-label="More actions"]');
  await waitFor(() => evaluate(`(() => {
    const menu = document.querySelector('[role="menu"][data-open]:not([data-starting-style])');
    return menu?.contains(document.activeElement) && !menu.getAnimations().length;
  })()`), "opened More actions menu");
  await click('[role="menuitem"]', "Archive");
  await waitFor(() => evaluate(`!document.querySelector('[role="menu"]')`), "closed More actions menu");
  await textOnScreen("Archived");
  await click('button[aria-label="Filter"]');
  await click('[role="menuitemcheckbox"]', "CLI");
  await waitFor(() => evaluate(`document.querySelector('[role="menuitemcheckbox"][aria-checked="true"]')?.innerText.trim() === "CLI"`), "CLI history filter");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await send("Page.navigate", { url: new URL("/new?agent=fake&lang=en", endpoint).href });
  await tap('button[aria-label="Model"]');
  await tap('[role="menuitemradio"]', "Native");
  await visiblePoint('button[aria-label="Model"]', "Native");
  await tap('button[aria-label="Model"]');
  await tap('[role="menuitemradio"]', "Chosen");
  await visiblePoint('button[aria-label="Model"]', "Chosen");
  await tap('button[aria-label="Toggle sidebar"]');
  await textOnScreen("Active");
  await tap('[role="dialog"] button', "Agent title");
  await textOnScreen("Keep an active thread visible through filters");
  await tap('button[aria-label="Stop"]');
  await waitFor(() => evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), "mobile viewport without horizontal overflow");
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const notePath = join(profile, "attachment notes.txt");
  writeFileSync(notePath, "Path attachment fixture");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const callbacks = new Map();
    const subscriptions = new Map();
    let nextId = 0;
    window.__VERRE_DESKTOP__ = { platform: "windows", chrome: "custom" };
    window.__TAURI_INTERNALS__ = {
      transformCallback(callback) {
        callbacks.set(++nextId, callback);
        return nextId;
      },
      async invoke(method, args) {
        if (method === "plugin:event|listen") {
          subscriptions.set(args.handler, args.event);
          return args.handler;
        }
        if (method === "plugin:event|unlisten") subscriptions.delete(args.eventId);
        if (method === "plugin:dialog|open") {
          return new Promise((resolve) => {
            window.finishFilePicker = () => resolve(${JSON.stringify([notePath])});
          });
        }
      }
    };
    const dropHandlers = () => [...subscriptions]
      .filter(([, event]) => event === "tauri://drag-drop")
      .map(([id]) => callbacks.get(id));
    window.desktopDropReady = () => dropHandlers().length > 0;
    window.dropDesktopFiles = (paths) => {
      for (const handleDrop of dropHandlers()) handleDrop({ payload: { paths } });
    };
  })()` });
  await send("Page.navigate", { url: new URL("/t/fake%3Alive?lang=en", endpoint).href });
  await textOnScreen("Keep an active thread visible through filters");
  await waitFor(() => evaluate("window.desktopDropReady?.()"), "desktop file drop subscription");
  await evaluate(`dropDesktopFiles(${JSON.stringify([imagePath])})`);
  const composerImage = `document.querySelector('img[alt=""][src^="data:image/png"]')?.naturalWidth === 1`;
  await waitFor(() => evaluate(composerImage), "native bridge image preview");
  await click('button[aria-label="Add"]');
  await click('[role="menuitem"]', "Attach");
  await waitFor(() => evaluate(`typeof finishFilePicker === "function"`), "native file picker");
  await click('button[aria-label="New thread"]');
  await waitFor(() => evaluate(`location.pathname.startsWith("/new")`), "new thread view");
  await evaluate(`finishFilePicker()`);
  assert.equal(await evaluate(`document.querySelector("textarea")?.value ?? ""`), "", "The file picker must not edit the new draft");
  await evaluate(`history.back()`);
  await waitFor(() => evaluate(composerImage), "original attachment after navigating back");
  await waitFor(() => evaluate(`document.querySelector("textarea")?.value.includes(${JSON.stringify(`@${notePath}`)})`), "native file mention in the original draft");
  await click("textarea");
  await press("End", 35);
  await send("Input.insertText", { text: "Desktop attachment regression" });
  await press("Enter", 13);
  await textOnScreen("Desktop attachment regression");
  await waitFor(() => evaluate(`[...document.querySelectorAll(".truncate")].some((node) => node.textContent === ${JSON.stringify(notePath)})`), "sent path attachment");
  await click('button[aria-label="Stop"]');
  await sendPrompt("Request approval before stop");
  await visiblePoint("[data-docked-request] button", "Allow once");
  await click('button[aria-label="Stop"]');
  await waitFor(() => evaluate(`!document.querySelector('[data-docked-request], button[aria-label="Stop"]')`), "cancelled approval and idle composer");

  assert.equal(await evaluate('Boolean(document.querySelector(\'button[aria-label="Voice input"]\'))'), false);
  await send("Page.navigate", { url: new URL("/settings/about?lang=en&mock=1", endpoint).href });
  await textOnScreen("Version");
  assert.equal(await evaluate('/Remote access|Check for updates|Voice input/.test(document.body.innerText)'), false);
  console.log("Local browser smoke passed");
} catch (error) {
  testError = error;
  if (send && sessionId && socket.readyState === WebSocket.OPEN) {
    const page = await send("Runtime.evaluate", { expression: "document.body?.innerText.slice(0, 1500)", returnByValue: true }).catch(() => null);
    if (page?.result?.value) process.stderr.write(`${page.result.value}\n`);
  }
  throw error;
} finally {
  if (send && socket.readyState === WebSocket.OPEN) {
    await send("Browser.close", {}, null).catch(() => {});
  }
  socket?.close();
  if (browser) {
    const closed = await Promise.race([
      browserExited.then(() => true, () => true),
      delay(5_000, false, { ref: false }),
    ]);
    if (!closed) {
      browser.kill();
      await browserExited.catch(() => {});
    }
  }
  fixture.stdin.end();
  const stopped = await Promise.race([fixtureExited.then(() => true), delay(8_000, false, { ref: false })]);
  if (!stopped) {
    fixture.kill();
    await fixtureExited;
  }
  try {
    await rm(profile, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
  } catch (cleanupError) {
    if (!testError) throw cleanupError;
    console.error(cleanupError);
  }
}
