import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { createNudgeClient } from "../src/client.js";
import { isNudgeError } from "../src/errors.js";
import {
  readSurveyPage,
  type SurveyQuery,
  surveyListRequest,
} from "../src/surveys.js";
import { loadFixture, placeholderId } from "./helpers/fixtures.js";
import type {
  NudgeRequest,
  NudgeResponse,
  NudgeTransport,
} from "../src/classify.js";
import type { NudgeError } from "../src/errors.js";

const API_KEY = "test-api-key";
const NAME = "Fixture survey";
const QUERY: SurveyQuery = { surveyName: NAME };
const FROM = new Date("2026-12-01T00:00:00.000Z");
const TO = new Date("2026-12-07T00:00:00.000Z");

const EMPTY_PAGE = {
  data: { pageData: [], totalCount: 0, errors: 0 },
  code: 200,
  errCode: 0,
  errors: [],
  hasErrors: false,
  errorGuid: null,
};
const SERVER_ERROR = {
  code: 500,
  errCode: 0,
  errors: ["Server error. Please try again later."],
  hasErrors: true,
  errorGuid: placeholderId(1),
};

type TransportStub = { request: Mock<NudgeTransport["request"]> };

function reply(status: number, body: unknown): NudgeResponse {
  return { status, headers: new Headers(), body };
}

function stubTransport(): TransportStub {
  return { request: vi.fn<NudgeTransport["request"]>() };
}

function lastRequest(transport: TransportStub): NudgeRequest {
  const call = transport.request.mock.lastCall;
  if (!call) throw new Error("the transport was not called");
  return call[0];
}

function page(pageData: unknown): unknown {
  return { ...EMPTY_PAGE, data: { pageData, totalCount: 1, errors: 0 } };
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

// A transport call that settles only when its signal aborts, the way fetch does.
function rejectOnAbort(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("surveyListRequest", () => {
  it("posts JSON to v1 Surveys, with the name alone when nothing else is given", () => {
    const request = surveyListRequest(QUERY);
    expect(request).toEqual({
      operation: "surveys.list",
      method: "POST",
      path: "v1/Surveys",
      body: { surveyName: NAME },
    });
  });

  it("sends the name as written: Nudge matches it exactly", () => {
    expect(surveyListRequest({ surveyName: " Fixture  Survey " }).body).toEqual(
      { surveyName: " Fixture  Survey " },
    );
  });

  it("sends from and to as UTC instants that end in Z, as fromTime and toTime", () => {
    expect(surveyListRequest({ ...QUERY, from: FROM, to: TO }).body).toEqual({
      surveyName: NAME,
      fromTime: "2026-12-01T00:00:00.000Z",
      toTime: "2026-12-07T00:00:00.000Z",
    });
    // A Date built from an offset is the same instant, written in UTC.
    const offset = new Date("2026-12-01T05:30:00+05:30");
    expect(surveyListRequest({ ...QUERY, from: offset }).body).toEqual({
      surveyName: NAME,
      fromTime: "2026-12-01T00:00:00.000Z",
    });
  });

  it("sends recipientId, skip and top only when they are given", () => {
    expect(
      surveyListRequest({
        ...QUERY,
        recipientId: "fixture-recipient",
        skip: 0,
        top: 100,
      }).body,
    ).toEqual({
      surveyName: NAME,
      recipientId: "fixture-recipient",
      skip: 0,
      top: 100,
    });
    // The filter is an exact match, so the id goes out as written.
    expect(
      surveyListRequest({ ...QUERY, recipientId: " Fixture Recipient\t" }).body,
    ).toEqual({ surveyName: NAME, recipientId: " Fixture Recipient\t" });
    const body = surveyListRequest(QUERY).body;
    for (const key of ["fromTime", "toTime", "recipientId", "skip", "top"]) {
      expect(body, key).not.toHaveProperty(key);
    }
  });
});

describe("the query type", () => {
  it("takes Dates for the window, and needs a name", () => {
    const queries: readonly SurveyQuery[] = [
      { surveyName: NAME, from: FROM, to: TO },
      // @ts-expect-error the window is two Dates, not text
      { surveyName: NAME, from: "2026-12-01T00:00:00" },
      // @ts-expect-error a query names its survey
      { from: FROM },
    ];
    expect(queries).toHaveLength(3);
  });
});

describe("readSurveyPage", () => {
  it("reads each submission with its answers, and no total", () => {
    const fixture = loadFixture("surveys.list.page");
    expect(readSurveyPage(fixture.response.body)).toEqual({
      entries: [
        {
          recipientId: "fixture-recipient",
          submittedAt: "2026-12-02T15:04:05.123456Z",
          answers: [
            { id: placeholderId(1), name: NAME, value: "Fixture answer" },
            { id: placeholderId(2), name: NAME, value: null },
          ],
        },
        {
          recipientId: "fixture-recipient",
          submittedAt: "2026-12-07T18:30:00Z",
          answers: [
            { id: placeholderId(1), name: NAME, value: "Fixture answer 2" },
          ],
        },
      ],
    });
  });

  it("reads an empty page", () => {
    expect(readSurveyPage(EMPTY_PAGE)).toEqual({ entries: [] });
  });

  it("reads what a row lacks as null, and no answers as none", () => {
    expect(
      readSurveyPage(
        page([
          { recipientId: null, submitTime: null, reportForms: [] },
          { reportForms: null },
          { reportForms: [{ id: placeholderId(1) }] },
        ]),
      ),
    ).toEqual({
      entries: [
        { recipientId: null, submittedAt: null, answers: [] },
        { recipientId: null, submittedAt: null, answers: [] },
        {
          recipientId: null,
          submittedAt: null,
          answers: [{ id: placeholderId(1), name: null, value: null }],
        },
      ],
    });
  });

  it("ignores case in the field names", () => {
    expect(
      readSurveyPage({
        Data: {
          PageData: [
            {
              RecipientId: "fixture-recipient",
              SubmitTime: "2026-12-02T15:04:05Z",
              ReportForms: [{ Id: placeholderId(1), Name: NAME, Value: "x" }],
            },
          ],
        },
      }),
    ).toEqual({
      entries: [
        {
          recipientId: "fixture-recipient",
          submittedAt: "2026-12-02T15:04:05Z",
          answers: [{ id: placeholderId(1), name: NAME, value: "x" }],
        },
      ],
    });
  });

  it.each([
    ["no data", { code: 200, hasErrors: false }],
    ["null data", { data: null }],
    ["data that is a list", { data: [] }],
    ["no pageData", { data: { totalCount: 0 } }],
    ["pageData that is no list", { data: { pageData: {} } }],
    ["a row that is no record", page(["fixture"])],
    ["answers that are no list", page([{ reportForms: "fixture" }])],
    ["an answer that is no record", page([{ reportForms: ["fixture"] }])],
    ["an answer without an id", page([{ reportForms: [{ value: "x" }] }])],
    ["an answer whose id is a number", page([{ reportForms: [{ id: 7 }] }])],
    ["a body that is no record", "fixture"],
  ])("reads nothing from %s", (_label, body) => {
    expect(readSurveyPage(body)).toBeUndefined();
  });
});

describe("client.surveys.list", () => {
  it("resolves the page and sends the query", async () => {
    const fixture = loadFixture("surveys.list.page");
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, fixture.response.body));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const query: SurveyQuery = { ...QUERY, from: FROM, to: TO, top: 10 };
    const result = await client.surveys.list(query);
    expect(result.entries).toHaveLength(2);
    expect(lastRequest(transport)).toMatchObject(surveyListRequest(query));
  });

  it("returns a submission from the day after to: Nudge reads to + 24 hours", async () => {
    const fixture = loadFixture("surveys.list.page");
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, fixture.response.body));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    const result = await client.surveys.list({ ...QUERY, from: FROM, to: TO });
    const late = result.entries.filter(
      (entry) => new Date(entry.submittedAt ?? 0).getTime() > TO.getTime(),
    );
    expect(late).toHaveLength(1);
  });

  it("resolves an empty page for a survey Nudge does not know", async () => {
    const fixture = loadFixture("surveys.list.empty");
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, fixture.response.body));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    await expect(
      client.surveys.list({ surveyName: "Fixture survey unknown" }),
    ).resolves.toEqual({ entries: [] });
  });

  it("rejects a page it cannot read as server", async () => {
    const transport = stubTransport();
    transport.request.mockResolvedValue(
      reply(200, page([{ reportForms: [{ id: 7 }] }])),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    expect(await failure(client.surveys.list(QUERY))).toMatchObject({
      code: "server",
      operation: "surveys.list",
      status: 200,
      retryable: true,
    });
  });

  const refused: [string, unknown][] = [
    ["no name", {}],
    ["a blank name", { surveyName: " \u0085 " }],
    ["a from that is text", { ...QUERY, from: "2026-12-01T00:00:00.000Z" }],
    ["a to that is no date", { ...QUERY, to: new Date(Number.NaN) }],
    ["a from after to", { ...QUERY, from: TO, to: FROM }],
    ["a blank recipientId", { ...QUERY, recipientId: "" }],
    ["a negative skip", { ...QUERY, skip: -1 }],
    ["a top of 0", { ...QUERY, top: 0 }],
    ["a top above 100", { ...QUERY, top: 101 }],
  ];
  it.each(refused)(
    "refuses a query with %s before any request",
    async (_label, query) => {
      const transport = stubTransport();
      const client = createNudgeClient({ apiKey: API_KEY, transport });
      const error = await failure(client.surveys.list(query as SurveyQuery));
      expect(error).toMatchObject({
        code: "invalid",
        operation: "surveys.list",
        status: null,
        retryable: false,
      });
      expect(transport.request).not.toHaveBeenCalled();
    },
  );

  it("is a read: always safe to repeat when Nudge or the network failed", async () => {
    const transport = stubTransport();
    const client = createNudgeClient({ apiKey: API_KEY, transport });

    transport.request.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await failure(client.surveys.list(QUERY))).toMatchObject({
      code: "network",
      operation: "surveys.list",
      retryable: true,
    });

    // Nudge can answer HTTP 200 around a fault.
    transport.request.mockResolvedValueOnce(reply(200, SERVER_ERROR));
    expect(await failure(client.surveys.list(QUERY))).toMatchObject({
      code: "server",
      status: 200,
      retryable: true,
    });

    transport.request.mockResolvedValueOnce(reply(429, null));
    expect(await failure(client.surveys.list(QUERY))).toMatchObject({
      code: "rate-limited",
      retryable: true,
    });

    transport.request.mockImplementation((request) =>
      rejectOnAbort(request.signal),
    );
    expect(
      await failure(client.surveys.list(QUERY, { timeoutMs: 1 })),
    ).toMatchObject({ code: "timeout", retryable: true });
  });

  it("rejects Nudge's refusal of a name it reads as missing as invalid", async () => {
    const transport = stubTransport();
    transport.request.mockResolvedValue(
      reply(400, {
        code: 400,
        errCode: 0,
        errors: ["Fixture name is required."],
        hasErrors: true,
        errorGuid: placeholderId(1),
      }),
    );
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    expect(await failure(client.surveys.list(QUERY))).toMatchObject({
      code: "invalid",
      status: 400,
      retryable: false,
    });
  });

  it("takes a per-call timeoutMs of up to 10 minutes, and refuses more", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const transport = stubTransport();
    transport.request.mockResolvedValue(reply(200, EMPTY_PAGE));
    const client = createNudgeClient({ apiKey: API_KEY, transport });
    await client.surveys.list(QUERY);
    await client.surveys.list(QUERY, { timeoutMs: 600_000 });
    expect(timeout.mock.calls).toEqual([[10_000], [600_000]]);
    expect(
      await failure(client.surveys.list(QUERY, { timeoutMs: 600_001 })),
    ).toMatchObject({
      code: "invalid",
      operation: "surveys.list",
      status: null,
    });
    expect(transport.request).toHaveBeenCalledTimes(2);
  });
});
