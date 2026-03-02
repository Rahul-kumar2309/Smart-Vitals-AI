/* ═══════════════════════════════════════════════════════════════════════════
   Smart Vitals AI — Frontend Logic  (Wireless WebSocket Edition)
   Receives real data from backend /ws/frontend, demo mode for HR/SpO2.
   ═══════════════════════════════════════════════════════════════════════════ */

// ─── State ───────────────────────────────────────────────────────────────────
let ws = null;
let wsConnected = false;
let demoInterval = null;
let emergencyActive = false;
let sirenOsc = null;
let sirenCtx = null;

const state = {
    hr: null,
    spo2: null,
    temp: null,
    gForce: null,
    fallDetected: false,
    riskScore: 0,
    deviceOnline: false,
};

// ─── DOM refs ────────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);

const valHR        = $('valHR');
const valSpO2      = $('valSpO2');
const valTemp      = $('valTemp');
const tempSource   = $('tempSource');
const riskBadge    = $('riskBadge');
const gForceVal    = $('gForceVal');
const espDot       = $('espDot');
const espText      = $('espText');
const wsDot        = $('wsDot');
const wsStatusEl   = $('wsStatus');
const demoToggle   = $('demoToggle');
const overlay      = $('emergencyOverlay');
const overlayMsg   = $('emergencyMsg');
const muteBtn      = $('muteAlarmBtn');
const chatMessages = $('chatMessages');
const chatInput    = $('chatInput');
const deviceIdEl   = $('deviceId');


/* ═══════════════════════════════════════════════════════════════════════════
   1.  WEBSOCKET CLIENT — Connect to backend /ws/frontend
   ═══════════════════════════════════════════════════════════════════════════ */

function initWebSocket() {
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${protocol}://${location.host}/ws/frontend`);

    ws.onopen = () => {
        wsConnected = true;
        wsDot.classList.remove('offline');
        wsDot.classList.add('online');
        wsStatusEl.textContent = 'Connected';
    };

    ws.onclose = () => {
        wsConnected = false;
        wsDot.classList.remove('online');
        wsDot.classList.add('offline');
        wsStatusEl.textContent = 'Reconnecting…';
        setTimeout(initWebSocket, 3000);
    };

    ws.onerror = () => ws.close();

    ws.onmessage = (evt) => {
        try {
            const msg = JSON.parse(evt.data);
            if (msg.type === 'vitals')        handleVitals(msg);
            if (msg.type === 'device_status') handleDeviceStatus(msg);
        } catch (e) { /* ignore */ }
    };
}


/* ═══════════════════════════════════════════════════════════════════════════
   2.  HANDLE INCOMING VITALS  (from ESP32 via backend)
   ═══════════════════════════════════════════════════════════════════════════ */

function handleVitals(data) {
    // ── Temperature (REAL) ──────────────────────────────────────────────
    if (data.temp !== undefined && data.temp !== null) {
        state.temp = parseFloat(data.temp);
        valTemp.textContent = state.temp.toFixed(1);
        tempSource.textContent = 'LIVE · DS18B20';
        tempSource.className = 'text-xs text-green-400';
    }

    // ── G-Force  ────────────────────────────────────────────────────────
    if (data.g_force !== undefined && data.g_force !== null) {
        state.gForce = parseFloat(data.g_force);
        gForceVal.textContent = state.gForce.toFixed(2) + ' g';
    }

    // ── Device ID ───────────────────────────────────────────────────────
    if (data.device_id && deviceIdEl) {
        deviceIdEl.textContent = data.device_id;
    }

    // ── Risk Score ──────────────────────────────────────────────────────
    if (data.riskScore !== undefined) {
        updateRiskBadge(data.riskScore);
    }

    // ── Fall Detection ──────────────────────────────────────────────────
    if (data.fall_detected === true && !emergencyActive) {
        triggerEmergency();
    }
}


function handleDeviceStatus(msg) {
    state.deviceOnline = msg.online;
    if (msg.online) {
        espDot.classList.remove('offline');
        espDot.classList.add('online');
        espText.textContent = 'ESP32 Online';
    } else {
        espDot.classList.remove('online');
        espDot.classList.add('offline');
        espText.textContent = 'ESP32 Offline';
    }
}


/* ═══════════════════════════════════════════════════════════════════════════
   3.  DEMO MODE — Simulated HR & SpO2 ONLY
   ═══════════════════════════════════════════════════════════════════════════ */

demoToggle.addEventListener('change', () => {
    demoToggle.checked ? startDemo() : stopDemo();
});

function startDemo() {
    stopDemo();
    demoInterval = setInterval(() => {
        state.hr   = Math.floor(Math.random() * 8) + 68;   // 68-75
        state.spo2 = Math.floor(Math.random() * 5) + 95;   // 95-99
        valHR.textContent   = state.hr;
        valSpO2.textContent = state.spo2;
    }, 1200);
}

function stopDemo() {
    if (demoInterval) { clearInterval(demoInterval); demoInterval = null; }
    state.hr = null;
    state.spo2 = null;
    valHR.textContent   = '--';
    valSpO2.textContent = '--';
}


/* ═══════════════════════════════════════════════════════════════════════════
   4.  EMERGENCY / FALL DETECTION
   ═══════════════════════════════════════════════════════════════════════════ */

function triggerEmergency() {
    emergencyActive = true;
    state.fallDetected = true;
    overlay.classList.add('active');
    muteBtn.style.display = 'inline-flex';
    startSiren();
}

function dismissEmergency() {
    emergencyActive = false;
    state.fallDetected = false;
    overlay.classList.remove('active');
    muteBtn.style.display = 'none';
    stopSiren();
}

function muteAlarm() {
    // Send STOP_ALARM to backend → forwarded to ESP32
    if (wsConnected && ws.readyState === WebSocket.OPEN) {
        ws.send('STOP_ALARM');
    }
    dismissEmergency();
}

// ── Browser Siren — aggressive two-tone wailing ─────────────────────────
function startSiren() {
    try {
        sirenCtx = new (window.AudioContext || window.webkitAudioContext)();
        sirenOsc = sirenCtx.createOscillator();
        const gain = sirenCtx.createGain();
        sirenOsc.type = 'sawtooth';
        sirenOsc.frequency.setValueAtTime(440, sirenCtx.currentTime);
        sirenOsc.frequency.linearRampToValueAtTime(880, sirenCtx.currentTime + 0.4);
        sirenOsc.frequency.linearRampToValueAtTime(440, sirenCtx.currentTime + 0.8);
        sirenOsc.frequency.linearRampToValueAtTime(880, sirenCtx.currentTime + 1.2);
        sirenOsc.frequency.linearRampToValueAtTime(440, sirenCtx.currentTime + 1.6);
        sirenOsc.frequency.linearRampToValueAtTime(880, sirenCtx.currentTime + 2.0);
        gain.gain.setValueAtTime(0.28, sirenCtx.currentTime);
        sirenOsc.connect(gain).connect(sirenCtx.destination);
        sirenOsc.start();
        sirenOsc.stop(sirenCtx.currentTime + 2.0);
        sirenOsc.onended = () => { if (emergencyActive) startSiren(); };
    } catch (e) { /* audio blocked */ }
}

function stopSiren() {
    try {
        if (sirenOsc) { sirenOsc.stop(); sirenOsc = null; }
        if (sirenCtx) { sirenCtx.close(); sirenCtx = null; }
    } catch (e) { /* already stopped */ }
}

// Expose to window for inline onclick
window.dismissEmergency = dismissEmergency;
window.muteAlarm = muteAlarm;


/* ═══════════════════════════════════════════════════════════════════════════
   5.  RISK BADGE
   ═══════════════════════════════════════════════════════════════════════════ */

function updateRiskBadge(score) {
    state.riskScore = score;
    riskBadge.textContent = `${score} %`;
    riskBadge.classList.remove('low', 'medium', 'high');
    if (score >= 70)      riskBadge.classList.add('high');
    else if (score >= 40) riskBadge.classList.add('medium');
    else                  riskBadge.classList.add('low');
}


/* ═══════════════════════════════════════════════════════════════════════════
   6.  CHART.JS — Live Vitals Graph
   ═══════════════════════════════════════════════════════════════════════════ */

const MAX_POINTS = 60;
const chartLabels = [];
const hrData   = [];
const spo2Data = [];
const tempData = [];

const vitalsChart = new Chart($('vitalsChart'), {
    type: 'line',
    data: {
        labels: chartLabels,
        datasets: [
            {
                label: 'Heart Rate',
                data: hrData,
                borderColor: '#ff003c',
                backgroundColor: 'rgba(255,0,60,0.08)',
                borderWidth: 2, pointRadius: 0, tension: 0.35, fill: true,
            },
            {
                label: 'SpO2',
                data: spo2Data,
                borderColor: '#00f0ff',
                backgroundColor: 'rgba(0,240,255,0.08)',
                borderWidth: 2, pointRadius: 0, tension: 0.35, fill: true,
            },
            {
                label: 'Temp (°C)',
                data: tempData,
                borderColor: '#39ff14',
                backgroundColor: 'rgba(57,255,20,0.08)',
                borderWidth: 2, pointRadius: 0, tension: 0.35, fill: true,
            },
        ],
    },
    options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 300 },
        interaction: { intersect: false, mode: 'index' },
        scales: {
            x: { display: false },
            y: {
                grid: { color: 'rgba(255,255,255,0.04)' },
                ticks: { color: '#94a3b8', font: { size: 11 } },
                beginAtZero: false,
            },
        },
        plugins: {
            legend: {
                labels: {
                    color: '#94a3b8', usePointStyle: true,
                    pointStyle: 'circle', font: { size: 11 },
                },
            },
        },
    },
});

function pushChartData() {
    const now = new Date();
    chartLabels.push(now.toLocaleTimeString('en-US', { hour12: false }));
    hrData.push(state.hr);
    spo2Data.push(state.spo2);
    tempData.push(state.temp);

    if (chartLabels.length > MAX_POINTS) {
        chartLabels.shift(); hrData.shift(); spo2Data.shift(); tempData.shift();
    }
    vitalsChart.update();
}

setInterval(pushChartData, 1500);


/* ═══════════════════════════════════════════════════════════════════════════
   7.  CHART.JS — MPU6050 G-Force (Hi-Fi Cyberpunk)
   ═══════════════════════════════════════════════════════════════════════════ */

const gforceLabels = [];
const gforceData   = [];

const gforceChart = new Chart($('gforceChart'), {
    type: 'line',
    data: {
        labels: gforceLabels,
        datasets: [{
            label: 'G-Force',
            data: gforceData,
            borderColor: '#bf00ff',
            borderWidth: 2.5,
            pointRadius: 0,
            tension: 0.4,
            fill: true,
            backgroundColor: (ctx) => {
                const chart = ctx.chart;
                const { ctx: canvasCtx, chartArea } = chart;
                if (!chartArea) return 'rgba(191,0,255,0.1)';
                const gradient = canvasCtx.createLinearGradient(
                    0, chartArea.top, 0, chartArea.bottom
                );
                gradient.addColorStop(0, 'rgba(191, 0, 255, 0.25)');
                gradient.addColorStop(0.5, 'rgba(0, 240, 255, 0.08)');
                gradient.addColorStop(1, 'rgba(10, 14, 23, 0)');
                return gradient;
            },
        }],
    },
    options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 200 },
        interaction: { intersect: false, mode: 'index' },
        scales: {
            x: { display: false },
            y: {
                grid: { display: false },
                ticks: {
                    color: 'rgba(191, 0, 255, 0.6)',
                    font: { size: 10, family: "'JetBrains Mono', monospace" },
                    callback: (v) => v.toFixed(1) + 'g',
                },
                beginAtZero: false,
                suggestedMin: 0.5,
                suggestedMax: 2.5,
            },
        },
        plugins: {
            legend: { display: false },
            tooltip: {
                backgroundColor: 'rgba(10,14,23,0.95)',
                borderColor: '#bf00ff',
                borderWidth: 1,
                titleColor: '#bf00ff',
                bodyColor: '#e2e8f0',
                callbacks: {
                    label: (ctx) => `G-Force: ${ctx.parsed.y.toFixed(3)} g`,
                },
            },
        },
    },
});

function pushGForceData() {
    const now = new Date();
    gforceLabels.push(now.toLocaleTimeString('en-US', { hour12: false }));
    gforceData.push(state.gForce);

    if (gforceLabels.length > MAX_POINTS) {
        gforceLabels.shift();
        gforceData.shift();
    }
    gforceChart.update();
}

setInterval(pushGForceData, 1500);


/* ═══════════════════════════════════════════════════════════════════════════
   8.  DR. ARIA — Gemini AI Chatbot
   ═══════════════════════════════════════════════════════════════════════════ */

const chatHistory = [];   // [{role: 'user'|'bot', text: '...'}, ...]
let chatBusy = false;

function addBubble(text, type) {
    const bubble = document.createElement('div');
    bubble.className = `chat-bubble ${type}`;
    bubble.textContent = text;
    chatMessages.appendChild(bubble);
    chatMessages.scrollTop = chatMessages.scrollHeight;
    return bubble;
}

function showTyping() {
    const bubble = document.createElement('div');
    bubble.className = 'chat-bubble bot typing-indicator';
    bubble.innerHTML = '<span>●</span><span>●</span><span>●</span>';
    bubble.id = 'typingBubble';
    chatMessages.appendChild(bubble);
    chatMessages.scrollTop = chatMessages.scrollHeight;
}

function removeTyping() {
    const el = document.getElementById('typingBubble');
    if (el) el.remove();
}

async function sendChat() {
    const text = chatInput.value.trim();
    if (!text || chatBusy) return;

    addBubble(text, 'user');
    chatHistory.push({ role: 'user', text });
    chatInput.value = '';
    chatBusy = true;

    showTyping();

    try {
        const resp = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: text,
                history: chatHistory.slice(-10),
            }),
        });

        const data = await resp.json();
        removeTyping();

        const reply = data.reply || "I couldn't process that. Try again!";
        addBubble(reply, 'bot');
        chatHistory.push({ role: 'bot', text: reply });

    } catch (err) {
        removeTyping();
        const fallback = "I'm having connection issues. Let me try again later. 🔄";
        addBubble(fallback, 'bot');
        chatHistory.push({ role: 'bot', text: fallback });
    }

    chatBusy = false;
}

chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
window.sendChat = sendChat;

window.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
        addBubble(
            "Hello! I'm Dr. Aria, your AI health assistant powered by Gemini. 💠 Ask me anything about health, vitals, or how you're feeling — I'm here to help!",
            'bot'
        );
    }, 500);
});


/* ═══════════════════════════════════════════════════════════════════════════
   9.  INIT
   ═══════════════════════════════════════════════════════════════════════════ */

initWebSocket();
