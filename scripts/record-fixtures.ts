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
  /** The category the preference steps change, when they are recorded. */
  readonly preference?: string;
  readonly email: string;
  /** The base URL of the run: its host never enters a fixture. */
  readonly baseUrl?: string;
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
// The id of a trace, as the W3C header writes it. Every one is written as the same placeholder.
const TRACE_ID = /\b[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}\b/gi;
export const PLACEHOLDER_TRACE_ID: string =
  "00-00000000000000000000000000000001-0000000000000001-00";
// A link, up to the mark that ends its sentence.
const URL_TEXT = /https?:\/\/[^\s"'<>\\]*[^\s"'<>\\.,;:!?)\]]/gi;
// The hosts a fixture may name: the one reserved for examples, and the one of the standards a problem
// answer links to.
const EXAMPLE_HOST = "example.com";
const PUBLIC_HOSTS: readonly string[] = [EXAMPLE_HOST, "tools.ietf.org"];
// A link written without its scheme: a host, then a path. One that follows a scheme is a link already.
const BARE_LINK =
  /(?<![\w@/.:-])(?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})\/(?:[^\s"'<>\\]*[^\s"'<>\\.,;:!?)\]])?/gi;
const BARE_PLACEHOLDER_LINK = /^example\.com\/link-\d+$/;
const LETTER = /[a-z]/;
// The name a program gives one of its types: a generic one with its arity, or a dotted one, each part
// capitalised and not all capitals, whatever its first part is.
const GENERIC_TYPE = /[A-Za-z_][\w.]*`\d+\[[^\]]*\]/g;
const TYPE_PART = "[A-Z][A-Za-z0-9_]*[a-z][A-Za-z0-9_]*";
const DOTTED_TYPE = new RegExp(`\\b${TYPE_PART}(?:\\.${TYPE_PART})+\\b`, "g");
const PLACEHOLDER_TYPE = "<type>";
// What the report of a fault holds: the name of an exception, a frame of a stack, a line of a source
// file. An answer that holds one is not written, scrubbed or not.
const FAULT_SOURCES = ["cs", "fs", "vb", "java", "kt"].join("|");
const FAULT_TRACE: readonly RegExp[] = [
  /\b[A-Za-z_]\w*Exception\b/,
  /\bat [A-Za-z_][\w.<>]*\.[\w<>]+\(/,
  /:line \d+/,
  new RegExp(`[\\w/-]+\\.(?:${FAULT_SOURCES})\\b`),
];
// Where in the request a reader stopped. The request of the run is not the one the fixture holds, so the
// position would be wrong beside it.
const READ_POSITION = /\s*\|?\s*(?:LineNumber|BytePositionInLine): \d+/g;
const UNCONVERTED = /could not be converted to .+?\. Path: /g;
const NON_DIGITS = /\D/g;
const PAUSE_MS = 400;
const REQUEST_TIMEOUT_MS = 30_000;
const DERIVED_CATEGORIES: readonly string[] = [
  "Fixture category",
  "fixture-unknown-category",
];
// The fields of an answer that hold what an account wrote, each with the one value a fixture gives it.
const ACCOUNT_TEXT: Readonly<Record<string, string>> = {
  nudgename: "Fixture nudge",
  failuredescription: "Fixture failure description",
  unsubscribereason: "fixture reason",
  termsversion: "1.0",
  ipaddress: "192.0.2.1",
  shorturlkey: "fixture-key",
};
const RECIPIENT_KEYS: readonly string[] = ["recipientid", "parentrecipientid"];
const FIXTURE_RECIPIENT = "fixture-recipient";
// The fields whose names an account chooses as well as their values.
const ACCOUNT_MAPS: readonly string[] = ["customfields", "extractedtags"];
const ACCOUNT_MAP_KEYS: readonly string[] = ["recipientid", "documents"];
const FIXTURE_VALUE = "fixture value";
// A key that holds an id: a number under one is the account's.
const ID_KEY = /(?:^id|Id|ID)$/;
// The fields whose text is Nudge's own: what went wrong, or one of a fixed set of names.
const NUDGE_TEXT: readonly string[] = [
  "errors",
  "error",
  "reason",
  "title",
  "type",
  "status",
  "statustext",
  "channel",
  "modifiedby",
  "name",
];
// What a text outside those fields may be: a placeholder of the scrubber, a time, or an answer that is
// the same for every account.
const NEUTRAL_TEXT: readonly RegExp[] = [
  /^$/,
  /^00000000-0000-4000-8000-\d{12}$/,
  /^recipient-\d+@example\.com$/,
  /^\+?1555010\d{4}$/,
  /^00-0{31}1-0{15}1-00$/,
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/,
  /^[Ff]ixture(?:[ -].*)?$/,
  /^Other category \d+$/,
  /^(?:1\.0|192\.0\.2\.1|<api-key>|<type>|Invalid LogId)$/,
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
  "stats.list.invalid-timezone",
  "stats.details.merge-tags",
  "stats.details.unknown-id",
  "preferences.update.accepted",
  "preferences.get.found",
  "preferences.history.found",
  "preferences.history.empty",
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
  readonly NUDGE_FIXTURE_PREFERENCE: readonly string[];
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
  // The update that is stored, and the history that holds its row.
  NUDGE_FIXTURE_PREFERENCE: [
    "preferences.update.accepted",
    "preferences.history.found",
  ],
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
  env: Pick<
    RecorderEnv,
    "phone" | "otpRef" | "unsubscribedEmail" | "preference"
  >,
): readonly (readonly [string, readonly string[]])[] {
  const set: Record<keyof typeof OPTIONAL_RECORDINGS, boolean> = {
    NUDGE_FIXTURE_PHONE: given(env.phone) !== "",
    NUDGE_FIXTURE_OTP_REF: given(env.otpRef) !== "",
    NUDGE_FIXTURE_UNSUBSCRIBED_EMAIL: given(env.unsubscribedEmail) !== "",
    NUDGE_FIXTURE_PREFERENCE: given(env.preference) !== "",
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
] as const;

interface Counters {
  readonly urls: Map<string, number>;
  readonly guids: Map<string, number>;
  readonly emails: Map<string, number>;
  readonly phones: Map<string, number>;
  readonly categories: Map<string, number>;
  readonly recipients: Map<string, number>;
  readonly fields: Map<string, number>;
  readonly ids: Map<string, Map<string, number>>;
}

export interface RecorderEnv {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly email: string;
  readonly ref: string;
  /**
   * NUDGE_FIXTURE_PREFERENCE: the exact name of a preference category of the account. The steps that
   * change a preference, or read the change, run only when it is set. A fixture writes this category as
   * "Fixture category" when it is set, and as "Other category N", like any other, when it is not.
   */
  readonly preference?: string;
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
  /** The HTTP status of the outcome the fixture's name stands for. */
  readonly status: number;
  /** What the body of that outcome holds, where the status alone does not tell it from another. */
  readonly holds?: (body: unknown) => boolean;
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

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isPublicHost(host: string): boolean {
  return PUBLIC_HOSTS.some(
    (known) => host === known || host.endsWith(`.${known}`),
  );
}

/** The host of the run's base URL, when it is one a fixture must not name. */
function privateHost(context: ScrubContext): string {
  const host = hostOf(context.baseUrl ?? "");
  return host === "" || isPublicHost(host) ? "" : host;
}

/** The domain that host is under, when the host is a name under one. */
function privateDomain(context: ScrubContext): string {
  const labels = privateHost(context).split(".");
  const last = labels.at(-1) ?? "";
  if (labels.length < 3 || !LETTER.test(last)) {
    return "";
  }
  // A country's domain with a short second part (co.uk) is no one's own.
  const size = last.length === 2 && (labels.at(-2) ?? "").length <= 3 ? 3 : 2;
  const domain = labels.slice(-size).join(".");
  return labels.length <= size || isPublicHost(domain) ? "" : domain;
}

function foreignUrls(text: string): readonly string[] {
  const whole = (text.match(URL_TEXT) ?? []).filter(
    (match) => !isPublicHost(hostOf(match)),
  );
  const bare = [...text.matchAll(BARE_LINK)]
    .filter((match) => !isPublicHost((match[1] ?? "").toLowerCase()))
    .map((match) => match[0]);
  return [...whole, ...bare];
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function rewrite(
  text: string,
  context: ScrubContext,
  counters: Counters,
): string {
  // A whole link first: its path can hold a key, and what it holds is no value of its own.
  let result = text.replace(URL_TEXT, (match) =>
    isPublicHost(hostOf(match))
      ? match
      : `https://${EXAMPLE_HOST}/link-${ordinal(counters.urls, match)}`,
  );
  result = result.replace(BARE_LINK, (match, host: string) =>
    isPublicHost(host.toLowerCase())
      ? match
      : `${EXAMPLE_HOST}/link-${ordinal(counters.urls, match)}`,
  );
  // The host before its domain: the one holds the other.
  const named: readonly (readonly [string, string])[] = [
    [privateHost(context), `nudge.${EXAMPLE_HOST}`],
    [privateDomain(context), EXAMPLE_HOST],
  ];
  for (const [name, placeholder] of named) {
    if (name !== "") {
      result = result.replace(new RegExp(escaped(name), "gi"), placeholder);
    }
  }
  result = result
    .replace(TRACE_ID, PLACEHOLDER_TRACE_ID)
    .replace(READ_POSITION, "")
    .replace(
      UNCONVERTED,
      "could not be converted to the type of the field. Path: ",
    );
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
  // A run without a category has none to replace: an empty pattern would match between every letter.
  // The name is the one the plan sends, without the blanks around it.
  const preference = given(context.preference);
  if (preference !== "") {
    result = result.replaceAll(preference, "Fixture category");
  }
  // The names of types last: an address can read as one until it is a placeholder.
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
    })
    .replace(GENERIC_TYPE, PLACEHOLDER_TYPE)
    .replace(DOTTED_TYPE, PLACEHOLDER_TYPE);
}

function recipient(value: string, counters: Counters): string {
  return value.startsWith(FIXTURE_RECIPIENT)
    ? value
    : `${FIXTURE_RECIPIENT}-${ordinal(counters.recipients, value)}`;
}

/** A record whose names are an account's own: each name and each value becomes a placeholder. */
function walkAccountMap(value: unknown, counters: Counters): unknown {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => walkAccountMap(item, counters));
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== "object") {
    return FIXTURE_VALUE;
  }
  const entries: [string, unknown][] = [];
  for (const [key, inner] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (RECIPIENT_KEYS.includes(lower) && typeof inner === "string") {
      entries.push([key, recipient(inner, counters)]);
    } else if (ACCOUNT_MAP_KEYS.includes(lower)) {
      entries.push([key, walkAccountMap(inner, counters)]);
    } else {
      entries.push([
        `fixtureField${ordinal(counters.fields, key)}`,
        walkAccountMap(inner, counters),
      ]);
    }
  }
  return Object.fromEntries(entries);
}

/** The placeholder of a value that is an account's by the name of its field, when it is one. */
function accountValue(
  rawKey: string,
  value: unknown,
  counters: Counters,
): unknown {
  const lower = rawKey.toLowerCase();
  if (typeof value === "string" && value !== "") {
    if (RECIPIENT_KEYS.includes(lower)) {
      return recipient(value, counters);
    }
    return ACCOUNT_TEXT[lower];
  }
  if (typeof value === "number" && value > 0 && ID_KEY.test(rawKey)) {
    const seen = counters.ids.get(lower) ?? new Map<string, number>();
    counters.ids.set(lower, seen);
    return ordinal(seen, String(value));
  }
  if (
    ACCOUNT_MAPS.includes(lower) &&
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  ) {
    return walkAccountMap(value, counters);
  }
  return;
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
    if (lower === "traceid" && typeof rawValue === "string") {
      entries.push([key, PLACEHOLDER_TRACE_ID]);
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
    const placeholder = accountValue(rawKey, rawValue, counters);
    if (placeholder !== undefined) {
      entries.push([key, placeholder]);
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
    urls: new Map(),
    guids: new Map(),
    emails: new Map(),
    phones: new Map(),
    categories: new Map(),
    recipients: new Map(),
    fields: new Map(),
    ids: new Map(),
  };
  return walk(value, context, counters);
}

/** Whether a text is one link, whole, to an example or to a standard. */
function isPublicLink(text: string): boolean {
  const [link] = text.match(URL_TEXT) ?? [];
  return (
    (link === text && isPublicHost(hostOf(text))) ||
    BARE_PLACEHOLDER_LINK.test(text)
  );
}

/**
 * The fields of an answer's body that hold a text the scrubber has no rule for, by name. A text passes
 * when its field is one Nudge writes itself, or when it is a placeholder. Any other may be an account's,
 * so its fixture is not written.
 */
export function unknownFields(body: unknown): readonly string[] {
  const found = new Set<string>();
  const visit = (value: unknown, key: string, field: string): void => {
    if (typeof value === "string") {
      if (
        !(
          NUDGE_TEXT.includes(field) ||
          NEUTRAL_TEXT.some((pattern) => pattern.test(value)) ||
          isPublicLink(value)
        )
      ) {
        found.add(key);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item, key, field);
      }
      return;
    }
    if (value === null || typeof value !== "object") {
      return;
    }
    for (const [name, inner] of Object.entries(value)) {
      // The names under errors are parts of the request, and their texts are errors as well.
      const within = field === "errors" ? field : name.toLowerCase();
      visit(inner, field === "errors" ? key : name, within);
    }
  };
  visit(body, "", "");
  return [...found];
}

/** Whether an answer holds the report of a fault: such an answer is no fixture, scrubbed or not. */
export function holdsFaultTrace(body: unknown): boolean {
  const text = JSON.stringify(body) ?? "";
  return FAULT_TRACE.some((pattern) => pattern.test(text));
}

export function assertScrubbed(text: string, context: ScrubContext): void {
  const lower = text.toLowerCase();
  const phone = context.phone ?? "";
  const phoneDigits = phone.replace(NON_DIGITS, "");
  const withoutGuids = text.replace(GUID, " ");
  const host = privateHost(context);
  const domain = privateDomain(context);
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
    [
      "a trace id",
      (text.match(TRACE_ID) ?? []).some(
        (match) => match !== PLACEHOLDER_TRACE_ID,
      ),
    ],
    [
      "a type name",
      text.search(GENERIC_TYPE) !== -1 || text.search(DOTTED_TYPE) !== -1,
    ],
    ["a position in the request", text.search(READ_POSITION) !== -1],
    ["a link", foreignUrls(text).length > 0],
    ["the host of the base URL", host !== "" && lower.includes(host)],
    ["the domain of the base URL", domain !== "" && lower.includes(domain)],
  ];
  for (const [what, survived] of checks) {
    if (survived) {
      throw new Error(`record-fixtures: ${what} survived scrubbing`);
    }
  }
}

export function readEnv(env: NodeJS.ProcessEnv): RecorderEnv {
  const missing = VARIABLES.filter((name) => given(env[name]) === "");
  if (missing.length > 0) {
    throw new Error(`record-fixtures: set ${missing.join(", ")}`);
  }
  // A required value is read without the blanks around it, as an optional one is.
  const read = (name: (typeof VARIABLES)[number]): string => given(env[name]);
  return {
    apiKey: read("NUDGE_API_KEY"),
    baseUrl: read("NUDGE_BASE_URL"),
    email: read("NUDGE_FIXTURE_EMAIL"),
    ref: read("NUDGE_FIXTURE_REF"),
    preference: given(env.NUDGE_FIXTURE_PREFERENCE),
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
  const preference = given(env.preference);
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
  const fixed = (
    name: string,
    status: number,
    spec: NudgeRequestSpec,
  ): Planned => ({
    name,
    key: "main",
    status,
    build: () => spec,
  });
  const listed = (timeZone: string): NudgeRequestSpec =>
    statsListRequest({
      channel: "email",
      timeZone,
      email: env.email,
      from: `${today}T00:00:00`,
      to: `${today}T00:00:00`,
      top: 10,
    });
  const rows = (body: unknown): number =>
    Array.isArray(body) ? body.length : -1;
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
          fixed("send.sms-accepted", 200, sms(phone, k2)),
          fixed("send.sms-number-refused", 400, sms("+1555")),
        ];
  const multiSends: readonly Planned[] =
    phone === ""
      ? []
      : [
          fixed("send.multi.none-failed", 400, multi(`${env.ref}-unknown`)),
          fixed("send.multi.all-accepted", 200, multi(env.ref, k3)),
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
            200,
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
            status: 200,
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
            200,
            sendRequest({
              externalRef: env.ref,
              channel: "email",
              to: { email: unsubscribedEmail },
              mergeTags,
            }),
          ),
        ];
  // Nudge stores a change only for a category the account has. The history of the recipient holds a row
  // only once that change is stored.
  const stored: readonly Planned[] =
    preference === ""
      ? []
      : [fixed("preferences.update.accepted", 200, update(preference))];
  const changed: readonly Planned[] =
    preference === ""
      ? []
      : [
          {
            ...fixed(
              "preferences.history.found",
              200,
              preferenceLookupRequest("preferences.history", lookup),
            ),
            holds: (body) => rows(body) > 0,
          },
        ];
  return [
    fixed("send.accepted", 200, send({ idempotencyKey: k1 })),
    fixed("send.replay", 200, send({ idempotencyKey: k1 })),
    fixed("send.unknown-ref", 400, send({ externalRef: `${env.ref}-unknown` })),
    fixed("send.missing-merge-tag", 400, send({ mergeTags: {} })),
    fixed(
      "send.duplicate-tag",
      400,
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
      400,
      send({
        mergeTags: {
          fixtureTag: "fixture value",
          Unsubscribe: "https://example.com/unsubscribe",
        },
      }),
    ),
    { ...fixed("send.unauthorized-key", 401, send({})), key: "invalid" },
    fixed(
      "send.problem-details",
      400,
      raw({
        nudgeExternalRef: env.ref,
        channel: "email",
        toEmailAddress: env.email,
        mergeTags: [],
      }),
    ),
    ...smsSends,
    fixed("stats.list.window", 200, listed("Etc/UTC")),
    // Nudge takes a set of IANA ids, and this one is outside it.
    fixed("stats.list.invalid-timezone", 400, listed("UTC")),
    {
      name: "stats.details.merge-tags",
      key: "main",
      status: 200,
      build: (recorded) =>
        statsDetailsRequest({
          channel: "email",
          notificationLogId: accepted(recorded),
        }),
    },
    fixed(
      "stats.details.unknown-id",
      400,
      statsDetailsRequest({ channel: "email", notificationLogId: unknownId }),
    ),
    ...stored,
    // The rows of a recipient hold every category of the account, changed or not.
    fixed(
      "preferences.get.found",
      200,
      preferenceLookupRequest("preferences.get", lookup),
    ),
    ...changed,
    // A recipient no step of the recorder ever changes.
    {
      ...fixed(
        "preferences.history.empty",
        200,
        preferenceLookupRequest("preferences.history", {
          recipientId: "fixture-recipient-unchanged",
        }),
      ),
      holds: (body) => rows(body) === 0,
    },
    fixed(
      "preferences.update.refused",
      400,
      update("fixture-unknown-category"),
    ),
    // An id that names no log is answered with this text where a body would be.
    {
      ...fixed(
        "stats.body.invalid-logid",
        200,
        statsBodyRequest({ channel: "sms", notificationLogId: unknownId }),
      ),
      holds: (body) =>
        typeof body === "object" &&
        body !== null &&
        "data" in body &&
        body.data === "Invalid LogId",
    },
    fixed(
      "surveys.list.empty",
      200,
      surveyListRequest({ surveyName: "Fixture survey unknown" }),
    ),
    fixed(
      "batch.import.unknown-ref",
      400,
      importRequest({
        channel: "email",
        externalRef: `${env.ref}-unknown`,
        fileName: "fixture-contacts.csv",
        content: IMPORT_FILE,
      }),
    ),
    fixed(
      "batch.launch.unknown-ref",
      400,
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

/** What a run touches outside itself: where it asks, where it writes, and where it reports. */
export interface RecorderIo {
  readonly transports: Readonly<Record<Planned["key"], NudgeTransport>>;
  /** Writes the text of one fixture, by the fixture's name. */
  readonly write: (name: string, text: string) => void;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /** The pause between two requests, in milliseconds. */
  readonly pauseMs?: number;
}

async function recordAll(
  plan: readonly Planned[],
  io: RecorderIo,
): Promise<ReadonlyMap<string, Exchange>> {
  const { transports, pauseMs = PAUSE_MS } = io;
  const recorded = new Map<string, Exchange>();
  for (const planned of plan) {
    if (recorded.size > 0) {
      // biome-ignore lint/performance/noAwaitInLoops: one request at a time, paced, because Nudge limits send per account
      await sleep(pauseMs);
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

/**
 * The steps whose answer is not the outcome their fixture is named for, each with what it answered
 * instead. None of them is written: a fixture holds the outcome of its name.
 */
export function unexpectedAnswers(
  plan: readonly Pick<Planned, "name" | "status" | "holds">[],
  recorded: ReadonlyMap<string, Exchange>,
): ReadonlyMap<string, string> {
  const unexpected = new Map<string, string>();
  for (const { name, status, holds } of plan) {
    const response = recorded.get(name)?.response;
    if (response === undefined) {
      continue;
    }
    if (response.status !== status) {
      unexpected.set(
        name,
        `answered HTTP ${response.status}, and its name stands for HTTP ${status}`,
      );
    } else if (holds !== undefined && !holds(response.body)) {
      unexpected.set(
        name,
        `answered HTTP ${response.status} with another outcome than its name stands for`,
      );
    }
  }
  // The two files read alike once their ids are placeholders, so the ids are compared before that.
  const first = readSendResult(recorded.get("send.accepted")?.response.body);
  const repeat = readSendResult(recorded.get("send.replay")?.response.body);
  if (
    !unexpected.has("send.replay") &&
    first !== undefined &&
    repeat !== undefined &&
    first.notificationLogId.toLowerCase() !==
      repeat.notificationLogId.toLowerCase()
  ) {
    unexpected.set("send.replay", "answered another log id than send.accepted");
  }
  return unexpected;
}

/** Everything of the run that must not reach a fixture. */
export function scrubContextOf(env: RecorderEnv): ScrubContext {
  return {
    apiKey: env.apiKey,
    baseUrl: env.baseUrl,
    ref: env.ref,
    preference: given(env.preference),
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

const PREFIX = "record-fixtures: ";

/**
 * The text of one fixture's file, scrubbed and checked. It throws, with the reason, for an answer that
 * must not be written: the report of a fault, a text the scrubber has no rule for, or anything of the
 * run that survived the scrubber.
 */
export function fixtureText(
  exchange: Exchange,
  context: ScrubContext,
  today: string,
): string {
  if (holdsFaultTrace(exchange.response.body)) {
    throw new Error(`${PREFIX}the answer holds the report of a fault`);
  }
  const { request, response } = scrubFixture(
    { request: exchange.request, response: exchange.response },
    context,
  ) as Exchange;
  const unknown = unknownFields(response.body);
  if (unknown.length > 0) {
    throw new Error(
      `${PREFIX}the scrubber has no rule for the text under ${unknown.map((key) => JSON.stringify(key)).join(", ")}`,
    );
  }
  const text = `${JSON.stringify(
    { origin: "recorded", source: recordedSource(today), request, response },
    null,
    2,
  )}\n`;
  assertScrubbed(text, context);
  return text;
}

/**
 * One run: asks every step, then writes each answer that is the outcome its fixture is named for and
 * that is clean. Every other fixture is left as it was, and named with the reason. It resolves the exit
 * code: 0 when every step was written.
 */
export async function runRecorder(
  env: RecorderEnv,
  today: string,
  io: RecorderIo,
): Promise<number> {
  const plan = recordingPlan(env, today);
  const recorded = await recordAll(plan, io);
  const left = new Map(
    [...unexpectedAnswers(plan, recorded)].map(([name, why]) => [
      name,
      `it ${why}`,
    ]),
  );
  const context = scrubContextOf(env);
  const files: { name: string; text: string; status: number }[] = [];
  for (const [name, exchange] of recorded) {
    if (left.has(name)) {
      continue;
    }
    try {
      const text = fixtureText(exchange, context, today);
      files.push({ name, text, status: exchange.response.status });
    } catch (error) {
      // The reason names what was found and never the value.
      const reason = error instanceof Error ? error.message : "unknown error";
      left.set(name, reason.replace(PREFIX, ""));
    }
  }
  for (const file of files) {
    io.write(file.name, file.text);
  }
  for (const file of files) {
    io.out(`recorded ${file.name} (HTTP ${file.status})\n`);
  }
  for (const [variable, names] of skippedRecordings(env)) {
    io.out(`skipped ${names.join(", ")}: set ${variable}\n`);
  }
  for (const [name, why] of left) {
    io.err(`left ${name} as it was: ${why}\n`);
  }
  return left.size > 0 ? 1 : 0;
}

async function main(): Promise<void> {
  const env = readEnv(process.env);
  process.exitCode = await runRecorder(
    env,
    new Date().toISOString().slice(0, 10),
    {
      transports: {
        main: createHttpTransport({ apiKey: env.apiKey, baseUrl: env.baseUrl }),
        invalid: createHttpTransport({
          apiKey: "invalid-key",
          baseUrl: env.baseUrl,
        }),
      },
      write: (name, text) =>
        writeFileSync(
          resolve(import.meta.dirname, "..", "fixtures", `${name}.json`),
          text,
        ),
      out: (line) => process.stdout.write(line),
      err: (line) => process.stderr.write(line),
    },
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : "unknown error"}\n`,
    );
    process.exitCode = 1;
  });
}
