import { afterEach, describe, expect, it, vi } from "vitest";
import { importRequest, launchRequest } from "../src/batch.js";
import { classifyResponse } from "../src/classify.js";
import { createNudgeClient } from "../src/client.js";
import { isNudgeError, NudgeError } from "../src/errors.js";
import { createFakeTransport } from "../src/fake-transport.js";
import { otpSendRequest } from "../src/otp.js";
import { directSendRequest, multiSendRequest } from "../src/send.js";
import { placeholderId } from "./helpers/fixtures.js";
import type { ContactImportInput } from "../src/batch.js";
import type { NudgeRequest, NudgeResponse } from "../src/classify.js";
import type { NudgeErrorCode } from "../src/errors.js";
import type {
  FakeNudgeTransport,
  FakeTemplate,
  FakeTransportOptions,
} from "../src/fake-transport.js";
import type { OtpSendInput } from "../src/otp.js";
import type {
  DirectSendInput,
  MultiChannelSendInput,
  SendCollections,
  SendInput,
} from "../src/send.js";

const API_KEY = "test-api-key";
const EMAIL = "recipient-1@example.com";
const PHONE = "+15550100001";
const NOT_FOUND = "Nudge not found for the given nudgeExternalRef and channel.";
const UNREADABLE = "fake transport: unreadable send body";
const UNKNOWN_ID = "Nudge not found";
const WELCOME_ID = 41;
const RECEIPT_ID = 42;

const TEMPLATES = [
  {
    externalRef: "welcome",
    channel: "email",
    mergeTags: ["firstName", "link"],
  },
  { externalRef: "welcome", channel: "sms", mergeTags: ["firstName"] },
  { externalRef: "receipt", channel: "email", mergeTags: [] },
] as const satisfies readonly FakeTemplate[];

// The same catalogue with ids: one id can name a record on each channel.
const NUMBERED = [
  {
    externalRef: "welcome",
    channel: "email",
    mergeTags: ["firstName", "link"],
    nudgeId: WELCOME_ID,
  },
  {
    externalRef: "welcome",
    channel: "sms",
    mergeTags: ["firstName"],
    nudgeId: WELCOME_ID,
  },
  {
    externalRef: "receipt",
    channel: "email",
    mergeTags: [],
    nudgeId: RECEIPT_ID,
  },
  { externalRef: "unnumbered", channel: "email", mergeTags: [] },
] as const satisfies readonly FakeTemplate[];

const WELCOME_TAGS = { firstName: "Ada", link: "https://example.com/welcome" };
const WELCOME_EMAIL: SendInput = {
  externalRef: "welcome",
  channel: "email",
  to: { email: EMAIL },
  mergeTags: WELCOME_TAGS,
};
const WELCOME_SMS: SendInput = {
  externalRef: "welcome",
  channel: "sms",
  to: { phone: PHONE },
  mergeTags: { firstName: "Ada" },
};
const RECEIPT_EMAIL: SendInput = {
  externalRef: "receipt",
  channel: "email",
  to: { email: EMAIL },
  mergeTags: {},
};
const WELCOME_BY_ID: SendInput = {
  nudgeId: WELCOME_ID,
  channel: "email",
  to: { email: EMAIL },
  mergeTags: WELCOME_TAGS,
};
const WIRE_RECEIPT = {
  nudgeExternalRef: "receipt",
  channel: 0,
  toEmailAddress: EMAIL,
  mergeTags: [],
};

// A phone send as the wire holds it, before its channel is set.
const WIRE_PHONE = {
  nudgeExternalRef: "welcome",
  toPhoneNumber: PHONE,
  mergeTags: [{ tagName: "firstName", tagValue: "Ada" }],
};
// The seven bytes of the text "fixture", and their base64.
const BYTES = new Uint8Array([102, 105, 120, 116, 117, 114, 101]);
const WIRE_PDF = {
  fileName: "fixture.pdf",
  mimeType: "application/pdf",
  content: "Zml4dHVyZQ==",
};

const WIRE_RECEIPT_BY_ID = {
  nudgeId: RECEIPT_ID,
  channel: 0,
  toEmailAddress: EMAIL,
  mergeTags: [],
};

function setupNumbered() {
  const fake = createFakeTransport({ templates: NUMBERED });
  const client = createNudgeClient({ apiKey: API_KEY, transport: fake });
  return { fake, client };
}

function setup(intercept?: FakeTransportOptions["intercept"]) {
  const fake = createFakeTransport({ templates: TEMPLATES, intercept });
  const client = createNudgeClient({ apiKey: API_KEY, transport: fake });
  return { fake, client };
}

function directSend(body?: unknown): NudgeRequest {
  return { operation: "send", method: "POST", path: "v2/Nudge/Send", body };
}

function construct(templates: readonly FakeTemplate[]): unknown {
  try {
    createFakeTransport({ templates });
  } catch (error) {
    return error;
  }
  return null;
}

function expectPlainError(thrown: unknown, message: string): void {
  expect(Object.getPrototypeOf(thrown)).toBe(Error.prototype);
  expect(isNudgeError(thrown)).toBe(false);
  expect(thrown).toHaveProperty("message", message);
}

async function failure(call: Promise<unknown>): Promise<NudgeError> {
  try {
    await call;
  } catch (error) {
    if (isNudgeError(error)) {
      return error;
    }
    throw error;
  }
  throw new Error("expected the call to reject");
}

function expectFailure(
  error: NudgeError,
  code: NudgeErrorCode,
  status: number | null,
  operation = "send",
): void {
  expect(isNudgeError(error)).toBe(true);
  expect(error.code).toBe(code);
  expect(error.operation).toBe(operation);
  expect(error.status).toBe(status);
}

function sentAt(fake: FakeNudgeTransport, index: number): SendInput {
  const entry = fake.sent.at(index);
  if (entry === undefined) {
    throw new Error(`no accepted send at ${index}`);
  }
  return entry;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createFakeTransport", () => {
  describe("construction", () => {
    it("refuses a repeated ref and channel", () => {
      const repeated = construct([
        { externalRef: "welcome", channel: "email", mergeTags: [] },
        { externalRef: "receipt", channel: "email", mergeTags: [] },
        { externalRef: "welcome", channel: "email", mergeTags: ["other"] },
      ]);
      expectPlainError(
        repeated,
        "fake transport: duplicate template welcome/email",
      );

      const bothFaults = construct([
        { externalRef: "welcome", channel: "sms", mergeTags: [] },
        { externalRef: "welcome", channel: "sms", mergeTags: ["a", "a"] },
      ]);
      expectPlainError(
        bothFaults,
        "fake transport: duplicate template welcome/sms",
      );
    });

    it("refuses a tag listed twice", () => {
      const repeated = construct([
        {
          externalRef: "welcome",
          channel: "sms",
          mergeTags: ["a", "b", "b", "a"],
        },
        { externalRef: "welcome", channel: "sms", mergeTags: [] },
      ]);
      expectPlainError(
        repeated,
        "fake transport: template welcome/sms lists b twice",
      );

      const differentCase = construct([
        { externalRef: "welcome", channel: "sms", mergeTags: ["a", "A"] },
      ]);
      expect(differentCase).toBeNull();
    });

    it("accepts one ref on two channels", () => {
      expect(construct(TEMPLATES)).toBeNull();
      expect(
        construct([
          { externalRef: "welcome", channel: "email", mergeTags: ["a"] },
          { externalRef: "welcome", channel: "sms", mergeTags: ["a"] },
          { externalRef: "Welcome", channel: "sms", mergeTags: ["a"] },
        ]),
      ).toBeNull();
    });
  });

  describe("construction with nudge ids", () => {
    it("accepts one id on two channels and records without an id", () => {
      expect(construct(NUMBERED)).toBeNull();
    });

    it("refuses a repeated id and channel", () => {
      const repeated = construct([
        { externalRef: "welcome", channel: "email", mergeTags: [], nudgeId: 7 },
        { externalRef: "receipt", channel: "sms", mergeTags: [], nudgeId: 7 },
        { externalRef: "receipt", channel: "email", mergeTags: [], nudgeId: 7 },
      ]);
      expectPlainError(
        repeated,
        "fake transport: duplicate template nudgeId 7/email",
      );
    });

    it.each([0, -1, 1.5, 2 ** 53, Number.NaN])(
      "refuses the nudgeId %s",
      (nudgeId) => {
        expectPlainError(
          construct([
            {
              externalRef: "welcome",
              channel: "email",
              mergeTags: [],
              nudgeId,
            },
          ]),
          "fake transport: template welcome/email has an unusable nudgeId",
        );
      },
    );
  });

  describe("catalogue by nudge id", () => {
    it("accepts a send by id and records it with the id", async () => {
      const { fake, client } = setupNumbered();

      const result = await client.send(WELCOME_BY_ID);

      expect(result).toEqual({
        accepted: true,
        notificationLogId: placeholderId(1),
        fanOut: [],
      });
      expect(fake.sent).toStrictEqual([
        {
          nudgeId: WELCOME_ID,
          channel: "email",
          to: { email: EMAIL },
          mergeTags: WELCOME_TAGS,
        },
      ]);
      expect(Object.keys(sentAt(fake, 0))).toEqual([
        "nudgeId",
        "channel",
        "to",
        "mergeTags",
      ]);
    });

    it("finds the record of the id on the channel asked for", async () => {
      const { fake, client } = setupNumbered();

      await client.send({
        nudgeId: WELCOME_ID,
        channel: "sms",
        to: { phone: PHONE },
        mergeTags: { firstName: "Ada" },
      });

      expect(sentAt(fake, 0)).toStrictEqual({
        nudgeId: WELCOME_ID,
        channel: "sms",
        to: { phone: PHONE },
        mergeTags: { firstName: "Ada" },
      });
    });

    it("answers 400 with ErrCode 112 for an unknown id", async () => {
      const { fake, client } = setupNumbered();

      const error = await failure(
        client.send({ ...WELCOME_BY_ID, nudgeId: 999 }),
      );
      expectFailure(error, "not-found", 400);
      expect(error.nudgeErrCode).toBe(112);
      expect(error.serverMessage).toBe(UNKNOWN_ID);
      expect(fake.sent).toEqual([]);

      const direct = await fake.request(
        directSend({ ...WIRE_RECEIPT_BY_ID, nudgeId: 999 }),
      );
      expect(direct.status).toBe(400);
      expect(direct.body).toStrictEqual({
        HasErrors: true,
        Code: 400,
        ErrCode: 112,
        Error: UNKNOWN_ID,
      });
    });

    it("answers not-found for a known id on another channel", async () => {
      const { fake, client } = setupNumbered();

      const error = await failure(
        client.send({
          nudgeId: RECEIPT_ID,
          channel: "sms",
          to: { phone: PHONE },
          mergeTags: {},
        }),
      );
      expectFailure(error, "not-found", 400);
      expect(error.nudgeErrCode).toBe(112);
      expect(fake.sent).toEqual([]);
    });

    it("finds no record by id in a catalogue without ids", async () => {
      const { client } = setup();

      const error = await failure(client.send(WELCOME_BY_ID));
      expectFailure(error, "not-found", 400);
      expect(error.nudgeErrCode).toBe(112);
    });

    it("still finds a numbered record by its ref", async () => {
      const { fake, client } = setupNumbered();

      await client.send(WELCOME_EMAIL);

      expect(sentAt(fake, 0)).toStrictEqual(WELCOME_EMAIL);
    });

    it("compares the tags of a send by id, naming the record", async () => {
      const { client } = setupNumbered();

      const error = await failure(
        client.send({ ...WELCOME_BY_ID, mergeTags: { firstName: "Ada" } }),
      );
      expectFailure(error, "invalid", 400);
      expect(error.serverMessage).toBe(
        "fake transport: merge tags differ from welcome/email: missing link; unexpected none",
      );
    });

    it("replays a repeated key of a send by id", async () => {
      const { fake, client } = setupNumbered();
      const input: SendInput = { ...WELCOME_BY_ID, idempotencyKey: "key-1" };

      const first = await client.send(input);
      const second = await client.send(input);

      expect(second).toEqual(first);
      expect(fake.sent).toHaveLength(1);
    });
  });

  describe("catalogue", () => {
    it("accepts a send that matches its template and records it", async () => {
      const { fake, client } = setup();

      const result = await client.send(WELCOME_EMAIL);
      expect(result).toEqual({
        accepted: true,
        notificationLogId: placeholderId(1),
        fanOut: [],
      });

      const receipt = await client.send(RECEIPT_EMAIL);
      expect(receipt).toEqual({
        accepted: true,
        notificationLogId: placeholderId(2),
        fanOut: [],
      });
      expect(fake.sent).toEqual([
        {
          externalRef: "welcome",
          channel: "email",
          to: { email: EMAIL },
          mergeTags: WELCOME_TAGS,
        },
        {
          externalRef: "receipt",
          channel: "email",
          to: { email: EMAIL },
          mergeTags: {},
        },
      ]);
    });

    it("answers not-found for an unknown ref", async () => {
      const { fake, client } = setup();

      const error = await failure(
        client.send({ ...WELCOME_EMAIL, externalRef: "missing" }),
      );
      expectFailure(error, "not-found", 400);
      expect(error.nudgeErrCode).toBe(139);
      expect(error.serverMessage).toBe(NOT_FOUND);
      expect(fake.sent).toEqual([]);

      const direct = await fake.request(
        directSend({ ...WIRE_RECEIPT, nudgeExternalRef: "missing" }),
      );
      expect(direct.status).toBe(400);
      expect(direct.body).toStrictEqual({
        HasErrors: true,
        Code: 400,
        ErrCode: 139,
        Error: NOT_FOUND,
      });
    });

    it("answers not-found for a known ref on another channel", async () => {
      const { fake, client } = setup();

      const error = await failure(
        client.send({
          externalRef: "receipt",
          channel: "sms",
          to: { phone: PHONE },
          mergeTags: {},
        }),
      );
      expectFailure(error, "not-found", 400);
      expect(error.nudgeErrCode).toBe(139);
      expect(error.serverMessage).toBe(NOT_FOUND);
      expect(fake.sent).toEqual([]);
    });

    it("compares refs exactly", async () => {
      const { fake, client } = setup();

      const upper = await failure(
        client.send({ ...WELCOME_EMAIL, externalRef: "Welcome" }),
      );
      expectFailure(upper, "not-found", 400);

      const padded = await failure(
        client.send({ ...WELCOME_EMAIL, externalRef: "welcome " }),
      );
      expectFailure(padded, "not-found", 400);
      expect(fake.sent).toEqual([]);
    });

    it("answers invalid when a template tag is missing", async () => {
      const { fake, client } = setup();

      const error = await failure(
        client.send({
          ...WELCOME_EMAIL,
          mergeTags: { firstName: "Ada" },
        }),
      );
      expectFailure(error, "invalid", 400);
      expect(error.serverMessage).toBe(
        "fake transport: merge tags differ from welcome/email: missing link; unexpected none",
      );
      expect(fake.sent).toEqual([]);
    });

    it("answers invalid for an extra tag", async () => {
      const { fake, client } = setup();

      const error = await failure(
        client.send({
          ...WELCOME_EMAIL,
          mergeTags: { ...WELCOME_TAGS, promo: "10%" },
        }),
      );
      expectFailure(error, "invalid", 400);
      expect(error.serverMessage).toBe(
        "fake transport: merge tags differ from welcome/email: missing none; unexpected promo",
      );

      const extraOnEmpty = await failure(
        client.send({ ...RECEIPT_EMAIL, mergeTags: { total: "5" } }),
      );
      expect(extraOnEmpty.serverMessage).toBe(
        "fake transport: merge tags differ from receipt/email: missing none; unexpected total",
      );
      expect(fake.sent).toEqual([]);
    });

    it("lists both sides", async () => {
      const ordered = createFakeTransport({
        templates: [
          {
            externalRef: "order",
            channel: "email",
            mergeTags: ["zeta", "alpha", "mid"],
          },
        ],
      });
      const orderedClient = createNudgeClient({
        apiKey: API_KEY,
        transport: ordered,
      });
      const both = await failure(
        orderedClient.send({
          externalRef: "order",
          channel: "email",
          to: { email: EMAIL },
          mergeTags: { pear: "1", mid: "2", apple: "3" },
        }),
      );
      expectFailure(both, "invalid", 400);
      expect(both.serverMessage).toBe(
        "fake transport: merge tags differ from order/email: missing zeta, alpha; unexpected pear, apple",
      );

      const { client } = setup();
      const none = await failure(
        client.send({ ...WELCOME_EMAIL, mergeTags: {} }),
      );
      expect(none.serverMessage).toBe(
        "fake transport: merge tags differ from welcome/email: missing firstName, link; unexpected none",
      );

      const otherCase = await failure(
        client.send({
          ...WELCOME_EMAIL,
          mergeTags: { firstname: "Ada", link: "https://example.com/welcome" },
        }),
      );
      expect(otherCase.serverMessage).toBe(
        "fake transport: merge tags differ from welcome/email: missing firstName; unexpected firstname",
      );
    });
  });

  describe("sent", () => {
    it("holds the wire read-back, without a recipient name", async () => {
      const { fake, client } = setup();
      const to = { email: EMAIL, name: "Ada" };

      await client.send({ ...WELCOME_EMAIL, to });

      expect(sentAt(fake, 0).to).toStrictEqual({ email: EMAIL });
    });

    it("reads SMS sends back with the phone", async () => {
      const { fake, client } = setup();

      await client.send(WELCOME_SMS);

      expect(sentAt(fake, 0)).toStrictEqual({
        externalRef: "welcome",
        channel: "sms",
        to: { phone: PHONE },
        mergeTags: { firstName: "Ada" },
      });
    });

    it("reads recipientId from its own wire field", async () => {
      const { fake, client } = setup();

      await client.send({
        ...WELCOME_EMAIL,
        recipientId: "recipient-7",
      });

      const entry = sentAt(fake, 0);
      expect(entry.recipientId).toBe("recipient-7");
      expect(entry.mergeTags).toStrictEqual(WELCOME_TAGS);
    });

    it("adds no key for an absent optional field", async () => {
      const { fake, client } = setup();

      await client.send(WELCOME_EMAIL);
      await client.send({
        ...WELCOME_SMS,
        idempotencyKey: "key-1",
        recipientId: "recipient-7",
      });
      await client.send({
        ...RECEIPT_EMAIL,
        idempotencyKey: "key-2",
      });

      expect(Object.keys(sentAt(fake, 0))).toEqual([
        "externalRef",
        "channel",
        "to",
        "mergeTags",
      ]);
      expect(Object.keys(sentAt(fake, 1))).toEqual([
        "externalRef",
        "channel",
        "to",
        "mergeTags",
        "idempotencyKey",
        "recipientId",
      ]);
      expect(Object.keys(sentAt(fake, 2))).toEqual([
        "externalRef",
        "channel",
        "to",
        "mergeTags",
        "idempotencyKey",
      ]);
      expect(Object.keys(sentAt(fake, 0).to)).toEqual(["email"]);
    });

    it("keeps sends with different keys in order", async () => {
      const { fake, client } = setup();

      await client.send({
        ...WELCOME_SMS,
        idempotencyKey: "42:op-grace:sms",
      });
      await client.send({
        ...WELCOME_EMAIL,
        idempotencyKey: "42:op-grace:email",
      });

      expect(fake.sent.map((entry) => entry.idempotencyKey)).toEqual([
        "42:op-grace:sms",
        "42:op-grace:email",
      ]);
      expect(fake.sent.map((entry) => entry.channel)).toEqual(["sms", "email"]);
    });

    it("is the same array before and after sends", async () => {
      const { fake, client } = setup();
      const sentBefore = fake.sent;
      const requestsBefore = fake.requests;
      expect(sentBefore).toHaveLength(0);

      await client.send(WELCOME_EMAIL);

      expect(fake.sent).toBe(sentBefore);
      expect(fake.requests).toBe(requestsBefore);
      expect(sentBefore).toHaveLength(1);
      expect(requestsBefore).toHaveLength(1);
    });
  });

  describe("WhatsApp and IVR", () => {
    const CHANNELS = [
      {
        externalRef: "welcome",
        channel: "email",
        mergeTags: ["firstName", "link"],
      },
      { externalRef: "welcome", channel: "sms", mergeTags: ["firstName"] },
      {
        externalRef: "welcome",
        channel: "whatsapp",
        mergeTags: ["firstName"],
        nudgeId: WELCOME_ID,
      },
      { externalRef: "welcome", channel: "ivr", mergeTags: [] },
      // A catalogue can hold a push record; no send reaches it.
      { externalRef: "welcome", channel: "push", mergeTags: [] },
    ] as const satisfies readonly FakeTemplate[];
    const WELCOME_WHATSAPP: SendInput = {
      externalRef: "welcome",
      channel: "whatsapp",
      to: { phone: PHONE },
      mergeTags: { firstName: "Ada" },
    };
    const WELCOME_IVR: SendInput = {
      externalRef: "welcome",
      channel: "ivr",
      to: { phone: PHONE },
      mergeTags: {},
    };

    function setupChannels() {
      const fake = createFakeTransport({ templates: CHANNELS });
      const client = createNudgeClient({ apiKey: API_KEY, transport: fake });
      return { fake, client };
    }

    it("accepts a send on each and reads it back with the phone", async () => {
      const { fake, client } = setupChannels();

      const whatsapp = await client.send({
        ...WELCOME_WHATSAPP,
        recipientId: "recipient-7",
      });
      const ivr = await client.send(WELCOME_IVR);

      expect(whatsapp).toEqual({
        accepted: true,
        notificationLogId: placeholderId(1),
        fanOut: [],
      });
      expect(ivr.notificationLogId).toBe(placeholderId(2));
      expect(fake.sent).toStrictEqual([
        {
          externalRef: "welcome",
          channel: "whatsapp",
          to: { phone: PHONE },
          mergeTags: { firstName: "Ada" },
          recipientId: "recipient-7",
        },
        {
          externalRef: "welcome",
          channel: "ivr",
          to: { phone: PHONE },
          mergeTags: {},
        },
      ]);
    });

    it("keeps the record of each channel apart under one ref", async () => {
      const { fake, client } = setupChannels();

      await client.send(WELCOME_SMS);
      await client.send(WELCOME_WHATSAPP);
      // The IVR record lists no tag, so the WhatsApp tag set is refused there.
      const error = await failure(
        client.send({ ...WELCOME_IVR, mergeTags: { firstName: "Ada" } }),
      );

      expectFailure(error, "invalid", 400);
      expect(error.serverMessage).toBe(
        "fake transport: merge tags differ from welcome/ivr: missing none; unexpected firstName",
      );
      expect(fake.sent.map((entry) => entry.channel)).toEqual([
        "sms",
        "whatsapp",
      ]);
    });

    it("finds a WhatsApp record by nudge id, and none on IVR", async () => {
      const { fake, client } = setupChannels();

      await client.send({
        nudgeId: WELCOME_ID,
        channel: "whatsapp",
        to: { phone: PHONE },
        mergeTags: { firstName: "Ada" },
      });
      const error = await failure(
        client.send({
          nudgeId: WELCOME_ID,
          channel: "ivr",
          to: { phone: PHONE },
          mergeTags: {},
        }),
      );

      expect(Object.keys(sentAt(fake, 0))).toEqual([
        "nudgeId",
        "channel",
        "to",
        "mergeTags",
      ]);
      expectFailure(error, "not-found", 400);
      expect(error.nudgeErrCode).toBe(112);
    });

    it("answers not-found for a channel the catalogue has no record on", async () => {
      const { fake, client } = setup();

      for (const input of [WELCOME_WHATSAPP, WELCOME_IVR]) {
        // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
        const error = await failure(client.send(input));
        expectFailure(error, "not-found", 400);
        expect(error.nudgeErrCode).toBe(139);
        expect(error.serverMessage).toBe(NOT_FOUND);
      }
      expect(fake.sent).toEqual([]);
    });

    it("sends every time: these channels replay nothing", async () => {
      const { fake, client } = setupChannels();

      const first = await client.send(WELCOME_WHATSAPP);
      const second = await client.send(WELCOME_WHATSAPP);

      expect(first.notificationLogId).toBe(placeholderId(1));
      expect(second.notificationLogId).toBe(placeholderId(2));
      expect(fake.sent).toHaveLength(2);
    });

    it("says a failed send on them cannot be repeated", async () => {
      const fake = createFakeTransport({
        templates: CHANNELS,
        intercept: () => ({ status: 500, headers: new Headers(), body: null }),
      });
      const client = createNudgeClient({ apiKey: API_KEY, transport: fake });

      for (const input of [WELCOME_WHATSAPP, WELCOME_IVR]) {
        // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
        const error = await failure(client.send(input));
        expectFailure(error, "server", 500);
        expect(error.transient).toBe(true);
        expect(error.retryable).toBe(false);
      }
    });

    it("refuses a push send before any request", async () => {
      const { fake, client } = setupChannels();

      const error = await failure(
        client.send({
          externalRef: "welcome",
          channel: "push",
          to: {},
          mergeTags: {},
        } as unknown as SendInput),
      );

      expectFailure(error, "invalid", null);
      expect(fake.requests).toEqual([]);
    });

    it("serves an empty tag value on IVR, which only WhatsApp fails", async () => {
      const fake = createFakeTransport({
        templates: [
          { externalRef: "welcome", channel: "ivr", mergeTags: ["firstName"] },
        ],
      });
      const client = createNudgeClient({ apiKey: API_KEY, transport: fake });

      await client.send({ ...WELCOME_IVR, mergeTags: { firstName: "" } });

      expect(sentAt(fake, 0).mergeTags).toEqual({ firstName: "" });
    });

    it("issues no code on them", async () => {
      const { fake } = setupChannels();
      const wire = {
        ...WIRE_PHONE,
        channel: 2,
        generateOtp: true,
      };

      const response = await fake.request({
        operation: "otp.send",
        method: "POST",
        path: "v2/Nudge/Send",
        body: wire,
      });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        Error: "fake transport: unreadable otp.send body",
      });
      expect(fake.otps).toEqual([]);
    });
  });

  describe("e-mail extras", () => {
    const PDF = {
      fileName: "fixture.pdf",
      mimeType: "application/pdf",
      content: BYTES,
    } as const;
    const COLLECTIONS: SendCollections = {
      items: [{ name: "Tea", price: "" }, { name: "Milk" }],
      empty: [],
    };
    const EXTRAS = {
      cc: ["recipient-2@example.com", "recipient-3@example.com"],
      bcc: ["recipient-4@example.com"],
      attachments: [PDF],
      collections: COLLECTIONS,
    };

    it("reads cc, bcc, attachments and collections back from the wire", async () => {
      const { fake, client } = setup();

      await client.send({
        ...RECEIPT_EMAIL,
        ...EXTRAS,
        idempotencyKey: "key-1",
        recipientId: "recipient-7",
      });

      const entry = sentAt(fake, 0);
      expect(entry).toStrictEqual({
        externalRef: "receipt",
        channel: "email",
        to: { email: EMAIL },
        mergeTags: {},
        ...EXTRAS,
        idempotencyKey: "key-1",
        recipientId: "recipient-7",
      });
      expect(Object.keys(entry)).toEqual([
        "externalRef",
        "channel",
        "to",
        "mergeTags",
        "cc",
        "bcc",
        "attachments",
        "collections",
        "idempotencyKey",
        "recipientId",
      ]);
    });

    it("decodes an attachment to the bytes that were given", async () => {
      const { fake, client } = setup();
      const content = Uint8Array.from(
        { length: 1000 },
        (_, i) => (i * 7) % 256,
      );

      await client.send({
        ...RECEIPT_EMAIL,
        attachments: [{ ...PDF, content }],
      });

      const entry = sentAt(fake, 0);
      if (entry.channel !== "email") throw new Error("not an e-mail send");
      const [read] = entry.attachments ?? [];
      expect(read?.content).toBeInstanceOf(Uint8Array);
      expect(read?.content).toStrictEqual(content);
    });

    it("adds no key for an extra that was not given, or was empty", async () => {
      const { fake, client } = setup();

      await client.send({ ...RECEIPT_EMAIL, cc: [], bcc: [], collections: {} });
      await client.send({ ...RECEIPT_EMAIL, bcc: ["recipient-4@example.com"] });

      expect(Object.keys(sentAt(fake, 0))).toEqual([
        "externalRef",
        "channel",
        "to",
        "mergeTags",
      ]);
      expect(Object.keys(sentAt(fake, 1))).toEqual([
        "externalRef",
        "channel",
        "to",
        "mergeTags",
        "bcc",
      ]);
    });

    it("reads an empty collection list as absent, on any channel", async () => {
      const fake = createFakeTransport({ templates: TEMPLATES });

      const email = await fake.request(
        directSend({ ...WIRE_RECEIPT, collections: [] }),
      );
      const sms = await fake.request(
        directSend({ ...WIRE_PHONE, channel: 1, collections: [] }),
      );

      expect(email.status).toBe(200);
      expect(sms.status).toBe(200);
      expect(fake.sent.map((entry) => Object.keys(entry))).toEqual([
        ["externalRef", "channel", "to", "mergeTags"],
        ["externalRef", "channel", "to", "mergeTags"],
      ]);
    });

    it("reads a null extra on the wire as absent", async () => {
      const fake = createFakeTransport({ templates: TEMPLATES });

      const response = await fake.request(
        directSend({
          ...WIRE_RECEIPT,
          emailCc: null,
          emailBcc: null,
          emailAttachments: null,
          collections: null,
        }),
      );

      expect(response.status).toBe(200);
      expect(Object.keys(sentAt(fake, 0))).toEqual([
        "externalRef",
        "channel",
        "to",
        "mergeTags",
      ]);
    });

    it("does not compare collections with the template's tags", async () => {
      const { fake, client } = setup();

      await client.send({
        ...WELCOME_EMAIL,
        collections: { items: [{ unlisted: "x" }] },
      });

      expect(fake.sent).toHaveLength(1);
    });
  });

  describe("idempotency", () => {
    it("replays a repeated key with the first log id and records it once", async () => {
      const { fake, client } = setup();
      const input: SendInput = {
        ...WELCOME_EMAIL,
        idempotencyKey: "key-1",
      };

      const first = await client.send(input);
      const second = await client.send(input);
      expect(first.notificationLogId).toBe(placeholderId(1));
      expect(second).toEqual(first);
      expect(fake.sent).toHaveLength(1);

      const otherRecipient = await client.send({
        ...input,
        to: { email: "recipient-2@example.com" },
      });
      expect(otherRecipient).toEqual(first);
      expect(fake.sent).toHaveLength(1);
      expect(sentAt(fake, 0).to).toStrictEqual({ email: EMAIL });

      const next = await client.send({
        ...input,
        idempotencyKey: "key-2",
      });
      expect(next.notificationLogId).toBe(placeholderId(2));
      expect(fake.sent).toHaveLength(2);

      const unknownRef = await failure(
        client.send({ ...input, externalRef: "missing" }),
      );
      expectFailure(unknownRef, "not-found", 400);

      const direct = createFakeTransport({ templates: TEMPLATES });
      const wire = { ...WIRE_RECEIPT, idempotencyKey: "key-1" };
      const firstWire = await direct.request(directSend(wire));
      const secondWire = await direct.request(directSend(wire));
      expect(secondWire.status).toBe(200);
      expect(secondWire.body).toStrictEqual(firstWire.body);
      expect(direct.sent).toHaveLength(1);
    });

    it("remembers only keys of accepted sends", async () => {
      const { fake, client } = setup();

      const unknownRef = await failure(
        client.send({
          ...WELCOME_EMAIL,
          externalRef: "missing",
          idempotencyKey: "key-1",
        }),
      );
      expectFailure(unknownRef, "not-found", 400);
      const wrongTags = await failure(
        client.send({
          ...WELCOME_EMAIL,
          mergeTags: {},
          idempotencyKey: "key-1",
        }),
      );
      expectFailure(wrongTags, "invalid", 400);
      expect(fake.sent).toEqual([]);

      const accepted = await client.send({
        ...WELCOME_EMAIL,
        idempotencyKey: "key-1",
      });
      expect(accepted.notificationLogId).toBe(placeholderId(1));
      expect(fake.sent).toHaveLength(1);
    });
  });

  describe("ids", () => {
    it("numbers log ids from 1 per fake", async () => {
      const first = setup();
      const second = setup();

      const a1 = await first.client.send(WELCOME_EMAIL);
      const a2 = await first.client.send(WELCOME_SMS);
      const b1 = await second.client.send(RECEIPT_EMAIL);

      expect(a1.notificationLogId).toBe(placeholderId(1));
      expect(a2.notificationLogId).toBe(placeholderId(2));
      expect(b1.notificationLogId).toBe(placeholderId(1));
      expect(a1.notificationLogId).toBe("00000000-0000-4000-8000-000000000001");
    });

    it("answers Nudge's flattened success body", async () => {
      const fake = createFakeTransport({ templates: TEMPLATES });

      const response = await fake.request(directSend(WIRE_RECEIPT));

      expect(response.status).toBe(200);
      expect(response.headers).toBeInstanceOf(Headers);
      expect(response.body).toStrictEqual({
        HasErrors: false,
        Code: 200,
        NotificationLogId: placeholderId(1),
      });
      expect(classifyResponse("send", response)).toBeNull();
    });
  });

  describe("other requests", () => {
    it("records every request, intercepted or not", async () => {
      const seen: string[] = [];
      const { fake, client } = setup((request) => {
        seen.push(request.operation);
        return request.operation === "lists.list"
          ? { status: 200, headers: new Headers(), body: { data: [] } }
          : undefined;
      });
      const listRequest: NudgeRequest = {
        operation: "lists.list",
        method: "GET",
        path: "v1/Lists",
      };

      const listed = await fake.request(listRequest);
      await client.send(WELCOME_EMAIL);

      expect(listed.status).toBe(200);
      expect(listed.body).toStrictEqual({ data: [] });
      expect(seen).toEqual(["lists.list", "send"]);
      expect(fake.requests).toHaveLength(2);
      expect(fake.requests.at(0)).toBe(listRequest);
      expect(fake.requests.at(1)).toMatchObject({
        operation: "send",
        method: "POST",
        path: "v2/Nudge/Send",
      });
      expect(fake.sent).toHaveLength(1);
    });

    it("returns an intercepted response through the client's classification", async () => {
      const answers: NudgeResponse[] = [
        { status: 429, headers: new Headers(), body: null },
        { status: 500, headers: new Headers(), body: null },
      ];
      const { fake, client } = setup(() => answers.shift());

      const limited = await failure(client.send(WELCOME_EMAIL));
      expectFailure(limited, "rate-limited", 429);
      expect(limited.retryable).toBe(true);
      expect(limited.retryAfterSeconds).toBeNull();

      const broken = await failure(client.send(WELCOME_EMAIL));
      expectFailure(broken, "server", 500);
      // The send carried no idempotency key, so a repeat could send twice.
      expect(broken.transient).toBe(true);
      expect(broken.retryable).toBe(false);

      const accepted = await client.send(WELCOME_EMAIL);
      expect(accepted.notificationLogId).toBe(placeholderId(1));
      expect(fake.sent).toHaveLength(1);
      expect(fake.requests).toHaveLength(3);
    });

    it("falls through when intercept returns undefined", async () => {
      const intercept = vi.fn<NonNullable<FakeTransportOptions["intercept"]>>(
        () => undefined,
      );
      const { fake, client } = setup(intercept);

      const result = await client.send(WELCOME_EMAIL);

      expect(result.notificationLogId).toBe(placeholderId(1));
      expect(intercept).toHaveBeenCalledTimes(1);
      expect(intercept.mock.calls.at(0)?.[0]).toBe(fake.requests.at(0));
      expect(fake.sent).toHaveLength(1);
    });

    it("turns a throw from intercept into network", async () => {
      const boom = new Error("socket hang up");
      const { fake, client } = setup(() => {
        throw boom;
      });

      const error = await failure(client.send(WELCOME_EMAIL));

      expectFailure(error, "network", null);
      expect(error.cause).toBe(boom);
      expect(error.retryable).toBe(false);
      expect(fake.requests).toHaveLength(1);
      expect(fake.sent).toEqual([]);
    });

    it("answers invalid for an operation with no scripted response", async () => {
      const { fake, client } = setup();

      const error = await failure(
        client.stats.list({ channel: "email", timeZone: "Etc/UTC" }),
      );

      expectFailure(error, "invalid", 400, "stats.list");
      expect(error.serverMessage).toBe(
        "fake transport: no response scripted for stats.list",
      );
      expect(fake.requests).toHaveLength(1);
      expect(fake.sent).toEqual([]);
    });

    it("answers 400 for an unreadable send body", async () => {
      const fake = createFakeTransport({ templates: TEMPLATES });

      const response = await fake.request(directSend({}));

      expect(response.status).toBe(400);
      expect(response.headers).toBeInstanceOf(Headers);
      expect(response.body).toStrictEqual({
        HasErrors: true,
        Code: 400,
        Error: UNREADABLE,
      });
      expect(fake.sent).toEqual([]);
      expect(fake.requests).toHaveLength(1);
    });
  });

  describe("unreadable send bodies", () => {
    const CASES: readonly (readonly [string, unknown])[] = [
      ["no body", undefined],
      ["a null body", null],
      ["a text body", "not json"],
      ["a list body", []],
      ["a channel given by name", { ...WIRE_RECEIPT, channel: "email" }],
      // Push has no address and is not a send channel; 5 carries preferences only.
      ...[3, 5, 8, -1].map((channel): readonly [string, unknown] => [
        `channel code ${channel} with a phone`,
        { ...WIRE_RECEIPT, channel, toPhoneNumber: PHONE },
      ]),
      ...[2, 4].map((channel): readonly [string, unknown] => [
        `channel code ${channel} with only an e-mail`,
        { ...WIRE_RECEIPT, channel },
      ]),
      ...[2, 4].map((channel): readonly [string, unknown] => [
        `channel code ${channel} with an idempotency key`,
        { ...WIRE_PHONE, channel, idempotencyKey: "key-1" },
      ]),
      ...[1, 2, 4].flatMap(
        (channel): readonly (readonly [string, unknown])[] => [
          [
            `channel code ${channel} with a cc`,
            { ...WIRE_PHONE, channel, emailCc: "recipient-2@example.com" },
          ],
          [
            `channel code ${channel} with attachments`,
            { ...WIRE_PHONE, channel, emailAttachments: [WIRE_PDF] },
          ],
          [
            `channel code ${channel} with collections`,
            {
              ...WIRE_PHONE,
              channel,
              collections: [{ name: "items", rows: [] }],
            },
          ],
        ],
      ),
      ["a cc that is a list", { ...WIRE_RECEIPT, emailCc: [EMAIL] }],
      ["a numeric bcc", { ...WIRE_RECEIPT, emailBcc: 5 }],
      // White space as Nudge counts it, which trim does not remove.
      [
        "a cc entry that is a next-line control",
        { ...WIRE_RECEIPT, emailCc: "recipient-2@example.com,\u0085" },
      ],
      [
        "a bcc that is a separator control",
        { ...WIRE_RECEIPT, emailBcc: "\u001c" },
      ],
      [
        "attachments that are no list",
        { ...WIRE_RECEIPT, emailAttachments: WIRE_PDF },
      ],
      ["an empty attachment list", { ...WIRE_RECEIPT, emailAttachments: [] }],
      [
        "an attachment without a file name",
        {
          ...WIRE_RECEIPT,
          emailAttachments: [{ ...WIRE_PDF, fileName: undefined }],
        },
      ],
      [
        "an attachment of a type Nudge does not allow",
        {
          ...WIRE_RECEIPT,
          emailAttachments: [{ ...WIRE_PDF, mimeType: "text/plain" }],
        },
      ],
      [
        "an attachment whose content is not base64",
        {
          ...WIRE_RECEIPT,
          emailAttachments: [{ ...WIRE_PDF, content: "not base64!" }],
        },
      ],
      [
        "an attachment with no content",
        { ...WIRE_RECEIPT, emailAttachments: [{ ...WIRE_PDF, content: "" }] },
      ],
      [
        "collections that are a record",
        { ...WIRE_RECEIPT, collections: { items: [] } },
      ],
      [
        "a collection without a name",
        { ...WIRE_RECEIPT, collections: [{ rows: [] }] },
      ],
      [
        "a collection without rows",
        { ...WIRE_RECEIPT, collections: [{ name: "items" }] },
      ],
      [
        "a collection row without a tag list",
        { ...WIRE_RECEIPT, collections: [{ name: "items", rows: [{}] }] },
      ],
      [
        "a collection named twice",
        {
          ...WIRE_RECEIPT,
          collections: [
            { name: "items", rows: [] },
            { name: "items", rows: [] },
          ],
        },
      ],
      [
        "collection names that differ only in case",
        {
          ...WIRE_RECEIPT,
          collections: [
            { name: "items", rows: [] },
            { name: "ITEMS", rows: [] },
          ],
        },
      ],
      // What Nudge itself refuses or fails, and the SDK never sends.
      [
        "four cc addresses",
        {
          ...WIRE_RECEIPT,
          emailCc: [2, 3, 4, 5]
            .map((n) => `recipient-${n}@example.com`)
            .join(","),
        },
      ],
      [
        "four bcc addresses",
        {
          ...WIRE_RECEIPT,
          emailBcc: [2, 3, 4, 5]
            .map((n) => `recipient-${n}@example.com`)
            .join(","),
        },
      ],
      [
        "an attachment whose file name has no dot",
        {
          ...WIRE_RECEIPT,
          emailAttachments: [{ ...WIRE_PDF, fileName: "fixture" }],
        },
      ],
      [
        "a blank tag value on WhatsApp",
        {
          ...WIRE_PHONE,
          channel: 2,
          mergeTags: [{ tagName: "firstName", tagValue: " " }],
        },
      ],
      [
        "a next-line tag value on WhatsApp",
        {
          ...WIRE_PHONE,
          channel: 2,
          mergeTags: [{ tagName: "firstName", tagValue: "\u0085" }],
        },
      ],
      ["a missing ref", { channel: 0, toEmailAddress: EMAIL, mergeTags: [] }],
      ["a numeric ref", { ...WIRE_RECEIPT, nudgeExternalRef: 7 }],
      ["a ref and an id", { ...WIRE_RECEIPT, nudgeId: RECEIPT_ID }],
      ["a ref and the id 0", { ...WIRE_RECEIPT, nudgeId: 0 }],
      ["the id 0", { ...WIRE_RECEIPT_BY_ID, nudgeId: 0 }],
      ["a negative id", { ...WIRE_RECEIPT_BY_ID, nudgeId: -1 }],
      ["a fractional id", { ...WIRE_RECEIPT_BY_ID, nudgeId: 1.5 }],
      ["a text id", { ...WIRE_RECEIPT_BY_ID, nudgeId: "42" }],
      ["a null ref and a null id", { ...WIRE_RECEIPT, nudgeExternalRef: null }],
      [
        "an e-mail send with only a phone",
        { ...WIRE_RECEIPT, toEmailAddress: undefined, toPhoneNumber: PHONE },
      ],
      ["an SMS send with only an e-mail", { ...WIRE_RECEIPT, channel: 1 }],
      ["a numeric address", { ...WIRE_RECEIPT, toEmailAddress: 5 }],
      [
        "merge tags that are not a list",
        { ...WIRE_RECEIPT, mergeTags: { firstName: "Ada" } },
      ],
      [
        "a merge tag without a value",
        { ...WIRE_RECEIPT, mergeTags: [{ tagName: "firstName" }] },
      ],
      ["a numeric idempotency key", { ...WIRE_RECEIPT, idempotencyKey: 5 }],
      ["a numeric recipient id", { ...WIRE_RECEIPT, recipientId: 5 }],
    ];

    it.each(CASES)("answers 400 for %s", async (_label, body) => {
      const fake = createFakeTransport({ templates: TEMPLATES });

      const response = await fake.request(directSend(body));

      expect(response.status).toBe(400);
      expect(response.body).toStrictEqual({
        HasErrors: true,
        Code: 400,
        Error: UNREADABLE,
      });
      expect(fake.sent).toEqual([]);
    });

    it("reads a null reference as absent beside the other one", async () => {
      const fake = createFakeTransport({ templates: NUMBERED });

      const byId = await fake.request(
        directSend({ ...WIRE_RECEIPT_BY_ID, nudgeExternalRef: null }),
      );
      const byRef = await fake.request(
        directSend({ ...WIRE_RECEIPT, nudgeId: null }),
      );

      expect(byId.status).toBe(200);
      expect(byRef.status).toBe(200);
      expect(Object.keys(sentAt(fake, 0))).toContain("nudgeId");
      expect(Object.keys(sentAt(fake, 0))).not.toContain("externalRef");
      expect(Object.keys(sentAt(fake, 1))).toContain("externalRef");
      expect(Object.keys(sentAt(fake, 1))).not.toContain("nudgeId");
    });

    it("reads a null optional field as absent", async () => {
      const fake = createFakeTransport({ templates: TEMPLATES });

      const response = await fake.request(
        directSend({
          ...WIRE_RECEIPT,
          idempotencyKey: null,
          recipientId: null,
        }),
      );

      expect(response.status).toBe(200);
      expect(Object.keys(sentAt(fake, 0))).toEqual([
        "externalRef",
        "channel",
        "to",
        "mergeTags",
      ]);
    });
  });

  describe("otp", () => {
    const LOGIN_ID = 43;
    const OTP_TEMPLATES = [
      {
        externalRef: "login",
        channel: "sms",
        mergeTags: ["OTP"],
        nudgeId: LOGIN_ID,
      },
      {
        externalRef: "login",
        channel: "email",
        mergeTags: ["firstName", "otp"],
      },
      { externalRef: "receipt", channel: "email", mergeTags: [] },
    ] as const satisfies readonly FakeTemplate[];
    const LOGIN_SMS: OtpSendInput = {
      externalRef: "login",
      channel: "sms",
      to: { phone: PHONE },
      mergeTags: {},
    };
    const LOGIN_EMAIL: OtpSendInput = {
      externalRef: "login",
      channel: "email",
      to: { email: EMAIL },
      mergeTags: { firstName: "Ada" },
    };
    const MISSING_OTP_TAG = "Template does not contain required %OTP% tag.";

    function setupOtp() {
      const fake = createFakeTransport({ templates: OTP_TEMPLATES });
      const client = createNudgeClient({ apiKey: API_KEY, transport: fake });
      return { fake, client };
    }

    function verifyRequest(otpSessionId: number, code: number): NudgeRequest {
      return {
        operation: "otp.verify",
        method: "POST",
        path: "v1/Otp/Verify",
        body: { otpSessionId, code },
      };
    }

    it("issues sessions from 1 with the code 100000 plus the session", async () => {
      const { fake, client } = setupOtp();
      const before = fake.otps;

      const first = await client.otp.send(LOGIN_SMS);
      const second = await client.otp.send(LOGIN_EMAIL);

      expect(first).toEqual({
        accepted: true,
        notificationLogId: placeholderId(1),
        otpSessionId: 1,
        expiresAt: "2099-12-31T23:59:59.000Z",
      });
      expect(second).toMatchObject({
        notificationLogId: placeholderId(2),
        otpSessionId: 2,
      });
      expect(fake.otps).toEqual([
        { otpSessionId: 1, code: "100001" },
        { otpSessionId: 2, code: "100002" },
      ]);
      expect(fake.otps).toBe(before);
      // sent holds the accepted `send` calls only.
      expect(fake.sent).toEqual([]);
    });

    it("answers Nudge's flattened body with the session and the expiry", async () => {
      const { fake } = setupOtp();
      const response = await fake.request(otpSendRequest(LOGIN_SMS));
      expect(response.status).toBe(200);
      expect(response.body).toStrictEqual({
        HasErrors: false,
        Code: 200,
        NotificationLogId: placeholderId(1),
        OtpSessionId: 1,
        ExpiresAt: "2099-12-31T23:59:59Z",
      });
    });

    it("finds the record by nudge id and shares the log id counter with send", async () => {
      const { client } = setupOtp();
      await client.send(RECEIPT_EMAIL);
      const byId = await client.otp.send({
        nudgeId: LOGIN_ID,
        channel: "sms",
        to: { phone: PHONE },
        mergeTags: {},
      });
      expect(byId).toMatchObject({
        notificationLogId: placeholderId(2),
        otpSessionId: 1,
      });
    });

    it("answers not-found for an unknown ref or id", async () => {
      const { fake, client } = setupOtp();
      const byRef = await failure(
        client.otp.send({ ...LOGIN_SMS, externalRef: "unknown" }),
      );
      expectFailure(byRef, "not-found", 400, "otp.send");
      const byId = await failure(
        client.otp.send({
          nudgeId: 999,
          channel: "sms",
          to: { phone: PHONE },
          mergeTags: {},
        }),
      );
      expectFailure(byId, "not-found", 400, "otp.send");
      expect(byId.nudgeErrCode).toBe(112);
      expect(fake.otps).toEqual([]);
    });

    it("compares the tags without the OTP tag, which Nudge fills", async () => {
      const { fake, client } = setupOtp();
      const error = await failure(
        client.otp.send({ ...LOGIN_EMAIL, mergeTags: {} }),
      );
      expectFailure(error, "invalid", 400, "otp.send");
      expect(error.serverMessage).toBe(
        "fake transport: merge tags differ from login/email: missing firstName; unexpected none",
      );
      expect(fake.otps).toEqual([]);
    });

    it("refuses a template that does not list the OTP tag, as Nudge does", async () => {
      const { fake, client } = setupOtp();
      const error = await failure(
        client.otp.send({
          externalRef: "receipt",
          channel: "email",
          to: { email: EMAIL },
          mergeTags: {},
        }),
      );
      expectFailure(error, "invalid", 400, "otp.send");
      expect(error.nudgeErrCode).toBe(115);
      expect(error.serverMessage).toBe(MISSING_OTP_TAG);
      expect(fake.otps).toEqual([]);
    });

    it("asks a plain send for the OTP tag of the same template", async () => {
      const { client } = setupOtp();
      const send: SendInput = { ...LOGIN_SMS, mergeTags: { OTP: "123456" } };
      await expect(client.send(send)).resolves.toMatchObject({
        accepted: true,
      });
      expectFailure(await failure(client.send(LOGIN_SMS)), "invalid", 400);
    });

    it("answers the first session for a repeated key and issues no new code", async () => {
      const { fake, client } = setupOtp();
      const keyed = { ...LOGIN_SMS, idempotencyKey: placeholderId(7) };

      const first = await client.otp.send(keyed);
      const replayed = await client.otp.send(keyed);
      const fresh = await client.otp.send({
        ...keyed,
        idempotencyKey: placeholderId(8),
      });

      expect(replayed).toEqual(first);
      expect(fresh).toMatchObject({
        notificationLogId: placeholderId(2),
        otpSessionId: 2,
      });
      expect(fake.otps).toHaveLength(2);
      expect(fake.requests).toHaveLength(3);
    });

    it("shares the keys with send: a replay of a plain send has no session", async () => {
      const { fake, client } = setupOtp();
      const key = placeholderId(7);
      await client.send({ ...RECEIPT_EMAIL, idempotencyKey: key });
      const error = await failure(
        client.otp.send({ ...LOGIN_SMS, idempotencyKey: key }),
      );
      expectFailure(error, "server", 200, "otp.send");
      expect(fake.otps).toEqual([]);
    });

    it("answers 400 for an unreadable OTP send body", async () => {
      const { fake } = setupOtp();
      const wire = otpSendRequest(LOGIN_SMS).body as Record<string, unknown>;
      for (const body of [
        undefined,
        { ...wire, generateOtp: false },
        { ...wire, generateOtp: undefined },
        { ...wire, expirySeconds: "60" },
        { ...wire, otpLength: 1.5 },
        { ...wire, channel: 2 },
      ]) {
        // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
        const response = await fake.request({
          ...otpSendRequest(LOGIN_SMS),
          body,
        });
        expect(response.status).toBe(400);
        expect(response.body).toMatchObject({
          Error: "fake transport: unreadable otp.send body",
        });
      }
      expect(fake.otps).toEqual([]);
    });

    it("checks a code in Nudge's order", async () => {
      const { fake, client } = setupOtp();
      const { otpSessionId } = await client.otp.send(LOGIN_SMS);
      const wrong = () => client.otp.verify({ otpSessionId, code: "999999" });

      await expect(
        client.otp.verify({ otpSessionId: 99, code: "100001" }),
      ).resolves.toEqual({
        verified: false,
        reason: "unknown-session",
        attemptsLeft: 0,
      });

      // The session takes 5 wrong guesses: attemptsLeft counts down to 0.
      for (const attemptsLeft of [4, 3, 2, 1, 0]) {
        // biome-ignore lint/performance/noAwaitInLoops: the guesses are made in turn
        expect(await wrong()).toEqual({
          verified: false,
          reason: "wrong-code",
          attemptsLeft,
        });
      }
      const blocked = { verified: false, reason: "blocked", attemptsLeft: 0 };
      expect(await wrong()).toEqual(blocked);
      // Blocked comes before the comparison: the right code is too late.
      await expect(
        client.otp.verify({ otpSessionId, code: "100001" }),
      ).resolves.toEqual(blocked);
      expect(fake.otps).toEqual([{ otpSessionId: 1, code: "100001" }]);
    });

    it("blocks the right code that comes after 5 wrong guesses", async () => {
      const { fake, client } = setupOtp();
      const { otpSessionId } = await client.otp.send(LOGIN_SMS);
      for (let guess = 0; guess < 5; guess += 1) {
        // biome-ignore lint/performance/noAwaitInLoops: the guesses are made in turn
        await client.otp.verify({ otpSessionId, code: "999999" });
      }
      await expect(
        client.otp.verify({ otpSessionId, code: "100001" }),
      ).resolves.toEqual({
        verified: false,
        reason: "blocked",
        attemptsLeft: 0,
      });
      expect(
        (await fake.request(verifyRequest(otpSessionId, 100_001))).body,
      ).toStrictEqual({
        HasErrors: false,
        Code: 200,
        Status: "Blocked",
        Reason: "Invalid Attempts Exceeded",
        RemainingAttempts: 0,
      });
    });

    it("accepts the right code on the fifth guess, then answers expired", async () => {
      const { client } = setupOtp();
      const { otpSessionId } = await client.otp.send(LOGIN_SMS);
      for (let guess = 0; guess < 4; guess += 1) {
        // biome-ignore lint/performance/noAwaitInLoops: the guesses are made in turn
        await client.otp.verify({ otpSessionId, code: "999999" });
      }
      await expect(
        client.otp.verify({ otpSessionId, code: "100001" }),
      ).resolves.toEqual({ verified: true });
      // Used comes before blocked and before the comparison.
      await expect(
        client.otp.verify({ otpSessionId, code: "999999" }),
      ).resolves.toEqual({
        verified: false,
        reason: "expired",
        attemptsLeft: 0,
      });
    });

    it("answers Nudge's flattened bodies for a check", async () => {
      const { fake, client } = setupOtp();
      await client.otp.send(LOGIN_SMS);
      const body = async (session: number, code: number) =>
        (await fake.request(verifyRequest(session, code))).body;

      expect(await body(2, 100_001)).toStrictEqual({
        HasErrors: false,
        Code: 200,
        Status: "Failed",
        Reason: "Invalid OtpSessionId",
        RemainingAttempts: 0,
      });
      expect(await body(1, 5)).toStrictEqual({
        HasErrors: false,
        Code: 200,
        Status: "Failed",
        Reason: "Not matched",
        RemainingAttempts: 4,
      });
      expect(await body(1, 100_001)).toStrictEqual({
        HasErrors: false,
        Code: 200,
        Status: "Verified",
        Reason: "Matched",
        RemainingAttempts: 4,
      });
      expect(await body(1, 100_001)).toStrictEqual({
        HasErrors: false,
        Code: 200,
        Status: "Expired",
        Reason: "Otp Expired",
        RemainingAttempts: 4,
      });
    });

    it("answers 400 for a check Nudge would refuse or cannot read", async () => {
      const { fake } = setupOtp();
      const cases: [unknown, string][] = [
        [{ otpSessionId: 0, code: 100_001 }, "Invalid otp session id"],
        [{ code: 100_001 }, "Invalid otp session id"],
        [{ otpSessionId: 1, code: 0 }, "Invalid otp code"],
        [{ otpSessionId: 1 }, "Invalid otp code"],
        [
          { otpSessionId: "1", code: 100_001 },
          "fake transport: unreadable otp.verify body",
        ],
        [
          { otpSessionId: 1, code: "100001" },
          "fake transport: unreadable otp.verify body",
        ],
        [undefined, "fake transport: unreadable otp.verify body"],
      ];
      for (const [body, text] of cases) {
        // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
        const response = await fake.request({ ...verifyRequest(1, 1), body });
        expect(response.status).toBe(400);
        expect(response.body).toStrictEqual({
          HasErrors: true,
          Code: 400,
          Error: text,
        });
      }
    });

    it("lets intercept answer either operation first", async () => {
      const intercept = (request: NudgeRequest) =>
        request.operation.startsWith("otp.")
          ? { status: 429, headers: new Headers(), body: null }
          : undefined;
      const fake = createFakeTransport({ templates: OTP_TEMPLATES, intercept });
      const client = createNudgeClient({ apiKey: API_KEY, transport: fake });
      expectFailure(
        await failure(client.otp.send(LOGIN_SMS)),
        "rate-limited",
        429,
        "otp.send",
      );
      expectFailure(
        await failure(client.otp.verify({ otpSessionId: 1, code: "100001" })),
        "rate-limited",
        429,
        "otp.verify",
      );
      expect(fake.otps).toEqual([]);
    });
  });

  describe("direct sends", () => {
    const SENDER = "sender@example.com";
    const UNREADABLE_DIRECT = "fake transport: unreadable send.direct body";
    const TAGS = { firstName: "Ada" };
    const WIRE_TAGS = [{ tagName: "firstName", tagValue: "Ada" }];
    const EMAIL_TEMPLATE: DirectSendInput = {
      channel: "email",
      to: { email: EMAIL },
      content: { templateId: 7 },
      mergeTags: TAGS,
    };
    const EMAIL_INLINE: DirectSendInput = {
      channel: "email",
      to: { email: EMAIL },
      content: { subject: "Welcome", html: "<p>Hello %firstName%</p>" },
      mergeTags: TAGS,
      from: { email: SENDER, name: "Fixture Sender" },
      replyTo: "replies@example.com",
      recipientId: "fixture-recipient",
      cc: ["recipient-2@example.com"],
      bcc: ["recipient-3@example.com"],
      attachments: [
        {
          fileName: "fixture.pdf",
          mimeType: "application/pdf",
          content: BYTES,
        },
      ],
    };
    const SMS_TEMPLATE: DirectSendInput = {
      channel: "sms",
      to: { phone: PHONE },
      content: { templateId: 7 },
      mergeTags: TAGS,
      from: { phone: "+15550100002" },
    };
    const SMS_TEXT: DirectSendInput = {
      channel: "sms",
      to: { phone: PHONE },
      content: { text: "Fixture text" },
    };
    const WHATSAPP: DirectSendInput = {
      channel: "whatsapp",
      to: { phone: PHONE },
      content: { templateId: 7 },
      mergeTags: TAGS,
      recipientId: "fixture-recipient",
    };
    const EVERY_FORM = [
      EMAIL_TEMPLATE,
      EMAIL_INLINE,
      SMS_TEMPLATE,
      SMS_TEXT,
      WHATSAPP,
    ];
    const WIRE_EMAIL = {
      channel: 0,
      templateId: 7,
      toEmailAddress: EMAIL,
      mergeTags: WIRE_TAGS,
    };
    const WIRE_INLINE = {
      channel: 0,
      template: { subject: "Welcome", bodyHtml: "<p>Hello</p>" },
      toEmailAddress: EMAIL,
      mergeTags: [],
    };
    const WIRE_SMS = {
      channel: 1,
      templateId: 7,
      toPhoneNumber: PHONE,
      mergeTags: WIRE_TAGS,
    };
    const WIRE_TEXT = {
      channel: 1,
      template: { bodyPlain: "Fixture text" },
      toPhoneNumber: PHONE,
      mergeTags: [],
    };
    const WIRE_WHATSAPP = { ...WIRE_SMS, channel: 2 };

    function direct(body?: unknown): NudgeRequest {
      return {
        operation: "send.direct",
        method: "POST",
        path: "v2/Nudge/Send",
        body,
      };
    }

    it("accepts every form the SDK can build, with no catalogue", async () => {
      const fake = createFakeTransport({ templates: [] });
      const client = createNudgeClient({ apiKey: API_KEY, transport: fake });
      for (const [index, input] of EVERY_FORM.entries()) {
        // biome-ignore lint/performance/noAwaitInLoops: the log ids count in call order
        expect(await client.sendDirect(input)).toStrictEqual({
          accepted: true,
          notificationLogId: placeholderId(index + 1),
          fanOut: [],
        });
      }
      expect(fake.requests).toHaveLength(EVERY_FORM.length);
      expect(fake.requests.map((request) => request.operation)).toEqual(
        EVERY_FORM.map(() => "send.direct"),
      );
    });

    it("accepts a sender or a reply address alone, and a template id of any size", async () => {
      const { client } = setup();
      for (const input of [
        { ...EMAIL_TEMPLATE, from: { email: SENDER } },
        { ...EMAIL_TEMPLATE, replyTo: SENDER },
        { ...EMAIL_TEMPLATE, content: { templateId: Number.MAX_SAFE_INTEGER } },
        { ...EMAIL_TEMPLATE, mergeTags: { firstName: "" } },
      ] satisfies DirectSendInput[]) {
        // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
        await expect(client.sendDirect(input)).resolves.toMatchObject({
          accepted: true,
        });
      }
    });

    it("keeps direct sends out of sent, which lists sends by nudge", async () => {
      const { fake, client } = setup();
      await client.sendDirect(EMAIL_TEMPLATE);
      await client.send(WELCOME_EMAIL);
      expect(fake.sent).toEqual([WELCOME_EMAIL]);
      expect(fake.requests).toHaveLength(2);
      expect(fake.requests.at(0)).toMatchObject({
        operation: "send.direct",
        body: WIRE_EMAIL,
      });
    });

    it("shares the log id counter with send and otp.send", async () => {
      const fake = createFakeTransport({
        templates: [
          ...TEMPLATES,
          { externalRef: "login-code", channel: "sms", mergeTags: ["OTP"] },
        ],
      });
      const client = createNudgeClient({ apiKey: API_KEY, transport: fake });
      const first = await client.send(WELCOME_EMAIL);
      const second = await client.sendDirect(SMS_TEXT);
      const third = await client.otp.send({
        externalRef: "login-code",
        channel: "sms",
        to: { phone: PHONE },
        mergeTags: {},
      });
      const fourth = await client.sendDirect(WHATSAPP);
      expect(
        [first, second, third, fourth].map(
          (result) => result.notificationLogId,
        ),
      ).toEqual([1, 2, 3, 4].map((n) => placeholderId(n)));
    });

    it("sends every time: Nudge keeps no key for a direct send", async () => {
      const { fake, client } = setup();
      const first = await client.sendDirect(EMAIL_TEMPLATE);
      const second = await client.sendDirect(EMAIL_TEMPLATE);
      expect(first.notificationLogId).toBe(placeholderId(1));
      expect(second.notificationLogId).toBe(placeholderId(2));
      expect(fake.requests).toHaveLength(2);
    });

    it("answers Nudge's flattened body, with the session of 0 of a direct SMS", async () => {
      const fake = createFakeTransport({ templates: [] });
      const email = await fake.request(direct(WIRE_EMAIL));
      expect(email.status).toBe(200);
      expect(email.headers).toBeInstanceOf(Headers);
      expect(email.body).toStrictEqual({
        HasErrors: false,
        Code: 200,
        NotificationLogId: placeholderId(1),
      });
      const sms = await fake.request(direct(WIRE_TEXT));
      expect(sms.body).toStrictEqual({
        HasErrors: false,
        Code: 200,
        NotificationLogId: placeholderId(2),
        OtpSessionId: 0,
      });
      const whatsapp = await fake.request(direct(WIRE_WHATSAPP));
      expect(whatsapp.body).toStrictEqual({
        HasErrors: false,
        Code: 200,
        NotificationLogId: placeholderId(3),
      });
      for (const response of [email, sms, whatsapp]) {
        expect(classifyResponse("send.direct", response)).toBeNull();
      }
    });

    it("accepts the body of every request the builder makes", async () => {
      const fake = createFakeTransport({ templates: [] });
      for (const input of EVERY_FORM) {
        // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
        const response = await fake.request(directSendRequest(input));
        expect(response.status, input.channel).toBe(200);
      }
    });

    it("reads a null optional field as absent", async () => {
      const fake = createFakeTransport({ templates: [] });
      const absent = {
        nudgeId: null,
        nudgeExternalRef: null,
        multiChannel: null,
        idempotencyKey: null,
        collections: null,
        generateOtp: null,
        recipientId: null,
        senderEmail: null,
        senderName: null,
        senderNumber: null,
        replyTo: null,
        emailCc: null,
        emailBcc: null,
        emailAttachments: null,
      };
      for (const body of [
        { ...absent, ...WIRE_EMAIL, template: null },
        { ...absent, ...WIRE_INLINE, templateId: null },
        { ...absent, ...WIRE_TEXT, templateId: null },
        { ...absent, ...WIRE_WHATSAPP, template: null },
      ]) {
        // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
        const response = await fake.request(direct(body));
        expect(response.status).toBe(200);
      }
    });

    it("lets intercept answer first, and the client classify the answer", async () => {
      const { fake, client } = setup((request) =>
        request.operation === "send.direct"
          ? { status: 500, headers: new Headers(), body: null }
          : undefined,
      );
      const error = await failure(client.sendDirect(EMAIL_TEMPLATE));
      expectFailure(error, "server", 500, "send.direct");
      expect(error.transient).toBe(true);
      expect(error.retryable).toBe(false);
      expect(fake.requests).toHaveLength(1);
      // The next log id is still the first.
      expect((await client.send(WELCOME_EMAIL)).notificationLogId).toBe(
        placeholderId(1),
      );
    });

    it("refuses bad input in the client, before any request", async () => {
      const { fake, client } = setup();
      const error = await failure(
        client.sendDirect({ ...SMS_TEXT, content: { text: "Hi %firstName%" } }),
      );
      expectFailure(error, "invalid", null, "send.direct");
      expect(fake.requests).toEqual([]);
    });

    const CASES: readonly (readonly [string, unknown])[] = [
      ["no body", undefined],
      ["a null body", null],
      ["a list body", []],
      // A direct send names no nudge and has none of what Nudge keeps for one.
      ["a nudge ref", { ...WIRE_EMAIL, nudgeExternalRef: "welcome" }],
      ["a nudge id", { ...WIRE_EMAIL, nudgeId: WELCOME_ID }],
      ["a nudge id of 0", { ...WIRE_EMAIL, nudgeId: 0 }],
      ["an idempotency key", { ...WIRE_EMAIL, idempotencyKey: "key-1" }],
      ["a channel list", { ...WIRE_EMAIL, multiChannel: [0, 1] }],
      ["collections", { ...WIRE_EMAIL, collections: [] }],
      ["a request for a code", { ...WIRE_SMS, generateOtp: true }],
      ["a refusal of a code", { ...WIRE_SMS, generateOtp: false }],
      // Nudge sends direct on e-mail, SMS and WhatsApp only.
      ["the IVR channel", { ...WIRE_SMS, channel: 4 }],
      ["the push channel", { ...WIRE_SMS, channel: 3 }],
      ["a channel given by name", { ...WIRE_EMAIL, channel: "email" }],
      ["no channel", { ...WIRE_EMAIL, channel: undefined }],
      // Exactly one content form, the one of the channel.
      ["no content", { ...WIRE_EMAIL, templateId: undefined }],
      ["both content forms", { ...WIRE_EMAIL, template: WIRE_INLINE.template }],
      ["a template id of 0", { ...WIRE_EMAIL, templateId: 0 }],
      ["a template id as text", { ...WIRE_SMS, templateId: "7" }],
      ["a fractional template id", { ...WIRE_WHATSAPP, templateId: 7.5 }],
      ["an inline template that is text", { ...WIRE_INLINE, template: "x" }],
      [
        "an inline e-mail without a subject",
        { ...WIRE_INLINE, template: { bodyHtml: "<p>Hello</p>" } },
      ],
      [
        "an inline e-mail with a blank body",
        { ...WIRE_INLINE, template: { subject: "Welcome", bodyHtml: " " } },
      ],
      [
        "an inline e-mail with a plain body",
        {
          ...WIRE_INLINE,
          template: { ...WIRE_INLINE.template, bodyPlain: "Hello" },
        },
      ],
      [
        "an inline SMS with a blank text",
        { ...WIRE_TEXT, template: { bodyPlain: "" } },
      ],
      [
        "an inline SMS with a subject",
        { ...WIRE_TEXT, template: { subject: "Welcome", bodyPlain: "x" } },
      ],
      [
        "an inline SMS with an HTML body",
        { ...WIRE_TEXT, template: { bodyHtml: "<p>x</p>", bodyPlain: "x" } },
      ],
      // Nudge fills no tag in inline SMS text, and the SDK sends it none.
      ["an inline SMS with tags", { ...WIRE_TEXT, mergeTags: WIRE_TAGS }],
      ["an inline WhatsApp message", { ...WIRE_TEXT, channel: 2 }],
      [
        "a blank WhatsApp tag value",
        {
          ...WIRE_WHATSAPP,
          mergeTags: [{ tagName: "firstName", tagValue: " " }],
        },
      ],
      [
        "a separator WhatsApp tag value",
        {
          ...WIRE_WHATSAPP,
          mergeTags: [{ tagName: "firstName", tagValue: "\u001c" }],
        },
      ],
      // The address of the channel.
      ["an e-mail without an address", { ...WIRE_EMAIL, toEmailAddress: null }],
      ["an SMS with only an e-mail", { ...WIRE_EMAIL, channel: 1 }],
      ["a WhatsApp message without a phone", { ...WIRE_EMAIL, channel: 2 }],
      ["a blank phone", { ...WIRE_SMS, toPhoneNumber: " " }],
      // White space as Nudge counts it, which trim does not remove.
      ["a next-line phone", { ...WIRE_SMS, toPhoneNumber: "\u0085" }],
      ["a separator phone", { ...WIRE_SMS, toPhoneNumber: "\u001c" }],
      // The tag list is always sent.
      ["no tag list", { ...WIRE_EMAIL, mergeTags: undefined }],
      ["a null tag list", { ...WIRE_EMAIL, mergeTags: null }],
      ["a tag record", { ...WIRE_EMAIL, mergeTags: { firstName: "Ada" } }],
      ["a recipientId that is a number", { ...WIRE_EMAIL, recipientId: 42 }],
      // Each channel's own sender, and the reply address the SDK always adds to it.
      [
        "a sender without a reply address",
        { ...WIRE_EMAIL, senderEmail: SENDER },
      ],
      [
        "a sender name without a sender",
        { ...WIRE_EMAIL, senderName: "Fixture Sender", replyTo: SENDER },
      ],
      ["a blank sender", { ...WIRE_EMAIL, senderEmail: " ", replyTo: SENDER }],
      ["a sender number on an e-mail", { ...WIRE_EMAIL, senderNumber: PHONE }],
      [
        "a sender address on an SMS",
        { ...WIRE_SMS, senderEmail: SENDER, replyTo: SENDER },
      ],
      ["a reply address on an SMS", { ...WIRE_TEXT, replyTo: SENDER }],
      [
        "a sender number that is a number",
        { ...WIRE_SMS, senderNumber: 15550100002 },
      ],
      [
        "a sender number on WhatsApp",
        { ...WIRE_WHATSAPP, senderNumber: PHONE },
      ],
      // The e-mail extras, on e-mail only.
      ["cc on an SMS", { ...WIRE_SMS, emailCc: "recipient-2@example.com" }],
      [
        "attachments on WhatsApp",
        { ...WIRE_WHATSAPP, emailAttachments: [WIRE_PDF] },
      ],
      [
        "four cc addresses",
        {
          ...WIRE_EMAIL,
          emailCc: "a@example.com,b@example.com,c@example.com,d@example.com",
        },
      ],
      ["an empty attachment list", { ...WIRE_EMAIL, emailAttachments: [] }],
    ];
    it.each(CASES)("answers 400 for %s", async (_label, body) => {
      const fake = createFakeTransport({ templates: [] });

      const response = await fake.request(direct(body));

      expect(response.status).toBe(400);
      expect(response.body).toStrictEqual({
        HasErrors: true,
        Code: 400,
        Error: UNREADABLE_DIRECT,
      });
      // A refused request uses up no log id.
      const next = await fake.request(direct(WIRE_EMAIL));
      expect(next.body).toMatchObject({ NotificationLogId: placeholderId(1) });
    });
  });

  describe("multi-channel sends", () => {
    const UNREADABLE_MULTI = "fake transport: unreadable send.multi body";
    // One ref on three channels with one tag set, and a fourth whose tags differ.
    const ALERTS = [
      { externalRef: "alert", channel: "email", mergeTags: ["firstName"] },
      { externalRef: "alert", channel: "sms", mergeTags: ["firstName"] },
      { externalRef: "alert", channel: "whatsapp", mergeTags: ["firstName"] },
      { externalRef: "alert", channel: "ivr", mergeTags: ["firstName", "pin"] },
      { externalRef: "receipt", channel: "email", mergeTags: [] },
    ] as const satisfies readonly FakeTemplate[];
    const ALERT: MultiChannelSendInput = {
      externalRef: "alert",
      channels: ["email", "sms"],
      to: { email: EMAIL, phone: PHONE },
      mergeTags: { firstName: "Ada" },
    };
    const WIRE_ALERT = {
      nudgeExternalRef: "alert",
      multiChannel: [0, 1],
      toEmailAddress: EMAIL,
      toPhoneNumber: PHONE,
      mergeTags: [{ tagName: "firstName", tagValue: "Ada" }],
    };
    const sentLeg = (channel: string, n: number) => ({
      channel,
      accepted: true,
      notificationLogId: placeholderId(n),
    });
    const multi = (body?: unknown): NudgeRequest => ({
      operation: "send.multi",
      method: "POST",
      path: "v2/Nudge/Send",
      body,
    });
    function alerts(intercept?: FakeTransportOptions["intercept"]) {
      const fake = createFakeTransport({ templates: ALERTS, intercept });
      const client = createNudgeClient({ apiKey: API_KEY, transport: fake });
      return { fake, client };
    }

    it("accepts a leg for each channel the catalogue has, in request order", async () => {
      const { fake, client } = alerts();

      const result = await client.sendMultiChannel({
        ...ALERT,
        channels: ["whatsapp", "email", "sms"],
      });

      expect(result).toStrictEqual({
        outcome: "all-accepted",
        legs: [sentLeg("whatsapp", 1), sentLeg("email", 2), sentLeg("sms", 3)],
      });
      // sent holds single sends only; the request is in requests.
      expect(fake.sent).toHaveLength(0);
      expect(fake.requests).toHaveLength(1);
      expect(fake.requests.at(0)).toMatchObject({ operation: "send.multi" });
    });

    it("answers in Nudge's shape: no flag, no log id of its own, the ref and the legs", async () => {
      const fake = createFakeTransport({ templates: ALERTS });

      const response = await fake.request(multi(WIRE_ALERT));

      expect(response.status).toBe(200);
      expect(response.body).toStrictEqual({
        HasErrors: false,
        Code: 200,
        NotificationLogId: null,
        NudgeExternalRef: "alert",
        Results: [
          { channel: 0, notificationLogId: placeholderId(1), errCode: 0 },
          { channel: 1, notificationLogId: placeholderId(2), errCode: 0 },
        ],
      });
      expect(classifyResponse("send.multi", response)).toBeNull();
    });

    it("answers a leg 139 for a channel the ref has no record on, and still 200", async () => {
      const { fake, client } = alerts();

      const result = await client.sendMultiChannel({
        externalRef: "receipt",
        channels: ["sms", "email"],
        to: { email: EMAIL, phone: PHONE },
        mergeTags: {},
      });

      expect(result).toStrictEqual({
        outcome: "partial",
        legs: [
          {
            channel: "sms",
            accepted: false,
            code: "not-found",
            nudgeErrCode: 139,
            notificationLogId: null,
          },
          sentLeg("email", 1),
        ],
      });
      const response = await fake.request(
        multi({ ...WIRE_ALERT, nudgeExternalRef: "receipt", mergeTags: [] }),
      );
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        HasErrors: false,
        Code: 200,
        Results: [
          { channel: 0, notificationLogId: placeholderId(2), errCode: 0 },
          { channel: 1, errCode: 139, errors: [NOT_FOUND] },
        ],
      });
    });

    it("answers a leg 115 for a channel whose tags differ", async () => {
      const { client } = alerts();

      const result = await client.sendMultiChannel({
        ...ALERT,
        channels: ["email", "ivr"],
      });

      expect(result).toStrictEqual({
        outcome: "partial",
        legs: [
          sentLeg("email", 1),
          {
            channel: "ivr",
            accepted: false,
            code: "invalid",
            nudgeErrCode: 115,
            notificationLogId: null,
          },
        ],
      });
    });

    it("names the tags that differ in the leg's errors", async () => {
      const fake = createFakeTransport({ templates: ALERTS });

      const response = await fake.request(
        multi({
          ...WIRE_ALERT,
          multiChannel: [4, 2],
          toEmailAddress: undefined,
        }),
      );

      expect(response.body).toMatchObject({
        Results: [
          {
            channel: 4,
            errCode: 115,
            errors: [
              "fake transport: merge tags differ from alert/ivr: missing pin; unexpected none",
            ],
          },
          { channel: 2, notificationLogId: placeholderId(1), errCode: 0 },
        ],
      });
    });

    it("answers 400 with HasErrors false when no leg is accepted, and the client throws with every leg", async () => {
      const { fake, client } = alerts();

      const error = await failure(
        client.sendMultiChannel({ ...ALERT, externalRef: "missing" }),
      );

      expectFailure(error, "not-found", 400, "send.multi");
      expect(error.nudgeErrCode).toBe(139);
      expect(error.retryable).toBe(false);
      expect(error.fanOut).toStrictEqual([
        {
          channel: "email",
          accepted: false,
          code: "not-found",
          nudgeErrCode: 139,
          notificationLogId: null,
        },
        {
          channel: "sms",
          accepted: false,
          code: "not-found",
          nudgeErrCode: 139,
          notificationLogId: null,
        },
      ]);
      const response = await fake.request(
        multi({ ...WIRE_ALERT, nudgeExternalRef: "missing" }),
      );
      expect(response.status).toBe(400);
      expect(response.body).toStrictEqual({
        HasErrors: false,
        Code: 400,
        NotificationLogId: null,
        NudgeExternalRef: "missing",
        Results: [
          { channel: 0, errCode: 139, errors: [NOT_FOUND] },
          { channel: 1, errCode: 139, errors: [NOT_FOUND] },
        ],
      });
    });

    it("compares the ref exactly", async () => {
      const { client } = alerts();
      const error = await failure(
        client.sendMultiChannel({ ...ALERT, externalRef: "ALERT" }),
      );
      expectFailure(error, "not-found", 400, "send.multi");
    });

    it("counts log ids with the other sends, and uses none for a leg it refuses", async () => {
      const { client } = alerts();

      await client.send(RECEIPT_EMAIL);
      const first = await client.sendMultiChannel({
        ...ALERT,
        channels: ["ivr", "sms"],
        to: { phone: PHONE },
      });
      const second = await client.sendMultiChannel(ALERT);

      expect(first.legs.at(1)).toStrictEqual(sentLeg("sms", 2));
      expect(second.legs).toStrictEqual([
        sentLeg("email", 3),
        sentLeg("sms", 4),
      ]);
    });

    it("replays the e-mail and SMS legs of a repeated key, and no other leg", async () => {
      const { client } = alerts();
      const keyed: MultiChannelSendInput = {
        ...ALERT,
        channels: ["email", "sms", "whatsapp"],
        idempotencyKey: "alert-1",
      };

      const first = await client.sendMultiChannel(keyed);
      const again = await client.sendMultiChannel(keyed);
      const other = await client.sendMultiChannel({
        ...keyed,
        idempotencyKey: "alert-2",
      });

      expect(first.legs).toStrictEqual([
        sentLeg("email", 1),
        sentLeg("sms", 2),
        sentLeg("whatsapp", 3),
      ]);
      // WhatsApp keeps no key: the repeat sends it again.
      expect(again.legs).toStrictEqual([
        sentLeg("email", 1),
        sentLeg("sms", 2),
        sentLeg("whatsapp", 4),
      ]);
      expect(other.legs).toStrictEqual([
        sentLeg("email", 5),
        sentLeg("sms", 6),
        sentLeg("whatsapp", 7),
      ]);
    });

    it("keeps a leg's key apart from the same key on a single send", async () => {
      const { fake, client } = alerts();
      const single: SendInput = {
        externalRef: "alert",
        channel: "email",
        to: { email: EMAIL },
        mergeTags: { firstName: "Ada" },
        idempotencyKey: "alert-1",
      };

      const multiResult = await client.sendMultiChannel({
        ...ALERT,
        idempotencyKey: "alert-1",
      });
      const alone = await client.send(single);

      // The key of a multi-channel send does not cover a single send.
      expect(multiResult.legs.at(0)).toStrictEqual(sentLeg("email", 1));
      expect(alone.notificationLogId).toBe(placeholderId(3));
      expect(fake.sent).toHaveLength(1);
    });

    it("repeats a keyed partial send leg for leg", async () => {
      const { client } = alerts();
      const keyed: MultiChannelSendInput = {
        externalRef: "receipt",
        channels: ["email", "sms"],
        to: { email: EMAIL, phone: PHONE },
        mergeTags: {},
        idempotencyKey: "receipt-1",
      };

      const first = await client.sendMultiChannel(keyed);
      const again = await client.sendMultiChannel(keyed);

      expect(first.outcome).toBe("partial");
      expect(again).toStrictEqual(first);
    });

    it("lets intercept answer first", async () => {
      const { fake, client } = alerts((request) =>
        request.operation === "send.multi"
          ? { status: 429, headers: new Headers(), body: null }
          : undefined,
      );

      const error = await failure(client.sendMultiChannel(ALERT));

      expectFailure(error, "rate-limited", 429, "send.multi");
      expect(fake.requests).toHaveLength(1);
    });

    it("reads every body the SDK can build", async () => {
      const inputs: MultiChannelSendInput[] = [
        ALERT,
        { ...ALERT, channels: ["sms", "whatsapp", "ivr", "email"] },
        {
          externalRef: "alert",
          channels: ["whatsapp", "ivr"],
          to: { phone: PHONE },
          mergeTags: { firstName: "Ada" },
          recipientId: "fixture-recipient",
        },
        {
          ...ALERT,
          idempotencyKey: "k".repeat(198),
          recipientId: "fixture-recipient",
          cc: ["recipient-2@example.com"],
          bcc: ["recipient-3@example.com"],
          attachments: [
            {
              fileName: "fixture.pdf",
              mimeType: "application/pdf",
              content: BYTES,
            },
          ],
          collections: { fixtureItems: [{ name: "Tea" }] },
        },
      ];
      const fake = createFakeTransport({ templates: ALERTS });
      for (const input of inputs) {
        // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
        const response = await fake.request(multiSendRequest(input));
        expect(response.status).toBe(200);
      }
    });

    const CASES: [string, unknown][] = [
      ["no body", undefined],
      ["a text body", "send"],
      ["a list", [WIRE_ALERT]],
      ["no ref", { ...WIRE_ALERT, nudgeExternalRef: undefined }],
      ["a blank ref", { ...WIRE_ALERT, nudgeExternalRef: " " }],
      ["a next-line ref", { ...WIRE_ALERT, nudgeExternalRef: "\u0085" }],
      ["a separator key", { ...WIRE_ALERT, idempotencyKey: "\u001c" }],
      // What multiSendRequest never sends.
      ["a channel beside the list", { ...WIRE_ALERT, channel: 0 }],
      ["a nudgeId", { ...WIRE_ALERT, nudgeId: 41 }],
      ["a request for a code", { ...WIRE_ALERT, generateOtp: true }],
      ["a template id", { ...WIRE_ALERT, templateId: 7 }],
      ["inline content", { ...WIRE_ALERT, template: { bodyPlain: "x" } }],
      ["a sender", { ...WIRE_ALERT, senderNumber: PHONE }],
      ["no channel list", { ...WIRE_ALERT, multiChannel: undefined }],
      ["a channel list that is no list", { ...WIRE_ALERT, multiChannel: 0 }],
      ["an empty channel list", { ...WIRE_ALERT, multiChannel: [] }],
      ["one channel", { ...WIRE_ALERT, multiChannel: [0] }],
      ["a channel listed twice", { ...WIRE_ALERT, multiChannel: [0, 1, 0] }],
      ["push", { ...WIRE_ALERT, multiChannel: [0, 3] }],
      [
        "a channel Nudge cannot send on",
        { ...WIRE_ALERT, multiChannel: [0, 6] },
      ],
      ["a channel name", { ...WIRE_ALERT, multiChannel: ["email", "sms"] }],
      ["no e-mail address", { ...WIRE_ALERT, toEmailAddress: undefined }],
      ["a blank phone", { ...WIRE_ALERT, toPhoneNumber: " " }],
      [
        "an e-mail address no leg uses",
        { ...WIRE_ALERT, multiChannel: [1, 2] },
      ],
      ["no phone", { ...WIRE_ALERT, toPhoneNumber: undefined }],
      ["a null tag list", { ...WIRE_ALERT, mergeTags: null }],
      ["a tag record", { ...WIRE_ALERT, mergeTags: { firstName: "Ada" } }],
      [
        "a blank tag value with WhatsApp listed",
        {
          ...WIRE_ALERT,
          multiChannel: [0, 2],
          mergeTags: [{ tagName: "firstName", tagValue: " " }],
        },
      ],
      [
        "a separator tag value with WhatsApp listed",
        {
          ...WIRE_ALERT,
          multiChannel: [0, 2],
          mergeTags: [{ tagName: "firstName", tagValue: "\u001f" }],
        },
      ],
      ["a recipientId that is a number", { ...WIRE_ALERT, recipientId: 42 }],
      ["a blank key", { ...WIRE_ALERT, idempotencyKey: " " }],
      [
        "a key of 199 characters",
        { ...WIRE_ALERT, idempotencyKey: "k".repeat(199) },
      ],
      [
        "a key no leg keeps",
        {
          ...WIRE_ALERT,
          multiChannel: [2, 4],
          toEmailAddress: undefined,
          idempotencyKey: "alert-1",
        },
      ],
      [
        "cc with no e-mail leg",
        {
          ...WIRE_ALERT,
          multiChannel: [1, 2],
          toEmailAddress: undefined,
          emailCc: "recipient-2@example.com",
        },
      ],
      ["an empty attachment list", { ...WIRE_ALERT, emailAttachments: [] }],
    ];
    it.each(CASES)("answers 400 for %s", async (_label, body) => {
      const fake = createFakeTransport({ templates: ALERTS });

      const response = await fake.request(multi(body));

      expect(response.status).toBe(400);
      expect(response.body).toStrictEqual({
        HasErrors: true,
        Code: 400,
        Error: UNREADABLE_MULTI,
      });
      // The whole call was refused: the classifier reads no leg.
      expect(classifyResponse("send.multi", response)).toMatchObject({
        code: "invalid",
        fanOut: [],
      });
      // A refused request uses up no log id.
      const next = await fake.request(multi(WIRE_ALERT));
      expect(next.body).toMatchObject({
        Results: [{ notificationLogId: placeholderId(1) }, {}],
      });
    });
  });

  describe("batch import and launch", () => {
    const CSV = "EmailAddress,firstName\nrecipient-1@example.com,Ada\n";
    const IMPORT: ContactImportInput = {
      channel: "email",
      externalRef: "welcome",
      fileName: "contacts.csv",
      content: CSV,
    };
    const IMPORT_BY_IDS: ContactImportInput = {
      channel: "email",
      nudgeIds: [WELCOME_ID, RECEIPT_ID],
      fileName: "contacts.csv",
      content: CSV,
    };
    const PUSH = [
      { externalRef: "alert", channel: "push", mergeTags: [], nudgeId: 7 },
    ] as const satisfies readonly FakeTemplate[];

    it("imports for a ref the catalogue has, and answers as Nudge does", async () => {
      const { fake, client } = setup();

      await expect(client.batch.import(IMPORT)).resolves.toEqual({
        recipientGroupId: 1,
      });
      const response = await fake.request(importRequest(IMPORT));

      expect(response.status).toBe(200);
      expect(response.headers).toBeInstanceOf(Headers);
      expect(response.body).toStrictEqual({
        data: { recipientGroupId: 1, recipientIdWarning: null },
        code: 200,
        errCode: 0,
        errors: [],
        hasErrors: false,
        errorGuid: null,
      });
    });

    it("counts groups from 1, and answers the same group for the same file name", async () => {
      const { client } = setup();
      const named = (fileName: string, channel: "email" | "sms" = "email") =>
        client.batch.import({ ...IMPORT, channel, fileName });

      expect(await named("a.csv")).toEqual({ recipientGroupId: 1 });
      expect(await named("b.csv")).toEqual({ recipientGroupId: 2 });
      expect(await named("a.csv")).toEqual({ recipientGroupId: 1 });
      // The name is the identity, whatever nudge or channel the file is for.
      expect(await named("b.csv", "sms")).toEqual({ recipientGroupId: 2 });
      expect(await named("c.csv")).toEqual({ recipientGroupId: 3 });
    });

    it("imports by ids when every id names a record of the channel", async () => {
      const { client } = setupNumbered();

      await expect(client.batch.import(IMPORT_BY_IDS)).resolves.toEqual({
        recipientGroupId: 1,
      });
      // 42 is an e-mail record only.
      const error = await failure(
        client.batch.import({ ...IMPORT_BY_IDS, channel: "sms" }),
      );
      expectFailure(error, "not-found", 400, "batch.import");
      expect(error.nudgeErrCode).toBe(112);
      expect(error.serverMessage).toBe("Nudges with IDs 42 not found");
    });

    it("answers 139 for an import by a ref the channel has no record of", async () => {
      const { fake, client } = setup();

      const error = await failure(
        client.batch.import({ ...IMPORT, channel: "whatsapp" }),
      );

      expectFailure(error, "not-found", 400, "batch.import");
      expect(error.nudgeErrCode).toBe(139);
      expect(error.retryable).toBe(false);
      const response = await fake.request(
        importRequest({ ...IMPORT, externalRef: "missing" }),
      );
      expect(response.body).toStrictEqual({
        data: null,
        code: 400,
        errCode: 139,
        errors: [
          "Nudge not found for NudgeExternalRef 'missing' and channel 'Email'.",
        ],
        hasErrors: true,
        errorGuid: placeholderId(0),
      });
    });

    it("keeps no group for an import it refused", async () => {
      const { client } = setup();

      await failure(client.batch.import({ ...IMPORT, externalRef: "missing" }));

      await expect(client.batch.import(IMPORT)).resolves.toEqual({
        recipientGroupId: 1,
      });
    });

    it("does not parse the file", async () => {
      const { client } = setup();

      await expect(
        client.batch.import({
          ...IMPORT,
          content: Uint8Array.from([0, 255, 34, 10, 10]),
          delimiter: ";",
        }),
      ).resolves.toEqual({ recipientGroupId: 1 });
    });

    it("launches a nudge the catalogue has, by ref or by id, now or at a time", async () => {
      const { fake, client } = setupNumbered();

      await expect(
        client.batch.launch({ channel: "email", externalRef: "welcome" }),
      ).resolves.toBeUndefined();
      await expect(
        client.batch.launch({
          channel: "sms",
          nudgeId: WELCOME_ID,
          schedule: { at: "2027-01-05T09:00:00", timeZone: "America/New_York" },
        }),
      ).resolves.toBeUndefined();
      const response = await fake.request(
        launchRequest({ channel: "email", nudgeId: RECEIPT_ID }),
      );

      expect(response.status).toBe(200);
      expect(response.body).toStrictEqual({
        code: 200,
        errCode: 0,
        errors: [],
        hasErrors: false,
        errorGuid: null,
      });
    });

    it("answers 139 for a launch by an unknown ref, and Nudge's text for an unknown id", async () => {
      const { fake, client } = setupNumbered();

      const byRef = await failure(
        client.batch.launch({ channel: "sms", externalRef: "receipt" }),
      );
      expectFailure(byRef, "not-found", 400, "batch.launch");
      expect(byRef.nudgeErrCode).toBe(139);
      expect(byRef.serverMessage).toBe(NOT_FOUND);

      const byId = await failure(
        client.batch.launch({ channel: "sms", nudgeId: RECEIPT_ID }),
      );
      expectFailure(byId, "not-found", 400, "batch.launch");
      expect(byId.nudgeErrCode).toBeNull();
      expect(byId.serverMessage).toBe(UNKNOWN_ID);
      expect(byId.retryable).toBe(false);

      const response = await fake.request(
        launchRequest({ channel: "email", nudgeId: 999 }),
      );
      expect(response.body).toStrictEqual({
        code: 400,
        errCode: 0,
        errors: [UNKNOWN_ID],
        hasErrors: true,
        errorGuid: placeholderId(0),
      });
    });

    it("finds a push record, which no send does", async () => {
      const fake = createFakeTransport({ templates: PUSH });
      const client = createNudgeClient({ apiKey: API_KEY, transport: fake });

      await expect(
        client.batch.import({
          ...IMPORT,
          channel: "push",
          externalRef: "alert",
        }),
      ).resolves.toEqual({ recipientGroupId: 1 });
      await expect(
        client.batch.import({
          ...IMPORT_BY_IDS,
          channel: "push",
          nudgeIds: [7],
        }),
      ).resolves.toEqual({ recipientGroupId: 1 });
      await expect(
        client.batch.launch({ channel: "push", nudgeId: 7 }),
      ).resolves.toBeUndefined();
    });

    it("records the requests, lists nothing in sent and takes no log id", async () => {
      const { fake, client } = setup();

      await client.batch.import(IMPORT);
      await client.batch.launch({ channel: "email", externalRef: "welcome" });
      const sent = await client.send(WELCOME_EMAIL);

      expect(sent.notificationLogId).toBe(placeholderId(1));
      expect(fake.sent).toHaveLength(1);
      expect(fake.requests.map((request) => request.operation)).toEqual([
        "batch.import",
        "batch.launch",
        "send",
      ]);
      expect(fake.requests.at(0)?.form).toEqual(importRequest(IMPORT).form);
    });

    it("lets intercept answer first", async () => {
      const { client } = setup((request) =>
        request.operation.startsWith("batch.")
          ? { status: 429, headers: new Headers(), body: null }
          : undefined,
      );

      for (const call of [
        client.batch.import(IMPORT),
        client.batch.launch({ channel: "email", externalRef: "welcome" }),
      ]) {
        // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted in turn
        const error = await failure(call);
        expect(error.code).toBe("rate-limited");
        expect(error.retryable).toBe(true);
      }
    });

    const form = importRequest(IMPORT).form ?? [];
    const [channelPart, delimiterPart, refPart, filePart] = form;
    const part = (name: string, value: string) => ({ name, value });
    const file = (overrides: Record<string, unknown>) => ({
      ...filePart,
      ...overrides,
    });
    const unreadableForms: [string, unknown][] = [
      ["no form", undefined],
      ["an empty form", []],
      ["no file", form.slice(0, 3)],
      ["no reference", [channelPart, delimiterPart, filePart]],
      ["no delimiter", [channelPart, refPart, filePart]],
      ["no channel", [delimiterPart, refPart, filePart]],
      ["parts out of order", [delimiterPart, channelPart, refPart, filePart]],
      [
        "a channel name",
        [part("Channel", "Email"), delimiterPart, refPart, filePart],
      ],
      [
        "a channel Nudge does not have",
        [part("Channel", "5"), delimiterPart, refPart, filePart],
      ],
      [
        "a two-character delimiter",
        [channelPart, part("Delimiter", ";;"), refPart, filePart],
      ],
      [
        "a ref and an id",
        [channelPart, delimiterPart, refPart, part("NudgeIds", "41"), filePart],
      ],
      [
        "an id that is no whole number above 0",
        [channelPart, delimiterPart, part("NudgeIds", "4.1"), filePart],
      ],
      [
        "an id given twice",
        [
          channelPart,
          delimiterPart,
          part("NudgeIds", "41"),
          part("NudgeIds", "41"),
          filePart,
        ],
      ],
      [
        "a blank ref",
        [channelPart, delimiterPart, part("NudgeExternalRef", " "), filePart],
      ],
      [
        "a next-line ref",
        [
          channelPart,
          delimiterPart,
          part("NudgeExternalRef", "\u0085"),
          filePart,
        ],
      ],
      [
        "a separator control as delimiter",
        [channelPart, part("Delimiter", "\u001c"), refPart, filePart],
      ],
      [
        "a file that is a text part",
        [channelPart, delimiterPart, refPart, part("File", CSV)],
      ],
      [
        "a file name that is not .csv",
        [
          channelPart,
          delimiterPart,
          refPart,
          file({ filename: "contacts.txt" }),
        ],
      ],
      [
        "an empty file",
        [
          channelPart,
          delimiterPart,
          refPart,
          file({ content: new Uint8Array(0) }),
        ],
      ],
      [
        "a file that is not text/csv",
        [
          channelPart,
          delimiterPart,
          refPart,
          file({ contentType: "text/plain" }),
        ],
      ],
      [
        "a part Nudge does not read",
        [channelPart, delimiterPart, refPart, part("Extra", "x"), filePart],
      ],
      [
        "a next-line delimiter",
        [channelPart, part("Delimiter", "\u0085"), refPart, filePart],
      ],
      // A transport reads what it is handed: none of these may throw.
      ["a part that is null", [channelPart, delimiterPart, null, filePart]],
      [
        "a part that is text",
        [channelPart, delimiterPart, "welcome", filePart],
      ],
      ["a channel that is null", [null, delimiterPart, refPart, filePart]],
      ["a file that is null", [channelPart, delimiterPart, refPart, null]],
      ["a file that is a number", [channelPart, delimiterPart, refPart, 1]],
      [
        "a value that is not text",
        [channelPart, delimiterPart, { name: "NudgeIds", value: 41 }, filePart],
      ],
      [
        "a file name that is not text",
        [channelPart, delimiterPart, refPart, file({ filename: 1 })],
      ],
      ["a form that is no list", { Channel: "0" }],
    ];
    it.each(unreadableForms)(
      "answers 400 for an import with %s",
      async (_label, parts) => {
        const fake = createFakeTransport({ templates: TEMPLATES });

        const response = await fake.request({
          operation: "batch.import",
          method: "POST",
          path: "v1/ContactData/Import",
          form: parts as NudgeRequest["form"],
        });

        expect(response.status).toBe(400);
        expect(response.body).toStrictEqual({
          HasErrors: true,
          Code: 400,
          Error: "fake transport: unreadable batch.import body",
        });
      },
    );

    const unreadableLaunches: [string, unknown][] = [
      ["no body", undefined],
      ["a body that is a list", []],
      ["no channel", { nudgeExternalRef: "welcome" }],
      ["a channel name", { channel: "Email", nudgeExternalRef: "welcome" }],
      [
        "a channel Nudge cannot launch",
        { channel: 5, nudgeExternalRef: "welcome" },
      ],
      ["no reference", { channel: 0 }],
      ["a blank ref", { channel: 0, nudgeExternalRef: " " }],
      ["a next-line ref", { channel: 0, nudgeExternalRef: "\u0085" }],
      [
        "both references",
        { channel: 0, nudgeExternalRef: "welcome", nudgeId: 41 },
      ],
      ["an id of 0", { channel: 0, nudgeId: 0 }],
      [
        "a time without a zone",
        { channel: 0, nudgeId: 41, scheduledAt: "2027-01-05 09:00:00" },
      ],
      [
        "a zone without a time",
        { channel: 0, nudgeId: 41, ianaTimeZoneId: "America/New_York" },
      ],
      [
        "a time written with a T",
        {
          channel: 0,
          nudgeId: 41,
          scheduledAt: "2027-01-05T09:00:00",
          ianaTimeZoneId: "America/New_York",
        },
      ],
      [
        "a blank zone",
        {
          channel: 0,
          nudgeId: 41,
          scheduledAt: "2027-01-05 09:00:00",
          ianaTimeZoneId: " ",
        },
      ],
    ];
    it.each(unreadableLaunches)(
      "answers 400 for a launch with %s",
      async (_label, body) => {
        const fake = createFakeTransport({ templates: NUMBERED });

        const response = await fake.request({
          operation: "batch.launch",
          method: "POST",
          path: "v1/Nudge/Launch",
          body,
        });

        expect(response.status).toBe(400);
        expect(response.body).toStrictEqual({
          HasErrors: true,
          Code: 400,
          Error: "fake transport: unreadable batch.launch body",
        });
      },
    );
  });

  describe("consumer pins", () => {
    it("rejects with NudgeError instances", async () => {
      const { client } = setup();

      const notFound = await client
        .send({ ...WELCOME_EMAIL, externalRef: "missing" })
        .catch((error: unknown) => error);
      const invalid = await client
        .send({ ...WELCOME_EMAIL, mergeTags: {} })
        .catch((error: unknown) => error);

      expect(notFound).toBeInstanceOf(NudgeError);
      expect(invalid).toBeInstanceOf(NudgeError);
      expect(notFound).toMatchObject({ code: "not-found", status: 400 });
      expect(invalid).toMatchObject({
        code: "invalid",
        status: 400,
        nudgeErrCode: 115,
      });
    });

    it("makes no send for a call whose signal has aborted already", async () => {
      const { client, fake } = setup();
      const reason = new Error("caller gave up");
      const controller = new AbortController();
      controller.abort(reason);

      const error = await client
        .send(WELCOME_EMAIL, { signal: controller.signal })
        .catch((caught: unknown) => caught);

      expect(error).toBe(reason);
      expect(fake.sent).toEqual([]);
      expect(fake.requests).toEqual([]);
    });

    it("needs no timer", async () => {
      vi.useFakeTimers();
      const { client } = setup();

      const result = await client.send(WELCOME_EMAIL);

      expect(result).toEqual({
        accepted: true,
        notificationLogId: placeholderId(1),
        fanOut: [],
      });
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
