/*
 * ═══════════════════════════════════════════════════════════════════════════
 *  Smart Health Monitor — ESP32 Firmware (Wi-Fi WebSocket Edition)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *  Wiring Summary:
 *  ┌──────────────┬──────────────────────────────────────────┐
 *  │  Component   │  ESP32 Pin                               │
 *  ├──────────────┼──────────────────────────────────────────┤
 *  │  MPU6050 VCC │  5V (VIN)                                │
 *  │  MPU6050 GND │  GND                                     │
 *  │  MPU6050 SDA │  GPIO 21                                 │
 *  │  MPU6050 SCL │  GPIO 22                                 │
 *  │  MPU6050 AD0 │  GND  (address = 0x68)                   │
 *  ├──────────────┼──────────────────────────────────────────┤
 *  │  DS18B20 VCC │  3.3V                                    │
 *  │  DS18B20 GND │  GND                                     │
 *  │  DS18B20 DAT │  GPIO 4  (+ 4.7kΩ pull-up to VCC)       │
 *  ├──────────────┼──────────────────────────────────────────┤
 *  │  Buzzer VCC  │  3.3V (or 5V if too quiet)               │
 *  │  Buzzer GND  │  GND                                     │
 *  │  Buzzer I/O  │  GPIO 15  (Active LOW)                   │
 *  ├──────────────┼──────────────────────────────────────────┤
 *  │  Button Leg1 │  GPIO 5   (INPUT_PULLUP)                 │
 *  │  Button Leg2 │  GND      (diagonal opposite)            │
 *  └──────────────┴──────────────────────────────────────────┘
 *
 *  Libraries required (install via Arduino Library Manager):
 *    1. WebSockets         by Markus Sattler  (v2.4.x+)
 *    2. ArduinoJson        by Benoit Blanchon (v6.x or v7.x)
 *    3. OneWire            by Paul Stoffregen
 *    4. DallasTemperature  by Miles Burton
 *    5. Wire               (built-in)
 *
 *  Board: ESP32 Dev Module   |   Upload Speed: 115200
 * ═══════════════════════════════════════════════════════════════════════════
 */

#include <ArduinoJson.h>
#include <DallasTemperature.h>
#include <OneWire.h>
#include <WebSocketsClient.h>
#include <WiFi.h>
#include <Wire.h>

// ═══════════════════════════════════════════════════════════════════════════
//  🔧  USER CONFIGURATION — CHANGE THESE TO MATCH YOUR NETWORK
// ═══════════════════════════════════════════════════════════════════════════
const char *WIFI_SSID = "rahul"; //  ← Your hotspot name
const char *WIFI_PASSWORD =
    "YOUR_HOTSPOT_PASSWORD"; //  ← ⚠️ CHANGE THIS to your hotspot password
const char *WS_HOST = "10.108.55.206"; //  ← Your PC's IP on the hotspot
const int WS_PORT = 8000;              //  ← FastAPI port
const char *WS_PATH = "/ws/device";    //  ← WebSocket route
const char *DEVICE_ID = "PATIENT_001"; //  ← Unique patient ID

// ═══════════════════════════════════════════════════════════════════════════
//  📌  PIN DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════
#define DS18B20_PIN 4     // OneWire data pin
#define BUZZER_PIN 15     // Active-LOW buzzer signal
#define BUTTON_PIN 5      // Emergency push button (INPUT_PULLUP)
#define MPU6050_ADDR 0x68 // I2C address (AD0 → GND)

// ═══════════════════════════════════════════════════════════════════════════
//  ⚙️  TUNING CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════
#define SEND_INTERVAL_MS 1000  // Send data every 1 second
#define FALL_THRESHOLD 25000   // Acceleration magnitude threshold
#define DEBOUNCE_MS 300        // Button debounce time
#define BUZZER_BEEP_ON_MS 200  // Buzzer ON duration per beep cycle
#define BUZZER_BEEP_OFF_MS 300 // Buzzer OFF duration per beep cycle

// ═══════════════════════════════════════════════════════════════════════════
//  🌡️  SENSOR OBJECTS
// ═══════════════════════════════════════════════════════════════════════════
OneWire oneWire(DS18B20_PIN);
DallasTemperature tempSensor(&oneWire);
WebSocketsClient webSocket;

// ═══════════════════════════════════════════════════════════════════════════
//  📊  STATE VARIABLES
// ═══════════════════════════════════════════════════════════════════════════
float currentTemp = -127.0;
float currentGForce = 1.0; // Acceleration in g (1.0 = resting)
int16_t accX = 0, accY = 0, accZ = 0;
bool fallDetected = false;
bool emergencyActive = false;
bool buzzerMuted = false;
bool wsConnected = false;

unsigned long lastSendTime = 0;
unsigned long lastButtonPress = 0;
unsigned long lastBuzzerToggle = 0;
bool buzzerState = false; // true = currently beeping

// ═══════════════════════════════════════════════════════════════════════════
//  🔌  SETUP
// ═══════════════════════════════════════════════════════════════════════════
void setup() {
  Serial.begin(115200);
  delay(100);
  Serial.println("\n╔═══════════════════════════════════════════╗");
  Serial.println("║   Smart Health Monitor — ESP32 Firmware   ║");
  Serial.println("╚═══════════════════════════════════════════╝");

  // ── Pin modes ────────────────────────────────────────────────────
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW); // LOW = OFF (active HIGH buzzer)
  pinMode(BUTTON_PIN, INPUT_PULLUP);

  // ── Startup beep test (confirms buzzer wiring) ─────────────────
  Serial.println("[BUZZER] Testing...");
  digitalWrite(BUZZER_PIN, HIGH); // ON
  delay(200);
  digitalWrite(BUZZER_PIN, LOW); // OFF
  Serial.println("[BUZZER] Test done — you should have heard a beep");

  // ── I2C + MPU6050 init ───────────────────────────────────────────
  Wire.begin(21, 22); // SDA, SCL
  initMPU6050();

  // ── DS18B20 init ─────────────────────────────────────────────────
  tempSensor.begin();
  tempSensor.setResolution(12); // 12-bit = 0.0625°C accuracy
  Serial.printf("[DS18B20] Found %d sensor(s) on GPIO %d\n",
                tempSensor.getDeviceCount(), DS18B20_PIN);

  // ── Wi-Fi ────────────────────────────────────────────────────────
  connectWiFi();

  // ── WebSocket ────────────────────────────────────────────────────
  webSocket.begin(WS_HOST, WS_PORT, WS_PATH);
  webSocket.onEvent(webSocketEvent);
  webSocket.setReconnectInterval(3000); // Auto-reconnect every 3 s
  Serial.printf("[WS] Connecting to ws://%s:%d%s\n", WS_HOST, WS_PORT, WS_PATH);
}

// ═══════════════════════════════════════════════════════════════════════════
//  🔄  MAIN LOOP
// ═══════════════════════════════════════════════════════════════════════════
void loop() {
  webSocket.loop(); // Must be called continuously

  // ── Read sensors + button ────────────────────────────────────────
  readDS18B20();
  readMPU6050();
  checkFallDetection();
  handleButton();
  handleBuzzer();

  // ── Send data at fixed interval ──────────────────────────────────
  if (millis() - lastSendTime >= SEND_INTERVAL_MS) {
    lastSendTime = millis();
    sendData();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  📡  WI-FI CONNECTION
// ═══════════════════════════════════════════════════════════════════════════
void connectWiFi() {
  Serial.printf("[WiFi] Connecting to %s", WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  WiFi.setSleep(false); // Keep radio active for low-latency WS

  int retries = 0;
  while (WiFi.status() != WL_CONNECTED && retries < 40) {
    delay(500);
    Serial.print(".");
    retries++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\n[WiFi] Connected!  IP: %s\n",
                  WiFi.localIP().toString().c_str());
  } else {
    Serial.println("\n[WiFi] FAILED — restarting in 5 s...");
    delay(5000);
    ESP.restart();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  🔗  WEBSOCKET EVENT HANDLER
// ═══════════════════════════════════════════════════════════════════════════
void webSocketEvent(WStype_t type, uint8_t *payload, size_t length) {
  switch (type) {

  case WStype_CONNECTED:
    wsConnected = true;
    Serial.printf("[WS] Connected to %s:%d%s\n", WS_HOST, WS_PORT, WS_PATH);
    break;

  case WStype_DISCONNECTED:
    wsConnected = false;
    Serial.println("[WS] Disconnected — will auto-reconnect");
    break;

  case WStype_TEXT: {
    String msg = String((char *)payload);
    Serial.printf("[WS] Received: %s\n", msg.c_str());

    // ── Handle STOP_ALARM command from frontend ──────────────
    if (msg == "STOP_ALARM") {
      Serial.println("[CMD] STOP_ALARM received — muting buzzer");
      buzzerMuted = true;
      emergencyActive = false;
      fallDetected = false;
      digitalWrite(BUZZER_PIN, LOW); // Silence immediately (active HIGH)
    }
    break;
  }

  case WStype_ERROR:
    Serial.println("[WS] Error occurred");
    break;

  default:
    break;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  🌡️  DS18B20 — Read Temperature
// ═══════════════════════════════════════════════════════════════════════════
void readDS18B20() {
  tempSensor.requestTemperatures();
  float t = tempSensor.getTempCByIndex(0);

  // -127 means sensor error / not connected
  if (t != DEVICE_DISCONNECTED_C && t > -50.0 && t < 60.0) {
    currentTemp = t;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  🏃  MPU6050 — Init & Read Accelerometer
// ═══════════════════════════════════════════════════════════════════════════
void initMPU6050() {
  Wire.beginTransmission(MPU6050_ADDR);
  Wire.write(0x6B); // PWR_MGMT_1 register
  Wire.write(0x00); // Wake up (clear sleep bit)
  Wire.endTransmission(true);

  // Set accelerometer range to ±4g (sensitivity: 8192 LSB/g)
  Wire.beginTransmission(MPU6050_ADDR);
  Wire.write(0x1C); // ACCEL_CONFIG register
  Wire.write(0x08); // ±4g
  Wire.endTransmission(true);

  Serial.println("[MPU6050] Initialised @ 0x68 (±4g)");
}

void readMPU6050() {
  Wire.beginTransmission(MPU6050_ADDR);
  Wire.write(0x3B); // Start of ACCEL_XOUT_H
  Wire.endTransmission(false);
  Wire.requestFrom((uint8_t)MPU6050_ADDR, (uint8_t)6, (uint8_t)true);

  if (Wire.available() == 6) {
    accX = (Wire.read() << 8) | Wire.read();
    accY = (Wire.read() << 8) | Wire.read();
    accZ = (Wire.read() << 8) | Wire.read();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  💥  FALL DETECTION
// ═══════════════════════════════════════════════════════════════════════════
void checkFallDetection() {
  // Compute acceleration magnitude (raw units)
  float magnitude =
      sqrt((float)accX * accX + (float)accY * accY + (float)accZ * accZ);

  // Convert to g (±4g range → 8192 LSB/g)
  currentGForce = magnitude / 8192.0;

  if (magnitude > FALL_THRESHOLD && !fallDetected) {
    fallDetected = true;
    emergencyActive = true;
    buzzerMuted = false; // Reset mute on new fall
    Serial.printf("[ALERT] FALL DETECTED!  Magnitude: %.0f (%.2fg)\n",
                  magnitude, currentGForce);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  🔘  BUTTON HANDLER — Emergency / Pause Toggle
// ═══════════════════════════════════════════════════════════════════════════
void handleButton() {
  if (digitalRead(BUTTON_PIN) == LOW) { // Pressed (active LOW)
    if (millis() - lastButtonPress > DEBOUNCE_MS) {
      lastButtonPress = millis();

      if (emergencyActive) {
        // Currently alarming → button acts as MUTE/DISMISS
        emergencyActive = false;
        fallDetected = false;
        buzzerMuted = true;
        digitalWrite(BUZZER_PIN, LOW); // OFF (active HIGH)
        Serial.println("[BTN] Emergency dismissed by button");
      } else {
        // Not alarming → button triggers manual emergency
        emergencyActive = true;
        fallDetected = true;
        buzzerMuted = false;
        Serial.println("[BTN] Manual emergency activated!");
      }
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  🔔  BUZZER — Beeping Pattern During Emergency
// ═══════════════════════════════════════════════════════════════════════════
void handleBuzzer() {
  if (emergencyActive && !buzzerMuted) {
    // Rapid beep pattern
    unsigned long now = millis();
    if (!buzzerState && (now - lastBuzzerToggle >= BUZZER_BEEP_OFF_MS)) {
      digitalWrite(BUZZER_PIN, HIGH); // ON  (active HIGH)
      buzzerState = true;
      lastBuzzerToggle = now;
    } else if (buzzerState && (now - lastBuzzerToggle >= BUZZER_BEEP_ON_MS)) {
      digitalWrite(BUZZER_PIN, LOW); // OFF
      buzzerState = false;
      lastBuzzerToggle = now;
    }
  } else {
    // Make sure buzzer is OFF when not in emergency
    digitalWrite(BUZZER_PIN, LOW);
    buzzerState = false;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  📤  SEND DATA — Push JSON to Backend via WebSocket
// ═══════════════════════════════════════════════════════════════════════════
void sendData() {
  if (!wsConnected) {
    Serial.println("[WS] Not connected — skipping send");
    return;
  }

  // Build JSON payload
  StaticJsonDocument<256> doc;
  doc["device_id"] = DEVICE_ID;
  doc["temp"] = round(currentTemp * 10.0) / 10.0; // 1 decimal
  doc["fall_detected"] = fallDetected;
  doc["g_force"] = round(currentGForce * 1000.0) / 1000.0; // 3 decimals

  String payload;
  serializeJson(doc, payload);

  webSocket.sendTXT(payload);

  // Console log (for debugging via Serial Monitor)
  Serial.printf("[TX] %s\n", payload.c_str());
}
