import { isGuid, isSessionId, readField } from "./classify.js";
import { nudgeRefFields, sendFamilyBody } from "./send.js";
import { CHANNEL_CODE } from "./wire.js";
import type { NudgeRequestSpec } from "./classify.js";
import type { NudgeRef } from "./wire.js";

/** One code to one recipient, by e-mail or SMS; the nudge's template holds %OTP%. */
export type OtpSendInput = NudgeRef & {
  /** Must not contain a tag named OTP: Nudge generates it. */
  readonly mergeTags: Readonly<Record<string, string>>;
  /** Maps to RecipientId. */
  readonly recipientId?: string;
  /** A replay returns the first session and sends nothing. Use a new key to resend a code. */
  readonly idempotencyKey?: string;
  /** Integer 1 to 86400. Nudge's default is 60. */
  readonly expirySeconds?: number;
  /** Integer 4 to 9; maps to OtpLength. Nudge's default is 6. */
  readonly length?: number;
} & (
    | { readonly channel: "email"; readonly to: { readonly email: string } }
    | { readonly channel: "sms"; readonly to: { readonly phone: string } }
  );

export interface OtpSendResult {
  readonly accepted: true;
  readonly notificationLogId: string;
  /** Pass to otp.verify. Always above 0. */
  readonly otpSessionId: number;
  /** ISO 8601 UTC instant; null when Nudge's value could not be read as a date. */
  readonly expiresAt: string | null;
}

export interface OtpVerifyInput {
  readonly otpSessionId: number;
  /** What the person typed, as text. The SDK sends its numeric value. */
  readonly code: string;
}

export type OtpVerifyResult =
  | { readonly verified: true }
  | {
      readonly verified: false;
      readonly reason: "wrong-code" | "expired" | "blocked" | "unknown-session";
      /**
       * The count of guesses left that Nudge answers, never below 0: a hint
       * to show the person, not a lockout to build on. null when the SDK
       * answered without a request, because the text could not be a code.
       */
      readonly attemptsLeft: number | null;
    };

/** The answer to text that cannot be a code: no request is made for it. */
export const OTP_LOCAL_ANSWER: OtpVerifyResult = Object.freeze({
  verified: false,
  reason: "wrong-code",
  attemptsLeft: null,
});

// A code travels as a number; 15 digits stay exact as one.
const CODE = /^[0-9]{1,15}$/;
// A date and time with any fraction, and Z, an offset or neither.
const INSTANT =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})?$/i;
const MILLISECOND_DIGITS = 3;

export function otpSendRequest(input: OtpSendInput): NudgeRequestSpec {
  const body = sendFamilyBody(
    { ...nudgeRefFields(input), channel: CHANNEL_CODE[input.channel] },
    { ...input, channels: [input.channel] },
  );
  body.generateOtp = true;
  if (input.expirySeconds !== undefined) {
    body.expirySeconds = input.expirySeconds;
  }
  if (input.length !== undefined) body.otpLength = input.length;
  return { operation: "otp.send", method: "POST", path: "v2/Nudge/Send", body };
}

// Date.parse moves a day its month does not have into the next month.
function isCalendarDay(day: string): boolean {
  const time = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(day);
}

// Nudge's form is not fixed: a fresh send and a replay may differ in the
// fraction, and a value without an offset is UTC.
function readInstant(value: unknown): string | null {
  const match = typeof value === "string" ? INSTANT.exec(value) : null;
  if (match === null) return null;
  const [, day = "", clock = "", fraction = "", offset = "Z"] = match;
  if (!isCalendarDay(day)) return null;
  const milliseconds = fraction
    .slice(0, MILLISECOND_DIGITS)
    .padEnd(MILLISECOND_DIGITS, "0");
  const time = Date.parse(
    `${day}T${clock}.${milliseconds}${offset.toUpperCase()}`,
  );
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

export function readOtpSendResult(body: unknown): OtpSendResult | undefined {
  const id = readField(body, "notificationLogId");
  const session = readField(body, "otpSessionId");
  if (!(isGuid(id) && isSessionId(session))) return;
  return {
    accepted: true,
    notificationLogId: id,
    otpSessionId: session,
    expiresAt: readInstant(readField(body, "expiresAt")),
  };
}

/**
 * undefined when the text cannot be a code: no request is made for it, and
 * the answer is then OTP_LOCAL_ANSWER.
 */
export function otpVerifyRequest(
  input: OtpVerifyInput,
): NudgeRequestSpec | undefined {
  const text = input.code.trim();
  // The code is sent as its numeric value.
  const code = CODE.test(text) ? Number(text) : 0;
  if (code === 0) return;
  return {
    operation: "otp.verify",
    method: "POST",
    path: "v1/Otp/Verify",
    body: { otpSessionId: input.otpSessionId, code },
  };
}

function lowered(body: unknown, name: string): string | undefined {
  const value = readField(body, name);
  return typeof value === "string" ? value.toLowerCase() : undefined;
}

/** Every outcome of a check is an HTTP 200: Status and Reason tell them apart. */
export function readOtpVerifyResult(
  body: unknown,
): OtpVerifyResult | undefined {
  const status = lowered(body, "status");
  if (status === "verified") return { verified: true };
  if (status === "expired" || status === "blocked") {
    return { verified: false, reason: status, attemptsLeft: 0 };
  }
  if (status !== "failed") return;
  const reason = lowered(body, "reason");
  if (reason === "invalid otpsessionid") {
    return { verified: false, reason: "unknown-session", attemptsLeft: 0 };
  }
  const remaining = readField(body, "remainingAttempts");
  if (
    reason !== "not matched" ||
    typeof remaining !== "number" ||
    !Number.isInteger(remaining)
  ) {
    return;
  }
  // The count in the answer, and never below 0.
  return {
    verified: false,
    reason: "wrong-code",
    attemptsLeft: Math.max(0, remaining),
  };
}
