# Security Policy

## Supported Versions

Security fixes are applied to the latest released version of Gitilla.

| Version | Supported |
| ------- | --------- |
| Latest release (`0.6.x`) | Yes |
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
- API keys (such as OpenRouter keys) and HTTPS credentials are stored in the operating system keychain/credential manager, never in plain-text Gitilla configuration files.
- Integrated terminal sessions run a local shell via PTY with your user privileges.
