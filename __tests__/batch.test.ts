import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import {
  type ContactImportInput,
  importRequest,
  type LaunchInput,
  launchRequest,
  readImportResult,
} from "../src/batch.js";
import { createNudgeClient } from "../src/client.js";
import { isNudgeError } from "../src/errors.js";
import { loadFixtures, placeholderId } from "./helpers/fixtures.js";
import type {
  NudgeFormPart,
  NudgeRequest,
  NudgeResponse,
  NudgeTransport,
} from "../src/classify.js";
import type { CallOptions, NudgeClient } from "../src/client.js";
import type { NudgeError } from "../src/errors.js";
import type { NudgeChannel } from "../src/wire.js";

const API_KEY = "test-api-key";
const REF = "fixture-ref";
const FILE_NAME = "fixture-contacts.csv";
const CSV = "EmailAddress,fixtureTag\nrecipient-1@example.com,fixture value\n";
// 200 MiB: the size Nudge refuses a file above.
const MAX_BYTES = 209_715_200;
const CHANNELS: readonly [NudgeChannel, string][] = [
  ["email", "0"],
  ["sms", "1"],
  ["whatsapp", "2"],
  ["push", "3"],
  ["ivr", "4"],
];

const IMPORT: ContactImportInput = {
  channel: "email",
  externalRef: REF,
  fileName: FILE_NAME,
  content: CSV,
};
const LAUNCH: LaunchInput = { channel: "email", externalRef: REF };

const IMPORTED = {
  data: { recipientGroupId: 123, recipientIdWarning: null },
  code: 200,
  errCode: 0,
  errors: [],
  hasErrors: false,
  errorGuid: null,
};
const LAUNCHED = {
  code: 200,
  errCode: 0,
  errors: [],
  hasErrors: false,
  errorGuid: null,
};
const INTERNAL_ERROR = {
  code: 500,
  errCode: 0,
  errors: ["Internal Error. Please contact with our support"],
  hasErrors: true,
  errorGuid: placeholderId(1),
};

type TransportStub = { request: Mock<NudgeTransport["request"]> };

function reply(status: number, body: unknown): NudgeResponse {
  return { status, headers: new Headers(), body };
}

function stubTransport(): TransportStub {
  return { request: vi.fn<NudgeTransport["request"]>() };
}

function lastRequest(transport: TransportStub): NudgeRequest {
  const call = transport.request.mock.lastCall;
  if (!call) throw new Error("the transport was not called");
  return call[0];
}

function formOf(input: ContactImportInput): readonly NudgeFormPart[] {
  const { form } = importRequest(input);
  if (form === undefined) throw new Error("the request has no form");
  return form;
}

function fileOf(input: ContactImportInput): Uint8Array {
  const part = formOf(input).at(-1);
  if (part === undefined || !("content" in part)) {
    throw new Error("the last part is not a file");
  }
  return part.content;
}

function launchBody(input: LaunchInput): unknown {
  return launchRequest(input).body;
}

async function failure(promise: Promise<unknown>): Promise<NudgeError> {
  try {
    await promise;
  } catch (error) {
    if (isNudgeError(error)) return error;
    throw error;
  }
  throw new Error("expected the call to reject");
}

// A transport call that settles only when its signal aborts, the way fetch does.
function rejectOnAbort(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("importRequest", () => {
  it("posts a form to ContactData/Import, and no JSON body", () => {
    const request = importRequest(IMPORT);
    expect(request).toMatchObject({
      operation: "batch.import",
      method: "POST",
      path: "v1/ContactData/Import",
    });
    expect(request.body).toBeUndefined();
    expect(request.query).toBeUndefined();
  });

  it("writes Channel, Delimiter, the reference, then File, in that order", () => {
    expect(formOf(IMPORT)).toEqual([
      { name: "Channel", value: "0" },
      { name: "Delimiter", value: "," },
      { name: "NudgeExternalRef", value: REF },
      {
        name: "File",
        filename: FILE_NAME,
        contentType: "text/csv",
        content: new TextEncoder().encode(CSV),
      },
    ]);
  });

  it.each(CHANNELS)("sends the channel %s as the text %s", (channel, code) => {
    expect(formOf({ ...IMPORT, channel }).at(0)).toEqual({
      name: "Channel",
      value: code,
    });
  });

  it("writes one NudgeIds part per id, as text, in the order given, and no ref", () => {
    const form = formOf({
      channel: "sms",
      nudgeIds: [41, 7, 1000],
      fileName: FILE_NAME,
      content: CSV,
    });
    expect(form.slice(0, -1)).toEqual([
      { name: "Channel", value: "1" },
      { name: "Delimiter", value: "," },
      { name: "NudgeIds", value: "41" },
      { name: "NudgeIds", value: "7" },
      { name: "NudgeIds", value: "1000" },
    ]);
    expect(form.map((part) => part.name)).not.toContain("NudgeExternalRef");
  });

  it("sends the delimiter given, and a comma when none is", () => {
    expect(formOf({ ...IMPORT, delimiter: ";" }).at(1)).toEqual({
      name: "Delimiter",
      value: ";",
    });
    expect(formOf({ ...IMPORT, delimiter: "|" }).at(1)).toEqual({
      name: "Delimiter",
      value: "|",
    });
  });

  it("encodes string content as UTF-8", () => {
    // é is two bytes, € three, and the emoji four.
    const content = fileOf({ ...IMPORT, content: "é€\u{1F600}\n" });
    expect([...content]).toEqual([
      0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80, 0x0a,
    ]);
  });

  it("sends bytes as they are given", () => {
    const bytes = Uint8Array.from([0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0xff]);
    expect(fileOf({ ...IMPORT, content: bytes })).toBe(bytes);
  });

  it("names the file as the caller did, as text/csv", () => {
    const part = formOf({ ...IMPORT, fileName: "2026-12.batch_1.csv" }).at(-1);
    expect(part).toMatchObject({
      name: "File",
      filename: "2026-12.batch_1.csv",
      contentType: "text/csv",
    });
  });
});

describe("the input types", () => {
  it("take one reference, never two", () => {
    const file = {
      channel: "email",
      fileName: FILE_NAME,
      content: CSV,
    } as const;
    const inputs: readonly ContactImportInput[] = [
      { ...file, externalRef: REF },
      { ...file, nudgeIds: [41] },
      // @ts-expect-error an import names a ref or ids, not both
      { ...file, externalRef: REF, nudgeIds: [41] },
      // @ts-expect-error an import names its nudge
      file,
    ];
    const launches: readonly LaunchInput[] = [
      { channel: "push", nudgeId: 41 },
      // @ts-expect-error a launch names a ref or an id, not both
      { channel: "email", externalRef: REF, nudgeId: 41 },
      {
        channel: "email",
        externalRef: REF,
        // @ts-expect-error a schedule has a time and a zone
        schedule: { at: "2027-01-05T09:00:00" },
      },
      // @ts-expect-error a launch takes a channel Nudge can run
      { channel: "wallet", externalRef: REF },
    ];
    expect(inputs).toHaveLength(4);
    expect(launches).toHaveLength(4);
  });
});

describe("readImportResult", () => {
  it("reads the recipient group id, and nothing else", () => {
    expect(readImportResult(IMPORTED)).toEqual({ recipientGroupId: 123 });
    expect(
      readImportResult({
        data: { recipientGroupId: 1, recipientIdWarning: "fixture warning" },
      }),
    ).toEqual({ recipientGroupId: 1 });
  });

  it.each([
    ["0, what a failed import writes", { data: { recipientGroupId: 0 } }],
    ["a negative id", { data: { recipientGroupId: -1 } }],
    ["a fractional id", { data: { recipientGroupId: 1.5 } }],
    ["an id that is text", { data: { recipientGroupId: "123" } }],
    ["an id too large to hold", { data: { recipientGroupId: 2 ** 53 } }],
    ["no id", { data: { recipientIdWarning: null } }],
    ["null data", { data: null }],
    ["no data", LAUNCHED],
    ["a body that is no record", "imported"],
  ])("reads nothing from %s", (_label, body) => {
    expect(readImportResult(body)).toBeUndefined();
  });
});

describe("launchRequest", () => {
  it("posts JSON to v1 Nudge/Launch, and no form", () => {
    const request = launchRequest(LAUNCH);
    expect(request).toMatchObject({
      operation: "batch.launch",
      method: "POST",
      path: "v1/Nudge/Launch",
    });
    expect(request.form).toBeUndefined();
  });

  it("names the nudge by ref or by id, never both", () => {
    expect(launchBody(LAUNCH)).toEqual({ channel: 0, nudgeExternalRef: REF });
    expect(launchBody({ channel: "email", nudgeId: 41 })).toEqual({
      channel: 0,
      nudgeId: 41,
    });
  });

  it.each(CHANNELS)(
    "sends the channel %s as the number %s",
    (channel, code) => {
      expect(launchBody({ ...LAUNCH, channel })).toEqual({
        channel: Number(code),
        nudgeExternalRef: REF,
      });
    },
  );

  it("sends scheduledAt with a space where the input has a T, and the zone as given", () => {
    expect(
      launchBody({
        ...LAUNCH,
        schedule: { at: "2027-01-05T09:00:00", timeZone: "America/New_York" },
      }),
    ).toEqual({
      channel: 0,
      nudgeExternalRef: REF,
      scheduledAt: "2027-01-05 09:00:00",
      ianaTimeZoneId: "America/New_York",
    });
  });

  it("sends neither schedule field to launch now", () => {
    const body = launchBody(LAUNCH);
    expect(body).not.toHaveProperty("scheduledAt");
    expect(body).not.toHaveProperty("ianaTimeZoneId");
  });
});

describe("client.batch", () => {
  it("resolves an import with its recipient group id", async () => {
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, IMPORTED));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    await expect(client.batch.import(IMPORT)).resolves.toEqual({
      recipientGroupId: 123,
    });
    expect(lastRequest(transport).form).toEqual(formOf(IMPORT));
  });

  it("resolves a launch with undefined", async () => {
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, LAUNCHED));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    await expect(client.batch.launch(LAUNCH)).resolves.toBeUndefined();
    expect(lastRequest(transport).body).toEqual(launchBody(LAUNCH));
  });

  it("rejects an import that answers no group id as server, not repeatable", async () => {
    const transport = stubTransport();
    transport.request.mockResolvedValue(
      reply(200, { ...IMPORTED, data: { recipientGroupId: 0 } }),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    expect(await failure(client.batch.import(IMPORT))).toMatchObject({
      code: "server",
      operation: "batch.import",
      status: 200,
      transient: true,
      retryable: false,
    });
  });

  const tooLarge = new Uint8Array(MAX_BYTES + 1);
  const refused: [string, unknown][] = [
    ["a file above 200 MiB", { ...IMPORT, content: tooLarge }],
    ["an empty file", { ...IMPORT, content: "" }],
    ["a file name without .csv", { ...IMPORT, fileName: "contacts.txt" }],
    ["a file name ending .CSV", { ...IMPORT, fileName: "contacts.CSV" }],
    ["a file name with a path", { ...IMPORT, fileName: "2026/contacts.csv" }],
    ["a file name with a space", { ...IMPORT, fileName: "my contacts.csv" }],
    ["a two-character delimiter", { ...IMPORT, delimiter: ";;" }],
    ["an empty delimiter", { ...IMPORT, delimiter: "" }],
    ["a tab delimiter", { ...IMPORT, delimiter: "\t" }],
    ["a quote delimiter", { ...IMPORT, delimiter: '"' }],
    ["a full stop delimiter", { ...IMPORT, delimiter: "." }],
    ["both a ref and ids", { ...IMPORT, nudgeIds: [41] }],
    ["neither a ref nor ids", { ...IMPORT, externalRef: undefined }],
  ];
  it.each(refused)(
    "refuses an import with %s before any request",
    async (_label, input) => {
      const transport = stubTransport();
      const client = createNudgeClient({ apiKey: API_KEY, transport });
      const error = await failure(
        client.batch.import(input as ContactImportInput),
      );
      expect(error).toMatchObject({
        code: "invalid",
        operation: "batch.import",
        status: null,
        retryable: false,
      });
      expect(transport.request).not.toHaveBeenCalled();
    },
  );

  const halves: [string, unknown][] = [
    ["a time without a zone", { at: "2027-01-05T09:00:00" }],
    ["a zone without a time", { timeZone: "America/New_York" }],
    ["a blank zone", { at: "2027-01-05T09:00:00", timeZone: " " }],
    [
      "a time with a space",
      { at: "2027-01-05 09:00:00", timeZone: "America/New_York" },
    ],
    [
      "a time with an offset",
      { at: "2027-01-05T09:00:00Z", timeZone: "America/New_York" },
    ],
    ["an empty schedule", {}],
    ["a null schedule", null],
  ];
  it.each(halves)(
    "refuses a launch with %s before any request",
    async (_label, schedule) => {
      const transport = stubTransport();
      const client = createNudgeClient({ apiKey: API_KEY, transport });
      const input = { ...LAUNCH, schedule } as LaunchInput;
      expect(await failure(client.batch.launch(input))).toMatchObject({
        code: "invalid",
        operation: "batch.launch",
        status: null,
      });
      expect(transport.request).not.toHaveBeenCalled();
    },
  );
});

describe("retryable", () => {
  type Run = (client: NudgeClient, options?: CallOptions) => Promise<unknown>;
  const calls: [string, Run][] = [
    ["batch.import", (client, options) => client.batch.import(IMPORT, options)],
    ["batch.launch", (client, options) => client.batch.launch(LAUNCH, options)],
  ];

  it.each(calls)(
    "%s is never safe to repeat, whatever failed, except when Nudge refused it for its rate",
    async (operation, run) => {
      const transport = stubTransport();
      const client = createNudgeClient({ apiKey: API_KEY, transport });

      transport.request.mockRejectedValueOnce(new TypeError("fetch failed"));
      expect(await failure(run(client))).toMatchObject({
        code: "network",
        operation,
        transient: true,
        retryable: false,
      });

      transport.request.mockResolvedValueOnce(reply(500, INTERNAL_ERROR));
      expect(await failure(run(client))).toMatchObject({
        code: "server",
        status: 500,
        transient: true,
        retryable: false,
      });

      // HTTP 200 around the envelope of a fault.
      transport.request.mockResolvedValueOnce(
        reply(200, {
          ...INTERNAL_ERROR,
          errors: ["Server error. Please try again later."],
        }),
      );
      expect(await failure(run(client))).toMatchObject({
        code: "server",
        status: 200,
        retryable: false,
      });

      transport.request.mockResolvedValueOnce(reply(200, "launched"));
      expect(await failure(run(client))).toMatchObject({
        code: "server",
        retryable: false,
      });

      transport.request.mockResolvedValueOnce(reply(429, null));
      expect(await failure(run(client))).toMatchObject({
        code: "rate-limited",
        operation,
        retryable: true,
      });
    },
  );

  it.each(calls)(
    "%s is not safe to repeat after a timeout",
    async (operation, run) => {
      const transport = stubTransport();
      transport.request.mockImplementation((request) =>
        rejectOnAbort(request.signal),
      );
      const client = createNudgeClient({ apiKey: API_KEY, transport });
      const error = await failure(run(client, { timeoutMs: 1 }));
      expect(error).toMatchObject({
        code: "timeout",
        operation,
        transient: true,
        retryable: false,
      });
    },
  );

  it("is false for every recorded failure of the two operations", async () => {
    const failed = loadFixtures().filter(
      (fixture) =>
        fixture.operation.startsWith("batch.") &&
        fixture.response.status !== 200,
    );
    expect(failed.length).toBeGreaterThan(0);
    for (const fixture of failed) {
      const transport = stubTransport();
      const { status, body } = fixture.response;
      transport.request.mockResolvedValue(reply(status, body));
      const client = createNudgeClient({ apiKey: API_KEY, transport });
      const call =
        fixture.operation === "batch.import"
          ? client.batch.import(IMPORT)
          : client.batch.launch(LAUNCH);
      // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
      const error = await failure(call);
      expect(error.retryable, fixture.name).toBe(false);
      expect(error.operation, fixture.name).toBe(fixture.operation);
    }
  });
});

describe("the import timeout", () => {
  function clientOn(timeoutMs?: number) {
    const transport = stubTransport();
    transport.request.mockImplementation(async (request) =>
      reply(200, request.operation === "batch.import" ? IMPORTED : LAUNCHED),
    );
    const client = createNudgeClient({
      apiKey: API_KEY,
      transport,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    return client;
  }

  it("is 120 seconds by default, where every other call has 10", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const client = clientOn();
    await client.batch.import(IMPORT);
    await client.batch.launch(LAUNCH);
    expect(timeout.mock.calls).toEqual([[120_000], [10_000]]);
  });

  it("is the client's timeoutMs when that is longer, and 120 seconds when it is shorter", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await clientOn(300_000).batch.import(IMPORT);
    await clientOn(5_000).batch.import(IMPORT);
    await clientOn(5_000).batch.launch(LAUNCH);
    expect(timeout.mock.calls).toEqual([[300_000], [120_000], [5_000]]);
  });

  it("is the per-call timeoutMs when one is given, shorter or longer", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const client = clientOn();
    await client.batch.import(IMPORT, { timeoutMs: 2_000 });
    await client.batch.import(IMPORT, { timeoutMs: 600_000 });
    await client.batch.import(IMPORT, { timeoutMs: 1_800_000 });
    expect(timeout.mock.calls).toEqual([[2_000], [600_000], [1_800_000]]);
  });

  it("refuses a per-call timeoutMs above 30 minutes, and a launch above 10", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    for (const timeoutMs of [1_800_001, 2 ** 31 - 1, 2 ** 32]) {
      // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
      const error = await failure(client.batch.import(IMPORT, { timeoutMs }));
      expect(error).toMatchObject({
        code: "invalid",
        operation: "batch.import",
        status: null,
      });
    }
    for (const timeoutMs of [600_001, 1_800_000]) {
      // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
      const error = await failure(client.batch.launch(LAUNCH, { timeoutMs }));
      expect(error).toMatchObject({
        code: "invalid",
        operation: "batch.launch",
        status: null,
      });
    }
    expect(transport.request).not.toHaveBeenCalled();
    expect(timeout).not.toHaveBeenCalled();
  });

  it("keeps the client's timeoutMs at its ceiling of 10 minutes", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await clientOn(600_000).batch.import(IMPORT);
    expect(timeout.mock.calls).toEqual([[600_000]]);
    expect(() => clientOn(600_001)).toThrow();
  });
});

describe("the import fixtures", () => {
  it("hold a placeholder where Nudge's text quotes a row of the file", () => {
    const imports = loadFixtures().filter(
      (fixture) => fixture.operation === "batch.import",
    );
    expect(imports.length).toBeGreaterThan(0);
    const quoted = imports
      .map((fixture) => JSON.stringify(fixture.response.body))
      .filter((text) => text.includes("Row data"));
    expect(quoted).toHaveLength(1);
    for (const text of quoted) {
      expect(text).toContain("Row data fixture-row");
      expect(text).not.toContain("@");
    }
    // No fixture holds the file: a file part is its name, type and size.
    for (const fixture of imports) {
      const file = fixture.request.form?.at(-1);
      expect(file, fixture.name).toEqual({
        name: "File",
        filename: FILE_NAME,
        contentType: "text/csv",
        bytes: new TextEncoder().encode(CSV).length,
      });
    }
  });
});
