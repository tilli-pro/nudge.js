import { describe, expect, it } from "vitest";
import {
  assertScrubbed,
  OPTIONAL_RECORDINGS,
  placeholderId,
  RECORDABLE,
  readEnv,
  recordedSource,
  recordingPlan,
  scrubContextOf,
  scrubFixture,
  skippedRecordings,
  toExchange,
} from "../../scripts/record-fixtures.js";
import {
  FIXTURE_SOURCE,
  findHygieneViolations,
  findServerReferences,
  placeholderId as helperPlaceholderId,
  loadFixture,
} from "../helpers/fixtures.js";
import type {
  Exchange,
  RecorderEnv,
  ScrubContext,
} from "../../scripts/record-fixtures.js";
import type { NudgeRequestSpec } from "../../src/classify.js";
import type { Fixture } from "../helpers/fixtures.js";

const context: ScrubContext = {
  apiKey: "scrub-test-key",
  ref: "staging-ref",
  preference: "Staging category",
  email: "someone@example.net",
  phone: "+15559876543",
};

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
    });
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
  ])("refuses text that still holds %s", (what, text) => {
    expect(() => assertScrubbed(text, context)).toThrow(
      `record-fixtures: ${what} survived scrubbing`,
    );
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
    expect(RECORDABLE).toHaveLength(26);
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

  it("treats an optional variable that holds only blanks as not set", () => {
    const variables = {
      NUDGE_API_KEY: env.apiKey,
      NUDGE_BASE_URL: env.baseUrl,
      NUDGE_FIXTURE_EMAIL: env.email,
      NUDGE_FIXTURE_REF: env.ref,
      NUDGE_FIXTURE_PREFERENCE: env.preference,
    };
    const unset = { ...env, phone: "", otpRef: "", unsubscribedEmail: "" };
    const names = (run: RecorderEnv): readonly string[] =>
      recordingPlan(run, TODAY).map((planned) => planned.name);
    for (const blank of [" ", "\t", " \n "]) {
      expect(
        readEnv({
          ...variables,
          NUDGE_FIXTURE_PHONE: blank,
          NUDGE_FIXTURE_OTP_REF: blank,
          NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL: blank,
        }),
      ).toEqual(unset);
      // A run that is handed the blanks themselves plans and reports as one without them.
      const blanks = {
        ...env,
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
      for (const planned of recordingPlan({ ...env, phone: blank }, TODAY)) {
        const sent = JSON.stringify(planned.build(earlier).body ?? null);
        expect(sent, planned.name).not.toContain("toPhoneNumber");
      }
    }
    // A value with blanks around it is read without them.
    expect(
      readEnv({
        ...variables,
        NUDGE_FIXTURE_PHONE: ` ${env.phone} `,
        NUDGE_FIXTURE_OTP_REF: " staging-ref-otp\n",
        NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL: "\tgone@example.net",
      }),
    ).toEqual(env);
  });

  it("reads the five required variables and the three optional ones", () => {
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
        NUDGE_FIXTURE_PHONE: "",
        NUDGE_FIXTURE_OTP_REF: "",
        NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL: "",
      }),
    ).toThrow(
      "record-fixtures: set NUDGE_API_KEY, NUDGE_BASE_URL, NUDGE_FIXTURE_EMAIL, NUDGE_FIXTURE_REF, NUDGE_FIXTURE_PREFERENCE",
    );
  });

  it("scrubs with every value of the run, the optional ones included", () => {
    expect(scrubContextOf(env)).toEqual({
      ...context,
      otpRef: "staging-ref-otp",
      unsubscribedEmail: "gone@example.net",
    });
    const { otpRef: _otpRef, unsubscribedEmail: _gone, ...required } = env;
    expect(scrubContextOf(required)).toEqual({
      ...context,
      otpRef: "",
      unsubscribedEmail: "",
    });
    const { phone: _phone, ...noPhone } = env;
    expect(scrubContextOf(noPhone)).toEqual({
      ...context,
      phone: "",
      otpRef: "staging-ref-otp",
      unsubscribedEmail: "gone@example.net",
    });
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
    expect(skippedRecordings(env)).toEqual([]);
    expect(
      skippedRecordings({ phone, otpRef: "", unsubscribedEmail: "a@b.net" }),
    ).toEqual([["NUDGE_FIXTURE_OTP_REF", otpSteps]]);
    expect(skippedRecordings({ phone, otpRef: "staging-ref-otp" })).toEqual([
      ["NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL", ["send.all-unsubscribed"]],
    ]);
    // Without a number, the OTP steps wait for it whether or not their ref is set.
    for (const none of [undefined, ""]) {
      expect(
        skippedRecordings({
          phone: none,
          otpRef: "staging-ref-otp",
          unsubscribedEmail: "a@b.net",
        }),
      ).toEqual([["NUDGE_FIXTURE_PHONE", [...smsSends, ...otpSteps]]]);
    }
    // A step that waits for two variables names both, on one line.
    expect(skippedRecordings({})).toEqual([
      ["NUDGE_FIXTURE_PHONE", smsSends],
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
      const planned = recordingPlan(env, TODAY).find(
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
