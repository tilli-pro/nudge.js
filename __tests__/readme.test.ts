import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const README = readFileSync(
  resolve(import.meta.dirname, "..", "README.md"),
  "utf8",
);

const NUDGE_HOSTS = /[a-z0-9-]+\.nudge\.net/g;

const ROOT = resolve(import.meta.dirname, "..");

// The notes of every release: the pending changesets and the changelog they
// are moved to.
const RELEASE_NOTES = [
  ...readdirSync(resolve(ROOT, ".changeset"))
    .filter((file) => file.endsWith(".md") && file !== "README.md")
    .sort()
    .map((file) => `.changeset/${file}`),
  "CHANGELOG.md",
]
  .map((file) => readFileSync(resolve(ROOT, file), "utf8"))
  .join("\n");

const SOURCE_WORD = /\bsource\b/i;
const ENROLLMENT = /enrol+ment/i;

// Fields of the answer to createLink that the SDK does not return.
const UNREAD_LINK_FIELDS = [
  "eBillUrl",
  "installmentPlanUrl",
  "autoPayUrl",
  "budgetBillUrl",
];

function section(heading: string): string {
  const found = README.split(/^## /m)
    .slice(1)
    .find((part) => part.startsWith(`${heading}\n`));
  if (found === undefined) {
    throw new Error(`README has no section ${heading}`);
  }
  return found;
}

function flat(text: string): string {
  return text.replace(/\s+/g, " ");
}

describe("README.md", () => {
  it("has its sections in order", () => {
    const headings = [...README.matchAll(/^## (.+)$/gm)].map(
      (match) => match[1],
    );
    expect(headings).toEqual([
      "Install",
      "Client",
      "Send",
      "Direct send",
      "Multi-channel send",
      "OTP",
      "Idempotency",
      "Stats",
      "Preferences",
      "Batch import and launch",
      "Surveys",
      "Errors",
      "Testing with the fake transport",
      "Migrating from 0.2.0",
      "Security notes",
      "Licence",
    ]);
  });

  it("names every runtime export", () => {
    for (const name of [
      "createNudgeClient",
      "createHttpTransport",
      "createFakeTransport",
      "isNudgeError",
      "NudgeError",
      "DEFAULT_BASE_URL",
    ]) {
      expect(README, name).toContain(name);
    }
  });

  it("tabulates the nine error codes with their retryable flag", () => {
    const errors = section("Errors");
    const codes: readonly (readonly [string, "yes" | "no" | "when safe"])[] = [
      ["unauthorized", "no"],
      ["not-found", "no"],
      ["invalid", "no"],
      ["rejected", "no"],
      ["conflict", "no"],
      ["rate-limited", "yes"],
      ["server", "when safe"],
      ["network", "when safe"],
      ["timeout", "when safe"],
    ];
    for (const [code, retryable] of codes) {
      const row = new RegExp(
        `^\\| \`${code}\` \\|[^|]+\\| ${retryable} \\|$`,
        "m",
      );
      expect(errors, code).toMatch(row);
    }
    expect(flat(errors)).toContain(
      "repeating this exact call cannot do the work twice",
    );
  });

  it("names the five policy outcomes on the rejected row", () => {
    const row = section("Errors")
      .split("\n")
      .find((line) => line.startsWith("| `rejected` |"));
    for (const fragment of [
      "unsubscribed (`nudgeErrCode` 138)",
      "suppressed (146)",
      "no consent (147)",
      "do-not-call list (148)",
      "reassigned number (149)",
    ]) {
      expect(row, fragment).toContain(fragment);
    }
  });

  it("documents every enumerable field of the error", () => {
    const text = flat(section("Errors"));
    for (const field of [
      "`code`",
      "`operation`",
      "`status`",
      "`retryable`",
      "`transient`",
      "`retryAfterSeconds`",
      "`nudgeErrCode`",
      "`notificationLogId`",
      "`fanOut`",
      "`serverMessage`",
    ]) {
      expect(text, field).toContain(field);
    }
    expect(text).toContain("a repeat would send it again");
  });

  it("states each idempotency rule", () => {
    const text = flat(section("Idempotency"));
    for (const phrase of [
      "The caller generates the key; the SDK never does",
      "unique in the whole Nudge account",
      "whatever the ref and the channel",
      "survives a database reset",
      "never two at the same time",
      "a repeat can send those channels again",
      "treat those three as not safe to repeat",
      "a repeat of a send that failed sends again",
      "not durable deduplication",
      "keeps its own record of what it sent",
      "same key",
      "`retryable`",
      "Without a key `retryable` is `false`",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says what Nudge does with the end of a stats window", () => {
    const text = flat(section("Stats"));
    expect(text).toContain("wall time");
    expect(text).toContain("to + 24 hours");
    expect(text).toContain("entries.length < top");
  });

  it("documents the stats channels, clicks, the nudge filter and the body", () => {
    const text = flat(section("Stats"));
    for (const phrase of [
      '`"email"`, `"sms"`, `"whatsapp"`, `"push"` and `"ivr"`',
      "`deviceToken`",
      "`includeClicks: true`",
      "With clicks `top` is 1 to 25",
      "rejects as `not-found` (`nudgeErrCode` 137)",
      "nudge.stats.body(",
      "`content` is `null`",
      "`Invalid LogId`",
      "Nudge has no details for a push log",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says which stats filters are refused", () => {
    const text = flat(section("Stats"));
    for (const phrase of [
      "A filter the channel cannot apply is refused as `invalid` before a request",
      '`email` filters on `"email"` only',
      '`phone` on `"sms"`, `"whatsapp"` and `"ivr"` only',
      "A log id goes alone",
      "A blank log id is refused too",
      "`recipientId` and `email` are text when given",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    // The rule is stated from the caller's side, with no account of what
    // becomes of a filter that is refused.
    for (const phrase of [
      "ignored, not refused",
      "not be applied",
      "meant to leave out",
    ]) {
      expect(text, phrase).not.toContain(phrase);
    }
    const migration = flat(section("Migrating from 0.2.0"));
    expect(migration).toContain("Fix any `stats.list` that 1.0 refuses");
    expect(migration).toContain(
      "a `recipientId` or an `email` that is not text",
    );
    expect(migration).not.toContain("not have been applied");
  });

  it("documents the four preference flags and the phone rule", () => {
    const text = flat(section("Preferences"));
    for (const phrase of [
      "`email`, `sms`, `whatsapp` and `ivr`",
      "a flag left out leaves that channel alone",
      "A change that sets no flag is refused",
      "`phone` is required when any change sets `sms`, `whatsapp` or `ivr`",
      "one number serves all three",
      "A `recipientId` that is given must be filled",
      "a blank one is refused as `invalid` before any request",
      "`recipientId` is the only reliable key",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents history rows without a category", () => {
    const text = flat(section("Preferences"));
    for (const phrase of [
      "`PreferenceHistoryEntry`",
      "newest first",
      "A history row can have no category",
      "`preferenceType` is `null`",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents createLink, its defaults and the short link's own expiry", () => {
    const text = flat(section("Preferences"));
    for (const phrase of [
      "nudge.preferences.createLink({",
      "`PreferenceLinkInput`",
      "`PreferenceLink`",
      "`recipientId` or `parentRecipientId`",
      "`{ url }`",
      "`categories`",
      "at least one",
      "An empty `categories` is refused",
      "A blank type is refused as `invalid`",
      "exact case",
      "not the external preference ref",
      "`hideHeader`",
      "Nudge hides the page's header unless you pass `hideHeader: false`",
      "`longUrl: true`",
      "`expiresInMinutes`",
      "1 to 525600",
      "the account's link lifetime",
      "A short link has an expiry of its own",
      "whichever comes first",
      "`RecipientId`, `RecipientType`, `ParentRecipientId`, `ParentRecipientType`, `UrlExpiryInMinutes` and `EmailAddress`",
      "Every call makes a new link",
      "`Something went wrong.`",
      "`createLink`, `get` and `history` reject as `server`",
      "at most 256 characters",
      "`customerName` 256 and `email` 320",
      "at most 500 fields",
      "has the `operation` `preferences.link`",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    expect(text).not.toContain("would not narrow");
    expect(flat(section("Errors"))).toContain("a new preference link");
  });

  it("gives createLink no source and its result no field but url", () => {
    const text = flat(section("Preferences"));
    expect(text).toContain(
      "`customerName`, `email` and `customFields` are optional",
    );
    expect(text).not.toMatch(SOURCE_WORD);
    expect(text).not.toMatch(ENROLLMENT);
    for (const field of UNREAD_LINK_FIELDS) {
      expect(README, field).not.toContain(field);
    }
  });

  it("says in the release notes that createLink resolves the link alone", () => {
    expect(flat(RELEASE_NOTES)).toContain(
      "`client.preferences.createLink` resolves `{ url }`, a link to the recipient's preference page",
    );
    expect(RELEASE_NOTES).not.toMatch(ENROLLMENT);
    for (const field of UNREAD_LINK_FIELDS) {
      expect(RELEASE_NOTES, field).not.toContain(field);
    }
  });

  it("documents the default API root and the default timeout", () => {
    const text = flat(section("Client"));
    for (const phrase of [
      "https://app.nudge.net/api",
      "For another environment, pass as `baseUrl` the root your Nudge contact gave you",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    expect(text).toContain("10 seconds");
  });

  it("names no API host other than the production default", () => {
    const hosts = README.match(NUDGE_HOSTS) ?? [];
    expect(hosts.length).toBeGreaterThan(0);
    expect(hosts.filter((host) => host !== "app.nudge.net")).toEqual([]);
  });

  it("documents the ceilings of timeoutMs", () => {
    const text = flat(section("Client"));
    for (const phrase of [
      "`600_000` (10 minutes)",
      "`1_800_000` (30 minutes)",
      "is refused as `invalid`",
      "never lowered",
      "`batch.import` waits 120 seconds",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    expect(README).not.toContain("2_147_483_647");
    expect(README).not.toContain("is used as given");
  });

  it("says what counts as blank", () => {
    const text = flat(section("Client"));
    for (const phrase of [
      "only of white space is blank",
      "U+0085",
      "U+001C to U+001F",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says an unknown template of a direct send is not-found on every channel", () => {
    const text = flat(section("Direct send"));
    expect(text).toContain(
      "An id that names no template of the account rejects as `not-found`, on every channel",
    );
    expect(text).toContain("one that is not approved rejects as `invalid`");
    expect(text).not.toContain("unknown or not approved");
  });

  it("holds the tags of a collection row to the rules of mergeTags", () => {
    const text = flat(section("Send"));
    expect(text).toContain(
      "The names of a row follow the rules of `mergeTags`: no `%`, and unique in their row ignoring case",
    );
  });

  it("calls a preference link a credential", () => {
    const text = flat(section("Security notes"));
    for (const phrase of [
      "`preferences.createLink`",
      "whoever holds it",
      "until it expires",
      "treat it as a credential",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents send by ref or by id, one recipient per call", () => {
    const text = flat(section("Send"));
    for (const phrase of [
      "nudge.send({",
      "`externalRef`",
      "`nudgeId`",
      "exactly one of the two",
      "One call sends one channel to one recipient",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("tabulates the four send channels with their address and idempotency", () => {
    const send = section("Send");
    const channels: readonly (readonly [string, string, "yes" | "no"])[] = [
      ["email", "to\\.email", "yes"],
      ["sms", "to\\.phone", "yes"],
      ["whatsapp", "to\\.phone", "no"],
      ["ivr", "to\\.phone", "no"],
    ];
    for (const [channel, address, idempotency] of channels) {
      const row = new RegExp(
        `^ *\\| \`"${channel}"\` \\| \`${address}\` \\| ${idempotency} \\|`,
        "m",
      );
      expect(send, channel).toMatch(row);
    }
    const text = flat(send);
    for (const phrase of [
      "Push is not a send channel",
      "a failed WhatsApp or IVR send is never `retryable`",
      "every tag value must be filled",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents the e-mail extras and collections", () => {
    const text = flat(section("Send"));
    for (const phrase of [
      "`cc`",
      "`bcc`",
      "at most 3 addresses",
      "`attachments`",
      "`Uint8Array`",
      "the SDK base64-encodes",
      "`fileName`",
      "`mimeType`",
      "`application/pdf`",
      "the attachments stored on the nudge",
      "`collections`",
      "body, not the subject",
      "`EmailExtras`",
      "`SendCollections`",
      "e-mail only",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says WhatsApp and IVR have no idempotency", () => {
    const text = flat(section("Idempotency"));
    expect(text).toContain("WhatsApp and IVR have none");
    expect(text).toContain("e-mail and SMS");
  });

  it("documents the three content forms of a direct send", () => {
    const text = flat(section("Direct send"));
    for (const phrase of [
      "nudge.sendDirect({",
      "`content`",
      "`templateId`",
      "`{ subject, html }`",
      "`{ text }`",
      "e-mail, SMS and WhatsApp",
      "WhatsApp has no inline content",
      "sent exactly as written",
      "`%Name%`",
      "takes no `mergeTags`",
      "the subject is required",
      "one `@`",
      "`DirectSendInput`",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents the sender rules of a direct send", () => {
    const text = flat(section("Direct send"));
    for (const phrase of [
      "`from`",
      "`from.email`",
      "`from.name`",
      "`from.phone`",
      "`replyTo`",
      "Some accounts must name a sender",
      "rejects as `invalid`",
      "the SDK sends `from.email` in its place",
      "a verified number of the account",
      "no sender field",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says what a direct send's result means and that it is never repeatable", () => {
    const text = flat(section("Direct send"));
    for (const phrase of [
      "accepted it, not that it was delivered",
      "`fanOut` is always `[]`",
      "one `@` with text on both sides",
      "`rejected`",
      "`notificationLogId`",
      "`not-found`",
      "Nudge keeps no idempotency key for a direct send",
      "never `retryable` on `server`, `network` or `timeout`",
      "No one-time code",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    expect(flat(section("Idempotency"))).toContain(
      "A direct send has none either",
    );
    expect(flat(section("Errors"))).toContain("a direct send");
  });

  it("documents direct sends on the fake", () => {
    const text = flat(section("Testing with the fake transport"));
    for (const phrase of ["`sendDirect`", "no catalogue", "is not in `sent`"]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents the input and the result shape of a multi-channel send", () => {
    const text = flat(section("Multi-channel send"));
    for (const phrase of [
      "nudge.sendMultiChannel({",
      "`MultiChannelSendInput`",
      "`MultiChannelSendResult`",
      "`channels`",
      "2 to 4",
      "`externalRef`",
      "no `nudgeId` form",
      "`to.email`",
      "`to.phone`",
      "Push is not",
      'outcome: "all-accepted"',
      '`"partial"`',
      "`legs`",
      "one leg for each channel, in the order of `channels`",
      "`{ channel, accepted: true, notificationLogId }`",
      "`{ channel, accepted: false, code, nudgeErrCode, notificationLogId }`",
      "accepted it, not that it was delivered",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents partial sends and the error of a send with no accepted leg", () => {
    const text = flat(section("Multi-channel send"));
    for (const phrase of [
      "A partial send resolves",
      "check `outcome`",
      "When no leg was accepted the call rejects",
      "`fanOut`",
      "`rejected` when every leg is a policy outcome",
      "the first leg, in request order, that failed for another reason",
      "`nudgeErrCode` and `serverMessage` are that leg's",
      "`not-found`",
      "HTTP 200",
      "`server`",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says which legs a key covers and that a partial send is not retried", () => {
    const text = flat(section("Multi-channel send"));
    for (const phrase of [
      "1 to 198 characters",
      "does not protect one from the other",
      "covers the e-mail and SMS legs only",
      "WhatsApp and IVR legs are sent again",
      "Do not repeat a partial send",
      "send the channels that failed",
      "never `retryable` on `server`, `network` or `timeout`",
      "`retryable` only as `rate-limited`",
      "every other leg was answered and none was accepted",
      "No one-time code",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    expect(flat(section("Idempotency"))).toContain("`sendMultiChannel`");
    const errors = flat(section("Errors"));
    expect(errors).toContain("a multi-channel send");
    expect(errors).toContain("every leg of a `sendMultiChannel`");
    expect(errors).toContain("`send.multi`");
  });

  it("documents multi-channel sends on the fake", () => {
    const text = flat(section("Testing with the fake transport"));
    for (const phrase of [
      "`sendMultiChannel`",
      "`nudgeErrCode` 139",
      "`nudgeErrCode` 115",
      "one tag set",
      "is not in `sent`",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents the four channels of the fake", () => {
    const text = flat(section("Testing with the fake transport"));
    for (const phrase of [
      '"whatsapp"',
      '"ivr"',
      "replays nothing on WhatsApp and IVR",
      "attachments as bytes",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents the OTP pair and what Nudge does with a code", () => {
    const text = flat(section("OTP"));
    for (const phrase of [
      "nudge.otp.send({",
      "nudge.otp.verify({",
      "`otpSessionId`",
      "`expiresAt`",
      "`%OTP%`",
      "e-mail or SMS",
      "pass a new key to send a new code",
      "A check is never `retryable`",
      "fewer digits than `length`",
      "sends its numeric value",
      "do not build a lockout of your own on it",
      "the count of guesses left that Nudge answers, never below 0",
      "A code is a transactional message",
      "`attemptsLeft`",
      '"wrong-code"',
      '"expired"',
      '"blocked"',
      '"unknown-session"',
      "without a request",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says attemptsLeft goes down and stops at 0", () => {
    const text = flat(section("OTP"));
    expect(text).toContain(
      "`attemptsLeft` goes down as wrong guesses are made, never below 0, and is 0 for every reason other than `wrong-code`",
    );
    expect(text).not.toContain("counts down with each wrong guess");
  });

  it("documents the attempts of the fake", () => {
    const text = flat(section("Testing with the fake transport"));
    for (const phrase of [
      "A session of the fake takes 5 wrong guesses",
      "`attemptsLeft` counts 4, 3, 2, 1, 0 over them",
      "every check after the fifth answers `blocked`, the right code included",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents the codes the fake issues", () => {
    const text = flat(section("Testing with the fake transport"));
    for (const phrase of [
      "`otps`",
      "`100001`",
      "lists the tag `OTP`",
      "Every operation other than `send`, `sendDirect`, `sendMultiChannel`, `otp.send`, `otp.verify`, `batch.import` and `batch.launch`",
      "That includes `surveys.list`",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents the two calls of a batch and the file's identity", () => {
    const text = flat(section("Batch import and launch"));
    for (const phrase of [
      "A batch is two calls",
      "nudge.batch.import({",
      "nudge.batch.launch({",
      "`ContactImportInput`",
      "`ContactImportResult`",
      "`LaunchInput`",
      "`{ recipientGroupId }`",
      "No token joins the two calls",
      "`recipientGroupId` is not an input of `launch`",
      '`"email"`, `"sms"`, `"whatsapp"`, `"push"` and `"ivr"`',
      "`externalRef`",
      "`nudgeIds`",
      "The file name is the identity of the import",
      "replaces the earlier file",
      "resolves the same `recipientGroupId`",
      "ends in a lower-case `.csv`",
      "at most 150 characters before that ending",
      "`Uint8Array` or a string",
      "UTF-8",
      "200 MiB",
      "Nudge may refuse a smaller file",
      "never reuse the name of a file that a scheduled nudge still waits to send",
      "`EmailAddress`",
      "`PhoneNumber`",
      "`RecipientId`",
      "a column whose name holds one is not recognised",
      "`delimiter`",
      "a tab-separated file cannot be imported",
      "a header and no contacts",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says an import can arm a nudge and how a launch is scheduled", () => {
    const text = flat(section("Batch import and launch"));
    for (const phrase of [
      "An import can arm a nudge by itself",
      "with no `launch` call",
      "resolves `undefined`",
      "Nudge answers no handle",
      "`nudgeId`",
      "Without `schedule` the nudge runs now",
      "`{ at, timeZone }`, both or neither",
      "`2027-01-05T09:00:00`",
      "IANA id",
      "A time in the past rejects as `invalid`",
      "one that its clocks skip rejects as `server`",
      "Do not launch a nudge that is already scheduled or running",
      "import its file before you launch it",
      "use `send` for it",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says neither batch call is retried, and what its errors can hold", () => {
    const text = flat(section("Batch import and launch"));
    for (const phrase of [
      "Never retry either call automatically",
      "never `retryable` on `server`, `network` or `timeout`, only as `rate-limited`",
      "look at the nudge before you repeat the call",
      "120 seconds",
      "A `timeoutMs` passed with the call replaces it, up to 30 minutes",
      "HTTP 420",
      "HTTP 500",
      "`Import Failure, please contact with our support`",
      "`not-found` (`nudgeErrCode` 139)",
      "`nudgeErrCode` 112 or with none",
      "look at the nudge before you use that file name again",
      "The error text can hold file content",
      "quotes the row",
      "Do not log it",
      "Either call can reject as `rate-limited`",
      "`batch.import` and `batch.launch`",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    const errors = flat(section("Errors"));
    expect(errors).toContain("A batch import and a launch never are either");
    expect(errors).toContain("quote a row of an imported file");
    expect(flat(section("Client"))).toContain(
      "`batch.import` waits 120 seconds",
    );
  });

  it("documents imports and launches on the fake", () => {
    const text = flat(section("Testing with the fake transport"));
    for (const phrase of [
      "`batch.import` and `batch.launch` look for their nudge in the catalogue",
      "on any of the five channels",
      "Group ids count up from 1",
      "the same `fileName` answers the same id",
      "does not parse the file",
      "Neither is in `sent`",
      "an import and a launch do",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents the survey query, its window and its paging", () => {
    const text = flat(section("Surveys"));
    for (const phrase of [
      "nudge.surveys.list({",
      "`SurveyQuery`",
      "`SurveyPage`",
      "matched exactly",
      "resolves `{ entries: [] }`",
      "cannot be told apart",
      "sends each as a UTC instant",
      "`[from, to + 24 hours)`",
      "starts 7 days ago",
      "`from` cannot be later than `to`",
      "1 to 100",
      "There is no total",
      "`entries.length < top`",
      "not the order of submission",
      "`{ recipientId, submittedAt, answers }`",
      "`{ id, name, value }`",
      "tell answers apart by `id`",
      "always safe to repeat",
      "`surveys.list`",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("documents nudgeId on a fake template", () => {
    const text = flat(section("Testing with the fake transport"));
    expect(text).toContain("nudgeId: 41");
    expect(text).toContain("`nudgeErrCode` 112");
  });

  it("names the whole scope before the first section", () => {
    const intro = flat(README.slice(0, README.indexOf("\n## ")));
    for (const phrase of [
      "email, SMS, WhatsApp or IVR",
      "without a nudge",
      "several channels at once",
      "one-time codes",
      "delivery stats",
      "recipient preferences",
      "contact file",
      "survey submissions",
      "safe to repeat",
      "fake transport",
    ]) {
      expect(intro, phrase).toContain(phrase);
    }
  });

  it("migrates from 0.2.0 in numbered points, in order", () => {
    expect(README).not.toContain("Migrating from 0.1.0");
    const migration = section("Migrating from 0.2.0");
    const list = migration.slice(migration.search(/^1\. /m));
    expect(list.match(/^\d+\. /gm)).toHaveLength(13);
    let from = 0;
    for (const fragment of [
      "Rename `sendByTemplate` to `send`",
      "Rename `SendByTemplateInput` to `SendInput`",
      "Replace `NudgeLogChannel` with `NudgeChannel`",
      "In each `catch`",
      "Remove the `null` case of `SendResult.notificationLogId`",
      "In each retry loop",
      "Add a null test where `preferenceType`",
      "Fix any `preferences.update`",
      "Fix any `stats.list`",
      "Lower any `timeoutMs` above 10 minutes",
      "Update strict-equality tests",
      "In a custom transport",
      "Replace raw requests to Nudge with the new methods",
    ]) {
      const at = list.indexOf(fragment, from);
      expect(at, fragment).toBeGreaterThanOrEqual(from);
      from = at + 1;
    }
  });

  it("tabulates every breaking change of 1.0 before the steps", () => {
    const migration = section("Migrating from 0.2.0");
    const table = migration.slice(0, migration.search(/^1\. /m));
    expect(table).toMatch(/^\| 0\.2\.0 \| 1\.0 \| Who notices \|$/m);
    const rows = table
      .split("\n")
      .filter((line) => line.startsWith("| ") && !line.startsWith("| 0.2.0"));
    expect(rows).toHaveLength(23);
    for (const row of rows) {
      expect(row.split(" | "), row).toHaveLength(3);
    }
    const text = flat(table);
    for (const phrase of [
      "`client.sendByTemplate(input)`",
      "`client.send(input)`",
      "`NudgeRecipient`",
      "`SendResult.notificationLogId` can be `null`",
      "146, 147, 148 and 149",
      "an unsubscribed one (138) rejects as `rejected` with no log id",
      "A `NotificationLogEntry` has no `clicks` and no `deviceToken`",
      "a `notificationLogId` beside `recipientId`",
      "`retryable` is `true` for every `rate-limited`, `server`, `network` and `timeout`",
      "`transient`",
      "`fanOut`",
      "`NudgeLogChannel`",
      "`webform`, `print` and `wallet`",
      "`PreferenceHistoryEntry[]`",
      "a whitespace-only `recipientId`",
      "`deviceToken`",
      "`clicks`",
      "`errors[]`",
      "`Failed to send email: <log id>`",
      '`"whatsapp"`',
      "`Errors: null` and `Statuses: {}`",
      "`nudgeErrCode` 139",
      "`form`",
      "`600_000`",
      "U+0085",
      "`otp`, `batch` and `surveys`",
      "reaches the caller as thrown",
      "the client decides its `retryable` from the call",
      "A transport that ignores `request.signal`",
      "an e-mail change with neither `recipientId` nor `email`",
      "`nudgeErrCode` 139 and 115",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says what 1.0 leaves unchanged", () => {
    const text = flat(section("Migrating from 0.2.0"));
    for (const phrase of [
      "Unchanged:",
      "`createNudgeClient`",
      "`createHttpTransport`",
      "`createFakeTransport({ templates })`",
      "`DEFAULT_BASE_URL`",
      "`isNudgeError`",
      "the nine error codes",
      "no runtime dependencies",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says the SDK has no webhook helpers", () => {
    const text = flat(section("Security notes"));
    for (const phrase of [
      "The SDK has no webhook helpers",
      "neither verifies nor types a webhook",
      "untrusted input",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it("says what a custom transport owes its signal and what it may throw", () => {
    const text = flat(section("Client"));
    for (const phrase of [
      "should stop its work when `request.signal` aborts",
      "starts no request once the signal has aborted",
      "whether or not the transport watches it",
      "A transport may throw a `NudgeError`",
      "the client decides `retryable` from the call",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    const fake = flat(section("Testing with the fake transport"));
    for (const phrase of [
      "`timeoutMs` and `signal` apply to it as to any transport",
      "does not check its `method` or `path`",
      "any error code a response can give",
      "the fake answers it with `nudgeErrCode` 115 on both channels",
    ]) {
      expect(fake, phrase).toContain(phrase);
    }
  });

  it("says which preference updates are safe to repeat", () => {
    const text = flat(section("Preferences"));
    for (const phrase of [
      "A change that sets `email` needs the update's `recipientId` or `email`",
      "stored as a new record on every call",
      "never `retryable` on `server`, `network` or `timeout`",
    ]) {
      expect(text, phrase).toContain(phrase);
    }
    expect(flat(section("Errors"))).toContain(
      "a preference update that names its recipient by `recipientId` or by one address alone",
    );
  });

  it("names the old send method only where it tells a caller to rename it", () => {
    const outside = README.replace(`## ${section("Migrating from 0.2.0")}`, "");
    expect(outside.length).toBeLessThan(README.length);
    expect(outside).not.toContain("sendByTemplate");
    expect(outside).not.toContain("SendByTemplateInput");
  });
});

describe("the beta note", () => {
  // While the package is in pre-release mode the README says so, and it stops
  // saying so when the mode is left.
  const PRE = resolve(ROOT, ".changeset", "pre.json");
  const inBeta =
    existsSync(PRE) &&
    (JSON.parse(readFileSync(PRE, "utf8")) as { mode?: string; tag?: string })
      .mode === "pre";

  it("is in the README exactly while the package is in pre-release mode", () => {
    expect(README.includes("> **Beta.**")).toBe(inBeta);
    expect(README.includes("pnpm add @tilli.dev/nudge.js@beta")).toBe(inBeta);
    expect(README.includes("pnpm add @tilli.dev/nudge.js\n")).toBe(!inBeta);
  });
});
