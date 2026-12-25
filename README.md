# @tilli.dev/nudge.js

A typed TypeScript client for the [Nudge](https://nudge.net) API. It sends a nudge over email, SMS, WhatsApp or
IVR, on one channel or on several channels at once, and sends one message without a nudge. It sends and
checks one-time codes, reads delivery stats and the body of a sent message, reads and changes recipient
preferences, uploads the contact file of a batch and launches it, and reads survey submissions. Every
failure is one typed error that says whether the call is safe to repeat, and tests run against a fake
transport with no network.

> **Beta.** 1.0.0 is in beta: install it with the `beta` tag. The operations are built from the API's
> documented behaviour, and not every one has been checked against a live account yet, so a beta can still
> change in a breaking way. `latest` stays on 0.2.0 until 1.0.0 is stable.

## Install

```sh
pnpm add @tilli.dev/nudge.js@beta
```

Node 22 or later. The package is ESM only: load it with `import`. It is for servers only, because the API key
is a secret that must never reach a browser. It has no runtime dependencies.

## Client

Create one client per API key, at module scope, and share it:

```typescript
import { createNudgeClient } from "@tilli.dev/nudge.js";

const apiKey = process.env.NUDGE_API_KEY;
if (apiKey === undefined) throw new Error("NUDGE_API_KEY is not set");

export const nudge = createNudgeClient({ apiKey, baseUrl: process.env.NUDGE_BASE_URL });
```

| Option | Default | Meaning |
|---|---|---|
| `apiKey` | required | The raw key, without a `Bearer ` prefix. It is never logged. |
| `baseUrl` | `DEFAULT_BASE_URL`, `https://app.nudge.net/api` | The API root, which ends in `/api`. The SDK appends the versioned routes. |
| `timeoutMs` | 10 seconds (`10_000`) | The limit for each request, applied to any transport. A whole number from 1 to `600_000` (10 minutes). |
| `fetch` | `globalThis.fetch` | Builds the default HTTP transport only. Not allowed together with `transport`. |
| `transport` | the HTTP transport | Replaces the HTTP transport. Tests pass `createFakeTransport(...)`. |

The default root is production, `https://app.nudge.net/api`. For another environment, pass as `baseUrl` the
root your Nudge contact gave you. A root without `/api` reaches no route: Nudge answers 404 and the call
fails as `invalid`.

`apiKey` is the raw key exactly as Nudge issued it: the transport sends it unchanged as the `authorization`
header value, which is what Nudge's API accepts. Do not add `Bearer `: a key with an internal space, or any
character inside it that is not a visible ASCII one, is refused as `invalid`, so
`createNudgeClient({ apiKey: "Bearer abc" })` throws.

Options are checked when the client is created: a bad option throws a `NudgeError` with code `invalid` at once.
Every method takes an optional `{ signal, timeoutMs }` as its last argument:

```typescript
await nudge.stats.list({ channel: "email", timeZone: "Etc/UTC" }, { timeoutMs: 30_000 });
```

- Aborting `signal` rejects the call with the signal's own reason, untouched.
- `timeoutMs` replaces the client's `timeoutMs` for that call only. It is a whole number of milliseconds
  from 1 to `600_000` (10 minutes), the same range as the client's own. Anything else is refused as
  `invalid` before a request is made: a value above the ceiling is never lowered to it.
- One call has a longer limit of its own: `batch.import` waits 120 seconds when the client's `timeoutMs` is
  shorter, and a `timeoutMs` passed with that call replaces it and can be up to `1_800_000` (30 minutes).

Wherever an id, an address, a ref or a key must be filled, text made only of white space is blank and is
refused as `invalid` before a request is made. White space is everything `String.prototype.trim` removes,
and also U+0085 and U+001C to U+001F.

`createHttpTransport({ apiKey, baseUrl, fetch })` builds the transport the client uses by default. It moves
bytes and never classifies a status; the client does that, so every transport behaves the same.

A transport receives a `NudgeRequest`, which carries a JSON `body`, a `form`, or neither, and never both.
`form` is a list of `NudgeFormPart`, in order: a text part `{ name, value }` or a file part
`{ name, filename, contentType, content }`, where `content` is a `Uint8Array`. A name can repeat. The HTTP
transport sends a `form` as `multipart/form-data` and refuses a request that has both a `body` and a `form`
as `invalid`. A custom transport must send `form` itself, to serve imports: one that reads only `body` sends
no file.

A custom transport should stop its work when `request.signal` aborts. The client holds every transport to
that signal itself: it starts no request once the signal has aborted, and a pending call rejects when the
signal aborts, as `timeout` or with the caller's reason, whether or not the transport watches it. A
transport may throw a `NudgeError` to refuse a request; it reaches the caller as thrown, except that the
client decides `retryable` from the call. A `server`, `network` or `timeout` error a transport throws is
therefore `retryable` only on a call that is safe to repeat (see Errors).

## Send

```typescript
const result = await nudge.send({
  externalRef: "welcome",
  channel: "email",
  to: { email: "recipient@example.com" },
  mergeTags: { firstName: "Sam", link: "https://example.com/start" },
  idempotencyKey: "billing-service:production:welcome:user-42:email",
  recipientId: "user-42",
});
// { accepted: true, notificationLogId: "00000000-0000-4000-8000-000000000001", fanOut: [] }
```

- A send names its nudge by `externalRef` or by `nudgeId`, exactly one of the two. Both together, or neither,
  does not compile and is refused as `invalid` before a request is made.
- `externalRef` is the nudge's `NudgeExternalRef`. Nudge looks it up per channel, so the email record and
  the SMS record are separate and share the ref.
- `nudgeId` is the id of a nudge record, a whole number above 0. Nudge looks it up among the records of the
  call's channel. Use it for a nudge that has no external ref:

  ```typescript
  await nudge.send({ nudgeId: 41, channel: "email", to: { email: "recipient@example.com" }, mergeTags: {} });
  ```

- One call sends one channel to one recipient. Two channels are two calls, or one `sendMultiChannel` call
  (see Multi-channel send). An address or number with a comma is refused as `invalid`: one call has one
  recipient.
- `channel` is one of four, and the type `SendInput` says per channel what `to` holds and whether an
  `idempotencyKey` is allowed:

  | `channel` | Address | `idempotencyKey` | E-mail extras |
  |---|---|---|---|
  | `"email"` | `to.email` | yes | yes |
  | `"sms"` | `to.phone` | yes | no |
  | `"whatsapp"` | `to.phone` | no | no |
  | `"ivr"` | `to.phone` | no | no |

  Other properties of `to` are ignored and never sent. A phone number carries its country code, for example
  `+15550100001`, and Nudge checks it against the account's country. Push is not a send channel: it has no
  address to send to.
- Nudge keeps no idempotency key on WhatsApp and IVR, so one is refused there as `invalid` and does not
  compile, and a failed WhatsApp or IVR send is never `retryable` on `server`, `network` or `timeout`: a
  repeat could send twice.
- On WhatsApp every tag value must be filled: Nudge fails a blank one, so it is refused as `invalid` before a
  request is made. The other channels accept an empty value.
- `mergeTags` is a record of tag names, without `%`, to string values. Names are unique ignoring case.
  Nudge refuses the tags it generates itself (such as `Unsubscribe`, `ManagePreferences` and `PaymentUrl`),
  and refuses a call that omits a tag the template uses. Extra tags are accepted.
- `recipientId` is stored on the log.
- The e-mail extras (the type `EmailExtras`) and `collections` are e-mail only. On another channel they do not
  compile and are refused as `invalid`:

  ```typescript
  await nudge.send({
    externalRef: "invoice",
    channel: "email",
    to: { email: "recipient@example.com" },
    mergeTags: { firstName: "Sam" },
    cc: ["accounts@example.com"],
    bcc: ["archive@example.com"],
    attachments: [{ fileName: "invoice.pdf", mimeType: "application/pdf", content: pdfBytes }],
    collections: { items: [{ name: "Tea", price: "4.50" }, { name: "Milk", price: "1.20" }] },
  });
  ```

  - `cc` and `bcc` are lists of at most 3 addresses each, one address per entry.
  - `attachments` is a list of one or more `{ fileName, mimeType, content }`. `content` is the file's raw
    bytes as a `Uint8Array` (a Node `Buffer` is one); the SDK base64-encodes them, so do not encode them
    yourself. `fileName` contains a `.` and no `/` or `\`. `mimeType` is one of the types Nudge allows (the
    type `AttachmentMimeType`): `image/jpeg`, `image/png`, `image/webp`, `video/mp4`, `video/3gpp`,
    `application/pdf`, `application/msword`, the two Office Open XML types for `.docx` and `.xlsx`, and
    `application/octet-stream`. Leave `attachments` out to send the attachments stored on the nudge; an empty
    list is refused as `invalid`. A request that is too large fails as `invalid`.
  - `collections` (the type `SendCollections`) maps a collection name to its rows, each row a record of tag
    names to string values. The names of a row follow the rules of `mergeTags`: no `%`, and unique in their
    row ignoring case. The template's body, not the subject, can loop over a collection by its name.
    Collection names are unique ignoring case. Nudge does not count a collection towards the tags a template
    requires, and fills no `%Tag%` from one.
- A resolved send means Nudge accepted it, not that it was delivered. Read delivery from the stats.
  `notificationLogId` is always the id of the one log Nudge created. An answer without exactly one log id is
  not a result: an empty id rejects as `rejected` (nothing was queued), an error text in its place as
  `invalid`, and a missing id or several ids as `server`.
- `fanOut` is `[]` unless a rule on the Nudge account sends the same nudge on other channels too. Then it holds
  one leg for each channel the rule added (see Errors).

## Direct send

`sendDirect` sends one message with no nudge: the call carries the content, as the id of a stored template or
as the text itself. It reaches e-mail, SMS and WhatsApp.

```typescript
const result = await nudge.sendDirect({
  channel: "email",
  to: { email: "recipient@example.com" },
  content: { subject: "Your receipt", html: "<p>Thank you, %firstName%.</p>" },
  mergeTags: { firstName: "Sam" },
  from: { email: "billing@example.com", name: "Billing" },
});
// { accepted: true, notificationLogId: "00000000-0000-4000-8000-000000000001", fanOut: [] }

await nudge.sendDirect({
  channel: "sms",
  to: { phone: "+15550100001" },
  content: { text: "Your order has shipped." },
  from: { phone: "+15550100002" },
});
```

The input is the type `DirectSendInput`, one variant per channel. `content` takes exactly one of three forms:

| `content` | Channels | Meaning |
|---|---|---|
| `{ templateId }` | e-mail, SMS, WhatsApp | A template stored in Nudge, by its id on that channel. |
| `{ subject, html }` | e-mail | The subject and the HTML body, both filled. |
| `{ text }` | SMS | The message text. |

- `templateId` is a whole number above 0. Each channel numbers its own templates. Nudge fills the template's
  tags from `mergeTags` and refuses a call that omits one the template uses, as `invalid`. An id that names no
  template of the account rejects as `not-found`, on every channel. A WhatsApp template must be approved;
  one that is not approved rejects as `invalid`.
- `{ subject, html }` is the only inline form of an e-mail. Nudge fills its `%Name%` tags from `mergeTags`.
  There is no plain-text form, and the subject is required.
- `{ text }` is sent exactly as written: Nudge fills no tag in inline SMS text. So text that holds a `%Name%`
  token is refused as `invalid` before a request is made, and this form takes no `mergeTags`: with them it
  does not compile and is refused. Use a stored template for an SMS with tags.
- WhatsApp has no inline content: it takes a `templateId` only, and every tag value must be filled, as for
  `send`.
- `mergeTags` follows the rules of `send`, and is required on every form but `{ text }`.
- One call sends to one recipient. `to.email` must hold one `@` with text on both sides; anything else is
  refused as `invalid` before a request is made.
- An e-mail takes `cc`, `bcc` and `attachments` with the rules of `send`. It takes no `collections`.
- No one-time code can be sent this way: use `otp.send`.

The sender:

- `from` is `{ email, name }` on e-mail, where `from.name` is optional, and `{ phone }` on SMS.
- Some accounts must name a sender. On such an account an e-mail without `from.email`, or an SMS without
  `from.phone`, rejects as `invalid`.
- `from.email` must be on a domain the account may send from. When you leave `replyTo` out the SDK sends
  `from.email` in its place.
- `from.phone` must be a verified number of the account, written exactly as Nudge holds it.
- WhatsApp has no sender field.
- A sender that is missing or not allowed rejects as `invalid`.

The result:

- The result is that of `send`. A resolved send means Nudge accepted it, not that it was delivered: read
  delivery from the stats.
- `fanOut` is always `[]`: an account rule adds no channel to a direct send.
- A recipient who is unsubscribed or suppressed rejects as `rejected`. `notificationLogId` is then the log
  Nudge wrote, on e-mail and SMS; on WhatsApp Nudge answers no log id and it is `null`. Nudge answers a
  suppressed e-mail address as a failure with HTTP 500; the SDK reads it as `rejected`, with the log id.
- Nudge keeps no idempotency key for a direct send, so `sendDirect` takes none: one is refused as `invalid`.
  A failed direct send is therefore never `retryable` on `server`, `network` or `timeout`: Nudge may have
  sent, and a repeat would send again. A caller that must send once keeps its own record.

## Multi-channel send

`sendMultiChannel` sends one nudge to one recipient on several channels in one call. Nudge sends each channel
by itself, in the order given, and answers what happened on each.

```typescript
const result = await nudge.sendMultiChannel({
  externalRef: "welcome",
  channels: ["email", "sms"],
  to: { email: "recipient@example.com", phone: "+15550100001" },
  mergeTags: { firstName: "Sam" },
  idempotencyKey: "billing-service:production:welcome:user-42",
});
// { outcome: "all-accepted",
//   legs: [
//     { channel: "email", accepted: true, notificationLogId: "00000000-0000-4000-8000-000000000001" },
//     { channel: "sms", accepted: true, notificationLogId: "00000000-0000-4000-8000-000000000002" },
//   ] }
```

The input is the type `MultiChannelSendInput`:

- `externalRef` names the nudge. Nudge looks it up once per channel, so each listed channel needs its own
  record with that ref. There is no `nudgeId` form: a `nudgeId` is refused as `invalid`.
- `channels` lists 2 to 4 distinct channels out of `"email"`, `"sms"`, `"whatsapp"` and `"ivr"`. Push is not
  one of them, as for `send`. One channel, or a channel listed twice, is refused as `invalid`.
- `to.email` is required when `"email"` is listed, and `to.phone` when any other channel is: one number
  serves SMS, WhatsApp and IVR. An address that no listed channel uses is refused, because it would be
  dropped.
- `mergeTags` is one set for every channel, with the rules of `send`. Each channel's template must find its
  tags in it; extra tags are accepted. When `"whatsapp"` is listed every value must be filled.
- `cc`, `bcc`, `attachments` and `collections` go to the e-mail leg, with the rules of `send`, and are
  refused when `"email"` is not listed.
- `recipientId` is stored on every log.
- No one-time code can be sent this way: use `otp.send`.

The result is the type `MultiChannelSendResult`:

- `legs` holds one leg for each channel, in the order of `channels`. A leg is
  `{ channel, accepted: true, notificationLogId }` or
  `{ channel, accepted: false, code, nudgeErrCode, notificationLogId }`, where `code` is one of the error codes
  (see Errors): `rejected` for a recipient who is unsubscribed, suppressed or otherwise blocked on that
  channel, with the log Nudge wrote; `not-found` when the ref has no record on that channel; `invalid`,
  `rate-limited` or `server` for the other failures.
- `outcome` is `"all-accepted"` when every leg was accepted and `"partial"` when at least one was and at
  least one was not.
- An accepted leg means Nudge accepted it, not that it was delivered. Read delivery from the stats, with the
  leg's `notificationLogId`.
- A partial send resolves: it is not an error, so check `outcome`, or each leg's `accepted`, before treating
  the call as done.
- When no leg was accepted the call rejects with a `NudgeError` whose `fanOut` holds every leg, in the same
  order. Its `code` is `rejected` when every leg is a policy outcome, and otherwise that of the first leg, in
  request order, that failed for another reason; `nudgeErrCode` and `serverMessage` are that leg's. A ref
  that has a record on none of the channels therefore rejects as `not-found`, with a leg for each. Nudge
  answers some of these with HTTP 200, so `status` can be 200 on such an error.
- A channel Nudge gave no answer for has a leg with the code `server`: nothing says whether it was sent.
- A call Nudge refuses as a whole, such as an unknown key or the account's rate limit, rejects as for `send`,
  with `fanOut` `[]`.

Keys and retries:

- `idempotencyKey` is 1 to 198 characters, two fewer than for `send`. A longer one is refused as `invalid`.
- The key covers the e-mail and SMS legs only. A repeat with the same key answers the first log ids of those
  two legs and sends nothing on them, while WhatsApp and IVR legs are sent again: Nudge keeps no key there.
  A key is refused when neither `"email"` nor `"sms"` is listed, because no leg would keep it.
- A key of `sendMultiChannel` is apart from a key of `send`: the same key on both does not protect one from
  the other.
- Do not repeat a partial send: the accepted channels would be sent again wherever no key covers them, and a
  leg that was blocked is checked again. Instead send the channels that failed, each with `send`.
- A failed multi-channel send is never `retryable` on `server`, `network` or `timeout`, key or not: some
  legs may have been sent, and a repeat would send the ones no key covers again. On a `server` error without
  legs Nudge may already have sent the first channels.
- It is `retryable` only as `rate-limited`: the account's limit refused the whole call, or a leg met the
  nudge's limit for the recipient while every other leg was answered and none was accepted. Then nothing was
  sent, and `retryAfterSeconds` is that leg's wait. If a channel has no answer the error is `server` instead.

## OTP

`otp.send` sends a one-time code that Nudge generates, and `otp.verify` checks what the person typed. The two
are used as a pair, joined by the session id:

```typescript
const sent = await nudge.otp.send({
  externalRef: "login-code",
  channel: "sms",
  to: { phone: "+15550100001" },
  mergeTags: { firstName: "Sam" },
  expirySeconds: 300,
});
// { accepted: true, notificationLogId: "00000000-0000-4000-8000-000000000001",
//   otpSessionId: 12345, expiresAt: "2026-12-25T10:06:00.000Z" }

const check = await nudge.otp.verify({ otpSessionId: sent.otpSessionId, code: "012345" });
if (check.verified) {
  // signed in
} else {
  // check.reason: "wrong-code" | "expired" | "blocked" | "unknown-session"; check.attemptsLeft
}
```

Sending:

- The input is that of `send`, by `externalRef` or `nudgeId`, to one recipient, on e-mail or SMS only: Nudge
  issues no code on another channel.
- The nudge's template must contain `%OTP%`, in the body and not only in the subject. Nudge fills it, so
  `mergeTags` holds the template's other tags and never one named `OTP`: that is refused as `invalid` before
  a request is made. A template without `%OTP%` rejects as `invalid`.
- `expirySeconds` is 1 to 86400 and Nudge's default is 60. `length` is the number of digits, 4 to 9, and
  Nudge's default is 6.
- The result carries `otpSessionId`, which `otp.verify` needs, and `expiresAt`, a UTC instant in ISO 8601, or
  `null` when Nudge's value cannot be read as a date. An answer without a session is not a result: it rejects
  as `server`.
- A code is a transactional message: an unsubscribe preference does not stop it. A suppressed address
  still rejects as `rejected`.
- With an `idempotencyKey`, a repeat answers the first send's session and sends nothing: no new message and no
  new code, even when that session has since been used or has expired. So a retry of a failed call passes the
  same key, and "resend the code" is a new call: pass a new key to send a new code. Without a key a failed
  send is not `retryable` on `server`, `network` or `timeout`, as for `send`.
- A new code does not cancel an earlier one: both sessions stay open until each is used or expires.
- A code can arrive with fewer digits than `length`, so do not require a fixed number of digits where the
  person types it.

Checking:

- `code` is the text the person typed, as a string. The SDK trims it and sends its numeric value.
- Every outcome of a check resolves; none of them is an error:

  | Result | Meaning |
  |---|---|
  | `{ verified: true }` | The code matches. The session is now used. |
  | `reason: "wrong-code"` | The code does not match. `attemptsLeft` is the count of guesses left that Nudge answers, never below 0. |
  | `reason: "expired"` | The session has run out, or its code was already verified. Nudge does not tell the two apart. |
  | `reason: "blocked"` | Too many wrong guesses. The session stays blocked until it expires. |
  | `reason: "unknown-session"` | No such session on this account. |

- `attemptsLeft` goes down as wrong guesses are made, never below 0, and is 0 for every reason other than
  `wrong-code`. It is a hint to show the person; do not build a lockout of your own on it.
- Text that cannot be a code (not 1 to 15 digits, or all zeros) resolves `wrong-code` with
  `attemptsLeft: null` without a request, and uses up no guess.
- A check is never `retryable`. A code verifies once, so repeating a check that did succeed answers `expired`:
  after a `server`, `network` or `timeout` error the outcome is unknown, and the safe way on is a new code.
- Keep the session id on your own record of the person's sign-in attempt and never accept one from the
  browser.

## Idempotency

An idempotency key makes a retry safe: a repeat of a send that already succeeded answers the first send's log
id instead of sending again.

- Nudge keeps keys for e-mail and SMS sends, and for OTP sends. WhatsApp and IVR have none: `send` takes no
  key on those channels, and a failed send there is never `retryable` on `server`, `network` or `timeout`.
  A direct send has none either, on any channel. `sendMultiChannel` takes a key of at most 198 characters
  that covers its e-mail and SMS legs only (see Multi-channel send).
- The caller generates the key; the SDK never does. A random key made inside the SDK would be different on
  every retry and protect nothing. A key is 1 to 200 characters and not blank; anything else is refused as
  `invalid` before a request is made.
- A key must be unique in the whole Nudge account, whatever the ref and the channel. Every caller and every
  deployment that uses the same Nudge account shares that space, so a key unique within the caller's own
  database is not enough: prefix it with the consumer and its deployment, and build it from a value that
  survives a database reset where ids restart. For example `billing-service:production:<invoice id>:<channel>`.
- A key protects a repeat made soon after a send that succeeded, and a repeat of a send that failed sends
  again. Make attempts one after the other, never two at the same time.
- A key is not durable deduplication. A caller that must send once keeps its own record of what it sent,
  and treats the key as protection for a quick retry only.
- A key covers the message you asked for. When a rule on the Nudge account sends the same nudge on other
  channels too (see `fanOut`), a repeat can send those channels again. The SDK cannot see such a rule from
  the request: after a `timeout`, a `network` error or a `server` error without legs, a send with a key
  says `retryable: true` all the same. On an account that has such a rule, treat those three as not safe
  to repeat.
- A retry passes the same key, and retries only an error whose `retryable` is `true` (see Errors). Without a
  key `retryable` is `false` on a `server`, `network` or `timeout` error, because Nudge may have sent and a
  repeat would send again.

## Stats

```typescript
const page = await nudge.stats.list({
  channel: "email",
  timeZone: "America/New_York",
  email: "recipient@example.com",
  from: "2026-10-11T00:00:00",
  to: "2026-10-11T23:59:59",
  top: 50,
});
for (const entry of page.entries) {
  console.log(entry.notificationLogId, entry.statusText, entry.scheduledOn);
}
```

- `from` and `to` are wall time in `timeZone` (an IANA name), written `YYYY-MM-DDTHH:mm:ss`. Do not pass
  `toISOString()`: it carries a `Z` and milliseconds and no zone. The times in the entries are wall time in
  the same zone.
- Nudge takes a list of IANA names for `timeZone`, not every one: a name outside the list rejects as
  `invalid` (`nudgeErrCode` 136), even when it is a valid IANA name. UTC is written `Etc/UTC`: the name
  `UTC` rejects. The SDK sends the name as given and checks only that it is filled, so try the zone you
  mean to use before you rely on it.
- Nudge returns the logs scheduled in `[from, to + 24 hours)`: it adds a day after `to`. The SDK sends `to`
  unchanged and does not compensate, so filter the entries if you need a hard end. Without `from` the window
  starts 7 days ago; without `to` it ends 24 hours from now.
- `top` is 1 to 100 (Nudge's default is 10) and `skip` is 0 or more. The page exposes no total: page until
  `entries.length < top`.
- `phone` is sent as its digits only, the form in which a logged number is matched.
  `status` is Nudge's numeric log status. `recipientId` filters by id. `recipientId` and `email` are
  text when given: any other value, `null` included, is refused as `invalid`. Leave a filter out to ask for
  none.
- `notificationLogId` asks for that one log, and the page holds it or nothing. A log id goes alone: beside
  `recipientId`, `email`, `phone`, `status`, `nudgeId`, `from`, `to` or a `skip` above 0 it is refused as
  `invalid`. A blank log id is refused too.
- `channel` is any of `"email"`, `"sms"`, `"whatsapp"`, `"push"` and `"ivr"`. `email` filters on `"email"`
  only, and `phone` on `"sms"`, `"whatsapp"` and `"ivr"` only. A filter the channel cannot apply is refused
  as `invalid` before a request. A push log has no number: a push entry has `phone: null` and its device
  token in `deviceToken`, which is `null` on every other channel.
- `nudgeId` keeps the logs of one nudge. It is the id of the nudge on that channel. Nudge answers a nudge
  that has no log on the channel, which is also what a mistyped id looks like, with an error, so the call
  rejects as `not-found` (`nudgeErrCode` 137) instead of resolving an empty page.
- `includeClicks: true` adds `clicks` to each entry: up to 10 click events, the most recently recorded
  first, each with `clickedOn`, `device`, `browser`, `platform`, `mergeTagName` and `shortUrlKey`.
  `clicksCount` is the total, and there is no way to page the events. With clicks `top` is 1 to 25: a larger one is refused as
  `invalid`. Without `includeClicks`, `clicks` is `null`. Nudge returns no click events for `"ivr"`: `clicks`
  is `[]` and `clicksCount` is 0.

```typescript
const details = await nudge.stats.details({
  channel: "email",
  notificationLogId: "00000000-0000-4000-8000-000000000001",
});
// details.status, details.paymentUrl, details.customFields, details.mergeTags
```

`mergeTags` of the details is `[]` when Nudge sends `null`: for some older logs, and for every WhatsApp and
IVR log. `channel` is `"email"`, `"sms"`, `"whatsapp"` or `"ivr"`; Nudge has no details for a push log.

- `mergeTags` holds the values the message was built from: the tags the send passed, and tags Nudge fills
  in itself, such as `EmailAddress` and `Unsubscribe` on an e-mail. Find a tag by its `name`: for a single
  e-mail send, `isServiceTag` is `false` on the tags of both kinds.
- The value of `Unsubscribe` is the recipient's own unsubscribe link. Treat `mergeTags` as you treat the
  message itself, and keep the list out of your logs.
- `customFields` of the e-mail log of a single send has the key `RecipientId`, with `null` when the send
  named no recipient id. The log of another kind of send can hold other keys, among them `documents`, a
  list of such records, so check for a key before you read it.

```typescript
const { content } = await nudge.stats.body({
  channel: "email",
  notificationLogId: "00000000-0000-4000-8000-000000000001",
});
```

`stats.body` returns what was sent: the HTML of an e-mail or the text of an SMS, on those two channels only.
An unknown log id rejects as `not-found`, as it does for `stats.details`. Both cases below arrive inside a
successful response, so the SDK cannot tell them from what they look like:

- `content` is `null` when the e-mail log has no body to return, for example an e-mail that is not sent
  yet.
- An unknown log arrives as the body text `Invalid LogId`. An SMS whose text is exactly that rejects as
  `not-found` too, and so does a log that has no text to return, even one `stats.details` can still read.

## Preferences

```typescript
const current = await nudge.preferences.get({ recipientId: "user-42" });
const history = await nudge.preferences.history({ recipientId: "user-42" });

await nudge.preferences.update({
  recipientId: "user-42",
  email: "recipient@example.com",
  phone: "+15550100001",
  changes: [
    { preferenceType: "newsletter", email: true, sms: false, unsubscribeReason: "too many messages" },
  ],
  consentDate: "2026-10-11T09:00:00Z",
});
```

- `get` and `history` resolve a list of `{ preferenceType, channel, isSubscribed, … }`. `channel` is lower-case
  and one of the eight names Nudge has: `email`, `sms`, `whatsapp`, `push`, `ivr`, `webform`, `print` and
  `wallet` (the type `PreferenceChannel`).
- `get` resolves one row for each category and channel, with the default when nothing is stored. `history`
  resolves `PreferenceHistoryEntry` rows, one for each recorded change, newest first. A history row can have
  no category: its `preferenceType` is `null`. A row of `get` always names one.
- `update` needs at least one of `recipientId`, `email` and `phone`, and at least one change. Pass a phone
  number with its country code. `preferenceType` is a category's external preference ref, or its name. An
  unknown category rejects as `invalid`.
- A change sets one or more of four flags: `email`, `sms`, `whatsapp` and `ivr`. `true` subscribes, `false`
  unsubscribes, and a flag left out leaves that channel alone. A change that sets no flag is refused as
  `invalid` before any request. A flag for a channel the category does not offer rejects as `invalid`
  (`nudgeErrCode` 1012).
- `phone` is required when any change sets `sms`, `whatsapp` or `ivr`: one number serves all three. Without
  it the SDK refuses the update before any request.
- A `recipientId` that is given must be filled: a blank one is refused as `invalid` before any request.
  `recipientId` is the only reliable key: `get` and `history` look up by it alone, so a change made with
  only an address cannot be read back.
- A change that sets `email` needs the update's `recipientId` or `email`: with neither it is refused as
  `invalid` before any request.
- Do not name a recipient by `email` and `phone` together without a `recipientId`: such an update is stored
  as a new record on every call. It is the one update whose failure is never `retryable` on `server`,
  `network` or `timeout`.
- `unsubscribeReason` is at most 100 characters. `consentDate` is a UTC time (`2026-10-11T09:00:00Z`).
  `update` resolves `undefined`.

```typescript
const link = await nudge.preferences.createLink({
  recipientId: "user-42",
  categories: ["Newsletter"],
  expiresInMinutes: 60,
});
// link.url
```

`createLink` takes a `PreferenceLinkInput` and resolves a `PreferenceLink`, `{ url }`. `url` is a link to
the page where the recipient manages their preferences.

- It needs `recipientId` or `parentRecipientId`, and takes both. `recipientType` and `parentRecipientType`
  must be recipient types of the account, of at most 64 characters; the SDK trims them. A blank type is
  refused as `invalid` before any request: leave a type out when there is none. `customerName`, `email` and
  `customFields` are optional.
- The lengths are checked before any request: `recipientId` and `parentRecipientId` are at most 256
  characters, `customerName` 256 and `email` 320, and `customFields` holds at most 500 fields.
- `categories` limits the page to those categories: at least one and at most 500, each of at most 256
  characters. They are category names in their exact case,
  not the external preference ref that `update` also takes. Without `categories` the page shows every
  category of the account that is not hidden. An empty `categories` is refused as `invalid` before any
  request. Leave `categories` out to ask for them all.
- Nudge hides the page's header unless you pass `hideHeader: false`. The SDK sends `hideHeader` only when
  you give it.
- `expiresInMinutes` is how long the page accepts the link, 1 to 525600 (one year). Without it Nudge uses the
  account's link lifetime.
- `url` is a short link unless you pass `longUrl: true`. A short link has an expiry of its own, the account's
  link lifetime, which `expiresInMinutes` does not change: a short link stops working at whichever comes
  first. For a link that must outlive the account's link lifetime, pass `longUrl: true`.
- The custom field names `RecipientId`, `RecipientType`, `ParentRecipientId`, `ParentRecipientType`,
  `UrlExpiryInMinutes` and `EmailAddress` are refused in any casing: they are the names of the link's own
  fields.
- Every call makes a new link, and the earlier ones keep working, so a failed call is safe to repeat. An
  HTTP 400 whose text is `Something went wrong.` reports a failure and not a refusal: `createLink`, `get`
  and `history` reject as `server` for it, and as `invalid` for every other refusal, with Nudge's reason
  in `serverMessage`.
- An error of `createLink` has the `operation` `preferences.link`. That is also the name a fake transport's
  `intercept` sees, and the fake answers `invalid` for it until you script one.

## Batch import and launch

A batch is two calls: `batch.import` uploads the contact file of a nudge, and `batch.launch` schedules the
nudge to run.

```typescript
const { recipientGroupId } = await nudge.batch.import({
  channel: "email",
  externalRef: "monthly-statement",
  fileName: "statement-2026-12.csv",
  content: "EmailAddress,firstName\nrecipient@example.com,Sam\n",
});

await nudge.batch.launch({
  channel: "email",
  externalRef: "monthly-statement",
  schedule: { at: "2027-01-05T09:00:00", timeZone: "America/New_York" },
});
```

No token joins the two calls. The import attaches the file to the nudge, and the launch names the same nudge
on the same channel; `recipientGroupId` is not an input of `launch`. `channel` is any of `"email"`, `"sms"`,
`"whatsapp"`, `"push"` and `"ivr"`. A nudge that runs on several channels needs one import and one launch for
each.

`import` takes a `ContactImportInput` and resolves a `ContactImportResult`, `{ recipientGroupId }`:

- It names its nudge by `externalRef`, or several nudges by `nudgeIds`, a list of one or more distinct ids:
  exactly one of the two. With `nudgeIds` the file is attached to every nudge listed.
- The file name is the identity of the import: an import under a name that was used before replaces the
  earlier file and resolves the same `recipientGroupId`. Give each batch its own name, and never reuse
  the name of a file that a scheduled nudge still waits to send. A `fileName`
  starts with a letter or a digit, holds only letters, digits, `.`, `_` and `-`, and ends in a lower-case
  `.csv`, with at most 150 characters before that ending; anything else is refused as `invalid` before any
  request.
- `content` is the CSV, a `Uint8Array` or a string, which the SDK sends as UTF-8. It is 1 byte to 200 MiB
  (209,715,200 bytes); more is refused before any request. Nudge may refuse a smaller
  file. The SDK does not read the file.
- The first line names the columns: `EmailAddress` on e-mail, `PhoneNumber` on SMS, WhatsApp and IVR, an
  optional `RecipientId`, and one column for each merge tag. Write the names without spaces, and no space
  after a delimiter: a column whose name holds one is not recognised.
  Each contact is one line; a quoted field cannot hold a line break.
- `delimiter` is the one character between columns, `,` when omitted. Whitespace, `"` and `.` are refused, so
  a tab-separated file cannot be imported.
- An import that resolved says the file was stored, not that it has anyone in it: a file that holds a
  header and no contacts resolves too.
- An import can arm a nudge by itself. A recurring nudge that is waiting for its next file becomes scheduled
  when the file arrives, and runs at the time it already had, with no `launch` call.

`launch` takes a `LaunchInput` and resolves `undefined`: Nudge answers no handle for the run.

- It names its nudge by `externalRef` or by `nudgeId`, exactly one of the two.
- Without `schedule` the nudge runs now. `schedule` is `{ at, timeZone }`, both or neither: `at` is wall time
  in `timeZone`, written `2027-01-05T09:00:00`, and `timeZone` is an IANA id in its usual casing, one of the names
  `stats.list` takes: UTC is `Etc/UTC`, and a name Nudge does not take rejects as `invalid`. A time in
  the past rejects as `invalid`. Choose a time that exists in the zone: one that its clocks skip rejects
  as `server`, and repeating the call does not help.
- Do not launch a nudge that is already scheduled or running, and import its file before you launch it.
  A nudge that is sent one message at a time rejects as `invalid`: use `send` for it.

Never retry either call automatically. Nudge keeps no idempotency key for them, so a failed import or launch
is never `retryable` on `server`, `network` or `timeout`, only as `rate-limited`. After a timeout the import
may have stored the file and armed the nudge, and the launch may have scheduled the run: look at the nudge
before you repeat the call.

- An import waits for Nudge to read, check and store the whole file, so its limit is 120 seconds, or the
  client's `timeoutMs` when that is longer. A `timeoutMs` passed with the call replaces it, up to 30 minutes
  (`1_800_000`); a launch, like every other call, takes at most 10 minutes.
- A file Nudge refuses rejects as `invalid`, with HTTP 420 or HTTP 500 as its `status`. `serverMessage`
  does not always say why: it can be the general text `Import Failure, please contact with our support`.
- An unknown `externalRef` rejects as `not-found` (`nudgeErrCode` 139), and so does a launch by an unknown
  `nudgeId`, with no `nudgeErrCode`. An unknown id of `nudgeIds` rejects as `not-found` too, with
  `nudgeErrCode` 112 or with none. After an import that rejected, look at the nudge before you use that
  file name again.
- The error text can hold file content and other personal data. `serverMessage` of a refused import quotes
  the row Nudge stopped at. Do not log it.
- Either call can reject as `rate-limited`, the one failure of theirs that is `retryable`.
- The errors have the `operation` `batch.import` and `batch.launch`.

## Surveys

`surveys.list` reads what people submitted to a survey.

```typescript
const page = await nudge.surveys.list({
  surveyName: "Customer feedback",
  from: new Date("2026-12-01T00:00:00Z"),
  to: new Date("2026-12-07T00:00:00Z"),
  top: 100,
});

for (const submission of page.entries) {
  for (const answer of submission.answers) console.log(answer.id, answer.value);
}
```

`list` takes a `SurveyQuery` and resolves a `SurveyPage`, `{ entries }`:

- `surveyName` is the survey's name in Nudge, matched exactly, case and spaces included. A name Nudge does
  not know resolves `{ entries: [] }`, the same as a survey with no submission in the window: the two cannot
  be told apart.
- `from` and `to` are `Date`s, and the SDK sends each as a UTC instant, such as `2026-12-01T00:00:00.000Z`.
  Nudge returns the submissions made in `[from, to + 24 hours)`, so a `to` at the start of a day covers
  that whole day. Without `from` the window starts 7 days ago; without `to` it ends 24 hours from now.
  `from` cannot be later than `to`.
- `recipientId` keeps only that recipient's submissions. `skip` is a whole number from 0, and `top` one from
  1 to 100; Nudge returns 10 entries when `top` is omitted.
- There is no total. Page with `skip` until a page has fewer entries than `top`, that is until
  `entries.length < top`. The order is the same on every call, and is not the order of submission.
- An entry is `{ recipientId, submittedAt, answers }`. `submittedAt` is a UTC instant as Nudge writes it.
  Each answer is `{ id, name, value }`: `id` names the question, and `name` is the survey's own name,
  repeated on every answer, so tell answers apart by `id`.
- A query is a read: it is always safe to repeat. Its errors have the `operation` `surveys.list`.

## Errors

Every failure rejects with a `NudgeError`; nothing resolves a failure. Branch on `code`:

| Code | Meaning | `retryable` |
|---|---|---|
| `unauthorized` | The key is missing, unknown, or not allowed from this IP address. | no |
| `not-found` | The ref has no active nudge on that channel, the log id is unknown, or a direct send names a template id the account does not have. | no |
| `invalid` | Refused as malformed or not permitted: merge tags, phone numbers, account limits, balance, an unknown route. | no |
| `rejected` | Nudge processed the send and did not send it: the recipient is unsubscribed (`nudgeErrCode` 138), suppressed (146), has given no consent (147), is on the do-not-call list (148) or has a reassigned number (149); or the recipient failed, or nothing was queued. | no |
| `conflict` | Reserved: no route in this version answers 409. | no |
| `rate-limited` | The account's or the recipient's limit. Nudge did not carry the call out. | yes |
| `server` | Nudge failed, or answered a success it could not have meant. | when safe |
| `network` | No response arrived. The outcome is unknown and Nudge may have sent. | when safe |
| `timeout` | No response within `timeoutMs`. The outcome is unknown and Nudge may have sent. | when safe |

"When safe" means that repeating this exact call cannot do the work twice: a read, a preference update
that names its recipient by `recipientId` or by one address alone, a new preference link, or a send or an OTP send that carries an `idempotencyKey`. A send without a key is not safe
to repeat, which includes every WhatsApp and IVR send. Neither is a direct send or a multi-channel send, and
an OTP check never is. A batch import and a launch never are either: each can start a run.

```typescript
import { isNudgeError } from "@tilli.dev/nudge.js";

try {
  await nudge.send(input);
} catch (error) {
  if (!isNudgeError(error)) throw error;
  logger.warn({ code: error.code, status: error.status, operation: error.operation });
}
```

- A `NudgeError` has `code`, `operation` (`send`, `send.direct`, `send.multi`, `otp.verify`, `stats.list`, …),
  `status` (the HTTP status, `null` when no response arrived), `retryable`, `transient`,
  `retryAfterSeconds`, `nudgeErrCode` (Nudge's own error number, when the body carries one),
  `notificationLogId` (the log behind a `rejected` send, when Nudge created one) and `fanOut`.
- `retryAfterSeconds` is the wait Nudge names for the recipient's limit, rounded up to whole seconds, or a
  `Retry-After` header. It is `null` for the account's limit, which names no wait.
- `serverMessage` is Nudge's own text and may name the recipient, or quote a row of an imported file. It is
  defined non-enumerable, so error serialisers do not copy it into logs; read it deliberately. The `message`
  is only `nudge <operation>: <code>`, plus ` (HTTP <status>)` when there is a status.
- `retryable` is `true` only when repeating this exact call is safe and can help. It is a fact, not a
  schedule: the SDK retries nothing and keeps no queue. For `network` and `timeout` the first attempt may
  also have succeeded, which is why a send without a key is not `retryable`.
- `transient` says only that the code is one of `rate-limited`, `server`, `network` and `timeout`, the kinds
  that can pass by themselves. It does not say a repeat is safe: use it to tell a caller "try again later",
  and `retryable` to decide whether to repeat the call.
- `fanOut` is the list of legs for the channels an account rule added to a send, `[]` when there is none. A
  leg is `{ channel, accepted: true, notificationLogId }` or
  `{ channel, accepted: false, code, nudgeErrCode, notificationLogId }`, where `code` is one of the codes
  above. The leg of the channel you asked for is not in the list: the result or the error itself reports it.
  When the send you asked for fails and a leg was accepted, that channel was sent, so `retryable` is `false`
  whatever the code: a repeat would send it again. On an error of `sendMultiChannel` there is no channel of
  your own: `fanOut` holds every leg of a `sendMultiChannel` call, one per channel asked for.
- Aborting a call through its `signal` rejects with the signal's reason, not with a `NudgeError`.
- `isNudgeError(value)` is a brand check that holds across copies of the package.

## Testing with the fake transport

`createFakeTransport` stands in for Nudge. It checks each send against a catalogue you declare, one entry per
Nudge record:

```typescript
import { createFakeTransport, createNudgeClient, type FakeTemplate } from "@tilli.dev/nudge.js";

const templates = [
  { externalRef: "welcome", channel: "email", mergeTags: ["firstName", "link"], nudgeId: 41 },
  { externalRef: "welcome", channel: "sms", mergeTags: ["firstName"] },
  { externalRef: "receipt", channel: "email", mergeTags: [] },
] as const satisfies readonly FakeTemplate[];

const fake = createFakeTransport({ templates });
const client = createNudgeClient({ apiKey: "test-api-key", transport: fake });

await client.send({
  externalRef: "welcome",
  channel: "email",
  to: { email: "recipient@example.com" },
  mergeTags: { firstName: "Sam", link: "https://example.com/start" },
});
// fake.sent holds the send as it reached the wire; fake.requests holds every request.
```

- An unknown ref and channel rejects as `not-found` with `nudgeErrCode` 139, as Nudge answers; a tag set
  that differs from the template's rejects as `invalid` with `nudgeErrCode` 115.
- `nudgeId` on a template is optional and lets a send by `nudgeId` find that record, on the record's channel.
  A send by an id that no template of that channel carries rejects as `not-found` with `nudgeErrCode` 112,
  as Nudge answers. An id is a whole number above 0 and is unique per channel: the fake throws when it is
  created with anything else.
- A template's `channel` is `"email"`, `"sms"`, `"whatsapp"` or `"ivr"` for a record a send can reach. The
  type also takes `"push"`, a record no send finds; an import and a launch do.
- A repeated `idempotencyKey` answers the first send's log id and is recorded once. Log ids count up
  from `00000000-0000-4000-8000-000000000001`. The fake replays nothing on WhatsApp and IVR, as Nudge: every
  send there is a new log.
- `sent` holds the accepted first sends, read back from the wire body, so a test also checks the body the
  SDK built; it has no recipient name. The fake reads a request's `operation` and its body or form, and
  does not check its `method` or `path`. An e-mail send holds its `cc`, `bcc` and `collections` as given and its
  attachments as bytes, decoded from the base64 on the wire. `requests` holds every request, in order.
- `intercept` returns a response for a request, or `undefined` to let the fake answer. Use it to reach any
  error code a response can give, and throw from it to get `network`:

```typescript
const throttled = createFakeTransport({
  templates,
  intercept: (request) =>
    request.operation === "send" ? { status: 429, headers: new Headers(), body: null } : undefined,
});
```

- `otp.send` is checked like a send, against a template of its channel that lists the tag `OTP`; the other
  tags must equal the call's `mergeTags`. A template without it rejects as `invalid`; the fake
  answers it with `nudgeErrCode` 115 on both channels. Sessions count up from 1 and the code of session `n` is `100000 + n`, so the first is
  `100001`. `otps` holds each `{ otpSessionId, code }` issued, in order: a test reads the code from it.
  A repeated `idempotencyKey` answers the first session and issues no code. An OTP send is not in `sent`.

  ```typescript
  const fake = createFakeTransport({
    templates: [{ externalRef: "login-code", channel: "sms", mergeTags: ["OTP"] }],
  });
  const client = createNudgeClient({ apiKey: "test-api-key", transport: fake });
  const { otpSessionId } = await client.otp.send({
    externalRef: "login-code",
    channel: "sms",
    to: { phone: "+15550100001" },
    mergeTags: {},
  });
  // fake.otps is [{ otpSessionId: 1, code: "100001" }]
  await client.otp.verify({ otpSessionId, code: "100001" }); // { verified: true }
  ```

- `otp.verify` answers in this order: an unknown session, a code already verified (`expired`), too many
  wrong guesses (`blocked`), a match, a mismatch. A session of the fake takes 5 wrong guesses, and
  `attemptsLeft` counts 4, 3, 2, 1, 0 over them; every check after the fifth answers `blocked`, the right
  code included. A session of the fake never runs out by time.
- `sendDirect` needs no catalogue: the fake accepts every direct send the SDK can build, with the next log
  id, and replays nothing. A direct send is not in `sent`; read it from `requests`, where its `operation` is
  `send.direct`. To test a refusal, such as a missing sender, script it with `intercept`.
- `sendMultiChannel` is checked leg by leg against the catalogue: a channel whose record exists with the
  call's tags is an accepted leg with the next log id; a channel with no record of that ref is a leg with
  `nudgeErrCode` 139 (`not-found`); a channel whose record lists other tags is a leg with `nudgeErrCode` 115
  (`invalid`). The call carries one tag set, so the records of one ref must list the same tags to be accepted
  together. As with Nudge, the call resolves when a leg was accepted and rejects when none was, and a
  repeated `idempotencyKey` answers the first log ids of the e-mail and SMS legs only. A multi-channel send
  is not in `sent`; read it from `requests`, where its `operation` is `send.multi`.
- `batch.import` and `batch.launch` look for their nudge in the catalogue, on any of the five channels: by
  `externalRef`, or by the `nudgeId` of a template. An import by an unknown ref rejects as `not-found` with
  `nudgeErrCode` 139, and by `nudgeIds` of which one is unknown with `nudgeErrCode` 112. A launch by an
  unknown ref rejects as `not-found` with `nudgeErrCode` 139, and by an unknown id as `not-found` with none,
  as Nudge answers. Group ids count up from 1, and the same `fileName` answers the same id, whatever nudge
  the file is for. The fake does not parse the file, keeps no state for a nudge and runs nothing: read the
  import's `form` and the launch's `body` from `requests`. Neither is in `sent`.
- Every operation other than `send`, `sendDirect`, `sendMultiChannel`, `otp.send`, `otp.verify`,
  `batch.import` and `batch.launch` answers `invalid` until you script it with `intercept`. That includes
  `surveys.list`.
- The fake is stricter than Nudge on purpose: it compares refs and tag names exactly and requires equal tag
  sets, where Nudge ignores case in refs and accepts extra tags. A test that passes on the fake implies Nudge
  accepts the call when the records exist as declared; the converse need not hold. Check the records
  themselves with a real send.
- The fake uses no timer and no randomness, and it answers at once. `timeoutMs` and `signal` apply to it as
  to any transport: a call whose signal has aborted already rejects and reaches no `sent` or `requests`.
  To test a timeout, pass a transport of your own that answers late.

## Migrating from 0.2.0

1.0 keeps the six operations of 0.2.0 (the send, under its new name, `stats.list`, `stats.details` and the
three preference calls) and adds the rest. Each row below is a breaking change to what 0.2.0 had:

| 0.2.0 | 1.0 | Who notices |
|---|---|---|
| `client.sendByTemplate(input)` | `client.send(input)`, with the same fields and no alias | Every caller: one rename |
| `SendByTemplateInput` and `NudgeRecipient` | `SendInput`, a union that types `to` per channel; `NudgeRecipient` is removed | Code that names the types, or that builds `to` apart from a literal `channel` |
| A send on `"whatsapp"` is refused as `invalid` before a request | `send` takes `"whatsapp"` and `"ivr"` and makes the request | Tests that asserted `invalid` |
| `SendResult.notificationLogId` can be `null` | It is always a string. An HTTP 200 answer that is not a send rejects: an empty id as `rejected`, an error text in the id as `invalid`, a missing id or several ids as `server` | Code that handled `null`, or that stored an error text as an id |
| A recipient who is suppressed, has given no consent, is on the do-not-call list or has a reassigned number (`nudgeErrCode` 146, 147, 148 and 149) rejects as `invalid`, and an unsubscribed one (138) rejects as `rejected` with no log id | All four reject as `rejected`, like an unsubscribed one (138), and all five carry `notificationLogId` | Code that branches on `invalid` for those recipients |
| An HTTP 500 whose text is `Failed to send email: <log id>` rejects as `server` | It rejects as `rejected` with that `notificationLogId`; any other `Failed to send email: …` is `invalid` | Code that retried, or raised an alert, on `server` for a suppressed e-mail |
| `retryable` is `true` for every `rate-limited`, `server`, `network` and `timeout` | It is `true` only when repeating this exact call is safe: for `rate-limited`, and for the other three only on a read, a preference update, or a send that carries an `idempotencyKey`. The old meaning is the new field `transient` | Retry loops: a send without a key no longer says "retry" after a timeout |
| `SendResult` has two fields and a `NudgeError` eight enumerable ones | Both gain `fanOut`, and the error gains `transient` | Strict-equality tests |
| `retryAfterSeconds` is read from a `Retry-After` header only | It is also read from the wait Nudge names in the text of a recipient's limit | Code that expected `null` there |
| The rules that read Nudge's text look at `Error` only, and a 4xx is never `server` | They read `errors[]` and a problem `title` too, on every operation and on every 5xx. A 4xx whose body says `code` 500 or more, or that looks like a success, is `server` | Some HTTP 400 answers move from `invalid` to `not-found` or `unauthorized` |
| `NudgeChannel` has two members, `"email"` and `"sms"`, and `NudgeLogChannel` names the five channels of a log | `NudgeChannel` has the five: `"email"`, `"sms"`, `"whatsapp"`, `"push"` and `"ivr"`. `NudgeLogChannel` is removed | An exhaustive `switch` on `NudgeChannel`; imports of `NudgeLogChannel` |
| `preferences.get` and `preferences.history` leave out the rows on `webform`, `print` and `wallet` | They return them, and `RecipientPreference.channel` is a `PreferenceChannel` | An exhaustive `switch` on that channel; code that counts the rows |
| `preferences.history` resolves `RecipientPreference[]`, and fails as `server` when a row has no category | It resolves `PreferenceHistoryEntry[]`, where `preferenceType` can be `null` | Code that reads the field under strict null checks |
| `preferences.update` sends a whitespace-only `recipientId`, an SMS change without `phone`, an e-mail change with neither `recipientId` nor `email`, and a change that sets no flag | Each is refused as `invalid` before a request | A caller that passed a blank `recipientId` beside an address, or changed `email` by a phone number alone |
| `stats.list` sends `email` on a channel other than `"email"`, `phone` on `"email"` or `"push"`, a blank `notificationLogId`, and a `notificationLogId` beside `recipientId`, `email`, `phone`, `status`, `from`, `to` or a `skip` above 0, and a `recipientId` or an `email` that is not text | Each is refused as `invalid` before a request | A caller that passed one filter set on every channel, a log id beside the filters of a page, or `null` for a filter it did not want |
| A `NotificationLogEntry` has no `clicks` and no `deviceToken` | Every entry has both: `clicks` is `null` unless the query set `includeClicks`, and `deviceToken` is `null` except on a push entry, whose `phone` is `null` | Strict-equality tests |
| `timeoutMs` has no ceiling, and the options argument of a method is not checked | `timeoutMs` is a whole number from 1 to `600_000`, on the client and on a call; a larger one, or options that are not an object, are refused as `invalid` | A caller with a timeout above 10 minutes |
| Text is blank when `String.prototype.trim` empties it | U+0085 and U+001C to U+001F count as white space too | Nobody in practice |
| `NudgeRequest` carries a `body` only | It gains an optional `form`; the HTTP transport refuses a request that has both | A custom transport, which must send `form` to serve `batch.import`; it still compiles |
| A `NudgeError` thrown by a custom transport is wrapped as `network` | It reaches the caller as thrown; the client decides its `retryable` from the call | A custom transport that throws one |
| A transport that ignores `request.signal` is never timed out or aborted | The client rejects the call when the signal aborts, and starts no request once it has | A custom transport that relied on finishing after an abort |
| `NudgeClient` has `sendByTemplate`, `stats` and `preferences` | It has `send`, `sendDirect`, `sendMultiChannel`, `stats`, `preferences`, and the new `otp`, `batch` and `surveys`; a transport sees their `operation` names | A hand-written object typed as `NudgeClient`; a transport that switches on `operation` |
| The fake's accepted body holds `Errors: null` and `Statuses: {}`, its `sent` is `SendByTemplateInput[]`, and its answers to an unknown ref and to a tag set that differs have no `nudgeErrCode` | Neither key is there, `sent` is `SendInput[]`, and the answers carry `nudgeErrCode` 139 and 115 | Tests that call `fake.request` and compare the raw body, or that expected `nudgeErrCode` to be `null` |

To move a caller:

1. Rename `sendByTemplate` to `send`. The fields are the same, and a send can now name its nudge by
   `nudgeId` instead of `externalRef`.
2. Rename `SendByTemplateInput` to `SendInput`. `NudgeRecipient` is removed: `SendInput` types `to` per
   channel, so a `channel` that is not a literal, or a `to` built apart from it, may need a narrower type.
3. Replace `NudgeLogChannel` with `NudgeChannel`, or with `PreferenceChannel` for a value read from
   `RecipientPreference.channel`, and add the new members to every exhaustive `switch`.
4. In each `catch`, check whether suppressed, no-consent, do-not-call or reassigned-number recipients were
   handled under `invalid`. They are `rejected` now, `nudgeErrCode` says which, and `notificationLogId` is
   set.
5. Remove the `null` case of `SendResult.notificationLogId`. A send that resolves has a log id; the answers
   that had none reject.
6. In each retry loop, pass an `idempotencyKey` on every send that must be retried: without one `retryable`
   is `false` after `server`, `network` and `timeout`. Read `transient` where the code only wants to know
   that the failure can pass by itself.
7. Add a null test where `preferenceType` of a `preferences.history` row is read, and type those rows as
   `PreferenceHistoryEntry`.
8. Fix any `preferences.update` that 1.0 refuses: drop a blank `recipientId`, pass `phone` with a change
   that sets `sms`, pass `recipientId` or `email` with a change that sets `email`, and set at least one
   flag in each change.
9. Fix any `stats.list` that 1.0 refuses: pass `email` with `"email"` only and `phone` with `"sms"`,
   `"whatsapp"` or `"ivr"` only, leave out a `notificationLogId` that is blank and a `recipientId` or an
   `email` that is not text, and pass a log id without the filters of a page.
10. Lower any `timeoutMs` above 10 minutes. Only `batch.import` takes a longer one, up to 30 minutes, passed
   with the call.
11. Update strict-equality tests: a `SendResult` and a `NudgeError` have `fanOut`, the error has `transient`,
    a stats entry has `clicks` and `deviceToken`, and the fake's raw body has lost two keys.
12. In a custom transport, send `request.form` as `multipart/form-data`, let the new `operation` names
    through, and expect a `NudgeError` you throw to reach the caller as thrown, with `retryable` decided
    by the client.
13. Replace raw requests to Nudge with the new methods, one at a time: `sendDirect`, `sendMultiChannel`,
    `otp`, `stats.body`, `preferences.createLink`, `batch` and `surveys`.

Unchanged: the option names of `createNudgeClient`, `createHttpTransport`, `createFakeTransport({ templates })`,
`DEFAULT_BASE_URL`, `isNudgeError`, the nine error codes, the rule that keeps `serverMessage` out of logs,
Node 22 or later, and no runtime dependencies.

## Security notes

- The API key lives only inside the HTTP transport's closure. It is sent raw in the `authorization` header, as
  Nudge expects, and is never logged, returned or attached to an error.
- The SDK writes nothing to the console and takes no logger.
- An error carries no request input, and its `message` never holds Nudge's text, a recipient, a merge-tag
  value or the key. Nudge's text is on the non-enumerable `serverMessage`; treat it as possibly naming the
  recipient.
- A link returned by `preferences.createLink` lets whoever holds it manage that recipient's preferences
  until it expires, so treat it as a credential.
- The SDK has no webhook helpers: it neither verifies nor types a webhook that Nudge sends to a URL of
  yours. Treat such a payload as untrusted input.
- Use the package on a server. Never put the key in code that ships to a browser or in a repository.

## Licence

MIT. See `LICENSE`.
