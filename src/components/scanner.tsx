"use client";
import { useEffect, useRef, useState } from "react";
import { BrowserQRCodeReader, IScannerControls } from "@zxing/browser";
import { parseEncounter } from "@/lib/qr";
export function Scanner() {
  const video = useRef<HTMLVideoElement>(null);
  const controls = useRef<IScannerControls | null>(null);
  const [error, setError] = useState("");
  const [active, setActive] = useState(false);
  const [text, setText] = useState("");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [device, setDevice] = useState("");
  const [torch, setTorch] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const generation = useRef(0);
  function stop() {
    generation.current++;
    controls.current?.stop();
    controls.current = null;
    setActive(false);
    setHasTorch(false);
  }
  useEffect(
    () => () => {
      generation.current++;
      controls.current?.stop();
    },
    [],
  );
  function process(value: string) {
    const token = parseEncounter(value, window.location.origin);
    if (!token) {
      setError(
        "That is not a PokéHunt encounter. Scan an official code or paste its text.",
      );
      return;
    }
    stop();
    window.location.assign(`/catch/${token}`);
  }
  async function start(id = device) {
    stop();
    const attempt = ++generation.current;
    setError("");
    try {
      const reader = new BrowserQRCodeReader();
      const control = await reader.decodeFromConstraints(
        {
          video: id
            ? { deviceId: { exact: id } }
            : { facingMode: { ideal: "environment" } },
        },
        video.current!,
        (result) => {
          if (result) process(result.getText());
        },
      );
      if (attempt !== generation.current) {
        control.stop();
        return;
      }
      controls.current = control;
      setActive(true);
      setHasTorch(!!control.switchTorch);
      setDevices(await BrowserQRCodeReader.listVideoInputDevices());
    } catch {
      setError(
        "Camera unavailable. Allow camera access on HTTPS, use your phone camera, or paste the code below.",
      );
    }
  }
  return (
    <div className="scanner-layout">
      <section className="scan-window">
        <video ref={video} muted playsInline />
        <div className="scan-corners" />
        <div className="scan-label">
          {active
            ? "Position the QR code inside the frame"
            : "Your next discovery is out there"}
        </div>
      </section>
      <div className="panel">
        <span className="eyebrow">FIELD SCANNER</span>
        <h2>Found a hidden code?</h2>
        <p>
          Scan it, discover who’s hiding, then tap Catch. Every discovery is
          saved to your trainer account.
        </p>
        <div className="actions">
          <button onClick={() => (active ? stop() : start())}>
            {active ? "Stop camera" : "Open camera"}
          </button>
          {hasTorch && (
            <button
              className="secondary"
              onClick={async () => {
                try {
                  await controls.current?.switchTorch?.(!torch);
                  setTorch(!torch);
                } catch {
                  setError("Flashlight is unavailable.");
                }
              }}
            >
              Flashlight {torch ? "off" : "on"}
            </button>
          )}
        </div>
        {devices.length > 1 && (
          <label>
            Camera
            <select
              value={device}
              onChange={(e) => {
                setDevice(e.target.value);
                void start(e.target.value);
              }}
            >
              <option value="">Rear camera</option>
              {devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || "Camera"}
                </option>
              ))}
            </select>
          </label>
        )}
        <hr />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            process(text);
          }}
        >
          <label>
            Or paste the QR text / encounter link
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="POKEHUNT:… or https://…/catch/…"
              required
            />
          </label>
          <button className="secondary">Find encounter →</button>
        </form>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <p className="fine">
          Codes contain a random secret, never a Pokémon ID. An internet
          connection is required to catch.
        </p>
      </div>
    </div>
  );
}
