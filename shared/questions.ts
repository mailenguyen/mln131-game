import type { Question } from './types';
import { MAX_QUESTIONS } from './constants';

export type QuestionValidation =
  | { ok: true; questions: Question[] }
  | { ok: false; error: string };

const LETTERS = ['A', 'B', 'C', 'D'];

/**
 * Validates a user-supplied question bank against the schema:
 *   [{ "id": 1, "question": "...", "options": ["A","B","C","D"], "correctIndex": 0 }]
 * Used by the server (authoritative) and the client (instant feedback in the lobby).
 */
export function validateQuestions(input: unknown): QuestionValidation {
  if (!Array.isArray(input)) {
    return { ok: false, error: 'Ngân hàng câu hỏi phải là một mảng JSON (array).' };
  }
  if (input.length === 0) {
    return { ok: false, error: 'Ngân hàng câu hỏi không được để trống.' };
  }
  if (input.length > MAX_QUESTIONS) {
    return { ok: false, error: `Tối đa ${MAX_QUESTIONS} câu hỏi mỗi ngân hàng.` };
  }

  const questions: Question[] = [];
  for (let i = 0; i < input.length; i++) {
    const n = i + 1;
    const raw = input[i] as Record<string, unknown> | null | undefined;
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: `Câu hỏi #${n}: mục này không hợp lệ.` };
    }
    const question = typeof raw.question === 'string' ? raw.question.trim() : '';
    if (!question) {
      return { ok: false, error: `Câu hỏi #${n}: thiếu nội dung "question".` };
    }
    if (!Array.isArray(raw.options) || raw.options.length !== 4) {
      return {
        ok: false,
        error: `Câu hỏi #${n}: "options" phải là mảng đúng 4 đáp án (A–D).`,
      };
    }
    for (let k = 0; k < raw.options.length; k++) {
      const opt = raw.options[k];
      if (typeof opt !== 'string' || !opt.trim()) {
        return { ok: false, error: `Câu hỏi #${n}: đáp án ${LETTERS[k]} không được để trống.` };
      }
    }
    const ci = raw.correctIndex;
    if (typeof ci !== 'number' || !Number.isInteger(ci) || ci < 0 || ci > 3) {
      return {
        ok: false,
        error: `Câu hỏi #${n}: "correctIndex" phải là số nguyên từ 0 đến 3.`,
      };
    }
    questions.push({
      id: n,
      question,
      options: (raw.options as string[]).map((s) => s.trim()),
      correctIndex: ci,
    });
  }
  return { ok: true, questions };
}
