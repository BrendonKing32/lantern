import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, loadProjectView } from "./App";
import { startSync } from "./sync";
import { initTheme } from "./theme";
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
// novel is instant and the service worker has it for offline use.
if (!publicShare) {
  window.addEventListener("load", () => {
    setTimeout(() => loadProjectView().catch(() => {}), 0);
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
