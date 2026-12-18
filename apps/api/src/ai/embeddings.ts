/** Every embedding stored in TranscriptChunk.embedding has this many dimensions. */
export const EMBED_DIM = 512;

export interface EmbeddingProvider {
  /** Stored with each chunk; chunks are only compared with queries from the same model. */
  readonly model: string;
  embed(texts: string[], kind: 'document' | 'query'): Promise<number[][]>;
}

const STOPWORDS = new Set(
  'a an and are as at be but by for from has have i if in into is it its of on or so that the their then there these this to was we were what when which who will with you your do does did not no can how why'.split(
    ' ',
  ),
);

export function tokenize(text: string): string[] {
  return (
    text
      .toLowerCase()
      .normalize('NFKD')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
    .filter((w) => w.length > 1 && !STOPWORDS.has(w))
    .map((w) => w.replace(/(ing|ed|es|s)$/u, '') || w);
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Lexical embeddings by feature hashing (unigrams + bigrams, signed, sub-linear TF,
 * L2-normalized). Runs locally with no external service, so search works out of the box;
 * a semantic model (Voyage) can be configured instead.
 */
export class HashingEmbedder implements EmbeddingProvider {
  readonly model = 'hash-512-v1';
  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => {
      const v = new Array<number>(EMBED_DIM).fill(0);
      const toks = tokenize(t);
      const feats = [...toks, ...toks.slice(1).map((w, i) => `${toks[i]}_${w}`)];
      const tf = new Map<string, number>();
      for (const f of feats) tf.set(f, (tf.get(f) ?? 0) + 1);
      for (const [f, n] of tf) {
        const h = fnv1a(f);
        v[h % EMBED_DIM]! += (h & 0x80000000 ? -1 : 1) * (1 + Math.log(n));
      }
      const norm = Math.hypot(...v) || 1;
      return v.map((x) => x / norm);
    });
  }
}

/** Voyage AI embeddings (Anthropic's recommended embeddings partner), truncated to EMBED_DIM. */
export class VoyageEmbedder implements EmbeddingProvider {
  readonly model: string;
  constructor(
    private readonly apiKey: string,
    model = 'voyage-3.5',
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.model = `${model}-${EMBED_DIM}`;
    this.base = model;
  }
  private readonly base: string;
  async embed(texts: string[], kind: 'document' | 'query'): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 128) {
      const res = await this.fetchImpl('https://api.voyageai.com/v1/embeddings', {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          input: texts.slice(i, i + 128),
          model: this.base,
          input_type: kind,
          output_dimension: EMBED_DIM,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Embedding request failed (${res.status})`);
      const body = (await res.json()) as { data: { embedding: number[] }[] };
      out.push(...body.data.map((d) => d.embedding));
    }
    return out;
  }
}

/** pgvector literal for a vector. Values are numbers we produced, never user text. */
export function toPgVector(v: number[]): string {
  if (v.length !== EMBED_DIM || !v.every(Number.isFinite)) throw new Error('Bad embedding');
  return `[${v.map((x) => x.toFixed(6)).join(',')}]`;
}
