import { describe, expect, it } from "vitest";
import {
  CHANNEL_CODE,
  CHANNEL_QUERY_NAME,
  channelFromCode,
  digitsOnly,
  fromWireTags,
  isBlank,
  type NudgeChannel,
  type NudgeSendChannel,
  PREFERENCE_CHANNEL,
  type PreferenceChannel,
  readString,
  toWireTags,
} from "../src/wire.js";

describe("toWireTags", () => {
  it("keeps the record's key order", () => {
    expect(toWireTags({ zeta: "1", alpha: "2", mid: "" })).toEqual([
      { tagName: "zeta", tagValue: "1" },
      { tagName: "alpha", tagValue: "2" },
      { tagName: "mid", tagValue: "" },
    ]);
    expect(toWireTags({})).toEqual([]);
  });
});

describe("fromWireTags", () => {
  it("turns a tag list back into a record", () => {
    const record = fromWireTags([
      { tagName: "zeta", tagValue: "1" },
      { TagName: "alpha", TagValue: "2" },
      { tagName: "zeta", tagValue: "3" },
    ]);
    expect(record).toEqual({ zeta: "3", alpha: "2" });
    expect(Object.keys(record ?? {})).toEqual(["zeta", "alpha"]);
    expect(fromWireTags([])).toEqual({});
    expect(
      Object.keys(
        fromWireTags([{ tagName: "__proto__", tagValue: "x" }]) ?? {},
      ),
    ).toEqual(["__proto__"]);
  });

  it("refuses anything but a list of name and value pairs", () => {
    const refused: unknown[] = [undefined, null, "x", {}, [null], [["a", "b"]]];
    refused.push(
      [{ tagName: "a" }],
      [{ tagValue: "a" }],
      [{ tagName: "a", tagValue: 1 }],
      [{ tagName: 1, tagValue: "a" }],
    );
    for (const value of refused) expect(fromWireTags(value)).toBeUndefined();
  });
});

describe("channels", () => {
  it("maps the five channels to 0 to 4, and back", () => {
    expect(CHANNEL_CODE).toEqual({
      email: 0,
      sms: 1,
      whatsapp: 2,
      push: 3,
      ivr: 4,
    });
    for (const [name, code] of Object.entries(CHANNEL_CODE)) {
      expect(channelFromCode(code)).toBe(name);
    }
  });

  it("names the four send channels for the details query", () => {
    expect(CHANNEL_QUERY_NAME).toEqual({
      email: "Email",
      sms: "SMS",
      whatsapp: "WhatsApp",
      ivr: "IVR",
    });
  });

  it("lists the eight preference channels by wire number", () => {
    expect(PREFERENCE_CHANNEL).toEqual([
      "email",
      "sms",
      "whatsapp",
      "push",
      "ivr",
      "webform",
      "print",
      "wallet",
    ]);
    for (const [name, code] of Object.entries(CHANNEL_CODE)) {
      expect(PREFERENCE_CHANNEL[code]).toBe(name);
    }
  });

  it("reads no channel from other codes", () => {
    for (const code of [
      5,
      6,
      7,
      -1,
      0.5,
      "0",
      "email",
      null,
      undefined,
      true,
      Number.NaN,
    ]) {
      expect(channelFromCode(code)).toBeUndefined();
    }
  });

  it("keeps push out of the send channels and the three extra names out of NudgeChannel", () => {
    const send: readonly NudgeSendChannel[] = [
      "email",
      "sms",
      "whatsapp",
      "ivr",
    ];
    const all: readonly NudgeChannel[] = [...send, "push"];
    const stored: readonly PreferenceChannel[] = [
      ...all,
      "webform",
      "print",
      "wallet",
    ];
    // @ts-expect-error push is not a send channel
    const push: NudgeSendChannel = "push";
    // @ts-expect-error webform is a preference channel only
    const webform: NudgeChannel = "webform";
    expect([...stored, push, webform]).toHaveLength(10);
  });
});

describe("readString", () => {
  it("reads a string ignoring key case and nothing else", () => {
    expect(readString({ NotificationLogId: "a" }, "notificationLogId")).toBe(
      "a",
    );
    expect(readString({ id: "" }, "id")).toBe("");
    for (const body of [{ id: 1 }, { id: null }, {}, ["id"], null, "id"])
      expect(readString(body, "id")).toBeNull();
  });
});

describe("digitsOnly", () => {
  it("keeps only digits", () => {
    expect(digitsOnly("+1 (555) 010-0001")).toBe("15550100001");
    expect(digitsOnly("abc")).toBe("");
    expect(digitsOnly("")).toBe("");
  });
});

describe("isBlank", () => {
  it("is true for no text and for everything trim removes", () => {
    for (const text of [
      "",
      " ",
      "\t\n\v\f\r",
      "\u00a0",
      "\u1680\u2000\u200a\u2028\u2029\u202f\u205f\u3000",
      "\ufeff",
    ]) {
      expect(isBlank(text), JSON.stringify(text)).toBe(true);
    }
  });

  it("is true for the next-line control and the four separator controls", () => {
    for (const text of [
      "\u0085",
      "\u001c",
      "\u001d",
      "\u001e",
      "\u001f",
      " \u0085 ",
      "\u001c\t\u0085\u00a0\u001f",
    ]) {
      expect(isBlank(text), JSON.stringify(text)).toBe(true);
      expect(text.trim(), JSON.stringify(text)).not.toBe("");
    }
  });

  it("is false for text that holds anything else", () => {
    for (const text of [
      "a",
      " a ",
      "\u0085a\u001c",
      "\u001b",
      "\u0000",
      "\u0084",
      "\u0086",
      "\u200b",
      "\u{1F600}",
      "\ud83d",
    ]) {
      expect(isBlank(text), JSON.stringify(text)).toBe(false);
    }
  });
});
