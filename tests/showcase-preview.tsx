// Dev-only English showcase harness for capturing crisp, reproducible screenshots
// of the real Gitilla UI. Production builds never import this file.
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { scene } from "../src/demoRepository";
import App from "../src/App";
import { I18nProvider } from "../src/i18n";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T extends Element>(selector: string, timeoutMs = 4000): Promise<T | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const el = document.querySelector<T>(selector);
    if (el) return el;
    await sleep(40);
  }
  return null;
}

function ShowcaseHarness() {
  useEffect(() => {
    let cancelled = false;
    async function driveScene() {
      // Wait for graph to mount and settle
      await waitFor(".commit-select", 4000);
      await sleep(250);
      if (cancelled) return;

      if (scene === "graph") {
        // Ensure Local branches and Tags are visible cleanly
        await sleep(150);
      } else if (scene === "staging") {
        // Click src/checkout/tax.ts in Unstaged changes
        const fileButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("button"));
        const taxBtn = fileButtons.find((b) => b.textContent?.includes("tax.ts"));
        taxBtn?.click();
        await waitFor(".diff-line-toggle", 3000);
        await sleep(150);
        // Switch to Split view if button is present
        const splitBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) => b.textContent?.trim() === "Split",
        );
        splitBtn?.click();
        await sleep(180);
        // Select 3 lines to showcase line-level staging
        const toggles = Array.from(document.querySelectorAll<HTMLButtonElement>(".diff-line-toggle"));
        for (const toggle of toggles.slice(1, 4)) {
          toggle.click();
          await sleep(40);
        }
        await sleep(150);
      } else if (scene === "workflows") {
        const wfBtn = document.querySelector<HTMLButtonElement>('nav.navigation-rail button[aria-label*="Workflow"]');
        wfBtn?.click();
        await waitFor(".workflows-panel, .workflow-card, .wf-card", 3000);
        await sleep(200);
        // Click Run on the first workflow to display the preflight dry-run preview
        const runBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) => /^Run(\s|$)/i.test(b.textContent?.trim() ?? "") && !b.disabled,
        );
        runBtn?.click();
        await sleep(300);
      } else if (scene === "conflict") {
        // If the merge banner has a "Show changes" button, click it so the Changes panel shows conflicted files
        const showChangesBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) => /Show changes/i.test(b.textContent?.trim() ?? ""),
        );
        showChangesBtn?.click();
        await sleep(200);
        // Click pricing.ts in Conflicts section
        const conflictBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) => b.textContent?.includes("pricing.ts"),
        );
        conflictBtn?.click();
        await waitFor(".conflict-resolution, .conflict-editor, .conflict-panel, .conflict-workspace", 3000);
        await sleep(300);
        // Resolve the first conflict block so progress bar + resolved state show cleanly
        const pickButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter((b) =>
          /Take block B/i.test(b.textContent?.trim() ?? ""),
        );
        pickButtons[0]?.click();
        await sleep(200);
      } else if (scene === "gitlab") {
        const glBtn = document.querySelector<HTMLButtonElement>('nav.navigation-rail button[aria-label*="GitLab"], nav.navigation-rail button[aria-label*="Pipeline"]');
        glBtn?.click();
        await waitFor(".gitlab-pipelines, .pipeline-stage, .pipeline-job, .gitlab-stage-column", 3000);
        await sleep(350);
        // Arm the notification bell on the running pipeline (#913)
        const bellButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-label*="Notify"], button[aria-label*="Watch"], button[aria-label*="Alert"], button[title*="Notify"], button[title*="Watch"]'));
        bellButtons[0]?.click();
        await sleep(150);
        // Open the failed integration-tests job log
        const jobBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
          b.textContent?.includes("integration-tests"),
        );
        jobBtn?.click();
        await waitFor(".gitlab-job-log", 3000);
        await sleep(250);
      }

      // Blur focus so screenshots don't show stray focus rings
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      document.documentElement.dataset.showcaseReady = "true";
    }
    void driveScene();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <I18nProvider>
      <App />
    </I18nProvider>
  );
}

createRoot(document.getElementById("root")!).render(<ShowcaseHarness />);
