import { afterEach, expect, it, vi } from "vitest";

import { requestFactoryEventDispatch } from "@/lib/factory-event-subscriptions/relay";

const url = "https://wallie.example/api/internal/factory-event-dispatch";
const secret = "a".repeat(64);
const config = {
  WALLIE_FACTORY_EVENT_DISPATCH_RELAY_URL: url,
  WALLIE_FACTORY_EVENT_DISPATCH_RELAY_SECRET: secret,
};

/** Build a real Request, as the runtime's fetch does, so workerd validates its options. */
function stubRelay(response: () => Response) {
  const requests: Request[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init));
      return response();
    }),
  );
  return requests;
}

afterEach(() => vi.unstubAllGlobals());

it("uses the fixed authenticated Node operation from Workerd without sending data", async () => {
  const requests = stubRelay(() => new Response(null, { status: 204 }));
  await requestFactoryEventDispatch(config);
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request?.url).toBe(url);
  expect(request?.method).toBe("POST");
  expect(request?.headers.get("Authorization")).toBe(`Bearer ${secret}`);
  expect(request?.redirect).toBe("manual");
  // A native Request always has a signal, so look at the options themselves.
  expect(vi.mocked(fetch).mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  expect(request?.body).toBeNull();
});

it("refuses a redirected relay without following it", async () => {
  const requests = stubRelay(
    () => new Response(null, { status: 307, headers: { Location: "https://wallie.example/" } }),
  );
  await expect(requestFactoryEventDispatch(config)).rejects.toThrow(
    "The event dispatch relay could not complete.",
  );
  expect(requests).toHaveLength(1);
});

it("fails closed for an unconfigured, wrong-path or unavailable relay", async () => {
  const requests = stubRelay(() => new Response(null, { status: 503 }));
  await requestFactoryEventDispatch({});
  await expect(
    requestFactoryEventDispatch({
      ...config,
      WALLIE_FACTORY_EVENT_DISPATCH_RELAY_URL: "https://wallie.example/other",
    }),
  ).rejects.toThrow("Invalid event dispatch relay configuration.");
  await expect(
    requestFactoryEventDispatch({ WALLIE_FACTORY_EVENT_DISPATCH_RELAY_URL: url }),
  ).rejects.toThrow("The event dispatch relay is unavailable.");
  expect(requests).toHaveLength(0);
  await expect(requestFactoryEventDispatch(config)).rejects.toThrow(
    "The event dispatch relay could not complete.",
  );
  expect(requests).toHaveLength(1);
});
