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

## GitHub Actions staging deployment

The `Deploy staging` workflow is manual-only. It deploys only the separate
`gpt-personal-ai-agent-staging` Worker; it does not deploy the existing
`my-personal-ai-agent` Worker or production.

Before running it, configure these repository/environment secrets in GitHub:
- `CLOUDFLARE_API_TOKEN` (Workers Scripts edit + D1 edit permissions)
- `CLOUDFLARE_ACCOUNT_ID`
- `SESSION_SECRET` (at least 32 characters; generate a unique random value)
- `RESEND_API_KEY`

Configure these GitHub Actions variables:
- `STAGING_D1_DATABASE_ID` (UUID of the dedicated staging D1 database)
- `EMAIL_FROM` (for example: `Personal AI Agent <login@your-verified-domain.example>`; use a verified Resend sender)

Run Actions → Deploy staging → Run workflow. Enable `apply_migrations`
only when you intend to apply pending migrations to the staging database.
The workflow runs the audit, typecheck, and tests before changing Cloudflare.
