import type { Interaction } from '@clickthrough/shared';
import { scoreAnswer } from '@clickthrough/shared/scoring';
import type { AnswerResult } from './client';

/** Preview mode only: grade against the full (unstripped) manifest in the browser. */
export function gradeLocally(
  it: Interaction,
  answer: Record<string, unknown>,
  attemptsLeft: number,
): AnswerResult {
  const r = scoreAnswer(it, answer);
  const cfg = it.config as Record<string, unknown>;
  let feedback: string | null = null;
  if (it.type === 'question.multiple_choice') {
    const chosen = new Set((answer.optionIds as string[]) ?? []);
    feedback =
      (cfg.options as { id: string; feedback?: string }[])
        .filter((o) => chosen.has(o.id))
        .map((o) => o.feedback)
        .filter(Boolean)
        .join(' ') || null;
  }
  if (!feedback && r.isCorrect !== null)
    feedback = ((r.isCorrect ? cfg.feedbackCorrect : cfg.feedbackIncorrect) as string) || null;
  const correctAnswer =
    it.type === 'question.multiple_choice' &&
    (r.isCorrect || (cfg.showCorrectAnswer && attemptsLeft <= 0))
      ? {
          optionIds: (cfg.options as { id: string; correct?: boolean }[])
            .filter((o) => o.correct)
            .map((o) => o.id),
        }
      : null;
  return {
    isCorrect: r.isCorrect,
    score: r.score,
    feedback,
    correctAnswer,
    attemptsLeft: Math.max(0, attemptsLeft),
    session: null,
    viewer: null,
  };
}

/** Value the rules engine sees for an answer (mirrors shared answerFact without zod). */
export function answerFactLite(type: string, answer: Record<string, unknown>): unknown {
  switch (type) {
    case 'question.multiple_choice': {
      const ids = (answer.optionIds as string[]) ?? [];
      return ids.length === 1 ? ids[0] : ids;
    }
    case 'question.true_false':
    case 'question.rating':
      return answer.value;
    case 'question.free_text':
      return answer.text;
    case 'form':
      return answer.fields;
    case 'button':
    case 'hotspot':
      return answer.feedback ?? true;
    default:
      return answer.fileKey ?? answer.email ?? true;
  }
}
