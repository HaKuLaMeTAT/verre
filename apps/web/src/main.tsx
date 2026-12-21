import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { initClient } from "./api/client";
import { takeLocalToken } from "./api/session";
import { loadDesktopRecovery } from "./state/store";
import { App } from "./App";
import { ensureLocale } from "./i18n";
import { applyLanguage, applyTheme, resolvedLanguage, usePrefs } from "./state/prefs";

applyTheme();
applyLanguage();
const localToken = takeLocalToken();
await Promise.all([
  initClient(),
  loadDesktopRecovery(),
  Promise.race([
    ensureLocale(resolvedLanguage(usePrefs.getState().language)),
    new Promise<void>((resolve) => setTimeout(resolve, 500)),
  ]),
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App localToken={localToken} />
  </StrictMode>,
);
