import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { importRequest, launchRequest } from "../src/batch.js";
import { createHttpTransport } from "../src/http-transport.js";
import {
  otpSendRequest,
  otpVerifyRequest,
  readOtpSendResult,
} from "../src/otp.js";
import {
  preferenceLookupRequest,
  preferenceUpdateRequest,
} from "../src/preferences.js";
import { multiSendRequest, readSendResult, sendRequest } from "../src/send.js";
import {
  statsBodyRequest,
  statsDetailsRequest,
  statsListRequest,
} from "../src/stats.js";
import { surveyListRequest } from "../src/surveys.js";
import type {
  NudgeFormPart,
  NudgeRequestSpec,
  NudgeResponse,
  NudgeTransport,
} from "../src/classify.js";

export interface ScrubContext {
  readonly apiKey: string;
  readonly ref: string;
  readonly preference: string;
  readonly email: string;
  /** The number the SMS steps send to, when they are recorded. */
  readonly phone?: string;
  /** The ref of the nudge whose template holds %OTP%, when the OTP steps are recorded. */
  readonly otpRef?: string;
  /** The address that is unsubscribed from the nudge, when that step is recorded. */
  readonly unsubscribedEmail?: string;
}

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// The second lookbehind keeps the fraction of a time of day (10:01:00.1234567) from reading as a number.
const PHONE_SCRUB = /(?<![\dA-Za-z-])(?<!:\d{2}\.)\+?\d{7,15}(?![\dA-Za-z-])/g;
const PHONE_GUARD = /(?<![\dA-Za-z])\+?\d{10,15}(?![\dA-Za-z])/g;
const PLACEHOLDER_GUID = /^00000000-0000-4000-8000-\d{12}$/;
const NON_DIGITS = /\D/g;
const PAUSE_MS = 400;
const REQUEST_TIMEOUT_MS = 30_000;
const DERIVED_CATEGORIES: readonly string[] = [
  "Fixture category",
  "fixture-unknown-category",
];
// The session id every OTP fixture carries. A real one is a small number the other rules leave alone.
const FIXTURE_OTP_SESSION = 12345;
// A code no session of the recorder holds, short of a one in a million chance.
const WRONG_CODE = "012345";
// The file of the import step, which names a ref that has no nudge and is refused.
const IMPORT_FILE =
  "EmailAddress,fixtureTag\nrecipient-1@example.com,fixture value\n";

/**
 * Every fixture the recorder can write, in the order it asks. A fixture that is not here is permanently
 * derived: its answer needs a state the recorder cannot bring about, or holds something that must not be
 * published.
 */
export const RECORDABLE: readonly string[] = [
  "send.accepted",
  "send.replay",
  "send.unknown-ref",
  "send.missing-merge-tag",
  "send.duplicate-tag",
  "send.link-tag-refused",
  "send.unauthorized-key",
  "send.problem-details",
  "send.sms-accepted",
  "send.sms-number-refused",
  "stats.list.window",
  "stats.details.merge-tags",
  "stats.details.unknown-id",
  "preferences.update.accepted",
  "preferences.get.found",
  "preferences.history.found",
  "preferences.update.refused",
  "stats.body.invalid-logid",
  "surveys.list.empty",
  "batch.import.unknown-ref",
  "batch.launch.unknown-ref",
  "send.multi.none-failed",
  "send.multi.all-accepted",
  "otp.send.accepted",
  "otp.verify.wrong-code",
  "send.all-unsubscribed",
];

/**
 * The steps that run only when their variable is set: each needs a record or a channel the account may
 * not have. A step under two variables runs when both are set: the OTP steps send their code by SMS.
 */
export const OPTIONAL_RECORDINGS: {
  readonly NUDGE_FIXTURE_PHONE: readonly string[];
  readonly NUDGE_FIXTURE_OTP_REF: readonly string[];
  readonly NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL: readonly string[];
} = {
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
};

/** An optional value as the run reads it: one that holds only blanks is not set. */
function given(value: string | undefined): string {
  return (value ?? "").trim();
}

/**
 * The fixtures a run leaves as they are, by what would record them: one variable, or every variable that
 * is not set of a step that needs more than one.
 */
export function skippedRecordings(
  env: Pick<RecorderEnv, "phone" | "otpRef" | "unsubscribedEmail">,
): readonly (readonly [string, readonly string[]])[] {
  const set: Record<keyof typeof OPTIONAL_RECORDINGS, boolean> = {
    NUDGE_FIXTURE_PHONE: given(env.phone) !== "",
    NUDGE_FIXTURE_OTP_REF: given(env.otpRef) !== "",
    NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL: given(env.unsubscribedEmail) !== "",
  };
  const unset = Object.entries(OPTIONAL_RECORDINGS).filter(
    ([variable]) => !set[variable as keyof typeof OPTIONAL_RECORDINGS],
  );
  const skipped = new Map<string, string[]>();
  for (const name of RECORDABLE) {
    const missing = unset
      .filter(([, names]) => names.includes(name))
      .map(([variable]) => variable);
    if (missing.length === 0) {
      continue;
    }
    const variables = missing.join(", ");
    skipped.set(variables, [...(skipped.get(variables) ?? []), name]);
  }
  return [...skipped];
}

const VARIABLES = [
  "NUDGE_API_KEY",
  "NUDGE_BASE_URL",
  "NUDGE_FIXTURE_EMAIL",
  "NUDGE_FIXTURE_REF",
  "NUDGE_FIXTURE_PREFERENCE",
] as const;

interface Counters {
  readonly guids: Map<string, number>;
  readonly emails: Map<string, number>;
  readonly phones: Map<string, number>;
  readonly categories: Map<string, number>;
}

export interface RecorderEnv {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly email: string;
  readonly ref: string;
  readonly preference: string;
  /** NUDGE_FIXTURE_PHONE: a number the account can send an SMS to. The ref's nudge is on SMS as well. */
  readonly phone?: string;
  /**
   * NUDGE_FIXTURE_OTP_REF: a nudge on SMS whose template holds %OTP% and the fixture tag. Its steps send
   * their code to NUDGE_FIXTURE_PHONE, and run only when that is set as well.
   */
  readonly otpRef?: string;
  /** NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL: an address unsubscribed from the e-mail nudge of the ref. */
  readonly unsubscribedEmail?: string;
}

// A file part is recorded by its length: the content never enters a fixture.
type ExchangeFormPart =
  | { readonly name: string; readonly value: string }
  | {
      readonly name: string;
      readonly filename: string;
      readonly contentType: string;
      readonly bytes: number;
    };

export interface Exchange {
  readonly request: {
    readonly method: NudgeRequestSpec["method"];
    readonly path: string;
    readonly query?: Readonly<Record<string, string>>;
    readonly body?: unknown;
    readonly form?: readonly ExchangeFormPart[];
  };
  readonly response: {
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: unknown;
  };
}

export interface Planned {
  readonly name: string;
  readonly key: "main" | "invalid";
  build(recorded: ReadonlyMap<string, Exchange>): NudgeRequestSpec;
}

export function placeholderId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function ordinal(seen: Map<string, number>, key: string): number {
  const known = seen.get(key);
  if (known !== undefined) {
    return known;
  }
  const next = seen.size + 1;
  seen.set(key, next);
  return next;
}

function rewrite(
  text: string,
  context: ScrubContext,
  counters: Counters,
): string {
  let result = text;
  if (context.apiKey !== "") {
    result = result.replaceAll(context.apiKey, "<api-key>");
  }
  // The longer ref first: one of the two can hold the other.
  const refs = [context.ref, context.otpRef ?? ""]
    .filter((ref) => ref !== "")
    .sort((a, b) => b.length - a.length);
  for (const ref of refs) {
    result = result.replaceAll(ref, "fixture-ref");
  }
  if (context.preference !== "") {
    result = result.replaceAll(context.preference, "Fixture category");
  }
  return result
    .replace(GUID, (match) =>
      placeholderId(ordinal(counters.guids, match.toLowerCase())),
    )
    .replace(
      EMAIL,
      (match) =>
        `recipient-${ordinal(counters.emails, match.toLowerCase())}@example.com`,
    )
    .replace(PHONE_SCRUB, (match) => {
      const n = ordinal(counters.phones, match.replace(NON_DIGITS, ""));
      const digits = `1555010${String(n).padStart(4, "0")}`;
      return match.startsWith("+") ? `+${digits}` : digits;
    });
}

function walk(
  value: unknown,
  context: ScrubContext,
  counters: Counters,
): unknown {
  if (typeof value === "string") {
    return rewrite(value, context, counters);
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => walk(item, context, counters));
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  const entries: [string, unknown][] = [];
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const key = rewrite(rawKey, context, counters);
    const lower = key.toLowerCase();
    if (lower === "accountid") {
      entries.push([key, 0]);
      continue;
    }
    if (
      lower === "otpsessionid" &&
      typeof rawValue === "number" &&
      rawValue > 0
    ) {
      entries.push([key, FIXTURE_OTP_SESSION]);
      continue;
    }
    const walked = walk(rawValue, context, counters);
    if (
      lower === "preferencetype" &&
      typeof walked === "string" &&
      !DERIVED_CATEGORIES.includes(walked)
    ) {
      entries.push([
        key,
        `Other category ${ordinal(counters.categories, walked)}`,
      ]);
      continue;
    }
    entries.push([key, walked]);
  }
  return Object.fromEntries(entries);
}

export function scrubFixture(value: unknown, context: ScrubContext): unknown {
  const counters: Counters = {
    guids: new Map(),
    emails: new Map(),
    phones: new Map(),
    categories: new Map(),
  };
  return walk(value, context, counters);
}

export function assertScrubbed(text: string, context: ScrubContext): void {
  const lower = text.toLowerCase();
  const phone = context.phone ?? "";
  const phoneDigits = phone.replace(NON_DIGITS, "");
  const withoutGuids = text.replace(GUID, " ");
  const checks: readonly (readonly [string, boolean])[] = [
    ["the api key", context.apiKey !== "" && text.includes(context.apiKey)],
    [
      "the fixture address",
      context.email !== "" && lower.includes(context.email.toLowerCase()),
    ],
    [
      "the unsubscribed address",
      (context.unsubscribedEmail ?? "") !== "" &&
        lower.includes((context.unsubscribedEmail ?? "").toLowerCase()),
    ],
    [
      "the fixture number",
      phone !== "" &&
        (text.includes(phone) ||
          (phoneDigits !== "" && text.includes(phoneDigits))),
    ],
    [
      "a GUID",
      (text.match(GUID) ?? []).some((match) => !PLACEHOLDER_GUID.test(match)),
    ],
    [
      "an address",
      (text.match(EMAIL) ?? []).some(
        (match) => !match.endsWith("@example.com"),
      ),
    ],
    [
      "a number",
      (withoutGuids.match(PHONE_GUARD) ?? []).some(
        (match) => !(match.startsWith("+1555") || match.startsWith("1555")),
      ),
    ],
  ];
  for (const [what, survived] of checks) {
    if (survived) {
      throw new Error(`record-fixtures: ${what} survived scrubbing`);
    }
  }
}

export function readEnv(env: NodeJS.ProcessEnv): RecorderEnv {
  const missing = VARIABLES.filter((name) => (env[name] ?? "") === "");
  if (missing.length > 0) {
    throw new Error(`record-fixtures: set ${missing.join(", ")}`);
  }
  const read = (name: (typeof VARIABLES)[number]): string => env[name] ?? "";
  return {
    apiKey: read("NUDGE_API_KEY"),
    baseUrl: read("NUDGE_BASE_URL"),
    email: read("NUDGE_FIXTURE_EMAIL"),
    ref: read("NUDGE_FIXTURE_REF"),
    preference: read("NUDGE_FIXTURE_PREFERENCE"),
    phone: given(env.NUDGE_FIXTURE_PHONE),
    otpRef: given(env.NUDGE_FIXTURE_OTP_REF),
    unsubscribedEmail: given(env.NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL),
  };
}

export function recordingPlan(
  env: RecorderEnv,
  today: string,
): readonly Planned[] {
  const k1 = randomUUID();
  const k2 = randomUUID();
  const k3 = randomUUID();
  const phone = given(env.phone);
  const otpRef = given(env.otpRef);
  const unsubscribedEmail = given(env.unsubscribedEmail);
  const unknownId = randomUUID();
  const mergeTags = { fixtureTag: "fixture value" };
  const send = (
    over: {
      readonly externalRef?: string;
      readonly mergeTags?: Readonly<Record<string, string>>;
      readonly idempotencyKey?: string;
    } = {},
  ): NudgeRequestSpec =>
    sendRequest({
      externalRef: env.ref,
      channel: "email",
      to: { email: env.email },
      mergeTags,
      ...over,
    });
  const raw = (body: unknown): NudgeRequestSpec => ({
    operation: "send",
    method: "POST",
    path: "v2/Nudge/Send",
    body,
  });
  const sms = (to: string, idempotencyKey?: string): NudgeRequestSpec =>
    sendRequest({
      externalRef: env.ref,
      channel: "sms",
      to: { phone: to },
      mergeTags,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    });
  const accepted = (recorded: ReadonlyMap<string, Exchange>): string => {
    const result = readSendResult(recorded.get("send.accepted")?.response.body);
    if (result === undefined) {
      throw new Error("record-fixtures: send.accepted returned no log id");
    }
    return result.notificationLogId;
  };
  const update = (preferenceType: string): NudgeRequestSpec =>
    preferenceUpdateRequest({
      recipientId: "fixture-recipient",
      email: env.email,
      changes: [{ preferenceType, email: true }],
    });
  const lookup = { recipientId: "fixture-recipient" };
  const fixed = (name: string, spec: NudgeRequestSpec): Planned => ({
    name,
    key: "main",
    build: () => spec,
  });
  const multi = (externalRef: string, idempotencyKey?: string) =>
    multiSendRequest({
      externalRef,
      channels: ["email", "sms"],
      to: { email: env.email, phone },
      mergeTags,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    });
  // Each of the four sends on SMS, alone or beside e-mail: none is asked of an account without a number.
  const smsSends: readonly Planned[] =
    phone === ""
      ? []
      : [
          fixed("send.sms-accepted", sms(phone, k2)),
          fixed("send.sms-number-refused", sms("+1555")),
        ];
  const multiSends: readonly Planned[] =
    phone === ""
      ? []
      : [
          fixed("send.multi.none-failed", multi(`${env.ref}-unknown`)),
          fixed("send.multi.all-accepted", multi(env.ref, k3)),
        ];
  const session = (recorded: ReadonlyMap<string, Exchange>): number => {
    const result = readOtpSendResult(
      recorded.get("otp.send.accepted")?.response.body,
    );
    if (result === undefined) {
      throw new Error("record-fixtures: otp.send.accepted returned no session");
    }
    return result.otpSessionId;
  };
  // One code is sent by SMS, and one wrong guess is spent on its session.
  const otp: readonly Planned[] =
    otpRef === "" || phone === ""
      ? []
      : [
          fixed(
            "otp.send.accepted",
            otpSendRequest({
              externalRef: otpRef,
              channel: "sms",
              to: { phone },
              mergeTags,
              expirySeconds: 60,
              length: 6,
            }),
          ),
          {
            name: "otp.verify.wrong-code",
            key: "main",
            build: (recorded) => {
              const spec = otpVerifyRequest({
                otpSessionId: session(recorded),
                code: WRONG_CODE,
              });
              if (spec === undefined) {
                throw new Error("record-fixtures: the wrong code is no code");
              }
              return spec;
            },
          },
        ];
  // Nudge answers HTTP 200 for a recipient its rules stop, and keeps a log.
  const unsubscribed: readonly Planned[] =
    unsubscribedEmail === ""
      ? []
      : [
          fixed(
            "send.all-unsubscribed",
            sendRequest({
              externalRef: env.ref,
              channel: "email",
              to: { email: unsubscribedEmail },
              mergeTags,
            }),
          ),
        ];
  return [
    fixed("send.accepted", send({ idempotencyKey: k1 })),
    fixed("send.replay", send({ idempotencyKey: k1 })),
    fixed("send.unknown-ref", send({ externalRef: `${env.ref}-unknown` })),
    fixed("send.missing-merge-tag", send({ mergeTags: {} })),
    fixed(
      "send.duplicate-tag",
      raw({
        nudgeExternalRef: env.ref,
        channel: 0,
        toEmailAddress: env.email,
        mergeTags: [
          { tagName: "fixtureTag", tagValue: "fixture value" },
          { tagName: "FIXTURETAG", tagValue: "fixture value" },
        ],
      }),
    ),
    fixed(
      "send.link-tag-refused",
      send({
        mergeTags: {
          fixtureTag: "fixture value",
          Unsubscribe: "https://example.com/unsubscribe",
        },
      }),
    ),
    { ...fixed("send.unauthorized-key", send({})), key: "invalid" },
    fixed(
      "send.problem-details",
      raw({
        nudgeExternalRef: env.ref,
        channel: "email",
        toEmailAddress: env.email,
        mergeTags: [],
      }),
    ),
    ...smsSends,
    fixed(
      "stats.list.window",
      statsListRequest({
        channel: "email",
        timeZone: "UTC",
        email: env.email,
        from: `${today}T00:00:00`,
        to: `${today}T00:00:00`,
        top: 10,
      }),
    ),
    {
      name: "stats.details.merge-tags",
      key: "main",
      build: (recorded) =>
        statsDetailsRequest({
          channel: "email",
          notificationLogId: accepted(recorded),
        }),
    },
    fixed(
      "stats.details.unknown-id",
      statsDetailsRequest({ channel: "email", notificationLogId: unknownId }),
    ),
    fixed("preferences.update.accepted", update(env.preference)),
    fixed(
      "preferences.get.found",
      preferenceLookupRequest("preferences.get", lookup),
    ),
    fixed(
      "preferences.history.found",
      preferenceLookupRequest("preferences.history", lookup),
    ),
    fixed("preferences.update.refused", update("fixture-unknown-category")),
    fixed(
      "stats.body.invalid-logid",
      statsBodyRequest({ channel: "sms", notificationLogId: unknownId }),
    ),
    fixed(
      "surveys.list.empty",
      surveyListRequest({ surveyName: "Fixture survey unknown" }),
    ),
    fixed(
      "batch.import.unknown-ref",
      importRequest({
        channel: "email",
        externalRef: `${env.ref}-unknown`,
        fileName: "fixture-contacts.csv",
        content: IMPORT_FILE,
      }),
    ),
    fixed(
      "batch.launch.unknown-ref",
      launchRequest({ channel: "email", externalRef: `${env.ref}-unknown` }),
    ),
    ...multiSends,
    ...otp,
    ...unsubscribed,
  ];
}

function toExchangeForm(part: NudgeFormPart): ExchangeFormPart {
  if (!("content" in part)) {
    return { name: part.name, value: part.value };
  }
  return {
    name: part.name,
    filename: part.filename,
    contentType: part.contentType,
    bytes: part.content.byteLength,
  };
}

export function toExchange(
  request: NudgeRequestSpec,
  response: NudgeResponse,
): Exchange {
  const headers: Record<string, string> = {};
  const contentType = response.headers.get("content-type");
  if (contentType !== null) {
    headers["content-type"] = contentType;
  }
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter !== null) {
    headers["retry-after"] = retryAfter;
  }
  return {
    request: {
      method: request.method,
      path: request.path,
      ...(request.query === undefined ? {} : { query: request.query }),
      ...(request.body === undefined ? {} : { body: request.body }),
      ...(request.form === undefined
        ? {}
        : { form: request.form.map(toExchangeForm) }),
    },
    response: { status: response.status, headers, body: response.body },
  };
}

async function recordAll(
  env: RecorderEnv,
  today: string,
): Promise<ReadonlyMap<string, Exchange>> {
  const transports: Record<Planned["key"], NudgeTransport> = {
    main: createHttpTransport({ apiKey: env.apiKey, baseUrl: env.baseUrl }),
    invalid: createHttpTransport({
      apiKey: "invalid-key",
      baseUrl: env.baseUrl,
    }),
  };
  const recorded = new Map<string, Exchange>();
  for (const planned of recordingPlan(env, today)) {
    if (recorded.size > 0) {
      // biome-ignore lint/performance/noAwaitInLoops: one request at a time, paced, because Nudge limits send per account
      await sleep(PAUSE_MS);
    }
    const spec = planned.build(recorded);
    let response: NudgeResponse;
    try {
      response = await transports[planned.key].request({
        ...spec,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new Error(`record-fixtures: ${planned.name} got no response`);
    }
    if (response.status === 429 || response.status >= 500) {
      throw new Error(
        `record-fixtures: ${planned.name} answered HTTP ${response.status}; nothing was written`,
      );
    }
    recorded.set(planned.name, toExchange(spec, response));
  }
  return recorded;
}

/** Everything of the run that must not reach a fixture. */
export function scrubContextOf(env: RecorderEnv): ScrubContext {
  return {
    apiKey: env.apiKey,
    ref: env.ref,
    preference: env.preference,
    email: env.email,
    phone: given(env.phone),
    otpRef: given(env.otpRef),
    unsubscribedEmail: given(env.unsubscribedEmail),
  };
}

/**
 * The source of a recorded fixture: what it shows from the caller's side, and
 * the day it was recorded. It names nothing of Nudge's own.
 */
export function recordedSource(today: string): string {
  return `Recorded: the answer of Nudge to this request, by pnpm record-fixtures on ${today}`;
}

async function main(): Promise<void> {
  const env = readEnv(process.env);
  const today = new Date().toISOString().slice(0, 10);
  const recorded = await recordAll(env, today);
  const context = scrubContextOf(env);
  const files: { name: string; text: string; status: number }[] = [];
  for (const [name, exchange] of recorded) {
    const { request, response } = scrubFixture(
      { request: exchange.request, response: exchange.response },
      context,
    ) as Exchange;
    const text = `${JSON.stringify(
      {
        origin: "recorded",
        source: recordedSource(today),
        request,
        response,
      },
      null,
      2,
    )}\n`;
    assertScrubbed(text, context);
    files.push({ name, text, status: exchange.response.status });
  }
  for (const file of files) {
    writeFileSync(
      resolve(import.meta.dirname, "..", "fixtures", `${file.name}.json`),
      file.text,
    );
  }
  for (const file of files) {
    process.stdout.write(`recorded ${file.name} (HTTP ${file.status})\n`);
  }
  for (const [variable, names] of skippedRecordings(env)) {
    process.stdout.write(`skipped ${names.join(", ")}: set ${variable}\n`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : "unknown error"}\n`,
    );
    process.exitCode = 1;
  });
}
