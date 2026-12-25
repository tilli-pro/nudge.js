import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as nudge from "../src/index.js";
import type {
  AttachmentMimeType,
  CallOptions,
  ClickEvent,
  ContactImportInput,
  ContactImportResult,
  DirectEmailInput,
  DirectSendInput,
  DirectSmsInput,
  DirectWhatsAppInput,
  EmailAttachment,
  EmailExtras,
  FakeNudgeTransport,
  FakeOtp,
  FakeTemplate,
  FakeTransportOptions,
  HttpTransportOptions,
  LaunchInput,
  MultiChannelSendInput,
  MultiChannelSendResult,
  NotificationBody,
  NotificationDetails,
  NotificationLogEntry,
  NotificationLogPage,
  NudgeBatch,
  NudgeChannel,
  NudgeClient,
  NudgeClientOptions,
  NudgeErrorCode,
  NudgeFormPart,
  NudgeHttpMethod,
  NudgeOtp,
  NudgePreferences,
  NudgeRef,
  NudgeRequest,
  NudgeResponse,
  NudgeSendChannel,
  NudgeStats,
  NudgeSurveys,
  NudgeTransport,
  OtpSendInput,
  OtpSendResult,
  OtpVerifyInput,
  OtpVerifyResult,
  PreferenceChange,
  PreferenceChannel,
  PreferenceHistoryEntry,
  PreferenceLink,
  PreferenceLinkInput,
  PreferenceLookup,
  PreferenceUpdate,
  RecipientPreference,
  SendCollections,
  SendInput,
  SendLeg,
  SendResult,
  StatsBodyInput,
  StatsDetailsInput,
  StatsQuery,
  SurveyAnswer,
  SurveyPage,
  SurveyQuery,
  SurveySubmission,
} from "../src/index.js";

// Compile-time check: each type named here must be exported by src/index.ts.
export type PublicTypes = [
  AttachmentMimeType,
  CallOptions,
  ClickEvent,
  ContactImportInput,
  ContactImportResult,
  DirectEmailInput,
  DirectSendInput,
  DirectSmsInput,
  DirectWhatsAppInput,
  EmailAttachment,
  EmailExtras,
  FakeNudgeTransport,
  FakeOtp,
  FakeTemplate,
  FakeTransportOptions,
  HttpTransportOptions,
  LaunchInput,
  MultiChannelSendInput,
  MultiChannelSendResult,
  NotificationBody,
  NotificationDetails,
  NotificationLogEntry,
  NotificationLogPage,
  NudgeBatch,
  NudgeChannel,
  NudgeClient,
  NudgeClientOptions,
  NudgeErrorCode,
  NudgeFormPart,
  NudgeHttpMethod,
  NudgeOtp,
  NudgePreferences,
  NudgeRef,
  NudgeRequest,
  NudgeResponse,
  NudgeSendChannel,
  NudgeStats,
  NudgeSurveys,
  NudgeTransport,
  OtpSendInput,
  OtpSendResult,
  OtpVerifyInput,
  OtpVerifyResult,
  PreferenceChange,
  PreferenceChannel,
  PreferenceHistoryEntry,
  PreferenceLink,
  PreferenceLinkInput,
  PreferenceLookup,
  PreferenceUpdate,
  RecipientPreference,
  SendCollections,
  SendInput,
  SendLeg,
  SendResult,
  StatsBodyInput,
  StatsDetailsInput,
  StatsQuery,
  SurveyAnswer,
  SurveyPage,
  SurveyQuery,
  SurveySubmission,
];

const RUNTIME_NAMES = [
  "DEFAULT_BASE_URL",
  "NudgeError",
  "createFakeTransport",
  "createHttpTransport",
  "createNudgeClient",
  "isNudgeError",
];

// The 68 types of 1.0, in the order of the lists above.
const TYPE_NAMES = [
  "AttachmentMimeType",
  "CallOptions",
  "ClickEvent",
  "ContactImportInput",
  "ContactImportResult",
  "DirectEmailInput",
  "DirectSendInput",
  "DirectSmsInput",
  "DirectWhatsAppInput",
  "EmailAttachment",
  "EmailExtras",
  "FakeNudgeTransport",
  "FakeOtp",
  "FakeTemplate",
  "FakeTransportOptions",
  "HttpTransportOptions",
  "LaunchInput",
  "MultiChannelSendInput",
  "MultiChannelSendResult",
  "NotificationBody",
  "NotificationDetails",
  "NotificationLogEntry",
  "NotificationLogPage",
  "NudgeBatch",
  "NudgeChannel",
  "NudgeClient",
  "NudgeClientOptions",
  "NudgeErrorCode",
  "NudgeFormPart",
  "NudgeHttpMethod",
  "NudgeOtp",
  "NudgePreferences",
  "NudgeRef",
  "NudgeRequest",
  "NudgeResponse",
  "NudgeSendChannel",
  "NudgeStats",
  "NudgeSurveys",
  "NudgeTransport",
  "OtpSendInput",
  "OtpSendResult",
  "OtpVerifyInput",
  "OtpVerifyResult",
  "PreferenceChange",
  "PreferenceChannel",
  "PreferenceHistoryEntry",
  "PreferenceLink",
  "PreferenceLinkInput",
  "PreferenceLookup",
  "PreferenceUpdate",
  "RecipientPreference",
  "SendCollections",
  "SendInput",
  "SendLeg",
  "SendResult",
  "StatsBodyInput",
  "StatsDetailsInput",
  "StatsQuery",
  "SurveyAnswer",
  "SurveyPage",
  "SurveyQuery",
  "SurveySubmission",
];

// Every name src/index.ts exports as a type, read from its text: a type leaves no trace at run time.
function exportedTypeNames(): string[] {
  const source = readFileSync(
    resolve(import.meta.dirname, "..", "src", "index.ts"),
    "utf8",
  );
  return [...source.matchAll(/export type \{([^}]*)\}/g)]
    .flatMap((match) => (match[1] ?? "").split(","))
    .map((name) => name.trim())
    .filter((name) => name !== "")
    .sort();
}

describe("the public API", () => {
  it("exports exactly the types of 1.0, and none of the names 1.0 removed", () => {
    const names = exportedTypeNames();
    expect(names).toEqual(TYPE_NAMES);
    expect(names).toHaveLength(62);
    for (const removed of [
      "SendByTemplateInput",
      "NudgeRecipient",
      "NudgeLogChannel",
    ]) {
      expect(names, removed).not.toContain(removed);
    }
  });

  it("exports nothing but named values and named types", () => {
    const source = readFileSync(
      resolve(import.meta.dirname, "..", "src", "index.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/export \*/);
    expect(source).not.toMatch(/export default/);
    expect(source.match(/^export /gm)?.length).toBe(
      source.match(/^export (type )?\{/gm)?.length,
    );
    // A type inside a value list would escape the list of types above.
    const valueLists = [...source.matchAll(/^export \{([^}]*)\}/gm)].map(
      (match) => match[1] ?? "",
    );
    expect(valueLists.length).toBeGreaterThan(0);
    for (const list of valueLists) {
      expect(list).not.toMatch(/\btype\b/);
    }
  });

  it("exports exactly the runtime names of the public API", () => {
    expect(Object.keys(nudge).sort()).toEqual([...RUNTIME_NAMES].sort());
  });

  it("points DEFAULT_BASE_URL at production", () => {
    expect(nudge.DEFAULT_BASE_URL).toBe("https://app.nudge.net/api");
  });

  it("has one send method and no sendByTemplate", () => {
    const client = nudge.createNudgeClient({
      apiKey: "test-api-key",
      transport: nudge.createFakeTransport({ templates: [] }),
    });
    expect(Object.keys(client)).toEqual([
      "send",
      "sendDirect",
      "sendMultiChannel",
      "otp",
      "stats",
      "preferences",
      "batch",
      "surveys",
    ]);
    expect(Object.keys(client.batch)).toEqual(["import", "launch"]);
    expect(Object.keys(client.surveys)).toEqual(["list"]);
    expect(Object.keys(client.otp)).toEqual(["send", "verify"]);
    expect(Object.keys(client.stats)).toEqual(["list", "details", "body"]);
    expect(Object.keys(client.preferences)).toEqual([
      "get",
      "history",
      "update",
      "createLink",
    ]);
    expect(client).not.toHaveProperty("sendByTemplate");
  });

  it("drops the 0.1.0 API", () => {
    for (const name of [
      "createClient",
      "createSendClient",
      "sendNudge",
      "listNudges",
    ]) {
      expect(nudge).not.toHaveProperty(name);
    }
  });
});
