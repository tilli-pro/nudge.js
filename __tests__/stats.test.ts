import { describe, expect, it } from "vitest";
import {
  readBody,
  readDetails,
  readLogPage,
  type StatsBodyInput,
  type StatsDetailsInput,
  type StatsQuery,
  statsBodyRequest,
  statsDetailsRequest,
  statsListRequest,
} from "../src/stats.js";
import { placeholderId } from "./helpers/fixtures.js";

const EMAIL = "recipient-1@example.com";
const PHONE = "+15550100001";

const FULL_QUERY: StatsQuery = {
  channel: "sms",
  timeZone: "Europe/Berlin",
  notificationLogId: placeholderId(1),
  recipientId: "fixture-recipient",
  email: EMAIL,
  phone: PHONE,
  status: 3,
  from: "2026-10-11T00:00:00",
  to: "2026-10-12T00:00:00",
  skip: 20,
  top: 10,
  nudgeId: 7,
  includeClicks: true,
};

function bodyOf(query: StatsQuery): Record<string, unknown> {
  const { body } = statsListRequest(query);
  if (typeof body !== "object" || body === null)
    throw new Error("the request has no body");
  return body as Record<string, unknown>;
}

const envelope = (data: unknown) => ({
  data,
  code: 200,
  errCode: 0,
  errors: [],
  hasErrors: false,
  errorGuid: null,
});

describe("statsListRequest", () => {
  it("posts the channel as a number with the time zone", () => {
    const spec = statsListRequest({ channel: "email", timeZone: "Etc/UTC" });
    expect(spec).toEqual({
      operation: "stats.list",
      method: "POST",
      path: "v1/NotificationStats",
      body: { channel: 0, ianaTimeZoneId: "Etc/UTC" },
    });
    expect(Object.keys(spec).sort()).toEqual([
      "body",
      "method",
      "operation",
      "path",
    ]);
    expect(
      Object.keys(bodyOf({ channel: "email", timeZone: "Etc/UTC" })),
    ).toEqual(["channel", "ianaTimeZoneId"]);
    expect(bodyOf({ channel: "sms", timeZone: "Etc/UTC" })).toEqual({
      channel: 1,
      ianaTimeZoneId: "Etc/UTC",
    });
  });

  it("sends each of the five channels as Nudge's number", () => {
    const channels = ["email", "sms", "whatsapp", "push", "ivr"] as const;
    expect(
      channels.map(
        (channel) => bodyOf({ channel, timeZone: "Etc/UTC" }).channel,
      ),
    ).toEqual([0, 1, 2, 3, 4]);
  });

  it("adds optional filters only when given", () => {
    expect(bodyOf(FULL_QUERY)).toEqual({
      channel: 1,
      ianaTimeZoneId: "Europe/Berlin",
      notificationLogId: placeholderId(1),
      recipientId: "fixture-recipient",
      email: EMAIL,
      mobileNumber: "15550100001",
      status: 3,
      fromTime: "2026-10-11T00:00:00",
      toTime: "2026-10-12T00:00:00",
      skip: 20,
      top: 10,
      nudgeId: 7,
      returnClicks: true,
    });
    expect(Object.keys(bodyOf(FULL_QUERY))).toEqual([
      ...[
        "channel",
        "ianaTimeZoneId",
        "notificationLogId",
        "recipientId",
        "email",
        "mobileNumber",
      ],
      ...["status", "fromTime", "toTime", "skip", "top"],
      ...["nudgeId", "returnClicks"],
    ]);
    const zeros = bodyOf({
      channel: "email",
      timeZone: "Etc/UTC",
      skip: 0,
      status: 0,
    });
    expect(Object.keys(zeros)).toEqual([
      "channel",
      "ianaTimeZoneId",
      "status",
      "skip",
    ]);
  });

  it("sends the phone as digits only", () => {
    const body = bodyOf({
      channel: "sms",
      timeZone: "Etc/UTC",
      phone: "+1 (555) 010-0001",
    });
    expect(body.mobileNumber).toBe("15550100001");
    expect(body).not.toHaveProperty("phone");
  });

  it("sends from and to unchanged as fromTime and toTime", () => {
    const body = bodyOf({
      channel: "email",
      timeZone: "Etc/UTC",
      from: "2026-10-11T08:15:30",
      to: "2026-10-11T00:00:00",
    });
    expect(body.fromTime).toBe("2026-10-11T08:15:30");
    expect(body.toTime).toBe("2026-10-11T00:00:00");
  });

  it("asks for clicks only when includeClicks is true, and never says false", () => {
    const query: StatsQuery = { channel: "email", timeZone: "Etc/UTC" };
    expect(bodyOf({ ...query, includeClicks: true }).returnClicks).toBe(true);
    expect(bodyOf(query)).not.toHaveProperty("returnClicks");
    expect(bodyOf({ ...query, includeClicks: false })).not.toHaveProperty(
      "returnClicks",
    );
    expect(bodyOf({ ...query, includeClicks: true })).not.toHaveProperty(
      "includeClicks",
    );
  });

  it("filters by the nudge's id", () => {
    const body = bodyOf({ channel: "ivr", timeZone: "Etc/UTC", nudgeId: 7 });
    expect(body).toEqual({ channel: 4, ianaTimeZoneId: "Etc/UTC", nudgeId: 7 });
  });
});

describe("readLogPage", () => {
  const ENTRY = {
    guid: placeholderId(1),
    recipientId: "fixture-recipient",
    toEmail: EMAIL,
    mobileNumber: null,
    scheduledOn: "2026-10-11T09:30:00",
    status: 4,
    statusText: "Delivered",
    failureDescription: null,
    nudgeName: "Fixture nudge",
    nudgeRunId: null,
    clicksCount: 0,
    sentOn: "2026-10-11T09:30:02",
  };
  const page = (entries: unknown[]) =>
    envelope({ pageData: entries, totalCount: entries.length, errors: 0 });

  it("maps every field of an entry", () => {
    const failed = {
      ...ENTRY,
      guid: placeholderId(2),
      recipientId: null,
      toEmail: null,
      mobileNumber: "15550100001",
      status: 3,
      statusText: "Failed",
      failureDescription: "Mailbox unavailable",
      clicksCount: 2,
    };
    const result = readLogPage(page([ENTRY, failed]));
    expect(result).toEqual({
      entries: [
        {
          notificationLogId: placeholderId(1),
          recipientId: "fixture-recipient",
          email: EMAIL,
          phone: null,
          deviceToken: null,
          scheduledOn: "2026-10-11T09:30:00",
          sentOn: "2026-10-11T09:30:02",
          status: 4,
          statusText: "Delivered",
          failureDescription: null,
          nudgeName: "Fixture nudge",
          clicksCount: 0,
          clicks: null,
        },
        {
          notificationLogId: placeholderId(2),
          recipientId: null,
          email: null,
          phone: "15550100001",
          deviceToken: null,
          scheduledOn: "2026-10-11T09:30:00",
          sentOn: "2026-10-11T09:30:02",
          status: 3,
          statusText: "Failed",
          failureDescription: "Mailbox unavailable",
          nudgeName: "Fixture nudge",
          clicksCount: 2,
          clicks: null,
        },
      ],
    });
    expect(Object.keys(result?.entries[0] ?? {})).toEqual([
      ...[
        "notificationLogId",
        "recipientId",
        "email",
        "phone",
        "deviceToken",
        "scheduledOn",
        "sentOn",
      ],
      ...[
        "status",
        "statusText",
        "failureDescription",
        "nudgeName",
        "clicksCount",
        "clicks",
      ],
    ]);
    expect(readLogPage(page([]))).toEqual({ entries: [] });
  });

  it("reads an absent sentOn and absent strings as null", () => {
    const minimal = {
      guid: placeholderId(1),
      scheduledOn: "2026-10-11T09:31:00",
      status: 0,
      statusText: "Created",
      clicksCount: 0,
    };
    expect(readLogPage(page([minimal]))?.entries).toEqual([
      {
        notificationLogId: placeholderId(1),
        recipientId: null,
        email: null,
        phone: null,
        deviceToken: null,
        scheduledOn: "2026-10-11T09:31:00",
        sentOn: null,
        status: 0,
        statusText: "Created",
        failureDescription: null,
        nudgeName: null,
        clicksCount: 0,
        clicks: null,
      },
    ]);
  });

  it("reads a push entry's mobileNumber as its device token", () => {
    const push = { ...ENTRY, toEmail: null, mobileNumber: "fixture-token" };
    const [entry] =
      readLogPage(page([push]), { channel: "push" })?.entries ?? [];
    expect(entry).toMatchObject({ phone: null, deviceToken: "fixture-token" });
    const [bare] =
      readLogPage(page([{ ...push, mobileNumber: null }]), { channel: "push" })
        ?.entries ?? [];
    expect(bare).toMatchObject({ phone: null, deviceToken: null });
    for (const channel of ["sms", "whatsapp", "ivr"] as const) {
      const [other] = readLogPage(page([push]), { channel })?.entries ?? [];
      expect(other).toMatchObject({
        phone: "fixture-token",
        deviceToken: null,
      });
    }
  });

  const CLICK = {
    clickedOn: "2026-10-11T09:35:00",
    device: "Mobile",
    browser: "Chrome",
    platForm: "iOS",
    mergeTagName: "PaymentUrl",
    shortUrlKey: "abc123",
  };
  const ASKED = { channel: "email", includeClicks: true } as const;

  it("reads clickEvents as clicks, with platForm as platform", () => {
    const bare = { clickedOn: "2026-10-11T09:36:00" };
    const clicked = { ...ENTRY, clicksCount: 12, clickEvents: [CLICK, bare] };
    const [entry] = readLogPage(page([clicked]), ASKED)?.entries ?? [];
    expect(entry?.clicksCount).toBe(12);
    expect(entry?.clicks).toEqual([
      {
        clickedOn: "2026-10-11T09:35:00",
        device: "Mobile",
        browser: "Chrome",
        platform: "iOS",
        mergeTagName: "PaymentUrl",
        shortUrlKey: "abc123",
      },
      {
        clickedOn: "2026-10-11T09:36:00",
        device: null,
        browser: null,
        platform: null,
        mergeTagName: null,
        shortUrlKey: null,
      },
    ]);
    expect(Object.keys(entry?.clicks?.[0] ?? {})).toEqual([
      ...["clickedOn", "device", "browser"],
      ...["platform", "mergeTagName", "shortUrlKey"],
    ]);
  });

  it("reads no clickEvents on a query that asked as an empty list", () => {
    for (const entry of [
      ENTRY,
      { ...ENTRY, clickEvents: null },
      { ...ENTRY, clickEvents: [] },
    ]) {
      expect(readLogPage(page([entry]), ASKED)?.entries[0]?.clicks).toEqual([]);
    }
    expect(
      readLogPage(page([ENTRY]), { channel: "ivr", includeClicks: true })
        ?.entries[0]?.clicks,
    ).toEqual([]);
  });

  it("reads clicks as null on a query that did not ask", () => {
    const clicked = { ...ENTRY, clickEvents: [CLICK] };
    for (const query of [
      undefined,
      { channel: "email" },
      { channel: "email", includeClicks: false },
    ] as const) {
      expect(
        readLogPage(page([clicked]), query)?.entries[0]?.clicks,
      ).toBeNull();
    }
  });

  it("refuses click events that are not a list of records", () => {
    for (const clickEvents of ["x", {}, 5, [null], ["x"], [CLICK, 5]]) {
      expect(
        readLogPage(page([{ ...ENTRY, clickEvents }]), ASKED),
      ).toBeUndefined();
    }
  });

  it("refuses a body without data.pageData", () => {
    const refused: unknown[] = [
      undefined,
      null,
      "x",
      [],
      {},
      { data: null },
      { data: {} },
    ];
    refused.push({ data: { pageData: {} } }, page([null]));
    for (const body of refused) expect(readLogPage(body)).toBeUndefined();
  });

  it("refuses an entry without its guid", () => {
    for (const key of [
      "guid",
      "scheduledOn",
      "statusText",
      "status",
      "clicksCount",
    ]) {
      const without = Object.fromEntries(
        Object.entries(ENTRY).filter(([name]) => name !== key),
      );
      expect(readLogPage(page([ENTRY, without]))).toBeUndefined();
    }
    expect(readLogPage(page([{ ...ENTRY, status: "4" }]))).toBeUndefined();
    expect(readLogPage(page([{ ...ENTRY, clicksCount: "0" }]))).toBeUndefined();
  });
});

describe("the channels each stats call takes", () => {
  it("lists push, and has no details or body for it", () => {
    const id = placeholderId(1);
    const listed: StatsQuery = { channel: "push", timeZone: "Etc/UTC" };
    const detailed: StatsDetailsInput = {
      channel: "ivr",
      notificationLogId: id,
    };
    const sent: StatsBodyInput = { channel: "sms", notificationLogId: id };
    const pushDetails: StatsDetailsInput = {
      // @ts-expect-error Nudge has no details for a push log
      channel: "push",
      notificationLogId: id,
    };
    const whatsappBody: StatsBodyInput = {
      // @ts-expect-error Nudge returns a body for e-mail and SMS only
      channel: "whatsapp",
      notificationLogId: id,
    };
    expect(
      [listed, detailed, sent, pushDetails, whatsappBody].map(
        (input) => input.channel,
      ),
    ).toEqual(["push", "ivr", "sms", "push", "whatsapp"]);
  });
});

describe("statsDetailsRequest", () => {
  it("gets the details with the channel's name and the id in the query", () => {
    const spec = statsDetailsRequest({
      channel: "email",
      notificationLogId: placeholderId(1),
    });
    expect(spec).toEqual({
      operation: "stats.details",
      method: "GET",
      path: "v1/NotificationStats/GetNotificationDetails",
      query: { channel: "Email", notificationLogId: placeholderId(1) },
    });
    expect(spec).not.toHaveProperty("body");
    const sms = statsDetailsRequest({
      channel: "sms",
      notificationLogId: placeholderId(2),
    });
    expect(sms.query).toEqual({
      channel: "SMS",
      notificationLogId: placeholderId(2),
    });
  });

  it("names WhatsApp and IVR as Nudge's details route spells them", () => {
    const names = (["whatsapp", "ivr"] as const).map(
      (channel) =>
        statsDetailsRequest({ channel, notificationLogId: placeholderId(1) })
          .query?.channel,
    );
    expect(names).toEqual(["WhatsApp", "IVR"]);
  });
});

describe("readDetails", () => {
  const DETAILS = {
    id: placeholderId(1),
    recipientId: "fixture-recipient",
    email: EMAIL,
    phoneNumber: null,
    status: "Delivered",
    paymentUrl: null,
    customFields: {},
    mergeTags: [
      { name: "fixtureTag", value: "fixture value", isServiceTag: false },
      { name: "Unsubscribe", value: null, isServiceTag: true },
    ],
  };

  it("maps the details", () => {
    const result = readDetails(envelope(DETAILS));
    expect(result).toEqual({
      notificationLogId: placeholderId(1),
      recipientId: "fixture-recipient",
      email: EMAIL,
      phone: null,
      status: "Delivered",
      customFields: {},
      paymentUrl: null,
      mergeTags: [
        { name: "fixtureTag", value: "fixture value", isServiceTag: false },
        { name: "Unsubscribe", value: "", isServiceTag: true },
      ],
    });
    expect(Object.keys(result ?? {})).toEqual([
      ...["notificationLogId", "recipientId", "email", "phone"],
      ...["status", "customFields", "paymentUrl", "mergeTags"],
    ]);
    const sms = readDetails(
      envelope({
        ...DETAILS,
        email: null,
        phoneNumber: "15550100001",
        paymentUrl: "https://example.com/pay",
      }),
    );
    expect(sms).toMatchObject({
      email: null,
      phone: "15550100001",
      paymentUrl: "https://example.com/pay",
    });
  });

  it("reads null merge tags as an empty list", () => {
    expect(
      readDetails(envelope({ ...DETAILS, mergeTags: null }))?.mergeTags,
    ).toEqual([]);
    const { mergeTags: _omitted, ...absent } = DETAILS;
    expect(readDetails(envelope(absent))?.mergeTags).toEqual([]);
  });

  it("reads null custom fields as an empty record", () => {
    expect(
      readDetails(envelope({ ...DETAILS, customFields: null }))?.customFields,
    ).toEqual({});
    expect(
      readDetails(envelope({ ...DETAILS, customFields: { account: 7 } }))
        ?.customFields,
    ).toEqual({ account: 7 });
  });

  it("refuses details without an id", () => {
    const { id: _id, ...withoutId } = DETAILS;
    const { status: _status, ...withoutStatus } = DETAILS;
    const refused: unknown[] = [
      undefined,
      null,
      "x",
      [],
      {},
      { data: null },
      envelope(withoutId),
      envelope(withoutStatus),
    ];
    refused.push(
      envelope({ ...DETAILS, id: 5 }),
      envelope({ ...DETAILS, status: 4 }),
      envelope({ ...DETAILS, mergeTags: "x" }),
    );
    refused.push(
      envelope({
        ...DETAILS,
        mergeTags: [{ value: "v", isServiceTag: false }],
      }),
    );
    for (const body of refused) expect(readDetails(body)).toBeUndefined();
  });
});

describe("statsBodyRequest", () => {
  it("posts the channel as a number with the log id", () => {
    const spec = statsBodyRequest({
      channel: "email",
      notificationLogId: placeholderId(1),
    });
    expect(spec).toEqual({
      operation: "stats.body",
      method: "POST",
      path: "v1/NotificationStats/GetNotificationBody",
      body: { channel: 0, notificationLogId: placeholderId(1) },
    });
    expect(Object.keys(spec.body as object)).toEqual([
      "channel",
      "notificationLogId",
    ]);
    expect(spec).not.toHaveProperty("query");
    expect(
      statsBodyRequest({ channel: "sms", notificationLogId: placeholderId(2) })
        .body,
    ).toEqual({ channel: 1, notificationLogId: placeholderId(2) });
  });
});

describe("readBody", () => {
  it("reads data as the content", () => {
    expect(readBody(envelope("<p>Fixture body</p>"))).toEqual({
      content: "<p>Fixture body</p>",
    });
    expect(readBody(envelope(" "))).toEqual({ content: " " });
  });

  it("reads an empty body as no content", () => {
    expect(readBody(envelope(""))).toEqual({ content: null });
  });

  it("refuses data that is not text", () => {
    const refused: unknown[] = [undefined, null, "x", [], {}];
    refused.push(envelope(null), envelope(5), envelope({}), envelope(["x"]));
    for (const body of refused) expect(readBody(body)).toBeUndefined();
  });
});
