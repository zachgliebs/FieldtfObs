// ==UserScript==
// @name         AthleticLIVE / field.tf -> OBS Auto Scene Switcher
// @namespace    https://github.com/
// @version      1.1.0
// @description  Reads the active track event from sb.athletic.live or field.tf and auto-switches OBS scenes (Sprint vs. Distance) via OBS WebSocket v5.
// @match        https://sb.athletic.live/*
// @match        https://field.tf/*
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEY = 'athleticlive_obs_userscript_v1';

  const DISTANCE_PATTERNS = [
    /\b(800|1000|1500|1600|3000|3200|5000|10000|10k|5k)\s*m?\b/i,
    /\b(mile|2\s*mile|two\s*mile|distance|steeple|steeplechase|4\s*x\s*800|4x800|dmr|medley|xc|cross\s*country|race\s*walk)\b/i
  ];
  const SPRINT_PATTERNS = [
    /\b(55|60|100|110|200|300|400)\s*m?\b/i,
    /\b(dash|sprint|hurdles?|4\s*x\s*100|4\s*x\s*200|4\s*x\s*400|4x100|4x200|4x400|shuttle)\b/i
  ];

  function classifyEvent(title) {
    const clean = (title || '').trim();
    if (!clean) return 'unknown';
    for (const re of DISTANCE_PATTERNS) if (re.test(clean)) return 'distance';
    for (const re of SPRINT_PATTERNS) if (re.test(clean)) return 'sprint';
    return 'other';
  }

  function extractEventText(customSelector) {
    // 1. If user specified a CSS selector, read it directly
    if (customSelector) {
      const el = document.querySelector(customSelector);
      if (el && el.textContent.trim()) return el.textContent.trim();
    }

    // 2. Shadow DOM check (for field.tf / Ionic)
    const shadowFound = [];
    function walkShadow(root) {
      if (!root) return;
      for (const el of root.querySelectorAll('.toolbar-title')) {
        const slot = el.querySelector('slot');
        const text = slot
          ? slot.assignedNodes({ flatten: true }).map(n => (n.textContent || '').trim()).filter(Boolean).join(' ').trim()
          : (el.textContent || '').trim();
        if (text) shadowFound.push(text);
      }
      for (const node of root.querySelectorAll('*')) {
        if (node.shadowRoot) walkShadow(node.shadowRoot);
      }
    }
    walkShadow(document);
    for (const t of shadowFound) {
      const kind = classifyEvent(t);
      if (kind === 'sprint' || kind === 'distance') return t;
    }

    // 3. Scan visible page lines (for sb.athletic.live and standard boards)
    const lines = (document.body?.innerText || '')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);

    for (const line of lines) {
      // Ignore our own floating control panel
      if (line.includes('OBS Auto-Switcher') || line.startsWith('Detected:')) continue;
      const kind = classifyEvent(line);
      if (kind === 'sprint' || kind === 'distance') return line;
    }

    return '';
  }

  // --- Floating Control Panel ---
  const saved = (() => {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch { return {}; }
  })();

  const panel = document.createElement('div');
  panel.style.cssText = [
    'position:fixed', 'bottom:14px', 'right:14px', 'z-index:999999',
    'width:275px', 'background:#0f172a', 'color:#f8fafc',
    'border:1px solid #334155', 'border-radius:10px', 'padding:10px',
    'font:12px/1.4 system-ui,sans-serif', 'box-shadow:0 10px 25px rgba(0,0,0,0.45)'
  ].join(';');

  panel.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
      <strong>OBS Auto-Switcher</strong>
      <div style="display:flex;align-items:center;gap:6px;">
        <span id="ftfObsStatus" style="font-size:11px;color:#94a3b8;">Disconnected</span>
        <button id="ftfMinBtn" title="Minimize" style="background:#334155;color:#fff;border:none;border-radius:4px;padding:1px 6px;cursor:pointer;">–</button>
      </div>
    </div>
    <div id="ftfBody">
      <input id="ftfObsUrl" placeholder="ws://127.0.0.1:4455" style="width:100%;margin-bottom:5px;padding:5px;border-radius:5px;border:1px solid #334155;background:#1e293b;color:#fff;box-sizing:border-box;">
      <input id="ftfObsPass" type="password" placeholder="OBS Password (optional)" style="width:100%;margin-bottom:5px;padding:5px;border-radius:5px;border:1px solid #334155;background:#1e293b;color:#fff;box-sizing:border-box;">
      <input id="ftfSprintScene" placeholder="Sprint Scene Name" style="width:100%;margin-bottom:5px;padding:5px;border-radius:5px;border:1px solid #334155;background:#1e293b;color:#fff;box-sizing:border-box;">
      <input id="ftfDistScene" placeholder="Distance Scene Name" style="width:100%;margin-bottom:5px;padding:5px;border-radius:5px;border:1px solid #334155;background:#1e293b;color:#fff;box-sizing:border-box;">
      <input id="ftfOtherScene" placeholder="Fallback Scene (optional)" style="width:100%;margin-bottom:5px;padding:5px;border-radius:5px;border:1px solid #334155;background:#1e293b;color:#fff;box-sizing:border-box;">
      <input id="ftfSelector" placeholder="CSS Selector (optional, auto if blank)" style="width:100%;margin-bottom:6px;padding:5px;border-radius:5px;border:1px solid #334155;background:#1e293b;color:#fff;box-sizing:border-box;">
      <div style="display:flex;gap:6px;margin-bottom:6px;">
        <button id="ftfConnectBtn" style="flex:1;padding:6px;border:none;border-radius:5px;background:#38bdf8;color:#0f172a;font-weight:700;cursor:pointer;">Connect OBS</button>
        <button id="ftfToggleBtn" style="flex:1;padding:6px;border:none;border-radius:5px;background:#334155;color:#fff;font-weight:600;cursor:pointer;">Auto: OFF</button>
      </div>
      <div id="ftfLiveInfo" style="font-size:11px;color:#cbd5e1;word-break:break-word;">Detected: —</div>
    </div>
  `;
  document.body.appendChild(panel);

  const bodyEl = panel.querySelector('#ftfBody');
  const minBtn = panel.querySelector('#ftfMinBtn');
  const obsUrlEl = panel.querySelector('#ftfObsUrl');
  const obsPassEl = panel.querySelector('#ftfObsPass');
  const sprintEl = panel.querySelector('#ftfSprintScene');
  const distEl = panel.querySelector('#ftfDistScene');
  const otherEl = panel.querySelector('#ftfOtherScene');
  const selectorEl = panel.querySelector('#ftfSelector');
  const statusEl = panel.querySelector('#ftfObsStatus');
  const connectBtn = panel.querySelector('#ftfConnectBtn');
  const toggleBtn = panel.querySelector('#ftfToggleBtn');
  const liveInfoEl = panel.querySelector('#ftfLiveInfo');

  obsUrlEl.value = saved.obsUrl || 'ws://127.0.0.1:4455';
  sprintEl.value = saved.sprintScene || '';
  distEl.value = saved.distScene || '';
  otherEl.value = saved.otherScene || '';
  selectorEl.value = saved.selector || '';
  let autoEnabled = Boolean(saved.autoEnabled);

  minBtn.addEventListener('click', () => {
    const hidden = bodyEl.style.display === 'none';
    bodyEl.style.display = hidden ? 'block' : 'none';
    minBtn.textContent = hidden ? '–' : '+';
  });

  function save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      obsUrl: obsUrlEl.value,
      sprintScene: sprintEl.value,
      distScene: distEl.value,
      otherScene: otherEl.value,
      selector: selectorEl.value,
      autoEnabled
    }));
  }
  [obsUrlEl, sprintEl, distEl, otherEl, selectorEl].forEach(el => el.addEventListener('change', save));

  function updateToggleUI() {
    toggleBtn.textContent = autoEnabled ? 'Auto: ON' : 'Auto: OFF';
    toggleBtn.style.background = autoEnabled ? '#22c55e' : '#334155';
    toggleBtn.style.color = autoEnabled ? '#0f172a' : '#fff';
  }
  updateToggleUI();

  toggleBtn.addEventListener('click', () => {
    autoEnabled = !autoEnabled;
    save();
    updateToggleUI();
    if (autoEnabled) checkAndSwitch(true);
  });

  // --- OBS WebSocket v5 Client ---
  let ws = null;
  let obsReady = false;
  let reqId = 1;

  async function sha256Base64(str) {
    const buf = new TextEncoder().encode(str);
    const hash = await crypto.subtle.digest('SHA-256', buf);
    return btoa(String.fromCharCode(...new Uint8Array(hash)));
  }

  function connectOBS() {
    if (ws) ws.close();
    statusEl.textContent = 'Connecting...';
    statusEl.style.color = '#f59e0b';
    ws = new WebSocket(obsUrlEl.value.trim());

    ws.onmessage = async (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.op === 0) {
        const auth = msg.d.authentication;
        const identify = { rpcVersion: 1 };
        if (auth) {
          const secret = await sha256Base64(obsPassEl.value + auth.salt);
          identify.authentication = await sha256Base64(secret + auth.challenge);
        }
        ws.send(JSON.stringify({ op: 1, d: identify }));
      } else if (msg.op === 2) {
        obsReady = true;
        statusEl.textContent = 'Connected';
        statusEl.style.color = '#22c55e';
        checkAndSwitch(true);
      }
    };

    ws.onclose = () => {
      obsReady = false;
      statusEl.textContent = 'Disconnected';
      statusEl.style.color = '#ef4444';
    };
  }

  connectBtn.addEventListener('click', connectOBS);

  function setOBSScene(sceneName) {
    if (!obsReady || !ws || !sceneName) return;
    ws.send(JSON.stringify({
      op: 6,
      d: {
        requestType: 'SetCurrentProgramScene',
        requestId: `ftf_${reqId++}`,
        requestData: { sceneName }
      }
    }));
  }

  let lastTitle = '';
  function checkAndSwitch(force = false) {
    const title = extractEventText(selectorEl.value.trim());
    if (!title) return;
    if (!force && title === lastTitle) return;
    lastTitle = title;

    const kind = classifyEvent(title);
    liveInfoEl.textContent = `Detected: ${title} (${kind.toUpperCase()})`;

    if (!autoEnabled || !obsReady) return;
    if (kind === 'sprint' && sprintEl.value.trim()) setOBSScene(sprintEl.value.trim());
    else if (kind === 'distance' && distEl.value.trim()) setOBSScene(distEl.value.trim());
    else if (kind === 'other' && otherEl.value.trim()) setOBSScene(otherEl.value.trim());
  }

  const observer = new MutationObserver(() => checkAndSwitch(false));
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  setInterval(() => checkAndSwitch(false), 1500);
})();
