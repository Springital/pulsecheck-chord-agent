# Go-Live Handoff Note — PulseCheck Diagnostics WhatsApp Booking Agent

**Prepared for:** Clinic Owner & Front-Desk Lead, PulseCheck Diagnostics  
**Agent Name:** Teni (WhatsApp Booking & Deposit Coordinator on Chord)

## What the Agent Does
- Answers WhatsApp inquiries about our 5 self-pay diagnostic and dental services, prices, required deposits, and pre-visit prep instructions (such as overnight fasting).
- Checks real-time slot availability (Monday–Saturday, 08:30–16:00 WAT) and places a **15-minute hold** so two patients cannot book the same slot at once.
- Generates an official **Paystack checkout link** (card, bank transfer, or USSD) for the required deposit and **verifies payment directly with Paystack** before issuing a booking confirmation code.
- Handles free reschedules (>= 4 hours before appointment) and automatic deposit refunds for cancellations made >= 12 hours ahead.

## What the Agent Does NOT Do
- **No medical advice or lab results:** It will never diagnose symptoms, interpret test results, or prescribe medication. Urgent medical issues are directed to emergency services and our clinic line.
- **No HMO or corporate billing:** HMO pre-authorization codes and corporate invoices remain with the front desk.
- **No card details or manual transfer screenshots in chat:** It will never ask for card numbers/OTPs, and it will never confirm a slot from a forwarded receipt screenshot alone.

## Must-Haves Before Going Live with Real Patients
1. **Swap Paystack Test Keys for Live Keys & Enable Webhooks:** Replace `sk_test_*` with PulseCheck's live Paystack secret key (removing the sandbox `sk_live_*` block in code) and enable Paystack's `charge.success` webhook so delayed bank transfers auto-confirm even if a patient forgets to reply "Paid."
2. **Connect Your Verified WhatsApp Business Number & Persistent Database:** Attach PulseCheck's official Meta WhatsApp Business number to Chord (replacing the test simulator) and connect the booking store to a persistent database (or your clinic scheduling system) so holds and bookings survive server restarts.
3. **Payment Failure & Reconciliation Workflow:** Every failed or abandoned payment keeps the slot held for 15 minutes and lets the patient retry via a fresh link. Any **amount mismatch** or **Paystack API error** never auto-confirms—the agent gives the patient their reference and routes them to the front desk.
4. **Alerting & Ownership:** Configure uptime alerts on `/health`, error alerts on Paystack 4xx/5xx responses, and assign a daily front-desk owner (`desk@pulsecheck.example`) to review any escalated `AMOUNT_MISMATCH` or manual refund tickets before clinic opening at 08:00 WAT.
