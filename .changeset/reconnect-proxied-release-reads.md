---
"@openge/forge-release-vercel": patch
---

Retry transient proxy failures before receiving headers on metadata GETs within the original request deadline. Uploads, promotions and alias assignments still run once.
