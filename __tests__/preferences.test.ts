import { describe, expect, it, vi } from "vitest";
import { createNudgeClient } from "../src/client.js";
import { isNudgeError } from "../src/errors.js";
import {
  type PreferenceLink,
  type PreferenceLinkInput,
  type PreferenceUpdate,
  preferenceLinkRequest,
  preferenceLookupRequest,
  preferenceUpdateRequest,
  readPreferenceHistory,
  readPreferenceLink,
  readPreferenceList,
  readUpdateAccepted,
} from "../src/preferences.js";
import type { NudgeTransport } from "../src/classify.js";

const EMAIL = "recipient-1@example.com";
const PHONE = "+15550100001";

const PREFERENCE = {
  preferenceType: "Fixture category",
  channel: "Email",
  isSubscribed: true,
  ipAddress: null,
  termsVersion: null,
  modifiedBy: null,
  lastModifiedOn: "2026-10-11T09:00:00",
  subscribeConfEmailSentTime: null,
  unsubscribeReason: null,
};

function updateBody(update: PreferenceUpdate): Record<string, unknown> {
  const { body } = preferenceUpdateRequest(update);
  if (typeof body !== "object" || body === null)
    throw new Error("the request has no body");
  return body as Record<string, unknown>;
}

function linkBody(input: PreferenceLinkInput): Record<string, unknown> {
  const { body } = preferenceLinkRequest(input);
  if (typeof body !== "object" || body === null)
    throw new Error("the request has no body");
  return body as Record<string, unknown>;
}

const LINK_URL = "https://nudge.example.com/S/fixture-tenant/fixture-key-1";

// A client whose transport must never be reached.
function unreachedClient() {
  const request = vi.fn<NudgeTransport["request"]>();
  const client = createNudgeClient({
    apiKey: "test-api-key",
    transport: { request },
  });
  return { client, request };
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (isNudgeError(error)) {
      return {
        code: error.code,
        operation: error.operation,
        status: error.status,
      };
    }
    throw error;
  }
  throw new Error("expected the call to reject");
}

describe("preferenceLookupRequest", () => {
  it("posts get and history with custom fields as a tag list", () => {
    const lookup = {
      recipientId: "fixture-recipient",
      customFields: { segment: "a", region: "b" },
    };
    const body = {
      recipientId: "fixture-recipient",
      customFields: [
        { tagName: "segment", tagValue: "a" },
        { tagName: "region", tagValue: "b" },
      ],
    };
    expect(preferenceLookupRequest("preferences.get", lookup)).toEqual({
      operation: "preferences.get",
      method: "POST",
      path: "v1/CustomerPreference/Get",
      body,
    });
    expect(preferenceLookupRequest("preferences.history", lookup)).toEqual({
      operation: "preferences.history",
      method: "POST",
      path: "v1/CustomerPreference/GetHistory",
      body,
    });
  });

  it("sends an empty tag list without custom fields", () => {
    const { body } = preferenceLookupRequest("preferences.get", {
      recipientId: "fixture-recipient",
    });
    expect(body).toEqual({
      recipientId: "fixture-recipient",
      customFields: [],
    });
    expect(Object.keys(body as object)).toEqual([
      "recipientId",
      "customFields",
    ]);
  });
});

describe("readPreferenceList", () => {
  it("maps a preference and lower-cases its channel", () => {
    const full = {
      ...PREFERENCE,
      modifiedBy: "api",
      termsVersion: "1.0",
      ipAddress: "192.0.2.10",
      unsubscribeReason: "fixture reason",
      subscribeConfEmailSentTime: "2026-10-11T09:05:00",
    };
    const result = readPreferenceList([full]);
    expect(result).toEqual([
      {
        preferenceType: "Fixture category",
        channel: "email",
        isSubscribed: true,
        lastModifiedOn: "2026-10-11T09:00:00",
        modifiedBy: "api",
        unsubscribeReason: "fixture reason",
        termsVersion: "1.0",
        ipAddress: "192.0.2.10",
        confirmationSentOn: "2026-10-11T09:05:00",
      },
    ]);
    expect(Object.keys(result?.[0] ?? {})).toEqual([
      ...[
        "preferenceType",
        "channel",
        "isSubscribed",
        "lastModifiedOn",
        "modifiedBy",
      ],
      ...[
        "unsubscribeReason",
        "termsVersion",
        "ipAddress",
        "confirmationSentOn",
      ],
    ]);
    expect(
      readPreferenceList([{ ...PREFERENCE, lastModifiedOn: null }])?.[0]
        ?.lastModifiedOn,
    ).toBeNull();
    expect(readPreferenceList([])).toEqual([]);
  });

  it("maps the eight channels Nudge names", () => {
    const result = readPreferenceList(
      [
        ...["Email", "SMS", "WhatsApp", "Push", "IVR"],
        ...["WebForm", "Print", "Wallet"],
      ].map((channel) => ({ ...PREFERENCE, channel })),
    );
    expect(result?.map((item) => item.channel)).toEqual([
      ...["email", "sms", "whatsapp", "push", "ivr"],
      ...["webform", "print", "wallet"],
    ]);
  });

  it("omits a preference on a channel Nudge does not name", () => {
    const result = readPreferenceList(
      ["Email", "Pigeon", "Wallet", ""].map((channel) => ({
        ...PREFERENCE,
        channel,
      })),
    );
    expect(result?.map((item) => item.channel)).toEqual(["email", "wallet"]);
    const { channel: _channel, ...withoutChannel } = PREFERENCE;
    expect(readPreferenceList([withoutChannel, PREFERENCE])).toHaveLength(1);
  });

  it("refuses a body that is not a list of preferences", () => {
    const { isSubscribed: _isSubscribed, ...withoutSubscription } = PREFERENCE;
    const refused: unknown[] = [
      undefined,
      null,
      "x",
      {},
      { data: [PREFERENCE] },
      [null],
      ["x"],
    ];
    refused.push(
      [{ ...PREFERENCE, preferenceType: 1 }],
      [{ ...PREFERENCE, isSubscribed: "true" }],
    );
    refused.push([withoutSubscription], [PREFERENCE, null]);
    for (const body of refused)
      expect(readPreferenceList(body)).toBeUndefined();
  });
});

describe("readPreferenceHistory", () => {
  it("keeps a row that has no category", () => {
    const rows = [
      PREFERENCE,
      { ...PREFERENCE, preferenceType: null, channel: "SMS" },
    ];
    const result = readPreferenceHistory(rows);
    expect(result?.map((row) => [row.preferenceType, row.channel])).toEqual([
      ["Fixture category", "email"],
      [null, "sms"],
    ]);
    expect(Object.keys(result?.[1] ?? {})).toEqual(
      Object.keys(readPreferenceList([PREFERENCE])?.[0] ?? {}),
    );
    // The current preferences always name their category.
    expect(readPreferenceList(rows)).toBeUndefined();
  });

  it("maps the eight channels and omits one Nudge does not name", () => {
    const result = readPreferenceHistory(
      ["Email", "Pigeon", "WhatsApp", "IVR", "Wallet"].map((channel) => ({
        ...PREFERENCE,
        channel,
      })),
    );
    expect(result?.map((row) => row.channel)).toEqual([
      "email",
      "whatsapp",
      "ivr",
      "wallet",
    ]);
    expect(readPreferenceHistory([])).toEqual([]);
  });

  it("refuses a body that is not a list of history rows", () => {
    const { preferenceType: _type, ...withoutType } = PREFERENCE;
    const refused: unknown[] = [undefined, null, "x", {}, [null], ["x"]];
    refused.push(
      { data: [PREFERENCE] },
      [{ ...PREFERENCE, preferenceType: 1 }],
      [withoutType],
      [{ ...PREFERENCE, isSubscribed: "true" }],
    );
    for (const body of refused)
      expect(readPreferenceHistory(body)).toBeUndefined();
  });
});

describe("preferenceUpdateRequest", () => {
  it("maps identifiers, changes and consent fields", () => {
    const spec = preferenceUpdateRequest({
      recipientId: "fixture-recipient",
      email: EMAIL,
      phone: PHONE,
      customFields: { segment: "a" },
      changes: [
        {
          preferenceType: "Fixture category",
          email: true,
          sms: false,
          unsubscribeReason: "fixture reason",
        },
        { preferenceType: "Other category", sms: true },
      ],
      consentDate: "2026-10-11T09:00:00Z",
      ipAddress: "192.0.2.10",
      termsVersion: "1.0",
    });
    expect(spec).toEqual({
      operation: "preferences.update",
      method: "POST",
      path: "v1/CustomerPreference/Update",
      body: {
        recipientId: "fixture-recipient",
        emailAddress: EMAIL,
        phoneNumber: PHONE,
        customFields: [{ tagName: "segment", tagValue: "a" }],
        preferences: [
          {
            preferenceType: "Fixture category",
            emailSubscribed: true,
            smsSubscribed: false,
            unsubscribeReason: "fixture reason",
          },
          { preferenceType: "Other category", smsSubscribed: true },
        ],
        consentDate: "2026-10-11T09:00:00Z",
        ipAddress: "192.0.2.10",
        termsVersion: "1.0",
      },
    });
    const body = spec.body as { preferences: object[] };
    expect(Object.keys(body)).toEqual([
      ...["recipientId", "emailAddress", "phoneNumber", "customFields"],
      ...["preferences", "consentDate", "ipAddress", "termsVersion"],
    ]);
    expect(Object.keys(body.preferences[0] ?? {})).toEqual([
      ...[
        "preferenceType",
        "emailSubscribed",
        "smsSubscribed",
        "unsubscribeReason",
      ],
    ]);
    expect(Object.keys(body.preferences[1] ?? {})).toEqual([
      "preferenceType",
      "smsSubscribed",
    ]);
  });

  it("always sends customFields and only the given optional keys", () => {
    const body = updateBody({
      phone: PHONE,
      changes: [{ preferenceType: "Fixture category", email: true }],
    });
    expect(Object.keys(body)).toEqual([
      "phoneNumber",
      "customFields",
      "preferences",
    ]);
    expect(body.customFields).toEqual([]);
    expect(body.preferences).toEqual([
      { preferenceType: "Fixture category", emailSubscribed: true },
    ]);
  });
});

describe("the four channel flags", () => {
  it("sends whatsapp and ivr under Nudge's names, after email and sms", () => {
    const body = updateBody({
      recipientId: "fixture-recipient",
      phone: PHONE,
      changes: [
        {
          preferenceType: "Fixture category",
          ivr: true,
          whatsapp: false,
          sms: true,
          email: false,
          unsubscribeReason: "fixture reason",
        },
        { preferenceType: "Other category", whatsapp: true },
        { preferenceType: "Third category", ivr: false },
      ],
    });
    expect(body.preferences).toEqual([
      {
        preferenceType: "Fixture category",
        emailSubscribed: false,
        smsSubscribed: true,
        whatsAppSubscribed: false,
        ivrSubscribed: true,
        unsubscribeReason: "fixture reason",
      },
      { preferenceType: "Other category", whatsAppSubscribed: true },
      { preferenceType: "Third category", ivrSubscribed: false },
    ]);
    const [first] = body.preferences as object[];
    expect(Object.keys(first ?? {})).toEqual([
      "preferenceType",
      "emailSubscribed",
      "smsSubscribed",
      "whatsAppSubscribed",
      "ivrSubscribed",
      "unsubscribeReason",
    ]);
  });
});

describe("preferences.update refusals", () => {
  const change = { preferenceType: "Fixture category", email: true };
  const refused: [string, unknown][] = [
    ["a whitespace-only recipientId", { recipientId: " ", changes: [change] }],
    [
      "a whitespace-only recipientId beside an e-mail address",
      { recipientId: "\t ", email: EMAIL, changes: [change] },
    ],
    [
      "an sms change without a phone",
      {
        recipientId: "fixture-recipient",
        changes: [{ preferenceType: "Fixture category", sms: true }],
      },
    ],
    [
      "a change that sets no flag",
      {
        recipientId: "fixture-recipient",
        changes: [{ preferenceType: "Fixture category" }],
      },
    ],
  ];
  it.each(refused)("refuses %s before any request", async (_label, update) => {
    const { client, request } = unreachedClient();
    expect(
      await refusal(client.preferences.update(update as PreferenceUpdate)),
    ).toEqual({
      code: "invalid",
      operation: "preferences.update",
      status: null,
    });
    expect(request).not.toHaveBeenCalled();
  });
});

describe("preferenceLinkRequest", () => {
  it("maps every field to Nudge's name", () => {
    const spec = preferenceLinkRequest({
      recipientId: "fixture-recipient",
      recipientType: "Fixture type",
      parentRecipientId: "fixture-parent",
      parentRecipientType: "Fixture parent type",
      expiresInMinutes: 60,
      categories: ["Fixture category", "Other category"],
      customerName: "Fixture Customer",
      customFields: { segment: "a", region: "b" },
      email: EMAIL,
      hideHeader: false,
      longUrl: true,
    });
    expect(spec).toEqual({
      operation: "preferences.link",
      method: "POST",
      path: "v1/CustomerPreference/CreateNudgeCustomerPreferenceLink",
      body: {
        recipientId: "fixture-recipient",
        recipientType: "Fixture type",
        parentRecipientId: "fixture-parent",
        parentRecipientType: "Fixture parent type",
        urlExpiryInMinutes: 60,
        preferences: ["Fixture category", "Other category"],
        customerName: "Fixture Customer",
        customFields: [
          { tagName: "segment", tagValue: "a" },
          { tagName: "region", tagValue: "b" },
        ],
        emailAddress: EMAIL,
        hideHeader: false,
        longUrl: true,
      },
    });
    expect(Object.keys(spec.body as object)).toEqual([
      ...["recipientId", "recipientType", "parentRecipientId"],
      ...["parentRecipientType", "urlExpiryInMinutes", "preferences"],
      ...["customerName", "customFields", "emailAddress"],
      ...["hideHeader", "longUrl"],
    ]);
  });

  it("sends no field the input does not have", () => {
    const input = {
      recipientId: "fixture-recipient",
      source: "fixture-source",
    };
    expect(linkBody(input)).toEqual({
      recipientId: "fixture-recipient",
      preferences: [],
      customFields: [],
    });
  });

  it("has no source in its type", () => {
    const input: PreferenceLinkInput = {
      recipientId: "fixture-recipient",
      // @ts-expect-error a link takes no source
      source: "fixture-source",
    };
    expect(Object.keys(linkBody(input))).toEqual([
      "recipientId",
      "preferences",
      "customFields",
    ]);
  });

  it("always sends categories and customFields as arrays", () => {
    const body = linkBody({ recipientId: "fixture-recipient" });
    expect(body).toEqual({
      recipientId: "fixture-recipient",
      preferences: [],
      customFields: [],
    });
    expect(Object.keys(body)).toEqual([
      "recipientId",
      "preferences",
      "customFields",
    ]);
    const empty = linkBody({
      recipientId: "fixture-recipient",
      customFields: {},
    });
    expect(empty.customFields).toEqual([]);
  });

  it("makes a link from a parent id alone", () => {
    expect(linkBody({ parentRecipientId: "fixture-parent" })).toEqual({
      parentRecipientId: "fixture-parent",
      preferences: [],
      customFields: [],
    });
    // Both ids together are a link too: Nudge prefers the recipient's.
    const both: PreferenceLinkInput = {
      recipientId: "fixture-recipient",
      parentRecipientId: "fixture-parent",
    };
    expect(Object.keys(linkBody(both))).toEqual([
      "recipientId",
      "parentRecipientId",
      "preferences",
      "customFields",
    ]);
    // @ts-expect-error a link names a recipient or a parent
    const neither: PreferenceLinkInput = { categories: [] };
    expect(neither.categories).toEqual([]);
  });

  it("trims the two recipient types and nothing else", () => {
    const body = linkBody({
      recipientId: " fixture-recipient ",
      recipientType: "  Fixture type ",
      parentRecipientType: "\tFixture parent type\n",
      categories: [" Fixture category "],
    });
    expect(body).toEqual({
      recipientId: " fixture-recipient ",
      recipientType: "Fixture type",
      parentRecipientType: "Fixture parent type",
      preferences: [" Fixture category "],
      customFields: [],
    });
  });

  it("sends hideHeader and longUrl only when given, false included", () => {
    const body = linkBody({
      recipientId: "fixture-recipient",
      hideHeader: false,
      longUrl: false,
    });
    expect(body.hideHeader).toBe(false);
    expect(body.longUrl).toBe(false);
    const bare = linkBody({ recipientId: "fixture-recipient" });
    expect("hideHeader" in bare).toBe(false);
    expect("longUrl" in bare).toBe(false);
    expect("urlExpiryInMinutes" in bare).toBe(false);
  });
});

describe("preferences.createLink refusals", () => {
  it.each([
    "RecipientId",
    "RecipientType",
    "ParentRecipientId",
    "ParentRecipientType",
    "UrlExpiryInMinutes",
    "EmailAddress",
  ])("refuses the custom field %s in any casing", async (name) => {
    const { client, request } = unreachedClient();
    for (const key of [name, name.toLowerCase(), name.toUpperCase()]) {
      expect(
        // biome-ignore lint/performance/noAwaitInLoops: each refusal is asserted in turn
        await refusal(
          client.preferences.createLink({
            recipientId: "fixture-recipient",
            customFields: { segment: "a", [key]: "x" },
          }),
        ),
        key,
      ).toEqual({
        code: "invalid",
        operation: "preferences.link",
        status: null,
      });
    }
    expect(request).not.toHaveBeenCalled();
  });
});

describe("readPreferenceLink", () => {
  const urls = {
    customerPreferenceUrl: LINK_URL,
    eBillUrl: "https://nudge.example.com/S/fixture-tenant/fixture-key-2",
    installmentPlanUrl: null,
    autoPayUrl: null,
    budgetBillUrl: null,
  };

  it("reads the preference link and nothing else", () => {
    expect(readPreferenceLink({ data: urls })).toEqual({ url: LINK_URL });
    expect(
      readPreferenceLink({ data: { customerPreferenceUrl: LINK_URL } }),
    ).toEqual({ url: LINK_URL });
  });

  it("has url as the only field of its type", () => {
    // A field added to PreferenceLink fails to compile here.
    const fields: Record<keyof PreferenceLink, true> = { url: true };
    const link = readPreferenceLink({ data: urls });
    expect(Object.keys(link ?? {})).toEqual(Object.keys(fields));
    // @ts-expect-error the result carries the preference link alone
    expect(link?.eBillUrl).toBeUndefined();
  });

  it("refuses a body without a preference link", () => {
    const refused: unknown[] = [
      { data: { ...urls, customerPreferenceUrl: "" } },
      { data: { ...urls, customerPreferenceUrl: null } },
      { data: { ...urls, customerPreferenceUrl: 1 } },
      { data: {} },
      { data: null },
    ];
    refused.push(urls, [], "x", null, undefined);
    for (const body of refused)
      expect(readPreferenceLink(body)).toBeUndefined();
  });
});

describe("readUpdateAccepted", () => {
  it("is true only for data.success true", () => {
    expect(readUpdateAccepted({ data: { success: true } })).toBe(true);
    expect(readUpdateAccepted({ Data: { Success: true } })).toBe(true);
    const refused: unknown[] = [
      { data: { success: false } },
      { data: { success: "true" } },
      { data: {} },
      { data: null },
    ];
    refused.push({ success: true }, [], "x", null, undefined);
    for (const body of refused) expect(readUpdateAccepted(body)).toBe(false);
  });
});
