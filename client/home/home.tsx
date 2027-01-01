 import { useState, useEffect, useRef, useCallback } from "react";
import { useLocation } from "wouter";
import { useUser } from "@/contexts/user-context";
import { useApi, extractErrorMessage } from "@/hooks/use-api";
import {
  useGetStudentProgress, getGetStudentProgressQueryKey,
  useGetStudentStreak,   getGetStudentStreakQueryKey,
  useGetStudentPathway,  getGetStudentPathwayQueryKey,
} from "@/api-generated";
import { useSpokenContent } from "@/hooks/use-spoken-content";
import { useSpeechToText } from "@/hooks/use-speech-to-text";
import { unlockAudioPlayback } from "@/lib/unlock-audio-playback";
import { Home as HomeIcon } from "lucide-react";
import { LoadingScreen } from "@/components/loading-screen";

import type { AnswerRecord, View } from "./home-types";
import { DOMAIN_CONFIG, domainLabel, resolveSessionStartFromUiKey } from "./home-types";
import { SessionProvider, type SessionData } from "./session-context";
import { ImageLibrarySession } from "./components/image-library-session";
import type { ItemFeedbackPayload } from "./components/item-coaching-card";
import type { DomainProgress, SessionPoint } from "./components/domain-charts";
import { HomeDashboardView }   from "./components/home-dashboard-view";
import type { PracticeSuggestion } from "./components/dashboard-suggestions";
import { SessionLoadingView }  from "./components/session-loading-view";
import { SessionErrorView }    from "./components/session-error-view";
import { SessionCompleteView } from "./components/session-complete-view";
import { SessionActiveView }   from "./components/session-active-view";
import { formatStudentAnswerForFeedback } from "./components/session-answer-format";
import { useBreadcrumbTrail, type Crumb } from "@/components/breadcrumbs";
import { buildCompleteSessionPayload } from "@/lib/session-complete-payload";

export default function Home() {
  const {
    studentId,
    student: studentData,
    studentData: fullStudentData,
    isStudentLoading: loadingStudent,
    refetchStudent,
    ready: authReady,
  } = useUser();
  const { request }   = useApi();
  const [, setLocation] = useLocation();

  // ─── View state ───────────────────────────────────────────────────────────
  const [view, setView]               = useState<View>("home");
  const [activeDomain, setActiveDomain] = useState("");
  const [session, setSession]         = useState<any>(null);
  const [errorMsg, setErrorMsg]       = useState("");

  // ─── Question state ───────────────────────────────────────────────────────
  const [qIdx, setQIdx]                   = useState(0);
  const [answers, setAnswers]             = useState<AnswerRecord[]>([]);
  const answersRef = useRef<AnswerRecord[]>([]);
  const [showFeedback, setShowFeedback]   = useState(false);
  const [lastCorrect, setLastCorrect]     = useState(false);
  const [selectedIdx, setSelectedIdx]     = useState(-1);
  const [lastSubmittedAnswer, setLastSubmittedAnswer] = useState<unknown>(null);
  const [writingText, setWritingText]     = useState("");
  const [recording, setRecording]         = useState(false);
  const [finalizingSpeaking, setFinalizingSpeaking] = useState(false);
  const [sessionResult, setSessionResult] = useState<any>(null);
  const [listenedOnce, setListenedOnce]   = useState(false);
  const [productionReview, setProductionReview] = useState<{
    kind: "speaking" | "writing";
    text: string;
    feedback: ItemFeedbackPayload | null;
    loading: boolean;
    tryCount?: number;
  } | null>(null);
  const sessionStartTime = useRef<number>(0);
  const speakingCoachRef = useRef<{
    tryCount: number;
    lastJudgment?: ItemFeedbackPayload["judgment"];
    lastCoachTip: string;
    lastStudentAnswer: string;
  }>({ tryCount: 0, lastCoachTip: "", lastStudentAnswer: "" });
  const writingCoachRef = useRef<{
    tryCount: number;
    lastJudgment?: ItemFeedbackPayload["judgment"];
    lastCoachTip: string;
    lastStudentAnswer: string;
  }>({ tryCount: 0, lastCoachTip: "", lastStudentAnswer: "" });

  // ─── Auth guard ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (authReady && !studentId) setLocation("/");
  }, [authReady, studentId, setLocation]);

  // ─── Remote data ──────────────────────────────────────────────────────────
  const { data: progressData, isLoading: loadingProgress, refetch: refetchProgress } =
    useGetStudentProgress(studentId || "", {
      query: { enabled: !!studentId, queryKey: getGetStudentProgressQueryKey(studentId || "") },
    });

  const { data: streakData, refetch: refetchStreak } =
    useGetStudentStreak(studentId || "", {
      query: { enabled: !!studentId, queryKey: getGetStudentStreakQueryKey(studentId || "") },
    });

  const { data: pathwayData } =
    useGetStudentPathway(studentId || "", {
      query: { enabled: !!studentId, queryKey: getGetStudentPathwayQueryKey(studentId || "") },
    });

  const [suggestions, setSuggestions] = useState<PracticeSuggestion[]>([]);

  const aiSuggestionsEnabled =
    (fullStudentData?.student as { aiSuggestionsEnabled?: boolean } | undefined)?.aiSuggestionsEnabled !== false;

  const loadSuggestions = useCallback(async () => {
    if (!studentId || !aiSuggestionsEnabled) {
      setSuggestions([]);
      return;
    }
    try {
      const data = await request<{ suggestions: PracticeSuggestion[]; aiSuggestionsEnabled?: boolean }>(
        `/api/students/${studentId}/suggestions`,
      );
      if (data.aiSuggestionsEnabled === false) {
        setSuggestions([]);
        return;
      }
      setSuggestions(data.suggestions ?? []);
    } catch {
      setSuggestions([]);
    }
  }, [studentId, request, aiSuggestionsEnabled]);

  useEffect(() => {
    if (studentId && view === "home" && aiSuggestionsEnabled) {
      void loadSuggestions();
    }
    if (!aiSuggestionsEnabled) {
      setSuggestions([]);
    }
  }, [studentId, view, loadSuggestions, aiSuggestionsEnabled]);

  // ─── Auto-start from ?domain= query param (e.g. from /listening page) ──────
  useEffect(() => {
    if (!studentId || view !== "home" || loadingProgress) return;
    const params = new URLSearchParams(window.location.search);
    const autoDomain = params.get("domain");
    if (!autoDomain) return;
    window.history.replaceState({}, "", window.location.pathname);
    startSession(autoDomain);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studentId, view, loadingProgress]);

  // ─── TTS / STT ────────────────────────────────────────────────────────────
  const {
    isSpeaking: speaking,
    isPaused: paused,
    isTtsReady: ttsReady,
    isLoadingTts: ttsLoading,
    speakPassage,
    speakFeedback,
    preloadFeedback,
    speakTaskSession,
    preloadTaskSession,
    speakQuestion,
    speakListeningQuestion,
    preloadListeningQuestion,
    speakWritingSession,
    speakSpeakingSession,
    stopSpeaking,
    toggleSpeaking,
  } = useSpokenContent({ onEnd: () => setListenedOnce(true) });

  const {
    isSupported: sttSupported,
    isListening: sttListening,
    isTranscribing: sttTranscribing,
    transcript: sttTranscript,
    interimTranscript: sttInterim,
    inputLevel: sttLevel,
    error: sttError,
    uncertainWords: sttUncertainWords,
    lastConfidence: sttConfidence,
    startListening: startSttListening,
    stopListening: stopSttListening,
    resetTranscript: resetSttTranscript,
  } = useSpeechToText();

  // Preload task voice — play starts only when the student taps Play.
  const autoPlaySessionRef = useRef<string | null>(null);
  const spokenListenKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!session || view !== "session") return;
    const kind = session.content?.type;
    const data = session.content?.data;
    const sessionId: string = session.sessionId;
    if (autoPlaySessionRef.current === sessionId) return;
    if (!data || typeof data !== "object") return;
    if (kind !== "listening" && kind !== "reading" && kind !== "speaking" && kind !== "writing") return;

    autoPlaySessionRef.current = sessionId;

    // Multi-question listening: qIdx effect loads passage + each question.
    // L1–2 tap sessions use ImageLibrarySession's own preload.
    const questionCount = Array.isArray((data as { questions?: unknown[] }).questions)
      ? (data as { questions: unknown[] }).questions.length
      : 0;
    const tapMode =
      (data as { useTapMode?: boolean }).useTapMode === true
      || (kind === "image_library" && (data as { useTapMode?: boolean }).useTapMode !== false);
    if (kind === "listening" && (questionCount > 0 || tapMode)) return;
    if (kind === "reading") {
      preloadTaskSession("reading", data as Record<string, unknown>);
      return;
    }

    preloadTaskSession(kind as "listening" | "speaking" | "writing", data as Record<string, unknown>);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.sessionId, view]);

  // Listening only: load passage on Q1, then each new question stem on advance.
  useEffect(() => {
    if (!session || view !== "session") return;
    const kind = session.content?.type;
    if (kind !== "listening") return;
    const data = session.content?.data;
    if (!data || typeof data !== "object") return;
    if ((data as { useTapMode?: boolean }).useTapMode === true) return;

    const sessionQuestions = (data as { questions?: Array<{ question?: string }> }).questions ?? [];
    if (sessionQuestions.length === 0) return;

    const listenKey = `${session.sessionId}:${qIdx}`;
    if (spokenListenKeyRef.current === listenKey) return;

    const questionText = sessionQuestions[qIdx]?.question?.trim() ?? "";
    spokenListenKeyRef.current = listenKey;

    preloadListeningQuestion(data as Record<string, unknown>, qIdx, questionText);

    return () => {
      if (spokenListenKeyRef.current === listenKey) {
        spokenListenKeyRef.current = null;
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.sessionId, qIdx, view]);

  const exitToHome = useCallback(() => {
    stopSpeaking();
    autoPlaySessionRef.current = null;
    spokenListenKeyRef.current = null;
    setView("home");
  }, [stopSpeaking]);

  // Stop Azure TTS when leaving the active session (breadcrumb, nav, complete, etc.).
  useEffect(() => {
    if (view !== "session") {
      stopSpeaking();
    }
  }, [view, stopSpeaking]);

  // ─── Session lifecycle ────────────────────────────────────────────────────
  const startSession = useCallback(async (domain: string) => {
    unlockAudioPlayback();
    setActiveDomain(domain);
    setQIdx(0);
    answersRef.current = [];
    setAnswers([]);
    setShowFeedback(false);
    setSelectedIdx(-1);
    setWritingText("");
    setRecording(false);
    resetSttTranscript();
    setSession(null);
    setSessionResult(null);
    setProductionReview(null);
    setListenedOnce(false);
    speakingCoachRef.current = { tryCount: 0, lastCoachTip: "", lastStudentAnswer: "" };
    writingCoachRef.current = { tryCount: 0, lastCoachTip: "", lastStudentAnswer: "" };
    autoPlaySessionRef.current = null;
    spokenListenKeyRef.current = null;
    stopSpeaking();
    setView("loading");
    try {
      const { apiDomain, tier } = resolveSessionStartFromUiKey(domain);
      const raw = await request<Record<string, unknown>>(`/api/students/${studentId}/sessions/start`, {
        method: "POST",
        body: JSON.stringify({ domain: apiDomain, tier, sessionType: "single" }),
      });
      const content = raw.content as SessionData["content"] | undefined;
      const anchor = raw.anchorImage as SessionData["anchorImage"];
      const sessionId = typeof raw.sessionId === "string" ? raw.sessionId : "";
      if (!sessionId || !content) {
        throw new Error("Invalid session response");
      }
      const inner = content.data;
      const illustrationUrl =
        inner?.illustrationUrl
        ?? (typeof anchor?.url === "string" ? anchor.url : undefined);
      const data: SessionData = {
        sessionId,
        anchorImage: anchor ?? null,
        content: {
          type: content.type,
          data: inner
            ? {
                ...inner,
                illustrationUrl,
                imageTags: inner.imageTags ?? inner.tags ?? anchor?.tags,
                tags: inner.tags ?? anchor?.tags,
              }
            : {
                illustrationUrl,
                imageTags: anchor?.tags,
                tags: anchor?.tags,
              },
        },
      };
      setSession(data);
      sessionStartTime.current = Date.now();
      setView("session");
    } catch (err) {
      console.error("Session start failed:", err);
      setErrorMsg(extractErrorMessage(err, "Could not start session"));
      setView("error");
    }
  }, [studentId, request, resetSttTranscript, stopSpeaking]);

  const completeSession = useCallback(async (overrideAnswers?: AnswerRecord[]) => {
    if (!session) return;
    stopSpeaking();
    setView("finishing");

    const finalAnswers = overrideAnswers ?? answersRef.current;
    const questions = session.content?.data?.questions || [];
    const durationSeconds = Math.round((Date.now() - sessionStartTime.current) / 1000) || 600;

    const weakTypes: string[] = [];
    finalAnswers.forEach((a, i) => {
      if (!a.correct && questions[i]) {
        const qType = questions[i].type || questions[i].skill || `q${i + 1}`;
        if (!weakTypes.includes(qType)) weakTypes.push(qType);
      }
    });

    try {
      const topic: string | undefined = session.content?.data?.topic;
      const payload = buildCompleteSessionPayload({
        finalAnswers,
        questionsLength: questions.length,
        durationSeconds,
        weakTypes,
        topic,
      });
      const data = await request(`/api/students/${studentId}/sessions/${session.sessionId}/complete`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setSessionResult(data);
    } catch (err) {
      console.error("Session complete failed:", err);
      setErrorMsg(extractErrorMessage(err, "Could not save your session results. Please try again."));
      setView("error");
      return;
    }

    setView("complete");
    refetchProgress();
    refetchStreak();
    refetchStudent();
    void loadSuggestions();
  }, [session, studentId, refetchProgress, refetchStreak, refetchStudent, stopSpeaking, request, loadSuggestions]);

  const loadItemFeedback = useCallback(async (body: Record<string, unknown>) => {
    if (!studentId) return null;
    try {
      return await request<ItemFeedbackPayload>(`/api/students/${studentId}/item-feedback`, {
        method: "POST",
        body: JSON.stringify({
          ...body,
          sessionId: session?.sessionId ?? body.sessionId,
        }),
      });
    } catch {
      return null;
    }
  }, [studentId, request, session?.sessionId]);

  useEffect(() => {
    if (!finalizingSpeaking) return;
    if (sttListening || sttTranscribing) return;

    const spoken = /^[.\s…]*$/.test(sttTranscript.trim()) ? "" : sttTranscript.trim();
    const data = session?.content?.data;
    setFinalizingSpeaking(false);

    if (!spoken) {
      setProductionReview({
        kind: "speaking",
        text: "",
        feedback: {
          headline: "Try speaking again",
          whyWrong: "",
          correctAnswer: "",
          objectClue: "",
          modelResponse: "",
          howToSayIt: "",
          keepInMind: [],
          tryAgainTip: "",
          spokenText: sttError || "I did not catch that. Tap to speak again. Use the starter on the screen.",
          judgment: "rejected",
          meetsTask: false,
        },
        loading: false,
      });
      return;
    }

    setProductionReview({ kind: "speaking", text: spoken, feedback: null, loading: true });
    speakingCoachRef.current.tryCount += 1;
    void loadItemFeedback({
      domain: "speaking",
      level: Number(session?.levelStart ?? 1),
      format: "speaking",
      question: data?.prompt ?? "",
      studentAnswer: spoken,
      prompt: data?.prompt,
      passage: data?.passage ?? undefined,
      scaffold: data?.scaffold,
      framework: data?.framework ?? undefined,
      keyUse: session?.keyUse ?? data?.keyUse,
      responseLength: data?.responseLength,
      imageTags: data?.imageTags ?? data?.tags,
      imageDescription: data?.imageDescription || undefined,
      options: (data?.wordBank ?? data?.word_bank) ?? undefined,
      sttConfidence: sttConfidence,
      uncertainWords: sttUncertainWords,
      tryCount: speakingCoachRef.current.tryCount,
      lastJudgment: speakingCoachRef.current.lastJudgment,
      lastCoachTip: speakingCoachRef.current.lastCoachTip || undefined,
      lastStudentAnswer: speakingCoachRef.current.lastStudentAnswer || undefined,
    }).then((feedback) => {
      speakingCoachRef.current.lastStudentAnswer = spoken;
      if (feedback) {
        speakingCoachRef.current.lastJudgment = feedback.judgment;
        speakingCoachRef.current.lastCoachTip = feedback.tryAgainTip || feedback.spokenText || "";
      }
      setProductionReview({ kind: "speaking", text: spoken, feedback, loading: false });
    });
  }, [finalizingSpeaking, sttListening, sttTranscribing, sttTranscript, sttError, sttConfidence, sttUncertainWords, session, loadItemFeedback]);

  const onContinueProduction = () => {
    if (!productionReview || !session) return;
    const data = session.content?.data;
    const rec: AnswerRecord = {
      question: data?.prompt ?? "",
      content: productionReview.kind === "writing"
        ? {
            ...(typeof data === "object" && data ? data : {}),
            accessWritingScore: productionReview.feedback?.accessWritingScore,
            minSentences: data?.minSentences != null ? Number(data.minSentences) : undefined,
          }
        : data,
      submittedAnswer: productionReview.text,
      correct: productionReview.feedback?.meetsTask ?? false,
    };
    answersRef.current = [rec];
    setAnswers([rec]);
    setProductionReview(null);
    completeSession([rec]);
  };

  const onRetryProduction = () => {
    setProductionReview(null);
    resetSttTranscript();
    setRecording(false);
    setFinalizingSpeaking(false);
  };

  // ─── Question handlers ────────────────────────────────────────────────────
  const questions = session?.content?.data?.questions ?? [];
  const currentQ  = questions[qIdx];

  const handleAnswer = (idx: number) => {
    if (showFeedback) return;
    setSelectedIdx(idx);
    const correct = currentQ?.correct === idx;
    setLastCorrect(correct);
    setLastSubmittedAnswer(currentQ?.options?.[idx] ?? idx);
    setShowFeedback(true);
    setAnswers((prev) => {
      const next = [...prev, {
        question: currentQ?.question ?? "",
        content: currentQ,
        submittedAnswer: currentQ?.options?.[idx] ?? idx,
        correct,
      }];
      answersRef.current = next;
      return next;
    });
  };

  const handleAnswerNonMC = (submittedAnswer: unknown, isCorrect: boolean) => {
    if (showFeedback) return;
    setLastCorrect(isCorrect);
    setLastSubmittedAnswer(submittedAnswer);
    setShowFeedback(true);
    const domainForAnswer = (session?.content?.type ?? activeDomain).replace("_academic", "");
    const submittedText = currentQ
      ? formatStudentAnswerForFeedback(currentQ, domainForAnswer, submittedAnswer)
      : typeof submittedAnswer === "string"
        ? submittedAnswer
        : JSON.stringify(submittedAnswer);
    setAnswers((prev) => {
      const next = [...prev, {
        question: currentQ?.question ?? "",
        content: currentQ,
        submittedAnswer: submittedText,
        correct: isCorrect,
      }];
      answersRef.current = next;
      return next;
    });
  };

  const handleNext = () => {
    setShowFeedback(false);
    setSelectedIdx(-1);
    setLastSubmittedAnswer(null);
    setListenedOnce(false);
    stopSpeaking();
    if (qIdx < questions.length - 1) {
      setQIdx(qIdx + 1);
    } else {
      completeSession();
    }
  };

  const handleRetryQuestion = () => {
    setAnswers((prev) => {
      const next = prev.slice(0, -1);
      answersRef.current = next;
      return next;
    });
    setShowFeedback(false);
    setSelectedIdx(-1);
    setLastSubmittedAnswer(null);
    setLastCorrect(false);
    stopSpeaking();
    if (session?.content?.type === "listening") {
      const questionText = questions[qIdx]?.question?.trim() ?? "";
      preloadListeningQuestion(
        session.content.data as Record<string, unknown>,
        qIdx,
        questionText,
      );
    }
  };

  // ─── Shared helpers ───────────────────────────────────────────────────────
  const sessionTrail = (domain: string): Crumb[] => {
    const c = DOMAIN_CONFIG[domain] ?? DOMAIN_CONFIG.listening;
    return [
      { label: "Practice", icon: HomeIcon, onClick: exitToHome },
      { label: domainLabel(domain), icon: c.icon },
    ];
  };

  useBreadcrumbTrail(view === "home" ? undefined : sessionTrail(activeDomain));

  // ─── Global loading guard ─────────────────────────────────────────────────
  if (!studentId || loadingStudent || loadingProgress) {
    return (
      <LoadingScreen />
    );
  }

  // ─── Domain progress shape for charts ────────────────────────────────────
  const domains: DomainProgress[] = (progressData?.domains ?? []).map(d => {
    const ext = d as typeof d & { scaleMin?: number; scaleMax?: number; sessionHistory?: SessionPoint[] };
    return {
      domain:       d.domain,
      currentLevel: d.currentLevel,
      exitThreshold: d.exitThreshold,
      levelLabel:   d.levelLabel,
      scaleMin:     ext.scaleMin ?? 1,
      scaleMax:     ext.scaleMax ?? 6,
      sessionHistory: ext.sessionHistory ?? [],
    };
  });

  if (view === "home") {
    return (
      <HomeDashboardView
        studentName={studentData?.name ?? ""}
        avatarUrl={studentData?.avatarUrl}
        totalXp={streakData?.totalXp ?? 0}
        currentStreak={streakData?.currentStreak ?? 0}
        rank={streakData?.rank ?? "Newcomer"}
        nextRankXp={streakData?.nextRankXp ?? 100}
        domains={domains}
        nudgeMessage={pathwayData?.nudgeMessage}
        suggestions={suggestions}
        showCoachSuggestions={aiSuggestionsEnabled}
        speaking={speaking}
        onSpeakSuggestion={speakPassage}
        onStopSpeaking={stopSpeaking}
        canPractice={fullStudentData?.canPractice !== false}
        accessReason={fullStudentData?.accessReason}
        onStartSession={startSession}
        onNavigateBilling={() => setLocation("/billing")}
      />
    );
  }

  if (view === "loading") {
    return <SessionLoadingView domain={activeDomain} />;
  }

  if (view === "finishing") {
    return <LoadingScreen fullHeight={false} message="Reviewing your answers" />;
  }

  if (view === "error") {
    return (
      <SessionErrorView
        errorMsg={errorMsg}
        onBack={exitToHome}
        onRetry={() => startSession(activeDomain)}
      />
    );
  }

  if (view === "complete") {
    return (
      <SessionCompleteView
        answers={answers}
        sessionResult={sessionResult}
        onContinue={exitToHome}
      />
    );
  }

  // view === "session"
  if (!session?.content?.data) {
    return (
      <SessionErrorView
        errorMsg="This practice session could not be loaded. Please try again."
        onBack={exitToHome}
        onRetry={() => startSession(activeDomain)}
      />
    );
  }

  // L1–2 tap mode bypasses the regular session pipeline (useTapMode flag or legacy image_library type).
  const useTapMode =
    session.content.data?.useTapMode === true
    || (session.content.type === "image_library" && session.content.data?.useTapMode !== false);

  if (useTapMode) {
    return (
      <div className="flex flex-1 min-h-0 w-full flex-col">
      <ImageLibrarySession
        data={{
          ...session.content.data,
          keyUse: session.keyUse ?? session.content.data?.keyUse,
        }}
        studentId={studentId ?? undefined}
        sessionId={session.sessionId}
        level={Number(session.levelStart ?? 1)}
        preloadListeningQuestion={preloadListeningQuestion}
        speakFeedback={speakFeedback}
        preloadFeedback={preloadFeedback}
        isSpeaking={speaking}
        isPaused={paused}
        isTtsReady={ttsReady}
        isLoadingTts={ttsLoading}
        stopSpeaking={stopSpeaking}
        onToggleAgentVoice={toggleSpeaking}
        onComplete={(imageAnswers) => {
          stopSpeaking();
          answersRef.current = imageAnswers;
          setAnswers(imageAnswers);
          completeSession(imageAnswers);
        }}
      />
      </div>
    );
  }

  // view === "session" — AI-generated content (levels 3–6)
  return (
    <div className="flex flex-1 min-h-0 w-full flex-col">
    <SessionProvider value={{
      session,
      activeDomain,
      qIdx,
      questions,
      currentQ,
      showFeedback,
      lastCorrect,
      selectedIdx,
      answeredCount: answers.length,
      lastSubmittedAnswer,
      listenedOnce,
      onAnswer:      handleAnswer,
      onAnswerNonMC: handleAnswerNonMC,
      onNext:        handleNext,
      onRetryQuestion: handleRetryQuestion,
      speaking,
      paused,
      ttsLoading,
      ttsReady,
      onToggleAgentVoice: toggleSpeaking,
      speakPassage,
      speakFeedback,
      preloadFeedback,
      speakTaskSession,
      speakQuestion,
      speakListeningQuestion,
      speakWritingSession,
      speakSpeakingSession,
      onSpeak:        speakPassage,
      onStopSpeaking: stopSpeaking,
      sttSupported,
      sttTranscript,
      sttInterim,
      sttLevel,
      sttError: sttError ?? "",
      recording,
      finalizingSpeaking,
      onStartRecording: () => {
        stopSpeaking();
        setRecording(true);
        resetSttTranscript();
        if (sttSupported) startSttListening();
      },
      onStopRecording:  () => { setRecording(false); setFinalizingSpeaking(true); stopSttListening(); },
      studentLevel: Number(session?.levelStart ?? 1),
      productionReview,
      onContinueProduction,
      onRetryProduction,
      writingText,
      setWritingText,
      onSubmitWriting: (text) => {
        const data = session?.content?.data;
        writingCoachRef.current.tryCount += 1;
        const tryCount = writingCoachRef.current.tryCount;
        setProductionReview({ kind: "writing", text, feedback: null, loading: true, tryCount });
        void loadItemFeedback({
          domain: "writing",
          level: Number(session?.levelStart ?? 1),
          format: "writing",
          question: String(data?.prompt ?? ""),
          studentAnswer: text,
          prompt: data?.prompt ?? undefined,
          passage: data?.passage ?? undefined,
          scaffold: (data?.sentenceFrame ?? data?.sentence_frame) ?? undefined,
          framework: data?.framework ?? undefined,
          keyUse: session?.keyUse ?? data?.keyUse ?? undefined,
          imageTags: (data?.imageTags ?? data?.tags) ?? undefined,
          imageDescription: data?.imageDescription || undefined,
          minSentences: data?.minSentences != null ? Number(data.minSentences) : undefined,
          options: (data?.wordBank ?? data?.word_bank) ?? undefined,
          tryCount: writingCoachRef.current.tryCount,
          lastJudgment: writingCoachRef.current.lastJudgment,
          lastCoachTip: writingCoachRef.current.lastCoachTip || undefined,
          lastStudentAnswer: writingCoachRef.current.lastStudentAnswer || undefined,
        }).then((feedback) => {
          writingCoachRef.current.lastStudentAnswer = text;
          if (feedback) {
            writingCoachRef.current.lastJudgment = feedback.judgment;
            writingCoachRef.current.lastCoachTip = feedback.tryAgainTip || feedback.spokenText || "";
          }
          setProductionReview({
            kind: "writing",
            text,
            feedback,
            loading: false,
            tryCount: writingCoachRef.current.tryCount,
          });
        });
      },
    }}>
      <SessionActiveView />
    </SessionProvider>
    </div>
  );
}
