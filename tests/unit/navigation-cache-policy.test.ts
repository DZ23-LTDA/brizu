import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const source = readFileSync("public/navigation-handler.js", "utf8");

function worker() {
  const handlers = new Map<string, (event: unknown) => void>();
  const fetch = vi.fn().mockResolvedValue(new Response("current session"));
  const caches = {
    keys: vi
      .fn()
      .mockResolvedValue([
        "html-nav",
        "images",
        "static-assets",
        "lovable-cdn",
        "outbox",
        "another-app",
      ]),
    delete: vi.fn().mockResolvedValue(true),
  };
  runInNewContext(source, {
    self: {
      location: { origin: "https://barber.test" },
      addEventListener: (name: string, handler: (event: unknown) => void) =>
        handlers.set(name, handler),
    },
    fetch,
    caches,
    Response,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  function navigate(overrides = {}) {
    const request = {
      method: "GET",
      mode: "navigate",
      url: "https://barber.test/admin",
      ...overrides,
    };
    const respondWith = vi.fn();
    handlers.get("fetch")!({ request, respondWith });
    return {
      request,
      response: respondWith.mock.calls[0]?.[0] as Promise<Response> | undefined,
      respondWith,
    };
  }
  return { handlers, fetch, caches, navigate };
}

afterEach(() => vi.useRealTimers());

describe("service worker private navigation", () => {
  it("removes only the four legacy runtime caches", async () => {
    const { handlers, caches } = worker();
    const waitUntil = vi.fn();
    handlers.get("activate")!({ waitUntil });
    await waitUntil.mock.calls[0][0];
    expect(caches.delete.mock.calls.map(([name]) => name)).toEqual([
      "html-nav",
      "images",
      "static-assets",
      "lovable-cdn",
    ]);
  });

  it("uses the original request and bypasses HTTP cache", async () => {
    const { navigate, fetch } = worker();
    const { request, response } = navigate();
    expect(await (await response)!.text()).toBe("current session");
    expect(fetch).toHaveBeenCalledWith(request, expect.objectContaining({ cache: "no-store" }));
  });

  it.each([{ mode: "cors" }, { method: "POST" }, { url: "https://other.test/admin" }])(
    "does not intercept unrelated requests: %j",
    (overrides) => {
      const { navigate, fetch } = worker();
      expect(navigate(overrides).respondWith).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("does not replace authorization errors with a success page", async () => {
    const { navigate, fetch } = worker();
    fetch.mockResolvedValue(new Response("denied", { status: 403 }));
    expect((await navigate().response)!.status).toBe(403);
  });

  it("returns a private-data-free, uncached and actionable connection error", async () => {
    const { navigate, fetch, caches } = worker();
    fetch.mockRejectedValue(new TypeError("network failure"));
    const response = (await navigate({ url: "https://barber.test/admin?token=secret-marker" })
      .response)!;
    const html = await response.text();
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(html).toContain("Tentar novamente");
    expect(html).not.toContain("secret-marker");
    expect(caches.keys).not.toHaveBeenCalled();
  });

  it("aborts a stalled request after 15 seconds without reading old data", async () => {
    vi.useFakeTimers();
    const { navigate, fetch } = worker();
    fetch.mockImplementation(
      (_request, { signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const { response } = navigate();
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await response)!.status).toBe(503);
    expect(vi.getTimerCount()).toBe(0);
  });
});
