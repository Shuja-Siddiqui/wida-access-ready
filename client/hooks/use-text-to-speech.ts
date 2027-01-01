import { useCallback, useEffect, useRef, useState } from "react";
import { synthesizeSpeech } from "@/api-generated";
import { getAzureSpeechAvailable } from "@/lib/speech-status";
import {
  azureVoiceForDelivery,
  COACHING_PLAYBACK_RATE,
  PASSAGE_PLAYBACK_RATE,
  type SpeechDelivery,
} from "@/lib/speech-voices";

export interface UseTextToSpeechOptions {
  rate?: number;
  pitch?: number;
  lang?: string;
  onEnd?: () => void;
}

export type { SpeechDelivery } from "@/lib/speech-voices";

export type CoachingTone = "default" | "praise" | "mistake" | "teach" | "action";

export type SpeechSegment = {
  text: string;
  delivery: SpeechDelivery;
  tone?: CoachingTone;
};

export { unlockAudioPlayback } from "@/lib/unlock-audio-playback";

type CachedSegment = {
  blob: Blob;
  delivery: SpeechDelivery;
};

export interface UseTextToSpeechReturn {
  isSupported: boolean;
  isSpeaking: boolean;
  isPaused: boolean;
  isReady: boolean;
  /** True while the server-generated audio is being fetched, before playback starts. */
  isLoading: boolean;
  speak: (text: string, delivery?: SpeechDelivery) => void;
  /** Play segments in order — coaching (teacher) vs passage (content) voices. */
  speakSequence: (segments: SpeechSegment[], onComplete?: () => void) => void;
  /** Fetch and cache audio without playing it. */
  preloadSequence: (segments: SpeechSegment[], onComplete?: () => void) => void;
  playLoaded: () => void;
  pause: () => void;
  resume: () => void;
  toggle: () => void;
  stop: () => void;
}

/**
 * Reads AI-generated text (listening passages, prompts, feedback) aloud.
 * Azure neural TTS only — never the browser SpeechSynthesis voice.
 */
export function useTextToSpeech(options: UseTextToSpeechOptions = {}): UseTextToSpeechReturn {
  const { onEnd, rate: defaultRate } = options;

  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [azureAvailable, setAzureAvailable] = useState<boolean | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;
  const requestIdRef = useRef<number>(0);
  const mountedRef = useRef(true);
  const pendingSequenceRef = useRef<SpeechSegment[] | null>(null);
  const pendingOnCompleteRef = useRef<(() => void) | undefined>(undefined);
  const pendingModeRef = useRef<"play" | "preload">("play");
  const cachedSequenceRef = useRef<CachedSegment[]>([]);
  const cachedOnCompleteRef = useRef<(() => void) | undefined>(undefined);
  const playWhenReadyRef = useRef(false);
  const pausedRef = useRef(false);
  const sequenceActiveRef = useRef(false);
  const loadingRef = useRef(false);
  const toggleLockRef = useRef(false);
  const pendingPlayResolveRef = useRef<(() => void) | null>(null);
  const pauseWaitersRef = useRef<Array<() => void>>([]);

  const getAudio = useCallback(() => {
    if (!audioRef.current) {
      audioRef.current = new Audio();
    }
    return audioRef.current;
  }, []);

  useEffect(() => {
    let mounted = true;
    getAzureSpeechAvailable().then((available) => {
      if (mounted) setAzureAvailable(available);
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Chrome blocks Audio.play() after async work unless a player was unlocked
  // on a user gesture. SpeechSynthesis does not have that restriction, which
  // is why short coaching like "Tap Next" used to play in the system voice.
  useEffect(() => {
    const unlock = () => {
      // Use a throwaway player so the first Play click cannot pause the
      // real speech element while this unlock gesture is still settling.
      const audio = new Audio();
      audio.muted = true;
      void audio
        .play()
        .then(() => {
          audio.pause();
          audio.src = "";
        })
        .catch(() => undefined);
    };
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, [getAudio]);

  const flushPauseWaiters = useCallback(() => {
    const waiters = pauseWaitersRef.current;
    pauseWaitersRef.current = [];
    waiters.forEach((resumeWait) => resumeWait());
  }, []);

  const waitWhilePaused = useCallback((myRequestId: number) => {
    if (!pausedRef.current || requestIdRef.current !== myRequestId) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      pauseWaitersRef.current.push(resolve);
    });
  }, []);

  const cleanupSrc = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    const settlePlay = pendingPlayResolveRef.current;
    pendingPlayResolveRef.current = null;
    settlePlay?.();
    flushPauseWaiters();
  }, [flushPauseWaiters]);

  const resetPlaybackFlags = useCallback(() => {
    pausedRef.current = false;
    sequenceActiveRef.current = false;
    playWhenReadyRef.current = false;
    setIsPaused(false);
    setIsSpeaking(false);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      cleanupSrc();
      audioRef.current = null;
    };
  }, [cleanupSrc]);

  const fetchSegmentBlob = useCallback(
    async (
      segment: SpeechSegment,
      myRequestId: number,
    ): Promise<Blob | null> => {
      const { text, delivery, tone } = segment;
      if (!text || azureAvailable === false || !mountedRef.current || requestIdRef.current !== myRequestId) {
        return null;
      }

      try {
        return await synthesizeSpeech({
          text,
          delivery,
          voice: azureVoiceForDelivery(delivery),
          ...(tone && tone !== "default" ? { tone } : {}),
        } as Parameters<typeof synthesizeSpeech>[0]);
      } catch {
        return null;
      }
    },
    [azureAvailable],
  );

  const playBlob = useCallback(
    (blob: Blob, delivery: SpeechDelivery, myRequestId: number): Promise<void> =>
      new Promise((resolve) => {
        if (!mountedRef.current || requestIdRef.current !== myRequestId) {
          resolve();
          return;
        }

        loadingRef.current = false;
        setIsLoading(false);
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;
        const audio = getAudio();
        let settled = false;
        const finish = () => {
          if (settled) return;
          if (pausedRef.current && requestIdRef.current === myRequestId) return;
          settled = true;
          pendingPlayResolveRef.current = null;
          setIsSpeaking(false);
          cleanupSrc();
          resolve();
        };
        pendingPlayResolveRef.current = () => {
          if (settled) return;
          settled = true;
          pendingPlayResolveRef.current = null;
          resolve();
        };
        audio.onended = finish;
        audio.onerror = finish;
        audio.playbackRate =
          delivery === "passage"
            ? (defaultRate ?? PASSAGE_PLAYBACK_RATE)
            : COACHING_PLAYBACK_RATE;
        audio.src = url;
        pausedRef.current = false;
        setIsPaused(false);
        setIsSpeaking(true);
        void audio.play().catch(() => {
          // Pausing rejects the play() promise in some browsers. Keep the
          // current segment so Play can resume instead of starting a new call.
          if (pausedRef.current) return;
          finish();
        });
      }),
    [cleanupSrc, defaultRate, getAudio],
  );

  const playCachedSequence = useCallback(
    async (myRequestId: number) => {
      const queue = cachedSequenceRef.current;
      if (queue.length === 0) return;
      if (sequenceActiveRef.current) return;

      sequenceActiveRef.current = true;
      setIsLoading(false);
      setIsReady(true);

      for (let i = 0; i < queue.length; i++) {
        if (requestIdRef.current !== myRequestId) return;
        await waitWhilePaused(myRequestId);
        if (requestIdRef.current !== myRequestId) return;
        const segment = queue[i];
        await playBlob(segment.blob, segment.delivery, myRequestId);
      }

      if (requestIdRef.current !== myRequestId) return;
      sequenceActiveRef.current = false;
      setIsSpeaking(false);
      setIsPaused(false);
      pausedRef.current = false;
      onEndRef.current?.();
      cachedOnCompleteRef.current?.();
    },
    [playBlob, waitWhilePaused],
  );

  const cacheSequence = useCallback(
    async (
      queue: SpeechSegment[],
      myRequestId: number,
      onComplete?: () => void,
    ): Promise<boolean> => {
      const cached: CachedSegment[] = [];
      for (const segment of queue) {
        if (requestIdRef.current !== myRequestId) return false;
        const blob = await fetchSegmentBlob(segment, myRequestId);
        if (requestIdRef.current !== myRequestId) return false;
        if (blob) cached.push({ blob, delivery: segment.delivery });
      }
      cachedSequenceRef.current = cached;
      cachedOnCompleteRef.current = onComplete;
      loadingRef.current = false;
      setIsLoading(false);
      setIsReady(cached.length > 0);
      return cached.length > 0;
    },
    [fetchSegmentBlob],
  );

  const speak = useCallback(
    (text: string, delivery: SpeechDelivery = "passage") => {
      if (!text) return;
      if (azureAvailable === false) return;

      const myRequestId = ++requestIdRef.current;
      cleanupSrc();
      resetPlaybackFlags();
      cachedSequenceRef.current = [];
      setIsReady(false);
      loadingRef.current = true;
      setIsLoading(true);
      void fetchSegmentBlob({ text, delivery }, myRequestId).then((blob) => {
        loadingRef.current = false;
        if (!blob || requestIdRef.current !== myRequestId) return;
        cachedSequenceRef.current = [{ blob, delivery }];
        cachedOnCompleteRef.current = undefined;
        setIsReady(true);
        sequenceActiveRef.current = true;
        void playBlob(blob, delivery, myRequestId).then(() => {
          if (requestIdRef.current !== myRequestId) return;
          sequenceActiveRef.current = false;
          onEndRef.current?.();
        });
      });
    },
    [azureAvailable, cleanupSrc, fetchSegmentBlob, playBlob, resetPlaybackFlags],
  );

  const runSequence = useCallback(
    (segments: SpeechSegment[], mode: "play" | "preload", onComplete?: () => void) => {
      const queue = segments.filter((s) => s.text.trim().length > 0);
      if (queue.length === 0) {
        cachedSequenceRef.current = [];
        setIsReady(false);
        loadingRef.current = false;
        setIsLoading(false);
        onComplete?.();
        return;
      }
      if (azureAvailable === false) return;

      if (azureAvailable === null) {
        pendingSequenceRef.current = queue;
        pendingOnCompleteRef.current = onComplete;
        pendingModeRef.current = mode;
        loadingRef.current = true;
        setIsLoading(true);
        return;
      }

      const myRequestId = ++requestIdRef.current;
      cleanupSrc();
      resetPlaybackFlags();
      cachedSequenceRef.current = [];
      setIsReady(false);
      loadingRef.current = true;
      setIsLoading(true);

      void (async () => {
        const loaded = await cacheSequence(queue, myRequestId, onComplete);
        if (requestIdRef.current !== myRequestId) return;
        if (!loaded) {
          onComplete?.();
          return;
        }
        if (mode === "play" || playWhenReadyRef.current) {
          playWhenReadyRef.current = false;
          await playCachedSequence(myRequestId);
        }
      })();
    },
    [azureAvailable, cacheSequence, cleanupSrc, playCachedSequence, resetPlaybackFlags],
  );

  const speakSequence = useCallback(
    (segments: SpeechSegment[], onComplete?: () => void) => {
      runSequence(segments, "play", onComplete);
    },
    [runSequence],
  );

  const preloadSequence = useCallback(
    (segments: SpeechSegment[], onComplete?: () => void) => {
      runSequence(segments, "preload", onComplete);
    },
    [runSequence],
  );

  const pause = useCallback(() => {
    if (!sequenceActiveRef.current || pausedRef.current) return;
    audioRef.current?.pause();
    pausedRef.current = true;
    setIsPaused(true);
    setIsSpeaking(false);
  }, []);

  const resume = useCallback(() => {
    const audio = audioRef.current;
    if (!pausedRef.current || !audio) return;
    pausedRef.current = false;
    setIsPaused(false);
    setIsSpeaking(true);
    flushPauseWaiters();
    if (audio.src) {
      void audio.play().catch(() => {
        pausedRef.current = true;
        setIsPaused(true);
        setIsSpeaking(false);
      });
    }
  }, [flushPauseWaiters]);

  const playLoaded = useCallback(() => {
    if (pausedRef.current) {
      resume();
      return;
    }
    if (loadingRef.current) {
      playWhenReadyRef.current = true;
      return;
    }
    if (cachedSequenceRef.current.length === 0) return;
    if (sequenceActiveRef.current) return;

    const myRequestId = ++requestIdRef.current;
    cleanupSrc();
    resetPlaybackFlags();
    void playCachedSequence(myRequestId);
  }, [cleanupSrc, playCachedSequence, resetPlaybackFlags, resume]);

  const toggle = useCallback(() => {
    if (toggleLockRef.current) return;
    toggleLockRef.current = true;
    window.setTimeout(() => {
      toggleLockRef.current = false;
    }, 300);

    if (pausedRef.current) {
      resume();
      return;
    }
    if (sequenceActiveRef.current) {
      pause();
      return;
    }
    playLoaded();
  }, [pause, playLoaded, resume]);

  // Replay anything queued before Azure status was known.
  useEffect(() => {
    if (azureAvailable !== true || !pendingSequenceRef.current) return;
    const queue = pendingSequenceRef.current;
    const done = pendingOnCompleteRef.current;
    const mode = pendingModeRef.current;
    pendingSequenceRef.current = null;
    pendingOnCompleteRef.current = undefined;
    runSequence(queue, mode, done);
  }, [azureAvailable, runSequence]);

  const stop = useCallback(() => {
    requestIdRef.current += 1;
    pendingSequenceRef.current = null;
    pendingOnCompleteRef.current = undefined;
    cachedSequenceRef.current = [];
    cachedOnCompleteRef.current = undefined;
    cleanupSrc();
    resetPlaybackFlags();
    setIsReady(false);
    loadingRef.current = false;
    setIsLoading(false);
  }, [cleanupSrc, resetPlaybackFlags]);

  return {
    isSupported: azureAvailable !== false,
    isSpeaking,
    isPaused,
    isReady,
    isLoading,
    speak,
    speakSequence,
    preloadSequence,
    playLoaded,
    pause,
    resume,
    toggle,
    stop,
  };
}
