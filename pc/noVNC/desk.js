// PhoneBox Desktop View: noVNC's engine with a touch-first control bar.
//  - Connects only while the view is on screen; disconnects ~4 s after it leaves the screen or the phone/panel hides,
//    and reconnects when it comes back (every PhoneBox page stays loaded, so the frame itself has to stop the stream).
//  - The VNC password is never stored: noVNC asks for it, and it stays in this page's memory only (for reconnects).
//  - One-tap modifiers: tap Ctrl / Alt / Shift / Win and it applies to the next key (from this bar or the phone
//    keyboard); tap it again to lock it on, a third tap releases it. No two-finger chords needed.
//  - Keys stretch to fill the width; on narrow screens the row scrolls sideways.
//  - "More" opens a sheet: picture quality, Fit / 1:1, full screen (or "Big picture" inside PhoneBox, where full
//    screen is not allowed: it hides the key bar, and a ✕ brings it back), clipboard & settings, disconnect.
//  - Every message can be closed: the top bar shows a ✕, and noVNC's error card gets Close and Reload.
import UI from './app/ui.js';
import * as WebUtil from './app/webutil.js';

const PRESETS = {
    low: { label: 'Low data', quality: 2, compression: 9 },
    balanced: { label: 'Balanced', quality: 5, compression: 6 },
    sharp: { label: 'Sharp', quality: 8, compression: 2 },
};
const PAUSE_AFTER_MS = 4000;
const SETTLE_MS = 700;

const MODS = {
    ctrl: { label: 'Ctrl', sym: 0xffe3, code: 'ControlLeft' },
    alt: { label: 'Alt', sym: 0xffe9, code: 'AltLeft' },
    shift: { label: 'Shift', sym: 0xffe1, code: 'ShiftLeft' },
    win: { label: 'Win', sym: 0xffeb, code: 'MetaLeft' },
};
const KEYS = [
    { id: 'esc', label: 'Esc', sym: 0xff1b, code: 'Escape' },
    { id: 'tab', label: 'Tab', sym: 0xff09, code: 'Tab' },
    { id: 'left', label: '←', sym: 0xff51, code: 'ArrowLeft', aria: 'Left arrow' },
    { id: 'up', label: '↑', sym: 0xff52, code: 'ArrowUp', aria: 'Up arrow' },
    { id: 'down', label: '↓', sym: 0xff54, code: 'ArrowDown', aria: 'Down arrow' },
    { id: 'right', label: '→', sym: 0xff53, code: 'ArrowRight', aria: 'Right arrow' },
    { id: 'enter', label: 'Enter', sym: 0xff0d, code: 'Enter' },
    { id: 'bksp', label: '⌫', sym: 0xff08, code: 'Backspace', aria: 'Backspace' },
    { id: 'del', label: 'Del', sym: 0xffff, code: 'Delete' },
];

let wantConnected = false;   // the user is "in" the desktop: connect whenever the view is visible
let autoStarted = false;     // connect by itself only the first time the view is shown
let pausedByUs = false;
let pauseTimer = null;
let onScreen = false;
const modState = { ctrl: 0, alt: 0, shift: 0, win: 0 }; // 0 off, 1 next key only, 2 locked
const modBtn = {};

const isConnected = () => typeof UI.rfb !== 'undefined';
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

// ---------------------------------------------------------------- settings
function set(name, value) { WebUtil.writeSetting(name, value); UI.updateSetting(name); }

function applyPreset(key) {
    if (!PRESETS[key]) key = 'balanced';
    const p = PRESETS[key];
    set('quality', p.quality);
    set('compression', p.compression);
    WebUtil.writeSetting('pb_preset', key);
    UI.updateQuality();
    UI.updateCompression();
    for (const b of sheet.querySelectorAll('[data-preset]')) b.setAttribute('aria-pressed', String(b.dataset.preset === key));
}

function applyZoom(oneToOne) {
    set('resize', oneToOne ? 'off' : 'scale');
    set('view_clip', oneToOne);
    WebUtil.writeSetting('pb_zoom', oneToOne ? '1' : '0');
    UI.applyResizeMode();
    UI.updateViewClip();
    for (const b of sheet.querySelectorAll('[data-zoom]')) b.setAttribute('aria-pressed', String((b.dataset.zoom === '1') === oneToOne));
}

// ---------------------------------------------------------------- keys
function sendKey(sym, code, down) { if (isConnected()) UI.rfb.sendKey(sym, code, down); }

function paintMod(id) {
    const b = modBtn[id];
    b.classList.toggle('on', modState[id] === 1);
    b.classList.toggle('lock', modState[id] === 2);
    b.setAttribute('aria-pressed', String(modState[id] > 0));
}

function tapMod(id) {
    const m = MODS[id];
    const s = (modState[id] + 1) % 3;
    if (modState[id] === 0) sendKey(m.sym, m.code, true);
    if (s === 0) sendKey(m.sym, m.code, false);
    modState[id] = s;
    paintMod(id);
}

// one-shot modifiers end after the next key; locked ones stay
function releaseOneShot() {
    for (const id of Object.keys(MODS)) {
        if (modState[id] === 1) { sendKey(MODS[id].sym, MODS[id].code, false); modState[id] = 0; paintMod(id); }
    }
}
function releaseAll() {
    for (const id of Object.keys(MODS)) {
        if (modState[id]) { sendKey(MODS[id].sym, MODS[id].code, false); modState[id] = 0; paintMod(id); }
    }
}

function tapKey(k) {
    sendKey(k.sym, k.code, true);
    sendKey(k.sym, k.code, false);
    releaseOneShot();
}

// ---------------------------------------------------------------- connection
function connectNow() {
    if (isConnected()) return;
    UI.inhibitReconnect = false;
    UI.connect(null, UI.reconnectPassword === null ? undefined : UI.reconnectPassword);
}

function pause() {
    if (!isConnected()) return;
    releaseAll();
    pausedByUs = true;
    UI.disconnect();
}

function evaluate() {
    const shown = onScreen && !document.hidden;
    clearTimeout(pauseTimer);
    if (shown) {
        if (pausedByUs || (wantConnected && !isConnected())) {
            pausedByUs = false;
            connectNow();
        }
    } else if (isConnected()) {
        pauseTimer = setTimeout(pause, PAUSE_AFTER_MS);
    }
}

// ---------------------------------------------------------------- UI
const bar = el('div', 'pb-bar');
bar.setAttribute('role', 'toolbar');
bar.setAttribute('aria-label', 'Keys');
const state = el('div', 'pb-state');
const sheet = el('div', 'pb-sheet');
sheet.setAttribute('role', 'dialog');
sheet.setAttribute('aria-label', 'Desktop View options');
sheet.hidden = true;
const startCard = el('div', 'pb-start');

function noFocus(b) {
    // keep the phone keyboard open: buttons never take focus from noVNC's hidden text field
    b.addEventListener('pointerdown', (e) => e.preventDefault());
}

function button(label, cls, onTap, aria) {
    const b = el('button', 'pb-k' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    if (aria) b.setAttribute('aria-label', aria);
    noFocus(b);
    b.addEventListener('click', (e) => { e.preventDefault(); onTap(b); });
    return b;
}

function setState(text) { state.textContent = text; state.hidden = !text; }

function toggleSheet(open) {
    sheet.hidden = !(open ?? sheet.hidden);
    moreBtn.setAttribute('aria-expanded', String(!sheet.hidden));
    moreBtn.classList.toggle('on', !sheet.hidden);
}

let moreBtn;
function buildBar() {
    const g1 = el('div', 'pb-g');
    g1.append(button('⌨', 'pb-kbd', () => UI.toggleVirtualKeyboard(), 'Phone keyboard'));
    for (const id of Object.keys(MODS)) {
        const b = button(MODS[id].label, 'pb-mod', () => tapMod(id));
        b.setAttribute('aria-pressed', 'false');
        modBtn[id] = b;
        g1.append(b);
    }
    const g2 = el('div', 'pb-g');
    for (const k of KEYS) g2.append(button(k.label, k.id === 'enter' ? 'pb-wide' : '', () => tapKey(k), k.aria));
    const keys = el('div', 'pb-scroll');
    keys.append(g1, g2);
    const g3 = el('div', 'pb-g pb-end');
    moreBtn = button('More', 'pb-wide', () => toggleSheet(), 'More options');
    moreBtn.setAttribute('aria-expanded', 'false');
    g3.append(moreBtn);
    bar.append(keys, g3);
    // fade the right edge while more keys are hidden off to the side
    const fade = () => keys.classList.toggle('pb-ovf', keys.scrollLeft + keys.clientWidth < keys.scrollWidth - 4);
    keys.addEventListener('scroll', fade, { passive: true });
    window.addEventListener('resize', fade);
    setTimeout(fade, 0);
}

function row(title, ...controls) {
    const r = el('div', 'pb-row');
    r.append(el('div', 'pb-row-t', title));
    const c = el('div', 'pb-seg');
    c.append(...controls);
    r.append(c);
    return r;
}

function buildSheet() {
    const presets = Object.entries(PRESETS).map(([key, p]) => {
        const b = button(p.label, 'pb-s', () => applyPreset(key));
        b.dataset.preset = key;
        return b;
    });
    const zFit = button('Fit screen', 'pb-s', () => applyZoom(false));
    zFit.dataset.zoom = '0';
    const z11 = button('1:1, pan', 'pb-s', () => applyZoom(true));
    z11.dataset.zoom = '1';
    // Real full screen only where the page may use it. Inside PhoneBox's frame it may not (the browser refuses, and
    // noVNC turned that refusal into an error card that covered the screen), so there it hides the key bar instead.
    const full = button(canFullscreen() ? 'Full screen' : 'Big picture', 'pb-s', () => { toggleSheet(false); bigView(); });
    const panel = button('Clipboard & settings', 'pb-s', () => {
        toggleSheet(false);
        const open = document.body.classList.toggle('pb-more');
        if (open) UI.openControlbar(); else UI.closeControlbar();
    });
    const conn = button('Disconnect', 'pb-s pb-danger', () => {
        toggleSheet(false);
        if (isConnected()) { wantConnected = false; pausedByUs = false; releaseAll(); UI.disconnect(); }
        else { wantConnected = true; connectNow(); }
    });
    conn.dataset.conn = '1';
    const close = button('Close', 'pb-s', () => toggleSheet(false));
    sheet.append(
        row('Picture', ...presets),
        row('Zoom', zFit, z11),
        row('View', full, panel),
        row('Session', conn, close),
    );
}

function canFullscreen() {
    return document.fullscreenEnabled === true && typeof document.documentElement.requestFullscreen === 'function';
}

// "Big picture": the key bar goes away so the desktop gets the whole frame; the ✕ in the corner brings it back.
const exitBig = el('button', 'pb-exit', '✕');
exitBig.type = 'button';
exitBig.setAttribute('aria-label', 'Show the keys again');
exitBig.addEventListener('click', (e) => { e.preventDefault(); setBig(false); });
function setBig(on) {
    document.body.classList.toggle('pb-big', on);
    exitBig.hidden = !on;
}
function bigView() {
    if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return; }
    if (canFullscreen()) { document.documentElement.requestFullscreen().catch(() => setBig(true)); return; }
    setBig(!document.body.classList.contains('pb-big'));
}

// noVNC's last-resort error card has no way out: add Close and Reload, so it can never trap the screen.
function makeErrorCardClosable() {
    const card = document.getElementById('noVNC_fallback_error');
    const box = card?.firstElementChild;
    if (!box || box.querySelector('.pb-errbtns')) return;
    const close = button('Close', 'pb-s', () => {
        card.classList.remove('noVNC_open');
        document.getElementById('noVNC_fallback_errormsg')?.replaceChildren(); // so a later error can show again
        document.querySelectorAll('[tabindex="-1"]').forEach((e) => e.removeAttribute('tabindex'));
    });
    const reload = button('Reload', 'pb-s', () => location.reload());
    const row2 = el('div', 'pb-errbtns');
    row2.append(close, reload);
    box.append(row2);
}

function buildStart() {
    startCard.append(el('div', 'pb-start-t', 'Desktop View'));
    startCard.append(el('div', 'pb-start-s', 'Your PC over Tailscale'));
    const go = button('Connect', 'pb-go', () => { wantConnected = true; connectNow(); });
    startCard.append(go);
}

const style = el('style');
style.textContent = `
:root{--pb-bar:60px;--pb-bg:#0b1117;--pb-key:#16202b;--pb-key2:#22303f;--pb-line:#263444;--pb-text:#e6edf3;--pb-dim:#8b9bab;--pb-accent:#22d3ee;
  --pb-font:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
html,body{background:#05080b!important;overscroll-behavior:none}
#noVNC_container{height:calc(100% - var(--pb-bar))!important;background:#05080b!important;border-radius:0!important}
#noVNC_control_bar_anchor{display:none!important}
body.pb-more #noVNC_control_bar_anchor{display:flex!important}
#noVNC_status{font:600 13px/1.3 var(--pb-font)!important;background:var(--pb-bg)!important;color:var(--pb-text)!important;
  border-bottom:1px solid var(--pb-line);box-shadow:none!important;padding:10px 12px!important}
#noVNC_status::before{display:none!important}
#noVNC_status.noVNC_status_error{border-bottom:2px solid #f87171;color:#fecaca!important}
#noVNC_status.noVNC_status_warn{border-bottom:2px solid #fbbf24}
#noVNC_status.noVNC_status_normal{border-bottom:2px solid var(--pb-accent)}
/* noVNC hides its message bar when it is tapped: show that with a ✕ */
#noVNC_status{padding-right:44px!important;cursor:pointer;box-sizing:border-box}
#noVNC_status::after{content:"✕";position:absolute;right:0;top:0;bottom:0;width:44px;display:flex;align-items:center;
  justify-content:center;font:600 16px var(--pb-font);color:var(--pb-dim)}
/* full screen cannot work in PhoneBox's frame: hide noVNC's own button for it too */
:root.pb-nofs #noVNC_fullscreen_button{display:none!important}

/* big picture: no key bar, a small ✕ in the corner to bring it back */
body.pb-big{--pb-bar:0px}
body.pb-big .pb-bar,body.pb-big .pb-sheet{display:none!important}
.pb-exit{position:fixed;bottom:calc(8px + env(safe-area-inset-bottom));right:8px;z-index:170;width:44px;height:44px;min-width:0!important;padding:0!important;margin:0;border-radius:22px;border:1px solid var(--pb-line);
  background:#0b1117d9;color:var(--pb-text);font:600 18px/1 var(--pb-font);cursor:pointer;-webkit-tap-highlight-color:transparent}
.pb-exit[hidden]{display:none}

/* noVNC's error card: flat, with Close / Reload */
#noVNC_fallback_error>div{background:var(--pb-bg)!important;border:1px solid #f87171;box-shadow:none!important;font-family:var(--pb-font)}
.pb-errbtns{display:flex;gap:8px;margin-top:14px}
.pb-errbtns .pb-k.pb-s{height:44px;flex:1}

/* noVNC's own start screen and dialogs, restyled flat */
#noVNC_connect_dlg{display:none!important}
#noVNC_transition{background:#05080bcc!important;bottom:var(--pb-bar)!important;font-family:var(--pb-font)}
#noVNC_transition_text{font:600 16px/1.3 var(--pb-font)!important;color:var(--pb-dim)}
#noVNC_cancel_reconnect_button{margin-top:14px;min-height:44px;padding:0 22px;border-radius:8px;border:1px solid var(--pb-line);
  background:var(--pb-key);color:var(--pb-text);font:600 14px var(--pb-font)}
.noVNC_center .noVNC_panel,#noVNC_credentials_dlg{background:var(--pb-bg)!important;color:var(--pb-text)!important;
  border:1px solid var(--pb-line)!important;box-shadow:none!important;border-radius:12px!important;font-family:var(--pb-font);
  width:min(340px,calc(100vw - 32px));max-width:none!important;transform:none!important;transition:opacity .15s!important;padding:18px!important}
.noVNC_center .noVNC_panel .noVNC_heading{background:none!important;color:var(--pb-text)!important;padding:0 0 12px!important;
  font:700 17px var(--pb-font)!important;border:0!important}
.noVNC_center .noVNC_panel .noVNC_heading img{display:none}
#noVNC_credentials_dlg label{color:var(--pb-dim);font:500 13px var(--pb-font)}
#noVNC_credentials_dlg input[type=password],#noVNC_credentials_dlg input[type=text]{width:100%;box-sizing:border-box;min-height:46px;
  margin:6px 0 14px;padding:0 12px;border-radius:8px;border:1px solid var(--pb-line);background:#05080b;color:var(--pb-text);
  font:500 16px var(--pb-font);box-shadow:none;outline:none}
#noVNC_credentials_dlg input:focus{border-color:var(--pb-accent)}
#noVNC_credentials_dlg input[type=submit],.noVNC_center .noVNC_panel input[type=button],.noVNC_center .noVNC_panel button{width:100%;min-height:46px;border-radius:8px;
  border:1px solid var(--pb-accent);background:var(--pb-accent);color:#04161b;font:700 15px var(--pb-font);box-shadow:none;cursor:pointer}

/* start card (before the first connect) */
.pb-start{position:fixed;left:50%;top:calc((100% - var(--pb-bar)) / 2);transform:translate(-50%,-50%);z-index:40;
  width:min(320px,calc(100vw - 32px));box-sizing:border-box;padding:20px;border-radius:12px;background:var(--pb-bg);
  border:1px solid var(--pb-line);text-align:center;font-family:var(--pb-font)}
.pb-start-t{color:var(--pb-text);font:700 18px var(--pb-font)}
.pb-start-s{color:var(--pb-dim);font:500 13px var(--pb-font);margin:4px 0 16px}
:root.noVNC_connected .pb-start,:root.noVNC_connecting .pb-start,:root.noVNC_reconnecting .pb-start{display:none}
.pb-k.pb-go{width:100%;height:48px;background:var(--pb-accent);border-color:var(--pb-accent);color:#04161b;font-size:15px}

/* key bar */
.pb-bar{position:fixed;left:0;right:0;bottom:0;height:var(--pb-bar);z-index:150;display:flex;gap:10px;align-items:stretch;
  padding:7px 8px calc(7px + env(safe-area-inset-bottom));box-sizing:border-box;background:var(--pb-bg);border-top:1px solid var(--pb-line)}
.pb-scroll{flex:1 1 auto;min-width:0;display:flex;gap:10px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;
  -webkit-overflow-scrolling:touch;touch-action:pan-x}
.pb-scroll::-webkit-scrollbar{display:none}
.pb-scroll.pb-ovf{-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent)}
.pb-g{display:flex;gap:6px;flex:1 0 auto}
.pb-g.pb-end{flex:0 0 auto;padding-left:10px;border-left:1px solid var(--pb-line)}
.pb-scroll .pb-g+.pb-g{padding-left:10px;border-left:1px solid var(--pb-line)}
.pb-k{flex:1 0 auto;min-width:46px;height:100%;padding:0 10px;box-sizing:border-box;border-radius:8px;border:1px solid var(--pb-line);
  background:var(--pb-key);color:var(--pb-text);font:600 14px/1 var(--pb-font);white-space:nowrap;cursor:pointer;
  -webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none;touch-action:manipulation}
.pb-k.pb-wide{min-width:66px}
.pb-k.pb-kbd{font-size:19px}
.pb-k:active{background:var(--pb-key2)}
.pb-k.on{background:#0e3a44;border-color:var(--pb-accent);color:#cffafe}
.pb-k.lock{background:var(--pb-accent);border-color:var(--pb-accent);color:#04161b}

/* options sheet */
.pb-sheet{position:fixed;right:8px;bottom:calc(var(--pb-bar) + 8px);z-index:160;width:min(420px,calc(100vw - 16px));
  max-height:calc(100% - var(--pb-bar) - 16px);overflow-y:auto;box-sizing:border-box;padding:12px;border-radius:12px;
  background:var(--pb-bg);border:1px solid var(--pb-line);display:flex;flex-direction:column;gap:10px}
.pb-sheet[hidden]{display:none}
.pb-row{display:flex;align-items:center;gap:10px}
.pb-row-t{flex:0 0 64px;color:var(--pb-dim);font:600 12px var(--pb-font);text-transform:uppercase;letter-spacing:.04em}
.pb-seg{display:flex;gap:6px;flex:1;min-width:0}
.pb-k.pb-s{flex:1 1 0;min-width:0;height:44px;padding:0 8px;font-size:13px;overflow:hidden;text-overflow:ellipsis}
.pb-k.pb-s[aria-pressed=true]{background:#0e3a44;border-color:var(--pb-accent);color:#cffafe}
.pb-k.pb-danger{color:#fca5a5}

.pb-state{position:fixed;left:50%;top:10px;transform:translateX(-50%);z-index:150;padding:7px 12px;border-radius:8px;
  background:var(--pb-bg);border:1px solid var(--pb-line);color:var(--pb-dim);font:600 13px/1.2 var(--pb-font);white-space:nowrap}
.pb-state[hidden]{display:none}

@media (max-height:320px){:root{--pb-bar:50px}.pb-k{min-width:40px;font-size:13px;padding:0 8px}.pb-k.pb-wide{min-width:56px}
  .pb-k.pb-s{height:38px}.pb-sheet{gap:6px;padding:8px}
  .noVNC_center .noVNC_panel,#noVNC_credentials_dlg{padding:12px!important}
  .noVNC_center .noVNC_panel .noVNC_heading{padding:0 0 6px!important;font-size:15px!important}
  #noVNC_credentials_dlg input[type=password],#noVNC_credentials_dlg input[type=text]{min-height:40px;margin:4px 0 8px}
  #noVNC_credentials_dlg input[type=submit]{min-height:40px}}
@media (max-width:420px){.pb-row{flex-direction:column;align-items:stretch;gap:4px}.pb-row-t{flex:none}}`;

function refreshState() {
    const html = document.documentElement;
    const connected = isConnected() && UI.connected;
    const creds = document.getElementById('noVNC_credentials_dlg')?.classList.contains('noVNC_open');
    if (connected || creds) setState('');
    else if (pausedByUs) setState('Paused while off screen');
    else if (html.classList.contains('noVNC_reconnecting')) setState('Reconnecting…');
    else if (html.classList.contains('noVNC_connecting')) setState('Connecting…');
    else setState('');
    const c = sheet.querySelector('[data-conn]');
    if (c) { c.textContent = isConnected() ? 'Disconnect' : 'Connect'; c.classList.toggle('pb-danger', isConnected()); }
}

function start() {
    document.head.append(style);
    buildBar();
    buildSheet();
    buildStart();
    exitBig.hidden = true;
    document.body.append(startCard, bar, sheet, state, exitBig);
    document.documentElement.classList.toggle('pb-nofs', !canFullscreen());
    makeErrorCardClosable();
    applyPreset(WebUtil.readSetting('pb_preset', 'balanced'));
    applyZoom(WebUtil.readSetting('pb_zoom', '0') === '1');

    // noVNC warns about plain http on every load; here the traffic runs inside Tailscale's encrypted tunnel
    const showStatus = UI.showStatus.bind(UI);
    UI.showStatus = (text, ...rest) => { if (/HTTPS/i.test(String(text))) return; showStatus(text, ...rest); };
    if (/HTTPS/i.test(document.getElementById('noVNC_status')?.textContent || '')) UI.hideStatus();

    // the user's own Disconnect in noVNC's panel stops the auto-reconnect
    document.getElementById('noVNC_disconnect_button')?.addEventListener('click', () => { wantConnected = false; pausedByUs = false; releaseAll(); });

    // a key typed on the phone keyboard ends one-shot modifiers (after noVNC has sent it)
    const input = document.getElementById('noVNC_keyboardinput');
    input?.addEventListener('input', () => setTimeout(releaseOneShot, 60));
    input?.addEventListener('keydown', (e) => { if (!/^(Control|Alt|Shift|Meta)/.test(e.key)) setTimeout(releaseOneShot, 60); });

    // tapping the desktop closes the options sheet
    document.getElementById('noVNC_container')?.addEventListener('pointerdown', () => { if (!sheet.hidden) toggleSheet(false); }, true);

    setInterval(refreshState, 500);
    refreshState();

    // On screen = at least a quarter of the view inside the phone's screen for SETTLE_MS (swiping past the page does
    // not connect). Note: an IntersectionObserver ignores opacity/visibility, so this view must live on a normal
    // PhoneBox page (pages off to the side are truly off screen), not a sub page (hidden ones lie over page 1).
    const target = document.getElementById('noVNC_container') || document.body;
    let settle = null;
    new IntersectionObserver((entries) => {
        const e = entries[entries.length - 1];
        const now = e.isIntersecting && e.intersectionRatio >= 0.25;
        clearTimeout(settle);
        if (!now) { onScreen = false; evaluate(); return; }
        settle = setTimeout(() => {
            onScreen = true;
            if (!autoStarted) { autoStarted = true; wantConnected = true; }
            evaluate();
        }, SETTLE_MS);
    }, { threshold: [0, 0.25, 0.5, 1] }).observe(target);
    document.addEventListener('visibilitychange', evaluate);
    window.addEventListener('pagehide', releaseAll);

    // test hook (read-only state for checks; no credentials)
    window.pbDesk = { get connected() { return isConnected(); }, get paused() { return pausedByUs; }, get onScreen() { return onScreen; } };
}

// UI.start() runs after two small fetches in desk.html; wait for its controls to exist.
(function waitForUi(tries) {
    if (document.getElementById('noVNC_connect_button') && document.getElementById('noVNC_setting_quality')) start();
    else if (tries < 200) setTimeout(() => waitForUi(tries + 1), 50);
})(0);
