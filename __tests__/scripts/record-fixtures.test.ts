import { describe, expect, it } from "vitest";
import {
  assertScrubbed,
  fixtureText,
  holdsFaultTrace,
  OPTIONAL_RECORDINGS,
  PLACEHOLDER_TRACE_ID,
  placeholderId,
  RECORDABLE,
  readEnv,
  recordedSource,
  recordingPlan,
  runRecorder,
  scrubContextOf,
  scrubFixture,
  skippedRecordings,
  toExchange,
  unexpectedAnswers,
  unknownFields,
} from "../../scripts/record-fixtures.js";
import {
  FIXTURE_SOURCE,
  findForeignUrls,
  findHygieneViolations,
  findServerReferences,
  PLACEHOLDER_TRACE_ID as HELPER_TRACE_ID,
  placeholderId as helperPlaceholderId,
  loadFixture,
} from "../helpers/fixtures.js";
import type {
  Exchange,
  RecorderEnv,
  ScrubContext,
} from "../../scripts/record-fixtures.js";
import type {
  NudgeRequestSpec,
  NudgeResponse,
  NudgeTransport,
} from "../../src/classify.js";
import type { Fixture } from "../helpers/fixtures.js";

const context: ScrubContext = {
  apiKey: "scrub-test-key",
  ref: "staging-ref",
  preference: "Staging category",
  email: "someone@example.net",
  phone: "+15559876543",
};

// What an answer can hold that is no value of the account. Each is invented, and joined from parts so
// that this file passes the tests of public content.
const TRACE = ["00", "0a1b2c3d".repeat(4), "0a1b2c3d".repeat(2), "01"].join(
  "-",
);
const INNER_TYPE = ["Nudge", "Example", "Kind"].join(".");
const GENERIC_TYPE = `${["System", "Nullable"].join(".")}\x601[${INNER_TYPE}]`;
const POSITION = ["LineNumber: 0", "BytePositionInLine: 52"].join(" | ");
const LINK = ["https://links", "example", "org/S/S/AbC123xyz"].join(".");
const HOST = ["staging", "example", "org"].join(".");
// The name of a type under a root of any program, and the report of a fault.
const OTHER_TYPE = ["Vendor", "Data", "StoreFault"].join(".");
const FAULT_NAME = ["Vendor", "Data", "StoreException"].join(".");
const SOURCE_FILE = ["/src/app/Handler", "cs"].join(".");
const FRAME = `at ${["App", "Handler", "Run"].join(".")}(Request request) in ${SOURCE_FILE}:line 42`;
// Links written without a scheme, none of them to an example.
const BARE_LINKS = [
  ["links", "example", "org/u/AbC123"].join("."),
  `//${["cdn", "example", "org/x.png"].join(".")}`,
  ["www", "example", "org/pay"].join("."),
];

const GUID_A = "0A1B2C3D-0000-4000-8000-00000000000A";
const GUID_B = "0A1B2C3D-0000-4000-8000-00000000000B";

const SAMPLE = {
  request: {
    body: {
      toEmailAddress: "someone@example.net",
      cc: "other@example.net",
      idempotencyKey: GUID_A,
    },
  },
  response: {
    status: 200,
    body: {
      NotificationLogId: GUID_B,
      Errors: { [GUID_A]: "Mailbox other@example.net" },
      phone: "+15559876543",
      also: "15559876544",
    },
  },
};

describe("scrubFixture", () => {
  it("replaces the key, the ref and the preference", () => {
    const input = {
      request: {
        body: {
          nudgeExternalRef: "staging-ref",
          preference: "Staging category",
        },
      },
      note: "sent with scrub-test-key",
      unknown: "staging-ref-unknown",
    };
    expect(scrubFixture(input, context)).toEqual({
      request: {
        body: {
          nudgeExternalRef: "fixture-ref",
          preference: "Fixture category",
        },
      },
      note: "sent with <api-key>",
      unknown: "fixture-ref-unknown",
    });
  });

  it("renames every other category", () => {
    const input = {
      items: [
        { preferenceType: "Staging category" },
        { preferenceType: "Second one" },
        { preferenceType: "Second one" },
        { preferenceType: "Third one" },
        { preferenceType: "fixture-unknown-category" },
      ],
    };
    expect(scrubFixture(input, context)).toEqual({
      items: [
        { preferenceType: "Fixture category" },
        { preferenceType: "Other category 1" },
        { preferenceType: "Other category 1" },
        { preferenceType: "Other category 2" },
        { preferenceType: "fixture-unknown-category" },
      ],
    });
  });

  it("numbers GUIDs by first appearance, keys included", () => {
    const input = {
      Errors: { [GUID_A]: "Mailbox unavailable" },
      later: { id: GUID_B, again: GUID_A.toLowerCase() },
    };
    expect(scrubFixture(input, context)).toEqual({
      Errors: { [placeholderId(1)]: "Mailbox unavailable" },
      later: { id: placeholderId(2), again: placeholderId(1) },
    });
  });

  it("numbers addresses and phone numbers per fixture", () => {
    const input = {
      to: "someone@example.net",
      cc: "other@example.net",
      text: "Email: SOMEONE@example.net is not whitelisted",
      phone: "+15559876543",
      second: "+15559876545",
    };
    expect(scrubFixture(input, context)).toEqual({
      to: "recipient-1@example.com",
      cc: "recipient-2@example.com",
      text: "Email: recipient-1@example.com is not whitelisted",
      phone: "+15550100001",
      second: "+15550100002",
    });
    expect(
      scrubFixture({ to: "other@example.net", phone: "+15559876545" }, context),
    ).toEqual({ to: "recipient-1@example.com", phone: "+15550100001" });
  });

  it("keeps a bare number bare", () => {
    expect(scrubFixture({ digits: "15559876544" }, context)).toEqual({
      digits: "15550100001",
    });
    expect(
      scrubFixture({ plus: "+15559876544", bare: "15559876544" }, context),
    ).toEqual({ plus: "+15550100001", bare: "15550100001" });
  });

  it("keeps the fraction of a time, with a zone, an offset or neither", () => {
    const input = {
      zulu: "2026-10-11T09:31:00.1234567Z",
      offset: "2026-10-11T09:31:00.1234567+00:00",
      bare: "2026-10-11T09:31:00.1234567",
      wait: "Rate limit exceeded. Retry after 00:00:59.1234567.",
      number: "call 4155550123 or 415.5550123",
    };
    expect(scrubFixture(input, context)).toEqual({
      ...input,
      number: "call 15550100001 or 415.15550100002",
    });
  });

  it("replaces the ref of the OTP nudge, whichever ref holds the other", () => {
    const input = { first: "staging-ref-otp", second: "staging-ref" };
    expect(
      scrubFixture(input, { ...context, otpRef: "staging-ref-otp" }),
    ).toEqual({ first: "fixture-ref", second: "fixture-ref" });
    expect(
      scrubFixture(
        { first: "otp-staging", second: "otp-staging-ref" },
        { ...context, ref: "otp-staging-ref", otpRef: "otp-staging" },
      ),
    ).toEqual({ first: "fixture-ref", second: "fixture-ref" });
  });

  it("replaces the unsubscribed address like any other", () => {
    expect(
      scrubFixture(
        { toEmailAddress: "gone@example.net" },
        { ...context, unsubscribedEmail: "gone@example.net" },
      ),
    ).toEqual({ toEmailAddress: "recipient-1@example.com" });
  });

  it("writes every OTP session as 12345 and keeps the session that is none", () => {
    const input = {
      request: { body: { otpSessionId: 4821, code: 12345 } },
      response: { body: { OtpSessionId: 4821, RemainingAttempts: 4 } },
      none: { OtpSessionId: 0 },
    };
    expect(scrubFixture(input, context)).toEqual({
      request: { body: { otpSessionId: 12345, code: 12345 } },
      response: { body: { OtpSessionId: 12345, RemainingAttempts: 4 } },
      none: { OtpSessionId: 0 },
    });
  });

  it("zeroes account ids", () => {
    const input = { AccountId: 42, nested: [{ accountId: "42" }], other: 7 };
    expect(scrubFixture(input, context)).toEqual({
      AccountId: 0,
      nested: [{ accountId: 0 }],
      other: 7,
    });
  });

  it("writes every trace id as the one placeholder, under its key or in a text", () => {
    const input = {
      traceId: TRACE,
      TraceId: "another form of id",
      text: `see trace ${TRACE.toUpperCase()}`,
      traceid: null,
    };
    expect(scrubFixture(input, context)).toEqual({
      traceId: PLACEHOLDER_TRACE_ID,
      TraceId: PLACEHOLDER_TRACE_ID,
      text: `see trace ${PLACEHOLDER_TRACE_ID}`,
      traceid: null,
    });
    expect(PLACEHOLDER_TRACE_ID).toBe(HELPER_TRACE_ID);
    // The placeholder stays what it is when it is scrubbed again.
    expect(scrubFixture({ traceId: PLACEHOLDER_TRACE_ID }, context)).toEqual({
      traceId: PLACEHOLDER_TRACE_ID,
    });
  });

  it("writes a value that could not be converted without the type's name and the position", () => {
    const input = {
      errors: {
        "$.channel": [
          `The JSON value could not be converted to ${GENERIC_TYPE}. Path: $.channel | ${POSITION}.`,
        ],
      },
    };
    expect(scrubFixture(input, context)).toEqual({
      errors: {
        "$.channel": [
          "The JSON value could not be converted to the type of the field. Path: $.channel.",
        ],
      },
    });
  });

  it("replaces the name of a type wherever else it stands", () => {
    const input = {
      generic: `Cannot read ${GENERIC_TYPE} here`,
      dotted: `An ${INNER_TYPE} was expected`,
      runtime: `${["System", "Text", "Json", "JsonException"].join(".")}: bad`,
      position: `Unexpected end. ${POSITION}.`,
      plain: "The system. Then Nudge. Then more.",
    };
    expect(scrubFixture(input, context)).toEqual({
      generic: "Cannot read <type> here",
      dotted: "An <type> was expected",
      runtime: "<type>: bad",
      position: "Unexpected end..",
      plain: "The system. Then Nudge. Then more.",
    });
  });

  it("numbers the links that lead to an account, whole, and keeps the public ones", () => {
    const input = {
      first: LINK,
      again: `Open ${LINK}.`,
      second: `${LINK}/more?key=${GUID_A}`,
      example: "https://example.com/unsubscribe",
      standard: "https://tools.ietf.org/html/rfc9110#section-15.5.1",
    };
    expect(scrubFixture(input, context)).toEqual({
      first: "https://example.com/link-1",
      again: "Open https://example.com/link-1.",
      second: "https://example.com/link-2",
      example: "https://example.com/unsubscribe",
      standard: "https://tools.ietf.org/html/rfc9110#section-15.5.1",
    });
  });

  it("replaces the host of the base URL, with or without a scheme", () => {
    const run = { ...context, baseUrl: `https://${HOST}/api` };
    expect(
      scrubFixture(
        {
          link: `https://${HOST}/S/S/AbC`,
          bare: `served by ${HOST.toUpperCase()}`,
        },
        run,
      ),
    ).toEqual({
      link: "https://example.com/link-1",
      bare: "served by nudge.example.com",
    });
    // A base URL on the example's host is nothing to hide, and one that is no URL names no host.
    for (const baseUrl of ["https://nudge.example.com/api", "not a url", ""]) {
      expect(
        scrubFixture(
          { text: "nudge.example.com and a url" },
          { ...context, baseUrl },
        ),
      ).toEqual({ text: "nudge.example.com and a url" });
    }
  });

  it("numbers a link to a host that only ends like the example's", () => {
    expect(
      scrubFixture(
        {
          lookalike: "http://notexample.com/page",
          bare: "notexample.com/page",
          own: "nudge.example.com/api and example.com/link-7",
        },
        context,
      ),
    ).toEqual({
      lookalike: "https://example.com/link-1",
      bare: "example.com/link-2",
      own: "nudge.example.com/api and example.com/link-7",
    });
  });

  it("numbers the links that are written without a scheme, and keeps what only has a slash", () => {
    const [first, second, third] = BARE_LINKS;
    const input = {
      first: `Open ${first}.`,
      again: first,
      second,
      third: `pay at ${third}, then wait`,
      path: "v1/NotificationStats and application/json; Etc/UTC",
      file: "fixture-contacts.csv",
    };
    expect(scrubFixture(input, context)).toEqual({
      first: "Open example.com/link-1.",
      again: "example.com/link-1",
      second: "example.com/link-2",
      third: "pay at example.com/link-3, then wait",
      path: input.path,
      file: input.file,
    });
  });

  it("replaces the domain the host of the base URL is under", () => {
    const run = { ...context, baseUrl: `https://api.${HOST}/v1` };
    expect(
      scrubFixture(
        { host: `api.${HOST}`, domain: `mail.${HOST} or ${HOST}` },
        run,
      ),
    ).toEqual({
      host: "nudge.example.com",
      domain: "mail.staging.example.com or staging.example.com",
    });
    // A host of two parts is its own domain, and the parts of an address are no domain.
    for (const baseUrl of ["https://example.org/api", "https://10.20.30.40"]) {
      expect(
        scrubFixture({ text: "under org, or 30.40" }, { ...context, baseUrl }),
      ).toEqual({ text: "under org, or 30.40" });
    }
    // The second part of a country's domain belongs to no one.
    expect(
      scrubFixture(
        { text: "at co.uk, and shop.co.uk" },
        { ...context, baseUrl: "https://api.shop.co.uk" },
      ),
    ).toEqual({ text: "at co.uk, and example.com" });
  });

  it("replaces the name of a type under any root, and a generic one without a root", () => {
    const roots = ["System", "Microsoft", "Newtonsoft", "Vendor", "Other"];
    const input = Object.fromEntries(
      roots.map((root) => [root, `${[root, "Inner", "Kind"].join(".")}: bad`]),
    );
    expect(scrubFixture(input, context)).toEqual(
      Object.fromEntries(roots.map((root) => [root, "<type>: bad"])),
    );
    expect(
      scrubFixture(
        {
          generic: "Cannot read List\x601[Int32] here",
          fault: `${OTHER_TYPE} was thrown`,
          address: "First.Last@example.net wrote",
          capitals: "ETC.UTC and A.B, see RFC.9110",
          words: "It ended.Then more. v2/Nudge/Send",
        },
        context,
      ),
    ).toEqual({
      generic: "Cannot read <type> here",
      fault: "<type> was thrown",
      address: "recipient-1@example.com wrote",
      capitals: "ETC.UTC and A.B, see RFC.9110",
      words: "It ended.Then more. v2/Nudge/Send",
    });
  });

  it("writes what an account wrote in a log or a preference as the fixture's own values", () => {
    const input = {
      pageData: [
        {
          nudgeName: "Staging payment reminder",
          nudgeRunId: 48213,
          nudgeId: 77,
          recipientId: "CUST-88172",
          failureDescription: "550 mailbox of a person unavailable",
          clickEvents: [{ shortUrlKey: "Xy9Qz1" }],
        },
        {
          nudgeName: "Another nudge",
          nudgeRunId: 48214,
          nudgeId: 77,
          recipientId: "CUST-88172",
          failureDescription: null,
        },
        { nudgeName: "", nudgeRunId: null, nudgeId: 0, recipientId: null },
      ],
      row: {
        modifiedBy: "User",
        termsVersion: "2.3",
        unsubscribeReason: "a reason someone typed",
        ipAddress: "203.0.113.77",
        parentRecipientId: "PARENT-1",
      },
      account: { id: 9001, tenantId: 12, accountId: 42, count: 3 },
    };
    expect(scrubFixture(input, context)).toEqual({
      pageData: [
        {
          nudgeName: "Fixture nudge",
          nudgeRunId: 1,
          nudgeId: 1,
          recipientId: "fixture-recipient-1",
          failureDescription: "Fixture failure description",
          clickEvents: [{ shortUrlKey: "fixture-key" }],
        },
        {
          nudgeName: "Fixture nudge",
          nudgeRunId: 2,
          nudgeId: 1,
          recipientId: "fixture-recipient-1",
          failureDescription: null,
        },
        { nudgeName: "", nudgeRunId: null, nudgeId: 0, recipientId: null },
      ],
      row: {
        modifiedBy: "User",
        termsVersion: "1.0",
        unsubscribeReason: "fixture reason",
        ipAddress: "192.0.2.1",
        parentRecipientId: "fixture-recipient-2",
      },
      account: { id: 1, tenantId: 1, accountId: 0, count: 3 },
    });
  });

  it("keeps the recipients the recorder names itself", () => {
    const input = {
      request: { recipientId: "fixture-recipient" },
      other: { recipientId: "fixture-recipient-unchanged" },
      numbered: { RecipientId: "fixture-recipient-1" },
    };
    expect(scrubFixture(input, context)).toEqual(input);
  });

  it("writes the fields an account names itself as placeholders, names and values", () => {
    const input = {
      customFields: {
        "Account number": "A-1001",
        Balance: 12.5,
        RecipientId: "CUST-1",
        Empty: null,
      },
      nested: {
        customFields: {
          documents: [
            { "Account number": "A-1002", RecipientId: null },
            { "Account number": "A-1003", RecipientId: "CUST-2" },
          ],
        },
        extractedTags: { City: "Somewhere" },
      },
      // A list is what a request sends, and holds no name of an account.
      request: { customFields: [] },
    };
    expect(scrubFixture(input, context)).toEqual({
      customFields: {
        fixtureField1: "fixture value",
        fixtureField2: "fixture value",
        RecipientId: "fixture-recipient-1",
        fixtureField3: null,
      },
      nested: {
        customFields: {
          documents: [
            { fixtureField1: "fixture value", RecipientId: null },
            {
              fixtureField1: "fixture value",
              RecipientId: "fixture-recipient-2",
            },
          ],
        },
        extractedTags: { fixtureField4: "fixture value" },
      },
      request: { customFields: [] },
    });
  });

  it("leaves numbers, booleans and timestamps alone", () => {
    const input = {
      sentOn: "2026-10-11T09:30:02",
      Code: 400,
      HasErrors: true,
      errorGuid: null,
      list: [1, 2.5, false],
    };
    expect(scrubFixture(input, context)).toEqual(input);
  });

  it("returns a copy and leaves its input untouched", () => {
    const input = { request: { to: "someone@example.net", ids: [GUID_A] } };
    const before = structuredClone(input);
    const output = scrubFixture(input, context);
    expect(input).toEqual(before);
    expect(output).not.toBe(input);
  });

  it("produces output the hygiene rules accept", () => {
    const before = findHygieneViolations(JSON.stringify(SAMPLE));
    expect(before.guids).toEqual([GUID_A, GUID_B, GUID_A]);
    expect(before.emails).toEqual([
      "someone@example.net",
      "other@example.net",
      "other@example.net",
    ]);
    const after = findHygieneViolations(
      JSON.stringify(scrubFixture(SAMPLE, context)),
    );
    expect(after).toEqual({
      guids: [],
      emails: [],
      phones: [],
      authorization: false,
      traceIds: [],
    });
  });

  it("produces from a problem answer and a link what the tests of public content accept", () => {
    const answer = {
      response: {
        body: {
          errors: {
            "$.channel": [
              `The JSON value could not be converted to ${GENERIC_TYPE}. Path: $.channel | ${POSITION}.`,
            ],
          },
          traceId: TRACE,
          link: LINK,
        },
      },
    };
    const raw = JSON.stringify(answer);
    expect(findHygieneViolations(raw).traceIds).toEqual([TRACE]);
    expect(findServerReferences(raw)).toEqual([INNER_TYPE]);
    expect(findForeignUrls(raw)).toEqual([LINK]);
    const text = JSON.stringify(scrubFixture(answer, context));
    expect(findHygieneViolations(text).traceIds).toEqual([]);
    expect(findServerReferences(text)).toEqual([]);
    expect(findForeignUrls(text)).toEqual([]);
    expect(() => assertScrubbed(text, context)).not.toThrow();
  });

  it("replaces no category when the run names none", () => {
    const { preference: _preference, ...noCategory } = context;
    const answer = {
      note: "Fixture a b",
      rows: [{ preferenceType: "Second one" }, { preferenceType: null }],
    };
    for (const without of [
      noCategory,
      { ...noCategory, preference: "" },
      { ...noCategory, preference: " " },
    ]) {
      const scrubbed = scrubFixture(answer, without);
      expect(scrubbed).toEqual({
        note: "Fixture a b",
        rows: [
          { preferenceType: "Other category 1" },
          { preferenceType: null },
        ],
      });
      expect(JSON.stringify(scrubbed)).not.toContain("Fixture category");
    }
  });

  // The category is read as the run reads it: the blanks around it are no part of its name.
  it("replaces the category by its name, whatever blanks surround the one it is given", () => {
    const answer = {
      note: "the Staging category one",
      rows: [{ preferenceType: "Staging category" }],
    };
    for (const preference of [
      "Staging category",
      " Staging category ",
      "\tStaging category\n",
    ]) {
      expect(scrubFixture(answer, { ...context, preference })).toEqual({
        note: "the Fixture category one",
        rows: [{ preferenceType: "Fixture category" }],
      });
    }
  });

  // The rows of an account read the same with a category and without: only the placeholder differs.
  it("writes the account's category under either placeholder, and holds both as scrubbed", () => {
    const { preference: _preference, ...noCategory } = context;
    const answer = { rows: [{ preferenceType: "Staging category" }] };
    const named = scrubFixture(answer, context);
    const unnamed = scrubFixture(answer, noCategory);
    expect(named).toEqual({ rows: [{ preferenceType: "Fixture category" }] });
    expect(unnamed).toEqual({ rows: [{ preferenceType: "Other category 1" }] });
    for (const written of [named, unnamed]) {
      expect(scrubFixture(written, noCategory)).toEqual(written);
      expect(() =>
        assertScrubbed(JSON.stringify(written), context),
      ).not.toThrow();
    }
  });

  // A committed fixture is scrubbed already, whether the recorder wrote it or a hand did.
  it.each(RECORDABLE)("leaves the committed %s as it is", (name) => {
    const { request, response } = loadFixture(name);
    const blank = { apiKey: "", ref: "", preference: "", email: "" };
    expect(scrubFixture({ request, response }, blank)).toEqual({
      request,
      response,
    });
    expect(unknownFields(response.body)).toEqual([]);
    expect(holdsFaultTrace(response.body)).toBe(false);
    expect(() =>
      assertScrubbed(JSON.stringify({ request, response }), blank),
    ).not.toThrow();
  });
});

describe("unknownFields", () => {
  it("names each field that holds a text the scrubber has no rule for", () => {
    const body = {
      data: {
        pageData: [
          { accountName: "A real account", statusText: "Delivered" },
          { accountName: "Another", note: ["free text"], nudgeName: "Real" },
        ],
        mergeTags: [{ name: "Company", value: "A real company" }],
      },
      errors: { "$.channel": ["any text of an error"], Other: "more" },
      Errors: { [placeholderId(1)]: "Mailbox unavailable" },
    };
    expect(unknownFields(body)).toEqual([
      "accountName",
      "note",
      "nudgeName",
      "value",
    ]);
    expect(unknownFields("a body that is one text")).toEqual([""]);
  });

  it("accepts the placeholders, the times and the texts that are Nudge's own", () => {
    const body = {
      id: placeholderId(3),
      email: "recipient-2@example.com",
      phone: "+15550100001",
      bare: "15550100002",
      traceId: PLACEHOLDER_TRACE_ID,
      type: "https://tools.ietf.org/html/rfc9110#section-15.5.1",
      link: "https://example.com/link-1",
      short: "example.com/link-2",
      sentOn: "2026-10-11T09:30:02",
      expiresAt: "2026-10-11T09:31:00.1234567Z",
      offset: "2026-10-11T09:31:00+05:30",
      nudgeName: "Fixture nudge",
      recipientId: "fixture-recipient-1",
      failureDescription: "Fixture failure description",
      unsubscribeReason: "fixture reason",
      preferenceType: "Other category 2",
      mergeTags: [{ name: "fixtureTag", value: "fixture value" }],
      termsVersion: "1.0",
      ipAddress: "192.0.2.1",
      modifiedBy: "User",
      channel: "Email",
      status: "Sent",
      statusText: "Delivered",
      title: "One or more validation errors occurred.",
      Error: "Failed for a reason Nudge words itself.",
      Reason: "Not matched",
      data: "Invalid LogId",
      empty: "",
      count: 3,
      flag: true,
      nothing: null,
    };
    expect(unknownFields(body)).toEqual([]);
    expect(unknownFields(null)).toEqual([]);
  });

  it.each([
    ["a link to an account", LINK],
    ["a link beside a text", "see https://example.com/link-1"],
    ["a text that only starts like a placeholder", "Fixtures of an account"],
    ["a date that is no time", "11/10/2026"],
    ["a GUID that is no placeholder", GUID_A],
    ["an address outside the example", "someone@example.net"],
  ])("names a field that holds %s", (_what, value) => {
    expect(unknownFields({ field: value })).toEqual(["field"]);
  });

  it("accepts what the scrubber makes of a page of logs and a list of rows", () => {
    const scrubbed = scrubFixture(
      {
        pageData: [
          {
            guid: GUID_A,
            recipientId: "CUST-88172",
            toEmail: "someone@example.net",
            mobileNumber: null,
            scheduledOn: "2026-10-11T09:30:00",
            status: 4,
            statusText: "Delivered",
            failureDescription: "550 mailbox unavailable",
            nudgeName: "Staging payment reminder",
            nudgeRunId: 48213,
            clicksCount: 0,
            sentOn: "2026-10-11T09:30:02",
          },
        ],
        rows: [
          {
            preferenceType: "Staging category",
            channel: "Email",
            isSubscribed: false,
            ipAddress: "203.0.113.77",
            termsVersion: "2.3",
            modifiedBy: "Customer",
            lastModifiedOn: "2026-10-11T09:00:00",
            subscribeConfEmailSentTime: null,
            unsubscribeReason: "a reason someone typed",
          },
        ],
        customFields: { "Account number": "A-1001" },
      },
      context,
    );
    expect(unknownFields(scrubbed)).toEqual([]);
    expect(JSON.stringify(scrubbed)).not.toMatch(
      /Staging|CUST|48213|203\.0|2\.3|typed|A-1001|Account number|550/,
    );
  });
});

describe("holdsFaultTrace", () => {
  it.each([
    ["the name of an exception", `${FAULT_NAME} (0x80004005): 23505`],
    ["an exception without a root", "InvalidOperationException: no"],
    ["a frame of a stack", FRAME.slice(0, FRAME.indexOf(" in "))],
    ["a line of a source file", "somewhere:line 42"],
    ["a source file", `in ${SOURCE_FILE}`],
  ])("finds %s", (_what, text) => {
    expect(holdsFaultTrace({ errors: [text] })).toBe(true);
  });

  it("finds none in an answer that only refuses", () => {
    expect(
      holdsFaultTrace({
        errors: [
          "Nudge not found for NudgeExternalRef 'fixture-ref-unknown' and channel 'Email'.",
          "An exception to the rule, at the start (of a line), in fixture-contacts.csv",
        ],
      }),
    ).toBe(false);
    expect(holdsFaultTrace(null)).toBe(false);
    expect(holdsFaultTrace(undefined)).toBe(false);
  });
});

describe("fixtureText", () => {
  const exchange = (body: unknown, status = 400): Exchange => ({
    request: { method: "POST", path: "v2/Nudge/Send" },
    response: { status, headers: {}, body },
  });

  it("writes a scrubbed answer under the recorder's source", () => {
    const text = fixtureText(
      exchange({ errors: ["Email: someone@example.net is refused"] }),
      context,
      "2026-10-11",
    );
    expect(JSON.parse(text)).toEqual({
      origin: "recorded",
      source: recordedSource("2026-10-11"),
      request: { method: "POST", path: "v2/Nudge/Send" },
      response: {
        status: 400,
        headers: {},
        body: { errors: ["Email: recipient-1@example.com is refused"] },
      },
    });
    expect(text.endsWith("}\n")).toBe(true);
  });

  it("refuses the report of a fault, whatever the scrubber would make of it", () => {
    for (const text of [`${FAULT_NAME}: duplicate key`, FRAME]) {
      expect(() =>
        fixtureText(exchange({ errors: [text] }), context, "2026-10-11"),
      ).toThrow("record-fixtures: the answer holds the report of a fault");
    }
  });

  it("refuses a text the scrubber has no rule for, and names its field alone", () => {
    const refused = (): string =>
      fixtureText(
        exchange({ data: { accountName: "A real account", note: "text" } }),
        context,
        "2026-10-11",
      );
    expect(refused).toThrow(
      'record-fixtures: the scrubber has no rule for the text under "accountName", "note"',
    );
    expect(refused).not.toThrow("A real account");
  });

  it("refuses what survived the scrubber", () => {
    // No rule of the scrubber rewrites the name of a field it knows, so a run whose address is that
    // name leaves it in the text, where the last check finds it.
    expect(() =>
      fixtureText(
        exchange({ errors: ["refused"] }),
        { ...context, email: "errors" },
        "2026-10-11",
      ),
    ).toThrow("record-fixtures: the fixture address survived scrubbing");
  });
});

describe("toExchange", () => {
  const answer = (status = 200, body: unknown = {}) => ({
    status,
    headers: new Headers({
      "content-type": "application/json",
      "x-request-id": "not kept",
    }),
    body,
  });
  const FILE = new TextEncoder().encode(
    "EmailAddress\nsomeone@example.net\nother@example.net\n",
  );
  const IMPORT: NudgeRequestSpec = {
    operation: "batch.import",
    method: "POST",
    path: "v1/ContactData/Import",
    form: [
      { name: "Channel", value: "0" },
      { name: "Delimiter", value: "," },
      { name: "NudgeExternalRef", value: "staging-ref" },
      { name: "Owner", value: "someone@example.net" },
      {
        name: "File",
        filename: "staging-ref contacts.csv",
        contentType: "text/csv",
        content: FILE,
      },
    ],
  };

  it("keeps a JSON request as it was", () => {
    const body = { nudgeExternalRef: "staging-ref" };
    expect(
      toExchange(
        {
          operation: "stats.details",
          method: "GET",
          path: "v1/NotificationStats/GetNotificationDetails",
          query: { channel: "Email" },
          body,
        },
        answer(),
      ),
    ).toEqual({
      request: {
        method: "GET",
        path: "v1/NotificationStats/GetNotificationDetails",
        query: { channel: "Email" },
        body,
      },
      response: {
        status: 200,
        headers: { "content-type": "application/json" },
        body: {},
      },
    });
    const bare = toExchange(
      { operation: "send", method: "POST", path: "v2/Nudge/Send" },
      answer(),
    );
    expect(Object.keys(bare.request)).toEqual(["method", "path"]);
  });

  it("records a file part by its length, never its content", () => {
    const { request } = toExchange(IMPORT, answer());
    expect(request).toEqual({
      method: "POST",
      path: "v1/ContactData/Import",
      form: [
        { name: "Channel", value: "0" },
        { name: "Delimiter", value: "," },
        { name: "NudgeExternalRef", value: "staging-ref" },
        { name: "Owner", value: "someone@example.net" },
        {
          name: "File",
          filename: "staging-ref contacts.csv",
          contentType: "text/csv",
          bytes: FILE.byteLength,
        },
      ],
    });
    expect(Object.keys(request)).toEqual(["method", "path", "form"]);
    expect(Object.keys(request.form?.[4] ?? {})).toEqual([
      "name",
      "filename",
      "contentType",
      "bytes",
    ]);
    expect(JSON.stringify(request)).not.toContain("other@example.net");
    // The recorded request is the shape the fixture helper reads.
    const fixtureRequest: Fixture["request"] = request;
    expect(fixtureRequest.form).toHaveLength(5);
  });

  it("records the length of a view, not of its whole buffer", () => {
    const content = Uint8Array.from([1, 2, 3, 4, 5, 6]).subarray(2, 5);
    const { request } = toExchange(
      {
        operation: "batch.import",
        method: "POST",
        path: "v1/ContactData/Import",
        form: [
          {
            name: "File",
            filename: "contacts.csv",
            contentType: "text/csv",
            content,
          },
        ],
      },
      answer(),
    );
    expect(request.form).toEqual([
      {
        name: "File",
        filename: "contacts.csv",
        contentType: "text/csv",
        bytes: 3,
      },
    ]);
  });

  it("scrubs a form's values and file name and keeps the length", () => {
    const exchange = toExchange(IMPORT, answer());
    const scrubbed = scrubFixture(exchange, context);
    expect(scrubbed).toEqual({
      request: {
        method: "POST",
        path: "v1/ContactData/Import",
        form: [
          { name: "Channel", value: "0" },
          { name: "Delimiter", value: "," },
          { name: "NudgeExternalRef", value: "fixture-ref" },
          { name: "Owner", value: "recipient-1@example.com" },
          {
            name: "File",
            filename: "fixture-ref contacts.csv",
            contentType: "text/csv",
            bytes: FILE.byteLength,
          },
        ],
      },
      response: {
        status: 200,
        headers: { "content-type": "application/json" },
        body: {},
      },
    });
    expect(() =>
      assertScrubbed(JSON.stringify(scrubbed), context),
    ).not.toThrow();
  });

  it("scrubs a phone number and a GUID in a form value", () => {
    const exchange = toExchange(
      {
        operation: "batch.import",
        method: "POST",
        path: "v1/ContactData/Import",
        form: [
          { name: "PhoneNumber", value: "+15559876543" },
          { name: "Token", value: GUID_A },
        ],
      },
      answer(),
    );
    expect(scrubFixture(exchange, context)).toMatchObject({
      request: {
        form: [
          { name: "PhoneNumber", value: "+15550100001" },
          { name: "Token", value: placeholderId(1) },
        ],
      },
    });
  });
});

describe("placeholderId", () => {
  it("matches the fixture helper's", () => {
    for (const n of [1, 2, 12, 999999999999]) {
      expect(placeholderId(n)).toBe(helperPlaceholderId(n));
    }
  });
});

describe("assertScrubbed", () => {
  it("accepts scrubbed text", () => {
    const text = JSON.stringify(scrubFixture(SAMPLE, context));
    expect(() => assertScrubbed(text, context)).not.toThrow();
  });

  it.each([
    ["the api key", "sent with scrub-test-key"],
    ["the fixture address", "to SOMEONE@example.net"],
    ["the fixture number", "to 15559876543"],
    ["a GUID", GUID_A],
    ["an address", "to x@example.org"],
    ["a number", "to +12025550123"],
    ["a trace id", `"traceId":"${TRACE}"`],
    ["a type name", `converted to ${GENERIC_TYPE}.`],
    ["a type name", `an ${INNER_TYPE} was expected`],
    ["a type name", "cannot read List\x601[Int32] here"],
    ["a type name", `${OTHER_TYPE} was thrown`],
    ["a link", "http://notexample.com/page"],
    ["a link", `open ${BARE_LINKS[0]}`],
    ["a link", `"value":"${BARE_LINKS[1]}"`],
    ["a link", `pay at ${BARE_LINKS[2]}.`],
    ["a position in the request", "Path: $.channel | LineNumber: 0."],
    ["a position in the request", "Path: $ | BytePositionInLine: 52."],
    ["a link", `"value":"${LINK}"`],
  ])("refuses text that still holds %s", (what, text) => {
    expect(() => assertScrubbed(text, context)).toThrow(
      `record-fixtures: ${what} survived scrubbing`,
    );
  });
});

describe("assertScrubbed with the base URL", () => {
  const run = { ...context, baseUrl: `https://${HOST}/api` };

  it("refuses text that still holds its host", () => {
    expect(() =>
      assertScrubbed(`served by ${HOST.toUpperCase()}`, run),
    ).toThrow("record-fixtures: the host of the base URL survived scrubbing");
    expect(() => assertScrubbed(`served by ${HOST}`, context)).not.toThrow();
  });

  it("refuses text that still holds the domain its host is under", () => {
    const under = { ...context, baseUrl: `https://api.${HOST}/v1` };
    expect(() => assertScrubbed(`mail from ${HOST}`, under)).toThrow(
      "record-fixtures: the domain of the base URL survived scrubbing",
    );
    expect(() => assertScrubbed(`mail from ${HOST}`, run)).toThrow(
      "record-fixtures: the host of the base URL survived scrubbing",
    );
    expect(() => assertScrubbed("under org", run)).not.toThrow();
  });

  it("accepts the placeholders and the public links", () => {
    const text = JSON.stringify({
      traceId: PLACEHOLDER_TRACE_ID,
      bare: "example.com/link-2",
      link: "https://example.com/link-1",
      type: "https://tools.ietf.org/html/rfc9110#section-15.5.1",
      host: "nudge.example.com",
    });
    expect(() => assertScrubbed(text, run)).not.toThrow();
    expect(() =>
      assertScrubbed(text, {
        ...context,
        baseUrl: "https://nudge.example.com",
      }),
    ).not.toThrow();
  });
});

describe("the scrubber without a fixture number", () => {
  const { phone: _phone, ...rest } = context;
  const without: readonly ScrubContext[] = [rest, { ...rest, phone: "" }];

  it.each(without)("scrubs as it does with one", (noPhone) => {
    expect(scrubFixture(SAMPLE, noPhone)).toEqual(
      scrubFixture(SAMPLE, context),
    );
    // An empty pattern would match between every two characters.
    expect(scrubFixture({ text: "plain text, 12:30" }, noPhone)).toEqual({
      text: "plain text, 12:30",
    });
  });

  it.each(without)(
    "accepts scrubbed text and still refuses a number",
    (noPhone) => {
      const text = JSON.stringify(scrubFixture(SAMPLE, noPhone));
      expect(() => assertScrubbed(text, noPhone)).not.toThrow();
      expect(() => assertScrubbed("plain text", noPhone)).not.toThrow();
      expect(() => assertScrubbed("to +12025550123", noPhone)).toThrow(
        "record-fixtures: a number survived scrubbing",
      );
    },
  );
});

describe("assertScrubbed with the optional values", () => {
  it("refuses text that still holds the unsubscribed address", () => {
    expect(() =>
      assertScrubbed("to GONE@example.com", {
        ...context,
        unsubscribedEmail: "gone@example.com",
      }),
    ).toThrow("record-fixtures: the unsubscribed address survived scrubbing");
    expect(() =>
      assertScrubbed("to gone@example.com", {
        ...context,
        unsubscribedEmail: "",
      }),
    ).not.toThrow();
  });
});

describe("recordingPlan", () => {
  const env: RecorderEnv = {
    apiKey: context.apiKey,
    baseUrl: "https://nudge.example.com/api",
    email: context.email,
    phone: context.phone,
    ref: context.ref,
    preference: context.preference,
    otpRef: "staging-ref-otp",
    unsubscribedEmail: "gone@example.net",
  };
  const TODAY = "2026-10-11";
  // The day a fixture's request was made on, where the request names one: a step that asks for the day
  // of the run is planned for that day.
  const dayOf = (name: string): string => {
    const body: unknown = loadFixture(name).request.body;
    const from: unknown =
      typeof body === "object" && body !== null && "fromTime" in body
        ? body.fromTime
        : undefined;
    return typeof from === "string" ? from.slice(0, 10) : TODAY;
  };
  // What an earlier step of the plan answered, for the steps that read it.
  const earlier = new Map<string, Exchange>([
    [
      "send.accepted",
      {
        request: { method: "POST", path: "v2/Nudge/Send" },
        response: {
          status: 200,
          headers: {},
          body: { HasErrors: false, Code: 200, NotificationLogId: GUID_A },
        },
      },
    ],
    [
      "otp.send.accepted",
      {
        request: { method: "POST", path: "v2/Nudge/Send" },
        response: {
          status: 200,
          headers: {},
          body: {
            HasErrors: false,
            Code: 200,
            NotificationLogId: GUID_B,
            OtpSessionId: 4821,
            ExpiresAt: "2026-10-11T09:31:00.1234567Z",
          },
        },
      },
    ],
  ]);

  it("plans every recordable fixture, in order, when every variable is set", () => {
    expect(recordingPlan(env, TODAY).map((planned) => planned.name)).toEqual(
      RECORDABLE,
    );
    expect(new Set(RECORDABLE).size).toBe(RECORDABLE.length);
    expect(RECORDABLE).toHaveLength(28);
  });

  it("leaves out the steps whose optional variable is not set", () => {
    expect(OPTIONAL_RECORDINGS).toEqual({
      NUDGE_FIXTURE_PHONE: [
        "send.sms-accepted",
        "send.sms-number-refused",
        "send.multi.none-failed",
        "send.multi.all-accepted",
        "otp.send.accepted",
        "otp.verify.wrong-code",
      ],
      NUDGE_FIXTURE_OTP_REF: ["otp.send.accepted", "otp.verify.wrong-code"],
      NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL: ["send.all-unsubscribed"],
      NUDGE_FIXTURE_PREFERENCE: [
        "preferences.update.accepted",
        "preferences.history.found",
      ],
    });
    const optional = [
      ...OPTIONAL_RECORDINGS.NUDGE_FIXTURE_OTP_REF,
      ...OPTIONAL_RECORDINGS.NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL,
    ];
    const { otpRef: _otpRef, unsubscribedEmail: _gone, ...required } = env;
    expect(
      recordingPlan(required, TODAY).map((planned) => planned.name),
    ).toEqual(RECORDABLE.filter((name) => !optional.includes(name)));
    expect(
      recordingPlan({ ...required, otpRef: "", unsubscribedEmail: "" }, TODAY),
    ).toHaveLength(RECORDABLE.length - optional.length);
    expect(
      recordingPlan({ ...required, otpRef: env.otpRef }, TODAY).map(
        (planned) => planned.name,
      ),
    ).toEqual(
      RECORDABLE.filter(
        (name) =>
          !OPTIONAL_RECORDINGS.NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL.includes(name),
      ),
    );
  });

  it("leaves out every step that needs SMS when no number is set", () => {
    const needsSms = OPTIONAL_RECORDINGS.NUDGE_FIXTURE_PHONE;
    const { phone: _phone, ...noPhone } = env;
    const expected = RECORDABLE.filter((name) => !needsSms.includes(name));
    expect(expected).toHaveLength(RECORDABLE.length - 6);
    for (const without of [noPhone, { ...noPhone, phone: "" }]) {
      const plan = recordingPlan(without, TODAY);
      expect(plan.map((planned) => planned.name)).toEqual(expected);
      // No request of the run names the SMS channel of a send, or a number.
      for (const planned of plan) {
        const { path, body } = planned.build(earlier);
        const sent = JSON.stringify(body ?? null);
        expect(sent, planned.name).not.toContain("toPhoneNumber");
        expect(sent, planned.name).not.toContain("multiChannel");
        if (path === "v2/Nudge/Send") {
          expect(sent, planned.name).not.toContain('"channel":1');
        }
      }
    }
    // The OTP steps need the number and the ref of their nudge.
    expect(
      recordingPlan(
        { ...noPhone, otpRef: "", unsubscribedEmail: "" },
        TODAY,
      ).map((planned) => planned.name),
    ).toEqual(
      expected.filter(
        (name) =>
          !OPTIONAL_RECORDINGS.NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL.includes(name),
      ),
    );
  });

  it("leaves out the steps that need a category when none is set", () => {
    const needsCategory = OPTIONAL_RECORDINGS.NUDGE_FIXTURE_PREFERENCE;
    const { preference: _preference, ...noCategory } = env;
    // The same steps in the same order, less the two.
    const expected = RECORDABLE.filter((name) => !needsCategory.includes(name));
    expect(expected).toHaveLength(RECORDABLE.length - 2);
    for (const without of [
      noCategory,
      { ...noCategory, preference: "" },
      { ...noCategory, preference: " \t" },
    ]) {
      const plan = recordingPlan(without, TODAY);
      expect(plan.map((planned) => planned.name)).toEqual(expected);
      // The steps on preferences that are left ask what they ask with a category.
      for (const name of [
        "preferences.get.found",
        "preferences.history.empty",
        "preferences.update.refused",
      ]) {
        const built = (run: RecorderEnv): unknown =>
          recordingPlan(run, TODAY)
            .find((candidate) => candidate.name === name)
            ?.build(earlier);
        expect(built(without), name).toEqual(built(env));
        expect(built(without), name).toBeDefined();
      }
      // One update is left, the refused one, and it names the invented category.
      const updates = plan
        .map((planned) => planned.build(earlier))
        .filter((spec) => spec.operation === "preferences.update");
      expect(updates).toHaveLength(1);
      expect(JSON.stringify(updates[0]?.body)).toContain(
        '"preferenceType":"fixture-unknown-category"',
      );
    }
    // Beside the other optional variables: each leaves out its own steps.
    expect(
      recordingPlan(
        { ...noCategory, phone: "", otpRef: "", unsubscribedEmail: "" },
        TODAY,
      ).map((planned) => planned.name),
    ).toEqual(
      RECORDABLE.filter(
        (name) => !Object.values(OPTIONAL_RECORDINGS).flat().includes(name),
      ),
    );
  });

  it("treats an optional variable that holds only blanks as not set", () => {
    const variables = {
      NUDGE_API_KEY: env.apiKey,
      NUDGE_BASE_URL: env.baseUrl,
      NUDGE_FIXTURE_EMAIL: env.email,
      NUDGE_FIXTURE_REF: env.ref,
    };
    const unset = {
      ...env,
      preference: "",
      phone: "",
      otpRef: "",
      unsubscribedEmail: "",
    };
    const names = (run: RecorderEnv): readonly string[] =>
      recordingPlan(run, TODAY).map((planned) => planned.name);
    for (const blank of [" ", "\t", " \n "]) {
      expect(
        readEnv({
          ...variables,
          NUDGE_FIXTURE_PREFERENCE: blank,
          NUDGE_FIXTURE_PHONE: blank,
          NUDGE_FIXTURE_OTP_REF: blank,
          NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL: blank,
        }),
      ).toEqual(unset);
      // A run that is handed the blanks themselves plans and reports as one without them.
      const blanks = {
        ...env,
        preference: blank,
        phone: blank,
        otpRef: blank,
        unsubscribedEmail: blank,
      };
      expect(names(blanks)).toEqual(names(unset));
      expect(skippedRecordings(blanks)).toEqual(skippedRecordings(unset));
      expect(scrubContextOf(blanks)).toEqual(scrubContextOf(unset));
      // Each one alone: a blank number is no number, whatever else is set.
      expect(names({ ...env, phone: blank })).toEqual(
        names({ ...env, phone: "" }),
      );
      expect(skippedRecordings({ ...env, phone: blank })).toEqual(
        skippedRecordings({ ...env, phone: "" }),
      );
      expect(names({ ...env, otpRef: blank })).toEqual(
        names({ ...env, otpRef: "" }),
      );
      expect(names({ ...env, unsubscribedEmail: blank })).toEqual(
        names({ ...env, unsubscribedEmail: "" }),
      );
      expect(names({ ...env, preference: blank })).toEqual(
        names({ ...env, preference: "" }),
      );
      expect(skippedRecordings({ ...env, preference: blank })).toEqual(
        skippedRecordings({ ...env, preference: "" }),
      );
      for (const planned of recordingPlan(
        { ...env, preference: blank },
        TODAY,
      )) {
        const sent = JSON.stringify(planned.build(earlier).body ?? null);
        expect(sent, planned.name).not.toContain(`"preferenceType":"${blank}"`);
        expect(sent, planned.name).not.toContain('"preferenceType":""');
      }
      for (const planned of recordingPlan({ ...env, phone: blank }, TODAY)) {
        const sent = JSON.stringify(planned.build(earlier).body ?? null);
        expect(sent, planned.name).not.toContain("toPhoneNumber");
      }
    }
    // A value with blanks around it is read without them, a required one included.
    expect(
      readEnv({
        NUDGE_API_KEY: ` ${env.apiKey}`,
        NUDGE_BASE_URL: `${env.baseUrl}\n`,
        NUDGE_FIXTURE_EMAIL: `\t${env.email} `,
        NUDGE_FIXTURE_REF: ` ${env.ref} `,
        NUDGE_FIXTURE_PREFERENCE: ` ${env.preference}\r\n`,
        NUDGE_FIXTURE_PHONE: ` ${env.phone} `,
        NUDGE_FIXTURE_OTP_REF: " staging-ref-otp\n",
        NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL: "\tgone@example.net",
      }),
    ).toEqual(env);
  });

  it("reads the four required variables and the four optional ones", () => {
    const variables = {
      NUDGE_API_KEY: env.apiKey,
      NUDGE_BASE_URL: env.baseUrl,
      NUDGE_FIXTURE_EMAIL: env.email,
      NUDGE_FIXTURE_PHONE: env.phone,
      NUDGE_FIXTURE_REF: env.ref,
      NUDGE_FIXTURE_PREFERENCE: env.preference,
    };
    expect(readEnv(variables)).toEqual({
      ...env,
      otpRef: "",
      unsubscribedEmail: "",
    });
    expect(
      readEnv({
        ...variables,
        NUDGE_FIXTURE_OTP_REF: "staging-ref-otp",
        NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL: "gone@example.net",
      }),
    ).toEqual(env);
    expect(() =>
      readEnv({ ...variables, NUDGE_FIXTURE_REF: "", NUDGE_API_KEY: "" }),
    ).toThrow("record-fixtures: set NUDGE_API_KEY, NUDGE_FIXTURE_REF");
    // A required value that holds only blanks is not set.
    expect(() => readEnv({ ...variables, NUDGE_FIXTURE_REF: " \n" })).toThrow(
      "record-fixtures: set NUDGE_FIXTURE_REF",
    );
    // The category is not required: a run without one reads none.
    const { NUDGE_FIXTURE_PREFERENCE: _category, ...noCategory } = variables;
    for (const without of [
      noCategory,
      { ...noCategory, NUDGE_FIXTURE_PREFERENCE: "" },
      { ...noCategory, NUDGE_FIXTURE_PREFERENCE: " \n" },
    ]) {
      expect(readEnv(without)).toEqual({
        ...env,
        preference: "",
        otpRef: "",
        unsubscribedEmail: "",
      });
    }
    const { NUDGE_FIXTURE_PHONE: _phone, ...noPhone } = variables;
    for (const without of [noPhone, { ...noPhone, NUDGE_FIXTURE_PHONE: "" }]) {
      expect(readEnv(without)).toEqual({
        ...env,
        phone: "",
        otpRef: "",
        unsubscribedEmail: "",
      });
    }
    expect(() =>
      readEnv({
        NUDGE_FIXTURE_PREFERENCE: "",
        NUDGE_FIXTURE_PHONE: "",
        NUDGE_FIXTURE_OTP_REF: "",
        NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL: "",
      }),
    ).toThrow(
      "record-fixtures: set NUDGE_API_KEY, NUDGE_BASE_URL, NUDGE_FIXTURE_EMAIL, NUDGE_FIXTURE_REF",
    );
  });

  it("scrubs with every value of the run, the optional ones included", () => {
    expect(scrubContextOf(env)).toEqual({
      ...context,
      baseUrl: env.baseUrl,
      otpRef: "staging-ref-otp",
      unsubscribedEmail: "gone@example.net",
    });
    const { otpRef: _otpRef, unsubscribedEmail: _gone, ...required } = env;
    expect(scrubContextOf(required)).toEqual({
      ...context,
      baseUrl: env.baseUrl,
      otpRef: "",
      unsubscribedEmail: "",
    });
    const { phone: _phone, ...noPhone } = env;
    expect(scrubContextOf(noPhone)).toEqual({
      ...context,
      baseUrl: env.baseUrl,
      phone: "",
      otpRef: "staging-ref-otp",
      unsubscribedEmail: "gone@example.net",
    });
    // No category of the run is ever a pattern of the scrubber: none, or blanks, is the empty text.
    const { preference: _preference, ...noCategory } = env;
    for (const without of [
      noCategory,
      { ...noCategory, preference: "" },
      { ...noCategory, preference: " \n" },
    ]) {
      expect(scrubContextOf(without)).toEqual({
        ...context,
        baseUrl: env.baseUrl,
        preference: "",
        otpRef: "staging-ref-otp",
        unsubscribedEmail: "gone@example.net",
      });
    }
  });

  it("names the fixtures a run skips, by the variable that is not set", () => {
    const phone = context.phone;
    const smsSends = [
      "send.sms-accepted",
      "send.sms-number-refused",
      "send.multi.none-failed",
      "send.multi.all-accepted",
    ];
    const otpSteps = ["otp.send.accepted", "otp.verify.wrong-code"];
    const categorySteps = [
      "preferences.update.accepted",
      "preferences.history.found",
    ];
    const preference = context.preference;
    expect(skippedRecordings(env)).toEqual([]);
    expect(
      skippedRecordings({
        preference,
        phone,
        otpRef: "",
        unsubscribedEmail: "a@b.net",
      }),
    ).toEqual([["NUDGE_FIXTURE_OTP_REF", otpSteps]]);
    expect(
      skippedRecordings({ preference, phone, otpRef: "staging-ref-otp" }),
    ).toEqual([
      ["NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL", ["send.all-unsubscribed"]],
    ]);
    // Without a category, the two steps that need one wait for it, and nothing else does.
    for (const none of [undefined, "", " \n"]) {
      expect(skippedRecordings({ ...env, preference: none })).toEqual([
        ["NUDGE_FIXTURE_PREFERENCE", categorySteps],
      ]);
    }
    expect(skippedRecordings({ phone, otpRef: "staging-ref-otp" })).toEqual([
      ["NUDGE_FIXTURE_PREFERENCE", categorySteps],
      ["NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL", ["send.all-unsubscribed"]],
    ]);
    expect(skippedRecordings({ preference })).toEqual([
      ["NUDGE_FIXTURE_PHONE", smsSends],
      ["NUDGE_FIXTURE_PHONE, NUDGE_FIXTURE_OTP_REF", otpSteps],
      ["NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL", ["send.all-unsubscribed"]],
    ]);
    // Without a number, the OTP steps wait for it whether or not their ref is set.
    for (const none of [undefined, ""]) {
      expect(
        skippedRecordings({
          preference,
          phone: none,
          otpRef: "staging-ref-otp",
          unsubscribedEmail: "a@b.net",
        }),
      ).toEqual([["NUDGE_FIXTURE_PHONE", [...smsSends, ...otpSteps]]]);
    }
    // A step that waits for two variables names both, on one line. The lines follow the order of the plan.
    expect(skippedRecordings({})).toEqual([
      ["NUDGE_FIXTURE_PHONE", smsSends],
      ["NUDGE_FIXTURE_PREFERENCE", categorySteps],
      ["NUDGE_FIXTURE_PHONE, NUDGE_FIXTURE_OTP_REF", otpSteps],
      ["NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL", ["send.all-unsubscribed"]],
    ]);
    // Whatever is set, a fixture is either planned or named as skipped, never both.
    for (const candidate of [
      env,
      {},
      { phone },
      { otpRef: "staging-ref-otp" },
      { phone: "", unsubscribedEmail: "gone@example.net" },
      { preference: "" },
      { preference: "", phone },
      { preference: " ", otpRef: "staging-ref-otp" },
    ]) {
      const run = {
        ...env,
        phone: "",
        otpRef: "",
        unsubscribedEmail: "",
        ...candidate,
      };
      const planned = recordingPlan(run, TODAY).map((step) => step.name);
      const skipped = skippedRecordings(run).flatMap(([, names]) => names);
      expect([...planned, ...skipped].sort()).toEqual([...RECORDABLE].sort());
    }
  });

  // The recorder writes nothing once a step answers 429 or 5xx.
  it.each(RECORDABLE)("%s: answers a status the recorder writes", (name) => {
    const { status } = loadFixture(name).response;
    expect(status === 429 || status >= 500).toBe(false);
  });

  it.each(RECORDABLE)(
    "%s: asks what the committed fixture asks, once scrubbed",
    (name) => {
      const planned = recordingPlan(env, dayOf(name)).find(
        (candidate) => candidate.name === name,
      );
      if (planned === undefined) throw new Error(`no plan for ${name}`);
      const exchange = toExchange(planned.build(earlier), {
        status: 200,
        headers: new Headers(),
        body: null,
      });
      const scrubbed = scrubFixture(exchange, {
        ...context,
        otpRef: env.otpRef,
        unsubscribedEmail: env.unsubscribedEmail,
      }) as Exchange;
      expect(scrubbed.request).toEqual(loadFixture(name).request);
    },
  );

  it.each(RECORDABLE)(
    "%s: expects the status and the outcome the committed fixture holds",
    (name) => {
      const planned = recordingPlan(env, TODAY).find(
        (candidate) => candidate.name === name,
      );
      if (planned === undefined) throw new Error(`no plan for ${name}`);
      const { status, body } = loadFixture(name).response;
      expect(planned.status).toBe(status);
      expect(planned.holds?.(body) ?? true).toBe(true);
    },
  );

  it("asks for the window in a zone Nudge takes, and for the refusal in one it does not", () => {
    const zone = (name: string): unknown => {
      const body: unknown = recordingPlan(env, TODAY)
        .find((candidate) => candidate.name === name)
        ?.build(earlier).body;
      return typeof body === "object" &&
        body !== null &&
        "ianaTimeZoneId" in body
        ? body.ianaTimeZoneId
        : undefined;
    };
    expect(zone("stats.list.window")).toBe("Etc/UTC");
    expect(zone("stats.list.invalid-timezone")).toBe("UTC");
  });

  it("reads the empty history of a recipient no other step changes", () => {
    const sent = (name: string): string =>
      JSON.stringify(
        recordingPlan(env, TODAY)
          .find((candidate) => candidate.name === name)
          ?.build(earlier).body,
      );
    expect(sent("preferences.history.empty")).toContain(
      '"recipientId":"fixture-recipient-unchanged"',
    );
    for (const name of [
      "preferences.update.accepted",
      "preferences.update.refused",
    ]) {
      expect(sent(name)).toContain('"recipientId":"fixture-recipient"');
    }
  });

  it("sends only the invalid-key step with a key that is not the account's", () => {
    const plan = recordingPlan(env, TODAY);
    expect(
      plan.filter((planned) => planned.key === "invalid").map((p) => p.name),
    ).toEqual(["send.unauthorized-key"]);
  });

  it("stops when a step needs an answer that was not recorded", () => {
    const plan = recordingPlan(env, TODAY);
    const verify = plan.find((p) => p.name === "otp.verify.wrong-code");
    expect(() => verify?.build(new Map())).toThrow(
      "record-fixtures: otp.send.accepted returned no session",
    );
  });

  it("never plans a preference link, whose answer is a credential", () => {
    expect(
      RECORDABLE.filter((name) => name.startsWith("preferences.link")),
    ).toEqual([]);
  });
});

describe("unexpectedAnswers", () => {
  const answered = (status: number, body: unknown = null): Exchange => ({
    request: { method: "POST", path: "v2/Nudge/Send" },
    response: { status, headers: {}, body },
  });
  const sent = (id: string): Exchange =>
    answered(200, { HasErrors: false, Code: 200, NotificationLogId: id });

  it("names no step whose answer is the outcome of its name", () => {
    const plan = [
      { name: "send.accepted", status: 200 },
      { name: "send.replay", status: 200 },
      { name: "send.unknown-ref", status: 400 },
      { name: "send.sms-accepted", status: 200 },
    ];
    const recorded = new Map([
      ["send.accepted", sent(GUID_A)],
      ["send.replay", sent(GUID_A.toLowerCase())],
      ["send.unknown-ref", answered(400)],
    ]);
    expect([...unexpectedAnswers(plan, recorded)]).toEqual([]);
  });

  it("names a step that answered another status than its name stands for", () => {
    const plan = [
      { name: "stats.list.window", status: 200 },
      { name: "preferences.update.accepted", status: 200 },
      { name: "preferences.update.refused", status: 400 },
    ];
    const recorded = new Map([
      ["stats.list.window", answered(400)],
      ["preferences.update.accepted", answered(400)],
      ["preferences.update.refused", answered(400)],
    ]);
    expect([...unexpectedAnswers(plan, recorded)]).toEqual([
      [
        "stats.list.window",
        "answered HTTP 400, and its name stands for HTTP 200",
      ],
      [
        "preferences.update.accepted",
        "answered HTTP 400, and its name stands for HTTP 200",
      ],
    ]);
  });

  it("names a step whose status is right and whose body is another outcome", () => {
    const plan = recordingPlan(
      {
        apiKey: context.apiKey,
        baseUrl: "https://nudge.example.com/api",
        email: context.email,
        ref: context.ref,
        preference: context.preference,
      },
      "2026-10-11",
    );
    const row = { preferenceType: "Fixture category", channel: "Email" };
    expect([
      ...unexpectedAnswers(
        plan,
        new Map([
          ["preferences.history.found", answered(200, [])],
          ["preferences.history.empty", answered(200, [row])],
        ]),
      ),
    ]).toEqual([
      [
        "preferences.history.found",
        "answered HTTP 200 with another outcome than its name stands for",
      ],
      [
        "preferences.history.empty",
        "answered HTTP 200 with another outcome than its name stands for",
      ],
    ]);
    expect([
      ...unexpectedAnswers(
        plan,
        new Map([
          ["preferences.history.found", answered(200, [row])],
          ["preferences.history.empty", answered(200, [])],
        ]),
      ),
    ]).toEqual([]);
  });

  it("names a repeat that answered another log id than the first send", () => {
    const plan = [
      { name: "send.accepted", status: 200 },
      { name: "send.replay", status: 200 },
    ];
    expect([
      ...unexpectedAnswers(
        plan,
        new Map([
          ["send.accepted", sent(GUID_A)],
          ["send.replay", sent(GUID_B)],
        ]),
      ),
    ]).toEqual([["send.replay", "answered another log id than send.accepted"]]);
  });
});

describe("runRecorder", () => {
  const TODAY = "2026-12-25";
  const env: RecorderEnv = {
    apiKey: context.apiKey,
    baseUrl: "https://nudge.example.com/api",
    email: context.email,
    ref: context.ref,
    preference: context.preference,
  };
  const names = recordingPlan(env, TODAY).map((planned) => planned.name);
  // The committed answer of a step, with the address of the run where the fixture holds its placeholder.
  const committed = (name: string): NudgeResponse => {
    const { status, headers, body } = loadFixture(name).response;
    const text = JSON.stringify(body).replaceAll(
      "recipient-1@example.com",
      env.email,
    );
    return {
      status,
      headers: new Headers(headers),
      body: JSON.parse(text) as unknown,
    };
  };

  // A run whose steps are answered in order, each by the committed fixture of its name or by the answer
  // given for it here.
  const run = async (
    answers: Readonly<Record<string, NudgeResponse>> = {},
    runEnv: RecorderEnv = env,
  ) => {
    const names = recordingPlan(runEnv, TODAY).map((planned) => planned.name);
    const asked: string[] = [];
    const keys: string[] = [];
    const answer =
      (key: string): NudgeTransport["request"] =>
      (request) => {
        const name = names[asked.length] ?? "";
        asked.push(name);
        keys.push(key);
        expect(request.signal).toBeInstanceOf(AbortSignal);
        return Promise.resolve(answers[name] ?? committed(name));
      };
    const written = new Map<string, string>();
    const out: string[] = [];
    const err: string[] = [];
    const code = await runRecorder(runEnv, TODAY, {
      transports: {
        main: { request: answer("main") },
        invalid: { request: answer("invalid") },
      },
      write: (name, text) => written.set(name, text),
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      pauseMs: 0,
    });
    return { asked, keys, written, out, err, code };
  };
  const unnumbered = (body: unknown): unknown =>
    JSON.parse(
      JSON.stringify(body).replaceAll(
        /00000000-0000-4000-8000-\d{12}/g,
        placeholderId(0),
      ),
    );
  const json = (status: number, body: unknown): NudgeResponse => ({
    status,
    headers: new Headers({ "content-type": "application/json" }),
    body,
  });

  it("asks every step in order and writes each answer that is the outcome of its name", async () => {
    const { asked, keys, written, out, err, code } = await run();
    expect(asked).toEqual(names);
    expect(keys.filter((key) => key === "invalid")).toHaveLength(1);
    expect(keys[names.indexOf("send.unauthorized-key")]).toBe("invalid");
    expect([...written.keys()]).toEqual(names);
    for (const [name, text] of written) {
      const fixture = loadFixture(name);
      const file = JSON.parse(text) as Fixture;
      expect(file.origin).toBe("recorded");
      expect(file.source).toBe(recordedSource(TODAY));
      expect(file.response.status).toBe(fixture.response.status);
      // A log id is numbered within its file, so the number is not compared.
      expect(unnumbered(file.response.body)).toEqual(
        unnumbered(fixture.response.body),
      );
    }
    expect(out).toEqual([
      ...names.map(
        (name) =>
          `recorded ${name} (HTTP ${loadFixture(name).response.status})\n`,
      ),
      "skipped send.sms-accepted, send.sms-number-refused, send.multi.none-failed, send.multi.all-accepted: set NUDGE_FIXTURE_PHONE\n",
      "skipped otp.send.accepted, otp.verify.wrong-code: set NUDGE_FIXTURE_PHONE, NUDGE_FIXTURE_OTP_REF\n",
      "skipped send.all-unsubscribed: set NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL\n",
    ]);
    expect(err).toEqual([]);
    expect(code).toBe(0);
  });

  it("asks no step that needs a category when none is set, and names them as skipped", async () => {
    const waiting = [
      "preferences.update.accepted",
      "preferences.history.found",
    ];
    const { preference: _preference, ...noCategory } = env;
    for (const without of [noCategory, { ...noCategory, preference: " " }]) {
      // biome-ignore lint/performance/noAwaitInLoops: one run at a time, each with its own answers
      const { asked, written, out, err, code } = await run({}, without);
      expect(asked).toEqual(names.filter((name) => !waiting.includes(name)));
      expect([...written.keys()]).toEqual(asked);
      // The steps on preferences that need no category are asked and written as ever.
      for (const name of [
        "preferences.get.found",
        "preferences.history.empty",
        "preferences.update.refused",
      ]) {
        expect(written.get(name), name).toBeDefined();
        expect(written.get(name), name).not.toContain("Fixture category");
      }
      expect(out.slice(asked.length)).toEqual([
        "skipped send.sms-accepted, send.sms-number-refused, send.multi.none-failed, send.multi.all-accepted: set NUDGE_FIXTURE_PHONE\n",
        "skipped preferences.update.accepted, preferences.history.found: set NUDGE_FIXTURE_PREFERENCE\n",
        "skipped otp.send.accepted, otp.verify.wrong-code: set NUDGE_FIXTURE_PHONE, NUDGE_FIXTURE_OTP_REF\n",
        "skipped send.all-unsubscribed: set NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL\n",
      ]);
      expect(err).toEqual([]);
      expect(code).toBe(0);
    }
  });

  it("leaves a fixture as it was when its step answered another outcome, and fails", async () => {
    const refused = json(400, {
      code: 400,
      errCode: 136,
      errors: ["Invalid Iana time zone id: Etc/UTC"],
      hasErrors: true,
      errorGuid: GUID_A,
    });
    const { asked, written, out, err, code } = await run({
      "stats.list.window": refused,
      "preferences.history.empty": committed("preferences.history.found"),
    });
    expect(asked).toEqual(names);
    const left = ["stats.list.window", "preferences.history.empty"];
    expect([...written.keys()]).toEqual(
      names.filter((name) => !left.includes(name)),
    );
    expect(out.join("")).not.toContain("recorded stats.list.window ");
    expect(out.join("")).not.toContain("recorded preferences.history.empty ");
    expect(err).toEqual([
      "left stats.list.window as it was: it answered HTTP 400, and its name stands for HTTP 200\n",
      "left preferences.history.empty as it was: it answered HTTP 200 with another outcome than its name stands for\n",
    ]);
    expect(code).toBe(1);
  });

  it("leaves a fixture as it was when its answer is not clean, names why and not what, and writes the others", async () => {
    const page = (entry: object): NudgeResponse =>
      json(200, {
        data: { pageData: [entry], totalCount: 1, errors: 0 },
        code: 200,
        errCode: 0,
        errors: [],
        hasErrors: false,
        errorGuid: null,
      });
    const { written, err, code } = await run({
      "stats.list.window": page({ accountName: "A real account" }),
      "send.unknown-ref": json(400, {
        errors: [`${FAULT_NAME}: duplicate key\n   ${FRAME}`],
      }),
      "stats.body.invalid-logid": json(200, { data: "The body of a message" }),
    });
    const left = [
      "stats.list.window",
      "send.unknown-ref",
      "stats.body.invalid-logid",
    ];
    expect([...written.keys()]).toEqual(
      names.filter((name) => !left.includes(name)),
    );
    expect(err).toEqual([
      "left stats.body.invalid-logid as it was: it answered HTTP 200 with another outcome than its name stands for\n",
      "left send.unknown-ref as it was: the answer holds the report of a fault\n",
      'left stats.list.window as it was: the scrubber has no rule for the text under "accountName"\n',
    ]);
    expect(err.join("")).not.toContain("A real account");
    expect(code).toBe(1);
  });

  it("writes a real page of logs without a name or an id of the account", async () => {
    const { written, code } = await run({
      "stats.list.window": json(200, {
        data: {
          pageData: [
            {
              guid: GUID_A,
              recipientId: "CUST-88172",
              toEmail: context.email,
              mobileNumber: null,
              scheduledOn: "2026-12-25T09:30:00",
              status: 4,
              statusText: "Delivered",
              failureDescription: null,
              nudgeName: "Staging payment reminder",
              nudgeRunId: 48213,
              clicksCount: 0,
              sentOn: "2026-12-25T09:30:02",
            },
          ],
          totalCount: 1,
          errors: 0,
        },
        code: 200,
        errCode: 0,
        errors: [],
        hasErrors: false,
        errorGuid: null,
      }),
    });
    expect(code).toBe(0);
    const text = written.get("stats.list.window") ?? "";
    expect(text).not.toMatch(/Staging|CUST|48213|example\.net/);
    const file = JSON.parse(text) as Fixture;
    expect(file.response.body).toMatchObject({
      data: {
        pageData: [
          {
            guid: placeholderId(1),
            recipientId: "fixture-recipient-1",
            toEmail: "recipient-1@example.com",
            nudgeName: "Fixture nudge",
            nudgeRunId: 1,
          },
        ],
      },
    });
    for (const found of Object.values(findHygieneViolations(text))) {
      expect(
        found === false || (Array.isArray(found) && found.length === 0),
      ).toBe(true);
    }
  });

  it.each([429, 500, 503])(
    "stops and writes nothing when a step answers HTTP %i",
    async (status) => {
      const outcome = run({ "send.duplicate-tag": json(status, null) });
      await expect(outcome).rejects.toThrow(
        `record-fixtures: send.duplicate-tag answered HTTP ${status}; nothing was written`,
      );
    },
  );

  it("stops when a step gets no answer, without the reason it failed for", async () => {
    const written: string[] = [];
    const failing: NudgeTransport = {
      request: () => Promise.reject(new Error("connect to a private host")),
    };
    await expect(
      runRecorder(env, TODAY, {
        transports: { main: failing, invalid: failing },
        write: (name) => written.push(name),
        out: () => undefined,
        err: () => undefined,
        pauseMs: 0,
      }),
    ).rejects.toThrow("record-fixtures: send.accepted got no response");
    expect(written).toEqual([]);
  });
});

describe("recordedSource", () => {
  it("says what a recorded fixture shows, and names nothing but the recorder and the day", () => {
    const source = recordedSource("2026-10-11");
    expect(source).toBe(
      "Recorded: the answer of Nudge to this request, by pnpm record-fixtures on 2026-10-11",
    );
    expect(source).toMatch(FIXTURE_SOURCE);
    expect(findServerReferences(source)).toEqual([]);
  });
});
