# Gpt Personal AI Agent

A staging-first Personal AI Agent SaaS foundation for Bangladesh and international workspaces.

## Start locally

```bash
npm install
cp .env.example .dev.vars
npx wrangler d1 create gpt-staging
```

Set the generated D1 database ID in `wrangler.toml`. Configure `RESEND_API_KEY` as a Cloudflare secret and set `EMAIL_FROM` to an address on your verified Resend domain for the staging environment. Apply migrations in order, then:

```bash
npm run db:migrate:staging
npm run dev
```

## Safety

- Staging and development only: no production deploy or migration command is enabled.
- Production secrets must be configured in Cloudflare and must never be committed.
- Existing `my-personal-ai-agent` Worker code and deployment are preserved.
- OTP delivery, Facebook integrations, payments, and messaging require provider setup and security review.

## Included foundations

- Email OTP via Resend, request throttling, five-attempt limit, and session cookies
- Workspace ownership and membership
- Workspace-scoped orders API
- D1 migrations
- Cloudflare AI binding
- Health endpoint
- Privacy and Terms documents
