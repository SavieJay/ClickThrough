/** Base player CSS. Every rule is scoped under .ct-player; theme values come in as CSS variables. */
export const PLAYER_CSS = `
.ct-player{--ct-primary:#4f46e5;--ct-text:#111827;--ct-bg:#fff;--ct-radius:10px;--ct-font:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
position:relative;width:100%;height:100%;min-height:180px;background:#000;color:#fff;font-family:var(--ct-font);font-size:15px;line-height:1.4;overflow:hidden;outline:none;container-type:inline-size;-webkit-tap-highlight-color:transparent}
.ct-player *,.ct-player *::before,.ct-player *::after{box-sizing:border-box}
.ct-player :focus-visible{outline:3px solid #fbbf24;outline-offset:2px}
.ct-sr{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.ct-media{position:absolute;inset:0}
.ct-media iframe,.ct-media video{width:100%;height:100%;border:0;display:block}
.ct-stage{position:absolute;inset:0;pointer-events:none}
.ct-player.ct-asking .ct-stage{z-index:21}
.ct-el{position:absolute;pointer-events:auto;overflow:visible}
.ct-el.ct-anim{animation-duration:var(--ct-dur,250ms);animation-fill-mode:both;animation-timing-function:ease-out}
.ct-anim-fade{animation-name:ct-fade}.ct-anim-zoom{animation-name:ct-zoom}
.ct-anim-slide-up{animation-name:ct-up}.ct-anim-slide-down{animation-name:ct-down}.ct-anim-slide-left{animation-name:ct-left}.ct-anim-slide-right{animation-name:ct-right}
@keyframes ct-fade{from{opacity:0}}@keyframes ct-zoom{from{opacity:0;transform:scale(.9)}}
@keyframes ct-up{from{opacity:0;transform:translateY(12px)}}@keyframes ct-down{from{opacity:0;transform:translateY(-12px)}}
@keyframes ct-left{from{opacity:0;transform:translateX(12px)}}@keyframes ct-right{from{opacity:0;transform:translateX(-12px)}}
@media (prefers-reduced-motion:reduce){.ct-player *{animation:none!important;transition:none!important}}
.ct-card{width:100%;height:100%;overflow:auto;background:var(--ct-bg);color:var(--ct-text);border-radius:var(--ct-radius);padding:14px 16px;box-shadow:0 10px 30px rgba(0,0,0,.35);display:flex;flex-direction:column;gap:10px}
.ct-card h2,.ct-card legend{font-size:1.05em;font-weight:650;margin:0;padding:0}
.ct-card fieldset{border:0;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;min-width:0}
.ct-opt{display:flex;align-items:center;gap:10px;padding:8px 10px;border:1.5px solid rgba(0,0,0,.18);border-radius:calc(var(--ct-radius) * .7);cursor:pointer;background:rgba(255,255,255,.6)}
.ct-opt:has(input:checked){border-color:var(--ct-primary);background:color-mix(in srgb,var(--ct-primary) 10%,#fff)}
.ct-opt.ct-right{border-color:#059669;background:#ecfdf5}.ct-opt.ct-wrong{border-color:#dc2626;background:#fef2f2}
.ct-opt input{accent-color:var(--ct-primary);width:18px;height:18px;margin:0}
.ct-field{display:flex;flex-direction:column;gap:4px;font-size:.92em}
.ct-field input:not([type=checkbox]),.ct-field select,.ct-field textarea,.ct-input{font:inherit;color:#111827;background:#fff;border:1.5px solid #9ca3af;border-radius:calc(var(--ct-radius) * .6);padding:7px 9px;width:100%}
.ct-check{display:flex;gap:8px;align-items:flex-start;font-size:.9em}
.ct-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.ct-btn{font:inherit;font-weight:600;border:0;border-radius:calc(var(--ct-radius) * .7);padding:8px 14px;cursor:pointer;background:var(--ct-primary);color:#fff;min-height:36px}
.ct-btn[disabled]{opacity:.55;cursor:not-allowed}
.ct-btn.ct-ghost{background:transparent;color:inherit;border:1.5px solid currentColor}
.ct-feedback{font-size:.92em;padding:8px 10px;border-radius:8px;background:#f3f4f6;color:#111827}
.ct-feedback.ct-ok{background:#ecfdf5;color:#065f46}.ct-feedback.ct-bad{background:#fef2f2;color:#991b1b}
.ct-error{color:#b91c1c;font-size:.9em}
.ct-scale{display:flex;flex-wrap:wrap;gap:6px}
.ct-scale label{min-width:38px;text-align:center;padding:6px 0;border:1.5px solid #9ca3af;border-radius:8px;cursor:pointer;position:relative}
.ct-scale label:has(input:checked){background:var(--ct-primary);border-color:var(--ct-primary);color:#fff}
.ct-scale input{position:absolute;opacity:0;inset:0;cursor:pointer}
.ct-scale-labels{display:flex;justify-content:space-between;font-size:.8em;opacity:.75}
.ct-button-el{width:100%;height:100%;font:inherit;font-weight:600;border:0;cursor:pointer;background:var(--ct-primary);color:#fff;border-radius:var(--ct-radius);padding:6px 12px;display:flex;align-items:center;justify-content:center;text-align:center}
.ct-hotspot{width:100%;height:100%;border:0;background:transparent;cursor:pointer;border-radius:12px;padding:0}
.ct-hotspot.ct-pulse{box-shadow:0 0 0 3px rgba(255,255,255,.9);animation:ct-pulse 1.6s infinite}
.ct-hotspot.ct-outline{border:3px solid rgba(255,255,255,.9)}
@keyframes ct-pulse{0%{box-shadow:0 0 0 0 rgba(255,255,255,.9)}70%{box-shadow:0 0 0 14px rgba(255,255,255,0)}100%{box-shadow:0 0 0 0 rgba(255,255,255,0)}}
.ct-text{width:100%;height:100%;white-space:pre-wrap;overflow:hidden;text-shadow:0 1px 3px rgba(0,0,0,.7)}
.ct-img{width:100%;height:100%;object-fit:contain;display:block}
.ct-shape{width:100%;height:100%;border:3px solid #fff}
.ct-shape-ellipse{border-radius:50%}
.ct-media-el{width:100%;height:100%;background:#000;border-radius:var(--ct-radius)}
.ct-canvas{width:100%;flex:1;min-height:120px;background:#fff;border:1.5px solid #9ca3af;border-radius:8px;touch-action:none;cursor:crosshair}
.ct-calendar{width:100%;flex:1;min-height:200px;border:0;border-radius:8px;background:#fff}
.ct-controls{position:absolute;left:0;right:0;bottom:0;padding:22px 10px 6px;background:linear-gradient(transparent,rgba(0,0,0,.75));display:flex;flex-direction:column;gap:4px;transition:opacity .2s;z-index:20}
.ct-player.ct-idle .ct-controls{opacity:0}
.ct-player.ct-idle{cursor:none}
.ct-bar{display:flex;align-items:center;gap:4px}
.ct-ctl{background:transparent;border:0;color:#fff;width:38px;height:38px;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;cursor:pointer;padding:0}
.ct-ctl:hover{background:rgba(255,255,255,.15)}
.ct-time{font-variant-numeric:tabular-nums;font-size:.85em;padding:0 6px;white-space:nowrap}
.ct-spacer{flex:1}
.ct-progress{position:relative;height:18px;cursor:pointer;touch-action:none;display:flex;align-items:center}
.ct-track{position:relative;width:100%;height:5px;background:rgba(255,255,255,.3);border-radius:3px}
.ct-fill{position:absolute;left:0;top:0;bottom:0;background:var(--ct-primary);border-radius:3px}
.ct-buffer{position:absolute;left:0;top:0;bottom:0;background:rgba(255,255,255,.35);border-radius:3px}
.ct-thumb{position:absolute;top:50%;width:13px;height:13px;margin:-6.5px 0 0 -6.5px;border-radius:50%;background:#fff;box-shadow:0 0 0 2px var(--ct-primary)}
.ct-mark{position:absolute;top:-2px;width:3px;height:9px;background:#fbbf24;border-radius:1px;transform:translateX(-50%)}
.ct-mark.ct-chap{background:rgba(255,255,255,.85);width:2px}
.ct-menu{position:absolute;bottom:56px;right:10px;background:rgba(17,24,39,.96);border-radius:10px;padding:6px;min-width:160px;max-height:60%;overflow:auto;z-index:30;display:flex;flex-direction:column}
.ct-menu button{background:transparent;border:0;color:#fff;font:inherit;text-align:left;padding:7px 10px;border-radius:6px;cursor:pointer}
.ct-menu button[aria-checked=true]{font-weight:700;background:rgba(255,255,255,.12)}
.ct-menu button:hover{background:rgba(255,255,255,.15)}
.ct-panel{position:absolute;top:0;right:0;bottom:0;width:min(340px,80%);background:rgba(17,24,39,.97);z-index:25;display:flex;flex-direction:column;padding:10px;gap:8px}
.ct-panel ol{list-style:none;margin:0;padding:0;overflow:auto;flex:1}
.ct-panel li button{background:transparent;border:0;color:#e5e7eb;text-align:left;font:inherit;padding:6px;border-radius:6px;cursor:pointer;width:100%;display:flex;gap:8px}
.ct-panel li button[aria-current=true]{background:rgba(255,255,255,.12);color:#fff}
.ct-panel li .ct-time{opacity:.7;padding:0;min-width:42px}
.ct-ask-log{flex:1;overflow:auto;display:flex;flex-direction:column;gap:8px;font-size:14px}
.ct-ask-q{align-self:flex-end;background:var(--ct-primary);color:#fff;padding:6px 10px;border-radius:12px 12px 2px 12px;margin:0;max-width:85%}
.ct-ask-a{background:rgba(255,255,255,.1);color:#f3f4f6;padding:6px 10px;border-radius:12px 12px 12px 2px;margin:0;max-width:90%}
.ct-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
.ct-chip{background:rgba(255,255,255,.15);color:#fff;border:0;border-radius:999px;padding:2px 8px;font:inherit;font-size:12px;cursor:pointer}
.ct-chip:focus-visible{outline:2px solid #fff;outline-offset:2px}
.ct-ask-form{display:flex;gap:6px}
.ct-ask-form .ct-input{flex:1}
.ct-panel-head{display:flex;align-items:center;justify-content:space-between;font-weight:600}
.ct-screen{position:absolute;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.82);padding:16px}
.ct-screen .ct-card{width:min(440px,100%);height:auto;max-height:100%}
.ct-banner{position:absolute;left:10px;right:10px;top:10px;z-index:35;background:var(--ct-bg);color:var(--ct-text);border-radius:var(--ct-radius);padding:10px 12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:.9em}
.ct-modal{position:absolute;inset:8%;z-index:38}
.ct-logo{position:absolute;max-width:18%;max-height:14%;z-index:15;pointer-events:none}
.ct-logo.top-left{top:10px;left:10px}.ct-logo.top-right{top:10px;right:10px}.ct-logo.bottom-left{bottom:64px;left:10px}.ct-logo.bottom-right{bottom:64px;right:10px}
.ct-brand{position:absolute;top:8px;left:10px;font-size:11px;opacity:.75;z-index:15;color:#fff;text-decoration:none}
.ct-big-play{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:76px;height:76px;border-radius:50%;border:0;background:var(--ct-primary);color:#fff;cursor:pointer;z-index:18;display:flex;align-items:center;justify-content:center}
.ct-big-play svg{width:36px;height:36px}
@container (max-width:520px){.ct-player{font-size:13px}.ct-hide-sm{display:none!important}.ct-card{padding:10px 12px}.ct-el.ct-blocking{left:6px!important;top:6px!important;right:6px;bottom:6px;width:auto!important;height:auto!important}}
`;
