// PhoneBox Desktop View for Ubuntu on Wayland: GNOME Desktop Sharing (RDP) -> guacd -> this page, with the same
// touch-first controls as the Windows viewer (pc/noVNC/desk.js):
//  - Connects only while the view is on screen; disconnects ~4 s after it leaves the screen or the phone/panel hides,
//    and reconnects when it comes back (every PhoneBox page stays loaded, so the frame itself has to stop the stream).
//  - The RDP login is never stored: the start card asks for it, and it stays in this page's memory only (for
//    reconnects). It travels inside the tunnel (never in a URL) to pc/linux/desk_rdp_server.py, which hands it to guacd.
//  - One-tap modifiers: tap Ctrl / Alt / Shift / Super and it applies to the next key (from this bar or the phone
//    keyboard); tap it again to lock it on, a third tap releases it.
//  - "More" opens a sheet: picture quality, Fit / 1:1, full screen (or "Big picture" inside PhoneBox), clipboard,
//    disconnect, forget the login.
//  - A drawer on the left edge (the › tab) holds GNOME's window shortcuts, the Touch / Joystick switch, the joystick's
//    speed, the phone's pages (‹ Previous / Next ›, turned through the PhoneBox agent on the PC), Reconnect, Reload page,
//    Clipboard and Hide/Show keys.
//  - Touch: tap = click, drag = drag, hold = right click, two-finger tap = right click, two-finger drag = scroll.
//    Joystick: the picture ignores fingers; a stick moves the PC's pointer (slow near the middle, fast at the edge) and
//    buttons beside it click, double-click, right-click, hold the left button, and scroll.
/* global Guacamole */
'use strict';

(function () {
    const PRESETS = {
        low: { label: 'Low data', depth: 16 },
        balanced: { label: 'Balanced', depth: 24 },
        sharp: { label: 'Sharp', depth: 32 },
    };
    const PAUSE_AFTER_MS = 4000;
    const SETTLE_MS = 700;
    const RECONNECT_MS = 3000;
    const UNLOCK_POLL_MS = 3000;
    const TAKEOVER_MS = 15000;   // a session that worked this long and then got ended was taken over

    // X keysyms (the same numbers as the Windows viewer sends over VNC)
    const MODS = {
        ctrl: { label: 'Ctrl', sym: 0xffe3 },
        alt: { label: 'Alt', sym: 0xffe9 },
        shift: { label: 'Shift', sym: 0xffe1 },
        win: { label: 'Super', sym: 0xffeb },
    };
    const KEYS = [
        { id: 'esc', label: 'Esc', sym: 0xff1b },
        { id: 'tab', label: 'Tab', sym: 0xff09 },
        { id: 'left', label: '←', sym: 0xff51, aria: 'Left arrow' },
        { id: 'up', label: '↑', sym: 0xff52, aria: 'Up arrow' },
        { id: 'down', label: '↓', sym: 0xff54, aria: 'Down arrow' },
        { id: 'right', label: '→', sym: 0xff53, aria: 'Right arrow' },
        { id: 'enter', label: 'Enter', sym: 0xff0d },
        { id: 'bksp', label: '⌫', sym: 0xff08, aria: 'Backspace' },
        { id: 'del', label: 'Del', sym: 0xffff },
    ];
    const KS = {
        tab: 0xff09, d: 0x64, up: 0xff52, left: 0xff51, right: 0xff53, c: 0x63, v: 0x76, z: 0x7a, print: 0xff61,
    };
    // GNOME's shortcuts on Ubuntu (Alt+Tab, Super for the overview, the tiling assistant's Super+arrows,
    // Ctrl+Alt+arrows for workspaces, Print for the screenshot tool)
    const SHORTCUTS = [
        ['Windows', [['Switch', ['alt'], 'tab'], ['Overview', ['win'], null], ['Show desktop', ['win'], 'd'],
            ['Maximize', ['win'], 'up'], ['Snap ◀', ['win'], 'left'], ['Snap ▶', ['win'], 'right'],
            ['Desk ◀', ['ctrl', 'alt'], 'left'], ['Desk ▶', ['ctrl', 'alt'], 'right']]],
        ['Edit', [['Copy', ['ctrl'], 'c'], ['Paste', ['ctrl'], 'v'], ['Undo', ['ctrl'], 'z'], ['Screenshot', [], 'print']]],
    ];
    // pointer speed in screen widths per second at full tilt, and the creep just past the dead zone (px per second)
    const SPEEDS = {
        slow: { label: 'Slow', top: 0.2, creep: 10 },
        normal: { label: 'Normal', top: 0.4, creep: 18 },
        fast: { label: 'Fast', top: 0.75, creep: 35 },
    };
    const DEAD = 0.12;
    const REACH = 50;
    const CURVE = 2.6;

    // settings that are not secret stay on the phone, like noVNC's; the login never does
    const store = {
        get(k, d) { try { const v = localStorage.getItem('pb_rdp_' + k); return v === null ? d : v; } catch (_) { return d; } },
        set(k, v) { try { localStorage.setItem('pb_rdp_' + k, v); } catch (_) { /* private mode */ } },
    };

    let client = null;
    let tunnel = null;
    let connState = 'idle';       // idle | connecting | connected
    let login = null;             // { user, pass }: this page's memory only
    let wantConnected = false;
    let autoStarted = false;
    let pausedByUs = false;
    let pauseTimer = null;
    let retryTimer = null;
    let connectedAt = 0;     // when the current session showed its first picture (0: not yet)
    let kickRetries = 0;     // reconnects after GNOME ended a session right after it started
    let onScreen = false;
    let preset = 'balanced';
    let oneToOne = false;
    let mode = 'touch';
    let speedKey = 'normal';
    const modState = { ctrl: 0, alt: 0, shift: 0, win: 0 }; // 0 off, 1 next key only, 2 locked
    const modBtn = {};

    const view = document.getElementById('pb-view');
    const kbd = document.getElementById('pb-kbd');
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
    const live = () => client !== null && connState === 'connected';
    const displayEl = () => (client ? client.getDisplay().getElement() : null);

    // ---------------------------------------------------------------- keys and pointer
    function sendKey(sym, down) { if (live()) client.sendKeyEvent(down ? 1 : 0, sym); }
    function tap(sym) { sendKey(sym, true); sendKey(sym, false); }

    function sendMouse(x, y, mask) {
        if (!live()) return;
        client.sendMouseState(new Guacamole.Mouse.State({
            x, y, left: !!(mask & 1), middle: !!(mask & 2), right: !!(mask & 4), up: !!(mask & 8), down: !!(mask & 16),
        }), true); // x, y in the picture's CSS pixels: the client divides by the display scale
    }

    function paintMod(id) {
        const b = modBtn[id];
        b.classList.toggle('on', modState[id] === 1);
        b.classList.toggle('lock', modState[id] === 2);
        b.setAttribute('aria-pressed', String(modState[id] > 0));
    }
    function tapMod(id) {
        const s = (modState[id] + 1) % 3;
        if (modState[id] === 0) sendKey(MODS[id].sym, true);
        if (s === 0) sendKey(MODS[id].sym, false);
        modState[id] = s;
        paintMod(id);
    }
    function releaseOneShot() {
        for (const id of Object.keys(MODS)) {
            if (modState[id] === 1) { sendKey(MODS[id].sym, false); modState[id] = 0; paintMod(id); }
        }
    }
    function releaseAll() {
        for (const id of Object.keys(MODS)) {
            if (modState[id]) { sendKey(MODS[id].sym, false); modState[id] = 0; paintMod(id); }
        }
    }
    function tapKey(k) { tap(k.sym); releaseOneShot(); }

    function combo(mods, key) {
        if (!live()) { toast('Not connected'); return; }
        const press = mods.filter((m) => !modState[m]); // a modifier already held on the key bar stays as it is
        for (const m of press) sendKey(MODS[m].sym, true);
        if (key) tap(KS[key]);
        for (const m of press.slice().reverse()) sendKey(MODS[m].sym, false);
        releaseOneShot();
    }

    // ---------------------------------------------------------------- phone keyboard (a hidden text field)
    // Android keyboards type through composition, so the field is compared before and after each change: removed
    // characters become Backspace, new ones are typed. A filler keeps Backspace working when nothing was typed yet.
    const FILL = '__________';
    let kbdLast = FILL;
    let composing = false;
    function charSym(ch) {
        const cp = ch.codePointAt(0);
        if (ch === '\n') return 0xff0d;
        if (ch === '\t') return 0xff09;
        return cp < 0x100 ? cp : 0x01000000 | cp;
    }
    function resetKbd() { kbd.value = FILL; kbdLast = FILL; try { kbd.setSelectionRange(FILL.length, FILL.length); } catch (_) { /* hidden */ } }
    kbd.addEventListener('compositionstart', () => { composing = true; });
    kbd.addEventListener('compositionend', () => { composing = false; setTimeout(() => { if (!composing) resetKbd(); }, 0); });
    kbd.addEventListener('input', () => {
        const now = kbd.value;
        const a = Array.from(kbdLast), b = Array.from(now);
        let same = 0;
        while (same < a.length && same < b.length && a[same] === b[same]) same++;
        for (let i = same; i < a.length; i++) tap(0xff08);
        for (const ch of b.slice(same)) tap(charSym(ch));
        kbdLast = now;
        if (b.length > same || a.length > same) setTimeout(releaseOneShot, 60);
        if (!composing && (now.length < 3 || now.length > 200)) resetKbd();
    });
    const HARD_KEYS = { Enter: 0xff0d, Tab: 0xff09, Escape: 0xff1b, ArrowLeft: 0xff51, ArrowUp: 0xff52, ArrowRight: 0xff53,
        ArrowDown: 0xff54, Delete: 0xffff, Home: 0xff50, End: 0xff57, PageUp: 0xff55, PageDown: 0xff56 };
    kbd.addEventListener('keydown', (e) => {
        if (composing) return;
        const sym = HARD_KEYS[e.key];
        if (sym) { e.preventDefault(); tap(sym); setTimeout(releaseOneShot, 60); }
    });
    function toggleKeyboard() {
        if (document.activeElement === kbd) { kbd.blur(); return; }
        resetKbd();
        kbd.focus();
    }

    // ---------------------------------------------------------------- connection
    function sizeRequest() {
        const dpr = window.devicePixelRatio || 1;
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
        return { w: clamp(view.clientWidth * dpr, 320, 8192), h: clamp(view.clientHeight * dpr, 240, 8192), dpi: clamp(96 * dpr, 48, 480) };
    }

    const MESSAGES = {
        0x0201: 'Desktop View is busy: another phone is connected.',
        0x0202: 'The PC did not answer in time.',
        0x0203: 'The desktop connection was lost.',
        0x0207: 'Desktop sharing is not running on the PC.',
        0x0208: 'Desktop sharing is not available on the PC.',
        0x0300: 'The connection request was refused.',
        0x0301: 'Wrong username or password.',
        0x0303: 'Wrong username or password.',
        0x0308: 'The connection timed out.',
        0x031D: 'Too many connections.',
    };
    let lastError = null;

    function connectNow() {
        clearTimeout(unlockTimer);
        if (client) return;
        clearTimeout(retryTimer);
        if (!login) { showStart(); return; }
        lastError = null;
        hideMsg();
        setConn('connecting');
        const t = new Guacamole.WebSocketTunnel('tunnel');
        const c = new Guacamole.Client(t);
        tunnel = t;
        client = c;
        const display = c.getDisplay();
        const pic = display.getElement();
        pic.classList.add('pb-display');
        view.replaceChildren(pic);
        display.onresize = () => fit();
        // the login goes inside the tunnel, as soon as it is open (never in the URL). The tunnel reports its UUID just
        // before it counts itself open, and drops messages until then: send on the next tick.
        t.onuuid = () => setTimeout(() => {
            if (c !== client || !login) return;
            const r = sizeRequest();
            t.sendMessage('', 'pb-connect', login.user, login.pass, r.w, r.h, r.dpi, PRESETS[preset].depth);
        }, 0);
        t.onerror = (status) => { if (c === client) lastError = status; };
        t.onstatechange = (s) => { if (c === client && s === Guacamole.Tunnel.State.CLOSED) ended(c); };
        c.onerror = (status) => { if (c === client) lastError = status; };
        c.onstatechange = (s) => {
            if (c !== client) return;
            if (s === Guacamole.Client.State.CONNECTED) { connectedAt = Date.now(); setConn('connected'); fit(); placeAim(); }
            else if (s === Guacamole.Client.State.DISCONNECTED) ended(c);
        };
        c.onclipboard = (stream, mimetype) => {
            if (!/^text\//.test(mimetype)) return;
            const reader = new Guacamole.StringReader(stream);
            let text = '';
            reader.ontext = (part) => { text += part; };
            reader.onend = () => { clipText.value = text; };
        };
        try { c.connect(''); } catch (e) { lastError = e; ended(c); }
    }

    function ended(c) {
        if (c !== client) return;
        client = null;
        tunnel = null;
        try { c.disconnect(); } catch (_) { /* already closed */ }
        holding = false;
        holdBtn?.classList.remove('on');
        setConn('idle');
        view.replaceChildren();
        if (pausedByUs) return;
        const code = lastError && typeof lastError.code === 'number' ? lastError.code : null;
        if (code === 0x0301 || code === 0x0303) {
            login.pass = '';
            login = null;
            wantConnected = false;
            showStart(MESSAGES[code]);
            return;
        }
        // GNOME's RDP server takes one viewer at a time and ends the older session when another connects
        // (0x020B "Forcibly disconnected", 0x0209 conflict). Right after connecting that is usually GNOME still closing
        // our previous session: retry a couple of times. After a working session it means another viewer took over:
        // stop, or two viewers would keep taking the desktop from each other.
        const wasLive = connectedAt && Date.now() - connectedAt > TAKEOVER_MS;
        connectedAt = 0;
        // GNOME also ends Desktop Sharing when the PC locks and refuses it until the unlock (those attempts then
        // stall or are ended the same way): ask the server first, and if the PC is locked, wait for the unlock.
        if (code === 0x0209 || code === 0x020B || code === 0x0202) {
            isLocked().then((locked) => {
                if (client || pausedByUs) return;
                if (locked) { kickRetries = 0; waitForUnlock(); return; }
                afterEnd(code, wasLive);
            });
            return;
        }
        afterEnd(code, wasLive);
    }

    function isLocked() {
        return fetch('pb/locked', { headers: { 'X-PhoneBox-Desk': '1' }, cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : null)).then((j) => !!(j && j.locked)).catch(() => false);
    }

    let unlockTimer = null;
    function waitForUnlock(keepMsg) {
        clearTimeout(unlockTimer);
        if (!keepMsg) showMsg('The PC is locked. Unlock it here with your Desktop Sharing login, or at the PC; this reconnects then.', true);
        unlockTimer = setTimeout(function check() {
            if (client || !wantConnected || !login) return;
            if (!onScreen || document.hidden) { unlockTimer = setTimeout(check, UNLOCK_POLL_MS); return; }
            isLocked().then((locked) => {
                if (client || !wantConnected) return;
                if (locked) { unlockTimer = setTimeout(check, UNLOCK_POLL_MS); return; }
                hideMsg();
                connectNow();
            });
        }, UNLOCK_POLL_MS);
    }

    // Unlock: the login goes inside a short tunnel (never in a URL), like a normal connection. The server unlocks only
    // after GNOME itself has accepted the login; it closes the tunnel with a Guacamole status code as the reason.
    let unlocking = false;
    function unlockNow() {
        if (unlocking || !login) return;
        unlocking = true;
        clearTimeout(unlockTimer);
        showMsg('Unlocking the PC…');
        let ws;
        try { ws = new WebSocket(new URL('tunnel', location.href).href.replace(/^http/, 'ws'), 'guacamole'); } catch (_) { ws = null; }
        if (!ws) { unlocking = false; waitForUnlock(); return; }
        const enc = (...els) => els.map((e) => { const s = String(e); return [...s].length + '.' + s; }).join(',') + ';';
        let sent = false;
        ws.onmessage = () => {
            if (sent || !login) return;
            sent = true;
            const r = sizeRequest();
            ws.send(enc('', 'pb-unlock', login.user, login.pass, r.w, r.h, r.dpi, PRESETS[preset].depth));
        };
        ws.onclose = (e) => {
            unlocking = false;
            const code = /^\d+$/.test(e.reason || '') ? Number(e.reason) : null;
            if (code === 0x0000) { hideMsg(); toast('PC unlocked'); wantConnected = true; setTimeout(() => { if (!client) connectNow(); }, 1200); return; }
            if (code === 0x0301 || code === 0x0303) {
                login.pass = '';
                login = null;
                wantConnected = false;
                hideMsg();
                showStart('Wrong username or password. The PC stays locked.');
                return;
            }
            if (code === 0x031D) showMsg('Too many tries. Wait a few minutes, or unlock at the PC.', true);
            else if (code === 0x0202) showMsg('GNOME did not answer in time. The PC is still locked.', true);
            else showMsg('Could not unlock the PC. It is still locked.', true);
            waitForUnlock(true);
        };
    }

    function afterEnd(code, wasLive) {
        if (code === 0x0209 || code === 0x020B) {
            if (wasLive || ++kickRetries > 2) {
                kickRetries = 0;
                wantConnected = false;
                showMsg('Another device opened this desktop. Tap Retry to take it back.');
                return;
            }
        } else {
            kickRetries = 0;
        }
        if (lastError) showMsg(MESSAGES[code] || ('Disconnected' + (lastError.message ? ': ' + lastError.message : '.')));
        if (wantConnected && onScreen && !document.hidden) retryTimer = setTimeout(() => { if (!client && wantConnected) connectNow(); }, RECONNECT_MS);
    }

    function disconnectNow() {
        clearTimeout(retryTimer);
        const c = client;
        if (!c) return;
        releaseAll();
        releaseButtons();
        client = null;
        tunnel = null;
        try { c.disconnect(); } catch (_) { /* closed */ }
        setConn('idle');
        view.replaceChildren();
    }

    function pause() {
        if (!client) return;
        pausedByUs = true;
        disconnectNow();
    }

    function evaluate() {
        const shown = onScreen && !document.hidden;
        clearTimeout(pauseTimer);
        if (shown) {
            if (pausedByUs || (wantConnected && !client)) {
                pausedByUs = false;
                if (login) connectNow(); else showStart();
            }
        } else if (client) {
            pauseTimer = setTimeout(pause, PAUSE_AFTER_MS);
        }
    }

    function reconnect() {
        wantConnected = true;
        pausedByUs = false;
        disconnectNow();
        connectNow();
    }

    // ---------------------------------------------------------------- picture size
    function fit() {
        if (!client) return;
        const d = client.getDisplay();
        const w = d.getWidth(), h = d.getHeight();
        view.classList.toggle('pb-pan', oneToOne);
        if (!w || !h) return;
        d.scale(oneToOne ? 1 : Math.min(view.clientWidth / w, view.clientHeight / h));
        placeAim();
    }

    // ---------------------------------------------------------------- UI pieces
    const bar = el('div', 'pb-bar');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Keys');
    const state = el('div', 'pb-state');
    state.hidden = true;
    const sheet = el('div', 'pb-sheet');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-label', 'Desktop View options');
    sheet.hidden = true;
    const startCard = el('form', 'pb-start');
    const startErr = el('div', 'pb-start-e');
    const userIn = el('input');
    const passIn = el('input');
    const msg = el('div', 'pb-msg');
    msg.setAttribute('role', 'alert');
    msg.hidden = true;
    const msgText = el('span');
    const toastEl = el('div', 'pb-toast');
    toastEl.hidden = true;
    const clip = el('div', 'pb-clip');
    clip.setAttribute('role', 'dialog');
    clip.setAttribute('aria-label', 'Clipboard');
    clip.hidden = true;
    const clipText = el('textarea');

    function noFocus(b) {
        // keep the phone keyboard open: buttons never take focus from the hidden text field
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

    let toastTimer = null;
    function toast(text) {
        toastEl.textContent = text;
        toastEl.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { toastEl.hidden = true; }, 1800);
    }
    let unlockBtn;
    function showMsg(text, locked) { msgText.textContent = text; unlockBtn.hidden = !locked; msg.hidden = false; }
    function hideMsg() { msg.hidden = true; }

    function setConn(s) {
        connState = s;
        refreshState();
        paintDrawer();
    }
    function refreshState() {
        let text = '';
        if (connState === 'connecting') text = 'Connecting…';
        else if (connState === 'idle' && pausedByUs) text = 'Paused while off screen';
        else if (connState === 'idle' && retryTimer && wantConnected && login) text = 'Reconnecting…';
        state.textContent = text;
        state.hidden = !text || !startCard.hidden;
        const c = sheet.querySelector('[data-conn]');
        if (c) { c.textContent = client ? 'Disconnect' : 'Connect'; c.classList.toggle('pb-danger', !!client); }
    }

    function showStart(error) {
        startErr.textContent = error || '';
        startCard.hidden = false;
        passIn.value = '';
        refreshState();
    }

    let moreBtn;
    function toggleSheet(open) {
        sheet.hidden = !(open ?? sheet.hidden);
        moreBtn.setAttribute('aria-expanded', String(!sheet.hidden));
        moreBtn.classList.toggle('on', !sheet.hidden);
    }

    function buildBar() {
        const g1 = el('div', 'pb-g');
        g1.append(button('⌨', 'pb-kbd', toggleKeyboard, 'Phone keyboard'));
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

    function applyPreset(key, user) {
        if (!PRESETS[key]) key = 'balanced';
        const changed = key !== preset;
        preset = key;
        store.set('preset', key);
        for (const b of sheet.querySelectorAll('[data-preset]')) b.setAttribute('aria-pressed', String(b.dataset.preset === key));
        // the colour depth is chosen when connecting
        if (user && changed && client) { toast('Reconnecting…'); reconnect(); }
    }
    function applyZoom(on) {
        oneToOne = on;
        store.set('zoom', on ? '1' : '0');
        for (const b of sheet.querySelectorAll('[data-zoom]')) b.setAttribute('aria-pressed', String((b.dataset.zoom === '1') === on));
        fit();
    }

    function openClip() {
        toggleSheet(false);
        setDrawer(false);
        clip.hidden = false;
    }

    function buildSheet() {
        const presets = Object.entries(PRESETS).map(([key, p]) => {
            const b = button(p.label, 'pb-s', () => applyPreset(key, true));
            b.dataset.preset = key;
            return b;
        });
        const zFit = button('Fit screen', 'pb-s', () => applyZoom(false));
        zFit.dataset.zoom = '0';
        const z11 = button('1:1, pan', 'pb-s', () => applyZoom(true));
        z11.dataset.zoom = '1';
        const full = button(canFullscreen() ? 'Full screen' : 'Big picture', 'pb-s', () => { toggleSheet(false); bigView(); });
        const clipB = button('Clipboard', 'pb-s', openClip);
        const conn = button('Disconnect', 'pb-s pb-danger', () => {
            toggleSheet(false);
            if (client) { wantConnected = false; pausedByUs = false; disconnectNow(); } else { wantConnected = true; connectNow(); }
        });
        conn.dataset.conn = '1';
        const forget = button('Forget login', 'pb-s', () => {
            toggleSheet(false);
            wantConnected = false;
            pausedByUs = false;
            disconnectNow();
            if (login) login.pass = '';
            login = null;
            showStart();
        });
        const close = button('Close', 'pb-s', () => toggleSheet(false));
        sheet.append(
            row('Picture', ...presets),
            row('Zoom', zFit, z11),
            row('View', full, clipB),
            row('Session', conn, forget),
            row('', close),
        );
    }

    function buildStart() {
        startCard.autocomplete = 'off';
        startCard.append(el('div', 'pb-start-t', 'Desktop View'));
        startCard.append(el('div', 'pb-start-s', 'Ubuntu over Tailscale: your Desktop Sharing login'));
        const ul = el('label', '', 'Username');
        userIn.autocomplete = 'off';
        userIn.autocapitalize = 'off';
        userIn.spellcheck = false;
        userIn.maxLength = 256;
        ul.append(userIn);
        const pl = el('label', '', 'Password');
        passIn.type = 'password';
        passIn.autocomplete = 'off';
        passIn.maxLength = 256;
        pl.append(passIn);
        const go = el('button', 'pb-k pb-go', 'Connect');
        go.type = 'submit';
        startCard.append(ul, pl, startErr, go);
        startCard.addEventListener('submit', (e) => {
            e.preventDefault();
            const user = userIn.value.trim(), pass = passIn.value;
            if (!user || !pass) { startErr.textContent = 'Enter the username and password set in Desktop Sharing on the PC.'; return; }
            login = { user, pass };
            passIn.value = '';
            userIn.blur();
            passIn.blur();
            startCard.hidden = true;
            startErr.textContent = '';
            wantConnected = true;
            pausedByUs = false;
            connectNow();
        });
    }

    function buildMsg() {
        const close = button('✕', '', hideMsg, 'Close message');
        const retry = button('Retry', '', () => { hideMsg(); reconnect(); });
        unlockBtn = button('Unlock PC', 'pb-go', unlockNow, 'Unlock the PC with your Desktop Sharing login');
        unlockBtn.hidden = true;
        msg.append(msgText, unlockBtn, retry, close);
    }

    function buildClip() {
        clip.append(el('div', 'pb-clip-t', 'Clipboard'),
            el('div', 'pb-clip-s', 'Text copied on the PC shows here. Type or paste text, then Send to put it on the PC\'s clipboard.'));
        clipText.rows = 5;
        clipText.spellcheck = false;
        const send = button('Send to PC', 'pb-s', () => {
            if (!live()) { toast('Not connected'); return; }
            const stream = client.createClipboardStream('text/plain');
            const w = new Guacamole.StringWriter(stream);
            w.sendText(clipText.value);
            w.sendEnd();
            toast('Sent to the PC clipboard');
        });
        const close = button('Close', 'pb-s', () => { clip.hidden = true; });
        const seg = el('div', 'pb-seg');
        seg.append(send, close);
        clip.append(clipText, seg);
    }

    function canFullscreen() {
        return document.fullscreenEnabled === true && typeof document.documentElement.requestFullscreen === 'function';
    }
    const exitBig = el('button', 'pb-exit', '✕');
    exitBig.type = 'button';
    exitBig.setAttribute('aria-label', 'Show the keys again');
    exitBig.addEventListener('click', (e) => { e.preventDefault(); setBig(false); });
    function setBig(on) {
        document.body.classList.toggle('pb-big', on);
        exitBig.hidden = !on;
        setTimeout(fit, 50);
    }
    function bigView() {
        if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return; }
        if (canFullscreen()) { document.documentElement.requestFullscreen().catch(() => setBig(true)); return; }
        setBig(!document.body.classList.contains('pb-big'));
    }

    // ---------------------------------------------------------------- drawer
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
        drawerState.textContent = live() ? 'Connected' : connState === 'connecting' ? 'Connecting…' : 'Not connected';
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

    function stepPage(dir) {
        fetch('pb/page/' + dir, { method: 'POST', headers: { 'X-PhoneBox-Desk': '1' }, cache: 'no-store' })
            .then((r) => { if (!r.ok) toast('PhoneBox did not answer'); })
            .catch(() => toast('PC not reachable'));
    }

    function buildDrawer() {
        const top = el('div', 'pb-dtop');
        top.append(drawerState, button('✕', 'pb-dclose', () => setDrawer(false), 'Close shortcuts'));
        modeBtns = { touch: button('Touch', 'pb-s', () => setMode('touch')), pad: button('Joystick', 'pb-s', () => setMode('pad')) };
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
        drawer.append(section('Connection', 'pb-two',
            button('Reconnect', 'pb-s', () => { setDrawer(false); if (!login) { showStart(); return; } reconnect(); toast('Reconnecting…'); }),
            button('Reload page', 'pb-s', () => location.reload()),
            button('Clipboard', 'pb-s', openClip), keysToggle));
    }

    // ---------------------------------------------------------------- joystick mode
    function setSpeed(k) {
        speedKey = SPEEDS[k] ? k : 'normal';
        store.set('speed', speedKey);
        paintDrawer();
    }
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

    function placeAim() {
        const c = displayEl();
        if (mode !== 'pad' || !live() || !c || cur.x < 0) { aim.hidden = true; return; }
        const r = c.getBoundingClientRect();
        aim.style.transform = `translate(${r.left + cur.x}px, ${r.top + cur.y}px)`;
        aim.hidden = false;
    }
    function moveTo(x, y) {
        const c = displayEl();
        if (!c || !live()) return;
        const r = c.getBoundingClientRect();
        if (!r.width || !r.height) return;
        cur.x = Math.max(0, Math.min(r.width - 1, x));
        cur.y = Math.max(0, Math.min(r.height - 1, y));
        sendMouse(cur.x, cur.y, holding ? 1 : 0);
        placeAim();
    }
    function ensureCursor() {
        const c = displayEl();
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
        const c = displayEl();
        if (d > DEAD && c) {
            const w = c.getBoundingClientRect().width;
            const sp = SPEEDS[speedKey];
            const k = Math.min(1, (d - DEAD) / (1 - DEAD));
            const speed = sp.creep + Math.max(0, w * sp.top - sp.creep) * k ** CURVE;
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
        try { stick.setPointerCapture(e.pointerId); } catch (_) { /* old WebView */ }
        tilt(e);
        if (!spin) { lastT = performance.now(); spin = setTimeout(roll, 16); }
    });
    stick.addEventListener('pointermove', (e) => { if (e.pointerId === leanId) tilt(e); });
    stick.addEventListener('pointerup', letGo);
    stick.addEventListener('pointercancel', letGo);

    function mouse(mask) {
        if (!live() || !ensureCursor()) { toast('Not connected'); return false; }
        sendMouse(cur.x, cur.y, mask);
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
    function setMode(m) {
        mode = m === 'pad' ? 'pad' : 'touch';
        store.set('mode', mode);
        document.body.classList.toggle('pb-joy', mode === 'pad');
        if (mode !== 'pad') { letGo(); releaseButtons(); } else ensureCursor();
        placeAim();
        paintDrawer();
    }

    // ---------------------------------------------------------------- touch mode (and a mouse, for a desktop browser)
    const HOLD_MS = 550;
    const SLOP = 10;
    const t1 = { id: null, sx: 0, sy: 0, x: 0, y: 0, moved: false, dragging: false, done: false, timer: null };
    const t2 = { active: false, moved: false, t0: 0, y: 0, acc: 0 };
    function rel(clientX, clientY) {
        const c = displayEl();
        if (!c) return null;
        const r = c.getBoundingClientRect();
        return { x: Math.max(0, Math.min(r.width - 1, clientX - r.left)), y: Math.max(0, Math.min(r.height - 1, clientY - r.top)) };
    }
    function avgY(touches) { let s = 0; for (const t of touches) s += t.clientY; return s / touches.length; }

    view.addEventListener('touchstart', (e) => {
        if (mode === 'pad' || !live()) return;
        if (!sheet.hidden) toggleSheet(false);
        if (drawer.classList.contains('open')) setDrawer(false);
        if (e.touches.length === 1) {
            const t = e.touches[0];
            const p = rel(t.clientX, t.clientY);
            if (!p) return;
            Object.assign(t1, { id: t.identifier, sx: t.clientX, sy: t.clientY, x: p.x, y: p.y, moved: false, dragging: false, done: false });
            clearTimeout(t1.timer);
            t1.timer = setTimeout(() => {   // hold = right click
                if (t1.id === null || t1.moved || t1.dragging) return;
                t1.done = true;
                sendMouse(t1.x, t1.y, 0);
                sendMouse(t1.x, t1.y, 4);
                sendMouse(t1.x, t1.y, 0);
                if (navigator.vibrate) navigator.vibrate(15);
            }, HOLD_MS);
            if (!oneToOne) e.preventDefault();
        } else if (e.touches.length === 2) {
            clearTimeout(t1.timer);
            if (t1.dragging) sendMouse(t1.x, t1.y, 0);
            t1.id = null;
            Object.assign(t2, { active: true, moved: false, t0: performance.now(), y: avgY(e.touches), acc: 0 });
            e.preventDefault();
        }
    }, { passive: false });

    view.addEventListener('touchmove', (e) => {
        if (mode === 'pad' || !live()) return;
        if (t2.active && e.touches.length === 2) {
            const y = avgY(e.touches);
            t2.acc += y - t2.y;
            t2.y = y;
            if (Math.abs(t2.acc) > 6) t2.moved = true;
            while (Math.abs(t2.acc) >= 30) {           // two-finger drag = wheel
                const up = t2.acc > 0;
                const p = cur.x >= 0 ? cur : { x: t1.x, y: t1.y };
                sendMouse(p.x, p.y, up ? 8 : 16);
                sendMouse(p.x, p.y, 0);
                t2.acc += up ? -30 : 30;
            }
            e.preventDefault();
            return;
        }
        if (t1.id === null) return;
        const t = Array.from(e.changedTouches).find((x) => x.identifier === t1.id);
        if (!t) return;
        if (!t1.moved && Math.hypot(t.clientX - t1.sx, t.clientY - t1.sy) > SLOP) { t1.moved = true; clearTimeout(t1.timer); }
        if (oneToOne) return;                           // 1:1: one finger pans the picture
        e.preventDefault();
        if (!t1.moved || t1.done) return;
        const p = rel(t.clientX, t.clientY);
        if (!p) return;
        if (!t1.dragging) { sendMouse(t1.x, t1.y, 0); sendMouse(t1.x, t1.y, 1); t1.dragging = true; } // drag = left button held
        t1.x = p.x;
        t1.y = p.y;
        sendMouse(p.x, p.y, 1);
    }, { passive: false });

    function touchEnd(e) {
        if (mode === 'pad') return;
        if (t2.active) {
            if (e.touches.length === 0) {
                if (!t2.moved && performance.now() - t2.t0 < 350 && live()) {   // two-finger tap = right click
                    const p = cur.x >= 0 ? cur : { x: t1.x, y: t1.y };
                    sendMouse(p.x, p.y, 4);
                    sendMouse(p.x, p.y, 0);
                }
                t2.active = false;
            }
            return;
        }
        if (t1.id === null) return;
        const t = Array.from(e.changedTouches).find((x) => x.identifier === t1.id);
        if (!t) return;
        clearTimeout(t1.timer);
        if (t1.dragging) sendMouse(t1.x, t1.y, 0);
        else if (!t1.moved && !t1.done) {               // tap = left click
            sendMouse(t1.x, t1.y, 0);
            sendMouse(t1.x, t1.y, 1);
            sendMouse(t1.x, t1.y, 0);
        }
        cur.x = t1.x;
        cur.y = t1.y;
        t1.id = null;
        if (e.cancelable && !oneToOne) e.preventDefault();
    }
    view.addEventListener('touchend', touchEnd, { passive: false });
    view.addEventListener('touchcancel', touchEnd, { passive: false });

    // a real mouse (testing from a computer's browser)
    let mouseMask = 0;
    const BTN = [1, 2, 4];
    view.addEventListener('mousedown', (e) => {
        if (mode === 'pad' || !live() || e.sourceCapabilities?.firesTouchEvents) return;
        const p = rel(e.clientX, e.clientY);
        if (!p) return;
        mouseMask |= BTN[e.button] || 0;
        sendMouse(p.x, p.y, mouseMask);
        e.preventDefault();
    });
    view.addEventListener('mousemove', (e) => {
        if (mode === 'pad' || !live() || e.sourceCapabilities?.firesTouchEvents) return;
        const p = rel(e.clientX, e.clientY);
        if (p) sendMouse(p.x, p.y, mouseMask);
    });
    window.addEventListener('mouseup', (e) => {
        if (mode === 'pad' || !live() || !mouseMask || e.sourceCapabilities?.firesTouchEvents) return;
        mouseMask &= ~(BTN[e.button] || 0);
        const p = rel(e.clientX, e.clientY);
        if (p) sendMouse(p.x, p.y, mouseMask);
    });
    view.addEventListener('wheel', (e) => {
        if (mode === 'pad' || !live()) return;
        const p = rel(e.clientX, e.clientY);
        if (!p) return;
        sendMouse(p.x, p.y, mouseMask | (e.deltaY < 0 ? 8 : 16));
        sendMouse(p.x, p.y, mouseMask);
        e.preventDefault();
    }, { passive: false });
    view.addEventListener('contextmenu', (e) => e.preventDefault());

    // ---------------------------------------------------------------- start
    function start() {
        buildBar();
        buildSheet();
        buildStart();
        buildMsg();
        buildClip();
        buildDrawer();
        buildPad();
        exitBig.hidden = true;
        document.body.append(startCard, bar, sheet, state, msg, exitBig, aim, pad, handle, drawer, clip, toastEl);
        startCard.hidden = true;
        setMode(store.get('mode', 'touch'));
        setSpeed(store.get('speed', 'normal'));
        applyPreset(store.get('preset', 'balanced'), false);
        applyZoom(store.get('zoom', '0') === '1');
        resetKbd();
        window.addEventListener('resize', () => { fit(); if (mode === 'pad') { const c = displayEl(); if (c) { const r = c.getBoundingClientRect(); moveTo(Math.min(cur.x, r.width - 1), Math.min(cur.y, r.height - 1)); } } });
        document.addEventListener('fullscreenchange', () => setTimeout(fit, 50));
        setInterval(() => {
            refreshState();
            if (drawer.classList.contains('open')) paintDrawer();
            if (!live() && holding) { holding = false; holdBtn?.classList.remove('on'); holdBtn?.setAttribute('aria-pressed', 'false'); }
            placeAim();
        }, 500);

        // On screen = at least a quarter of the view inside the phone's screen for SETTLE_MS (swiping past the page
        // does not connect). The first time it is shown, the login card appears.
        let settle = null;
        new IntersectionObserver((entries) => {
            const e = entries[entries.length - 1];
            const now = e.isIntersecting && e.intersectionRatio >= 0.25;
            clearTimeout(settle);
            if (!now) { onScreen = false; evaluate(); return; }
            settle = setTimeout(() => {
                onScreen = true;
                if (!autoStarted) { autoStarted = true; if (!login) showStart(); else wantConnected = true; }
                evaluate();
            }, SETTLE_MS);
        }, { threshold: [0, 0.25, 0.5, 1] }).observe(view);
        document.addEventListener('visibilitychange', evaluate);
        window.addEventListener('pagehide', () => { releaseAll(); releaseButtons(); });

        // test hook (read-only state for checks; no credentials)
        window.pbDesk = {
            get connected() { return live(); }, get state() { return connState; }, get paused() { return pausedByUs; },
            get onScreen() { return onScreen; }, get mode() { return mode; }, get cursor() { return { x: cur.x, y: cur.y }; },
            get holding() { return holding; }, get hasLogin() { return login !== null; },
        };
    }

    start();
}());
