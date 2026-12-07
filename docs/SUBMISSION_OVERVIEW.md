# TSG Labs Build Exercise Submission — Oluwatobi Faboya

## Role Preference
**Technical Product Management** and **Forward-Deployed Engineering**

## Live Links
- **WhatsApp Simulator (Live Agent):** Shared privately in the submission email
- **Hosted Streamable HTTP MCP Server (`/health`):** https://pulsecheck-chord-mcp.pulsecheck-chord-mcp.workers.dev/health

---

## Problem Statement
**PulseCheck Diagnostics** is a private diagnostic lab and dental wellness clinic in Lekki Phase 1, Lagos that takes most patient inquiries over WhatsApp. Because bookings are currently handled manually, front-desk staff spend hours sending bank details, chasing transfer screenshots, and dealing with a 30–40% no-show rate and accidental double-bookings. This Chord agent automates the full booking-to-deposit workflow on WhatsApp—checking live slots, holding a slot for 15 minutes, generating a real Paystack deposit checkout link, verifying the exact paid amount via Paystack before confirming, and handling reschedules or eligible refunds—which directly recovers lost clinic revenue and saves staff hours every day. I deliberately left out HMO pre-authorization, medical triage/result interpretation, and direct EMR syncing so the v1 launch stays safe, auditable, and strictly scoped to self-pay deposit collection.

---

## 3-Minute Screen Recording Walkthrough Script

1. **0:00 – 0:25 | Context & Architecture:** Briefly state the business problem (PulseCheck Diagnostics WhatsApp no-shows + manual transfer checks) and show the Chord teammate skill + connected Paystack MCP server (`/health` showing 5 tools).
2. **0:25 – 1:15 | Live Booking & Paystack Checkout:** In `chat.tsglabs.dev`, message the agent: *"Hi, I want to book Dental Scaling & Polishing tomorrow morning."* Show the agent checking live slots, collecting name + email, holding the slot for 15 minutes, and returning a real **Paystack Test Mode** checkout URL + `booking_id` + `reference`.
3. **1:15 – 2:10 | Real Action + Payment Failure & Verification:**
   - First show what happens if the patient says *"I've paid"* before actually paying (agent calls `verify_booking_payment`, catches `abandoned`/`pending`, and refuses to confirm!).
   - Open the real Paystack Test Mode checkout URL, complete payment with Paystack's test card, return to WhatsApp, and say *"Done, please verify."*
   - Show `verify_booking_payment` confirming the exact kobo amount via Paystack API and returning the confirmation code (`CNF-...`) + clinic prep instructions.
4. **2:10 – 2:55 | Edge Case (Double-Booking Prevention or Refund):** Briefly show either a second attempt to book the same slot getting blocked (`SLOT_UNAVAILABLE` with alternatives) OR cancelling >=12h ahead triggering a real Paystack Test Mode refund (`REFUNDED`).
5. **2:55 – 3:00 | Wrap-up:** Highlight key findings in the Deployment Field Notes and Go-Live Note.
