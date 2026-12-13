import { Capacitor } from '@capacitor/core';
import { SpeechRecognition as NativeSpeechRecognition } from '@capacitor-community/speech-recognition';

/**
 * Voice recognition & speech synthesis manager with configurable turn-taking / endpointing
 * silence threshold so users are not cut off mid-sentence while speaking Hindi, Hinglish, or English.
 * Uses native Android SpeechRecognizer inside Capacitor APK, and Web Speech API on browsers.
 */

export function isNativeApp() {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isSpeechRecognitionSupported() {
  if (isNativeApp()) return true;
  return typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function isSpeechSynthesisSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function stopSpeaking() {
  if (isSpeechSynthesisSupported()) {
    window.speechSynthesis.cancel();
  }
}

export function speakText(text, { lang = 'hi-IN', muted = false, onEnd } = {}) {
  if (muted || !text || !isSpeechSynthesisSupported()) {
    onEnd?.();
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const clean = String(text)
      .replace(/₹\s*/g, 'rupaye ')
      .replace(/[*_`#•]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) {
      onEnd?.();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(clean);
    const voices = window.speechSynthesis.getVoices() || [];
    const preferred =
      voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase())) ||
      voices.find((v) => v.lang.toLowerCase().includes('in'));
    if (preferred) utterance.voice = preferred;
    utterance.lang = preferred?.lang || lang;
    utterance.rate = 1.0;
    utterance.pitch = 1.0;
    utterance.onend = () => onEnd?.();
    utterance.onerror = () => onEnd?.();
    window.speechSynthesis.speak(utterance);
  } catch {
    onEnd?.();
  }
}

/**
 * Creates a turn-based speech recognizer with endpointing silence threshold.
 * Uses continuous=true + interimResults=true on Web, and partialResults + silence timer on Android APK.
 */
export function createVoiceTurnController({
  lang = 'hi-IN',
  silenceMs = 1800,
  onTranscriptChange,
  onTurnComplete,
  onLevelChange,
  onStateChange,
  onError,
}) {
  let recognition = null;
  let silenceTimer = null;
  let active = false;
  let finalBuffer = '';
  let interimBuffer = '';
  let audioCtx = null;
  let micStream = null;
  let rafId = null;
  let nativeListeners = [];
  let nativePulseTimer = null;

  function clearSilenceTimer() {
    if (silenceTimer) {
      window.clearTimeout(silenceTimer);
      silenceTimer = null;
    }
  }

  function stopWaveform() {
    if (nativePulseTimer) {
      window.clearInterval(nativePulseTimer);
      nativePulseTimer = null;
    }
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (micStream) {
      micStream.getTracks().forEach((t) => t.stop());
      micStream = null;
    }
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    onLevelChange?.(0);
  }

  async function cleanupNativeListeners() {
    for (const h of nativeListeners) {
      try {
        await h.remove();
      } catch {
        // ignore
      }
    }
    nativeListeners = [];
  }

  async function startWaveform() {
    try {
      if (!navigator.mediaDevices?.getUserMedia) return;
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = new AC();
      const source = audioCtx.createMediaStreamSource(micStream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (!active) return;
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = Math.min(1, sum / (data.length * 140));
        onLevelChange?.(avg);
        rafId = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      // Waveform is optional visual feedback
    }
  }

  function commitTurn() {
    clearSilenceTimer();
    const combined = `${finalBuffer} ${interimBuffer}`.trim();
    finalBuffer = '';
    interimBuffer = '';
    if (active) {
      active = false;
      if (isNativeApp()) {
        NativeSpeechRecognition.stop().catch(() => {});
        cleanupNativeListeners();
      } else {
        try {
          recognition?.stop();
        } catch {
          // ignore
        }
      }
      stopWaveform();
      onStateChange?.('idle');
    }
    if (combined) {
      onTurnComplete?.(combined);
    }
  }

  function scheduleEndpointing() {
    clearSilenceTimer();
    const threshold = Math.max(800, Number(silenceMs) || 1800);
    silenceTimer = window.setTimeout(() => {
      commitTurn();
    }, threshold);
  }

  async function startNative(overrideLang) {
    try {
      const avail = await NativeSpeechRecognition.available();
      if (!avail?.available) {
        onError?.('Speech recognition service is not available on this device. Install Google app or type below.');
        return false;
      }
      const perm = await NativeSpeechRecognition.checkPermissions();
      if (perm.speechRecognition !== 'granted') {
        const req = await NativeSpeechRecognition.requestPermissions();
        if (req.speechRecognition !== 'granted') {
          onError?.('Microphone permission denied. Please allow Microphone access in Android Settings.');
          return false;
        }
      }

      await cleanupNativeListeners();
      stopSpeaking();
      finalBuffer = '';
      interimBuffer = '';
      active = true;
      onStateChange?.('listening');

      // Animated waveform feedback while native recognizer holds the Android mic
      nativePulseTimer = window.setInterval(() => {
        if (active) onLevelChange?.(0.3 + Math.random() * 0.55);
      }, 140);

      const partialHandle = await NativeSpeechRecognition.addListener('partialResults', (data) => {
        const txt = (data?.matches && data.matches[0]) || '';
        if (txt) {
          interimBuffer = txt.trim();
          onTranscriptChange?.(interimBuffer);
          scheduleEndpointing();
        }
      });

      const stateHandle = await NativeSpeechRecognition.addListener('listeningState', (data) => {
        if (data?.status === 'stopped' && active) {
          commitTurn();
        }
      });

      nativeListeners = [partialHandle, stateHandle];

      await NativeSpeechRecognition.start({
        language: overrideLang || lang,
        maxResults: 1,
        prompt: 'Jagdamba AI sun raha hai…',
        partialResults: true,
        popup: false,
      });

      return true;
    } catch (e) {
      stop();
      onError?.('Android voice input failed: ' + (e?.message || 'Try again'));
      return false;
    }
  }

  function start(overrideLang) {
    if (active) return true;

    if (isNativeApp()) {
      startNative(overrideLang);
      return true;
    }

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      onError?.('Speech recognition is not supported in this browser. Please use Google Chrome or Microsoft Edge, or type your command below.');
      return false;
    }

    stopSpeaking();
    finalBuffer = '';
    interimBuffer = '';
    active = true;
    onStateChange?.('listening');

    recognition = new SR();
    recognition.lang = overrideLang || lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      let nextFinal = '';
      let nextInterim = '';
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const txt = res[0]?.transcript || '';
        if (res.isFinal) nextFinal += txt + ' ';
        else nextInterim += txt;
      }
      finalBuffer = nextFinal.trim();
      interimBuffer = nextInterim.trim();
      const combined = `${finalBuffer} ${interimBuffer}`.trim();
      onTranscriptChange?.(combined);
      if (combined) {
        scheduleEndpointing();
      }
    };

    recognition.onerror = (event) => {
      if (event.error === 'no-speech') {
        if (!finalBuffer && !interimBuffer) {
          stop();
          onError?.('Koi awaaz sunai nahi di. Mic ke paas bolkar dubara try karein.');
        }
        return;
      }
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        stop();
        onError?.('Microphone permission denied. Browser settings mein microphone allow karein.');
        return;
      }
      if (event.error !== 'aborted') {
        stop();
        onError?.(`Voice input error: ${event.error}`);
      }
    };

    recognition.onend = () => {
      if (active) {
        const combined = `${finalBuffer} ${interimBuffer}`.trim();
        active = false;
        clearSilenceTimer();
        stopWaveform();
        onStateChange?.('idle');
        if (combined) {
          finalBuffer = '';
          interimBuffer = '';
          onTurnComplete?.(combined);
        }
      }
    };

    try {
      recognition.start();
      startWaveform();
      return true;
    } catch (e) {
      stop();
      onError?.('Could not start microphone: ' + (e?.message || 'Unknown error'));
      return false;
    }
  }

  function stop() {
    clearSilenceTimer();
    const hadText = `${finalBuffer} ${interimBuffer}`.trim();
    active = false;
    if (isNativeApp()) {
      NativeSpeechRecognition.stop().catch(() => {});
      cleanupNativeListeners();
    } else {
      try {
        recognition?.stop();
      } catch {
        // ignore
      }
    }
    stopWaveform();
    onStateChange?.('idle');
    finalBuffer = '';
    interimBuffer = '';
    return hadText;
  }

  function sendNow() {
    commitTurn();
  }

  return {
    start,
    stop,
    sendNow,
    isActive: () => active,
  };
}
