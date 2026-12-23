#!/bin/sh
# Gitilla installer for macOS (Apple Silicon & Intel) and Linux (x86_64).
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/gitilla/gitilla/main/install.sh | sh
#
# Optional environment variables:
#   INSTALL_DIR              Override installation directory (default: /Applications on macOS,
#                            or ~/Applications if /Applications is not writable; ~/.local/bin on Linux)
#   GITILLA_VERSION          Install a specific release tag (e.g. v0.10.0); defaults to latest
#   GITILLA_ALLOW_UNVERIFIED Set to 1 to allow installing a legacy release that has no SHA256SUMS.txt

set -eu

REPO="gitilla/gitilla"
STRICT_HTTPS=1
PINNED_TAG=""
RELEASES_BASE=""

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

validate_semver_tag() {
  raw_tag="$1"
  GITILLA_TAG="$raw_tag" LC_ALL=C awk '
    BEGIN {
      tag = ENVIRON["GITILLA_TAG"]
      if (tag ~ /^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/ && index(tag, "..") == 0) {
        exit 0
      }
      exit 1
    }
  ' || fail "Invalid GITILLA_VERSION (expected SemVer like v0.10.0): ${raw_tag}"
}

resolve_releases_base() {
  if [ -n "${GITILLA_RELEASES_BASE:-}" ]; then
    RELEASES_BASE="${GITILLA_RELEASES_BASE%/}"
    case "$RELEASES_BASE" in
      *"@"*|*" "*|*"	"*|*"?"*|*"#"*|*".."*)
        fail "Refusing unsafe GITILLA_RELEASES_BASE: ${RELEASES_BASE}"
        ;;
      https://*)
        STRICT_HTTPS=1
        ;;
      http://*)
        GITILLA_BASE_URL="$RELEASES_BASE" LC_ALL=C awk '
          BEGIN {
            if (ENVIRON["GITILLA_BASE_URL"] ~ /^http:\/\/(127\.0\.0\.1|localhost):[0-9]+(\/[^ \t?#]*)?$/) exit 0
            exit 1
          }
        ' || fail "GITILLA_RELEASES_BASE must use https:// (or loopback http://127.0.0.1:<port> / http://localhost:<port>)"
        STRICT_HTTPS=0
        ;;
      *)
        fail "GITILLA_RELEASES_BASE must use https:// (or loopback http:// for local tests)"
        ;;
    esac
  elif [ -n "${GITILLA_VERSION:-}" ]; then
    case "$GITILLA_VERSION" in
      v*) PINNED_TAG="$GITILLA_VERSION" ;;
      *) PINNED_TAG="v${GITILLA_VERSION}" ;;
    esac
    validate_semver_tag "$PINNED_TAG"
    RELEASES_BASE="https://github.com/${REPO}/releases/download/${PINNED_TAG}"
  else
    RELEASES_BASE="https://github.com/${REPO}/releases/latest/download"
  fi
}

TMP_DIR=""
cleanup() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

curl_fetch() {
  if [ "$STRICT_HTTPS" -eq 1 ]; then
    curl --proto '=https' --tlsv1.2 "$@"
  else
    curl "$@"
  fi
}

compute_sha256() {
  file_path="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file_path" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file_path" | awk '{print tolower($1)}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$file_path" | awk '{print tolower($NF)}'
  else
    fail "Required SHA-256 tool not found (install sha256sum, shasum, or openssl)"
  fi
}

extract_platform_url() {
  manifest_path="$1"
  platform_key="$2"
  GITILLA_PLATFORM_KEY="$platform_key" LC_ALL=C awk '
    {
      sub(/\r$/, "")
      buf = buf $0 "\n"
    }
    END {
      p = index(buf, "\"platforms\"")
      if (p == 0) exit 1
      platforms = substr(buf, p + 11)
      if (!match(platforms, /^[ \t\n]*:[ \t\n]*\{/)) exit 1
      platforms = substr(platforms, RSTART + RLENGTH)
      key = "\"" ENVIRON["GITILLA_PLATFORM_KEY"] "\""
      pos = index(platforms, key)
      if (pos == 0) exit 1
      rest = substr(platforms, pos + length(key))
      if (!match(rest, /^[ \t\n]*:[ \t\n]*\{/)) exit 1
      rest = substr(rest, RSTART + RLENGTH)
      close_idx = index(rest, "}")
      if (close_idx == 0) exit 1
      block = substr(rest, 1, close_idx - 1)
      if (!match(block, /"url"[ \t\n]*:[ \t\n]*"[^"]+"/)) exit 1
      field = substr(block, RSTART, RLENGTH)
      sub(/^"url"[ \t\n]*:[ \t\n]*"/, "", field)
      sub(/"$/, "", field)
      print field
    }
  ' "$manifest_path"
}

validate_asset_url() {
  url="$1"
  expected_kind="$2"

  case "$url" in
    ""|*" "*|*"	"*|*"?"*|*"#"*|*".."*)
      fail "Refusing unsafe download URL: ${url}"
      ;;
  esac

  if [ -n "${GITILLA_RELEASES_BASE:-}" ]; then
    [ "${url%/*}" = "$RELEASES_BASE" ] || \
      fail "Download URL does not match GITILLA_RELEASES_BASE: ${url}"
  elif [ -n "$PINNED_TAG" ]; then
    [ "${url%/*}" = "https://github.com/${REPO}/releases/download/${PINNED_TAG}" ] || \
      fail "Download URL does not match requested release ${PINNED_TAG}: ${url}"
  else
    case "$url" in
      "https://github.com/${REPO}/releases/download/v"*) ;;
      *) fail "Refusing download URL outside https://github.com/${REPO}/releases/download/: ${url}" ;;
    esac
    rel_base="${url%/*}"
    rel_tag="${rel_base##*/}"
    validate_semver_tag "$rel_tag"
    [ "$rel_base" = "https://github.com/${REPO}/releases/download/${rel_tag}" ] || \
      fail "Unexpected release path in URL: ${url}"
  fi

  asset_name="${url##*/}"
  case "$expected_kind" in
    macos-arm64)
      GITILLA_ASSET_NAME="$asset_name" LC_ALL=C awk '
        BEGIN {
          name = ENVIRON["GITILLA_ASSET_NAME"]
          if (name ~ /^Gitilla_([0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?_)?aarch64\.app\.tar\.gz$/ && index(name, "..") == 0) exit 0
          exit 1
        }
      ' || fail "Unexpected macOS arm64 asset name: ${asset_name}"
      ;;
    macos-x64)
      GITILLA_ASSET_NAME="$asset_name" LC_ALL=C awk '
        BEGIN {
          name = ENVIRON["GITILLA_ASSET_NAME"]
          if (name ~ /^Gitilla_([0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?_)?x64\.app\.tar\.gz$/ && index(name, "..") == 0) exit 0
          exit 1
        }
      ' || fail "Unexpected macOS x64 asset name: ${asset_name}"
      ;;
    linux-appimage)
      GITILLA_ASSET_NAME="$asset_name" LC_ALL=C awk '
        BEGIN {
          name = ENVIRON["GITILLA_ASSET_NAME"]
          if (name ~ /^[A-Za-z0-9._-]+\.AppImage$/ && index(name, "..") == 0) exit 0
          exit 1
        }
      ' || fail "Unexpected Linux AppImage asset name: ${asset_name}"
      ;;
    *)
      fail "Internal error: unknown asset kind ${expected_kind}"
      ;;
  esac
}

verify_sha256() {
  file_path="$1"
  asset_name="$2"
  checksums_url="$3"
  sums_file="${TMP_DIR}/SHA256SUMS.txt"

  curl_rc=0
  http_code="$(curl_fetch -sSL -w '%{http_code}' -o "$sums_file" "$checksums_url")" || curl_rc=$?
  [ "$curl_rc" -eq 0 ] || fail "Failed to download SHA256SUMS.txt (curl exit ${curl_rc})"

  if [ "$http_code" = "404" ]; then
    if [ "${GITILLA_ALLOW_UNVERIFIED:-0}" = "1" ]; then
      log "Warning: SHA256SUMS.txt was not found at ${checksums_url}; skipping SHA-256 verification because GITILLA_ALLOW_UNVERIFIED=1."
      return 0
    fi
    fail "SHA256SUMS.txt was not found at ${checksums_url}. Refusing unverified install (set GITILLA_ALLOW_UNVERIFIED=1 only for legacy pre-checksum releases)."
  fi
  if [ "$http_code" != "200" ]; then
    fail "Failed to download SHA256SUMS.txt (HTTP ${http_code:-error})"
  fi

  expected="$(
    GITILLA_ASSET_NAME="$asset_name" LC_ALL=C awk '
      {
        sub(/\r$/, "")
        if (length($0) >= 67) {
          digest = substr($0, 1, 64)
          sep = substr($0, 65, 2)
          file = substr($0, 67)
          if ((sep == "  " || sep == " *") && file == ENVIRON["GITILLA_ASSET_NAME"]) {
            count++
            matched = tolower(digest)
          }
        }
      }
      END {
        if (count == 1) {
          print matched
        } else if (count > 1) {
          print "DUPLICATE"
        }
      }
    ' "$sums_file"
  )"

  if [ "$expected" = "DUPLICATE" ]; then
    fail "Duplicate SHA-256 entries found for ${asset_name} in SHA256SUMS.txt"
  fi
  case "$expected" in
    ""|*[!0123456789abcdef]*)
      fail "Missing or invalid SHA-256 entry for ${asset_name} in SHA256SUMS.txt"
      ;;
  esac
  [ "${#expected}" -eq 64 ] || fail "Invalid SHA-256 digest length for ${asset_name}"

  actual="$(compute_sha256 "$file_path")"
  if [ "$actual" != "$expected" ]; then
    fail "SHA-256 checksum mismatch for ${asset_name} (expected ${expected}, got ${actual})"
  fi
  log "Verified SHA-256 checksum for ${asset_name}."
}

install_macos() {
  arch="$(uname -m)"
  case "$arch" in
    arm64|aarch64)
      platform_key="darwin-aarch64"
      expected_kind="macos-arm64"
      arch_label="Apple Silicon"
      ;;
    x86_64)
      platform_key="darwin-x86_64"
      expected_kind="macos-x64"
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

  manifest="${TMP_DIR}/latest.json"
  log "Fetching Gitilla release metadata..."
  curl_fetch -fsSL "${RELEASES_BASE}/latest.json" -o "$manifest"
  url="$(extract_platform_url "$manifest" "$platform_key" || true)"
  [ -n "$url" ] || fail "Could not find ${platform_key} URL in latest.json"
  validate_asset_url "$url" "$expected_kind"
  asset_name="${url##*/}"
  release_base="${url%/*}"

  archive="${TMP_DIR}/${asset_name}"
  log "Downloading Gitilla for macOS (${arch_label})..."
  curl_fetch -fL --progress-bar "$url" -o "$archive"

  verify_sha256 "$archive" "$asset_name" "${release_base}/SHA256SUMS.txt"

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

  log "Fetching Gitilla release metadata..."
  curl_fetch -fsSL "${RELEASES_BASE}/latest.json" -o "$manifest"

  appimage_url="$(extract_platform_url "$manifest" "linux-x86_64" || true)"
  [ -n "$appimage_url" ] || fail "Could not find linux-x86_64 AppImage URL in latest.json"
  validate_asset_url "$appimage_url" "linux-appimage"

  asset_name="${appimage_url##*/}"
  release_base="${appimage_url%/*}"
  downloaded_appimage="${TMP_DIR}/${asset_name}"

  dest_dir="${INSTALL_DIR:-${HOME}/.local/bin}"
  mkdir -p "$dest_dir"
  target_bin="${dest_dir}/gitilla"

  log "Downloading Gitilla AppImage..."
  curl_fetch -fL --progress-bar "$appimage_url" -o "$downloaded_appimage"

  verify_sha256 "$downloaded_appimage" "$asset_name" "${release_base}/SHA256SUMS.txt"

  chmod +x "$downloaded_appimage"
  mv "$downloaded_appimage" "$target_bin"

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
  need_cmd awk
  resolve_releases_base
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
