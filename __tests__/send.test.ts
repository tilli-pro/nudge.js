import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_MIME_TYPES,
  type AttachmentMimeType,
  type DirectEmailInput,
  type DirectSendInput,
  type DirectSmsInput,
  type DirectWhatsAppInput,
  directSendRequest,
  type EmailAttachment,
  type MultiChannelSendInput,
  type MultiChannelSendResult,
  multiSendRequest,
  nudgeRefFields,
  readMultiResult,
  readSendResult,
  type SendFamilyFields,
  type SendInput,
  sendFamilyBody,
  sendRequest,
} from "../src/send.js";
import { placeholderId } from "./helpers/fixtures.js";

const EMAIL = "recipient-1@example.com";
const PHONE = "+15550100001";
const REF = "fixture-ref";
const TAG_LIST = [{ tagName: "fixtureTag", tagValue: "fixture value" }];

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
const whatsapp: SendInput = {
  externalRef: REF,
  channel: "whatsapp",
  to: { phone: PHONE },
  mergeTags: { fixtureTag: "fixture value" },
};
const ivr: SendInput = { ...whatsapp, channel: "ivr" };
// The seven bytes of the text "fixture", and their base64.
const BYTES = new Uint8Array([102, 105, 120, 116, 117, 114, 101]);
const BYTES_BASE64 = "Zml4dHVyZQ==";
const PDF: EmailAttachment = {
  fileName: "fixture.pdf",
  mimeType: "application/pdf",
  content: BYTES,
};
const CC = ["recipient-2@example.com", "recipient-3@example.com"];
const BCC = ["recipient-4@example.com"];
const NUDGE_ID = 1;
const emailById: SendInput = {
  nudgeId: NUDGE_ID,
  channel: "email",
  to: { email: EMAIL },
  mergeTags: { fixtureTag: "fixture value" },
};

// Compile-time checks: a send names its nudge by exactly one reference, and
// to is the address of its channel.
export const REFUSED_BY_THE_COMPILER: readonly SendInput[] = [
  // @ts-expect-error externalRef and nudgeId together
  { ...email, nudgeId: NUDGE_ID },
  // @ts-expect-error no reference
  { channel: "email", to: { email: EMAIL }, mergeTags: {} },
  // @ts-expect-error a phone for an e-mail send
  { ...email, to: { phone: PHONE } },
  // @ts-expect-error an e-mail address for an SMS send
  { ...sms, to: { email: EMAIL } },
  // @ts-expect-error an e-mail address for a WhatsApp send
  { ...whatsapp, to: { email: EMAIL } },
  // @ts-expect-error Nudge has no idempotency on WhatsApp
  { ...whatsapp, idempotencyKey: "key-1" },
  // @ts-expect-error Nudge has no idempotency on IVR
  { ...ivr, idempotencyKey: "key-1" },
  // @ts-expect-error cc is an e-mail field
  { ...sms, cc: CC },
  // @ts-expect-error bcc is an e-mail field
  { ...whatsapp, bcc: BCC },
  // @ts-expect-error attachments are an e-mail field
  { ...ivr, attachments: [PDF] },
  // @ts-expect-error collections are an e-mail field
  { ...sms, collections: {} },
  // @ts-expect-error push is not a send channel
  { ...whatsapp, channel: "push" },
  {
    ...email,
    // @ts-expect-error a MIME type Nudge does not allow
    attachments: [{ ...PDF, mimeType: "text/plain" }],
  },
  // @ts-expect-error content is bytes, not base64 text
  { ...email, attachments: [{ ...PDF, content: BYTES_BASE64 }] },
];

// Compile-time check: the list names every member of the type.
export const EVERY_MIME_TYPE: readonly AttachmentMimeType[] =
  ATTACHMENT_MIME_TYPES;

function bodyOf(input: SendInput): Record<string, unknown> {
  const { body } = sendRequest(input);
  if (typeof body !== "object" || body === null)
    throw new Error("the request has no body");
  return body as Record<string, unknown>;
}

describe("sendRequest", () => {
  it("posts an e-mail send to v2/Nudge/Send", () => {
    const spec = sendRequest(email);
    expect(spec).toEqual({
      operation: "send",
      method: "POST",
      path: "v2/Nudge/Send",
      body: {
        nudgeExternalRef: REF,
        channel: 0,
        toEmailAddress: EMAIL,
        mergeTags: TAG_LIST,
      },
    });
    expect(Object.keys(spec).sort()).toEqual([
      "body",
      "method",
      "operation",
      "path",
    ]);
    expect(Object.keys(bodyOf(email))).toEqual([
      "nudgeExternalRef",
      "channel",
      "toEmailAddress",
      "mergeTags",
    ]);
  });

  it("posts an SMS send with toPhoneNumber", () => {
    expect(bodyOf(sms)).toEqual({
      nudgeExternalRef: REF,
      channel: 1,
      toPhoneNumber: PHONE,
      mergeTags: TAG_LIST,
    });
    expect(Object.keys(bodyOf(sms))).toEqual([
      "nudgeExternalRef",
      "channel",
      "toPhoneNumber",
      "mergeTags",
    ]);
  });

  it("posts a WhatsApp and an IVR send with their channel number and the phone", () => {
    expect(sendRequest(whatsapp)).toEqual({
      operation: "send",
      method: "POST",
      path: "v2/Nudge/Send",
      body: {
        nudgeExternalRef: REF,
        channel: 2,
        toPhoneNumber: PHONE,
        mergeTags: TAG_LIST,
      },
    });
    expect(bodyOf(ivr)).toEqual({
      nudgeExternalRef: REF,
      channel: 4,
      toPhoneNumber: PHONE,
      mergeTags: TAG_LIST,
    });
    for (const input of [whatsapp, ivr]) {
      expect(Object.keys(bodyOf(input))).toEqual([
        "nudgeExternalRef",
        "channel",
        "toPhoneNumber",
        "mergeTags",
      ]);
    }
    expect(bodyOf({ ...ivr, recipientId: "fixture-recipient" })).toMatchObject({
      recipientId: "fixture-recipient",
    });
  });

  it("joins cc and bcc with a comma", () => {
    const body = bodyOf({ ...email, cc: CC, bcc: BCC });
    expect(body).toMatchObject({
      emailCc: "recipient-2@example.com,recipient-3@example.com",
      emailBcc: "recipient-4@example.com",
    });
    expect(bodyOf({ ...email, bcc: CC })).toMatchObject({
      emailBcc: "recipient-2@example.com,recipient-3@example.com",
    });
  });

  it("sends each attachment with the base64 of its bytes", () => {
    const png: EmailAttachment = {
      fileName: "pixel.png",
      mimeType: "image/png",
      content: new Uint8Array([0, 255, 254]),
    };
    expect(bodyOf({ ...email, attachments: [PDF, png] })).toMatchObject({
      emailAttachments: [
        {
          fileName: "fixture.pdf",
          mimeType: "application/pdf",
          content: BYTES_BASE64,
        },
        { fileName: "pixel.png", mimeType: "image/png", content: "AP/+" },
      ],
    });
    const [first] = bodyOf({ ...email, attachments: [PDF] })
      .emailAttachments as Record<string, unknown>[];
    expect(Object.keys(first ?? {})).toEqual([
      "fileName",
      "mimeType",
      "content",
    ]);
  });

  it("encodes bytes of any length and value", () => {
    const encode = (content: Uint8Array) => {
      const [sent] = bodyOf({ ...email, attachments: [{ ...PDF, content }] })
        .emailAttachments as { content: string }[];
      return sent?.content;
    };
    expect(encode(new Uint8Array([102]))).toBe("Zg==");
    expect(encode(new Uint8Array([102, 105]))).toBe("Zmk=");
    expect(encode(new Uint8Array([102, 105, 120]))).toBe("Zml4");
    // Longer than one chunk of the encoder, every byte value in turn.
    const large = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256);
    expect(encode(large)).toBe(Buffer.from(large).toString("base64"));
    // A view into a larger buffer is encoded as the view, not the buffer.
    const view = new Uint8Array(
      new Uint8Array([9, 102, 105, 120, 9]).buffer,
      1,
      3,
    );
    expect(encode(view)).toBe("Zml4");
  });

  it("sends collections as one entry per name, each row as a tag list", () => {
    const body = bodyOf({
      ...email,
      collections: {
        fixtureItems: [
          { fixtureTag: "fixture value", other: "" },
          { fixtureTag: "second value" },
        ],
        empty: [],
      },
    });
    expect(body.collections).toStrictEqual([
      {
        name: "fixtureItems",
        rows: [
          {
            mergeTags: [
              { tagName: "fixtureTag", tagValue: "fixture value" },
              { tagName: "other", tagValue: "" },
            ],
          },
          { mergeTags: [{ tagName: "fixtureTag", tagValue: "second value" }] },
        ],
      },
      { name: "empty", rows: [] },
    ]);
  });

  it("puts the e-mail extras after mergeTags, each only when given", () => {
    const base = ["nudgeExternalRef", "channel", "toEmailAddress", "mergeTags"];
    const all = bodyOf({
      ...email,
      recipientId: "fixture-recipient",
      idempotencyKey: placeholderId(1),
      collections: { fixtureItems: [] },
      attachments: [PDF],
      bcc: BCC,
      cc: CC,
    });
    expect(Object.keys(all)).toEqual([
      ...base,
      "emailCc",
      "emailBcc",
      "emailAttachments",
      "collections",
      "idempotencyKey",
      "recipientId",
    ]);
    expect(Object.keys(bodyOf({ ...email, bcc: BCC }))).toEqual([
      ...base,
      "emailBcc",
    ]);
    expect(Object.keys(bodyOf({ ...email, attachments: [PDF] }))).toEqual([
      ...base,
      "emailAttachments",
    ]);
  });

  it("leaves out an empty cc, bcc and collections", () => {
    // An empty attachment list is refused before a request; see validate.
    expect(
      Object.keys(bodyOf({ ...email, cc: [], bcc: [], collections: {} })),
    ).toEqual(["nudgeExternalRef", "channel", "toEmailAddress", "mergeTags"]);
  });

  it("adds idempotencyKey and recipientId only when given", () => {
    const base = ["nudgeExternalRef", "channel", "toEmailAddress", "mergeTags"];
    const key = placeholderId(1);
    expect(Object.keys(bodyOf({ ...email, idempotencyKey: key }))).toEqual([
      ...base,
      "idempotencyKey",
    ]);
    expect(
      Object.keys(bodyOf({ ...email, recipientId: "fixture-recipient" })),
    ).toEqual([...base, "recipientId"]);
    const both = bodyOf({
      ...email,
      recipientId: "fixture-recipient",
      idempotencyKey: key,
    });
    expect(Object.keys(both)).toEqual([
      ...base,
      "idempotencyKey",
      "recipientId",
    ]);
    expect(both).toMatchObject({
      idempotencyKey: key,
      recipientId: "fixture-recipient",
    });
  });

  it("sends only the channel's address and ignores other properties of to", () => {
    const to = { email: EMAIL, phone: PHONE, name: "Fixture Name" };
    expect(Object.keys(bodyOf({ ...email, to }))).toEqual([
      "nudgeExternalRef",
      "channel",
      "toEmailAddress",
      "mergeTags",
    ]);
    expect(Object.keys(bodyOf({ ...sms, to }))).toEqual([
      "nudgeExternalRef",
      "channel",
      "toPhoneNumber",
      "mergeTags",
    ]);
    expect(bodyOf({ ...email, to })).toMatchObject({ toEmailAddress: EMAIL });
    expect(bodyOf({ ...sms, to })).toMatchObject({ toPhoneNumber: PHONE });
  });

  it("posts a send by nudge id with nudgeId and no ref", () => {
    expect(sendRequest(emailById)).toEqual({
      operation: "send",
      method: "POST",
      path: "v2/Nudge/Send",
      body: {
        nudgeId: NUDGE_ID,
        channel: 0,
        toEmailAddress: EMAIL,
        mergeTags: TAG_LIST,
      },
    });
    expect(Object.keys(bodyOf(emailById))).toEqual([
      "nudgeId",
      "channel",
      "toEmailAddress",
      "mergeTags",
    ]);
    const byIdSms: SendInput = {
      nudgeId: NUDGE_ID,
      channel: "sms",
      to: { phone: PHONE },
      mergeTags: {},
      idempotencyKey: placeholderId(1),
      recipientId: "fixture-recipient",
    };
    expect(bodyOf(byIdSms)).toEqual({
      nudgeId: NUDGE_ID,
      channel: 1,
      toPhoneNumber: PHONE,
      mergeTags: [],
      idempotencyKey: placeholderId(1),
      recipientId: "fixture-recipient",
    });
  });

  it("never sends both references", () => {
    expect(bodyOf(email)).not.toHaveProperty("nudgeId");
    expect(bodyOf(emailById)).not.toHaveProperty("nudgeExternalRef");
  });

  it("sends no e-mail extra that was not given, and none of 0.1.0's fields", () => {
    const body = bodyOf({
      ...email,
      idempotencyKey: placeholderId(1),
      recipientId: "fixture-recipient",
    });
    for (const name of [
      "toName",
      "emailCc",
      "emailBcc",
      "emailAttachments",
      "collections",
      "files",
      "options",
    ]) {
      expect(body).not.toHaveProperty(name);
    }
  });

  it("keeps the merge tags in the input's order", () => {
    expect(
      bodyOf({ ...email, mergeTags: { zeta: "1", alpha: "2", mid: "3" } })
        .mergeTags,
    ).toEqual([
      { tagName: "zeta", tagValue: "1" },
      { tagName: "alpha", tagValue: "2" },
      { tagName: "mid", tagValue: "3" },
    ]);
  });
});

describe("nudgeRefFields", () => {
  it("maps each reference to its one wire field", () => {
    expect(nudgeRefFields({ externalRef: REF })).toStrictEqual({
      nudgeExternalRef: REF,
    });
    expect(nudgeRefFields({ nudgeId: NUDGE_ID })).toStrictEqual({
      nudgeId: NUDGE_ID,
    });
  });
});

describe("sendFamilyBody", () => {
  it("puts the head first, then the shared fields in a fixed order", () => {
    const body = sendFamilyBody(
      { nudgeExternalRef: REF, channel: 0 },
      {
        channels: ["email"],
        to: { email: EMAIL, phone: PHONE },
        mergeTags: { fixtureTag: "fixture value" },
        recipientId: "fixture-recipient",
        idempotencyKey: placeholderId(1),
      },
    );
    expect(body).toStrictEqual({
      nudgeExternalRef: REF,
      channel: 0,
      toEmailAddress: EMAIL,
      mergeTags: TAG_LIST,
      idempotencyKey: placeholderId(1),
      recipientId: "fixture-recipient",
    });
    expect(Object.keys(body)).toEqual([
      "nudgeExternalRef",
      "channel",
      "toEmailAddress",
      "mergeTags",
      "idempotencyKey",
      "recipientId",
    ]);
  });

  it("sends the e-mail address for email and the phone for any other channel", () => {
    const to = { email: EMAIL, phone: PHONE };
    const keys = (channels: SendFamilyFields["channels"]) =>
      Object.keys(sendFamilyBody({}, { channels, to }));
    expect(keys(["email"])).toEqual(["toEmailAddress", "mergeTags"]);
    for (const channel of ["sms", "whatsapp", "ivr"] as const) {
      expect(keys([channel]), channel).toEqual(["toPhoneNumber", "mergeTags"]);
    }
    // Push has no address and is not a send channel.
    // @ts-expect-error push is not in NudgeSendChannel
    keys(["push"]);
    expect(keys(["email", "sms"])).toEqual([
      "toEmailAddress",
      "toPhoneNumber",
      "mergeTags",
    ]);
  });

  it("adds the e-mail extras for any list of channels that names them", () => {
    const body = sendFamilyBody(
      { nudgeExternalRef: REF },
      {
        channels: ["email", "whatsapp"],
        to: { email: EMAIL, phone: PHONE },
        cc: CC,
        attachments: [PDF],
        collections: { fixtureItems: [{ fixtureTag: "fixture value" }] },
      },
    );
    expect(body).toStrictEqual({
      nudgeExternalRef: REF,
      toEmailAddress: EMAIL,
      toPhoneNumber: PHONE,
      mergeTags: [],
      emailCc: "recipient-2@example.com,recipient-3@example.com",
      emailAttachments: [
        {
          fileName: "fixture.pdf",
          mimeType: "application/pdf",
          content: BYTES_BASE64,
        },
      ],
      collections: [{ name: "fixtureItems", rows: [{ mergeTags: TAG_LIST }] }],
    });
  });

  it("always sends mergeTags as an array, [] when the input has none", () => {
    expect(
      sendFamilyBody({}, { channels: ["sms"], to: { phone: PHONE } }),
    ).toStrictEqual({ toPhoneNumber: PHONE, mergeTags: [] });
  });
});

describe("ATTACHMENT_MIME_TYPES", () => {
  it("is Nudge's allow-list, exactly", () => {
    expect(ATTACHMENT_MIME_TYPES).toEqual([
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
    ]);
  });
});

describe("readSendResult", () => {
  const id = placeholderId(2);

  it("reads the log id ignoring key case", () => {
    expect(readSendResult({ NotificationLogId: id })).toEqual({
      accepted: true,
      notificationLogId: id,
      fanOut: [],
    });
    expect(readSendResult({ notificationLogId: id })).toEqual({
      accepted: true,
      notificationLogId: id,
      fanOut: [],
    });
  });

  it("reads nothing unless the id is one GUID", () => {
    for (const body of [
      {},
      { NotificationLogId: null },
      { NotificationLogId: "" },
      { NotificationLogId: 5 },
      { NotificationLogId: "Template render failed" },
      { NotificationLogId: `${id},${placeholderId(3)}` },
      { NotificationLogId: `${id},` },
      { NotificationLogId: ` ${id}` },
      { NotificationLogId: [id] },
      null,
      [],
      id,
    ]) {
      expect(readSendResult(body)).toBeUndefined();
    }
  });

  it("returns the legs an account rule added, without the caller's own", () => {
    const body = {
      HasErrors: false,
      Code: 200,
      NotificationLogId: id,
      Results: [
        { channel: 0, notificationLogId: id, errCode: 0 },
        {
          channel: 1,
          errCode: 115,
          errors: ["PhoneNumber merge tag is required for SMS."],
        },
        { channel: 2, notificationLogId: placeholderId(3), errCode: 0 },
      ],
    };
    const fanOut = [
      {
        channel: "sms",
        accepted: false,
        code: "invalid",
        nudgeErrCode: 115,
        notificationLogId: null,
      },
      {
        channel: "whatsapp",
        accepted: true,
        notificationLogId: placeholderId(3),
      },
    ];
    expect(readSendResult(body, "email")).toEqual({
      accepted: true,
      notificationLogId: id,
      fanOut,
    });
    // Without the requested channel the first leg is the caller's.
    expect(readSendResult(body)).toEqual({
      accepted: true,
      notificationLogId: id,
      fanOut,
    });
    expect(Object.keys(readSendResult(body, "email") ?? {})).toEqual([
      "accepted",
      "notificationLogId",
      "fanOut",
    ]);
  });

  it("reads nothing when a leg is on a channel Nudge cannot send", () => {
    expect(
      readSendResult(
        {
          NotificationLogId: id,
          Results: [
            { channel: 0, notificationLogId: id, errCode: 0 },
            { channel: 5, errCode: 139 },
          ],
        },
        "email",
      ),
    ).toBeUndefined();
  });

  it("ignores Results that is null or no array", () => {
    for (const results of [null, undefined, {}, "none"]) {
      expect(
        readSendResult({ NotificationLogId: id, Results: results })?.fanOut,
      ).toEqual([]);
    }
  });
});

const SENDER = "sender@example.com";
const SENDER_PHONE = "+15550100002";
const INLINE = { subject: "Fixture subject", html: "<p>%fixtureTag%</p>" };
const TAGS = { fixtureTag: "fixture value" };

const directEmail: DirectEmailInput = {
  channel: "email",
  to: { email: EMAIL },
  content: { templateId: 1 },
  mergeTags: TAGS,
};
const directInline: DirectEmailInput = { ...directEmail, content: INLINE };
const directSms: DirectSmsInput = {
  channel: "sms",
  to: { phone: PHONE },
  content: { templateId: 1 },
  mergeTags: TAGS,
};
const directText: DirectSmsInput = {
  channel: "sms",
  to: { phone: PHONE },
  content: { text: "Fixture text" },
};
const directWhatsApp: DirectWhatsAppInput = {
  channel: "whatsapp",
  to: { phone: PHONE },
  content: { templateId: 1 },
  mergeTags: TAGS,
};

// Compile-time checks: each channel takes its own content and sender.
export const DIRECT_REFUSED_BY_THE_COMPILER: readonly DirectSendInput[] = [
  // @ts-expect-error inline SMS text takes no merge tags: Nudge fills none
  { ...directText, mergeTags: TAGS },
  // @ts-expect-error a stored SMS template needs its merge tags
  { channel: "sms", to: { phone: PHONE }, content: { templateId: 1 } },
  // @ts-expect-error WhatsApp has no inline content
  { ...directWhatsApp, content: { text: "Fixture text" } },
  // @ts-expect-error WhatsApp has no sender field
  { ...directWhatsApp, from: { phone: SENDER_PHONE } },
  // @ts-expect-error an e-mail has no plain-text content
  { ...directEmail, content: { text: "Fixture text" } },
  {
    ...directEmail,
    // @ts-expect-error an e-mail's content is a template or the text, not both
    content: { templateId: 1, subject: "Fixture subject", html: INLINE.html },
  },
  {
    channel: "sms",
    to: { phone: PHONE },
    // @ts-expect-error an SMS's content is a template or the text, not both
    content: { templateId: 1, text: "Fixture text" },
    mergeTags: TAGS,
  },
  // @ts-expect-error an inline e-mail needs its subject
  { ...directEmail, content: { html: INLINE.html } },
  // @ts-expect-error an e-mail sender is an address
  { ...directEmail, from: { phone: SENDER_PHONE } },
  // @ts-expect-error a sender's name needs its address
  { ...directEmail, from: { name: "Fixture Sender" } },
  // @ts-expect-error cc is an e-mail field
  { ...directSms, cc: CC },
  // @ts-expect-error replyTo is an e-mail field
  { ...directSms, replyTo: SENDER },
  // @ts-expect-error a phone for a direct e-mail
  { ...directEmail, to: { phone: PHONE } },
  // @ts-expect-error IVR has no direct send
  { ...directWhatsApp, channel: "ivr" },
  // @ts-expect-error push is not a send channel
  { ...directWhatsApp, channel: "push" },
];

function directBody(input: DirectSendInput): Record<string, unknown> {
  const { body } = directSendRequest(input);
  if (typeof body !== "object" || body === null)
    throw new Error("the request has no body");
  return body as Record<string, unknown>;
}

describe("directSendRequest", () => {
  it("posts an e-mail by stored template to v2/Nudge/Send as send.direct", () => {
    const spec = directSendRequest(directEmail);
    expect(spec).toStrictEqual({
      operation: "send.direct",
      method: "POST",
      path: "v2/Nudge/Send",
      body: {
        channel: 0,
        templateId: 1,
        toEmailAddress: EMAIL,
        mergeTags: TAG_LIST,
      },
    });
    expect(Object.keys(directBody(directEmail))).toEqual([
      "channel",
      "templateId",
      "toEmailAddress",
      "mergeTags",
    ]);
  });

  it("sends inline e-mail content as template with subject and bodyHtml", () => {
    expect(directBody(directInline)).toStrictEqual({
      channel: 0,
      template: { subject: "Fixture subject", bodyHtml: "<p>%fixtureTag%</p>" },
      toEmailAddress: EMAIL,
      mergeTags: TAG_LIST,
    });
  });

  it("sends the e-mail sender as senderEmail and senderName, after the content", () => {
    const body = directBody({
      ...directInline,
      from: { email: SENDER, name: "Fixture Sender" },
      replyTo: "replies@example.com",
      recipientId: "fixture-recipient",
    });
    expect(body).toStrictEqual({
      channel: 0,
      template: { subject: "Fixture subject", bodyHtml: "<p>%fixtureTag%</p>" },
      senderEmail: SENDER,
      senderName: "Fixture Sender",
      replyTo: "replies@example.com",
      toEmailAddress: EMAIL,
      mergeTags: TAG_LIST,
      recipientId: "fixture-recipient",
    });
    expect(Object.keys(body)).toEqual([
      "channel",
      "template",
      "senderEmail",
      "senderName",
      "replyTo",
      "toEmailAddress",
      "mergeTags",
      "recipientId",
    ]);
  });

  it("defaults replyTo to from.email, and sends it when either is given", () => {
    expect(
      directBody({ ...directEmail, from: { email: SENDER } }),
    ).toStrictEqual({
      channel: 0,
      templateId: 1,
      senderEmail: SENDER,
      replyTo: SENDER,
      toEmailAddress: EMAIL,
      mergeTags: TAG_LIST,
    });
    expect(
      directBody({ ...directEmail, replyTo: "replies@example.com" }),
    ).toStrictEqual({
      channel: 0,
      templateId: 1,
      replyTo: "replies@example.com",
      toEmailAddress: EMAIL,
      mergeTags: TAG_LIST,
    });
    const neither = directBody(directEmail);
    for (const key of ["senderEmail", "senderName", "replyTo"]) {
      expect(neither).not.toHaveProperty(key);
    }
  });

  it("adds cc, bcc and attachments to a direct e-mail, and never collections", () => {
    const body = directBody({
      ...directEmail,
      cc: CC,
      bcc: BCC,
      attachments: [PDF],
    });
    expect(body).toStrictEqual({
      channel: 0,
      templateId: 1,
      toEmailAddress: EMAIL,
      mergeTags: TAG_LIST,
      emailCc: "recipient-2@example.com,recipient-3@example.com",
      emailBcc: "recipient-4@example.com",
      emailAttachments: [
        {
          fileName: "fixture.pdf",
          mimeType: "application/pdf",
          content: BYTES_BASE64,
        },
      ],
    });
  });

  it("sends an SMS by stored template with its tags and the sender's number", () => {
    expect(
      directBody({ ...directSms, from: { phone: SENDER_PHONE } }),
    ).toStrictEqual({
      channel: 1,
      templateId: 1,
      senderNumber: SENDER_PHONE,
      toPhoneNumber: PHONE,
      mergeTags: TAG_LIST,
    });
    expect(directBody(directSms)).toStrictEqual({
      channel: 1,
      templateId: 1,
      toPhoneNumber: PHONE,
      mergeTags: TAG_LIST,
    });
  });

  it("sends inline SMS text as template.bodyPlain with an empty tag list", () => {
    const body = directBody({
      ...directText,
      recipientId: "fixture-recipient",
    });
    expect(body).toStrictEqual({
      channel: 1,
      template: { bodyPlain: "Fixture text" },
      toPhoneNumber: PHONE,
      mergeTags: [],
      recipientId: "fixture-recipient",
    });
    expect(Object.keys(body)).toEqual([
      "channel",
      "template",
      "toPhoneNumber",
      "mergeTags",
      "recipientId",
    ]);
  });

  it("sends a WhatsApp message by template id, with no sender", () => {
    expect(directSendRequest(directWhatsApp)).toStrictEqual({
      operation: "send.direct",
      method: "POST",
      path: "v2/Nudge/Send",
      body: {
        channel: 2,
        templateId: 1,
        toPhoneNumber: PHONE,
        mergeTags: TAG_LIST,
      },
    });
  });

  // What a caller without the types could pass: each would change what Nudge does.
  const STRAY = {
    externalRef: REF,
    nudgeId: NUDGE_ID,
    idempotencyKey: "key-1",
    collections: { fixtureItems: [TAGS] },
    channels: ["email", "sms"],
    multiChannel: [0, 1],
    generateOtp: true,
    expirySeconds: 60,
    length: 6,
    templateId: 2,
    template: { bodyPlain: "x" },
    senderNumber: SENDER_PHONE,
  };
  const EVERY_FORM: readonly (readonly [string, DirectSendInput])[] = [
    ["an e-mail by template", directEmail],
    [
      "an inline e-mail with a sender",
      { ...directInline, from: { email: SENDER, name: "Fixture Sender" } },
    ],
    ["an SMS by template", { ...directSms, from: { phone: SENDER_PHONE } }],
    ["an inline SMS", directText],
    ["a WhatsApp message", directWhatsApp],
  ];

  it.each(EVERY_FORM)(
    "names no nudge, key, channel list or code in %s",
    (_label, input) => {
      for (const built of [
        directBody(input),
        directBody({ ...STRAY, ...input } as DirectSendInput),
      ]) {
        for (const key of [
          "nudgeId",
          "nudgeExternalRef",
          "idempotencyKey",
          "multiChannel",
          "collections",
          "generateOtp",
          "expirySeconds",
          "otpLength",
        ]) {
          expect(built, key).not.toHaveProperty(key);
        }
        expect(built).toStrictEqual(directBody(input));
      }
    },
  );

  it("sends exactly one content form and only the channel's own sender", () => {
    for (const [label, input] of EVERY_FORM) {
      const body = directBody(input);
      expect("templateId" in body, label).not.toBe("template" in body);
      if (input.channel !== "email") {
        expect(body, label).not.toHaveProperty("senderEmail");
        expect(body, label).not.toHaveProperty("replyTo");
      }
      if (input.channel !== "sms") {
        expect(body, label).not.toHaveProperty("senderNumber");
      }
    }
    // A sender on WhatsApp, which Nudge does not read, is not sent.
    const stray = {
      ...directWhatsApp,
      from: { phone: SENDER_PHONE, email: SENDER },
      replyTo: SENDER,
    } as unknown as DirectSendInput;
    expect(directBody(stray)).toStrictEqual(directBody(directWhatsApp));
  });

  it("sends cc, bcc and attachments on e-mail only: no other channel has them", () => {
    const extras = { cc: CC, bcc: BCC, attachments: [PDF] };
    for (const input of [directSms, directText, directWhatsApp]) {
      const stray = { ...input, ...extras } as unknown as DirectSendInput;
      expect(directBody(stray)).toStrictEqual(directBody(input));
    }
  });
});

const multi: MultiChannelSendInput = {
  externalRef: REF,
  channels: ["email", "sms"],
  to: { email: EMAIL, phone: PHONE },
  mergeTags: { fixtureTag: "fixture value" },
};

// Compile-time checks: a channel list names its nudge by ref alone, and
// lists send channels.
export const MULTI_REFUSED_BY_THE_COMPILER: readonly MultiChannelSendInput[] = [
  // @ts-expect-error there is no nudgeId form
  { ...multi, nudgeId: NUDGE_ID },
  // @ts-expect-error no ref
  { channels: ["email", "sms"], to: multi.to, mergeTags: {} },
  // @ts-expect-error push is not a send channel
  { ...multi, channels: ["email", "push"] },
  // @ts-expect-error the channels are a list, not one channel
  { ...multi, channel: "email" },
  // @ts-expect-error the merge tags are required
  { externalRef: REF, channels: ["email", "sms"], to: multi.to },
  // @ts-expect-error no code is sent this way
  { ...multi, generateOtp: true },
];

describe("multiSendRequest", () => {
  const multiBody = (input: MultiChannelSendInput): Record<string, unknown> =>
    multiSendRequest(input).body as Record<string, unknown>;

  it("posts the ref and the channel numbers to v2/Nudge/Send as send.multi", () => {
    expect(multiSendRequest(multi)).toStrictEqual({
      operation: "send.multi",
      method: "POST",
      path: "v2/Nudge/Send",
      body: {
        nudgeExternalRef: REF,
        multiChannel: [0, 1],
        toEmailAddress: EMAIL,
        toPhoneNumber: PHONE,
        mergeTags: TAG_LIST,
      },
    });
  });

  it("lists the channels in the order they were asked for", () => {
    const all = multiBody({
      ...multi,
      channels: ["ivr", "whatsapp", "sms", "email"],
    });
    expect(all.multiChannel).toStrictEqual([4, 2, 1, 0]);
    expect(multiBody({ ...multi, channels: ["sms", "email"] })).toMatchObject({
      multiChannel: [1, 0],
    });
  });

  it("never sends channel or nudgeId", () => {
    const stray = {
      ...multi,
      channel: "email",
      nudgeId: NUDGE_ID,
      generateOtp: true,
      content: { templateId: 1 },
      from: { email: EMAIL },
      replyTo: EMAIL,
    } as unknown as MultiChannelSendInput;
    for (const built of [multiBody(multi), multiBody(stray)]) {
      for (const key of [
        "channel",
        "nudgeId",
        "generateOtp",
        "templateId",
        "template",
        "senderEmail",
        "senderName",
        "senderNumber",
        "replyTo",
      ]) {
        expect(built, key).not.toHaveProperty(key);
      }
    }
    expect(multiBody(stray)).toStrictEqual(multiBody(multi));
  });

  it("sends only the addresses the listed channels use", () => {
    const phones = multiBody({
      externalRef: REF,
      channels: ["sms", "whatsapp", "ivr"],
      to: { phone: PHONE },
      mergeTags: {},
    });
    expect(phones).toStrictEqual({
      nudgeExternalRef: REF,
      multiChannel: [1, 2, 4],
      toPhoneNumber: PHONE,
      mergeTags: [],
    });
    // An address no listed channel uses is not sent.
    const stray = multiBody({
      externalRef: REF,
      channels: ["sms", "ivr"],
      to: { email: EMAIL, phone: PHONE },
      mergeTags: {},
    });
    expect(stray).not.toHaveProperty("toEmailAddress");
  });

  it("adds the key as given, and recipientId, only when given", () => {
    expect(multiBody(multi)).not.toHaveProperty("idempotencyKey");
    expect(multiBody(multi)).not.toHaveProperty("recipientId");
    const body = multiBody({
      ...multi,
      idempotencyKey: placeholderId(1),
      recipientId: "fixture-recipient",
    });
    // The key is sent once, as given.
    expect(body.idempotencyKey).toBe(placeholderId(1));
    expect(body.recipientId).toBe("fixture-recipient");
  });

  it("adds the e-mail extras and collections when e-mail is listed", () => {
    const extras = {
      cc: CC,
      bcc: BCC,
      attachments: [PDF],
      collections: { fixtureItems: [{ fixtureTag: "fixture value" }] },
    };
    expect(multiBody({ ...multi, ...extras })).toStrictEqual({
      nudgeExternalRef: REF,
      multiChannel: [0, 1],
      toEmailAddress: EMAIL,
      toPhoneNumber: PHONE,
      mergeTags: TAG_LIST,
      emailCc: CC.join(","),
      emailBcc: BCC.join(","),
      emailAttachments: [
        {
          fileName: "fixture.pdf",
          mimeType: "application/pdf",
          content: BYTES_BASE64,
        },
      ],
      collections: [{ name: "fixtureItems", rows: [{ mergeTags: TAG_LIST }] }],
    });
    // They are e-mail fields: without e-mail none is sent.
    const phones: MultiChannelSendInput = {
      externalRef: REF,
      channels: ["sms", "whatsapp"],
      to: { phone: PHONE },
      mergeTags: {},
    };
    const stray = { ...phones, ...extras } as MultiChannelSendInput;
    expect(multiBody(stray)).toStrictEqual(multiBody(phones));
  });
});

describe("readMultiResult", () => {
  const sent = (channel: number, n: number): Record<string, unknown> => ({
    channel,
    notificationLogId: placeholderId(n),
    errCode: 0,
  });
  const missing = {
    channel: 2,
    errCode: 139,
    errors: ["Nudge not found for the given nudgeExternalRef and channel."],
  };
  const body = (...results: unknown[]): Record<string, unknown> => ({
    HasErrors: false,
    Code: 200,
    NotificationLogId: null,
    NudgeExternalRef: REF,
    Results: results,
  });

  it("reads every leg accepted as all-accepted", () => {
    const result: MultiChannelSendResult | undefined = readMultiResult(
      body(sent(0, 1), sent(1, 2)),
      ["email", "sms"],
    );
    expect(result).toStrictEqual({
      outcome: "all-accepted",
      legs: [
        {
          channel: "email",
          accepted: true,
          notificationLogId: placeholderId(1),
        },
        { channel: "sms", accepted: true, notificationLogId: placeholderId(2) },
      ],
    });
  });

  it("reads some legs accepted as partial", () => {
    expect(
      readMultiResult(body(sent(0, 1), missing), ["email", "whatsapp"]),
    ).toStrictEqual({
      outcome: "partial",
      legs: [
        {
          channel: "email",
          accepted: true,
          notificationLogId: placeholderId(1),
        },
        {
          channel: "whatsapp",
          accepted: false,
          code: "not-found",
          nudgeErrCode: 139,
          notificationLogId: null,
        },
      ],
    });
  });

  it("puts the legs in the order the channels were asked for", () => {
    const result = readMultiResult(body(sent(1, 2), missing, sent(0, 1)), [
      "email",
      "sms",
      "whatsapp",
    ]);
    expect(result?.legs.map((leg) => leg.channel)).toStrictEqual([
      "email",
      "sms",
      "whatsapp",
    ]);
    expect(result?.outcome).toBe("partial");
  });

  it("gives a channel that has no leg a leg that says server", () => {
    expect(readMultiResult(body(sent(0, 1)), ["email", "sms"])).toStrictEqual({
      outcome: "partial",
      legs: [
        {
          channel: "email",
          accepted: true,
          notificationLogId: placeholderId(1),
        },
        {
          channel: "sms",
          accepted: false,
          code: "server",
          nudgeErrCode: null,
          notificationLogId: null,
        },
      ],
    });
  });

  it("reads the envelope's flags and its own log id as nothing", () => {
    const loud = {
      ...body(sent(0, 1), sent(1, 2)),
      HasErrors: true,
      Code: 400,
      ErrCode: 139,
      Error: "x",
      NotificationLogId: placeholderId(9),
    };
    expect(readMultiResult(loud, ["email", "sms"])?.outcome).toBe(
      "all-accepted",
    );
    const camel = {
      hasErrors: false,
      code: 200,
      results: [sent(0, 1), sent(1, 2)],
    };
    expect(readMultiResult(camel, ["email", "sms"])?.outcome).toBe(
      "all-accepted",
    );
  });

  it("reads nothing when no leg was accepted", () => {
    const blocked = { ...sent(0, 1), errCode: 138, errors: ["x"] };
    expect(readMultiResult(body(blocked, missing), ["email", "whatsapp"])).toBe(
      undefined,
    );
    expect(readMultiResult(body(), ["email", "sms"])).toBeUndefined();
  });

  it("reads nothing without a Results array", () => {
    for (const answer of [
      { HasErrors: false, Code: 200, NotificationLogId: placeholderId(1) },
      { ...body(), Results: null },
      { ...body(), Results: {} },
      null,
      [],
      "accepted",
    ]) {
      expect(readMultiResult(answer, ["email", "sms"])).toBeUndefined();
    }
  });

  it("reads nothing when a leg is unreadable, twice over or on a channel not asked for", () => {
    const channels = ["email", "sms"] as const;
    for (const stray of [
      { channel: 6, errCode: 139 },
      null,
      sent(2, 3),
      sent(3, 3),
      sent(0, 3),
    ]) {
      expect(
        readMultiResult(body(sent(0, 1), sent(1, 2), stray), channels),
      ).toBeUndefined();
    }
  });
});
