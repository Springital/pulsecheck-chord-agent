import test from "node:test";
import assert from "node:assert/strict";
import { handleMcpHttpRequest, McpRuntimeContext } from "../src/mcp.js";
import { PaystackClient } from "../src/paystack.js";
import { MemoryBookingStore } from "../src/store.js";

function makeRpcRequest(
  body: unknown,
  token = "test-mcp-token"
): Request {
  return new Request("https://mcp.pulsecheck.example/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
}

function createMockFetch(
  handler: (url: string, init?: RequestInit) => { status: number; body: unknown }
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const res = handler(url, init);
    return new Response(JSON.stringify(res.body), {
      status: res.status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

test("rejects missing or invalid bearer token with 401", async () => {
  const ctx: McpRuntimeContext = {
    store: new MemoryBookingStore(),
    paystack: new PaystackClient({ secretKey: "sk_test_mock" }),
    holdMinutes: 15,
  };
  const req = new Request("https://mcp.pulsecheck.example/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const res = await handleMcpHttpRequest(req, ctx, "secret-token");
  assert.equal(res.status, 401);
});

test("MCP initialize and tools/list return all 5 tools", async () => {
  const ctx: McpRuntimeContext = {
    store: new MemoryBookingStore(),
    paystack: new PaystackClient({ secretKey: "sk_test_mock" }),
    holdMinutes: 15,
  };

  const initRes = await handleMcpHttpRequest(
    makeRpcRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    }),
    ctx,
    "test-mcp-token"
  );
  assert.equal(initRes.status, 200);
  const initJson = (await initRes.json()) as { result: { serverInfo: { name: string } } };
  assert.equal(initJson.result.serverInfo.name, "pulsecheck-chord-mcp");

  const listRes = await handleMcpHttpRequest(
    makeRpcRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    ctx,
    "test-mcp-token"
  );
  const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
  assert.equal(listJson.result.tools.length, 5);
});

test("blocks sk_live_ Paystack keys as a sandbox safety guardrail", async () => {
  const ctx: McpRuntimeContext = {
    store: new MemoryBookingStore(),
    paystack: new PaystackClient({ secretKey: "sk_live_should_never_run" }),
    holdMinutes: 15,
    now: () => new Date("2026-12-07T08:00:00Z"),
  };

  const res = await handleMcpHttpRequest(
    makeRpcRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "create_booking_and_payment_link",
        arguments: {
          service_id: "dental_scaling",
          date: "2026-12-08",
          time_slot: "10:30",
          patient_name: "Ada Test",
          patient_email: "ada@example.com",
        },
      },
    }),
    ctx,
    "test-mcp-token"
  );
  const body = (await res.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /PAYSTACK_LIVE_KEY_BLOCKED/);
});

test("full happy path: hold slot -> Paystack init -> verify success -> refund on early cancel", async () => {
  const store = new MemoryBookingStore();
  let lastRef = "";

  const mockFetch = createMockFetch((url, init) => {
    if (url.endsWith("/transaction/initialize")) {
      const sent = JSON.parse(String(init?.body || "{}")) as { reference: string; amount: number };
      lastRef = sent.reference;
      assert.equal(sent.amount, 1500000); // ₦15,000 in kobo
      return {
        status: 200,
        body: {
          status: true,
          message: "Authorization URL created",
          data: {
            authorization_url: `https://checkout.paystack.com/test-${sent.reference}`,
            access_code: "acc_test_123",
            reference: sent.reference,
          },
        },
      };
    }
    if (url.includes(`/transaction/verify/${encodeURIComponent(lastRef)}`)) {
      return {
        status: 200,
        body: {
          status: true,
          message: "Verification successful",
          data: {
            reference: lastRef,
            status: "success",
            amount: 1500000,
            currency: "NGN",
            channel: "card",
            gateway_response: "Successful",
            paid_at: "2026-12-07T08:05:00Z",
          },
        },
      };
    }
    if (url.endsWith("/refund")) {
      return {
        status: 200,
        body: {
          status: true,
          message: "Refund has been queued for processing",
          data: { id: 90123, status: "pending", amount: 1500000 },
        },
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  const ctx: McpRuntimeContext = {
    store,
    paystack: new PaystackClient({ secretKey: "sk_test_mock", fetchImpl: mockFetch }),
    holdMinutes: 15,
    now: () => new Date("2026-12-07T08:00:00Z"),
  };

  // 1. Create booking & Paystack link
  const createRes = await handleMcpHttpRequest(
    makeRpcRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "create_booking_and_payment_link",
        arguments: {
          service_id: "dental_scaling",
          date: "2026-12-09",
          time_slot: "10:30",
          patient_name: "Chidi Okafor",
          patient_email: "chidi@example.com",
        },
      },
    }),
    ctx,
    "test-mcp-token"
  );
  const createPayload = JSON.parse(
    ((await createRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text
  );
  assert.equal(createPayload.ok, true);
  assert.equal(createPayload.booking_status, "PENDING_PAYMENT");

  // 2. Second patient cannot double-book the held slot
  const conflictRes = await handleMcpHttpRequest(
    makeRpcRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "create_booking_and_payment_link",
        arguments: {
          service_id: "dental_scaling",
          date: "2026-12-09",
          time_slot: "10:30",
          patient_name: "Other Patient",
          patient_email: "other@example.com",
        },
      },
    }),
    ctx,
    "test-mcp-token"
  );
  const conflictPayload = JSON.parse(
    ((await conflictRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text
  );
  assert.equal(conflictPayload.error_code, "SLOT_UNAVAILABLE");

  // 3. Verify payment confirms slot
  const verifyRes = await handleMcpHttpRequest(
    makeRpcRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "verify_booking_payment",
        arguments: { booking_id: createPayload.booking_id },
      },
    }),
    ctx,
    "test-mcp-token"
  );
  const verifyPayload = JSON.parse(
    ((await verifyRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text
  );
  assert.equal(verifyPayload.booking_status, "CONFIRMED");
  assert.ok(verifyPayload.confirmation_code.startsWith("CNF-"));

  // 4. Cancel >= 12h before triggers Paystack refund
  const cancelRes = await handleMcpHttpRequest(
    makeRpcRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "cancel_or_reschedule_booking",
        arguments: {
          booking_id: createPayload.booking_id,
          action: "cancel",
          reason: "Travel conflict",
        },
      },
    }),
    ctx,
    "test-mcp-token"
  );
  const cancelPayload = JSON.parse(
    ((await cancelRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text
  );
  assert.equal(cancelPayload.booking_status, "REFUNDED");
  assert.equal(cancelPayload.refund_id, 90123);
});

test("handles failed Paystack payment cleanly and allows fresh retry on same slot", async () => {
  const store = new MemoryBookingStore();
  let callCount = 0;

  const mockFetch = createMockFetch((url, init) => {
    if (url.endsWith("/transaction/initialize")) {
      callCount += 1;
      const sent = JSON.parse(String(init?.body || "{}")) as { reference: string };
      return {
        status: 200,
        body: {
          status: true,
          message: "Authorization URL created",
          data: {
            authorization_url: `https://checkout.paystack.com/attempt-${callCount}`,
            access_code: `acc_${callCount}`,
            reference: sent.reference,
          },
        },
      };
    }
    if (url.includes("/transaction/verify/")) {
      return {
        status: 200,
        body: {
          status: true,
          message: "Verification successful",
          data: {
            reference: "ref",
            status: "failed",
            amount: 600000,
            currency: "NGN",
            gateway_response: "Insufficient Funds",
          },
        },
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  const ctx: McpRuntimeContext = {
    store,
    paystack: new PaystackClient({ secretKey: "sk_test_mock", fetchImpl: mockFetch }),
    holdMinutes: 15,
    now: () => new Date("2026-12-07T08:00:00Z"),
  };

  const first = await handleMcpHttpRequest(
    makeRpcRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "create_booking_and_payment_link",
        arguments: {
          service_id: "fbc",
          date: "2026-12-08",
          time_slot: "09:30",
          patient_name: "Tunde Test",
          patient_email: "tunde@example.com",
        },
      },
    }),
    ctx,
    "test-mcp-token"
  );
  const firstData = JSON.parse(
    ((await first.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text
  );

  const verify = await handleMcpHttpRequest(
    makeRpcRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "verify_booking_payment",
        arguments: { booking_id: firstData.booking_id },
      },
    }),
    ctx,
    "test-mcp-token"
  );
  const verifyData = JSON.parse(
    ((await verify.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text
  );
  assert.equal(verifyData.booking_status, "PAYMENT_FAILED");
  assert.equal(verifyData.gateway_response, "Insufficient Funds");
  assert.equal(verifyData.slot_still_held, true);

  // Retry generates a brand-new checkout URL while keeping the same booking_id
  const retry = await handleMcpHttpRequest(
    makeRpcRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "create_booking_and_payment_link",
        arguments: {
          service_id: "fbc",
          date: "2026-12-08",
          time_slot: "09:30",
          patient_name: "Tunde Test",
          patient_email: "tunde@example.com",
        },
      },
    }),
    ctx,
    "test-mcp-token"
  );
  const retryData = JSON.parse(
    ((await retry.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text
  );
  assert.equal(retryData.booking_id, firstData.booking_id);
  assert.notEqual(retryData.paystack_reference, firstData.paystack_reference);
  assert.equal(retryData.authorization_url, "https://checkout.paystack.com/attempt-2");
});
