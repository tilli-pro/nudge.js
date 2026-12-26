# @tilli.dev/nudge.js

## 1.0.0-beta.0

### Major Changes

- 27286b2: 1.0.0: sends, one-time codes, delivery stats, recipient preferences, batch imports and surveys behind one
  client, and an error model that says when a call is safe to repeat.

  New operations:

  - `client.send` (the new name of `sendByTemplate`) sends on e-mail, SMS, WhatsApp and IVR, and names its
    nudge by `externalRef` or by `nudgeId`, exactly one of the two. An e-mail send takes `cc`, `bcc` (at most
    3 addresses each), `attachments` (raw bytes, base64-encoded by the SDK) and `collections`. WhatsApp and
    IVR take no `idempotencyKey`, because Nudge keeps none there. Push is not a send channel.
  - `client.sendDirect` sends one message without a nudge, on e-mail, SMS or WhatsApp: `content` is
    `{ templateId }`, `{ subject, html }` or `{ text }`. It takes no `idempotencyKey`.
  - `client.sendMultiChannel` sends one nudge on 2 to 4 channels in one call and resolves
    `{ outcome, legs }`, one leg per channel. A partial send resolves; a send with no accepted leg rejects
    with every leg in `fanOut`.
  - `client.otp.send` and `client.otp.verify` send and check a one-time code. Every outcome of a check
    resolves: `{ verified: true }`, or `{ verified: false, reason, attemptsLeft }`.
  - `client.stats.list` reads all five channels, filters by `nudgeId` (not beside a `notificationLogId`),
    and returns click events with `includeClicks`. `client.stats.details` reads WhatsApp and IVR logs as well. `client.stats.body` reads
    the HTML or the text that was sent. `timeZone` is one of the IANA names Nudge takes: UTC is written
    `Etc/UTC`, and the name `UTC` rejects as `invalid` (`nudgeErrCode` 136).
  - `client.preferences.update` takes the flags `whatsapp` and `ivr`. `client.preferences.createLink`
    resolves `{ url }`, a link to the recipient's preference page. Its `categories` holds at least one
    category when given: an empty list is refused as `invalid`, and leaving it out asks for every category.
    A `recipientType` or a `parentRecipientType` is filled when given: a blank one is refused as `invalid`.
  - `client.batch.import` uploads the contact file of a nudge as `multipart/form-data` and
    `client.batch.launch` runs or schedules it.
  - `client.surveys.list` reads one page of a survey's submissions.
  - Every method takes `{ signal, timeoutMs }`: `timeoutMs` replaces the client's for one call.
  - The fake transport serves `send` on four channels and by `nudgeId`, `sendDirect`, `sendMultiChannel`,
    `otp` (its `otps` lists each code it issued) and `batch`.

  New types: `NudgeFormPart`, `NudgeOtp`, `NudgeBatch`, `NudgeSurveys`, `NudgeSendChannel`,
  `PreferenceChannel`, `NudgeRef`, `AttachmentMimeType`, `EmailAttachment`, `EmailExtras`, `SendCollections`,
  `SendInput`, `SendLeg`, `DirectEmailInput`, `DirectSmsInput`, `DirectWhatsAppInput`, `DirectSendInput`,
  `MultiChannelSendInput`, `MultiChannelSendResult`, `OtpSendInput`, `OtpSendResult`, `OtpVerifyInput`,
  `OtpVerifyResult`, `ClickEvent`, `StatsDetailsInput`, `StatsBodyInput`, `NotificationBody`,
  `PreferenceHistoryEntry`, `PreferenceLinkInput`, `PreferenceLink`, `ContactImportInput`,
  `ContactImportResult`, `LaunchInput`, `SurveyQuery`, `SurveyAnswer`, `SurveySubmission`, `SurveyPage` and
  `FakeOtp`.

  Breaking changes from 0.2.0:

  - `client.sendByTemplate` is `client.send`, with the same fields and no alias. `SendByTemplateInput` is
    `SendInput`, a union that types `to` per channel, and `NudgeRecipient` is removed.
  - `send` takes `"whatsapp"` and `"ivr"`: a WhatsApp send that 0.2.0 refused as `invalid` now makes a
    request.
  - `SendResult.notificationLogId` is a `string`, never `null`. An HTTP 200 answer that is not a send
    rejects: an empty id as `rejected`, an error text in the id as `invalid`, a missing id or several ids as
    `server`.
  - A recipient who is suppressed (`nudgeErrCode` 146), has given no consent (147), is on the do-not-call
    list (148) or has a reassigned number (149) rejects as `rejected`, not `invalid`. Those four and an
    unsubscribed one (138) carry `notificationLogId`.
  - An HTTP 500 whose text is `Failed to send email: <log id>` rejects as `rejected` with that
    `notificationLogId`, not as `server`; any other `Failed to send email: …` is `invalid`.
  - `NudgeError.retryable` means that repeating this exact call is safe and can help. It is `true` for
    `rate-limited`, and for `server`, `network` and `timeout` only on a read, a preference update that
    names its recipient by `recipientId` or by one address alone, a new preference link, or a send or an OTP send that carries an
    `idempotencyKey`. It is `false` whenever a channel was already sent. The old meaning, "this kind of
    failure can pass by itself", is the new field `transient`.
  - `SendResult` and `NudgeError` gain `fanOut`, the outcome of each channel an account rule added to a
    send, and the error gains `transient`.
  - `retryAfterSeconds` is also read from the wait Nudge names in the text of a recipient's limit.
  - Classification reads Nudge's text from `errors[]` and a problem `title` as well as `Error`, on every
    operation and on every 5xx. A 4xx whose body says `code` 500 or more, or that looks like a success, is
    `server`. Some HTTP 400 answers move from `invalid` to `not-found` or `unauthorized`.
  - `NudgeChannel` names five channels: `email`, `sms`, `whatsapp`, `push` and `ivr`. `NudgeLogChannel` is
    removed. `NudgeSendChannel` is the four without `push`.
  - `preferences.get` and `preferences.history` return the rows on `webform`, `print` and `wallet` that
    0.2.0 left out, and `RecipientPreference.channel` is a `PreferenceChannel`.
  - `preferences.history` resolves `PreferenceHistoryEntry[]`, where `preferenceType` is `string | null`;
    0.2.0 failed the call as `server` on a row with no category.
  - `preferences.update` refuses, as `invalid` and before a request, a blank `recipientId`, a change that
    sets `sms`, `whatsapp` or `ivr` without the update's `phone`, a change that sets `email` when the update
    has neither `recipientId` nor `email`, and a change that sets no flag.
  - `stats.list` refuses, as `invalid` and before a request, a filter the query cannot take: `email` on
    a channel other than `"email"`, `phone` on `"email"` or `"push"`, a blank `notificationLogId`, and a
    `notificationLogId` beside `recipientId`, `email`, `phone`, `status`, `from`, `to` or a `skip` above 0.
    A `recipientId` or an `email` that is not text, `null` included, is refused as well.
  - A stats entry for push has `phone: null` and the token in the new `deviceToken`. Every entry gains
    `deviceToken` and `clicks`.
  - `timeoutMs` is a whole number from 1 to 600000 (10 minutes) on the client and on a call, and up to
    1800000 (30 minutes) when passed with `batch.import`. A larger value is refused as `invalid` and never
    lowered. The options argument of every method is checked.
  - Text made only of white space is blank wherever a value must be filled, and white space includes U+0085
    and U+001C to U+001F.
  - `NudgeRequest` gains an optional `form`, a list of `NudgeFormPart`. `createHttpTransport` sends it as
    `multipart/form-data` and refuses a request that has both a `body` and a `form`. A custom transport must
    send `form` to serve `batch.import`.
  - A `NudgeError` thrown by a custom transport reaches the caller as thrown instead of being wrapped as
    `network`; the client decides its `retryable` from the call, so a `server`, `network` or `timeout` error
    a transport throws is `retryable` only on a call that is safe to repeat.
  - The client enforces `signal` and `timeoutMs` on every transport: it starts no request once the signal
    has aborted, and a pending call rejects when the signal aborts even when the transport ignores
    `request.signal`.
  - `NudgeClient` gains `sendDirect`, `sendMultiChannel`, `otp`, `batch` and `surveys`, and a
    transport sees their `operation` names.
  - The fake transport's accepted send has no `Errors: null` and no `Statuses: {}`, its `sent` is
    `SendInput[]`, and its answers to an unknown `externalRef` and to a tag set that differs from the
    template's carry `nudgeErrCode` 139 and 115.

  Migration:

  1. Rename `sendByTemplate` to `send` and `SendByTemplateInput` to `SendInput`. Where a `channel` is not a
     literal, or `to` is built apart from it, narrow the type so that `to` matches the channel.
  2. Replace `NudgeLogChannel` with `NudgeChannel`, or with `PreferenceChannel` for a value read from
     `RecipientPreference.channel`, and add the new members to every exhaustive `switch`.
  3. In each `catch`, check whether suppressed, no-consent, do-not-call or reassigned-number recipients were
     handled under `invalid`: they are `rejected` now, `nudgeErrCode` says which, and `notificationLogId` is
     set.
  4. Remove the `null` case of `SendResult.notificationLogId`.
  5. In each retry loop, pass an `idempotencyKey` on every send that must be retried, or read `transient`
     where the old meaning of `retryable` was wanted.
  6. Add a null test where `preferenceType` of a `preferences.history` row is read.
  7. Fix any `preferences.update` that is now refused: drop a blank `recipientId`, pass `phone` with a
     change that sets `sms`, pass `recipientId` or `email` with a change that sets `email`, and set at
     least one flag in each change.
  8. Fix any `stats.list` that is now refused: pass `email` with `"email"` only and `phone` with `"sms"`,
     `"whatsapp"` or `"ivr"` only, leave out a blank `notificationLogId` and a `recipientId` or an `email`
     that is not text, and pass a log id without the filters of a page.
  9. Lower any `timeoutMs` above 10 minutes.
  10. Update strict-equality tests: a `SendResult` and a `NudgeError` have `fanOut`, the error has
      `transient`, a stats entry has `clicks` and `deviceToken`, and the fake's raw body has lost two keys.
  11. In a custom transport, send `request.form` as `multipart/form-data` and let the new `operation` names
      through.
  12. Replace raw requests to Nudge with the new methods, one at a time.

  Unchanged: the option names of `createNudgeClient`, `createHttpTransport`, `createFakeTransport({ templates })`,
  `DEFAULT_BASE_URL`, `isNudgeError`, the nine error codes, Node 22 or later, and no runtime dependencies.

## 0.2.0

### Minor Changes

- 31dc3ed: First release under the name `@tilli.dev/nudge.js`; 0.1.0 was published as `@tilli-pro/nudge.js`.

  Breaking changes from 0.1.0:

  - `createSendClient({ apiKey, baseUrl })` becomes `createNudgeClient({ apiKey, baseUrl? })`;
    `baseUrl` is the API root ending in `/api`, and the routes are appended.
  - `createClient({ apiKey, baseUrl, authCredentials })` and `listNudges()` are removed: the
    client uses an API key only.
  - `send({ nudgeId, recipient: { email }, mergeTags })` becomes `sendByTemplate({ externalRef,
channel, to: { email }, mergeTags })`; a nudge without an external ref gets one in the portal.
  - `recipient.name` is removed: Nudge has no recipient-name field, and `toName` was always
    dropped. Pass a merge tag the template uses.
  - `mergeTags` is a `Record<string, string>` only; the `MergeTag[]` form is removed.
  - `options.cc`, `options.bcc` and `files` are removed; `files` never sent base64 on Node 16
    and later.
  - A failure no longer resolves `{ success: false, error }`; it rejects with `NudgeError`, and
    a success resolves `{ accepted: true, notificationLogId }`.
  - Email only becomes `channel: "email" | "sms"`.
  - A new `idempotencyKey` replaces the absence of any idempotency.
  - The CommonJS output under `"type": "module"` that was committed becomes an ESM build that is
    published only and never committed.
  - The warning printed by `createClient` and the errors logged by `listNudges` are gone: the
    package is silent.
  - The exports `MergeTag`, `EmailRecipient`, `NudgeSendOpts`, `NudgeSendResult`,
    `NudgeSendClient`, `sendNudge`, `ClientCreationOpts`, `AnyFunction` and `UnwrapPromise` are
    removed; the new names replace them.

  Migration:

  1. Create one client per API key at module scope: `createNudgeClient({ apiKey, baseUrl })`.
  2. `baseUrl` is the API root and ends in `/api` (production `https://app.nudge.net/api`, the
     default; staging `https://staging.nudge.net/api`; QA `https://qa.nudge.net/api`). If
     your configuration holds the host only, pass `${host}/api`; never pass the host alone:
     the SDK does not add `/api`.
  3. Replace each request to `.../Nudge/Send` with `await client.sendByTemplate({ externalRef,
channel, to, mergeTags, idempotencyKey })`: one call per channel, with the merge tags as a
     record.
  4. Build the idempotency key from what makes the delivery unique across the whole Nudge account.
  5. A caller that put `RecipientId` in its merge tags passes `recipientId` instead.
  6. A caller of Nudge's v1 Send moves to v2 by the same change; v2 looks the template up per
     channel.
  7. Replace an `if (!result.success)` check with `try`/`catch` on `NudgeError`, branch on `code`,
     and log `code` and `status`, never the input.
  8. A raw `GetNotificationDetails` read becomes
     `client.stats.details({ channel, notificationLogId })`.
  9. Stats reads pass wall time `YYYY-MM-DDTHH:mm:ss` plus `timeZone`, not `toISOString()`.
  10. In tests, pass `transport: createFakeTransport({ templates })` with your own catalogue.
