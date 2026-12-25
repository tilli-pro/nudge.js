import { describe, expect, it, vi } from "vitest";
import { isNudgeError } from "../src/errors.js";
import {
  type ClientOptionFields,
  validateCallOptions,
  validateClientOptions,
  validateContactImport,
  validateDirectSendInput,
  validateLaunchInput,
  validateMultiChannelSendInput,
  validateOtpSendInput,
  validateOtpVerifyInput,
  validatePreferenceLink,
  validatePreferenceLookup,
  validatePreferenceUpdate,
  validateSendInput,
  validateStatsBody,
  validateStatsDetails,
  validateStatsQuery,
  validateSurveyQuery,
} from "../src/validate.js";
import { placeholderId } from "./helpers/fixtures.js";
import type { ContactImportInput, LaunchInput } from "../src/batch.js";
import type { CallOptions } from "../src/client.js";
import type { OtpSendInput, OtpVerifyInput } from "../src/otp.js";
import type { PreferenceLookupOperation } from "../src/preferences.js";
import type {
  DirectSendInput,
  MultiChannelSendInput,
  SendInput,
} from "../src/send.js";
import type { StatsQuery } from "../src/stats.js";
import type { SurveyQuery } from "../src/surveys.js";

const API_KEY = "test-api-key";
const BASE_URL = "https://nudge.example.com/api";
const EMAIL = "recipient-1@example.com";
const PHONE = "+15550100001";
const REF = "fixture-ref";
// The channels a send cannot use: push has no address, the rest only carry preferences.
const NOT_SEND_CHANNELS: readonly string[] = [
  "push",
  "webform",
  "print",
  "wallet",
];
// The channels only a stored preference row can carry.
const PREFERENCE_ONLY_CHANNELS: readonly string[] = [
  "webform",
  "print",
  "wallet",
];
const OTHER_CHANNELS: readonly string[] = [
  "whatsapp",
  "ivr",
  ...NOT_SEND_CHANNELS,
];

function expectInvalid(run: () => void, operation: string): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(isNudgeError(caught)).toBe(true);
  expect(caught).toMatchObject({
    code: "invalid",
    operation,
    status: null,
    retryable: false,
  });
}

function cast<T>(value: unknown): T {
  return value as T;
}

describe("client options", () => {
  it("accepts the minimal options", () => {
    expect(() => validateClientOptions({ apiKey: API_KEY })).not.toThrow();
  });

  it("accepts a fetch or a transport alone", () => {
    const full = { apiKey: API_KEY, baseUrl: BASE_URL, timeoutMs: 250 };
    expect(() =>
      validateClientOptions({ ...full, fetch: vi.fn() }),
    ).not.toThrow();
    expect(() =>
      validateClientOptions({ ...full, transport: { request: vi.fn() } }),
    ).not.toThrow();
    expect(() =>
      validateClientOptions({
        apiKey: API_KEY,
        baseUrl: "http://localhost:8080/api",
      }),
    ).not.toThrow();
  });

  it("accepts a timeoutMs that is an integer of 1 to 600000", () => {
    for (const timeoutMs of [1, 10_000, 599_999, 600_000]) {
      expect(() =>
        validateClientOptions({ apiKey: API_KEY, timeoutMs }),
      ).not.toThrow();
    }
  });

  const invalid: [string, unknown][] = [
    ["an empty apiKey", { apiKey: "" }],
    ["a blank apiKey", { apiKey: "   " }],
    ["a numeric apiKey", { apiKey: 5 }],
    ["a relative baseUrl", { apiKey: API_KEY, baseUrl: "/api" }],
    [
      "an ftp baseUrl",
      { apiKey: API_KEY, baseUrl: "ftp://nudge.example.com/api" },
    ],
    ["a timeoutMs of 0", { apiKey: API_KEY, timeoutMs: 0 }],
    ["a negative timeoutMs", { apiKey: API_KEY, timeoutMs: -1 }],
    ["a fractional timeoutMs", { apiKey: API_KEY, timeoutMs: 1.5 }],
    ["a NaN timeoutMs", { apiKey: API_KEY, timeoutMs: Number.NaN }],
    ["a string timeoutMs", { apiKey: API_KEY, timeoutMs: "100" }],
    [
      "an infinite timeoutMs",
      { apiKey: API_KEY, timeoutMs: Number.POSITIVE_INFINITY },
    ],
    ["a null timeoutMs", { apiKey: API_KEY, timeoutMs: null }],
    ["a timeoutMs above 10 minutes", { apiKey: API_KEY, timeoutMs: 600_001 }],
    // The ceiling of an import is for a call, not for a client.
    ["a timeoutMs of 30 minutes", { apiKey: API_KEY, timeoutMs: 1_800_000 }],
    [
      "a timeoutMs no timer keeps",
      { apiKey: API_KEY, timeoutMs: 2_147_483_648 },
    ],
    [
      "the largest safe timeoutMs",
      { apiKey: API_KEY, timeoutMs: Number.MAX_SAFE_INTEGER },
    ],
    [
      "fetch together with transport",
      { apiKey: API_KEY, fetch: vi.fn(), transport: { request: vi.fn() } },
    ],
    ["null options", null],
  ];
  it.each(invalid)("rejects %s", (_label, options) => {
    expectInvalid(
      () => validateClientOptions(cast<ClientOptionFields>(options)),
      "createNudgeClient",
    );
  });
});

describe("call options", () => {
  it("accepts none, an empty record, a signal and a timeoutMs", () => {
    const { signal } = new AbortController();
    for (const options of [
      undefined,
      {},
      { signal },
      { timeoutMs: 1 },
      { timeoutMs: 120_000, signal },
      { timeoutMs: undefined },
      { timeoutMs: 600_000 },
    ]) {
      expect(() => validateCallOptions("send", options)).not.toThrow();
    }
  });

  const TEN_MINUTES = 600_000;
  const THIRTY_MINUTES = 1_800_000;
  const OPERATIONS: readonly string[] = [
    "send",
    "send.direct",
    "send.multi",
    "otp.send",
    "otp.verify",
    "stats.list",
    "stats.details",
    "stats.body",
    "preferences.get",
    "preferences.history",
    "preferences.update",
    "preferences.link",
    "batch.import",
    "batch.launch",
    "surveys.list",
  ];

  it.each(OPERATIONS)(
    "accepts a timeoutMs of 10 minutes on %s",
    (operation) => {
      expect(() =>
        validateCallOptions(operation, { timeoutMs: TEN_MINUTES }),
      ).not.toThrow();
    },
  );

  it.each(OPERATIONS.filter((operation) => operation !== "batch.import"))(
    "rejects a timeoutMs above 10 minutes on %s",
    (operation) => {
      for (const timeoutMs of [
        TEN_MINUTES + 1,
        THIRTY_MINUTES,
        2_147_483_647,
        Number.MAX_SAFE_INTEGER,
        1e21,
      ]) {
        expectInvalid(
          () => validateCallOptions(operation, { timeoutMs }),
          operation,
        );
      }
    },
  );

  it("accepts a timeoutMs of up to 30 minutes on batch.import only", () => {
    for (const timeoutMs of [TEN_MINUTES + 1, THIRTY_MINUTES]) {
      expect(() =>
        validateCallOptions("batch.import", { timeoutMs }),
      ).not.toThrow();
    }
    for (const timeoutMs of [
      THIRTY_MINUTES + 1,
      2_147_483_647,
      Number.MAX_SAFE_INTEGER,
      1e21,
    ]) {
      expectInvalid(
        () => validateCallOptions("batch.import", { timeoutMs }),
        "batch.import",
      );
    }
  });

  it("holds an operation it does not know to 10 minutes", () => {
    expect(() =>
      validateCallOptions("fixture.operation", { timeoutMs: TEN_MINUTES }),
    ).not.toThrow();
    expectInvalid(
      () =>
        validateCallOptions("fixture.operation", {
          timeoutMs: TEN_MINUTES + 1,
        }),
      "fixture.operation",
    );
  });

  const invalid: [string, unknown][] = [
    ["a timeoutMs of 0", { timeoutMs: 0 }],
    ["a negative timeoutMs", { timeoutMs: -1 }],
    ["a fractional timeoutMs", { timeoutMs: 1.5 }],
    ["a NaN timeoutMs", { timeoutMs: Number.NaN }],
    ["an infinite timeoutMs", { timeoutMs: Number.POSITIVE_INFINITY }],
    ["a string timeoutMs", { timeoutMs: "100" }],
    ["a null timeoutMs", { timeoutMs: null }],
    ["null options", null],
    ["an array", [250]],
    ["a number", 250],
  ];
  it.each(invalid)("rejects %s", (_label, options) => {
    for (const operation of ["send", "stats.list", "batch.import"]) {
      expectInvalid(
        () => validateCallOptions(operation, cast<CallOptions>(options)),
        operation,
      );
    }
  });
});

describe("send", () => {
  const email: SendInput = {
    externalRef: REF,
    channel: "email",
    to: { email: EMAIL },
    mergeTags: { fixtureTag: "fixture value" },
  };
  const sms: SendInput = {
    ...email,
    channel: "sms",
    to: { phone: PHONE },
  };

  const byId: SendInput = {
    nudgeId: 1,
    channel: "email",
    to: { email: EMAIL },
    mergeTags: { fixtureTag: "fixture value" },
  };

  it("accepts a valid e-mail and SMS send", () => {
    expect(() => validateSendInput(email)).not.toThrow();
    expect(() => validateSendInput(sms)).not.toThrow();
    expect(() => validateSendInput({ ...email, mergeTags: {} })).not.toThrow();
  });

  it("accepts a send by nudge id, on either channel", () => {
    expect(() => validateSendInput(byId)).not.toThrow();
    expect(() =>
      validateSendInput({ ...byId, channel: "sms", to: { phone: PHONE } }),
    ).not.toThrow();
    expect(() =>
      validateSendInput({ ...byId, nudgeId: Number.MAX_SAFE_INTEGER }),
    ).not.toThrow();
  });

  it("reads a reference that is undefined as absent", () => {
    expect(() =>
      validateSendInput(cast<SendInput>({ ...email, nudgeId: undefined })),
    ).not.toThrow();
    expect(() =>
      validateSendInput(cast<SendInput>({ ...byId, externalRef: undefined })),
    ).not.toThrow();
  });

  it("accepts an empty tag value, a 200-character key and extra properties on to", () => {
    const to = { email: EMAIL, phone: PHONE, name: "Fixture Name" };
    const accepted = {
      ...email,
      to,
      mergeTags: { fixtureTag: "" },
      idempotencyKey: "k".repeat(200),
    };
    expect(() =>
      validateSendInput({ ...accepted, recipientId: "fixture-recipient" }),
    ).not.toThrow();
  });

  const invalid: [string, unknown][] = [
    ["a blank externalRef", { ...email, externalRef: "   " }],
    ["an empty externalRef", { ...email, externalRef: "" }],
    ["a non-string externalRef", { ...email, externalRef: 5 }],
    ["a null externalRef", { ...email, externalRef: null }],
    ["both references", { ...email, nudgeId: 1 }],
    ["both references, the ref blank", { ...byId, externalRef: "" }],
    ["both references, the id 0", { ...email, nudgeId: 0 }],
    ["both references, the id null", { ...email, nudgeId: null }],
    ["no reference", { ...email, externalRef: undefined }],
    ["a nudgeId of 0", { ...byId, nudgeId: 0 }],
    ["a negative nudgeId", { ...byId, nudgeId: -1 }],
    ["a fractional nudgeId", { ...byId, nudgeId: 1.5 }],
    ["a nudgeId above the safe integers", { ...byId, nudgeId: 2 ** 53 }],
    ["a NaN nudgeId", { ...byId, nudgeId: Number.NaN }],
    ["a text nudgeId", { ...byId, nudgeId: "1" }],
    ["a null nudgeId", { ...byId, nudgeId: null }],
    ["an unknown channel", { ...email, channel: "telegram" }],
    ["a channel in capitals", { ...email, channel: "WhatsApp" }],
    ["a channel number", { ...sms, channel: 2 }],
    ["no channel", { ...email, channel: undefined }],
    ["an e-mail send with only a phone", { ...email, to: { phone: PHONE } }],
    ["an SMS send with only an e-mail", { ...sms, to: { email: EMAIL } }],
    ["a blank address", { ...email, to: { email: "  " } }],
    [
      "a comma in the address",
      { ...email, to: { email: "a@example.com,b@example.com" } },
    ],
    ["a text for to", { ...email, to: "x" }],
    ["a null to", { ...email, to: null }],
    ["a blank recipientId", { ...email, recipientId: " " }],
    ["null merge tags", { ...email, mergeTags: null }],
    [
      "an array of merge tags",
      { ...email, mergeTags: [{ tagName: "a", tagValue: "b" }] },
    ],
    ["a blank tag name", { ...email, mergeTags: { " ": "x" } }],
    [
      "a tag name with a percent sign",
      { ...email, mergeTags: { "%fixtureTag%": "x" } },
    ],
    [
      "tag names that differ only in case",
      { ...email, mergeTags: { fixtureTag: "a", FIXTURETAG: "b" } },
    ],
    ["a non-string tag value", { ...email, mergeTags: { fixtureTag: 1 } }],
    ["an empty idempotencyKey", { ...email, idempotencyKey: "" }],
    ["a blank idempotencyKey", { ...email, idempotencyKey: "   " }],
    [
      "a 201-character idempotencyKey",
      { ...email, idempotencyKey: "k".repeat(201) },
    ],
    ["a non-string idempotencyKey", { ...email, idempotencyKey: 7 }],
    ["a null input", null],
  ];
  it.each(invalid)("rejects %s", (_label, input) => {
    expectInvalid(() => validateSendInput(cast<SendInput>(input)), "send");
  });

  it.each(NOT_SEND_CHANNELS)(
    "rejects the channel %s with both addresses",
    (channel) => {
      const to = { email: EMAIL, phone: PHONE };
      expect(() => validateSendInput({ ...sms, to })).not.toThrow();
      expectInvalid(
        () => validateSendInput(cast<SendInput>({ ...sms, to, channel })),
        "send",
      );
    },
  );
});

describe("send on WhatsApp and IVR", () => {
  const whatsapp: SendInput = {
    externalRef: REF,
    channel: "whatsapp",
    to: { phone: PHONE },
    mergeTags: { fixtureTag: "fixture value" },
  };
  const ivr: SendInput = { ...whatsapp, channel: "ivr" };

  it("accepts a send on each, by ref or by id, with a recipientId", () => {
    for (const input of [whatsapp, ivr]) {
      expect(() => validateSendInput(input)).not.toThrow();
      expect(() =>
        validateSendInput({ ...input, mergeTags: {} }),
      ).not.toThrow();
      expect(() =>
        validateSendInput({ ...input, recipientId: "fixture-recipient" }),
      ).not.toThrow();
    }
    expect(() =>
      validateSendInput({
        nudgeId: 1,
        channel: "whatsapp",
        to: { phone: PHONE },
        mergeTags: {},
      }),
    ).not.toThrow();
  });

  it("accepts an empty tag value on IVR, as on e-mail and SMS", () => {
    expect(() =>
      validateSendInput({ ...ivr, mergeTags: { fixtureTag: "" } }),
    ).not.toThrow();
  });

  it("reads an absent key and absent e-mail fields as not given", () => {
    const absent = {
      idempotencyKey: undefined,
      cc: undefined,
      bcc: undefined,
      attachments: undefined,
      collections: undefined,
    };
    for (const input of [whatsapp, ivr]) {
      expect(() =>
        validateSendInput(cast<SendInput>({ ...input, ...absent })),
      ).not.toThrow();
    }
  });

  const pdf = {
    fileName: "fixture.pdf",
    mimeType: "application/pdf",
    content: new Uint8Array([102]),
  };
  const invalid: [string, unknown][] = [
    // Nudge answers a blank WhatsApp tag value with HTTP 500.
    ["an empty WhatsApp tag value", { ...whatsapp, mergeTags: { a: "" } }],
    ["a blank WhatsApp tag value", { ...whatsapp, mergeTags: { a: "  " } }],
    [
      "one blank WhatsApp tag value among filled ones",
      { ...whatsapp, mergeTags: { a: "x", b: "\t", c: "y" } },
    ],
    [
      "a WhatsApp send with only an e-mail",
      { ...whatsapp, to: { email: EMAIL } },
    ],
    ["an IVR send with only an e-mail", { ...ivr, to: { email: EMAIL } }],
    [
      "two WhatsApp numbers",
      { ...whatsapp, to: { phone: "+15550100001,+15550100002" } },
    ],
    ["a blank IVR number", { ...ivr, to: { phone: " " } }],
    // Nudge has no idempotency on these channels: a key would promise a safe retry.
    ["a key on WhatsApp", { ...whatsapp, idempotencyKey: "key-1" }],
    ["a key on IVR", { ...ivr, idempotencyKey: "key-1" }],
    ["a null key on WhatsApp", { ...whatsapp, idempotencyKey: null }],
    ["cc on WhatsApp", { ...whatsapp, cc: ["recipient-2@example.com"] }],
    ["an empty cc on IVR", { ...ivr, cc: [] }],
    ["bcc on IVR", { ...ivr, bcc: ["recipient-2@example.com"] }],
    ["attachments on WhatsApp", { ...whatsapp, attachments: [pdf] }],
    ["collections on IVR", { ...ivr, collections: {} }],
    ["a blank recipientId on WhatsApp", { ...whatsapp, recipientId: " " }],
    ["both references on IVR", { ...ivr, nudgeId: 1 }],
  ];
  it.each(invalid)("rejects %s", (_label, input) => {
    expectInvalid(() => validateSendInput(cast<SendInput>(input)), "send");
  });
});

describe("send with e-mail extras", () => {
  const email: SendInput = {
    externalRef: REF,
    channel: "email",
    to: { email: EMAIL },
    mergeTags: { fixtureTag: "fixture value" },
  };
  const sms = { ...email, channel: "sms", to: { phone: PHONE } };
  const pdf = {
    fileName: "fixture.pdf",
    mimeType: "application/pdf",
    content: new Uint8Array([102, 105, 120]),
  } as const;
  const three = [
    "recipient-2@example.com",
    "recipient-3@example.com",
    "recipient-4@example.com",
  ];
  const four = [...three, "recipient-5@example.com"];

  it("accepts up to three cc and three bcc addresses, and none", () => {
    expect(() =>
      validateSendInput({ ...email, cc: three, bcc: three }),
    ).not.toThrow();
    expect(() =>
      validateSendInput({ ...email, cc: [], bcc: [] }),
    ).not.toThrow();
    expect(() =>
      validateSendInput({ ...email, cc: ["recipient-2@example.com"] }),
    ).not.toThrow();
  });

  it("accepts attachments of every allowed type", () => {
    for (const mimeType of [
      "image/jpeg",
      "image/png",
      "image/webp",
      "video/mp4",
      "video/3gpp",
      "application/pdf",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/octet-stream",
    ] as const) {
      expect(() =>
        validateSendInput({ ...email, attachments: [{ ...pdf, mimeType }] }),
      ).not.toThrow();
    }
    expect(() =>
      validateSendInput({
        ...email,
        attachments: [pdf, { ...pdf, fileName: "archive.tar.gz" }],
      }),
    ).not.toThrow();
    // A Buffer is a Uint8Array.
    expect(() =>
      validateSendInput({
        ...email,
        attachments: [{ ...pdf, content: Buffer.from("fixture") }],
      }),
    ).not.toThrow();
  });

  it("accepts collections, an empty one and an empty row included", () => {
    expect(() =>
      validateSendInput({
        ...email,
        collections: {
          fixtureItems: [{ fixtureTag: "fixture value", other: "" }, {}],
          empty: [],
        },
      }),
    ).not.toThrow();
    expect(() =>
      validateSendInput({ ...email, collections: {} }),
    ).not.toThrow();
    // A name is unique in its row, not across rows or collections.
    expect(() =>
      validateSendInput({
        ...email,
        collections: {
          fixtureItems: [{ fixtureTag: "a" }, { FIXTURETAG: "b" }],
          fixtureOthers: [{ fixtureTag: "c" }],
        },
      }),
    ).not.toThrow();
  });

  it("accepts every extra together with a key and a nudge id", () => {
    expect(() =>
      validateSendInput({
        nudgeId: 1,
        channel: "email",
        to: { email: EMAIL },
        mergeTags: {},
        cc: three,
        bcc: three,
        attachments: [pdf],
        collections: { fixtureItems: [{ fixtureTag: "fixture value" }] },
        idempotencyKey: "key-1",
        recipientId: "fixture-recipient",
      }),
    ).not.toThrow();
  });

  const invalid: [string, unknown][] = [
    ["four cc addresses", { ...email, cc: four }],
    ["four bcc addresses", { ...email, bcc: four }],
    ["a text cc", { ...email, cc: "recipient-2@example.com" }],
    ["a null cc", { ...email, cc: null }],
    ["a null bcc", { ...email, bcc: null }],
    ["a blank cc address", { ...email, cc: ["  "] }],
    ["an empty bcc address", { ...email, bcc: [""] }],
    ["a numeric cc address", { ...email, cc: [5] }],
    [
      "two addresses in one cc entry",
      { ...email, cc: ["recipient-2@example.com,recipient-3@example.com"] },
    ],
    [
      "two addresses in one bcc entry",
      { ...email, bcc: ["recipient-2@example.com,recipient-3@example.com"] },
    ],
    // A hole would be sent as an empty entry between two commas.
    ["a cc of holes", { ...email, cc: new Array(2) }],
    [
      "a hole among the bcc addresses",
      // biome-ignore lint/suspicious/noSparseArray: the hole is the case
      { ...email, bcc: [, "recipient-2@example.com"] },
    ],
    // Nudge would then send the attachments stored on the nudge instead.
    ["an empty attachment list", { ...email, attachments: [] }],
    ["a null attachment list", { ...email, attachments: null }],
    ["one attachment that is no list", { ...email, attachments: pdf }],
    ["a null attachment", { ...email, attachments: [null] }],
    [
      "a blank file name",
      { ...email, attachments: [{ ...pdf, fileName: " " }] },
    ],
    [
      "no file name",
      { ...email, attachments: [{ ...pdf, fileName: undefined }] },
    ],
    [
      "a file name without a dot",
      { ...email, attachments: [{ ...pdf, fileName: "fixture" }] },
    ],
    [
      "a file name with a slash",
      { ...email, attachments: [{ ...pdf, fileName: "dir/fixture.pdf" }] },
    ],
    [
      "a file name with a backslash",
      { ...email, attachments: [{ ...pdf, fileName: "dir\\fixture.pdf" }] },
    ],
    [
      "a MIME type Nudge does not allow",
      { ...email, attachments: [{ ...pdf, mimeType: "text/plain" }] },
    ],
    [
      "a MIME type in capitals",
      { ...email, attachments: [{ ...pdf, mimeType: "Application/PDF" }] },
    ],
    [
      "no MIME type",
      { ...email, attachments: [{ ...pdf, mimeType: undefined }] },
    ],
    [
      "empty content",
      { ...email, attachments: [{ ...pdf, content: new Uint8Array(0) }] },
    ],
    [
      "base64 text for content",
      { ...email, attachments: [{ ...pdf, content: "Zml4dHVyZQ==" }] },
    ],
    [
      "an array of numbers for content",
      { ...email, attachments: [{ ...pdf, content: [102, 105] }] },
    ],
    [
      "an ArrayBuffer for content",
      { ...email, attachments: [{ ...pdf, content: new ArrayBuffer(3) }] },
    ],
    [
      "a second attachment that is unusable",
      { ...email, attachments: [pdf, { ...pdf, fileName: "" }] },
    ],
    ["null collections", { ...email, collections: null }],
    ["a list of collections", { ...email, collections: [] }],
    ["a blank collection name", { ...email, collections: { " ": [] } }],
    [
      "collection names that differ only in case",
      { ...email, collections: { items: [], ITEMS: [] } },
    ],
    ["rows that are no list", { ...email, collections: { items: {} } }],
    ["null rows", { ...email, collections: { items: null } }],
    ["a null row", { ...email, collections: { items: [null] } }],
    ["a row that is a list", { ...email, collections: { items: [[]] } }],
    [
      "a blank name in a row",
      { ...email, collections: { items: [{ " ": "x" }] } },
    ],
    [
      "a percent sign in a name of a row",
      { ...email, collections: { items: [{ "%fixtureTag%": "x" }] } },
    ],
    [
      "a percent sign inside a name of a later row",
      {
        ...email,
        collections: { items: [{ fixtureTag: "x" }, { "fixture%Tag": "x" }] },
      },
    ],
    [
      "names of one row that differ only in case",
      {
        ...email,
        collections: { items: [{ fixtureTag: "x", FIXTURETAG: "y" }] },
      },
    ],
    [
      "a non-string value in a row",
      { ...email, collections: { items: [{ fixtureTag: 1 }] } },
    ],
    [
      "a null value in a row",
      { ...email, collections: { items: [{ fixtureTag: null }] } },
    ],
    ["cc on an SMS send", { ...sms, cc: ["recipient-2@example.com"] }],
    ["bcc on an SMS send", { ...sms, bcc: [] }],
    ["attachments on an SMS send", { ...sms, attachments: [pdf] }],
    ["collections on an SMS send", { ...sms, collections: {} }],
  ];
  it.each(invalid)("rejects %s", (_label, input) => {
    expectInvalid(() => validateSendInput(cast<SendInput>(input)), "send");
  });
});

describe("send.direct", () => {
  const TAGS = { fixtureTag: "fixture value" };
  const SENDER = "sender@example.com";
  const email: DirectSendInput = {
    channel: "email",
    to: { email: EMAIL },
    content: { templateId: 1 },
    mergeTags: TAGS,
  };
  const inline: DirectSendInput = {
    ...email,
    content: { subject: "Fixture subject", html: "<p>%fixtureTag%</p>" },
  };
  const sms: DirectSendInput = {
    channel: "sms",
    to: { phone: PHONE },
    content: { templateId: 1 },
    mergeTags: TAGS,
  };
  const text: DirectSendInput = {
    channel: "sms",
    to: { phone: PHONE },
    content: { text: "Fixture text" },
  };
  const whatsapp: DirectSendInput = {
    channel: "whatsapp",
    to: { phone: PHONE },
    content: { templateId: 1 },
    mergeTags: TAGS,
  };
  const pdf = {
    fileName: "fixture.pdf",
    mimeType: "application/pdf",
    content: new Uint8Array([102]),
  } as const;

  it("accepts each content form of each channel", () => {
    for (const input of [email, inline, sms, text, whatsapp]) {
      expect(() => validateDirectSendInput(input)).not.toThrow();
    }
    expect(() =>
      validateDirectSendInput({
        ...email,
        content: { templateId: Number.MAX_SAFE_INTEGER },
        mergeTags: {},
      }),
    ).not.toThrow();
  });

  it("accepts a sender, a reply address, a recipientId and the e-mail extras", () => {
    expect(() =>
      validateDirectSendInput({
        ...inline,
        from: { email: SENDER, name: "Fixture Sender" },
        replyTo: "replies@example.com",
        recipientId: "fixture-recipient",
        cc: ["recipient-2@example.com"],
        bcc: ["recipient-3@example.com"],
        attachments: [pdf],
      }),
    ).not.toThrow();
    expect(() =>
      validateDirectSendInput({ ...email, from: { email: SENDER } }),
    ).not.toThrow();
    expect(() =>
      validateDirectSendInput({ ...email, replyTo: SENDER }),
    ).not.toThrow();
    for (const input of [sms, text]) {
      expect(() =>
        validateDirectSendInput({
          ...input,
          from: { phone: "+15550100002" },
          recipientId: "fixture-recipient",
        }),
      ).not.toThrow();
    }
    expect(() =>
      validateDirectSendInput({
        ...whatsapp,
        recipientId: "fixture-recipient",
      }),
    ).not.toThrow();
  });

  it("accepts inline SMS text with a percent sign that names no tag", () => {
    for (const body of [
      "50% off",
      "100%",
      "%",
      "% %",
      "100%% sure",
      "50%-70%",
      "a %b c% d",
    ]) {
      expect(
        () => validateDirectSendInput({ ...text, content: { text: body } }),
        body,
      ).not.toThrow();
    }
  });

  it("accepts an e-mail and an SMS stored template with an empty tag value", () => {
    for (const input of [email, inline, sms]) {
      expect(() =>
        validateDirectSendInput(
          cast<DirectSendInput>({ ...input, mergeTags: { fixtureTag: "" } }),
        ),
      ).not.toThrow();
    }
  });

  it("reads a field that is undefined as absent", () => {
    const absent = {
      from: undefined,
      replyTo: undefined,
      recipientId: undefined,
      cc: undefined,
      bcc: undefined,
      attachments: undefined,
      collections: undefined,
      idempotencyKey: undefined,
      externalRef: undefined,
      nudgeId: undefined,
    };
    for (const input of [email, sms, whatsapp]) {
      expect(() =>
        validateDirectSendInput(cast<DirectSendInput>({ ...absent, ...input })),
      ).not.toThrow();
    }
    expect(() =>
      validateDirectSendInput(
        cast<DirectSendInput>({ ...absent, ...text, mergeTags: undefined }),
      ),
    ).not.toThrow();
    expect(() =>
      validateDirectSendInput(
        cast<DirectSendInput>({
          ...inline,
          content: { ...inline.content, templateId: undefined },
        }),
      ),
    ).not.toThrow();
  });

  const invalid: [string, unknown][] = [
    ["a null input", null],
    ["no channel", { ...email, channel: undefined }],
    ["the channel ivr", { ...whatsapp, channel: "ivr" }],
    ["the channel push", { ...whatsapp, channel: "push" }],
    ["a channel number", { ...email, channel: 0 }],
    // The address, which the SDK checks itself.
    ["no to", { ...email, to: undefined }],
    ["a null to", { ...email, to: null }],
    ["an e-mail with only a phone", { ...email, to: { phone: PHONE } }],
    ["an SMS with only an e-mail", { ...sms, to: { email: EMAIL } }],
    [
      "a WhatsApp message with only an e-mail",
      { ...whatsapp, to: { email: EMAIL } },
    ],
    ["a blank e-mail address", { ...email, to: { email: " " } }],
    [
      "two e-mail addresses",
      { ...email, to: { email: "a@example.com,b@example.com" } },
    ],
    [
      "an e-mail address with a comma and one @",
      { ...email, to: { email: "recipient-1,recipient-2@example.com" } },
    ],
    [
      "an e-mail address without an @",
      { ...email, to: { email: "recipient-1.example.com" } },
    ],
    [
      "an e-mail address with two @",
      { ...email, to: { email: "a@b@example.com" } },
    ],
    [
      "an e-mail address with nothing before the @",
      { ...email, to: { email: "@example.com" } },
    ],
    [
      "an e-mail address with nothing after the @",
      { ...email, to: { email: "recipient-1@" } },
    ],
    [
      "an e-mail address with a blank before the @",
      { ...email, to: { email: " @example.com" } },
    ],
    ["a blank phone", { ...sms, to: { phone: "" } }],
    ["two phones", { ...whatsapp, to: { phone: "+15550100001,+15550100002" } }],
    ["a blank recipientId", { ...email, recipientId: " " }],
    // The content: exactly one form, and the form of the channel.
    ["no content", { ...email, content: undefined }],
    ["a null content", { ...email, content: null }],
    ["an empty content", { ...email, content: {} }],
    ["a content that is a template id", { ...email, content: 1 }],
    ["a templateId of 0", { ...email, content: { templateId: 0 } }],
    ["a negative templateId", { ...sms, content: { templateId: -1 } }],
    ["a fractional templateId", { ...whatsapp, content: { templateId: 1.5 } }],
    ["a text templateId", { ...email, content: { templateId: "1" } }],
    ["a null templateId", { ...email, content: { templateId: null } }],
    [
      "a templateId above the safe integers",
      { ...email, content: { templateId: 2 ** 53 } },
    ],
    [
      "an e-mail with a template id and inline content",
      { ...inline, content: { ...inline.content, templateId: 1 } },
    ],
    [
      "an e-mail with a template id and a subject",
      { ...email, content: { templateId: 1, subject: "Fixture subject" } },
    ],
    [
      "an inline e-mail without a subject",
      { ...inline, content: { html: "<p>x</p>" } },
    ],
    [
      "an inline e-mail with a blank subject",
      { ...inline, content: { subject: " ", html: "<p>x</p>" } },
    ],
    [
      "an inline e-mail without html",
      { ...inline, content: { subject: "Fixture subject" } },
    ],
    [
      "an inline e-mail with a blank html",
      { ...inline, content: { subject: "Fixture subject", html: "" } },
    ],
    [
      "an e-mail with plain text",
      {
        ...inline,
        content: { subject: "Fixture subject", text: "Fixture text" },
      },
    ],
    [
      "an e-mail with html and plain text",
      { ...inline, content: { ...inline.content, text: "Fixture text" } },
    ],
    [
      "an SMS with a template id and text",
      { ...sms, content: { templateId: 1, text: "Fixture text" } },
    ],
    ["an SMS with a blank text", { ...text, content: { text: "  " } }],
    ["an SMS with a non-string text", { ...text, content: { text: 5 } }],
    [
      "an SMS with html",
      { ...text, content: { subject: "Fixture subject", html: "<p>x</p>" } },
    ],
    [
      "an SMS with text and a subject",
      {
        ...text,
        content: { text: "Fixture text", subject: "Fixture subject" },
      },
    ],
    [
      "a WhatsApp message with inline text",
      { ...whatsapp, content: { text: "Fixture text" } },
    ],
    [
      "a WhatsApp message with a template id and text",
      { ...whatsapp, content: { templateId: 1, text: "Fixture text" } },
    ],
    // Inline SMS text goes out as written: a tag in it would reach the recipient unfilled.
    [
      "inline SMS text with a tag",
      { ...text, content: { text: "Hello %firstName%" } },
    ],
    [
      "inline SMS text with a tag of digits and underscores",
      { ...text, content: { text: "Code %tag_1%." } },
    ],
    ["inline SMS text with merge tags", { ...text, mergeTags: TAGS }],
    ["inline SMS text with empty merge tags", { ...text, mergeTags: {} }],
    ["an SMS template without merge tags", { ...sms, mergeTags: undefined }],
    ["an e-mail without merge tags", { ...email, mergeTags: undefined }],
    [
      "a WhatsApp message without merge tags",
      { ...whatsapp, mergeTags: undefined },
    ],
    ["null merge tags", { ...email, mergeTags: null }],
    // Nudge fills the tags of inline e-mail content, so they follow the rules too.
    [
      "an inline e-mail without merge tags",
      { ...inline, mergeTags: undefined },
    ],
    [
      "an inline e-mail with a tag name that holds a percent sign",
      { ...inline, mergeTags: { "%fixtureTag%": "x" } },
    ],
    [
      "an inline e-mail with a tag value that is not text",
      { ...inline, mergeTags: { fixtureTag: 5 } },
    ],
    [
      "a tag name with a percent sign",
      { ...email, mergeTags: { "%fixtureTag%": "x" } },
    ],
    [
      "tag names that differ only in case",
      { ...sms, mergeTags: { fixtureTag: "a", FIXTURETAG: "b" } },
    ],
    [
      "a blank WhatsApp tag value",
      { ...whatsapp, mergeTags: { fixtureTag: " " } },
    ],
    [
      "an empty WhatsApp tag value",
      { ...whatsapp, mergeTags: { fixtureTag: "x", other: "" } },
    ],
    // The sender.
    ["a null from", { ...email, from: null }],
    ["a text from", { ...email, from: SENDER }],
    [
      "an e-mail sender without an address",
      { ...email, from: { name: "Fixture Sender" } },
    ],
    ["a blank sender address", { ...email, from: { email: " " } }],
    ["a blank sender name", { ...email, from: { email: SENDER, name: "" } }],
    [
      "a non-string sender name",
      { ...email, from: { email: SENDER, name: 5 } },
    ],
    ["a blank replyTo", { ...email, replyTo: " " }],
    ["a null replyTo", { ...email, replyTo: null }],
    ["an SMS sender without a number", { ...sms, from: { email: SENDER } }],
    ["a blank sender number", { ...text, from: { phone: "" } }],
    ["a replyTo on an SMS", { ...sms, replyTo: SENDER }],
    ["a sender on WhatsApp", { ...whatsapp, from: { phone: "+15550100002" } }],
    ["a replyTo on WhatsApp", { ...whatsapp, replyTo: SENDER }],
    // The e-mail extras, with send's rules, and on e-mail only.
    [
      "four cc addresses",
      {
        ...email,
        cc: [
          "a@example.com",
          "b@example.com",
          "c@example.com",
          "d@example.com",
        ],
      },
    ],
    [
      "a bcc entry with a comma",
      { ...email, bcc: ["a@example.com,b@example.com"] },
    ],
    ["an empty attachment list", { ...email, attachments: [] }],
    [
      "an attachment without a dot in its name",
      { ...email, attachments: [{ ...pdf, fileName: "fixture" }] },
    ],
    ["cc on an SMS", { ...sms, cc: ["recipient-2@example.com"] }],
    ["bcc on WhatsApp", { ...whatsapp, bcc: [] }],
    ["attachments on an SMS", { ...text, attachments: [pdf] }],
    // What a direct send does not have: Nudge reads none of them here.
    ["collections", { ...email, collections: { fixtureItems: [TAGS] } }],
    ["empty collections on an SMS", { ...sms, collections: {} }],
    ["an idempotencyKey", { ...email, idempotencyKey: "key-1" }],
    ["an idempotencyKey on an SMS", { ...text, idempotencyKey: "key-1" }],
    ["an externalRef", { ...email, externalRef: REF }],
    ["a nudgeId", { ...whatsapp, nudgeId: 1 }],
  ];
  it.each(invalid)("rejects %s", (_label, input) => {
    expectInvalid(
      () => validateDirectSendInput(cast<DirectSendInput>(input)),
      "send.direct",
    );
  });
});

describe("send.multi", () => {
  const TAGS = { fixtureTag: "fixture value" };
  const two: MultiChannelSendInput = {
    externalRef: REF,
    channels: ["email", "sms"],
    to: { email: EMAIL, phone: PHONE },
    mergeTags: TAGS,
  };
  const phones: MultiChannelSendInput = {
    externalRef: REF,
    channels: ["sms", "whatsapp"],
    to: { phone: PHONE },
    mergeTags: TAGS,
  };
  const pdf = {
    fileName: "fixture.pdf",
    mimeType: "application/pdf",
    content: new Uint8Array([102]),
  } as const;
  const accepts = (input: MultiChannelSendInput): void => {
    expect(() => validateMultiChannelSendInput(input)).not.toThrow();
  };

  it("accepts two to four distinct send channels, in any order", () => {
    accepts(two);
    accepts(phones);
    accepts({ ...two, channels: ["sms", "email"] });
    accepts({ ...two, channels: ["ivr", "whatsapp", "sms", "email"] });
    accepts({ ...phones, channels: ["whatsapp", "ivr"] });
  });

  it("accepts a recipientId, an empty tag value and no tags at all", () => {
    accepts({ ...two, recipientId: "fixture-recipient" });
    accepts({ ...two, mergeTags: { fixtureTag: "" } });
    accepts({ ...two, mergeTags: {} });
    accepts({ ...phones, channels: ["sms", "ivr"], mergeTags: { a: "" } });
  });

  it("accepts a key of 1 to 198 characters when e-mail or SMS is listed", () => {
    accepts({ ...two, idempotencyKey: "k" });
    accepts({ ...two, idempotencyKey: "k".repeat(198) });
    accepts({ ...phones, idempotencyKey: placeholderId(1) });
    accepts({
      ...two,
      channels: ["email", "ivr"],
      idempotencyKey: placeholderId(1),
    });
  });

  it("accepts the e-mail extras when e-mail is listed", () => {
    accepts({
      ...two,
      cc: ["recipient-2@example.com"],
      bcc: ["recipient-3@example.com"],
      attachments: [pdf],
      collections: { fixtureItems: [TAGS] },
    });
  });

  it("reads a field that is undefined as absent", () => {
    accepts(
      cast<MultiChannelSendInput>({
        ...phones,
        to: { phone: PHONE, email: undefined },
        nudgeId: undefined,
        recipientId: undefined,
        idempotencyKey: undefined,
        cc: undefined,
        bcc: undefined,
        attachments: undefined,
        collections: undefined,
      }),
    );
  });

  const invalid: [string, unknown][] = [
    ["null", null],
    ["an array", []],
    ["no externalRef", { ...two, externalRef: undefined }],
    ["a blank externalRef", { ...two, externalRef: " " }],
    ["an externalRef that is not text", { ...two, externalRef: 1 }],
    // A send on several channels names its nudge by ref only.
    ["a nudgeId beside the ref", { ...two, nudgeId: 1 }],
    [
      "a nudgeId in place of the ref",
      { ...two, externalRef: undefined, nudgeId: 1 },
    ],
    ["no channels", { ...two, channels: undefined }],
    ["channels that is no array", { ...two, channels: "email" }],
    ["no channel", { ...two, channels: [] }],
    ["one channel", { ...two, channels: ["email"], to: { email: EMAIL } }],
    ["a channel listed twice", { ...two, channels: ["email", "sms", "email"] }],
    ["one channel listed twice", { ...phones, channels: ["sms", "sms"] }],
    [
      "five entries",
      { ...two, channels: ["email", "sms", "whatsapp", "ivr", "push"] },
    ],
    // Push has no address.
    ["push", { ...two, channels: ["email", "push"] }],
    [
      "a channel only preferences carry",
      { ...two, channels: ["email", "print"] },
    ],
    ["a channel number", { ...two, channels: [0, 1] }],
    // biome-ignore lint/suspicious/noSparseArray: a hole is what is tested
    ["a hole in the channels", { ...two, channels: ["email", , "sms"] }],
    ["no to", { ...two, to: undefined }],
    ["no e-mail address with e-mail listed", { ...two, to: { phone: PHONE } }],
    ["a blank e-mail address", { ...two, to: { email: " ", phone: PHONE } }],
    [
      "two e-mail addresses",
      {
        ...two,
        to: { email: `${EMAIL},recipient-2@example.com`, phone: PHONE },
      },
    ],
    ["no phone with SMS listed", { ...two, to: { email: EMAIL } }],
    ["a blank phone", { ...two, to: { email: EMAIL, phone: "" } }],
    ["two phones", { ...phones, to: { phone: `${PHONE},+15550100002` } }],
    [
      "no phone with only IVR beside e-mail",
      { ...two, channels: ["email", "ivr"], to: { email: EMAIL } },
    ],
    // An address no listed channel uses would be dropped unsaid.
    ["an e-mail address with no e-mail listed", { ...phones, to: two.to }],
    ["no mergeTags", { ...two, mergeTags: undefined }],
    ["a tag name with a percent sign", { ...two, mergeTags: { "%a%": "x" } }],
    [
      "tags that differ only in case",
      { ...two, mergeTags: { a: "x", A: "y" } },
    ],
    ["a tag value that is not text", { ...two, mergeTags: { a: 1 } }],
    // Nudge fails a blank tag value on WhatsApp.
    [
      "a blank tag value with WhatsApp listed",
      { ...phones, mergeTags: { a: " " } },
    ],
    ["a blank recipientId", { ...two, recipientId: " " }],
    ["a blank key", { ...two, idempotencyKey: " " }],
    ["an empty key", { ...two, idempotencyKey: "" }],
    ["a key that is not text", { ...two, idempotencyKey: 1 }],
    // Two characters shorter than a send's key.
    ["a key of 199 characters", { ...two, idempotencyKey: "k".repeat(199) }],
    ["a key of 200 characters", { ...two, idempotencyKey: "k".repeat(200) }],
    // No listed channel keeps a key: it would promise a safe retry.
    [
      "a key with only WhatsApp and IVR listed",
      { ...phones, channels: ["whatsapp", "ivr"], idempotencyKey: "key-1" },
    ],
    [
      "cc with no e-mail listed",
      { ...phones, cc: ["recipient-2@example.com"] },
    ],
    ["an empty bcc with no e-mail listed", { ...phones, bcc: [] }],
    ["attachments with no e-mail listed", { ...phones, attachments: [pdf] }],
    ["collections with no e-mail listed", { ...phones, collections: {} }],
    ["four cc addresses", { ...two, cc: [EMAIL, EMAIL, EMAIL, EMAIL] }],
    ["an empty attachment list", { ...two, attachments: [] }],
    ["collections that is a list", { ...two, collections: [] }],
  ];
  it.each(invalid)("rejects %s", (_label, input) => {
    expectInvalid(
      () => validateMultiChannelSendInput(cast<MultiChannelSendInput>(input)),
      "send.multi",
    );
  });
});

describe("otp.send", () => {
  const email: OtpSendInput = {
    externalRef: REF,
    channel: "email",
    to: { email: EMAIL },
    mergeTags: { fixtureTag: "fixture value" },
  };
  const sms: OtpSendInput = { ...email, channel: "sms", to: { phone: PHONE } };

  it("accepts an e-mail and an SMS code, by ref or by id", () => {
    expect(() => validateOtpSendInput(email)).not.toThrow();
    expect(() => validateOtpSendInput(sms)).not.toThrow();
    expect(() => validateOtpSendInput({ ...sms, mergeTags: {} })).not.toThrow();
    expect(() =>
      validateOtpSendInput({
        nudgeId: 1,
        channel: "sms",
        to: { phone: PHONE },
        mergeTags: {},
      }),
    ).not.toThrow();
  });

  it("accepts the bounds of expirySeconds and length, a key and a recipientId", () => {
    for (const bounds of [
      { expirySeconds: 1, length: 4 },
      { expirySeconds: 86_400, length: 9 },
      { expirySeconds: undefined, length: undefined },
    ]) {
      expect(() => validateOtpSendInput({ ...email, ...bounds })).not.toThrow();
    }
    expect(() =>
      validateOtpSendInput({
        ...email,
        idempotencyKey: "k".repeat(200),
        recipientId: "fixture-recipient",
      }),
    ).not.toThrow();
  });

  it("accepts a tag whose name only contains OTP", () => {
    expect(() =>
      validateOtpSendInput({
        ...email,
        mergeTags: { otpHint: "x", TOTP: "y" },
      }),
    ).not.toThrow();
  });

  const invalid: [string, unknown][] = [
    ["a tag named OTP", { ...email, mergeTags: { OTP: "123456" } }],
    ["a tag named otp", { ...email, mergeTags: { otp: "123456" } }],
    ["a tag named Otp", { ...email, mergeTags: { Otp: "" } }],
    ["an expirySeconds of 0", { ...email, expirySeconds: 0 }],
    ["a negative expirySeconds", { ...email, expirySeconds: -60 }],
    ["an expirySeconds above a day", { ...email, expirySeconds: 86_401 }],
    ["a fractional expirySeconds", { ...email, expirySeconds: 1.5 }],
    ["a text expirySeconds", { ...email, expirySeconds: "60" }],
    ["a null expirySeconds", { ...email, expirySeconds: null }],
    ["a length of 3", { ...email, length: 3 }],
    ["a length of 10", { ...email, length: 10 }],
    ["a length of 0", { ...email, length: 0 }],
    ["a fractional length", { ...email, length: 6.5 }],
    ["a text length", { ...email, length: "6" }],
    ["a null length", { ...email, length: null }],
    ["both references", { ...email, nudgeId: 1 }],
    ["no reference", { ...email, externalRef: undefined }],
    ["a blank externalRef", { ...email, externalRef: " " }],
    ["a nudgeId of 0", { ...email, externalRef: undefined, nudgeId: 0 }],
    ["an e-mail code with only a phone", { ...email, to: { phone: PHONE } }],
    ["an SMS code with only an e-mail", { ...sms, to: { email: EMAIL } }],
    [
      "two addresses",
      { ...email, to: { email: "a@example.com,b@example.com" } },
    ],
    ["a null to", { ...email, to: null }],
    ["a blank recipientId", { ...email, recipientId: " " }],
    ["null merge tags", { ...email, mergeTags: null }],
    ["no merge tags", { ...email, mergeTags: undefined }],
    [
      "tag names that differ only in case",
      { ...email, mergeTags: { fixtureTag: "a", FIXTURETAG: "b" } },
    ],
    ["a blank idempotencyKey", { ...email, idempotencyKey: " " }],
    [
      "a 201-character idempotencyKey",
      { ...email, idempotencyKey: "k".repeat(201) },
    ],
    // A code goes out with the template alone: send's e-mail extras are not part of it.
    ["cc", { ...email, cc: ["recipient-2@example.com"] }],
    ["bcc", { ...email, bcc: [] }],
    [
      "attachments",
      {
        ...email,
        attachments: [
          {
            fileName: "fixture.pdf",
            mimeType: "application/pdf",
            content: new Uint8Array([102]),
          },
        ],
      },
    ],
    ["collections", { ...email, collections: {} }],
    ["a null input", null],
  ];
  it.each(invalid)("rejects %s", (_label, input) => {
    expectInvalid(
      () => validateOtpSendInput(cast<OtpSendInput>(input)),
      "otp.send",
    );
  });

  it.each(OTHER_CHANNELS)("rejects the channel %s", (channel) => {
    const to = { email: EMAIL, phone: PHONE };
    expectInvalid(
      () => validateOtpSendInput(cast<OtpSendInput>({ ...sms, to, channel })),
      "otp.send",
    );
  });
});

describe("otp.verify", () => {
  it("accepts a session id and any text for the code", () => {
    for (const code of ["123456", "012345", "", "abc", "000000", " 1 "]) {
      expect(() =>
        validateOtpVerifyInput({ otpSessionId: 1, code }),
      ).not.toThrow();
    }
    expect(() =>
      validateOtpVerifyInput({
        otpSessionId: Number.MAX_SAFE_INTEGER,
        code: "123456",
      }),
    ).not.toThrow();
  });

  const invalid: [string, unknown][] = [
    ["a session id of 0", { otpSessionId: 0, code: "123456" }],
    ["a negative session id", { otpSessionId: -1, code: "123456" }],
    ["a fractional session id", { otpSessionId: 1.5, code: "123456" }],
    [
      "a session id above the safe integers",
      { otpSessionId: 2 ** 53, code: "1" },
    ],
    ["a NaN session id", { otpSessionId: Number.NaN, code: "123456" }],
    ["a text session id", { otpSessionId: "1", code: "123456" }],
    ["a null session id", { otpSessionId: null, code: "123456" }],
    ["no session id", { code: "123456" }],
    ["a numeric code", { otpSessionId: 1, code: 123_456 }],
    ["a null code", { otpSessionId: 1, code: null }],
    ["no code", { otpSessionId: 1 }],
    ["a null input", null],
  ];
  it.each(invalid)("rejects %s", (_label, input) => {
    expectInvalid(
      () => validateOtpVerifyInput(cast<OtpVerifyInput>(input)),
      "otp.verify",
    );
  });
});

describe("stats.list", () => {
  const query: StatsQuery = { channel: "email", timeZone: "Etc/UTC" };

  it("accepts a full query", () => {
    const full: StatsQuery = {
      channel: "sms",
      timeZone: "Europe/Berlin",
      recipientId: "fixture-recipient",
      phone: PHONE,
      status: 0,
      from: "2026-10-11T00:00:00",
      to: "2026-10-12T23:59:59",
      skip: 0,
      top: 100,
      nudgeId: 1,
      includeClicks: false,
    };
    expect(() => validateStatsQuery(full)).not.toThrow();
    expect(() => validateStatsQuery({ ...query, top: 1 })).not.toThrow();
    expect(() => validateStatsQuery(query)).not.toThrow();
  });

  it("accepts an email filter on email", () => {
    expect(() => validateStatsQuery({ ...query, email: EMAIL })).not.toThrow();
  });

  it.each(["sms", "whatsapp", "ivr"] as const)(
    "accepts a phone filter on %s",
    (channel) => {
      expect(() =>
        validateStatsQuery({ ...query, channel, phone: PHONE }),
      ).not.toThrow();
    },
  );

  it.each(["sms", "whatsapp", "push", "ivr"] as const)(
    "rejects an email filter on %s",
    (channel) => {
      expectInvalid(
        () => validateStatsQuery({ ...query, channel, email: EMAIL }),
        "stats.list",
      );
    },
  );

  it.each(["email", "push"] as const)(
    "rejects a phone filter on %s",
    (channel) => {
      expectInvalid(
        () => validateStatsQuery({ ...query, channel, phone: PHONE }),
        "stats.list",
      );
    },
  );

  describe("with a log id", () => {
    const one: StatsQuery = { ...query, notificationLogId: placeholderId(1) };

    it("accepts it alone, with clicks, a top and a skip of 0", () => {
      expect(() => validateStatsQuery(one)).not.toThrow();
      expect(() =>
        validateStatsQuery({ ...one, includeClicks: true, top: 25, skip: 0 }),
      ).not.toThrow();
    });

    const pageFilters: [string, Partial<StatsQuery>][] = [
      ["a recipientId", { recipientId: "fixture-recipient" }],
      ["an email", { email: EMAIL }],
      ["a phone", { channel: "sms", phone: PHONE }],
      ["a status", { status: 0 }],
      ["a nudgeId", { nudgeId: 7 }],
      ["a from", { from: "2026-10-11T00:00:00" }],
      ["a to", { to: "2026-10-11T23:59:59" }],
      ["a skip above 0", { skip: 1 }],
    ];
    it.each(pageFilters)("rejects it beside %s", (_label, filter) => {
      expectInvalid(
        () => validateStatsQuery({ ...one, ...filter }),
        "stats.list",
      );
    });

    it.each([
      ["blank", "  "],
      ["empty", ""],
      ["null", null],
      ["a number", 1],
    ])("rejects a log id that is %s", (_label, notificationLogId) => {
      expectInvalid(
        () =>
          validateStatsQuery(cast<StatsQuery>({ ...query, notificationLogId })),
        "stats.list",
      );
    });
  });

  it.each(["email", "sms", "whatsapp", "push", "ivr"] as const)(
    "accepts the channel %s",
    (channel) => {
      expect(() => validateStatsQuery({ ...query, channel })).not.toThrow();
    },
  );

  it("accepts clicks with a top of 25 at most, or with none", () => {
    const clicks: StatsQuery = { ...query, includeClicks: true };
    expect(() => validateStatsQuery(clicks)).not.toThrow();
    expect(() => validateStatsQuery({ ...clicks, top: 25 })).not.toThrow();
    expect(() =>
      validateStatsQuery({ ...query, includeClicks: false, top: 26 }),
    ).not.toThrow();
  });

  it("accepts a push query without a phone", () => {
    expect(() =>
      validateStatsQuery({
        channel: "push",
        timeZone: "Etc/UTC",
        recipientId: "fixture-recipient",
        nudgeId: 7,
        includeClicks: true,
      }),
    ).not.toThrow();
  });

  const invalid: [string, unknown][] = [
    ["a blank timeZone", { ...query, timeZone: "  " }],
    ["a missing timeZone", { channel: "email" }],
    ["an unknown channel", { ...query, channel: "fax" }],
    ["a missing channel", { timeZone: "Etc/UTC" }],
    ["a top of 26 with clicks", { ...query, includeClicks: true, top: 26 }],
    ["a top of 100 with clicks", { ...query, includeClicks: true, top: 100 }],
    ["an includeClicks that is not a boolean", { ...query, includeClicks: 1 }],
    ["a null includeClicks", { ...query, includeClicks: null }],
    ["a null recipientId", { ...query, recipientId: null }],
    ["a recipientId that is a number", { ...query, recipientId: 7 }],
    ["a null email", { ...query, email: null }],
    ["an email that is a number", { ...query, email: 7 }],
    ["a null phone", { ...query, channel: "sms", phone: null }],
    ["a null status", { ...query, status: null }],
    ["a null nudgeId", { ...query, nudgeId: null }],
    ["a nudgeId of 0", { ...query, nudgeId: 0 }],
    ["a negative nudgeId", { ...query, nudgeId: -1 }],
    ["a fractional nudgeId", { ...query, nudgeId: 1.5 }],
    ["a nudgeId that is text", { ...query, nudgeId: "7" }],
    ["an unsafe nudgeId", { ...query, nudgeId: 2 ** 53 }],
    ["a top of 0", { ...query, top: 0 }],
    ["a top of 101", { ...query, top: 101 }],
    ["a fractional top", { ...query, top: 1.5 }],
    ["a negative skip", { ...query, skip: -1 }],
    ["a fractional skip", { ...query, skip: 1.5 }],
    ["a from with a space", { ...query, from: "2026-10-11 00:00:00" }],
    ["a to with a Z", { ...query, to: "2026-10-11T00:00:00Z" }],
    ["a from with milliseconds", { ...query, from: "2026-10-11T00:00:00.000" }],
    ["a phone without a digit", { ...query, channel: "sms", phone: "+" }],
    ["a negative status", { ...query, status: -1 }],
    ["a fractional status", { ...query, status: 1.5 }],
    ["a null query", null],
  ];
  it.each(invalid)("rejects %s", (_label, input) => {
    expectInvalid(
      () => validateStatsQuery(cast<StatsQuery>(input)),
      "stats.list",
    );
  });

  it.each(PREFERENCE_ONLY_CHANNELS)("rejects the channel %s", (channel) => {
    expectInvalid(
      () => validateStatsQuery(cast<StatsQuery>({ ...query, channel })),
      "stats.list",
    );
  });
});

describe("stats.details", () => {
  const input = {
    channel: "email",
    notificationLogId: placeholderId(1),
  } as const;

  it.each(["email", "sms", "whatsapp", "ivr"] as const)(
    "accepts a log id on %s",
    (channel) => {
      expect(() => validateStatsDetails({ ...input, channel })).not.toThrow();
    },
  );

  const invalid: [string, unknown][] = [
    ["an unknown channel", { ...input, channel: "fax" }],
    ["a missing channel", { notificationLogId: placeholderId(1) }],
    ["a blank notificationLogId", { ...input, notificationLogId: " " }],
    ["a missing notificationLogId", { channel: "email" }],
    ["a null input", null],
  ];
  it.each(invalid)("rejects %s", (_label, value) => {
    expectInvalid(() => validateStatsDetails(cast(value)), "stats.details");
  });

  // Nudge has no details for a push log: it answers that the id is invalid.
  it.each(NOT_SEND_CHANNELS)("rejects the channel %s", (channel) => {
    expectInvalid(
      () => validateStatsDetails(cast({ ...input, channel })),
      "stats.details",
    );
  });
});

describe("stats.body", () => {
  const input = {
    channel: "email",
    notificationLogId: placeholderId(1),
  } as const;

  it("accepts an e-mail or SMS log id", () => {
    expect(() => validateStatsBody(input)).not.toThrow();
    expect(() => validateStatsBody({ ...input, channel: "sms" })).not.toThrow();
  });

  const invalid: [string, unknown][] = [
    ["an unknown channel", { ...input, channel: "fax" }],
    ["a missing channel", { notificationLogId: placeholderId(1) }],
    ["a blank notificationLogId", { ...input, notificationLogId: " " }],
    [
      "a notificationLogId that is not text",
      { ...input, notificationLogId: 5 },
    ],
    ["a missing notificationLogId", { channel: "email" }],
    ["a null input", null],
  ];
  it.each(invalid)("rejects %s", (_label, value) => {
    expectInvalid(() => validateStatsBody(cast(value)), "stats.body");
  });

  // Nudge keeps a body it can return for e-mail and SMS only.
  it.each(OTHER_CHANNELS)("rejects the channel %s", (channel) => {
    expectInvalid(
      () => validateStatsBody(cast({ ...input, channel })),
      "stats.body",
    );
  });
});

describe("preferences", () => {
  const operations: PreferenceLookupOperation[] = [
    "preferences.get",
    "preferences.history",
  ];

  it("accepts a lookup by recipientId for both operations", () => {
    for (const operation of operations) {
      expect(() =>
        validatePreferenceLookup(operation, {
          recipientId: "fixture-recipient",
        }),
      ).not.toThrow();
    }
  });

  it.each(operations)("rejects a blank recipientId for %s", (operation) => {
    expectInvalid(
      () => validatePreferenceLookup(operation, { recipientId: "  " }),
      operation,
    );
  });

  it("rejects a missing recipientId and a null lookup", () => {
    expectInvalid(
      () => validatePreferenceLookup("preferences.get", cast({})),
      "preferences.get",
    );
    expectInvalid(
      () => validatePreferenceLookup("preferences.history", cast(null)),
      "preferences.history",
    );
  });

  const change = { preferenceType: "Fixture category", email: true };

  it("accepts an update identified by phone only, for a change on a phone channel", () => {
    expect(() =>
      validatePreferenceUpdate({
        phone: PHONE,
        changes: [{ preferenceType: "Fixture category", sms: true }],
      }),
    ).not.toThrow();
  });

  it("refuses an e-mail change that names no recipientId and no e-mail address", () => {
    expectInvalid(
      () => validatePreferenceUpdate({ phone: PHONE, changes: [change] }),
      "preferences.update",
    );
    expectInvalid(
      () =>
        validatePreferenceUpdate({
          phone: PHONE,
          email: " ",
          changes: [
            { preferenceType: "Fixture category", sms: true },
            { preferenceType: "Fixture category", sms: false, email: false },
          ],
        }),
      "preferences.update",
    );
    for (const key of [
      { recipientId: "fixture-recipient" },
      { email: EMAIL },
    ]) {
      expect(() =>
        validatePreferenceUpdate({ ...key, changes: [change] }),
      ).not.toThrow();
    }
  });

  it("accepts a reason of exactly 100 characters", () => {
    const changes = [{ ...change, unsubscribeReason: "r".repeat(100) }];
    expect(() =>
      validatePreferenceUpdate({ recipientId: "fixture-recipient", changes }),
    ).not.toThrow();
  });

  it("accepts each of the four flags, the phone ones with a phone", () => {
    const type = { preferenceType: "Fixture category" };
    expect(() =>
      validatePreferenceUpdate({
        recipientId: "fixture-recipient",
        changes: [{ ...type, email: false }],
      }),
    ).not.toThrow();
    for (const flag of ["sms", "whatsapp", "ivr"]) {
      for (const value of [true, false]) {
        expect(() =>
          validatePreferenceUpdate({
            recipientId: "fixture-recipient",
            phone: PHONE,
            changes: [{ ...type, [flag]: value }],
          }),
        ).not.toThrow();
      }
    }
    expect(() =>
      validatePreferenceUpdate({
        email: EMAIL,
        phone: PHONE,
        changes: [
          { ...type, email: true, sms: true, whatsapp: true, ivr: true },
        ],
      }),
    ).not.toThrow();
  });

  const identified = { recipientId: "fixture-recipient" };
  const typed = { preferenceType: "Fixture category" };
  const invalid: [string, unknown][] = [
    ["an update without any identifier", { changes: [change] }],
    [
      "blank identifiers",
      { recipientId: " ", email: "", phone: "  ", changes: [change] },
    ],
    // A blank recipientId is refused.
    ["a whitespace-only recipientId", { recipientId: " ", changes: [change] }],
    [
      "a whitespace-only recipientId beside an e-mail address",
      { recipientId: " ", email: EMAIL, changes: [change] },
    ],
    [
      "an empty recipientId beside a phone",
      { recipientId: "", phone: PHONE, changes: [change] },
    ],
    [
      "a recipientId that is not a string",
      { recipientId: 7, email: EMAIL, changes: [change] },
    ],
    ["an empty changes list", { ...identified, changes: [] }],
    ["changes that are not a list", { ...identified, changes: change }],
    [
      "a 101-character reason",
      {
        ...identified,
        changes: [{ ...change, unsubscribeReason: "r".repeat(101) }],
      },
    ],
    ["a change that is not an object", { ...identified, changes: [null] }],
    ["a null update", null],
    ...["sms", "whatsapp", "ivr"].flatMap((flag): [string, unknown][] => [
      [
        `a ${flag} change without a phone`,
        { ...identified, changes: [{ ...typed, [flag]: true }] },
      ],
      [
        `a ${flag} unsubscribe with a blank phone`,
        { ...identified, phone: "  ", changes: [{ ...typed, [flag]: false }] },
      ],
    ]),
    [
      "a phone change in a later entry, without a phone",
      { ...identified, changes: [change, { ...typed, ivr: true }] },
    ],
    ["a change that sets no flag", { ...identified, changes: [typed] }],
    [
      "a change with only a reason",
      { ...identified, changes: [{ ...typed, unsubscribeReason: "r" }] },
    ],
    [
      "a later change that sets no flag",
      { ...identified, phone: PHONE, changes: [change, typed] },
    ],
    [
      "a flag that is null",
      { ...identified, changes: [{ ...typed, email: null }] },
    ],
    [
      "a flag that is not a boolean",
      { ...identified, phone: PHONE, changes: [{ ...change, sms: "yes" }] },
    ],
  ];
  it.each(invalid)("rejects %s", (_label, update) => {
    expectInvalid(
      () => validatePreferenceUpdate(cast(update)),
      "preferences.update",
    );
  });
});

describe("preferences.link", () => {
  const byRecipient = { recipientId: "fixture-recipient" };

  it("accepts a link by recipient, by parent, or by both", () => {
    for (const input of [
      byRecipient,
      { parentRecipientId: "fixture-parent" },
      { ...byRecipient, parentRecipientId: "fixture-parent" },
    ]) {
      expect(() => validatePreferenceLink(input)).not.toThrow();
    }
  });

  it("accepts every field at its limit", () => {
    const customFields = Object.fromEntries(
      Array.from({ length: 500 }, (_item, index) => [`field${index}`, "x"]),
    );
    for (const expiresInMinutes of [1, 525_600]) {
      expect(() =>
        validatePreferenceLink({
          recipientId: "r".repeat(256),
          parentRecipientId: "p".repeat(256),
          recipientType: "t".repeat(64),
          parentRecipientType: "t".repeat(64),
          expiresInMinutes,
          categories: Array.from({ length: 500 }, () => "c".repeat(256)),
          customerName: "n".repeat(256),
          email: `${"e".repeat(308)}@example.com`,
          customFields,
          hideHeader: false,
          longUrl: true,
        }),
      ).not.toThrow();
    }
  });

  it("measures a recipient type as it is sent, trimmed", () => {
    expect(() =>
      validatePreferenceLink({
        ...byRecipient,
        recipientType: ` ${"t".repeat(64)} `,
      }),
    ).not.toThrow();
  });

  // A link has no source: one from an untyped caller is not read.
  it.each([
    ["129 characters long", "s".repeat(129)],
    ["not text", 1],
    ["null", null],
  ])("does not check a source that is %s", (_label, source) => {
    expect(() =>
      validatePreferenceLink(cast({ ...byRecipient, source })),
    ).not.toThrow();
  });

  it("accepts one category, and custom fields with no field", () => {
    expect(() =>
      validatePreferenceLink({
        ...byRecipient,
        categories: ["Fixture category"],
        customFields: {},
      }),
    ).not.toThrow();
  });

  // Categories hold at least one entry: only leaving them out asks for
  // every category.
  it("rejects categories with no entry, whatever else the link holds", () => {
    for (const input of [
      { ...byRecipient, categories: [] },
      { parentRecipientId: "fixture-parent", categories: [] },
      { ...byRecipient, recipientType: "Fixture type", categories: [] },
      { ...byRecipient, categories: ["a", "b"].filter(() => false) },
    ]) {
      expectInvalid(() => validatePreferenceLink(input), "preferences.link");
    }
  });

  const reserved = [
    "RecipientId",
    "RecipientType",
    "ParentRecipientId",
    "ParentRecipientType",
    "UrlExpiryInMinutes",
    "EmailAddress",
  ];
  const tooManyFields = Object.fromEntries(
    Array.from({ length: 501 }, (_item, index) => [`field${index}`, "x"]),
  );
  // A hole would be sent as null.
  const holed: string[] = ["a"];
  holed.length = 2;
  const invalid: [string, unknown][] = [
    ["a link that names nobody", { categories: [] }],
    ["a hole in categories", { ...byRecipient, categories: holed }],
    ["blank ids", { recipientId: " ", parentRecipientId: "" }],
    [
      "a blank recipientId beside a parent",
      { recipientId: "  ", parentRecipientId: "fixture-parent" },
    ],
    [
      "a blank parent beside a recipientId",
      { ...byRecipient, parentRecipientId: "" },
    ],
    ["a recipientId that is not a string", { recipientId: 7 }],
    ["a 257-character recipientId", { recipientId: "r".repeat(257) }],
    [
      "a 257-character parentRecipientId",
      { parentRecipientId: "p".repeat(257) },
    ],
    [
      "a 65-character recipientType",
      { ...byRecipient, recipientType: "t".repeat(65) },
    ],
    [
      "a 65-character parentRecipientType",
      { ...byRecipient, parentRecipientType: "t".repeat(65) },
    ],
    [
      "a recipientType that is not a string",
      { ...byRecipient, recipientType: 1 },
    ],
    ["an empty recipientType", { ...byRecipient, recipientType: "" }],
    ["a blank recipientType", { ...byRecipient, recipientType: "   " }],
    ["a null recipientType", { ...byRecipient, recipientType: null }],
    [
      "a blank recipientType beside categories",
      { ...byRecipient, recipientType: "", categories: ["a"] },
    ],
    [
      "an empty parentRecipientType",
      { parentRecipientId: "fixture-parent", parentRecipientType: "" },
    ],
    [
      "a blank parentRecipientType",
      { parentRecipientId: "fixture-parent", parentRecipientType: " \t" },
    ],
    [
      "a blank parentRecipientType beside a recipientType",
      {
        ...byRecipient,
        recipientType: "Fixture type",
        parentRecipientType: " ",
      },
    ],
    ["an expiry of 0", { ...byRecipient, expiresInMinutes: 0 }],
    ["a negative expiry", { ...byRecipient, expiresInMinutes: -1 }],
    ["a fractional expiry", { ...byRecipient, expiresInMinutes: 1.5 }],
    ["an expiry above a year", { ...byRecipient, expiresInMinutes: 525_601 }],
    ["an expiry that is text", { ...byRecipient, expiresInMinutes: "60" }],
    ["categories that are not a list", { ...byRecipient, categories: "a" }],
    [
      "501 categories",
      { ...byRecipient, categories: Array.from({ length: 501 }, () => "c") },
    ],
    ["a blank category", { ...byRecipient, categories: ["a", " "] }],
    ["a category that is not text", { ...byRecipient, categories: [null] }],
    [
      "a 257-character category",
      { ...byRecipient, categories: ["c".repeat(257)] },
    ],
    [
      "a 257-character customerName",
      { ...byRecipient, customerName: "n".repeat(257) },
    ],
    ["a customerName that is not text", { ...byRecipient, customerName: 1 }],
    [
      "a 321-character email",
      { ...byRecipient, email: `${"e".repeat(309)}@example.com` },
    ],
    ["an email that is not text", { ...byRecipient, email: null }],
    ["custom fields that are a list", { ...byRecipient, customFields: [] }],
    ["null custom fields", { ...byRecipient, customFields: null }],
    ["501 custom fields", { ...byRecipient, customFields: tooManyFields }],
    ...reserved.flatMap((name): [string, unknown][] =>
      [name, name.toLowerCase(), name.toUpperCase()].map((key) => [
        `the custom field ${key}`,
        { ...byRecipient, customFields: { segment: "a", [key]: "x" } },
      ]),
    ),
    ["a null input", null],
  ];
  it.each(invalid)("rejects %s", (_label, input) => {
    expectInvalid(
      () => validatePreferenceLink(cast(input)),
      "preferences.link",
    );
  });
});

describe("batch.import", () => {
  // 200 MiB: Nudge refuses a file above it.
  const maxBytes = 209_715_200;
  const byRef = {
    channel: "email",
    externalRef: REF,
    fileName: "contacts.csv",
    content: "EmailAddress\nrecipient-1@example.com\n",
  };
  const { externalRef: _ref, ...noRef } = byRef;
  const byIds = { ...noRef, nudgeIds: [41] };

  it("accepts an import by ref or by ids, as text or as bytes", () => {
    for (const input of [
      byRef,
      byIds,
      { ...byIds, nudgeIds: [1, 2, Number.MAX_SAFE_INTEGER] },
      { ...byRef, content: Uint8Array.from([97]) },
      { ...byRef, externalRef: REF, nudgeIds: undefined },
    ]) {
      expect(() =>
        validateContactImport(cast<ContactImportInput>(input)),
      ).not.toThrow();
    }
  });

  it.each(["email", "sms", "whatsapp", "push", "ivr"])(
    "accepts the channel %s",
    (channel) => {
      expect(() =>
        validateContactImport(cast<ContactImportInput>({ ...byRef, channel })),
      ).not.toThrow();
    },
  );

  it.each([
    "a.csv",
    "contacts.csv",
    "2026-12.batch_1.csv",
    "Contacts.v2.csv",
    `${"a".repeat(150)}.csv`,
  ])("accepts the file name %s", (fileName) => {
    expect(() =>
      validateContactImport(cast<ContactImportInput>({ ...byRef, fileName })),
    ).not.toThrow();
  });

  it.each([",", ";", "|", ":", "~", "^", "§"])(
    "accepts the delimiter %s",
    (delimiter) => {
      expect(() =>
        validateContactImport(
          cast<ContactImportInput>({ ...byRef, delimiter }),
        ),
      ).not.toThrow();
    },
  );

  it("accepts a file of exactly 200 MiB and refuses one byte more, as bytes", () => {
    expect(() =>
      validateContactImport(
        cast<ContactImportInput>({
          ...byRef,
          content: new Uint8Array(maxBytes),
        }),
      ),
    ).not.toThrow();
    expectInvalid(
      () =>
        validateContactImport(
          cast<ContactImportInput>({
            ...byRef,
            content: new Uint8Array(maxBytes + 1),
          }),
        ),
      "batch.import",
    );
  });

  it("measures text as the UTF-8 it is sent as, not by its length", () => {
    // é is one character and two bytes.
    const half = maxBytes / 2;
    expect(() =>
      validateContactImport(
        cast<ContactImportInput>({ ...byRef, content: "é".repeat(half) }),
      ),
    ).not.toThrow();
    expectInvalid(
      () =>
        validateContactImport(
          cast<ContactImportInput>({
            ...byRef,
            content: `${"é".repeat(half)}a`,
          }),
        ),
      "batch.import",
    );
  });

  const holed: number[] = [41];
  holed.length = 2;
  const invalid: [string, unknown][] = [
    ["a null input", null],
    ["no channel", { ...byRef, channel: undefined }],
    ...PREFERENCE_ONLY_CHANNELS.map((channel): [string, unknown] => [
      `the channel ${channel}`,
      { ...byRef, channel },
    ]),
    ["a channel number", { ...byRef, channel: 0 }],
    ["neither a ref nor ids", noRef],
    ["both a ref and ids", { ...byRef, nudgeIds: [41] }],
    ["a blank ref", { ...byRef, externalRef: " " }],
    ["a ref that is not text", { ...byRef, externalRef: 41 }],
    ["a ref beside a single nudgeId", { ...byRef, nudgeId: 41 }],
    ["a single nudgeId in place of nudgeIds", { ...noRef, nudgeId: 41 }],
    ["ids that are not a list", { ...noRef, nudgeIds: 41 }],
    ["an empty list of ids", { ...noRef, nudgeIds: [] }],
    ["an id given twice", { ...noRef, nudgeIds: [41, 7, 41] }],
    ["an id of 0", { ...noRef, nudgeIds: [0] }],
    ["a negative id", { ...noRef, nudgeIds: [-1] }],
    ["a fractional id", { ...noRef, nudgeIds: [1.5] }],
    ["an id that is text", { ...noRef, nudgeIds: ["41"] }],
    ["an id that is null", { ...noRef, nudgeIds: [null] }],
    ["an id too large to hold", { ...noRef, nudgeIds: [2 ** 53] }],
    ["a hole in the ids", { ...noRef, nudgeIds: holed }],
    ["no file name", { ...byRef, fileName: undefined }],
    ["a file name that is not text", { ...byRef, fileName: 1 }],
    ["a file name that is only the extension", { ...byRef, fileName: ".csv" }],
    ["a file name without an extension", { ...byRef, fileName: "contacts" }],
    ["a .txt file name", { ...byRef, fileName: "contacts.txt" }],
    ["a .json file name", { ...byRef, fileName: "contacts.json" }],
    ["an upper-case extension", { ...byRef, fileName: "contacts.CSV" }],
    ["a file name with a slash", { ...byRef, fileName: "a/contacts.csv" }],
    ["a file name with a backslash", { ...byRef, fileName: "a\\b.csv" }],
    ["a file name that climbs", { ...byRef, fileName: "../contacts.csv" }],
    ["a file name with a space", { ...byRef, fileName: "my contacts.csv" }],
    ["a file name that starts with a stop", { ...byRef, fileName: ".a.csv" }],
    ["a file name that starts with a dash", { ...byRef, fileName: "-a.csv" }],
    ["a file name with a line break", { ...byRef, fileName: "a.csv\n" }],
    ["a file name with an accent", { ...byRef, fileName: "é.csv" }],
    [
      "a file name of 151 characters before the extension",
      { ...byRef, fileName: `${"a".repeat(151)}.csv` },
    ],
    ["no content", { ...byRef, content: undefined }],
    ["null content", { ...byRef, content: null }],
    ["empty text", { ...byRef, content: "" }],
    ["no bytes", { ...byRef, content: new Uint8Array(0) }],
    ["content that is a list of numbers", { ...byRef, content: [97, 98] }],
    [
      "content that is a buffer, not a view",
      { ...byRef, content: new ArrayBuffer(4) },
    ],
    ["an empty delimiter", { ...byRef, delimiter: "" }],
    ["a two-character delimiter", { ...byRef, delimiter: ",," }],
    ["a padded delimiter", { ...byRef, delimiter: " ;" }],
    ["a space delimiter", { ...byRef, delimiter: " " }],
    ["a tab delimiter", { ...byRef, delimiter: "\t" }],
    ["a line break delimiter", { ...byRef, delimiter: "\n" }],
    // Nudge trims it away as whitespace, though \s does not match it.
    ["a next-line delimiter", { ...byRef, delimiter: "\u0085" }],
    ["a no-break space delimiter", { ...byRef, delimiter: "\u00a0" }],
    ...["\u001c", "\u001d", "\u001e", "\u001f"].map(
      (delimiter, index): [string, unknown] => [
        `the separator control ${index + 1} as delimiter`,
        { ...byRef, delimiter },
      ],
    ),
    ["half a surrogate pair as delimiter", { ...byRef, delimiter: "\ud83d" }],
    ["a quote delimiter", { ...byRef, delimiter: '"' }],
    ["a full stop delimiter", { ...byRef, delimiter: "." }],
    [
      "a delimiter outside the basic plane",
      { ...byRef, delimiter: "\u{1F600}" },
    ],
    ["a delimiter that is not text", { ...byRef, delimiter: 44 }],
    ["a null delimiter", { ...byRef, delimiter: null }],
  ];
  it.each(invalid)("rejects %s", (_label, input) => {
    expectInvalid(
      () => validateContactImport(cast<ContactImportInput>(input)),
      "batch.import",
    );
  });
});

describe("batch.launch", () => {
  const byRef = { channel: "email", externalRef: REF };
  const byId = { channel: "email", nudgeId: 41 };
  const schedule = { at: "2027-01-05T09:00:00", timeZone: "America/New_York" };

  it("accepts a launch by ref or by id, now or at a time", () => {
    for (const input of [
      byRef,
      byId,
      { ...byRef, schedule },
      { ...byId, schedule },
      { ...byRef, schedule: undefined },
    ]) {
      expect(() => validateLaunchInput(cast<LaunchInput>(input))).not.toThrow();
    }
  });

  it.each(["email", "sms", "whatsapp", "push", "ivr"])(
    "accepts the channel %s",
    (channel) => {
      expect(() =>
        validateLaunchInput(cast<LaunchInput>({ ...byRef, channel })),
      ).not.toThrow();
    },
  );

  const invalid: [string, unknown][] = [
    ["a null input", null],
    ["no reference", { channel: "email" }],
    ["both references", { ...byRef, nudgeId: 41 }],
    ["a blank ref", { channel: "email", externalRef: " " }],
    ["an id of 0", { channel: "email", nudgeId: 0 }],
    ["a fractional id", { channel: "email", nudgeId: 1.5 }],
    ["an id that is text", { channel: "email", nudgeId: "41" }],
    ["no channel", { externalRef: REF }],
    ...PREFERENCE_ONLY_CHANNELS.map((channel): [string, unknown] => [
      `the channel ${channel}`,
      { ...byRef, channel },
    ]),
    ["a channel number", { ...byRef, channel: 0 }],
    ["a null schedule", { ...byRef, schedule: null }],
    ["a schedule that is text", { ...byRef, schedule: schedule.at }],
    ["an empty schedule", { ...byRef, schedule: {} }],
    ["a time without a zone", { ...byRef, schedule: { at: schedule.at } }],
    [
      "a zone without a time",
      { ...byRef, schedule: { timeZone: schedule.timeZone } },
    ],
    ["a blank zone", { ...byRef, schedule: { ...schedule, timeZone: " " } }],
    [
      "a zone that is not text",
      { ...byRef, schedule: { ...schedule, timeZone: 5 } },
    ],
    [
      "a time written with a space",
      { ...byRef, schedule: { ...schedule, at: "2027-01-05 09:00:00" } },
    ],
    [
      "a time without seconds",
      { ...byRef, schedule: { ...schedule, at: "2027-01-05T09:00" } },
    ],
    [
      "a time with an offset",
      { ...byRef, schedule: { ...schedule, at: "2027-01-05T09:00:00Z" } },
    ],
    [
      "a time with a fraction",
      { ...byRef, schedule: { ...schedule, at: "2027-01-05T09:00:00.000" } },
    ],
    [
      "a time that is a Date",
      { ...byRef, schedule: { ...schedule, at: new Date(0) } },
    ],
    // Outside schedule they would be dropped, and the nudge launched at once.
    ...Object.entries({
      at: schedule.at,
      timeZone: schedule.timeZone,
      scheduledAt: "2027-01-05 09:00:00",
      ianaTimeZoneId: schedule.timeZone,
    }).map(([name, value]): [string, unknown] => [
      `${name} outside schedule`,
      { ...byRef, [name]: value },
    ]),
  ];
  it.each(invalid)("rejects %s", (_label, input) => {
    expectInvalid(
      () => validateLaunchInput(cast<LaunchInput>(input)),
      "batch.launch",
    );
  });
});

describe("surveys.list", () => {
  const byName = { surveyName: "Fixture survey" };
  const from = new Date("2026-12-01T00:00:00.000Z");
  const to = new Date("2026-12-07T00:00:00.000Z");

  it("accepts a name alone, and every filter with it", () => {
    for (const query of [
      byName,
      { ...byName, from },
      { ...byName, to },
      { ...byName, from, to },
      // One instant is a window: Nudge reads to + 24 hours.
      { ...byName, from, to: from },
      { ...byName, recipientId: "fixture-recipient" },
      { ...byName, skip: 0, top: 1 },
      { ...byName, skip: 500, top: 100 },
      { ...byName, from: undefined, to: undefined, recipientId: undefined },
      { surveyName: " Fixture survey " },
      // The first and the last instant Nudge can hold.
      { ...byName, from: new Date("0001-01-01T00:00:00.000Z") },
      { ...byName, to: new Date("9999-12-31T23:59:59.999Z") },
    ]) {
      expect(() => validateSurveyQuery(cast<SurveyQuery>(query))).not.toThrow();
    }
  });

  const invalid: [string, unknown][] = [
    ["a null query", null],
    ["no name", {}],
    ["an empty name", { surveyName: "" }],
    ["a blank name", { surveyName: "   " }],
    ["a name that is not text", { surveyName: 7 }],
    ["a from that is text", { ...byName, from: "2026-12-01T00:00:00.000Z" }],
    ["a to that is wall time", { ...byName, to: "2026-12-07T00:00:00" }],
    ["a from that is a number", { ...byName, from: from.getTime() }],
    ["a null from", { ...byName, from: null }],
    ["a from that is no date", { ...byName, from: new Date(Number.NaN) }],
    ["a to that is no date", { ...byName, to: new Date("fixture") }],
    ["a from after to", { ...byName, from: to, to: from }],
    [
      "a from one millisecond after to",
      { ...byName, from: new Date(to.getTime() + 1), to },
    ],
    // toISOString writes such a year with a sign and six digits.
    [
      "a from before year 1",
      { ...byName, from: new Date(-62_135_596_800_001) },
    ],
    ["a to after year 9999", { ...byName, to: new Date(253_402_300_800_000) }],
    ["an empty recipientId", { ...byName, recipientId: "" }],
    ["a blank recipientId", { ...byName, recipientId: " " }],
    ["a recipientId that is not text", { ...byName, recipientId: 7 }],
    ["a negative skip", { ...byName, skip: -1 }],
    ["a fractional skip", { ...byName, skip: 1.5 }],
    ["a skip that is text", { ...byName, skip: "0" }],
    ["a top of 0", { ...byName, top: 0 }],
    ["a top above 100", { ...byName, top: 101 }],
    ["a fractional top", { ...byName, top: 10.5 }],
    ["a null top", { ...byName, top: null }],
  ];
  it.each(invalid)("rejects %s", (_label, query) => {
    expectInvalid(
      () => validateSurveyQuery(cast<SurveyQuery>(query)),
      "surveys.list",
    );
  });
});

// White space as Nudge counts it: what String.prototype.trim removes, and
// the next-line control and the four separator controls besides.
describe("blank text", () => {
  const BLANKS: readonly string[] = [
    "\u0085",
    "\u001c",
    "\u001d",
    "\u001e",
    "\u001f",
    " \u0085\t\u001c ",
    "\u00a0\u001f",
  ];
  const TAGS = { fixtureTag: "fixture value" };
  const email = {
    externalRef: REF,
    channel: "email",
    to: { email: EMAIL },
    mergeTags: TAGS,
  };
  const sms = { ...email, channel: "sms", to: { phone: PHONE } };
  const change = { preferenceType: "Fixture category", email: true };
  const smsChange = { preferenceType: "Fixture category", sms: true };

  describe.each(BLANKS)("of %j", (blank) => {
    it("is no recipientId, e-mail address or phone of preferences.update", () => {
      const updates: unknown[] = [
        { recipientId: blank, changes: [change] },
        { recipientId: blank, email: EMAIL, changes: [change] },
        { recipientId: blank, phone: PHONE, changes: [smsChange] },
        { email: blank, changes: [change] },
        { phone: blank, changes: [change] },
        { recipientId: blank, email: blank, phone: blank, changes: [change] },
        {
          recipientId: "fixture-recipient",
          phone: blank,
          changes: [smsChange],
        },
      ];
      for (const update of updates) {
        expectInvalid(
          () => validatePreferenceUpdate(cast(update)),
          "preferences.update",
        );
      }
    });

    it("is no recipientId of a preference lookup", () => {
      for (const operation of ["preferences.get", "preferences.history"]) {
        expectInvalid(
          () =>
            validatePreferenceLookup(cast(operation), { recipientId: blank }),
          operation,
        );
      }
    });

    it("is no id or category of preferences.link", () => {
      for (const input of [
        { recipientId: blank },
        { parentRecipientId: blank },
        { recipientId: "fixture-recipient", parentRecipientId: blank },
        { recipientId: "fixture-recipient", categories: [blank] },
      ]) {
        expectInvalid(
          () => validatePreferenceLink(cast(input)),
          "preferences.link",
        );
      }
    });

    it("is no ref, address, recipientId or key of send", () => {
      for (const input of [
        { ...email, externalRef: blank },
        { ...email, to: { email: blank } },
        { ...sms, to: { phone: blank } },
        { ...email, recipientId: blank },
        { ...email, idempotencyKey: blank },
        { ...email, mergeTags: { [blank]: "x" } },
        { ...email, cc: [blank] },
        { ...email, collections: { [blank]: [] } },
        { ...email, collections: { fixtureItems: [{ [blank]: "x" }] } },
        {
          ...sms,
          channel: "whatsapp",
          mergeTags: { fixtureTag: blank },
        },
      ]) {
        expectInvalid(() => validateSendInput(cast<SendInput>(input)), "send");
      }
    });

    it("is no address, recipientId, content or sender of send.direct", () => {
      const direct = {
        channel: "email",
        to: { email: EMAIL },
        content: { subject: "Fixture subject", html: "<p>Fixture</p>" },
        mergeTags: TAGS,
      };
      const text = {
        channel: "sms",
        to: { phone: PHONE },
        content: { text: "Fixture text" },
      };
      for (const input of [
        { ...direct, to: { email: blank } },
        { ...direct, to: { email: `${blank}@example.com` } },
        { ...direct, to: { email: `recipient-1@${blank}` } },
        { ...direct, recipientId: blank },
        { ...direct, content: { subject: blank, html: "<p>Fixture</p>" } },
        { ...direct, content: { subject: "Fixture subject", html: blank } },
        { ...direct, from: { email: blank } },
        { ...direct, replyTo: blank },
        { ...text, to: { phone: blank } },
        { ...text, content: { text: blank } },
        { ...text, from: { phone: blank } },
      ]) {
        expectInvalid(
          () => validateDirectSendInput(cast<DirectSendInput>(input)),
          "send.direct",
        );
      }
    });

    it("is no ref, address, recipientId or key of send.multi", () => {
      const two = {
        externalRef: REF,
        channels: ["email", "sms"],
        to: { email: EMAIL, phone: PHONE },
        mergeTags: TAGS,
      };
      for (const input of [
        { ...two, externalRef: blank },
        { ...two, to: { email: blank, phone: PHONE } },
        { ...two, to: { email: EMAIL, phone: blank } },
        { ...two, recipientId: blank },
        { ...two, idempotencyKey: blank },
      ]) {
        expectInvalid(
          () =>
            validateMultiChannelSendInput(cast<MultiChannelSendInput>(input)),
          "send.multi",
        );
      }
    });

    it("is no ref, address or key of otp.send", () => {
      const otp = { ...email, mergeTags: {} };
      for (const input of [
        { ...otp, externalRef: blank },
        { ...otp, to: { email: blank } },
        { ...otp, idempotencyKey: blank },
        { ...otp, recipientId: blank },
      ]) {
        expectInvalid(
          () => validateOtpSendInput(cast<OtpSendInput>(input)),
          "otp.send",
        );
      }
    });

    it("is no log id or time zone of stats", () => {
      expectInvalid(
        () => validateStatsQuery(cast({ channel: "email", timeZone: blank })),
        "stats.list",
      );
      expectInvalid(
        () =>
          validateStatsDetails({ channel: "email", notificationLogId: blank }),
        "stats.details",
      );
      expectInvalid(
        () => validateStatsBody({ channel: "email", notificationLogId: blank }),
        "stats.body",
      );
    });

    it("is no ref of batch.import or batch.launch, and no zone", () => {
      expectInvalid(
        () =>
          validateContactImport(
            cast<ContactImportInput>({
              channel: "email",
              externalRef: blank,
              fileName: "contacts.csv",
              content: "EmailAddress\n",
            }),
          ),
        "batch.import",
      );
      expectInvalid(
        () =>
          validateLaunchInput(
            cast<LaunchInput>({ channel: "email", externalRef: blank }),
          ),
        "batch.launch",
      );
      expectInvalid(
        () =>
          validateLaunchInput(
            cast<LaunchInput>({
              channel: "email",
              externalRef: REF,
              schedule: { at: "2027-01-05T09:00:00", timeZone: blank },
            }),
          ),
        "batch.launch",
      );
    });
    it("is no name or recipientId of surveys.list", () => {
      for (const query of [
        { surveyName: blank },
        { surveyName: "Fixture survey", recipientId: blank },
      ]) {
        expectInvalid(
          () => validateSurveyQuery(cast<SurveyQuery>(query)),
          "surveys.list",
        );
      }
    });
  });

  it("is not text that such a character only pads", () => {
    expect(() =>
      validatePreferenceUpdate({
        recipientId: "\u0085fixture-recipient\u001c",
        changes: [change],
      }),
    ).not.toThrow();
    expect(() =>
      validateSendInput(
        cast<SendInput>({ ...email, recipientId: "fixture\u001crecipient" }),
      ),
    ).not.toThrow();
  });
});
