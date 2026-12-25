import { isRecord, MAX_TIMEOUT_MS, maxTimeoutMsOf } from "./classify.js";
import { NudgeError } from "./errors.js";
import { assertConnectionOptions } from "./http-transport.js";
import {
  ATTACHMENT_MIME_TYPES,
  type DirectSendInput,
  type MultiChannelSendInput,
  type SendInput,
} from "./send.js";
import { isBlank } from "./wire.js";
import type { ContactImportInput, LaunchInput } from "./batch.js";
import type { CallOptions } from "./client.js";
import type { OtpSendInput, OtpVerifyInput } from "./otp.js";
import type {
  PreferenceLinkInput,
  PreferenceLookup,
  PreferenceLookupOperation,
  PreferenceUpdate,
} from "./preferences.js";
import type { StatsBodyInput, StatsDetailsInput, StatsQuery } from "./stats.js";
import type { SurveyQuery } from "./surveys.js";
import type { NudgeChannel, NudgeSendChannel } from "./wire.js";

export interface ClientOptionFields {
  readonly apiKey?: unknown;
  readonly baseUrl?: unknown;
  readonly timeoutMs?: unknown;
  readonly fetch?: unknown;
  readonly transport?: unknown;
}

const WALL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const DIGIT = /[0-9]/;
const MAX_REASON_LENGTH = 100;
const MAX_IDEMPOTENCY_KEY_LENGTH = 200;
// The longest key of a send on a channel list.
const MAX_MULTI_KEY_LENGTH = 198;
const MIN_MULTI_CHANNELS = 2;
const MAX_TOP = 100;
// With click events a page holds at most this many entries. A larger top is
// refused, so that a pager never takes a full page for the last one.
const MAX_TOP_WITH_CLICKS = 25;
const MAX_OTP_EXPIRY_SECONDS = 86_400;
// The lengths of a code the SDK asks for.
const MIN_OTP_LENGTH = 4;
const MAX_OTP_LENGTH = 9;
const MAX_COPY_ADDRESSES = 3;
// The flags of a preference change; the last three are kept against the
// update's one phone number.
const CHANGE_FLAGS: readonly string[] = ["email", "sms", "whatsapp", "ivr"];
const PHONE_FLAGS: readonly string[] = ["sms", "whatsapp", "ivr"];
// The limits of a preference link.
const MAX_LINK_ID_LENGTH = 256;
const MAX_LINK_TYPE_LENGTH = 64;
const MAX_LINK_CATEGORIES = 500;
const MAX_LINK_CATEGORY_LENGTH = 256;
const MAX_LINK_NAME_LENGTH = 256;
const MAX_LINK_EMAIL_LENGTH = 320;
const MAX_LINK_CUSTOM_FIELDS = 500;
// One year: the longest lifetime the SDK asks for.
const MAX_LINK_EXPIRY_MINUTES = 525_600;
// The names of the link's own fields: a custom field cannot have one.
const RESERVED_LINK_FIELDS: readonly string[] = [
  "recipientid",
  "recipienttype",
  "parentrecipientid",
  "parentrecipienttype",
  "urlexpiryinminutes",
  "emailaddress",
];
const EMAIL_AND_SMS: readonly NudgeChannel[] = ["email", "sms"];
const LOG_CHANNELS: readonly NudgeChannel[] = [
  "email",
  "sms",
  "whatsapp",
  "push",
  "ivr",
];
// The channels whose logs have a number to filter by.
const PHONE_LOG_CHANNELS: readonly NudgeChannel[] = ["sms", "whatsapp", "ivr"];
// The filters of a page: a query for one log by its id takes none of them.
const NOT_WITH_LOG_ID: readonly string[] = [
  "recipientId",
  "email",
  "phone",
  "status",
  "nudgeId",
  "from",
  "to",
];
// Push is left out: it has no address.
const SEND_CHANNELS: readonly NudgeSendChannel[] = [
  "email",
  "sms",
  "whatsapp",
  "ivr",
];
// The fields of an e-mail alone.
const EMAIL_ONLY_FIELDS: readonly string[] = [
  "cc",
  "bcc",
  "attachments",
  "collections",
];
const PATH_SEPARATOR = /[/\\]/;
// Nudge sends without a nudge on these three only.
const DIRECT_CHANNELS: readonly NudgeChannel[] = ["email", "sms", "whatsapp"];
// What a send without a nudge does not have: a nudge, a key, collections.
const NOT_DIRECT_FIELDS: readonly string[] = [
  "externalRef",
  "nudgeId",
  "idempotencyKey",
  "collections",
];
// A merge tag as Nudge's templates write one.
const TAG_TOKEN = /%[A-Za-z0-9_]+%/;
// The file names the SDK sends: plain characters and a lower-case ".csv".
const IMPORT_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,149}\.csv$/;
// 200 MiB: Nudge refuses a larger file.
const MAX_IMPORT_BYTES = 209_715_200;
// The most bytes UTF-8 writes for one UTF-16 code unit.
const MAX_UTF8_BYTES_PER_UNIT = 3;
// Half a surrogate pair is no character and is not sent as written. A quote
// would split quoted fields, and a full stop is no delimiter Nudge can use.
// White space is refused apart.
const NOT_A_DELIMITER = /[\uD800-\uDFFF".]/;
// What a launch sends for its schedule, and the names of schedule's own
// fields: beside schedule they would be dropped and the nudge launched now.
const NOT_LAUNCH_FIELDS: readonly string[] = [
  "at",
  "timeZone",
  "scheduledAt",
  "ianaTimeZoneId",
];
// The instants the SDK sends: years 1 to 9999. Outside them a Date writes
// its year with a sign and six digits.
const MIN_INSTANT_MS = -62_135_596_800_000;
const MAX_INSTANT_MS = 253_402_300_799_999;

function fail(operation: string): never {
  throw new NudgeError({ code: "invalid", operation });
}

function requireRecord(
  value: unknown,
  operation: string,
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) return fail(operation);
  return value;
}

// Blank for the SDK, which counts more as white space than trim does.
function isFilled(value: unknown): value is string {
  return typeof value === "string" && !isBlank(value);
}

function requireFilled(value: unknown, operation: string): void {
  if (!isFilled(value)) fail(operation);
}

function requireChannel(
  value: unknown,
  allowed: readonly NudgeChannel[],
  operation: string,
): void {
  if (!allowed.some((channel) => channel === value)) fail(operation);
}

function requireIntegerInRange(
  value: unknown,
  min: number,
  max: number,
  operation: string,
): void {
  if (value === undefined) return;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    fail(operation);
  }
}

function requireWallTime(value: unknown, operation: string): void {
  if (value === undefined) return;
  if (typeof value !== "string" || !WALL_TIME.test(value)) fail(operation);
}

// An integer of 1 to the ceiling: a longer wait is refused, never lowered.
function requireTimeout(value: unknown, max: number, operation: string): void {
  requireIntegerInRange(value, 1, max, operation);
}

export function validateClientOptions(options: ClientOptionFields): void {
  const operation = "createNudgeClient";
  const fields = requireRecord(options, operation);
  assertConnectionOptions(operation, fields.apiKey, fields.baseUrl);
  requireTimeout(fields.timeoutMs, MAX_TIMEOUT_MS, operation);
  if (fields.fetch !== undefined && fields.transport !== undefined) {
    fail(operation);
  }
}

export function validateCallOptions(
  operation: string,
  options: CallOptions | undefined,
): void {
  if (options === undefined) return;
  const fields = requireRecord(options, operation);
  requireTimeout(fields.timeoutMs, maxTimeoutMsOf(operation), operation);
}

// Names filled, without "%" and unique ignoring case; values strings.
function requireMergeTags(value: unknown, operation: string): void {
  const tags = requireRecord(value, operation);
  const seen = new Set<string>();
  for (const [name, tagValue] of Object.entries(tags)) {
    if (!isFilled(name) || name.includes("%") || typeof tagValue !== "string") {
      fail(operation);
    }
    const lowered = name.toLowerCase();
    if (seen.has(lowered)) fail(operation);
    seen.add(lowered);
  }
}

// Exactly one of externalRef and nudgeId: neither is a direct send, which
// has its own method, and both could name two nudges.
function requireNudgeRef(
  fields: Readonly<Record<string, unknown>>,
  operation: string,
): void {
  const { externalRef, nudgeId } = fields;
  if ((externalRef === undefined) === (nudgeId === undefined)) fail(operation);
  if (nudgeId === undefined) {
    requireFilled(externalRef, operation);
  } else {
    requireIntegerInRange(nudgeId, 1, Number.MAX_SAFE_INTEGER, operation);
  }
}

function isAddress(value: unknown): value is string {
  return isFilled(value) && !value.includes(",");
}

// At most 3, one address per entry: an entry holds no comma.
function requireCopyAddresses(value: unknown, operation: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > MAX_COPY_ADDRESSES) {
    fail(operation);
  }
  // A loop, not every: every skips a hole, and a hole is sent as an empty entry.
  for (const entry of value as unknown[]) {
    if (!isAddress(entry)) fail(operation);
  }
}

// One or more: the way to send the attachments stored on the nudge is to
// leave the list out.
function requireAttachments(value: unknown, operation: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length === 0) fail(operation);
  for (const item of value as unknown[]) {
    const { fileName, mimeType, content } = requireRecord(item, operation);
    if (
      !(isFilled(fileName) && fileName.includes(".")) ||
      PATH_SEPARATOR.test(fileName) ||
      !ATTACHMENT_MIME_TYPES.some((allowed) => allowed === mimeType) ||
      !(content instanceof Uint8Array) ||
      content.length === 0
    ) {
      fail(operation);
    }
  }
}

// The shape of collections is checked here, before a request. Names that
// differ only in case are refused.
function requireCollections(value: unknown, operation: string): void {
  if (value === undefined) return;
  const seen = new Set<string>();
  for (const [name, rows] of Object.entries(requireRecord(value, operation))) {
    const lowered = name.toLowerCase();
    if (!isFilled(name) || seen.has(lowered) || !Array.isArray(rows)) {
      fail(operation);
    }
    seen.add(lowered);
    // The tags of a row follow the rules of the call's own.
    for (const row of rows as unknown[]) {
      requireMergeTags(row, operation);
    }
  }
}

function requireEmailExtras(
  fields: Readonly<Record<string, unknown>>,
  operation: string,
): void {
  requireCopyAddresses(fields.cc, operation);
  requireCopyAddresses(fields.bcc, operation);
  requireAttachments(fields.attachments, operation);
  requireCollections(fields.collections, operation);
}

function requireIdempotencyKey(key: unknown, operation: string): void {
  if (key === undefined) return;
  if (!isFilled(key) || key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    fail(operation);
  }
}

// A WhatsApp send with a blank tag value fails, so it is refused here.
function requireFilledTagValues(value: unknown, operation: string): void {
  const values = Object.values(requireRecord(value, operation));
  if (!values.every((tagValue) => isFilled(tagValue))) fail(operation);
}

// One nudge on one channel to one recipient. extras says whether the
// operation takes the e-mail extras on its e-mail variant.
function requireNudgeSend(
  fields: Readonly<Record<string, unknown>>,
  channels: readonly NudgeChannel[],
  extras: boolean,
  operation: string,
): void {
  requireNudgeRef(fields, operation);
  requireChannel(fields.channel, channels, operation);
  const { channel } = fields;
  const to = requireRecord(fields.to, operation);
  if (!isAddress(channel === "email" ? to.email : to.phone)) fail(operation);
  if (fields.recipientId !== undefined) {
    requireFilled(fields.recipientId, operation);
  }
  requireMergeTags(fields.mergeTags, operation);
  if (channel === "email" && extras) {
    requireEmailExtras(fields, operation);
  } else if (EMAIL_ONLY_FIELDS.some((name) => fields[name] !== undefined)) {
    fail(operation);
  }
  if (channel === "email" || channel === "sms") {
    requireIdempotencyKey(fields.idempotencyKey, operation);
    return;
  }
  // Nudge keeps no key on WhatsApp and IVR: one would promise a safe retry.
  if (fields.idempotencyKey !== undefined) fail(operation);
  if (channel === "whatsapp") {
    requireFilledTagValues(fields.mergeTags, operation);
  }
}

export function validateSendInput(input: SendInput): void {
  const operation = "send";
  requireNudgeSend(
    requireRecord(input, operation),
    SEND_CHANNELS,
    true,
    operation,
  );
}

// One "@" with text on both sides: the SDK's own check of a direct send's
// address.
function isMailbox(value: unknown): boolean {
  if (!isAddress(value)) return false;
  const parts = value.split("@");
  return parts.length === 2 && parts.every((part) => isFilled(part));
}

// Exactly one content form, and one the channel has: a stored template for
// any channel, subject and html for e-mail, text for SMS.
function requireDirectContent(
  fields: Readonly<Record<string, unknown>>,
  operation: string,
): void {
  const { channel } = fields;
  const { templateId, subject, html, text } = requireRecord(
    fields.content,
    operation,
  );
  if (templateId !== undefined) {
    if (subject !== undefined || html !== undefined || text !== undefined) {
      fail(operation);
    }
    requireIntegerInRange(templateId, 1, Number.MAX_SAFE_INTEGER, operation);
    requireMergeTags(fields.mergeTags, operation);
    return;
  }
  if (channel === "email") {
    if (!(isFilled(subject) && isFilled(html)) || text !== undefined) {
      fail(operation);
    }
    requireMergeTags(fields.mergeTags, operation);
    return;
  }
  // WhatsApp has no inline content. Inline SMS text is sent as written, so
  // it takes no tag and no value for one.
  if (
    channel !== "sms" ||
    subject !== undefined ||
    html !== undefined ||
    !isFilled(text) ||
    TAG_TOKEN.test(text) ||
    fields.mergeTags !== undefined
  ) {
    fail(operation);
  }
}

// Each channel has its own sender fields: another channel's are refused.
function requireDirectSender(
  fields: Readonly<Record<string, unknown>>,
  operation: string,
): void {
  const { channel, from, replyTo } = fields;
  if (channel === "whatsapp" && from !== undefined) fail(operation);
  if (from !== undefined) {
    const sender = requireRecord(from, operation);
    if (channel === "email") {
      requireFilled(sender.email, operation);
      if (sender.name !== undefined) requireFilled(sender.name, operation);
    } else {
      requireFilled(sender.phone, operation);
    }
  }
  if (replyTo !== undefined) {
    if (channel !== "email") fail(operation);
    requireFilled(replyTo, operation);
  }
}

export function validateDirectSendInput(input: DirectSendInput): void {
  const operation = "send.direct";
  const fields = requireRecord(input, operation);
  requireChannel(fields.channel, DIRECT_CHANNELS, operation);
  const { channel } = fields;
  if (NOT_DIRECT_FIELDS.some((name) => fields[name] !== undefined)) {
    fail(operation);
  }
  const to = requireRecord(fields.to, operation);
  if (!(channel === "email" ? isMailbox(to.email) : isAddress(to.phone))) {
    fail(operation);
  }
  if (fields.recipientId !== undefined) {
    requireFilled(fields.recipientId, operation);
  }
  requireDirectContent(fields, operation);
  requireDirectSender(fields, operation);
  if (channel === "email") {
    requireCopyAddresses(fields.cc, operation);
    requireCopyAddresses(fields.bcc, operation);
    requireAttachments(fields.attachments, operation);
  } else if (EMAIL_ONLY_FIELDS.some((name) => fields[name] !== undefined)) {
    fail(operation);
  }
  if (channel === "whatsapp") {
    requireFilledTagValues(fields.mergeTags, operation);
  }
}

// The 2 to 4 channels of one call: each a send channel, none listed twice.
function requireChannelList(
  value: unknown,
  operation: string,
): readonly unknown[] {
  if (!Array.isArray(value)) return fail(operation);
  const channels: readonly unknown[] = value;
  if (
    channels.length < MIN_MULTI_CHANNELS ||
    channels.length > SEND_CHANNELS.length ||
    new Set(channels).size !== channels.length
  ) {
    fail(operation);
  }
  // A loop, not every: every skips a hole.
  for (const channel of channels) {
    requireChannel(channel, SEND_CHANNELS, operation);
  }
  return channels;
}

// An address a listed channel uses is one recipient; one that no listed
// channel uses would be dropped without a word.
function requireAddressFor(
  value: unknown,
  wanted: boolean,
  operation: string,
): void {
  if (wanted ? !isAddress(value) : value !== undefined) fail(operation);
}

export function validateMultiChannelSendInput(
  input: MultiChannelSendInput,
): void {
  const operation = "send.multi";
  const fields = requireRecord(input, operation);
  requireFilled(fields.externalRef, operation);
  // A send on several channels names its nudge by ref only.
  if (fields.nudgeId !== undefined) fail(operation);
  const channels = requireChannelList(fields.channels, operation);
  const email = channels.includes("email");
  const to = requireRecord(fields.to, operation);
  requireAddressFor(to.email, email, operation);
  requireAddressFor(
    to.phone,
    channels.some((channel) => channel !== "email"),
    operation,
  );
  if (fields.recipientId !== undefined) {
    requireFilled(fields.recipientId, operation);
  }
  requireMergeTags(fields.mergeTags, operation);
  if (channels.includes("whatsapp")) {
    requireFilledTagValues(fields.mergeTags, operation);
  }
  if (email) {
    requireEmailExtras(fields, operation);
  } else if (EMAIL_ONLY_FIELDS.some((name) => fields[name] !== undefined)) {
    fail(operation);
  }
  const { idempotencyKey } = fields;
  if (idempotencyKey === undefined) return;
  // Only the e-mail and SMS legs keep a key: with neither it would promise
  // a safe retry that no leg gives.
  if (
    !((email || channels.includes("sms")) && isFilled(idempotencyKey)) ||
    idempotencyKey.length > MAX_MULTI_KEY_LENGTH
  ) {
    fail(operation);
  }
}

export function validateOtpSendInput(input: OtpSendInput): void {
  const operation = "otp.send";
  const fields = requireRecord(input, operation);
  requireNudgeSend(fields, EMAIL_AND_SMS, false, operation);
  // Nudge fills the OTP tag: a caller's value for it is refused.
  const tags = Object.keys(requireRecord(fields.mergeTags, operation));
  if (tags.some((name) => name.toLowerCase() === "otp")) fail(operation);
  requireIntegerInRange(
    fields.expirySeconds,
    1,
    MAX_OTP_EXPIRY_SECONDS,
    operation,
  );
  requireIntegerInRange(
    fields.length,
    MIN_OTP_LENGTH,
    MAX_OTP_LENGTH,
    operation,
  );
}

// The code is what a person typed: any text is accepted here, and the client
// answers the ones Nudge cannot hold without a request.
export function validateOtpVerifyInput(input: OtpVerifyInput): void {
  const operation = "otp.verify";
  const fields = requireRecord(input, operation);
  if (fields.otpSessionId === undefined) fail(operation);
  requireIntegerInRange(
    fields.otpSessionId,
    1,
    Number.MAX_SAFE_INTEGER,
    operation,
  );
  if (typeof fields.code !== "string") fail(operation);
}

function requireText(value: unknown, operation: string): void {
  if (value !== undefined && typeof value !== "string") fail(operation);
}

// A log id asks for one log and goes alone: a filter of a page beside it
// is refused. A top and a skip of 0 stay.
function requireLogIdAlone(
  fields: Readonly<Record<string, unknown>>,
  operation: string,
): void {
  if (fields.notificationLogId === undefined) return;
  // An id is filled when given.
  requireFilled(fields.notificationLogId, operation);
  if (NOT_WITH_LOG_ID.some((name) => fields[name] !== undefined)) {
    fail(operation);
  }
  if (fields.skip !== undefined && fields.skip !== 0) fail(operation);
}

export function validateStatsQuery(query: StatsQuery): void {
  const operation = "stats.list";
  const fields = requireRecord(query, operation);
  requireChannel(fields.channel, LOG_CHANNELS, operation);
  requireFilled(fields.timeZone, operation);
  const { channel, email, includeClicks, phone } = fields;
  if (includeClicks !== undefined && typeof includeClicks !== "boolean") {
    fail(operation);
  }
  requireIntegerInRange(
    fields.top,
    1,
    includeClicks === true ? MAX_TOP_WITH_CLICKS : MAX_TOP,
    operation,
  );
  requireIntegerInRange(fields.nudgeId, 1, Number.MAX_SAFE_INTEGER, operation);
  requireIntegerInRange(fields.skip, 0, Number.MAX_SAFE_INTEGER, operation);
  requireIntegerInRange(fields.status, 0, Number.MAX_SAFE_INTEGER, operation);
  requireWallTime(fields.from, operation);
  requireWallTime(fields.to, operation);
  // Text when given: the way to ask for no filter is to leave it out.
  requireText(fields.recipientId, operation);
  requireText(email, operation);
  // A filter the channel cannot apply is refused.
  if (email !== undefined && channel !== "email") fail(operation);
  if (phone !== undefined) {
    if (!PHONE_LOG_CHANNELS.some((name) => name === channel)) fail(operation);
    if (!(typeof phone === "string" && DIGIT.test(phone))) fail(operation);
  }
  requireLogIdAlone(fields, operation);
}

export function validateStatsDetails(input: StatsDetailsInput): void {
  const operation = "stats.details";
  const fields = requireRecord(input, operation);
  requireChannel(fields.channel, SEND_CHANNELS, operation);
  requireFilled(fields.notificationLogId, operation);
}

export function validateStatsBody(input: StatsBodyInput): void {
  const operation = "stats.body";
  const fields = requireRecord(input, operation);
  requireChannel(fields.channel, EMAIL_AND_SMS, operation);
  requireFilled(fields.notificationLogId, operation);
}

export function validatePreferenceLookup(
  operation: PreferenceLookupOperation,
  lookup: PreferenceLookup,
): void {
  const fields = requireRecord(lookup, operation);
  requireFilled(fields.recipientId, operation);
}

// Each flag a boolean when given, and at least one. Answers the flags the
// change sets.
function requireChangeFlags(
  change: Readonly<Record<string, unknown>>,
  operation: string,
): readonly string[] {
  const given = CHANGE_FLAGS.filter((flag) => change[flag] !== undefined);
  if (
    given.length === 0 ||
    !given.every((flag) => typeof change[flag] === "boolean")
  ) {
    fail(operation);
  }
  return given;
}

export function validatePreferenceUpdate(update: PreferenceUpdate): void {
  const operation = "preferences.update";
  const fields = requireRecord(update, operation);
  const { recipientId, phone } = fields;
  // A blank recipientId is refused.
  if (recipientId !== undefined) requireFilled(recipientId, operation);
  if (!(isFilled(recipientId) || isFilled(fields.email) || isFilled(phone))) {
    fail(operation);
  }
  const { changes } = fields;
  if (!Array.isArray(changes) || changes.length === 0) fail(operation);
  for (const item of changes as unknown[]) {
    const change = requireRecord(item, operation);
    const { unsubscribeReason } = change;
    if (
      unsubscribeReason !== undefined &&
      !(
        typeof unsubscribeReason === "string" &&
        unsubscribeReason.length <= MAX_REASON_LENGTH
      )
    ) {
      fail(operation);
    }
    const flags = requireChangeFlags(change, operation);
    // One number serves SMS, WhatsApp and IVR.
    if (flags.some((flag) => PHONE_FLAGS.includes(flag)) && !isFilled(phone)) {
      fail(operation);
    }
    // An e-mail change names whose e-mail: by recipientId, or by the address.
    if (
      flags.includes("email") &&
      !(isFilled(recipientId) || isFilled(fields.email))
    ) {
      fail(operation);
    }
  }
}

function requireTextUpTo(value: unknown, max: number, operation: string): void {
  if (value === undefined) return;
  if (typeof value !== "string" || value.length > max) fail(operation);
}

// A recipient type is filled when given: the way to name no type is to
// leave it out. It is sent trimmed, so it is measured trimmed.
function requireLinkType(value: unknown, operation: string): void {
  if (value === undefined) return;
  if (!isFilled(value)) fail(operation);
  const sent = value.trim();
  if (sent.length === 0 || sent.length > MAX_LINK_TYPE_LENGTH) fail(operation);
}

function requireLinkId(value: unknown, operation: string): void {
  if (value === undefined) return;
  if (!isFilled(value) || value.length > MAX_LINK_ID_LENGTH) fail(operation);
}

export function validatePreferenceLink(input: PreferenceLinkInput): void {
  const operation = "preferences.link";
  const fields = requireRecord(input, operation);
  const { recipientId, parentRecipientId, categories, customFields } = fields;
  if (recipientId === undefined && parentRecipientId === undefined) {
    fail(operation);
  }
  requireLinkId(recipientId, operation);
  requireLinkId(parentRecipientId, operation);
  requireLinkType(fields.recipientType, operation);
  requireLinkType(fields.parentRecipientType, operation);
  requireIntegerInRange(
    fields.expiresInMinutes,
    1,
    MAX_LINK_EXPIRY_MINUTES,
    operation,
  );
  if (categories !== undefined) {
    // One or more: the way to ask for every category is to leave the list
    // out.
    if (
      !Array.isArray(categories) ||
      categories.length === 0 ||
      categories.length > MAX_LINK_CATEGORIES
    ) {
      fail(operation);
    }
    // A loop, not every: every skips a hole, and a hole is sent as null.
    for (const category of categories as unknown[]) {
      if (!isFilled(category) || category.length > MAX_LINK_CATEGORY_LENGTH) {
        fail(operation);
      }
    }
  }
  requireTextUpTo(fields.customerName, MAX_LINK_NAME_LENGTH, operation);
  requireTextUpTo(fields.email, MAX_LINK_EMAIL_LENGTH, operation);
  if (customFields === undefined) return;
  const names = Object.keys(requireRecord(customFields, operation));
  if (
    names.length > MAX_LINK_CUSTOM_FIELDS ||
    names.some((name) => RESERVED_LINK_FIELDS.includes(name.toLowerCase()))
  ) {
    fail(operation);
  }
}

// 1 byte to 200 MiB, measured as it is sent: text as UTF-8.
function isImportContent(content: unknown): boolean {
  if (content instanceof Uint8Array) {
    return content.length > 0 && content.length <= MAX_IMPORT_BYTES;
  }
  if (
    typeof content !== "string" ||
    content.length === 0 ||
    content.length > MAX_IMPORT_BYTES
  ) {
    return false;
  }
  // Text short enough to fit whatever it holds is not encoded to be measured.
  return (
    content.length * MAX_UTF8_BYTES_PER_UNIT <= MAX_IMPORT_BYTES ||
    new TextEncoder().encode(content).length <= MAX_IMPORT_BYTES
  );
}

// Exactly one of externalRef and nudgeIds: Nudge refuses both and neither.
// A single nudgeId is refused too, so that it is not dropped without a word.
function requireImportTarget(
  fields: Readonly<Record<string, unknown>>,
  operation: string,
): void {
  const { externalRef, nudgeIds } = fields;
  if (
    fields.nudgeId !== undefined ||
    (externalRef === undefined) === (nudgeIds === undefined)
  ) {
    fail(operation);
  }
  if (nudgeIds === undefined) {
    requireFilled(externalRef, operation);
    return;
  }
  if (!Array.isArray(nudgeIds) || nudgeIds.length === 0) fail(operation);
  const ids: readonly unknown[] = nudgeIds;
  if (new Set(ids).size !== ids.length) fail(operation);
  // A loop, not every: every skips a hole.
  for (const id of ids) {
    if (id === undefined) fail(operation);
    requireIntegerInRange(id, 1, Number.MAX_SAFE_INTEGER, operation);
  }
}

export function validateContactImport(input: ContactImportInput): void {
  const operation = "batch.import";
  const fields = requireRecord(input, operation);
  requireChannel(fields.channel, LOG_CHANNELS, operation);
  requireImportTarget(fields, operation);
  const { fileName, delimiter } = fields;
  if (typeof fileName !== "string" || !IMPORT_FILE_NAME.test(fileName)) {
    fail(operation);
  }
  if (!isImportContent(fields.content)) fail(operation);
  if (delimiter === undefined) return;
  // One UTF-16 code unit.
  if (
    typeof delimiter !== "string" ||
    delimiter.length !== 1 ||
    isBlank(delimiter) ||
    NOT_A_DELIMITER.test(delimiter)
  ) {
    fail(operation);
  }
}

export function validateLaunchInput(input: LaunchInput): void {
  const operation = "batch.launch";
  const fields = requireRecord(input, operation);
  requireNudgeRef(fields, operation);
  requireChannel(fields.channel, LOG_CHANNELS, operation);
  if (NOT_LAUNCH_FIELDS.some((name) => fields[name] !== undefined)) {
    fail(operation);
  }
  if (fields.schedule === undefined) return;
  // Both or neither: Nudge refuses half a schedule.
  const { at, timeZone } = requireRecord(fields.schedule, operation);
  if (at === undefined) fail(operation);
  requireWallTime(at, operation);
  requireFilled(timeZone, operation);
}

function isInstant(value: unknown): value is Date {
  if (!(value instanceof Date)) return false;
  const time = value.getTime();
  return time >= MIN_INSTANT_MS && time <= MAX_INSTANT_MS;
}

function requireInstant(value: unknown, operation: string): void {
  if (value !== undefined && !isInstant(value)) fail(operation);
}

export function validateSurveyQuery(query: SurveyQuery): void {
  const operation = "surveys.list";
  const fields = requireRecord(query, operation);
  requireFilled(fields.surveyName, operation);
  const { from, to, recipientId } = fields;
  requireInstant(from, operation);
  requireInstant(to, operation);
  if (isInstant(from) && isInstant(to) && from.getTime() > to.getTime()) {
    fail(operation);
  }
  // A blank recipientId is refused: it would match nobody.
  if (recipientId !== undefined) requireFilled(recipientId, operation);
  requireIntegerInRange(fields.skip, 0, Number.MAX_SAFE_INTEGER, operation);
  requireIntegerInRange(fields.top, 1, MAX_TOP, operation);
}
