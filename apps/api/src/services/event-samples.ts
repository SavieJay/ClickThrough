import type { WebhookEvent } from '@clickthrough/shared';

/** Example payloads (the `data` of each event), for the docs, the UI and Zapier field mapping. */
const video = {
  id: 'clvid000000000000000000',
  title: 'Workplace Safety Basics',
  publicId: 'k3J9xQ2mPa',
  shareUrl: 'https://app.example.com/v/k3J9xQ2mPa',
};
const viewer = {
  id: 'clvwr000000000000000000',
  email: 'avery@example.com',
  name: 'Avery Stone',
  externalId: null,
  attributes: { company: 'Northwind' },
};
const session = {
  id: 'clses000000000000000000',
  startedAt: '2026-12-18T09:30:00.000Z',
  completed: true,
  completedAt: '2026-12-18T09:41:02.000Z',
  watchedSeconds: 634,
  progressPct: 100,
  score: 20,
  maxScore: 20,
  scorePct: 100,
  passed: true,
  locale: 'en',
  referrer: 'https://intranet.example.com/',
  utm: { utm_source: 'newsletter' },
  reportUrl: 'https://app.example.com/app/reports/sessions/clses000000000000000000',
};

export const SAMPLE_EVENTS: Record<WebhookEvent, Record<string, unknown>> = {
  'video.published': { video },
  'video.unpublished': { video },
  'session.started': {
    session: {
      ...session,
      completed: false,
      completedAt: null,
      watchedSeconds: 0,
      progressPct: 0,
      score: null,
      maxScore: null,
      scorePct: null,
      passed: null,
    },
    video,
    viewer: null,
  },
  'session.completed': { session, video, viewer },
  'response.submitted': {
    response: {
      id: 'clrsp000000000000000000',
      interactionId: 'q_fire_exits',
      type: 'question.multiple_choice',
      label: 'What should you do first when the fire alarm sounds?',
      answer: 'Walk to the nearest marked exit',
      rawAnswer: { optionIds: ['b'] },
      isCorrect: true,
      score: 10,
      attemptNo: 1,
      timecode: 20,
      createdAt: '2026-12-18T09:31:10.000Z',
    },
    session: { ...session, completed: false, completedAt: null },
    video,
    viewer,
  },
  'viewer.identified': {
    session: { ...session, completed: false, completedAt: null },
    video,
    viewer,
  },
  'button.clicked': {
    click: {
      interactionId: 'btn_book_call',
      type: 'button',
      label: 'Book a call',
      action: 'link',
      timecode: 42.5,
      clickedAt: '2026-12-18T09:32:05.000Z',
    },
    session: { ...session, completed: false, completedAt: null },
    video,
    viewer,
  },
  'export.ready': {
    export: {
      scheduleId: 'clsch000000000000000000',
      name: 'Weekly quiz results',
      runId: 'clrun000000000000000000',
      kind: 'responses',
      rows: 42,
      from: '2026-12-11T06:00:00.000Z',
      to: '2026-12-18T06:00:00.000Z',
      url: 'https://api.example.com/v1/exports/download/clrun000000000000000000?exp=1766642400&sig=…',
    },
  },
};
