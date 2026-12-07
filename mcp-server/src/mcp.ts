import {
  CLINIC_SERVICES,
  DAILY_TIME_SLOTS,
  findService,
  formatNgn,
  getTomorrowWatDate,
  hoursUntilAppointment,
  isSunday,
  isValidIsoDate,
} from "./catalog.js";
import { PaystackClient } from "./paystack.js";
import {
  BookingRecord,
  BookingStore,
  isSlotActivelyHeld,
} from "./store.js";

export interface McpRuntimeContext {
  store: BookingStore;
  paystack: PaystackClient;
  holdMinutes: number;
  now?: () => Date;
  callbackUrl?: string;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export const MCP_TOOLS = [
  {
    name: "list_services_and_slots",
    description:
      "List PulseCheck Diagnostics services (prices, required Paystack deposits, prep instructions) and live available appointment slots for a given date (YYYY-MM-DD, WAT). Always call this before quoting slots.",
    inputSchema: {
      type: "object",
      properties: {
        date: {
          type: "string",
          description:
            "Target appointment date in YYYY-MM-DD format (Lagos WAT). Defaults to the next open clinic day if omitted.",
        },
        service_query: {
          type: "string",
          description:
            "Optional service ID or keyword (e.g., 'dental_scaling', 'fbc', 'exec_check', 'ultrasound') to filter results.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_booking_and_payment_link",
    description:
      "Hold an open appointment slot for 15 minutes and generate a real Paystack Test Mode checkout URL for the required deposit. Idempotent for active holds; generates a fresh Paystack link if a previous payment attempt failed.",
    inputSchema: {
      type: "object",
      properties: {
        service_id: {
          type: "string",
          description:
            "Service ID from list_services_and_slots (fbc, malaria_typhoid, exec_check, dental_scaling, ultrasound).",
        },
        date: {
          type: "string",
          description: "Appointment date in YYYY-MM-DD format.",
        },
        time_slot: {
          type: "string",
          description:
            "Open time slot in HH:MM 24-hour WAT format (e.g., '09:30', '14:00').",
        },
        patient_name: {
          type: "string",
          description: "Full name of the patient.",
        },
        patient_email: {
          type: "string",
          description: "Patient email address (required by Paystack for receipt & checkout).",
        },
        patient_phone: {
          type: "string",
          description: "Optional test phone number for clinic intake notes.",
        },
      },
      required: ["service_id", "date", "time_slot", "patient_name", "patient_email"],
      additionalProperties: false,
    },
  },
  {
    name: "verify_booking_payment",
    description:
      "Verify a booking's deposit directly with the Paystack API (GET /transaction/verify/{reference}). Confirms the slot only when Paystack returns status='success' and the exact expected kobo amount matches. Handles abandoned, pending, failed, mismatched, and API error states cleanly.",
    inputSchema: {
      type: "object",
      properties: {
        booking_id: {
          type: "string",
          description: "Booking ID returned by create_booking_and_payment_link (e.g., 'PC-1042').",
        },
        paystack_reference: {
          type: "string",
          description: "Paystack transaction reference (optional if booking_id is provided).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "cancel_or_reschedule_booking",
    description:
      "Reschedule a booking to a new open slot (>= 4h before appointment, retaining verified deposit) OR cancel a booking (triggers real Paystack Test Mode refund if paid and >= 12h before appointment).",
    inputSchema: {
      type: "object",
      properties: {
        booking_id: {
          type: "string",
          description: "Booking ID to reschedule or cancel.",
        },
        action: {
          type: "string",
          enum: ["reschedule", "cancel"],
          description: "Whether to reschedule or cancel the booking.",
        },
        new_date: {
          type: "string",
          description: "Required for reschedule: new date in YYYY-MM-DD format.",
        },
        new_time_slot: {
          type: "string",
          description: "Required for reschedule: new open time slot in HH:MM format.",
        },
        reason: {
          type: "string",
          description: "Optional patient reason for cancellation or reschedule.",
        },
      },
      required: ["booking_id", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "get_booking_status",
    description:
      "Look up an existing booking by booking_id, paystack_reference, or patient_email to inspect current status, slot, payment link, and confirmation code.",
    inputSchema: {
      type: "object",
      properties: {
        booking_id: { type: "string" },
        paystack_reference: { type: "string" },
        patient_email: { type: "string" },
      },
      additionalProperties: false,
    },
  },
] as const;

function randomCode(len = 6): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < len; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function toolOk(payload: unknown) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    isError: false,
  };
}

function toolErr(code: string, message: string, details?: Record<string, unknown>) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            ok: false,
            error_code: code,
            message,
            ...(details || {}),
          },
          null,
          2
        ),
      },
    ],
    isError: true,
  };
}

async function resolveBooking(
  store: BookingStore,
  bookingId?: string,
  reference?: string
): Promise<BookingRecord | null> {
  if (bookingId) {
    const byId = await store.getById(bookingId);
    if (byId) return byId;
  }
  if (reference) {
    return store.getByReference(reference);
  }
  return null;
}

async function executeTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpRuntimeContext
) {
  const now = ctx.now ? ctx.now() : new Date();

  if (name === "list_services_and_slots") {
    const requestedDate =
      typeof args.date === "string" && args.date.trim()
        ? args.date.trim()
        : getTomorrowWatDate(now);

    if (!isValidIsoDate(requestedDate)) {
      return toolErr(
        "INVALID_DATE",
        `Invalid date '${requestedDate}'. Please provide YYYY-MM-DD format.`
      );
    }

    if (isSunday(requestedDate)) {
      return toolOk({
        ok: true,
        clinic: "PulseCheck Diagnostics (Lekki Phase 1, Lagos)",
        date: requestedDate,
        clinic_open: false,
        message:
          "PulseCheck Diagnostics is closed on Sundays. Please pick any date Monday through Saturday.",
        available_slots: [],
      });
    }

    const query =
      typeof args.service_query === "string" ? args.service_query.trim() : "";
    const matched = query ? findService(query) : undefined;
    const services = matched ? [matched] : CLINIC_SERVICES;

    const allBookings = await ctx.store.listAll();
    const takenSlots = new Set(
      allBookings
        .filter((b) => b.date === requestedDate && isSlotActivelyHeld(b, now))
        .map((b) => b.timeSlot)
    );

    const availableSlots = DAILY_TIME_SLOTS.filter((slot) => !takenSlots.has(slot));

    return toolOk({
      ok: true,
      clinic: "PulseCheck Diagnostics (14 Admiralty Way, Lekki Phase 1, Lagos)",
      date: requestedDate,
      timezone: "WAT (UTC+1)",
      clinic_open: true,
      available_slots: availableSlots,
      booked_or_held_slots: Array.from(takenSlots),
      services: services.map((s) => ({
        service_id: s.id,
        name: s.name,
        total_price_ngn: s.totalNgn,
        total_price_formatted: formatNgn(s.totalNgn),
        deposit_required_ngn: s.depositNgn,
        deposit_formatted: formatNgn(s.depositNgn),
        deposit_percent: s.depositPercent,
        duration_mins: s.durationMins,
        prep_instructions: s.prepInstructions,
      })),
    });
  }

  if (name === "create_booking_and_payment_link") {
    const serviceInput = String(args.service_id || "").trim();
    const date = String(args.date || "").trim();
    const timeSlot = String(args.time_slot || "").trim();
    const patientName = String(args.patient_name || "").trim();
    const patientEmail = String(args.patient_email || "").trim().toLowerCase();
    const patientPhone =
      typeof args.patient_phone === "string" ? args.patient_phone.trim() : undefined;

    const service = findService(serviceInput);
    if (!service) {
      return toolErr(
        "UNKNOWN_SERVICE",
        `Service '${serviceInput}' not found. Valid service_ids: ${CLINIC_SERVICES.map((s) => s.id).join(", ")}.`
      );
    }

    if (!isValidIsoDate(date) || isSunday(date)) {
      return toolErr(
        "INVALID_DATE",
        `Date '${date}' is invalid or falls on a Sunday when the clinic is closed.`
      );
    }

    if (!(DAILY_TIME_SLOTS as readonly string[]).includes(timeSlot)) {
      return toolErr(
        "INVALID_SLOT",
        `Time slot '${timeSlot}' is not a clinic slot. Valid slots: ${DAILY_TIME_SLOTS.join(", ")}.`
      );
    }

    if (!patientName || !patientEmail.includes("@")) {
      return toolErr(
        "INVALID_PATIENT_DETAILS",
        "Both patient_name and a valid patient_email are required to initialize a Paystack checkout."
      );
    }

    const allBookings = await ctx.store.listAll();
    const activeOnSlot = allBookings.find(
      (b) => b.date === date && b.timeSlot === timeSlot && isSlotActivelyHeld(b, now)
    );

    if (activeOnSlot) {
      const samePatient = activeOnSlot.patientEmail.toLowerCase() === patientEmail;
      if (!samePatient || activeOnSlot.status === "CONFIRMED") {
        const openSlots = DAILY_TIME_SLOTS.filter(
          (slot) =>
            !allBookings.some(
              (b) => b.date === date && b.timeSlot === slot && isSlotActivelyHeld(b, now)
            )
        );
        return toolErr(
          "SLOT_UNAVAILABLE",
          `The ${timeSlot} slot on ${date} is already booked or temporarily held.`,
          { alternative_open_slots: openSlots }
        );
      }

      // Idempotent return if same patient still has an active PENDING_PAYMENT link
      if (activeOnSlot.status === "PENDING_PAYMENT") {
        return toolOk({
          ok: true,
          reused_existing_hold: true,
          booking_id: activeOnSlot.bookingId,
          booking_status: activeOnSlot.status,
          service_name: activeOnSlot.serviceName,
          date: activeOnSlot.date,
          time_slot: activeOnSlot.timeSlot,
          deposit_ngn: activeOnSlot.depositNgn,
          deposit_formatted: formatNgn(activeOnSlot.depositNgn),
          paystack_reference: activeOnSlot.paystackReference,
          authorization_url: activeOnSlot.authorizationUrl,
          hold_expires_at: activeOnSlot.expiresAt,
          next_step:
            "Share the authorization_url with the patient. Once they pay, call verify_booking_payment.",
        });
      }
      // If activeOnSlot.status === "PAYMENT_FAILED", fall through to mint a fresh Paystack reference
    }

    const bookingId =
      activeOnSlot && activeOnSlot.status === "PAYMENT_FAILED"
        ? activeOnSlot.bookingId
        : `PC-${randomCode(5)}`;
    const reference = `PCK_${bookingId.replace("PC-", "")}_${randomCode(6)}`;
    const expectedKobo = service.depositNgn * 100;

    const initRes = await ctx.paystack.initializeTransaction({
      email: patientEmail,
      amountKobo: expectedKobo,
      reference,
      callbackUrl: ctx.callbackUrl,
      metadata: {
        booking_id: bookingId,
        service_id: service.id,
        service_name: service.name,
        appointment_date: date,
        appointment_time_wat: timeSlot,
        patient_name: patientName,
      },
    });

    if (!initRes.ok) {
      return toolErr(
        `PAYSTACK_${initRes.code}`,
        `Could not initialize Paystack checkout: ${initRes.message}`,
        {
          http_status: initRes.httpStatus,
          recommended_action:
            "Do NOT confirm the booking. Apologize for the temporary payment gateway issue and offer to retry or escalate to desk@pulsecheck.example.",
        }
      );
    }

    const expiresAt = new Date(
      now.getTime() + ctx.holdMinutes * 60 * 1000
    ).toISOString();

    const record: BookingRecord = {
      bookingId,
      serviceId: service.id,
      serviceName: service.name,
      date,
      timeSlot,
      patientName,
      patientEmail,
      patientPhone,
      totalNgn: service.totalNgn,
      depositNgn: service.depositNgn,
      expectedKobo,
      paystackReference: initRes.reference,
      authorizationUrl: initRes.authorizationUrl,
      status: "PENDING_PAYMENT",
      createdAt: activeOnSlot?.createdAt || now.toISOString(),
      expiresAt,
      updatedAt: now.toISOString(),
    };

    await ctx.store.save(record);

    return toolOk({
      ok: true,
      reused_existing_hold: false,
      booking_id: record.bookingId,
      booking_status: record.status,
      service_name: record.serviceName,
      date: record.date,
      time_slot: record.timeSlot,
      total_price_formatted: formatNgn(record.totalNgn),
      deposit_ngn: record.depositNgn,
      deposit_formatted: formatNgn(record.depositNgn),
      balance_due_at_clinic_formatted: formatNgn(record.totalNgn - record.depositNgn),
      paystack_reference: record.paystackReference,
      authorization_url: record.authorizationUrl,
      hold_minutes: ctx.holdMinutes,
      hold_expires_at: record.expiresAt,
      next_step:
        "Send the authorization_url, booking_id, and paystack_reference to the patient. Ask them to reply once paid so you can run verify_booking_payment.",
    });
  }

  if (name === "verify_booking_payment") {
    const bookingId =
      typeof args.booking_id === "string" ? args.booking_id.trim() : undefined;
    const referenceInput =
      typeof args.paystack_reference === "string"
        ? args.paystack_reference.trim()
        : undefined;

    if (!bookingId && !referenceInput) {
      return toolErr(
        "MISSING_IDENTIFIER",
        "Provide either booking_id or paystack_reference to verify payment."
      );
    }

    const booking = await resolveBooking(ctx.store, bookingId, referenceInput);
    if (!booking) {
      return toolErr(
        "BOOKING_NOT_FOUND",
        `No booking found matching booking_id='${bookingId || ""}' or reference='${referenceInput || ""}'.`
      );
    }

    if (booking.status === "CONFIRMED") {
      const service = findService(booking.serviceId);
      return toolOk({
        ok: true,
        already_confirmed: true,
        booking_id: booking.bookingId,
        booking_status: "CONFIRMED",
        confirmation_code: booking.confirmationCode,
        paystack_reference: booking.paystackReference,
        service_name: booking.serviceName,
        date: booking.date,
        time_slot: booking.timeSlot,
        deposit_paid_formatted: formatNgn(booking.depositNgn),
        balance_due_at_clinic_formatted: formatNgn(booking.totalNgn - booking.depositNgn),
        prep_instructions: service?.prepInstructions,
      });
    }

    const verifyRes = await ctx.paystack.verifyTransaction(
      booking.paystackReference
    );

    if (!verifyRes.ok) {
      return toolErr(
        `PAYSTACK_${verifyRes.code}`,
        `Unable to verify payment with Paystack right now: ${verifyRes.message}`,
        {
          booking_id: booking.bookingId,
          paystack_reference: booking.paystackReference,
          booking_status: booking.status,
          recommended_action:
            "Do NOT confirm the booking. Tell the patient verification failed due to a gateway error and ask them to retry in a minute or contact desk@pulsecheck.example with their reference.",
        }
      );
    }

    // Case 1: Payment succeeded on Paystack
    if (verifyRes.status === "success") {
      if (verifyRes.amountKobo < booking.expectedKobo) {
        booking.status = "AMOUNT_MISMATCH";
        booking.gatewayResponse = verifyRes.gatewayResponse;
        booking.updatedAt = now.toISOString();
        await ctx.store.save(booking);

        return toolOk({
          ok: false,
          booking_id: booking.bookingId,
          booking_status: "AMOUNT_MISMATCH",
          paystack_status: verifyRes.status,
          expected_ngn: booking.depositNgn,
          received_ngn: verifyRes.amountKobo / 100,
          message:
            "Paystack shows a successful charge, but the paid amount does not match the required deposit. Booking is NOT confirmed; escalate to desk@pulsecheck.example.",
        });
      }

      booking.status = "CONFIRMED";
      booking.confirmationCode = booking.confirmationCode || `CNF-${randomCode(6)}`;
      booking.gatewayResponse = verifyRes.gatewayResponse;
      booking.paidAt = verifyRes.paidAt || now.toISOString();
      booking.updatedAt = now.toISOString();
      await ctx.store.save(booking);

      const service = findService(booking.serviceId);
      return toolOk({
        ok: true,
        booking_id: booking.bookingId,
        booking_status: "CONFIRMED",
        confirmation_code: booking.confirmationCode,
        paystack_status: verifyRes.status,
        paystack_channel: verifyRes.channel,
        paystack_reference: booking.paystackReference,
        paid_at: booking.paidAt,
        service_name: booking.serviceName,
        date: booking.date,
        time_slot: booking.timeSlot,
        clinic_address: "14 Admiralty Way, Lekki Phase 1, Lagos",
        deposit_paid_formatted: formatNgn(booking.depositNgn),
        balance_due_at_clinic_formatted: formatNgn(
          booking.totalNgn - booking.depositNgn
        ),
        prep_instructions: service?.prepInstructions,
      });
    }

    // Case 2: Payment failed or reversed
    if (verifyRes.status === "failed" || verifyRes.status === "reversed") {
      booking.status = "PAYMENT_FAILED";
      booking.gatewayResponse = verifyRes.gatewayResponse;
      booking.updatedAt = now.toISOString();
      await ctx.store.save(booking);

      const holdActive = new Date(booking.expiresAt).getTime() > now.getTime();
      return toolOk({
        ok: false,
        booking_id: booking.bookingId,
        booking_status: "PAYMENT_FAILED",
        paystack_status: verifyRes.status,
        gateway_response: verifyRes.gatewayResponse || "Transaction declined",
        slot_still_held: holdActive,
        hold_expires_at: booking.expiresAt,
        recommended_action: holdActive
          ? "Explain the Paystack failure reason clearly, reassure the patient their slot is still held, and offer to call create_booking_and_payment_link to generate a fresh checkout link."
          : "Explain the failure and note that the 15-minute hold expired; re-check slot availability before issuing a new link.",
      });
    }

    // Case 3: Abandoned / Ongoing / Pending
    const holdExpired = new Date(booking.expiresAt).getTime() <= now.getTime();
    if (holdExpired) {
      booking.status = "EXPIRED";
      booking.updatedAt = now.toISOString();
      await ctx.store.save(booking);
    }

    return toolOk({
      ok: false,
      booking_id: booking.bookingId,
      booking_status: booking.status,
      paystack_status: verifyRes.status,
      gateway_response: verifyRes.gatewayResponse,
      hold_expired: holdExpired,
      authorization_url: holdExpired ? null : booking.authorizationUrl,
      hold_expires_at: booking.expiresAt,
      message: holdExpired
        ? "Payment was not completed before the 15-minute hold expired. Please check slot availability and create a new booking."
        : "Paystack has not received payment yet. Share the existing authorization_url so the patient can complete checkout.",
    });
  }

  if (name === "cancel_or_reschedule_booking") {
    const bookingId = String(args.booking_id || "").trim();
    const action = String(args.action || "").trim();
    const reason = typeof args.reason === "string" ? args.reason.trim() : undefined;

    const booking = await ctx.store.getById(bookingId);
    if (!booking) {
      return toolErr("BOOKING_NOT_FOUND", `Booking '${bookingId}' was not found.`);
    }

    if (booking.status === "CANCELLED" || booking.status === "REFUNDED") {
      return toolErr(
        "ALREADY_CANCELLED",
        `Booking '${booking.bookingId}' is already ${booking.status}.`
      );
    }

    const hrsLeft = hoursUntilAppointment(booking.date, booking.timeSlot, now);

    if (action === "reschedule") {
      const newDate = String(args.new_date || "").trim();
      const newSlot = String(args.new_time_slot || "").trim();

      if (hrsLeft < 4) {
        return toolErr(
          "RESCHEDULE_WINDOW_PASSED",
          "Free rescheduling requires at least 4 hours notice before the appointment. Please escalate to desk@pulsecheck.example.",
          { hours_until_appointment: Number(hrsLeft.toFixed(1)) }
        );
      }

      if (!isValidIsoDate(newDate) || isSunday(newDate)) {
        return toolErr("INVALID_DATE", `New date '${newDate}' is invalid or a Sunday.`);
      }

      if (!(DAILY_TIME_SLOTS as readonly string[]).includes(newSlot)) {
        return toolErr("INVALID_SLOT", `Time slot '${newSlot}' is not a valid clinic slot.`);
      }

      const allBookings = await ctx.store.listAll();
      const conflict = allBookings.find(
        (b) =>
          b.bookingId !== booking.bookingId &&
          b.date === newDate &&
          b.timeSlot === newSlot &&
          isSlotActivelyHeld(b, now)
      );

      if (conflict) {
        return toolErr(
          "SLOT_UNAVAILABLE",
          `The requested slot ${newDate} at ${newSlot} is already booked.`
        );
      }

      const oldDate = booking.date;
      const oldSlot = booking.timeSlot;
      booking.date = newDate;
      booking.timeSlot = newSlot;
      booking.updatedAt = now.toISOString();
      await ctx.store.save(booking);

      return toolOk({
        ok: true,
        action: "rescheduled",
        booking_id: booking.bookingId,
        booking_status: booking.status,
        previous_slot: `${oldDate} ${oldSlot} WAT`,
        new_slot: `${booking.date} ${booking.timeSlot} WAT`,
        deposit_transferred: booking.status === "CONFIRMED",
        message: "Appointment rescheduled successfully.",
      });
    }

    if (action === "cancel") {
      if (booking.status !== "CONFIRMED") {
        booking.status = "CANCELLED";
        booking.updatedAt = now.toISOString();
        await ctx.store.save(booking);
        return toolOk({
          ok: true,
          action: "cancelled",
          booking_id: booking.bookingId,
          booking_status: "CANCELLED",
          refund_issued: false,
          message: "Unpaid hold cancelled and slot released.",
        });
      }

      if (hrsLeft < 12) {
        return toolOk({
          ok: false,
          booking_id: booking.bookingId,
          booking_status: booking.status,
          refund_eligible: false,
          hours_until_appointment: Number(hrsLeft.toFixed(1)),
          message:
            "This confirmed appointment is less than 12 hours away, so the deposit is non-refundable under clinic policy. Offer a courtesy reschedule (>=4h) or escalate medical emergencies to desk@pulsecheck.example.",
        });
      }

      const refundRes = await ctx.paystack.createRefund(
        booking.paystackReference,
        booking.expectedKobo,
        reason || `Patient cancellation for ${booking.bookingId}`
      );

      if (!refundRes.ok) {
        return toolErr(
          `PAYSTACK_${refundRes.code}`,
          `Could not process Paystack refund automatically: ${refundRes.message}`,
          {
            booking_id: booking.bookingId,
            paystack_reference: booking.paystackReference,
            recommended_action:
              "Escalate to desk@pulsecheck.example so the finance team can issue the refund manually.",
          }
        );
      }

      booking.status = "REFUNDED";
      booking.refundId = refundRes.refundId;
      booking.updatedAt = now.toISOString();
      await ctx.store.save(booking);

      return toolOk({
        ok: true,
        action: "cancelled_and_refunded",
        booking_id: booking.bookingId,
        booking_status: "REFUNDED",
        refund_id: refundRes.refundId,
        refund_status: refundRes.status,
        refund_amount_formatted: formatNgn(booking.depositNgn),
        message:
          "Booking cancelled, slot released, and full Paystack deposit refund initiated (typically reflects in 3–5 business days).",
      });
    }

    return toolErr("INVALID_ACTION", "action must be 'reschedule' or 'cancel'.");
  }

  if (name === "get_booking_status") {
    const bookingId =
      typeof args.booking_id === "string" ? args.booking_id.trim() : undefined;
    const ref =
      typeof args.paystack_reference === "string"
        ? args.paystack_reference.trim()
        : undefined;
    const email =
      typeof args.patient_email === "string"
        ? args.patient_email.trim().toLowerCase()
        : undefined;

    let found: BookingRecord | null = null;
    if (bookingId || ref) {
      found = await resolveBooking(ctx.store, bookingId, ref);
    } else if (email) {
      const all = await ctx.store.listAll();
      const matches = all
        .filter((b) => b.patientEmail.toLowerCase() === email)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      found = matches[0] ?? null;
    }

    if (!found) {
      return toolErr("BOOKING_NOT_FOUND", "No matching booking was found.");
    }

    return toolOk({
      ok: true,
      booking_id: found.bookingId,
      booking_status: found.status,
      confirmation_code: found.confirmationCode ?? null,
      service_name: found.serviceName,
      date: found.date,
      time_slot: found.timeSlot,
      patient_name: found.patientName,
      deposit_formatted: formatNgn(found.depositNgn),
      paystack_reference: found.paystackReference,
      authorization_url:
        found.status === "PENDING_PAYMENT" ? found.authorizationUrl : null,
      hold_expires_at: found.expiresAt,
      refund_id: found.refundId ?? null,
    });
  }

  return toolErr("UNKNOWN_TOOL", `Tool '${name}' is not registered.`);
}

async function handleSingleRpc(
  req: JsonRpcRequest,
  ctx: McpRuntimeContext
): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;

  if (req.method === "notifications/initialized") {
    return null; // Notification: no JSON-RPC response body required
  }

  if (req.method === "initialize") {
    const clientVersion =
      typeof req.params?.protocolVersion === "string"
        ? req.params.protocolVersion
        : "2025-03-26";
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: clientVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: "pulsecheck-chord-mcp",
          version: "1.0.0",
        },
      },
    };
  }

  if (req.method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (req.method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        tools: MCP_TOOLS,
      },
    };
  }

  if (req.method === "tools/call") {
    const toolName = String(req.params?.name || "");
    const toolArgs =
      req.params?.arguments && typeof req.params.arguments === "object"
        ? (req.params.arguments as Record<string, unknown>)
        : {};
    const result = await executeTool(toolName, toolArgs, ctx);
    return {
      jsonrpc: "2.0",
      id,
      result,
    };
  }

  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32601,
      message: `Method not found: ${req.method}`,
    },
  };
}

export async function handleMcpHttpRequest(
  request: Request,
  ctx: McpRuntimeContext,
  expectedBearerToken?: string
): Promise<Response> {
  const url = new URL(request.url);
  const corsHeaders: Record<string, string> = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Accept",
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (request.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
    return new Response(
      JSON.stringify({
        status: "ok",
        service: "pulsecheck-chord-mcp",
        transport: "streamable_http",
        tools: MCP_TOOLS.map((t) => t.name),
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      }
    );
  }

  if (url.pathname !== "/mcp") {
    return new Response(JSON.stringify({ error: "Not found. Use POST /mcp or GET /health." }), {
      status: 404,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  }

  if (expectedBearerToken) {
    const authHeader = request.headers.get("Authorization") || "";
    const expected = `Bearer ${expectedBearerToken}`;
    if (authHeader !== expected) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      });
    }
  }

  if (request.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Method Not Allowed. Streamable HTTP MCP requires POST /mcp." }),
      {
        status: 405,
        headers: { "Content-Type": "application/json", Allow: "POST, OPTIONS", ...corsHeaders },
      }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON body" },
      }),
      {
        status: 400,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      }
    );
  }

  const sessionId = request.headers.get("Mcp-Session-Id");
  const respHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    ...corsHeaders,
  };
  if (sessionId) {
    respHeaders["Mcp-Session-Id"] = sessionId;
  }

  if (Array.isArray(body)) {
    const responses: JsonRpcResponse[] = [];
    for (const item of body) {
      const r = await handleSingleRpc(item as JsonRpcRequest, ctx);
      if (r) responses.push(r);
    }
    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: respHeaders });
    }
    return new Response(JSON.stringify(responses), { status: 200, headers: respHeaders });
  }

  const single = await handleSingleRpc(body as JsonRpcRequest, ctx);
  if (!single) {
    return new Response(null, { status: 202, headers: respHeaders });
  }
  return new Response(JSON.stringify(single), { status: 200, headers: respHeaders });
}
