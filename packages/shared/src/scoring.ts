import type { Interaction, InteractionConfig } from './interactions';
const isQuestion = (type: string) => type.startsWith('question.');

export interface ScoreResult {
  /** null when the question has no correct answer defined (ungraded). */
  isCorrect: boolean | null;
  score: number;
  maxScore: number;
}

const normText = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Grade a single answer. Pure function shared by the API (authoritative) and the player (instant feedback). */
export function scoreAnswer(
  interaction: Pick<Interaction, 'type' | 'config'>,
  answer: Record<string, unknown>,
): ScoreResult {
  const points = (interaction.config as { points?: number }).points ?? 0;
  const ungraded = { isCorrect: null, score: 0, maxScore: 0 };
  switch (interaction.type) {
    case 'question.multiple_choice': {
      const cfg = interaction.config as InteractionConfig<'question.multiple_choice'>;
      const correctIds = cfg.options.filter((o) => o.correct).map((o) => o.id);
      if (correctIds.length === 0) return ungraded;
      const given = new Set((answer.optionIds as string[] | undefined) ?? []);
      const ok = given.size === correctIds.length && correctIds.every((id) => given.has(id));
      return { isCorrect: ok, score: ok ? points : 0, maxScore: points };
    }
    case 'question.true_false': {
      const cfg = interaction.config as InteractionConfig<'question.true_false'>;
      if (cfg.correct === null || cfg.correct === undefined) return ungraded;
      const ok = answer.value === cfg.correct;
      return { isCorrect: ok, score: ok ? points : 0, maxScore: points };
    }
    case 'question.free_text': {
      const cfg = interaction.config as InteractionConfig<'question.free_text'>;
      if (!cfg.acceptedAnswers?.length) return ungraded;
      const given = normText(String(answer.text ?? ''));
      const ok = cfg.acceptedAnswers.some((a) => normText(a) === given);
      return { isCorrect: ok, score: ok ? points : 0, maxScore: points };
    }
    default:
      return ungraded;
  }
}

export interface SessionScore {
  score: number;
  maxScore: number;
  /** 0–100, null when nothing is graded */
  percent: number | null;
  passed: boolean | null;
  answered: number;
  correct: number;
}

/**
 * Aggregate a session's score from the latest attempt per question.
 * maxScore counts every graded question in the video, answered or not.
 */
export function sessionScore(
  interactions: Pick<Interaction, 'id' | 'type' | 'config'>[],
  latest: Map<string, { isCorrect: boolean | null; score: number | null }>,
  passingPercent?: number | null,
): SessionScore {
  let score = 0;
  let maxScore = 0;
  let answered = 0;
  let correct = 0;
  for (const it of interactions) {
    if (!isQuestion(it.type)) continue;
    const graded = scoreAnswer(it, {}).maxScore > 0 || hasCorrectAnswer(it);
    const pts = (it.config as { points?: number }).points ?? 0;
    if (graded) maxScore += pts;
    const r = latest.get(it.id);
    if (!r) continue;
    answered++;
    if (r.isCorrect) correct++;
    score += r.score ?? 0;
  }
  const percent = maxScore > 0 ? Math.round((score / maxScore) * 1000) / 10 : null;
  const passed = passingPercent == null || percent == null ? null : percent >= passingPercent;
  return { score, maxScore, percent, passed, answered, correct };
}

function hasCorrectAnswer(it: Pick<Interaction, 'type' | 'config'>): boolean {
  const c = it.config as Record<string, unknown>;
  if (it.type === 'question.multiple_choice')
    return (c.options as { correct?: boolean }[]).some((o) => o.correct);
  if (it.type === 'question.true_false') return c.correct !== null && c.correct !== undefined;
  if (it.type === 'question.free_text') return ((c.acceptedAnswers as string[]) ?? []).length > 0;
  return false;
}

/** Product quiz: sum option outcome weights across answers and pick the top result. */
export function recommend(
  interactions: Pick<Interaction, 'id' | 'type' | 'config'>[],
  answers: Map<string, Record<string, unknown>>,
  resultIds: string[],
): { resultId: string | null; totals: Record<string, number> } {
  const totals: Record<string, number> = Object.fromEntries(resultIds.map((r) => [r, 0]));
  for (const it of interactions) {
    if (it.type !== 'question.multiple_choice') continue;
    const a = answers.get(it.id);
    if (!a) continue;
    const cfg = it.config as InteractionConfig<'question.multiple_choice'>;
    for (const optId of (a.optionIds as string[]) ?? []) {
      const opt = cfg.options.find((o) => o.id === optId);
      for (const [rid, w] of Object.entries(opt?.outcomes ?? {})) {
        if (rid in totals) totals[rid]! += w;
      }
    }
  }
  let best: string | null = null;
  for (const rid of resultIds) if (best === null || totals[rid]! > totals[best]!) best = rid;
  return { resultId: best, totals };
}
