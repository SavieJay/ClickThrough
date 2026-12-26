# Player SDK

`packages/player` is a framework-free TypeScript player, built with esbuild. The SDK entry is
about 25 KB gzipped. hls.js and the provider adapters (YouTube, Vimeo, Wistia) load lazily, and
the script embed is about 1.2 KB. A unit test enforces the bundle budget (SDK < 40 KB,
embed < 3 KB).

## Embedding

**Hosted page:** `https://app.example.com/v/{publicId}`

**Iframe:**

```html
<iframe
  src="https://app.example.com/embed/{publicId}"
  width="640"
  height="360"
  allow="autoplay; fullscreen; camera; microphone"
  allowfullscreen
  title="Interactive video"
></iframe>
```

**Script embed:**

```html
<div data-clickthrough-id="{publicId}" data-ct-plan="pro" style="aspect-ratio:16/9"></div>
<script src="https://app.example.com/embed.js" async></script>
```

The script embed fills each `[data-clickthrough-id]` element with an iframe. It forwards these
values into the player as personalization params:

- the host page's `ct_*` and `utm_*` query parameters, plus `vt` and `lang`;
- the element's `data-ct-*` attributes.

`data-autoplay` is also supported.

Framing is limited to the video's domain allowlist, through a per-video `frame-ancestors` CSP.

**Testing an embed:** `examples/embed/index.html` is a plain host page with both embed styles,
host-to-player commands and a live event log. Serve it from any origin and pass the video:

```bash
python3 -m http.server 8080 --directory examples/embed
# http://localhost:8080/?id=<publicId>&app=http://localhost:3000
```

The E2E spec `apps/web/e2e/embed-host.spec.ts` runs it from a separate origin on desktop and on
emulated phones.

**Small players:** below 520px wide, a question that pauses the video fills the player (6px
inset) and sits above the controls, so its options and buttons stay reachable in phone embeds.

### URL parameters

| Param          | Meaning                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------- |
| `vt`           | Personalized viewer-link token (identifies the viewer)                                        |
| `lang`         | UI locale (`en`, `es`, `fr`, `de`) and, when a translation exists, the content language       |
| `autoplay=1`   | Start muted autoplay where the browser allows it                                              |
| `t`            | Start at this many seconds, within the video's seek rules (used by "Switch to another video") |
| `utm_*`, other | Stored on the session and available to rules as `params.<k>`                                  |

## JavaScript API (script embed)

```js
const p = window.ClickThrough.get('{publicId}'); // or ClickThrough.get(element)
p.on('answer', (e) => console.log(e.interactionId, e.isCorrect));
p.on('complete', (e) => console.log('score', e.score));
p.play();
p.pause();
p.seek(42);
ClickThrough.scan(); // pick up elements added later
```

## postMessage API (iframe)

The player posts `{ source: 'clickthrough', event, data }` to its parent window.

| Event      | Data                                         |
| ---------- | -------------------------------------------- |
| `ready`    | `{ title, duration }`                        |
| `play`     | `{ t }`                                      |
| `pause`    | `{ t }`                                      |
| `answer`   | `{ interactionId, isCorrect, score }`        |
| `lead`     | `{ interactionId }` (form or gate submitted) |
| `click`    | `{ interactionId, action }`                  |
| `branch`   | `{ sceneId }` (scene entered)                |
| `complete` | `{ score }` (percent, or null when ungraded) |
| `error`    | `{ code }`                                   |

The parent can send commands: `{ source: 'clickthrough', command: 'play' | 'pause' | 'seek',
value? }`. The player only accepts commands from its direct parent window.

## Using the SDK directly

```ts
import { createPlayer } from '@clickthrough/player';

const player = createPlayer(document.getElementById('host')!, {
  apiBase: 'https://api.example.com',
  publicId: 'abc123',
  locale: 'fr',
  params: { plan: 'pro' },
  onEvent: (type, data) => {},
});
player.on('complete', console.log);
player.destroy();
```

`createPlayer` also accepts a ready-made `manifest` with `preview: true`. In that mode grading is
local and nothing is sent to the server; the editor preview works this way.

## What the player does

- **Runtime:** a pure, DOM-free state machine (`runtime.ts`). It handles:
  - element visibility (time window, scene, conditions);
  - blocking pauses and required interactions;
  - seek limits (disabled seeking, no skipping ahead, must-answer);
  - time rules;
  - branching on answers, actions and scene ends;
  - branch and chapter markers on the progress bar.
- **Event stream:** typed events (`packages/shared/src/events.ts`) are batched to
  `POST /v1/events`:
  - batches flush every 5 s or when the queue fills, with a heartbeat on each flush;
  - failed batches retry with exponential backoff;
  - events are buffered offline in `localStorage`;
  - pending events go out with `sendBeacon` when the page is hidden or closed.
- **Accessibility (WCAG 2.1 AA):**
  - Every control works from the keyboard. Shortcuts: space/k, ←/→, ↑/↓, m, f, c.
  - The progress bar is an ARIA slider.
  - Captions, a transcript panel with search, and chapters are available.
  - A polite live region announces state changes.
  - Blocking interactions are modal dialogs that trap focus.
  - The player respects `prefers-reduced-motion`.
- **Buttons:** 28 click actions, from "Continue playing" to menus, side panels, cards, clips,
  embedded pages, feedback, lead capture, sharing, copying text, switching videos (with a back
  stack) and server-side API requests. Buttons can set session variables, which text shows as
  `{{var.name}}` and conditions test. A button can hold the video at its hide time until it is
  clicked, spotlight itself, loop an attention effect, change after a click, show a tooltip and
  a progress-bar marker, and appear on desktop or mobile only. Phones and tablets are detected
  from `(hover: none) and (pointer: coarse)`.
- **i18n:** UI strings live in `i18n.ts`. Missing keys fall back to English. Text written by
  authors is always inserted as text, never as HTML.

## Translations and Genie

- If the video has a ready translation for `lang` (or the browser language), the manifest arrives
  with the translated interaction text and subtitle track.
- The language menu lists both UI locales and translations. Choosing a translated language
  fetches the overlay and re-renders the elements in place.
- When the author enables viewer questions, the control bar shows an **Ask about this video**
  button. It opens a side panel where the viewer can ask questions. Answers come from the
  transcript, with timestamp buttons that seek to the passage. The panel is keyboard accessible
  and announces answers through a polite live region.
