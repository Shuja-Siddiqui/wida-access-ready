import { useCallback } from "react";
import type { SessionDomainKey } from "@/home/components/session-ui-styles";
import { buildCoachingSpeechSegments } from "@/lib/coaching-speech";
import { prepareTextForSpeech } from "@/lib/prepare-text-for-speech";
import {
  buildListeningQuestionSpeechPlan,
  buildQuestionSpeechSegments,
  buildSessionTaskSpeechSegments,
  type SessionTaskSpeechOptions,
} from "@/lib/session-task-speech";
import {
  useTextToSpeech,
  type UseTextToSpeechOptions,
  type UseTextToSpeechReturn,
} from "./use-text-to-speech";

export type SpokenContent = {
  speakPassage: (text: string) => void;
  speakFeedback: (text: string) => void;
  preloadFeedback: (text: string) => void;
  /** Unified task narration — teacher (Jenny) then content (Guy), all domains. */
  speakTaskSession: (
    domain: SessionDomainKey,
    data: Record<string, unknown>,
    options?: SessionTaskSpeechOptions,
  ) => void;
  preloadTaskSession: (
    domain: SessionDomainKey,
    data: Record<string, unknown>,
    options?: SessionTaskSpeechOptions,
  ) => void;
  /** Single question stem — same teacher→narrator pattern. */
  speakQuestion: (question: string, domain?: SessionDomainKey) => void;
  preloadQuestion: (question: string, domain?: SessionDomainKey) => void;
  /** Listening: audio passage on Q1, then spoken stem for each question (including Q1). */
  speakListeningQuestion: (
    data: Record<string, unknown>,
    questionIndex: number,
    questionText: string,
  ) => void;
  preloadListeningQuestion: (
    data: Record<string, unknown>,
    questionIndex: number,
    questionText: string,
  ) => void;
  /** @deprecated Use speakTaskSession("writing", data) */
  speakWritingSession: (data: Record<string, unknown>) => void;
  /** @deprecated Use speakTaskSession("speaking", data) */
  speakSpeakingSession: (data: Record<string, unknown>) => void;
  stopSpeaking: () => void;
  pauseSpeaking: () => void;
  resumeSpeaking: () => void;
  playLoadedSpeech: () => void;
  toggleSpeaking: () => void;
  isSpeaking: boolean;
  isPaused: boolean;
  isTtsReady: boolean;
  isLoadingTts: boolean;
  isSupported: boolean;
};

/**
 * One TTS pipeline for the whole session: Guy reads passages, Jenny reads feedback.
 */
export function useSpokenContent(options: UseTextToSpeechOptions = {}): SpokenContent {
  const tts = useTextToSpeech(options);

  const speakPassage = useCallback(
    (text: string) => tts.speak(prepareTextForSpeech(text), "passage"),
    [tts.speak],
  );

  const speakFeedback = useCallback(
    (text: string) => {
      const segments = buildCoachingSpeechSegments(text);
      if (segments.length === 0) return;
      tts.speakSequence(segments);
    },
    [tts.speakSequence],
  );

  const preloadFeedback = useCallback(
    (text: string) => {
      const segments = buildCoachingSpeechSegments(text);
      if (segments.length === 0) return;
      tts.preloadSequence(segments);
    },
    [tts.preloadSequence],
  );

  const speakTaskSession = useCallback(
    (
      domain: SessionDomainKey,
      data: Record<string, unknown>,
      speechOptions?: SessionTaskSpeechOptions,
    ) => {
      tts.speakSequence(buildSessionTaskSpeechSegments(domain, data, speechOptions));
    },
    [tts.speakSequence],
  );

  const preloadTaskSession = useCallback(
    (
      domain: SessionDomainKey,
      data: Record<string, unknown>,
      speechOptions?: SessionTaskSpeechOptions,
    ) => {
      tts.preloadSequence(buildSessionTaskSpeechSegments(domain, data, speechOptions));
    },
    [tts.preloadSequence],
  );

  const speakQuestion = useCallback(
    (question: string, domain?: SessionDomainKey) => {
      const segments = buildQuestionSpeechSegments(question, domain ? { domain } : undefined);
      if (segments.length === 0) return;
      tts.speakSequence(segments);
    },
    [tts.speakSequence],
  );

  const preloadQuestion = useCallback(
    (question: string, domain?: SessionDomainKey) => {
      const segments = buildQuestionSpeechSegments(question, domain ? { domain } : undefined);
      if (segments.length === 0) return;
      tts.preloadSequence(segments);
    },
    [tts.preloadSequence],
  );

  const listeningQuestionSegments = useCallback(
    (data: Record<string, unknown>, questionIndex: number, questionText: string) => {
      const trimmed = questionText.trim();
      const { passageOnly, question } = buildListeningQuestionSpeechPlan(
        data,
        questionIndex,
        trimmed,
      );
      return [...passageOnly, ...question];
    },
    [],
  );

  const speakListeningQuestion = useCallback(
    (data: Record<string, unknown>, questionIndex: number, questionText: string) => {
      const segments = listeningQuestionSegments(data, questionIndex, questionText);
      if (segments.length === 0) return;
      tts.speakSequence(segments);
    },
    [listeningQuestionSegments, tts.speakSequence],
  );

  const preloadListeningQuestion = useCallback(
    (data: Record<string, unknown>, questionIndex: number, questionText: string) => {
      const segments = listeningQuestionSegments(data, questionIndex, questionText);
      if (segments.length === 0) return;
      tts.preloadSequence(segments);
    },
    [listeningQuestionSegments, tts.preloadSequence],
  );

  const speakWritingSession = useCallback(
    (data: Record<string, unknown>) => speakTaskSession("writing", data),
    [speakTaskSession],
  );

  const speakSpeakingSession = useCallback(
    (data: Record<string, unknown>) => speakTaskSession("speaking", data),
    [speakTaskSession],
  );

  return {
    speakPassage,
    speakFeedback,
    preloadFeedback,
    speakTaskSession,
    preloadTaskSession,
    speakQuestion,
    preloadQuestion,
    speakListeningQuestion,
    preloadListeningQuestion,
    speakWritingSession,
    speakSpeakingSession,
    stopSpeaking: tts.stop,
    pauseSpeaking: tts.pause,
    resumeSpeaking: tts.resume,
    playLoadedSpeech: tts.playLoaded,
    toggleSpeaking: tts.toggle,
    isSpeaking: tts.isSpeaking,
    isPaused: tts.isPaused,
    isTtsReady: tts.isReady,
    isLoadingTts: tts.isLoading,
    isSupported: tts.isSupported,
  };
}

/** Guy — legacy single-voice replay. Prefer speakTaskSession when possible. */
export function usePassageSpeech(options: UseTextToSpeechOptions = {}): Omit<UseTextToSpeechReturn, "speak"> & {
  speak: (text: string) => void;
} {
  const tts = useTextToSpeech(options);
  const speak = useCallback(
    (text: string) => tts.speak(prepareTextForSpeech(text), "passage"),
    [tts.speak],
  );
  return { ...tts, speak };
}

/** Jenny — item coaching and feedback. */
export function useFeedbackSpeech(options: UseTextToSpeechOptions = {}): Omit<UseTextToSpeechReturn, "speak"> & {
  speak: (text: string) => void;
} {
  const tts = useTextToSpeech(options);
  const speak = useCallback(
    (text: string) => {
      const segments = buildCoachingSpeechSegments(text);
      if (segments.length === 0) return;
      tts.speakSequence(segments);
    },
    [tts.speakSequence],
  );
  return { ...tts, speak };
}
