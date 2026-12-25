import { isRecord, type NudgeRequestSpec, readField } from "./classify.js";
import {
  CHANNEL_CODE,
  CHANNEL_QUERY_NAME,
  digitsOnly,
  type NudgeChannel,
  type NudgeSendChannel,
  readString,
} from "./wire.js";

export interface StatsQuery {
  readonly channel: NudgeChannel;
  /**
   * IANA id: Nudge reads from/to and writes the times in it. Nudge takes a list of ids, not every
   * one: UTC is "Etc/UTC", and "UTC" rejects as invalid (nudgeErrCode 136).
   */
  readonly timeZone: string;
  /**
   * Asks for that one log, and goes alone: not blank, and not with
   * recipientId, email, phone, status, nudgeId, from, to or a skip above 0.
   */
  readonly notificationLogId?: string;
  readonly recipientId?: string;
  /** With channel "email" only. */
  readonly email?: string;
  /** With channel "sms", "whatsapp" or "ivr" only. */
  readonly phone?: string;
  /** Nudge's numeric log status. */
  readonly status?: number;
  /**
   * "YYYY-MM-DDTHH:mm:ss" wall time in timeZone. Nudge returns logs scheduled
   * in [from, to + 24 h); without from it starts at now - 7 days, without to it
   * ends at now + 24 h.
   */
  readonly from?: string;
  readonly to?: string;
  readonly skip?: number;
  /** 1 to 100, or 1 to 25 with includeClicks. Nudge's default is 10. */
  readonly top?: number;
  /**
   * Only logs of this nudge. Nudge answers not-found when the nudge has no
   * log on this channel.
   */
  readonly nudgeId?: number;
  /** Adds up to 10 click events per entry. Nudge returns none for "ivr". */
  readonly includeClicks?: boolean;
}

export interface ClickEvent {
  /** Wall time in the query's timeZone. */
  readonly clickedOn: string | null;
  readonly device: string | null;
  readonly browser: string | null;
  readonly platform: string | null;
  readonly mergeTagName: string | null;
  readonly shortUrlKey: string | null;
}

export interface NotificationLogEntry {
  readonly notificationLogId: string;
  readonly recipientId: string | null;
  readonly email: string | null;
  /** null on push entries. */
  readonly phone: string | null;
  /** Push entries only. */
  readonly deviceToken: string | null;
  /** Wall time in the query's timeZone. */
  readonly scheduledOn: string;
  /** Wall time in the query's timeZone. */
  readonly sentOn: string | null;
  readonly status: number;
  readonly statusText: string;
  readonly failureDescription: string | null;
  readonly nudgeName: string | null;
  readonly clicksCount: number;
  /**
   * null unless the query set includeClicks. At most 10, the most recently
   * recorded first; clicksCount is the total.
   */
  readonly clicks: readonly ClickEvent[] | null;
}

export interface NotificationLogPage {
  readonly entries: readonly NotificationLogEntry[];
}

export interface NotificationDetails {
  readonly notificationLogId: string;
  readonly recipientId: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly status: string;
  /**
   * The e-mail log of a single send has the key RecipientId, null when the send named no recipient id.
   * Another log can hold other keys.
   */
  readonly customFields: Readonly<Record<string, unknown>>;
  readonly paymentUrl: string | null;
  /**
   * [] when the answer holds null for them. Beside the tags the send passed, the list holds tags
   * Nudge fills in itself, the recipient's unsubscribe link among them: handle it as the message
   * itself. Find a tag by its name.
   */
  readonly mergeTags: readonly {
    readonly name: string;
    readonly value: string;
    readonly isServiceTag: boolean;
  }[];
}

export interface StatsDetailsInput {
  /** Not "push": Nudge has no details for a push log. */
  readonly channel: NudgeSendChannel;
  readonly notificationLogId: string;
}

export interface StatsBodyInput {
  readonly channel: "email" | "sms";
  readonly notificationLogId: string;
}

export interface NotificationBody {
  /** null when Nudge holds the email log and no body for it. */
  readonly content: string | null;
}

function readNumber(body: unknown, name: string): number | null {
  const value = readField(body, name);
  return typeof value === "number" ? value : null;
}

export function statsListRequest(query: StatsQuery): NudgeRequestSpec {
  const body: Record<string, unknown> = {
    channel: CHANNEL_CODE[query.channel],
    ianaTimeZoneId: query.timeZone,
  };
  if (query.notificationLogId !== undefined) {
    body.notificationLogId = query.notificationLogId;
  }
  if (query.recipientId !== undefined) body.recipientId = query.recipientId;
  if (query.email !== undefined) body.email = query.email;
  if (query.phone !== undefined) body.mobileNumber = digitsOnly(query.phone);
  if (query.status !== undefined) body.status = query.status;
  if (query.from !== undefined) body.fromTime = query.from;
  if (query.to !== undefined) body.toTime = query.to;
  if (query.skip !== undefined) body.skip = query.skip;
  if (query.top !== undefined) body.top = query.top;
  if (query.nudgeId !== undefined) body.nudgeId = query.nudgeId;
  if (query.includeClicks === true) body.returnClicks = true;
  return {
    operation: "stats.list",
    method: "POST",
    path: "v1/NotificationStats",
    body,
  };
}

function readClick(item: unknown): ClickEvent | undefined {
  if (!isRecord(item)) return;
  return {
    clickedOn: readString(item, "clickedOn"),
    device: readString(item, "device"),
    browser: readString(item, "browser"),
    platform: readString(item, "platForm"),
    mergeTagName: readString(item, "mergeTagName"),
    shortUrlKey: readString(item, "shortUrlKey"),
  };
}

// Nudge leaves clickEvents out when it has none to give, so no key on a
// query that asked is an empty list.
function readClicks(value: unknown): readonly ClickEvent[] | undefined {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return;
  const clicks: ClickEvent[] = [];
  for (const item of value as unknown[]) {
    const click = readClick(item);
    if (click === undefined) return;
    clicks.push(click);
  }
  return clicks;
}

/** What a reader of a page needs of the query that asked for it. */
export type StatsPageQuery = Pick<StatsQuery, "channel" | "includeClicks">;

function readEntry(
  item: unknown,
  query: StatsPageQuery | undefined,
): NotificationLogEntry | undefined {
  if (!isRecord(item)) return;
  const guid = readString(item, "guid");
  const scheduledOn = readString(item, "scheduledOn");
  const statusText = readString(item, "statusText");
  const status = readNumber(item, "status");
  const clicksCount = readNumber(item, "clicksCount");
  if (
    guid === null ||
    scheduledOn === null ||
    statusText === null ||
    status === null ||
    clicksCount === null
  ) {
    return;
  }
  const clicks =
    query?.includeClicks === true
      ? readClicks(readField(item, "clickEvents"))
      : null;
  if (clicks === undefined) return;
  // For a push log Nudge puts the device token in mobileNumber.
  const push = query?.channel === "push";
  const mobileNumber = readString(item, "mobileNumber");
  return {
    notificationLogId: guid,
    recipientId: readString(item, "recipientId"),
    email: readString(item, "toEmail"),
    phone: push ? null : mobileNumber,
    deviceToken: push ? mobileNumber : null,
    scheduledOn,
    sentOn: readString(item, "sentOn"),
    status,
    statusText,
    failureDescription: readString(item, "failureDescription"),
    nudgeName: readString(item, "nudgeName"),
    clicksCount,
    clicks,
  };
}

export function readLogPage(
  body: unknown,
  query?: StatsPageQuery,
): NotificationLogPage | undefined {
  const data = readField(body, "data");
  if (!isRecord(data)) return;
  const pageData = readField(data, "pageData");
  if (!Array.isArray(pageData)) return;
  const entries: NotificationLogEntry[] = [];
  for (const item of pageData as unknown[]) {
    const entry = readEntry(item, query);
    if (entry === undefined) return;
    entries.push(entry);
  }
  return { entries };
}

export function statsDetailsRequest(
  input: StatsDetailsInput,
): NudgeRequestSpec {
  return {
    operation: "stats.details",
    method: "GET",
    path: "v1/NotificationStats/GetNotificationDetails",
    query: {
      channel: CHANNEL_QUERY_NAME[input.channel],
      notificationLogId: input.notificationLogId,
    },
  };
}

function readMergeTags(
  value: unknown,
): NotificationDetails["mergeTags"] | undefined {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) return;
  const tags: { name: string; value: string; isServiceTag: boolean }[] = [];
  for (const item of value as unknown[]) {
    const name = readString(item, "name");
    if (name === null) return;
    tags.push({
      name,
      value: readString(item, "value") ?? "",
      isServiceTag: readField(item, "isServiceTag") === true,
    });
  }
  return tags;
}

export function readDetails(body: unknown): NotificationDetails | undefined {
  const data = readField(body, "data");
  if (!isRecord(data)) return;
  const id = readString(data, "id");
  const status = readString(data, "status");
  if (id === null || status === null) return;
  const mergeTags = readMergeTags(readField(data, "mergeTags"));
  if (mergeTags === undefined) return;
  const customFields = readField(data, "customFields");
  return {
    notificationLogId: id,
    recipientId: readString(data, "recipientId"),
    email: readString(data, "email"),
    phone: readString(data, "phoneNumber"),
    status,
    customFields: isRecord(customFields) ? customFields : {},
    paymentUrl: readString(data, "paymentUrl"),
    mergeTags,
  };
}

export function statsBodyRequest(input: StatsBodyInput): NudgeRequestSpec {
  return {
    operation: "stats.body",
    method: "POST",
    path: "v1/NotificationStats/GetNotificationBody",
    body: {
      channel: CHANNEL_CODE[input.channel],
      notificationLogId: input.notificationLogId,
    },
  };
}

export function readBody(body: unknown): NotificationBody | undefined {
  const data = readField(body, "data");
  if (typeof data !== "string") return;
  return { content: data === "" ? null : data };
}
