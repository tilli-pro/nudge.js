import { describe, expect, it, type Mock, vi } from "vitest";
import { classifyResponse, isRecord, readField } from "../src/classify.js";
import { createNudgeClient } from "../src/client.js";
import { isNudgeError } from "../src/errors.js";
import { createHttpTransport } from "../src/http-transport.js";
import {
  FIXTURE_OUTCOMES,
  fixtureResponseText,
  loadFixture,
  loadFixtures,
  placeholderId,
} from "./helpers/fixtures.js";
import type { NudgeClient } from "../src/client.js";
import type { NudgeError, SendLeg } from "../src/errors.js";
import type {
  DirectSendInput,
  MultiChannelSendInput,
  SendInput,
} from "../src/send.js";
import type { Fixture, FixtureFormPart } from "./helpers/fixtures.js";

const BASE_URL = "https://nudge.example.com/api";
const API_KEY = "test-api-key";
const EMAIL = "recipient-1@example.com";
const PHONE = "+15550100001";
const REF = "fixture-ref";
const TAGS = { fixtureTag: "fixture value" };

type FetchStub = Mock<typeof globalThis.fetch>;
type Wire = any;

// Requests the client never sends: validation refuses the four cc addresses, the duplicate tag, the two
// recipients of send.recipient-failed, the push channel of send.logid-empty, the channel list without a
// ref of send.multi.ref-required and the SMS change without a phone of preferences.update.phone-required;
// send.problem-details cannot bind on purpose.
const TRANSPORT_ONLY = [
  "preferences.update.phone-required",
  "send.cc-too-many",
  "send.duplicate-tag",
  "send.logid-empty",
  "send.multi.ref-required",
  "send.problem-details",
  "send.recipient-failed",
];

const NOT_FOUND_LEG = {
  accepted: false,
  code: "not-found",
  nudgeErrCode: 139,
  notificationLogId: null,
} as const;

// The legs an account rule added, or every leg of a multi-channel send, written from the recorded Results
// and independent of src/.
const FAN_OUT: Record<string, readonly SendLeg[]> = {
  "send.multi.all-accepted": [
    { channel: "email", accepted: true, notificationLogId: placeholderId(1) },
    { channel: "sms", accepted: true, notificationLogId: placeholderId(2) },
  ],
  "send.multi.partial": [
    {
      channel: "email",
      accepted: false,
      code: "rejected",
      nudgeErrCode: 138,
      notificationLogId: placeholderId(1),
    },
    { channel: "sms", accepted: true, notificationLogId: placeholderId(2) },
    { channel: "whatsapp", ...NOT_FOUND_LEG },
  ],
  "send.multi.none-blocked": [
    {
      channel: "email",
      accepted: false,
      code: "rejected",
      nudgeErrCode: 138,
      notificationLogId: placeholderId(1),
    },
    {
      channel: "sms",
      accepted: false,
      code: "rejected",
      nudgeErrCode: 148,
      notificationLogId: placeholderId(2),
    },
  ],
  "send.multi.none-failed": [
    { channel: "email", ...NOT_FOUND_LEG },
    { channel: "sms", ...NOT_FOUND_LEG },
  ],
  // errCode 0 on both legs, and neither was sent: the errors say why.
  "send.multi.leg-zero-code-errors": [
    {
      channel: "email",
      accepted: false,
      code: "rate-limited",
      nudgeErrCode: null,
      notificationLogId: null,
    },
    {
      channel: "sms",
      accepted: false,
      code: "invalid",
      nudgeErrCode: null,
      notificationLogId: null,
    },
  ],
  "send.fanout-accepted": [
    {
      channel: "sms",
      accepted: false,
      code: "invalid",
      nudgeErrCode: 115,
      notificationLogId: null,
    },
  ],
  "send.fanout-rejected": [
    { channel: "sms", accepted: true, notificationLogId: placeholderId(2) },
  ],
};

type SendOverrides = Partial<Omit<SendInput, "channel" | "to" | "nudgeId">>;

function emailSend(overrides: SendOverrides = {}): SendInput {
  return {
    externalRef: REF,
    channel: "email",
    to: { email: EMAIL },
    mergeTags: TAGS,
    ...overrides,
  };
}

function smsSend(
  overrides: SendOverrides & { readonly to?: { readonly phone: string } } = {},
): SendInput {
  return {
    externalRef: REF,
    channel: "sms",
    to: { phone: PHONE },
    mergeTags: TAGS,
    ...overrides,
  };
}

function bodyRecord(name: string): Readonly<Record<string, unknown>> {
  const body = loadFixture(name).request.body;
  if (!isRecord(body)) throw new Error(`fixture ${name} has no request body`);
  return body;
}

function text(record: unknown, key: string): string {
  const value = readField(record, key);
  if (typeof value !== "string") throw new Error(`${key} is not a string`);
  return value;
}

function count(record: unknown, key: string): number {
  const value = readField(record, key);
  if (typeof value !== "number") throw new Error(`${key} is not a number`);
  return value;
}

function listWindow(client: NudgeClient, name: string) {
  const body = bodyRecord(name);
  const [timeZone, email, from, to] = [
    "ianaTimeZoneId",
    "email",
    "fromTime",
    "toTime",
  ].map((key) => text(body, key));
  return client.stats.list({
    channel: "email",
    timeZone,
    email,
    from,
    to,
    top: count(body, "top"),
  });
}

function updateFirstChange(client: NudgeClient, name: string): Promise<void> {
  const preferences = readField(bodyRecord(name), "preferences");
  const first: unknown = Array.isArray(preferences)
    ? preferences[0]
    : undefined;
  const changes = [
    { preferenceType: text(first, "preferenceType"), email: true },
  ];
  return client.preferences.update({
    recipientId: "fixture-recipient",
    email: EMAIL,
    changes,
  });
}

function phoneSend(
  channel: "whatsapp" | "ivr",
  mergeTags: Readonly<Record<string, string>> = TAGS,
): SendInput {
  return { externalRef: REF, channel, to: { phone: PHONE }, mergeTags };
}

// The seven bytes of the text "fixture": the fixture holds their base64, Zml4dHVyZQ==.
const FIXTURE_BYTES = new Uint8Array([102, 105, 120, 116, 117, 114, 101]);

const sendPlainEmail = (client: NudgeClient) => client.send(emailSend());
const sendKeyed = (client: NudgeClient) =>
  client.send(emailSend({ idempotencyKey: placeholderId(1) }));
const details = (client: NudgeClient) =>
  client.stats.details({
    channel: "email",
    notificationLogId: placeholderId(1),
  });
const emailBody = (client: NudgeClient) =>
  client.stats.body({ channel: "email", notificationLogId: placeholderId(1) });
const lookup = { recipientId: "fixture-recipient" };
const link = {
  fixtureTag: "fixture value",
  Unsubscribe: "https://example.com/unsubscribe",
};

// A direct send carries its own content: a stored template by id, or the text itself.
const DIRECT_EMAIL_TEMPLATE: DirectSendInput = {
  channel: "email",
  to: { email: EMAIL },
  content: { templateId: 1 },
  mergeTags: TAGS,
};
const DIRECT_EMAIL_INLINE: DirectSendInput = {
  channel: "email",
  to: { email: EMAIL },
  content: { subject: "Fixture subject", html: "<p>%fixtureTag%</p>" },
  mergeTags: TAGS,
};
const DIRECT_WHATSAPP: DirectSendInput = {
  channel: "whatsapp",
  to: { phone: PHONE },
  content: { templateId: 1 },
  mergeTags: TAGS,
};
const directWhatsApp = (client: NudgeClient) =>
  client.sendDirect(DIRECT_WHATSAPP);
const directEmailTemplate = (client: NudgeClient) =>
  client.sendDirect(DIRECT_EMAIL_TEMPLATE);

const MULTI: MultiChannelSendInput = {
  externalRef: REF,
  channels: ["email", "sms"],
  to: { email: EMAIL, phone: PHONE },
  mergeTags: TAGS,
};
const sendMulti = (client: NudgeClient) => client.sendMultiChannel(MULTI);

const otpSms = {
  externalRef: REF,
  channel: "sms",
  to: { phone: PHONE },
  mergeTags: TAGS,
} as const;
// The code is sent as the numeric value of what the person typed.
const verify = (client: NudgeClient) =>
  client.otp.verify({ otpSessionId: 12345, code: "012345" });

// The file of every import fixture: a header and one row of placeholders, 62 bytes as UTF-8.
const CSV = "EmailAddress,fixtureTag\nrecipient-1@example.com,fixture value\n";
const importBy = (externalRef: string) => (client: NudgeClient) =>
  client.batch.import({
    channel: "email",
    externalRef,
    fileName: "fixture-contacts.csv",
    content: CSV,
  });
const importFile = importBy(REF);
const launchBy = (externalRef: string) => (client: NudgeClient) =>
  client.batch.launch({ channel: "email", externalRef });

const CALLS: Record<string, (client: NudgeClient) => Promise<unknown>> = {
  "surveys.list.page": (client) =>
    client.surveys.list({
      surveyName: "Fixture survey",
      from: new Date("2026-12-01T00:00:00.000Z"),
      to: new Date("2026-12-07T00:00:00.000Z"),
      recipientId: "fixture-recipient",
      skip: 0,
      top: 10,
    }),
  "surveys.list.empty": (client) =>
    client.surveys.list({ surveyName: "Fixture survey unknown" }),
  "batch.import.created": importFile,
  "batch.import.group-zero": importFile,
  "batch.import.row-mismatch": importFile,
  "batch.import.empty-columns": importFile,
  "batch.import.exception": importFile,
  "batch.import.unknown-ref": importBy("fixture-ref-unknown"),
  "batch.launch.launched": launchBy(REF),
  // The wall time is written with a T and sent with a space.
  "batch.launch.scheduled": (client) =>
    client.batch.launch({
      channel: "sms",
      nudgeId: 1,
      schedule: { at: "2027-01-05T09:00:00", timeZone: "America/New_York" },
    }),
  "batch.launch.unauthorized": launchBy(REF),
  "batch.launch.unknown-ref": launchBy("fixture-ref-unknown"),
  "batch.launch.nudge-not-found": (client) =>
    client.batch.launch({ channel: "email", nudgeId: 2 }),
  "batch.launch.realtime-refused": (client) =>
    client.batch.launch({ channel: "email", nudgeId: 1 }),
  "otp.send.accepted": (client) =>
    client.otp.send({ ...otpSms, expirySeconds: 60, length: 6 }),
  "otp.send.replay": (client) =>
    client.otp.send({
      externalRef: REF,
      channel: "email",
      to: { email: EMAIL },
      mergeTags: TAGS,
      idempotencyKey: placeholderId(1),
    }),
  "otp.send.session-zero": (client) => client.otp.send(otpSms),
  "otp.verify.verified": verify,
  "otp.verify.wrong-code": verify,
  "otp.verify.unknown-session": verify,
  "otp.verify.expired": verify,
  "otp.verify.blocked": verify,
  "otp.verify.unauthorized": verify,
  "send.accepted": sendKeyed,
  "send.replay": sendKeyed,
  "send.unknown-ref": (client) =>
    client.send(emailSend({ externalRef: "fixture-ref-unknown" })),
  "send.inactive-nudge": (client) =>
    client.send(emailSend({ externalRef: "fixture-ref-inactive" })),
  "send.missing-merge-tag": (client) =>
    client.send(emailSend({ mergeTags: {} })),
  "send.link-tag-refused": (client) =>
    client.send(emailSend({ mergeTags: link })),
  "send.unauthorized-key": sendPlainEmail,
  "send.ip-not-allowed": sendPlainEmail,
  "send.rate-limited-account": sendPlainEmail,
  "send.rate-limited-recipient": sendPlainEmail,
  "send.all-unsubscribed": sendPlainEmail,
  "send.suppressed": sendPlainEmail,
  "send.no-consent": sendPlainEmail,
  "send.do-not-call": (client) => client.send(smsSend()),
  "send.reassigned-number": (client) => client.send(smsSend()),
  "send.logid-error-text": sendPlainEmail,
  "send.logid-missing": sendPlainEmail,
  "send.fanout-accepted": sendPlainEmail,
  "send.fanout-rejected": (client) =>
    client.send(emailSend({ mergeTags: { ...TAGS, PhoneNumber: PHONE } })),
  "send.server-error": sendPlainEmail,
  "send.not-enough-balance": (client) => client.send(smsSend()),
  "send.nudge-id-accepted": (client) =>
    client.send({
      nudgeId: 1,
      channel: "email",
      to: { email: EMAIL },
      mergeTags: TAGS,
    }),
  "send.fault-in-200": sendPlainEmail,
  "send.whatsapp-accepted": (client) => client.send(phoneSend("whatsapp")),
  "send.ivr-accepted": (client) => client.send(phoneSend("ivr")),
  // The call omits a tag the template lists.
  "send.whatsapp-tags-required": (client) =>
    client.send(phoneSend("whatsapp", {})),
  "send.email-extras-accepted": (client) =>
    client.send({
      externalRef: REF,
      channel: "email",
      to: { email: EMAIL },
      mergeTags: TAGS,
      cc: ["recipient-2@example.com", "recipient-3@example.com"],
      bcc: ["recipient-4@example.com"],
      attachments: [
        {
          fileName: "fixture.pdf",
          mimeType: "application/pdf",
          content: FIXTURE_BYTES,
        },
      ],
      collections: { fixtureItems: [TAGS] },
    }),
  "send.direct.email-template": directEmailTemplate,
  // replyTo is not given: the SDK sends the sender's address in its place.
  "send.direct.email-inline": (client) =>
    client.sendDirect({
      ...DIRECT_EMAIL_INLINE,
      from: { email: "sender@example.com", name: "Fixture Sender" },
    }),
  "send.direct.sms-inline": (client) =>
    client.sendDirect({
      channel: "sms",
      to: { phone: PHONE },
      content: { text: "Fixture text" },
      from: { phone: "+15550100002" },
    }),
  "send.direct.whatsapp-template": directWhatsApp,
  "send.direct.whatsapp-blocked": directWhatsApp,
  // The account must name a sender, and the call names none.
  "send.direct.sender-required": (client) =>
    client.sendDirect(DIRECT_EMAIL_INLINE),
  "send.direct.email-suppressed": directEmailTemplate,
  "send.direct.template-not-found": (client) =>
    client.sendDirect({
      channel: "sms",
      to: { phone: PHONE },
      content: { templateId: 2 },
      mergeTags: TAGS,
    }),
  "send.multi.all-accepted": (client) =>
    client.sendMultiChannel({ ...MULTI, idempotencyKey: placeholderId(1) }),
  "send.multi.partial": (client) =>
    client.sendMultiChannel({
      ...MULTI,
      channels: ["email", "sms", "whatsapp"],
    }),
  "send.multi.none-blocked": sendMulti,
  // The ref names no nudge on either channel: Nudge answers a leg each, not one refusal.
  "send.multi.none-failed": (client) =>
    client.sendMultiChannel({ ...MULTI, externalRef: "fixture-ref-unknown" }),
  "send.multi.leg-zero-code-errors": sendMulti,
  "send.sms-accepted": (client) =>
    client.send(smsSend({ idempotencyKey: placeholderId(1) })),
  "send.sms-number-refused": (client) =>
    client.send(smsSend({ to: { phone: "+1555" } })),
  "stats.list.window": (client) => listWindow(client, "stats.list.window"),
  "stats.list.invalid-timezone": (client) =>
    listWindow(client, "stats.list.invalid-timezone"),
  "stats.details.null-merge-tags": details,
  "stats.details.merge-tags": details,
  "stats.details.unknown-id": details,
  "stats.details.exception": details,
  "stats.details.whatsapp": (client) =>
    client.stats.details({
      channel: "whatsapp",
      notificationLogId: placeholderId(1),
    }),
  "stats.list.clicks": (client) =>
    client.stats.list({
      channel: "email",
      timeZone: "Etc/UTC",
      top: 25,
      includeClicks: true,
    }),
  "stats.list.push": (client) =>
    client.stats.list({ channel: "push", timeZone: "Etc/UTC" }),
  "stats.list.invalid-nudge-id": (client) =>
    client.stats.list({ channel: "email", timeZone: "Etc/UTC", nudgeId: 7 }),
  "stats.body.email": emailBody,
  "stats.body.empty": emailBody,
  "stats.body.exception": emailBody,
  "stats.body.invalid-logid": (client) =>
    client.stats.body({ channel: "sms", notificationLogId: placeholderId(1) }),
  "preferences.get.found": (client) => client.preferences.get(lookup),
  "preferences.get.other-channels": (client) => client.preferences.get(lookup),
  "preferences.history.found": (client) => client.preferences.history(lookup),
  "preferences.history.empty": (client) =>
    client.preferences.history({ recipientId: "fixture-recipient-unchanged" }),
  "preferences.history.null-type": (client) =>
    client.preferences.history(lookup),
  "preferences.link.created": (client) =>
    client.preferences.createLink({
      ...lookup,
      expiresInMinutes: 60,
      categories: ["Fixture category"],
    }),
  "preferences.link.refused": (client) =>
    client.preferences.createLink({
      ...lookup,
      categories: ["fixture-unknown-category"],
    }),
  "preferences.update.accepted": (client) =>
    updateFirstChange(client, "preferences.update.accepted"),
  "preferences.update.refused": (client) =>
    updateFirstChange(client, "preferences.update.refused"),
};

const preferenceList = (body: Wire) =>
  body.map((item: Wire) => ({
    preferenceType: item.preferenceType,
    channel: String(item.channel).toLowerCase(),
    isSubscribed: item.isSubscribed,
    lastModifiedOn: item.lastModifiedOn ?? null,
    modifiedBy: item.modifiedBy ?? null,
    unsubscribeReason: item.unsubscribeReason ?? null,
    termsVersion: item.termsVersion ?? null,
    ipAddress: item.ipAddress ?? null,
    confirmationSentOn: item.subscribeConfEmailSentTime ?? null,
  }));

// What each recorded check must resolve to. A wrong code reports the count in the answer, never
// below 0; every other refusal reports 0.
const VERIFIED: Record<string, unknown> = {
  "otp.verify.verified": { verified: true },
  "otp.verify.wrong-code": {
    verified: false,
    reason: "wrong-code",
    attemptsLeft: 4,
  },
  "otp.verify.unknown-session": {
    verified: false,
    reason: "unknown-session",
    attemptsLeft: 0,
  },
  "otp.verify.expired": { verified: false, reason: "expired", attemptsLeft: 0 },
  "otp.verify.blocked": { verified: false, reason: "blocked", attemptsLeft: 0 },
};

// What a success must resolve to, written from the recorded response body and independent of src/.
const RESULTS: Record<string, (body: Wire, name: string) => unknown> = {
  // recipientIdWarning is always null and no part of the result.
  "batch.import": ({ data }) => ({ recipientGroupId: data.recipientGroupId }),
  // A launch answers no handle.
  "batch.launch": () => undefined,
  "otp.send": (body) => ({
    accepted: true,
    notificationLogId: body.NotificationLogId,
    otpSessionId: body.OtpSessionId,
    // ExpiresAt of both fixtures, 2026-12-25T10:01:00.1234567Z, to the millisecond.
    expiresAt: "2026-12-25T10:01:00.123Z",
  }),
  "otp.verify": (_body, name) => VERIFIED[name],
  send: (body, name) => ({
    accepted: true,
    notificationLogId: body.NotificationLogId,
    fanOut: FAN_OUT[name] ?? [],
  }),
  // A direct send never fans out; the SMS answer's OtpSessionId of 0 is no part of the result.
  "send.direct": (body) => ({
    accepted: true,
    notificationLogId: body.NotificationLogId,
    fanOut: [],
  }),
  // The envelope carries no log id and no flag worth reading: the legs are the result.
  "send.multi": (body, name) => ({
    outcome: body.Results.every((leg: Wire) => leg.errCode === 0 && !leg.errors)
      ? "all-accepted"
      : "partial",
    legs: FAN_OUT[name],
  }),
  // On push Nudge puts the device token where the other channels have the number; only
  // stats.list.clicks asked for click events.
  "stats.list": (body, name) => ({
    entries: body.data.pageData.map((entry: Wire) => ({
      notificationLogId: entry.guid,
      recipientId: entry.recipientId ?? null,
      email: entry.toEmail ?? null,
      phone: name === "stats.list.push" ? null : (entry.mobileNumber ?? null),
      deviceToken: name === "stats.list.push" ? entry.mobileNumber : null,
      scheduledOn: entry.scheduledOn,
      sentOn: entry.sentOn ?? null,
      status: entry.status,
      statusText: entry.statusText,
      failureDescription: entry.failureDescription ?? null,
      nudgeName: entry.nudgeName ?? null,
      clicksCount: entry.clicksCount,
      clicks:
        name === "stats.list.clicks"
          ? entry.clickEvents.map((click: Wire) => ({
              clickedOn: click.clickedOn,
              device: click.device,
              browser: click.browser,
              platform: click.platForm,
              mergeTagName: click.mergeTagName,
              shortUrlKey: click.shortUrlKey,
            }))
          : null,
    })),
  }),
  // An empty body is Nudge holding the log and no body for it.
  "stats.body": ({ data }) => ({ content: data === "" ? null : data }),
  "stats.details": ({ data }) => ({
    notificationLogId: data.id,
    recipientId: data.recipientId ?? null,
    email: data.email ?? null,
    phone: data.phoneNumber ?? null,
    status: data.status,
    customFields: data.customFields ?? {},
    paymentUrl: data.paymentUrl ?? null,
    mergeTags: (data.mergeTags ?? []).map((tag: Wire) => ({
      name: tag.name,
      value: tag.value ?? "",
      isServiceTag: tag.isServiceTag === true,
    })),
  }),
  // totalCount counts the page and is no part of the result; Nudge repeats the survey's name on each answer.
  "surveys.list": ({ data }) => ({
    entries: data.pageData.map((row: Wire) => ({
      recipientId: row.recipientId ?? null,
      submittedAt: row.submitTime ?? null,
      answers: row.reportForms.map((answer: Wire) => ({
        id: answer.id,
        name: answer.name ?? null,
        value: answer.value ?? null,
      })),
    })),
  }),
  "preferences.get": preferenceList,
  "preferences.history": preferenceList,
  "preferences.update": () => undefined,
  // Nudge names the preference link customerPreferenceUrl; the result holds nothing else.
  "preferences.link": ({ data }) => ({ url: data.customerPreferenceUrl }),
};

function replay(fixture: Fixture): FetchStub {
  const { status, headers } = fixture.response;
  return vi.fn<typeof globalThis.fetch>(
    async () =>
      new Response(fixtureResponseText(fixture) || null, { status, headers }),
  );
}

function sentCall(fetchStub: FetchStub): { url: string; init: RequestInit } {
  expect(fetchStub).toHaveBeenCalledTimes(1);
  const call = fetchStub.mock.lastCall;
  if (!call) throw new Error("fetch was not called");
  return { url: String(call[0]), init: call[1] ?? {} };
}

// The parts of a sent form as a fixture holds them: a file is its name, type and size.
function sentForm(body: unknown): FixtureFormPart[] {
  if (!(body instanceof FormData)) throw new Error("the body is not a form");
  return [...body.entries()].map(([name, value]) =>
    typeof value === "string"
      ? { name, value }
      : {
          name,
          filename: value.name,
          contentType: value.type,
          bytes: value.size,
        },
  );
}

function expectSentRequest(fetchStub: FetchStub, fixture: Fixture): void {
  const { url, init } = sentCall(fetchStub);
  const { query, path, method, body, form } = fixture.request;
  const suffix =
    query === undefined || Object.keys(query).length === 0
      ? ""
      : `?${new URLSearchParams(query)}`;
  expect(url).toBe(`${BASE_URL}/${path}${suffix}`);
  expect(init.method).toBe(method);
  if (form !== undefined) {
    expect(sentForm(init.body)).toEqual(form);
    // fetch writes the content type of a form, with its boundary.
    expect(new Headers(init.headers).has("content-type")).toBe(false);
  } else if (body === undefined) expect(init.body).toBeUndefined();
  else expect(JSON.parse(String(init.body))).toEqual(body);
  expect(new Headers(init.headers).get("authorization")).toBe(API_KEY);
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

describe("every fixture", () => {
  it("covers every fixture", () => {
    expect([...Object.keys(CALLS), ...TRANSPORT_ONLY].sort()).toEqual(
      loadFixtures().map((fixture) => fixture.name),
    );
  });

  it.each(Object.keys(CALLS))(
    "%s: sends the recorded request and gets its outcome",
    async (name) => {
      const fixture = loadFixture(name);
      const outcome = FIXTURE_OUTCOMES[name];
      const call = CALLS[name];
      if (outcome === undefined || call === undefined)
        throw new Error(`no outcome or call for ${name}`);
      const fetchStub = replay(fixture);
      const client = createNudgeClient({
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        fetch: fetchStub,
      });
      if (outcome.ok) {
        const result = RESULTS[fixture.operation];
        if (result === undefined)
          throw new Error(`no expected result for ${fixture.operation}`);
        await expect(call(client)).resolves.toEqual(
          result(fixture.response.body, name),
        );
      } else {
        const { code, status, nudgeErrCode, notificationLogId } = outcome;
        const error = await failure(call(client));
        expect(error).toMatchObject({
          code,
          operation: fixture.operation,
          status,
          nudgeErrCode,
          notificationLogId,
          fanOut: FAN_OUT[name] ?? [],
        });
      }
      expectSentRequest(fetchStub, fixture);
    },
  );

  it("stats.list sends to unchanged and returns a log from Nudge's extra day", async () => {
    const fixture = loadFixture("stats.list.window");
    const fetchStub = replay(fixture);
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: fetchStub,
    });
    const to = text(bodyRecord(fixture.name), "toTime");
    const page = await listWindow(client, fixture.name);
    expect(
      readField(JSON.parse(String(sentCall(fetchStub).init.body)), "toTime"),
    ).toBe(to);
    expect(page.entries.some((entry) => entry.scheduledOn > to)).toBe(true);
  });

  it("stats.list rejects the zone UTC as invalid, with Nudge's code and text", async () => {
    const fixture = loadFixture("stats.list.invalid-timezone");
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: replay(fixture),
    });
    const error = await failure(
      client.stats.list({ channel: "email", timeZone: "UTC" }),
    );
    expect(error).toMatchObject({
      code: "invalid",
      status: 400,
      nudgeErrCode: 136,
      serverMessage: "Invalid Iana time zone id: UTC",
      retryable: false,
    });
  });

  it("stats.details returns the tags Nudge filled in beside the send's, none marked as its own", async () => {
    const fixture = loadFixture("stats.details.merge-tags");
    expect(fixture.origin).toBe("recorded");
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: replay(fixture),
    });
    const read = await details(client);
    expect(read.mergeTags).toEqual([
      { name: "fixtureTag", value: "fixture value", isServiceTag: false },
      { name: "EmailAddress", value: EMAIL, isServiceTag: false },
      {
        name: "Unsubscribe",
        value: "https://example.com/link-1",
        isServiceTag: false,
      },
    ]);
    expect(read.customFields).toEqual({ RecipientId: null });
    expect(read.recipientId).toBeNull();
  });

  it.each(TRANSPORT_ONLY)(
    "%s classifies through the HTTP transport",
    async (name) => {
      const fixture = loadFixture(name);
      const outcome = FIXTURE_OUTCOMES[name];
      if (outcome === undefined || outcome.ok)
        throw new Error(`${name} must be an error outcome`);
      const fetchStub = replay(fixture);
      const transport = createHttpTransport({
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        fetch: fetchStub,
      });
      const { operation, request } = fixture;
      const response = await transport.request({
        operation,
        method: request.method,
        path: request.path,
        body: request.body,
      });
      expectSentRequest(fetchStub, fixture);
      const { code, status, nudgeErrCode, notificationLogId } = outcome;
      expect(classifyResponse(operation, response)).toMatchObject({
        code,
        operation,
        status,
        nudgeErrCode,
        notificationLogId,
      });
    },
  );

  it("names an expected answer for every check that resolves", () => {
    const resolved = loadFixtures()
      .filter(
        ({ name, operation }) =>
          operation === "otp.verify" && FIXTURE_OUTCOMES[name]?.ok === true,
      )
      .map((fixture) => fixture.name);
    expect(resolved).toEqual(Object.keys(VERIFIED).sort());
  });

  it.each([true, false])(
    "says a failed OTP send can be repeated only with a key, and a check never: keyed %s",
    async (keyed) => {
      const client = createNudgeClient({
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        fetch: replay(loadFixture("send.server-error")),
      });
      const send = await failure(
        client.otp.send({
          ...otpSms,
          ...(keyed ? { idempotencyKey: placeholderId(1) } : {}),
        }),
      );
      expect(send).toMatchObject({
        code: "server",
        operation: "otp.send",
        retryable: keyed,
        transient: true,
      });
      expect(await failure(verify(client))).toMatchObject({
        code: "server",
        operation: "otp.verify",
        retryable: false,
        transient: true,
      });
    },
  );

  it("names a fan-out fixture for every body that carries Results", () => {
    const withResults = loadFixtures()
      .filter((fixture) => readField(fixture.response.body, "Results"))
      .map((fixture) => fixture.name);
    expect(withResults).toEqual(Object.keys(FAN_OUT).sort());
  });

  it.each([true, false])(
    "reads the wait and the retry rule of a failed send, keyed: %s",
    async (keyed) => {
      const run = async (name: string) => {
        const client = createNudgeClient({
          apiKey: API_KEY,
          baseUrl: BASE_URL,
          fetch: replay(loadFixture(name)),
        });
        return await failure(
          client.send(
            emailSend(keyed ? { idempotencyKey: placeholderId(1) } : {}),
          ),
        );
      };
      expect(await run("send.rate-limited-recipient")).toMatchObject({
        retryAfterSeconds: 2468,
        retryable: true,
        transient: true,
      });
      expect(await run("send.rate-limited-account")).toMatchObject({
        retryAfterSeconds: null,
        retryable: true,
      });
      expect(await run("send.server-error")).toMatchObject({
        code: "server",
        retryable: keyed,
        transient: true,
      });
      // The added SMS was sent: no repeat, key or not.
      expect(await run("send.fanout-rejected")).toMatchObject({
        code: "rejected",
        retryable: false,
      });
    },
  );

  it.each(["send.recipient-failed", "send.logid-empty"])(
    "%s is a request the client refuses to make",
    async (name) => {
      const body = bodyRecord(name);
      const fetchStub: FetchStub = vi.fn<typeof globalThis.fetch>();
      const client = createNudgeClient({
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        fetch: fetchStub,
      });
      const input = {
        ...emailSend(),
        ...(name === "send.logid-empty"
          ? { channel: "push", to: {} }
          : { to: { email: text(body, "toEmailAddress") } }),
      } as unknown as SendInput;
      expect(await failure(client.send(input))).toMatchObject({
        code: "invalid",
        operation: "send",
        status: null,
      });
      expect(fetchStub).not.toHaveBeenCalled();
    },
  );

  it("refuses the four cc addresses of send.cc-too-many before any request", async () => {
    const cc = text(bodyRecord("send.cc-too-many"), "emailCc").split(",");
    expect(cc).toHaveLength(4);
    const fetchStub: FetchStub = vi.fn<typeof globalThis.fetch>();
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: fetchStub,
    });
    const input: SendInput = {
      externalRef: REF,
      channel: "email",
      to: { email: EMAIL },
      mergeTags: TAGS,
      cc,
    };
    expect(await failure(client.send(input))).toMatchObject({
      code: "invalid",
      operation: "send",
      status: null,
    });
    expect(fetchStub).not.toHaveBeenCalled();
    // Three of them are a send the client makes.
    fetchStub.mockResolvedValue(
      new Response(fixtureResponseText(loadFixture("send.accepted")), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await client.send({ ...input, cc: cc.slice(0, 3) });
    expect(
      readField(JSON.parse(String(sentCall(fetchStub).init.body)), "emailCc"),
    ).toBe(cc.slice(0, 3).join(","));
  });

  it("says a failed WhatsApp or IVR send cannot be repeated", async () => {
    for (const channel of ["whatsapp", "ivr"] as const) {
      const client = createNudgeClient({
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        fetch: replay(loadFixture("send.server-error")),
      });
      // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
      expect(await failure(client.send(phoneSend(channel)))).toMatchObject({
        code: "server",
        operation: "send",
        retryable: false,
        transient: true,
      });
    }
  });

  it.each(Object.keys(CALLS).filter((name) => name.startsWith("send.direct.")))(
    "%s names no nudge, no key and no channel list",
    (name) => {
      const body = bodyRecord(name);
      for (const key of [
        "nudgeId",
        "nudgeExternalRef",
        "idempotencyKey",
        "multiChannel",
        "collections",
        "generateOtp",
      ]) {
        expect(readField(body, key), key).toBeUndefined();
      }
    },
  );

  it("says a failed direct send cannot be repeated, whatever the channel", async () => {
    const inputs: readonly DirectSendInput[] = [
      DIRECT_EMAIL_TEMPLATE,
      DIRECT_EMAIL_INLINE,
      DIRECT_WHATSAPP,
    ];
    for (const input of inputs) {
      const client = createNudgeClient({
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        fetch: replay(loadFixture("send.server-error")),
      });
      // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
      expect(await failure(client.sendDirect(input))).toMatchObject({
        code: "server",
        operation: "send.direct",
        retryable: false,
        transient: true,
      });
    }
  });

  it("keeps the log of a suppressed direct e-mail, and Nudge's text off the message", async () => {
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: replay(loadFixture("send.direct.email-suppressed")),
    });
    const error = await failure(client.sendDirect(DIRECT_EMAIL_TEMPLATE));
    expect(error).toMatchObject({
      code: "rejected",
      status: 500,
      notificationLogId: placeholderId(1),
      retryable: false,
      transient: false,
    });
    expect(error.serverMessage).toBe(
      `Failed to send email: ${placeholderId(1)}`,
    );
    expect(error.message).toBe("nudge send.direct: rejected (HTTP 500)");
  });

  it.each(Object.keys(CALLS).filter((name) => name.startsWith("send.multi.")))(
    "%s lists its channels and names no channel and no nudge id",
    (name) => {
      const body = bodyRecord(name);
      const channels = readField(body, "multiChannel");
      expect(Array.isArray(channels) && channels.length >= 2).toBe(true);
      for (const key of [
        "channel",
        "nudgeId",
        "generateOtp",
        "templateId",
        "template",
      ]) {
        expect(readField(body, key), key).toBeUndefined();
      }
    },
  );

  it("resolves a partial send, and keeps every leg in request order", async () => {
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: replay(loadFixture("send.multi.partial")),
    });
    const result = await client.sendMultiChannel({
      ...MULTI,
      channels: ["whatsapp", "sms", "email"],
      to: { email: EMAIL, phone: PHONE },
    });
    expect(result.outcome).toBe("partial");
    expect(result.legs.map((leg) => [leg.channel, leg.accepted])).toEqual([
      ["whatsapp", false],
      ["sms", true],
      ["email", false],
    ]);
  });

  it.each([
    ["send.multi.none-blocked", "Failed due to customer Unsubscribed.", false],
    [
      "send.multi.none-failed",
      "Nudge not found for the given nudgeExternalRef and channel.",
      false,
    ],
    [
      "send.multi.leg-zero-code-errors",
      "Rate limit exceeded (1 per 60 min). Retry after 00:41:07.1234567.",
      true,
    ],
  ])(
    "%s throws with every leg and the text of the leg that gave the code",
    async (name, serverMessage, retryable) => {
      const client = createNudgeClient({
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        fetch: replay(loadFixture(name)),
      });
      const error = await failure(
        client.sendMultiChannel({ ...MULTI, idempotencyKey: placeholderId(1) }),
      );
      expect(error.fanOut).toEqual(FAN_OUT[name]);
      expect(error.serverMessage).toBe(serverMessage);
      expect(error.retryable).toBe(retryable);
      expect(error.retryAfterSeconds).toBe(retryable ? 2468 : null);
      expect(error.message).toBe(
        `nudge send.multi: ${error.code} (HTTP ${error.status})`,
      );
    },
  );

  it("says a failed multi-channel send cannot be repeated, key or not", async () => {
    for (const keyed of [true, false]) {
      const client = createNudgeClient({
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        fetch: replay(loadFixture("send.server-error")),
      });
      const input = keyed
        ? { ...MULTI, idempotencyKey: placeholderId(1) }
        : MULTI;
      // biome-ignore lint/performance/noAwaitInLoops: each answer is asserted in turn
      expect(await failure(client.sendMultiChannel(input))).toMatchObject({
        code: "server",
        operation: "send.multi",
        retryable: false,
        transient: true,
        fanOut: [],
      });
    }
  });

  it("refuses the channel list without a ref of send.multi.ref-required before any request", async () => {
    const body = bodyRecord("send.multi.ref-required");
    expect(readField(body, "nudgeExternalRef")).toBeUndefined();
    const fetchStub: FetchStub = vi.fn<typeof globalThis.fetch>();
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: fetchStub,
    });
    const input = {
      ...MULTI,
      externalRef: undefined,
    } as unknown as MultiChannelSendInput;
    expect(await failure(client.sendMultiChannel(input))).toMatchObject({
      code: "invalid",
      operation: "send.multi",
      status: null,
    });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("keeps the history row that has no category", async () => {
    const fixture = loadFixture("preferences.history.null-type");
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: replay(fixture),
    });
    const history = await client.preferences.history(lookup);
    expect(history.map((row) => row.preferenceType)).toEqual([
      "Fixture category",
      null,
    ]);
    // The same rows as current preferences are not a list the SDK can vouch for.
    const current = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: replay(fixture),
    });
    expect(await failure(current.preferences.get(lookup))).toMatchObject({
      code: "server",
      operation: "preferences.get",
      status: 200,
    });
  });

  it("refuses the SMS change without a phone of preferences.update.phone-required before any request", async () => {
    const body = bodyRecord("preferences.update.phone-required");
    expect(readField(body, "phoneNumber")).toBeUndefined();
    const preferences = readField(body, "preferences");
    const first: unknown = Array.isArray(preferences)
      ? preferences[0]
      : undefined;
    expect(readField(first, "smsSubscribed")).toBe(true);
    const fetchStub: FetchStub = vi.fn<typeof globalThis.fetch>();
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: fetchStub,
    });
    const update = {
      recipientId: text(body, "recipientId"),
      changes: [{ preferenceType: text(first, "preferenceType"), sms: true }],
    };
    expect(await failure(client.preferences.update(update))).toMatchObject({
      code: "invalid",
      operation: "preferences.update",
      status: null,
    });
    expect(fetchStub).not.toHaveBeenCalled();
    // With a phone it is an update the client makes.
    fetchStub.mockResolvedValue(
      new Response(
        fixtureResponseText(loadFixture("preferences.update.accepted")),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    await client.preferences.update({ ...update, phone: PHONE });
    expect(JSON.parse(String(sentCall(fetchStub).init.body))).toEqual({
      ...body,
      phoneNumber: PHONE,
    });
  });

  it("says a link that failed on Nudge's side can be asked for again", async () => {
    const fixture = loadFixture("preferences.link.refused");
    // What Nudge answers for a fault of its own: the same refusal, without data, under this text.
    const fault = {
      ...fixture,
      response: {
        ...fixture.response,
        body: {
          code: 400,
          errCode: 0,
          errors: ["Something went wrong."],
          hasErrors: true,
          errorGuid: placeholderId(1),
        },
      },
    };
    const run = async (replayed: Fixture) =>
      await failure(
        createNudgeClient({
          apiKey: API_KEY,
          baseUrl: BASE_URL,
          fetch: replay(replayed),
        }).preferences.createLink(lookup),
      );
    expect(await run(fixture)).toMatchObject({
      code: "invalid",
      serverMessage: "Preferences : fixture-unknown-category not found.",
      retryable: false,
    });
    expect(await run(fault)).toMatchObject({
      code: "server",
      status: 400,
      retryable: true,
      transient: true,
    });
  });

  it("refuses the duplicate tag before any request", async () => {
    const tags = readField(bodyRecord("send.duplicate-tag"), "mergeTags");
    if (!Array.isArray(tags))
      throw new Error("the fixture has no merge tag list");
    const mergeTags = Object.fromEntries(
      tags.map((tag) => [text(tag, "tagName"), text(tag, "tagValue")]),
    );
    expect(Object.keys(mergeTags)).toEqual(["fixtureTag", "FIXTURETAG"]);
    const fetchStub: FetchStub = vi.fn<typeof globalThis.fetch>();
    const client = createNudgeClient({
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      fetch: fetchStub,
    });
    const error = await failure(client.send(emailSend({ mergeTags })));
    expect(error).toMatchObject({
      code: "invalid",
      operation: "send",
      status: null,
    });
    expect(fetchStub).not.toHaveBeenCalled();
  });
});
