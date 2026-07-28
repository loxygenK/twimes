const API_BASE_URL = "https://api.fxtwitter.com";
const REQUEST_TIMEOUT_MS = 15_000;

export type FxTwitterStatus = {
  snapshotKey: `status:${string}` | `repost:${string}`;
  url: string;
};

export type FxTwitterService = {
  listUserStatuses: (handle: string) => Promise<FxTwitterStatus[]>;
};

export type FxTwitterClientConfig = {
  fetch?: typeof fetch;
};

export const createFxTwitterClient = (config: FxTwitterClientConfig = {}): FxTwitterService => {
  const clientFetch = config.fetch ?? fetch;

  return {
    listUserStatuses: async (handle) => {
      const url = new URL(`/2/profile/${encodeURIComponent(handle)}/statuses`, API_BASE_URL);
      url.searchParams.set("count", "100");
      url.searchParams.set("with_replies", "1");

      const response = await clientFetch(url, {
        headers: {
          "user-agent": "twimes/0.1 (+https://github.com/su8ru/twimes)",
        },
        method: "GET",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        throw new Error(
          `fxtwitter statuses request failed: ${response.status} ${await response.text()}`,
        );
      }

      const body: unknown = await response.json();
      return asStatusesResponse(body).results.flatMap((result) => {
        const status = asFxTwitterStatus(result, handle);
        return status === undefined ? [] : [status];
      });
    },
  };
};

type StatusesResponse = {
  results: unknown[];
};

const asStatusesResponse = (value: unknown): StatusesResponse => {
  if (!isRecord(value) || !Array.isArray(value["results"])) {
    throw new Error("fxtwitter statuses response results was not an array.");
  }

  return {
    results: value["results"],
  };
};

const asFxTwitterStatus = (value: unknown, handle: string): FxTwitterStatus | undefined => {
  if (!isRecord(value)) {
    throw new Error("fxtwitter status was not an object.");
  }
  if (value["type"] !== "status") {
    throw new Error("fxtwitter status type was not status.");
  }
  if (typeof value["id"] !== "string" || value["id"].length === 0) {
    throw new Error("fxtwitter status id was not a non-empty string.");
  }
  if (typeof value["url"] !== "string") {
    throw new Error("fxtwitter status url was not a string.");
  }

  const author = value["author"];
  if (!isRecord(author) || typeof author["screen_name"] !== "string") {
    throw new Error("fxtwitter status author screen_name was not a string.");
  }

  if (!Object.hasOwn(value, "reposted_by")) {
    throw new Error("fxtwitter status reposted_by was missing.");
  }
  const repostedBy = value["reposted_by"];
  let reposterScreenName: string | undefined;
  if (repostedBy !== null) {
    if (!isRecord(repostedBy) || typeof repostedBy["screen_name"] !== "string") {
      throw new Error("fxtwitter status reposted_by screen_name was not a string or null.");
    }
    reposterScreenName = repostedBy["screen_name"];
  }

  const fxtwitterUrl = toFxTwitterUrl(value["url"]);
  const normalizedHandle = handle.toLowerCase();
  const belongsToHandle =
    author["screen_name"].toLowerCase() === normalizedHandle ||
    reposterScreenName?.toLowerCase() === normalizedHandle;
  if (!belongsToHandle) {
    return undefined;
  }

  return {
    snapshotKey: `${repostedBy === null ? "status" : "repost"}:${value["id"]}`,
    url: fxtwitterUrl,
  };
};

const toFxTwitterUrl = (value: string): string => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("fxtwitter status url was invalid.");
  }

  if (
    url.protocol !== "https:" ||
    url.hostname !== "x.com" ||
    url.username.length > 0 ||
    url.password.length > 0
  ) {
    throw new Error("fxtwitter status url was invalid.");
  }

  url.host = "fxtwitter.com";
  url.search = "";
  url.hash = "";
  return url.toString();
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
