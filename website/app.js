import { initMotion } from "./motion.js";
import {
  INSTALL_COMMAND,
  RELEASES_LATEST_URL,
  detectVisitorPlatform,
  formatBytes,
  resolveLatestRelease,
} from "./releases.js";

const lang = document.documentElement.lang?.toLowerCase().startsWith("it") ? "it" : "en";

const COPY = {
  en: {
    downloadForMacArm: "Download for macOS (Apple Silicon)",
    downloadForMacIntel: "Download for macOS (Intel)",
    downloadForMacGeneric: "Download for macOS",
    downloadForWindows: "Download for Windows (x64)",
    downloadForLinux: "Download for Linux (x64)",
    downloadLatest: "Download Gitilla",
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Copy failed",
    fallbackNote: (tag) => `Showing ${tag} (cached fallback)`,
    liveNote: (tag) => `Latest release: ${tag}`,
    assetMissing: "View on GitHub Releases",
    downloadAction: "Download",
    tourError: "This video couldn’t be played.",
    scenes: {
      graph: {
        caption: "Multi-lane commit graph with branch colors, WIP summary, and staged/unstaged changes.",
        alt: "Gitilla main workspace showing a multi-lane commit graph, local branches, tags, worktrees, and staged and unstaged changes",
      },
      staging: {
        caption: "Split diff with line-level staging, unstaging, and discard selection.",
        alt: "Gitilla split diff view with individual changed lines selected for staging and discard",
      },
      workflows: {
        caption: "Reusable multi-step branch promotion workflows with pre-flight dry-run preview.",
        alt: "Gitilla Workflows pre-flight preview showing commit counts, fast-forward checks, and SemVer tag suggestions",
      },
      conflict: {
        caption: "Side-by-side A/B merge conflict resolver with live editable output.",
        alt: "Gitilla built-in side-by-side A/B merge conflict resolver with live editable output",
      },
      gitlab: {
        caption: "GitHub Actions, GitLab CI, and self-hosted Forgejo & Gitea pipelines with job graphs, live logs, and desktop alerts.",
        alt: "Gitilla pipelines view showing a stage flow graph, ANSI job log console, and notification bell",
      },
    },
  },
  it: {
    downloadForMacArm: "Scarica per macOS (Apple Silicon)",
    downloadForMacIntel: "Scarica per macOS (Intel)",
    downloadForMacGeneric: "Scarica per macOS",
    downloadForWindows: "Scarica per Windows (x64)",
    downloadForLinux: "Scarica per Linux (x64)",
    downloadLatest: "Scarica Gitilla",
    copy: "Copia",
    copied: "Copiato",
    copyFailed: "Copia non riuscita",
    fallbackNote: (tag) => `Versione ${tag} (dati di fallback)`,
    liveNote: (tag) => `Ultima release: ${tag}`,
    assetMissing: "Apri su GitHub Releases",
    downloadAction: "Scarica",
    tourError: "Impossibile riprodurre il video.",
    scenes: {
      graph: {
        caption: "Commit graph multi-lane con colori per branch, riepilogo WIP e modifiche locali.",
        alt: "Schermata principale di Gitilla con commit graph multi-lane, branch locali, tag, worktree e modifiche locali",
      },
      staging: {
        caption: "Diff affiancato con stage, unstage e scarto a livello di singola riga.",
        alt: "Diff affiancato di Gitilla con singole righe selezionate per lo stage selettivo",
      },
      workflows: {
        caption: "Workflow multi-step riutilizzabili con anteprima di esecuzione.",
        alt: "Anteprima di esecuzione di Gitilla Workflows con conteggio commit, controlli fast-forward e tag SemVer",
      },
      conflict: {
        caption: "Risolutore di conflitti A/B affiancato con output modificabile in tempo reale.",
        alt: "Risolutore di conflitti affiancato A/B di Gitilla con output modificabile in tempo reale",
      },
      gitlab: {
        caption: "Pipeline GitHub Actions, GitLab CI e Forgejo/Gitea self-hosted con grafi dei job, log live e notifiche desktop.",
        alt: "Vista pipeline di Gitilla con grafo degli stage, log ANSI e campanella notifiche",
      },
    },
  },
};

const t = COPY[lang];
const assetBase = document.documentElement.dataset.assetBase || "./assets";

function setScreenshotPicture(pictureEl, scene, theme, altText) {
  if (!pictureEl) return;
  const source = pictureEl.querySelector("source");
  const img = pictureEl.querySelector("img");
  const suffix = theme === "light" ? "light" : "dark";
  if (source) source.srcset = `${assetBase}/screenshots/${scene}-${suffix}.webp`;
  if (img) {
    img.src = `${assetBase}/screenshots/${scene}-${suffix}.png`;
    if (altText) img.alt = altText;
  }
}

function initShowcaseControls() {
  let activeScene = "graph";
  let activeTheme = "dark";

  const heroPicture = document.getElementById("hero-picture");
  const heroPanel = document.getElementById("hero-showcase-panel");
  const heroCaption = document.getElementById("hero-caption");
  const sceneButtons = Array.from(document.querySelectorAll("[data-scene-tab]"));
  const themeButtons = Array.from(document.querySelectorAll("[data-theme-toggle]"));
  const themedPictures = Array.from(document.querySelectorAll("picture[data-scene]"));

  let stopIntro;
  function updateVisuals() {
    stopIntro?.();
    const info = t.scenes[activeScene];
    setScreenshotPicture(heroPicture, activeScene, activeTheme, info?.alt);
    if (heroCaption && info) heroCaption.textContent = info.caption;
    for (const pic of themedPictures) {
      setScreenshotPicture(pic, pic.dataset.scene, activeTheme);
    }
    for (const btn of sceneButtons) {
      const selected = btn.dataset.sceneTab === activeScene;
      btn.setAttribute("aria-selected", String(selected));
      btn.tabIndex = selected ? 0 : -1;
      if (selected && heroPanel && btn.id) {
        heroPanel.setAttribute("aria-labelledby", btn.id);
      }
    }
    for (const btn of themeButtons) {
      btn.setAttribute("aria-pressed", String(btn.dataset.themeToggle === activeTheme));
    }
  }

  for (const btn of sceneButtons) {
    btn.addEventListener("click", () => {
      activeScene = btn.dataset.sceneTab;
      updateVisuals();
    });
    btn.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const idx = sceneButtons.indexOf(btn);
      let nextIdx = idx;
      if (event.key === "ArrowRight") nextIdx = (idx + 1) % sceneButtons.length;
      else if (event.key === "ArrowLeft") nextIdx = (idx - 1 + sceneButtons.length) % sceneButtons.length;
      else if (event.key === "Home") nextIdx = 0;
      else if (event.key === "End") nextIdx = sceneButtons.length - 1;
      const next = sceneButtons[nextIdx];
      activeScene = next.dataset.sceneTab;
      updateVisuals();
      next.focus();
    });
  }

  for (const btn of themeButtons) {
    btn.addEventListener("click", () => {
      activeTheme = btn.dataset.themeToggle;
      updateVisuals();
    });
  }

  updateVisuals();
  stopIntro = initMotion();

  return {
    stopIntro() {
      stopIntro?.();
    },
  };
}

function initTour(onOpen) {
  const trigger = document.getElementById("hero-tour-trigger");
  const dialog = document.getElementById("tour-dialog");
  const video = document.getElementById("tour-video");
  const closeBtn = document.getElementById("tour-close");
  const errorBox = document.getElementById("tour-error");
  const errorText = document.getElementById("tour-error-text");

  if (!trigger || !dialog || !video || typeof dialog.showModal !== "function") {
    return;
  }

  // Progressive enhancement: only advertise dialog semantics when showModal() is supported.
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-controls", "tour-dialog");

  const videoSrc = `${assetBase}/video/gitilla-tour.mp4`;
  const posterSrc = `${assetBase}/video/gitilla-tour.webp`;
  let savedScrollY = 0;
  let savedPaddingRight = "";
  let scrollLocked = false;
  let backdropDown = false;
  let activeSession = false;

  function lockScroll() {
    if (scrollLocked) return;
    savedScrollY = window.scrollY;
    savedPaddingRight = document.body.style.paddingRight;
    const sbWidth = window.innerWidth - document.documentElement.clientWidth;
    if (sbWidth > 0) {
      document.body.style.paddingRight = `${sbWidth}px`;
    }
    document.body.classList.add("tour-scroll-locked");
    scrollLocked = true;
  }

  function unlockScroll() {
    if (!scrollLocked) return;
    document.body.classList.remove("tour-scroll-locked");
    document.body.style.paddingRight = savedPaddingRight;
    window.scrollTo(0, savedScrollY);
    scrollLocked = false;
  }

  function showMediaError() {
    if (!activeSession) return;
    if (errorText) errorText.textContent = t.tourError;
    if (errorBox) errorBox.hidden = false;
    video.hidden = true;
  }

  function resetMediaError() {
    if (errorBox) errorBox.hidden = true;
    video.hidden = false;
  }

  function openTour(event) {
    event.preventDefault();
    onOpen?.();
    activeSession = true;
    resetMediaError();
    lockScroll();

    if (!dialog.open) {
      dialog.showModal();
    }
    closeBtn?.focus();

    // Zero pre-activation media requests: assign poster and src only when activated.
    if (video.poster !== posterSrc) {
      video.poster = posterSrc;
    }
    video.preload = "auto";
    video.src = videoSrc;
    video.load();

    const playPromise = video.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => {
        // Autoplay/playback permission denied: keep poster and native controls available.
      });
    }
  }

  trigger.addEventListener("click", openTour);
  closeBtn?.addEventListener("click", () => dialog.close());

  // Genuine backdrop click outside the dialog's rendered bounds (never dismiss on controls click).
  dialog.addEventListener("pointerdown", (event) => {
    if (event.target !== dialog) {
      backdropDown = false;
      return;
    }
    const rect = dialog.getBoundingClientRect();
    const outside =
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom;
    backdropDown = outside;
  });

  dialog.addEventListener("click", (event) => {
    if (!backdropDown || event.target !== dialog) {
      backdropDown = false;
      return;
    }
    backdropDown = false;
    const rect = dialog.getBoundingClientRect();
    const outside =
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom;
    if (outside) {
      dialog.close();
    }
  });

  video.addEventListener("error", () => {
    if (!dialog.open || !video.getAttribute("src")) return;
    showMediaError();
  });

  dialog.addEventListener("close", () => {
    activeSession = false;
    video.pause();
    try {
      video.currentTime = 0;
    } catch {
      // Ignore if metadata was not yet loaded.
    }
    video.removeAttribute("src");
    video.preload = "none";
    video.load();
    resetMediaError();
    unlockScroll();
    trigger.focus({ preventScroll: true });
  });
}

function parseDownloadHash(hash) {
  const match = /^#download-(macos|windows|linux)$/.exec(hash || "");
  return match ? match[1] : null;
}

function initOsTabs() {
  document.documentElement.classList.add("js-tabs");
  const tabs = Array.from(document.querySelectorAll("[data-os-tab]"));
  const panels = Array.from(document.querySelectorAll("[data-os-panel]"));
  let userSelected = false;

  function selectOs(os, { scroll = false, instant = false, fromUser = false } = {}) {
    if (fromUser) userSelected = true;
    const valid = tabs.some((tab) => tab.dataset.osTab === os) ? os : "macos";
    for (const tab of tabs) {
      const selected = tab.dataset.osTab === valid;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    for (const panel of panels) {
      panel.hidden = panel.dataset.osPanel !== valid;
    }
    if (scroll) {
      document.getElementById("download")?.scrollIntoView({
        behavior: instant ? "instant" : "smooth",
        block: "start",
      });
    }
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => selectOs(tab.dataset.osTab, { fromUser: true }));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const idx = tabs.indexOf(tab);
      let nextIdx = idx;
      if (event.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
      else if (event.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") nextIdx = 0;
      else if (event.key === "End") nextIdx = tabs.length - 1;
      const next = tabs[nextIdx];
      selectOs(next.dataset.osTab, { fromUser: true });
      next.focus();
    });
  }

  window.addEventListener("hashchange", () => {
    const targetOs = parseDownloadHash(location.hash);
    if (targetOs) selectOs(targetOs, { scroll: true, fromUser: true });
  });

  const initialHashOs = parseDownloadHash(location.hash);
  if (initialHashOs) {
    selectOs(initialHashOs, { scroll: true, instant: true, fromUser: true });
  } else {
    selectOs("macos");
  }

  return {
    applyDetectedOs(os) {
      if (!userSelected && os && os !== "unknown") {
        selectOs(os);
      }
    },
  };
}

function initCopyButtons() {
  const buttons = Array.from(document.querySelectorAll("[data-copy-command]"));
  for (const btn of buttons) {
    btn.addEventListener("click", async () => {
      const text = btn.dataset.copyCommand || INSTALL_COMMAND;
      const original = btn.textContent;
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = t.copied;
      } catch {
        btn.textContent = t.copyFailed;
      }
      setTimeout(() => {
        btn.textContent = original || t.copy;
      }, 1800);
    });
  }
}

function applyReleaseData(release, visitor) {
  const versionEls = document.querySelectorAll("[data-release-version]");
  for (const el of versionEls) {
    el.textContent = release.tag;
    if (el.tagName === "A") el.href = release.releaseUrl || RELEASES_LATEST_URL;
  }

  const statusEl = document.getElementById("release-status-text");
  if (statusEl) {
    statusEl.textContent = release.source === "fallback" ? t.fallbackNote(release.tag) : t.liveNote(release.tag);
  }

  const releaseNotesLink = document.getElementById("release-notes-link");
  if (releaseNotesLink) {
    releaseNotesLink.href = release.releaseUrl || RELEASES_LATEST_URL;
  }

  const cards = document.querySelectorAll("[data-asset-key]");
  for (const card of cards) {
    const key = card.dataset.assetKey;
    const asset = release.assets?.[key];
    if (!asset) continue;
    const fileEl = card.querySelector("[data-asset-file]");
    const sizeEl = card.querySelector("[data-asset-size]");
    const linkEl = card.querySelector("[data-asset-link]");
    if (fileEl) fileEl.textContent = asset.name;
    if (sizeEl) sizeEl.textContent = asset.size ? formatBytes(asset.size, lang) : "";
    if (linkEl) {
      linkEl.href = asset.url || release.releaseUrl || RELEASES_LATEST_URL;
      linkEl.textContent = asset.available === false ? t.assetMissing : t.downloadAction;
    }
  }

  const primaryBtn = document.getElementById("hero-primary-download");
  const archChoice = document.getElementById("hero-arch-choice");
  const heroMetaSize = document.getElementById("hero-meta-size");

  if (!primaryBtn) return;

  if (visitor.os === "macos") {
    if (visitor.arch === "arm64" && visitor.archCertain) {
      const a = release.assets?.macosArm64;
      primaryBtn.textContent = t.downloadForMacArm;
      primaryBtn.href = a?.url || "#download-macos";
      if (heroMetaSize && a?.size) heroMetaSize.textContent = `Apple Silicon · ${formatBytes(a.size, lang)}`;
      if (archChoice) archChoice.hidden = true;
    } else {
      primaryBtn.textContent = t.downloadForMacGeneric;
      primaryBtn.href = "#download-macos";
      if (archChoice) {
        const arm = release.assets?.macosArm64;
        const x64 = release.assets?.macosX64;
        const armLink = archChoice.querySelector('[data-mac-arch="arm64"]');
        const x64Link = archChoice.querySelector('[data-mac-arch="x64"]');
        if (armLink && arm) armLink.href = arm.url;
        if (x64Link && x64) x64Link.href = x64.url;
        archChoice.hidden = false;
      }
      if (heroMetaSize && release.assets?.macosArm64?.size) {
        heroMetaSize.textContent = `macOS · ${formatBytes(release.assets.macosArm64.size, lang)}`;
      }
    }
  } else if (visitor.os === "windows") {
    const a = release.assets?.windowsExe;
    primaryBtn.textContent = t.downloadForWindows;
    primaryBtn.href = a?.url || "#download-windows";
    if (heroMetaSize && a?.size) heroMetaSize.textContent = `Windows x64 · ${formatBytes(a.size, lang)}`;
    if (archChoice) archChoice.hidden = true;
  } else if (visitor.os === "linux") {
    primaryBtn.textContent = t.downloadForLinux;
    primaryBtn.href = "#download-linux";
    if (heroMetaSize) heroMetaSize.textContent = "Linux x64 · .deb / .rpm / AppImage";
    if (archChoice) archChoice.hidden = true;
  } else {
    primaryBtn.textContent = t.downloadLatest;
    primaryBtn.href = "#download";
    if (archChoice) archChoice.hidden = true;
  }
}

async function main() {
  // Initialize all interactive UI immediately without waiting on network requests.
  const showcase = initShowcaseControls();
  initTour(() => showcase?.stopIntro());
  initCopyButtons();
  const osTabs = initOsTabs();

  const visitor = await detectVisitorPlatform();
  osTabs.applyDetectedOs(visitor.os);

  try {
    const release = await resolveLatestRelease();
    applyReleaseData(release, visitor);
  } catch {
    // Keep static HTML links intact if both live API and fallback JSON fail.
  }
}

main();
