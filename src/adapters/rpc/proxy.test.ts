import { describe, expect, it, vi } from "vitest";
import { forwardRpc } from "./proxy";

const UPSTREAM = "https://upstream.test/?api-key=secret";
const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

function browserRequest(body: unknown) {
  return new Request("http://localhost:3000/api/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": BROWSER_UA, origin: "http://localhost:3000", cookie: "a=b" },
    body: JSON.stringify(body),
  });
}

const getBalance = { jsonrpc: "2.0", id: 1, method: "getBalance", params: ["Vote111111111111111111111111111111111111111"] };

describe("the RPC proxy", () => {
  // The public mainnet RPC refuses any request with a browser user agent (HTTP 403).
  it("forwards the call from the server, without the browser's user agent, origin or cookies", async () => {
    const upstream = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ jsonrpc: "2.0", id: 1, result: { value: 5 } }));

    const response = await forwardRpc(browserRequest(getBalance), UPSTREAM, upstream);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 1, result: { value: 5 } });
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe(UPSTREAM);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual(getBalance);
    const headers = new Headers(init.headers);
    expect([...headers.keys()]).toEqual(["content-type"]);
  });

  it("passes the upstream status on, so a refusal or a rate limit reads as such", async () => {
    const upstream = vi.fn(async () => Response.json({ jsonrpc: "2.0", error: { code: 403, message: "Access forbidden" }, id: 1 }, { status: 403 }));

    const response = await forwardRpc(browserRequest(getBalance), UPSTREAM, upstream);

    expect(response.status).toBe(403);
  });

  it("forwards batches whose methods are all allowed", async () => {
    const upstream = vi.fn(async () => Response.json([]));

    const response = await forwardRpc(browserRequest([getBalance, { ...getBalance, id: 2, method: "getBlockHeight", params: [] }]), UPSTREAM, upstream);

    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledOnce();
  });

  it("refuses methods Dustwipe doesn't use, so a provider key can't be borrowed for anything else", async () => {
    const upstream = vi.fn(async () => Response.json({}));

    const single = await forwardRpc(browserRequest({ ...getBalance, method: "getProgramAccounts" }), UPSTREAM, upstream);
    const batch = await forwardRpc(browserRequest([getBalance, { ...getBalance, method: "getProgramAccounts" }]), UPSTREAM, upstream);

    expect(single.status).toBe(400);
    expect(batch.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("refuses bodies that aren't JSON-RPC", async () => {
    const upstream = vi.fn(async () => Response.json({}));

    const response = await forwardRpc(browserRequest("hello"), UPSTREAM, upstream);

    expect(response.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("answers 502 without leaking the upstream URL when the upstream can't be reached", async () => {
    const upstream = vi.fn(async () => {
      throw new Error(`fetch failed: ${UPSTREAM}`);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await forwardRpc(browserRequest(getBalance), UPSTREAM, upstream);

    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("secret");
  });
});
