# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue.

Use GitHub's private reporting: open the **Security** tab of this repository and choose **Report a vulnerability**
(https://github.com/Digital-Frontier-LDA/daintree-plugin-pi/security/advisories/new).

Include what you found, how to reproduce it (plugin version, Daintree version, OS, Pi version), and what an attacker could do with it. We will agree a fix and a disclosure date with you.

## Supported versions

Only the latest release of the plugin gets security fixes.

## Scope

In scope: this plugin's manifest (`plugin.json`), its packaged files, the skill it ships, and the scripts and tests in this repository.

Out of scope, please report upstream:

- the Pi coding agent itself: https://pi.dev
- Daintree: https://github.com/daintreehq/daintree

The worker guard in `guard/` reduces mistakes by agents; it is not a sandbox or a security boundary. A way around it is still worth reporting, but Pi itself has no sandbox, so treat the guard as defence in depth only.
