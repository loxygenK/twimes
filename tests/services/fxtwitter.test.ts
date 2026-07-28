import { afterEach, describe, expect, it, vi } from "vitest";

import { createFxTwitterClient } from "../../src/services/fxtwitter";

describe("createFxTwitterClient", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("requests one page with replies and a 15 second timeout", async () => {
    const timeoutSignal = new AbortController().signal;
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeoutSignal);
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse({ results: [] }),
    );
    const client = createFxTwitterClient({
      fetch: fetchMock as typeof fetch,
    });

    await client.listUserStatuses("example/name");

    const [requestUrl, init] = fetchMock.mock.calls[0]!;
    const url = new URL(toRequestUrlString(requestUrl));
    expect(url.origin).toBe("https://api.fxtwitter.com");
    expect(url.pathname).toBe("/2/profile/example%2Fname/statuses");
    expect([...url.searchParams]).toEqual([
      ["count", "100"],
      ["with_replies", "1"],
    ]);
    expect(init).toEqual({
      headers: {
        "user-agent": "twimes/0.1 (+https://github.com/su8ru/twimes)",
      },
      method: "GET",
      signal: timeoutSignal,
    });
    expect(timeoutSpy).toHaveBeenCalledWith(15_000);
  });

  it("maps statuses and reposts to snapshot keys and fxtwitter URLs", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse({
        results: [
          {
            author: {
              screen_name: "Example",
            },
            id: "100",
            reposted_by: null,
            type: "status",
            url: "https://x.com/example/status/100?ref=timeline",
          },
          {
            author: {
              screen_name: "original",
            },
            id: "200",
            reposted_by: {
              screen_name: "EXAMPLE",
            },
            type: "status",
            url: "https://x.com/original/status/200#media",
          },
        ],
      }),
    );
    const client = createFxTwitterClient({
      fetch: fetchMock as typeof fetch,
    });

    await expect(client.listUserStatuses("example")).resolves.toEqual([
      {
        snapshotKey: "status:100",
        url: "https://fxtwitter.com/example/status/100",
      },
      {
        snapshotKey: "repost:200",
        url: "https://fxtwitter.com/original/status/200",
      },
    ]);
  });

  it("filters conversation parents that do not belong to the requested handle", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse({
        results: [
          {
            author: {
              screen_name: "another_user",
            },
            id: "parent",
            reposted_by: null,
            type: "status",
            url: "https://x.com/another_user/status/parent",
          },
          {
            author: {
              screen_name: "example",
            },
            id: "reply",
            reposted_by: null,
            type: "status",
            url: "https://x.com/example/status/reply",
          },
        ],
      }),
    );
    const client = createFxTwitterClient({
      fetch: fetchMock as typeof fetch,
    });

    await expect(client.listUserStatuses("EXAMPLE")).resolves.toEqual([
      {
        snapshotKey: "status:reply",
        url: "https://fxtwitter.com/example/status/reply",
      },
    ]);
  });

  it("rejects unsuccessful HTTP responses", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response("upstream unavailable", {
          status: 503,
        }),
    );
    const client = createFxTwitterClient({
      fetch: fetchMock as typeof fetch,
    });

    await expect(client.listUserStatuses("example")).rejects.toThrow(
      "fxtwitter statuses request failed: 503 upstream unavailable",
    );
  });

  it("rejects invalid JSON", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response("{", {
          headers: {
            "content-type": "application/json",
          },
        }),
    );
    const client = createFxTwitterClient({
      fetch: fetchMock as typeof fetch,
    });

    await expect(client.listUserStatuses("example")).rejects.toBeInstanceOf(SyntaxError);
  });

  it.each([
    [{}, "fxtwitter statuses response results was not an array."],
    [{ results: [{}] }, "fxtwitter status type was not status."],
    [
      {
        results: [
          {
            author: { screen_name: "example" },
            id: "100",
            reposted_by: null,
            type: "thread",
            url: "https://x.com/example/status/100",
          },
        ],
      },
      "fxtwitter status type was not status.",
    ],
    [
      {
        results: [
          {
            author: { screen_name: "example" },
            id: 100,
            reposted_by: null,
            type: "status",
            url: "https://x.com/example/status/100",
          },
        ],
      },
      "fxtwitter status id was not a non-empty string.",
    ],
    [
      {
        results: [
          {
            author: { screen_name: "example" },
            id: "100",
            reposted_by: null,
            type: "status",
            url: 100,
          },
        ],
      },
      "fxtwitter status url was not a string.",
    ],
    [
      {
        results: [
          {
            author: { screen_name: "example" },
            id: "100",
            reposted_by: null,
            type: "status",
            url: "not a URL",
          },
        ],
      },
      "fxtwitter status url was invalid.",
    ],
    [
      {
        results: [
          {
            author: { screen_name: "example" },
            id: "100",
            type: "status",
            url: "https://x.com/example/status/100",
          },
        ],
      },
      "fxtwitter status reposted_by was missing.",
    ],
    [
      {
        results: [
          {
            author: { screen_name: "example" },
            id: "100",
            reposted_by: {},
            type: "status",
            url: "https://x.com/example/status/100",
          },
        ],
      },
      "fxtwitter status reposted_by screen_name was not a string or null.",
    ],
    [
      {
        results: [
          {
            author: {},
            id: "100",
            reposted_by: null,
            type: "status",
            url: "https://x.com/example/status/100",
          },
        ],
      },
      "fxtwitter status author screen_name was not a string.",
    ],
    [
      {
        results: [
          {
            author: { screen_name: "example" },
            id: "100",
            reposted_by: null,
            type: "status",
            url: "https://twitter.com/example/status/100",
          },
        ],
      },
      "fxtwitter status url was invalid.",
    ],
  ])("rejects invalid response fields", async (body, message) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(body),
    );
    const client = createFxTwitterClient({
      fetch: fetchMock as typeof fetch,
    });

    await expect(client.listUserStatuses("example")).rejects.toThrow(message);
  });

  it("propagates a timeout abort from fetch", async () => {
    const timeoutError = new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError",
    );
    const fetchMock = vi.fn(async () => {
      throw timeoutError;
    });
    const client = createFxTwitterClient({
      fetch: fetchMock as typeof fetch,
    });

    await expect(client.listUserStatuses("example")).rejects.toBe(timeoutError);
  });
});

const jsonResponse = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    headers: {
      "content-type": "application/json",
    },
  });

const toRequestUrlString = (input: RequestInfo | URL): string => {
  if (input instanceof URL) {
    return input.toString();
  }
  if (input instanceof Request) {
    return input.url;
  }
  return input;
};
