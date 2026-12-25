import { isRecord, type NudgeRequestSpec, readField } from "./classify.js";
import { readString } from "./wire.js";

export interface SurveyQuery {
  /** The survey's name in Nudge, matched exactly. */
  readonly surveyName: string;
  /**
   * Nudge returns submissions made in [from, to + 24 h); without from it
   * starts at now - 7 days, without to it ends at now + 24 h. Both are sent
   * as UTC instants.
   */
  readonly from?: Date;
  readonly to?: Date;
  readonly recipientId?: string;
  readonly skip?: number;
  /** Integer 1 to 100. Nudge's default is 10. */
  readonly top?: number;
}

export interface SurveyAnswer {
  readonly id: string;
  /** Nudge repeats the survey's name here; tell answers apart by id. */
  readonly name: string | null;
  readonly value: string | null;
}

export interface SurveySubmission {
  readonly recipientId: string | null;
  /** A UTC instant, as Nudge writes it. */
  readonly submittedAt: string | null;
  readonly answers: readonly SurveyAnswer[];
}

export interface SurveyPage {
  readonly entries: readonly SurveySubmission[];
}

export function surveyListRequest(query: SurveyQuery): NudgeRequestSpec {
  const body: Record<string, unknown> = { surveyName: query.surveyName };
  if (query.from !== undefined) body.fromTime = query.from.toISOString();
  if (query.to !== undefined) body.toTime = query.to.toISOString();
  if (query.recipientId !== undefined) body.recipientId = query.recipientId;
  if (query.skip !== undefined) body.skip = query.skip;
  if (query.top !== undefined) body.top = query.top;
  return {
    operation: "surveys.list",
    method: "POST",
    path: "v1/Surveys",
    body,
  };
}

// An answer is told from the others by its id alone, so one without an id
// is not read.
function readAnswers(value: unknown): readonly SurveyAnswer[] | undefined {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return;
  const answers: SurveyAnswer[] = [];
  for (const item of value as unknown[]) {
    const id = readString(item, "id");
    if (id === null) return;
    answers.push({
      id,
      name: readString(item, "name"),
      value: readString(item, "value"),
    });
  }
  return answers;
}

// totalCount is not exposed: a caller pages by the number of entries.
export function readSurveyPage(body: unknown): SurveyPage | undefined {
  const pageData = readField(readField(body, "data"), "pageData");
  if (!Array.isArray(pageData)) return;
  const entries: SurveySubmission[] = [];
  for (const item of pageData as unknown[]) {
    if (!isRecord(item)) return;
    const answers = readAnswers(readField(item, "reportForms"));
    if (answers === undefined) return;
    entries.push({
      recipientId: readString(item, "recipientId"),
      submittedAt: readString(item, "submitTime"),
      answers,
    });
  }
  return { entries };
}
