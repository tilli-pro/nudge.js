import { describe, expect, it } from "vitest";
import { createNudgeClient } from "../src/client.js";
import { isNudgeError } from "../src/errors.js";
import { createFakeTransport } from "../src/fake-transport.js";
import {
  OTP_LOCAL_ANSWER,
  type OtpSendInput,
  otpSendRequest,
  otpVerifyRequest,
  readOtpSendResult,
  readOtpVerifyResult,
} from "../src/otp.js";
import { placeholderId } from "./helpers/fixtures.js";
import type { NudgeError } from "../src/errors.js";
import type { FakeTemplate } from "../src/fake-transport.js";

const API_KEY = "test-api-key";
const EMAIL = "recipient-1@example.com";
const PHONE = "+15550100001";
const REF = "fixture-ref";
const TAG_LIST = [{ tagName: "fixtureTag", tagValue: "fixture value" }];
const SESSION = 12345;

const email: OtpSendInput = {
  externalRef: REF,
  channel: "email",
  to: { email: EMAIL },
  mergeTags: { fixtureTag: "fixture value" },
};
const sms: OtpSendInput = { ...email, channel: "sms", to: { phone: PHONE } };

// Compile-time checks: an OTP goes by e-mail or SMS, to the address of its
// channel, for a nudge named by exactly one reference.
export const REFUSED_BY_THE_COMPILER: readonly OtpSendInput[] = [
  // @ts-expect-error externalRef and nudgeId together
  { ...email, nudgeId: 1 },
  // @ts-expect-error no reference
  { channel: "email", to: { email: EMAIL }, mergeTags: {} },
  // @ts-expect-error a phone for an e-mail send
  { ...email, to: { phone: PHONE } },
  // @ts-expect-error a channel Nudge issues no code on
  { ...sms, channel: "whatsapp" },
];

function sendBody(input: OtpSendInput): Record<string, unknown> {
  const { body } = otpSendRequest(input);
  if (typeof body !== "object" || body === null)
    throw new Error("the request has no body");
  return body as Record<string, unknown>;
}

async function failure(call: Promise<unknown>): Promise<NudgeError> {
  try {
    await call;
  } catch (error) {
    if (isNudgeError(error)) return error;
    throw error;
  }
  throw new Error("expected the call to reject");
}

describe("otpSendRequest", () => {
  it("posts a send with generateOtp to v2/Nudge/Send", () => {
    expect(otpSendRequest(email)).toEqual({
      operation: "otp.send",
      method: "POST",
      path: "v2/Nudge/Send",
      body: {
        nudgeExternalRef: REF,
        channel: 0,
        toEmailAddress: EMAIL,
        mergeTags: TAG_LIST,
        generateOtp: true,
      },
    });
    expect(Object.keys(sendBody(email))).toEqual([
      "nudgeExternalRef",
      "channel",
      "toEmailAddress",
      "mergeTags",
      "generateOtp",
    ]);
  });

  it("posts an SMS code by nudge id with toPhoneNumber", () => {
    expect(
      sendBody({
        nudgeId: 41,
        channel: "sms",
        to: { phone: PHONE },
        mergeTags: {},
      }),
    ).toEqual({
      nudgeId: 41,
      channel: 1,
      toPhoneNumber: PHONE,
      mergeTags: [],
      generateOtp: true,
    });
  });

  it("adds expirySeconds, otpLength, the key and recipientId only when given", () => {
    const full = sendBody({
      ...sms,
      expirySeconds: 300,
      length: 9,
      idempotencyKey: placeholderId(1),
      recipientId: "fixture-recipient",
    });
    expect(full).toEqual({
      nudgeExternalRef: REF,
      channel: 1,
      toPhoneNumber: PHONE,
      mergeTags: TAG_LIST,
      idempotencyKey: placeholderId(1),
      recipientId: "fixture-recipient",
      generateOtp: true,
      expirySeconds: 300,
      otpLength: 9,
    });
    expect(full).not.toHaveProperty("length");
    expect(sendBody({ ...sms, expirySeconds: 1 })).not.toHaveProperty(
      "otpLength",
    );
    expect(sendBody({ ...sms, length: 4 })).not.toHaveProperty("expirySeconds");
  });

  it("never sends a tag named OTP it was not given", () => {
    const names = (sendBody(email).mergeTags as typeof TAG_LIST).map(
      (tag) => tag.tagName,
    );
    expect(names).toEqual(["fixtureTag"]);
  });
});

describe("readOtpSendResult", () => {
  const accepted = {
    HasErrors: false,
    Code: 200,
    NotificationLogId: placeholderId(1),
    OtpSessionId: SESSION,
    ExpiresAt: "2026-12-25T10:01:00.1234567Z",
  };

  it("reads the log id, the session and the expiry", () => {
    expect(readOtpSendResult(accepted)).toEqual({
      accepted: true,
      notificationLogId: placeholderId(1),
      otpSessionId: SESSION,
      expiresAt: "2026-12-25T10:01:00.123Z",
    });
  });

  it.each([
    ["a Z", "2026-12-25T10:01:00Z", "2026-12-25T10:01:00.000Z"],
    ["no offset, as UTC", "2026-12-25T10:01:00", "2026-12-25T10:01:00.000Z"],
    [
      "no offset and a fraction",
      "2026-12-25T10:01:00.5",
      "2026-12-25T10:01:00.500Z",
    ],
    [
      "six fraction digits",
      "2026-12-25T10:01:00.123456Z",
      "2026-12-25T10:01:00.123Z",
    ],
    [
      "a positive offset",
      "2026-12-25T15:31:00+05:30",
      "2026-12-25T10:01:00.000Z",
    ],
    [
      "a negative offset and a fraction",
      "2026-12-25T05:01:00.1234567-05:00",
      "2026-12-25T10:01:00.123Z",
    ],
    ["a zero offset", "2026-12-25T10:01:00+00:00", "2026-12-25T10:01:00.000Z"],
    ["a leap day", "2028-02-29T10:01:00Z", "2028-02-29T10:01:00.000Z"],
    [
      "an offset that crosses midnight",
      "2026-12-31T23:30:00-01:00",
      "2027-01-01T00:30:00.000Z",
    ],
  ])("reads an expiry with %s", (_label, wire, expected) => {
    expect(readOtpSendResult({ ...accepted, ExpiresAt: wire })?.expiresAt).toBe(
      expected,
    );
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["a number", 1_800_000_000],
    ["empty", ""],
    ["a date without a time", "2026-12-25"],
    ["text", "tomorrow"],
    ["a month that does not exist", "2026-13-25T10:01:00Z"],
    ["an hour that does not exist", "2026-12-25T25:01:00Z"],
    ["a day its month does not have", "2026-02-30T10:01:00Z"],
    ["a day 0", "2026-12-00T10:01:00Z"],
    ["an offset that does not exist", "2026-12-25T10:01:00+24:00"],
  ])("answers a null expiry for one that is %s", (_label, wire) => {
    expect(readOtpSendResult({ ...accepted, ExpiresAt: wire })).toEqual({
      accepted: true,
      notificationLogId: placeholderId(1),
      otpSessionId: SESSION,
      expiresAt: null,
    });
  });

  it.each([
    ["0", 0],
    ["missing", undefined],
    ["null", null],
    ["negative", -1],
    ["fractional", 1.5],
    ["text", "12345"],
    ["above the safe integers", 2 ** 53],
  ])("reads nothing when the session is %s", (_label, session) => {
    expect(
      readOtpSendResult({ ...accepted, OtpSessionId: session }),
    ).toBeUndefined();
  });

  it("reads nothing without one log id", () => {
    for (const id of ["", "Template does not contain required %OTP% tag."]) {
      expect(
        readOtpSendResult({ ...accepted, NotificationLogId: id }),
      ).toBeUndefined();
    }
    expect(readOtpSendResult(null)).toBeUndefined();
  });
});

describe("otpVerifyRequest", () => {
  it("posts the session and the code as numbers to v1/Otp/Verify", () => {
    expect(otpVerifyRequest({ otpSessionId: 7, code: "654321" })).toEqual({
      operation: "otp.verify",
      method: "POST",
      path: "v1/Otp/Verify",
      body: { otpSessionId: 7, code: 654321 },
    });
  });

  it.each([
    ["012345", 12345],
    ["12345", 12345],
    [" 012345\n", 12345],
    ["000001", 1],
    ["9", 9],
    ["999999999999999", 999_999_999_999_999],
  ])("sends %j as %d", (code, sent) => {
    expect(otpVerifyRequest({ otpSessionId: 7, code })?.body).toEqual({
      otpSessionId: 7,
      code: sent,
    });
  });

  it.each([
    "abc",
    "",
    "   ",
    "000000",
    "0",
    "12 34",
    "1234a",
    "-12345",
    "+12345",
    "1.5",
    "1e5",
    "0x1F",
    "１２３４５６",
    "1234567890123456",
  ])("builds no request for %j", (code) => {
    expect(otpVerifyRequest({ otpSessionId: 7, code })).toBeUndefined();
  });

  it("answers a wrong code without an attempt count for those", () => {
    expect(OTP_LOCAL_ANSWER).toEqual({
      verified: false,
      reason: "wrong-code",
      attemptsLeft: null,
    });
  });

  it("keeps that answer from being changed by a caller that holds it", () => {
    expect(Object.isFrozen(OTP_LOCAL_ANSWER)).toBe(true);
  });
});

describe("readOtpVerifyResult", () => {
  const answer = (status: string, reason: string, remaining: unknown) => ({
    HasErrors: false,
    Code: 200,
    Status: status,
    Reason: reason,
    RemainingAttempts: remaining,
  });

  it("reads Verified", () => {
    expect(readOtpVerifyResult(answer("Verified", "Matched", 5))).toEqual({
      verified: true,
    });
  });

  // attemptsLeft is the count in the answer, and never below 0.
  it.each([
    [4, 4],
    [1, 1],
    [0, 0],
    [-1, 0],
    [-7, 0],
  ])(
    "reads a wrong code with RemainingAttempts %d as %d left",
    (wire, left) => {
      expect(
        readOtpVerifyResult(answer("Failed", "Not matched", wire)),
      ).toEqual({ verified: false, reason: "wrong-code", attemptsLeft: left });
    },
  );

  it("reads the other three refusals with no attempt left", () => {
    expect(
      readOtpVerifyResult(answer("Failed", "Invalid OtpSessionId", 0)),
    ).toEqual({ verified: false, reason: "unknown-session", attemptsLeft: 0 });
    expect(readOtpVerifyResult(answer("Expired", "Otp Expired", 5))).toEqual({
      verified: false,
      reason: "expired",
      attemptsLeft: 0,
    });
    expect(
      readOtpVerifyResult(answer("Blocked", "Invalid Attempts Exceeded", -1)),
    ).toEqual({ verified: false, reason: "blocked", attemptsLeft: 0 });
  });

  it("matches the status and the reason ignoring case", () => {
    expect(readOtpVerifyResult(answer("VERIFIED", "matched", 5))).toEqual({
      verified: true,
    });
    expect(readOtpVerifyResult(answer("failed", "NOT MATCHED", 2))).toEqual({
      verified: false,
      reason: "wrong-code",
      attemptsLeft: 2,
    });
    expect(
      readOtpVerifyResult(answer("FAILED", "invalid otpsessionid", 0)),
    ).toEqual({ verified: false, reason: "unknown-session", attemptsLeft: 0 });
    expect(
      readOtpVerifyResult({ status: "expired", reason: "x", remaining: 0 }),
    ).toEqual({ verified: false, reason: "expired", attemptsLeft: 0 });
  });

  it.each([
    ["an unknown status", answer("Pending", "Matched", 5)],
    ["no status", { HasErrors: false, Code: 200 }],
    ["a status that is not text", answer(1 as unknown as string, "x", 5)],
    ["Failed with an unknown reason", answer("Failed", "Something else", 3)],
    ["Failed with no reason", { Status: "Failed", RemainingAttempts: 3 }],
    ["a wrong code without a count", answer("Failed", "Not matched", null)],
    ["a wrong code with a text count", answer("Failed", "Not matched", "4")],
    ["a wrong code with a fraction", answer("Failed", "Not matched", 1.5)],
    ["a body that is not a record", "Verified"],
  ])("reads nothing from %s", (_label, body) => {
    expect(readOtpVerifyResult(body)).toBeUndefined();
  });
});

describe("the fake round trip", () => {
  const templates = [
    { externalRef: "login", channel: "sms", mergeTags: ["OTP"] },
  ] as const satisfies readonly FakeTemplate[];
  const login: OtpSendInput = {
    externalRef: "login",
    channel: "sms",
    to: { phone: PHONE },
    mergeTags: {},
  };

  it("sends a code, refuses a wrong one, verifies the right one once", async () => {
    const fake = createFakeTransport({ templates });
    const client = createNudgeClient({ apiKey: API_KEY, transport: fake });

    const sent = await client.otp.send(login);
    expect(sent).toEqual({
      accepted: true,
      notificationLogId: placeholderId(1),
      otpSessionId: 1,
      expiresAt: "2099-12-31T23:59:59.000Z",
    });
    expect(fake.otps).toEqual([{ otpSessionId: 1, code: "100001" }]);
    const { otpSessionId } = sent;

    await expect(
      client.otp.verify({ otpSessionId, code: "999999" }),
    ).resolves.toEqual({
      verified: false,
      reason: "wrong-code",
      attemptsLeft: 4,
    });
    await expect(
      client.otp.verify({ otpSessionId, code: "100001" }),
    ).resolves.toEqual({ verified: true });
    await expect(
      client.otp.verify({ otpSessionId, code: "100001" }),
    ).resolves.toEqual({ verified: false, reason: "expired", attemptsLeft: 0 });

    expect(fake.requests.map((request) => request.operation)).toEqual([
      "otp.send",
      "otp.verify",
      "otp.verify",
      "otp.verify",
    ]);
  });

  it("answers a code Nudge cannot hold without a request", async () => {
    const fake = createFakeTransport({ templates });
    const client = createNudgeClient({ apiKey: API_KEY, transport: fake });
    for (const code of ["abc", "", "000000"]) {
      // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
      const result = await client.otp.verify({ otpSessionId: 1, code });
      expect(result).toEqual(OTP_LOCAL_ANSWER);
    }
    expect(fake.requests).toEqual([]);
  });

  it("checks the call options of a code it answers itself", async () => {
    const fake = createFakeTransport({ templates });
    const client = createNudgeClient({ apiKey: API_KEY, transport: fake });
    const error = await failure(
      client.otp.verify({ otpSessionId: 1, code: "abc" }, { timeoutMs: 0 }),
    );
    expect(error).toMatchObject({
      code: "invalid",
      operation: "otp.verify",
      status: null,
    });
    expect(fake.requests).toEqual([]);
  });

  it("sends 012345 as 12345", async () => {
    const fake = createFakeTransport({ templates });
    const client = createNudgeClient({ apiKey: API_KEY, transport: fake });
    await client.otp.verify({ otpSessionId: 1, code: "012345" });
    expect(fake.requests.at(-1)?.body).toEqual({
      otpSessionId: 1,
      code: 12345,
    });
  });
});
