import { AiError, type GenerateRequest, type GenerateResult, type LLMProvider } from './llm';
import { tokenize } from './embeddings';

export interface Excerpt {
  i: number;
  start: number;
  end: number;
  text: string;
}

const sentences = (text: string) =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);

function overlap(a: string[], b: Set<string>) {
  let n = 0;
  for (const w of new Set(a)) if (b.has(w)) n++;
  return n;
}

function keywords(text: string, n: number, df?: Map<string, number>): string[] {
  const tf = new Map<string, number>();
  for (const w of tokenize(text)) if (w.length > 3) tf.set(w, (tf.get(w) ?? 0) + 1);
  return [...tf.entries()]
    .map(([w, c]) => [w, c / (1 + (df?.get(w) ?? 0))] as const)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([w]) => w);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Deterministic pick, so the same transcript always yields the same suggestions. */
function rotate<T>(arr: T[], seed: number): T[] {
  const k = arr.length ? seed % arr.length : 0;
  return [...arr.slice(k), ...arr.slice(0, k)];
}

/**
 * A no-network provider built from extractive heuristics: it quotes and rearranges the
 * transcript instead of generating new text. It keeps Genie usable without an API key (and
 * keeps tests deterministic). The UI labels its output as offline suggestions.
 */
export class OfflineProvider implements LLMProvider {
  readonly name = 'offline';
  readonly model = 'extractive-v1';

  async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    const data = this.run(req.task, req.input);
    const checked = req.schema.safeParse(data);
    if (!checked.success)
      throw new AiError('ai_bad_output', 'Offline assistant produced invalid output');
    return {
      data: checked.data,
      provider: this.name,
      model: this.model,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }

  private run(task: GenerateRequest<unknown>['task'], input: Record<string, unknown>): unknown {
    const excerpts = (input.excerpts as Excerpt[] | undefined) ?? [];
    switch (task) {
      case 'answer': {
        const q = new Set(tokenize(String(input.question ?? '')));
        const ranked = excerpts
          .flatMap((e) => sentences(e.text).map((s) => ({ e, s, score: overlap(tokenize(s), q) })))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score || a.e.start - b.e.start)
          .slice(0, 2);
        if (ranked.length === 0)
          return { found: false, answer: "I couldn't find that in this video.", citations: [] };
        ranked.sort((a, b) => a.e.start - b.e.start);
        return {
          found: true,
          answer: ranked.map((r) => r.s).join(' '),
          citations: [...new Set(ranked.map((r) => r.e.i))],
        };
      }
      case 'questions': {
        const count = Number(input.count ?? 3);
        const kinds = (input.kinds as string[] | undefined) ?? ['multiple_choice'];
        const all = excerpts.map((e) => e.text).join(' ');
        const pool = keywords(all, 40);
        const out: unknown[] = [];
        const step = Math.max(1, Math.floor(excerpts.length / Math.max(count, 1)));
        for (let k = 0; k < excerpts.length && out.length < count; k += step) {
          const e = excerpts[k]!;
          const s = sentences(e.text).sort((a, b) => b.length - a.length)[0];
          if (!s) continue;
          const key = keywords(s, 1)[0];
          const word = key && s.match(new RegExp(`\\b(${key}\\w*)`, 'i'))?.[1];
          const kind = kinds[out.length % kinds.length];
          if (kind === 'true_false' || !word) {
            out.push({
              kind: 'true_false',
              prompt: `True or false: "${s}"`,
              options: [
                { label: 'True', correct: true },
                { label: 'False', correct: false },
              ],
              explanation: `The video says: "${s}"`,
              time: Math.round(e.end),
            });
            continue;
          }
          const distractors = rotate(
            pool.filter((w) => !word.toLowerCase().startsWith(w)),
            k,
          ).slice(0, 3);
          if (distractors.length < 2) continue;
          const options = rotate(
            [
              { label: word, correct: true },
              ...distractors.map((d) => ({ label: d, correct: false })),
            ],
            k + 1,
          );
          out.push({
            kind: 'multiple_choice',
            prompt: `Fill in the blank: "${s.replace(word, '_____')}"`,
            options,
            explanation: `The video says: "${s}"`,
            time: Math.round(e.end),
          });
        }
        return { questions: out };
      }
      case 'chapters': {
        const max = Math.max(1, Number(input.max ?? 6));
        if (!excerpts.length) return { chapters: [] };
        const df = new Map<string, number>();
        for (const e of excerpts)
          for (const w of new Set(tokenize(e.text))) df.set(w, (df.get(w) ?? 0) + 1);
        const per = Math.ceil(excerpts.length / max);
        const chapters = [];
        for (let k = 0; k < excerpts.length; k += per) {
          const group = excerpts.slice(k, k + per);
          const kw = keywords(group.map((g) => g.text).join(' '), 2, df);
          chapters.push({
            time: k === 0 ? 0 : Math.round(group[0]!.start),
            title: kw.length ? cap(kw.join(' & ')) : `Part ${chapters.length + 1}`,
          });
        }
        return { chapters };
      }
      case 'summary': {
        const all = sentences(excerpts.map((e) => e.text).join(' '));
        const doc = new Set(keywords(all.join(' '), 25));
        const ranked = all
          .map((s, i) => ({
            s,
            i,
            score: overlap(tokenize(s), doc) / Math.sqrt(tokenize(s).length || 1),
          }))
          .sort((a, b) => b.score - a.score);
        const top = ranked
          .slice(0, 5)
          .sort((a, b) => a.i - b.i)
          .map((r) => r.s);
        return { summary: top.slice(0, 2).join(' '), keyPoints: top.slice(0, 5) };
      }
      case 'rewrite': {
        const text = String(input.text ?? '')
          .replace(/\s+/g, ' ')
          .trim();
        if (input.tone === 'concise') {
          const first = sentences(text)[0] ?? text;
          return {
            text: first.replace(/\b(really|very|just|basically|actually|simply|quite)\s+/gi, ''),
          };
        }
        return { text: cap(text) };
      }
      case 'translate':
        throw new AiError(
          'ai_not_configured',
          'Translation needs an AI provider. Set ANTHROPIC_API_KEY on the API server.',
          503,
        );
    }
  }
}
