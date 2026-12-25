import { readField } from "./classify.js";

/** The channels Nudge has, wire numbers 0 to 4. */
export type NudgeChannel = "email" | "sms" | "whatsapp" | "push" | "ivr";

/** The channels this SDK can send on and that have a log the other routes can address. */
export type NudgeSendChannel = Exclude<NudgeChannel, "push">;

/** Channels a stored preference row can carry, wire numbers 0 to 7. */
export type PreferenceChannel = NudgeChannel | "webform" | "print" | "wallet";

/** How a call names its nudge: exactly one of the two. */
export type NudgeRef =
  | {
      /** Nudge's NudgeExternalRef, resolved per channel. */
      readonly externalRef: string;
      readonly nudgeId?: never;
    }
  | {
      /** The id of the nudge on the call's channel; an integer above 0. */
      readonly nudgeId: number;
      readonly externalRef?: never;
    };

export interface WireMergeTag {
  readonly tagName: string;
  readonly tagValue: string;
}

export const CHANNEL_CODE: Readonly<Record<NudgeChannel, 0 | 1 | 2 | 3 | 4>> = {
  email: 0,
  sms: 1,
  whatsapp: 2,
  push: 3,
  ivr: 4,
};

export const CHANNEL_QUERY_NAME: Readonly<Record<NudgeSendChannel, string>> = {
  email: "Email",
  sms: "SMS",
  whatsapp: "WhatsApp",
  ivr: "IVR",
};

/** Nudge's channel names in lower case; the index is the wire number. */
export const PREFERENCE_CHANNEL: readonly PreferenceChannel[] = [
  "email",
  "sms",
  "whatsapp",
  "push",
  "ivr",
  "webform",
  "print",
  "wallet",
];

const CHANNEL_BY_CODE: readonly NudgeChannel[] = [
  "email",
  "sms",
  "whatsapp",
  "push",
  "ivr",
];

const NON_DIGITS = /[^0-9]/g;
// White space that String.prototype.trim leaves in place: the next-line
// control and the four separator controls.
const MORE_WHITE_SPACE: readonly string[] = [
  "\u0085",
  "\u001c",
  "\u001d",
  "\u001e",
  "\u001f",
];

/** Whether text is empty or holds only what Nudge counts as white space. */
export function isBlank(text: string): boolean {
  let rest = text;
  for (const space of MORE_WHITE_SPACE) {
    rest = rest.replaceAll(space, "");
  }
  return rest.trim() === "";
}

export function channelFromCode(code: unknown): NudgeChannel | undefined {
  return CHANNEL_BY_CODE.find((name) => CHANNEL_CODE[name] === code);
}

export function toWireTags(
  tags: Readonly<Record<string, string>>,
): WireMergeTag[] {
  return Object.entries(tags).map(([tagName, tagValue]) => ({
    tagName,
    tagValue,
  }));
}

export function fromWireTags(
  value: unknown,
): Record<string, string> | undefined {
  if (!Array.isArray(value)) return;
  const pairs: [string, string][] = [];
  for (const item of value as unknown[]) {
    const name = readField(item, "tagName");
    const tagValue = readField(item, "tagValue");
    if (typeof name !== "string" || typeof tagValue !== "string") {
      return;
    }
    pairs.push([name, tagValue]);
  }
  return Object.fromEntries(pairs);
}

export function readString(body: unknown, name: string): string | null {
  const value = readField(body, name);
  return typeof value === "string" ? value : null;
}

export function digitsOnly(value: string): string {
  return value.replace(NON_DIGITS, "");
}
