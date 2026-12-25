import { isGuid, readFanOut, readField, readMultiLegs } from "./classify.js";
import { CHANNEL_CODE, toWireTags } from "./wire.js";
import type { NudgeRequestSpec } from "./classify.js";
import type { SendLeg } from "./errors.js";
import type { NudgeChannel, NudgeRef, NudgeSendChannel } from "./wire.js";

/** The types Nudge accepts for an attachment, matched exactly. */
export const ATTACHMENT_MIME_TYPES = [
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
] as const;

export type AttachmentMimeType = (typeof ATTACHMENT_MIME_TYPES)[number];

export interface EmailAttachment {
  /** Contains "." and no "/" or "\". */
  readonly fileName: string;
  readonly mimeType: AttachmentMimeType;
  /** Raw bytes. The SDK base64-encodes them. */
  readonly content: Uint8Array;
}

/** E-mail-only fields of a send. */
export interface EmailExtras {
  /** At most 3 addresses; maps to EmailCc. */
  readonly cc?: readonly string[];
  /** At most 3 addresses; maps to EmailBcc. */
  readonly bcc?: readonly string[];
  /** At least one when given. Omit to use the nudge's own attachments. */
  readonly attachments?: readonly EmailAttachment[];
}

/** Collection name to rows; each row is tag name (without %) to value. */
export type SendCollections = Readonly<
  Record<string, readonly Readonly<Record<string, string>>[]>
>;

interface SendBase {
  /** Tag names without %. Always sent, as an array. */
  readonly mergeTags: Readonly<Record<string, string>>;
  /** Maps to RecipientId; Nudge stores it on the log. */
  readonly recipientId?: string;
}

/** One channel to one recipient, the nudge named by externalRef or nudgeId. */
export type SendInput = NudgeRef &
  SendBase &
  (
    | ({
        readonly channel: "email";
        readonly to: { readonly email: string };
        /** Lists the template's body can loop over; maps to Collections. */
        readonly collections?: SendCollections;
        /** 1 to 200 characters; maps to IdempotencyKey. */
        readonly idempotencyKey?: string;
      } & EmailExtras)
    | {
        readonly channel: "sms";
        readonly to: { readonly phone: string };
        /** 1 to 200 characters; maps to IdempotencyKey. */
        readonly idempotencyKey?: string;
      }
    | {
        readonly channel: "whatsapp";
        readonly to: { readonly phone: string };
        /** Nudge has no idempotency on this channel. */
        readonly idempotencyKey?: never;
      }
    | {
        readonly channel: "ivr";
        readonly to: { readonly phone: string };
        /** Nudge has no idempotency on this channel. */
        readonly idempotencyKey?: never;
      }
  );

export interface SendResult {
  readonly accepted: true;
  /** Always one log id. */
  readonly notificationLogId: string;
  /** Legs for channels an account rule added. [] when none. */
  readonly fanOut: readonly SendLeg[];
}

/** An e-mail whose content the call carries: a stored template, or the text itself. */
export type DirectEmailInput = {
  readonly channel: "email";
  readonly to: { readonly email: string };
  /** Maps to TemplateId, or to Template as Subject and BodyHtml. */
  readonly content:
    | {
        readonly templateId: number;
        readonly subject?: never;
        readonly html?: never;
      }
    | {
        readonly subject: string;
        readonly html: string;
        readonly templateId?: never;
      };
  /**
   * Maps to SenderEmail and SenderName. Some accounts must name a sender:
   * a send without one then rejects as invalid.
   */
  readonly from?: { readonly email: string; readonly name?: string };
  /** Maps to ReplyTo. Sent as from.email when omitted. */
  readonly replyTo?: string;
  /** Tag names without %. Always sent, as an array. */
  readonly mergeTags: Readonly<Record<string, string>>;
  /** Maps to RecipientId; Nudge stores it on the log. */
  readonly recipientId?: string;
} & EmailExtras;

/** An SMS whose content the call carries. */
export type DirectSmsInput = {
  readonly channel: "sms";
  readonly to: { readonly phone: string };
  /**
   * Maps to SenderNumber, a verified number of the account. Some accounts
   * must name one: a send without it then rejects as invalid.
   */
  readonly from?: { readonly phone: string };
  /** Maps to RecipientId; Nudge stores it on the log. */
  readonly recipientId?: string;
} & (
  | {
      /** Maps to TemplateId, a stored SMS template. */
      readonly content: {
        readonly templateId: number;
        readonly text?: never;
      };
      readonly mergeTags: Readonly<Record<string, string>>;
    }
  | {
      /**
       * Maps to Template.BodyPlain. Sent exactly as written: Nudge
       * substitutes no tags in inline SMS text.
       */
      readonly content: {
        readonly text: string;
        readonly templateId?: never;
      };
      readonly mergeTags?: never;
    }
);

/** A WhatsApp message by an approved template. Nudge has no inline content and no sender field here. */
export interface DirectWhatsAppInput {
  readonly channel: "whatsapp";
  readonly to: { readonly phone: string };
  /** Maps to TemplateId. */
  readonly content: { readonly templateId: number };
  /** Tag names without %. Every value is filled: Nudge fails a blank one. */
  readonly mergeTags: Readonly<Record<string, string>>;
  /** Maps to RecipientId; Nudge stores it on the log. */
  readonly recipientId?: string;
}

/** One channel to one recipient with no nudge: the call carries the content. */
export type DirectSendInput =
  | DirectEmailInput
  | DirectSmsInput
  | DirectWhatsAppInput;

/** One nudge on several channels to one recipient, in one call. */
export type MultiChannelSendInput = {
  /** Nudge resolves it once per channel. There is no nudgeId form. */
  readonly externalRef: string;
  /** 2 to 4 distinct channels; maps to MultiChannel, in this order. */
  readonly channels: readonly NudgeSendChannel[];
  /** email when "email" is listed; phone when any of sms, whatsapp, ivr is listed. */
  readonly to: { readonly email?: string; readonly phone?: string };
  /** Tag names without %. One set for every channel. Always sent, as an array. */
  readonly mergeTags: Readonly<Record<string, string>>;
  /** Maps to RecipientId; Nudge stores it on each log. */
  readonly recipientId?: string;
  /**
   * 1 to 198 characters. Covers the email and sms legs only, and is apart
   * from the key of a send.
   */
  readonly idempotencyKey?: string;
  /** Lists the e-mail template's body can loop over; maps to Collections. */
  readonly collections?: SendCollections;
} & EmailExtras;

export interface MultiChannelSendResult {
  /** "partial": at least one leg was accepted and at least one was not. */
  readonly outcome: "all-accepted" | "partial";
  /** One per requested channel, in request order. */
  readonly legs: readonly SendLeg[];
}

/** What every send-family body shares, whatever names the content. */
export interface SendFamilyFields extends EmailExtras {
  /** The channels of the request: they decide which address is sent. */
  readonly channels: readonly NudgeSendChannel[];
  readonly to: { readonly email?: string; readonly phone?: string };
  /** Sent as [] when absent: the list is always sent. */
  readonly mergeTags?: Readonly<Record<string, string>>;
  readonly recipientId?: string;
  readonly idempotencyKey?: string;
  readonly collections?: SendCollections;
}

// Bytes turned to text 3 at a time make whole base64 groups, so the pieces
// join without padding between them.
const BASE64_CHUNK_BYTES = 0x60_00;

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let start = 0; start < bytes.length; start += BASE64_CHUNK_BYTES) {
    text += btoa(
      String.fromCharCode(...bytes.subarray(start, start + BASE64_CHUNK_BYTES)),
    );
  }
  return text;
}

function toWireCollections(
  collections: SendCollections,
): Record<string, unknown>[] {
  return Object.entries(collections).map(([name, rows]) => ({
    name,
    rows: rows.map((row) => ({ mergeTags: toWireTags(row) })),
  }));
}

// The fields of an e-mail alone. An empty list is left out: Nudge takes it
// as absent.
function emailExtraFields(fields: SendFamilyFields): Record<string, unknown> {
  const extras: Record<string, unknown> = {};
  if (fields.cc !== undefined && fields.cc.length > 0) {
    extras.emailCc = fields.cc.join(",");
  }
  if (fields.bcc !== undefined && fields.bcc.length > 0) {
    extras.emailBcc = fields.bcc.join(",");
  }
  if (fields.attachments !== undefined && fields.attachments.length > 0) {
    extras.emailAttachments = fields.attachments.map((attachment) => ({
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      content: toBase64(attachment.content),
    }));
  }
  if (
    fields.collections !== undefined &&
    Object.keys(fields.collections).length > 0
  ) {
    extras.collections = toWireCollections(fields.collections);
  }
  return extras;
}

export function nudgeRefFields(ref: NudgeRef): Record<string, unknown> {
  return ref.externalRef === undefined
    ? { nudgeId: ref.nudgeId }
    : { nudgeExternalRef: ref.externalRef };
}

/**
 * The one body builder of the send family: head holds what names the nudge
 * or the content and the channel, and the shared fields follow it.
 */
export function sendFamilyBody(
  head: Readonly<Record<string, unknown>>,
  fields: SendFamilyFields,
): Record<string, unknown> {
  const body: Record<string, unknown> = { ...head };
  if (fields.channels.includes("email")) body.toEmailAddress = fields.to.email;
  if (fields.channels.some((channel) => channel !== "email")) {
    body.toPhoneNumber = fields.to.phone;
  }
  body.mergeTags = toWireTags(fields.mergeTags ?? {});
  Object.assign(body, emailExtraFields(fields));
  if (fields.idempotencyKey !== undefined) {
    body.idempotencyKey = fields.idempotencyKey;
  }
  if (fields.recipientId !== undefined) body.recipientId = fields.recipientId;
  return body;
}

export function sendRequest(input: SendInput): NudgeRequestSpec {
  const body = sendFamilyBody(
    { ...nudgeRefFields(input), channel: CHANNEL_CODE[input.channel] },
    { ...input, channels: [input.channel] },
  );
  return { operation: "send", method: "POST", path: "v2/Nudge/Send", body };
}

/** The content of any direct send, read without its channel. */
interface DirectContent {
  readonly templateId?: number;
  readonly subject?: string;
  readonly html?: string;
  readonly text?: string;
}

// A stored template, else the text of an SMS, else the two parts of an e-mail.
function directContentFields(content: DirectContent): Record<string, unknown> {
  if (content.templateId !== undefined) {
    return { templateId: content.templateId };
  }
  return content.text === undefined
    ? { template: { subject: content.subject, bodyHtml: content.html } }
    : { template: { bodyPlain: content.text } };
}

// Each channel has its own sender fields, and WhatsApp has none.
function directSenderFields(input: DirectSendInput): Record<string, unknown> {
  if (input.channel === "email") {
    const { from, replyTo } = input;
    if (from === undefined) return replyTo === undefined ? {} : { replyTo };
    return {
      senderEmail: from.email,
      ...(from.name === undefined ? {} : { senderName: from.name }),
      // Nudge asks for a reply address wherever it asks for a sender.
      replyTo: replyTo ?? from.email,
    };
  }
  return input.channel === "sms" && input.from !== undefined
    ? { senderNumber: input.from.phone }
    : {};
}

function directEmailExtras(input: DirectSendInput): EmailExtras {
  if (input.channel !== "email") return {};
  const { cc, bcc, attachments } = input;
  return {
    ...(cc === undefined ? {} : { cc }),
    ...(bcc === undefined ? {} : { bcc }),
    ...(attachments === undefined ? {} : { attachments }),
  };
}

/**
 * A send with no nudge. The body names neither a nudge nor a key: a direct
 * send has neither.
 */
export function directSendRequest(input: DirectSendInput): NudgeRequestSpec {
  const { channel, to, mergeTags, recipientId } = input;
  const body = sendFamilyBody(
    {
      channel: CHANNEL_CODE[channel],
      ...directContentFields(input.content),
      ...directSenderFields(input),
    },
    {
      channels: [channel],
      to,
      ...(mergeTags === undefined ? {} : { mergeTags }),
      ...(recipientId === undefined ? {} : { recipientId }),
      ...directEmailExtras(input),
    },
  );
  return {
    operation: "send.direct",
    method: "POST",
    path: "v2/Nudge/Send",
    body,
  };
}

/**
 * One call for several channels. The body lists the channels, and names no
 * single channel and no nudge id.
 */
export function multiSendRequest(
  input: MultiChannelSendInput,
): NudgeRequestSpec {
  const { channels, to, mergeTags, recipientId, idempotencyKey } = input;
  const { cc, bcc, attachments, collections } = input;
  // The extras go out only when e-mail is listed.
  const extras: EmailExtras & { readonly collections?: SendCollections } =
    channels.includes("email")
      ? {
          ...(cc === undefined ? {} : { cc }),
          ...(bcc === undefined ? {} : { bcc }),
          ...(attachments === undefined ? {} : { attachments }),
          ...(collections === undefined ? {} : { collections }),
        }
      : {};
  const body = sendFamilyBody(
    {
      nudgeExternalRef: input.externalRef,
      multiChannel: channels.map((channel) => CHANNEL_CODE[channel]),
    },
    {
      channels,
      to,
      mergeTags,
      ...(recipientId === undefined ? {} : { recipientId }),
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      ...extras,
    },
  );
  return {
    operation: "send.multi",
    method: "POST",
    path: "v2/Nudge/Send",
    body,
  };
}

/**
 * The legs of a multi-channel answer as a result, or undefined when no leg
 * was accepted or the body does not hold one leg per requested channel.
 */
export function readMultiResult(
  body: unknown,
  channels: readonly NudgeChannel[],
): MultiChannelSendResult | undefined {
  const legs = readMultiLegs(body, channels);
  if (legs === undefined || !legs.some((leg) => leg.accepted)) return;
  return {
    outcome: legs.every((leg) => leg.accepted) ? "all-accepted" : "partial",
    legs,
  };
}

/**
 * channel is the one the send asked for: its leg is the result itself, the
 * others are fanOut. Without it, the first leg is taken as the caller's.
 */
export function readSendResult(
  body: unknown,
  channel?: NudgeChannel,
): SendResult | undefined {
  const id = readField(body, "notificationLogId");
  const fanOut = readFanOut(body, channel);
  if (!isGuid(id) || fanOut === undefined) return;
  return { accepted: true, notificationLogId: id, fanOut };
}
