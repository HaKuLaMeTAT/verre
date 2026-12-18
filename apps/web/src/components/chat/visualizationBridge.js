// Executed only inside the opaque-origin preview.
(() => {
  // WebView2 also installs Wry's IPC shim in opaque subframes. Remove its native transport
  // before parsing the fragment. The CSP disallows the alternative IPC fetch transport.
  if (window.chrome?.webview) {
    Object.defineProperty(window, "chrome", { value: undefined, configurable: false, writable: false });
    delete window.__VERRE_DESKTOP__;
  }
  const send = (data) => parent.postMessage({ verreVisual: true, ...data }, "*");
  const initial = JSON.parse(document.getElementById("verre-state").textContent);
  const encoder = new TextEncoder();
  window.openai = {
    widgetState: initial,
    async setWidgetState(value) {
      const state = JSON.stringify({
        modelContent: value?.modelContent ?? null,
        privateContent: value?.privateContent ?? null,
      });
      if (encoder.encode(state).length > 16384) throw new RangeError("Widget state exceeds 16 KiB");
      this.widgetState = JSON.parse(state);
      send({ state });
    },
  };
  window.addEventListener("message", ({ source, data }) => {
    if (source !== parent || (data?.theme !== "dark" && data?.theme !== "light")) return;
    document.documentElement.dataset.theme = data.theme;
    window.dispatchEvent(new CustomEvent("openai:set_globals", {
      detail: { globals: { theme: data.theme, widgetState: window.openai.widgetState } },
    }));
  });
  window.addEventListener("keydown", (event) => {
    if (event.isTrusted && event.key === "Escape" && !event.defaultPrevented) send({ escape: true });
  });
  const failed = () => send({ failed: true });
  window.addEventListener("error", failed, true);
  window.addEventListener("unhandledrejection", failed);
  document.addEventListener("securitypolicyviolation", failed);
  document.addEventListener("click", (event) => {
    const target = event.target;
    const link = target.closest("a");
    if (link && !link.getAttribute("href")?.startsWith("#")) event.preventDefault();
    if (!event.isTrusted || event.defaultPrevented || target.tagName !== "IMG" ||
        target.closest("button, a, [role=button], [onclick]")) return;
    if (target.currentSrc.startsWith("data:image/")) send({ image: target.currentSrc, alt: target.alt });
  });
  document.addEventListener("DOMContentLoaded", () => {
    let height = 0;
    const measure = () => {
      const next = Math.ceil(document.body.getBoundingClientRect().height);
      if (height === next) return;
      height = next;
      send({ height });
    };
    new ResizeObserver(measure).observe(document.body);
    measure();
  });
})();
