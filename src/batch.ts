import {
  isGroupId,
  type NudgeFormPart,
  type NudgeRequestSpec,
  readField,
} from "./classify.js";
import { nudgeRefFields } from "./send.js";
import { CHANNEL_CODE, type NudgeChannel, type NudgeRef } from "./wire.js";

/** A contact file for one nudge by its ref, or for several by their ids. */
export type ContactImportInput = {
  readonly channel: NudgeChannel;
  /** The import's identity in Nudge: a reused name replaces the earlier file. Ends in ".csv". */
  readonly fileName: string;
  /** The CSV, 1 byte to 200 MiB. A string is sent as UTF-8. */
  readonly content: Uint8Array | string;
  /** One character, not whitespace, a double quote or a full stop. Default ",". */
  readonly delimiter?: string;
} & (
  | {
      /** Nudge's NudgeExternalRef, resolved on the import's channel. */
      readonly externalRef: string;
      readonly nudgeIds?: never;
    }
  | {
      /** One or more distinct ids of nudges on the import's channel. */
      readonly nudgeIds: readonly number[];
      readonly externalRef?: never;
    }
);

export interface ContactImportResult {
  /** Always above 0. The same file name answers the same group. */
  readonly recipientGroupId: number;
}

export type LaunchInput = NudgeRef & {
  readonly channel: NudgeChannel;
  /**
   * Omit to launch now. `at` is wall time "YYYY-MM-DDTHH:mm:ss" in `timeZone`, an IANA id of the set
   * Nudge takes: UTC is "Etc/UTC".
   */
  readonly schedule?: { readonly at: string; readonly timeZone: string };
};

/**
 * What an import waits when the client's timeoutMs is shorter: Nudge reads,
 * checks and stores the whole file before it answers.
 */
export const IMPORT_TIMEOUT_FLOOR_MS = 120_000;

const DEFAULT_DELIMITER = ",";
const CSV_CONTENT_TYPE = "text/csv";

// Nudge reads the channel by name or by number; the number is the same one
// the launch sends.
export function importRequest(input: ContactImportInput): NudgeRequestSpec {
  const { content } = input;
  const target: NudgeFormPart[] =
    input.nudgeIds === undefined
      ? [{ name: "NudgeExternalRef", value: input.externalRef }]
      : input.nudgeIds.map((id) => ({ name: "NudgeIds", value: String(id) }));
  const form: NudgeFormPart[] = [
    { name: "Channel", value: String(CHANNEL_CODE[input.channel]) },
    { name: "Delimiter", value: input.delimiter ?? DEFAULT_DELIMITER },
    ...target,
    {
      name: "File",
      filename: input.fileName,
      contentType: CSV_CONTENT_TYPE,
      content:
        typeof content === "string"
          ? new TextEncoder().encode(content)
          : content,
    },
  ];
  return {
    operation: "batch.import",
    method: "POST",
    path: "v1/ContactData/Import",
    form,
  };
}

// A failed import writes 0. recipientIdWarning is not exposed.
export function readImportResult(
  body: unknown,
): ContactImportResult | undefined {
  const id = readField(readField(body, "data"), "recipientGroupId");
  return isGroupId(id) ? { recipientGroupId: id } : undefined;
}

// Nudge takes the time only as "yyyy-MM-dd HH:mm:ss". The zone is sent as
// given.
export function launchRequest(input: LaunchInput): NudgeRequestSpec {
  const body: Record<string, unknown> = {
    channel: CHANNEL_CODE[input.channel],
    ...nudgeRefFields(input),
  };
  if (input.schedule !== undefined) {
    body.scheduledAt = input.schedule.at.replace("T", " ");
    body.ianaTimeZoneId = input.schedule.timeZone;
  }
  return {
    operation: "batch.launch",
    method: "POST",
    path: "v1/Nudge/Launch",
    body,
  };
}
