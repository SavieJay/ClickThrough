/**
 * The public playback manifest: everything the player needs to render an interactive video.
 * Built by the API from the published video; secrets (correct answers, accepted answers,
 * password hashes) are stripped so they can't be read from the page.
 * This module has no runtime dependencies so the player can import it cheaply.
 */
import type { Interaction } from './interactions';
import type { CaptionTrack, PlayableSource } from './video';
import type { EdgeInput, SceneInput } from './schemas/editor';
import type { Theme, VideoSettings } from './settings';

export interface ManifestViewer {
  id: string;
  name: string | null;
  email: string | null;
  attributes: Record<string, unknown>;
}

export interface PlayerManifest {
  video: {
    id: string;
    publicId: string;
    title: string;
    durationSec: number | null;
    playback: PlayableSource;
    captions: CaptionTrack[];
    poster: string | null;
    sprite: string | null;
  };
  interactions: Interaction[];
  scenes: SceneInput[];
  edges: EdgeInput[];
  settings: Omit<VideoSettings, 'domainWhitelist'>;
  theme: Theme;
  workspace: { name: string; hideBranding: boolean };
  /** Present when the link identified a viewer (personalized link). */
  viewer: ManifestViewer | null;
  /** Whether the player has a transcript to show (captions exist). */
  hasTranscript: boolean;
  /** Language whose translation was applied to the interactions, or null for the original. */
  lang: string | null;
  /** Ready translations the viewer can switch to. */
  translations: { lang: string; label: string }[];
  /** Whether viewers can ask Genie questions about this video. */
  genie: { enabled: boolean; greeting: string | null };
}

/**
 * Remove answer keys and server-only settings from interaction configs before they leave the
 * server. An "API request" action keeps only the variables it fills: its URL and body may hold
 * the author's keys and are used by the server alone.
 */
export function stripAnswerKeys(it: Interaction): Interaction {
  const cfg = { ...(it.config as Record<string, unknown>) };
  const action = cfg.action as { type?: string; save?: { variable: string }[] } | undefined;
  if (action?.type === 'api')
    cfg.action = {
      type: 'api',
      method: 'GET',
      url: '',
      save: (action.save ?? []).map((s) => ({ path: '', variable: s.variable })),
    };
  switch (it.type) {
    case 'question.multiple_choice':
      cfg.options = (cfg.options as { correct?: boolean; feedback?: string }[]).map(
        ({ correct: _c, feedback: _f, ...o }) => o,
      );
      break;
    case 'question.true_false':
      cfg.correct = null;
      break;
    case 'question.free_text':
      cfg.acceptedAnswers = [];
      break;
  }
  delete cfg.feedbackCorrect;
  delete cfg.feedbackIncorrect;
  return { ...it, config: cfg as Interaction['config'] };
}

/** Whether a question has an answer key (the player shows "graded" UI for these). */
export function isGraded(it: Interaction): boolean {
  const cfg = it.config as Record<string, unknown>;
  switch (it.type) {
    case 'question.multiple_choice':
      return (cfg.options as { correct?: boolean }[]).some((o) => o.correct);
    case 'question.true_false':
      return cfg.correct !== null && cfg.correct !== undefined;
    case 'question.free_text':
      return ((cfg.acceptedAnswers as unknown[]) ?? []).length > 0;
    default:
      return false;
  }
}
