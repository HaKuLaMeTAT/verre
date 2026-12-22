import type { Question } from "~/api/types";

export interface QuestionDraft {
  selected: string[];
  freeText: string;
}

export const EMPTY_QUESTION_DRAFT: QuestionDraft = { selected: [], freeText: "" };

export function isQuestionRequired(question: Question): boolean {
  return question.required !== false;
}

export function selectQuestionChoice(
  question: Question,
  draft: QuestionDraft | undefined,
  label: string,
): QuestionDraft {
  const current = draft ?? EMPTY_QUESTION_DRAFT;
  if (question.multiSelect) {
    const selected = current.selected.includes(label)
      ? current.selected.filter((entry) => entry !== label)
      : [...current.selected, label];
    return { selected, freeText: current.freeText };
  }
  if (!isQuestionRequired(question) && current.freeText.trim().length === 0 && current.selected[0] === label) {
    return EMPTY_QUESTION_DRAFT;
  }
  return { selected: [label], freeText: "" };
}

export function setQuestionFreeText(
  question: Question,
  draft: QuestionDraft | undefined,
  freeText: string,
): QuestionDraft {
  if (!question.allowFreeText) return draft ?? EMPTY_QUESTION_DRAFT;
  const current = draft ?? EMPTY_QUESTION_DRAFT;
  if (question.multiSelect) {
    return { selected: current.selected, freeText };
  }
  return {
    selected: freeText.trim().length > 0 ? [] : current.selected,
    freeText,
  };
}

export function resolveQuestionAnswer(
  question: Question,
  draft: QuestionDraft | undefined,
): string[] | null {
  const current = draft ?? EMPTY_QUESTION_DRAFT;
  const text = question.allowFreeText ? current.freeText.trim() : "";
  if (question.multiSelect) {
    const combined =
      text && !current.selected.includes(text) ? [...current.selected, text] : [...current.selected];
    if (combined.length > 0) return combined;
    return isQuestionRequired(question) ? null : [];
  }
  if (text) return [text];
  if (current.selected.length > 0) return [current.selected[0]!];
  return null;
}

export function isQuestionSatisfied(
  question: Question,
  draft: QuestionDraft | undefined,
): boolean {
  return !isQuestionRequired(question) || resolveQuestionAnswer(question, draft) !== null;
}

export function buildQuestionAnswers(
  questions: readonly Question[],
  drafts: Record<string, QuestionDraft>,
): Record<string, string[]> | null {
  const result: Record<string, string[]> = {};
  for (const question of questions) {
    const answer = resolveQuestionAnswer(question, drafts[question.id]);
    if (answer === null) {
      if (isQuestionRequired(question)) return null;
      continue;
    }
    if (answer.length > 0) {
      result[question.id] = answer;
    }
  }
  return result;
}

export interface QuestionReply {
  question: string;
  answer: string;
}

/** Only a complete native reply may replace a message. Keep examples and unknown variants verbatim. */
export function questionReplies(text: string): QuestionReply[] | null {
  const start = "<send_user_message_question_reply>";
  const end = "</send_user_message_question_reply>";
  const value = text.trim();
  if (!value.startsWith(start) || !value.endsWith(end)) return null;
  try {
    const rows: unknown = JSON.parse(value.slice(start.length, -end.length));
    if (!Array.isArray(rows) || !rows.length) return null;
    const replies: QuestionReply[] = [];
    let call: string | undefined;
    for (const row of rows) {
      if (!row || Object.keys(row).length !== 3 || typeof row.questionItemId !== "string" ||
          typeof row.question !== "string" || !row.question.trim() ||
          typeof row.answer !== "string" || !row.answer.trim()) return null;
      const id: unknown = JSON.parse(row.questionItemId);
      if (!Array.isArray(id) || id.length !== 3 || id[0] !== "request_user_input_async" ||
          typeof id[1] !== "string" || !id[1].trim() || id[2] !== replies.length) return null;
      call ??= id[1];
      if (call !== id[1]) return null;
      replies.push({ question: row.question, answer: row.answer });
    }
    return replies;
  } catch {
    return null;
  }
}

export function copyableReplies(replies: QuestionReply[]): string {
  return replies.map(({ question, answer }) => question + "\n" + answer).join("\n\n");
}
