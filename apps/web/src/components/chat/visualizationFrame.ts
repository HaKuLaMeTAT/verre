import type { VisualizationResult } from "~/api/bindings/VisualizationResult";
import { client } from "~/api/client";
import bridge from "./visualizationBridge.js?raw";

const marker = "<!--__INLINE_VISUALIZATION_FRAGMENT__-->";
const hosts = "https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://esm.sh https://unpkg.com";
const fonts = "https://fonts.googleapis.com https://fonts.gstatic.com https://fonts.bunny.net";
const assets = "https://persistent.oaistatic.com/plugins/visualize/";
const imageTypes = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,/i;

export function inlineImage(value: unknown): value is string {
  return typeof value === "string" && value.length <= 8 * 1024 * 1024 && imageTypes.test(value);
}

export async function readImage(threadId: string, path: string): Promise<string | null> {
  if (inlineImage(path)) return path;
  if (/^data:/i.test(path)) return null;
  const { content } = await client().request("workspace.readVisualization", { threadId, path });
  if (content.kind === "image") return `data:${content.mimeType};base64,${content.base64}`;
  if (content.kind !== "text" || content.truncated || !/\.svg$/i.test(path)) return null;
  const { default: purify } = await import("dompurify");
  const svg = purify.sanitize(content.text, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["script", "foreignObject", "iframe", "object", "embed"],
    FORBID_ATTR: ["href", "xlink:href"],
  });
  if (!svg) return null;
  const binary = Array.from(new TextEncoder().encode(svg), (byte) => String.fromCharCode(byte)).join("");
  return "data:image/svg+xml;base64," + btoa(binary);
}

// Resolve only literal image references before any scripts run. The frame has no file-reading API.
export async function embedImages(html: string, threadId: string, path: string) {
  if (!/<img\b/i.test(html) || !/\.(?:png|jpe?g|webp|gif|svg)\b/i.test(html)) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  const base = path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  let bytes = 0;
  let count = 0;
  for (const img of template.content.querySelectorAll("img[src]")) {
    const raw = img.getAttribute("src")!.trim();
    if (/^(?:data:|blob:|https?:|\/\/)/i.test(raw)) continue;
    if (!/\.(?:png|jpe?g|webp|gif|svg)$/i.test(raw)) continue;
    if (++count > 24 || bytes > 16 * 1024 * 1024) break;
    let file;
    try {
      file = decodeURIComponent(raw);
    } catch {
      continue;
    }
    const target = /^(?:[a-z]:[\\/]|[\\/])/i.test(file) ? file : base + file;
    const src = await readImage(threadId, target).catch(() => null);
    if (!src) continue;
    bytes += src.length;
    img.setAttribute("src", src);
  }
  return bytes ? template.innerHTML : html;
}

export function needsNetwork(html: string) {
  return /\bdata-lucide\s*=/.test(html) || [...hosts.split(" "), ...fonts.split(" "), assets].some((url) => html.includes(url));
}

export function frameDocument(
  html: string, kit: VisualizationResult, online: boolean, state: string | undefined, theme: string,
) {
  const libraries = online ? hosts : "";
  const csp = [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-src 'none'",
    "object-src 'none'", "connect-src data: blob:", "worker-src blob:",
    `script-src 'unsafe-inline' ${libraries} ${online ? assets : ""}`,
    `style-src 'unsafe-inline' ${libraries} ${online ? fonts + " " + assets + "charts/" : ""}`,
    `img-src data: blob: ${libraries}`, `media-src data: blob: ${libraries}`,
    `font-src data: ${libraries} ${online ? fonts : ""}`,
  ].join("; ");
  const runtime = kit.runtime ?? marker;
  const template = online ? runtime : runtime.replace(/<script\b[^>]*\bsrc=[^>]*><\/script>/gi, "");
  const css = kit.stylesheet ?? ":root{color-scheme:light dark;font:14px system-ui} [hidden]{display:none!important}";
  return `<!doctype html><html data-visualize-standalone data-theme="${theme}"><head>
    <meta charset="utf-8"><meta name="referrer" content="no-referrer">
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <style>${css}
      html,body{margin:0;min-height:0;padding:0;background:transparent}
      body{display:flow-root;overflow-wrap:anywhere}
      img{max-width:100%;height:auto}img[src^="data:image/"]{cursor:zoom-in}
      .viz-carousel-previous i:empty::after{content:"‹"} .viz-carousel-next i:empty::after{content:"›"}
    </style></head><body>
    <script type="application/json" id="verre-state">${(state ?? "null").replaceAll("<", "\\u003c")}</script>
    <script>${bridge}</script>
    ${template.replace(marker, () => html)}
    </body></html>`;
}
