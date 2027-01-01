---
"@marinoscar/platform-api": minor
"@marinoscar/platform-web": minor
---

Personal access tokens: `DELETE /api/pat/:id/permanent` removes a revoked or expired token (409 for an active one, `pat:deleted` audit); the tokens page offers Revoke and Delete separately and the identity fallback table renders cards on phones.
