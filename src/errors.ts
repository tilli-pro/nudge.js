import type { NudgeChannel } from "./wire.js";

export type NudgeErrorCode =
  | "unauthorized"
  | "not-found"
  | "invalid"
  | "rejected"
  | "conflict"
  | "rate-limited"
  | "server"
  | "network"
  | "timeout";

const NUDGE_ERROR_BRAND: unique symbol = Symbol.for(
  "@tilli.dev/nudge.js:NudgeError",
);

/** One channel's outcome in a send that reached more than one channel. */
export type SendLeg =
  | {
      readonly channel: NudgeChannel;
      readonly accepted: true;
      readonly notificationLogId: string;
    }
  | {
      readonly channel: NudgeChannel;
      readonly accepted: false;
      /** Same vocabulary as NudgeError.code. "rejected" is a policy outcome or nothing queued. */
      readonly code: NudgeErrorCode;
      readonly nudgeErrCode: number | null;
      readonly notificationLogId: string | null;
    };

const TRANSIENT_CODES: ReadonlySet<NudgeErrorCode> = new Set<NudgeErrorCode>([
  "rate-limited",
  "server",
  "network",
  "timeout",
]);

export class NudgeError extends Error {
  readonly name = "NudgeError";
  readonly code: NudgeErrorCode;
  readonly operation: string;
  readonly status: number | null;
  /** true only when repeating this exact call is safe and can help. */
  readonly retryable: boolean;
  /** true when the code is of the kind that can pass by itself, whether or not a repeat is safe. */
  readonly transient: boolean;
  readonly retryAfterSeconds: number | null;
  readonly nudgeErrCode: number | null;
  readonly notificationLogId: string | null;
  /** Legs an account rule added, or every leg of sendMultiChannel. [] when none. */
  readonly fanOut: readonly SendLeg[];
  /** Not enumerable: may hold addresses or file content. */
  declare readonly serverMessage: string | null;

  constructor(init: {
    readonly code: NudgeErrorCode;
    readonly operation: string;
    readonly status?: number | null;
    readonly retryAfterSeconds?: number | null;
    readonly nudgeErrCode?: number | null;
    readonly notificationLogId?: string | null;
    readonly serverMessage?: string | null;
    readonly fanOut?: readonly SendLeg[];
    /**
     * false marks the failed request as unsafe to repeat. Default true. For
     * an error a transport throws, the client decides it from the call.
     */
    readonly replaySafe?: boolean;
    readonly cause?: unknown;
  }) {
    const status = init.status ?? null;
    const message = `nudge ${init.operation}: ${init.code}${
      status === null ? "" : ` (HTTP ${status})`
    }`;
    if (init.cause === undefined) {
      super(message);
    } else {
      super(message, { cause: init.cause });
    }
    this.code = init.code;
    this.operation = init.operation;
    this.status = status;
    this.fanOut = [...(init.fanOut ?? [])];
    this.transient = TRANSIENT_CODES.has(init.code);
    // A refused request was not carried out; any other transient failure may
    // have been. A leg that was accepted would be sent again by a repeat.
    this.retryable =
      (init.code === "rate-limited" ||
        (this.transient && init.replaySafe !== false)) &&
      !this.fanOut.some((leg) => leg.accepted);
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
    this.nudgeErrCode = init.nudgeErrCode ?? null;
    this.notificationLogId = init.notificationLogId ?? null;
    Object.defineProperty(this, "serverMessage", {
      value: init.serverMessage ?? null,
      enumerable: false,
      writable: false,
      configurable: false,
    });
  }
}

Object.defineProperty(NudgeError.prototype, NUDGE_ERROR_BRAND, {
  value: true,
});

export function isNudgeError(value: unknown): value is NudgeError {
  if (
    value === null ||
    (typeof value !== "object" && typeof value !== "function")
  ) {
    return false;
  }
  return (value as Record<symbol, unknown>)[NUDGE_ERROR_BRAND] === true;
}
