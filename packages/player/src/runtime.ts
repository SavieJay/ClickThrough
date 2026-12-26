/**
 * The interactive runtime: pure state + decisions, no DOM. The UI layer feeds it the
 * playhead and viewer actions; it answers what to show, when to pause, where to branch
 * and whether a seek is allowed. Kept DOM-free so it is unit-testable.
 */
import { boxAt, type Box } from '@clickthrough/shared/keyframes';
import { evaluate, emptyFacts, type RuleFacts } from '@clickthrough/shared/rules-engine';
import type {
  Interaction,
  PlayerManifest,
  RuleAction,
  VariableAssignment,
} from '@clickthrough/shared';

export type Scene = PlayerManifest['scenes'][number];
export type Edge = PlayerManifest['edges'][number];

export type Navigation =
  | { type: 'seek'; time: number; sceneId?: string | null }
  | { type: 'end' }
  | { type: 'redirect'; url: string }
  | null;

const QUESTION = (t: string) => t.startsWith('question.');
const BLOCKING = new Set(['form', 'gate', 'calendar', 'quiz.result']);
export const isBlockingType = (t: string) => QUESTION(t) || BLOCKING.has(t);

export type Device = 'desktop' | 'mobile';

export interface TickResult {
  /** An element whose start was reached and wants the video paused. */
  pauseOn: Interaction | null;
  navigate: Navigation;
  /** A button whose end was reached unclicked: pause and keep it on screen until clicked. */
  holdOn?: Interaction | null;
}

const VAR_NAME = /^[a-z][a-z0-9_]{0,39}$/;

export interface ResponseRecord {
  answer: Record<string, unknown>;
  fact: unknown;
  isCorrect: boolean | null;
  attemptsLeft: number;
}

export class Runtime {
  readonly facts: RuleFacts;
  scene: Scene | null = null;
  /** Furthest point watched (for "prevent skip ahead"). */
  furthest = 0;
  readonly responses = new Map<string, ResponseRecord>();
  readonly dismissed = new Set<string>();
  /** Interactions already paused on / rule-fired in this pass, keyed by id. */
  private triggered = new Set<string>();
  /** Buttons whose end-time pause was already considered in this pass. */
  private endTriggered = new Set<string>();
  /** Buttons held on screen past their end time, waiting for a click. */
  readonly held = new Set<string>();
  private firedRules = new Set<string>();
  private lastTime = 0;
  /** Null until the server reports a graded score (no graded questions answered yet). */
  scorePercent: number | null = null;

  readonly device: Device;

  constructor(
    readonly m: PlayerManifest,
    params: Record<string, string> = {},
    opts: { device?: Device } = {},
  ) {
    this.device = opts.device ?? 'desktop';
    this.facts = emptyFacts();
    this.facts.params = params;
    this.facts.viewer = viewerFacts(m.viewer, params);
    for (const v of m.settings.variables ?? []) this.facts.variables[v.name] = v.initial;
    this.scene = m.scenes.find((s) => s.isStart) ?? null;
    if (this.scene) this.facts.visited.push(this.scene.id);
  }

  get duration(): number {
    return this.m.video.durationSec ?? 0;
  }

  startTime(): number {
    return this.scene?.startTime ?? 0;
  }

  setViewer(v: PlayerManifest['viewer']) {
    this.facts.viewer = { ...this.facts.viewer, ...viewerFacts(v, {}) };
  }

  sceneAt(t: number): Scene | null {
    // Prefer the scene we navigated to; fall back to the first scene covering t.
    if (this.scene && t >= this.scene.startTime - 0.05 && t < this.scene.endTime) return this.scene;
    return this.m.scenes.find((s) => t >= s.startTime && t < s.endTime) ?? this.scene;
  }

  enterScene(id: string | null | undefined): Scene | null {
    const s = id ? (this.m.scenes.find((x) => x.id === id) ?? null) : null;
    if (s) {
      this.scene = s;
      if (!this.facts.visited.includes(s.id)) this.facts.visited.push(s.id);
      // Re-entering a scene re-arms its pauses.
      for (const it of this.m.interactions)
        if (it.sceneId === s.id) {
          this.triggered.delete(it.id);
          this.endTriggered.delete(it.id);
        }
    }
    return s;
  }

  /** Does the conditional logic allow this element right now? */
  private conditionVisible(it: Interaction): boolean {
    const c = it.conditions;
    if (!c) return true;
    const pass = evaluate(c.when, this.facts);
    const action = pass ? c.then : c.otherwise;
    if (!action) return pass;
    if (action.type === 'hide') return false;
    return true;
  }

  /** Conditional action (jump/scene/redirect/end) attached to an element that is coming up. */
  conditionAction(it: Interaction): RuleAction | null {
    const c = it.conditions;
    if (!c) return null;
    const action = evaluate(c.when, this.facts) ? c.then : c.otherwise;
    return action && action.type !== 'show' && action.type !== 'hide' ? action : null;
  }

  /** Buttons can be limited to desktop or mobile viewers. */
  deviceOk(it: Interaction): boolean {
    const d = (it.config as { devices?: string }).devices;
    return !d || d === 'all' || d === this.device;
  }

  inScene(it: Interaction): boolean {
    if (!it.sceneId || !this.m.scenes.length) return true;
    return this.scene?.id === it.sceneId;
  }

  visibleAt(t: number): Interaction[] {
    return this.m.interactions
      .filter(
        (it) =>
          (this.held.has(it.id) || (t >= it.startTime && t <= it.endTime + 0.05)) &&
          this.inScene(it) &&
          !this.dismissed.has(it.id) &&
          this.deviceOk(it) &&
          this.conditionVisible(it),
      )
      .sort((a, b) => a.zIndex - b.zIndex);
  }

  boxOf(it: Interaction, t: number): Box {
    if (it.type !== 'hotspot') return it;
    const cfg = it.config as { keyframes?: (Box & { t: number })[]; easing?: 'linear' };
    return boxAt(cfg.keyframes ?? [], t, it, cfg.easing);
  }

  /**
   * Advance the playhead during normal playback. Returns what the UI must do:
   * elements to pause on, rule navigations, or the end of a scene.
   */
  tick(t: number): TickResult {
    const from = this.lastTime;
    this.lastTime = t;
    if (t > this.furthest && t - this.furthest < 3) this.furthest = t;
    if (t < from - 0.5 || t > from + 2) return { pauseOn: null, navigate: null }; // seek, not playback

    // Video-level time rules.
    for (const r of this.m.settings.rules) {
      if (r.trigger.on !== 'time' || this.firedRules.has(r.id)) continue;
      if (r.trigger.time > from && r.trigger.time <= t) {
        this.firedRules.add(r.id);
        if (evaluate(r.when, this.facts))
          return { pauseOn: null, navigate: this.actionNav(r.then) };
      }
    }

    for (const it of this.m.interactions) {
      if (this.triggered.has(it.id) || !this.inScene(it)) continue;
      if (it.startTime >= from - 0.01 && it.startTime <= t) {
        this.triggered.add(it.id);
        const action = this.conditionAction(it);
        if (action) return { pauseOn: null, navigate: this.actionNav(action) };
        if (
          it.pauseVideo &&
          this.deviceOk(it) &&
          this.conditionVisible(it) &&
          !this.dismissed.has(it.id)
        )
          return { pauseOn: it, navigate: null };
      }
    }

    // Buttons that pause at their end time until the viewer clicks them.
    for (const it of this.m.interactions) {
      if (!(it.config as { pauseAtEnd?: boolean }).pauseAtEnd) continue;
      if (this.endTriggered.has(it.id) || !this.inScene(it)) continue;
      if (it.endTime > from - 0.01 && it.endTime <= t) {
        this.endTriggered.add(it.id);
        if (
          !this.facts.clicked[it.id] &&
          !this.dismissed.has(it.id) &&
          this.deviceOk(it) &&
          this.conditionVisible(it)
        ) {
          this.held.add(it.id);
          return { pauseOn: null, navigate: null, holdOn: it };
        }
      }
    }

    // End of the current scene: follow its "then" edge, or end the video at a dead end.
    if (this.scene && t >= this.scene.endTime - 0.05 && from < this.scene.endTime) {
      const next = this.m.edges.find(
        (e) => e.fromSceneId === this.scene!.id && !e.fromInteractionId,
      );
      if (next) return { pauseOn: null, navigate: this.edgeNav(next) };
      const last = Math.max(...this.m.scenes.map((s) => s.endTime));
      if (this.scene.endTime < last - 0.05) return { pauseOn: null, navigate: { type: 'end' } };
    }
    return { pauseOn: null, navigate: null };
  }

  /** Called after any seek so pauses before the new position don't fire later. */
  seeked(t: number) {
    this.lastTime = t;
    this.held.clear();
    for (const it of this.m.interactions) {
      if (it.startTime < t - 0.01) this.triggered.add(it.id);
      else this.triggered.delete(it.id);
      if (it.endTime < t - 0.01) this.endTriggered.add(it.id);
      else this.endTriggered.delete(it.id);
    }
  }

  /** Clamp a viewer-requested seek according to the video settings. */
  allowedSeek(target: number, current: number): number {
    const s = this.m.settings;
    if (s.disableSeeking) return current;
    let t = Math.max(0, target);
    if (s.preventSkipAhead) t = Math.min(t, Math.max(this.furthest, current));
    // Never skip past an unanswered "must answer" element.
    for (const it of this.m.interactions) {
      const cfg = it.config as { mustAnswerToContinue?: boolean; required?: boolean };
      if (
        (cfg.mustAnswerToContinue || (it.type === 'gate' && this.inScene(it))) &&
        this.inScene(it) &&
        !this.responses.has(it.id) &&
        it.startTime > current &&
        it.startTime < t
      )
        t = it.startTime;
    }
    if (this.scene && this.m.scenes.length)
      t = Math.min(Math.max(t, this.scene.startTime), this.scene.endTime);
    return t;
  }

  canResume(it: Interaction): boolean {
    const cfg = it.config as { mustAnswerToContinue?: boolean; skippable?: boolean };
    if (it.type === 'gate') return this.responses.has(it.id);
    if (it.type === 'form') return this.responses.has(it.id) || !!cfg.skippable;
    if (cfg.mustAnswerToContinue) return this.responses.has(it.id);
    return true;
  }

  record(it: Interaction, rec: ResponseRecord) {
    this.responses.set(it.id, rec);
    this.facts.answers[it.id] = rec.fact;
    if (rec.isCorrect !== null) this.facts.correct[it.id] = rec.isCorrect;
  }

  click(it: Interaction) {
    this.facts.clicked[it.id] = true;
    this.held.delete(it.id);
  }

  get variables(): Record<string, unknown> {
    return this.facts.variables;
  }

  /** Apply a click's variable changes. `render` fills merge tags in set values. */
  assign(list: VariableAssignment[] = [], render: (s: string) => string = (s) => s) {
    const vars = this.facts.variables;
    for (const a of list) {
      if (!VAR_NAME.test(a.name)) continue;
      if (a.mode === 'copy') {
        vars[a.name] =
          VAR_NAME.test(a.value) && Object.prototype.hasOwnProperty.call(vars, a.value)
            ? vars[a.value]
            : '';
      } else if (a.mode === 'add') {
        const current = Number(vars[a.name]);
        const amount = a.value.trim() === '' ? 1 : Number(a.value);
        vars[a.name] =
          (Number.isFinite(current) ? current : 0) + (Number.isFinite(amount) ? amount : 1);
      } else vars[a.name] = render(a.value);
    }
  }

  /** Store values returned by the server (API request action). Only scalars are kept. */
  setVariables(values: Record<string, unknown>) {
    for (const [k, v] of Object.entries(values)) {
      if (!VAR_NAME.test(k)) continue;
      this.facts.variables[k] =
        typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
          ? v
          : v === null || v === undefined
            ? ''
            : JSON.stringify(v).slice(0, 500);
    }
  }

  /** Progress-bar markers requested by buttons in the current scene. */
  markers(): { time: number; label: string }[] {
    return this.m.interactions
      .filter((it) => (it.config as { marker?: boolean }).marker)
      .filter((it) => this.inScene(it) && this.deviceOk(it))
      .map((it) => ({
        time: it.startTime,
        label: it.title || String((it.config as { label?: string }).label ?? ''),
      }));
  }

  setScore(percent: number | null) {
    this.scorePercent = percent;
    this.facts.score = percent ?? 0;
  }

  /** Where an answer sends the viewer (option → scene edges, then interaction rules). */
  afterAnswer(it: Interaction, optionIds: string[] = []): Navigation {
    const edge =
      this.m.edges.find(
        (e) =>
          e.fromInteractionId === it.id && e.fromOptionId && optionIds.includes(e.fromOptionId),
      ) ?? this.m.edges.find((e) => e.fromInteractionId === it.id && !e.fromOptionId);
    if (edge) return this.edgeNav(edge);
    return this.ruleNav({ on: 'interaction', interactionId: it.id });
  }

  /** Video-level rules for the end of the video. */
  atEnd(): Navigation {
    return this.ruleNav({ on: 'end' });
  }

  private ruleNav(
    trigger: { on: 'interaction'; interactionId: string } | { on: 'end' },
  ): Navigation {
    for (const r of this.m.settings.rules) {
      if (r.trigger.on !== trigger.on) continue;
      if (
        trigger.on === 'interaction' &&
        (r.trigger as { interactionId: string }).interactionId !== trigger.interactionId
      )
        continue;
      if (evaluate(r.when, this.facts)) return this.actionNav(r.then);
    }
    return null;
  }

  edgeNav(e: Edge): Navigation {
    if (e.toSceneId) {
      const s = this.m.scenes.find((x) => x.id === e.toSceneId);
      if (s) return { type: 'seek', time: s.startTime, sceneId: s.id };
    }
    if (e.toTimecode !== null && e.toTimecode !== undefined)
      return { type: 'seek', time: e.toTimecode };
    return null;
  }

  actionNav(a: RuleAction): Navigation {
    switch (a.type) {
      case 'jump':
        return { type: 'seek', time: a.time };
      case 'scene': {
        const s = this.m.scenes.find((x) => x.id === a.sceneId);
        return s ? { type: 'seek', time: s.startTime, sceneId: s.id } : null;
      }
      case 'redirect':
        return /^https?:\/\//i.test(a.url) ? { type: 'redirect', url: a.url } : null;
      case 'end':
        return { type: 'end' };
      default:
        return null;
    }
  }

  /** Required questions not yet answered (blocks completion when "require completion" is on). */
  missingRequired(): Interaction[] {
    return this.m.interactions.filter(
      (it) =>
        QUESTION(it.type) &&
        (it.config as { required?: boolean }).required &&
        this.inSceneHistory(it) &&
        !this.responses.has(it.id),
    );
  }

  private inSceneHistory(it: Interaction) {
    return !it.sceneId || !this.m.scenes.length || this.facts.visited.includes(it.sceneId);
  }

  /** Branch markers for the progress bar: times of elements that can change the path. */
  branchMarkers(): number[] {
    const ids = new Set(this.m.edges.map((e) => e.fromInteractionId).filter(Boolean));
    return this.m.interactions
      .filter(
        (it) =>
          ids.has(it.id) || (it.config as { action?: { type: string } }).action?.type === 'scene',
      )
      .filter((it) => this.inScene(it))
      .map((it) => it.startTime);
  }

  /** Product quiz: sum option weights over answered multiple-choice questions. */
  recommendation(resultIds: string[]): string | null {
    const totals = new Map(resultIds.map((r) => [r, 0]));
    for (const it of this.m.interactions) {
      if (it.type !== 'question.multiple_choice') continue;
      const rec = this.responses.get(it.id);
      if (!rec) continue;
      const chosen = new Set((rec.answer.optionIds as string[]) ?? []);
      for (const o of (
        it.config as { options: { id: string; outcomes?: Record<string, number> }[] }
      ).options) {
        if (!chosen.has(o.id)) continue;
        for (const [rid, w] of Object.entries(o.outcomes ?? {}))
          if (totals.has(rid)) totals.set(rid, totals.get(rid)! + w);
      }
    }
    let best: string | null = null;
    let bestScore = -Infinity;
    for (const [rid, score] of totals) if (score > bestScore) [best, bestScore] = [rid, score];
    return best;
  }
}

function viewerFacts(
  v: PlayerManifest['viewer'],
  params: Record<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(v?.attributes ?? {}) };
  if (v?.email) out.email = v.email;
  if (v?.name) out.name = v.name;
  for (const [k, val] of Object.entries(params)) if (k.startsWith('ct_')) out[k.slice(3)] = val;
  return out;
}
