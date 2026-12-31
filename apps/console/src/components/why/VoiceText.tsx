"use client";
import { useState } from "react";
import { useDictation } from "./useDictation";

/** A form text box you can type in or speak into. */
export function VoiceText({ name, label, placeholder, initial = "", rows = 2, maxLength = 4000 }: {
  name: string; label: string; placeholder?: string; initial?: string; rows?: number; maxLength?: number;
}) {
  const [text, setText] = useState(initial);
  const mic = useDictation(text, (t) => setText(t.slice(0, maxLength)));
  return (
    <div className="voice">
      <textarea name={name} aria-label={label} rows={rows} maxLength={maxLength} value={text}
        onChange={(e) => setText(e.target.value)} placeholder={placeholder} />
      {mic.canSpeak && (
        <button type="button" className={mic.listening ? "mic on" : "mic"} onClick={mic.toggle} aria-pressed={mic.listening}>
          {mic.listening ? "■ Stop" : "🎤 Speak"}
        </button>
      )}
    </div>
  );
}
