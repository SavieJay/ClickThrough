'use client';

import {
  AudioLines,
  Calendar,
  CheckSquare,
  CircleDot,
  ClipboardList,
  Hand,
  Image as ImageIcon,
  Lock,
  MessageSquareText,
  Mic,
  MousePointerClick,
  PenLine,
  Shapes,
  Sparkles,
  Star,
  ToggleLeft,
  Type,
  Video,
} from 'lucide-react';
import {
  defaultInteraction,
  INTERACTION_LABELS,
  isBlocking,
  type InteractionType,
} from '@clickthrough/shared';
import { newId, useEditor } from './store';

const GROUPS: {
  title: string;
  items: { type: InteractionType; icon: React.ComponentType<{ className?: string }> }[];
}[] = [
  {
    title: 'Questions',
    items: [
      { type: 'question.multiple_choice', icon: CheckSquare },
      { type: 'question.true_false', icon: ToggleLeft },
      { type: 'question.free_text', icon: MessageSquareText },
      { type: 'question.rating', icon: Star },
      { type: 'question.audio', icon: Mic },
      { type: 'question.video', icon: Video },
      { type: 'question.drawing', icon: PenLine },
    ],
  },
  {
    title: 'Actions',
    items: [
      { type: 'button', icon: MousePointerClick },
      { type: 'hotspot', icon: CircleDot },
      { type: 'form', icon: ClipboardList },
      { type: 'calendar', icon: Calendar },
      { type: 'gate', icon: Lock },
      { type: 'quiz.result', icon: Sparkles },
    ],
  },
  {
    title: 'Overlays',
    items: [
      { type: 'text', icon: Type },
      { type: 'image', icon: ImageIcon },
      { type: 'shape', icon: Shapes },
      { type: 'drawing', icon: Hand },
      { type: 'media', icon: AudioLines },
    ],
  },
];

const SIZES: Partial<
  Record<InteractionType, { x: number; y: number; width: number; height: number }>
> = {
  button: { x: 38, y: 74, width: 24, height: 10 },
  hotspot: { x: 40, y: 35, width: 20, height: 25 },
  text: { x: 10, y: 8, width: 50, height: 14 },
  image: { x: 70, y: 8, width: 22, height: 22 },
  shape: { x: 40, y: 40, width: 20, height: 20 },
  media: { x: 64, y: 58, width: 32, height: 34 },
};

export function addInteraction(type: InteractionType) {
  const st = useEditor.getState();
  const at = Math.round(st.time * 10) / 10;
  const it = defaultInteraction(type, at, newId);
  const end = st.duration ? Math.min(st.duration, at + 5) : at + 5;
  const size = SIZES[type] ?? { x: 20, y: 12, width: 60, height: 76 };
  const scene = st.doc.scenes.find((s) => at >= s.startTime && at < s.endTime);
  Object.assign(it, size, {
    endTime: Math.max(end, at),
    pauseVideo: isBlocking(type),
    sceneId: scene?.id ?? null,
    zIndex: st.doc.interactions.length + 1,
  });
  if (type === 'hotspot') (it.config as { keyframes: unknown[] }).keyframes = [];
  st.change((d) => ({ ...d, interactions: [...d.interactions, it] }));
  st.select(it.id);
}

export function Palette() {
  return (
    <nav aria-label="Add element" className="flex flex-col gap-4 p-3">
      {GROUPS.map((g) => (
        <div key={g.title}>
          <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            {g.title}
          </h3>
          <div className="grid grid-cols-2 gap-1.5">
            {g.items.map(({ type, icon: Icon }) => (
              <button
                key={type}
                type="button"
                onClick={() => addInteraction(type)}
                className="flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1.5 text-left text-xs hover:border-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                title={`Add ${INTERACTION_LABELS[type]} at the playhead`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="truncate">{INTERACTION_LABELS[type]}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );
}
