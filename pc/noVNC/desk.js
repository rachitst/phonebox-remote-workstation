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
//  - A drawer on the left edge (the › tab) holds the window shortcuts (Switch, Task view, Show desktop, snaps,
//    virtual desktops, copy/paste/undo, clip history: sent over VNC), the Touch / Joystick switch, Reconnect,
//    Reload page, Clipboard and Hide/Show keys, the joystick's speed and the phone's pages (‹ Previous / Next ›,
//    turned by desk_server.py on the PC through the PhoneBox agent), so the desktop gets the whole frame.
//  - Touch: tap and drag on the picture as before. Joystick: the picture ignores fingers; a stick moves the PC's
//    pointer (slow near the middle, fast at the edge) and buttons beside it click, double-click, right-click, hold
//    the left button for dragging or selecting, and scroll. The choice is remembered on the phone.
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
    releaseButtons();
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

// ---------------------------------------------------------------- drawer: shortcuts, mode, connection
const KS = {
    tab: { sym: 0xff09, code: 'Tab' }, d: { sym: 0x64, code: 'KeyD' }, up: { sym: 0xff52, code: 'ArrowUp' },
    left: { sym: 0xff51, code: 'ArrowLeft' }, right: { sym: 0xff53, code: 'ArrowRight' },
    c: { sym: 0x63, code: 'KeyC' }, v: { sym: 0x76, code: 'KeyV' }, z: { sym: 0x7a, code: 'KeyZ' },
};
// the same keys as the PhoneBox buttons that used to sit beside the picture
const SHORTCUTS = [
    ['Windows', [['Switch', ['alt'], 'tab'], ['Task view', ['win'], 'tab'], ['Show desktop', ['win'], 'd'],
        ['Maximize', ['win'], 'up'], ['Snap ◀', ['win'], 'left'], ['Snap ▶', ['win'], 'right'],
        ['Desk ◀', ['win', 'ctrl'], 'left'], ['Desk ▶', ['win', 'ctrl'], 'right']]],
    ['Edit', [['Copy', ['ctrl'], 'c'], ['Paste', ['ctrl'], 'v'], ['Undo', ['ctrl'], 'z'], ['Clip history', ['win'], 'v']]],
];

const toastEl = el('div', 'pb-toast');
toastEl.hidden = true;
let toastTimer = null;
function toast(text) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 1800);
}
const live = () => isConnected() && UI.connected;

function combo(mods, key) {
    if (!live()) { toast('Not connected'); return; }
    const press = mods.filter((m) => !modState[m]); // a modifier already held on the key bar stays as it is
    for (const m of press) sendKey(MODS[m].sym, MODS[m].code, true);
    sendKey(KS[key].sym, KS[key].code, true);
    sendKey(KS[key].sym, KS[key].code, false);
    for (const m of press.slice().reverse()) sendKey(MODS[m].sym, MODS[m].code, false);
    releaseOneShot();
}

function reconnect() {
    wantConnected = true;
    pausedByUs = false;
    if (!isConnected()) { connectNow(); return; }
    releaseAll();
    releaseButtons();
    UI.disconnect();
    let tries = 0;
    (function again() {
        if (!isConnected()) connectNow();
        else if (++tries < 30) setTimeout(again, 100);
    })();
}

const drawer = el('div', 'pb-drawer');
drawer.setAttribute('role', 'dialog');
drawer.setAttribute('aria-label', 'Desktop shortcuts');
const handle = el('button', 'pb-handle', '›');
handle.type = 'button';
handle.setAttribute('aria-label', 'Open shortcuts');
handle.setAttribute('aria-expanded', 'false');
noFocus(handle);
const drawerState = el('div', 'pb-dstate');
let modeBtns = {};
let keysToggle;
let speedBtns = {};

function setDrawer(open) {
    drawer.classList.toggle('open', open);
    document.body.classList.toggle('pb-drawer-open', open);
    handle.setAttribute('aria-expanded', String(open));
    if (open) { toggleSheet(false); paintDrawer(); }
}
handle.addEventListener('click', (e) => { e.preventDefault(); setDrawer(!drawer.classList.contains('open')); });

function paintDrawer() {
    drawerState.textContent = live() ? 'Connected' : (document.documentElement.classList.contains('noVNC_connecting')
        || document.documentElement.classList.contains('noVNC_reconnecting') ? 'Connecting…' : 'Not connected');
    drawerState.classList.toggle('ok', live());
    for (const [m, b] of Object.entries(modeBtns)) b.setAttribute('aria-pressed', String(m === mode));
    for (const [k, b] of Object.entries(speedBtns)) b.setAttribute('aria-pressed', String(k === speedKey));
    if (keysToggle) keysToggle.textContent = document.body.classList.contains('pb-big') ? 'Show keys' : 'Hide keys';
}

function section(title, cls, ...controls) {
    const s = el('div', 'pb-dsec');
    s.append(el('div', 'pb-dsec-t', title));
    const g = el('div', 'pb-dgrid' + (cls ? ' ' + cls : ''));
    g.append(...controls);
    s.append(g);
    return s;
}

function buildDrawer() {
    const top = el('div', 'pb-dtop');
    const close = button('✕', 'pb-dclose', () => setDrawer(false), 'Close shortcuts');
    top.append(drawerState, close);
    modeBtns = {
        touch: button('Touch', 'pb-s', () => setMode('touch')),
        pad: button('Joystick', 'pb-s', () => setMode('pad')),
    };
    drawer.append(top, section('Control', 'pb-two', modeBtns.touch, modeBtns.pad));
    for (const [title, items] of SHORTCUTS) {
        drawer.append(section(title, 'pb-two', ...items.map(([label, mods, key]) => button(label, 'pb-s', () => combo(mods, key)))));
    }
    keysToggle = button('Hide keys', 'pb-s', () => { setBig(!document.body.classList.contains('pb-big')); paintDrawer(); });
    speedBtns = Object.fromEntries(Object.entries(SPEEDS).map(([k, v]) => [k, button(v.label, 'pb-s', () => setSpeed(k))]));
    drawer.append(section('Joystick speed', 'pb-three', ...Object.values(speedBtns)));
    drawer.append(section('Pages', 'pb-two',
        button('‹ Previous', 'pb-s', () => stepPage('prev')),
        button('Next ›', 'pb-s', () => stepPage('next'))));
    const clip = button('Clipboard', 'pb-s', () => {
        setDrawer(false);
        document.body.classList.add('pb-more');
        UI.openControlbar();
        UI.openClipboardPanel();
    });
    drawer.append(section('Connection', 'pb-two',
        button('Reconnect', 'pb-s', () => { reconnect(); toast('Reconnecting…'); }),
        button('Reload page', 'pb-s', () => location.reload()),
        clip, keysToggle));
}

// ---------------------------------------------------------------- joystick mode
const DEAD = 0.12;
const REACH = 50; // px from the stick's middle to full tilt
// pointer speed in screen widths per second at full tilt, and the creep just past the dead zone (px per second);
// the curve is steep, so most of the stick is slow and only the rim is fast
const SPEEDS = {
    slow: { label: 'Slow', top: 0.2, creep: 10 },
    normal: { label: 'Normal', top: 0.4, creep: 18 },
    fast: { label: 'Fast', top: 0.75, creep: 35 },
};
const CURVE = 2.6;
let speedKey = 'normal';
function setSpeed(k) {
    speedKey = SPEEDS[k] ? k : 'normal';
    WebUtil.writeSetting('pb_speed', speedKey);
    paintDrawer();
}
// PhoneBox's pages, turned by the desktop server on the PC (it asks the PhoneBox agent there)
function stepPage(dir) {
    fetch('pb/page/' + dir, { method: 'POST', headers: { 'X-PhoneBox-Desk': '1' }, cache: 'no-store' })
        .then((r) => { if (!r.ok) toast('PhoneBox did not answer'); })
        .catch(() => toast('PC not reachable'));
}
let mode = 'touch';
const cur = { x: -1, y: -1 }; // the pointer, in the picture's own (CSS pixel) coordinates
let holding = false;
let lean = null, leanId = null, spin = 0, lastT = 0;

const pad = el('div', 'pb-pad');
pad.setAttribute('role', 'group');
pad.setAttribute('aria-label', 'Joystick');
const stick = el('div', 'pb-stick');
const knob = el('div', 'pb-knob');
stick.append(knob);
const aim = el('div', 'pb-aim');
aim.hidden = true;
let holdBtn;

const canvas = () => UI.rfb?._canvas;

function placeAim() {
    const c = canvas();
    if (mode !== 'pad' || !live() || !c || cur.x < 0) { aim.hidden = true; return; }
    const r = c.getBoundingClientRect();
    aim.style.transform = `translate(${r.left + cur.x}px, ${r.top + cur.y}px)`;
    aim.hidden = false;
}

function moveTo(x, y) {
    const c = canvas();
    if (!c || !live()) return;
    const r = c.getBoundingClientRect();
    if (!r.width || !r.height) return;
    cur.x = Math.max(0, Math.min(r.width - 1, x));
    cur.y = Math.max(0, Math.min(r.height - 1, y));
    UI.rfb._handleMouseMove(cur.x, cur.y);
    UI.rfb._cursor?.move(r.left + cur.x, r.top + cur.y);
    placeAim();
}

function ensureCursor() {
    const c = canvas();
    if (!c) return false;
    const r = c.getBoundingClientRect();
    if (cur.x < 0 || cur.x >= r.width || cur.y >= r.height) { cur.x = r.width / 2; cur.y = r.height / 2; }
    return true;
}

// a 16 ms timer, not animation frames: it keeps going whatever the frame's visibility says
function roll() {
    const t = performance.now();
    const dt = Math.min(0.05, (t - lastT) / 1000);
    lastT = t;
    if (!lean) { spin = 0; return; }
    const d = Math.hypot(lean.x, lean.y);
    const c = canvas();
    if (d > DEAD && c) {
        const w = c.getBoundingClientRect().width;
        const sp = SPEEDS[speedKey];
        const t = Math.min(1, (d - DEAD) / (1 - DEAD));
        const speed = sp.creep + Math.max(0, w * sp.top - sp.creep) * t ** CURVE; // px per second
        moveTo(cur.x + (lean.x / d) * speed * dt, cur.y + (lean.y / d) * speed * dt);
    }
    spin = setTimeout(roll, 16);
}

function tilt(e) {
    const r = stick.getBoundingClientRect();
    let x = (e.clientX - r.left - r.width / 2) / REACH, y = (e.clientY - r.top - r.height / 2) / REACH;
    const d = Math.hypot(x, y);
    if (d > 1) { x /= d; y /= d; }
    lean = { x, y };
    knob.style.transform = `translate(${x * REACH}px, ${y * REACH}px)`;
}
function letGo(e) {
    if (e && e.pointerId !== leanId) return;
    lean = null;
    leanId = null;
    knob.style.transform = '';
}
stick.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (!live()) { toast('Not connected'); return; }
    ensureCursor();
    leanId = e.pointerId;
    try { stick.setPointerCapture(e.pointerId); } catch (_) {}
    tilt(e);
    if (!spin) { lastT = performance.now(); spin = setTimeout(roll, 16); }
});
stick.addEventListener('pointermove', (e) => { if (e.pointerId === leanId) tilt(e); });
stick.addEventListener('pointerup', letGo);
stick.addEventListener('pointercancel', letGo);

function mouse(mask) {
    if (!live() || !ensureCursor()) { toast('Not connected'); return false; }
    UI.rfb._handleMouseButton(cur.x, cur.y, mask);
    return true;
}
function click(bit) { if (mouse((holding ? 1 : 0) | bit)) mouse(holding ? 1 : 0); }
function setHold(on) {
    if (holding === on) return;
    holding = on;
    holdBtn?.setAttribute('aria-pressed', String(on));
    holdBtn?.classList.toggle('on', on);
    if (live()) mouse(on ? 1 : 0);
}
function releaseButtons() { if (holding) setHold(false); }

function padButton(label, aria, onTap, repeat) {
    const b = button(label, 'pb-pbtn', repeat ? () => {} : onTap, aria);
    if (repeat) {
        let timer = null;
        const stop = () => { clearInterval(timer); timer = null; };
        b.addEventListener('pointerdown', () => { onTap(); stop(); timer = setInterval(onTap, 140); });
        for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(ev, stop);
    }
    return b;
}

function buildPad() {
    const btns = el('div', 'pb-pbtns');
    holdBtn = padButton('Hold', 'Hold the left button (drag or select)', () => setHold(!holding));
    holdBtn.setAttribute('aria-pressed', 'false');
    btns.append(
        padButton('Click', 'Left click', () => { if (holding) setHold(false); else click(1); }),
        padButton('Right', 'Right click', () => click(4)),
        padButton('Double', 'Double click', () => { click(1); setTimeout(() => click(1), 70); }),
        holdBtn,
        padButton('▲', 'Scroll up', () => click(8), true),
        padButton('▼', 'Scroll down', () => click(16), true),
    );
    pad.append(btns, stick);
}

// In joystick mode the picture takes no fingers: everything stops at the frame before noVNC sees it.
const BLOCK = ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'mousedown', 'mouseup', 'mousemove', 'click',
    'dblclick', 'contextmenu', 'wheel', 'pointerdown', 'pointermove', 'pointerup', 'gesturestart'];
function blockPicture(e) {
    if (mode !== 'pad' || e.target?.id === 'noVNC_keyboardinput') return;
    e.stopPropagation();
    if (e.cancelable && e.type !== 'pointerdown' && e.type !== 'pointermove' && e.type !== 'pointerup') e.preventDefault();
}

function setMode(m) {
    mode = m === 'pad' ? 'pad' : 'touch';
    WebUtil.writeSetting('pb_mode', mode);
    document.body.classList.toggle('pb-joy', mode === 'pad');
    if (mode !== 'pad') { letGo(); releaseButtons(); }
    else ensureCursor();
    placeAim();
    paintDrawer();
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
.pb-exit{position:fixed;top:8px;right:8px;z-index:170;width:44px;height:44px;min-width:0!important;padding:0!important;margin:0;border-radius:22px;border:1px solid var(--pb-line);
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

.pb-dgrid.pb-three{grid-template-columns:1fr 1fr 1fr}
.pb-dgrid.pb-three .pb-k.pb-s[aria-pressed=true],.pb-dgrid.pb-two .pb-k.pb-s[aria-pressed=true]{background:#0e3a44;border-color:var(--pb-accent);color:#cffafe}

/* drawer */
.pb-handle{position:fixed;left:0;top:calc((100% - var(--pb-bar)) / 2);transform:translateY(-50%);z-index:155;width:26px;height:64px;
  min-width:0!important;padding:0!important;margin:0;border:1px solid var(--pb-line);border-left:0;border-radius:0 12px 12px 0;
  background:#0b1117cc;color:var(--pb-text);font:700 20px/1 var(--pb-font);cursor:pointer;-webkit-tap-highlight-color:transparent}
body.pb-drawer-open .pb-handle{display:none}
.pb-drawer{position:fixed;left:0;top:0;bottom:var(--pb-bar);z-index:165;width:min(300px,82vw);box-sizing:border-box;overflow-y:auto;
  padding:10px;background:var(--pb-bg);border-right:1px solid var(--pb-line);transform:translateX(-102%);visibility:hidden;
  transition:transform .18s ease,visibility 0s linear .18s;overscroll-behavior:contain;font-family:var(--pb-font);
  scrollbar-width:thin;scrollbar-color:#334155 transparent}
.pb-drawer::-webkit-scrollbar{width:4px}.pb-drawer::-webkit-scrollbar-thumb{background:#334155;border-radius:2px}
.pb-drawer.open{transform:none;visibility:visible;transition:transform .18s ease}
.pb-dtop{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.pb-dstate{flex:1;color:var(--pb-dim);font:600 13px var(--pb-font)}
.pb-dstate::before{content:"";display:inline-block;width:8px;height:8px;border-radius:4px;margin-right:7px;background:#f87171;vertical-align:1px}
.pb-dstate.ok::before{background:#34d399}
.pb-k.pb-dclose{flex:0 0 40px;min-width:40px;height:40px;padding:0}
.pb-dsec{margin-top:10px}
.pb-dsec-t{color:var(--pb-dim);font:600 11px var(--pb-font);text-transform:uppercase;letter-spacing:.05em;margin:0 0 6px 2px}
.pb-dgrid{display:grid;gap:6px}
.pb-dgrid.pb-two{grid-template-columns:1fr 1fr}
.pb-dgrid .pb-k.pb-s{width:100%;height:42px}

/* joystick */
.pb-pad{position:fixed;right:10px;bottom:calc(var(--pb-bar) + 10px);z-index:150;display:none;align-items:flex-end;gap:12px;touch-action:none}
body.pb-joy .pb-pad{display:flex}
body.pb-drawer-open .pb-pad{visibility:hidden}
.pb-pbtns{display:grid;grid-template-columns:repeat(2,58px);gap:6px}
.pb-k.pb-pbtn{height:40px;min-width:0;padding:0 4px;font-size:13px;background:#0b1117cc;backdrop-filter:blur(2px)}
.pb-k.pb-pbtn.on{background:var(--pb-accent);border-color:var(--pb-accent);color:#04161b}
.pb-stick{position:relative;width:132px;height:132px;border-radius:50%;border:1px solid #ffffff2e;background:#0b1117b3;
  touch-action:none;flex:0 0 auto;-webkit-tap-highlight-color:transparent}
.pb-knob{position:absolute;left:50%;top:50%;width:54px;height:54px;margin:-27px 0 0 -27px;border-radius:50%;
  background:#22303f;border:1px solid #ffffff40;box-shadow:0 2px 8px #0008;pointer-events:none}
.pb-aim{position:fixed;left:-9px;top:-9px;width:18px;height:18px;border-radius:50%;border:2px solid var(--pb-accent);
  box-sizing:border-box;z-index:140;pointer-events:none;box-shadow:0 0 0 1px #000a}
.pb-aim[hidden]{display:none}
.pb-toast{position:fixed;left:50%;top:10px;transform:translateX(-50%);z-index:175;padding:8px 14px;border-radius:8px;
  background:var(--pb-bg);border:1px solid var(--pb-line);color:var(--pb-text);font:600 13px var(--pb-font);white-space:nowrap}
.pb-toast[hidden]{display:none}
@media (max-height:300px){.pb-stick{width:108px;height:108px}.pb-knob{width:46px;height:46px;margin:-23px 0 0 -23px}
  .pb-k.pb-pbtn{height:32px}.pb-pbtns{gap:4px}}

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
    buildDrawer();
    buildPad();
    document.body.append(startCard, bar, sheet, state, exitBig, aim, pad, handle, drawer, toastEl);
    const frame = document.getElementById('noVNC_container');
    for (const ev of BLOCK) frame?.addEventListener(ev, blockPicture, { capture: true, passive: false });
    setMode(WebUtil.readSetting('pb_mode', 'touch'));
    setSpeed(WebUtil.readSetting('pb_speed', 'normal'));
    window.addEventListener('resize', () => { if (mode === 'pad') { const c = canvas(); if (c) { const r = c.getBoundingClientRect(); moveTo(Math.min(cur.x, r.width - 1), Math.min(cur.y, r.height - 1)); } } });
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
    document.getElementById('noVNC_container')?.addEventListener('pointerdown', () => {
        if (!sheet.hidden) toggleSheet(false);
        if (drawer.classList.contains('open')) setDrawer(false);
    }, true);

    setInterval(() => { refreshState(); if (drawer.classList.contains('open')) paintDrawer(); if (!live() && holding) { holding = false; holdBtn?.classList.remove('on'); holdBtn?.setAttribute('aria-pressed', 'false'); } placeAim(); }, 500);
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
    window.addEventListener('pagehide', () => { releaseAll(); releaseButtons(); });

    // test hook (read-only state for checks; no credentials)
    window.pbDesk = { get connected() { return isConnected(); }, get paused() { return pausedByUs; }, get onScreen() { return onScreen; },
        get mode() { return mode; }, get cursor() { return { x: cur.x, y: cur.y }; }, get holding() { return holding; } };
}

// UI.start() runs after two small fetches in desk.html; wait for its controls to exist.
(function waitForUi(tries) {
    if (document.getElementById('noVNC_connect_button') && document.getElementById('noVNC_setting_quality')) start();
    else if (tries < 200) setTimeout(() => waitForUi(tries + 1), 50);
})(0);
