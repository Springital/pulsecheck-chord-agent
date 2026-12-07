# Deployment Field Notes — Building & Deploying on Chord

Real issues encountered while building, wiring, and testing **Teni (PulseCheck Diagnostics)** on Chord, our Streamable HTTP MCP server (Cloudflare Workers + Paystack Test Mode), and the WhatsApp Simulator (`chat.tsglabs.dev`).

---

## Issue 1: Windows ZIP skill upload rejected with `Unsafe file path: references\catalog_and_policies.md`
- **What happened (including exact error message):** When uploading `pulsecheck-booking.zip` (created on Windows via PowerShell `Compress-Archive`) in `chordhq.xyz/teammates/new`, the uploader rejected the archive with:
  > `Unsafe file path: references\catalog_and_policies.md. Use relative folder paths.`
- **How I worked out the cause:** `references\catalog_and_policies.md` *is* a relative path with no `..` traversal or drive prefix. The only anomaly was the Windows backslash (`\`) path separator written into the ZIP central directory by PowerShell `Compress-Archive` (unlike macOS/Linux `zip`, which writes `/`). Chord's ZIP path validator rejects `\` outright instead of normalizing separators.
- **How I fixed it or worked around it:** Rebuilt the archive using Python's `zipfile` with `Path.as_posix()` so every entry uses POSIX forward slashes (`SKILL.md` and `references/catalog_and_policies.md`). Re-uploading succeeded immediately.
- **What I'd change in Chord, its docs, or its API:** Normalize `\` to `/` before running relative-path traversal validation in the ZIP skill uploader (a 1-line fix that unblocks Windows builders using PowerShell or File Explorer's "Compress to ZIP"). If backslashes must stay rejected, update the error copy to say *"Backslashes are not supported in ZIP paths; use forward slashes (`/`)"* rather than *"Use relative folder paths"*.

---

## Issue 2: WhatsApp Simulator OAuth blocked by two-level `Connected apps` toggle trap
- **What happened (including exact error message):** Clicking into `chat.tsglabs.dev` redirected to `chordhq.xyz/oauth/authorize?...&app=Whatsapp%20Simulator` and failed with:
  > `Access to Whatsapp Simulator isn't enabled for this organization. An administrator can review it under Admin > Connected apps.`
  After navigating to `Admin > Connected apps` and toggling **Whatsapp Simulator** ON, clicking **Check access again** returned the exact same error.
- **How I worked out the cause:** Inspecting `Admin > Connected apps` closely showed two stacked switches: a master organization toggle (**Chord Connect → Allow approved apps**, which defaulted to `Disabled`) above the individual **OAuth apps → Whatsapp Simulator** toggle. Flipping the individual app switch ON left its badge as `Ready when enabled` because the master switch above it was still off.
- **How I fixed it or worked around it:** Flipped **Chord Connect → Allow approved apps** ON, then returned to the OAuth tab and clicked **Check access again**, which immediately authorized `chat.tsglabs.dev` and allowed creating the WhatsApp Simulator chat link.
- **What I'd change in Chord, its docs, or its API:**
  1. Make `Admin > Connected apps` a clickable link inside the OAuth error banner (currently plain text).
  2. When an admin toggles an individual OAuth app ON while `Allow approved apps` is `Disabled`, either auto-enable the master toggle (with a confirmation toast) or disable/dim the child toggles with an inline banner explaining that the master switch must be enabled first.
  3. For TSG Labs build-exercise workspaces, consider pre-enabling `Allow approved apps` + `Whatsapp Simulator` when provisioning credits.

---

## Issue 3: Skill metadata & MCP setup friction (silent `Untitled skill` + no inline MCP probe)
- **What happened:** Three small but compounding friction points during teammate setup:
  1. Even though `SKILL.md` followed the documented YAML frontmatter (`name: pulsecheck-booking` and `description: ...`), both the teammate review screen and the published Skills panel displayed the skill as **`Untitled skill`**.
  2. In `Admin > Channels & Tools > Tools`, the **Add MCP server** modal saves configuration without an inline **Test connection / Discover tools** button, so you cannot verify reachability or bearer auth inside the creation flow.
  3. Newly added MCP servers stay toggled **Off** on existing teammates (and new teammates default to `Autonomy: Suggest, I approve`), with no callout after creating an MCP server reminding you to enable it inside each teammate's Settings modal.
- **How I worked out the cause:** Checked the Chord API docs (`mcp-servers/`), which note that registration only stores config and teammates from v0.17.9.0+ start with zero MCP servers assigned; then verified tool discovery by enabling the server inside Teni's Settings modal and observing `mcp__PulseCheck_Paystack_Booking_Tools__*` calls in the live trace.
- **How I fixed it or worked around it:** Explicitly switched Teni's autonomy to **Act independently**, manually enabled `PulseCheck Paystack Booking Tools` inside Teni's Settings modal, and verified live tool execution via direct chat + WhatsApp Simulator.
- **What I'd change in Chord, its docs, or its API:**
  1. Populate the skill title in the UI from YAML frontmatter `name:` (falling back to folder/filename before `Untitled skill`).
  2. Add a **"Test & Discover Tools"** button inside the `Add MCP server` modal (and on the server row) so builders get immediate feedback on HTTP status, auth, and discovered tool schemas.
  3. After adding an MCP server, show a quick checklist or multi-select ("Assign to teammates") right in the modal so builders don't wonder why their teammate isn't calling the new tools.

---

## Bonus Integration Notes (Caught During Live Smoke Testing)
- **Cloudflare Workers `fetch` binding (`Illegal invocation`):** Storing `this.fetchImpl = config.fetchImpl || fetch` in a TypeScript class passed all local Node.js tests but threw `Illegal invocation: function called with incorrect 'this' reference` on Cloudflare Workers. Fixed by wrapping as `(input, init) => fetch(input, init)` and verified via live smoke test.
- **Paystack email TLD validation:** Paystack's live `/transaction/initialize` endpoint rejects RFC-reserved `.example` TLDs (`"email" must be a valid email`, HTTP 400). Verified end-to-end with `@example.com` test addresses, which immediately returned a live `checkout.paystack.com` URL and real `GET /transaction/verify/{reference}` states (`abandoned` before payment, `success` + `bank_transfer` after test checkout).
