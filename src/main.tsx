import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, loadProjectView } from "./App";
import { startSync } from "./sync";
import { initTheme } from "./theme";
import { deferredLoaders } from "./deferredViews";
import { pageAssets, warmDeferredViews, whenIdle } from "./warm";
// The fonts ship with the app, so Lantern makes no request to a font service and looks the
// same offline. Literata with its optical sizes (as the text grows, its shapes adjust), and
// italics; Instrument Sans and IBM Plex Mono at the weights the styles use.
import "@fontsource-variable/literata/opsz.css";
import "@fontsource-variable/literata/opsz-italic.css";
import "@fontsource-variable/instrument-sans/index.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./styles.css";

initTheme();
const publicShare = window.location.pathname.startsWith("/share/");
if (!publicShare) startSync();

// The service worker keeps the app itself on this device so it opens offline.
if (import.meta.env.PROD && !publicShare && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

// Fetch the novel view in the background once the page is up, so opening a
// novel is instant and the service worker has it for offline use. After it, and
// once the service worker controls the page, the secondary views too: they load
// on their own (src/deferredViews.ts) but must still open offline.
if (!publicShare) {
  window.addEventListener("load", () => {
    setTimeout(() => {
      const projectView = loadProjectView().catch(() => {});
      if (import.meta.env.PROD && "serviceWorker" in navigator) {
        void projectView.then(() =>
          warmDeferredViews({
            loads: deferredLoaders.map((loader) => loader.reload),
            serviceWorker: navigator.serviceWorker,
            connection: window,
            loadedAssets: pageAssets,
            idle: whenIdle,
          }),
        );
      }
    }, 0);
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
