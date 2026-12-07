import { handleMcpHttpRequest } from "./mcp.js";
import { PaystackClient } from "./paystack.js";
import { KvBookingStore, MemoryBookingStore } from "./store.js";

export interface WorkerEnv {
  PAYSTACK_SECRET_KEY: string;
  MCP_AUTH_TOKEN?: string;
  HOLD_MINUTES?: string;
  PAYSTACK_CALLBACK_URL?: string;
  BOOKINGS_KV?: KVNamespace;
}

const fallbackStore = new MemoryBookingStore();

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const store = env.BOOKINGS_KV
      ? new KvBookingStore(env.BOOKINGS_KV)
      : fallbackStore;

    const paystack = new PaystackClient({
      secretKey: env.PAYSTACK_SECRET_KEY || "",
    });

    const holdMinutes = Number(env.HOLD_MINUTES || "15") || 15;

    return handleMcpHttpRequest(
      request,
      {
        store,
        paystack,
        holdMinutes,
        callbackUrl: env.PAYSTACK_CALLBACK_URL,
      },
      env.MCP_AUTH_TOKEN
    );
  },
};
