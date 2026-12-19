import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Clock, ArrowLeft, AlertTriangle, ShieldAlert, Image as ImageIcon, Home as HomeIcon } from 'lucide-react';
import { Button } from '../components/Button';
import axios from 'axios';
import { API_URL } from '../config/api';
import { useAuth } from '../context/AuthContext';
import LatexRenderer from '../components/LatexRenderView';
import { useIsMobile } from '../utils/device';
import { checkAnswer, normalizeOptionLetter } from '../utils/answerEvaluation';
import QuestionStatusIcon from '../components/QuestionStatusIcon';

// Helper to safely access sessionStorage in strict/lockdown environments
const getSafeSessionStorage = () => {
  try {
    const s = window.sessionStorage;
    s.setItem('__test__', '1');
    s.removeItem('__test__');
    return s;
  } catch (e) {
    const store = {};
    return {
      getItem: (key) => store[key] || null,
      setItem: (key, val) => { store[key] = String(val); },
      removeItem: (key) => { delete store[key]; }
    };
  }
};
const safeSessionStorage = getSafeSessionStorage();

// Deterministic per-student PRNG & Fisher-Yates shuffle (keeps TestPaperPdfView & master key unaffected)
function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createSeededRng(seedStr) {
  let a = hashSeed(String(seedStr || 'default'));
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fisherYatesShuffle(arr, rng) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function shuffleQuestionsForStudent(rawQuestions, seedStr) {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) return [];
  const rng = createSeededRng(seedStr);

  // Tag each question with its original DB index
  const tagged = rawQuestions.map((q, idx) => ({ ...q, _origIdx: idx }));

  // Group by subject preserving section order, and shuffle questions within each subject
  const subjectOrder = [];
  const bySubject = {};
  tagged.forEach((q) => {
    const sub = q.subject || 'General';
    if (!bySubject[sub]) {
      bySubject[sub] = [];
      subjectOrder.push(sub);
    }
    bySubject[sub].push(q);
  });

  const shuffledQuestions = subjectOrder.flatMap((sub) => fisherYatesShuffle(bySubject[sub], rng));

  // Shuffle MCQ options per question and remap correct_answer locally
  return shuffledQuestions.map((q) => {
    const rawType = (q.question_pattern || q.type || 'MCQ').toUpperCase();
    const isNumerical = rawType === 'NUMERICAL' || rawType === 'INTEGER';
    if (isNumerical || !Array.isArray(q.options) || q.options.length <= 1) {
      return q;
    }

    const optIndices = q.options.map((_, i) => i);
    const optPerm = fisherYatesShuffle(optIndices, rng);
    const shuffledOptions = optPerm.map((origOptIdx) => q.options[origOptIdx]);

    const origKeyLetter = normalizeOptionLetter(q.correct_answer, 'MCQ');
    const origKeyIdx = origKeyLetter ? origKeyLetter.charCodeAt(0) - 65 : -1;
    const newKeyIdx = origKeyIdx >= 0 ? optPerm.indexOf(origKeyIdx) : -1;
    const newCorrectAnswer = newKeyIdx !== -1 ? String.fromCharCode(65 + newKeyIdx) : q.correct_answer;

    return {
      ...q,
      options: shuffledOptions,
      correct_answer: newCorrectAnswer,
      _origCorrectAnswer: q.correct_answer,
      _optPerm: optPerm
    };
  });
}

const fallbackQuestions = [
  { id: 1, subject: "Physics", type: "MCQ", text: "A particle is moving in a circle of radius R with a constant speed v. What is the magnitude of average velocity after it has moved by an angle θ?", options: ["2v sin(θ/2) / θ", "v sin(θ)", "v cos(θ)", "v sin(θ/2)"], correct_answer: "0" },
  { id: 2, subject: "Physics", type: "NUMERICAL", text: "A car accelerates from rest at a constant rate 'a' for some time, after which it decelerates at a constant rate 'b' to come to rest. If total time elapsed is t, what is the maximum velocity acquired by car in terms of a, b, and t? (Enter 12 for demo)", correct_answer: "12" },
  { id: 3, subject: "Chemistry", type: "MCQ", text: "Which of the following has the highest dipole moment?", options: ["CH3Cl", "CH2Cl2", "CHCl3", "CCl4"], correct_answer: "0" },
  { id: 4, subject: "Mathematics", type: "MCQ", text: "The value of ∫ e^x (f(x) + f'(x)) dx is:", options: ["e^x f(x) + C", "e^x f'(x) + C", "e^x/f(x) + C", "None of these"], correct_answer: "0" }
];

export default function TestConsole() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isMobile = useIsMobile();

  const [mockQuestions, setMockQuestions] = useState([]);
  const [dbTestId, setDbTestId] = useState(null);
  const [testTitle, setTestTitle] = useState('');
  const [scheduledAt, setScheduledAt] = useState(null);
  const [isLoadingTest, setIsLoadingTest] = useState(true);
  const [countdown, setCountdown] = useState(null); // seconds remaining until schedule

  const [isStarted, setIsStarted] = useState(false);
  const [isFullscreenError, setIsFullscreenError] = useState(false);
  const [violationWarning, setViolationWarning] = useState(null);
  const [violationsCount, setViolationsCount] = useState(0);
  const [violationsList, setViolationsList] = useState([]);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [submittedSubId, setSubmittedSubId] = useState(null);
  const [submissionTimeSpent, setSubmissionTimeSpent] = useState(0);
  const [resumeCountdown, setResumeCountdown] = useState(null);

  const [showInstructions, setShowInstructions] = useState(false);
  const [showQuestionPaper, setShowQuestionPaper] = useState(false);
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);

  const [webcamStream, setWebcamStream] = useState(null);
  const [webcamPermissionGranted, setWebcamPermissionGranted] = useState(true);
  const [webcamError, setWebcamError] = useState(null);
  const [webcamLoading, setWebcamLoading] = useState(false);

  const [faceDetected, setFaceDetected] = useState(true);
  const [multipleFaces, setMultipleFaces] = useState(false);
  const [lookAwayCountdown, setLookAwayCountdown] = useState(60);
  const videoRef = useRef(null);
  const trackerTaskRef = useRef(null);

  // Proctoring stability refs
  const lastViolationTimeRef = useRef(0);
  const isViolationModalOpenRef = useRef(false);
  const blurTimeoutRef = useRef(null);
  const violationsCountRef = useRef(0);

  const [currentQ, setCurrentQ] = useState(0);
  const [timeLeft, setTimeLeft] = useState(10800);
  const [answers, setAnswers] = useState({});
  const [status, setStatus] = useState([]);

  const answersRef = useRef({});
  answersRef.current = answers;
  const violationsListRef = useRef([]);
  violationsListRef.current = violationsList;
  const isSubmittingRef = useRef(false);
  const handleSubmitRef = useRef(null);

  const stopWebcam = () => { };

  const buildCanonicalAnswers = (ansMap, qList) => {
    const out = {};
    (qList || []).forEach((q, shuffledIdx) => {
      const ans = ansMap?.[shuffledIdx];
      if (ans === undefined || ans === null || String(ans).trim() === '') return;
      const targetIdx = typeof q._origIdx === 'number' ? q._origIdx : shuffledIdx;
      if (Array.isArray(q._optPerm)) {
        const letter = normalizeOptionLetter(ans, 'MCQ');
        const newOptIdx = letter ? letter.charCodeAt(0) - 65 : -1;
        if (newOptIdx >= 0 && newOptIdx < q._optPerm.length) {
          out[targetIdx] = String.fromCharCode(65 + q._optPerm[newOptIdx]);
          return;
        }
      }
      out[targetIdx] = ans;
    });
    return out;
  };

  useEffect(() => {
    const studentSeed = `${user?.id || user?.email || 'guest'}::${id}`;
    // Fetch test questions
    axios.get(`${API_URL}/api/tests/${id}`)
      .then(res => {
        const shuffled = shuffleQuestionsForStudent(res.data.questions || [], studentSeed);
        setMockQuestions(shuffled);
        setDbTestId(res.data.testId);
        setTestTitle(res.data.title || '');
        if (res.data.scheduled_at) {
          setScheduledAt(new Date(res.data.scheduled_at));
        }
        let savedAnswers = {};
        try {
          const cached = localStorage.getItem(`iksha_test_answers_${id}`);
          if (cached) savedAnswers = JSON.parse(cached);
        } catch { }
        setAnswers(savedAnswers);
        setStatus(shuffled.map((_, i) => {
          if (savedAnswers[i] !== undefined) return 'ANSWERED';
          return i === 0 ? 'NOT_ANSWERED' : 'NOT_VISITED';
        }));
        setIsLoadingTest(false);

        // Fallback to server-side saved draft if localStorage is empty
        if (Object.keys(savedAnswers).length === 0 && (user?.id || user?.email)) {
          const targetId = res.data.testId || id;
          axios.get(`${API_URL}/api/tests/${targetId}/draft`, {
            params: { userId: user?.id || '', email: user?.email || '' }
          }).then(draftRes => {
            const draft = draftRes.data?.draft;
            if (draft?.answers && Object.keys(draft.answers).length > 0) {
              setAnswers(draft.answers);
              setStatus(shuffled.map((_, i) => {
                if (draft.answers[i] !== undefined) return 'ANSWERED';
                return i === 0 ? 'NOT_ANSWERED' : 'NOT_VISITED';
              }));
            }
          }).catch(() => { });
        }
      })
      .catch(err => {
        console.warn("Failed to fetch live API payload. Activating fallback demo exam payload.", err);
        const shuffledFallback = shuffleQuestionsForStudent(fallbackQuestions, studentSeed);
        setMockQuestions(shuffledFallback);
        setDbTestId("mock-demo-uuid-1234");
        let savedAnswers = {};
        try {
          const cached = localStorage.getItem(`iksha_test_answers_${id}`);
          if (cached) savedAnswers = JSON.parse(cached);
        } catch { }
        setAnswers(savedAnswers);
        setStatus(shuffledFallback.map((_, i) => {
          if (savedAnswers[i] !== undefined) return 'ANSWERED';
          return i === 0 ? 'NOT_ANSWERED' : 'NOT_VISITED';
        }));
        setIsLoadingTest(false);
      });
  }, [id, user?.id, user?.email]);

  // Persist answers locally during the exam so refreshing or connection blips never lose student progress
  useEffect(() => {
    if (id && Object.keys(answers).length > 0) {
      try {
        localStorage.setItem(`iksha_test_answers_${id}`, JSON.stringify(answers));
      } catch { }
    }
  }, [answers, id]);

  // Debounced server-side draft sync so answers are always recoverable even if browser/localStorage is cleared
  useEffect(() => {
    if (!isStarted || isSubmitted || !id || (!user?.id && !user?.email)) return;
    if (Object.keys(answers).length === 0) return;

    const timer = setTimeout(() => {
      const targetId = dbTestId || id;
      axios.post(`${API_URL}/api/tests/${targetId}/draft`, {
        userId: user?.id || null,
        email: user?.email || null,
        answers,
        canonicalAnswers: buildCanonicalAnswers(answers, mockQuestions),
        currentQ,
        timeLeft,
        status
      }).catch(() => { });
    }, 2000);

    return () => clearTimeout(timer);
  }, [answers, isStarted, isSubmitted, id, dbTestId, user?.id, user?.email]);

  // Live countdown to scheduled exam time
  useEffect(() => {
    if (!scheduledAt) return;
    const tick = () => {
      const diff = Math.ceil((scheduledAt.getTime() - Date.now()) / 1000);
      setCountdown(diff > 0 ? diff : 0);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [scheduledAt]);

  // Format seconds into HH:MM:SS
  const formatCountdown = (secs) => {
    if (secs === null || secs === undefined) return '';
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
    return `${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
  };

  const isLocked = scheduledAt && countdown !== null && countdown > 0;

  useEffect(() => {
    if (!isStarted || isSubmitted || violationWarning) return;
    const timer = setInterval(() => {
      setTimeLeft(prev => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [isStarted, isSubmitted, violationWarning]);

  // Auto-submit when timer hits 0 using ref to avoid stale closures on answers
  useEffect(() => {
    if (isStarted && !isSubmitted && !violationWarning && timeLeft <= 0) {
      if (handleSubmitRef.current) {
        handleSubmitRef.current();
      }
    }
  }, [isStarted, isSubmitted, violationWarning, timeLeft]);

  // Window Focus and Fullscreen Event Listeners with Debounce and Cooldown
  useEffect(() => {
    if (!isStarted || isSubmitted) return;

    const handleFullscreenChange = () => {
      if (!document.fullscreenElement && !isViolationModalOpenRef.current) {
        handleViolation("Fullscreen mode was exited. Fullscreen is mandatory during the exam.");
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden && !isViolationModalOpenRef.current) {
        handleViolation("Tab switch detected. You are not allowed to navigate away from the exam page.");
      }
    };

    const handleBlur = () => {
      if (isViolationModalOpenRef.current) return;
      if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current);
      // Give a 1500ms grace period so fleeting OS notifications or window clicks don't falsely flag
      blurTimeoutRef.current = setTimeout(() => {
        if (!document.hasFocus() && !isViolationModalOpenRef.current && (document.hidden || !document.fullscreenElement)) {
          handleViolation("Window focus lost. You are restricted from switching to other applications.");
        }
      }, 1500);
    };

    const handleFocus = () => {
      if (blurTimeoutRef.current) {
        clearTimeout(blurTimeoutRef.current);
        blurTimeoutRef.current = null;
      }
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
      if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current);
    };
  }, [isStarted, isSubmitted]);

  // 60-Second Resume Countdown Timer
  useEffect(() => {
    if (!violationWarning || resumeCountdown === null || isSubmitted) return;

    if (resumeCountdown <= 0) {
      const reason = "Failed to resume the exam within the 60-second limit.";
      if (handleSubmitRef.current) {
        handleSubmitRef.current(reason);
      }
      return;
    }

    const timer = setInterval(() => {
      setResumeCountdown(prev => {
        if (prev === null) {
          clearInterval(timer);
          return null;
        }
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [violationWarning, resumeCountdown, isSubmitted]);

  // 1. Right Click Block (disables functionality silently across the entire TestConsole page)
  useEffect(() => {
    const handleContextMenu = (e) => {
      e.preventDefault();
    };
    document.addEventListener('contextmenu', handleContextMenu);
    return () => {
      document.removeEventListener('contextmenu', handleContextMenu);
    };
  }, []);

  // Keyboard and Input Blockers (Clipboard & Shortcuts, no mouseleave)
  useEffect(() => {
    if (!isStarted || isSubmitted) return;

    // 2. Copy/Paste/Cut Blocks
    const handleCopy = (e) => {
      e.preventDefault();
      alert("Copying text is disabled during the exam.");
    };
    const handleCut = (e) => {
      e.preventDefault();
    };
    const handlePaste = (e) => {
      e.preventDefault();
      alert("Pasting text is disabled during the exam.");
    };

    // 3. System & Developer Shortcuts Block
    const handleKeyDown = (e) => {
      if (e.key === 'F12') {
        e.preventDefault();
        alert("Developer tools are disabled during the exam.");
        return;
      }
      if (e.ctrlKey && e.shiftKey && (e.key === 'I' || e.key === 'J' || e.key === 'C' || e.key === 'i' || e.key === 'j' || e.key === 'c')) {
        e.preventDefault();
        alert("Developer tools are disabled during the exam.");
        return;
      }
      if (e.ctrlKey && (e.key === 'U' || e.key === 'u')) {
        e.preventDefault();
        alert("View source is disabled during the exam.");
        return;
      }
      if ((e.ctrlKey && (e.key === 'R' || e.key === 'r')) || e.key === 'F5') {
        e.preventDefault();
        alert("Page reloading is disabled during the exam.");
        return;
      }
      if (e.ctrlKey && (e.key === 'C' || e.key === 'c' || e.key === 'V' || e.key === 'v' || e.key === 'X' || e.key === 'x')) {
        e.preventDefault();
        return;
      }
      if (e.altKey || e.metaKey) {
        e.preventDefault();
        return;
      }
    };

    document.addEventListener('copy', handleCopy);
    document.addEventListener('cut', handleCut);
    document.addEventListener('paste', handlePaste);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('copy', handleCopy);
      document.removeEventListener('cut', handleCut);
      document.removeEventListener('paste', handlePaste);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isStarted, isSubmitted]);

  const handleViolation = (reason) => {
    const now = Date.now();
    // 5-second cooldown to prevent stacked/cascading events (e.g. fullscreenchange + blur + visibilitychange firing together)
    if (now - lastViolationTimeRef.current < 5000) {
      return;
    }
    if (isViolationModalOpenRef.current) {
      return;
    }
    lastViolationTimeRef.current = now;
    isViolationModalOpenRef.current = true;

    const timestamp = new Date().toISOString();
    const currentCount = violationsCountRef.current + 1;
    violationsCountRef.current = currentCount;
    setViolationsCount(currentCount);

    const updatedViolations = [...violationsListRef.current, { reason, timestamp, severity: "HIGH" }];
    setViolationsList(updatedViolations);

    setViolationWarning({ reason, count: currentCount });
    setResumeCountdown(60);
  };

  const enforceFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
    } catch (err) {
      console.warn("Fullscreen request blocked by browser:", err.message);
    }
  };

  const gracefullyExit = async () => {
    try { if (document.fullscreenElement) await document.exitFullscreen(); } catch (e) { }
  };

  const handleSubmit = (forcedViolationReason = null, currentViolations = violationsListRef.current, currentCount = violationsCountRef.current) => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;

    let violationReason = null;
    if (forcedViolationReason && typeof forcedViolationReason === 'string') {
      violationReason = forcedViolationReason;
    }

    const latestAnswers = answersRef.current || {};
    let score = 0, correct = 0, wrong = 0, unattempted = 0;
    mockQuestions.forEach((q, i) => {
      if (latestAnswers[i] !== undefined && latestAnswers[i] !== null && String(latestAnswers[i]).trim() !== '') {
        if (checkAnswer(latestAnswers[i], q)) { score += 4; correct++; }
        else { score -= 1; wrong++; }
      } else unattempted++;
    });

    const finalViolations = [...currentViolations];
    if (violationReason && !finalViolations.some(v => v.reason === violationReason)) {
      finalViolations.push({
        reason: violationReason,
        timestamp: new Date().toISOString(),
        severity: "CRITICAL"
      });
    }

    // Map shuffled answers back to original unshuffled question indices & option letters for DB/analytics
    const canonicalAnswers = buildCanonicalAnswers(latestAnswers, mockQuestions);

    const payload = {
      testId: dbTestId || id,
      userId: user?.id || null,
      email: user?.email || 'student@ikshatests.com',
      score: score,
      correctCount: correct,
      wrongCount: wrong,
      skippedCount: unattempted,
      answers: canonicalAnswers,
      proctoring: {
        seb_verified: false,
        seb_bypassed: false,
        video_proctored: false,
        violations_count: currentCount,
        violations: finalViolations
      }
    };

    const timeSpent = Math.max(0, 10800 - timeLeft);
    setSubmissionTimeSpent(timeSpent);

    axios.post(`${API_URL}/api/submissions`, payload)
      .then(res => {
        console.log("Submission successful:", res.data);
        const subId = res.data?.submission?.id || res.data?.id;
        if (subId) {
          setSubmittedSubId(subId);
        }
      })
      .catch(err => {
        console.error("Submission error:", err);
      });

    try {
      localStorage.removeItem(`iksha_test_answers_${id}`);
    } catch { }

    stopWebcam();
    setIsSubmitted(true);
    gracefullyExit();
  };
  handleSubmitRef.current = handleSubmit;

  const formatTime = (sec) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const updateStatus = (index, newStatus) => {
    setStatus(prev => {
      const newArr = [...prev];
      newArr[index] = newStatus;
      return newArr;
    });
  };

  const handleSaveAndNext = () => {
    if (answers[currentQ] !== undefined) updateStatus(currentQ, 'ANSWERED');
    else updateStatus(currentQ, 'NOT_ANSWERED');
    goNext();
  };

  const handleClear = () => {
    const newAnswers = { ...answers };
    delete newAnswers[currentQ];
    setAnswers(newAnswers);
    updateStatus(currentQ, 'NOT_ANSWERED');
  };

  const handleMarkReview = () => {
    if (answers[currentQ] !== undefined) updateStatus(currentQ, 'ANSWERED_MARKED');
    else updateStatus(currentQ, 'MARKED');
    goNext();
  };

  const goNext = () => {
    if (currentQ < mockQuestions.length - 1) {
      const nextQ = currentQ + 1;
      if (status[nextQ] === 'NOT_VISITED') updateStatus(nextQ, 'NOT_ANSWERED');
      setCurrentQ(nextQ);
    }
  };

  const goPrev = () => {
    if (currentQ > 0) {
      const prevQ = currentQ - 1;
      if (status[prevQ] === 'NOT_VISITED') updateStatus(prevQ, 'NOT_ANSWERED');
      setCurrentQ(prevQ);
    }
  };

  const jumpToQ = (index) => {
    if (status[index] === 'NOT_VISITED') updateStatus(index, 'NOT_ANSWERED');
    setCurrentQ(index);
  };

  const getStatusColor = (s) => {
    switch (s) {
      case 'ANSWERED': return 'bg-[#22c55e] border-[#16a34a] text-white rounded-t-lg rounded-b shadow-[inset_0_-3px_0_rgba(0,0,0,0.2)]';
      case 'NOT_ANSWERED': return 'bg-[#ef4444] border-[#dc2626] text-white rounded-t-lg rounded-b shadow-[inset_0_-3px_0_rgba(0,0,0,0.2)]';
      case 'NOT_VISITED': return 'bg-[#e2e8f0] border-[#cbd5e1] text-[#475569] rounded-sm';
      case 'MARKED': return 'bg-[#9333ea] border-[#7e22ce] text-white rounded-full';
      case 'ANSWERED_MARKED': return 'bg-[#9333ea] border-[#7e22ce] text-white rounded-full relative';
      default: return 'bg-[#e2e8f0] text-[#475569]';
    }
  };

  if (isMobile) {
    return (
      <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[#0a0f1d] text-white p-6 overflow-y-auto">
        <div className="max-w-lg w-full bg-[#131b2e]/95 border border-indigo-500/30 p-8 sm:p-10 rounded-3xl backdrop-blur-2xl shadow-2xl relative overflow-hidden flex flex-col items-center text-center">
          {/* Ambient decorative glowing spots */}
          <div className="absolute -top-16 -right-16 w-44 h-44 bg-indigo-500/20 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute -bottom-16 -left-16 w-44 h-44 bg-purple-500/20 rounded-full blur-3xl pointer-events-none" />

          {/* Desktop Required Icon */}
          <div className="w-20 h-20 rounded-3xl bg-gradient-to-br from-indigo-500/20 to-purple-600/20 border border-indigo-400/40 flex items-center justify-center text-indigo-300 shadow-xl mb-6 relative">
            <span className="material-symbols-outlined text-4xl">laptop_mac</span>
            <span className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-red-500/90 text-white flex items-center justify-center text-xs font-black shadow-md border-2 border-[#131b2e]">
              ✕
            </span>
          </div>

          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-400/10 text-amber-300 border border-amber-400/30 mb-3">
            <span className="material-symbols-outlined text-[14px]">desktop_windows</span>
            Desktop / Laptop Environment Required
          </div>

          <h1 className="text-2xl sm:text-3xl font-black text-white font-headline tracking-tight mb-3">
            Exam Blocked on Mobile
          </h1>

          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed mb-6 font-medium">
            To strictly maintain national CBT (Computer-Based Test) simulation standards and ensure full proctoring compliance (fullscreen lock, keyboard navigation, focus monitor), taking examinations from mobile devices or tablets is disabled.
          </p>

          {/* Feature List of what they CAN do on mobile */}
          <div className="w-full bg-[#0a0f1d]/80 border border-slate-800 rounded-2xl p-4 sm:p-5 mb-6 text-left text-xs space-y-2.5">
            <p className="font-bold text-[#81c3d7] flex items-center gap-2 uppercase tracking-wider text-[11px]">
              <span className="material-symbols-outlined text-[16px] text-emerald-400">check_circle</span>
              Features you can access on this mobile device:
            </p>
            <ul className="space-y-2 pl-4 text-slate-300 list-disc">
              <li>Detailed score diagnostic reports & percentile analytics</li>
              <li>Browse question papers & solution keys</li>
              <li>View upcoming mock test schedule and syllabus breakdown</li>
              <li>Administrative features and student workspaces</li>
            </ul>
          </div>

          {/* Action buttons */}
          <div className="w-full space-y-3">
            <button
              onClick={() => navigate('/library')}
              className="w-full py-3.5 px-6 rounded-xl font-black uppercase tracking-wider text-xs bg-gradient-to-r from-indigo-600 to-purple-600 hover:brightness-110 text-white shadow-lg shadow-indigo-500/25 transition-all cursor-pointer active:scale-95"
            >
              Browse Test Library
            </button>
            <button
              onClick={() => navigate('/dashboard')}
              className="w-full py-3 px-6 rounded-xl font-bold uppercase tracking-wider text-xs bg-slate-800/80 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-all cursor-pointer active:scale-95"
            >
              Return to Dashboard
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (isLoadingTest) return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[#0f172a] text-white uppercase tracking-widest font-black animate-pulse">Decrypting Payload...</div>;

  if (!isStarted) {
    return (
      <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[#0a0f1d] text-white p-6 overflow-y-auto">
        <div className="absolute top-6 left-6 flex items-center gap-3 z-[101]">
          <button
            onClick={() => { stopWebcam(); navigate(-1); }}
            className="flex items-center gap-2 px-5 py-2.5 bg-slate-800/80 hover:bg-slate-700 text-slate-200 font-bold rounded-xl border border-slate-700/50 transition-all cursor-pointer"
          >
            <ArrowLeft size={16} />
            <span>Back</span>
          </button>
          <button
            onClick={() => { stopWebcam(); navigate('/'); }}
            className="flex items-center justify-center p-3 bg-slate-800/80 hover:bg-slate-700 text-slate-200 font-bold rounded-xl border border-slate-700/50 transition-all cursor-pointer"
            title="Back to Home"
          >
            <HomeIcon size={16} />
          </button>
        </div>

        <div className="max-w-2xl w-full bg-[#131b2e]/90 border border-slate-700/50 p-8 md:p-10 rounded-3xl backdrop-blur-xl shadow-2xl relative overflow-hidden flex flex-col justify-between min-h-[400px]">
          <div className="absolute -top-12 -left-12 w-48 h-48 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none"></div>
          <div className="absolute -bottom-12 -right-12 w-48 h-48 bg-purple-500/10 rounded-full blur-3xl pointer-events-none"></div>

          <div>
            <h2 className="text-2xl font-black mb-1 uppercase tracking-tight bg-clip-text text-transparent bg-gradient-to-r from-indigo-400 to-purple-400">
              Exam Security Check
            </h2>
            <p className="text-xs text-slate-400 mb-6 font-semibold">
              IkshaTests secure proctoring is enabled for this assessment. Please review guidelines below:
            </p>

            <div className="space-y-4 text-xs">
              <div className="flex items-start gap-3">
                <span className="material-symbols-outlined text-indigo-400 text-sm mt-0.5 font-bold">fullscreen</span>
                <div>
                  <p className="font-bold text-slate-200">Mandatory Fullscreen</p>
                  <p className="text-slate-400 text-[10px]">The exam will automatically request fullscreen mode to simulate authentic CBT testing conditions.</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="material-symbols-outlined text-indigo-400 text-sm mt-0.5 font-bold">visibility_off</span>
                <div>
                  <p className="font-bold text-slate-200">Focus Lock Enforcement</p>
                  <p className="text-slate-400 text-[10px]">Switching windows, tab swapping, or Alt+Tab logs focus loss warnings immediately.</p>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-8 space-y-3">
            {isLocked && (
              <div className="flex items-center gap-3 p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl">
                <span className="material-symbols-outlined text-amber-400 text-xl">lock_clock</span>
                <div>
                  <p className="text-xs font-black text-amber-300 uppercase tracking-wider">Exam Scheduled</p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Opens on{' '}
                    <span className="text-amber-200 font-bold">
                      {scheduledAt?.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })}
                    </span>
                  </p>
                </div>
              </div>
            )}
            <button
              disabled={isLocked}
              onClick={async () => {
                if (isLocked) return;
                await enforceFullscreen();
                setIsStarted(true);
              }}
              className={`w-full py-4 rounded-xl font-black uppercase tracking-widest transition-all flex items-center justify-center gap-2 shadow-lg ${isLocked
                  ? 'bg-slate-700/60 text-slate-400 cursor-not-allowed border border-slate-600/40'
                  : 'bg-gradient-to-r from-indigo-600 to-purple-600 hover:brightness-110 text-white shadow-indigo-500/20 cursor-pointer active:scale-95'
                }`}
            >
              {isLocked ? (
                <>
                  <span className="material-symbols-outlined text-lg">lock</span>
                  Starts in {formatCountdown(countdown)}
                </>
              ) : (
                <>
                  <span className="material-symbols-outlined text-lg">rocket_launch</span>
                  Start Exam
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (isSubmitted) {
    let score = 0, correct = 0, wrong = 0, unattempted = 0;
    const subjectMap = {};

    mockQuestions.forEach((q, i) => {
      const subName = q.subject || 'General';
      if (!subjectMap[subName]) {
        subjectMap[subName] = { name: subName, total: 0, correct: 0, wrong: 0, skipped: 0, score: 0 };
      }
      subjectMap[subName].total += 1;

      if (answers[i] !== undefined && answers[i] !== null && String(answers[i]).trim() !== '') {
        if (checkAnswer(answers[i], q)) {
          score += 4;
          correct++;
          subjectMap[subName].correct += 1;
          subjectMap[subName].score += 4;
        } else {
          score -= 1;
          wrong++;
          subjectMap[subName].wrong += 1;
          subjectMap[subName].score -= 1;
        }
      } else {
        unattempted++;
        subjectMap[subName].skipped += 1;
      }
    });

    const totalQuestions = mockQuestions.length;
    const maxScore = totalQuestions * 4;
    const percentage = maxScore > 0 ? Math.max(0, Math.round((score / maxScore) * 100)) : 0;
    const attemptedCount = correct + wrong;
    const accuracy = attemptedCount > 0 ? Math.round((correct / attemptedCount) * 100) : 0;
    const penaltyLost = wrong * 1;
    const marksGained = correct * 4;

    const isNeet = (testTitle || '').toUpperCase().includes('NEET');
    const benchmarkCutoff = isNeet ? 137 : 92;
    const isCleared = score >= benchmarkCutoff;
    const benchmarkDiff = Math.abs(score - benchmarkCutoff);

    const subjects = Object.values(subjectMap).map(sub => {
      const subAttempted = sub.correct + sub.wrong;
      return {
        ...sub,
        maxScore: sub.total * 4,
        accuracy: subAttempted > 0 ? Math.round((sub.correct / subAttempted) * 100) : 0
      };
    });

    return (
      <div className="fixed inset-0 h-screen h-[100dvh] w-screen bg-[#070d1d] text-slate-100 flex flex-col justify-between p-3 sm:p-4 md:p-5 overflow-hidden select-none font-sans z-[100]">

        {/* 1. Header Bar */}
        <header className="flex items-center justify-between pb-2 border-b border-slate-800/80 shrink-0">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[11px] font-black uppercase tracking-wider">
              <span className="material-symbols-outlined text-sm">check_circle</span>
              Exam Completed
            </span>
            <h1 className="text-sm md:text-base font-black text-white truncate max-w-sm md:max-w-xl">
              {testTitle || 'Official Mock Examination'}
            </h1>
          </div>
          <div className="text-[11px] text-slate-400 font-medium hidden sm:block">
            Submitted at {new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}
          </div>
        </header>

        {/* 2. Middle Body: Fits within viewport without scrolling */}
        <main className="flex-1 min-h-0 flex flex-col justify-center gap-2.5 md:gap-3 py-2 max-w-5xl mx-auto w-full">

          {/* Card A: Score Hero & Quick Pill Breakdown */}
          <div className="bg-gradient-to-br from-[#11192e] via-[#0d1527] to-[#141d34] border border-slate-700/60 p-4 md:p-5 rounded-2xl shadow-xl flex flex-col sm:flex-row items-center justify-between gap-4 shrink-0">
            {/* Left: Score & Verdict */}
            <div className="flex items-center gap-4 sm:gap-6 text-center sm:text-left">
              <div>
                <span className="text-[10px] font-black uppercase tracking-widest text-indigo-400 block mb-0.5">Aggregate Score</span>
                <div className="flex items-baseline justify-center sm:justify-start gap-2">
                  <span className="text-4xl md:text-5xl font-black text-transparent bg-clip-text bg-gradient-to-r from-indigo-300 via-purple-200 to-pink-300 leading-none">
                    {score}
                  </span>
                  <span className="text-base md:text-lg font-bold text-slate-400">/ {maxScore}</span>
                </div>
              </div>
              <div className="flex flex-col gap-1.5 items-center sm:items-start">
                <span className="px-2.5 py-0.5 rounded-md text-[11px] font-black uppercase tracking-wider bg-white/10 text-slate-200 border border-white/10 w-fit">
                  {percentage}% Aggregate
                </span>
                <span className={`px-2.5 py-0.5 rounded-md text-[11px] font-black uppercase tracking-wider border flex items-center gap-1 w-fit ${isCleared
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                  }`}>
                  <span className="material-symbols-outlined text-xs">
                    {isCleared ? 'verified' : 'info'}
                  </span>
                  {isCleared ? `Cutoff Cleared (+${benchmarkDiff} pts)` : `Below Benchmark (-${benchmarkDiff} pts)`}
                </span>
              </div>
            </div>

            {/* Right: Quick Pill Breakdown (Correct, Wrong, Skipped) */}
            <div className="flex items-center gap-2 sm:gap-3">
              <div className="bg-[#18233c]/80 border border-slate-700/60 rounded-xl px-3.5 py-2 text-center min-w-[75px]">
                <p className="text-lg md:text-xl font-black text-emerald-400 leading-none">{correct}</p>
                <p className="text-[9px] font-bold text-slate-400 uppercase tracking-wider mt-0.5">Correct</p>
                <p className="text-[9px] text-emerald-400/80 font-bold">+{marksGained} pts</p>
              </div>
              <div className="bg-[#18233c]/80 border border-slate-700/60 rounded-xl px-3.5 py-2 text-center min-w-[75px]">
                <p className="text-lg md:text-xl font-black text-rose-400 leading-none">{wrong}</p>
                <p className="text-[9px] font-bold text-slate-400 uppercase tracking-wider mt-0.5">Wrong</p>
                <p className="text-[9px] text-rose-400/80 font-bold">-{penaltyLost} pts</p>
              </div>
              <div className="bg-[#18233c]/80 border border-slate-700/60 rounded-xl px-3.5 py-2 text-center min-w-[75px]">
                <p className="text-lg md:text-xl font-black text-slate-300 leading-none">{unattempted}</p>
                <p className="text-[9px] font-bold text-slate-400 uppercase tracking-wider mt-0.5">Skipped</p>
                <p className="text-[9px] text-slate-400 font-bold">0 pts</p>
              </div>
            </div>
          </div>

          {/* Card B: 4 Compact Diagnostic Highlights */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 shrink-0">
            <div className="bg-[#10172b]/80 border border-slate-800 p-2.5 md:p-3 rounded-xl flex items-center justify-between">
              <div>
                <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">Accuracy Rate</p>
                <p className={`text-base md:text-lg font-black leading-tight ${accuracy >= 70 ? 'text-emerald-400' : accuracy >= 40 ? 'text-amber-400' : 'text-rose-400'}`}>
                  {accuracy}%
                </p>
              </div>
              <span className="material-symbols-outlined text-indigo-400 text-xl opacity-80">target</span>
            </div>

            <div className="bg-[#10172b]/80 border border-slate-800 p-2.5 md:p-3 rounded-xl flex items-center justify-between">
              <div>
                <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">Negative Penalty</p>
                <p className="text-base md:text-lg font-black leading-tight text-rose-400">
                  -{penaltyLost} <span className="text-[10px] text-slate-400 font-normal">pts lost</span>
                </p>
              </div>
              <span className="material-symbols-outlined text-rose-400 text-xl opacity-80">trending_down</span>
            </div>

            <div className="bg-[#10172b]/80 border border-slate-800 p-2.5 md:p-3 rounded-xl flex items-center justify-between">
              <div>
                <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">Attempt Coverage</p>
                <p className="text-base md:text-lg font-black leading-tight text-indigo-300">
                  {attemptedCount} <span className="text-[10px] text-slate-400 font-normal">/ {totalQuestions}</span>
                </p>
              </div>
              <span className="material-symbols-outlined text-indigo-400 text-xl opacity-80">checklist</span>
            </div>

            <div className="bg-[#10172b]/80 border border-slate-800 p-2.5 md:p-3 rounded-xl flex items-center justify-between">
              <div>
                <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">Time Taken</p>
                <p className="text-base md:text-lg font-black leading-tight text-purple-300">
                  {formatTime(submissionTimeSpent)}
                </p>
              </div>
              <span className="material-symbols-outlined text-purple-400 text-xl opacity-80">timer</span>
            </div>
          </div>

          {/* Card C: Sectional / Subject-Wise Performance */}
          {subjects.length > 0 && (
            <div className="space-y-1.5 shrink-0">
              <div className="flex items-center justify-between px-1">
                <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-indigo-400 text-sm">subject</span>
                  Sectional Performance Breakdown
                </h3>
                <span className="text-[10px] text-slate-400 font-semibold">{subjects.length} Sections Evaluated</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                {subjects.map((sub, idx) => (
                  <div
                    key={idx}
                    className="bg-[#10172b]/90 border border-slate-700/50 hover:border-indigo-500/40 p-3 rounded-xl shadow-sm flex flex-col justify-between"
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs font-black uppercase tracking-wider text-indigo-300">
                        {sub.name}
                      </span>
                      <span className="text-xs font-black text-white bg-slate-800 px-2 py-0.5 rounded-md border border-slate-700">
                        {sub.score} / {sub.maxScore}
                      </span>
                    </div>

                    {/* Accuracy bar */}
                    <div className="space-y-0.5 mb-1.5">
                      <div className="flex justify-between text-[9px] font-bold text-slate-400">
                        <span>Accuracy</span>
                        <span>{sub.accuracy}%</span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${sub.accuracy >= 70 ? 'bg-emerald-400' : sub.accuracy >= 40 ? 'bg-amber-400' : 'bg-rose-400'
                            }`}
                          style={{ width: `${sub.accuracy}%` }}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-1 pt-1.5 border-t border-slate-800 text-[9px] font-bold text-center">
                      <span className="text-emerald-400">{sub.correct} Correct</span>
                      <span className="text-rose-400">{sub.wrong} Wrong</span>
                      <span className="text-slate-400">{sub.skipped} Skipped</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

        </main>

        {/* 3. Bottom Action Row */}
        <footer className="flex items-center justify-center gap-3 pt-2 border-t border-slate-800/80 shrink-0">
          <button
            onClick={() => navigate('/dashboard', { state: { selectedSubId: submittedSubId } })}
            className="px-6 py-2.5 bg-gradient-to-r from-indigo-600 via-purple-600 to-pink-600 hover:brightness-110 text-white font-black text-xs uppercase tracking-wider rounded-xl shadow-lg shadow-indigo-600/25 transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-2"
          >
            <span className="material-symbols-outlined text-base">insights</span>
            Check In-Depth Diagnostic Analysis
          </button>
          <button
            onClick={() => navigate('/dashboard')}
            className="px-5 py-2.5 bg-[#131b2e] hover:bg-[#1a253f] text-slate-200 font-bold text-xs uppercase tracking-wider rounded-xl border border-slate-700/60 transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-1.5"
          >
            <span className="material-symbols-outlined text-base">dashboard</span>
            Dashboard
          </button>
          <button
            onClick={() => navigate('/')}
            className="px-5 py-2.5 bg-[#131b2e] hover:bg-[#1a253f] text-slate-200 font-bold text-xs uppercase tracking-wider rounded-xl border border-slate-700/60 transition-all cursor-pointer active:scale-95 flex items-center justify-center gap-1.5"
          >
            <span className="material-symbols-outlined text-base">home</span>
            Home
          </button>
        </footer>

      </div>
    );
  }

  const q = mockQuestions[currentQ];

  const countAnswered = status.filter(s => s === 'ANSWERED').length;
  const countNotAnswered = status.filter(s => s === 'NOT_ANSWERED').length;
  const countNotVisited = status.filter(s => s === 'NOT_VISITED').length;
  const countMarked = status.filter(s => s === 'MARKED').length;
  const countAnsweredMarked = status.filter(s => s === 'ANSWERED_MARKED').length;

  return (
    <div className="fixed inset-0 z-[100] flex flex-col text-[#334155] bg-white font-sans text-base select-none">

      {/* 1. Security Violation Overlay */}
      {violationWarning && !isSubmitted && (
        <div className="fixed inset-0 bg-black/95 z-[99999] flex flex-col items-center justify-center text-center p-6 backdrop-blur-md">
          <div className="max-w-md w-full bg-[#131b2e] border border-red-500/30 p-8 rounded-3xl text-center shadow-2xl">
            <AlertTriangle className="w-20 h-20 text-red-500 mx-auto mb-6 animate-bounce" />
            <h2 className="text-3xl font-black mb-2 uppercase tracking-tight text-red-500">Security Violation</h2>
            <p className="text-slate-400 mb-6 leading-relaxed">
              {violationWarning.reason}
            </p>

            <div className="bg-red-500/10 border border-red-500/20 p-4 rounded-2xl mb-6">
              <p className="text-[10px] uppercase tracking-widest font-black text-red-400">Proctoring Warning</p>
              <p className="text-3xl font-black text-red-500 mt-1">Warning #{violationWarning.count}</p>
              <p className="text-[9px] text-slate-400 font-bold mt-2 uppercase">
                All infractions are recorded in the proctoring audit log with your submission.
              </p>
            </div>

            {resumeCountdown !== null && (
              <div className="bg-amber-500/10 border border-amber-500/20 p-4 rounded-2xl mb-8 animate-pulse">
                <p className="text-[10px] uppercase tracking-widest font-black text-amber-400">Action Required</p>
                <p className="text-2xl font-black text-amber-500 mt-1">Resume in {resumeCountdown}s</p>
                <p className="text-[9px] text-slate-400 font-bold mt-2 uppercase">
                  Exam will auto-submit if not resumed within the 60-second limit.
                </p>
              </div>
            )}

            <button
              onClick={async () => {
                isViolationModalOpenRef.current = false;
                lastViolationTimeRef.current = Date.now();
                setViolationWarning(null);
                setResumeCountdown(null);
                await enforceFullscreen();
              }}
              className="w-full py-4 bg-gradient-to-r from-red-600 to-amber-600 hover:brightness-110 text-white font-black rounded-xl uppercase tracking-widest shadow-lg shadow-red-600/20 cursor-pointer"
            >
              Resume Exam (Re-verify Fullscreen)
            </button>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="fixed top-0 left-0 w-full min-h-[60px] sm:h-[64px] z-50 flex items-center justify-between gap-2 px-3 sm:px-6 py-2 sm:py-0 bg-[#162839] text-white">
        <div className="flex items-center gap-2 sm:gap-4 min-w-0">
          <h1 className="font-bold text-sm sm:text-lg text-white truncate">JEE Main 2024 - Session 1</h1>
        </div>
        <div className="flex items-center gap-2 sm:gap-4 lg:gap-6 shrink-0">
          <div className="flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-4 py-1.5 sm:py-2 bg-white/10 rounded-lg">
            <span className="material-symbols-outlined text-[16px] sm:text-[20px]">timer</span>
            <span className="font-bold text-sm sm:text-lg lg:text-xl tracking-wider text-[#e74c3c] whitespace-nowrap">
              <span className="hidden sm:inline">Time Left: </span>{formatTime(timeLeft)}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setIsPaletteOpen(prev => !prev)}
            className="lg:hidden flex items-center gap-1 px-2.5 py-1.5 bg-[#006397] hover:bg-[#004e78] text-white rounded-lg text-xs font-bold cursor-pointer shrink-0"
            aria-label="Toggle Question Palette"
          >
            <span className="material-symbols-outlined text-[18px]">grid_view</span>
            <span className="hidden sm:inline">Palette</span>
          </button>
          <div className="hidden md:flex items-center gap-3 border-l border-white/20 pl-4 lg:pl-6">
            <div className="text-right">
              <p className="text-sm font-bold text-white truncate max-w-[140px]">{user?.full_name || user?.email?.split('@')[0] || 'Candidate Name'}</p>
              <p className="text-xs text-white opacity-80">Roll No: {user?.id?.substring(0, 8).toUpperCase() || 'JEE2024001'}</p>
            </div>
            <div className="w-9 h-9 lg:w-10 lg:h-10 rounded-full bg-slate-200 overflow-hidden border border-gray-300 shrink-0">
              <img loading="lazy" decoding="async" className="w-full h-full object-cover" src="https://lh3.googleusercontent.com/aida-public/AB6AXuBzg4cWNUoKER9Hjt168x5n31uE7HByk3jykb4mj81KsDk17b034T0VWuhKAePBWDJwGxaDzEcxK4bOUxhIsLshOEewTHlsQ9CPpT9q_Dh9O5RktmbxUd0EErB4qjyleqd0b5p-tcjnWVrG7y6uxP3icpt8VApyi4f3EjzyhLQB31yswNn5UR73HckWUmIuuTu0Hd6wgBxAR04GlUkHtso0J53CnayvFqtaRYZGRErCMfuw--rA_7X-7UTUqACK6NsgfaDOg-9A50Wx" alt="Candidate" />
            </div>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <div className="flex-1 mt-[60px] sm:mt-[64px] mb-[52px] sm:mb-12 flex overflow-hidden relative">

        {/* Left main content block */}
        <main className="flex-1 flex flex-col overflow-hidden bg-white">

          {/* Subject Bar */}
          <div className="bg-white px-6 py-3 flex items-center justify-end border-b border-gray-200 shrink-0">
            <div className="flex items-center gap-2 text-gray-500">
              <span className="material-symbols-outlined text-sm">language</span>
              <span className="text-xs font-semibold">Language: English</span>
            </div>
          </div>

          {/* Question View Area */}
          <div className="flex-grow overflow-y-auto p-4 sm:p-6 md:p-10 bg-white custom-scrollbar">
            <div className="max-w-4xl mx-auto">
              <div className="flex items-center justify-between mb-6 border-b-2 border-[#162839] pb-2">
                <h2 className="text-base sm:text-lg font-bold text-[#162839]">Question No. {currentQ + 1}</h2>
                <span className="px-2.5 sm:px-3 py-1 bg-gray-100 rounded text-xs font-bold text-gray-600">+4 / -1</span>
              </div>
              <div className="space-y-6">
                <div className="text-sm sm:text-base text-gray-800 leading-relaxed font-semibold overflow-x-auto max-w-full"><LatexRenderer text={q.text} /></div>
                {q.image_url && (
                  <div className="p-3 sm:p-4 border border-gray-200 rounded-xl bg-gray-50 max-w-md mx-auto">
                    <img loading="lazy" decoding="async" src={q.image_url} alt="Question Asset" className="w-full h-auto rounded-lg object-contain" />
                  </div>
                )}
                {q.sub_text && (
                  <div className="text-sm sm:text-base text-gray-800 leading-relaxed font-semibold overflow-x-auto max-w-full">
                    <LatexRenderer text={q.sub_text} />
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 mt-8">
                  {!['NUMERICAL', 'INTEGER'].includes((q.question_pattern || q.type || '').toUpperCase()) && Array.isArray(q.options) && q.options.length > 0 ? (
                    q.options.map((opt, i) => {
                      const isObject = typeof opt === 'object';
                      const rawText = isObject ? opt.text : opt;
                      const textValue = typeof rawText === 'string'
                        ? rawText.replace(/^(?:\(?[1-4a-dA-D]\)\s*|(?:\(?[1-4a-dA-D]\)?\.\s+))/, '')
                        : rawText;
                      const imageUrl = isObject ? opt.image_url : null;

                      const optLetter = String.fromCharCode(65 + i);
                      const isSelected = answers[currentQ] === optLetter || answers[currentQ] === i || answers[currentQ] === String(i);

                      return (
                        <label key={i} className={`flex flex-col p-4 border rounded-xl cursor-pointer transition-all ${isSelected
                            ? 'bg-[#006397]/10 border-[#006397] ring-1 ring-[#006397]'
                            : 'border-gray-200 hover:bg-gray-50'
                          }`}>
                          <div className="flex items-center gap-4">
                            <input
                              type="radio"
                              className="w-4 h-4 text-[#006397] focus:ring-[#006397] cursor-pointer"
                              name={`q-${currentQ}`}
                              checked={isSelected}
                              onChange={() => setAnswers({ ...answers, [currentQ]: optLetter })}
                            />
                            <span className="text-sm font-semibold text-gray-800">({optLetter}) <LatexRenderer text={textValue} /></span>
                          </div>
                          {imageUrl && (
                            <div className="ml-8 mt-2 border rounded-lg overflow-hidden bg-white w-fit max-w-full">
                              <img loading="lazy" decoding="async" src={imageUrl} alt={`Option ${i}`} className="max-h-[150px] object-contain p-1" />
                            </div>
                          )}
                        </label>
                      );
                    })
                  ) : (
                    <div className="max-w-md">
                      <p className="text-xs font-bold uppercase text-gray-400 mb-2">Numerical / Integer Input</p>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Enter integer, negative, or decimal (e.g. -12, 3.14)..."
                        className="w-full p-4 bg-gray-50 border-2 border-gray-200 rounded-xl focus:border-[#006397] focus:outline-none text-xl font-bold text-gray-800 shadow-inner"
                        value={answers[currentQ] || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '' || /^-?\d*\.?\d*$/.test(val)) {
                            setAnswers({ ...answers, [currentQ]: val });
                          }
                        }}
                      />
                      <p className="text-[11px] text-gray-500 mt-1.5 font-medium">
                        Supports positive, negative (e.g. <span className="font-mono font-bold">-5</span>), and decimal numbers (e.g. <span className="font-mono font-bold">2.5</span>, <span className="font-mono font-bold">-0.75</span>).
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Question Action Buttons */}
          <div className="min-h-[56px] sm:h-16 bg-white border-t border-gray-200 flex flex-wrap items-center justify-between gap-2 px-3 sm:px-6 py-2 sm:py-0 shrink-0">
            <div className="flex flex-wrap gap-1.5 sm:gap-3">
              <button onClick={handleMarkReview} className="px-2.5 sm:px-5 lg:px-6 py-1.5 sm:py-2 border-2 border-[#8e44ad] text-[#8e44ad] font-bold rounded-lg hover:bg-[#8e44ad]/5 transition-colors cursor-pointer text-xs sm:text-sm whitespace-nowrap">
                <span className="hidden sm:inline">Mark for Review & Next</span>
                <span className="sm:hidden">Review</span>
              </button>
              <button onClick={handleClear} className="px-2.5 sm:px-5 lg:px-6 py-1.5 sm:py-2 text-gray-500 hover:text-red-600 transition-colors font-semibold cursor-pointer text-xs sm:text-sm whitespace-nowrap">
                Clear<span className="hidden sm:inline"> Response</span>
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 sm:gap-3 ml-auto">
              <button onClick={goPrev} disabled={currentQ === 0} className="px-3 sm:px-5 lg:px-6 py-1.5 sm:py-2 bg-gray-100 text-gray-600 font-bold rounded-lg hover:bg-gray-200 disabled:opacity-30 cursor-pointer text-xs sm:text-sm">
                Prev
              </button>
              <button onClick={goNext} disabled={currentQ === mockQuestions.length - 1} className="px-3 sm:px-5 lg:px-6 py-1.5 sm:py-2 bg-gray-100 text-gray-600 font-bold rounded-lg hover:bg-gray-200 disabled:opacity-30 cursor-pointer text-xs sm:text-sm">
                Next
              </button>
              <button onClick={handleSaveAndNext} className="px-4 sm:px-7 lg:px-8 py-1.5 sm:py-2 bg-[#006397] text-white font-bold rounded-lg hover:bg-[#004e78] shadow-md transition-all active:scale-95 cursor-pointer text-xs sm:text-sm whitespace-nowrap">
                Save & Next
              </button>
            </div>
          </div>
        </main>

        {/* Mobile/Tablet Palette Backdrop */}
        {isPaletteOpen && (
          <div
            onClick={() => setIsPaletteOpen(false)}
            className="fixed inset-0 bg-black/50 z-[55] lg:hidden"
          />
        )}

        {/* Right Sidebar (docked on lg+, slide-over drawer on mobile/tablet) */}
        <aside className={`${isPaletteOpen ? 'fixed top-[60px] sm:top-[64px] bottom-[52px] sm:bottom-12 right-0 flex shadow-2xl' : 'hidden'} lg:static lg:flex w-[min(310px,90vw)] lg:w-[310px] bg-[#f5f3f4] border-l border-gray-200 flex-col shrink-0 z-[60] lg:z-40`}>

          {/* Mobile Drawer Close Bar */}
          <div className="flex lg:hidden items-center justify-between px-3.5 py-2 bg-[#162839] text-white shrink-0">
            <span className="text-xs font-bold uppercase tracking-wider">Question Palette</span>
            <button
              type="button"
              onClick={() => setIsPaletteOpen(false)}
              className="p-1 rounded hover:bg-white/10 cursor-pointer flex items-center justify-center"
              aria-label="Close Question Palette"
            >
              <span className="material-symbols-outlined text-[18px]">close</span>
            </button>
          </div>

          {/* Candidate Profile Snippet */}
          <div className="p-3.5 border-b border-gray-200 bg-[#eeeeee] shrink-0">
            <div className="flex items-center gap-3">
              <div className="w-14 h-16 bg-white border border-gray-300 rounded flex items-center justify-center overflow-hidden shrink-0 shadow-sm">
                <img loading="lazy" decoding="async" className="w-full h-full object-cover" src="https://lh3.googleusercontent.com/aida-public/AB6AXuDzg4cWNUoKER9Hjt168x5n31uE7HByk3jykb4mj81KsDk17b034T0VWuhKAePBWDJwGxaDzEcxK4bOUxhIsLshOEewTHlsQ9CPpT9q_Dh9O5RktmbxUd0EErB4qjyleqd0b5p-tcjnWVrG7y6uxP3icpt8VApyi4f3EjzyhLQB31yswNn5UR73HckWUmIuuTu0Hd6wgBxAR04GlUkHtso0J53CnayvFqtaRYZGRErCMfuw--rA_7X-7UTUqACK6NsgfaDOg-9A50Wx" alt="Candidate" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-bold text-sm text-[#162839] truncate">{user?.full_name || user?.email?.split('@')[0] || 'Candidate Name'}</p>
                <p className="text-xs text-gray-500">Roll No: {user?.id?.substring(0, 8).toUpperCase() || 'JEE2024001'}</p>
                <p className="text-[10px] text-gray-500 truncate mt-0.5">{user?.email || 'student@ikshatests.com'}</p>
                <div className="flex justify-between items-center mt-1">
                  <span className="text-[10px] uppercase font-bold text-[#006397]">Section: {q?.subject || 'Physics'}</span>
                  {violationsCount > 0 && (
                    <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 animate-pulse">
                      {violationsCount} {violationsCount === 1 ? 'Warning' : 'Warnings'}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Question Status Legend / Summary from template */}
          <div className="p-3 bg-white border-b border-gray-200 shrink-0">
            <div className="grid grid-cols-2 gap-x-2 gap-y-2 text-xs text-gray-800">
              {/* Answered */}
              <div className="flex items-center gap-2">
                <QuestionStatusIcon status="ANSWERED" number={countAnswered} className="w-8 h-8 shrink-0" />
                <span className="text-[11px] font-bold text-gray-800 leading-tight">Answered</span>
              </div>
              {/* Not Answered */}
              <div className="flex items-center gap-2">
                <QuestionStatusIcon status="NOT_ANSWERED" number={countNotAnswered} className="w-8 h-8 shrink-0" />
                <span className="text-[11px] font-bold text-gray-800 leading-tight">Not Answered</span>
              </div>
              {/* Not Visited */}
              <div className="flex items-center gap-2">
                <QuestionStatusIcon status="NOT_VISITED" number={countNotVisited} className="w-8 h-8 shrink-0" />
                <span className="text-[11px] font-bold text-gray-800 leading-tight">Not Visited</span>
              </div>
              {/* Marked for Review */}
              <div className="flex items-center gap-2">
                <QuestionStatusIcon status="MARKED" number={countMarked} className="w-8 h-8 shrink-0" />
                <span className="text-[11px] font-bold text-gray-800 leading-tight">Marked for Review</span>
              </div>
              {/* Answered & Marked for Review (will also be evaluated) */}
              <div className="flex items-start gap-2 col-span-2 pt-1 border-t border-gray-100">
                <QuestionStatusIcon status="ANSWERED_MARKED" number={countAnsweredMarked} className="w-8 h-8 shrink-0 mt-0.5" />
                <span className="text-[10px] font-bold text-gray-800 leading-snug">
                  Answered & Marked for Review (will also be evaluated)
                </span>
              </div>
            </div>
          </div>

          {/* Palette title */}
          <div className="bg-[#162839] text-white px-4 py-2 font-bold text-xs flex items-center justify-between shrink-0">
            <span>Choose a Question</span>
            <span className="material-symbols-outlined text-[16px]">grid_view</span>
          </div>

          {/* Palette container */}
          <div className="flex-grow overflow-y-auto p-3 custom-scrollbar bg-[#f8f9fa]">
            <div className="grid grid-cols-5 gap-2.5">
              {mockQuestions.map((_, idx) => (
                <button
                  key={idx}
                  onClick={() => {
                    jumpToQ(idx);
                    setIsPaletteOpen(false);
                  }}
                  className={`relative flex items-center justify-center p-0 cursor-pointer transition-transform hover:scale-110 focus:outline-none ${idx === currentQ ? 'scale-110 drop-shadow-md z-10 ring-2 ring-[#006397] ring-offset-1 rounded-md' : ''
                    }`}
                  title={`Question ${idx + 1} (${(status[idx] || 'NOT_VISITED').replace('_', ' ')})`}
                  aria-label={`Question ${idx + 1}`}
                >
                  <QuestionStatusIcon
                    status={status[idx]}
                    number={idx + 1}
                    className="w-10 h-10"
                  />
                </button>
              ))}
            </div>
          </div>

          {/* Auxiliary action buttons */}
          <div className="p-3 bg-[#e9e8e9] border-t border-gray-200 space-y-2 shrink-0">
            <button
              onClick={() => setShowQuestionPaper(true)}
              className="w-full py-2 bg-[#006397] text-white font-bold rounded-lg text-xs flex items-center justify-center gap-2 cursor-pointer hover:bg-[#004e78] transition-colors shadow-sm"
            >
              Question Paper
              <span className="material-symbols-outlined text-[16px]">description</span>
            </button>
            <button
              onClick={() => setShowInstructions(true)}
              className="w-full py-2 border border-gray-300 text-gray-700 font-bold rounded-lg text-xs bg-white cursor-pointer hover:bg-gray-50 transition-colors shadow-sm"
            >
              Instructions
            </button>
          </div>
        </aside>
      </div>

      {/* Footer Submission Bar */}
      <footer className="fixed bottom-0 left-0 right-0 min-h-[52px] sm:h-12 bg-white border-t border-gray-200 flex items-center justify-between lg:justify-end gap-2 px-3 sm:px-6 z-50">
        <button
          type="button"
          onClick={() => setIsPaletteOpen(prev => !prev)}
          className="lg:hidden px-3 py-1.5 border border-gray-300 text-gray-700 font-bold rounded text-xs flex items-center gap-1 cursor-pointer hover:bg-gray-50"
        >
          <span className="material-symbols-outlined text-[16px]">grid_view</span>
          Q{currentQ + 1}/{mockQuestions.length}
        </button>
        <button
          onClick={() => handleSubmit()}
          className="px-5 sm:px-10 py-1.5 bg-[#2ecc71] hover:bg-[#27ae60] text-white font-bold rounded uppercase tracking-wider text-xs sm:text-sm shadow-sm transition-all active:scale-95 cursor-pointer"
        >
          Submit Exam
        </button>
      </footer>

      {/* 2. Instructions Modal */}
      {showInstructions && (
        <div className="fixed inset-0 bg-black/60 z-[99999] flex flex-col items-center justify-center p-4 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="max-w-2xl w-full bg-white border border-slate-200 rounded-3xl shadow-2xl flex flex-col max-h-[85vh] overflow-hidden text-slate-700">
            {/* Modal Header */}
            <div className="px-8 py-5 border-b border-slate-100 flex justify-between items-center bg-[#162839] text-white rounded-t-3xl">
              <h3 className="text-lg font-bold uppercase tracking-wide">Exam Instructions</h3>
              <button
                onClick={() => setShowInstructions(false)}
                className="text-white/80 hover:text-white transition-colors cursor-pointer p-1 rounded hover:bg-white/10 flex items-center justify-center"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-8 overflow-y-auto space-y-6 text-sm leading-relaxed custom-scrollbar">
              <div>
                <h4 className="font-extrabold text-slate-800 text-base mb-2 uppercase border-l-4 border-indigo-600 pl-2">General Information</h4>
                <ul className="list-disc pl-5 space-y-1.5 text-slate-600">
                  <li>Total duration of the examination is <strong>180 minutes (3 hours)</strong>.</li>
                  <li>The clock will be set on the server. The countdown timer in the top right corner of screen will display the remaining time available for you to complete the examination.</li>
                  <li>When the timer reaches zero, the exam will automatically submit and save your current state.</li>
                </ul>
              </div>

              <div>
                <h4 className="font-extrabold text-slate-800 text-base mb-2 uppercase border-l-4 border-indigo-600 pl-2">Question Palette Legend</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs mt-3">
                  <div className="flex items-center gap-3 p-2.5 bg-slate-50 rounded-xl border border-slate-100">
                    <QuestionStatusIcon status="ANSWERED" number="6" className="w-8 h-8 shrink-0" />
                    <div>
                      <p className="font-bold text-slate-800">Answered</p>
                      <p className="text-[10px] text-slate-500">You have answered the question.</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 p-2.5 bg-slate-50 rounded-xl border border-slate-100">
                    <QuestionStatusIcon status="NOT_ANSWERED" number="3" className="w-8 h-8 shrink-0" />
                    <div>
                      <p className="font-bold text-slate-800">Not Answered</p>
                      <p className="text-[10px] text-slate-500">You have visited but not answered the question.</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 p-2.5 bg-slate-50 rounded-xl border border-slate-100">
                    <QuestionStatusIcon status="NOT_VISITED" number="35" className="w-8 h-8 shrink-0" />
                    <div>
                      <p className="font-bold text-slate-800">Not Visited</p>
                      <p className="text-[10px] text-slate-500">You have not visited the question yet.</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 p-2.5 bg-slate-50 rounded-xl border border-slate-100">
                    <QuestionStatusIcon status="MARKED" number="1" className="w-8 h-8 shrink-0" />
                    <div>
                      <p className="font-bold text-slate-800">Marked for Review</p>
                      <p className="text-[10px] text-slate-500">You have marked the question for review without answering.</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 p-2.5 bg-slate-50 rounded-xl border border-slate-100 col-span-1 sm:col-span-2">
                    <QuestionStatusIcon status="ANSWERED_MARKED" number="5" className="w-8 h-8 shrink-0" />
                    <div>
                      <p className="font-bold text-slate-800">Answered & Marked for Review (will also be evaluated)</p>
                      <p className="text-[10px] text-slate-500">The question is answered and marked for review. It will be evaluated.</p>
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <h4 className="font-extrabold text-slate-800 text-base mb-2 uppercase border-l-4 border-indigo-600 pl-2">Navigating & Submitting</h4>
                <ul className="list-disc pl-5 space-y-1.5 text-slate-600">
                  <li>Click on a question number in the palette to navigate directly to it.</li>
                  <li>Click <strong>Save & Next</strong> to save the answer and proceed.</li>
                  <li>Click <strong>Clear Response</strong> to clear your answered choice.</li>
                  <li>Click <strong>Mark for Review & Next</strong> to mark it and proceed.</li>
                </ul>
              </div>

              <div>
                <h4 className="font-extrabold text-slate-800 text-base mb-2 uppercase border-l-4 border-indigo-600 pl-2">Proctoring Rules & Security</h4>
                <ul className="list-disc pl-5 space-y-1.5 text-slate-600">
                  <li><strong>Mandatory Fullscreen</strong>: The exam locks if you leave fullscreen mode. You must resume within 60 seconds.</li>
                  <li><strong>Focus Monitoring</strong>: Switching tabs, minimize actions, or Alt+Tab triggers a proctoring warning.</li>
                  <li>Keyboard shortcuts (copy, paste, reload, developer tools) and right-clicks are disabled.</li>
                </ul>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="px-8 py-4 border-t border-slate-100 bg-slate-50 flex justify-end">
              <button
                onClick={() => setShowInstructions(false)}
                className="px-6 py-2 bg-slate-800 hover:bg-slate-700 text-white font-bold rounded-xl text-xs uppercase tracking-wider transition-colors cursor-pointer"
              >
                Close Instructions
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3. Question Paper Modal */}
      {showQuestionPaper && (
        <div className="fixed inset-0 bg-black/60 z-[99999] flex flex-col items-center justify-center p-4 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="max-w-4xl w-full bg-white border border-slate-200 rounded-3xl shadow-2xl flex flex-col max-h-[85vh] overflow-hidden text-slate-700">
            {/* Modal Header */}
            <div className="px-8 py-5 border-b border-slate-100 flex justify-between items-center bg-[#162839] text-white rounded-t-3xl">
              <h3 className="text-lg font-bold uppercase tracking-wide">Question Paper Preview</h3>
              <button
                onClick={() => setShowQuestionPaper(false)}
                className="text-white/80 hover:text-white transition-colors cursor-pointer p-1 rounded hover:bg-white/10 flex items-center justify-center"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-8 overflow-y-auto space-y-8 divide-y divide-slate-100 custom-scrollbar">
              {mockQuestions.map((question, index) => (
                <div key={question.id || index} className={`pt-6 ${index === 0 ? 'pt-0' : ''}`}>
                  <div className="flex items-center justify-between mb-3">
                    <span className="px-2.5 py-1 bg-slate-100 rounded-lg text-[10px] font-black uppercase text-indigo-700 tracking-wider">
                      {question.subject}
                    </span>
                    <span className="text-xs font-bold text-slate-400">
                      Q.{index + 1} ({question.type})
                    </span>
                  </div>

                  <div className="text-sm font-bold text-slate-800 leading-relaxed mb-4">
                    <LatexRenderer text={question.text} />
                  </div>

                  {question.image_url && (
                    <div className="mb-4 p-2 border border-slate-100 rounded-xl bg-slate-50 w-fit max-w-xs">
                      <img loading="lazy" decoding="async" src={question.image_url} alt="Question Asset" className="max-h-[120px] object-contain rounded-lg" />
                    </div>
                  )}

                  {question.type === 'MCQ' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      {question.options.map((opt, oIdx) => {
                        const isObject = typeof opt === 'object';
                        const rawText = isObject ? opt.text : opt;
                        const textVal = typeof rawText === 'string'
                          ? rawText.replace(/^(?:\(?[1-4a-dA-D]\)\s*|(?:\(?[1-4a-dA-D]\)?\.\s+))/, '')
                          : rawText;
                        const optImg = isObject ? opt.image_url : null;

                        return (
                          <div key={oIdx} className="flex flex-col p-3 border border-slate-100 rounded-xl bg-slate-50/50">
                            <div className="flex items-start gap-2">
                              <span className="font-bold text-indigo-600">({String.fromCharCode(65 + oIdx)})</span>
                              <span className="text-slate-700 font-semibold"><LatexRenderer text={textVal} /></span>
                            </div>
                            {optImg && (
                              <img loading="lazy" decoding="async" src={optImg} alt={`Option ${oIdx}`} className="max-h-[80px] object-contain mt-1.5 rounded ml-6 border border-slate-100" />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="text-xs text-slate-400 font-semibold italic bg-slate-50 px-4 py-2 rounded-lg w-fit border border-slate-100">
                      Numerical Value Question (Enter correct numeric value in active console)
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Modal Footer */}
            <div className="px-8 py-4 border-t border-slate-100 bg-slate-50 flex justify-end">
              <button
                onClick={() => setShowQuestionPaper(false)}
                className="px-6 py-2 bg-slate-800 hover:bg-slate-700 text-white font-bold rounded-xl text-xs uppercase tracking-wider transition-colors cursor-pointer"
              >
                Close Question Paper
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
