import { isolateStorage } from "./sandbox";

// Install the in-memory store before any app module can read preferences or accounts.
// On Windows (WebView2), Wry injects __TAURI_INTERNALS__ into subframes too, so we clear it
// inside the embedded tour frame before loading the mock IPC layer.
if (window.parent !== window) {
  try {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    delete (window as unknown as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__;
  } catch {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, "__TAURI_EVENT_PLUGIN_INTERNALS__", {
      value: undefined,
      configurable: true,
      writable: true,
    });
  }
  isolateStorage(false);
  // The isolated demo talks only to local mocks, so keep polling active regardless of iframe/window focus.
  document.hasFocus = () => true;
  const params = new URLSearchParams(location.search);
  localStorage.setItem("gitilla.language", params.get("lang") === "it" ? "it" : "en");
  localStorage.setItem("gitilla.theme", params.get("theme") ?? "gitilla");
  localStorage.setItem("gitilla.multiSelectLearned", "1");
  localStorage.setItem(
    "gitilla.gitlab",
    JSON.stringify({
      connections: [{ instance: "https://gitlab.example/", username: "elena", name: "Elena Chen" }],
      repositories: {
        "/demo/acme-commerce": {
          remote: "origin",
          bindings: { origin: "https://gitlab.example/" },
        },
      },
      notifications: { mode: "failed", os: false, autoWatch: false },
    }),
  );
  void import("./TourWorkspace");
}
