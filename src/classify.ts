import {
  isNudgeError,
  NudgeError,
  type NudgeErrorCode,
  type SendLeg,
} from "./errors.js";
import type { NudgeChannel } from "./wire.js";

export type NudgeHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** One multipart/form-data part: a text value, or a file. */
export type NudgeFormPart =
  | { readonly name: string; readonly value: string }
  | {
      readonly name: string;
      readonly filename: string;
      readonly contentType: string;
      readonly content: Uint8Array;
    };

export interface NudgeRequest {
  readonly operation: string;
  readonly method: NudgeHttpMethod;
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  /** JSON body. Never set together with form. */
  readonly body?: unknown;
  /** multipart/form-data parts, in order. */
  readonly form?: readonly NudgeFormPart[];
  readonly signal?: AbortSignal;
}

export interface NudgeResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly body: unknown;
}

export interface NudgeTransport {
  /**
   * Should stop when request.signal aborts; the client rejects the call then
   * in any case. May throw a NudgeError to refuse a request: the client
   * decides its retryable from the call.
   */
  request(request: NudgeRequest): Promise<NudgeResponse>;
}

export type NudgeRequestSpec = Omit<NudgeRequest, "signal">;

/** What the caller of a classifier knows about the request. */
export interface ClassifyContext {
  /** Whether repeating the request is safe, for an operation whose rule depends on the request. */
  readonly replaySafe?: boolean;
  /** The channel a single send asked for: its leg is the envelope, not fan-out. */
  readonly channel?: NudgeChannel;
  /** The channels a multi-channel send asked for, in order: one leg is read for each. */
  readonly channels?: readonly NudgeChannel[];
}

export type OperationName =
  | "send"
  | "send.direct"
  | "send.multi"
  | "otp.send"
  | "otp.verify"
  | "stats.list"
  | "stats.details"
  | "stats.body"
  | "preferences.get"
  | "preferences.history"
  | "preferences.update"
  | "preferences.link"
  | "batch.import"
  | "batch.launch"
  | "surveys.list";

interface OperationRules {
  /** The longest timeoutMs a call of the operation may ask for. */
  readonly maxTimeoutMs: number;
  /** What a 2xx body must be. */
  readonly body: "record" | "array";
  /** Answers the send envelope: a log id, and Results when an account rule added channels. */
  readonly sendFamily: boolean;
  /** Whether a repeat is safe: always, never, or as the request says. */
  readonly replay: "always" | "never" | "request";
  /** A success must carry an OTP session. */
  readonly session?: true;
  /** The legs decide the outcome: the envelope of an explicit channel list says nothing. */
  readonly multi?: true;
  /** The text a 2xx carries as its data when Nudge did not find what was asked for. */
  readonly notFoundData?: string;
  /** The text of an HTTP 400 that reports a failure, not a refusal. */
  readonly faultText?: string;
  /** The texts of a refusal with no code that say the nudge was not found. */
  readonly notFoundTexts?: readonly string[];
  /**
   * Takes a file: answers one it refuses with HTTP 420, or with HTTP 500
   * around data, and a success with the id of the file's recipient group.
   */
  readonly file?: true;
}

/** The longest timeoutMs a client, or a call that states no other, may ask for: 10 minutes. */
export const MAX_TIMEOUT_MS = 600_000;
// An import waits for its whole file to be read, checked and stored: 30 minutes.
const MAX_IMPORT_TIMEOUT_MS = 1_800_000;

const READ: OperationRules = {
  maxTimeoutMs: MAX_TIMEOUT_MS,
  body: "record",
  sendFamily: false,
  replay: "always",
};
const READ_LIST: OperationRules = { ...READ, body: "array" };
// The text of an HTTP 400 that reports a failure and not a refusal.
const FAULT_TEXT = "Something went wrong.";

const OPERATIONS: Readonly<Record<OperationName, OperationRules>> = {
  send: {
    maxTimeoutMs: MAX_TIMEOUT_MS,
    body: "record",
    sendFamily: true,
    replay: "request",
  },
  // Nudge reads no idempotency key on a send without a nudge.
  "send.direct": {
    maxTimeoutMs: MAX_TIMEOUT_MS,
    body: "record",
    sendFamily: true,
    replay: "never",
  },
  // A key covers the e-mail and SMS legs only: a repeat sends the others again.
  "send.multi": {
    maxTimeoutMs: MAX_TIMEOUT_MS,
    body: "record",
    sendFamily: true,
    replay: "never",
    multi: true,
  },
  // A keyed repeat answers the first session and issues no new code.
  "otp.send": {
    maxTimeoutMs: MAX_TIMEOUT_MS,
    body: "record",
    sendFamily: true,
    replay: "request",
    session: true,
  },
  // A repeat of a check that succeeded answers Expired.
  "otp.verify": {
    maxTimeoutMs: MAX_TIMEOUT_MS,
    body: "record",
    sendFamily: false,
    replay: "never",
  },
  "stats.list": READ,
  "stats.details": READ,
  // In band: an SMS whose body is this text reads the same.
  "stats.body": { ...READ, notFoundData: "Invalid LogId" },
  "preferences.get": { ...READ_LIST, faultText: FAULT_TEXT },
  "preferences.history": { ...READ_LIST, faultText: FAULT_TEXT },
  // An update sets state; the client says whether a repeat adds a record.
  "preferences.update": { ...READ, replay: "request" },
  // A second link is a new link and takes nothing from the first.
  "preferences.link": { ...READ, faultText: FAULT_TEXT },
  // An import can arm a waiting nudge, so a repeat can start a run.
  "batch.import": {
    maxTimeoutMs: MAX_IMPORT_TIMEOUT_MS,
    body: "record",
    sendFamily: false,
    replay: "never",
    file: true,
    // What Nudge says of an id the account does not have, beside "Nudge not found".
    notFoundTexts: ["Not authorized", "incorrect nudge id"],
  },
  // A repeat of a launch can start a second run.
  "batch.launch": {
    maxTimeoutMs: MAX_TIMEOUT_MS,
    body: "record",
    sendFamily: false,
    replay: "never",
  },
  // An unknown survey answers an empty page, not a refusal.
  "surveys.list": READ,
};

const DIGITS = /^\d+$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The per-recipient limit's wait, written [d.]hh:mm:ss[.fffffff].
// The digit test after the closing stop keeps a longer fraction from being
// read as whole seconds.
const RETRY_AFTER_TEXT =
  /Retry after (?:(\d+)\.)?(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,7}))?\.(?!\d)/;
const NON_ZERO = /[1-9]/;
// How the text of an HTTP 500 starts when a direct e-mail send failed for its
// recipient: the reason follows, or the id of the log of a suppressed address.
const FAILED_EMAIL = "Failed to send email: ";
// What a direct WhatsApp send answers for a template id it does not know:
// "WhatsApp template <id> not found".
const WHATSAPP_TEMPLATE = "WhatsApp template ";
const NOT_FOUND_END = " not found";
// Processed and logged, not sent: unsubscribed, suppressed, no consent,
// do-not-call, reassigned number.
const POLICY_CODES: ReadonlySet<number> = new Set([138, 146, 147, 148, 149]);
// Wire numbers 0 to 4, as CHANNEL_CODE in wire.ts, which imports this module.
const LEG_CHANNELS: readonly NudgeChannel[] = [
  "email",
  "sms",
  "whatsapp",
  "push",
  "ivr",
];

export function isRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readField(body: unknown, name: string): unknown {
  if (!isRecord(body)) return;
  const wanted = name.toLowerCase();
  const key = Object.keys(body).find((k) => k.toLowerCase() === wanted);
  return key === undefined ? undefined : body[key];
}

export function isGuid(value: unknown): value is string {
  return typeof value === "string" && GUID.test(value);
}

/** An OTP session id: Nudge answers 0, or none, when it created no session. */
export function isSessionId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** A recipient group id: Nudge answers 0 when an import made no group. */
export function isGroupId(value: unknown): value is number {
  return isSessionId(value);
}

function rulesOf(operation: string): OperationRules | undefined {
  return Object.hasOwn(OPERATIONS, operation)
    ? OPERATIONS[operation as OperationName]
    : undefined;
}

/** The longest timeoutMs a call of the operation may ask for. */
export function maxTimeoutMsOf(operation: string): number {
  const rules = rulesOf(operation);
  return rules === undefined ? MAX_TIMEOUT_MS : rules.maxTimeoutMs;
}

/**
 * Whether repeating the request is safe. An operation this module does not
 * know is safe unless the context says otherwise.
 */
export function isReplaySafe(
  operation: string,
  context?: ClassifyContext,
): boolean {
  const rules = rulesOf(operation);
  if (rules === undefined) return context?.replaySafe !== false;
  if (rules.replay === "request") return context?.replaySafe === true;
  return rules.replay === "always";
}

function nudgeErrCodeOf(body: unknown): number | null {
  const value = readField(body, "errCode");
  return typeof value === "number" && Number.isInteger(value) && value !== 0
    ? value
    : null;
}

// The text the rules read: the flattened Error, else the errors joined, else
// a problem-details title.
function ruleTextOf(body: unknown): string | null {
  const text = readField(body, "error");
  if (typeof text === "string" && text.length > 0) return text;
  const errors = readField(body, "errors");
  if (
    Array.isArray(errors) &&
    errors.length > 0 &&
    errors.every((entry) => typeof entry === "string")
  ) {
    const joined = errors.join(",");
    if (joined.length > 0) return joined;
  }
  const title = readField(body, "title");
  return typeof title === "string" && title.length > 0 ? title : null;
}

function serverMessageOf(body: unknown): string | null {
  const text = ruleTextOf(body);
  if (text !== null) return text;
  return typeof body === "string" && body.length > 0 ? body : null;
}

function codeFromNudgeCode(errCode: number): NudgeErrorCode {
  switch (errCode) {
    case 101:
    case 102:
      return "unauthorized";
    case 112:
    case 113:
    case 137:
    case 139:
      return "not-found";
    default:
      return POLICY_CODES.has(errCode) ? "rejected" : "invalid";
  }
}

function codeFromText(text: string | null): NudgeErrorCode | null {
  if (text === null) return null;
  if (
    text.startsWith("API KEY not found") ||
    text.includes("is not whitelisted")
  ) {
    return "unauthorized";
  }
  if (
    text.startsWith("Nudge not found") ||
    text === "Nudge is not active" ||
    text.startsWith("No active template found for TemplateId") ||
    (text.startsWith(WHATSAPP_TEMPLATE) && text.endsWith(NOT_FOUND_END))
  ) {
    return "not-found";
  }
  if (text.startsWith("Rate limit exceeded")) return "rate-limited";
  if (
    text === "Not Enough Balance" ||
    text.startsWith("Notification is not allowed for this country code") ||
    text.startsWith("These merge tags are required") ||
    text.startsWith("Missing merge tags")
  ) {
    return "invalid";
  }
  return null;
}

function codeFromBody(body: unknown): NudgeErrorCode {
  const errCode = nudgeErrCodeOf(body);
  if (errCode !== null) return codeFromNudgeCode(errCode);
  return codeFromText(ruleTextOf(body)) ?? "invalid";
}

function saysServerFault(body: unknown): boolean {
  const code = readField(body, "code");
  return typeof code === "number" && code >= 500;
}

function retryAfterFromText(text: string | null): number | null {
  const match = text === null ? null : RETRY_AFTER_TEXT.exec(text);
  if (match === null) return null;
  const [, days = "0", hours = "0", minutes = "0", seconds = "0", fraction] =
    match;
  const whole =
    Number(days) * 86_400 +
    Number(hours) * 3600 +
    Number(minutes) * 60 +
    Number(seconds);
  return fraction !== undefined && NON_ZERO.test(fraction) ? whole + 1 : whole;
}

type LogId =
  | { readonly kind: "one"; readonly id: string }
  | { readonly kind: "none" }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "unreadable" };

// A log id field holds one GUID, nothing, an error text in place of an id,
// or something that is not one log: several ids, null, no field.
function readLogId(value: unknown): LogId {
  if (typeof value !== "string") return { kind: "unreadable" };
  if (GUID.test(value)) return { kind: "one", id: value };
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return { kind: "none" };
  return parts.every((part) => GUID.test(part))
    ? { kind: "unreadable" }
    : { kind: "text", text: value };
}

function refusedLeg(
  channel: NudgeChannel,
  code: NudgeErrorCode,
  errCode: number | null,
  id: unknown,
): SendLeg {
  return {
    channel,
    accepted: false,
    code,
    nudgeErrCode: errCode,
    notificationLogId: isGuid(id) ? id : null,
  };
}

function readLeg(value: unknown): SendLeg | undefined {
  if (!isRecord(value)) return;
  const code = readField(value, "channel");
  const channel = LEG_CHANNELS.find((_name, index) => index === code);
  if (channel === undefined) return;
  const errCode = nudgeErrCodeOf(value);
  const errors = readField(value, "errors");
  const id = readField(value, "notificationLogId");
  if (errCode !== null) {
    return refusedLeg(channel, codeFromNudgeCode(errCode), errCode, id);
  }
  if (errors !== undefined && errors !== null) {
    const first: unknown = Array.isArray(errors) ? errors[0] : undefined;
    const fromText = codeFromText(typeof first === "string" ? first : null);
    return refusedLeg(channel, fromText ?? "invalid", null, id);
  }
  // errCode 0 and no errors: sent, unless the id says otherwise.
  const logId = readLogId(id ?? "");
  switch (logId.kind) {
    case "one":
      return { channel, accepted: true, notificationLogId: logId.id };
    case "none":
      return refusedLeg(channel, "rejected", null, null);
    case "text":
      return refusedLeg(channel, "invalid", null, null);
    default:
      return refusedLeg(channel, "server", null, null);
  }
}

interface Legs {
  readonly legs: readonly SendLeg[];
  /** false when an entry could not be read: its channel is not 0 to 4. */
  readonly complete: boolean;
}

// The Results of a send-family body, without the leg of the requested
// channel, which the envelope reports. Nudge puts that leg first.
function readLegs(body: unknown, channel: NudgeChannel | undefined): Legs {
  const results = readField(body, "results");
  if (!Array.isArray(results)) return { legs: [], complete: true };
  const read = (results as unknown[]).map((entry) => readLeg(entry));
  const own =
    channel === undefined
      ? 0
      : read.findIndex((leg) => leg?.channel === channel);
  const legs = read.filter(
    (leg, index): leg is SendLeg => leg !== undefined && index !== own,
  );
  return { legs, complete: !read.includes(undefined) };
}

/**
 * The legs an account rule added to a single send, or undefined when one of
 * them cannot be read.
 */
export function readFanOut(
  body: unknown,
  channel?: NudgeChannel,
): readonly SendLeg[] | undefined {
  const { legs, complete } = readLegs(body, channel);
  return complete ? legs : undefined;
}

interface MultiLegs {
  /** One leg per requested channel, in request order; as sent when the request is not known. */
  readonly legs: readonly SendLeg[];
  /** What Nudge said of each leg that was read, for the error. */
  readonly texts: ReadonlyMap<SendLeg, string | null>;
  /** false when an entry is unreadable, given twice, or on a channel that was not asked for. */
  readonly complete: boolean;
}

const NO_LEG = {
  accepted: false,
  code: "server",
  nudgeErrCode: null,
  notificationLogId: null,
} as const;

// The Results of an explicit channel list. A requested channel Nudge did not
// answer for gets a leg that says so: nothing proves it was not sent.
function readMulti(
  results: readonly unknown[],
  channels: readonly NudgeChannel[] | undefined,
): MultiLegs {
  const texts = new Map<SendLeg, string | null>();
  const read: SendLeg[] = [];
  for (const entry of results) {
    const leg = readLeg(entry);
    if (leg === undefined) continue;
    read.push(leg);
    texts.set(leg, ruleTextOf(entry));
  }
  const answered = read.map((leg) => leg.channel);
  const complete =
    read.length === results.length &&
    new Set(answered).size === answered.length &&
    (channels === undefined ||
      answered.every((channel) => channels.includes(channel)));
  if (channels === undefined || !complete) {
    return { legs: read, texts, complete };
  }
  const legs = channels.map(
    (channel) =>
      read.find((leg) => leg.channel === channel) ?? { channel, ...NO_LEG },
  );
  return { legs, texts, complete };
}

/**
 * The legs of a multi-channel answer, one per requested channel in request
 * order, or undefined when the body does not hold exactly those.
 */
export function readMultiLegs(
  body: unknown,
  channels?: readonly NudgeChannel[],
): readonly SendLeg[] | undefined {
  const results = readField(body, "results");
  if (!Array.isArray(results)) return;
  const { legs, complete } = readMulti(results, channels);
  return complete ? legs : undefined;
}

interface Answer {
  readonly operation: string;
  readonly response: NudgeResponse;
  readonly replaySafe: boolean;
  readonly fanOut: readonly SendLeg[];
}

function build(
  answer: Answer,
  code: NudgeErrorCode,
  extra?: {
    readonly notificationLogId: string | null;
    readonly serverMessage?: string | null;
    /** The leg that decided the code: its number and its text stand in for the envelope's. */
    readonly leg?: { readonly nudgeErrCode: number | null };
  },
): NudgeError {
  const { response } = answer;
  const retryAfter = response.headers.get("retry-after");
  let retryAfterSeconds: number | null = null;
  if (code === "rate-limited") {
    retryAfterSeconds =
      retryAfter !== null && DIGITS.test(retryAfter)
        ? Number(retryAfter)
        : retryAfterFromText(
            extra?.leg === undefined
              ? ruleTextOf(response.body)
              : (extra.serverMessage ?? null),
          );
  }
  return new NudgeError({
    code,
    operation: answer.operation,
    status: response.status,
    nudgeErrCode:
      extra?.leg === undefined
        ? nudgeErrCodeOf(response.body)
        : extra.leg.nudgeErrCode,
    serverMessage:
      extra?.serverMessage === undefined
        ? serverMessageOf(response.body)
        : extra.serverMessage,
    notificationLogId: extra?.notificationLogId ?? null,
    retryAfterSeconds,
    fanOut: answer.fanOut,
    replaySafe: answer.replaySafe,
  });
}

// A 2xx send-family body that does not say hasErrors.
function classifySendSuccess(
  answer: Answer,
  rules: OperationRules,
): NudgeError | null {
  const { body } = answer.response;
  const errors = readField(body, "errors");
  if (isRecord(errors)) {
    const [first] = Object.keys(errors);
    if (first !== undefined) {
      const entry = errors[first];
      return build(answer, "rejected", {
        notificationLogId: first,
        serverMessage:
          typeof entry === "string" && entry.length > 0 ? entry : null,
      });
    }
  }
  const logId = readLogId(readField(body, "notificationLogId"));
  switch (logId.kind) {
    case "one":
      // A code nobody can check is not a result.
      return rules.session === true &&
        !isSessionId(readField(body, "otpSessionId"))
        ? build(answer, "server", { notificationLogId: null })
        : null;
    case "none":
      // Nothing was queued.
      return build(answer, "rejected", { notificationLogId: null });
    case "text":
      return build(answer, "invalid", {
        notificationLogId: null,
        serverMessage: logId.text,
      });
    default:
      return build(answer, "server", { notificationLogId: null });
  }
}

function classifySuccess(
  answer: Answer,
  rules: OperationRules | undefined,
): NudgeError | null {
  const { body } = answer.response;
  const expected =
    rules?.body === "array" ? Array.isArray(body) : isRecord(body);
  if (!expected) return build(answer, "server");

  if (readField(body, "hasErrors") === true) {
    if (saysServerFault(body)) return build(answer, "server");
    const errCode = nudgeErrCodeOf(body);
    if (
      rules?.sendFamily === true &&
      errCode !== null &&
      POLICY_CODES.has(errCode)
    ) {
      const id = readField(body, "notificationLogId");
      return build(answer, "rejected", {
        notificationLogId: isGuid(id) ? id : null,
      });
    }
    return build(answer, codeFromBody(body));
  }
  const data = readField(body, "data");
  if (rules?.notFoundData !== undefined && data === rules.notFoundData) {
    return build(answer, "not-found", {
      notificationLogId: null,
      serverMessage: rules.notFoundData,
    });
  }
  // An import that made no group is not a result.
  if (rules?.file === true && !isGroupId(readField(data, "recipientGroupId"))) {
    return build(answer, "server");
  }
  return rules?.sendFamily === true ? classifySendSuccess(answer, rules) : null;
}

function classifyAnswer(
  answer: Answer,
  rules: OperationRules | undefined,
): NudgeError | null {
  const { status, body } = answer.response;
  if (status >= 200 && status <= 299) return classifySuccess(answer, rules);
  if (status === 401 || status === 403 || status === 498 || status === 499) {
    return build(answer, "unauthorized");
  }
  if (status === 409) return build(answer, "conflict");
  if (status === 429) return build(answer, "rate-limited");
  if (
    status === 400 &&
    rules?.faultText !== undefined &&
    ruleTextOf(body) === rules.faultText
  ) {
    return build(answer, "server");
  }
  if (status === 413) return build(answer, "invalid");
  // An import that refuses its file answers 420, or 500 around the data of
  // an import that made no group: both read as a refused file. A 500
  // without data is a failure of the service.
  if (
    rules?.file === true &&
    (status === 420 || (status === 500 && isRecord(readField(body, "data"))))
  ) {
    return build(answer, "invalid");
  }
  if (status >= 500) {
    const text = ruleTextOf(body);
    if (rules?.sendFamily === true && text?.startsWith(FAILED_EMAIL) === true) {
      // A log id in place of a reason: Nudge wrote the log and sent nothing.
      const id = text.slice(FAILED_EMAIL.length);
      return GUID.test(id)
        ? build(answer, "rejected", { notificationLogId: id })
        : build(answer, "invalid");
    }
    return build(answer, codeFromText(text) ?? "server");
  }
  if (saysServerFault(body)) return build(answer, "server");
  // A failure that names neither a code nor a text and says hasErrors false
  // is read as a failure of the service, not as a refusal.
  if (
    nudgeErrCodeOf(body) === null &&
    ruleTextOf(body) === null &&
    readField(body, "hasErrors") === false
  ) {
    return build(answer, "server");
  }
  // A code Nudge gives says more than a text, here as everywhere.
  if (
    nudgeErrCodeOf(body) === null &&
    rules?.notFoundTexts?.includes(ruleTextOf(body) ?? "") === true
  ) {
    return build(answer, "not-found");
  }
  return build(answer, codeFromBody(body));
}

// An explicit channel list: the envelope states no error whatever
// happened, so the legs alone say what was sent.
function classifyMulti(
  answer: Answer,
  rules: OperationRules,
  channels: readonly NudgeChannel[] | undefined,
): NudgeError | null {
  const { status, body } = answer.response;
  const results = readField(body, "results");
  if (!Array.isArray(results)) {
    // No legs: the whole call was refused, or the answer is not one.
    return status >= 200 && status <= 299
      ? build(answer, "server")
      : classifyAnswer(answer, rules);
  }
  const { legs, texts, complete } = readMulti(results, channels);
  const withLegs: Answer = { ...answer, fanOut: legs };
  // Nothing of the envelope is read, its error number included.
  const none = {
    notificationLogId: null,
    serverMessage: null,
    leg: { nudgeErrCode: null },
  };
  if (!complete) return build(withLegs, "server", none);
  if (legs.some((leg) => leg.accepted)) return null;
  // A policy outcome is the answer only when every leg is one; otherwise
  // the first leg that failed says why nothing was sent.
  const failed =
    legs.find((leg) => !leg.accepted && leg.code !== "rejected") ?? legs[0];
  // A wait says a repeat is safe, so it is the answer only when every leg
  // is known: a leg Nudge did not answer for may have been sent.
  const unknown = legs.find((leg) => !leg.accepted && leg.code === "server");
  const decisive =
    failed !== undefined && !failed.accepted && failed.code === "rate-limited"
      ? (unknown ?? failed)
      : failed;
  if (decisive === undefined || decisive.accepted) {
    return build(withLegs, "server", none);
  }
  return build(withLegs, decisive.code, {
    notificationLogId: null,
    serverMessage: texts.get(decisive) ?? null,
    leg: decisive,
  });
}

export function classifyResponse(
  operation: string,
  response: NudgeResponse,
  context?: ClassifyContext,
): NudgeError | null {
  const rules = rulesOf(operation);
  const replaySafe = isReplaySafe(operation, context);
  if (rules?.multi === true) {
    return classifyMulti(
      { operation, response, replaySafe, fanOut: [] },
      rules,
      context?.channels,
    );
  }
  if (rules?.sendFamily !== true) {
    return classifyAnswer(
      { operation, response, replaySafe, fanOut: [] },
      rules,
    );
  }
  const { legs, complete } = readLegs(response.body, context?.channel);
  const answer: Answer = { operation, response, replaySafe, fanOut: legs };
  // An added leg is on one of the five channels, so a leg on another one
  // means the body is not what it seems.
  return complete ? classifyAnswer(answer, rules) : build(answer, "server");
}

export function classifyNoResponse(
  operation: string,
  error: unknown,
  callerSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal,
  context?: ClassifyContext,
): unknown {
  if (callerSignal?.aborted === true) return callerSignal.reason;
  // A transport that refuses a request says so itself. What it cannot know
  // is whether a repeat of this request is safe: that is decided here.
  if (isNudgeError(error)) {
    if (
      !error.retryable ||
      error.code === "rate-limited" ||
      isReplaySafe(operation, context)
    ) {
      return error;
    }
    return new NudgeError({
      code: error.code,
      operation: error.operation,
      status: error.status,
      retryAfterSeconds: error.retryAfterSeconds,
      nudgeErrCode: error.nudgeErrCode,
      notificationLogId: error.notificationLogId,
      serverMessage: error.serverMessage,
      fanOut: error.fanOut,
      replaySafe: false,
      cause: error.cause,
    });
  }
  return new NudgeError({
    code: timeoutSignal.aborted ? "timeout" : "network",
    operation,
    replaySafe: isReplaySafe(operation, context),
    cause: error,
  });
}
