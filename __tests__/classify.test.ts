import { describe, expect, it } from "vitest";
import {
  type ClassifyContext,
  classifyNoResponse,
  classifyResponse,
  isReplaySafe,
  type NudgeResponse,
  readFanOut,
  readField,
} from "../src/classify.js";
import {
  NudgeError,
  type NudgeErrorCode,
  type SendLeg,
} from "../src/errors.js";
import { channelFromCode } from "../src/wire.js";
import {
  FIXTURE_OUTCOMES,
  type Fixture,
  fixtureResponse,
  loadFixtures,
  placeholderId,
} from "./helpers/fixtures.js";

function response(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): NudgeResponse {
  return { status, headers: new Headers(headers), body };
}

function failure(
  operation: string,
  res: NudgeResponse,
  context?: ClassifyContext,
): NudgeError {
  const error = classifyResponse(operation, res, context);
  if (error === null) {
    throw new Error(`expected a failure for ${operation} (HTTP ${res.status})`);
  }
  return error;
}

const OK_BODY = {
  HasErrors: false,
  Code: 200,
  NotificationLogId: placeholderId(2),
};

const POLICY_CODES = [138, 146, 147, 148, 149];
const SAFE: ClassifyContext = { replaySafe: true };

function flattened(code: number, text: string): Record<string, unknown> {
  return { HasErrors: true, Code: code, Error: text };
}

function envelope(errCode: number, text: string): Record<string, unknown> {
  return {
    code: 400,
    errCode,
    errors: [text],
    hasErrors: true,
    errorGuid: placeholderId(1),
  };
}

describe("readField", () => {
  it("reads keys ignoring case", () => {
    expect(readField({ ErrCode: 112 }, "errCode")).toBe(112);
    expect(readField({ errcode: 112 }, "ERRCODE")).toBe(112);
    expect(readField({ errCode: 112 }, "ErrCode")).toBe(112);
  });

  it("takes the first matching key", () => {
    expect(readField({ Error: "first", error: "second" }, "error")).toBe(
      "first",
    );
    expect(readField({ other: 1, error: "second", Error: "x" }, "ERROR")).toBe(
      "second",
    );
  });

  it("reads nothing from arrays, null and text", () => {
    for (const body of [[], [{ error: "x" }], null, undefined, "error", 5]) {
      expect(readField(body, "error")).toBeUndefined();
    }
    expect(readField({ other: 1 }, "error")).toBeUndefined();
  });
});

describe("classifyResponse", () => {
  it("never throws, whatever the body", () => {
    const bodies: unknown[] = [
      undefined,
      null,
      0,
      "",
      "text",
      [],
      [1],
      {},
      { errors: 5 },
      { errors: [] },
      { errors: { a: 1 } },
      { errCode: "x" },
      { errCode: 1.5 },
      { hasErrors: "true" },
      { hasErrors: true, code: "500" },
      Object.create(null),
    ];
    for (const operation of ["send", "preferences.get", "stats.list"]) {
      for (const status of [100, 200, 302, 400, 429, 500]) {
        for (const body of bodies) {
          expect(() =>
            classifyResponse(operation, response(status, body)),
          ).not.toThrow();
        }
      }
    }
  });
});

describe("2xx", () => {
  it("succeeds on a clean flattened send body", () => {
    expect(classifyResponse("send", response(200, OK_BODY))).toBeNull();
  });

  it("succeeds on an envelope with hasErrors false", () => {
    const body = {
      data: { pageData: [], totalCount: 0, errors: 0 },
      code: 200,
      errCode: 0,
      errors: [],
      hasErrors: false,
      errorGuid: null,
    };
    expect(classifyResponse("stats.list", response(200, body))).toBeNull();
  });

  it("succeeds on an array for preferences.get and preferences.history", () => {
    expect(classifyResponse("preferences.get", response(200, []))).toBeNull();
    expect(
      classifyResponse("preferences.history", response(200, [{}])),
    ).toBeNull();
  });

  it("answers server when the body is not the kind the operation reads", () => {
    const cases: [string, unknown][] = [
      ["send", "accepted"],
      ["send", null],
      ["send", []],
      ["stats.list", []],
      ["preferences.get", {}],
      ["preferences.history", {}],
    ];
    for (const [operation, body] of cases) {
      const error = failure(operation, response(200, body));
      expect(error.code).toBe("server");
      expect(error.status).toBe(200);
      expect(error.transient).toBe(true);
      expect(error.retryable).toBe(operation !== "send");
    }
  });

  it("answers server for hasErrors with code 500 or more", () => {
    const filter = failure(
      "send",
      response(200, {
        code: 500,
        errCode: 0,
        errors: ["Server error. Please try again later."],
        hasErrors: true,
        errorGuid: placeholderId(1),
      }),
      SAFE,
    );
    expect(filter.code).toBe("server");
    expect(filter.status).toBe(200);
    expect(filter.nudgeErrCode).toBeNull();
    expect(filter.serverMessage).toBe("Server error. Please try again later.");
    expect(filter.retryable).toBe(true);

    const flat = failure("send", response(200, { HasErrors: true, Code: 503 }));
    expect(flat.code).toBe("server");
    expect(flat.serverMessage).toBeNull();
  });

  it("goes to Nudge's code for hasErrors below 500", () => {
    const byCode = failure(
      "send",
      response(200, envelope(138, "unsubscribed")),
    );
    expect(byCode.code).toBe("rejected");
    expect(byCode.status).toBe(200);
    expect(byCode.nudgeErrCode).toBe(138);

    const byText = failure(
      "send",
      response(200, flattened(400, "Nudge is not active")),
    );
    expect(byText.code).toBe("not-found");

    const neither = failure(
      "send",
      response(200, { HasErrors: true, Code: 400 }),
    );
    expect(neither.code).toBe("invalid");
    expect(neither.status).toBe(200);
  });

  it("rejects a send whose Errors map has an entry", () => {
    const first = placeholderId(1);
    const second = placeholderId(2);
    const error = failure(
      "send",
      response(200, {
        ...OK_BODY,
        NotificationLogId: `${first},${second}`,
        Errors: { [first]: "Mailbox unavailable", [second]: "Other" },
      }),
    );
    expect(error.code).toBe("rejected");
    expect(error.status).toBe(200);
    expect(error.notificationLogId).toBe(first);
    expect(error.serverMessage).toBe("Mailbox unavailable");
    expect(error.nudgeErrCode).toBeNull();
    expect(error.retryable).toBe(false);

    const noText = failure(
      "send",
      response(200, { ...OK_BODY, Errors: { [first]: 3 } }),
    );
    expect(noText.notificationLogId).toBe(first);
    expect(noText.serverMessage).toBeNull();
  });

  it("ignores an empty or null Errors map", () => {
    for (const errors of [{}, null, [], undefined]) {
      expect(
        classifyResponse("send", response(200, { ...OK_BODY, Errors: errors })),
      ).toBeNull();
    }
  });

  it("reads an Errors map only for send", () => {
    const body = {
      data: { id: placeholderId(1), mergeTags: null },
      code: 200,
      errCode: 0,
      errors: { [placeholderId(1)]: "not a send" },
      hasErrors: false,
      errorGuid: null,
    };
    expect(classifyResponse("stats.details", response(200, body))).toBeNull();
  });
});

describe("status", () => {
  it.each([401, 403, 498, 499])(
    "answers unauthorized for %i whatever the body",
    (status) => {
      const error = failure("send", response(status, envelope(137, "x")));
      expect(error.code).toBe("unauthorized");
      expect(error.status).toBe(status);
      expect(error.nudgeErrCode).toBe(137);
      expect(error.retryable).toBe(false);
    },
  );

  it("answers conflict for 409", () => {
    const error = failure("send", response(409, null));
    expect(error.code).toBe("conflict");
    expect(error.status).toBe(409);
    expect(error.retryable).toBe(false);
  });

  it("answers rate-limited for 429 with Retry-After seconds", () => {
    const seconds = failure(
      "send",
      response(429, null, { "Retry-After": "30" }),
    );
    expect(seconds.code).toBe("rate-limited");
    expect(seconds.status).toBe(429);
    expect(seconds.retryAfterSeconds).toBe(30);
    expect(seconds.retryable).toBe(true);

    const date = failure(
      "send",
      response(429, null, { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" }),
    );
    expect(date.code).toBe("rate-limited");
    expect(date.retryAfterSeconds).toBeNull();

    const absent = failure("send", response(429, null));
    expect(absent.retryAfterSeconds).toBeNull();
  });

  it("keeps Retry-After only for rate-limited errors", () => {
    const server = failure(
      "send",
      response(503, null, { "retry-after": "30" }),
    );
    expect(server.code).toBe("server");
    expect(server.retryAfterSeconds).toBeNull();

    const byText = failure(
      "send",
      response(400, flattened(400, "Rate limit exceeded (1 per 60 min)."), {
        "retry-after": "5",
      }),
    );
    expect(byText.code).toBe("rate-limited");
    expect(byText.retryAfterSeconds).toBe(5);
  });

  it("answers server for 5xx", () => {
    const error = failure("send", response(502, "Bad Gateway"), SAFE);
    expect(error.code).toBe("server");
    expect(error.status).toBe(502);
    expect(error.serverMessage).toBe("Bad Gateway");
    expect(error.retryable).toBe(true);
  });

  it("classifies a 5xx send by its fixed text first", () => {
    const balance = failure(
      "send",
      response(500, flattened(500, "Not Enough Balance")),
    );
    expect(balance.code).toBe("invalid");
    expect(balance.status).toBe(500);
    expect(balance.retryable).toBe(false);

    const listed = failure(
      "send",
      response(
        500,
        flattened(500, "Email: recipient-1@example.com is not whitelisted."),
      ),
    );
    expect(listed.code).toBe("unauthorized");
  });

  it("reads the fixed texts on a 5xx of every operation", () => {
    const flat = failure(
      "stats.list",
      response(500, flattened(500, "Not Enough Balance")),
    );
    expect(flat.code).toBe("invalid");
    const listed = failure(
      "preferences.update",
      response(500, { ...envelope(0, "Nudge not found"), code: 500 }),
    );
    expect(listed.code).toBe("not-found");
    expect(listed.status).toBe(500);
  });

  it.each([
    "Not Enough Balance",
    "Notification is not allowed for this country code +1555",
    "These merge tags are required : fixtureTag",
    "Missing merge tags: fixtureTag",
  ])("answers invalid, not server, for a 5xx that says %s", (text) => {
    for (const operation of ["send", "stats.list"]) {
      const error = failure(
        operation,
        response(500, flattened(500, text)),
        SAFE,
      );
      expect(error.code).toBe("invalid");
      expect(error.status).toBe(500);
      expect(error.retryable).toBe(false);
    }
  });

  it("matches the fixed texts of a 5xx exactly", () => {
    for (const text of [
      "Not Enough Balance now",
      "not enough balance",
      "The error: These merge tags are required : fixtureTag",
      "missing merge tags: fixtureTag",
    ]) {
      expect(failure("send", response(500, flattened(500, text))).code).toBe(
        "server",
      );
    }
  });

  it("ignores an errCode in a 5xx body", () => {
    const error = failure("stats.list", response(500, envelope(137, "x")));
    expect(error.code).toBe("server");
    expect(error.nudgeErrCode).toBe(137);
  });

  it("answers invalid for 413 whatever the body", () => {
    for (const body of [
      "<html>Request Entity Too Large</html>",
      null,
      { code: 500, hasErrors: true },
      { hasErrors: false },
    ]) {
      const error = failure("send", response(413, body));
      expect(error.code).toBe("invalid");
      expect(error.status).toBe(413);
      expect(error.retryable).toBe(false);
    }
  });

  it("answers server for another 4xx whose body says code 500 or more", () => {
    const error = failure(
      "stats.details",
      response(400, {
        data: null,
        code: 500,
        errCode: 0,
        errors: ["Unable to retrieve the notification body."],
        hasErrors: true,
        errorGuid: placeholderId(1),
      }),
    );
    expect(error.code).toBe("server");
    expect(error.status).toBe(400);
    expect(error.retryable).toBe(true);
    expect(
      failure("send", response(400, { HasErrors: true, Code: 503 })).code,
    ).toBe("server");
    expect(
      failure("send", response(400, { HasErrors: true, Code: "500" })).code,
    ).toBe("invalid");
  });

  it("answers server for another 4xx that looks like a success", () => {
    const empty = {
      data: null,
      code: 200,
      errCode: 0,
      errors: [],
      hasErrors: false,
      errorGuid: null,
    };
    const error = failure("stats.details", response(400, empty));
    expect(error.code).toBe("server");
    expect(error.status).toBe(400);
    expect(error.nudgeErrCode).toBeNull();
    expect(error.serverMessage).toBeNull();
    expect(error.retryable).toBe(true);
    expect(failure("send", response(404, { HasErrors: false })).code).toBe(
      "server",
    );
  });

  it("keeps another 4xx invalid when it names a code or a text, or says nothing of errors", () => {
    const cases: unknown[] = [
      { hasErrors: false, errCode: 1006 },
      { hasErrors: false, errors: ["some text"] },
      { HasErrors: false, Error: "some text" },
      { hasErrors: false, title: "Bad Request" },
      { hasErrors: true },
      { hasErrors: "false" },
      {},
      [],
      null,
      "hasErrors: false",
    ];
    for (const body of cases) {
      expect(failure("stats.details", response(400, body)).code).toBe(
        "invalid",
      );
    }
    expect(
      failure(
        "stats.details",
        response(400, { hasErrors: false, errCode: 137 }),
      ).code,
    ).toBe("not-found");
  });
});

describe("Nudge's code and texts", () => {
  const ERR_CODES: readonly [number, NudgeErrorCode][] = [
    [101, "unauthorized"],
    [102, "unauthorized"],
    [112, "not-found"],
    [113, "not-found"],
    [137, "not-found"],
    [139, "not-found"],
    [138, "rejected"],
    [146, "rejected"],
    [147, "rejected"],
    [148, "rejected"],
    [149, "rejected"],
    [143, "invalid"],
    [145, "invalid"],
    [150, "invalid"],
    [1006, "invalid"],
  ];

  it.each(ERR_CODES)("maps errCode %i to %s", (errCode, code) => {
    const error = failure(
      "stats.details",
      response(400, envelope(errCode, "x")),
    );
    expect(error.code).toBe(code);
    expect(error.status).toBe(400);
    expect(error.nudgeErrCode).toBe(errCode);
  });

  it("prefers the code to the text", () => {
    const error = failure(
      "send",
      response(400, {
        HasErrors: true,
        Code: 400,
        ErrCode: 102,
        Error: "Nudge is not active",
      }),
    );
    expect(error.code).toBe("unauthorized");
  });

  it("ignores errCode 0", () => {
    const zero = failure(
      "send",
      response(400, { ...flattened(400, "Nudge not found for x"), errCode: 0 }),
    );
    expect(zero.nudgeErrCode).toBeNull();
    expect(zero.code).toBe("not-found");

    for (const errCode of ["102", 1.5, null]) {
      const error = failure(
        "send",
        response(400, { ...flattened(400, "Not Enough Balance"), errCode }),
      );
      expect(error.nudgeErrCode).toBeNull();
      expect(error.code).toBe("invalid");
    }
  });

  const TEXTS: readonly [string, NudgeErrorCode][] = [
    ["API KEY not found or Invalid API KEY", "unauthorized"],
    ["Ip address 192.0.2.10 is not whitelisted", "unauthorized"],
    [
      "Nudge not found for the given nudgeExternalRef and channel.",
      "not-found",
    ],
    ["Nudge is not active", "not-found"],
    ["No active template found for TemplateId 7", "not-found"],
    [
      "Rate limit exceeded (1 per 60 min). Retry after 00:41:07.1234567.",
      "rate-limited",
    ],
    ["Not Enough Balance", "invalid"],
    ["Notification is not allowed for this country code +1555", "invalid"],
    ["These merge tags are required : fixtureTag", "invalid"],
    ["Missing merge tags: fixtureTag", "invalid"],
  ];

  it.each(TEXTS)("maps the text %s to %s", (text, code) => {
    const error = failure("send", response(400, flattened(400, text)));
    expect(error.code).toBe(code);
    expect(error.nudgeErrCode).toBeNull();
    expect(error.serverMessage).toBe(text);
  });

  it.each(TEXTS)("maps the text %s in an errors array to %s", (text, code) => {
    const error = failure(
      "stats.details",
      response(400, { ...envelope(0, text), errCode: 0 }),
    );
    expect(error.code).toBe(code);
    expect(error.serverMessage).toBe(text);
  });

  it("reads the text from Error, then errors joined by a comma, then title", () => {
    const joined = failure(
      "send",
      response(400, { errors: ["Nudge not found", "for this account"] }),
    );
    expect(joined.code).toBe("not-found");
    const split = failure(
      "send",
      response(400, { errors: ["Nudge is not active", "second"] }),
    );
    expect(split.code).toBe("invalid");
    const title = failure(
      "send",
      response(400, { title: "Nudge is not active" }),
    );
    expect(title.code).toBe("not-found");
    const errorFirst = failure(
      "send",
      response(400, {
        Error: "Not Enough Balance",
        errors: ["Nudge is not active"],
        title: "API KEY not found",
      }),
    );
    expect(errorFirst.code).toBe("invalid");
    const errorsBeforeTitle = failure(
      "send",
      response(400, {
        errors: ["Nudge is not active"],
        title: "API KEY not found",
      }),
    );
    expect(errorsBeforeTitle.code).toBe("not-found");
    const mapNotText = failure(
      "send",
      response(400, {
        errors: { field: ["Nudge is not active"] },
        title: "One or more validation errors occurred.",
      }),
    );
    expect(mapNotText.code).toBe("invalid");
  });

  it("never reads a text rule from a body that is a string", () => {
    const error = failure("send", response(400, "Nudge is not active"));
    expect(error.code).toBe("invalid");
    expect(error.serverMessage).toBe("Nudge is not active");
  });

  it("reads the texts in a 2xx body with hasErrors", () => {
    const error = failure(
      "preferences.update",
      response(200, { ...envelope(0, "Nudge not found"), code: 200 }),
    );
    expect(error.code).toBe("not-found");
    expect(error.status).toBe(200);
  });

  it("matches the fixed texts exactly and case-sensitively", () => {
    for (const text of [
      "nudge not found",
      "Nudge is not active.",
      "Nudge is not active now",
      "Not Enough Balance now",
      "rate limit exceeded",
      "api key not found",
      "no active template found for TemplateId 7",
      "Template: No active template found for TemplateId 7",
    ]) {
      expect(failure("send", response(400, flattened(400, text))).code).toBe(
        "invalid",
      );
    }
  });

  it("falls back to invalid", () => {
    expect(failure("send", response(404, null)).code).toBe("invalid");
    expect(failure("send", response(420, null)).code).toBe("invalid");
    const problem = failure(
      "send",
      response(
        400,
        {
          type: "https://tools.ietf.org/html/rfc9110#section-15.5.1",
          title: "One or more validation errors occurred.",
          status: 400,
          errors: {
            "$.channel": [
              "The JSON value could not be converted to the type of the field. Path: $.channel.",
            ],
          },
          traceId: "00-00000000000000000000000000000001-0000000000000001-00",
        },
        { "content-type": "application/problem+json; charset=utf-8" },
      ),
    );
    expect(problem.code).toBe("invalid");
    expect(problem.nudgeErrCode).toBeNull();
    // The text is the title: what a field's entry says is not written for a caller.
    expect(problem.serverMessage).toBe(
      "One or more validation errors occurred.",
    );
  });

  it("reads PascalCase and camelCase alike", () => {
    const pascal = failure(
      "stats.details",
      response(400, { HasErrors: true, Code: 400, ErrCode: 112 }),
    );
    const camel = failure(
      "stats.details",
      response(400, { hasErrors: true, code: 400, errCode: 112 }),
    );
    expect(pascal.code).toBe("not-found");
    expect(camel.code).toBe("not-found");
    expect(pascal.nudgeErrCode).toBe(112);
    expect(camel.nudgeErrCode).toBe(112);
  });
});

describe("serverMessage", () => {
  it("joins an errors array with a comma", () => {
    const error = failure(
      "stats.details",
      response(400, { errCode: 1006, errors: ["first", "second"] }),
    );
    expect(error.serverMessage).toBe("first,second");
  });

  it("prefers the Error text to an errors array", () => {
    const error = failure(
      "send",
      response(400, { Error: "the text", errors: ["ignored"] }),
    );
    expect(error.serverMessage).toBe("the text");
  });

  it("uses a problem title", () => {
    const error = failure(
      "send",
      response(400, { title: "One or more validation errors occurred." }),
    );
    expect(error.serverMessage).toBe("One or more validation errors occurred.");
  });

  it("skips an errors array that holds a non-string", () => {
    const error = failure(
      "send",
      response(400, { errors: ["a", 1], title: "The title" }),
    );
    expect(error.serverMessage).toBe("The title");
  });

  it("falls through to the title when errors joins to the empty string", () => {
    const error = failure(
      "send",
      response(400, { errors: [""], title: "Bad Request" }),
    );
    expect(error.serverMessage).toBe("Bad Request");
  });

  it("is null when the body says nothing", () => {
    for (const body of [
      null,
      "",
      {},
      [],
      { Error: "" },
      { errors: [] },
      { errors: [""] },
    ]) {
      expect(failure("send", response(400, body)).serverMessage).toBeNull();
    }
  });
});

describe("operations", () => {
  it("knows which operations a repeat is safe for", () => {
    for (const operation of [
      "stats.list",
      "stats.details",
      "preferences.get",
      "preferences.history",
      "preferences.link",
      "surveys.list",
    ]) {
      expect(isReplaySafe(operation), operation).toBe(true);
      expect(isReplaySafe(operation, { replaySafe: false }), operation).toBe(
        true,
      );
    }
    expect(isReplaySafe("send")).toBe(false);
    expect(isReplaySafe("send", {})).toBe(false);
    expect(isReplaySafe("send", { replaySafe: false })).toBe(false);
    expect(isReplaySafe("send", { replaySafe: true })).toBe(true);
    // A keyed OTP send replays the first session; a check is never repeatable.
    expect(isReplaySafe("otp.send")).toBe(false);
    expect(isReplaySafe("otp.send", { replaySafe: false })).toBe(false);
    expect(isReplaySafe("otp.send", { replaySafe: true })).toBe(true);
    expect(isReplaySafe("otp.verify")).toBe(false);
    expect(isReplaySafe("otp.verify", { replaySafe: true })).toBe(false);
    // An import can arm a waiting nudge, and a repeated launch can start a second run.
    for (const operation of ["batch.import", "batch.launch"]) {
      expect(isReplaySafe(operation), operation).toBe(false);
      expect(isReplaySafe(operation, { replaySafe: true }), operation).toBe(
        false,
      );
    }
    // A preference update is as safe as the way it names its recipient: the
    // client says which.
    expect(isReplaySafe("preferences.update")).toBe(false);
    expect(isReplaySafe("preferences.update", {})).toBe(false);
    expect(isReplaySafe("preferences.update", { replaySafe: false })).toBe(
      false,
    );
    expect(isReplaySafe("preferences.update", { replaySafe: true })).toBe(true);
  });

  const GROUP_ZERO = { recipientGroupId: 0, recipientIdWarning: null };
  const IMPORT_FAILURE = "Import Failure, please contact with our support";

  it("reads HTTP 420 of an import as invalid: Nudge refused the file", () => {
    for (const text of [
      "Line Number:2 Row columns count: 1 should match with header row columns count : 2. Row data fixture-row",
      "Line Number:2 The file with contact data is expected to have EmailAddress merge tag. Please check the file.",
      IMPORT_FAILURE,
    ]) {
      const error = failure(
        "batch.import",
        response(420, { ...envelope(0, text), data: GROUP_ZERO, code: 420 }),
      );
      expect(error.code, text).toBe("invalid");
      expect(error.status).toBe(420);
      expect(error.nudgeErrCode).toBeNull();
      expect(error.serverMessage).toBe(text);
      expect(error.transient).toBe(false);
      expect(error.retryable).toBe(false);
    }
    // Whatever the body is, or says its code is.
    for (const body of [null, "", { code: 500, hasErrors: true }]) {
      expect(failure("batch.import", response(420, body)).code).toBe("invalid");
    }
  });

  it("reads HTTP 500 of an import by its data: a record is a refused file, none is a fault", () => {
    const empty =
      "File contains empty columns. Please correct the csv file and try again";
    const refusedFile = failure(
      "batch.import",
      response(500, { ...envelope(0, empty), data: GROUP_ZERO, code: 500 }),
    );
    expect(refusedFile.code).toBe("invalid");
    expect(refusedFile.status).toBe(500);
    expect(refusedFile.serverMessage).toBe(empty);
    expect(refusedFile.retryable).toBe(false);

    const internal = "Internal Error. Please contact with our support";
    for (const body of [
      { ...envelope(0, internal), code: 500 },
      { ...envelope(0, internal), code: 500, data: null },
      { ...envelope(0, internal), code: 500, data: [] },
      { ...envelope(0, internal), code: 500, data: "fixture" },
      null,
    ]) {
      const fault = failure("batch.import", response(500, body));
      expect(fault.code).toBe("server");
      expect(fault.transient).toBe(true);
      expect(fault.retryable).toBe(false);
    }
    // Only HTTP 500: another 5xx is a fault whatever it carries.
    expect(
      failure("batch.import", response(502, { data: GROUP_ZERO })).code,
    ).toBe("server");
  });

  it("keeps both import rules to the import", () => {
    const body = {
      ...envelope(0, IMPORT_FAILURE),
      data: GROUP_ZERO,
      code: 500,
    };
    for (const operation of [
      "batch.launch",
      "stats.list",
      "custom.operation",
    ]) {
      expect(failure(operation, response(500, body)).code, operation).toBe(
        "server",
      );
    }
  });

  it("gives an import the general rules everywhere else", () => {
    const cases: [number, Record<string, unknown>, NudgeErrorCode][] = [
      [
        401,
        envelope(101, "API KEY not found or Invalid API KEY"),
        "unauthorized",
      ],
      [
        400,
        envelope(102, "Ip address 192.0.2.10 is not whitelisted"),
        "unauthorized",
      ],
      [400, envelope(112, "Nudges with IDs 2 not found"), "not-found"],
      [
        400,
        envelope(
          139,
          "Nudge not found for NudgeExternalRef 'x' and channel 'Email'.",
        ),
        "not-found",
      ],
      [
        400,
        { ...envelope(0, "Nudge not found"), data: GROUP_ZERO },
        "not-found",
      ],
      // An id the account does not have, in Nudge's three wordings.
      [
        400,
        { ...envelope(0, "Not authorized"), data: GROUP_ZERO },
        "not-found",
      ],
      [400, envelope(0, "incorrect nudge id"), "not-found"],
      [400, envelope(0, "Not authorized to import"), "invalid"],
      [400, envelope(0, "not authorized"), "invalid"],
      [400, envelope(0, "incorrect nudge ids"), "invalid"],
      [400, envelope(0, "Delimiter should be 1 character only"), "invalid"],
      [
        400,
        envelope(111, "Upload contact data in csv,txt,json format"),
        "invalid",
      ],
      [
        400,
        envelope(0, "File size exceeds the maximum allowed size of 200MB."),
        "invalid",
      ],
      [413, {}, "invalid"],
    ];
    for (const [status, body, code] of cases) {
      const error = failure("batch.import", response(status, body));
      expect(error.code, JSON.stringify(body)).toBe(code);
      expect(error.retryable).toBe(false);
    }
    const limited = failure("batch.import", response(429, null));
    expect(limited.code).toBe("rate-limited");
    expect(limited.retryable).toBe(true);
    // The two texts are an import's own: elsewhere they say nothing of a nudge.
    for (const text of ["Not authorized", "incorrect nudge id"]) {
      for (const operation of ["batch.launch", "send", "stats.list"]) {
        expect(
          failure(operation, response(400, envelope(0, text))).code,
          `${operation}: ${text}`,
        ).toBe("invalid");
      }
      // A code Nudge gives wins over the text, as everywhere.
      expect(
        failure("batch.import", response(400, envelope(111, text))).code,
      ).toBe("invalid");
      const unknown = failure("batch.import", response(400, envelope(0, text)));
      expect(unknown.nudgeErrCode).toBeNull();
      expect(unknown.serverMessage).toBe(text);
    }
    // Nudge can answer HTTP 200 around the envelope of a fault.
    const filtered = failure(
      "batch.import",
      response(200, {
        ...envelope(0, "Server error. Please try again later."),
        code: 500,
      }),
    );
    expect(filtered.code).toBe("server");
    expect(filtered.retryable).toBe(false);
    const created = {
      data: { recipientGroupId: 123, recipientIdWarning: null },
      code: 200,
      errCode: 0,
      errors: [],
      hasErrors: false,
      errorGuid: null,
    };
    expect(classifyResponse("batch.import", response(200, created))).toBeNull();
    // A success that made no group is not one.
    for (const data of [GROUP_ZERO, null, {}, { recipientGroupId: "123" }]) {
      const empty = failure(
        "batch.import",
        response(200, { ...created, data }),
      );
      expect(empty.code).toBe("server");
      expect(empty.status).toBe(200);
      expect(empty.retryable).toBe(false);
    }
    // Only an import answers a group.
    expect(
      classifyResponse(
        "batch.launch",
        response(200, { ...created, data: null }),
      ),
    ).toBeNull();
  });

  it("gives a launch the general rules: Nudge's code, then its text in errors", () => {
    const launched = {
      code: 200,
      errCode: 0,
      errors: [],
      hasErrors: false,
      errorGuid: null,
    };
    expect(
      classifyResponse("batch.launch", response(200, launched)),
    ).toBeNull();
    const cases: [number, Record<string, unknown>, NudgeErrorCode][] = [
      [
        401,
        envelope(101, "API KEY not found or Invalid API KEY"),
        "unauthorized",
      ],
      [
        400,
        envelope(
          139,
          "Nudge not found for the given nudgeExternalRef and channel.",
        ),
        "not-found",
      ],
      [
        400,
        envelope(
          112,
          "NudgeId mismatch. The provided nudgeId does not correspond to the nudgeExternalRef.",
        ),
        "not-found",
      ],
      [400, envelope(0, "Nudge not found"), "not-found"],
      [
        400,
        envelope(0, "RealTime Nudge cannot be Launched. Use Send API instead"),
        "invalid",
      ],
      [
        400,
        envelope(0, "ScheduledAt should be greater than current time"),
        "invalid",
      ],
      [400, envelope(0, "Invalid iana time zone id Fixture/Zone"), "invalid"],
      [400, envelope(135, "Channel not found"), "invalid"],
    ];
    for (const [status, body, code] of cases) {
      const error = failure("batch.launch", response(status, body));
      expect(error.code, JSON.stringify(body)).toBe(code);
      expect(error.retryable).toBe(false);
    }
    const broken = failure(
      "batch.launch",
      response(500, {
        ...envelope(0, "Internal Error. Please contact with our support"),
        code: 500,
      }),
      SAFE,
    );
    expect(broken.code).toBe("server");
    expect(broken.transient).toBe(true);
    expect(broken.retryable).toBe(false);
    expect(failure("batch.launch", response(429, null)).retryable).toBe(true);
    // A success is a record, not a list or a text.
    expect(failure("batch.launch", response(200, [])).code).toBe("server");
  });

  it("gives a survey query the general rules: a read with a record for a body", () => {
    const empty = {
      data: { pageData: [], totalCount: 0, errors: 0 },
      code: 200,
      errCode: 0,
      errors: [],
      hasErrors: false,
      errorGuid: null,
    };
    expect(classifyResponse("surveys.list", response(200, empty))).toBeNull();
    const cases: [number, unknown, NudgeErrorCode, boolean][] = [
      [
        401,
        envelope(101, "API KEY not found or Invalid API KEY"),
        "unauthorized",
        false,
      ],
      [400, envelope(0, "Fixture name is required."), "invalid", false],
      [415, null, "invalid", false],
      [429, null, "rate-limited", true],
      [500, null, "server", true],
      [
        200,
        { ...envelope(0, "Server error. Please try again later."), code: 500 },
        "server",
        true,
      ],
      [200, [], "server", true],
    ];
    for (const [status, body, code, retryable] of cases) {
      const error = failure("surveys.list", response(status, body));
      expect(error.code, JSON.stringify(body)).toBe(code);
      expect(error.retryable).toBe(retryable);
    }
  });

  it("gives otp.send the send rules, then asks for a session", () => {
    const session = { ...OK_BODY, OtpSessionId: 12345 };
    expect(classifyResponse("otp.send", response(200, session))).toBeNull();
    for (const value of [0, undefined, null, -1, 1.5, "12345", 2 ** 53]) {
      const error = failure(
        "otp.send",
        response(200, { ...OK_BODY, OtpSessionId: value }),
        SAFE,
      );
      expect(error.code, String(value)).toBe("server");
      expect(error.notificationLogId).toBeNull();
      expect(error.retryable).toBe(true);
    }
    // The send rules come first: no log id, an error text, a policy outcome.
    expect(
      failure("otp.send", response(200, { ...session, NotificationLogId: "" }))
        .code,
    ).toBe("rejected");
    const text = "Template does not contain required %OTP% tag.";
    const missingTag = failure(
      "otp.send",
      response(200, { HasErrors: false, Code: 200, NotificationLogId: text }),
    );
    expect(missingTag.code).toBe("invalid");
    expect(missingTag.serverMessage).toBe(text);
    // An answer can carry a session and a policy outcome together.
    const suppressed = failure(
      "otp.send",
      response(200, {
        ...session,
        HasErrors: true,
        ErrCode: 146,
        Error: "x",
      }),
    );
    expect(suppressed.code).toBe("rejected");
    expect(suppressed.notificationLogId).toBe(placeholderId(2));
    // A plain send needs no session.
    expect(classifyResponse("send", response(200, OK_BODY))).toBeNull();
  });

  it("gives send.direct the send rules and never a safe repeat", () => {
    expect(isReplaySafe("send.direct")).toBe(false);
    expect(isReplaySafe("send.direct", { replaySafe: true })).toBe(false);
    expect(classifyResponse("send.direct", response(200, OK_BODY))).toBeNull();
    // A direct SMS send answers a session of 0: no code was asked for.
    expect(
      classifyResponse(
        "send.direct",
        response(200, { ...OK_BODY, OtpSessionId: 0 }),
      ),
    ).toBeNull();
    // An empty log id on a success: nothing was queued.
    const nothing = failure(
      "send.direct",
      response(200, { HasErrors: false, Code: 200, NotificationLogId: "" }),
    );
    expect(nothing.code).toBe("rejected");
    // WhatsApp answers a policy outcome without the log it wrote.
    const blocked = failure(
      "send.direct",
      response(200, {
        HasErrors: true,
        Code: 200,
        ErrCode: 146,
        Error: "Failed due to Suppression",
        NotificationLogId: "",
      }),
    );
    expect(blocked.code).toBe("rejected");
    expect(blocked.nudgeErrCode).toBe(146);
    expect(blocked.notificationLogId).toBeNull();
    const broken = failure(
      "send.direct",
      response(500, flattened(500, "Internal error while sending SMS")),
      SAFE,
    );
    expect(broken.code).toBe("server");
    expect(broken.transient).toBe(true);
    expect(broken.retryable).toBe(false);
    const limited = failure("send.direct", response(429, null));
    expect(limited.code).toBe("rate-limited");
    expect(limited.retryable).toBe(true);
    const sender = failure(
      "send.direct",
      response(400, flattened(400, "SenderEmail is required.")),
    );
    expect(sender.code).toBe("invalid");
    // An unknown template is not-found on WhatsApp as on e-mail and SMS.
    for (const text of [
      "WhatsApp template 7 not found",
      "WhatsApp template 9007199254740991 not found",
      "No active template found for TemplateId 7",
    ]) {
      const template = failure(
        "send.direct",
        response(400, flattened(400, text)),
      );
      expect(template.code, text).toBe("not-found");
      expect(template.retryable).toBe(false);
      expect(template.serverMessage).toBe(text);
    }
    for (const text of [
      "WhatsApp template not accessible for this account",
      "WhatsApp template is not approved",
      "WhatsApp template has no body",
      "The WhatsApp template 7 not found",
      "WhatsApp template 7 not found here",
    ]) {
      expect(
        failure("send.direct", response(400, flattened(400, text))).code,
        text,
      ).toBe("invalid");
    }
  });

  it("gives otp.verify the general rules: every status is a 200", () => {
    const wrong = {
      HasErrors: false,
      Code: 200,
      Status: "Failed",
      Reason: "Not matched",
      RemainingAttempts: 4,
    };
    expect(classifyResponse("otp.verify", response(200, wrong))).toBeNull();
    expect(
      failure("otp.verify", response(400, flattened(400, "Invalid otp code")))
        .code,
    ).toBe("invalid");
    const broken = failure(
      "otp.verify",
      response(
        500,
        flattened(500, "Internal Error. Please contact with our support"),
      ),
      SAFE,
    );
    expect(broken.code).toBe("server");
    expect(broken.transient).toBe(true);
    expect(broken.retryable).toBe(false);
    const limited = failure("otp.verify", response(429, null));
    expect(limited.code).toBe("rate-limited");
    expect(limited.retryable).toBe(true);
  });

  it("gives an operation it does not know the general rules", () => {
    expect(isReplaySafe("custom.operation")).toBe(true);
    expect(isReplaySafe("custom.operation", { replaySafe: false })).toBe(false);
    expect(classifyResponse("custom.operation", response(200, {}))).toBeNull();
    expect(failure("custom.operation", response(200, [])).code).toBe("server");
    const broken = failure("custom.operation", response(500, null));
    expect(broken.code).toBe("server");
    expect(broken.retryable).toBe(true);
    // Not the send family: no log-id rule, no legs.
    expect(
      classifyResponse(
        "custom.operation",
        response(200, { NotificationLogId: "", Results: [{ channel: 9 }] }),
      ),
    ).toBeNull();
    for (const name of ["constructor", "toString", "__proto__"]) {
      expect(classifyResponse(name, response(200, {}))).toBeNull();
      expect(isReplaySafe(name)).toBe(true);
    }
  });

  it("sets retryable from the request for a send", () => {
    const body = flattened(
      500,
      "Internal Error. Please contact with our support",
    );
    expect(failure("send", response(500, body)).retryable).toBe(false);
    expect(
      failure("send", response(500, body), { replaySafe: false }).retryable,
    ).toBe(false);
    expect(failure("send", response(500, body), SAFE).retryable).toBe(true);
    for (const context of [undefined, SAFE, { replaySafe: false }]) {
      const limited = failure("send", response(429, null), context);
      expect(limited.code).toBe("rate-limited");
      expect(limited.retryable).toBe(true);
    }
    expect(failure("stats.list", response(500, body)).retryable).toBe(true);
  });
});

describe("retryAfterSeconds", () => {
  const limited = (wait: string): NudgeResponse =>
    response(
      429,
      flattened(
        429,
        `Rate limit exceeded (1 per 60 min). Retry after ${wait}.`,
      ),
    );

  it.each([
    ["00:41:07.1234567", 2468],
    ["00:41:07", 2467],
    ["00:41:07.0000000", 2467],
    ["00:00:00.0000001", 1],
    ["00:00:00", 0],
    ["00:00:30", 30],
    ["01:00:00", 3600],
    ["1.02:00:00", 93_600],
    ["1.02:03:04.5", 93_785],
  ])("reads the duration %s as %i seconds", (wait, seconds) => {
    const error = failure("send", limited(wait));
    expect(error.code).toBe("rate-limited");
    expect(error.retryAfterSeconds).toBe(seconds);
  });

  it.each([
    "",
    "2026-10-11T10:00:00Z",
    "41:07",
    "soon",
    "-00:00:05",
    "00:61",
    "00:41:07.12345678",
    "100:41:07",
  ])("leaves the wait %s null", (wait) => {
    const error = failure("send", limited(wait));
    expect(error.code).toBe("rate-limited");
    expect(error.retryAfterSeconds).toBeNull();
  });

  it("prefers the Retry-After header to the text", () => {
    const res = limited("00:41:07");
    const error = failure(
      "send",
      response(429, res.body, { "retry-after": "12" }),
    );
    expect(error.retryAfterSeconds).toBe(12);
  });

  it("reads the duration from an errors array too", () => {
    const error = failure(
      "send",
      response(
        429,
        envelope(0, "Rate limit exceeded (2 per 5 min). Retry after 00:01:00."),
      ),
    );
    expect(error.retryAfterSeconds).toBe(60);
  });

  it("reads no duration into an error that is not rate-limited", () => {
    const error = failure(
      "send",
      response(400, { ...envelope(137, "Retry after 00:01:00."), code: 400 }),
    );
    expect(error.code).toBe("not-found");
    expect(error.retryAfterSeconds).toBeNull();
  });
});

describe("send family: policy outcomes", () => {
  it.each(POLICY_CODES)(
    "carries the log id of a 2xx with ErrCode %i",
    (errCode) => {
      const error = failure(
        "send",
        response(200, {
          HasErrors: true,
          Code: 200,
          ErrCode: errCode,
          Error: "Failed due to Suppression",
          NotificationLogId: placeholderId(1),
        }),
        SAFE,
      );
      expect(error.code).toBe("rejected");
      expect(error.status).toBe(200);
      expect(error.nudgeErrCode).toBe(errCode);
      expect(error.notificationLogId).toBe(placeholderId(1));
      expect(error.serverMessage).toBe("Failed due to Suppression");
      expect(error.fanOut).toEqual([]);
      expect(error.retryable).toBe(false);
    },
  );

  it("leaves the id null when the field is not one GUID", () => {
    for (const id of [
      "",
      null,
      undefined,
      5,
      "not a guid",
      `${placeholderId(1)},${placeholderId(2)}`,
    ]) {
      const error = failure(
        "send",
        response(200, {
          HasErrors: true,
          Code: 200,
          ErrCode: 138,
          NotificationLogId: id,
        }),
      );
      expect(error.code).toBe("rejected");
      expect(error.notificationLogId).toBeNull();
    }
  });

  it("carries no id for another code, or outside the send family", () => {
    const other = failure(
      "send",
      response(200, {
        HasErrors: true,
        Code: 200,
        ErrCode: 115,
        NotificationLogId: placeholderId(1),
      }),
    );
    expect(other.code).toBe("invalid");
    expect(other.notificationLogId).toBeNull();
    const stats = failure(
      "stats.details",
      response(200, {
        hasErrors: true,
        code: 200,
        errCode: 138,
        notificationLogId: placeholderId(1),
      }),
    );
    expect(stats.code).toBe("rejected");
    expect(stats.notificationLogId).toBeNull();
  });
});

describe("send family: the log id of a 2xx", () => {
  const accepted = (id: unknown): NudgeResponse =>
    response(200, { HasErrors: false, Code: 200, NotificationLogId: id });

  it("succeeds on one GUID, in either case", () => {
    expect(classifyResponse("send", accepted(placeholderId(1)))).toBeNull();
    expect(
      classifyResponse(
        "send",
        accepted("0A1B2C3D-0000-4000-8000-00000000000F"),
      ),
    ).toBeNull();
  });

  it("rejects an empty id: nothing was queued", () => {
    for (const id of ["", " ", " , "]) {
      const error = failure("send", accepted(id), SAFE);
      expect(error.code).toBe("rejected");
      expect(error.status).toBe(200);
      expect(error.notificationLogId).toBeNull();
      expect(error.nudgeErrCode).toBeNull();
      expect(error.retryable).toBe(false);
    }
  });

  it("answers invalid, with the text, when the id holds an error text", () => {
    for (const text of [
      "Template does not contain required %OTP% tag.",
      "Notification is not allowed for this country code NO_COUNTRY, please check with nudge support team at (support@example.com).",
      `${placeholderId(1)}x`,
      `${placeholderId(1)}, and more`,
    ]) {
      const error = failure("send", accepted(text));
      expect(error.code).toBe("invalid");
      expect(error.status).toBe(200);
      expect(error.notificationLogId).toBeNull();
      expect(error.serverMessage).toBe(text);
    }
  });

  it("answers server for several GUIDs, null or no id", () => {
    const bodies: unknown[] = [
      { HasErrors: false, Code: 200 },
      { HasErrors: false, Code: 200, NotificationLogId: null },
      { HasErrors: false, Code: 200, NotificationLogId: 5 },
      {
        HasErrors: false,
        Code: 200,
        NotificationLogId: `${placeholderId(1)},${placeholderId(2)}`,
      },
      {
        HasErrors: false,
        Code: 200,
        NotificationLogId: `${placeholderId(1)}, ${placeholderId(2)},`,
      },
      {},
    ];
    for (const body of bodies) {
      const error = failure("send", response(200, body), SAFE);
      expect(error.code).toBe("server");
      expect(error.status).toBe(200);
      expect(error.notificationLogId).toBeNull();
      expect(error.serverMessage).toBeNull();
      expect(error.retryable).toBe(true);
    }
  });

  it("reads the Errors map before the id", () => {
    const first = placeholderId(1);
    const second = placeholderId(2);
    const error = failure(
      "send",
      response(200, {
        HasErrors: false,
        Code: 200,
        NotificationLogId: `${first},${second}`,
        Errors: { [second]: "Failed due to customer Unsubscribed." },
      }),
    );
    expect(error.code).toBe("rejected");
    expect(error.notificationLogId).toBe(second);
  });

  it("applies none of this outside the send family", () => {
    for (const operation of ["stats.details", "preferences.update"]) {
      expect(classifyResponse(operation, accepted(""))).toBeNull();
      expect(
        classifyResponse(operation, response(200, { hasErrors: false })),
      ).toBeNull();
    }
  });
});

describe("send family: a direct e-mail Nudge failed to send", () => {
  const FAMILY = ["send", "send.direct", "otp.send"];
  const failed = (rest: string): NudgeResponse =>
    response(500, flattened(500, `Failed to send email: ${rest}`));

  it.each(FAMILY)(
    "rejects %s with the log when the text names one: the address is suppressed",
    (operation) => {
      for (const id of [placeholderId(1), placeholderId(1).toUpperCase()]) {
        const error = failure(operation, failed(id), SAFE);
        expect(error.code).toBe("rejected");
        expect(error.status).toBe(500);
        expect(error.notificationLogId).toBe(id);
        expect(error.nudgeErrCode).toBeNull();
        expect(error.serverMessage).toBe(`Failed to send email: ${id}`);
        expect(error.transient).toBe(false);
        expect(error.retryable).toBe(false);
      }
    },
  );

  it.each([
    "Template does not contain required %OTP% tag.",
    "fixture reason that is not a log id",
    "Notification is not allowed for this country code NO_COUNTRY, please check with nudge support team at (support@example.com).",
    "",
    `${placeholderId(1)},${placeholderId(2)}`,
    `${placeholderId(1)} `,
    `log ${placeholderId(1)}`,
  ])("answers invalid for any other reason: %s", (rest) => {
    const error = failure("send.direct", failed(rest), SAFE);
    expect(error.code).toBe("invalid");
    expect(error.status).toBe(500);
    expect(error.notificationLogId).toBeNull();
    expect(error.retryable).toBe(false);
  });

  it("matches the start of the text exactly", () => {
    for (const text of [
      `failed to send email: ${placeholderId(1)}`,
      `Failed to send email:${placeholderId(1)}`,
      `x Failed to send email: ${placeholderId(1)}`,
      "Internal error while sending email",
    ]) {
      const error = failure("send.direct", response(500, flattened(500, text)));
      expect(error.code, text).toBe("server");
      expect(error.notificationLogId).toBeNull();
    }
  });

  it("reads the text from an errors array too", () => {
    const body = {
      ...envelope(0, `Failed to send email: ${placeholderId(1)}`),
      code: 500,
    };
    const error = failure("send.direct", response(500, body));
    expect(error.code).toBe("rejected");
    expect(error.notificationLogId).toBe(placeholderId(1));
  });

  it("applies only to a 5xx of the send family", () => {
    const text = `Failed to send email: ${placeholderId(1)}`;
    for (const operation of ["stats.list", "custom.operation"]) {
      const error = failure(operation, response(500, flattened(500, text)));
      expect(error.code, operation).toBe("server");
      expect(error.notificationLogId).toBeNull();
    }
    const refused = failure("send.direct", response(400, flattened(400, text)));
    expect(refused.code).toBe("invalid");
    expect(refused.notificationLogId).toBeNull();
  });

  it("keeps the legs an account rule added on the error", () => {
    const legs = [
      { channel: 0, notificationLogId: placeholderId(1), errCode: 0 },
      { channel: 1, notificationLogId: placeholderId(2), errCode: 0 },
    ];
    const error = failure(
      "send",
      response(500, {
        ...flattened(500, `Failed to send email: ${placeholderId(1)}`),
        Results: legs,
      }),
      { channel: "email" },
    );
    expect(error.code).toBe("rejected");
    expect(error.fanOut).toEqual([
      { channel: "sms", accepted: true, notificationLogId: placeholderId(2) },
    ]);
  });
});

describe("send family: legs", () => {
  const leg = (fields: Record<string, unknown>): Record<string, unknown> => ({
    channel: 1,
    errCode: 0,
    ...fields,
  });
  const own = { channel: 0, notificationLogId: placeholderId(1), errCode: 0 };
  const withLegs = (...legs: unknown[]): Record<string, unknown> => ({
    ...OK_BODY,
    NotificationLogId: placeholderId(1),
    Results: [own, ...legs],
  });
  const refused = (
    code: NudgeErrorCode,
    nudgeErrCode: number | null,
    notificationLogId: string | null = null,
  ): SendLeg => ({
    channel: "sms",
    accepted: false,
    code,
    nudgeErrCode,
    notificationLogId,
  });

  const TABLE: readonly [string, Record<string, unknown>, SendLeg][] = [
    [
      "errCode 0, no errors, one GUID",
      leg({ notificationLogId: placeholderId(2) }),
      { channel: "sms", accepted: true, notificationLogId: placeholderId(2) },
    ],
    [
      "errCode 0, errors null, one GUID",
      leg({ notificationLogId: placeholderId(2), errors: null }),
      { channel: "sms", accepted: true, notificationLogId: placeholderId(2) },
    ],
    ...POLICY_CODES.map(
      (errCode): [string, Record<string, unknown>, SendLeg] => [
        `policy code ${errCode} with its log`,
        leg({
          errCode,
          notificationLogId: placeholderId(2),
          errors: ["Failed due to Suppression"],
        }),
        refused("rejected", errCode, placeholderId(2)),
      ],
    ),
    [
      "a policy code without a GUID",
      leg({ errCode: 138, notificationLogId: "" }),
      refused("rejected", 138),
    ],
    [
      "errCode 0, no errors, empty id",
      leg({ notificationLogId: "" }),
      refused("rejected", null),
    ],
    ["errCode 0, no errors, no id", leg({}), refused("rejected", null)],
    [
      "errCode 0, no errors, null id",
      leg({ notificationLogId: null }),
      refused("rejected", null),
    ],
    [
      "errCode 0, no errors, a text in the id",
      leg({ notificationLogId: "Template render failed" }),
      refused("invalid", null),
    ],
    [
      "errCode 0, no errors, several ids",
      leg({ notificationLogId: `${placeholderId(2)},${placeholderId(3)}` }),
      refused("server", null),
    ],
    [
      "another errCode",
      leg({
        errCode: 115,
        errors: ["PhoneNumber merge tag is required for SMS."],
      }),
      refused("invalid", 115),
    ],
    [
      "an errCode the table knows",
      leg({
        errCode: 139,
        errors: ["Nudge not found for the given nudgeExternalRef and channel."],
      }),
      refused("not-found", 139),
    ],
    [
      "the errCode before the text",
      leg({ errCode: 102, errors: ["Nudge is not active"] }),
      refused("unauthorized", 102),
    ],
    [
      "errCode 0 with a text the table knows",
      leg({
        errors: ["Rate limit exceeded (1 per 60 min). Retry after 00:41:07."],
      }),
      refused("rate-limited", null),
    ],
    [
      "errCode 0 with another text",
      leg({ errors: ["IdempotencyKey exceeds 200 characters."] }),
      refused("invalid", null),
    ],
    [
      "errCode 0 with errors and a log",
      leg({
        errors: ["Not Enough Balance"],
        notificationLogId: placeholderId(2),
      }),
      refused("invalid", null, placeholderId(2)),
    ],
    [
      "only the first of the errors",
      leg({ errors: ["some text", "Nudge is not active"] }),
      refused("invalid", null),
    ],
    [
      "the first of the errors, not the errors joined",
      leg({ errors: ["Nudge is not active", "some text"] }),
      refused("not-found", null),
    ],
    [
      "errors that hold no text",
      leg({ errors: [], notificationLogId: placeholderId(2) }),
      refused("invalid", null, placeholderId(2)),
    ],
    [
      "PascalCase keys",
      { Channel: 1, ErrCode: 139, Errors: ["x"], NotificationLogId: null },
      refused("not-found", 139),
    ],
  ];

  it.each(TABLE)("reads a leg: %s", (_name, wire, expected) => {
    expect(readFanOut(withLegs(wire), "email")).toEqual([expected]);
  });

  it("names the five channels as the wire maps do", () => {
    for (const code of [0, 1, 2, 3, 4]) {
      const legs = readFanOut({
        Results: [{ channel: code, errCode: 0, notificationLogId: "" }],
      });
      expect(legs).toEqual([]);
      const kept = readFanOut(
        { Results: [{ channel: code, errCode: 0, notificationLogId: "" }] },
        code === 0 ? "sms" : "email",
      );
      expect(kept?.[0]?.channel).toBe(channelFromCode(code));
    }
  });

  it("reads no legs from a body without a Results array", () => {
    for (const body of [
      OK_BODY,
      { ...OK_BODY, Results: null },
      { ...OK_BODY, Results: {} },
      { ...OK_BODY, Results: "none" },
      { ...OK_BODY, Results: [] },
      null,
      [],
      "text",
    ]) {
      expect(readFanOut(body, "email")).toEqual([]);
    }
  });

  it("drops the leg of the requested channel", () => {
    const sms = leg({ notificationLogId: placeholderId(2) });
    const ivr = leg({ channel: 4, errCode: 134, errors: ["x"] });
    const body = withLegs(sms, ivr);
    expect(readFanOut(body, "email")).toHaveLength(2);
    expect(readFanOut(body, "sms")?.map((l) => l.channel)).toEqual([
      "email",
      "ivr",
    ]);
    // Without the requested channel the first leg is the caller's own.
    expect(readFanOut(body)?.map((l) => l.channel)).toEqual(["sms", "ivr"]);
    // A channel that has no leg drops nothing.
    expect(readFanOut(body, "whatsapp")).toHaveLength(3);
    // Only one leg is the caller's.
    const twice = { Results: [own, own, sms] };
    expect(readFanOut(twice, "email")?.map((l) => l.channel)).toEqual([
      "email",
      "sms",
    ]);
  });

  it("cannot read a leg whose channel is not 0 to 4, or that is no record", () => {
    for (const bad of [
      leg({ channel: 5 }),
      leg({ channel: 7 }),
      leg({ channel: -1 }),
      leg({ channel: "1" }),
      leg({ channel: 1.5 }),
      { errCode: 0 },
      null,
      "leg",
      [],
    ]) {
      expect(readFanOut(withLegs(bad), "email")).toBeUndefined();
    }
  });

  it("answers server for the whole response when a leg cannot be read", () => {
    const sent = leg({ notificationLogId: placeholderId(2) });
    const body = withLegs(sent, leg({ channel: 6, errCode: 139 }));
    for (const status of [200, 400, 429, 500]) {
      const error = failure("send", response(status, body), {
        replaySafe: true,
        channel: "email",
      });
      expect(error.code).toBe("server");
      expect(error.status).toBe(status);
      // The legs that could be read are kept, so an accepted one still
      // forbids a retry.
      expect(error.fanOut).toEqual([
        { channel: "sms", accepted: true, notificationLogId: placeholderId(2) },
      ]);
      expect(error.retryable).toBe(false);
    }
    const none = failure("send", response(200, withLegs(leg({ channel: 6 }))), {
      replaySafe: true,
      channel: "email",
    });
    expect(none.code).toBe("server");
    expect(none.fanOut).toEqual([]);
    expect(none.retryable).toBe(true);
  });

  it("leaves a success with legs to the reader", () => {
    expect(
      classifyResponse(
        "send",
        response(
          200,
          withLegs(
            leg({
              errCode: 115,
              errors: ["PhoneNumber merge tag is required for SMS."],
            }),
          ),
        ),
        { channel: "email" },
      ),
    ).toBeNull();
  });

  it("puts the added legs on an error at any status", () => {
    const sent = leg({ notificationLogId: placeholderId(2) });
    const accepted: SendLeg = {
      channel: "sms",
      accepted: true,
      notificationLogId: placeholderId(2),
    };
    const cases: [number, Record<string, unknown>, NudgeErrorCode][] = [
      [
        200,
        {
          HasErrors: true,
          Code: 200,
          ErrCode: 138,
          Error: "Failed due to customer Unsubscribed.",
          NotificationLogId: placeholderId(1),
        },
        "rejected",
      ],
      [
        400,
        {
          HasErrors: true,
          Code: 400,
          ErrCode: 139,
          Error: "Nudge not found for the given nudgeExternalRef and channel.",
          NotificationLogId: null,
        },
        "not-found",
      ],
      [
        429,
        {
          HasErrors: true,
          Code: 429,
          Error: "Rate limit exceeded (1 per 60 min). Retry after 00:41:07.",
        },
        "rate-limited",
      ],
      [
        500,
        {
          HasErrors: true,
          Code: 500,
          Error: "Failed to create an real time sms. Message: x",
        },
        "server",
      ],
      [401, { HasErrors: true, Code: 400, ErrCode: 101 }, "unauthorized"],
    ];
    for (const [status, envelopeBody, code] of cases) {
      const failed = { channel: 0, errCode: 139, errors: ["x"] };
      const error = failure(
        "send",
        response(status, { ...envelopeBody, Results: [failed, sent] }),
        { replaySafe: true, channel: "email" },
      );
      expect(error.code).toBe(code);
      expect(error.status).toBe(status);
      expect(error.fanOut).toEqual([accepted]);
      // The added channel was sent: a repeat would send it again.
      expect(error.retryable).toBe(false);
      expect(error.transient).toBe(
        code === "rate-limited" || code === "server",
      );
    }
  });

  it("stays retryable when no added leg was accepted", () => {
    const failedLeg = leg({ errCode: 115, errors: ["x"] });
    const body = {
      HasErrors: true,
      Code: 429,
      Error: "Rate limit exceeded (1 per 60 min). Retry after 00:41:07.",
      Results: [
        { channel: 0, errCode: 0, errors: ["Rate limit exceeded"] },
        failedLeg,
      ],
    };
    const error = failure("send", response(429, body), { channel: "email" });
    expect(error.fanOut).toEqual([refused("invalid", 115)]);
    expect(error.retryable).toBe(true);
    expect(error.retryAfterSeconds).toBe(2467);
  });

  it("reads no legs outside the send family", () => {
    const error = failure(
      "stats.details",
      response(400, { ...envelope(137, "x"), Results: [own, { channel: 9 }] }),
    );
    expect(error.code).toBe("not-found");
    expect(error.fanOut).toEqual([]);
  });

  it("reads the Results of the two fan-out fixtures", () => {
    const fixtures = loadFixtures();
    const bodyOf = (name: string): unknown =>
      fixtures.find((fixture) => fixture.name === name)?.response.body;
    expect(readFanOut(bodyOf("send.fanout-accepted"), "email")).toEqual([
      refused("invalid", 115),
    ]);
    const rejected = failure(
      "send",
      response(200, bodyOf("send.fanout-rejected")),
      { replaySafe: true, channel: "email" },
    );
    expect(rejected.fanOut).toEqual([
      { channel: "sms", accepted: true, notificationLogId: placeholderId(2) },
    ]);
    expect(rejected.retryable).toBe(false);
  });
});

describe("send.multi", () => {
  const NOT_FOUND =
    "Nudge not found for the given nudgeExternalRef and channel.";
  const WAIT = "Rate limit exceeded (1 per 60 min). Retry after 00:41:07.";
  const sent = (channel: number, n: number): Record<string, unknown> => ({
    channel,
    notificationLogId: placeholderId(n),
    errCode: 0,
  });
  const blocked = (channel: number, n: number, errCode = 138) => ({
    channel,
    notificationLogId: placeholderId(n),
    errCode,
    errors: ["Failed due to customer Unsubscribed."],
  });
  const missing = (channel: number) => ({
    channel,
    errCode: 139,
    errors: [NOT_FOUND],
  });
  const codeless = (channel: number, text: string) => ({
    channel,
    errCode: 0,
    errors: [text],
  });
  const aggregate = (status: number, ...results: unknown[]): NudgeResponse =>
    response(status, {
      HasErrors: false,
      Code: status,
      NotificationLogId: null,
      NudgeExternalRef: "fixture-ref",
      Results: results,
    });
  const EMAIL_SMS: ClassifyContext = { channels: ["email", "sms"] };
  const refused = (
    channel: SendLeg["channel"],
    code: NudgeErrorCode,
    nudgeErrCode: number | null = null,
    notificationLogId: string | null = null,
  ): SendLeg => ({
    channel,
    accepted: false,
    code,
    nudgeErrCode,
    notificationLogId,
  });

  it("is never safe to repeat: a key covers only some legs", () => {
    expect(isReplaySafe("send.multi")).toBe(false);
    expect(isReplaySafe("send.multi", { replaySafe: true })).toBe(false);
  });

  it("leaves an answer with an accepted leg to the reader, at any status", () => {
    for (const status of [200, 400, 500]) {
      expect(
        classifyResponse(
          "send.multi",
          aggregate(status, sent(0, 1), sent(1, 2)),
          EMAIL_SMS,
        ),
      ).toBeNull();
      expect(
        classifyResponse(
          "send.multi",
          aggregate(status, missing(0), sent(1, 2)),
          EMAIL_SMS,
        ),
      ).toBeNull();
    }
    // A channel with no leg is not a reason to hide the one that was sent.
    expect(
      classifyResponse("send.multi", aggregate(200, sent(0, 1)), EMAIL_SMS),
    ).toBeNull();
  });

  it("ignores the envelope's flags when the body has Results", () => {
    const loud = response(200, {
      HasErrors: true,
      Code: 500,
      ErrCode: 139,
      Error: NOT_FOUND,
      NotificationLogId: "",
      Results: [sent(0, 1), sent(1, 2)],
    });
    expect(classifyResponse("send.multi", loud, EMAIL_SMS)).toBeNull();
    const quiet = failure(
      "send.multi",
      response(200, {
        HasErrors: true,
        Code: 200,
        ErrCode: 101,
        Error: "API KEY not found or Invalid API KEY",
        NotificationLogId: placeholderId(9),
        Results: [missing(0), missing(1)],
      }),
      EMAIL_SMS,
    );
    expect(quiet.code).toBe("not-found");
    expect(quiet.nudgeErrCode).toBe(139);
    expect(quiet.notificationLogId).toBeNull();
    expect(quiet.serverMessage).toBe(NOT_FOUND);
  });

  it("throws rejected, with every leg, when every leg is a policy outcome", () => {
    const error = failure(
      "send.multi",
      aggregate(200, blocked(0, 1), blocked(1, 2, 148)),
      EMAIL_SMS,
    );
    expect(error).toMatchObject({
      code: "rejected",
      operation: "send.multi",
      status: 200,
      nudgeErrCode: 138,
      notificationLogId: null,
      retryable: false,
      transient: false,
    });
    expect(error.fanOut).toEqual([
      refused("email", "rejected", 138, placeholderId(1)),
      refused("sms", "rejected", 148, placeholderId(2)),
    ]);
    expect(error.serverMessage).toBe("Failed due to customer Unsubscribed.");
  });

  it("takes the code of the first leg that is more than a policy outcome", () => {
    const cases: [unknown[], NudgeErrorCode, number | null, string][] = [
      [[missing(0), missing(1)], "not-found", 139, NOT_FOUND],
      [[blocked(0, 1), missing(1)], "not-found", 139, NOT_FOUND],
      [
        [codeless(0, "Not Enough Balance"), missing(1)],
        "invalid",
        null,
        "Not Enough Balance",
      ],
      [
        [blocked(0, 1), { channel: 1, errCode: 115, errors: ["a", "b"] }],
        "invalid",
        115,
        "a,b",
      ],
    ];
    for (const [legs, code, nudgeErrCode, text] of cases) {
      for (const status of [200, 400]) {
        const error = failure(
          "send.multi",
          aggregate(status, ...legs),
          EMAIL_SMS,
        );
        expect(error.code).toBe(code);
        expect(error.status).toBe(status);
        expect(error.nudgeErrCode).toBe(nudgeErrCode);
        expect(error.serverMessage).toBe(text);
        expect(error.fanOut).toHaveLength(2);
        expect(error.retryable).toBe(false);
      }
    }
  });

  it("reads a leg with errCode 0 and errors as a failure, and its wait", () => {
    const error = failure(
      "send.multi",
      aggregate(200, codeless(0, WAIT), codeless(1, "Not Enough Balance")),
      EMAIL_SMS,
    );
    expect(error.code).toBe("rate-limited");
    expect(error.status).toBe(200);
    expect(error.retryAfterSeconds).toBe(2467);
    expect(error.fanOut).toEqual([
      refused("email", "rate-limited"),
      refused("sms", "invalid"),
    ]);
    // Nudge carried out neither leg.
    expect(error.retryable).toBe(true);
    // The wait is that of the leg that gave the code, not of a later one.
    const later = failure(
      "send.multi",
      aggregate(200, codeless(0, "Not Enough Balance"), codeless(1, WAIT)),
      EMAIL_SMS,
    );
    expect(later.code).toBe("invalid");
    expect(later.retryAfterSeconds).toBeNull();
  });

  it("does not answer a wait while a leg is unknown: a repeat could send it again", () => {
    // No leg for SMS, none for IVR, and an IVR leg whose id is not one log.
    const answers: [NudgeResponse, ClassifyContext][] = [
      [aggregate(200, codeless(0, WAIT)), EMAIL_SMS],
      [
        aggregate(400, blocked(1, 1), codeless(0, WAIT)),
        { channels: ["sms", "email", "ivr"] },
      ],
      [
        aggregate(200, codeless(0, WAIT), {
          channel: 4,
          errCode: 0,
          notificationLogId: `${placeholderId(1)},${placeholderId(2)}`,
        }),
        { channels: ["email", "ivr"] },
      ],
    ];
    for (const [answer, context] of answers) {
      const error = failure("send.multi", answer, context);
      expect(error.code).toBe("server");
      expect(error.retryable).toBe(false);
      expect(error.retryAfterSeconds).toBeNull();
      expect(error.nudgeErrCode).toBeNull();
      expect(error.serverMessage).toBeNull();
      expect(error.fanOut).toContainEqual(refused("email", "rate-limited"));
    }
    // Every leg answered and none sent: the wait stands.
    const known = failure(
      "send.multi",
      aggregate(200, codeless(0, WAIT), missing(1)),
      EMAIL_SMS,
    );
    expect(known.code).toBe("rate-limited");
    expect(known.retryable).toBe(true);
    // A leg that is unknown does not hide a refusal that is no wait.
    const refusal = failure(
      "send.multi",
      aggregate(400, missing(0)),
      EMAIL_SMS,
    );
    expect(refusal.code).toBe("not-found");
  });

  it("reads a leg with errCode 0, no errors and no log id as nothing sent", () => {
    const error = failure(
      "send.multi",
      aggregate(
        200,
        { channel: 0, errCode: 0, notificationLogId: "" },
        { channel: 1, errCode: 0 },
      ),
      EMAIL_SMS,
    );
    expect(error.code).toBe("rejected");
    expect(error.nudgeErrCode).toBeNull();
    expect(error.fanOut).toEqual([
      refused("email", "rejected"),
      refused("sms", "rejected"),
    ]);
  });

  it("puts the legs on the error in request order, and makes up a missing one", () => {
    const error = failure("send.multi", aggregate(400, missing(1)), {
      channels: ["sms", "email", "ivr"],
    });
    expect(error.fanOut).toEqual([
      refused("sms", "not-found", 139),
      refused("email", "server"),
      refused("ivr", "server"),
    ]);
    expect(error.code).toBe("not-found");
    const swapped = failure(
      "send.multi",
      aggregate(400, missing(1), blocked(0, 1)),
      EMAIL_SMS,
    );
    expect(swapped.fanOut.map((leg) => leg.channel)).toEqual(["email", "sms"]);
    // Nothing but made-up legs: the answer proves nothing.
    const empty = failure("send.multi", aggregate(200), EMAIL_SMS);
    expect(empty.code).toBe("server");
    expect(empty.fanOut).toEqual([
      refused("email", "server"),
      refused("sms", "server"),
    ]);
    expect(empty.retryable).toBe(false);
  });

  it("reads the legs as sent when it is not told the channels", () => {
    const error = failure("send.multi", aggregate(400, missing(4), missing(0)));
    expect(error.fanOut.map((leg) => leg.channel)).toEqual(["ivr", "email"]);
    expect(
      classifyResponse("send.multi", aggregate(200, sent(2, 1), missing(0))),
    ).toBeNull();
    expect(failure("send.multi", aggregate(200)).code).toBe("server");
  });

  it("answers server when a leg cannot be read or was not asked for, and keeps the rest", () => {
    const strays: unknown[] = [
      { channel: 6, errCode: 139 },
      null,
      sent(2, 3),
      sent(1, 3),
    ];
    for (const stray of strays) {
      for (const status of [200, 400]) {
        const error = failure(
          "send.multi",
          aggregate(status, missing(0), sent(1, 2), stray),
          EMAIL_SMS,
        );
        expect(error.code).toBe("server");
        expect(error.status).toBe(status);
        expect(error.fanOut).toContainEqual({
          channel: "sms",
          accepted: true,
          notificationLogId: placeholderId(2),
        });
        expect(error.retryable).toBe(false);
      }
    }
  });

  it("answers server for a 2xx without a Results array", () => {
    for (const body of [
      OK_BODY,
      { HasErrors: false, Code: 200, NotificationLogId: null },
      { ...OK_BODY, Results: null },
      { ...OK_BODY, Results: {} },
      {
        HasErrors: true,
        Code: 200,
        ErrCode: 138,
        Error: "Failed due to customer Unsubscribed.",
        NotificationLogId: placeholderId(1),
      },
      { hasErrors: true, code: 500, errors: ["Server error."] },
      null,
      [],
      "accepted",
    ]) {
      const error = failure("send.multi", response(200, body), EMAIL_SMS);
      expect(error.code).toBe("server");
      expect(error.fanOut).toEqual([]);
      expect(error.retryable).toBe(false);
    }
  });

  it("gives a refusal of the whole call the general rules", () => {
    const cases: [number, unknown, NudgeErrorCode, number | null][] = [
      [
        400,
        {
          HasErrors: true,
          Code: 400,
          ErrCode: 139,
          Error: "NudgeExternalRef is required when MultiChannel is specified.",
        },
        "not-found",
        139,
      ],
      [
        400,
        {
          HasErrors: true,
          Code: 400,
          ErrCode: 143,
          Error: "MultiChannel may not exceed 7 entries.",
        },
        "invalid",
        143,
      ],
      [
        400,
        {
          HasErrors: true,
          Code: 400,
          ErrCode: 108,
          Error: "ToEmailAddress is required",
        },
        "invalid",
        108,
      ],
      [
        400,
        {
          HasErrors: true,
          Code: 400,
          ErrCode: 109,
          Error: "ToPhoneNumber is required",
        },
        "invalid",
        109,
      ],
      [401, { HasErrors: true, Code: 400, ErrCode: 101 }, "unauthorized", 101],
      [
        400,
        envelope(102, "Ip address x is not whitelisted"),
        "unauthorized",
        102,
      ],
      [429, null, "rate-limited", null],
      [
        500,
        flattened(500, "Internal Error. Please contact with our support"),
        "server",
        null,
      ],
    ];
    for (const [status, body, code, nudgeErrCode] of cases) {
      const error = failure("send.multi", response(status, body), {
        ...EMAIL_SMS,
        replaySafe: true,
      });
      expect(error.code).toBe(code);
      expect(error.status).toBe(status);
      expect(error.nudgeErrCode).toBe(nudgeErrCode);
      expect(error.fanOut).toEqual([]);
      // Legs sent before a fault are lost with it: no repeat on a fault.
      expect(error.retryable).toBe(code === "rate-limited");
    }
  });

  it("reads the legs only for send.multi: a single send keeps its envelope", () => {
    const body = {
      HasErrors: false,
      Code: 200,
      NotificationLogId: null,
      Results: [sent(0, 1), sent(1, 2)],
    };
    expect(classifyResponse("send.multi", response(200, body))).toBeNull();
    expect(failure("send", response(200, body)).code).toBe("server");
  });
});

describe("the re-derived fixtures", () => {
  it("reads the wait of send.rate-limited-recipient", () => {
    const fixture = loadFixtures().find(
      (candidate) => candidate.name === "send.rate-limited-recipient",
    );
    if (fixture === undefined) throw new Error("no such fixture");
    const error = failure("send", fixtureResponse(fixture), SAFE);
    expect(error.retryAfterSeconds).toBe(2468);
    expect(error.retryable).toBe(true);
    expect(failure("send", fixtureResponse(fixture)).retryable).toBe(true);
  });
});

describe("stats.body", () => {
  const answer = (data: unknown) => ({
    data,
    code: 200,
    errCode: 0,
    errors: [],
    hasErrors: false,
    errorGuid: null,
  });

  it("answers not-found for the text Nudge returns in place of a body", () => {
    const error = failure("stats.body", response(200, answer("Invalid LogId")));
    expect(error).toMatchObject({
      code: "not-found",
      operation: "stats.body",
      status: 200,
      nudgeErrCode: null,
      serverMessage: "Invalid LogId",
      notificationLogId: null,
      retryable: false,
    });
  });

  it("accepts every other body, the empty one included", () => {
    for (const data of [
      "",
      "<p>Fixture body</p>",
      "invalid logid",
      " Invalid LogId",
    ]) {
      expect(
        classifyResponse("stats.body", response(200, answer(data))),
      ).toBeNull();
    }
  });

  it("reads that text for stats.body only", () => {
    for (const operation of ["stats.list", "stats.details", "send"]) {
      const error = classifyResponse(
        operation,
        response(200, { ...OK_BODY, ...answer("Invalid LogId") }),
      );
      expect(error, operation).toBeNull();
    }
  });

  it("answers server for an exception Nudge answers as a refusal", () => {
    const body = {
      data: null,
      code: 500,
      errCode: 0,
      errors: ["Unable to retrieve the notification body."],
      hasErrors: true,
      errorGuid: placeholderId(1),
    };
    const error = failure("stats.body", response(400, body));
    expect(error).toMatchObject({
      code: "server",
      status: 400,
      nudgeErrCode: null,
      serverMessage: "Unable to retrieve the notification body.",
      retryable: true,
    });
  });

  it("is a read: always safe to repeat", () => {
    expect(isReplaySafe("stats.body")).toBe(true);
    expect(isReplaySafe("stats.body", { replaySafe: false })).toBe(true);
    expect(failure("stats.body", response(500, null)).retryable).toBe(true);
  });
});

describe("preferences.link", () => {
  const refusal = (text: string) => ({
    code: 400,
    errCode: 0,
    errors: [text],
    hasErrors: true,
    errorGuid: placeholderId(1),
  });

  it("answers server for the text Nudge gives a fault it caught", () => {
    const error = failure(
      "preferences.link",
      response(400, refusal("Something went wrong.")),
    );
    expect(error).toMatchObject({
      code: "server",
      status: 400,
      nudgeErrCode: null,
      serverMessage: "Something went wrong.",
      transient: true,
      retryable: true,
    });
  });

  it.each([
    "Either RecipientId or ParentRecipientId is required.",
    "Nudge Category not found",
    "RecipientType fixture-type not found.",
    "Preferences : fixture-unknown-category not found.",
    "Not a valid email address.; Too many preferences (max 500).",
    // Only the whole text is the fault.
    "Something went wrong. Try again.",
    "something went wrong.",
  ])("answers invalid for the refusal %s", (text) => {
    const error = failure("preferences.link", response(400, refusal(text)));
    expect(error).toMatchObject({
      code: "invalid",
      status: 400,
      nudgeErrCode: null,
      serverMessage: text,
      retryable: false,
    });
  });

  it.each(["preferences.get", "preferences.history"])(
    "answers server for the same text on %s, a read that is safe to repeat",
    (operation) => {
      const error = failure(
        operation,
        response(400, refusal("Something went wrong.")),
      );
      expect(error).toMatchObject({
        code: "server",
        status: 400,
        nudgeErrCode: null,
        serverMessage: "Something went wrong.",
        transient: true,
        retryable: true,
      });
      expect(
        failure(operation, response(400, refusal("RecipientId is required")))
          .code,
      ).toBe("invalid");
    },
  );

  it("keeps the text rule to the link and the two lookups, and to HTTP 400", () => {
    const body = refusal("Something went wrong.");
    for (const operation of ["preferences.update", "stats.list"]) {
      expect(failure(operation, response(400, body)).code, operation).toBe(
        "invalid",
      );
    }
    expect(failure("preferences.link", response(422, body)).code).toBe(
      "invalid",
    );
    // The statuses with a rule of their own keep it.
    expect(failure("preferences.link", response(401, body)).code).toBe(
      "unauthorized",
    );
    expect(failure("preferences.link", response(429, body)).code).toBe(
      "rate-limited",
    );
  });

  it("classifies the other answers by the general rules", () => {
    const key = {
      code: 400,
      errCode: 101,
      errors: ["API KEY not found or Invalid API KEY"],
      hasErrors: true,
      errorGuid: placeholderId(1),
    };
    expect(failure("preferences.link", response(401, key))).toMatchObject({
      code: "unauthorized",
      nudgeErrCode: 101,
    });
    const filter = {
      code: 500,
      errCode: 0,
      errors: ["Server error. Please try again later."],
      hasErrors: true,
      errorGuid: placeholderId(1),
    };
    expect(failure("preferences.link", response(200, filter))).toMatchObject({
      code: "server",
      status: 200,
      retryable: true,
    });
    expect(failure("preferences.link", response(200, [])).code).toBe("server");
    expect(
      classifyResponse(
        "preferences.link",
        response(200, { data: {}, hasErrors: false }),
      ),
    ).toBeNull();
  });

  it("sets state a repeat cannot harm: always safe to repeat", () => {
    expect(isReplaySafe("preferences.link")).toBe(true);
    expect(isReplaySafe("preferences.link", { replaySafe: false })).toBe(true);
    expect(failure("preferences.link", response(500, null)).retryable).toBe(
      true,
    );
  });
});

describe("every fixture", () => {
  it("has an expected outcome, and every outcome a fixture", () => {
    const names = loadFixtures().map((fixture) => fixture.name);
    expect(names).toHaveLength(95);
    expect(names).toEqual(Object.keys(FIXTURE_OUTCOMES).sort());
  });

  it("holds none of the keys Nudge never emits", () => {
    for (const fixture of loadFixtures()) {
      const text = JSON.stringify(fixture.response.body);
      for (const key of ["Statuses", "PolicyReasons"]) {
        expect(text, fixture.name).not.toContain(`"${key}"`);
      }
      if (fixture.operation !== "send") continue;
      const { body } = fixture.response;
      for (const key of [
        "Errors",
        "OtpSessionId",
        "ExpiresAt",
        "NudgeExternalRef",
        "Results",
      ]) {
        expect(readField(body, key), `${fixture.name} ${key}`).not.toBeNull();
      }
    }
  });

  it.each(loadFixtures().map((f): [string, Fixture] => [f.name, f]))(
    "%s classifies as recorded in FIXTURE_OUTCOMES",
    (name, fixture) => {
      const outcome = FIXTURE_OUTCOMES[name];
      const error = classifyResponse(
        fixture.operation,
        fixtureResponse(fixture),
      );
      if (outcome === undefined) throw new Error(`no outcome for ${name}`);
      if (outcome.ok) {
        expect(error).toBeNull();
        return;
      }
      expect(error).toBeInstanceOf(NudgeError);
      expect({
        code: error?.code,
        status: error?.status,
        nudgeErrCode: error?.nudgeErrCode,
        notificationLogId: error?.notificationLogId,
      }).toEqual({
        code: outcome.code,
        status: outcome.status,
        nudgeErrCode: outcome.nudgeErrCode,
        notificationLogId: outcome.notificationLogId,
      });
    },
  );
});

describe("classifyNoResponse", () => {
  const fired = (): AbortSignal => {
    const controller = new AbortController();
    controller.abort();
    return controller.signal;
  };
  const idle = (): AbortSignal => new AbortController().signal;

  it("re-throws the caller's reason untouched", () => {
    const reason = new Error("stop");
    const controller = new AbortController();
    controller.abort(reason);
    const result = classifyNoResponse(
      "send",
      new Error("fetch failed"),
      controller.signal,
      idle(),
    );
    expect(result).toBe(reason);
  });

  it("tests the caller's signal before the timeout", () => {
    const reason = new Error("stop");
    const controller = new AbortController();
    controller.abort(reason);
    const result = classifyNoResponse(
      "send",
      new Error("aborted"),
      controller.signal,
      fired(),
    );
    expect(result).toBe(reason);
  });

  it("answers timeout when the timeout signal fired", () => {
    const cause = new Error("aborted");
    for (const callerSignal of [undefined, idle()]) {
      const result = classifyNoResponse(
        "stats.list",
        cause,
        callerSignal,
        fired(),
      );
      expect(result).toBeInstanceOf(NudgeError);
      const error = result as NudgeError;
      expect(error.code).toBe("timeout");
      expect(error.operation).toBe("stats.list");
      expect(error.status).toBeNull();
      expect(error.retryable).toBe(true);
      expect(error.cause).toBe(cause);
    }
  });

  it("marks no response to an unsafe request as not retryable", () => {
    const cause = new Error("aborted");
    const cases: [string, ClassifyContext | undefined, boolean][] = [
      ["send", undefined, false],
      ["send", { replaySafe: false }, false],
      ["send", { replaySafe: true }, true],
      ["stats.list", undefined, true],
      ["stats.list", { replaySafe: false }, true],
      ["preferences.update", undefined, false],
      ["preferences.update", { replaySafe: true }, true],
      ["otp.send", undefined, false],
      ["otp.send", { replaySafe: true }, true],
      ["otp.verify", undefined, false],
      ["otp.verify", { replaySafe: true }, false],
      ["custom.operation", undefined, true],
      ["custom.operation", { replaySafe: false }, false],
    ];
    for (const [operation, context, retryable] of cases) {
      for (const timeoutSignal of [fired(), idle()]) {
        const error = classifyNoResponse(
          operation,
          cause,
          undefined,
          timeoutSignal,
          context,
        ) as NudgeError;
        expect(error.code).toBe(timeoutSignal.aborted ? "timeout" : "network");
        expect(error.transient).toBe(true);
        expect(error.retryable, operation).toBe(retryable);
      }
    }
  });

  it("passes a NudgeError thrown by the transport through unchanged", () => {
    const thrown = new NudgeError({
      code: "invalid",
      operation: "send",
      serverMessage: "the transport's own text",
    });
    for (const timeoutSignal of [fired(), idle()]) {
      expect(classifyNoResponse("send", thrown, idle(), timeoutSignal)).toBe(
        thrown,
      );
    }
    const copy = Object.create(null) as object;
    Object.defineProperty(copy, Symbol.for("@tilli.dev/nudge.js:NudgeError"), {
      value: true,
    });
    expect(classifyNoResponse("send", copy, undefined, idle())).toBe(copy);
  });

  it("still prefers the caller's reason to a NudgeError from the transport", () => {
    const reason = new Error("stop");
    const controller = new AbortController();
    controller.abort(reason);
    const thrown = new NudgeError({ code: "invalid", operation: "send" });
    expect(classifyNoResponse("send", thrown, controller.signal, idle())).toBe(
      reason,
    );
  });

  it("answers network otherwise", () => {
    const cause = new TypeError("fetch failed");
    const result = classifyNoResponse("send", cause, idle(), idle());
    expect(result).toBeInstanceOf(NudgeError);
    const error = result as NudgeError;
    expect(error.code).toBe("network");
    expect(error.status).toBeNull();
    expect(error.retryable).toBe(false);
    expect(error.cause).toBe(cause);
  });
});
