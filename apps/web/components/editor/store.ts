'use client';

import { create } from 'zustand';
import type {
  BranchIssue,
  EdgeInput,
  Interaction,
  SceneInput,
  Theme,
  VariableDef,
  VideoSettings,
} from '@clickthrough/shared';

export interface EditorDoc {
  title: string;
  interactions: Interaction[];
  scenes: SceneInput[];
  edges: EdgeInput[];
  settings: VideoSettings;
  theme: Theme;
}

/** Stable empty list for selectors (a fresh [] per read would re-render forever). */
export const NO_VARIABLES: VariableDef[] = [];

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

interface EditorState {
  videoId: string;
  doc: EditorDoc;
  version: number;
  past: EditorDoc[];
  future: EditorDoc[];
  /** Last change key; consecutive edits with the same key collapse into one undo step. */
  lastKey: string | null;
  lastAt: number;
  selectedId: string | null;
  time: number;
  duration: number;
  playing: boolean;
  zoom: number; // pixels per second on the timeline
  save: SaveState;
  saveError: string | null;
  branchIssues: BranchIssue[];
  /** Freehand drawing mode for the selected drawing element. */
  drawMode: boolean;
  drawColor: string;

  setDrawMode(on: boolean, color?: string): void;
  init(
    videoId: string,
    doc: EditorDoc,
    version: number,
    duration: number,
    issues: BranchIssue[],
  ): void;
  change(fn: (d: EditorDoc) => EditorDoc, key?: string): void;
  updateInteraction(
    id: string,
    patch: Partial<Interaction> | ((i: Interaction) => Interaction),
    key?: string,
  ): void;
  undo(): void;
  redo(): void;
  select(id: string | null): void;
  setTime(t: number): void;
  setDuration(d: number): void;
  setPlaying(p: boolean): void;
  setZoom(z: number): void;
  markSaving(): void;
  markSaved(version: number, issues: BranchIssue[]): void;
  markError(msg: string, conflict?: boolean): void;
}

const HISTORY = 100;
const COALESCE_MS = 800;

export const useEditor = create<EditorState>((set, get) => ({
  videoId: '',
  doc: undefined as unknown as EditorDoc,
  version: 1,
  past: [],
  future: [],
  lastKey: null,
  lastAt: 0,
  selectedId: null,
  time: 0,
  duration: 0,
  playing: false,
  zoom: 20,
  save: 'saved',
  saveError: null,
  branchIssues: [],
  drawMode: false,
  drawColor: '#ef4444',

  setDrawMode: (on, color) => set((s) => ({ drawMode: on, drawColor: color ?? s.drawColor })),
  init: (videoId, doc, version, duration, issues) =>
    set({
      videoId,
      doc,
      version,
      duration,
      past: [],
      future: [],
      selectedId: null,
      time: 0,
      save: 'saved',
      saveError: null,
      branchIssues: issues,
      lastKey: null,
    }),

  change: (fn, key) => {
    const { doc, past, lastKey, lastAt, save } = get();
    const next = fn(doc);
    if (next === doc) return;
    const now = Date.now();
    const coalesce = key !== undefined && key === lastKey && now - lastAt < COALESCE_MS;
    set({
      doc: next,
      past: coalesce ? past : [...past.slice(-HISTORY + 1), doc],
      future: [],
      lastKey: key ?? null,
      lastAt: now,
      save: save === 'conflict' ? 'conflict' : 'dirty',
    });
  },

  updateInteraction: (id, patch, key) =>
    get().change(
      (d) => ({
        ...d,
        interactions: d.interactions.map((i) =>
          i.id === id ? (typeof patch === 'function' ? patch(i) : { ...i, ...patch }) : i,
        ),
      }),
      key ?? `interaction:${id}`,
    ),

  undo: () => {
    const { past, doc, future } = get();
    const prev = past[past.length - 1];
    if (!prev) return;
    set({
      doc: prev,
      past: past.slice(0, -1),
      future: [doc, ...future],
      lastKey: null,
      save: 'dirty',
    });
  },
  redo: () => {
    const { past, doc, future } = get();
    const next = future[0];
    if (!next) return;
    set({ doc: next, past: [...past, doc], future: future.slice(1), lastKey: null, save: 'dirty' });
  },
  select: (id) => set({ selectedId: id, drawMode: false }),
  setTime: (t) => set({ time: Math.max(0, Math.min(t, get().duration || t)) }),
  setDuration: (d) => set({ duration: d }),
  setPlaying: (p) => set({ playing: p }),
  setZoom: (z) => set({ zoom: Math.min(400, Math.max(2, z)) }),
  markSaving: () => set({ save: 'saving', saveError: null }),
  markSaved: (version, issues) =>
    set((s) => ({
      version,
      branchIssues: issues,
      save: s.save === 'saving' ? 'saved' : s.save,
      saveError: null,
    })),
  markError: (msg, conflict) => set({ save: conflict ? 'conflict' : 'error', saveError: msg }),
}));

let counter = 0;
/** Client-side ids (validated server-side as [A-Za-z0-9_-]{6,64}). */
export function newId(): string {
  const rand = crypto.getRandomValues(new Uint8Array(9));
  return `i${Date.now().toString(36)}${(counter++).toString(36)}${[...rand].map((b) => (b % 36).toString(36)).join('')}`;
}

export function visibleAt(i: Interaction, t: number): boolean {
  return t >= i.startTime && t <= i.endTime;
}
