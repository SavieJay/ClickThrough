'use strict';
/**
 * ClickThrough on the Zapier platform. Authentication is a workspace API key (scope
 * webhooks:write); every trigger is a REST hook backed by POST/DELETE /v1/zapier/hooks.
 * Deploy with the Zapier CLI (`zapier push`) after setting CLICKTHROUGH_API_URL.
 */
const { version } = require('./package.json');
const { version: platformVersion } = require('zapier-platform-core');
const samples = require('./samples.json');

const API = () => (process.env.CLICKTHROUGH_API_URL || 'http://localhost:4000').replace(/\/$/, '');

const TRIGGERS = [
  ['video.published', 'Video Published', 'Triggers when a video is published or republished.'],
  ['video.unpublished', 'Video Unpublished', 'Triggers when a video is taken offline.'],
  ['session.started', 'New View', 'Triggers when someone starts watching a video.'],
  ['session.completed', 'Video Completed', 'Triggers when a viewer reaches the end of a video.'],
  [
    'response.submitted',
    'New Response',
    'Triggers when a viewer answers a question or submits a form.',
  ],
  ['viewer.identified', 'Viewer Identified', 'Triggers when a viewer gives their email address.'],
  [
    'button.clicked',
    'Button Clicked',
    'Triggers when a viewer clicks a button that sends its clicks to webhooks.',
  ],
  ['export.ready', 'Export Ready', 'Triggers when a scheduled export finishes.'],
];

const addApiKey = (request, z, bundle) => {
  if (bundle.authData && bundle.authData.apiKey) {
    request.headers = request.headers || {};
    request.headers.Authorization = `Bearer ${bundle.authData.apiKey}`;
  }
  return request;
};

const handleErrors = (response, z) => {
  if (response.request && response.request.skipThrowForStatus) return response;
  if (response.status === 401)
    throw new z.errors.Error('The API key is invalid or was revoked.', 'AuthenticationError', 401);
  if (response.status === 403)
    throw new z.errors.Error(
      'The API key needs the “webhooks:write” scope.',
      'AuthenticationError',
      403,
    );
  if (response.status >= 400) {
    const err = response.json && response.json.error;
    throw new z.errors.Error(
      err ? err.message : `ClickThrough answered ${response.status}`,
      err ? err.code : 'ApiError',
      response.status,
    );
  }
  return response;
};

/** Webhook bodies are envelopes; Zapier gets them flat, like the samples. */
const flatten = (evt) => ({ id: evt.id, event: evt.type, createdAt: evt.createdAt, ...evt.data });

const trigger = ([event, label, description]) => ({
  key: event.replace('.', '_'),
  noun: label.split(' ')[0],
  display: { label, description },
  operation: {
    type: 'hook',
    performSubscribe: async (z, bundle) => {
      const res = await z.request({
        url: `${API()}/v1/zapier/hooks`,
        method: 'POST',
        body: { hookUrl: bundle.targetUrl, event },
      });
      return res.data;
    },
    performUnsubscribe: async (z, bundle) => {
      const res = await z.request({
        url: `${API()}/v1/zapier/hooks/${encodeURIComponent(bundle.subscribeData.id)}`,
        method: 'DELETE',
        skipThrowForStatus: true,
      });
      if (res.status !== 204 && res.status !== 404) handleErrors({ ...res, request: {} }, z);
      return {};
    },
    perform: async (z, bundle) => {
      const body = bundle.cleanedRequest || {};
      return [body.type && body.data ? flatten(body) : body];
    },
    performList: async (z) => {
      const res = await z.request({ url: `${API()}/v1/zapier/samples/${event}` });
      return res.data;
    },
    sample: samples[event],
  },
});

const triggers = Object.fromEntries(TRIGGERS.map(trigger).map((t) => [t.key, t]));

module.exports = {
  version,
  platformVersion,
  authentication: {
    type: 'custom',
    fields: [
      {
        key: 'apiKey',
        label: 'API key',
        type: 'password',
        required: true,
        helpText:
          'Create a key under Integrations → API keys in ClickThrough with the “webhooks:write” scope.',
      },
    ],
    test: { url: `${API()}/v1/api-key` },
    connectionLabel: '{{json.workspace.name}} ({{json.name}})',
  },
  beforeRequest: [addApiKey],
  afterResponse: [handleErrors],
  triggers,
};
