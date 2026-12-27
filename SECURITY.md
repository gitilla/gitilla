# Security Policy

## Supported Versions

Security fixes are applied to the latest released version of Gitilla.

| Version | Supported |
| ------- | --------- |
| Latest release | Yes |
| Older releases | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report them privately via [GitHub Security Advisories](https://github.com/gitilla/gitilla/security/advisories/new) on this repository.

Please include:
- A clear description of the issue and its potential impact.
- Steps to reproduce or a minimal proof of concept.
- Affected Gitilla version and operating system.

We will acknowledge receipt and work with you to verify and address the issue before any public disclosure.

## Security Model Notes

- Gitilla executes local `git` commands (and optional CLIs such as `glab`, `codex`, or `agy`) with your local user permissions.
- API keys (such as OpenRouter and TrustedRouter keys) and HTTPS credentials are stored in the operating system keychain/credential manager, never in plain-text Gitilla configuration files.
- Integrated terminal sessions run a local shell via PTY with your user privileges.

## Verifying Releases

Every Gitilla GitHub Release publishes multiple independent integrity checks alongside the installers:

1. **Keyless Sigstore/Cosign signature (`SHA256SUMS.txt.sigstore.json`)** signed via GitHub Actions OIDC on the release tag (`Cosign v3+`, or `Cosign v2.4+` with `--new-bundle-format`). Always verify `SHA256SUMS.txt` authenticity before trusting its checksums:
   ```sh
   cosign verify-blob SHA256SUMS.txt \
     --bundle SHA256SUMS.txt.sigstore.json \
     --certificate-identity "https://github.com/gitilla/gitilla/.github/workflows/release.yml@refs/tags/v<version>" \
     --certificate-oidc-issuer "https://token.actions.githubusercontent.com"
   ```
2. **SHA-256 checksums (`SHA256SUMS.txt`)** covering all release installers, updater archives, updater signatures, and `latest.json`.
   - `install.sh` enforces SHA-256 download integrity over HTTPS against `SHA256SUMS.txt` by default (failing closed if missing; set `GITILLA_ALLOW_UNVERIFIED=1` only for legacy pre-checksum releases). For independent cryptographic provenance beyond GitHub Releases, use Cosign or `gh attestation verify`.
   - Manual verification:
     ```sh
     # macOS
     shasum -a 256 --ignore-missing -c SHA256SUMS.txt

     # Linux
     sha256sum --ignore-missing -c SHA256SUMS.txt

     # Windows (PowerShell — case-insensitive comparison against SHA256SUMS.txt)
     $file = "Gitilla_<version>_x64-setup.exe"
     $actual = (Get-FileHash ".\$file" -Algorithm SHA256).Hash.ToLowerInvariant()
     $expected = (Select-String -Path .\SHA256SUMS.txt -Pattern "  $([regex]::Escape($file))$").Line.Split(" ")[0].ToLowerInvariant()
     if ($actual -ne $expected) { throw "SHA-256 mismatch!" } else { "OK: $file" }
     ```
3. **GitHub Build Provenance Attestations (SLSA)** generated directly on each platform's build runner (`actions/attest-build-provenance`) for every compiled release asset, plus `SHA256SUMS.txt` and `latest.json`:
   ```sh
   gh attestation verify <downloaded-file> \
     --repo gitilla/gitilla \
     --signer-workflow gitilla/gitilla/.github/workflows/release.yml
   ```
4. **In-app updater signatures**: Tauri's updater verifies each update archive against Gitilla's pinned minisign public key (`src-tauri/tauri.conf.json`) before installing.
