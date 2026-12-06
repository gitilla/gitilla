#!/bin/sh
# Gitilla installer for macOS (Apple Silicon & Intel) and Linux (x86_64).
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/gitilla/gitilla/main/install.sh | sh
#
# Optional environment variables:
#   INSTALL_DIR  Override installation directory (default: /Applications on macOS,
#                or ~/Applications if /Applications is not writable; ~/.local/bin on Linux)

set -eu

REPO="gitilla/gitilla"
RELEASES_BASE="https://github.com/${REPO}/releases/latest/download"

log() {
  printf '%s\n' "$*"
}

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "Required command not found: $1"
}

TMP_DIR=""
cleanup() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT INT TERM

install_macos() {
  arch="$(uname -m)"
  case "$arch" in
    arm64|aarch64)
      asset="Gitilla_aarch64.app.tar.gz"
      arch_label="Apple Silicon"
      ;;
    x86_64)
      asset="Gitilla_x64.app.tar.gz"
      arch_label="Intel"
      ;;
    *)
      fail "Unsupported macOS architecture: ${arch}"
      ;;
  esac

  if [ -n "${INSTALL_DIR:-}" ]; then
    dest_dir="$INSTALL_DIR"
  elif [ -w "/Applications" ]; then
    dest_dir="/Applications"
  else
    dest_dir="${HOME}/Applications"
  fi
  mkdir -p "$dest_dir"

  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/gitilla-install.XXXXXX")"
  archive="${TMP_DIR}/${asset}"
  url="${RELEASES_BASE}/${asset}"

  log "Downloading Gitilla for macOS (${arch_label})..."
  curl -fL --progress-bar "$url" -o "$archive"

  log "Extracting Gitilla.app..."
  tar -xzf "$archive" -C "$TMP_DIR"
  [ -d "${TMP_DIR}/Gitilla.app" ] || fail "Archive did not contain Gitilla.app"

  target_app="${dest_dir}/Gitilla.app"
  if [ -e "$target_app" ]; then
    log "Replacing existing ${target_app}..."
    rm -rf "$target_app"
  fi
  mv "${TMP_DIR}/Gitilla.app" "$target_app"

  version=""
  if [ -x /usr/libexec/PlistBuddy ] && [ -f "${target_app}/Contents/Info.plist" ]; then
    version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "${target_app}/Contents/Info.plist" 2>/dev/null || true)"
  fi

  if [ -n "$version" ]; then
    log "Gitilla v${version} installed to ${target_app}"
  else
    log "Gitilla installed to ${target_app}"
  fi
  log "Launch it from Spotlight or run: open \"${target_app}\""
}

install_linux() {
  arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64) ;;
    *)
      fail "Unsupported Linux architecture: ${arch} (download manually from https://github.com/${REPO}/releases/latest)"
      ;;
  esac

  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/gitilla-install.XXXXXX")"
  manifest="${TMP_DIR}/latest.json"

  log "Fetching latest Gitilla release metadata..."
  curl -fsSL "${RELEASES_BASE}/latest.json" -o "$manifest"

  appimage_url="$(tr ',' '\n' < "$manifest" | grep -E '"url"[[:space:]]*:[[:space:]]*"[^"]*\.AppImage"' | head -n 1 | sed -E 's/.*"url"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')"
  [ -n "$appimage_url" ] || fail "Could not find Linux AppImage URL in latest.json"

  dest_dir="${INSTALL_DIR:-${HOME}/.local/bin}"
  mkdir -p "$dest_dir"
  target_bin="${dest_dir}/gitilla"

  log "Downloading Gitilla AppImage..."
  curl -fL --progress-bar "$appimage_url" -o "${TMP_DIR}/gitilla.AppImage"
  chmod +x "${TMP_DIR}/gitilla.AppImage"
  mv "${TMP_DIR}/gitilla.AppImage" "$target_bin"

  log "Gitilla installed to ${target_bin}"
  case ":${PATH}:" in
    *":${dest_dir}:"*)
      log "Run it with: gitilla"
      ;;
    *)
      log "Add ${dest_dir} to your PATH, or run it with: \"${target_bin}\""
      ;;
  esac
}

main() {
  need_cmd curl
  os="$(uname -s)"
  case "$os" in
    Darwin)
      need_cmd tar
      install_macos
      ;;
    Linux)
      install_linux
      ;;
    *)
      fail "Unsupported OS: ${os}. Download an installer from https://github.com/${REPO}/releases/latest"
      ;;
  esac
}

main "$@"
