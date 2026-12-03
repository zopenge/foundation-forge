---
"@openge/forge-release-vercel": patch
---

Retry a transient Windows journal rename failure within a short budget, revalidating ownership and the exact temporary file before every retry.
