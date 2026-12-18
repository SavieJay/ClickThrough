/** Player event types sent to POST /v1/events. Kept dependency-free for the player bundle. */
export const PLAYER_EVENT_TYPES = [
  'view.started',
  'play',
  'pause',
  'seek',
  'heartbeat',
  'ended',
  'complete',
  'interaction.shown',
  'click',
  'answer',
  'branch',
  'chapter',
  'captions',
  'rate',
  'fullscreen',
  'locale',
  'error',
] as const;
export type PlayerEventType = (typeof PLAYER_EVENT_TYPES)[number];

export interface PlayerEvent {
  /** Client-generated unique id; re-sending the same id is a no-op (idempotent ingestion). */
  id: string;
  type: PlayerEventType;
  /** Client timestamp, ms since epoch. */
  ts: number;
  /** Video timecode in seconds. */
  t?: number;
  data?: Record<string, unknown>;
}

export const MAX_EVENTS_PER_BATCH = 100;
