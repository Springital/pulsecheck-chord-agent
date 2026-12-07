import http from "node:http";
import { handleMcpHttpRequest } from "./mcp.js";
import { PaystackClient } from "./paystack.js";
import { MemoryBookingStore } from "./store.js";

const port = Number(process.env.PORT || "8787");
const store = new MemoryBookingStore();
const paystack = new PaystackClient({
  secretKey: process.env.PAYSTACK_SECRET_KEY || "",
});
const holdMinutes = Number(process.env.HOLD_MINUTES || "15") || 15;
const authToken = process.env.MCP_AUTH_TOKEN || undefined;
const callbackUrl = process.env.PAYSTACK_CALLBACK_URL || undefined;

const server = http.createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks);
    const fullUrl = `http://${req.headers.host || `localhost:${port}`}${req.url || "/"}`;

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }

    const webReq = new Request(fullUrl, {
      method: req.method,
      headers,
      body:
        req.method === "GET" || req.method === "HEAD" || rawBody.length === 0
          ? undefined
          : rawBody,
    });

    const webRes = await handleMcpHttpRequest(
      webReq,
      { store, paystack, holdMinutes, callbackUrl },
      authToken
    );

    res.statusCode = webRes.status;
    webRes.headers.forEach((value, key) => res.setHeader(key, value));
    const buf = Buffer.from(await webRes.arrayBuffer());
    res.end(buf);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        error: err instanceof Error ? err.message : "Internal server error",
      })
    );
  }
});

server.listen(port, () => {
  console.log(
    `[pulsecheck-chord-mcp] Streamable HTTP MCP listening on http://localhost:${port}/mcp`
  );
});
