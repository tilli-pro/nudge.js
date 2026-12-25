import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createNudgeClient } from "../src/index.js";

const REQUIRED = [
  "NUDGE_API_KEY",
  "NUDGE_BASE_URL",
  "NUDGE_FIXTURE_EMAIL",
  "NUDGE_FIXTURE_REF",
] as const;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const enabled =
  process.env.NUDGE_LIVE === "1" &&
  REQUIRED.every((name) => (process.env[name] ?? "") !== "");

function need(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set`);
  }
  return value;
}

describe.skipIf(!enabled)("live Nudge", () => {
  it("sends once, replays the same key and reads the details", async () => {
    const client = createNudgeClient({
      apiKey: need("NUDGE_API_KEY"),
      baseUrl: need("NUDGE_BASE_URL"),
    });
    const input = {
      externalRef: need("NUDGE_FIXTURE_REF"),
      channel: "email",
      to: { email: need("NUDGE_FIXTURE_EMAIL") },
      mergeTags: { fixtureTag: "live test" },
      idempotencyKey: `nudge-js-live:${randomUUID()}`,
    } as const;

    const first = await client.send(input);
    const second = await client.send(input);

    const { notificationLogId } = first;
    expect(second.notificationLogId).toBe(notificationLogId);

    const details = await client.stats.details({
      channel: "email",
      notificationLogId,
    });
    expect(details.notificationLogId).toBe(notificationLogId);
  });

  // Needs NUDGE_FIXTURE_PHONE, and the ref's nudge on SMS as well as e-mail.
  it.skipIf((process.env.NUDGE_FIXTURE_PHONE ?? "") === "")(
    "sends one nudge by e-mail and SMS and reads a leg for each",
    async () => {
      const client = createNudgeClient({
        apiKey: need("NUDGE_API_KEY"),
        baseUrl: need("NUDGE_BASE_URL"),
      });
      const result = await client.sendMultiChannel({
        externalRef: need("NUDGE_FIXTURE_REF"),
        channels: ["email", "sms"],
        to: {
          email: need("NUDGE_FIXTURE_EMAIL"),
          phone: need("NUDGE_FIXTURE_PHONE"),
        },
        mergeTags: { fixtureTag: "live test" },
        idempotencyKey: `nudge-js-live:${randomUUID()}`,
      });

      expect(result.outcome).toBe("all-accepted");
      expect(result.legs.map((leg) => leg.channel)).toEqual(["email", "sms"]);
      for (const leg of result.legs) {
        expect(leg.accepted && GUID.test(leg.notificationLogId)).toBe(true);
      }
    },
  );

  // Needs NUDGE_FIXTURE_PHONE and NUDGE_FIXTURE_OTP_REF, a nudge on SMS whose template holds %OTP%.
  it.skipIf(
    (process.env.NUDGE_FIXTURE_PHONE ?? "") === "" ||
      (process.env.NUDGE_FIXTURE_OTP_REF ?? "") === "",
  )(
    "sends a code, reads when it expires and spends one wrong guess",
    async () => {
      const client = createNudgeClient({
        apiKey: need("NUDGE_API_KEY"),
        baseUrl: need("NUDGE_BASE_URL"),
      });
      const before = Date.now();
      const sent = await client.otp.send({
        externalRef: need("NUDGE_FIXTURE_OTP_REF"),
        channel: "sms",
        to: { phone: need("NUDGE_FIXTURE_PHONE") },
        mergeTags: { fixtureTag: "live test" },
        expirySeconds: 60,
        length: 6,
      });

      expect(GUID.test(sent.notificationLogId)).toBe(true);
      expect(sent.otpSessionId).toBeGreaterThan(0);
      // The instant is read as UTC: about a minute from now, give or take the clocks.
      const expires = Date.parse(sent.expiresAt ?? "");
      expect(expires - before).toBeGreaterThan(0);
      expect(expires - before).toBeLessThan(180_000);

      const checked = await client.otp.verify({
        otpSessionId: sent.otpSessionId,
        code: "012345",
      });
      expect(checked).toMatchObject({ verified: false, reason: "wrong-code" });
    },
  );
});
