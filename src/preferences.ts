import { isRecord, type NudgeRequestSpec, readField } from "./classify.js";
import {
  PREFERENCE_CHANNEL,
  type PreferenceChannel,
  readString,
  toWireTags,
} from "./wire.js";

export interface PreferenceLookup {
  readonly recipientId: string;
  readonly customFields?: Readonly<Record<string, string>>;
}

export interface RecipientPreference {
  readonly preferenceType: string;
  readonly channel: PreferenceChannel;
  readonly isSubscribed: boolean;
  readonly lastModifiedOn: string | null;
  readonly modifiedBy: string | null;
  readonly unsubscribeReason: string | null;
  readonly termsVersion: string | null;
  readonly ipAddress: string | null;
  readonly confirmationSentOn: string | null;
}

/** A row of preferences.history: one recorded change. */
export interface PreferenceHistoryEntry
  extends Omit<RecipientPreference, "preferenceType"> {
  /** null on a row that has no category. */
  readonly preferenceType: string | null;
}

/** Sets at least one of the four flags; a flag left out is left alone. */
export interface PreferenceChange {
  /** A category's external preference ref, or its name. */
  readonly preferenceType: string;
  readonly email?: boolean;
  /** Needs the update's phone. */
  readonly sms?: boolean;
  /** Sent as whatsAppSubscribed; needs the update's phone. */
  readonly whatsapp?: boolean;
  /** Sent as ivrSubscribed; needs the update's phone. */
  readonly ivr?: boolean;
  /** At most 100 characters. */
  readonly unsubscribeReason?: string;
}

export interface PreferenceUpdate {
  /** At least one of recipientId, email and phone; filled when given. */
  readonly recipientId?: string;
  /** Required, unless recipientId is given, when a change sets email. */
  readonly email?: string;
  /** Required when a change sets sms, whatsapp or ivr. */
  readonly phone?: string;
  readonly customFields?: Readonly<Record<string, string>>;
  /** At least one. */
  readonly changes: readonly PreferenceChange[];
  readonly consentDate?: string;
  readonly ipAddress?: string;
  readonly termsVersion?: string;
}

/** A link names the recipient, the recipient's parent, or both: each id at most 256 characters. */
export type PreferenceLinkInput = (
  | { readonly recipientId: string; readonly parentRecipientId?: string }
  | { readonly parentRecipientId: string; readonly recipientId?: never }
) & {
  /** Not blank, at most 64 characters; sent trimmed. */
  readonly recipientType?: string;
  /** Not blank, at most 64 characters; sent trimmed. */
  readonly parentRecipientType?: string;
  /** Integer 1 to 525600, sent as urlExpiryInMinutes. Omitted: the account's default. */
  readonly expiresInMinutes?: number;
  /**
   * Category names, exact case, sent as preferences. 1 to 500, each at most
   * 256 characters. An empty list is refused: leave it out for every category.
   */
  readonly categories?: readonly string[];
  /** At most 256 characters. */
  readonly customerName?: string;
  /** At most 320 characters; sent as emailAddress. */
  readonly email?: string;
  /** At most 500. The names of the link's own fields and EmailAddress are refused. */
  readonly customFields?: Readonly<Record<string, string>>;
  /** Nudge's default is true. */
  readonly hideHeader?: boolean;
  /** true returns the long URL in place of a short link. */
  readonly longUrl?: boolean;
};

export interface PreferenceLink {
  /** The recipient's preference page; Nudge's customerPreferenceUrl. */
  readonly url: string;
}

export type PreferenceLookupOperation =
  | "preferences.get"
  | "preferences.history";

const LOOKUP_PATH: Readonly<Record<PreferenceLookupOperation, string>> = {
  "preferences.get": "v1/CustomerPreference/Get",
  "preferences.history": "v1/CustomerPreference/GetHistory",
};

export function preferenceLookupRequest(
  operation: PreferenceLookupOperation,
  lookup: PreferenceLookup,
): NudgeRequestSpec {
  return {
    operation,
    method: "POST",
    path: LOOKUP_PATH[operation],
    body: {
      recipientId: lookup.recipientId,
      customFields: toWireTags(lookup.customFields ?? {}),
    },
  };
}

// One row of either list. typed says whether its category is a name the
// list can hold; a row on a channel Nudge does not name is skipped.
function readRows<Type extends string | null>(
  body: unknown,
  typed: (value: unknown) => value is Type,
):
  | (Omit<RecipientPreference, "preferenceType"> & {
      readonly preferenceType: Type;
    })[]
  | undefined {
  if (!Array.isArray(body)) return;
  const result = [];
  for (const item of body as unknown[]) {
    if (!isRecord(item)) return;
    const preferenceType = readField(item, "preferenceType");
    const isSubscribed = readField(item, "isSubscribed");
    if (!typed(preferenceType) || typeof isSubscribed !== "boolean") {
      return;
    }
    const name = readString(item, "channel")?.toLowerCase();
    const channel = PREFERENCE_CHANNEL.find((known) => known === name);
    if (channel === undefined) continue;
    result.push({
      preferenceType,
      channel,
      isSubscribed,
      lastModifiedOn: readString(item, "lastModifiedOn"),
      modifiedBy: readString(item, "modifiedBy"),
      unsubscribeReason: readString(item, "unsubscribeReason"),
      termsVersion: readString(item, "termsVersion"),
      ipAddress: readString(item, "ipAddress"),
      confirmationSentOn: readString(item, "subscribeConfEmailSentTime"),
    });
  }
  return result;
}

function isName(value: unknown): value is string {
  return typeof value === "string";
}

function isNameOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

export function readPreferenceList(
  body: unknown,
): readonly RecipientPreference[] | undefined {
  return readRows(body, isName);
}

// A stored preference can have no category; its history rows name none.
export function readPreferenceHistory(
  body: unknown,
): readonly PreferenceHistoryEntry[] | undefined {
  return readRows(body, isNameOrNull);
}

function changeBody(change: PreferenceChange): Record<string, unknown> {
  const body: Record<string, unknown> = {
    preferenceType: change.preferenceType,
  };
  if (change.email !== undefined) body.emailSubscribed = change.email;
  if (change.sms !== undefined) body.smsSubscribed = change.sms;
  if (change.whatsapp !== undefined) body.whatsAppSubscribed = change.whatsapp;
  if (change.ivr !== undefined) body.ivrSubscribed = change.ivr;
  if (change.unsubscribeReason !== undefined) {
    body.unsubscribeReason = change.unsubscribeReason;
  }
  return body;
}

export function preferenceUpdateRequest(
  update: PreferenceUpdate,
): NudgeRequestSpec {
  const body: Record<string, unknown> = {};
  if (update.recipientId !== undefined) body.recipientId = update.recipientId;
  if (update.email !== undefined) body.emailAddress = update.email;
  if (update.phone !== undefined) body.phoneNumber = update.phone;
  body.customFields = toWireTags(update.customFields ?? {});
  body.preferences = update.changes.map(changeBody);
  if (update.consentDate !== undefined) body.consentDate = update.consentDate;
  if (update.ipAddress !== undefined) body.ipAddress = update.ipAddress;
  if (update.termsVersion !== undefined)
    body.termsVersion = update.termsVersion;
  return {
    operation: "preferences.update",
    method: "POST",
    path: "v1/CustomerPreference/Update",
    body,
  };
}

/**
 * Whether a repeat of the update sets the same state again and adds nothing.
 * It does when the update names its recipient by recipientId, or by one
 * address alone. An e-mail address and a phone number together, without a
 * recipientId, are stored anew on every call.
 */
export function isUpdateReplaySafe(update: PreferenceUpdate): boolean {
  return (
    update.recipientId !== undefined ||
    update.email === undefined ||
    update.phone === undefined
  );
}

export function readUpdateAccepted(body: unknown): boolean {
  return readField(readField(body, "data"), "success") === true;
}

// A recipient type is sent trimmed: a padded one would match no category.
// preferences and customFields are always sent as lists.
export function preferenceLinkRequest(
  input: PreferenceLinkInput,
): NudgeRequestSpec {
  const body: Record<string, unknown> = {};
  if (input.recipientId !== undefined) body.recipientId = input.recipientId;
  if (input.recipientType !== undefined) {
    body.recipientType = input.recipientType.trim();
  }
  if (input.parentRecipientId !== undefined) {
    body.parentRecipientId = input.parentRecipientId;
  }
  if (input.parentRecipientType !== undefined) {
    body.parentRecipientType = input.parentRecipientType.trim();
  }
  if (input.expiresInMinutes !== undefined) {
    body.urlExpiryInMinutes = input.expiresInMinutes;
  }
  body.preferences = [...(input.categories ?? [])];
  if (input.customerName !== undefined) body.customerName = input.customerName;
  body.customFields = toWireTags(input.customFields ?? {});
  if (input.email !== undefined) body.emailAddress = input.email;
  if (input.hideHeader !== undefined) body.hideHeader = input.hideHeader;
  if (input.longUrl !== undefined) body.longUrl = input.longUrl;
  return {
    operation: "preferences.link",
    method: "POST",
    path: "v1/CustomerPreference/CreateNudgeCustomerPreferenceLink",
    body,
  };
}

// The preference link is the whole result: nothing else of the answer is read.
export function readPreferenceLink(body: unknown): PreferenceLink | undefined {
  const url = readString(readField(body, "data"), "customerPreferenceUrl");
  if (url === null || url === "") return;
  return { url };
}
