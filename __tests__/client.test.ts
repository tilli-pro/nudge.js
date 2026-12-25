import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { callTimeoutMs, createNudgeClient } from "../src/client.js";
import { isNudgeError, NudgeError as NudgeErrorClass } from "../src/errors.js";
import { placeholderId } from "./helpers/fixtures.js";
import type {
  NudgeRequest,
  NudgeResponse,
  NudgeTransport,
} from "../src/classify.js";
import type { CallOptions, NudgeClient } from "../src/client.js";
import type { NudgeError } from "../src/errors.js";
import type { OtpSendInput } from "../src/otp.js";
import type {
  DirectSendInput,
  MultiChannelSendInput,
  SendInput,
} from "../src/send.js";
import type { StatsQuery } from "../src/stats.js";

const BASE_URL = "https://nudge.example.com/api";
const API_KEY = "test-api-key";
const EMAIL = "recipient-1@example.com";
const REF = "fixture-ref";

const SEND: SendInput = {
  externalRef: REF,
  channel: "email",
  to: { email: EMAIL },
  mergeTags: { fixtureTag: "fixture value" },
};

const OTP_SEND: OtpSendInput = {
  externalRef: REF,
  channel: "email",
  to: { email: EMAIL },
  mergeTags: { fixtureTag: "fixture value" },
};

const DIRECT: DirectSendInput = {
  channel: "email",
  to: { email: EMAIL },
  content: { subject: "Fixture subject", html: "<p>Fixture</p>" },
  mergeTags: {},
};

const MULTI: MultiChannelSendInput = {
  externalRef: "fixture-ref",
  channels: ["email", "sms"],
  to: { email: EMAIL, phone: "+15550100001" },
  mergeTags: {},
};
const MULTI_ACCEPTED = {
  HasErrors: false,
  Code: 200,
  NotificationLogId: null,
  NudgeExternalRef: "fixture-ref",
  Results: [
    { channel: 0, notificationLogId: placeholderId(1), errCode: 0 },
    { channel: 1, notificationLogId: placeholderId(2), errCode: 0 },
  ],
};

const ACCEPTED = {
  HasErrors: false,
  Code: 200,
  NotificationLogId: placeholderId(2),
};
const KEYED: SendInput = {
  ...SEND,
  idempotencyKey: placeholderId(1),
};
const SERVER_ERROR = {
  HasErrors: true,
  Code: 500,
  Error: "Internal Error. Please contact with our support",
};

const envelope = (data: unknown) => ({
  data,
  code: 200,
  errCode: 0,
  errors: [],
  hasErrors: false,
  errorGuid: null,
});

type FetchStub = Mock<typeof globalThis.fetch>;
type TransportStub = { request: Mock<NudgeTransport["request"]> };

function reply(status: number, body: unknown): NudgeResponse {
  return { status, headers: new Headers(), body };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function stubTransport(): TransportStub {
  return { request: vi.fn<NudgeTransport["request"]>() };
}

function lastRequest(transport: TransportStub): NudgeRequest {
  const call = transport.request.mock.lastCall;
  if (!call) throw new Error("the transport was not called");
  return call[0];
}

function lastFetch(stub: FetchStub): { url: string; init: RequestInit } {
  const call = stub.mock.lastCall;
  if (!call) throw new Error("fetch was not called");
  return { url: String(call[0]), init: call[1] ?? {} };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to reject");
}

async function failure(promise: Promise<unknown>): Promise<NudgeError> {
  const error = await rejection(promise);
  if (!isNudgeError(error))
    throw new Error("expected a NudgeError", { cause: error });
  return error;
}

// A transport call that settles only when its signal aborts, the way fetch does.
function rejectOnAbort(signal: AbortSignal | null | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

function observe(call: Promise<unknown>): {
  readonly outcome: Promise<unknown>;
  isSettled(): boolean;
} {
  let settled = false;
  const outcome = call
    .then(
      () => "resolved" as unknown,
      (error: unknown) => error,
    )
    .finally(() => {
      settled = true;
    });
  return { outcome, isSettled: () => settled };
}

// AbortSignal.timeout is native and not driven by fake timers: replace it with a signal a fake timer aborts.
function mockTimeoutSignal() {
  return vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort(
        new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        ),
      );
    }, milliseconds);
    return controller.signal;
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createNudgeClient", () => {
  it("throws invalid synchronously for bad options", () => {
    let caught: unknown;
    try {
      createNudgeClient({ apiKey: "  " });
    } catch (error) {
      caught = error;
    }
    expect(isNudgeError(caught)).toBe(true);
    expect(caught).toMatchObject({
      code: "invalid",
      operation: "createNudgeClient",
      status: null,
    });
  });

  it("makes no request and starts no timer", () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const any = vi.spyOn(AbortSignal, "any");
    const fetchStub: FetchStub = vi.fn<typeof globalThis.fetch>();
    const transport = stubTransport();
    createNudgeClient({ apiKey: API_KEY, baseUrl: BASE_URL, fetch: fetchStub });
    createNudgeClient({ apiKey: API_KEY, transport });
    expect(timeout).not.toHaveBeenCalled();
    expect(any).not.toHaveBeenCalled();
    expect(fetchStub).not.toHaveBeenCalled();
    expect(transport.request).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("builds the HTTP transport from apiKey, baseUrl and fetch", async () => {
    const fetchStub: FetchStub = vi.fn<typeof globalThis.fetch>(async () =>
      jsonResponse(ACCEPTED),
    );
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: fetchStub,
    });
    await expect(client.send(SEND)).resolves.toEqual({
      accepted: true,
      notificationLogId: placeholderId(2),
      fanOut: [],
    });
    const { url, init } = lastFetch(fetchStub);
    expect(url).toBe("https://nudge.example.com/api/v2/Nudge/Send");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe(API_KEY);
  });

  it("works with methods taken off the client", async () => {
    const transport = stubTransport();
    transport.request.mockImplementation(async (request) => {
      if (request.operation === "send") return reply(200, ACCEPTED);
      if (request.operation === "stats.list")
        return reply(200, envelope({ pageData: [] }));
      return reply(200, []);
    });
    const { send, stats, preferences } = createNudgeClient({
      apiKey: API_KEY,
      transport,
    });
    const { list } = stats;
    const { get } = preferences;
    await expect(send(SEND)).resolves.toMatchObject({
      accepted: true,
    });
    await expect(
      list({ channel: "email", timeZone: "Etc/UTC" }),
    ).resolves.toEqual({
      entries: [],
    });
    await expect(get({ recipientId: "fixture-recipient" })).resolves.toEqual(
      [],
    );
  });
});

describe("requests", () => {
  it("hands the transport the operation's request with a signal", async () => {
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, ACCEPTED));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    await client.send({ ...SEND, idempotencyKey: placeholderId(1) });
    expect(transport.request).toHaveBeenCalledTimes(1);
    const request = lastRequest(transport);
    expect(request).toMatchObject({
      operation: "send",
      method: "POST",
      path: "v2/Nudge/Send",
      body: {
        nudgeExternalRef: REF,
        channel: 0,
        toEmailAddress: EMAIL,
        mergeTags: [{ tagName: "fixtureTag", tagValue: "fixture value" }],
        idempotencyKey: placeholderId(1),
      },
    });
    expect(request.signal).toBeInstanceOf(AbortSignal);
  });

  const details = {
    id: placeholderId(1),
    recipientId: null,
    email: EMAIL,
    phoneNumber: null,
    status: "Delivered",
    paymentUrl: null,
    customFields: {},
    mergeTags: null,
  };
  const lookup = { recipientId: "fixture-recipient" };
  const change = { preferenceType: "Fixture category", email: true };
  type Run = (client: NudgeClient) => Promise<unknown>;
  const WIRED: [string, string, string, unknown, Run][] = [
    [
      "send.direct",
      "POST",
      "v2/Nudge/Send",
      ACCEPTED,
      (c) => c.sendDirect(DIRECT),
    ],
    [
      "send.multi",
      "POST",
      "v2/Nudge/Send",
      MULTI_ACCEPTED,
      (c) => c.sendMultiChannel(MULTI),
    ],
    [
      "otp.send",
      "POST",
      "v2/Nudge/Send",
      { ...ACCEPTED, OtpSessionId: 1, ExpiresAt: "2099-12-31T23:59:59Z" },
      (c) => c.otp.send(OTP_SEND),
    ],
    [
      "otp.verify",
      "POST",
      "v1/Otp/Verify",
      { HasErrors: false, Code: 200, Status: "Verified", Reason: "Matched" },
      (c) => c.otp.verify({ otpSessionId: 1, code: "100001" }),
    ],
    [
      "stats.list",
      "POST",
      "v1/NotificationStats",
      envelope({ pageData: [] }),
      (c) => c.stats.list({ channel: "sms", timeZone: "Etc/UTC" }),
    ],
    [
      "stats.details",
      "GET",
      "v1/NotificationStats/GetNotificationDetails",
      envelope(details),
      (c) =>
        c.stats.details({
          channel: "email",
          notificationLogId: placeholderId(1),
        }),
    ],
    [
      "stats.body",
      "POST",
      "v1/NotificationStats/GetNotificationBody",
      envelope("<p>Fixture body</p>"),
      (c) =>
        c.stats.body({
          channel: "email",
          notificationLogId: placeholderId(1),
        }),
    ],
    [
      "preferences.get",
      "POST",
      "v1/CustomerPreference/Get",
      [],
      (c) => c.preferences.get(lookup),
    ],
    [
      "preferences.history",
      "POST",
      "v1/CustomerPreference/GetHistory",
      [],
      (c) => c.preferences.history(lookup),
    ],
    [
      "preferences.update",
      "POST",
      "v1/CustomerPreference/Update",
      envelope({ success: true }),
      (c) => c.preferences.update({ ...lookup, changes: [change] }),
    ],
    [
      "preferences.link",
      "POST",
      "v1/CustomerPreference/CreateNudgeCustomerPreferenceLink",
      envelope({
        customerPreferenceUrl:
          "https://nudge.example.com/S/fixture-tenant/fixture-key-1",
      }),
      (c) => c.preferences.createLink(lookup),
    ],
    [
      "batch.import",
      "POST",
      "v1/ContactData/Import",
      envelope({ recipientGroupId: 1, recipientIdWarning: null }),
      (c) =>
        c.batch.import({
          channel: "email",
          externalRef: REF,
          fileName: "fixture-contacts.csv",
          content: "EmailAddress\n",
        }),
    ],
    [
      "batch.launch",
      "POST",
      "v1/Nudge/Launch",
      { code: 200, errCode: 0, errors: [], hasErrors: false, errorGuid: null },
      (c) => c.batch.launch({ channel: "email", externalRef: REF }),
    ],
    [
      "surveys.list",
      "POST",
      "v1/Surveys",
      envelope({ pageData: [], totalCount: 0, errors: 0 }),
      (c) => c.surveys.list({ surveyName: "Fixture survey" }),
    ],
  ];
  it.each(WIRED)(
    "wires %s to its own request and reader",
    async (operation, method, path, body, run) => {
      const transport = stubTransport();
      transport.request.mockResolvedValue(reply(200, body));
      await run(createNudgeClient({ apiKey: API_KEY, transport }));
      expect(transport.request).toHaveBeenCalledTimes(1);
      expect(lastRequest(transport)).toMatchObject({ operation, method, path });
    },
  );

  it("sends by nudge id and classifies with the same rules", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const byId: SendInput = {
      nudgeId: 1,
      channel: "email",
      to: { email: EMAIL },
      mergeTags: { fixtureTag: "fixture value" },
    };

    transport.request.mockResolvedValueOnce(reply(200, ACCEPTED));
    await expect(client.send(byId)).resolves.toEqual({
      accepted: true,
      notificationLogId: placeholderId(2),
      fanOut: [],
    });
    expect(lastRequest(transport)).toMatchObject({
      operation: "send",
      method: "POST",
      path: "v2/Nudge/Send",
      body: {
        nudgeId: 1,
        channel: 0,
        toEmailAddress: EMAIL,
        mergeTags: [{ tagName: "fixtureTag", tagValue: "fixture value" }],
      },
    });

    // Without a key a repeat is not safe, by id as by ref.
    for (const [input, retryable] of [
      [byId, false],
      [{ ...byId, idempotencyKey: placeholderId(1) }, true],
    ] as const) {
      transport.request.mockResolvedValueOnce(reply(500, SERVER_ERROR));
      // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
      const error = await failure(client.send(input));
      expect(error).toMatchObject({ code: "server", retryable });
    }
  });

  it("refuses a send with both references or none without a request", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    for (const input of [
      { ...SEND, nudgeId: 1 },
      { ...SEND, externalRef: undefined },
    ]) {
      // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
      const error = await failure(client.send(input as unknown as SendInput));
      expect(error).toMatchObject({
        code: "invalid",
        operation: "send",
        status: null,
      });
    }
    expect(transport.request).not.toHaveBeenCalled();
  });

  it("rejects a stats filter the query cannot take, without a request", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const base = { timeZone: "Etc/UTC" } as const;
    const queries: StatsQuery[] = [
      { ...base, channel: "sms", email: EMAIL },
      { ...base, channel: "email", phone: "+15550100001" },
      { ...base, channel: "email", notificationLogId: " " },
      {
        ...base,
        channel: "email",
        notificationLogId: placeholderId(1),
        recipientId: "fixture-recipient",
      },
    ];
    for (const query of queries) {
      // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
      const error = await failure(client.stats.list(query));
      expect(error).toMatchObject({
        code: "invalid",
        operation: "stats.list",
        status: null,
      });
    }
    expect(transport.request).not.toHaveBeenCalled();
  });

  it("rejects invalid input without a request", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const sendError = await failure(client.send({ ...SEND, externalRef: "" }));
    expect(sendError).toMatchObject({
      code: "invalid",
      operation: "send",
      status: null,
    });
    const listError = await failure(
      client.stats.list({ channel: "email", timeZone: "" }),
    );
    expect(listError).toMatchObject({
      code: "invalid",
      operation: "stats.list",
      status: null,
    });
    const bodyError = await failure(
      client.stats.body({ channel: "email", notificationLogId: "" }),
    );
    expect(bodyError).toMatchObject({
      code: "invalid",
      operation: "stats.body",
      status: null,
    });
    const updateError = await failure(
      client.preferences.update({
        recipientId: "fixture-recipient",
        changes: [],
      }),
    );
    expect(updateError).toMatchObject({
      code: "invalid",
      operation: "preferences.update",
      status: null,
    });
    const linkError = await failure(
      client.preferences.createLink({ recipientId: " " }),
    );
    expect(linkError).toMatchObject({
      code: "invalid",
      operation: "preferences.link",
      status: null,
    });
    // Categories hold at least one entry.
    const emptyLinkError = await failure(
      client.preferences.createLink({
        recipientId: "fixture-recipient",
        categories: [],
      }),
    );
    expect(emptyLinkError).toMatchObject({
      code: "invalid",
      operation: "preferences.link",
      status: null,
    });
    // A recipient type is filled when given.
    const blankTypeError = await failure(
      client.preferences.createLink({
        recipientId: "fixture-recipient",
        recipientType: " ",
      }),
    );
    expect(blankTypeError).toMatchObject({
      code: "invalid",
      operation: "preferences.link",
      status: null,
    });
    const otpSendError = await failure(
      client.otp.send({ ...OTP_SEND, mergeTags: { otp: "123456" } }),
    );
    expect(otpSendError).toMatchObject({
      code: "invalid",
      operation: "otp.send",
      status: null,
    });
    const directError = await failure(
      client.sendDirect({ ...DIRECT, to: { email: "no-at-sign" } }),
    );
    expect(directError).toMatchObject({
      code: "invalid",
      operation: "send.direct",
      status: null,
    });
    const multiError = await failure(
      client.sendMultiChannel({ ...MULTI, idempotencyKey: "k".repeat(199) }),
    );
    expect(multiError).toMatchObject({
      code: "invalid",
      operation: "send.multi",
      status: null,
    });
    const otpVerifyError = await failure(
      client.otp.verify({ otpSessionId: 0, code: "123456" }),
    );
    expect(otpVerifyError).toMatchObject({
      code: "invalid",
      operation: "otp.verify",
      status: null,
    });
    expect(transport.request).not.toHaveBeenCalled();
  });
});

describe("timeout", () => {
  it("times out after 10 seconds by default", async () => {
    vi.useFakeTimers();
    const timeout = mockTimeoutSignal();
    const fetchStub: FetchStub = vi.fn<typeof globalThis.fetch>((_url, init) =>
      rejectOnAbort(init?.signal),
    );
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: fetchStub,
    });
    const { outcome, isSettled } = observe(client.send(SEND));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(isSettled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await outcome;
    expect(isNudgeError(error)).toBe(true);
    expect(error).toMatchObject({
      code: "timeout",
      operation: "send",
      status: null,
      transient: true,
      retryable: false,
    });
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it("uses timeoutMs", async () => {
    vi.useFakeTimers();
    const timeout = mockTimeoutSignal();
    const fetchStub: FetchStub = vi.fn<typeof globalThis.fetch>((_url, init) =>
      rejectOnAbort(init?.signal),
    );
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: fetchStub,
      timeoutMs: 250,
    });
    const { outcome, isSettled } = observe(
      client.stats.list({ channel: "email", timeZone: "Etc/UTC" }),
    );
    await vi.advanceTimersByTimeAsync(249);
    expect(isSettled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({
      code: "timeout",
      operation: "stats.list",
      status: null,
    });
    expect(timeout).toHaveBeenCalledWith(250);
  });

  it("applies the timeout to any transport", async () => {
    vi.useFakeTimers();
    mockTimeoutSignal();
    const transport = stubTransport();
    transport.request.mockImplementation((request) =>
      rejectOnAbort(request.signal),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const { outcome, isSettled } = observe(
      client.preferences.get({ recipientId: "fixture-recipient" }),
    );
    await vi.advanceTimersByTimeAsync(9_999);
    expect(isSettled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({
      code: "timeout",
      operation: "preferences.get",
      status: null,
    });
  });
});

describe("per-call timeout", () => {
  it("wins over the client's timeoutMs", async () => {
    vi.useFakeTimers();
    const timeout = mockTimeoutSignal();
    const transport = stubTransport();
    transport.request.mockImplementation((request) =>
      rejectOnAbort(request.signal),
    );
    const client = createNudgeClient({
      apiKey: API_KEY,
      transport,
      timeoutMs: 250,
    });
    const { outcome, isSettled } = observe(
      client.send(SEND, { timeoutMs: 4_000 }),
    );
    await vi.advanceTimersByTimeAsync(3_999);
    expect(isSettled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({
      code: "timeout",
      operation: "send",
      status: null,
    });
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledWith(4_000);
  });

  it("can be shorter than the default", async () => {
    vi.useFakeTimers();
    const timeout = mockTimeoutSignal();
    const transport = stubTransport();
    transport.request.mockImplementation((request) =>
      rejectOnAbort(request.signal),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const { outcome, isSettled } = observe(
      client.preferences.get(
        { recipientId: "fixture-recipient" },
        { timeoutMs: 1 },
      ),
    );
    expect(isSettled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({
      code: "timeout",
      operation: "preferences.get",
    });
    expect(timeout).toHaveBeenCalledWith(1);
  });

  it("applies to that call only", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, ACCEPTED));
    const client = createNudgeClient({
      apiKey: API_KEY,
      transport,
      timeoutMs: 250,
    });
    await client.send(SEND, { timeoutMs: 4_000 });
    await client.send(SEND);
    await client.send(SEND, {});
    await client.send(SEND, { timeoutMs: undefined });
    expect(timeout.mock.calls).toEqual([[4_000], [250], [250], [250]]);
  });

  it("works together with the caller's signal", async () => {
    vi.useFakeTimers();
    mockTimeoutSignal();
    const transport = stubTransport();
    transport.request.mockImplementation((request) =>
      rejectOnAbort(request.signal),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const controller = new AbortController();
    const timedOut = observe(
      client.send(SEND, {
        signal: controller.signal,
        timeoutMs: 50,
      }),
    );
    await vi.advanceTimersByTimeAsync(50);
    expect(await timedOut.outcome).toMatchObject({ code: "timeout" });

    const reason = new Error("caller gave up");
    const aborted = observe(
      client.send(SEND, {
        signal: controller.signal,
        timeoutMs: 50,
      }),
    );
    controller.abort(reason);
    expect(await aborted.outcome).toBe(reason);
  });

  it.each([
    600_001,
    2 ** 31 - 1,
    2 ** 31,
    2 ** 32,
    Number.MAX_SAFE_INTEGER,
    1e21,
  ])(
    "refuses a per-call timeoutMs of %d and makes no request",
    async (huge) => {
      const timeout = vi.spyOn(AbortSignal, "timeout");
      const transport = stubTransport();
      transport.request.mockResolvedValue(reply(200, ACCEPTED));
      const client = createNudgeClient({ apiKey: API_KEY, transport });
      const outcome = await client
        .send(SEND, { timeoutMs: huge })
        .catch((error: unknown) => error);
      expect(isNudgeError(outcome)).toBe(true);
      expect(outcome).toMatchObject({
        code: "invalid",
        operation: "send",
        status: null,
      });
      expect(transport.request).not.toHaveBeenCalled();
      expect(timeout).not.toHaveBeenCalled();
    },
  );

  it("uses a per-call timeoutMs of 10 minutes as given", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, ACCEPTED));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    await client.send(SEND, { timeoutMs: 600_000 });
    expect(timeout.mock.calls).toEqual([[600_000]]);
  });

  it.each([600_001, 1_800_000, 2 ** 31, 2 ** 32])(
    "refuses a client timeoutMs of %d when the client is created",
    (huge) => {
      let caught: unknown;
      try {
        createNudgeClient({
          apiKey: API_KEY,
          transport: stubTransport(),
          timeoutMs: huge,
        });
      } catch (error) {
        caught = error;
      }
      expect(isNudgeError(caught)).toBe(true);
      expect(caught).toMatchObject({
        code: "invalid",
        operation: "createNudgeClient",
      });
    },
  );

  it("uses a client timeoutMs of 10 minutes as given", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, ACCEPTED));
    const client = createNudgeClient({
      apiKey: API_KEY,
      transport,
      timeoutMs: 600_000,
    });
    await client.send(SEND);
    await client.send(SEND, { timeoutMs: 5 });
    expect(timeout.mock.calls).toEqual([[600_000], [5]]);
  });

  it("raises the client's timeoutMs to an operation's floor, never a per-call one", () => {
    expect(callTimeoutMs(undefined, 10_000)).toBe(10_000);
    expect(callTimeoutMs(undefined, 10_000, 120_000)).toBe(120_000);
    expect(callTimeoutMs(undefined, 300_000, 120_000)).toBe(300_000);
    expect(callTimeoutMs(5_000, 10_000, 120_000)).toBe(5_000);
    expect(callTimeoutMs(5_000, 10_000)).toBe(5_000);
  });

  const bad: [string, unknown][] = [
    ["a timeoutMs of 0", { timeoutMs: 0 }],
    ["a negative timeoutMs", { timeoutMs: -1 }],
    ["a fractional timeoutMs", { timeoutMs: 1.5 }],
    ["a NaN timeoutMs", { timeoutMs: Number.NaN }],
    ["an infinite timeoutMs", { timeoutMs: Number.POSITIVE_INFINITY }],
    ["a string timeoutMs", { timeoutMs: "100" }],
    ["a null timeoutMs", { timeoutMs: null }],
    ["null options", null],
    ["options that are not an object", "250"],
  ];
  it.each(bad)(
    "rejects %s as invalid with the operation's name, without a request",
    async (_label, options) => {
      const timeout = vi.spyOn(AbortSignal, "timeout");
      const transport = stubTransport();
      const client = createNudgeClient({ apiKey: API_KEY, transport });
      const callOptions = options as CallOptions;
      const calls: [string, Promise<unknown>][] = [
        ["send", client.send(SEND, callOptions)],
        [
          "stats.list",
          client.stats.list(
            { channel: "email", timeZone: "Etc/UTC" },
            callOptions,
          ),
        ],
        [
          "stats.details",
          client.stats.details(
            { channel: "email", notificationLogId: placeholderId(1) },
            callOptions,
          ),
        ],
        [
          "stats.body",
          client.stats.body(
            { channel: "email", notificationLogId: placeholderId(1) },
            callOptions,
          ),
        ],
        [
          "preferences.get",
          client.preferences.get(
            { recipientId: "fixture-recipient" },
            callOptions,
          ),
        ],
        [
          "preferences.history",
          client.preferences.history(
            { recipientId: "fixture-recipient" },
            callOptions,
          ),
        ],
        [
          "preferences.update",
          client.preferences.update(
            {
              recipientId: "fixture-recipient",
              changes: [{ preferenceType: "Fixture category", email: true }],
            },
            callOptions,
          ),
        ],
      ];
      for (const [operation, call] of calls) {
        // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
        const error = await failure(call);
        expect(error).toMatchObject({
          code: "invalid",
          operation,
          status: null,
          retryable: false,
        });
        expect(error.message).toBe(`nudge ${operation}: invalid`);
      }
      expect(transport.request).not.toHaveBeenCalled();
      expect(timeout).not.toHaveBeenCalled();
    },
  );

  it("names the input's fault before the options'", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const error = await failure(
      client.send({ ...SEND, externalRef: "" }, { timeoutMs: 0 }),
    );
    expect(error).toMatchObject({ code: "invalid", operation: "send" });
    expect(transport.request).not.toHaveBeenCalled();
  });
});

describe("caller abort", () => {
  it("rethrows the caller's reason untouched", async () => {
    const reason = new Error("caller gave up");
    const controller = new AbortController();
    controller.abort(reason);
    const fetchStub: FetchStub = vi.fn<typeof globalThis.fetch>((_url, init) =>
      rejectOnAbort(init?.signal),
    );
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: fetchStub,
    });
    const error = await rejection(
      client.send(SEND, { signal: controller.signal }),
    );
    expect(error).toBe(reason);
    expect(isNudgeError(error)).toBe(false);
  });

  it("aborts the transport's signal when the caller aborts", async () => {
    const controller = new AbortController();
    const transport = stubTransport();
    transport.request.mockImplementation((request) =>
      rejectOnAbort(request.signal),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const call = rejection(client.send(SEND, { signal: controller.signal }));
    const { signal } = lastRequest(transport);
    expect(signal?.aborted).toBe(false);
    const reason = new Error("caller stopped");
    controller.abort(reason);
    expect(await call).toBe(reason);
    expect(signal?.aborted).toBe(true);
  });
});

describe("a transport that ignores its signal", () => {
  // Settles after the given time whatever its signal does.
  const slow = (milliseconds: number) => (): Promise<NudgeResponse> =>
    new Promise((resolve) => {
      setTimeout(() => resolve(reply(200, ACCEPTED)), milliseconds);
    });

  it("is not called when the caller's signal has aborted already", async () => {
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, ACCEPTED));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const reason = new Error("caller gave up");
    const controller = new AbortController();
    controller.abort(reason);
    expect(
      await rejection(client.send(SEND, { signal: controller.signal })),
    ).toBe(reason);
    expect(transport.request).not.toHaveBeenCalled();
  });

  it("rejects with the caller's reason when the caller aborts a pending call", async () => {
    vi.useFakeTimers();
    const transport = stubTransport();
    transport.request.mockImplementation(slow(300));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const controller = new AbortController();
    const call = observe(client.send(SEND, { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(20);
    expect(call.isSettled()).toBe(false);
    const reason = new Error("caller stopped");
    controller.abort(reason);
    expect(await call.outcome).toBe(reason);
    // The answer that arrives later is dropped.
    await vi.advanceTimersByTimeAsync(300);
    expect(await call.outcome).toBe(reason);
  });

  it.each([
    ["the client's timeoutMs", { timeoutMs: 50 }, undefined],
    ["a call's timeoutMs", {}, { timeoutMs: 50 }],
  ] as const)(
    "rejects as timeout at %s and not before",
    async (_name, clientOptions, callOptions) => {
      vi.useFakeTimers();
      mockTimeoutSignal();
      const transport = stubTransport();
      transport.request.mockImplementation(slow(300));
      const client = createNudgeClient({
        apiKey: API_KEY,
        transport,
        ...clientOptions,
      });
      const call = observe(client.send(KEYED, callOptions));
      await vi.advanceTimersByTimeAsync(49);
      expect(call.isSettled()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await call.outcome).toMatchObject({
        code: "timeout",
        operation: "send",
        status: null,
        retryable: true,
      });
    },
  );

  it("resolves an answer that arrives within the limit", async () => {
    vi.useFakeTimers();
    mockTimeoutSignal();
    const transport = stubTransport();
    transport.request.mockImplementation(slow(40));
    const client = createNudgeClient({
      apiKey: API_KEY,
      transport,
      timeoutMs: 50,
    });
    const call = observe(client.send(SEND));
    await vi.advanceTimersByTimeAsync(40);
    expect(await call.outcome).toBe("resolved");
  });

  it("answers network when the transport throws before it returns a promise", async () => {
    const transport = stubTransport();
    const cause = new TypeError("no promise");
    transport.request.mockImplementation(() => {
      throw cause;
    });
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const error = await failure(client.send(SEND));
    expect(error).toMatchObject({ code: "network", retryable: false });
    expect(error.cause).toBe(cause);
  });
});

describe("failures", () => {
  it("answers network with the transport's error as cause", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const cause = new TypeError("fetch failed");
    transport.request.mockRejectedValueOnce(cause);
    const rejected = await failure(client.send(SEND));
    expect(rejected).toMatchObject({
      code: "network",
      operation: "send",
      status: null,
      transient: true,
      retryable: false,
    });
    expect(rejected.cause).toBe(cause);
    transport.request.mockImplementationOnce(() => {
      throw cause;
    });
    const thrown = await failure(client.send(SEND));
    expect(thrown).toMatchObject({
      code: "network",
      operation: "send",
      status: null,
    });
    expect(thrown.cause).toBe(cause);
  });

  it("answers server for a body the operation cannot read", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    transport.request.mockResolvedValueOnce(reply(200, envelope({})));
    const listError = await failure(
      client.stats.list({ channel: "email", timeZone: "Etc/UTC" }),
    );
    expect(listError).toMatchObject({
      code: "server",
      operation: "stats.list",
      status: 200,
    });
    transport.request.mockResolvedValueOnce(
      reply(200, envelope({ success: false })),
    );
    const change = { preferenceType: "Fixture category", email: true };
    const updateError = await failure(
      client.preferences.update({
        recipientId: "fixture-recipient",
        changes: [change],
      }),
    );
    expect(updateError).toMatchObject({
      code: "server",
      operation: "preferences.update",
      status: 200,
    });
  });

  it("makes one request on a server error", async () => {
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(500, SERVER_ERROR));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const error = await failure(client.send(SEND));
    expect(error).toMatchObject({
      code: "server",
      operation: "send",
      status: 500,
      transient: true,
      retryable: false,
    });
    expect(transport.request).toHaveBeenCalledTimes(1);
  });

  it("rethrows a NudgeError the transport throws, unchanged", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const refused = new NudgeErrorClass({
      code: "invalid",
      operation: "send",
    });
    transport.request.mockRejectedValueOnce(refused);
    expect(await rejection(client.send(SEND))).toBe(refused);
    transport.request.mockImplementationOnce(() => {
      throw refused;
    });
    expect(await rejection(client.send(KEYED))).toBe(refused);
  });

  it("decides itself whether a transient NudgeError of the transport is safe to repeat", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const cause = new Error("the transport's reason");
    for (const code of ["network", "timeout", "server"] as const) {
      const thrown = () =>
        new NudgeErrorClass({
          code,
          operation: "send",
          status: 503,
          nudgeErrCode: 7,
          serverMessage: "the transport's own text",
          cause,
        });
      // A transport cannot say more than the client knows of the request.
      expect(thrown().retryable).toBe(true);
      const calls: [() => Promise<unknown>, boolean][] = [
        [() => client.send(SEND), false],
        [() => client.send(KEYED), true],
        [() => client.sendDirect(DIRECT), false],
        [() => client.sendMultiChannel(MULTI), false],
        [() => client.otp.verify({ otpSessionId: 1, code: "123456" }), false],
        [
          () => client.stats.list({ channel: "email", timeZone: "Etc/UTC" }),
          true,
        ],
      ];
      for (const [call, retryable] of calls) {
        const error = thrown();
        transport.request.mockRejectedValueOnce(error);
        // biome-ignore lint/performance/noAwaitInLoops: each call takes the answer queued before it
        const rejected = await failure(call());
        expect(rejected).toMatchObject({
          code,
          operation: "send",
          status: 503,
          nudgeErrCode: 7,
          serverMessage: "the transport's own text",
          transient: true,
          retryable,
        });
        expect(rejected.cause).toBe(cause);
        // One that was safe already is the transport's own error.
        expect(rejected === error).toBe(retryable);
      }
    }
    // A refusal says the call was not carried out, on any operation.
    const limited = new NudgeErrorClass({
      code: "rate-limited",
      operation: "send",
    });
    transport.request.mockRejectedValueOnce(limited);
    expect(await rejection(client.send(SEND))).toBe(limited);
  });
});

describe("retryable", () => {
  const noResponse = new TypeError("fetch failed");

  it("says a send is safe to repeat only when it carries an idempotency key", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const answers: [() => void, string][] = [
      [() => transport.request.mockRejectedValueOnce(noResponse), "network"],
      [
        () => transport.request.mockResolvedValueOnce(reply(500, SERVER_ERROR)),
        "server",
      ],
      [
        () => transport.request.mockResolvedValueOnce(reply(200, "accepted")),
        "server",
      ],
    ];
    for (const [arrange, code] of answers) {
      for (const [input, retryable] of [
        [SEND, false],
        [KEYED, true],
      ] as const) {
        arrange();
        // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
        const error = await failure(client.send(input));
        expect(error).toMatchObject({ code, transient: true, retryable });
      }
    }
  });

  it("says a timed-out send is safe to repeat only with a key", async () => {
    for (const [input, retryable] of [
      [SEND, false],
      [KEYED, true],
    ] as const) {
      const transport = stubTransport();
      transport.request.mockImplementation((request) =>
        rejectOnAbort(request.signal),
      );
      const client = createNudgeClient({ apiKey: API_KEY, transport });
      // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
      const error = await failure(client.send(input, { timeoutMs: 1 }));
      expect(error).toMatchObject({ code: "timeout", retryable });
    }
  });

  it("never says a direct send is safe to repeat: Nudge keeps no key for one", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    transport.request.mockRejectedValueOnce(noResponse);
    expect(await failure(client.sendDirect(DIRECT))).toMatchObject({
      code: "network",
      operation: "send.direct",
      transient: true,
      retryable: false,
    });
    transport.request.mockResolvedValueOnce(reply(500, SERVER_ERROR));
    expect(await failure(client.sendDirect(DIRECT))).toMatchObject({
      code: "server",
      retryable: false,
    });
    // An answer the reader cannot take as a result.
    transport.request.mockResolvedValueOnce(reply(200, "accepted"));
    expect(await failure(client.sendDirect(DIRECT))).toMatchObject({
      code: "server",
      retryable: false,
    });
    // A key a caller without the types passes is refused, not sent as a promise.
    const keyed = { ...DIRECT, idempotencyKey: placeholderId(1) };
    expect(await failure(client.sendDirect(keyed))).toMatchObject({
      code: "invalid",
      status: null,
    });
    transport.request.mockResolvedValueOnce(reply(429, null));
    expect(await failure(client.sendDirect(DIRECT))).toMatchObject({
      code: "rate-limited",
      retryable: true,
    });
    expect(transport.request).toHaveBeenCalledTimes(4);
  });

  it("says a timed-out direct send cannot be repeated", async () => {
    const transport = stubTransport();
    transport.request.mockImplementation((request) =>
      rejectOnAbort(request.signal),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const error = await failure(client.sendDirect(DIRECT, { timeoutMs: 1 }));
    expect(error).toMatchObject({
      code: "timeout",
      operation: "send.direct",
      status: null,
      transient: true,
      retryable: false,
    });
  });

  it("never says a multi-channel send is safe to repeat, key or not", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const keyed = { ...MULTI, idempotencyKey: placeholderId(1) };
    for (const input of [MULTI, keyed]) {
      transport.request.mockRejectedValueOnce(noResponse);
      // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
      expect(await failure(client.sendMultiChannel(input))).toMatchObject({
        code: "network",
        operation: "send.multi",
        transient: true,
        retryable: false,
      });
      transport.request.mockResolvedValueOnce(reply(500, SERVER_ERROR));
      expect(await failure(client.sendMultiChannel(input))).toMatchObject({
        code: "server",
        retryable: false,
      });
      // A success without legs proves nothing.
      transport.request.mockResolvedValueOnce(reply(200, ACCEPTED));
      expect(await failure(client.sendMultiChannel(input))).toMatchObject({
        code: "server",
        status: 200,
        retryable: false,
      });
      transport.request.mockResolvedValueOnce(reply(429, null));
      expect(await failure(client.sendMultiChannel(input))).toMatchObject({
        code: "rate-limited",
        retryable: true,
      });
    }
  });

  it("says a timed-out multi-channel send cannot be repeated", async () => {
    const transport = stubTransport();
    transport.request.mockImplementation((request) =>
      rejectOnAbort(request.signal),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const error = await failure(
      client.sendMultiChannel(
        { ...MULTI, idempotencyKey: placeholderId(1) },
        { timeoutMs: 1 },
      ),
    );
    expect(error).toMatchObject({
      code: "timeout",
      operation: "send.multi",
      status: null,
      transient: true,
      retryable: false,
    });
  });

  it("says a refused send can be repeated, key or not", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    for (const input of [SEND, KEYED]) {
      transport.request.mockResolvedValueOnce(reply(429, null));
      // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
      const error = await failure(client.send(input));
      expect(error).toMatchObject({ code: "rate-limited", retryable: true });
    }
  });

  it("says a read, a preference update or a new link is always safe to repeat", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const calls: (() => Promise<unknown>)[] = [
      () => client.stats.list({ channel: "email", timeZone: "Etc/UTC" }),
      () =>
        client.stats.details({
          channel: "email",
          notificationLogId: placeholderId(1),
        }),
      () =>
        client.stats.body({
          channel: "sms",
          notificationLogId: placeholderId(1),
        }),
      () => client.preferences.get({ recipientId: "fixture-recipient" }),
      () => client.preferences.history({ recipientId: "fixture-recipient" }),
      () =>
        client.preferences.update({
          recipientId: "fixture-recipient",
          changes: [{ preferenceType: "Fixture category", email: true }],
        }),
      () => client.preferences.createLink({ recipientId: "fixture-recipient" }),
      () => client.surveys.list({ surveyName: "Fixture survey" }),
    ];
    for (const call of calls) {
      transport.request.mockRejectedValueOnce(noResponse);
      // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
      expect(await failure(call())).toMatchObject({
        code: "network",
        retryable: true,
      });
      transport.request.mockResolvedValueOnce(reply(500, SERVER_ERROR));
      expect(await failure(call())).toMatchObject({
        code: "server",
        retryable: true,
      });
      // A body the reader cannot use.
      transport.request.mockResolvedValueOnce(reply(200, envelope(null)));
      const unread = await failure(call());
      expect(unread.code).toBe("server");
      expect(unread.retryable).toBe(true);
    }
  });

  it("never says retry once an added channel was sent", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    transport.request.mockResolvedValueOnce(
      reply(500, {
        ...SERVER_ERROR,
        Error: "Failed to create an real time sms. Message: fixture",
        Results: [
          { channel: 1, errCode: 0, errors: ["fixture"] },
          { channel: 0, notificationLogId: placeholderId(3), errCode: 0 },
        ],
      }),
    );
    const error = await failure(
      client.send({
        ...KEYED,
        channel: "sms",
        to: { phone: "+15550100001" },
      }),
    );
    expect(error).toMatchObject({
      code: "server",
      status: 500,
      transient: true,
      retryable: false,
      fanOut: [
        {
          channel: "email",
          accepted: true,
          notificationLogId: placeholderId(3),
        },
      ],
    });

    // The caller's own leg is found by its channel, wherever it stands.
    transport.request.mockResolvedValueOnce(
      reply(500, {
        ...SERVER_ERROR,
        Results: [
          { channel: 0, notificationLogId: placeholderId(3), errCode: 0 },
          { channel: 1, errCode: 0, errors: ["fixture"] },
        ],
      }),
    );
    const second = await failure(
      client.send({
        ...KEYED,
        channel: "sms",
        to: { phone: "+15550100001" },
      }),
    );
    expect(second.retryable).toBe(false);
    expect(second.fanOut).toEqual([
      { channel: "email", accepted: true, notificationLogId: placeholderId(3) },
    ]);
  });

  it("finds the leg of a direct send by its channel, on a result and on an error", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const added = {
      channel: "sms",
      accepted: true,
      notificationLogId: placeholderId(3),
    };
    // The caller's e-mail leg is not first.
    transport.request.mockResolvedValueOnce(
      reply(200, {
        ...ACCEPTED,
        Results: [
          { channel: 1, notificationLogId: placeholderId(3), errCode: 0 },
          { channel: 0, notificationLogId: placeholderId(2), errCode: 0 },
        ],
      }),
    );
    expect(await client.sendDirect(DIRECT)).toEqual({
      accepted: true,
      notificationLogId: placeholderId(2),
      fanOut: [added],
    });
    transport.request.mockResolvedValueOnce(
      reply(500, {
        ...SERVER_ERROR,
        Results: [
          { channel: 1, notificationLogId: placeholderId(3), errCode: 0 },
          { channel: 0, errCode: 0, errors: ["fixture"] },
        ],
      }),
    );
    expect(await failure(client.sendDirect(DIRECT))).toMatchObject({
      code: "server",
      operation: "send.direct",
      retryable: false,
      fanOut: [added],
    });
  });

  it("finds the leg of an OTP send by its channel too", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    // The caller's e-mail leg is not first: the other one is the added channel.
    transport.request.mockResolvedValueOnce(
      reply(500, {
        ...SERVER_ERROR,
        Results: [
          { channel: 1, notificationLogId: placeholderId(3), errCode: 0 },
          { channel: 0, errCode: 0, errors: ["fixture"] },
        ],
      }),
    );
    const error = await failure(
      client.otp.send({ ...OTP_SEND, idempotencyKey: placeholderId(1) }),
    );
    expect(error).toMatchObject({
      code: "server",
      operation: "otp.send",
      retryable: false,
      fanOut: [
        { channel: "sms", accepted: true, notificationLogId: placeholderId(3) },
      ],
    });
  });
});

describe("results", () => {
  it("resolves a send with its log id", async () => {
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, ACCEPTED));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    await expect(client.send(SEND)).resolves.toEqual({
      accepted: true,
      notificationLogId: placeholderId(2),
      fanOut: [],
    });
  });

  it("resolves a direct send with its log id and no legs", async () => {
    const transport = stubTransport();
    // A direct SMS answer carries a session of 0.
    transport.request.mockResolvedValue(
      reply(200, { ...ACCEPTED, OtpSessionId: 0 }),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const result = await client.sendDirect({
      channel: "sms",
      to: { phone: "+15550100001" },
      content: { text: "Fixture text" },
    });
    expect(result).toStrictEqual({
      accepted: true,
      notificationLogId: placeholderId(2),
      fanOut: [],
    });
    expect(lastRequest(transport)).toMatchObject({
      operation: "send.direct",
      body: {
        channel: 1,
        template: { bodyPlain: "Fixture text" },
        toPhoneNumber: "+15550100001",
        mergeTags: [],
      },
    });
  });

  it("resolves a multi-channel send with one leg per channel, in request order", async () => {
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, MULTI_ACCEPTED));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    // Asked for SMS first: the legs follow the request, not the answer.
    const result = await client.sendMultiChannel({
      ...MULTI,
      channels: ["sms", "email"],
    });
    expect(result).toStrictEqual({
      outcome: "all-accepted",
      legs: [
        { channel: "sms", accepted: true, notificationLogId: placeholderId(2) },
        {
          channel: "email",
          accepted: true,
          notificationLogId: placeholderId(1),
        },
      ],
    });
    const { body } = lastRequest(transport);
    expect(body).toStrictEqual({
      nudgeExternalRef: "fixture-ref",
      multiChannel: [1, 0],
      toEmailAddress: EMAIL,
      toPhoneNumber: "+15550100001",
      mergeTags: [],
    });
  });

  it("resolves partial when a channel has no leg, and throws with every leg when none was accepted", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const [emailLeg] = MULTI_ACCEPTED.Results;
    transport.request.mockResolvedValueOnce(
      reply(200, { ...MULTI_ACCEPTED, Results: [emailLeg] }),
    );
    const missing = {
      channel: "sms",
      accepted: false,
      code: "server",
      nudgeErrCode: null,
      notificationLogId: null,
    };
    expect(await client.sendMultiChannel(MULTI)).toStrictEqual({
      outcome: "partial",
      legs: [
        {
          channel: "email",
          accepted: true,
          notificationLogId: placeholderId(1),
        },
        missing,
      ],
    });
    const notFound = {
      channel: 0,
      errCode: 139,
      errors: ["Nudge not found for the given nudgeExternalRef and channel."],
    };
    transport.request.mockResolvedValueOnce(
      reply(400, { ...MULTI_ACCEPTED, Code: 400, Results: [notFound] }),
    );
    const error = await failure(client.sendMultiChannel(MULTI));
    expect(error).toMatchObject({
      code: "not-found",
      operation: "send.multi",
      status: 400,
      nudgeErrCode: 139,
      notificationLogId: null,
      retryable: false,
    });
    expect(error.fanOut).toStrictEqual([
      {
        channel: "email",
        accepted: false,
        code: "not-found",
        nudgeErrCode: 139,
        notificationLogId: null,
      },
      missing,
    ]);
  });

  it("resolves a send with the legs an account rule added, by the channel asked for", async () => {
    const transport = stubTransport();
    // The caller's own leg is not first here: it is found by its channel.
    transport.request.mockResolvedValue(
      reply(200, {
        ...ACCEPTED,
        Results: [
          { channel: 1, notificationLogId: placeholderId(3), errCode: 0 },
          { channel: 0, notificationLogId: placeholderId(2), errCode: 0 },
        ],
      }),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    await expect(client.send(SEND)).resolves.toEqual({
      accepted: true,
      notificationLogId: placeholderId(2),
      fanOut: [
        { channel: "sms", accepted: true, notificationLogId: placeholderId(3) },
      ],
    });
  });

  it("rejects a send that resolved without one log id", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const cases: [unknown, string][] = [
      ["", "rejected"],
      ["Template render failed", "invalid"],
      [null, "server"],
      [`${placeholderId(2)},${placeholderId(3)}`, "server"],
    ];
    for (const [id, code] of cases) {
      transport.request.mockResolvedValueOnce(
        reply(200, { ...ACCEPTED, NotificationLogId: id }),
      );
      // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
      const error = await failure(client.send(SEND));
      expect(error).toMatchObject({
        code,
        status: 200,
        notificationLogId: null,
      });
    }
  });

  it("resolves update with undefined", async () => {
    const transport = stubTransport();
    transport.request.mockResolvedValue(
      reply(200, envelope({ success: true })),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const change = { preferenceType: "Fixture category", sms: false };
    await expect(
      client.preferences.update({
        recipientId: "fixture-recipient",
        phone: "+15550100001",
        changes: [change],
      }),
    ).resolves.toBeUndefined();
  });
});

describe("preferences.update retryable", () => {
  const change = { preferenceType: "Fixture category", email: true };

  it("is safe to repeat unless an e-mail address and a phone number name the recipient with no recipientId", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const cases: [
      Parameters<NudgeClient["preferences"]["update"]>[0],
      boolean,
    ][] = [
      [{ recipientId: "fixture-recipient", changes: [change] }, true],
      [
        {
          recipientId: "fixture-recipient",
          email: EMAIL,
          phone: "+15550100001",
          changes: [change],
        },
        true,
      ],
      [{ email: EMAIL, changes: [change] }, true],
      [
        {
          phone: "+15550100001",
          changes: [{ preferenceType: "Fixture category", sms: true }],
        },
        true,
      ],
      [{ email: EMAIL, phone: "+15550100001", changes: [change] }, false],
    ];
    for (const [update, retryable] of cases) {
      transport.request.mockRejectedValueOnce(new TypeError("fetch failed"));
      // biome-ignore lint/performance/noAwaitInLoops: each call takes the answer queued before it
      expect(await failure(client.preferences.update(update))).toMatchObject({
        code: "network",
        operation: "preferences.update",
        transient: true,
        retryable,
      });
      transport.request.mockResolvedValueOnce(reply(500, SERVER_ERROR));
      expect(await failure(client.preferences.update(update))).toMatchObject({
        code: "server",
        retryable,
      });
    }
  });
});

describe("silence", () => {
  it("logs nothing on success, failure or invalid input", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (name) => vi.spyOn(console, name).mockImplementation(() => undefined),
    );
    const transport = stubTransport();
    transport.request
      .mockResolvedValueOnce(reply(200, ACCEPTED))
      .mockResolvedValueOnce(reply(500, SERVER_ERROR));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    await client.send(SEND);
    await failure(client.send(SEND));
    await failure(client.send({ ...SEND, externalRef: "" }));
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("puts none of the input on an error", async () => {
    const transport = stubTransport();
    transport.request.mockResolvedValue(
      reply(400, {
        HasErrors: true,
        Code: 400,
        Error: "Missing merge tags: fixtureTag",
      }),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const input = {
      ...SEND,
      mergeTags: { fixtureTag: "secret tag value" },
      idempotencyKey: "key-1",
    };
    const error = await failure(client.send(input));
    expect(error).toMatchObject({
      code: "invalid",
      operation: "send",
      status: 400,
    });
    const own = Object.getOwnPropertyNames(error).map((name) =>
      String(Reflect.get(error, name)),
    );
    const rendered = [JSON.stringify(error), String(error), ...own];
    for (const secret of [EMAIL, "secret tag value", "key-1", API_KEY]) {
      for (const text of rendered) expect(text).not.toContain(secret);
    }
  });
});
