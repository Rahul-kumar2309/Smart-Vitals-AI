# Smart Vitals AI

> Real-time IoT health monitoring system powered by ESP32, FastAPI, and Google Gemini AI.

![Architecture](https://img.shields.io/badge/ESP32-WebSocket-blue?style=flat-square)
![Backend](https://img.shields.io/badge/FastAPI-0.115-009688?style=flat-square)
![AI](https://img.shields.io/badge/Gemini_2.0_Flash-AI_Chat-purple?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-green?style=flat-square)

---

## Overview

**Smart Vitals AI** is an end-to-end IoT health monitoring platform that streams real-time patient vitals from an ESP32 microcontroller to a web dashboard over Wi-Fi. It features live sensor data visualization, automatic fall detection with buzzer alerts, a computed health risk score, and an AI-powered health assistant chatbot (**Dr. Aria**) backed by Google Gemini.

### Architecture

```
ESP32  ──ws──▶  /ws/device  ──bridge──▶  /ws/frontend  ──ws──▶  Browser
Browser ──ws──▶ /ws/frontend ──"STOP_ALARM"──▶ /ws/device ──ws──▶ ESP32
```

---

## Features

- **Real-Time Vitals Streaming** — Body temperature (DS18B20) and motion data (MPU6050) pushed every second via WebSocket.
- **Fall Detection** — MPU6050 accelerometer-based fall detection with configurable G-force threshold, triggering both hardware buzzer and browser siren alerts.
- **Health Risk Score** — Automatic composite risk score (0–100%) computed from temperature, heart rate, SpO2, and fall events.
- **AI Health Assistant (Dr. Aria)** — Conversational chatbot powered by Google Gemini 2.0 Flash with full context of live patient vitals.
- **Live Dashboard** — Responsive glass-morphism UI with Chart.js vitals graphs, G-force motion chart, and real-time status indicators.
- **Remote Alarm Control** — Mute the ESP32 buzzer directly from the browser dashboard.
- **Demo Mode** — Simulated heart rate and SpO2 data for testing without hardware.
- **SQLite Persistence** — All readings stored locally for historical review via REST API.
- **Medication Reminders** — Create and manage active reminders through the API.

---

## Hardware Requirements

| Component | ESP32 Pin | Notes |
|---|---|---|
| **MPU6050** VCC | 5V (VIN) | Accelerometer / Gyroscope |
| **MPU6050** GND | GND | |
| **MPU6050** SDA | GPIO 21 | I2C Data |
| **MPU6050** SCL | GPIO 22 | I2C Clock |
| **MPU6050** AD0 | GND | Sets I2C address to 0x68 |
| **DS18B20** VCC | 3.3V | Digital temperature sensor |
| **DS18B20** GND | GND | |
| **DS18B20** DAT | GPIO 4 | + 4.7kΩ pull-up to VCC |
| **Buzzer** VCC | 3.3V (or 5V) | Active buzzer |
| **Buzzer** GND | GND | |
| **Buzzer** I/O | GPIO 15 | Active LOW signal |
| **Button** Leg 1 | GPIO 5 | INPUT_PULLUP |
| **Button** Leg 2 | GND | Diagonal opposite leg |

---

## Project Structure

```
smart-health-monitor/
├── backend/
│   └── main.py                  # FastAPI server, WebSocket bridge, Gemini chatbot
├── esp32_firmware/
│   └── smart_health_monitor.ino # Arduino firmware for ESP32
├── frontend/
│   ├── index.html               # Dashboard HTML
│   ├── style.css                # Glass-morphism styles
│   └── app.js                   # WebSocket client, charts, UI logic
├── requirements.txt             # Python dependencies
└── README.md
```

---

## Getting Started

### Prerequisites

- **Python 3.9+**
- **Arduino IDE** (with ESP32 board support)
- **ESP32 Dev Module** with the sensors wired as shown above
- **Google Gemini API Key** (for the AI chatbot)

### 1. Clone the Repository

```bash
git clone https://github.com/Rahul-kumar2309/Health-Monitering-System.git
cd Health-Monitering-System
```

### 2. Set Up the Backend

```bash
# Create & activate a virtual environment
python -m venv .venv

# Windows
.venv\Scripts\Activate.ps1

# macOS/Linux
source .venv/bin/activate

# Install dependencies
pip install -r requirements.txt
```

### 3. Configure Environment Variables

Create a `.env` file in the project root:

```env
GEMINI_API_KEY=your_google_gemini_api_key_here
```

> Get your API key from [Google AI Studio](https://aistudio.google.com/apikey).

### 4. Flash the ESP32 Firmware

1. Open `esp32_firmware/smart_health_monitor.ino` in Arduino IDE.
2. Install the required libraries via **Library Manager**:
   - `WebSockets` by Markus Sattler (v2.4.x+)
   - `ArduinoJson` by Benoit Blanchon (v6.x or v7.x)
   - `OneWire` by Paul Stoffregen
   - `DallasTemperature` by Miles Burton
3. Update the Wi-Fi and server configuration at the top of the file:
   ```cpp
   const char *WIFI_SSID     = "your_wifi_name";
   const char *WIFI_PASSWORD = "your_wifi_password";
   const char *WS_HOST       = "your_pc_ip_address";  // e.g. 192.168.1.100
   const int   WS_PORT       = 8000;
   ```
4. Select **Board → ESP32 Dev Module** and upload.

### 5. Run the Server

```bash
cd smart-health-monitor
uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload
```

### 6. Open the Dashboard

Navigate to [http://localhost:8000](http://localhost:8000) in your browser.

---

## API Reference

| Method | Endpoint | Description |
|---|---|---|
| `WebSocket` | `/ws/device` | ESP32 device connection (sends vitals JSON) |
| `WebSocket` | `/ws/frontend` | Browser dashboard connection (receives vitals, sends commands) |
| `GET` | `/api/history` | Last 50 readings from the database |
| `GET` | `/api/reminders` | Active medication reminders |
| `POST` | `/api/reminders?title=...&time=...` | Create a new reminder |
| `POST` | `/api/chat` | Send a message to Dr. Aria (body: `{message, history}`) |

### Vitals JSON (ESP32 → Backend)

```json
{
  "device_id": "PATIENT_001",
  "temp": 36.7,
  "fall_detected": false,
  "g_force": 1.012
}
```

---

## Health Risk Score

The system computes a composite risk score (0–100%) based on:

| Vital | Condition | Score |
|---|---|---|
| Temperature | > 39.0°C | +30 |
| | > 38.0°C | +20 |
| | > 37.5°C | +10 |
| | < 35.0°C | +25 |
| Heart Rate | > 120 BPM | +30 |
| | > 100 BPM | +15 |
| | < 50 BPM | +25 |
| | < 60 BPM | +10 |
| SpO2 | < 90% | +25 |
| | < 94% | +15 |
| | < 96% | +5 |
| Fall Detected | Yes | +30 |

- **≥ 70%** — Critical: Seek immediate medical attention
- **≥ 40%** — Elevated: Monitor closely

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Firmware** | C++ / Arduino (ESP32) |
| **Sensors** | DS18B20 (temp), MPU6050 (accelerometer), Active Buzzer, Push Button |
| **Communication** | WebSocket (Wi-Fi) |
| **Backend** | Python, FastAPI, SQLite |
| **AI** | Google Gemini 2.0 Flash |
| **Frontend** | HTML, Tailwind CSS, Chart.js, vanilla JavaScript |

---

## Troubleshooting

| Issue | Solution |
|---|---|
| ESP32 won't connect to Wi-Fi | Verify SSID/password. Ensure 2.4 GHz network (ESP32 doesn't support 5 GHz). |
| WebSocket disconnects | Check that `WS_HOST` in the firmware matches your PC's IP on the same network. |
| Dr. Aria returns API key error | Ensure `GEMINI_API_KEY` is set in your `.env` file or environment variables. |
| Temperature reads -127°C | Check DS18B20 wiring and the 4.7kΩ pull-up resistor on the data line. |
| No fall detection | Verify MPU6050 I2C connection (SDA → GPIO 21, SCL → GPIO 22, AD0 → GND). |

---

## License

This project is open-source and available under the [MIT License](LICENSE).
