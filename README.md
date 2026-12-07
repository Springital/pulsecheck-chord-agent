# PulseCheck Diagnostics — WhatsApp Booking & Paystack Deposit Agent (Chord)

An end-to-end WhatsApp AI teammate built on **TSG Labs Chord** for **PulseCheck Diagnostics** (a private diagnostic lab and dental wellness clinic in Lekki Phase 1, Lagos).

- **Live WhatsApp Simulator:** Shared directly in the submission email (kept private to protect exercise credits)
- **Live MCP Server Health:** https://pulsecheck-chord-mcp.pulsecheck-chord-mcp.workers.dev/health

Patients chat on WhatsApp to check services and live slot availability, receive a real **Paystack Test Mode** deposit checkout link, verify payment automatically before slot confirmation, and reschedule or cancel (with automated Paystack test-mode refunds when eligible).

## Repository Structure

```text
pulsecheck-chord-agent/
├── skill/
│   └── pulsecheck-booking/
│       ├── SKILL.md                          # Chord teammate instructions & guardrails
│       └── references/
│           └── catalog_and_policies.md       # Services, NGN deposit rules, prep & refund policy
├── mcp-server/
│   ├── src/
│   │   ├── catalog.ts                        # Service definitions & WAT slot helpers
│   │   ├── paystack.ts                       # Paystack Test Mode API client (blocks sk_live_*)
│   │   ├── store.ts                          # Slot hold store (Memory + optional Cloudflare KV)
│   │   ├── mcp.ts                            # Streamable HTTP MCP JSON-RPC 2.0 server (5 tools)
│   │   ├── worker.ts                         # Cloudflare Workers entry point
│   │   └── server.ts                         # Node.js / Render entry point
│   ├── tests/
│   │   └── mcp.test.ts                       # Automated MCP & Paystack failure-path tests
│   └── wrangler.toml                         # Cloudflare Workers config
├── docs/
│   ├── SUBMISSION_OVERVIEW.md                # Role preference, problem statement & demo script
│   ├── GO_LIVE_NOTE.md                       # Half-page clinic owner handoff note
│   └── DEPLOYMENT_FIELD_NOTES.md             # Real issues encountered building/deploying on Chord
└── render.yaml                               # Optional 1-click Render deployment blueprint
```

## MCP Tools Exposed (`POST /mcp`)

1. `list_services_and_slots` — Returns services, NGN deposits, prep instructions, and open WAT slots (excluding active 15-minute holds and confirmed bookings).
2. `create_booking_and_payment_link` — Places an idempotent 15-minute hold and calls `POST https://api.paystack.co/transaction/initialize` (test mode). Prevents double-booking and mints a fresh reference if a prior attempt failed.
3. `verify_booking_payment` — Calls `GET https://api.paystack.co/transaction/verify/{reference}` and enforces exact kobo amount matching before confirming. Explicitly handles `abandoned`, `pending`, `failed`, `reversed`, `amount_mismatch`, and Paystack API errors.
4. `cancel_or_reschedule_booking` — Enforces the 4-hour free reschedule window (preserving deposit) and 12-hour cancellation refund window (calling `POST https://api.paystack.co/refund` in test mode).
5. `get_booking_status` — Looks up an existing booking by `booking_id`, `paystack_reference`, or `patient_email`.

## Running Locally & Testing

```bash
cd mcp-server
npm install
npm run build
npm test
```

To run the local Streamable HTTP MCP server:

```bash
cp .env.example .env
# Add your Paystack sk_test_* key and MCP_AUTH_TOKEN
PAYSTACK_SECRET_KEY=sk_test_... MCP_AUTH_TOKEN=dev-token npm run dev
```

## Deploying to Public HTTPS (Cloudflare Workers)

Chord requires a public HTTPS endpoint speaking Streamable HTTP (`transport: "streamable_http"`).

```bash
cd mcp-server
npx wrangler login
npx wrangler secret put PAYSTACK_SECRET_KEY   # sk_test_* only
npx wrangler secret put MCP_AUTH_TOKEN        # random bearer token
npm run cf:deploy
```

Verify health:

```bash
curl https://<your-worker>.workers.dev/health
```

## Connecting to Chord

1. Upload `skill/pulsecheck-booking/` (as a folder or ZIP containing `SKILL.md` and `references/catalog_and_policies.md`) when creating your teammate in Chord, then **Review and publish**.
2. Register the deployed `https://<your-worker>.workers.dev/mcp` URL as a **Streamable HTTP** MCP server with `auth_type: "bearer"` and your `MCP_AUTH_TOKEN`.
3. Assign the MCP server to the teammate, enable it, run health + tool discovery, and test end-to-end in the WhatsApp Simulator (`https://chat.tsglabs.dev/`).

## AI Tools Used

- Used **Antigravity (Gemini)** as a coding and architectural pair-programmer to scaffold the TypeScript Streamable HTTP MCP server, Paystack client error-handling paths, automated `node:test` suite, and documentation drafts. All design decisions, Paystack integration semantics, clinic policies, Chord deployment steps, and field-note diagnostics were reviewed and verified end-to-end against live Paystack Test Mode and Chord.
