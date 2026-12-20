import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { applyTheme, savedTheme } from "./themes";
import { I18nProvider } from "./i18n";
import ErrorBoundary from "./ErrorBoundary";
import GitCredentialsDialog from "./GitCredentialsDialog";
import "./dialogBackdrop";
import { installDiagnostics } from "./diagnostics";
import { playStartupAnimation } from "./startupAnimation";

function start() {
  installDiagnostics();
  applyTheme(savedTheme());
  playStartupAnimation();
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <I18nProvider>
        <ErrorBoundary fullScreen>
          <App />
        </ErrorBoundary>
        <GitCredentialsDialog />
      </I18nProvider>
    </React.StrictMode>,
  );
}

// Set only by `npm run sandbox`; production builds drop this branch and src/sandbox.ts.
const sandbox = import.meta.env.VITE_GITILLA_SANDBOX;
if (sandbox)
  void import("./sandbox").then(({ enterSandbox }) => {
    enterSandbox(sandbox);
    start();
  });
else start();
