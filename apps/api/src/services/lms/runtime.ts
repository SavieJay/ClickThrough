/* LMS bridge that runs inside the exported package, next to the player iframe.
 *
 * IMPORTANT: `lmsRuntime` is shipped with Function.prototype.toString(), so it must be fully
 * self-contained: no imports, no references to anything outside its body, only `win` and `cfg`.
 * Types below are erased at compile time and are safe to use.
 */

export interface LmsRuntimeConfig {
  format: 'scorm12' | 'scorm2004' | 'xapi' | 'cmi5';
  /** Origin of the player iframe; messages from anywhere else are ignored. */
  playerOrigin: string;
  /** IRI of the activity (xAPI / cmi5 fallbacks). */
  activityId: string;
  title: string;
  completion: 'watched' | 'passed';
  /** 0–100, or null when the video is ungraded / no mastery rule. */
  masteryScore: number | null;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- talks to untyped LMS APIs */
export function lmsRuntime(win: any, cfg: LmsRuntimeConfig) {
  const state = { started: 0, initialized: false, finished: false, terminated: false };
  const log = function (msg: string, err?: unknown) {
    if (win.console) win.console.warn('[ClickThrough LMS] ' + msg, err === undefined ? '' : err);
  };
  const round = function (n: number) {
    return Math.round(n * 100) / 100;
  };
  const seconds = function () {
    return Math.max(0, Math.round((Date.now() - state.started) / 1000));
  };
  /** Decide the outcome for a final score (percent or null). */
  const outcome = function (score: number | null, mastery: number | null) {
    const graded =
      score !== null && score !== undefined && mastery !== null && mastery !== undefined;
    return { graded: graded, passed: graded ? (score as number) >= (mastery as number) : null };
  };

  // ── SCORM API discovery (walk up parents, then the opener's chain) ───────────────────────
  const findApi = function (name: string) {
    const scan = function (w: any) {
      for (let i = 0; w && i < 10; i++) {
        try {
          if (w[name]) return w[name];
        } catch {
          return null; // cross-origin parent: stop
        }
        if (!w.parent || w.parent === w) break;
        w = w.parent;
      }
      return null;
    };
    return scan(win.parent !== win ? win.parent : null) || scan(win.opener) || scan(win);
  };

  const scorm12 = function () {
    const api = findApi('API');
    const set = function (k: string, v: string) {
      api.LMSSetValue(k, v);
    };
    const time = function (s: number) {
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const r = s % 60;
      const pad = function (n: number, w: number) {
        let t = String(n);
        while (t.length < w) t = '0' + t;
        return t;
      };
      return pad(h, 4) + ':' + pad(m, 2) + ':' + pad(r, 2);
    };
    return {
      ok: !!api,
      init: function () {
        if (String(api.LMSInitialize('')) !== 'true') log('LMSInitialize failed');
        const status = api.LMSGetValue('cmi.core.lesson_status');
        if (!status || status === 'not attempted') set('cmi.core.lesson_status', 'incomplete');
        api.LMSCommit('');
      },
      finish: function (score: number | null) {
        const lmsMastery = parseFloat(api.LMSGetValue('cmi.student_data.mastery_score'));
        const o = outcome(score, isNaN(lmsMastery) ? cfg.masteryScore : lmsMastery);
        if (score !== null) {
          set('cmi.core.score.min', '0');
          set('cmi.core.score.max', '100');
          set('cmi.core.score.raw', String(round(score)));
        }
        // Graded: passed/failed against mastery. Ungraded (or no mastery rule): watched = completed.
        const status = o.graded ? (o.passed ? 'passed' : 'failed') : 'completed';
        set('cmi.core.lesson_status', status);
        api.LMSCommit('');
      },
      terminate: function () {
        set('cmi.core.session_time', time(seconds()));
        set('cmi.core.exit', state.finished ? '' : 'suspend');
        api.LMSCommit('');
        api.LMSFinish('');
      },
    };
  };

  const scorm2004 = function () {
    const api = findApi('API_1484_11');
    const set = function (k: string, v: string) {
      api.SetValue(k, v);
    };
    return {
      ok: !!api,
      init: function () {
        if (String(api.Initialize('')) !== 'true') log('Initialize failed');
        if (api.GetValue('cmi.completion_status') !== 'completed')
          set('cmi.completion_status', 'incomplete');
        api.Commit('');
      },
      finish: function (score: number | null) {
        const lms = parseFloat(api.GetValue('cmi.scaled_passing_score'));
        const o = outcome(score, isNaN(lms) ? cfg.masteryScore : lms * 100);
        if (score !== null) {
          set('cmi.score.min', '0');
          set('cmi.score.max', '100');
          set('cmi.score.raw', String(round(score)));
          set('cmi.score.scaled', String(round(score) / 100));
        }
        set('cmi.progress_measure', '1');
        set('cmi.completion_status', 'completed');
        if (o.graded) set('cmi.success_status', o.passed ? 'passed' : 'failed');
        api.Commit('');
      },
      terminate: function () {
        set('cmi.session_time', 'PT' + seconds() + 'S');
        set('cmi.exit', state.finished ? 'normal' : 'suspend');
        api.Commit('');
        api.Terminate('');
      },
    };
  };

  // ── xAPI and cmi5 share a statement sender ───────────────────────────────────────────────
  const params: Record<string, string | undefined> = {};
  (String(win.location.search || '').replace(/^\?/, '') || '').split('&').forEach(function (kv) {
    if (!kv) return;
    const i = kv.indexOf('=');
    const k = decodeURIComponent((i < 0 ? kv : kv.slice(0, i)).replace(/\+/g, ' '));
    params[k] = decodeURIComponent((i < 0 ? '' : kv.slice(i + 1)).replace(/\+/g, ' '));
  });
  const uuid = function () {
    if (win.crypto && win.crypto.randomUUID) return win.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  };
  const ADL = 'http://adlnet.gov/expapi/verbs/';
  const verb = function (id: string) {
    return { id: ADL + id, display: { 'en-US': id } };
  };
  const endpointOf = function (raw: string) {
    return raw.charAt(raw.length - 1) === '/' ? raw : raw + '/';
  };
  const sender = function (endpoint: string, auth: () => string) {
    let queue: Promise<unknown> = Promise.resolve();
    return function (stmt: Record<string, unknown>, keepalive?: boolean) {
      stmt.id = uuid();
      stmt.timestamp = new Date().toISOString();
      queue = queue
        .then(function () {
          return win.fetch(endpoint + 'statements', {
            method: 'POST',
            keepalive: !!keepalive,
            headers: {
              Authorization: auth(),
              'Content-Type': 'application/json',
              'X-Experience-API-Version': '1.0.3',
            },
            body: JSON.stringify(stmt),
          });
        })
        .then(function (r: any) {
          if (!r.ok) log('LRS rejected a statement (' + r.status + ')');
        })
        .catch(function (e: unknown) {
          log('Could not reach the LRS', e);
        });
      return queue;
    };
  };

  const xapi = function () {
    let actor: any = null;
    try {
      actor = JSON.parse(params.actor || 'null');
    } catch (e) {
      log('Invalid actor parameter', e);
    }
    if (actor && Array.isArray(actor.name)) actor.name = actor.name[0];
    if (actor && Array.isArray(actor.mbox)) actor.mbox = actor.mbox[0];
    const activityId = params.activity_id || cfg.activityId;
    const object = {
      id: activityId,
      objectType: 'Activity',
      definition: {
        name: { 'en-US': cfg.title },
        type: 'http://adlnet.gov/expapi/activities/course',
      },
    };
    const context: Record<string, unknown> = params.registration
      ? { registration: params.registration }
      : {};
    const send = sender(endpointOf(params.endpoint || ''), function () {
      return params.auth || '';
    });
    const stmt = function (
      v: string,
      result?: Record<string, unknown>,
      keepalive?: boolean,
      obj?: unknown,
    ) {
      const s: Record<string, unknown> = {
        actor: actor,
        verb: verb(v),
        object: obj || object,
        context: context,
      };
      if (result) s.result = result;
      return send(s, keepalive);
    };
    return {
      ok: !!(params.endpoint && actor),
      init: function () {
        stmt('initialized');
      },
      answer: function (d: {
        interactionId: string;
        isCorrect: boolean | null;
        score: number | null;
      }) {
        const r: Record<string, unknown> = {};
        if (d.isCorrect !== null && d.isCorrect !== undefined) r.success = d.isCorrect;
        if (typeof d.score === 'number') r.score = { raw: d.score };
        stmt('answered', r, false, {
          id: activityId + '/interactions/' + encodeURIComponent(d.interactionId),
          objectType: 'Activity',
          definition: { type: 'http://adlnet.gov/expapi/activities/cmi.interaction' },
        });
      },
      finish: function (score: number | null) {
        const o = outcome(score, cfg.masteryScore);
        const result: Record<string, unknown> = {
          completion: true,
          duration: 'PT' + seconds() + 'S',
        };
        if (score !== null)
          result.score = { scaled: round(score) / 100, raw: round(score), min: 0, max: 100 };
        stmt('completed', result);
        if (o.graded)
          stmt(o.passed ? 'passed' : 'failed', { success: o.passed, score: result.score });
      },
      terminate: function () {
        stmt('terminated', { duration: 'PT' + seconds() + 'S' }, true);
      },
    };
  };

  const cmi5 = function () {
    const CAT = 'https://w3id.org/xapi/cmi5/context/categories/';
    let token = '';
    let launch: any = {};
    let actor: any = null;
    try {
      actor = JSON.parse(params.actor || 'null');
    } catch (e) {
      log('Invalid actor parameter', e);
    }
    const endpoint = endpointOf(params.endpoint || '');
    const send = sender(endpoint, function () {
      return 'Basic ' + token;
    });
    let ready: Promise<void> | null = null;
    const context = function (categories: string[]) {
      const tpl = JSON.parse(JSON.stringify(launch.contextTemplate || {}));
      tpl.registration = params.registration;
      tpl.contextActivities = tpl.contextActivities || {};
      if (categories.length)
        tpl.contextActivities.category = (tpl.contextActivities.category || []).concat(
          categories.map(function (c) {
            return { id: CAT + c, objectType: 'Activity' };
          }),
        );
      return tpl;
    };
    const stmt = function (
      v: string,
      categories: string[],
      result?: Record<string, unknown>,
      keepalive?: boolean,
    ) {
      const s: Record<string, unknown> = {
        actor: actor,
        verb: verb(v),
        object: { id: params.activityId, objectType: 'Activity' },
        context: context(categories),
      };
      if (result) s.result = result;
      return send(s, keepalive);
    };
    const normal = function () {
      return !launch.launchMode || launch.launchMode === 'Normal';
    };
    return {
      ok: !!(params.fetch && params.endpoint && params.registration && params.activityId && actor),
      init: function () {
        // The fetch URL hands out the session's auth token exactly once.
        ready = win
          .fetch(params.fetch, { method: 'POST' })
          .then(function (r: any) {
            return r.json();
          })
          .then(function (j: any) {
            token = j['auth-token'];
            if (!token) throw new Error(j['error-text'] || 'No auth token');
            const q =
              'activities/state?stateId=LMS.LaunchData&activityId=' +
              encodeURIComponent(params.activityId || '') +
              '&agent=' +
              encodeURIComponent(JSON.stringify(actor)) +
              '&registration=' +
              encodeURIComponent(params.registration || '');
            return win.fetch(endpoint + q, {
              headers: { Authorization: 'Basic ' + token, 'X-Experience-API-Version': '1.0.3' },
            });
          })
          .then(function (r: any) {
            return r.json();
          })
          .then(function (data: any) {
            launch = data || {};
            return stmt('initialized', ['cmi5']);
          })
          .catch(function (e: unknown) {
            log('cmi5 launch failed', e);
          });
      },
      finish: function (score: number | null) {
        if (!ready) return;
        ready.then(function () {
          if (!normal()) return; // Browse/Review: no completion statements
          const mastery =
            typeof launch.masteryScore === 'number' ? launch.masteryScore * 100 : cfg.masteryScore;
          const o = outcome(score, mastery);
          const duration = 'PT' + seconds() + 'S';
          stmt('completed', ['cmi5', 'moveon'], { completion: true, duration: duration });
          if (o.graded) {
            const r: Record<string, unknown> = {
              success: o.passed,
              duration: duration,
              score: { scaled: round(score as number) / 100 },
            };
            stmt(o.passed ? 'passed' : 'failed', ['cmi5', 'moveon'], r);
          }
        });
      },
      terminate: function () {
        if (!ready) return;
        ready.then(function () {
          stmt('terminated', ['cmi5'], { duration: 'PT' + seconds() + 'S' }, true);
          if (launch.returnURL && win.top) {
            try {
              win.top.location.href = launch.returnURL;
            } catch (e) {
              log('Could not return to the LMS', e);
            }
          }
        });
      },
    };
  };

  const adapters: Record<string, () => any> = {
    scorm12: scorm12,
    scorm2004: scorm2004,
    xapi: xapi,
    cmi5: cmi5,
  };
  const lms = adapters[cfg.format]!();
  if (!lms.ok) {
    log('No ' + cfg.format + ' LMS connection found; the video plays without tracking.');
    return null;
  }

  const initialize = function () {
    if (state.initialized) return;
    state.initialized = true;
    state.started = Date.now();
    lms.init();
  };
  const terminate = function () {
    if (!state.initialized || state.terminated) return;
    state.terminated = true;
    lms.terminate();
  };
  const onMessage = function (e: any) {
    const frame = win.document.getElementById('ct-player');
    if (e.origin !== cfg.playerOrigin || !frame || e.source !== frame.contentWindow) return;
    const d = e.data || {};
    if (d.source !== 'clickthrough') return;
    if (d.event === 'ready') initialize();
    else if (d.event === 'answer' && lms.answer && state.initialized) lms.answer(d.data || {});
    else if (d.event === 'complete' && state.initialized && !state.finished) {
      state.finished = true;
      const s = d.data && typeof d.data.score === 'number' ? d.data.score : null;
      lms.finish(s);
    }
  };
  win.addEventListener('message', onMessage);
  win.addEventListener('pagehide', terminate);
  win.addEventListener('beforeunload', terminate);
  return { initialize: initialize, terminate: terminate, state: state };
}
