---
"@openge/forge-release-vercel": patch
---

Reduce managed checkout journal overhead by sizing reads to the open file, checking sibling paths concurrently, and avoiding duplicate metadata probes. Keep file identity, content, and byte-limit checks on every observation.
