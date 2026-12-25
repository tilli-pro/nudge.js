import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { NudgeHttpMethod, NudgeResponse } from "../../src/classify.js";
import type { NudgeErrorCode } from "../../src/errors.js";

// A request's form as a fixture holds it: a file part carries the length of
// its content in place of the content.
export type FixtureFormPart =
  | { readonly name: string; readonly value: string }
  | {
      readonly name: string;
      readonly filename: string;
      readonly contentType: string;
      readonly bytes: number;
    };

export interface Fixture {
  readonly name: string;
  readonly operation: string;
  readonly origin: "derived" | "recorded";
  readonly source: string;
  readonly request: {
    readonly method: NudgeHttpMethod;
    readonly path: string;
    readonly query?: Readonly<Record<string, string>>;
    readonly body?: unknown;
    readonly form?: readonly FixtureFormPart[];
  };
  readonly response: {
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: unknown;
  };
}

export type FixtureOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: NudgeErrorCode;
      readonly status: number;
      readonly nudgeErrCode: number | null;
      readonly notificationLogId: string | null;
    };

export const FIXTURES_DIR: string = resolve(
  import.meta.dirname,
  "..",
  "..",
  "fixtures",
);

// The fixtures the recorder does not write. Each is here for one of these reasons: its answer needs a
// state of the account the recorder cannot bring about (a recipient on a policy list, a record on
// WhatsApp, IVR or push, a nudge that is inactive, an empty balance, a limit that is spent) or
// mailboxes it does not have (the copies of an e-mail); it is a
// fault of Nudge that cannot be asked for; asking would do work that cannot be undone (an import, a
// launch) or needs an id the recorder cannot know (a template, a nudge, a session that is verified);
// its answer is a credential (a preference link) or content the scrubber cannot clean (the body of a
// message); or the SDK refuses to make the request, so only a hand-built body asks it.
export const PERMANENTLY_DERIVED: readonly string[] = [
  "batch.import.created",
  "batch.import.empty-columns",
  "batch.import.exception",
  "batch.import.group-zero",
  "batch.import.row-mismatch",
  "batch.launch.launched",
  "batch.launch.nudge-not-found",
  "batch.launch.realtime-refused",
  "batch.launch.scheduled",
  "batch.launch.unauthorized",
  "otp.send.replay",
  "otp.send.session-zero",
  "otp.verify.blocked",
  "otp.verify.expired",
  "otp.verify.unauthorized",
  "otp.verify.unknown-session",
  "otp.verify.verified",
  "preferences.get.other-channels",
  "preferences.history.null-type",
  "preferences.link.created",
  "preferences.link.refused",
  "preferences.update.phone-required",
  "send.cc-too-many",
  "send.direct.email-inline",
  "send.direct.email-suppressed",
  "send.direct.email-template",
  "send.direct.sender-required",
  "send.direct.sms-inline",
  "send.direct.template-not-found",
  "send.direct.whatsapp-blocked",
  "send.direct.whatsapp-template",
  "send.do-not-call",
  "send.email-extras-accepted",
  "send.fanout-accepted",
  "send.fanout-rejected",
  "send.fault-in-200",
  "send.inactive-nudge",
  "send.ip-not-allowed",
  "send.ivr-accepted",
  "send.logid-empty",
  "send.logid-error-text",
  "send.logid-missing",
  "send.multi.leg-zero-code-errors",
  "send.multi.none-blocked",
  "send.multi.partial",
  "send.multi.ref-required",
  "send.no-consent",
  "send.not-enough-balance",
  "send.nudge-id-accepted",
  "send.rate-limited-account",
  "send.rate-limited-recipient",
  "send.reassigned-number",
  "send.recipient-failed",
  "send.server-error",
  "send.suppressed",
  "send.whatsapp-accepted",
  "send.whatsapp-tags-required",
  "stats.body.email",
  "stats.body.empty",
  "stats.body.exception",
  "stats.details.exception",
  "stats.details.null-merge-tags",
  "stats.details.whatsapp",
  "stats.list.clicks",
  "stats.list.invalid-nudge-id",
  "stats.list.push",
  "surveys.list.page",
];

export function placeholderId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

const OK: FixtureOutcome = { ok: true };

function fails(
  code: NudgeErrorCode,
  status: number,
  nudgeErrCode: number | null = null,
  notificationLogId: string | null = null,
): FixtureOutcome {
  return { ok: false, code, status, nudgeErrCode, notificationLogId };
}

export const FIXTURE_OUTCOMES: Readonly<Record<string, FixtureOutcome>> = {
  "batch.import.created": OK,
  "batch.import.empty-columns": fails("invalid", 500),
  "batch.import.exception": fails("server", 500),
  "batch.import.group-zero": fails("server", 200),
  "batch.import.row-mismatch": fails("invalid", 420),
  "batch.import.unknown-ref": fails("not-found", 400, 139),
  "batch.launch.launched": OK,
  "batch.launch.nudge-not-found": fails("not-found", 400),
  "batch.launch.realtime-refused": fails("invalid", 400),
  "batch.launch.scheduled": OK,
  "batch.launch.unauthorized": fails("unauthorized", 401, 101),
  "batch.launch.unknown-ref": fails("not-found", 400, 139),
  "otp.send.accepted": OK,
  "otp.send.replay": OK,
  "otp.send.session-zero": fails("server", 200),
  "otp.verify.blocked": OK,
  "otp.verify.expired": OK,
  "otp.verify.unauthorized": fails("unauthorized", 401, 101),
  "otp.verify.unknown-session": OK,
  "otp.verify.verified": OK,
  "otp.verify.wrong-code": OK,
  "preferences.get.found": OK,
  "preferences.get.other-channels": OK,
  "preferences.history.empty": OK,
  "preferences.history.found": OK,
  "preferences.history.null-type": OK,
  "preferences.link.created": OK,
  "preferences.link.refused": fails("invalid", 400),
  "preferences.update.accepted": OK,
  "preferences.update.phone-required": fails("invalid", 400, 1005),
  "preferences.update.refused": fails("invalid", 400, 1006),
  "send.accepted": OK,
  "send.all-unsubscribed": fails("rejected", 200, 138, placeholderId(1)),
  "send.cc-too-many": fails("invalid", 400, 118),
  "send.direct.email-inline": OK,
  "send.direct.email-suppressed": fails(
    "rejected",
    500,
    null,
    placeholderId(1),
  ),
  "send.direct.email-template": OK,
  "send.direct.sender-required": fails("invalid", 400),
  "send.direct.sms-inline": OK,
  "send.direct.template-not-found": fails("not-found", 400),
  "send.direct.whatsapp-blocked": fails("rejected", 200, 138),
  "send.direct.whatsapp-template": OK,
  "send.do-not-call": fails("rejected", 200, 148, placeholderId(1)),
  "send.duplicate-tag": fails("invalid", 400, 105),
  "send.email-extras-accepted": OK,
  "send.fanout-accepted": OK,
  "send.fanout-rejected": fails("rejected", 200, 138, placeholderId(1)),
  "send.fault-in-200": fails("server", 200),
  "send.inactive-nudge": fails("not-found", 400, 113),
  "send.ip-not-allowed": fails("unauthorized", 400, 102),
  "send.ivr-accepted": OK,
  "send.link-tag-refused": fails("invalid", 400, 104),
  "send.logid-empty": fails("rejected", 200),
  "send.logid-error-text": fails("invalid", 200),
  "send.logid-missing": fails("server", 200),
  "send.missing-merge-tag": fails("invalid", 400, 115),
  "send.multi.all-accepted": OK,
  "send.multi.leg-zero-code-errors": fails("rate-limited", 200),
  "send.multi.none-blocked": fails("rejected", 200, 138),
  "send.multi.none-failed": fails("not-found", 400, 139),
  "send.multi.partial": OK,
  "send.multi.ref-required": fails("not-found", 400, 139),
  "send.no-consent": fails("rejected", 200, 147, placeholderId(1)),
  "send.not-enough-balance": fails("invalid", 500),
  "send.nudge-id-accepted": OK,
  "send.problem-details": fails("invalid", 400),
  "send.rate-limited-account": fails("rate-limited", 429),
  "send.rate-limited-recipient": fails("rate-limited", 429),
  "send.reassigned-number": fails("rejected", 200, 149, placeholderId(1)),
  "send.recipient-failed": fails("rejected", 200, null, placeholderId(2)),
  "send.replay": OK,
  "send.server-error": fails("server", 500),
  "send.sms-accepted": OK,
  "send.sms-number-refused": fails("invalid", 400),
  "send.suppressed": fails("rejected", 200, 146, placeholderId(1)),
  "send.unauthorized-key": fails("unauthorized", 401, 101),
  "send.unknown-ref": fails("not-found", 400, 139),
  "send.whatsapp-accepted": OK,
  "send.whatsapp-tags-required": fails("invalid", 500),
  "stats.body.email": OK,
  "stats.body.empty": OK,
  "stats.body.exception": fails("server", 400),
  "stats.body.invalid-logid": fails("not-found", 200),
  "stats.details.exception": fails("server", 400),
  "stats.details.merge-tags": OK,
  "stats.details.null-merge-tags": OK,
  "stats.details.unknown-id": fails("not-found", 400, 137),
  "stats.details.whatsapp": OK,
  "stats.list.clicks": OK,
  "stats.list.invalid-nudge-id": fails("not-found", 400, 137),
  "stats.list.invalid-timezone": fails("invalid", 400, 136),
  "stats.list.push": OK,
  "stats.list.window": OK,
  "surveys.list.empty": OK,
  "surveys.list.page": OK,
};

export function loadFixture(name: string): Fixture {
  let text: string;
  try {
    text = readFileSync(resolve(FIXTURES_DIR, `${name}.json`), "utf8");
  } catch {
    throw new Error(`no fixture ${name}`);
  }
  const parsed = JSON.parse(text) as Omit<Fixture, "name" | "operation">;
  return { name, operation: name.slice(0, name.lastIndexOf(".")), ...parsed };
}

export function loadFixtures(): readonly Fixture[] {
  return readdirSync(FIXTURES_DIR)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .sort()
    .map((name) => loadFixture(name));
}

export function fixtureResponse(fixture: Fixture): NudgeResponse {
  return {
    status: fixture.response.status,
    headers: new Headers(fixture.response.headers),
    body: fixture.response.body,
  };
}

export function fixtureResponseText(fixture: Fixture): string {
  const { body } = fixture.response;
  if (body === null) return "";
  if (typeof body === "string") return body;
  return JSON.stringify(body);
}

export const HYGIENE_PATTERNS: {
  readonly guid: RegExp;
  readonly placeholderGuid: RegExp;
  readonly email: RegExp;
  readonly phone: RegExp;
  readonly authorization: RegExp;
  readonly traceId: RegExp;
  readonly url: RegExp;
} = {
  guid: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
  placeholderGuid: /^00000000-0000-4000-8000-\d{12}$/,
  email: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  phone: /(?<![\dA-Za-z])\+?\d{10,15}(?![\dA-Za-z])/g,
  authorization: /authorization["'\x60]?\s*:\s*["'\x60]/i,
  traceId: /\b[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}\b/gi,
  url: /https?:\/\/[^\s"'<>\\]*[^\s"'<>\\.,;:!?)\]]/gi,
};

// The one trace id public content holds, whatever trace an answer came from.
export const PLACEHOLDER_TRACE_ID: string =
  "00-00000000000000000000000000000001-0000000000000001-00";

// The hosts a fixture may name: the one reserved for examples, and the one of the standards a problem
// answer links to.
const FIXTURE_HOSTS: readonly string[] = ["example.com", "tools.ietf.org"];

export interface HygieneViolations {
  readonly guids: readonly string[];
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  readonly authorization: boolean;
  readonly traceIds: readonly string[];
}

export function findHygieneViolations(text: string): HygieneViolations {
  const { guid, placeholderGuid, email, phone, authorization, traceId } =
    HYGIENE_PATTERNS;
  const guids = (text.match(guid) ?? []).filter(
    (match) => !placeholderGuid.test(match),
  );
  const emails = (text.match(email) ?? []).filter(
    (match) => !match.endsWith("@example.com"),
  );
  const phones = (text.replace(guid, " ").match(phone) ?? []).filter(
    (match) => !(match.startsWith("+1555") || match.startsWith("1555")),
  );
  const traceIds = (text.match(traceId) ?? []).filter(
    (match) => match !== PLACEHOLDER_TRACE_ID,
  );
  return {
    guids,
    emails,
    phones,
    authorization: authorization.test(text),
    traceIds,
  };
}

// The links of a fixture that lead anywhere but to an example or to a standard. A document may link
// where it likes; a fixture is an answer, and a link in an answer belongs to an account.
export function findForeignUrls(text: string): readonly string[] {
  return (text.match(HYGIENE_PATTERNS.url) ?? []).filter((match) => {
    let host: string;
    try {
      host = new URL(match).hostname.toLowerCase();
    } catch {
      return true;
    }
    return !FIXTURE_HOSTS.some(
      (known) => host === known || host.endsWith(`.${known}`),
    );
  });
}

// What public content never holds, by shape alone: a path to a source file
// in a language this repository is not written in, with or without line
// numbers; a dotted name under the product's own namespace; a class named
// for its role; or a path on the machine of whoever wrote the content. The
// role names are joined here so that this file passes its own test.
const OTHER_SOURCE_FILES = [
  "cs",
  "fs",
  "vb",
  "java",
  "kt",
  "scala",
  "go",
  "py",
  "rb",
  "php",
  "rs",
  "swift",
  "sql",
].join("|");
const ROLE_SUFFIXES = ["Contr" + "oller", "Serv" + "ice"].join("|");
const NAMESPACE = "Nudge";

export const SERVER_REFERENCE_PATTERNS: readonly RegExp[] = [
  new RegExp(`[\\w./-]*\\.(?:${OTHER_SOURCE_FILES})\\b(?::[\\d, :-]+)?`, "g"),
  new RegExp(`\\b${NAMESPACE}\\.[A-Z]\\w*[\\w./]*`, "g"),
  new RegExp(`\\b\\w*(?:${ROLE_SUFFIXES})\\b`, "g"),
  /\/(?:Users|home)\/[\w.-]+/g,
];

// JavaScript's own names that end like a class named for its role.
export const SERVER_REFERENCE_EXCEPTIONS: readonly string[] = [
  "Abort" + "Contr" + "oller",
];

export function findServerReferences(text: string): readonly string[] {
  return SERVER_REFERENCE_PATTERNS.flatMap(
    (pattern) => text.match(pattern) ?? [],
  ).filter((match) => !SERVER_REFERENCE_EXCEPTIONS.includes(match));
}

// A fixture's source says, from the caller's side, what the fixture shows:
// "Derived: " or "Recorded: ", as its origin, and then a plain sentence.
export const FIXTURE_SOURCE: RegExp = /^(Derived|Recorded): \S.*[^\s.:;,]$/;
