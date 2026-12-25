import { isRecord, readField } from "./classify.js";
import { ATTACHMENT_MIME_TYPES } from "./send.js";
import {
  CHANNEL_CODE,
  channelFromCode,
  fromWireTags,
  isBlank,
} from "./wire.js";
import type {
  NudgeRequest,
  NudgeResponse,
  NudgeTransport,
} from "./classify.js";
import type {
  EmailAttachment,
  EmailExtras,
  SendCollections,
  SendInput,
} from "./send.js";
import type { NudgeChannel, NudgeRef, NudgeSendChannel } from "./wire.js";

export interface FakeTemplate {
  readonly externalRef: string;
  /**
   * A send finds a record on email, sms, whatsapp or ivr; push is never
   * sent. An import and a launch find a record on any of the five.
   */
  readonly channel: NudgeChannel;
  readonly mergeTags: readonly string[];
  /** Lets a call by nudgeId find this record. Unique per channel. */
  readonly nudgeId?: number;
}

export interface FakeTransportOptions {
  readonly templates: readonly FakeTemplate[];
  readonly intercept?: (request: NudgeRequest) => NudgeResponse | undefined;
}

export interface FakeOtp {
  readonly otpSessionId: number;
  readonly code: string;
}

export interface FakeNudgeTransport extends NudgeTransport {
  /** Accepted `send` calls. A direct, a multi-channel and an OTP send are not listed. */
  readonly sent: readonly SendInput[];
  readonly requests: readonly NudgeRequest[];
  /** Codes issued by otp.send. */
  readonly otps: readonly FakeOtp[];
}

const NOT_FOUND = "Nudge not found for the given nudgeExternalRef and channel.";
const UNKNOWN_ID = "Nudge not found";
const UNKNOWN_ID_ERR_CODE = 112;
const UNKNOWN_REF_ERR_CODE = 139;
const MERGE_TAG_ERR_CODE = 115;
const OTP_TAG = "otp";
const MISSING_OTP_TAG = "Template does not contain required %OTP% tag.";
const OTP_EXPIRES_AT = "2099-12-31T23:59:59Z";
// The code of session n is FIRST_OTP_CODE + n: six digits, no leading zero.
const FIRST_OTP_CODE = 100_000;
// The wrong codes a session takes, and the count its RemainingAttempts starts
// from. A check that comes after them is blocked, whatever its code.
const OTP_WRONG_CODES = 5;
const MAX_COPY_ADDRESSES = 3;
// What a send without a nudge never carries.
const NOT_DIRECT_KEYS: readonly string[] = [
  "nudgeId",
  "nudgeExternalRef",
  "multiChannel",
  "idempotencyKey",
  "collections",
  "generateOtp",
];
// What a send by a channel list never carries.
const NOT_MULTI_KEYS: readonly string[] = [
  "channel",
  "nudgeId",
  "generateOtp",
  "expirySeconds",
  "otpLength",
  "templateId",
  "template",
  "senderEmail",
  "senderName",
  "senderNumber",
  "replyTo",
];
const MIN_MULTI_CHANNELS = 2;
// A key of a channel list is two characters shorter than a send's 200.
const MAX_MULTI_KEY_LENGTH = 198;
// What an import and a launch send, as the SDK writes them.
const IMPORT_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,149}\.csv$/;
const IMPORT_CONTENT_TYPE = "text/csv";
const NOT_A_DELIMITER = /[\uD800-\uDFFF".]/;
const CHANNEL_NUMBER = /^[0-4]$/;
const NUDGE_ID_TEXT = /^[1-9]\d*$/;
const SCHEDULED_AT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
// The names of Nudge's channels as its import route writes them in a refusal.
const IMPORT_CHANNEL_NAMES: Readonly<Record<NudgeChannel, string>> = {
  email: "Email",
  sms: "Sms",
  whatsapp: "WhatsApp",
  push: "Push",
  ivr: "Ivr",
};
const LOG_ID_PREFIX = "00000000-0000-4000-8000-";
const LOG_ID_DIGITS = 12;

function logId(n: number): string {
  return `${LOG_ID_PREFIX}${String(n).padStart(LOG_ID_DIGITS, "0")}`;
}

function isNudgeId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function assertTemplates(templates: readonly FakeTemplate[]): void {
  for (const [index, template] of templates.entries()) {
    const { externalRef, channel, nudgeId } = template;
    const repeated = templates
      .slice(0, index)
      .some(
        (earlier) =>
          earlier.externalRef === externalRef && earlier.channel === channel,
      );
    if (repeated) {
      throw new Error(
        `fake transport: duplicate template ${externalRef}/${channel}`,
      );
    }
    if (nudgeId !== undefined) {
      if (!isNudgeId(nudgeId)) {
        throw new Error(
          `fake transport: template ${externalRef}/${channel} has an unusable nudgeId`,
        );
      }
      const repeatedId = templates
        .slice(0, index)
        .some(
          (earlier) =>
            earlier.nudgeId === nudgeId && earlier.channel === channel,
        );
      if (repeatedId) {
        throw new Error(
          `fake transport: duplicate template nudgeId ${nudgeId}/${channel}`,
        );
      }
    }
    for (const [tagIndex, tag] of template.mergeTags.entries()) {
      if (template.mergeTags.slice(0, tagIndex).includes(tag)) {
        throw new Error(
          `fake transport: template ${externalRef}/${channel} lists ${tag} twice`,
        );
      }
    }
  }
}

function refused(text: string, errCode?: number): NudgeResponse {
  return {
    status: 400,
    headers: new Headers(),
    body: {
      HasErrors: true,
      Code: 400,
      ...(errCode === undefined ? {} : { ErrCode: errCode }),
      Error: text,
    },
  };
}

// A refusal of a route that answers Nudge's envelope as it is, not flattened.
// Some refusals carry data: null and others have no data key, as Nudge
// answers them. Nudge writes a new errorGuid on every error; the fake has no
// randomness, so it writes one id.
function refusedEnvelope(
  text: string,
  errCode: number,
  withData: boolean,
): NudgeResponse {
  return {
    status: 400,
    headers: new Headers(),
    body: {
      ...(withData ? { data: null } : {}),
      code: 400,
      errCode,
      errors: [text],
      hasErrors: true,
      errorGuid: logId(0),
    },
  };
}

function acceptedEnvelope(data?: unknown): NudgeResponse {
  return {
    status: 200,
    headers: new Headers(),
    body: {
      ...(data === undefined ? {} : { data }),
      code: 200,
      errCode: 0,
      errors: [],
      hasErrors: false,
      errorGuid: null,
    },
  };
}

/** What the fake needs of an import: where the file goes and what it is called. */
interface Import {
  readonly channel: NudgeChannel;
  readonly target:
    | { readonly externalRef: string }
    | { readonly nudgeIds: readonly number[] };
  readonly fileName: string;
}

// The value of a text part of that name. A part is read as unknown: a
// transport is handed whatever its caller built.
function textPart(part: unknown, name: string): string | undefined {
  if (!isRecord(part) || part.name !== name) return;
  return typeof part.value === "string" ? part.value : undefined;
}

// One ref, or one or more ids, none twice.
function readImportTarget(
  parts: readonly unknown[],
): Import["target"] | undefined {
  const [first] = parts;
  const externalRef = textPart(first, "NudgeExternalRef");
  if (parts.length === 1 && externalRef !== undefined) {
    return isBlank(externalRef) ? undefined : { externalRef };
  }
  const nudgeIds: number[] = [];
  for (const part of parts) {
    const text = textPart(part, "NudgeIds");
    const id = Number(text);
    if (
      text === undefined ||
      !NUDGE_ID_TEXT.test(text) ||
      !isNudgeId(id) ||
      nudgeIds.includes(id)
    ) {
      return;
    }
    nudgeIds.push(id);
  }
  return nudgeIds.length === 0 ? undefined : { nudgeIds };
}

// The name of a file part importRequest can make, or undefined.
function readImportFileName(part: unknown): string | undefined {
  if (!isRecord(part) || part.name !== "File") return;
  const { filename, contentType, content } = part;
  return typeof filename === "string" &&
    IMPORT_FILE_NAME.test(filename) &&
    contentType === IMPORT_CONTENT_TYPE &&
    content instanceof Uint8Array &&
    content.length > 0
    ? filename
    : undefined;
}

/**
 * Reads a form importRequest can make, or undefined: Channel, Delimiter, the
 * reference and File, in that order and nothing else. The file is not parsed.
 */
function readImportForm(form: unknown): Import | undefined {
  if (!Array.isArray(form)) return;
  const parts: readonly unknown[] = form;
  const [channelPart, delimiterPart] = parts;
  const code = textPart(channelPart, "Channel");
  const delimiter = textPart(delimiterPart, "Delimiter");
  const target = readImportTarget(parts.slice(2, -1));
  const fileName = readImportFileName(parts.at(-1));
  if (
    code === undefined ||
    !CHANNEL_NUMBER.test(code) ||
    delimiter === undefined ||
    delimiter.length !== 1 ||
    isBlank(delimiter) ||
    NOT_A_DELIMITER.test(delimiter) ||
    target === undefined ||
    fileName === undefined
  ) {
    return;
  }
  const channel = channelFromCode(Number(code));
  return channel === undefined ? undefined : { channel, target, fileName };
}

/** What the fake needs of a launch: which nudge, on which channel. */
interface Launch {
  readonly channel: NudgeChannel;
  readonly ref: NudgeRef;
}

/**
 * Reads a body launchRequest can make, or undefined: a channel number, one
 * reference, and both schedule fields or neither.
 */
function readLaunchBody(body: unknown): Launch | undefined {
  const channel = channelFromCode(readField(body, "channel"));
  const ref = readNudgeRef(body);
  const scheduledAt = readOptional(body, "scheduledAt", readText);
  const timeZone = readOptional(body, "ianaTimeZoneId", readFilled);
  if (
    channel === undefined ||
    ref === undefined ||
    (ref.externalRef !== undefined && isBlank(ref.externalRef)) ||
    scheduledAt === undefined ||
    timeZone === undefined ||
    (scheduledAt.value === undefined) !== (timeZone.value === undefined) ||
    (scheduledAt.value !== undefined && !SCHEDULED_AT.test(scheduledAt.value))
  ) {
    return;
  }
  return { channel, ref };
}

/** What a key remembers: the log, and the session when the send issued a code. */
interface Remembered {
  readonly notificationLogId: string;
  readonly otpSessionId?: number;
}

interface OtpSession {
  readonly code: number;
  wrongCodes: number;
  used: boolean;
}

function unreadable(operation: string): NudgeResponse {
  return refused(`fake transport: unreadable ${operation} body`);
}

// A direct SMS send answers a session of 0.
function acceptedDirect(
  notificationLogId: string,
  channel: NudgeChannel,
): NudgeResponse {
  return {
    status: 200,
    headers: new Headers(),
    body: {
      HasErrors: false,
      Code: 200,
      NotificationLogId: notificationLogId,
      ...(channel === "sms" ? { OtpSessionId: 0 } : {}),
    },
  };
}

function accepted(first: Remembered): NudgeResponse {
  return {
    status: 200,
    headers: new Headers(),
    body: {
      HasErrors: false,
      Code: 200,
      NotificationLogId: first.notificationLogId,
      ...(first.otpSessionId === undefined
        ? {}
        : { OtpSessionId: first.otpSessionId, ExpiresAt: OTP_EXPIRES_AT }),
    },
  };
}

function checked(
  status: string,
  reason: string,
  remainingAttempts: number,
): NudgeResponse {
  return {
    status: 200,
    headers: new Headers(),
    body: {
      HasErrors: false,
      Code: 200,
      Status: status,
      Reason: reason,
      RemainingAttempts: remainingAttempts,
    },
  };
}

function isOptionalInteger(value: unknown): boolean {
  return value === undefined || value === null || Number.isInteger(value);
}

/** Whether a send body asks for a code the way otp.send does. */
function asksForOtp(body: unknown): boolean {
  return (
    readField(body, "generateOtp") === true &&
    isOptionalInteger(readField(body, "expirySeconds")) &&
    isOptionalInteger(readField(body, "otpLength"))
  );
}

// The order of the checks: the session, used, blocked, then the comparison.
function checkOtp(
  sessions: ReadonlyMap<number, OtpSession>,
  body: unknown,
): NudgeResponse {
  // A field left out reads as 0.
  const id = readField(body, "otpSessionId") ?? 0;
  const code = readField(body, "code") ?? 0;
  if (!isRecord(body) || typeof id !== "number" || typeof code !== "number") {
    return unreadable("otp.verify");
  }
  if (id <= 0) return refused("Invalid otp session id");
  if (code <= 0) return refused("Invalid otp code");
  const session = sessions.get(id);
  if (session === undefined) {
    return checked("Failed", "Invalid OtpSessionId", 0);
  }
  if (session.used) {
    return checked(
      "Expired",
      "Otp Expired",
      OTP_WRONG_CODES - session.wrongCodes,
    );
  }
  if (session.wrongCodes >= OTP_WRONG_CODES) {
    return checked(
      "Blocked",
      "Invalid Attempts Exceeded",
      OTP_WRONG_CODES - session.wrongCodes,
    );
  }
  if (session.code === code) {
    session.used = true;
    return checked("Verified", "Matched", OTP_WRONG_CODES - session.wrongCodes);
  }
  session.wrongCodes += 1;
  return checked("Failed", "Not matched", OTP_WRONG_CODES - session.wrongCodes);
}

/** Reads an optional field: null or missing is absent, an unreadable one is a fault. */
function readOptional<T>(
  body: unknown,
  name: string,
  read: (field: unknown) => T | undefined,
): { readonly value: T | undefined } | undefined {
  const field = readField(body, name);
  if (field === undefined || field === null) {
    return { value: undefined };
  }
  const value = read(field);
  return value === undefined ? undefined : { value };
}

function readText(field: unknown): string | undefined {
  return typeof field === "string" ? field : undefined;
}

// The addresses of emailCc or emailBcc, which the SDK joins with a comma.
// Nudge refuses more than 3.
function readCopyAddresses(field: unknown): readonly string[] | undefined {
  if (typeof field !== "string") return;
  const addresses = field.split(",");
  return addresses.length <= MAX_COPY_ADDRESSES &&
    addresses.every((address) => !isBlank(address))
    ? addresses
    : undefined;
}

function fromBase64(text: string): Uint8Array | undefined {
  try {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  } catch {
    return;
  }
}

// Nudge refuses a file name without a dot. The rest is what the SDK sends:
// a list that is not empty, and content in every attachment.
function readAttachments(
  field: unknown,
): readonly EmailAttachment[] | undefined {
  if (!Array.isArray(field) || field.length === 0) return;
  const attachments: EmailAttachment[] = [];
  for (const item of field as unknown[]) {
    const fileName = readField(item, "fileName");
    const type = readField(item, "mimeType");
    const mimeType = ATTACHMENT_MIME_TYPES.find((allowed) => allowed === type);
    const base64 = readField(item, "content");
    const content = typeof base64 === "string" ? fromBase64(base64) : undefined;
    if (
      typeof fileName !== "string" ||
      !fileName.includes(".") ||
      mimeType === undefined ||
      content === undefined ||
      content.length === 0
    ) {
      return;
    }
    attachments.push({ fileName, mimeType, content });
  }
  return attachments;
}

// A name given twice is refused, and a record cannot hold it. Names that
// differ only in case are refused too: the SDK sends none.
function readCollections(field: unknown): SendCollections | undefined {
  if (!Array.isArray(field)) return;
  const collections = new Map<string, Record<string, string>[]>();
  const seen = new Set<string>();
  for (const item of field as unknown[]) {
    const name = readField(item, "name");
    const rows = readField(item, "rows");
    if (typeof name !== "string" || seen.has(name.toLowerCase())) return;
    seen.add(name.toLowerCase());
    if (!Array.isArray(rows)) return;
    const read: Record<string, string>[] = [];
    for (const row of rows as unknown[]) {
      const tags = fromWireTags(readField(row, "mergeTags"));
      if (tags === undefined) return;
      read.push(tags);
    }
    collections.set(name, read);
  }
  return Object.fromEntries(collections);
}

/** The e-mail extras of a body, each under its key only when the body has it. */
function readEmailExtras(
  body: unknown,
): (EmailExtras & { readonly collections?: SendCollections }) | undefined {
  const cc = readOptional(body, "emailCc", readCopyAddresses);
  const bcc = readOptional(body, "emailBcc", readCopyAddresses);
  const attachments = readOptional(body, "emailAttachments", readAttachments);
  const collections = readOptional(body, "collections", readCollections);
  if (
    cc === undefined ||
    bcc === undefined ||
    attachments === undefined ||
    collections === undefined
  ) {
    return;
  }
  return {
    ...(cc.value === undefined ? {} : { cc: cc.value }),
    ...(bcc.value === undefined ? {} : { bcc: bcc.value }),
    ...(attachments.value === undefined
      ? {}
      : { attachments: attachments.value }),
    ...(collections.value === undefined ||
    Object.keys(collections.value).length === 0
      ? {}
      : { collections: collections.value }),
  };
}

/** Reads the one reference of a body: both, neither or an unusable one is a fault. */
function readNudgeRef(body: unknown): NudgeRef | undefined {
  const externalRef = readField(body, "nudgeExternalRef") ?? undefined;
  const nudgeId = readField(body, "nudgeId") ?? undefined;
  if (nudgeId === undefined) {
    return typeof externalRef === "string" ? { externalRef } : undefined;
  }
  return externalRef === undefined && isNudgeId(nudgeId)
    ? { nudgeId }
    : undefined;
}

function readSendBody(body: unknown): SendInput | undefined {
  const ref = readNudgeRef(body);
  const channel = channelFromCode(readField(body, "channel"));
  const mergeTags = fromWireTags(readField(body, "mergeTags"));
  const idempotencyKey = readOptional(body, "idempotencyKey", readText);
  const recipientId = readOptional(body, "recipientId", readText);
  const extras = readEmailExtras(body);
  if (
    ref === undefined ||
    channel === undefined ||
    channel === "push" ||
    mergeTags === undefined ||
    idempotencyKey === undefined ||
    recipientId === undefined ||
    extras === undefined
  ) {
    return;
  }
  const key =
    idempotencyKey.value === undefined
      ? {}
      : { idempotencyKey: idempotencyKey.value };
  const recipient =
    recipientId.value === undefined ? {} : { recipientId: recipientId.value };
  if (channel === "email") {
    const email = readField(body, "toEmailAddress");
    if (typeof email !== "string") return;
    return {
      ...ref,
      channel,
      to: { email },
      mergeTags,
      ...extras,
      ...key,
      ...recipient,
    };
  }
  const phone = readField(body, "toPhoneNumber");
  // The extras are e-mail fields, and the SDK sends them on no other channel.
  if (typeof phone !== "string" || Object.keys(extras).length > 0) return;
  if (channel === "sms") {
    return { ...ref, channel, to: { phone }, mergeTags, ...key, ...recipient };
  }
  // Nudge keeps no key on WhatsApp and IVR, and the SDK sends it none.
  if (idempotencyKey.value !== undefined) return;
  // Nudge fails a blank tag value on WhatsApp, and the SDK sends it none.
  const blank = Object.values(mergeTags).some((value) => isBlank(value));
  if (channel === "whatsapp" && blank) return;
  return { ...ref, channel, to: { phone }, mergeTags, ...recipient };
}

function readFilled(field: unknown): string | undefined {
  return typeof field === "string" && !isBlank(field) ? field : undefined;
}

function readTemplateId(field: unknown): number | undefined {
  return isNudgeId(field) ? field : undefined;
}

// The inline content of a channel: subject and bodyHtml for e-mail,
// bodyPlain alone for SMS, none for WhatsApp.
function isInlineTemplate(template: unknown, channel: NudgeChannel): boolean {
  if (!isRecord(template)) return false;
  const [subject, html, plain] = ["subject", "bodyHtml", "bodyPlain"].map(
    (name) => readOptional(template, name, readFilled),
  );
  if (subject === undefined || html === undefined || plain === undefined) {
    return false;
  }
  const email = subject.value !== undefined && html.value !== undefined;
  if (channel === "email") return email && plain.value === undefined;
  return (
    channel === "sms" &&
    subject.value === undefined &&
    html.value === undefined &&
    plain.value !== undefined
  );
}

// The sender fields of a channel. The SDK sends a reply address with every
// e-mail sender, a name only with one, and no sender on WhatsApp.
function hasDirectSender(body: unknown, channel: NudgeChannel): boolean {
  const [email, name, replyTo, phone] = [
    "senderEmail",
    "senderName",
    "replyTo",
    "senderNumber",
  ].map((key) => readOptional(body, key, readFilled));
  if (
    email === undefined ||
    name === undefined ||
    replyTo === undefined ||
    phone === undefined
  ) {
    return false;
  }
  const noEmailSender =
    email.value === undefined &&
    name.value === undefined &&
    replyTo.value === undefined;
  if (channel === "sms") return noEmailSender;
  if (channel === "whatsapp") return noEmailSender && phone.value === undefined;
  return (
    phone.value === undefined &&
    (email.value === undefined
      ? name.value === undefined
      : replyTo.value !== undefined)
  );
}

/**
 * The channel of a body directSendRequest can make, or undefined: no nudge
 * and no key, one content form, the channel's own address and sender.
 */
function readDirectChannel(body: unknown): NudgeChannel | undefined {
  if (
    !isRecord(body) ||
    NOT_DIRECT_KEYS.some((key) => (readField(body, key) ?? null) !== null)
  ) {
    return;
  }
  const channel = channelFromCode(readField(body, "channel"));
  const mergeTags = fromWireTags(readField(body, "mergeTags"));
  const recipientId = readOptional(body, "recipientId", readText);
  const templateId = readOptional(body, "templateId", readTemplateId);
  const template = readField(body, "template") ?? undefined;
  const extras = readEmailExtras(body);
  if (
    channel === undefined ||
    channel === "push" ||
    channel === "ivr" ||
    mergeTags === undefined ||
    recipientId === undefined ||
    templateId === undefined ||
    extras === undefined ||
    !hasDirectSender(body, channel)
  ) {
    return;
  }
  const address = readField(
    body,
    channel === "email" ? "toEmailAddress" : "toPhoneNumber",
  );
  // The extras are e-mail fields, and the SDK sends them on no other channel.
  if (
    readFilled(address) === undefined ||
    (channel !== "email" && Object.keys(extras).length > 0)
  ) {
    return;
  }
  const tagValues = Object.values(mergeTags);
  if (templateId.value === undefined) {
    // Nudge fills no tag in inline SMS text, and the SDK sends it none.
    const tagless = channel === "email" || tagValues.length === 0;
    return isInlineTemplate(template, channel) && tagless ? channel : undefined;
  }
  // Nudge fails a blank tag value on WhatsApp, and the SDK sends it none.
  const blank = tagValues.some((value) => isBlank(value));
  return template === undefined && !(channel === "whatsapp" && blank)
    ? channel
    : undefined;
}

function isAbsent(field: unknown): boolean {
  return field === undefined || field === null;
}

/** What the fake needs of a send by a channel list. */
interface MultiSend {
  readonly externalRef: string;
  readonly channels: readonly NudgeSendChannel[];
  readonly tagNames: readonly string[];
  readonly idempotencyKey: string | undefined;
}

// 2 to 4 send channels, none twice.
function readMultiChannels(
  field: unknown,
): readonly NudgeSendChannel[] | undefined {
  if (!Array.isArray(field) || field.length < MIN_MULTI_CHANNELS) return;
  const channels: NudgeSendChannel[] = [];
  for (const code of field as unknown[]) {
    const channel = channelFromCode(code);
    if (
      channel === undefined ||
      channel === "push" ||
      channels.includes(channel)
    ) {
      return;
    }
    channels.push(channel);
  }
  return channels;
}

/**
 * Reads a body multiSendRequest can make, or undefined: a ref and a channel
 * list, no single channel and no id, and only the addresses, the key and the
 * e-mail extras its channels use.
 */
function readMultiBody(body: unknown): MultiSend | undefined {
  if (
    !isRecord(body) ||
    NOT_MULTI_KEYS.some((name) => !isAbsent(readField(body, name)))
  ) {
    return;
  }
  const externalRef = readFilled(readField(body, "nudgeExternalRef"));
  const channels = readMultiChannels(readField(body, "multiChannel"));
  const mergeTags = fromWireTags(readField(body, "mergeTags"));
  const key = readOptional(body, "idempotencyKey", readFilled);
  const recipientId = readOptional(body, "recipientId", readText);
  const extras = readEmailExtras(body);
  if (
    externalRef === undefined ||
    channels === undefined ||
    mergeTags === undefined ||
    key === undefined ||
    recipientId === undefined ||
    extras === undefined
  ) {
    return;
  }
  const email = channels.includes("email");
  const phone = channels.some((channel) => channel !== "email");
  const hasAddress = (name: string, wanted: boolean): boolean => {
    const field = readField(body, name);
    return wanted ? readFilled(field) !== undefined : isAbsent(field);
  };
  // Nudge fails a blank tag value on WhatsApp, and the SDK sends it none.
  const blank = Object.values(mergeTags).some((value) => isBlank(value));
  // Only e-mail and SMS keep a key, and the SDK sends one for no other channel.
  const keyed = key.value === undefined || email || channels.includes("sms");
  if (
    !(
      hasAddress("toEmailAddress", email) && hasAddress("toPhoneNumber", phone)
    ) ||
    (!email && Object.keys(extras).length > 0) ||
    (channels.includes("whatsapp") && blank) ||
    !keyed ||
    (key.value !== undefined && key.value.length > MAX_MULTI_KEY_LENGTH)
  ) {
    return;
  }
  return {
    externalRef,
    channels,
    tagNames: Object.keys(mergeTags),
    idempotencyKey: key.value,
  };
}

/** Whether a body read back is one otp.send can make: e-mail or SMS, no extras. */
function isOtpSend(input: SendInput): boolean {
  if (input.channel === "sms") return true;
  return (
    input.channel === "email" &&
    input.cc === undefined &&
    input.bcc === undefined &&
    input.attachments === undefined &&
    input.collections === undefined
  );
}

function describeTags(names: readonly string[]): string {
  return names.length === 0 ? "none" : names.join(", ");
}

/** How the tags of a call differ from the ones a template expects, or undefined when they do not. */
function tagDifference(
  template: FakeTemplate,
  expected: readonly string[],
  names: readonly string[],
): string | undefined {
  const missing = expected.filter((tag) => !names.includes(tag));
  const unexpected = names.filter((name) => !expected.includes(name));
  return missing.length > 0 || unexpected.length > 0
    ? `fake transport: merge tags differ from ${template.externalRef}/${template.channel}: missing ${describeTags(missing)}; unexpected ${describeTags(unexpected)}`
    : undefined;
}

export function createFakeTransport(
  options: FakeTransportOptions,
): FakeNudgeTransport {
  assertTemplates(options.templates);
  const sent: SendInput[] = [];
  const requests: NudgeRequest[] = [];
  const otps: FakeOtp[] = [];
  const sessions = new Map<number, OtpSession>();
  const remembered = new Map<string, Remembered>();
  // The first log id of a keyed multi-channel leg, by channel and key.
  const rememberedLegs = {
    email: new Map<string, string>(),
    sms: new Map<string, string>(),
  };
  // The same file name answers the same group, whatever nudge the file is
  // for.
  const groups = new Map<string, number>();
  let counter = 0;

  function hasRecord(channel: NudgeChannel, ref: NudgeRef): boolean {
    return options.templates.some(
      (candidate) =>
        candidate.channel === channel &&
        (ref.nudgeId === undefined
          ? candidate.externalRef === ref.externalRef
          : candidate.nudgeId === ref.nudgeId),
    );
  }

  function importFile(form: unknown): NudgeResponse {
    const read = readImportForm(form);
    if (read === undefined) return unreadable("batch.import");
    const { channel, target, fileName } = read;
    if ("externalRef" in target) {
      if (!hasRecord(channel, target)) {
        return refusedEnvelope(
          `Nudge not found for NudgeExternalRef '${target.externalRef}' and channel '${IMPORT_CHANNEL_NAMES[channel]}'.`,
          UNKNOWN_REF_ERR_CODE,
          true,
        );
      }
    } else {
      const unknown = target.nudgeIds.filter(
        (nudgeId) => !hasRecord(channel, { nudgeId }),
      );
      if (unknown.length > 0) {
        return refusedEnvelope(
          `Nudges with IDs ${unknown.join(", ")} not found`,
          UNKNOWN_ID_ERR_CODE,
          true,
        );
      }
    }
    const recipientGroupId = groups.get(fileName) ?? groups.size + 1;
    groups.set(fileName, recipientGroupId);
    return acceptedEnvelope({ recipientGroupId, recipientIdWarning: null });
  }

  // A launch by an unknown ref answers error code 139; by an unknown id it
  // answers a text and no code.
  function launch(body: unknown): NudgeResponse {
    const read = readLaunchBody(body);
    if (read === undefined) return unreadable("batch.launch");
    if (hasRecord(read.channel, read.ref)) return acceptedEnvelope();
    return read.ref.nudgeId === undefined
      ? refusedEnvelope(NOT_FOUND, UNKNOWN_REF_ERR_CODE, true)
      : refusedEnvelope(UNKNOWN_ID, 0, false);
  }

  // One leg of a send by a channel list, as Nudge writes it.
  function multiLeg(
    multi: MultiSend,
    channel: NudgeSendChannel,
  ): Record<string, unknown> {
    const code = CHANNEL_CODE[channel];
    const template = options.templates.find(
      (candidate) =>
        candidate.channel === channel &&
        candidate.externalRef === multi.externalRef,
    );
    if (template === undefined) {
      return {
        channel: code,
        errCode: UNKNOWN_REF_ERR_CODE,
        errors: [NOT_FOUND],
      };
    }
    const difference = tagDifference(
      template,
      template.mergeTags,
      multi.tagNames,
    );
    if (difference !== undefined) {
      return {
        channel: code,
        errCode: MERGE_TAG_ERR_CODE,
        errors: [difference],
      };
    }
    // A key is remembered on e-mail and SMS only, apart from the keys of
    // single sends.
    const legs =
      multi.idempotencyKey !== undefined &&
      (channel === "email" || channel === "sms")
        ? rememberedLegs[channel]
        : undefined;
    const replayed = legs?.get(multi.idempotencyKey ?? "");
    if (replayed !== undefined) {
      return { channel: code, notificationLogId: replayed, errCode: 0 };
    }
    counter += 1;
    const notificationLogId = logId(counter);
    legs?.set(multi.idempotencyKey ?? "", notificationLogId);
    return { channel: code, notificationLogId, errCode: 0 };
  }

  // Nudge's answer to a channel list: no error on the envelope whatever the
  // legs say, 200 when a leg was accepted and 400 when none was.
  function sendMulti(body: unknown): NudgeResponse {
    const multi = readMultiBody(body);
    if (multi === undefined) return unreadable("send.multi");
    const results = multi.channels.map((channel) => multiLeg(multi, channel));
    const status = results.some((leg) => leg.errCode === 0) ? 200 : 400;
    return {
      status,
      headers: new Headers(),
      body: {
        HasErrors: false,
        Code: status,
        NotificationLogId: null,
        NudgeExternalRef: multi.externalRef,
        Results: results,
      },
    };
  }

  async function request(call: NudgeRequest): Promise<NudgeResponse> {
    requests.push(call);
    if (options.intercept !== undefined) {
      const scripted = options.intercept(call);
      if (scripted !== undefined) {
        return scripted;
      }
    }
    if (call.operation === "otp.verify") {
      return checkOtp(sessions, call.body);
    }
    if (call.operation === "send.direct") {
      // No catalogue and no replay: the content is in the call, and Nudge
      // keeps no key for it.
      const channel = readDirectChannel(call.body);
      if (channel === undefined) return unreadable(call.operation);
      counter += 1;
      return acceptedDirect(logId(counter), channel);
    }
    if (call.operation === "send.multi") {
      return sendMulti(call.body);
    }
    if (call.operation === "batch.import") {
      return importFile(call.form);
    }
    if (call.operation === "batch.launch") {
      return launch(call.body);
    }
    const otp = call.operation === "otp.send";
    if (call.operation !== "send" && !otp) {
      return refused(
        `fake transport: no response scripted for ${call.operation}`,
      );
    }
    const input = readSendBody(call.body);
    if (
      input === undefined ||
      (otp && !(asksForOtp(call.body) && isOtpSend(input)))
    ) {
      return unreadable(call.operation);
    }
    const template = options.templates.find(
      (candidate) =>
        candidate.channel === input.channel &&
        (input.nudgeId === undefined
          ? candidate.externalRef === input.externalRef
          : candidate.nudgeId === input.nudgeId),
    );
    if (template === undefined) {
      return input.nudgeId === undefined
        ? refused(NOT_FOUND, UNKNOWN_REF_ERR_CODE)
        : refused(UNKNOWN_ID, UNKNOWN_ID_ERR_CODE);
    }
    // Nudge fills the OTP tag of a code it issues, and refuses a template
    // without one.
    const expected = otp
      ? template.mergeTags.filter((tag) => tag.toLowerCase() !== OTP_TAG)
      : template.mergeTags;
    if (otp && expected.length === template.mergeTags.length) {
      return refused(MISSING_OTP_TAG, MERGE_TAG_ERR_CODE);
    }
    const difference = tagDifference(
      template,
      expected,
      Object.keys(input.mergeTags),
    );
    if (difference !== undefined) {
      return refused(difference, MERGE_TAG_ERR_CODE);
    }
    const replayed =
      input.idempotencyKey === undefined
        ? undefined
        : remembered.get(input.idempotencyKey);
    if (replayed !== undefined) {
      return accepted(replayed);
    }
    counter += 1;
    const notificationLogId = logId(counter);
    let first: Remembered = { notificationLogId };
    if (otp) {
      const otpSessionId = otps.length + 1;
      const code = FIRST_OTP_CODE + otpSessionId;
      otps.push({ otpSessionId, code: String(code) });
      sessions.set(otpSessionId, { code, wrongCodes: 0, used: false });
      first = { notificationLogId, otpSessionId };
    } else {
      sent.push(input);
    }
    if (input.idempotencyKey !== undefined) {
      remembered.set(input.idempotencyKey, first);
    }
    return accepted(first);
  }

  return { sent, requests, otps, request };
}
