# Personal AI Agent SaaS — Project Plan

## Goal
Build a Bangladesh-first, Android-friendly multi-workspace Personal AI Agent SaaS, with support for international customers.

## Existing system to preserve
- Cloudflare Worker: my-personal-ai-agent
- URL: https://my-personal-ai-agent.julfikerbabu132.workers.dev
- AI binding: AI
- Model: @cf/openai/gpt-oss-20b
- Preserve all existing Worker code, deployments, secrets, and backups. Do not overwrite or deploy production during initial development.

## Core requirements
1. Authentication: email OTP, otp_codes, and sessions; authenticate before /api/me.
2. Tenant isolation: workspace_id on orders, parcels, contacts, and ledger; enforce workspace scope on every read/write.
3. Integrations: encrypted connections for Facebook Page tokens and courier keys; route Messenger events by page_id to workspace.
4. Tool runtime: tool registry, workspace permissions, usage_ledger, idempotent credit deductions, and approval gates for consequential writes.
5. Payments: payments table and verified webhooks; Bangladesh-first bKash/SSLCommerz, with Stripe where appropriate.
6. Trust: Privacy Policy, Terms, audit trail, consent, and data deletion process.

## Product modules
- Orders, parcels, courier tracking, customer contacts
- Messenger and Facebook Page workflows
- Page analysis, post drafting, scheduled publishing with approval
- Income, expenses, ledger, and reports
- Product content generation and research
- AI design creation and digital product sales

## Delivery milestones
- Phase 0: inventory current Worker, source files, secrets, and backups; verify restore point.
- Phase 1: scaffold application and database migrations in staging.
- Phase 2: email OTP, sessions, workspace membership, and tenant isolation tests.
- Phase 3: workspace-scoped orders, parcels, contacts, and ledger APIs.
- Phase 4: encrypted integrations and Messenger routing.
- Phase 5: tool registry, approval gates, usage ledger, and idempotency.
- Phase 6: payment integration and webhook verification.
- Phase 7: Privacy/Terms, security review, staging tests, controlled rollout.

## Safety rules
- Never commit API tokens, passwords, OTPs, customer data, or production secrets.
- Do not delete, overwrite, or deploy the existing Worker during initial development.
- Keep staging separate from production and back up before every migration.
- Require approval before publishing, bulk messaging, changing orders, or initiating payments.
