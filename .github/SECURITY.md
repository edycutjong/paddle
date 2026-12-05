# Security Policy

## Supported Versions
Only the latest commit on `main` is supported.

## Reporting a Vulnerability
Please do not open a public issue. Email edy.cu@live.com with a description and reproduction steps; expect a first reply within a few days. Never include real credentials or caller phone numbers in a report.

Scope notes: the server validates `X-Twilio-Signature` on `/voice` and the `/relay` handshake, stores callers only as an HMAC, and has per-caller, concurrency, minutes and hard-cap abuse guards. Reports that bypass any of these are especially welcome.
