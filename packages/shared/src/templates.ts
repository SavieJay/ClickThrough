import { defaultInteraction, type Interaction } from './interactions';

export interface BuiltinTemplate {
  id: string;
  name: string;
  description: string;
  build: (
    newId: () => string,
    durationSec: number,
  ) => { interactions: Interaction[]; settings?: Record<string, unknown> };
}

/** Starter layouts. Times are placed relative to the target video's length. */
export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
  {
    id: 'builtin:knowledge-check',
    name: 'Knowledge check',
    description: 'Two graded questions and a passing score of 70%.',
    build: (newId, d) => {
      const q1 = defaultInteraction('question.multiple_choice', Math.round(d * 0.4), newId);
      const q2 = defaultInteraction('question.true_false', Math.round(d * 0.8), newId);
      const opts = (q1.config as { options: { id: string; label: string; correct?: boolean }[] })
        .options;
      opts[0]!.correct = true;
      Object.assign(q1.config, {
        prompt: 'Which statement matches what you just watched?',
        points: 10,
        required: true,
        mustAnswerToContinue: true,
      });
      Object.assign(q2.config, {
        prompt: 'True or false: the key idea was covered.',
        correct: true,
        points: 10,
        required: true,
      });
      return { interactions: [q1, q2], settings: { passingScore: 70, requireCompletion: true } };
    },
  },
  {
    id: 'builtin:lead-capture',
    name: 'Lead capture',
    description: 'Personalised greeting, an email form mid-way and a call-to-action button.',
    build: (newId, d) => {
      const hello = defaultInteraction('text', 1, newId);
      Object.assign(hello.config, { text: 'Hi {{viewer.first_name | there}} 👋' });
      hello.endTime = 6;
      const form = defaultInteraction('form', Math.round(d * 0.3), newId);
      const cta = defaultInteraction('button', Math.round(d * 0.6), newId);
      cta.endTime = d;
      Object.assign(cta.config, {
        label: 'Book a call',
        action: { type: 'link', url: 'https://example.com/book', newTab: true },
      });
      return { interactions: [hello, form, cta] };
    },
  },
  {
    id: 'builtin:feedback',
    name: 'Feedback survey',
    description: 'NPS question and an open comment at the end.',
    build: (newId, d) => {
      const nps = defaultInteraction('question.rating', Math.max(0, d - 10), newId);
      Object.assign(nps.config, {
        prompt: 'How likely are you to recommend this to a colleague?',
        mode: 'nps',
        scale: 10,
        lowLabel: 'Not likely',
        highLabel: 'Very likely',
      });
      const comment = defaultInteraction('question.free_text', Math.max(0, d - 5), newId);
      Object.assign(comment.config, { prompt: 'Anything we could improve?' });
      return { interactions: [nps, comment] };
    },
  },
];
