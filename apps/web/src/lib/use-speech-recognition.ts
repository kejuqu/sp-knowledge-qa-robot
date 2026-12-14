"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { collectTranscript, joinTranscript } from "./speech-transcript";

export type SpeechStatus = "idle" | "recording" | "correcting";

interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: (() => void) | null;
  onresult:
    | ((event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void)
    | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const w = window as Window & {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

interface UseSpeechRecognitionOptions {
  lang: string;
  disabled?: boolean;
  /** Live voice transcript as the user speaks; merge into the composer immediately. */
  onLiveTranscript: (voiceText: string) => void;
  /** Runs after recording stops; resolves with the AI-corrected transcript. */
  onFinish: (rawVoiceText: string, signal: AbortSignal) => Promise<string>;
  /** Replace the raw voice segment in the composer with the corrected text. */
  onReplace: (rawVoiceText: string, correctedText: string) => void;
  onError: (code: string) => void;
}

export function useSpeechRecognition({
  lang,
  disabled = false,
  onLiveTranscript,
  onFinish,
  onReplace,
  onError,
}: UseSpeechRecognitionOptions) {
  // Server snapshot is false so SSR/first paint never flashes a button on unsupported browsers.
  const supported = useSyncExternalStore(
    () => () => {},
    () => Boolean(getSpeechRecognitionConstructor()),
    () => false,
  );
  const [status, setStatus] = useState<SpeechStatus>("idle");
  const statusRef = useRef<SpeechStatus>("idle");
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const finalRef = useRef("");
  const liveRef = useRef("");
  const cancelledRef = useRef(false);
  const abortFetchRef = useRef<AbortController | null>(null);
  const callbacksRef = useRef({ onLiveTranscript, onFinish, onReplace, onError });
  useEffect(() => {
    callbacksRef.current = { onLiveTranscript, onFinish, onReplace, onError };
  });

  const setPhase = useCallback((next: SpeechStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const start = useCallback(() => {
    if (disabled || statusRef.current !== "idle") return;
    const Constructor = getSpeechRecognitionConstructor();
    if (!Constructor) return;

    finalRef.current = "";
    liveRef.current = "";
    cancelledRef.current = false;
    const recognition = new Constructor();
    recognition.lang = lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const { finalText, interimText } = collectTranscript(event.results);
      finalRef.current = finalText;
      liveRef.current = joinTranscript(finalText, interimText);
      callbacksRef.current.onLiveTranscript(liveRef.current);
    };

    recognition.onerror = (event) => {
      console.warn("[speech-recognition] error:", event.error);
      cancelledRef.current = true;
      setPhase("idle");
      callbacksRef.current.onError(event.error || "unknown");
    };

    recognition.onend = () => {
      recognitionRef.current = null;
      if (cancelledRef.current) {
        setPhase("idle");
        return;
      }
      const raw = (finalRef.current || liveRef.current).trim();
      if (!raw) {
        setPhase("idle");
        callbacksRef.current.onError("no-speech");
        return;
      }

      setPhase("correcting");
      const controller = new AbortController();
      abortFetchRef.current = controller;
      const timeout = window.setTimeout(() => controller.abort(), 15000);
      void callbacksRef.current
        .onFinish(raw, controller.signal)
        .then((corrected) => {
          if (!cancelledRef.current) callbacksRef.current.onReplace(raw, corrected);
        })
        .catch(() => {
          if (!cancelledRef.current) callbacksRef.current.onError("correction-failed");
        })
        .finally(() => {
          window.clearTimeout(timeout);
          abortFetchRef.current = null;
          if (!cancelledRef.current) setPhase("idle");
        });
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setPhase("recording");
    } catch {
      recognitionRef.current = null;
      setPhase("idle");
      callbacksRef.current.onError("start-failed");
    }
  }, [disabled, lang, setPhase]);

  const stop = useCallback(() => {
    if (statusRef.current !== "recording") return;
    // Let onend fire so the browser delivers the final speech result first.
    recognitionRef.current?.stop();
  }, []);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
    recognitionRef.current?.abort();
    recognitionRef.current = null;
    abortFetchRef.current?.abort();
    setPhase("idle");
  }, [setPhase]);

  const toggle = useCallback(() => {
    if (statusRef.current === "recording") stop();
    else if (statusRef.current === "idle") start();
  }, [start, stop]);

  useEffect(() => cancel, [cancel]);
  useEffect(() => {
    if (disabled && statusRef.current !== "idle") cancel();
  }, [disabled, cancel]);

  return { supported, status, toggle, cancel };
}
