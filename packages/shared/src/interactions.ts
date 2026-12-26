import { z } from 'zod';
import { interactionConditionsSchema } from './rules';

// ───────────────────────────── Shared pieces ─────────────────────────────

const id = z.string().min(1).max(64);
const text = (max = 2000) => z.string().max(max);
/** http(s) URLs only — rejects javascript:, data:, etc. */
export const safeUrl = z
  .string()
  .max(2048)
  .url()
  .refine((u) => /^https?:\/\//i.test(u), 'Only http(s) URLs are allowed');
/** Links may also be mailto: or tel:. */
export const linkUrl = z
  .string()
  .max(2048)
  .refine(
    (u) => /^(https?:\/\/[^\s]+|mailto:[^\s]+|tel:[+\d\s()-]+)$/i.test(u),
    'Enter a valid http(s), mailto: or tel: link',
  );
const url = safeUrl;
const color = z.string().max(64);

/** Session variable names: lowercase, digits and underscores (also usable as {{var.name}}). */
export const variableName = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, numbers and underscores');

/** A variable declared on a video, with its starting value for each viewing session. */
export const variableDefSchema = z.object({
  name: variableName,
  initial: z.string().max(500).default(''),
});
export type VariableDef = z.infer<typeof variableDefSchema>;

/** What a click does to a variable: set a value, copy another variable, or add a number. */
export const variableAssignmentSchema = z.object({
  name: variableName,
  mode: z.enum(['set', 'copy', 'add']).default('set'),
  /** set: the new value (merge tags allowed) · copy: the source variable · add: the amount. */
  value: z.string().max(500).default(''),
});
export type VariableAssignment = z.infer<typeof variableAssignmentSchema>;

export const ENTER_TRANSITIONS = [
  'none',
  'fade',
  'slide-up',
  'slide-down',
  'slide-left',
  'slide-right',
  'zoom',
  'bounce',
  'rotate',
] as const;

export const animationSchema = z.object({
  enter: z.enum(ENTER_TRANSITIONS).default('fade'),
  exit: z
    .enum(['none', 'fade', 'slide-up', 'slide-down', 'slide-left', 'slide-right', 'zoom'])
    .default('fade'),
  durationMs: z.number().int().min(0).max(3000).default(250),
});

/** Looping attention effects (skipped for viewers who prefer reduced motion). */
export const EMPHASIS_EFFECTS = [
  'none',
  'pulse',
  'glow',
  'jelly',
  'bounce',
  'swing',
  'flip',
  'wave',
  'wobble',
  'flash',
  'grow',
] as const;
export type EmphasisEffect = (typeof EMPHASIS_EFFECTS)[number];

/** Font choices for element text: 'video' follows the player theme. */
export const ELEMENT_FONTS = {
  video: '',
  sans: 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif',
  serif: 'Georgia,"Times New Roman",serif',
  mono: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
  rounded: 'ui-rounded,"SF Pro Rounded","Nunito","Varela Round",system-ui,sans-serif',
  condensed: '"Arial Narrow","Roboto Condensed","Helvetica Neue",Arial,sans-serif',
  arial: 'Arial,Helvetica,sans-serif',
  verdana: 'Verdana,Geneva,sans-serif',
  trebuchet: '"Trebuchet MS",Tahoma,sans-serif',
  georgia: 'Georgia,serif',
  times: '"Times New Roman",Times,serif',
  courier: '"Courier New",Courier,monospace',
} as const;
export type ElementFont = keyof typeof ELEMENT_FONTS;

export const styleSchema = z
  .object({
    background: color,
    color: color,
    borderColor: color,
    borderWidth: z.number().min(0).max(20),
    radius: z.number().min(0).max(200),
    fontSize: z.number().min(8).max(96),
    /** A key of ELEMENT_FONTS; unknown values are ignored by the player. */
    fontFamily: z.string().max(100),
    fontWeight: z.enum(['400', '500', '600', '700']),
    opacity: z.number().min(0).max(1),
    padding: z.number().min(0).max(100),
    shadow: z.boolean(),
    animation: animationSchema,
    emphasis: z.enum(EMPHASIS_EFFECTS),
  })
  .partial();
export type InteractionStyle = z.infer<typeof styleSchema>;

const optionalLink = linkUrl.optional().or(z.literal('').transform(() => undefined));
const optionalUrl = url.optional().or(z.literal('').transform(() => undefined));

const A = {
  continue: z.object({ type: z.literal('continue') }),
  link: z.object({ type: z.literal('link'), url: linkUrl, newTab: z.boolean().default(true) }),
  jump: z.object({ type: z.literal('jump'), time: z.number().min(0) }),
  scene: z.object({ type: z.literal('scene'), sceneId: id }),
  /** "Show message". */
  modal: z.object({ type: z.literal('modal'), title: text(200), body: text(5000) }),
  image: z.object({
    type: z.literal('image'),
    url,
    alt: text(300).default(''),
    caption: text(500).optional(),
  }),
  article: z.object({
    type: z.literal('article'),
    title: text(200),
    body: text(20_000),
    imageUrl: optionalUrl,
    linkUrl: optionalLink,
    linkLabel: text(60).optional(),
  }),
  genie: z.object({ type: z.literal('genie') }),
  download: z.object({
    type: z.literal('download'),
    url,
    filename: z.string().max(200).optional(),
  }),
  switch_video: z.object({
    type: z.literal('switch_video'),
    /** Internal id of a video in the same workspace. */
    videoId: id,
    time: z.number().min(0).default(0),
    /** Filled in by the server when building the playback manifest. */
    publicId: z.string().max(64).optional(),
  }),
  pause: z.object({ type: z.literal('pause') }),
  panel: z.object({
    type: z.literal('panel'),
    title: text(200),
    body: text(5000).default(''),
    linkUrl: optionalLink,
    linkLabel: text(60).optional(),
  }),
  card: z.object({
    type: z.literal('card'),
    title: text(200),
    body: text(1000).default(''),
    imageUrl: optionalUrl,
    linkUrl: optionalLink,
    linkLabel: text(60).optional(),
  }),
  clip: z.object({ type: z.literal('clip'), kind: z.enum(['video', 'audio']), url }),
  frame: z.object({ type: z.literal('frame'), url, title: text(200).optional() }),
  email: z.object({
    type: z.literal('email'),
    to: z.string().trim().email('Enter an email address').max(254),
    subject: text(200).optional(),
    body: text(2000).optional(),
  }),
  call: z.object({
    type: z.literal('call'),
    phone: z.string().regex(/^\+?[\d\s().-]{3,30}$/, 'Enter a phone number'),
  }),
  certificate: z.object({ type: z.literal('certificate') }),
  feedback: z.object({
    type: z.literal('feedback'),
    prompt: text(300),
    placeholder: text(200).optional(),
  }),
  ask_ai: z.object({ type: z.literal('ask_ai'), prompt: text(300) }),
  copy: z.object({ type: z.literal('copy'), text: text(1000) }),
  language: z.object({ type: z.literal('language'), lang: z.string().min(2).max(10) }),
  share: z.object({ type: z.literal('share') }),
  api: z.object({
    type: z.literal('api'),
    method: z.enum(['GET', 'POST']).default('GET'),
    /** Called by the server, never the browser. {{var.name}} is allowed after the host. */
    url,
    /** JSON body for POST; {{var.name}} placeholders are filled in as JSON strings. */
    body: text(5000).optional(),
    /** Response fields (dotted paths) saved into variables. */
    save: z
      .array(
        z.object({
          path: z.string().regex(/^[A-Za-z0-9_.-]{1,200}$/, 'Use a dotted path like data.name'),
          variable: variableName,
        }),
      )
      .max(10)
      .default([]),
  }),
  tip: z.object({ type: z.literal('tip'), text: text(300) }),
  back: z.object({ type: z.literal('back') }),
  none: z.object({ type: z.literal('none') }),
  /** Legacy: clicks now reach webhooks through the button's Integrations settings. */
  webhook: z.object({
    type: z.literal('webhook'),
    event: z.string().max(100).default('button.clicked'),
  }),
} as const;

/** Actions a menu item can run (no nested menus or server calls). */
export const menuItemActionSchema = z.discriminatedUnion('type', [
  A.continue,
  A.link,
  A.jump,
  A.scene,
  A.modal,
  A.download,
  A.email,
  A.call,
  A.copy,
  A.share,
  A.genie,
]);
export type MenuItemAction = z.infer<typeof menuItemActionSchema>;

const menuAction = z.object({
  type: z.literal('menu'),
  title: text(200).default(''),
  items: z
    .array(z.object({ id, label: text(120), action: menuItemActionSchema }))
    .min(1)
    .max(12),
});

/** Click actions shared by buttons and hotspots. */
export const clickActionSchema = z.discriminatedUnion('type', [
  A.continue,
  A.link,
  A.jump,
  A.scene,
  A.modal,
  A.image,
  A.article,
  A.genie,
  A.download,
  A.switch_video,
  A.pause,
  menuAction,
  A.panel,
  A.card,
  A.clip,
  A.frame,
  A.email,
  A.call,
  A.certificate,
  A.feedback,
  A.ask_ai,
  A.copy,
  A.language,
  A.share,
  A.api,
  A.tip,
  A.back,
  A.none,
  A.webhook,
]);
export type ClickAction = z.infer<typeof clickActionSchema>;
export type ClickActionType = ClickAction['type'];

/** Editor labels, in the order the picker lists them. The legacy webhook action is not offered. */
export const CLICK_ACTION_LABELS: Record<Exclude<ClickActionType, 'webhook'>, string> = {
  continue: 'Continue playing',
  link: 'Open a link',
  jump: 'Jump to a time',
  scene: 'Go to a scene (branch)',
  modal: 'Show a message',
  image: 'Show an image',
  article: 'Show an article',
  genie: 'Open the AI assistant',
  download: 'Download a file',
  switch_video: 'Switch to another video',
  pause: 'Pause the video',
  menu: 'Open a menu',
  panel: 'Open a side panel',
  card: 'Show a card',
  clip: 'Play a video or audio clip',
  frame: 'Open a web page in the player',
  email: 'Start an email',
  call: 'Start a phone call',
  certificate: 'Give a certificate',
  feedback: 'Ask for feedback',
  ask_ai: 'Ask the AI assistant a question',
  copy: 'Copy text',
  language: 'Change language',
  share: 'Share the video',
  api: 'Send an API request',
  tip: 'Show a tip',
  back: 'Go back to the previous video',
  none: 'Do nothing',
};

/** What each action does, shown under the picker. */
export const CLICK_ACTION_HINTS: Record<Exclude<ClickActionType, 'webhook'>, string> = {
  continue: 'Resumes playback if the video is paused.',
  link: 'Opens a web address. A new tab pauses the video.',
  jump: 'Moves playback to another point in this video.',
  scene: 'Branches to a scene from the Branching tab.',
  modal: 'Pauses and shows a short message.',
  image: 'Pauses and shows an image full size.',
  article: 'Pauses and shows longer text to read.',
  genie: 'Opens the assistant, which answers questions about this video.',
  download: 'Starts a file download.',
  switch_video: 'Loads another published video from this workspace.',
  pause: 'Pauses until the viewer presses play.',
  menu: 'Pauses and offers a list of choices, each with its own action.',
  panel: 'Slides in a panel beside the video; playback continues.',
  card: 'Shows a small card over the video; playback continues.',
  clip: 'Pauses this video and plays a short clip on top of it.',
  frame:
    'Pauses and opens a page in a window inside the player. Some sites refuse to be shown this way.',
  email: 'Opens the viewer’s email app with a new message.',
  call: 'Opens the viewer’s phone app. Works best on phones.',
  certificate: 'Gives the viewer a PDF certificate (see Settings → Certificate).',
  feedback: 'Pauses and asks for a written answer, saved with the viewer’s responses.',
  ask_ai: 'Opens the assistant and asks it your question for the viewer.',
  copy: 'Copies text to the viewer’s clipboard.',
  language: 'Switches the player, captions and translated text to another language.',
  share: 'Opens sharing options for this video.',
  api: 'Our server calls your URL and saves fields from the JSON reply into variables.',
  tip: 'Shows a short note where the viewer clicked, without pausing.',
  back: 'Returns to the video the viewer switched from, if any.',
  none: 'The click is recorded, nothing else happens.',
};

const questionBase = {
  prompt: text(1000),
  required: z.boolean().default(false),
  points: z.number().min(0).max(1000).default(0),
  /** Additional attempts allowed after a wrong answer (0 = one attempt). */
  retryLimit: z.number().int().min(0).max(20).default(0),
  mustAnswerToContinue: z.boolean().default(false),
  feedbackCorrect: text(500).optional(),
  feedbackIncorrect: text(500).optional(),
  showCorrectAnswer: z.boolean().default(false),
  submitLabel: text(60).optional(),
};

const optionSchema = z.object({
  id,
  label: text(500),
  correct: z.boolean().optional(),
  feedback: text(500).optional(),
  /** Product quiz: weight this option contributes to each result id. */
  outcomes: z.record(id, z.number().min(-100).max(100)).optional(),
});

// ───────────────────────────── Per-type configs ─────────────────────────────

export const INTERACTION_CONFIGS = {
  'question.multiple_choice': z.object({
    ...questionBase,
    multiple: z.boolean().default(false),
    shuffle: z.boolean().default(false),
    options: z.array(optionSchema).min(1).max(20),
  }),
  'question.true_false': z.object({
    ...questionBase,
    correct: z.boolean().nullable().default(null),
    trueLabel: text(60).default('True'),
    falseLabel: text(60).default('False'),
  }),
  'question.free_text': z.object({
    ...questionBase,
    placeholder: text(200).optional(),
    multiline: z.boolean().default(true),
    maxLength: z.number().int().min(1).max(10_000).default(2000),
    /** If set, answers are graded by case-insensitive match against these. */
    acceptedAnswers: z.array(text(500)).max(50).default([]),
  }),
  'question.rating': z.object({
    ...questionBase,
    mode: z.enum(['stars', 'nps', 'scale']).default('stars'),
    scale: z.number().int().min(3).max(10).default(5),
    lowLabel: text(60).optional(),
    highLabel: text(60).optional(),
  }),
  'question.audio': z.object({
    ...questionBase,
    maxDurationSec: z.number().int().min(5).max(600).default(120),
  }),
  'question.video': z.object({
    ...questionBase,
    maxDurationSec: z.number().int().min(5).max(600).default(120),
  }),
  'question.drawing': z.object({ ...questionBase, backgroundImageUrl: url.optional() }),

  button: z.object({
    label: text(120),
    action: clickActionSchema,
    /** Pause at the end time if the viewer hasn't clicked yet (the button stays up). */
    pauseAtEnd: z.boolean().default(false),
    tooltip: text(200).optional(),
    /** Dim everything else while the button is on screen. */
    spotlight: z.boolean().default(false),
    /** Ask unidentified viewers for their name and email before running the action. */
    captureLead: z.boolean().default(false),
    afterClick: z.enum(['none', 'hide', 'disable', 'recolor']).default('none'),
    clickedBackground: color.optional(),
    clickedColor: color.optional(),
    devices: z.enum(['all', 'desktop', 'mobile']).default('all'),
    /** Show a marker on the progress bar at the start time. */
    marker: z.boolean().default(false),
    variables: z.array(variableAssignmentSchema).max(10).default([]),
    integrations: z
      .object({
        hubspot: z.boolean().default(false),
        clickfunnels: z.boolean().default(false),
        webhooks: z.boolean().default(false),
      })
      .default({}),
  }),
  hotspot: z.object({
    label: text(200), // accessible name
    action: clickActionSchema,
    appearance: z.enum(['outline', 'pulse', 'invisible']).default('pulse'),
    easing: z.enum(['linear', 'ease-in-out', 'step']).default('linear'),
    /** Keyframes, times relative to the video (seconds). Geometry in % of the frame. */
    keyframes: z
      .array(
        z.object({
          t: z.number().min(0),
          x: z.number().min(-50).max(150),
          y: z.number().min(-50).max(150),
          width: z.number().min(0).max(100),
          height: z.number().min(0).max(100),
        }),
      )
      .max(500)
      .default([]),
  }),
  form: z.object({
    heading: text(200),
    description: text(1000).optional(),
    fields: z
      .array(
        z.object({
          id,
          type: z.enum([
            'name',
            'email',
            'phone',
            'text',
            'textarea',
            'number',
            'select',
            'checkbox',
          ]),
          label: text(200),
          required: z.boolean().default(false),
          placeholder: text(200).optional(),
          options: z.array(text(200)).max(50).optional(),
          /** Store the value on the viewer under this attribute key. */
          attribute: z
            .string()
            .regex(/^[a-z][a-z0-9_]{0,39}$/)
            .optional(),
        }),
      )
      .min(1)
      .max(20),
    consent: z
      .object({ required: z.boolean(), label: text(500) })
      .nullable()
      .default(null),
    skippable: z.boolean().default(false),
    submitLabel: text(60).default('Submit'),
    identifiesViewer: z.boolean().default(true),
    successMessage: text(300).optional(),
  }),
  text: z.object({ text: text(5000), align: z.enum(['left', 'center', 'right']).default('left') }),
  image: z.object({ url, alt: text(300), link: url.optional() }),
  shape: z.object({ shape: z.enum(['rect', 'ellipse', 'arrow', 'line']).default('rect') }),
  drawing: z.object({
    viewBox: z
      .string()
      .regex(/^[\d.\s-]{1,50}$/)
      .default('0 0 100 100'),
    paths: z
      .array(
        z.object({
          d: z.string().regex(/^[MLHVCSQTAZmlhvcsqtaz0-9.,\s-]{1,20000}$/),
          stroke: color,
          width: z.number().min(0.1).max(50),
        }),
      )
      .max(200),
  }),
  media: z.object({
    kind: z.enum(['video', 'audio']),
    url,
    autoplay: z.boolean().default(true),
    muted: z.boolean().default(false),
    loop: z.boolean().default(false),
    /** Pause the main video while this plays. */
    pauseMain: z.boolean().default(false),
  }),
  calendar: z.object({
    provider: z.enum(['calendly', 'cal', 'hubspot', 'other']).default('calendly'),
    url,
    heading: text(200).optional(),
  }),
  gate: z.object({
    mode: z.enum(['email', 'payment']),
    heading: text(200),
    description: text(1000).optional(),
    priceCents: z.number().int().min(50).max(10_000_000).optional(),
    currency: z.string().length(3).default('usd'),
    productName: text(200).optional(),
  }),
  'quiz.result': z.object({
    heading: text(200).default('Our recommendation'),
    results: z
      .array(
        z.object({
          id,
          title: text(200),
          description: text(2000).optional(),
          imageUrl: url.optional(),
          url: url.optional(),
          ctaLabel: text(60).optional(),
        }),
      )
      .min(1)
      .max(20),
  }),
} as const;

export type InteractionType = keyof typeof INTERACTION_CONFIGS;
export const INTERACTION_TYPES = Object.keys(INTERACTION_CONFIGS) as InteractionType[];
export type InteractionConfig<T extends InteractionType = InteractionType> = z.infer<
  (typeof INTERACTION_CONFIGS)[T]
>;

export const QUESTION_TYPES = INTERACTION_TYPES.filter((t) => t.startsWith('question.'));
export function isQuestion(type: string): boolean {
  return type.startsWith('question.');
}
/** Types the viewer must act on (they block playback while open if pauseVideo is set). */
export function isBlocking(type: string): boolean {
  return (
    isQuestion(type) ||
    type === 'form' ||
    type === 'gate' ||
    type === 'calendar' ||
    type === 'quiz.result'
  );
}

export const INTERACTION_LABELS: Record<InteractionType, string> = {
  'question.multiple_choice': 'Multiple choice',
  'question.true_false': 'True / false',
  'question.free_text': 'Free text',
  'question.rating': 'Rating / NPS',
  'question.audio': 'Audio response',
  'question.video': 'Video response',
  'question.drawing': 'Drawing response',
  button: 'Button',
  hotspot: 'Hotspot',
  form: 'Form',
  text: 'Text',
  image: 'Image',
  shape: 'Shape',
  drawing: 'Drawing',
  media: 'Video / audio overlay',
  calendar: 'Calendar booking',
  gate: 'Gate / paywall',
  'quiz.result': 'Quiz result',
};

// ───────────────────────────── Interaction record ─────────────────────────────

export const interactionBaseSchema = z.object({
  id,
  type: z.enum(INTERACTION_TYPES as [InteractionType, ...InteractionType[]]),
  title: z.string().max(200).nullable().optional(),
  sceneId: id.nullable().optional(),
  startTime: z.number().min(0),
  endTime: z.number().min(0),
  pauseVideo: z.boolean().default(false),
  x: z.number().min(-50).max(150),
  y: z.number().min(-50).max(150),
  width: z.number().min(0).max(100),
  height: z.number().min(0).max(100),
  style: styleSchema.default({}),
  config: z.record(z.unknown()),
  conditions: interactionConditionsSchema.default(null),
  order: z.number().int().default(0),
  zIndex: z.number().int().min(0).max(1000).default(1),
});
export type InteractionInput = z.input<typeof interactionBaseSchema>;

export interface Interaction<T extends InteractionType = InteractionType> {
  id: string;
  type: T;
  title?: string | null;
  sceneId?: string | null;
  startTime: number;
  endTime: number;
  pauseVideo: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  style: InteractionStyle;
  config: InteractionConfig<T>;
  conditions: z.infer<typeof interactionConditionsSchema>;
  order: number;
  zIndex: number;
}

/** Validate an interaction, including its type-specific config. Returns issues or the parsed value. */
export function parseInteraction(
  input: unknown,
):
  | { success: true; data: Interaction }
  | { success: false; issues: { path: string; message: string }[] } {
  const base = interactionBaseSchema.safeParse(input);
  if (!base.success) {
    return {
      success: false,
      issues: base.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    };
  }
  const issues: { path: string; message: string }[] = [];
  if (base.data.endTime < base.data.startTime)
    issues.push({ path: 'endTime', message: 'End must be after start' });
  const cfg = INTERACTION_CONFIGS[base.data.type].safeParse(base.data.config);
  if (!cfg.success)
    issues.push(
      ...cfg.error.issues.map((i) => ({ path: `config.${i.path.join('.')}`, message: i.message })),
    );
  if (issues.length) return { success: false, issues };
  return {
    success: true,
    data: { ...base.data, config: cfg.success ? cfg.data : {} } as Interaction,
  };
}

/** Sensible starting config for a new interaction of each type. */
export function defaultInteraction(
  type: InteractionType,
  at: number,
  newId: () => string,
): Interaction {
  const base = {
    id: newId(),
    type,
    title: INTERACTION_LABELS[type],
    sceneId: null,
    startTime: at,
    endTime: at + 5,
    pauseVideo: false,
    x: 25,
    y: 20,
    width: 50,
    height: 50,
    style: {},
    conditions: null,
    order: 0,
    zIndex: 1,
  };
  const q = {
    prompt: 'Your question',
    required: false,
    // Non-zero so that marking a correct answer makes the question count towards the score.
    points: 10,
    retryLimit: 0,
    mustAnswerToContinue: false,
    showCorrectAnswer: false,
  };
  const configs: {
    [K in InteractionType]: Partial<InteractionConfig<K>> & Record<string, unknown>;
  } = {
    'question.multiple_choice': {
      ...q,
      multiple: false,
      shuffle: false,
      options: [
        { id: newId(), label: 'Option A' },
        { id: newId(), label: 'Option B' },
      ],
    },
    'question.true_false': { ...q, correct: null, trueLabel: 'True', falseLabel: 'False' },
    'question.free_text': { ...q, multiline: true, maxLength: 2000, acceptedAnswers: [] },
    'question.rating': { ...q, prompt: 'How would you rate this?', mode: 'stars', scale: 5 },
    'question.audio': { ...q, prompt: 'Record your answer', maxDurationSec: 120 },
    'question.video': { ...q, prompt: 'Record a video answer', maxDurationSec: 120 },
    'question.drawing': { ...q, prompt: 'Draw your answer' },
    button: {
      label: 'Learn more',
      action: { type: 'link', url: 'https://example.com', newTab: true },
      pauseAtEnd: false,
      spotlight: false,
      captureLead: false,
      afterClick: 'none',
      devices: 'all',
      marker: false,
      variables: [],
      integrations: { hubspot: false, clickfunnels: false, webhooks: false },
    },
    hotspot: {
      label: 'Hotspot',
      action: { type: 'none' },
      appearance: 'pulse',
      easing: 'linear',
      keyframes: [],
    },
    form: {
      heading: 'Stay in touch',
      fields: [
        { id: 'name', type: 'name', label: 'Name', required: true },
        { id: 'email', type: 'email', label: 'Email', required: true },
      ],
      consent: null,
      skippable: true,
      submitLabel: 'Submit',
      identifiesViewer: true,
    },
    text: { text: 'Your text here', align: 'left' },
    image: { url: 'https://placehold.co/600x400.png', alt: '' },
    shape: { shape: 'rect' },
    drawing: { viewBox: '0 0 100 100', paths: [] },
    media: {
      kind: 'audio',
      url: 'https://example.com/audio.mp3',
      autoplay: true,
      muted: false,
      loop: false,
      pauseMain: false,
    },
    calendar: {
      provider: 'calendly',
      url: 'https://calendly.com/your-team/intro',
      heading: 'Book a time',
    },
    gate: { mode: 'email', heading: 'Enter your email to keep watching', currency: 'usd' },
    'quiz.result': { heading: 'Our recommendation', results: [{ id: newId(), title: 'Result A' }] },
  };
  const geometry: Partial<Record<InteractionType, Partial<typeof base>>> = {
    button: { x: 65, y: 80, width: 25, height: 10, pauseVideo: false },
    hotspot: { x: 40, y: 40, width: 15, height: 15 },
    text: { x: 5, y: 5, width: 50, height: 12 },
    shape: { x: 40, y: 40, width: 20, height: 20 },
    image: { x: 60, y: 10, width: 30, height: 30 },
  };
  const blocking = isBlocking(type);
  return {
    ...base,
    pauseVideo: blocking,
    ...geometry[type],
    config: configs[type] as InteractionConfig,
  } as Interaction;
}

// ───────────────────────────── Answers ─────────────────────────────

export const answerSchemas = {
  'question.multiple_choice': z.object({ optionIds: z.array(id).min(1).max(20) }),
  'question.true_false': z.object({ value: z.boolean() }),
  'question.free_text': z.object({ text: z.string().max(10_000) }),
  'question.rating': z.object({ value: z.number().int().min(0).max(10) }),
  'question.audio': z.object({ fileKey: z.string().max(300), durationSec: z.number().optional() }),
  'question.video': z.object({ fileKey: z.string().max(300), durationSec: z.number().optional() }),
  'question.drawing': z.object({ fileKey: z.string().max(300) }),
  form: z.object({
    fields: z.record(id, z.union([z.string().max(5000), z.boolean(), z.number()])),
    consent: z.boolean().optional(),
    skipped: z.boolean().optional(),
  }),
  /** Buttons and hotspots: written feedback and/or a captured lead (merged into one response). */
  button: z
    .object({
      feedback: z.string().trim().min(1).max(5000).optional(),
      lead: z
        .object({
          name: z.string().trim().max(200).optional(),
          email: z.string().trim().email().max(254),
        })
        .optional(),
    })
    .refine((a) => a.feedback !== undefined || a.lead !== undefined, 'Nothing to save'),
  gate: z.object({
    email: z.string().email().max(254).optional(),
    paymentSessionId: z.string().max(200).optional(),
  }),
  calendar: z.object({
    eventUri: z.string().max(500).optional(),
    inviteeUri: z.string().max(500).optional(),
    startTime: z.string().max(60).optional(),
  }),
} as const;
export type AnswerType = keyof typeof answerSchemas;

export function parseAnswer(type: string, answer: unknown) {
  const schema = (answerSchemas as Record<string, z.ZodTypeAny>)[
    type === 'hotspot' ? 'button' : type
  ];
  if (!schema)
    return { success: false as const, error: 'This interaction does not accept answers' };
  const r = schema.safeParse(answer);
  return r.success
    ? { success: true as const, data: r.data as Record<string, unknown> }
    : { success: false as const, error: r.error.issues[0]?.message ?? 'Invalid answer' };
}

/** Value used by the rules engine for a stored answer. */
export function answerFact(type: string, answer: Record<string, unknown>): unknown {
  switch (type) {
    case 'question.multiple_choice': {
      const ids = answer.optionIds as string[];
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
