import { ExpandIcon, MinimizeIcon } from "lucide-react";
import { type ReactNode, use, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { VisualizationResult } from "~/api/bindings/VisualizationResult";
import { client } from "~/api/client";
import { useT } from "~/i18n";
import { actions } from "~/state/store";
import type { VisualizationToken } from "./math";
import { AnswerContext } from "./threadContext";
import { embedImages, frameDocument, inlineImage, needsNetwork, readImage } from "./visualizationFrame";

const snapshots = new Map<string, string>();
const theme = () => document.documentElement.classList.contains("dark") ? "dark" : "light";

function useVisiblePreview<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      setVisible(true);
    }, { rootMargin: "300px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, visible };
}

export function AnswerImage({ path, alt }: { path: string; alt: string }) {
  const t = useT();
  const answer = use(AnswerContext);
  const { ref, visible } = useVisiblePreview<HTMLSpanElement>();
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const threadId = answer?.threadId;
  useEffect(() => {
    setSrc(null);
    setFailed(false);
    if (!threadId || !visible) return;
    let active = true;
    void readImage(threadId, path).catch(() => null).then((image) => {
      if (!active) return;
      if (image) setSrc(image);
      else setFailed(true);
    });
    return () => { active = false; };
  }, [threadId, path, visible]);
  return (
    <span ref={ref} className="inline-block max-w-full align-middle">
      {failed || !threadId ? (
        <span className="text-muted-foreground">{alt && `[${alt}] `}{failed ? t("preview.loadFailed") : null}</span>
      ) : src ? (
        <button type="button" className="block cursor-zoom-in" aria-label={t("image.expand")}
          onClick={() => actions.openLightbox({ src, alt })}>
          <img src={src} alt={alt} className="max-h-[60vh] max-w-full rounded-md object-contain" onError={() => setFailed(true)} />
        </button>
      ) : <span className="text-xs text-muted-foreground">{t("common.loading")}</span>}
    </span>
  );
}

function InteractiveFrame({ html, kit, title, stateKey, retry }: {
  html: string; kit: VisualizationResult; title: string; stateKey: string; retry: () => void;
}) {
  const t = useT();
  const frame = useRef<HTMLIFrameElement>(null);
  const [online, setOnline] = useState(false);
  const [failed, setFailed] = useState(false);
  const [height, setHeight] = useState(120);
  const network = useMemo(() => needsNetwork(html), [html]);
  const source = useMemo(() => frameDocument(html, kit, online, snapshots.get(stateKey), theme()), [html, kit, online, stateKey]);

  useLayoutEffect(() => {
    const element = frame.current!;
    const receive = (event: MessageEvent) => {
      if (event.source !== element.contentWindow || event.origin !== "null" || event.data?.verreVisual !== true) return;
      const { height, state, failed, image, alt } = event.data;
      if (Number.isFinite(height)) setHeight(Math.max(36, Math.min(3200, Math.ceil(height))));
      if (failed === true) setFailed(true);
      if (typeof state === "string" && state.length <= 16384 && new TextEncoder().encode(state).length <= 16384) {
        try {
          const snapshot = JSON.parse(state);
          if (snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)) {
            snapshots.delete(stateKey);
            snapshots.set(stateKey, state);
            if (snapshots.size > 64) snapshots.delete(snapshots.keys().next().value!);
          }
        } catch { /* Untrusted frame message. */ }
      }
      const openImage = inlineImage(image) && navigator.userActivation?.isActive;
      if (event.data.escape === true || openImage) element.closest<HTMLDialogElement>("dialog:modal")?.close();
      if (openImage) {
        actions.openLightbox({ src: image, alt: typeof alt === "string" ? alt.slice(0, 200) : title });
      }
    };
    const observer = new MutationObserver(() => element.contentWindow?.postMessage({ theme: theme() }, "*"));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener("message", receive);
    return () => {
      observer.disconnect();
      window.removeEventListener("message", receive);
    };
  }, [stateKey, title]);

  return (
    <>
      <iframe
        ref={frame}
        title={title}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
        className="block w-full border-0"
        style={{ height }}
        srcDoc={source}
      />
      {network && !online ? (
        <button type="button" className="text-xs text-muted-foreground underline" onClick={() => { setFailed(false); setOnline(true); }}>
          {t("visualization.online")}
        </button>
      ) : failed ? (
        <div className="text-xs text-muted-foreground">
          {t("visualization.partial")} <button type="button" className="underline" onClick={retry}>{t("common.retry")}</button>
        </div>
      ) : null}
    </>
  );
}

async function loadPreview(threadId: string, itemId: string, path: string, title: string, retry: () => void) {
  const kit = await client().request("workspace.readVisualization", { threadId, path });
  const { content } = kit;
  if (content.kind !== "text" || content.truncated || !content.text.trim()) return null;
  if (content.text.includes("data-viz-chart")) {
    const { readCharts } = await import("./visualizationChart");
    const charts = readCharts(content.text);
    if (charts && !/<script\b(?![^>]*data-viz-chart)/i.test(content.text)) {
      const { ChartFigure } = await import("./ChartFigure");
      return <div className="grid min-w-0 gap-6">{charts.map((chart, index) => <ChartFigure key={index} chart={chart} />)}</div>;
    }
  }
  const html = await embedImages(content.text, threadId, path);
  return <InteractiveFrame html={html} kit={kit} title={title} stateKey={JSON.stringify([threadId, itemId, path])} retry={retry} />;
}

export function Visualization({ visual, streaming, children }: {
  visual: VisualizationToken;
  streaming: boolean;
  children: (path: string) => ReactNode;
}) {
  const t = useT();
  const answer = use(AnswerContext);
  const { ref, visible } = useVisiblePreview<HTMLDivElement>();
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState<ReactNode>(null);
  const [attempt, setAttempt] = useState(0);
  const { path } = visual;
  const title = visual.title || path.split(/[\\/]/).at(-1)!;
  const threadId = answer?.threadId;
  const itemId = answer?.itemId;
  const image = !/\.html?$/i.test(path);
  useEffect(() => {
    setPreview(null);
    if (!visible || streaming || image || !threadId || !itemId) return;
    let cancelled = false;
    void loadPreview(threadId, itemId, path, title, () => setAttempt((last) => last + 1)).catch(() => null).then((result) => {
      if (!cancelled) setPreview(result ?? false);
    });
    return () => { cancelled = true; };
  }, [visible, streaming, image, threadId, itemId, path, title, attempt]);

  // Keep the same browsing context when expanding, including unsaved inputs and carousel position.
  function toggle() {
    const host = dialog.current!;
    host.close();
    if (!expanded) {
      host.showModal();
      setExpanded(true);
    }
  }
  return (
    <div ref={ref} className="my-4 min-w-0">
      <dialog ref={dialog} open aria-label={title} role={expanded ? "dialog" : "group"}
        className={expanded
          ? `fixed m-auto max-h-[90dvh] w-[95vw] overflow-auto rounded-xl bg-background p-4 text-foreground shadow-xl backdrop:bg-black/40 ${visual.wide ? "max-w-5xl" : "max-w-3xl"}`
          : "static m-0 w-full max-w-none overflow-visible bg-transparent p-0 text-inherit"}
        onClose={({ currentTarget }) => {
          if (currentTarget.open) return;
          currentTarget.show();
          setExpanded(false);
        }}
      >
        {image ? <AnswerImage path={path} alt={title} /> : preview === false ? (
          <div className="text-xs text-muted-foreground">
            {t("visualization.unavailable")}
            <button type="button" className="ms-2 underline" onClick={() => setAttempt(attempt + 1)}>{t("common.retry")}</button>
          </div>
        ) : preview ?? <div className="text-xs text-muted-foreground">{t("common.loading")}</div>}
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {children(path)}
          {visual.title ? <span>{visual.title}</span> : null}
          {preview || expanded ? (
            <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={toggle}>
              {expanded ? <MinimizeIcon className="size-3" /> : <ExpandIcon className="size-3" />}
              {t(expanded ? "common.close" : "image.expand")}
            </button>
          ) : null}
        </div>
      </dialog>
    </div>
  );
}
