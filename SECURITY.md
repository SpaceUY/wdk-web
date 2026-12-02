# Security policy

## Reporting a vulnerability

Please report security issues privately through GitHub security advisories: open the **Security** tab of this repository and choose **Report a vulnerability** (<https://github.com/SpaceUY/wdk-web/security/advisories/new>). Do not open a public issue or pull request for a vulnerability.

Include what you found, how to reproduce it and what it lets an attacker do. Never include a real seed, recovery phrase or encrypted seed in a report: use the test vector from the README or your own throwaway wallet.

## Scope

In scope: the signer runtime, the host ↔ signer message protocol, the encrypted seed format, the passkey code, the seed backup client and the security headers this repository generates. Anything that lets a page other than the configured host talk to the signer, that makes the signer sign or send without the user's confirmation or outside the configured rules, or that lets a seed or recovery phrase leave the signer is a vulnerability.

Out of scope: vulnerabilities in WDK or other dependencies (report them upstream), and the example apps' demo shortcuts (the host example keeps the encrypted seed in `localStorage`, labelled as demo only).

## Status

This is a proof of concept and has not been audited. See "Before production" in the [README](README.md).
