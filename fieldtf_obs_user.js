// ==UserScript==
// @name         AthleticLIVE / field.tf -> OBS Auto Scene Switcher
// @namespace    https://github.com/
// @version      1.5.0
// @description  Reads active track event, heat, and clock from sb.athletic.live or field.tf, switches OBS scenes, sets recording filename, triggers recording (+ 5s Replay Buffer) on USB audio gun peak, and auto-stops on event change, clock reset to 0.0, or false start.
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
  const HEAT_PATTERN = /\b(heat|section|flight)\s*#?\s*\d+(?:\s*(?:of|\/)\s*\d+)?\b/i;

  function classifyEvent(title) {
    const clean = (title || '').trim();
    if (!clean) return 'unknown';
    for (const re of DISTANCE_PATTERNS) if (re.test(clean)) return 'distance';
    for (const re of SPRINT_PATTERNS) if (re.test(clean)) return 'sprint';
    return 'other';
  }

  function sanitizeFilename(str) {
    return (str || '')
      .replace(/[\\/:*?"<>|%]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80);
  }

  function parseClockSeconds(str) {
    const s = (str || '').trim();
    // Matches "12.34", "0.0", "1:23.45", "12:34"
    let m = s.match(/^(\d{1,2}):(\d{2}(?:\.\d+)?)$/);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
    m = s.match(/^(\d{1,3}\.\d{1,2})$/);
    if (m) return Number(m[1]);
    return null;
  }

  function extractBoardState(customSelector, heatSelector) {
    let eventTitle = '';
    let heatText = '';
    let clockSeconds = null;

    if (customSelector) {
      const el = document.querySelector(customSelector);
      if (el && el.textContent.trim()) eventTitle = el.textContent.trim();
    }
    if (heatSelector) {
      const el = document.querySelector(heatSelector);
      if (el && el.textContent.trim()) heatText = el.textContent.trim();
    }

    if (!eventTitle) {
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
        if (kind === 'sprint' || kind === 'distance') {
          eventTitle = t;
          break;
        }
      }
    }

    const lines = (document.body?.innerText || '')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);

    for (const line of lines) {
      if (line.includes('OBS Auto-Switcher') || line.startsWith('Detected:') || line.startsWith('Audio')) continue;
      if (!eventTitle) {
        const kind = classifyEvent(line);
        if (kind === 'sprint' || kind === 'distance') eventTitle = line;
      }
      if (!heatText) {
        const match = line.match(HEAT_PATTERN);
        if (match) heatText = match[0];
      }
      if (clockSeconds === null) {
        const c = parseClockSeconds(line);
        if (c !== null) clockSeconds = c;
      }
    }

    if (eventTitle && heatText && eventTitle.toLowerCase().includes(heatText.toLowerCase())) {
      heatText = '';
    }

    return { eventTitle, heatText, clockSeconds };
  }

  // --- Floating Control Panel ---
  const saved = (() => {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch { return {}; }
  })();

  const panel = document.createElement('div');
  panel.style.cssText = [
    'position:fixed', 'bottom:14px', 'right:14px', 'z-index:999999',
    'width:305px', 'background:#0f172a', 'color:#f8fafc',
    'border:1px solid #334155', 'border-radius:10px', 'padding:10px',
    'font:12px/1.4 system-ui,sans-serif', 'box-shadow:0 10px 25px rgba(0,0,0,0.45)'
  ].join(';');

  const inputStyle = 'width:100%;margin-bottom:5px;padding:5px;border-radius:5px;border:1px solid #334155;background:#1e293b;color:#fff;box-sizing:border-box;';

  panel.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
      <strong>OBS Auto-Switcher</strong>
      <div style="display:flex;align-items:center;gap:6px;">
        <span id="ftfObsStatus" style="font-size:11px;color:#94a3b8;">Disconnected</span>
        <button id="ftfMinBtn" title="Minimize" style="background:#334155;color:#fff;border:none;border-radius:4px;padding:1px 6px;cursor:pointer;">–</button>
      </div>
    </div>
    <div id="ftfBody">
      <input id="ftfObsUrl" placeholder="ws://127.0.0.1:4455" style="${inputStyle}">
      <input id="ftfObsPass" type="password" placeholder="OBS Password (optional)" style="${inputStyle}">
      <input id="ftfSprintScene" placeholder="Sprint Scene Name" style="${inputStyle}">
      <input id="ftfDistScene" placeholder="Distance Scene Name" style="${inputStyle}">
      <input id="ftfOtherScene" placeholder="Fallback Scene (optional)" style="${inputStyle}">
      <input id="ftfSelector" placeholder="Event CSS Selector (optional)" style="${inputStyle}">
      <input id="ftfHeatSelector" placeholder="Heat CSS Selector (optional)" style="${inputStyle}">
      <div style="display:flex;gap:5px;margin-bottom:5px;">
        <input id="ftfAudioInput" placeholder="OBS Audio Source (e.g. USB)" style="flex:2;padding:5px;border-radius:5px;border:1px solid #334155;background:#1e293b;color:#fff;box-sizing:border-box;">
        <input id="ftfPeakDb" type="number" step="1" placeholder="-6 dB" title="Gun Peak Threshold (dB)" style="flex:1;padding:5px;border-radius:5px;border:1px solid #334155;background:#1e293b;color:#fff;box-sizing:border-box;">
      </div>
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:4px;font-size:11px;color:#cbd5e1;cursor:pointer;">
        <input id="ftfRenameRec" type="checkbox">
        Auto-set OBS Recording Filename
      </label>
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:4px;font-size:11px;color:#cbd5e1;cursor:pointer;">
        <input id="ftfUseReplay" type="checkbox">
        Save 5s Replay Buffer on Gun Peak
      </label>
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:4px;font-size:11px;color:#cbd5e1;cursor:pointer;">
        <input id="ftfStopOnNext" type="checkbox">
        Auto-stop Rec on Event/Heat Change
      </label>
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:4px;font-size:11px;color:#cbd5e1;cursor:pointer;">
        <input id="ftfStopOnZero" type="checkbox">
        Auto-stop Rec on Clock Reset (0.0)
      </label>
      <label style="display:flex;align-items:center;gap:6px;margin-bottom:6px;font-size:11px;color:#cbd5e1;cursor:pointer;">
        <input id="ftfRecallGun" type="checkbox">
        Auto-stop on Recall Gun (1.5–10s)
      </label>
      <div style="display:flex;gap:5px;margin-bottom:5px;">
        <button id="ftfConnectBtn" style="flex:1;padding:6px;border:none;border-radius:5px;background:#38bdf8;color:#0f172a;font-weight:700;cursor:pointer;">Connect</button>
        <button id="ftfToggleBtn" style="flex:1;padding:6px;border:none;border-radius:5px;background:#334155;color:#fff;font-weight:600;cursor:pointer;">Scene: OFF</button>
        <button id="ftfGunBtn" style="flex:1;padding:6px;border:none;border-radius:5px;background:#334155;color:#fff;font-weight:600;cursor:pointer;">Gun: OFF</button>
      </div>
      <button id="ftfFalseStartBtn" style="width:100%;margin-bottom:6px;padding:6px;border:none;border-radius:5px;background:#ef4444;color:#fff;font-weight:700;cursor:pointer;">False Start (Stop &amp; Re-Arm)</button>
      <div id="ftfAudioMeter" style="font-size:11px;color:#94a3b8;margin-bottom:3px;">Audio Peak: — dB</div>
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
  const heatSelectorEl = panel.querySelector('#ftfHeatSelector');
  const audioInputEl = panel.querySelector('#ftfAudioInput');
  const peakDbEl = panel.querySelector('#ftfPeakDb');
  const renameRecEl = panel.querySelector('#ftfRenameRec');
  const useReplayEl = panel.querySelector('#ftfUseReplay');
  const stopOnNextEl = panel.querySelector('#ftfStopOnNext');
  const stopOnZeroEl = panel.querySelector('#ftfStopOnZero');
  const recallGunEl = panel.querySelector('#ftfRecallGun');
  const statusEl = panel.querySelector('#ftfObsStatus');
  const connectBtn = panel.querySelector('#ftfConnectBtn');
  const toggleBtn = panel.querySelector('#ftfToggleBtn');
  const gunBtn = panel.querySelector('#ftfGunBtn');
  const falseStartBtn = panel.querySelector('#ftfFalseStartBtn');
  const audioMeterEl = panel.querySelector('#ftfAudioMeter');
  const liveInfoEl = panel.querySelector('#ftfLiveInfo');

  obsUrlEl.value = saved.obsUrl || 'ws://127.0.0.1:4455';
  sprintEl.value = saved.sprintScene || '';
  distEl.value = saved.distScene || '';
  otherEl.value = saved.otherScene || '';
  selectorEl.value = saved.selector || '';
  heatSelectorEl.value = saved.heatSelector || '';
  audioInputEl.value = saved.audioInput || 'USB';
  peakDbEl.value = saved.peakDb !== undefined ? saved.peakDb : '-25';
  renameRecEl.checked = saved.renameRec !== undefined ? Boolean(saved.renameRec) : true;
  useReplayEl.checked = saved.useReplay !== undefined ? Boolean(saved.useReplay) : true;
  stopOnNextEl.checked = saved.stopOnNext !== undefined ? Boolean(saved.stopOnNext) : true;
  stopOnZeroEl.checked = saved.stopOnZero !== undefined ? Boolean(saved.stopOnZero) : true;
  recallGunEl.checked = saved.recallGun !== undefined ? Boolean(saved.recallGun) : false;
  let autoEnabled = Boolean(saved.autoEnabled);
  let gunEnabled = Boolean(saved.gunEnabled);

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
      heatSelector: heatSelectorEl.value,
      audioInput: audioInputEl.value,
      peakDb: peakDbEl.value,
      renameRec: renameRecEl.checked,
      useReplay: useReplayEl.checked,
      stopOnNext: stopOnNextEl.checked,
      stopOnZero: stopOnZeroEl.checked,
      recallGun: recallGunEl.checked,
      autoEnabled,
      gunEnabled
    }));
  }
  [
    obsUrlEl, sprintEl, distEl, otherEl, selectorEl, heatSelectorEl,
    audioInputEl, peakDbEl, renameRecEl, useReplayEl, stopOnNextEl, stopOnZeroEl, recallGunEl
  ].forEach(el => el.addEventListener('change', save));

  function updateToggleUI() {
    toggleBtn.textContent = autoEnabled ? 'Scene: ON' : 'Scene: OFF';
    toggleBtn.style.background = autoEnabled ? '#22c55e' : '#334155';
    toggleBtn.style.color = autoEnabled ? '#0f172a' : '#fff';

    gunBtn.textContent = gunEnabled ? 'Gun: ON' : 'Gun: OFF';
    gunBtn.style.background = gunEnabled ? '#f59e0b' : '#334155';
    gunBtn.style.color = gunEnabled ? '#0f172a' : '#fff';
  }
  updateToggleUI();

  // --- OBS WebSocket v5 Client ---
  let ws = null;
  let obsReady = false;
  let reqId = 1;
  let isRecording = false;
  let gunStartTime = 0;
  let rearmCooldownUntil = 0;
  let sawRunningClock = false;

  async function sha256Base64(str) {
    const buf = new TextEncoder().encode(str);
    const hash = await crypto.subtle.digest('SHA-256', buf);
    return btoa(String.fromCharCode(...new Uint8Array(hash)));
  }

  function sendObsRequest(requestType, requestData = {}) {
    if (!obsReady || !ws) return;
    ws.send(JSON.stringify({
      op: 6,
      d: { requestType, requestId: `ftf_${reqId++}`, requestData }
    }));
  }

  function stopAndRearm(reason) {
    if (!obsReady) return;
    if (isRecording) {
      sendObsRequest('StopRecord');
    }
    gunStartTime = 0;
    sawRunningClock = false;
    rearmCooldownUntil = Date.now() + 1500;
    if (gunEnabled && useReplayEl.checked) {
      sendObsRequest('StartReplayBuffer');
    }
    audioMeterEl.textContent = `${reason} -> Stopped & Re-Armed`;
    audioMeterEl.style.color = '#ef4444';
  }

  falseStartBtn.addEventListener('click', () => stopAndRearm('False Start'));

  toggleBtn.addEventListener('click', () => {
    autoEnabled = !autoEnabled;
    save();
    updateToggleUI();
    if (autoEnabled) checkAndSwitch(true);
  });

  gunBtn.addEventListener('click', () => {
    gunEnabled = !gunEnabled;
    save();
    updateToggleUI();
    if (gunEnabled && obsReady && useReplayEl.checked) {
      sendObsRequest('StartReplayBuffer');
    }
  });

  function handleVolumeMeters(inputs) {
    const target = audioInputEl.value.trim().toLowerCase();
    if (!target || !Array.isArray(inputs)) return;

    const match = inputs.find(i => (i.inputName || '').toLowerCase().includes(target));
    if (!match || !Array.isArray(match.inputLevelsMul)) return;

    let maxLinear = 0;
    for (const ch of match.inputLevelsMul) {
      const val = Array.isArray(ch) ? (ch[1] ?? ch[0] ?? 0) : 0;
      if (val > maxLinear) maxLinear = val;
    }

    const db = maxLinear > 0 ? 20 * Math.log10(maxLinear) : -100;
    const thresholdDb = Number(peakDbEl.value);

    if (Date.now() > rearmCooldownUntil) {
      audioMeterEl.textContent = `Audio (${match.inputName}): ${db.toFixed(1)} dB${isRecording ? ' [REC]' : ''}`;
      audioMeterEl.style.color = db >= thresholdDb ? '#f59e0b' : '#94a3b8';
    }

    if (!gunEnabled || !obsReady || Number.isNaN(thresholdDb) || db < thresholdDb) return;

    const now = Date.now();
    if (now < rearmCooldownUntil) return;

    if (!isRecording) {
      gunStartTime = now;
      sawRunningClock = false;
      rearmCooldownUntil = now + 1500;
      if (useReplayEl.checked) sendObsRequest('SaveReplayBuffer');
      sendObsRequest('StartRecord');
      audioMeterEl.textContent = `GUN PEAK (${db.toFixed(1)} dB) -> Recording!`;
      audioMeterEl.style.color = '#22c55e';
    } else if (recallGunEl.checked && gunStartTime > 0 && now - gunStartTime <= 10000) {
      stopAndRearm('Recall Gun');
    }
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
        const identify = { rpcVersion: 1, eventSubscriptions: 2047 | 65536 };
        if (auth) {
          const secret = await sha256Base64(obsPassEl.value + auth.salt);
          identify.authentication = await sha256Base64(secret + auth.challenge);
        }
        ws.send(JSON.stringify({ op: 1, d: identify }));
      } else if (msg.op === 2) {
        obsReady = true;
        statusEl.textContent = 'Connected';
        statusEl.style.color = '#22c55e';
        sendObsRequest('GetRecordStatus');
        if (gunEnabled && useReplayEl.checked) {
          sendObsRequest('StartReplayBuffer');
        }
        checkAndSwitch(true);
      } else if (msg.op === 7 && msg.d.requestType === 'GetRecordStatus') {
        isRecording = Boolean(msg.d.responseData?.outputActive);
      } else if (msg.op === 5) {
        if (msg.d.eventType === 'InputVolumeMeters') {
          handleVolumeMeters(msg.d.eventData?.inputs);
        } else if (msg.d.eventType === 'RecordStateChanged') {
          isRecording = Boolean(msg.d.eventData?.outputActive);
          if (!isRecording) {
            gunStartTime = 0;
            sawRunningClock = false;
          }
        }
      }
    };

    ws.onclose = () => {
      obsReady = false;
      isRecording = false;
      statusEl.textContent = 'Disconnected';
      statusEl.style.color = '#ef4444';
    };
  }

  connectBtn.addEventListener('click', connectOBS);

  function setOBSRecordingFilename(eventTitle, heatText) {
    const prefix = sanitizeFilename([eventTitle, heatText].filter(Boolean).join('_'));
    if (!prefix) return;
    sendObsRequest('SetProfileParameter', {
      parameterCategory: 'Output',
      parameterName: 'FilenameFormatting',
      parameterValue: `${prefix}_%CCYY-%MM-%DD_%hh-%mm-%ss`
    });
  }

  let lastKey = '';
  function checkAndSwitch(force = false) {
    const { eventTitle, heatText, clockSeconds } = extractBoardState(
      selectorEl.value.trim(),
      heatSelectorEl.value.trim()
    );

    // Check clock reset to 0.0 while recording
    if (isRecording && clockSeconds !== null) {
      if (clockSeconds >= 2.0) {
        sawRunningClock = true;
      } else if (stopOnZeroEl.checked && sawRunningClock && clockSeconds <= 0.1) {
        stopAndRearm('Clock Reset (0.0)');
      }
    }

    if (!eventTitle) return;

    const key = `${eventTitle}||${heatText}`;
    if (!force && key === lastKey) return;

    const hadPreviousEvent = Boolean(lastKey);
    lastKey = key;

    const kind = classifyEvent(eventTitle);
    const label = [eventTitle, heatText].filter(Boolean).join(' - ');
    liveInfoEl.textContent = `Detected: ${label} (${kind.toUpperCase()})`;

    if (!obsReady) return;

    // Auto-stop current recording when moving to a new event/heat
    if (!force && hadPreviousEvent && stopOnNextEl.checked && isRecording) {
      stopAndRearm('Next Event/Heat');
    }

    if (renameRecEl.checked) {
      setOBSRecordingFilename(eventTitle, heatText);
    }

    if (!autoEnabled) return;
    if (kind === 'sprint' && sprintEl.value.trim()) {
      sendObsRequest('SetCurrentProgramScene', { sceneName: sprintEl.value.trim() });
    } else if (kind === 'distance' && distEl.value.trim()) {
      sendObsRequest('SetCurrentProgramScene', { sceneName: distEl.value.trim() });
    } else if (kind === 'other' && otherEl.value.trim()) {
      sendObsRequest('SetCurrentProgramScene', { sceneName: otherEl.value.trim() });
    }
  }

  const observer = new MutationObserver(() => checkAndSwitch(false));
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  setInterval(() => checkAndSwitch(false), 500);
})();
