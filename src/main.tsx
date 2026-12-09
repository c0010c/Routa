import React from "react";
import ReactDOM from "react-dom/client";
import { ensureInitialLocaleLoaded, initialLocale, isLocaleLoaded } from "./i18n";
import { semiGlobal } from "@douyinfe/semi-ui-19";
import "@douyinfe/semi-ui-19/dist/css/semi.min.css";
import "./styles/theme.css";
import App from "./App";

semiGlobal.config.createRoot = ReactDOM.createRoot;

// Keep the browser menu available during development; hide it in packaged builds.
if (import.meta.env.PROD) {
  document.addEventListener("contextmenu", (event) => {
    event.preventDefault();
  });
}

function mountApp() {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

if (isLocaleLoaded(initialLocale)) {
  mountApp();
} else {
  void ensureInitialLocaleLoaded().finally(mountApp);
}
