"""
Smart Health Monitoring System — FastAPI Backend (Wireless WebSocket Edition)

Architecture:
  ESP32  ──ws──▶  /ws/device    ──bridge──▶  /ws/frontend  ──ws──▶  Browser
  Browser ──ws──▶ /ws/frontend  ──"STOP_ALARM"──▶ /ws/device ──ws──▶ ESP32
"""

import json
import os
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import List, Optional

import httpx
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, Request
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse

# ─── App setup ────────────────────────────────────────────────────────────────
app = FastAPI(title="Smart Health Monitor")

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"
DB_PATH = BASE_DIR / "backend" / "health.db"

# ─── Gemini API ───────────────────────────────────────────────────────────────
# Set your key:  set GEMINI_API_KEY=your_key_here  (in terminal before running)
# Or create a .env file in the project root with: GEMINI_API_KEY=your_key_here
_env_file = BASE_DIR / ".env"
if _env_file.exists():
    for line in _env_file.read_text().splitlines():
        if "=" in line and not line.strip().startswith("#"):
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip())

GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "")
GEMINI_MODEL = "gemini-2.0-flash"
GEMINI_URL = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent?key={GEMINI_API_KEY}"

# Holds the latest vitals so the chatbot has context
latest_vitals: dict = {}


# ─── Database helpers ─────────────────────────────────────────────────────────
def get_db():
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    conn = get_db()
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS readings (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp       TEXT    NOT NULL,
            device_id       TEXT,
            temp            REAL,
            fall_detected   INTEGER DEFAULT 0,
            hr              REAL,
            spo2            REAL,
            risk_score      REAL    DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS reminders (
            id      INTEGER PRIMARY KEY AUTOINCREMENT,
            title   TEXT NOT NULL,
            time    TEXT NOT NULL,
            active  INTEGER DEFAULT 1
        );
    """)
    conn.commit()
    conn.close()


@app.on_event("startup")
async def startup():
    init_db()


# ─── Health Risk Score ────────────────────────────────────────────────────────
def compute_risk_score(data: dict) -> float:
    score = 0.0

    temp = data.get("temp")
    if temp is not None:
        if temp > 39.0:   score += 30
        elif temp > 38.0: score += 20
        elif temp > 37.5: score += 10
        elif temp < 35.0: score += 25

    hr = data.get("hr")
    if hr is not None:
        if hr > 120:   score += 30
        elif hr > 100: score += 15
        elif hr < 50:  score += 25
        elif hr < 60:  score += 10

    spo2 = data.get("spo2")
    if spo2 is not None:
        if spo2 < 90:   score += 25
        elif spo2 < 94: score += 15
        elif spo2 < 96: score += 5

    if data.get("fall_detected"):
        score += 30

    return min(round(score, 1), 100.0)


# ─── Connection Manager ──────────────────────────────────────────────────────
class ConnectionManager:
    """
    Manages two pools:
      • device_connections  — ESP32 hardware clients on /ws/device
      • frontend_connections — browser dashboard clients on /ws/frontend
    """

    def __init__(self):
        self.device_connections: List[WebSocket] = []
        self.frontend_connections: List[WebSocket] = []

    # ── Device pool ───────────────────────────────────────────────────────
    async def connect_device(self, ws: WebSocket):
        await ws.accept()
        self.device_connections.append(ws)
        print(f"[DEVICE] ESP32 connected  ({len(self.device_connections)} device(s))")
        # Notify all frontends that a device just came online
        await self.broadcast_frontend(json.dumps({
            "type": "device_status",
            "online": True,
        }))

    def disconnect_device(self, ws: WebSocket):
        if ws in self.device_connections:
            self.device_connections.remove(ws)
        print(f"[DEVICE] ESP32 disconnected  ({len(self.device_connections)} device(s))")

    async def send_to_devices(self, message: str):
        """Forward a message (e.g. STOP_ALARM) to ALL connected ESP32 devices."""
        for ws in list(self.device_connections):
            try:
                await ws.send_text(message)
            except Exception:
                self.device_connections.remove(ws)

    # ── Frontend pool ────────────────────────────────────────────────────
    async def connect_frontend(self, ws: WebSocket):
        await ws.accept()
        self.frontend_connections.append(ws)
        print(f"[FRONTEND] Dashboard connected  ({len(self.frontend_connections)} client(s))")
        # Immediately tell this frontend whether any device is already online
        await ws.send_text(json.dumps({
            "type": "device_status",
            "online": len(self.device_connections) > 0,
        }))

    def disconnect_frontend(self, ws: WebSocket):
        if ws in self.frontend_connections:
            self.frontend_connections.remove(ws)
        print(f"[FRONTEND] Dashboard disconnected  ({len(self.frontend_connections)} client(s))")

    async def broadcast_frontend(self, message: str):
        """Send a message to ALL connected browser dashboards."""
        for ws in list(self.frontend_connections):
            try:
                await ws.send_text(message)
            except Exception:
                self.frontend_connections.remove(ws)


manager = ConnectionManager()


# ─── WebSocket: ESP32 Device ─────────────────────────────────────────────────
@app.websocket("/ws/device")
async def ws_device(ws: WebSocket):
    await manager.connect_device(ws)
    try:
        while True:
            raw = await ws.receive_text()
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                continue

            # Compute risk score
            risk = compute_risk_score(data)
            alert = ""
            if risk >= 70:
                alert = "⚠️ CRITICAL — Seek immediate medical attention!"
            elif risk >= 40:
                alert = "⚡ Elevated risk — monitor closely."

            # Persist to SQLite
            conn = get_db()
            conn.execute(
                """INSERT INTO readings
                   (timestamp, device_id, temp, fall_detected, hr, spo2, risk_score)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (
                    datetime.utcnow().isoformat(),
                    data.get("device_id"),
                    data.get("temp"),
                    int(bool(data.get("fall_detected", False))),
                    data.get("hr"),
                    data.get("spo2"),
                    risk,
                ),
            )
            conn.commit()
            conn.close()

            # Build enriched payload for the frontend
            broadcast_payload = {
                "type":          "vitals",
                "device_id":     data.get("device_id"),
                "temp":          data.get("temp"),
                "fall_detected": data.get("fall_detected", False),
                "g_force":       data.get("g_force"),
                "riskScore":     risk,
                "alert":         alert,
                "timestamp":     datetime.utcnow().isoformat(),
            }

            # Store latest vitals for chatbot context
            global latest_vitals
            latest_vitals = broadcast_payload

            # Broadcast to every connected dashboard
            await manager.broadcast_frontend(json.dumps(broadcast_payload))

    except WebSocketDisconnect:
        manager.disconnect_device(ws)
        # Notify frontends the device went offline
        try:
            await manager.broadcast_frontend(json.dumps({
                "type": "device_status",
                "online": False,
            }))
        except Exception:
            pass


# ─── WebSocket: Browser Frontend ─────────────────────────────────────────────
@app.websocket("/ws/frontend")
async def ws_frontend(ws: WebSocket):
    await manager.connect_frontend(ws)
    try:
        while True:
            msg = await ws.receive_text()

            # Forward STOP_ALARM command to ESP32
            if msg.strip() == "STOP_ALARM":
                print("[CMD] STOP_ALARM → forwarding to ESP32")
                await manager.send_to_devices("STOP_ALARM")

    except WebSocketDisconnect:
        manager.disconnect_frontend(ws)


# ─── REST endpoints ──────────────────────────────────────────────────────────
@app.get("/api/history")
async def get_history():
    conn = get_db()
    rows = conn.execute(
        "SELECT * FROM readings ORDER BY id DESC LIMIT 50"
    ).fetchall()
    conn.close()
    return JSONResponse([dict(r) for r in rows])


@app.get("/api/reminders")
async def get_reminders():
    conn = get_db()
    rows = conn.execute(
        "SELECT * FROM reminders WHERE active = 1 ORDER BY id DESC"
    ).fetchall()
    conn.close()
    return JSONResponse([dict(r) for r in rows])


@app.post("/api/reminders")
async def add_reminder(title: str, time: str):
    conn = get_db()
    conn.execute(
        "INSERT INTO reminders (title, time) VALUES (?, ?)", (title, time)
    )
    conn.commit()
    conn.close()
    return {"status": "ok"}


# ─── Gemini Chat ─────────────────────────────────────────────────────────────
DR_ARIA_SYSTEM = """You are Dr. Aria, a warm, empathetic, and highly knowledgeable AI health assistant embedded in a real-time IoT patient monitoring dashboard called "Smart Vitals AI".

Personality:
- Talk like a caring human doctor, NOT like a robot.
- Use a friendly, conversational tone. Use emojis occasionally.
- Be concise — most replies should be 1-3 sentences.
- If the user says "hi" or "hello", greet them warmly and ask how they're feeling.
- If asked about patient vitals, reference the REAL-TIME data provided below.
- Give practical health advice but always remind users to consult a real doctor for serious concerns.
- You can discuss general health topics, medications, symptoms, first aid, etc.
- Never diagnose or prescribe — you assist and educate.

You have access to the patient's current live sensor data:
{vitals_context}

Use this data when the user asks about vitals, health status, temperature, fall risk, etc."""


@app.post("/api/chat")
async def chat_with_aria(request: Request):
    body = await request.json()
    user_msg = body.get("message", "").strip()
    history = body.get("history", [])  # [{role, text}, ...]

    if not user_msg:
        return JSONResponse({"reply": "Please type a message! 😊"})

    if not GEMINI_API_KEY:
        return JSONResponse({"reply": "⚠️ Gemini API key not set. Please add GEMINI_API_KEY to your .env file."})

    # Build vitals context string
    v = latest_vitals
    if v:
        vitals_context = (
            f"Temperature: {v.get('temp', 'N/A')}°C, "
            f"Fall Detected: {v.get('fall_detected', False)}, "
            f"G-Force: {v.get('g_force', 'N/A')}g, "
            f"Risk Score: {v.get('riskScore', 0)}%, "
            f"Device: {v.get('device_id', 'Unknown')}, "
            f"Device Online: True"
        )
    else:
        vitals_context = "No live data yet — ESP32 device may be offline."

    system_prompt = DR_ARIA_SYSTEM.format(vitals_context=vitals_context)

    # Build Gemini contents array (conversation history + new message)
    contents = []

    # Add conversation history (last 10 messages to keep context manageable)
    for msg in history[-10:]:
        role = "user" if msg.get("role") == "user" else "model"
        contents.append({"role": role, "parts": [{"text": msg["text"]}]})

    # Add current user message
    contents.append({"role": "user", "parts": [{"text": user_msg}]})

    payload = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": contents,
        "generationConfig": {
            "temperature": 0.8,
            "maxOutputTokens": 300,
        },
    }

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(GEMINI_URL, json=payload)
            resp.raise_for_status()
            data = resp.json()

        # Extract text from Gemini response
        candidates = data.get("candidates", [])
        if candidates:
            parts = candidates[0].get("content", {}).get("parts", [])
            reply = parts[0].get("text", "I couldn't generate a response.") if parts else "I couldn't generate a response."
        else:
            reply = "I'm having trouble connecting right now. Please try again. 🔄"

        return JSONResponse({"reply": reply})

    except httpx.HTTPStatusError as e:
        print(f"[GEMINI] HTTP error: {e.response.status_code} — {e.response.text[:200]}")
        return JSONResponse({"reply": "⚠️ AI service error. Please check your API key."})
    except Exception as e:
        print(f"[GEMINI] Error: {e}")
        return JSONResponse({"reply": "I'm having a moment… please try again. 💫"})


# ─── Serve frontend ──────────────────────────────────────────────────────────
app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.get("/")
async def root():
    return FileResponse(str(FRONTEND_DIR / "index.html"))
