import {
  isRecord,
  type NudgeFormPart,
  type NudgeRequest,
  type NudgeResponse,
  type NudgeTransport,
} from "./classify.js";
import { NudgeError } from "./errors.js";

export const DEFAULT_BASE_URL = "https://app.nudge.net/api";

const TRAILING_SLASHES = /\/+$/;

// The key as a header value: visible ASCII only, with at most HTTP whitespace
// (tab, LF, CR, space) around it, which a header normalises away. Anything else
// inside it (CR, LF, NUL, spaces, non-ASCII) makes fetch throw an error that
// quotes the whole key.
const HEADER_SAFE_KEY = /^[\t\n\r ]*[\x21-\x7e]+[\t\n\r ]*$/;

export interface HttpTransportOptions {
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

function isHttpRoot(baseUrl: unknown): boolean {
  if (typeof baseUrl !== "string" || !URL.canParse(baseUrl)) {
    return false;
  }
  const { protocol } = new URL(baseUrl);
  return protocol === "http:" || protocol === "https:";
}

export function assertConnectionOptions(
  operation: string,
  apiKey: unknown,
  baseUrl: unknown,
): void {
  if (typeof apiKey !== "string" || !HEADER_SAFE_KEY.test(apiKey)) {
    throw new NudgeError({ code: "invalid", operation });
  }
  if (baseUrl !== undefined && !isHttpRoot(baseUrl)) {
    throw new NudgeError({ code: "invalid", operation });
  }
}

function buildUrl(
  root: string,
  path: string,
  query: NudgeRequest["query"],
): string {
  const url = `${root}/${path}`;
  if (query !== undefined && Object.keys(query).length > 0) {
    return `${url}?${new URLSearchParams(query).toString()}`;
  }
  return url;
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === "") {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function buildForm(parts: readonly NudgeFormPart[]): FormData {
  const form = new FormData();
  for (const part of parts) {
    if ("content" in part) {
      form.append(
        part.name,
        new Blob([part.content], { type: part.contentType }),
        part.filename,
      );
    } else {
      form.append(part.name, part.value);
    }
  }
  return form;
}

export function createHttpTransport(
  options: HttpTransportOptions,
): NudgeTransport {
  if (!isRecord(options)) {
    throw new NudgeError({ code: "invalid", operation: "createHttpTransport" });
  }
  assertConnectionOptions(
    "createHttpTransport",
    options.apiKey,
    options.baseUrl,
  );
  const { apiKey, baseUrl, fetch: fetchOption } = options;
  const root = (baseUrl ?? DEFAULT_BASE_URL).replace(TRAILING_SLASHES, "");

  return {
    async request(request: NudgeRequest): Promise<NudgeResponse> {
      const hasBody = request.body !== undefined;
      const { form } = request;
      if (hasBody && form !== undefined) {
        throw new NudgeError({ code: "invalid", operation: request.operation });
      }
      const headers: Record<string, string> = {
        authorization: apiKey,
        accept: "application/json",
      };
      const init: RequestInit = {
        method: request.method,
        headers,
        signal: request.signal,
      };
      if (form !== undefined) {
        // No content-type: fetch writes it, with the boundary it chose.
        init.body = buildForm(form);
      } else if (hasBody) {
        headers["content-type"] = "application/json";
        init.body = JSON.stringify(request.body);
      }
      const doFetch = fetchOption ?? globalThis.fetch;
      const response = await doFetch(
        buildUrl(root, request.path, request.query),
        init,
      );
      const body = await readBody(response);
      return { status: response.status, headers: response.headers, body };
    },
  };
}
