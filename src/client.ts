import {
  type ContactImportInput,
  type ContactImportResult,
  IMPORT_TIMEOUT_FLOOR_MS,
  importRequest,
  type LaunchInput,
  launchRequest,
  readImportResult,
} from "./batch.js";
import {
  type ClassifyContext,
  classifyNoResponse,
  classifyResponse,
  isReplaySafe,
  type NudgeRequestSpec,
  type NudgeResponse,
  type NudgeTransport,
} from "./classify.js";
import { NudgeError } from "./errors.js";
import { createHttpTransport } from "./http-transport.js";
import {
  OTP_LOCAL_ANSWER,
  type OtpSendInput,
  type OtpSendResult,
  type OtpVerifyInput,
  type OtpVerifyResult,
  otpSendRequest,
  otpVerifyRequest,
  readOtpSendResult,
  readOtpVerifyResult,
} from "./otp.js";
import {
  isUpdateReplaySafe,
  type PreferenceHistoryEntry,
  type PreferenceLink,
  type PreferenceLinkInput,
  type PreferenceLookup,
  type PreferenceLookupOperation,
  type PreferenceUpdate,
  preferenceLinkRequest,
  preferenceLookupRequest,
  preferenceUpdateRequest,
  type RecipientPreference,
  readPreferenceHistory,
  readPreferenceLink,
  readPreferenceList,
  readUpdateAccepted,
} from "./preferences.js";
import {
  type DirectSendInput,
  directSendRequest,
  type MultiChannelSendInput,
  type MultiChannelSendResult,
  multiSendRequest,
  readMultiResult,
  readSendResult,
  type SendInput,
  type SendResult,
  sendRequest,
} from "./send.js";
import {
  type NotificationBody,
  type NotificationDetails,
  type NotificationLogPage,
  readBody,
  readDetails,
  readLogPage,
  type StatsBodyInput,
  type StatsDetailsInput,
  type StatsQuery,
  statsBodyRequest,
  statsDetailsRequest,
  statsListRequest,
} from "./stats.js";
import {
  readSurveyPage,
  type SurveyPage,
  type SurveyQuery,
  surveyListRequest,
} from "./surveys.js";
import {
  validateCallOptions,
  validateClientOptions,
  validateContactImport,
  validateDirectSendInput,
  validateLaunchInput,
  validateMultiChannelSendInput,
  validateOtpSendInput,
  validateOtpVerifyInput,
  validatePreferenceLink,
  validatePreferenceLookup,
  validatePreferenceUpdate,
  validateSendInput,
  validateStatsBody,
  validateStatsDetails,
  validateStatsQuery,
  validateSurveyQuery,
} from "./validate.js";

export interface CallOptions {
  readonly signal?: AbortSignal;
  /**
   * Overrides the client's timeoutMs for this call. Integer, 1 to 600_000
   * (10 minutes); to 1_800_000 (30 minutes) on batch.import.
   */
  readonly timeoutMs?: number;
}

export interface NudgeClientOptions {
  /** The Authorization value; never logged. */
  readonly apiKey: string;
  /** API root; DEFAULT_BASE_URL. */
  readonly baseUrl?: string | undefined;
  /** Per request, applied by the client to any transport; 10_000. Integer, 1 to 600_000. */
  readonly timeoutMs?: number | undefined;
  /** Builds the default HTTP transport only; globalThis.fetch. */
  readonly fetch?: typeof globalThis.fetch | undefined;
  /**
   * Replaces the HTTP transport (tests: createFakeTransport); not with fetch.
   */
  readonly transport?: NudgeTransport | undefined;
}

export interface NudgeOtp {
  /** Sends a code Nudge generates, by e-mail or SMS, and opens its session. */
  send(input: OtpSendInput, options?: CallOptions): Promise<OtpSendResult>;
  /** Checks what the person typed. Not repeatable: a code verifies once. */
  verify(
    input: OtpVerifyInput,
    options?: CallOptions,
  ): Promise<OtpVerifyResult>;
}

export interface NudgeStats {
  list(query: StatsQuery, options?: CallOptions): Promise<NotificationLogPage>;
  details(
    input: StatsDetailsInput,
    options?: CallOptions,
  ): Promise<NotificationDetails>;
  /** What was sent: the e-mail's HTML or the SMS text. */
  body(input: StatsBodyInput, options?: CallOptions): Promise<NotificationBody>;
}

export interface NudgePreferences {
  get(
    lookup: PreferenceLookup,
    options?: CallOptions,
  ): Promise<readonly RecipientPreference[]>;
  /** Every recorded change, newest first; a row can have no category. */
  history(
    lookup: PreferenceLookup,
    options?: CallOptions,
  ): Promise<readonly PreferenceHistoryEntry[]>;
  update(update: PreferenceUpdate, options?: CallOptions): Promise<void>;
  /** A new link to the recipient's preference page, on every call. */
  createLink(
    input: PreferenceLinkInput,
    options?: CallOptions,
  ): Promise<PreferenceLink>;
}

export interface NudgeBatch {
  /**
   * Uploads a contact file for one nudge, or for several. The file name is
   * its identity. Never repeatable: an import can arm a waiting nudge.
   */
  import(
    input: ContactImportInput,
    options?: CallOptions,
  ): Promise<ContactImportResult>;
  /** Schedules a nudge to run, now or at a time. Never repeatable. */
  launch(input: LaunchInput, options?: CallOptions): Promise<void>;
}

export interface NudgeSurveys {
  /**
   * One page of a survey's submissions. A name Nudge does not know resolves
   * an empty page.
   */
  list(query: SurveyQuery, options?: CallOptions): Promise<SurveyPage>;
}

export interface NudgeClient {
  /** One channel to one recipient, by the nudge's externalRef or nudgeId. */
  send(input: SendInput, options?: CallOptions): Promise<SendResult>;
  /**
   * One channel to one recipient with no nudge: the call carries a template
   * id or the content itself. Never repeatable: Nudge keeps no key for it.
   */
  sendDirect(
    input: DirectSendInput,
    options?: CallOptions,
  ): Promise<SendResult>;
  /**
   * One nudge on 2 to 4 channels to one recipient. Resolves when at least
   * one channel was accepted, with a leg per channel; never repeatable.
   */
  sendMultiChannel(
    input: MultiChannelSendInput,
    options?: CallOptions,
  ): Promise<MultiChannelSendResult>;
  readonly otp: NudgeOtp;
  readonly stats: NudgeStats;
  readonly preferences: NudgePreferences;
  readonly batch: NudgeBatch;
  readonly surveys: NudgeSurveys;
}

const DEFAULT_TIMEOUT_MS = 10_000;

// The limit for one call. floorMs raises the client's timeout for one
// operation; a per-call timeoutMs is used as given. Both were held to their
// ceilings when they were checked.
export function callTimeoutMs(
  perCall: number | undefined,
  clientTimeoutMs: number,
  floorMs = 0,
): number {
  return perCall ?? Math.max(clientTimeoutMs, floorMs);
}

// Holds a transport to the call's signal: a request is not started once the
// signal has aborted, and one that is still pending when it aborts rejects
// with the signal's reason, whether or not the transport watches the signal.
function settleBy<T>(signal: AbortSignal, start: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    const done = () => signal.removeEventListener("abort", onAbort);
    let pending: Promise<T>;
    try {
      pending = start();
    } catch (error) {
      done();
      reject(error);
      return;
    }
    Promise.resolve(pending).then(
      (value) => {
        done();
        resolve(value);
      },
      (error: unknown) => {
        done();
        reject(error);
      },
    );
  });
}

export function createNudgeClient(options: NudgeClientOptions): NudgeClient {
  validateClientOptions(options);
  const transport: NudgeTransport =
    options.transport ??
    createHttpTransport({
      apiKey: options.apiKey,
      ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // context is what the classifier needs to know about the request: whether
  // a repeat is safe, and the channel or the channels a send asked for.
  async function execute(
    spec: NudgeRequestSpec,
    callOptions: CallOptions | undefined,
    context?: ClassifyContext,
    floorMs?: number,
  ): Promise<NudgeResponse> {
    validateCallOptions(spec.operation, callOptions);
    const timeoutSignal = AbortSignal.timeout(
      callTimeoutMs(callOptions?.timeoutMs, timeoutMs, floorMs),
    );
    const callerSignal = callOptions?.signal;
    const signal =
      callerSignal === undefined
        ? timeoutSignal
        : AbortSignal.any([timeoutSignal, callerSignal]);
    let response: NudgeResponse;
    try {
      response = await settleBy(signal, () =>
        transport.request({ ...spec, signal }),
      );
    } catch (error) {
      throw classifyNoResponse(
        spec.operation,
        error,
        callerSignal,
        timeoutSignal,
        context,
      );
    }
    const failure = classifyResponse(spec.operation, response, context);
    if (failure !== null) throw failure;
    return response;
  }

  async function read<T>(
    spec: NudgeRequestSpec,
    callOptions: CallOptions | undefined,
    reader: (body: unknown) => T | undefined | false,
    context?: ClassifyContext,
    floorMs?: number,
  ): Promise<T> {
    const response = await execute(spec, callOptions, context, floorMs);
    const value = reader(response.body);
    if (value === undefined || value === false) {
      throw new NudgeError({
        code: "server",
        operation: spec.operation,
        status: response.status,
        replaySafe: isReplaySafe(spec.operation, context),
      });
    }
    return value;
  }

  function lookup<Row>(
    operation: PreferenceLookupOperation,
    reader: (body: unknown) => readonly Row[] | undefined,
  ): (
    input: PreferenceLookup,
    callOptions?: CallOptions,
  ) => Promise<readonly Row[]> {
    return async (input, callOptions) => {
      validatePreferenceLookup(operation, input);
      return await read(
        preferenceLookupRequest(operation, input),
        callOptions,
        reader,
      );
    };
  }

  return {
    async send(input, callOptions) {
      validateSendInput(input);
      // Nudge replays a send only by its idempotency key.
      return await read(
        sendRequest(input),
        callOptions,
        (body) => readSendResult(body, input.channel),
        {
          replaySafe: input.idempotencyKey !== undefined,
          channel: input.channel,
        },
      );
    },
    async sendDirect(input, callOptions) {
      validateDirectSendInput(input);
      return await read(
        directSendRequest(input),
        callOptions,
        (body) => readSendResult(body, input.channel),
        { channel: input.channel },
      );
    },
    async sendMultiChannel(input, callOptions) {
      validateMultiChannelSendInput(input);
      const { channels } = input;
      return await read(
        multiSendRequest(input),
        callOptions,
        (body) => readMultiResult(body, channels),
        { channels },
      );
    },
    otp: {
      async send(input, callOptions) {
        validateOtpSendInput(input);
        // A keyed repeat answers the first session and sends no new code.
        return await read(
          otpSendRequest(input),
          callOptions,
          readOtpSendResult,
          {
            replaySafe: input.idempotencyKey !== undefined,
            channel: input.channel,
          },
        );
      },
      async verify(input, callOptions) {
        validateOtpVerifyInput(input);
        const spec = otpVerifyRequest(input);
        if (spec === undefined) {
          validateCallOptions("otp.verify", callOptions);
          return OTP_LOCAL_ANSWER;
        }
        return await read(spec, callOptions, readOtpVerifyResult);
      },
    },
    stats: {
      async list(query, callOptions) {
        validateStatsQuery(query);
        return await read(statsListRequest(query), callOptions, (body) =>
          readLogPage(body, query),
        );
      },
      async details(input, callOptions) {
        validateStatsDetails(input);
        return await read(statsDetailsRequest(input), callOptions, readDetails);
      },
      async body(input, callOptions) {
        validateStatsBody(input);
        return await read(statsBodyRequest(input), callOptions, readBody);
      },
    },
    preferences: {
      get: lookup("preferences.get", readPreferenceList),
      history: lookup("preferences.history", readPreferenceHistory),
      async update(update, callOptions) {
        validatePreferenceUpdate(update);
        await read(
          preferenceUpdateRequest(update),
          callOptions,
          readUpdateAccepted,
          { replaySafe: isUpdateReplaySafe(update) },
        );
      },
      async createLink(input, callOptions) {
        validatePreferenceLink(input);
        return await read(
          preferenceLinkRequest(input),
          callOptions,
          readPreferenceLink,
        );
      },
    },
    batch: {
      async import(input, callOptions) {
        validateContactImport(input);
        return await read(
          importRequest(input),
          callOptions,
          readImportResult,
          undefined,
          IMPORT_TIMEOUT_FLOOR_MS,
        );
      },
      async launch(input, callOptions) {
        validateLaunchInput(input);
        // A launch answers no handle: there is nothing to read.
        await execute(launchRequest(input), callOptions);
      },
    },
    surveys: {
      async list(query, callOptions) {
        validateSurveyQuery(query);
        return await read(
          surveyListRequest(query),
          callOptions,
          readSurveyPage,
        );
      },
    },
  };
}
