import React, { useState, useMemo, useEffect } from 'react';
import axios from 'axios';
import { downloadXlsx } from '../utils/excelExport';
import LatexRenderer from './LatexRenderView';
import { normalizeOptionLetter } from '../utils/answerEvaluation';
import { API_URL } from '../config/api';

// ─────────────────────────────────────────────────────────────────
// ── COMPONENT: Student Subject Marks Progression Line Graph ─────
// ─────────────────────────────────────────────────────────────────
const SUBJECT_THEME = {
  Physics: {
    stroke: '#38bdf8', // sky-400
    halo: 'rgba(56, 189, 248, 0.35)',
    fillGradient: 'url(#gradPhysics)',
    bg: 'bg-sky-400',
    border: 'border-sky-400/50',
    text: 'text-sky-400',
    badgeBg: 'bg-sky-950/60'
  },
  Chemistry: {
    stroke: '#c084fc', // purple-400
    halo: 'rgba(192, 132, 252, 0.35)',
    fillGradient: 'url(#gradChemistry)',
    bg: 'bg-purple-400',
    border: 'border-purple-400/50',
    text: 'text-purple-400',
    badgeBg: 'bg-purple-950/60'
  },
  Mathematics: {
    stroke: '#34d399', // emerald-400
    halo: 'rgba(52, 211, 153, 0.35)',
    fillGradient: 'url(#gradMath)',
    bg: 'bg-emerald-400',
    border: 'border-emerald-400/50',
    text: 'text-emerald-400',
    badgeBg: 'bg-emerald-950/60'
  },
  Biology: {
    stroke: '#fbbf24', // amber-400
    halo: 'rgba(251, 191, 36, 0.35)',
    fillGradient: 'url(#gradBio)',
    bg: 'bg-amber-400',
    border: 'border-amber-400/50',
    text: 'text-amber-400',
    badgeBg: 'bg-amber-950/60'
  }
};

function StudentSubjectMarksLineGraph({ student }) {
  // Timeframe toggle: '7' (1 Week), '30' (1 Month), '60' (2 Months)
  const [timeRange, setTimeRange] = useState('30');
  const [hiddenSubjects, setHiddenSubjects] = useState(new Set());
  const [hoveredExamIdx, setHoveredExamIdx] = useState(null);

  // Platform reference timestamp: dynamic current date (with fallback to platform date)
  const REFERENCE_DATE = useMemo(() => new Date(), []);
  const MS_PER_DAY = 24 * 60 * 60 * 1000;

  // Filter exams by selected time window, sorted chronologically (earliest to latest)
  const filteredExams = useMemo(() => {
    if (!student?.testHistory || student.testHistory.length === 0) return [];
    const sorted = [...student.testHistory].sort((a, b) => new Date(a.date) - new Date(b.date));

    if (timeRange === '7') {
      const cutoff = new Date(REFERENCE_DATE.getTime() - 7 * MS_PER_DAY);
      return sorted.filter(t => new Date(t.date) >= cutoff);
    } else if (timeRange === '30') {
      const cutoff = new Date(REFERENCE_DATE.getTime() - 30 * MS_PER_DAY);
      return sorted.filter(t => new Date(t.date) >= cutoff);
    } else if (timeRange === '60') {
      const cutoff = new Date(REFERENCE_DATE.getTime() - 60 * MS_PER_DAY);
      return sorted.filter(t => new Date(t.date) >= cutoff);
    }
    return sorted;
  }, [student, timeRange, REFERENCE_DATE, MS_PER_DAY]);

  // Extract all distinct subjects represented in these tests
  const subjectsList = useMemo(() => {
    const set = new Set();
    filteredExams.forEach(e => {
      if (e.subjectScores && e.subjectScores.length > 0) {
        e.subjectScores.forEach(s => set.add(s.subject));
      }
    });
    if (set.size === 0 && student?.subjects) {
      student.subjects.forEach(s => set.add(s.name));
    }
    return Array.from(set);
  }, [filteredExams, student]);

  // Determine maximum subject score across current exams to scale Y axis accurately
  const maxSubjectScore = useMemo(() => {
    let max = 100;
    filteredExams.forEach(e => {
      e.subjectScores?.forEach(s => {
        if (s.maxScore && s.maxScore > max) max = s.maxScore;
        if (s.score && s.score > max) max = s.score;
      });
    });
    return max;
  }, [filteredExams]);

  // Chart dimensions & padding
  const svgWidth = 780;
  const svgHeight = 280;
  const padding = { top: 35, right: 40, bottom: 50, left: 55 };
  const plotW = svgWidth - padding.left - padding.right;
  const plotH = svgHeight - padding.top - padding.bottom;

  // Coordinate mapping
  const getX = (index) => {
    if (filteredExams.length <= 1) return padding.left + plotW / 2;
    return padding.left + (index / (filteredExams.length - 1)) * plotW;
  };

  const getY = (scoreVal) => {
    const clamped = Math.max(0, Math.min(scoreVal, maxSubjectScore));
    return padding.top + plotH - (clamped / maxSubjectScore) * plotH;
  };

  // Y-axis ticks
  const yTicks = [0, 0.25, 0.5, 0.75, 1.0].map(ratio => Math.round(ratio * maxSubjectScore));

  // Build line path & points for each subject
  const subjectSeries = useMemo(() => {
    return subjectsList.map((subjName) => {
      const theme = SUBJECT_THEME[subjName] || {
        stroke: '#38bdf8',
        halo: 'rgba(56, 189, 248, 0.35)',
        bg: 'bg-sky-400',
        border: 'border-sky-400/50',
        text: 'text-sky-400',
        badgeBg: 'bg-sky-950/60'
      };

      const points = filteredExams.map((exam, idx) => {
        const scoreItem = exam.subjectScores?.find(s => s.subject === subjName);
        const score = scoreItem ? scoreItem.score : 0;
        const max = scoreItem ? scoreItem.maxScore : 100;
        return {
          x: getX(idx),
          y: getY(score),
          score,
          maxScore: max,
          exam,
          idx,
          subject: subjName
        };
      });

      // SVG path definition
      let pathD = '';
      if (points.length === 1) {
        pathD = `M ${points[0].x} ${points[0].y}`;
      } else if (points.length > 1) {
        pathD = points.reduce((acc, pt, i) => {
          if (i === 0) return `M ${pt.x} ${pt.y}`;
          const prev = points[i - 1];
          const cp1x = prev.x + (pt.x - prev.x) / 2;
          const cp1y = prev.y;
          const cp2x = prev.x + (pt.x - prev.x) / 2;
          const cp2y = pt.y;
          return `${acc} C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${pt.x} ${pt.y}`;
        }, '');
      }

      return {
        name: subjName,
        theme,
        points,
        pathD
      };
    });
  }, [subjectsList, filteredExams, maxSubjectScore]);

  // Compute key insights over the 30-day window
  const insights = useMemo(() => {
    if (filteredExams.length === 0 || subjectsList.length === 0) return null;

    // 1. Highest average subject in this period
    let highestAvgSubj = null;
    let highestAvgVal = -1;

    // 2. Greatest improvement from first to last exam
    let greatestImprover = null;
    let greatestGain = -999;

    subjectsList.forEach(subj => {
      let total = 0;
      let count = 0;
      const scores = [];

      filteredExams.forEach(e => {
        const item = e.subjectScores?.find(s => s.subject === subj);
        if (item) {
          total += item.score;
          count++;
          scores.push(item.score);
        }
      });

      const avg = count > 0 ? total / count : 0;
      if (avg > highestAvgVal) {
        highestAvgVal = avg;
        highestAvgSubj = subj;
      }

      if (scores.length >= 2) {
        const gain = scores[scores.length - 1] - scores[0];
        if (gain > greatestGain) {
          greatestGain = gain;
          greatestImprover = { subject: subj, gain };
        }
      }
    });

    const latestExam = filteredExams[filteredExams.length - 1];

    return {
      highestAvgSubj,
      highestAvgVal: Math.round(highestAvgVal),
      greatestImprover,
      latestExam
    };
  }, [filteredExams, subjectsList]);

  // Toggle visibility of a subject line
  const toggleSubject = (subj) => {
    setHiddenSubjects(prev => {
      const next = new Set(prev);
      if (next.has(subj)) {
        next.delete(subj);
      } else {
        // Prevent hiding all subjects
        if (next.size < subjectsList.length - 1) {
          next.add(subj);
        }
      }
      return next;
    });
  };

  const activeExam = hoveredExamIdx !== null ? filteredExams[hoveredExamIdx] : (filteredExams[filteredExams.length - 1] || null);

  return (
    <div className="bg-[#060913]/70 border border-slate-900/80 p-6 md:p-8 rounded-3xl shadow-2xl space-y-6 relative overflow-hidden">

      {/* Background subtle radial ambient glow */}
      <div className="absolute -top-24 -right-24 w-96 h-96 bg-cyan-500/5 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-24 -left-24 w-96 h-96 bg-purple-500/5 rounded-full blur-3xl pointer-events-none" />

      {/* Header & Controls Bar */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 border-b border-slate-900/80 pb-5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="px-2.5 py-0.5 rounded-full bg-cyan-950/60 border border-cyan-800/40 text-cyan-400 text-[10px] font-mono font-bold uppercase tracking-wider flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
              {timeRange === '7' ? '1 Week Trend' : timeRange === '60' ? '2 Months Trend' : '1 Month Trend'}
            </span>
            <span className="text-[11px] font-mono text-slate-500">
              {timeRange === '7' ? 'Past 7 Days' : timeRange === '60' ? 'Past 60 Days' : 'Past 30 Days'}
            </span>
          </div>
          <h3 className="font-headline font-black text-xl md:text-2xl text-slate-100 flex items-center gap-2.5">
            <span className="material-symbols-outlined text-cyan-400 text-2xl">trending_up</span>
            Subject Marks Trajectory in Recent Exams
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            Tracking individual subject marks for <strong className="text-slate-200">{student.name}</strong> ({student.rollNo}) across all exams attended in the {timeRange === '7' ? 'past 1 week' : timeRange === '60' ? 'past 2 months' : 'past 1 month'}.
          </p>
        </div>

        {/* Time Horizon Filter & Attendance Count */}
        <div className="flex items-center gap-3 flex-wrap self-end lg:self-auto">
          <div className="px-3.5 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-right">
            <span className="text-[9px] font-mono text-slate-500 uppercase tracking-wider block font-bold">Exams Attended</span>
            <span className="text-sm font-black text-cyan-400 font-mono">
              {filteredExams.length} {filteredExams.length === 1 ? 'Test' : 'Tests'}
            </span>
          </div>

          <div className="flex bg-slate-950 p-1 rounded-xl border border-slate-800 shadow-inner">
            <button
              type="button"
              onClick={() => setTimeRange('7')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${timeRange === '7'
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
                }`}
            >
              1 Week
            </button>
            <button
              type="button"
              onClick={() => setTimeRange('30')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${timeRange === '30'
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
                }`}
            >
              1 Month
            </button>
            <button
              type="button"
              onClick={() => setTimeRange('60')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${timeRange === '60'
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
                }`}
            >
              2 Months
            </button>
          </div>
        </div>
      </div>

      {/* Subject Toggles & Interactive Legend */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] font-mono uppercase font-bold text-slate-400 mr-1 flex items-center gap-1">
            <span className="material-symbols-outlined text-xs text-slate-500">layers</span>
            Subjects:
          </span>
          {subjectsList.map(subj => {
            const isHidden = hiddenSubjects.has(subj);
            const theme = SUBJECT_THEME[subj] || { stroke: '#38bdf8', bg: 'bg-sky-400', text: 'text-sky-400', border: 'border-sky-400/40' };
            return (
              <button
                key={subj}
                type="button"
                onClick={() => toggleSubject(subj)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all border flex items-center gap-2 cursor-pointer ${isHidden
                    ? 'bg-slate-950/40 border-slate-900 text-slate-600 line-through opacity-60'
                    : 'bg-slate-950 border-slate-800 text-slate-200 hover:border-slate-700 shadow-sm'
                  }`}
                title={isHidden ? `Click to show ${subj}` : `Click to hide ${subj}`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-full transition-transform"
                  style={{ backgroundColor: isHidden ? '#475569' : theme.stroke }}
                />
                <span>{subj}</span>
                <span className="text-[10px] font-mono font-normal text-slate-500">
                  {student.subjects?.find(s => s.name === subj)?.maxScore ? `/ ${student.subjects.find(s => s.name === subj).maxScore}m` : ''}
                </span>
              </button>
            );
          })}
        </div>

        <div className="text-[11px] text-slate-400 font-mono flex items-center gap-1.5">
          <span className="material-symbols-outlined text-xs text-cyan-400">touch_app</span>
          <span>Hover data points to inspect detailed score breakdown</span>
        </div>
      </div>

      {/* Main Interactive Line Chart */}
      {filteredExams.length === 0 ? (
        <div className="p-12 text-center bg-slate-950/40 border border-dashed border-slate-900 rounded-2xl">
          <span className="material-symbols-outlined text-4xl text-slate-600 mb-2">query_stats</span>
          <h4 className="text-slate-300 font-bold text-sm">No Exams Recorded in Selected Period</h4>
          <p className="text-xs text-slate-500 mt-1">
            This student has not attempted any tests within the selected timeframe.
          </p>
          <button
            type="button"
            onClick={() => setTimeRange('60')}
            className="mt-4 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-cyan-400 border border-cyan-800/40 rounded-xl text-xs font-bold cursor-pointer"
          >
            Switch to 2 Months
          </button>
        </div>
      ) : (
        <div className="relative">
          {/* SVG Canvas Container */}
          <div className="w-full overflow-x-auto select-none">
            <svg
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className="w-full h-auto min-h-[260px] max-h-[340px]"
              preserveAspectRatio="xMidYMid meet"
              onMouseLeave={() => setHoveredExamIdx(null)}
            >
              <defs>
                {/* Glow Filter for High-Def Cyber Effect */}
                <filter id="glow" x="-20%" y="-20%" width="140%" height="140%">
                  <feGaussianBlur stdDeviation="3" result="blur" />
                  <feComposite in="SourceGraphic" in2="blur" operator="over" />
                </filter>

                {/* Subtle linear gradients for area under lines */}
                <linearGradient id="gradPhysics" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.25" />
                  <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.0" />
                </linearGradient>
                <linearGradient id="gradChemistry" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#c084fc" stopOpacity="0.25" />
                  <stop offset="100%" stopColor="#c084fc" stopOpacity="0.0" />
                </linearGradient>
                <linearGradient id="gradMath" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#34d399" stopOpacity="0.25" />
                  <stop offset="100%" stopColor="#34d399" stopOpacity="0.0" />
                </linearGradient>
                <linearGradient id="gradBio" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#fbbf24" stopOpacity="0.25" />
                  <stop offset="100%" stopColor="#fbbf24" stopOpacity="0.0" />
                </linearGradient>
              </defs>

              {/* Background Horizontal Grid Lines & Y-Axis Labels */}
              {yTicks.map((val) => {
                const y = getY(val);
                return (
                  <g key={val}>
                    <line
                      x1={padding.left}
                      y1={y}
                      x2={svgWidth - padding.right}
                      y2={y}
                      stroke="#1e293b"
                      strokeDasharray="4 4"
                      strokeWidth="1"
                    />
                    <text
                      x={padding.left - 12}
                      y={y + 4}
                      textAnchor="end"
                      fill="#64748b"
                      fontSize="10"
                      fontFamily="monospace"
                      fontWeight="bold"
                    >
                      {val}
                    </text>
                  </g>
                );
              })}

              {/* Y Axis Title */}
              <text
                x={12}
                y={padding.top - 14}
                fill="#64748b"
                fontSize="10"
                fontFamily="monospace"
                fontWeight="bold"
                textAnchor="start"
              >
                MARKS (PTS)
              </text>

              {/* Vertical Columns / Date Guides on X Axis */}
              {filteredExams.map((exam, idx) => {
                const x = getX(idx);
                const isHovered = hoveredExamIdx === idx;
                const dateObj = new Date(exam.date);
                const formattedDate = dateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

                return (
                  <g key={idx}>
                    {/* Vertical guideline */}
                    <line
                      x1={x}
                      y1={padding.top}
                      x2={x}
                      y2={padding.top + plotH}
                      stroke={isHovered ? '#38bdf8' : '#1e293b'}
                      strokeWidth={isHovered ? '1.5' : '1'}
                      strokeDasharray={isHovered ? 'none' : '2 2'}
                      opacity={isHovered ? '0.8' : '0.5'}
                    />

                    {/* Date label at bottom */}
                    <text
                      x={x}
                      y={padding.top + plotH + 20}
                      textAnchor="middle"
                      fill={isHovered ? '#38bdf8' : '#94a3b8'}
                      fontSize="10"
                      fontFamily="monospace"
                      fontWeight={isHovered ? 'bold' : 'normal'}
                    >
                      {formattedDate}
                    </text>

                    {/* Exam Title snippet */}
                    <text
                      x={x}
                      y={padding.top + plotH + 34}
                      textAnchor="middle"
                      fill={isHovered ? '#f1f5f9' : '#475569'}
                      fontSize="9"
                      fontWeight="bold"
                    >
                      {exam.title.length > 14 ? exam.title.slice(0, 12) + '…' : exam.title}
                    </text>

                    {/* Transparent hover capture zone */}
                    <rect
                      x={x - (plotW / (filteredExams.length || 1)) / 2}
                      y={padding.top}
                      width={plotW / (filteredExams.length || 1)}
                      height={plotH + 45}
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredExamIdx(idx)}
                    />
                  </g>
                );
              })}

              {/* Render Polylines for each visible subject */}
              {subjectSeries.map((series) => {
                if (hiddenSubjects.has(series.name)) return null;

                return (
                  <g key={series.name}>
                    {/* Glowing outer blur line */}
                    <path
                      d={series.pathD}
                      fill="none"
                      stroke={series.theme.stroke}
                      strokeWidth="5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity="0.25"
                    />

                    {/* Main crisp line */}
                    <path
                      d={series.pathD}
                      fill="none"
                      stroke={series.theme.stroke}
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />

                    {/* Data Points on each exam */}
                    {series.points.map((pt) => {
                      const isHovered = hoveredExamIdx === pt.idx;
                      return (
                        <g key={pt.idx} className="cursor-pointer" onMouseEnter={() => setHoveredExamIdx(pt.idx)}>
                          {/* Outer halo when active */}
                          {isHovered && (
                            <circle
                              cx={pt.x}
                              cy={pt.y}
                              r="10"
                              fill={series.theme.stroke}
                              opacity="0.3"
                              className="animate-ping"
                            />
                          )}

                          <circle
                            cx={pt.x}
                            cy={pt.y}
                            r={isHovered ? '6' : '4'}
                            fill={isHovered ? '#020617' : series.theme.stroke}
                            stroke={isHovered ? series.theme.stroke : '#0f172a'}
                            strokeWidth={isHovered ? '3' : '2'}
                            className="transition-all duration-200"
                          />

                          {/* Data label on hovered point */}
                          {isHovered && (
                            <text
                              x={pt.x}
                              y={pt.y - 12}
                              textAnchor="middle"
                              fill={series.theme.stroke}
                              fontSize="11"
                              fontFamily="monospace"
                              fontWeight="bold"
                            >
                              {pt.score}
                            </text>
                          )}
                        </g>
                      );
                    })}
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Interactive Inspection Card when hovering over an exam */}
          {activeExam && (
            <div className="mt-4 bg-slate-950/90 border border-slate-800 rounded-2xl p-4 shadow-xl flex flex-col md:flex-row justify-between items-start md:items-center gap-4 animate-in fade-in duration-200">
              <div>
                <div className="flex items-center gap-2 flex-wrap mb-1">
                  <span className="px-2 py-0.5 rounded bg-primary/20 text-cyan-300 border border-primary/30 text-[10px] font-mono font-bold">
                    {hoveredExamIdx !== null ? `Exam #${hoveredExamIdx + 1}` : 'Latest Attempt'}
                  </span>
                  <span className="text-xs font-mono text-slate-400">
                    {activeExam.date}
                  </span>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${activeExam.cutoffCleared
                      ? 'bg-emerald-950/60 text-emerald-400 border-emerald-800/40'
                      : 'bg-rose-950/60 text-rose-400 border-rose-800/40'
                    }`}>
                    {activeExam.status}
                  </span>
                </div>
                <h4 className="font-bold text-sm text-slate-100">
                  {activeExam.title}
                </h4>
              </div>

              {/* Subject scores breakdown pills */}
              <div className="flex items-center gap-3 flex-wrap">
                {activeExam.subjectScores?.map((s) => {
                  const theme = SUBJECT_THEME[s.subject] || { stroke: '#38bdf8', text: 'text-sky-400', badgeBg: 'bg-sky-950/60' };
                  const isHidden = hiddenSubjects.has(s.subject);
                  return (
                    <div
                      key={s.subject}
                      className={`px-3 py-1.5 rounded-xl border flex items-center gap-2 ${isHidden
                          ? 'opacity-40 bg-slate-900 border-slate-800'
                          : `${theme.badgeBg} border-slate-800/80`
                        }`}
                    >
                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: theme.stroke }} />
                      <span className="text-xs font-bold text-slate-200">{s.subject}:</span>
                      <span className={`text-xs font-mono font-black ${theme.text}`}>
                        {s.score} <span className="text-[10px] text-slate-500 font-normal">/ {s.maxScore}</span>
                      </span>
                    </div>
                  );
                })}

                <div className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-right">
                  <span className="text-[10px] font-mono text-slate-400 block">Total</span>
                  <span className="text-xs font-mono font-black text-slate-100">
                    {activeExam.score} / {activeExam.max}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 30-Day Intelligence Badges */}
      {insights && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-900/80">
          <div className="bg-slate-950/60 border border-slate-900 p-3.5 rounded-xl flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-cyan-950/60 border border-cyan-800/40 flex items-center justify-center text-cyan-400 shrink-0">
              <span className="material-symbols-outlined text-lg">star</span>
            </div>
            <div className="min-w-0">
              <span className="text-[10px] font-mono uppercase text-slate-500 font-bold block">Top Scoring Subject</span>
              <span className="text-xs font-bold text-slate-200 truncate block">
                {insights.highestAvgSubj} ({insights.highestAvgVal} pts avg)
              </span>
            </div>
          </div>

          <div className="bg-slate-950/60 border border-slate-900 p-3.5 rounded-xl flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-950/60 border border-emerald-800/40 flex items-center justify-center text-emerald-400 shrink-0">
              <span className="material-symbols-outlined text-lg">flight_takeoff</span>
            </div>
            <div className="min-w-0">
              <span className="text-[10px] font-mono uppercase text-slate-500 font-bold block">Highest 30-Day Gain</span>
              <span className="text-xs font-bold text-emerald-400 truncate block">
                {insights.greatestImprover
                  ? `${insights.greatestImprover.subject} (+${insights.greatestImprover.gain} pts)`
                  : 'Consistent Track'}
              </span>
            </div>
          </div>

          <div className="bg-slate-950/60 border border-slate-900 p-3.5 rounded-xl flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-purple-950/60 border border-purple-800/40 flex items-center justify-center text-purple-400 shrink-0">
              <span className="material-symbols-outlined text-lg">pace</span>
            </div>
            <div className="min-w-0">
              <span className="text-[10px] font-mono uppercase text-slate-500 font-bold block">Latest Exam Result</span>
              <span className="text-xs font-bold text-slate-200 truncate block">
                {insights.latestExam ? `${insights.latestExam.score} / ${insights.latestExam.max} (${insights.latestExam.accuracy})` : 'N/A'}
              </span>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

export default function StudentAnalyticsWorkspace({ adminTests = [] }) {
  // ── Primary Category: 'class' or 'exam' ──
  const [primaryCategory, setPrimaryCategory] = useState('class');

  // ── Category 1: Class & Batch State ──
  const [selectedClass, setSelectedClass] = useState('All Classes'); // 'Class 11', 'Class 12', 'Dropper / Repeaters', 'All Classes'
  const [selectedBatch, setSelectedBatch] = useState('All Batches');
  const [classViewMode, setClassViewMode] = useState('individual'); // 'individual' | 'cohort'
  const [classStudentSearch, setClassStudentSearch] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState('');

  // ── Category 2: Exam State ──
  const [selectedExamId, setSelectedExamId] = useState('');
  const [examViewMode, setExamViewMode] = useState('individual'); // 'individual' | 'overview'
  const [examStudentSearch, setExamStudentSearch] = useState('');
  const [selectedExamStudentId, setSelectedExamStudentId] = useState('');

  // Selected question in individual exam matrix
  const [inspectedQuestion, setInspectedQuestion] = useState(null);

  // Collapsible table toggles
  const [showClassRoster, setShowClassRoster] = useState(true);
  const [showExamAttendees, setShowExamAttendees] = useState(true);
  const [showSubjectBreakdownTable, setShowSubjectBreakdownTable] = useState(true);

  // ── Live Database Analytics State ──
  const [liveStudents, setLiveStudents] = useState([]);
  const [liveExams, setLiveExams] = useState([]);
  const [isLoadingLive, setIsLoadingLive] = useState(true);
  const [liveDataActive, setLiveDataActive] = useState(false);

  const fetchLiveAnalytics = async () => {
    setIsLoadingLive(true);
    try {
      const res = await axios.get(`${API_URL}/api/admin/student-analytics`);
      if (res.data?.success) {
        if (res.data.students && res.data.students.length > 0) {
          setLiveStudents(res.data.students);
          // Auto-select student with attempts or first student
          const topStudent = res.data.students.find(s => s.testsAttempted > 0) || res.data.students[0];
          setSelectedStudentId(prev => prev && res.data.students.some(s => s.id === prev) ? prev : topStudent.id);
        }
        if (res.data.exams && res.data.exams.length > 0) {
          setLiveExams(res.data.exams);
          // Auto-select exam with submissions or first exam
          const topExam = res.data.exams.find(e => e.totalSubmissions > 0) || res.data.exams[0];
          setSelectedExamId(prev => prev && res.data.exams.some(e => e.id === prev) ? prev : topExam.id);
        }
        setLiveDataActive(true);
      }
    } catch (err) {
      console.warn("Live analytics fetch error, keeping fallback data:", err.message);
      setLiveDataActive(false);
    } finally {
      setIsLoadingLive(false);
    }
  };

  useEffect(() => {
    fetchLiveAnalytics();
  }, []);

  // ── Resolve All Students: Live DB accounts only (no dummy profiles) ──
  const allStudents = useMemo(() => {
    return liveStudents || [];
  }, [liveStudents]);

  // ── Resolve All Exams: Live DB tests only (no dummy exams) ──
  const allExams = useMemo(() => {
    return liveExams || [];
  }, [liveExams]);

  // Active Exam Object
  const currentExam = useMemo(() => {
    const found = allExams.find(e => e.id === selectedExamId);
    return found || allExams[0] || null;
  }, [allExams, selectedExamId]);

  // Available Batches for the selected Class
  const availableBatches = useMemo(() => {
    const base = selectedClass === 'All Classes'
      ? allStudents
      : allStudents.filter(s => s.classCohort === selectedClass);
    const batches = Array.from(new Set(base.map(s => s.batchName || 'General').filter(Boolean))).sort();
    return ['All Batches', ...batches];
  }, [selectedClass, allStudents]);

  // Filtered Students for selected Class AND Batch
  const classStudents = useMemo(() => {
    return allStudents.filter(s => {
      const classOk = selectedClass === 'All Classes' || s.classCohort === selectedClass;
      const batchOk = selectedBatch === 'All Batches' || (s.batchName || 'General') === selectedBatch;
      return classOk && batchOk;
    });
  }, [selectedClass, selectedBatch, allStudents]);

  // Active Individual Student for Class Category
  const currentClassStudent = useMemo(() => {
    const found = classStudents.find(s => s.id === selectedStudentId);
    return found || classStudents[0] || null;
  }, [classStudents, selectedStudentId]);

  // Filtered Attendees for Exam Category
  const examAttendees = useMemo(() => {
    return currentExam?.attendees || [];
  }, [currentExam]);

  // Active Individual Student for Exam Category
  const currentExamStudent = useMemo(() => {
    const found = examAttendees.find(a => a.id === selectedExamStudentId);
    return found || examAttendees[0] || null;
  }, [examAttendees, selectedExamStudentId]);

  // Autocomplete matching for Class student search
  const classSearchMatches = useMemo(() => {
    if (!classStudentSearch.trim()) return [];
    const q = classStudentSearch.toLowerCase().trim();
    return classStudents.filter(s =>
      s.name.toLowerCase().includes(q) || s.rollNo.toLowerCase().includes(q)
    );
  }, [classStudents, classStudentSearch]);

  // Autocomplete matching for Exam student search
  const examSearchMatches = useMemo(() => {
    if (!examStudentSearch.trim()) return [];
    const q = examStudentSearch.toLowerCase().trim();
    return examAttendees.filter(a =>
      a.name.toLowerCase().includes(q) || a.rollNo.toLowerCase().includes(q)
    );
  }, [examAttendees, examStudentSearch]);

  // ── Context-Aware Dataset Builder for Both On-Screen Table & Excel (.xlsx) Export ──
  const activeAnalysisDataset = useMemo(() => {
    const sanitizeFile = (str) => String(str || 'Report').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Report';

    if (primaryCategory === 'exam') {
      const examTitle = currentExam?.title || 'Exam';
      const subjectSet = new Set();
      (currentExam?.subjectBreakdown || []).forEach(sb => { if (sb?.name) subjectSet.add(sb.name); });
      examAttendees.forEach(a => (a.subjects || []).forEach(s => { if (s?.name) subjectSet.add(s.name); }));
      const subjects = Array.from(subjectSet);

      const sourceList = examViewMode === 'overview'
        ? examAttendees
        : (currentExamStudent ? [currentExamStudent] : []);

      const mapped = sourceList.map(a => {
        const subjObj = {};
        subjects.forEach(subName => {
          const found = (a.subjects || []).find(s => s.name === subName);
          subjObj[subName] = {
            correct: found?.correct ?? 0,
            wrong: found?.wrong ?? 0,
            skipped: found?.skipped ?? 0,
            score: found?.score ?? 0
          };
        });
        return {
          id: a.id,
          name: a.name,
          rollNo: a.rollNo,
          subjects: subjObj,
          totalMarks: typeof a.score === 'number' ? a.score : 0
        };
      });

      mapped.sort((a, b) => b.totalMarks - a.totalMarks);
      const rows = mapped.map((r, idx) => ({ ...r, rank: idx + 1 }));

      return {
        mode: examViewMode === 'overview' ? 'exam-overview' : 'exam-individual',
        showTestColumn: false,
        title: examViewMode === 'overview'
          ? `${examTitle} — Subject-Wise Ranked Analysis (${rows.length} Students)`
          : `${examTitle} — ${currentExamStudent?.name || 'Student'} Subject-Wise Analysis`,
        fileName: examViewMode === 'overview'
          ? `${sanitizeFile(examTitle)}_Cohort_Analysis.xlsx`
          : `${sanitizeFile(examTitle)}_${sanitizeFile(currentExamStudent?.name)}_Analysis.xlsx`,
        subjects,
        rows
      };
    }

    // primaryCategory === 'class'
    if (classViewMode === 'cohort') {
      const subjectSet = new Set();
      classStudents.forEach(s => (s.subjects || []).forEach(sub => { if (sub?.name) subjectSet.add(sub.name); }));
      const subjects = Array.from(subjectSet);

      const mapped = classStudents.map(s => {
        const subjObj = {};
        subjects.forEach(subName => {
          const found = (s.subjects || []).find(sub => sub.name === subName);
          subjObj[subName] = {
            correct: found?.correct ?? 0,
            wrong: found?.wrong ?? 0,
            skipped: found?.skipped ?? 0,
            score: found?.score ?? 0
          };
        });
        const totalMarks = typeof s.totalScore === 'number'
          ? s.totalScore
          : (s.subjects || []).reduce((acc, sub) => acc + (sub.score || 0), 0);
        return {
          id: s.id,
          name: s.name,
          rollNo: s.rollNo,
          subjects: subjObj,
          totalMarks
        };
      });

      mapped.sort((a, b) => b.totalMarks - a.totalMarks);
      const rows = mapped.map((r, idx) => ({ ...r, rank: idx + 1 }));

      return {
        mode: 'class-cohort',
        showTestColumn: false,
        title: `${selectedClass} (${selectedBatch}) — Subject-Wise Ranked Analysis (${rows.length} Students)`,
        fileName: `${sanitizeFile(selectedClass)}_${sanitizeFile(selectedBatch)}_Cohort_Analysis.xlsx`,
        subjects,
        rows
      };
    }

    // classViewMode === 'individual'
    const stu = currentClassStudent;
    const history = stu?.testHistory || [];
    const subjectSet = new Set();
    history.forEach(t => (t.subjectScores || []).forEach(sc => { if (sc?.subject) subjectSet.add(sc.subject); }));
    (stu?.subjects || []).forEach(sub => { if (sub?.name) subjectSet.add(sub.name); });
    const subjects = Array.from(subjectSet);

    const mapped = history.length > 0
      ? history.map((t, idx) => {
        const subjObj = {};
        subjects.forEach(subName => {
          const found = (t.subjectScores || []).find(sc => sc.subject === subName);
          subjObj[subName] = {
            correct: found?.correct ?? 0,
            wrong: found?.wrong ?? 0,
            skipped: found?.skipped ?? 0,
            score: found?.score ?? 0
          };
        });
        return {
          id: t.id || idx,
          name: stu?.name || 'Student',
          rollNo: stu?.rollNo || '',
          label: t.title || `Test ${idx + 1}`,
          subjects: subjObj,
          totalMarks: typeof t.score === 'number' ? t.score : 0
        };
      })
      : (stu ? [{
        id: stu.id,
        name: stu.name,
        rollNo: stu.rollNo,
        label: 'No Attempts Yet',
        subjects: Object.fromEntries(subjects.map(subName => [subName, { correct: 0, wrong: 0, skipped: 0, score: 0 }])),
        totalMarks: 0
      }] : []);

    mapped.sort((a, b) => b.totalMarks - a.totalMarks);
    const rows = mapped.map((r, idx) => ({ ...r, rank: idx + 1 }));

    return {
      mode: 'class-individual',
      showTestColumn: true,
      title: `${stu?.name || 'Student'} — Subject-Wise Test Analysis`,
      fileName: `${sanitizeFile(stu?.name)}_Performance_Analysis.xlsx`,
      subjects,
      rows
    };
  }, [
    primaryCategory,
    examViewMode,
    classViewMode,
    currentExam,
    examAttendees,
    currentExamStudent,
    classStudents,
    currentClassStudent,
    selectedClass,
    selectedBatch
  ]);

  const handleDownloadExcel = () => {
    const { title, fileName, subjects, rows, showTestColumn } = activeAnalysisDataset;
    if (!rows || rows.length === 0) return;

    const fixedCount = showTestColumn ? 3 : 2;
    const totalCols = fixedCount + subjects.length * 4 + 1;

    const titleRow = [title, ...Array(Math.max(0, totalCols - 1)).fill('')];
    const headerRow1 = [
      'Rank',
      'Student Name',
      ...(showTestColumn ? ['Exam / Test'] : []),
      ...subjects.flatMap(s => [s, '', '', '']),
      'Total Marks'
    ];
    const headerRow2 = [
      '',
      '',
      ...(showTestColumn ? [''] : []),
      ...subjects.flatMap(() => ['Correct', 'Incorrect', 'Unattempted', 'Score']),
      ''
    ];

    const dataRows = rows.map(r => [
      r.rank,
      r.name,
      ...(showTestColumn ? [r.label || '—'] : []),
      ...subjects.flatMap(subName => {
        const sub = r.subjects[subName] || { correct: 0, wrong: 0, skipped: 0, score: 0 };
        return [sub.correct, sub.wrong, sub.skipped, sub.score];
      }),
      r.totalMarks
    ]);

    const aoa = [titleRow, headerRow1, headerRow2, ...dataRows];

    const merges = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: totalCols - 1 } },
      { s: { r: 1, c: 0 }, e: { r: 2, c: 0 } },
      { s: { r: 1, c: 1 }, e: { r: 2, c: 1 } },
      { s: { r: 1, c: totalCols - 1 }, e: { r: 2, c: totalCols - 1 } }
    ];
    if (showTestColumn) {
      merges.push({ s: { r: 1, c: 2 }, e: { r: 2, c: 2 } });
    }
    subjects.forEach((_, sIdx) => {
      const startCol = fixedCount + sIdx * 4;
      merges.push({ s: { r: 1, c: startCol }, e: { r: 1, c: startCol + 3 } });
    });

    const colWidths = [
      8,
      26,
      ...(showTestColumn ? [28] : []),
      ...subjects.flatMap(() => [10, 11, 13, 10]),
      13
    ];

    downloadXlsx({
      rows: aoa,
      merges,
      colWidths,
      sheetName: 'Analysis',
      fileName
    });
  };

  const renderSubjectWiseBreakdownTable = () => {
    const { title, subjects, rows, showTestColumn } = activeAnalysisDataset;
    if (!rows || rows.length === 0 || subjects.length === 0) return null;
    return (
      <div className="bg-[#060913]/60 border border-slate-900/60 rounded-2xl overflow-hidden shadow-xl">
        <div className="p-6 border-b border-slate-900/60 flex justify-between items-center flex-wrap gap-4">
          <div>
            <h3 className="font-headline font-bold text-lg text-slate-100 flex items-center gap-2">
              <span className="material-symbols-outlined text-cyan-400">table_chart</span>
              {title}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Ranked in descending order of Total Marks with subject-wise Correct, Incorrect, Unattempted, and Score.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadExcel}
              className="px-4 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/40 text-xs font-bold flex items-center gap-2 cursor-pointer transition-all shadow-sm active:scale-95"
            >
              <span className="material-symbols-outlined text-base">download</span>
              <span>Export Excel (.xlsx)</span>
            </button>
            <button
              type="button"
              onClick={() => setShowSubjectBreakdownTable(prev => !prev)}
              className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 text-xs font-bold flex items-center gap-1 cursor-pointer transition-all"
              title={showSubjectBreakdownTable ? 'Collapse table' : 'Expand table'}
            >
              <span>{showSubjectBreakdownTable ? 'Collapse' : 'Expand'}</span>
              <span className={`material-symbols-outlined text-base transition-transform duration-150 ${showSubjectBreakdownTable ? 'rotate-180' : ''}`}>
                expand_more
              </span>
            </button>
          </div>
        </div>

        {showSubjectBreakdownTable && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-900/80 bg-slate-950/60 text-[10px] font-mono uppercase tracking-wider text-slate-400">
                  <th rowSpan={2} className="p-3.5 border-r border-slate-900/70">Rank</th>
                  <th rowSpan={2} className="p-3.5 border-r border-slate-900/70">Student Name</th>
                  {showTestColumn && <th rowSpan={2} className="p-3.5 border-r border-slate-900/70">Exam / Test</th>}
                  {subjects.map((subName) => (
                    <th key={subName} colSpan={4} className="p-2.5 text-center border-r border-slate-900/70 text-cyan-300 font-black">
                      {subName}
                    </th>
                  ))}
                  <th rowSpan={2} className="p-3.5 text-right text-slate-200 font-black">Total Marks</th>
                </tr>
                <tr className="border-b border-slate-900/80 bg-slate-950/40 text-[10px] font-mono uppercase tracking-wider">
                  {subjects.map((subName) => (
                    <React.Fragment key={subName}>
                      <th className="py-2 px-2.5 text-center text-emerald-400">Correct</th>
                      <th className="py-2 px-2.5 text-center text-rose-400">Incorrect</th>
                      <th className="py-2 px-2.5 text-center text-slate-400">Unattempted</th>
                      <th className="py-2 px-2.5 text-center text-cyan-300 border-r border-slate-900/70">Score</th>
                    </React.Fragment>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/60 text-xs text-slate-300">
                {rows.map((r) => (
                  <tr key={r.id || r.rank} className="hover:bg-slate-900/40 transition-colors">
                    <td className="p-3.5 font-headline font-black text-cyan-400 border-r border-slate-900/50">#{r.rank}</td>
                    <td className="p-3.5 font-bold text-slate-100 whitespace-nowrap border-r border-slate-900/50">{r.name}</td>
                    {showTestColumn && (
                      <td className="p-3.5 text-slate-300 whitespace-nowrap border-r border-slate-900/50">{r.label || '—'}</td>
                    )}
                    {subjects.map((subName) => {
                      const sub = r.subjects[subName] || { correct: 0, wrong: 0, skipped: 0, score: 0 };
                      return (
                        <React.Fragment key={subName}>
                          <td className="py-3 px-2.5 text-center font-mono text-emerald-400 font-bold">{sub.correct}</td>
                          <td className="py-3 px-2.5 text-center font-mono text-rose-400 font-bold">{sub.wrong}</td>
                          <td className="py-3 px-2.5 text-center font-mono text-slate-400">{sub.skipped}</td>
                          <td className="py-3 px-2.5 text-center font-mono text-cyan-300 font-black border-r border-slate-900/50">{sub.score}</td>
                        </React.Fragment>
                      );
                    })}
                    <td className="p-3.5 text-right font-mono font-black text-white text-sm">{r.totalMarks}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-300">

      {/* ── 1. Top Bar & Primary Category Selector ── */}
      <div className="bg-[#060913]/60 border border-slate-900/60 p-6 md:p-8 rounded-3xl shadow-xl flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
        <div>
          <div className="flex items-center gap-2 mb-1.5 flex-wrap">
            <span className="px-3 py-0.5 rounded-full bg-primary/10 border border-primary/20 text-primary text-[10px] font-mono font-black uppercase tracking-widest">
              Performance Intelligence
            </span>
            {liveDataActive ? (
              <span className="px-2.5 py-0.5 rounded-full bg-emerald-950/70 border border-emerald-800/50 text-emerald-400 text-[10px] font-mono font-bold flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                Live Database Active ({allStudents.length} Students • {allExams.length} Exams)
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded-full bg-amber-950/70 border border-amber-800/50 text-amber-400 text-[10px] font-mono font-bold flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
                Offline Mode
              </span>
            )}
            <button
              type="button"
              onClick={fetchLiveAnalytics}
              disabled={isLoadingLive}
              className="px-2 py-0.5 rounded-md bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 text-[10px] font-mono flex items-center gap-1 cursor-pointer transition-all disabled:opacity-50"
              title="Refresh Live Data from Database"
            >
              <span className={`material-symbols-outlined text-[13px] ${isLoadingLive ? 'animate-spin' : ''}`}>sync</span>
              {isLoadingLive ? 'Syncing...' : 'Sync Live'}
            </button>
            <button
              type="button"
              onClick={handleDownloadExcel}
              disabled={!activeAnalysisDataset.rows || activeAnalysisDataset.rows.length === 0}
              className="px-2.5 py-0.5 rounded-md bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/40 text-[10px] font-mono font-bold flex items-center gap-1 cursor-pointer transition-all disabled:opacity-40 disabled:cursor-not-allowed"
              title={`Download ${activeAnalysisDataset.fileName}`}
            >
              <span className="material-symbols-outlined text-[13px]">download</span>
              Export Excel (.xlsx)
            </button>
          </div>
          <h2 className="font-headline font-black text-2xl md:text-3xl text-slate-100">
            Student Analytics Command Center
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Toggle between longitudinal <strong className="text-slate-200">Class Cohort diagnostics</strong> and granular <strong className="text-slate-200">Exam-Specific breakdown</strong> with individual student drill-down.
          </p>
        </div>

        {/* Primary Toggle: 'class' vs 'exam' */}
        <div className="flex bg-slate-950 p-1.5 rounded-2xl border border-slate-800 shadow-inner shrink-0">
          <button
            type="button"
            onClick={() => setPrimaryCategory('class')}
            className={`px-5 py-2.5 rounded-xl font-bold text-xs uppercase tracking-wider transition-all flex items-center gap-2 cursor-pointer ${primaryCategory === 'class'
                ? 'bg-primary text-white shadow-lg shadow-primary/25 scale-102'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900/60'
              }`}
          >
            <span className="material-symbols-outlined text-base">school</span>
            <span>Class Analytics</span>
          </button>

          <button
            type="button"
            onClick={() => setPrimaryCategory('exam')}
            className={`px-5 py-2.5 rounded-xl font-bold text-xs uppercase tracking-wider transition-all flex items-center gap-2 cursor-pointer ${primaryCategory === 'exam'
                ? 'bg-primary text-white shadow-lg shadow-primary/25 scale-102'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900/60'
              }`}
          >
            <span className="material-symbols-outlined text-base">assignment</span>
            <span>Exam Analytics</span>
          </button>
        </div>
      </div>

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* ── CATEGORY 1: CLASS ANALYTICS ────────────────────────────────── */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {primaryCategory === 'class' && (
        <div className="space-y-8 animate-in fade-in duration-300">

          {/* Class & Batch Filters & Mode Switcher Bar */}
          <div className="bg-[#060913]/60 border border-slate-900/60 p-5 rounded-2xl flex flex-col gap-4">
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
              <div className="flex items-center gap-3 flex-wrap">
                <span className="text-xs font-mono font-bold uppercase text-slate-400 tracking-wider flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-sm text-cyan-400">tune</span>
                  Select Class:
                </span>
                {['Class 11', 'Class 12', 'Dropper / Repeaters', 'All Classes'].map((cls) => (
                  <button
                    key={cls}
                    onClick={() => {
                      setSelectedClass(cls);
                      setSelectedBatch('All Batches');
                      setClassStudentSearch('');
                    }}
                    className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer border ${selectedClass === cls
                        ? 'bg-cyan-950/40 border-cyan-700/50 text-cyan-300 shadow-sm'
                        : 'bg-slate-950/60 border-slate-900 text-slate-400 hover:text-slate-200 hover:border-slate-800'
                      }`}
                  >
                    {cls}
                  </button>
                ))}
              </div>

              {/* View Mode: Individual vs Entire Class */}
              <div className="flex bg-slate-950 p-1 rounded-xl border border-slate-800 self-end lg:self-auto">
                <button
                  onClick={() => setClassViewMode('individual')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${classViewMode === 'individual'
                      ? 'bg-slate-800 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                    }`}
                >
                  <span className="material-symbols-outlined text-sm">person</span>
                  Individual Student Analysis
                </button>
                <button
                  onClick={() => setClassViewMode('cohort')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${classViewMode === 'cohort'
                      ? 'bg-slate-800 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                    }`}
                >
                  <span className="material-symbols-outlined text-sm">groups</span>
                  Entire Class Overview
                </button>
              </div>
            </div>

            {/* Batch Filter Row */}
            {availableBatches.length > 1 && (
              <div className="flex items-center gap-2.5 flex-wrap pt-3 border-t border-slate-900/60">
                <span className="text-[11px] font-mono font-bold uppercase text-slate-400 tracking-wider flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-sm text-emerald-400">layers</span>
                  Select Batch:
                </span>
                {availableBatches.map((batch) => (
                  <button
                    key={batch}
                    onClick={() => {
                      setSelectedBatch(batch);
                      setClassStudentSearch('');
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer border ${selectedBatch === batch
                        ? 'bg-emerald-950/40 border-emerald-700/50 text-emerald-300 shadow-sm'
                        : 'bg-slate-950/60 border-slate-900 text-slate-400 hover:text-slate-200 hover:border-slate-800'
                      }`}
                  >
                    {batch}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* ── Sub-View A: Individual Student Analysis in Class ── */}
          {classViewMode === 'individual' && (
            <div className="space-y-8 animate-in fade-in duration-300">

              {/* Dual-Lookup Student Selector (Name or Roll No) */}
              <div className="bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl space-y-4">
                <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                  <div>
                    <h3 className="font-headline font-bold text-lg text-slate-100 flex items-center gap-2">
                      <span className="material-symbols-outlined text-primary">person_search</span>
                      Select Student (by Name or Roll No)
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Type the student's name or roll number, or pick from the roster list.
                    </p>
                  </div>

                  {/* Student Switcher Shortcuts */}
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-mono text-slate-500 mr-1">
                      {currentClassStudent ? `${classStudents.findIndex(s => s.id === currentClassStudent.id) + 1} of ${classStudents.length}` : '0 of 0'}
                    </span>
                    <button
                      onClick={() => {
                        if (!currentClassStudent) return;
                        const idx = classStudents.findIndex(s => s.id === currentClassStudent.id);
                        if (idx > 0) setSelectedStudentId(classStudents[idx - 1].id);
                      }}
                      disabled={!currentClassStudent || classStudents.findIndex(s => s.id === currentClassStudent.id) <= 0}
                      className="p-2 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-lg border border-slate-800 disabled:opacity-30 cursor-pointer"
                      title="Previous Student"
                    >
                      <span className="material-symbols-outlined text-sm">chevron_left</span>
                    </button>
                    <button
                      onClick={() => {
                        if (!currentClassStudent) return;
                        const idx = classStudents.findIndex(s => s.id === currentClassStudent.id);
                        if (idx < classStudents.length - 1) setSelectedStudentId(classStudents[idx + 1].id);
                      }}
                      disabled={!currentClassStudent || classStudents.findIndex(s => s.id === currentClassStudent.id) >= classStudents.length - 1}
                      className="p-2 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-lg border border-slate-800 disabled:opacity-30 cursor-pointer"
                      title="Next Student"
                    >
                      <span className="material-symbols-outlined text-sm">chevron_right</span>
                    </button>
                  </div>
                </div>

                {/* Search / Select Autocomplete Box */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
                  <div className="md:col-span-8 relative">
                    <span className="material-symbols-outlined absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500 text-lg">
                      search
                    </span>
                    <input
                      type="text"
                      placeholder="Search by student name or Roll No..."
                      value={classStudentSearch}
                      onChange={(e) => setClassStudentSearch(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-3 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-primary font-mono transition-all"
                    />

                    {/* Autocomplete Dropdown */}
                    {classStudentSearch.trim() && classSearchMatches.length > 0 && (
                      <div className="absolute left-0 right-0 top-full mt-2 bg-slate-950 border border-slate-800 rounded-xl shadow-2xl z-50 max-h-56 overflow-y-auto divide-y divide-slate-900">
                        {classSearchMatches.map((s) => (
                          <div
                            key={s.id}
                            onClick={() => {
                              setSelectedStudentId(s.id);
                              setClassStudentSearch('');
                            }}
                            className="p-3 hover:bg-slate-900 flex justify-between items-center cursor-pointer transition-colors"
                          >
                            <div className="flex items-center gap-3">
                              <span className="px-2 py-0.5 rounded bg-primary/20 text-cyan-300 border border-primary/30 font-mono text-[10px] font-bold">
                                {s.rollNo}
                              </span>
                              <span className="font-bold text-xs text-slate-200">{s.name}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] text-slate-400 font-mono uppercase">{s.classCohort} • {s.batchName || 'General'}</span>
                              <span className="text-[10px] text-emerald-400 font-bold">{s.accuracy}% Acc</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Direct Dropdown Picker */}
                  <div className="md:col-span-4">
                    <select
                      value={currentClassStudent?.id || ''}
                      onChange={(e) => setSelectedStudentId(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-xs font-bold text-slate-200 focus:outline-none focus:border-primary cursor-pointer"
                    >
                      {classStudents.length === 0 ? (
                        <option value="">No students in {selectedClass} ({selectedBatch})</option>
                      ) : (
                        classStudents.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.rollNo} — {s.name} ({s.classCohort} • {s.batchName || 'General'})
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                </div>
              </div>

              {!currentClassStudent && (
                <div className="bg-[#060913]/60 border border-slate-900/60 p-10 rounded-2xl text-center text-slate-400 text-sm">
                  No enrolled students found for <span className="text-cyan-300 font-bold">{selectedClass}</span> ({selectedBatch}).
                </div>
              )}

              {/* Individual Student Performance Blueprint */}
              {currentClassStudent && (
                <div className="space-y-8 animate-in fade-in duration-300">

                  {/* Student Identity Card */}
                  <div className="bg-gradient-to-r from-slate-950 via-slate-900 to-[#060913] border border-slate-800/80 p-6 md:p-8 rounded-3xl shadow-xl flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
                    <div className="flex items-center gap-4">
                      <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-primary/30 to-cyan-500/20 border border-primary/40 flex items-center justify-center font-headline font-black text-xl text-cyan-300 shadow-md">
                        {currentClassStudent.name.split(' ').map(n => n[0]).join('')}
                      </div>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap mb-1">
                          <span className="px-2.5 py-0.5 rounded-md bg-cyan-950/60 border border-cyan-800/40 text-cyan-300 text-[10px] font-mono font-bold uppercase">
                            Roll No: {currentClassStudent.rollNo}
                          </span>
                          <span className="px-2.5 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-slate-300 text-[10px] font-bold uppercase">
                            {currentClassStudent.classCohort} • {currentClassStudent.batchName || 'General'} • {currentClassStudent.stream}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-emerald-950/60 text-emerald-400 border border-emerald-800/40 text-[10px] font-bold">
                            {currentClassStudent.status}
                          </span>
                        </div>
                        <h3 className="font-headline font-black text-2xl text-slate-100">
                          {currentClassStudent.name}
                        </h3>
                        <p className="text-xs text-slate-400 font-mono mt-0.5">
                          {currentClassStudent.email} • Streak: {currentClassStudent.streak}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <div className="px-5 py-3 rounded-2xl bg-slate-950/80 border border-slate-800 text-right">
                        <span className="text-[10px] font-mono text-slate-500 uppercase tracking-widest block font-bold">Class Rank</span>
                        <span className="text-2xl font-black text-primary font-headline">#{currentClassStudent.classRank}</span>
                        <span className="text-[10px] text-slate-400 block font-semibold">in {currentClassStudent.classCohort}</span>
                      </div>
                    </div>
                  </div>

                  {/* 4 Performance Metric Cards */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                    <div className="bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl shadow-sm space-y-2">
                      <div className="flex justify-between items-center text-xs font-mono font-bold uppercase text-slate-400">
                        <span>Tests Completed</span>
                        <span className="material-symbols-outlined text-cyan-400 text-lg">history_edu</span>
                      </div>
                      <h4 className="text-3xl font-black text-slate-100">{currentClassStudent.testsAttempted}</h4>
                      <p className="text-[11px] text-emerald-400 font-bold">100% Attendance Rate</p>
                    </div>

                    <div className="bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl shadow-sm space-y-2">
                      <div className="flex justify-between items-center text-xs font-mono font-bold uppercase text-slate-400">
                        <span>Average Score</span>
                        <span className="material-symbols-outlined text-purple-400 text-lg">score</span>
                      </div>
                      <h4 className="text-3xl font-black text-slate-100">
                        {currentClassStudent.avgScore} <span className="text-sm font-medium text-slate-500">/ {currentClassStudent.maxScore}</span>
                      </h4>
                      <p className="text-[11px] text-slate-400">
                        {((currentClassStudent.avgScore / currentClassStudent.maxScore) * 100).toFixed(1)}% Marks Avg
                      </p>
                    </div>

                    <div className="bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl shadow-sm space-y-2">
                      <div className="flex justify-between items-center text-xs font-mono font-bold uppercase text-slate-400">
                        <span>Overall Accuracy</span>
                        <span className="material-symbols-outlined text-emerald-400 text-lg">target</span>
                      </div>
                      <h4 className="text-3xl font-black text-slate-100">{currentClassStudent.accuracy}%</h4>
                      <p className="text-[11px] text-emerald-400 font-bold">Cutoff Clearance: {currentClassStudent.cutoffClearedRate}</p>
                    </div>

                    <div className="bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl shadow-sm space-y-2">
                      <div className="flex justify-between items-center text-xs font-mono font-bold uppercase text-slate-400">
                        <span>Average Pacing</span>
                        <span className="material-symbols-outlined text-amber-400 text-lg">speed</span>
                      </div>
                      <h4 className="text-3xl font-black text-slate-100">{currentClassStudent.pacingSec}s</h4>
                      <p className="text-[11px] text-slate-400">Per question optimal velocity</p>
                    </div>
                  </div>

                  {/* ── 30-Day Subject Marks Progression Line Graph ── */}
                  <StudentSubjectMarksLineGraph student={currentClassStudent} />

                  {/* Subject Breakdown & Topic Heatmap */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                    {/* Subject Breakdown */}
                    <div className="lg:col-span-5 bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl shadow-xl space-y-5">
                      <h4 className="font-headline font-bold text-base text-slate-200 flex items-center gap-2 border-b border-slate-900/60 pb-3">
                        <span className="material-symbols-outlined text-primary text-xl">pie_chart</span>
                        Subject Mastery Progression
                      </h4>

                      <div className="space-y-4">
                        {currentClassStudent.subjects.map((sub, idx) => (
                          <div key={idx} className="bg-slate-950/70 p-4 rounded-xl border border-slate-900 space-y-2">
                            <div className="flex justify-between items-center">
                              <span className="font-bold text-xs text-slate-200">{sub.name}</span>
                              <span className="text-xs font-mono font-bold text-cyan-300">
                                {sub.score} / {sub.maxScore} pts ({sub.accuracy}%)
                              </span>
                            </div>
                            <div className="h-2 bg-slate-800 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-primary rounded-full transition-all duration-700"
                                style={{ width: `${sub.accuracy}%` }}
                              />
                            </div>
                            <div className="flex justify-between text-[10px] text-slate-400 font-mono">
                              <span>Pacing: {sub.avgTimePerQ} / Q</span>
                              <span className="text-emerald-400">Mastery Level: Advanced</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Topic Diagnostics: Strong vs Careless vs Weak */}
                    <div className="lg:col-span-7 bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl shadow-xl space-y-5">
                      <h4 className="font-headline font-bold text-base text-slate-200 flex items-center gap-2 border-b border-slate-900/60 pb-3">
                        <span className="material-symbols-outlined text-amber-400 text-xl">psychology</span>
                        Topic Diagnostic Matrix (For {currentClassStudent.name})
                      </h4>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        {/* Strong */}
                        <div className="bg-emerald-950/20 border border-emerald-800/30 p-4 rounded-xl space-y-3">
                          <span className="text-xs font-bold text-emerald-400 uppercase tracking-wider flex items-center gap-1.5 border-b border-emerald-800/20 pb-1.5">
                            <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                            Strong Topics
                          </span>
                          <div className="space-y-2">
                            {currentClassStudent.topicDiagnostics.strong.map((item, i) => (
                              <div key={i} className="p-2.5 bg-slate-950/80 border border-slate-800 rounded-lg text-xs">
                                <p className="font-bold text-slate-200 truncate">{item.topic}</p>
                                <div className="flex justify-between text-[10px] text-slate-400 mt-1">
                                  <span>{item.subject}</span>
                                  <span className="text-emerald-400 font-bold">{item.accuracy}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* Careless */}
                        <div className="bg-amber-950/20 border border-amber-800/30 p-4 rounded-xl space-y-3">
                          <span className="text-xs font-bold text-amber-400 uppercase tracking-wider flex items-center gap-1.5 border-b border-amber-800/20 pb-1.5">
                            <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                            Careless Leaks
                          </span>
                          <div className="space-y-2">
                            {currentClassStudent.topicDiagnostics.careless.map((item, i) => (
                              <div key={i} className="p-2.5 bg-slate-950/80 border border-slate-800 rounded-lg text-xs">
                                <p className="font-bold text-slate-200 truncate">{item.topic}</p>
                                <div className="flex justify-between text-[10px] text-slate-400 mt-1">
                                  <span>{item.subject}</span>
                                  <span className="text-amber-400 font-bold">{item.impact}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* Weak */}
                        <div className="bg-rose-950/20 border border-rose-800/30 p-4 rounded-xl space-y-3">
                          <span className="text-xs font-bold text-rose-400 uppercase tracking-wider flex items-center gap-1.5 border-b border-rose-800/20 pb-1.5">
                            <span className="w-2 h-2 rounded-full bg-rose-500"></span>
                            Needs Revision
                          </span>
                          <div className="space-y-2">
                            {currentClassStudent.topicDiagnostics.weak.map((item, i) => (
                              <div key={i} className="p-2.5 bg-slate-950/80 border border-slate-800 rounded-lg text-xs">
                                <p className="font-bold text-slate-200 truncate">{item.topic}</p>
                                <div className="flex justify-between text-[10px] text-slate-400 mt-1">
                                  <span>{item.subject}</span>
                                  <span className="text-rose-400 font-bold">{item.status}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Test Attempt History Table */}
                  <div className="bg-[#060913]/60 border border-slate-900/60 rounded-2xl overflow-hidden shadow-xl">
                    <div className="p-6 border-b border-slate-900/60 flex justify-between items-center flex-wrap gap-4">
                      <div>
                        <h4 className="font-headline font-bold text-base text-slate-200 flex items-center gap-2">
                          <span className="material-symbols-outlined text-primary text-xl">checklist</span>
                          Test Attempt History for {currentClassStudent.name}
                        </h4>
                        <p className="text-xs text-slate-400 mt-0.5">
                          Chronological log of exam submissions, individual subject scores, and cutoff validations.
                        </p>
                      </div>
                      <span className="px-3 py-1 bg-slate-900 border border-slate-800 rounded-lg text-xs font-mono font-bold text-slate-300">
                        {currentClassStudent.testHistory.length} Test Attempts Recorded
                      </span>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-900/80 bg-slate-950/40 text-[10px] font-mono uppercase tracking-wider text-slate-400">
                            <th className="p-4">Exam Blueprint Title</th>
                            <th className="p-4">Attempt Date</th>
                            <th className="p-4">Total Score</th>
                            <th className="p-4">Subject Marks Breakdown</th>
                            <th className="p-4">Accuracy</th>
                            <th className="p-4">Cutoff Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-900/60 text-xs text-slate-300">
                          {currentClassStudent.testHistory.map((t, idx) => (
                            <tr key={idx} className="hover:bg-slate-900/30 transition-colors">
                              <td className="p-4 font-bold text-slate-100">{t.title}</td>
                              <td className="p-4 font-mono text-slate-400">{t.date}</td>
                              <td className="p-4 font-mono font-bold text-cyan-400">
                                {t.score} <span className="text-slate-500 font-normal">/ {t.max}</span>
                              </td>
                              <td className="p-4">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  {t.subjectScores && t.subjectScores.length > 0 ? (
                                    t.subjectScores.map((s, sIdx) => {
                                      const theme = SUBJECT_THEME[s.subject] || { stroke: '#38bdf8', text: 'text-sky-400' };
                                      return (
                                        <span
                                          key={sIdx}
                                          className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-[10px] font-mono flex items-center gap-1"
                                        >
                                          <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: theme.stroke }} />
                                          <span className="text-slate-400">{s.subject.slice(0, 4)}:</span>
                                          <span className={`font-bold ${theme.text}`}>{s.score}</span>
                                        </span>
                                      );
                                    })
                                  ) : (
                                    <span className="text-[10px] text-slate-500">Aggregate</span>
                                  )}
                                </div>
                              </td>
                              <td className="p-4 font-mono">{t.accuracy}</td>
                              <td className="p-4">
                                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase border ${t.cutoffCleared
                                    ? 'bg-emerald-950/60 text-emerald-400 border-emerald-800/40'
                                    : 'bg-rose-950/60 text-rose-400 border-rose-800/40'
                                  }`}>
                                  {t.status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Subject-Wise Ranked Analysis Table */}
                  {renderSubjectWiseBreakdownTable()}
                </div>
              )}
            </div>
          )}

          {/* ── Sub-View B: Entire Class as a Whole ── */}
          {classViewMode === 'cohort' && (
            <div className="space-y-8 animate-in fade-in duration-300">
              {/* Cohort Overview Bento Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                <div className="bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl space-y-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">Class Roster Size</span>
                  <h4 className="text-3xl font-black text-slate-100">{classStudents.length} Students</h4>
                  <p className="text-[11px] text-emerald-400 font-bold">{selectedClass} • {selectedBatch}</p>
                </div>
                <div className="bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl space-y-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">Class Average Score</span>
                  <h4 className="text-3xl font-black text-slate-100">
                    {classStudents.length > 0 ? Math.round(classStudents.reduce((a, b) => a + b.avgScore, 0) / classStudents.length) : 0} pts
                  </h4>
                  <p className="text-[11px] text-slate-400 font-mono">+4.2% vs previous session</p>
                </div>
                <div className="bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl space-y-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">Cohort Mean Accuracy</span>
                  <h4 className="text-3xl font-black text-slate-100">
                    {classStudents.length > 0 ? (classStudents.reduce((a, b) => a + b.accuracy, 0) / classStudents.length).toFixed(1) : '0.0'}%
                  </h4>
                  <p className="text-[11px] text-cyan-400 font-bold">High Precision Tier</p>
                </div>
                <div className="bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl space-y-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">Mean Pacing</span>
                  <h4 className="text-3xl font-black text-slate-100">
                    {classStudents.length > 0 ? Math.round(classStudents.reduce((a, b) => a + b.pacingSec, 0) / classStudents.length) : 0}s
                  </h4>
                  <p className="text-[11px] text-slate-400 font-mono">Benchmark: 60s per Q</p>
                </div>
              </div>

              {/* Class Student Roster Table */}
              <div className="bg-[#060913]/60 border border-slate-900/60 rounded-2xl overflow-hidden shadow-xl">
                <div
                  onClick={() => setShowClassRoster(prev => !prev)}
                  className="p-6 border-b border-slate-900/60 flex justify-between items-center flex-wrap gap-4 cursor-pointer hover:bg-slate-900/20 transition-colors"
                >
                  <div>
                    <h3 className="font-headline font-bold text-lg text-slate-100 flex items-center gap-2">
                      <span className="material-symbols-outlined text-primary">groups</span>
                      {selectedClass} Student Performance Roster ({classStudents.length})
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Click any student row to immediately inspect their detailed individual diagnostics.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setShowClassRoster(prev => !prev); }}
                    className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 text-xs font-bold flex items-center gap-1 cursor-pointer transition-all"
                  >
                    <span>{showClassRoster ? 'Collapse' : 'Expand'}</span>
                    <span className={`material-symbols-outlined text-base transition-transform duration-150 ${showClassRoster ? 'rotate-180' : ''}`}>
                      expand_more
                    </span>
                  </button>
                </div>

                {showClassRoster && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-900/80 bg-slate-950/40 text-[10px] font-mono uppercase tracking-wider text-slate-400">
                          <th className="p-4">Rank</th>
                          <th className="p-4">Roll No</th>
                          <th className="p-4">Student Name</th>
                          <th className="p-4">Batch</th>
                          <th className="p-4">Stream</th>
                          <th className="p-4">Tests Attempted</th>
                          <th className="p-4">Average Score</th>
                          <th className="p-4">Accuracy</th>
                          <th className="p-4">Status</th>
                          <th className="p-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-900/60 text-xs text-slate-300">
                        {classStudents.map((s, idx) => (
                          <tr
                            key={s.id}
                            onClick={() => {
                              setSelectedStudentId(s.id);
                              setClassViewMode('individual');
                            }}
                            className="hover:bg-slate-900/40 transition-colors cursor-pointer group"
                          >
                            <td className="p-4 font-headline font-black text-cyan-400">#{s.classRank}</td>
                            <td className="p-4 font-mono font-bold text-slate-400">{s.rollNo}</td>
                            <td className="p-4 font-bold text-slate-100 group-hover:text-primary transition-colors">
                              {s.name}
                            </td>
                            <td className="p-4 font-mono text-[11px] text-emerald-400">{s.batchName || 'General'}</td>
                            <td className="p-4 font-mono text-[11px] text-slate-400">{s.stream}</td>
                            <td className="p-4 font-mono">{s.testsAttempted}</td>
                            <td className="p-4 font-mono font-bold text-slate-200">{s.avgScore} / {s.maxScore}</td>
                            <td className="p-4 font-mono font-bold text-emerald-400">{s.accuracy}%</td>
                            <td className="p-4">
                              <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-[10px] font-bold">
                                {s.status}
                              </span>
                            </td>
                            <td className="p-4 text-right">
                              <button className="px-3 py-1 bg-primary/20 hover:bg-primary text-cyan-300 hover:text-white rounded-lg text-xs font-bold transition-colors cursor-pointer border border-primary/30">
                                Inspect Analysis
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Subject-Wise Ranked Analysis Table */}
              {renderSubjectWiseBreakdownTable()}
            </div>
          )}
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* ── CATEGORY 2: EXAM ANALYTICS ─────────────────────────────────── */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {primaryCategory === 'exam' && (
        <div className="space-y-8 animate-in fade-in duration-300">

          {/* Exam Selector Bar */}
          <div className="bg-[#060913]/60 border border-slate-900/60 p-5 rounded-2xl flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
            <div className="flex items-center gap-3 flex-wrap flex-1">
              <span className="text-xs font-mono font-bold uppercase text-slate-400 tracking-wider flex items-center gap-1.5">
                <span className="material-symbols-outlined text-sm text-cyan-400">assignment</span>
                Select Exam:
              </span>
              <select
                value={selectedExamId}
                onChange={(e) => {
                  setSelectedExamId(e.target.value);
                  setExamStudentSearch('');
                  setInspectedQuestion(null);
                }}
                className="bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-200 focus:outline-none focus:border-primary cursor-pointer max-w-md"
              >
                {allExams.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.title} ({ex.category}) — {ex.date}
                  </option>
                ))}
              </select>

              <span className="px-2.5 py-1 rounded-md bg-cyan-950/60 border border-cyan-800/40 text-cyan-300 text-[10px] font-mono font-bold uppercase">
                {currentExam?.category}
              </span>
              <span className="px-2.5 py-1 rounded-md bg-slate-900 border border-slate-800 text-slate-400 text-[10px] font-mono">
                Duration: {currentExam?.duration_minutes}m
              </span>
              <span className="px-2.5 py-1 rounded-md bg-slate-900 border border-slate-800 text-slate-400 text-[10px] font-mono">
                Cutoff: {currentExam?.cutoff} pts
              </span>
            </div>

            {/* View Mode: Individual vs Overview */}
            <div className="flex bg-slate-950 p-1 rounded-xl border border-slate-800 self-end lg:self-auto">
              <button
                onClick={() => setExamViewMode('individual')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${examViewMode === 'individual'
                    ? 'bg-slate-800 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                  }`}
              >
                <span className="material-symbols-outlined text-sm">person</span>
                Individual Student Exam Analysis
              </button>
              <button
                onClick={() => setExamViewMode('overview')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${examViewMode === 'overview'
                    ? 'bg-slate-800 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                  }`}
              >
                <span className="material-symbols-outlined text-sm">analytics</span>
                Exam Benchmark Overview
              </button>
            </div>
          </div>

          {/* ── Sub-View A: Individual Student Performance in this Exam ── */}
          {examViewMode === 'individual' && (
            <div className="space-y-8 animate-in fade-in duration-300">

              {/* Dual-Lookup Student Selector (by Name or Roll No) for this Exam */}
              <div className="bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl space-y-4">
                <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                  <div>
                    <h3 className="font-headline font-bold text-lg text-slate-100 flex items-center gap-2">
                      <span className="material-symbols-outlined text-primary">manage_search</span>
                      Select Exam Attendee (by Name or Roll No)
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Select a student who submitted "{currentExam?.title}" to view their question-by-question breakdown.
                    </p>
                  </div>

                  {/* Previous / Next Shortcuts */}
                  {examAttendees.length > 0 && (
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono text-slate-500 mr-1">
                        {examAttendees.findIndex(a => a.id === currentExamStudent?.id) + 1} of {examAttendees.length} attendees
                      </span>
                      <button
                        onClick={() => {
                          const idx = examAttendees.findIndex(a => a.id === currentExamStudent?.id);
                          if (idx > 0) setSelectedExamStudentId(examAttendees[idx - 1].id);
                        }}
                        disabled={examAttendees.findIndex(a => a.id === currentExamStudent?.id) <= 0}
                        className="p-2 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-lg border border-slate-800 disabled:opacity-30 cursor-pointer"
                        title="Previous Attendee"
                      >
                        <span className="material-symbols-outlined text-sm">chevron_left</span>
                      </button>
                      <button
                        onClick={() => {
                          const idx = examAttendees.findIndex(a => a.id === currentExamStudent?.id);
                          if (idx < examAttendees.length - 1) setSelectedExamStudentId(examAttendees[idx + 1].id);
                        }}
                        disabled={examAttendees.findIndex(a => a.id === currentExamStudent?.id) === examAttendees.length - 1}
                        className="p-2 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-lg border border-slate-800 disabled:opacity-30 cursor-pointer"
                        title="Next Attendee"
                      >
                        <span className="material-symbols-outlined text-sm">chevron_right</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
                  <div className="md:col-span-8 relative">
                    <span className="material-symbols-outlined absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500 text-lg">
                      search
                    </span>
                    <input
                      type="text"
                      placeholder="Search attendee by name (e.g. Tanvi, Vikram) or Roll No (e.g. 128003120)..."
                      value={examStudentSearch}
                      onChange={(e) => setExamStudentSearch(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-3 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-primary font-mono transition-all"
                    />

                    {/* Autocomplete Dropdown */}
                    {examStudentSearch.trim() && examSearchMatches.length > 0 && (
                      <div className="absolute left-0 right-0 top-full mt-2 bg-slate-950 border border-slate-800 rounded-xl shadow-2xl z-50 max-h-56 overflow-y-auto divide-y divide-slate-900">
                        {examSearchMatches.map((a) => (
                          <div
                            key={a.id}
                            onClick={() => {
                              setSelectedExamStudentId(a.id);
                              setExamStudentSearch('');
                            }}
                            className="p-3 hover:bg-slate-900 flex justify-between items-center cursor-pointer transition-colors"
                          >
                            <div className="flex items-center gap-3">
                              <span className="px-2 py-0.5 rounded bg-primary/20 text-cyan-300 border border-primary/30 font-mono text-[10px] font-bold">
                                {a.rollNo}
                              </span>
                              <span className="font-bold text-xs text-slate-200">{a.name}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] text-cyan-400 font-mono font-bold">{a.score} pts</span>
                              <span className="text-[10px] text-emerald-400 font-bold">Rank #{a.rank}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Dropdown Selector */}
                  <div className="md:col-span-4">
                    <select
                      value={currentExamStudent?.id || ''}
                      onChange={(e) => setSelectedExamStudentId(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-xs font-bold text-slate-200 focus:outline-none focus:border-primary cursor-pointer"
                    >
                      {examAttendees.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.rollNo} — {a.name} (Score: {a.score} / {currentExam?.maxScore})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Individual Student Exam Diagnostics */}
              {currentExamStudent ? (
                <div className="space-y-8 animate-in fade-in duration-300">

                  {/* Performance Summary Header Card */}
                  <div className="bg-gradient-to-r from-slate-950 via-slate-900 to-[#060913] border border-slate-800/80 p-6 md:p-8 rounded-3xl shadow-xl flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap mb-2">
                        <span className="px-2.5 py-0.5 rounded-md bg-cyan-950/60 border border-cyan-800/40 text-cyan-300 text-[10px] font-mono font-bold uppercase">
                          Roll No: {currentExamStudent.rollNo}
                        </span>
                        <span className="px-2.5 py-0.5 rounded-md bg-purple-950/60 border border-purple-800/40 text-purple-300 text-[10px] font-mono font-bold uppercase">
                          Exam Rank: #{currentExamStudent.rank}
                        </span>
                        <span className="px-2.5 py-0.5 rounded-md bg-emerald-950/60 border border-emerald-800/40 text-emerald-300 text-[10px] font-bold">
                          {currentExamStudent.percentile}
                        </span>
                      </div>
                      <h3 className="font-headline font-black text-2xl text-slate-100">
                        {currentExamStudent.name}’s Performance in {currentExam.title}
                      </h3>
                      <p className="text-xs text-slate-400 font-mono mt-1">
                        Time Taken: {currentExamStudent.timeTaken} · Time Leak Detected: <span className="text-amber-400 font-bold">{currentExamStudent.timeWastage}</span>
                      </p>
                    </div>

                    <div className="flex items-center gap-4">
                      <div className="text-right">
                        <span className="text-[10px] font-mono text-slate-500 uppercase tracking-widest block font-bold">Score Achieved</span>
                        <span className="text-3xl font-black text-primary font-headline">
                          {currentExamStudent.score}
                        </span>
                        <span className="text-xs text-slate-400 font-bold"> / {currentExam.maxScore}</span>
                      </div>
                    </div>
                  </div>

                  {/* Benchmark Gauge Comparison */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                    <div className="bg-[#060913]/60 border border-slate-900/60 p-5 rounded-2xl">
                      <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">This Student</span>
                      <h4 className="text-2xl font-black text-cyan-400 mt-1">{currentExamStudent.score} pts</h4>
                      <p className="text-xs text-slate-400 font-mono mt-1">Accuracy: {currentExamStudent.accuracy}%</p>
                    </div>

                    <div className="bg-[#060913]/60 border border-slate-900/60 p-5 rounded-2xl">
                      <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">Exam Topper</span>
                      <h4 className="text-2xl font-black text-emerald-400 mt-1">{currentExam.highestScore} pts</h4>
                      <p className="text-xs text-slate-400 font-mono mt-1">Difference: -{currentExam.highestScore - currentExamStudent.score} pts</p>
                    </div>

                    <div className="bg-[#060913]/60 border border-slate-900/60 p-5 rounded-2xl">
                      <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">Class / Exam Average</span>
                      <h4 className="text-2xl font-black text-slate-200 mt-1">{currentExam.avgScore} pts</h4>
                      <p className="text-xs text-emerald-400 font-mono mt-1">
                        +{currentExamStudent.score - currentExam.avgScore} pts above average
                      </p>
                    </div>
                  </div>

                  {/* Subject Scores for this Student in this Exam */}
                  <div className="bg-[#060913]/60 border border-slate-900/60 p-6 rounded-2xl space-y-4">
                    <h4 className="font-headline font-bold text-sm text-slate-200 uppercase tracking-wider flex items-center gap-2 border-b border-slate-900/60 pb-3">
                      <span className="material-symbols-outlined text-primary text-lg">pie_chart</span>
                      Subject Score Breakdown in this Exam
                    </h4>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      {currentExamStudent.subjects.map((s, idx) => (
                        <div key={idx} className="bg-slate-950/70 p-4 rounded-xl border border-slate-900 space-y-2">
                          <div className="flex justify-between items-center">
                            <span className="font-bold text-xs text-slate-200">{s.name}</span>
                            <span className="text-xs font-mono font-bold text-cyan-400">{s.score} / {s.max}</span>
                          </div>
                          <div className="grid grid-cols-3 gap-1.5 text-center text-[10px] font-mono pt-2 border-t border-slate-900">
                            <span className="text-emerald-400 font-bold">{s.correct} Correct</span>
                            <span className="text-rose-400 font-bold">{s.wrong} Wrong</span>
                            <span className="text-slate-500 font-bold">{s.skipped} Skipped</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Interactive Question-by-Question Matrix */}
                  <div className="bg-[#060913]/60 border border-slate-900/60 p-6 md:p-8 rounded-2xl space-y-6 shadow-xl">
                    <div className="flex justify-between items-center flex-wrap gap-4 border-b border-slate-900/60 pb-4">
                      <div>
                        <h4 className="font-headline font-bold text-lg text-slate-100 flex items-center gap-2">
                          <span className="material-symbols-outlined text-primary">apps</span>
                          Question-by-Question Diagnostic Matrix
                        </h4>
                        <p className="text-xs text-slate-400 mt-0.5">
                          Click any question node to inspect time spent vs topper average benchmarks.
                        </p>
                      </div>

                      {/* Legend */}
                      <div className="flex items-center gap-4 text-xs font-bold">
                        <span className="flex items-center gap-1.5 text-emerald-400">
                          <span className="w-3 h-3 rounded-full bg-emerald-500"></span> Correct (+4)
                        </span>
                        <span className="flex items-center gap-1.5 text-rose-400">
                          <span className="w-3 h-3 rounded-full bg-rose-500"></span> Incorrect (-1)
                        </span>
                        <span className="flex items-center gap-1.5 text-slate-400">
                          <span className="w-3 h-3 rounded-full bg-slate-600"></span> Skipped (0)
                        </span>
                      </div>
                    </div>

                    {/* Question Nodes Grid */}
                    <div className="grid grid-cols-5 sm:grid-cols-6 md:grid-cols-10 gap-2.5">
                      {currentExamStudent.questionMatrix.map((q) => {
                        const isSelected = inspectedQuestion?.qNum === q.qNum;
                        let btnStyle = 'bg-slate-800/50 text-slate-400 border-slate-700/40 hover:bg-slate-800';
                        if (q.status === 'correct') {
                          btnStyle = 'bg-emerald-950/40 text-emerald-300 border-emerald-800/40 hover:bg-emerald-900/40';
                        }
                        if (q.status === 'wrong') {
                          btnStyle = 'bg-rose-950/40 text-rose-300 border-rose-800/40 hover:bg-rose-900/40';
                        }

                        return (
                          <button
                            key={q.qNum}
                            onClick={() => {
                              const fullQ = currentExam?.questions?.find(
                                (item) => (q.id && item.id === q.id) || item.qNum === q.qNum
                              );
                              setInspectedQuestion(fullQ ? { ...fullQ, ...q } : q);
                            }}
                            className={`h-12 rounded-xl font-mono text-xs flex flex-col items-center justify-center border transition-all cursor-pointer ${btnStyle} ${isSelected ? 'ring-2 ring-primary scale-105 shadow-md' : ''
                              }`}
                          >
                            <span className="font-bold">Q{q.qNum}</span>
                            <span className="text-[9px] opacity-70">
                              {q.status === 'correct' ? '+4' : q.status === 'wrong' ? '-1' : '0'}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Inspected Question Detail Box */}
                    {inspectedQuestion && (
                      <div className="bg-slate-950/80 border border-slate-800 p-5 rounded-xl space-y-4 animate-in fade-in duration-200">
                        <div className="flex justify-between items-center flex-wrap gap-2 border-b border-slate-800 pb-3">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold text-sm text-cyan-300">
                              Question #{inspectedQuestion.qNum}
                            </span>
                            <span className="text-xs text-slate-400">• {inspectedQuestion.subject} ({inspectedQuestion.topic})</span>
                          </div>
                          <button
                            onClick={() => setInspectedQuestion(null)}
                            className="text-xs text-slate-400 hover:text-white cursor-pointer bg-slate-900 px-2.5 py-1 rounded-lg border border-slate-800"
                          >
                            Close
                          </button>
                        </div>

                        <div className={`grid grid-cols-1 ${inspectedQuestion.status !== 'correct' ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-3 text-xs font-mono`}>
                          <div className="p-3 bg-slate-900/60 rounded-lg border border-slate-800">
                            <span className="text-slate-500 block text-[10px] uppercase font-bold">Outcome</span>
                            <span className={`font-bold ${inspectedQuestion.status === 'correct' ? 'text-emerald-400' :
                                inspectedQuestion.status === 'wrong' ? 'text-rose-400' : 'text-slate-400'
                              }`}>
                              {inspectedQuestion.status.toUpperCase()}
                            </span>
                          </div>
                          <div className="p-3 bg-slate-900/60 rounded-lg border border-slate-800">
                            <span className="text-slate-500 block text-[10px] uppercase font-bold">Answer Given by Student</span>
                            <span className={`font-bold ${inspectedQuestion.status === 'correct' ? 'text-emerald-400' :
                                inspectedQuestion.status === 'wrong' ? 'text-rose-400' : 'text-slate-400'
                              }`}>
                              {inspectedQuestion.studentAnswer !== null && inspectedQuestion.studentAnswer !== undefined && inspectedQuestion.studentAnswer !== ''
                                ? inspectedQuestion.studentAnswer
                                : 'Not Attempted (Skipped)'}
                            </span>
                          </div>
                          {inspectedQuestion.status !== 'correct' && (
                            <div className="p-3 bg-emerald-950/30 rounded-lg border border-emerald-700/40">
                              <span className="text-emerald-400/80 block text-[10px] uppercase font-bold">Correct Answer</span>
                              <span className="font-bold text-emerald-300">
                                {inspectedQuestion.correctAnswer !== null && inspectedQuestion.correctAnswer !== undefined && inspectedQuestion.correctAnswer !== ''
                                  ? inspectedQuestion.correctAnswer
                                  : '—'}
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Full Question Content */}
                        {inspectedQuestion.text && (
                          <div className="p-4 rounded-xl bg-slate-900/50 border border-slate-800/80 space-y-3">
                            <div className="text-sm text-slate-100 leading-relaxed font-medium">
                              <LatexRenderer text={inspectedQuestion.text} />
                            </div>
                            {inspectedQuestion.image_url && (
                              <img
                                loading="lazy"
                                decoding="async"
                                src={inspectedQuestion.image_url}
                                alt={`Question ${inspectedQuestion.qNum} diagram`}
                                className="max-h-60 rounded-lg border border-slate-800 object-contain bg-black/20 p-1"
                              />
                            )}
                            {inspectedQuestion.sub_text && (
                              <div className="text-xs text-slate-300 leading-relaxed">
                                <LatexRenderer text={inspectedQuestion.sub_text} />
                              </div>
                            )}

                            {Array.isArray(inspectedQuestion.options) && inspectedQuestion.options.length > 0 && (
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-2 border-t border-slate-800/70">
                                {inspectedQuestion.options.map((opt, optIdx) => {
                                  const optLetter = String.fromCharCode(65 + optIdx);
                                  const isObj = typeof opt === 'object' && opt !== null;
                                  const optText = isObj ? (opt.text || '') : String(opt || '');
                                  const optImg = isObj ? opt.image_url : null;

                                  const normStudent = inspectedQuestion.studentAnswer
                                    ? normalizeOptionLetter(inspectedQuestion.studentAnswer, 'MCQ')
                                    : '';
                                  const normCorrect = inspectedQuestion.correctAnswer
                                    ? normalizeOptionLetter(inspectedQuestion.correctAnswer, 'MCQ')
                                    : '';

                                  const isStudentChoice = normStudent === optLetter;
                                  const isCorrectOpt = normCorrect === optLetter;

                                  let optCardStyle = 'bg-slate-950/60 border-slate-800 text-slate-300';
                                  if (isCorrectOpt && (inspectedQuestion.status !== 'correct' || isStudentChoice)) {
                                    optCardStyle = 'bg-emerald-950/40 border-emerald-500/60 text-emerald-100';
                                  } else if (isStudentChoice && inspectedQuestion.status === 'wrong') {
                                    optCardStyle = 'bg-rose-950/40 border-rose-500/60 text-rose-100';
                                  }

                                  return (
                                    <div key={optIdx} className={`p-3 rounded-lg border text-xs flex flex-col gap-1.5 ${optCardStyle}`}>
                                      <div className="flex items-start justify-between gap-2">
                                        <div className="flex items-start gap-2">
                                          <span className="font-mono font-bold shrink-0">({optLetter})</span>
                                          <span><LatexRenderer text={optText} /></span>
                                        </div>
                                        <div className="flex items-center gap-1 shrink-0">
                                          {isStudentChoice && (
                                            <span className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold uppercase ${inspectedQuestion.status === 'correct'
                                                ? 'bg-emerald-500/20 text-emerald-300'
                                                : 'bg-rose-500/20 text-rose-300'
                                              }`}>
                                              Student
                                            </span>
                                          )}
                                          {isCorrectOpt && inspectedQuestion.status !== 'correct' && (
                                            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold uppercase bg-emerald-500/20 text-emerald-300">
                                              Correct
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                      {optImg && (
                                        <img src={optImg} alt={`Option ${optLetter}`} className="max-h-28 object-contain rounded ml-5 border border-slate-800" />
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="p-12 text-center text-slate-500 bg-[#060913]/60 border border-slate-900/60 rounded-2xl">
                  No submissions found for this exam yet.
                </div>
              )}

              {/* Subject-Wise Ranked Analysis Table */}
              {renderSubjectWiseBreakdownTable()}
            </div>
          )}

          {/* ── Sub-View B: Exam Benchmark Overview ── */}
          {examViewMode === 'overview' && (
            <div className="space-y-8 animate-in fade-in duration-300">

              {/* Exam Overview KPIs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <div className="bg-[#060913]/60 border border-slate-900/60 p-5 rounded-2xl space-y-1">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">Total Attendees</span>
                  <h4 className="text-2xl font-black text-slate-100">{currentExam.totalSubmissions}</h4>
                  <p className="text-[10px] text-slate-500">Completed Papers</p>
                </div>

                <div className="bg-[#060913]/60 border border-slate-900/60 p-5 rounded-2xl space-y-1">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">Cutoff Clearance</span>
                  <h4 className="text-2xl font-black text-emerald-400">{currentExam.cutoffClearanceRate}</h4>
                  <p className="text-[10px] text-slate-500">Cutoff: {currentExam.cutoff} pts</p>
                </div>

                <div className="bg-[#060913]/60 border border-slate-900/60 p-5 rounded-2xl space-y-1">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">Exam Highest</span>
                  <h4 className="text-2xl font-black text-cyan-400">{currentExam.highestScore} pts</h4>
                  <p className="text-[10px] text-slate-500">Max: {currentExam.maxScore} pts</p>
                </div>

                <div className="bg-[#060913]/60 border border-slate-900/60 p-5 rounded-2xl space-y-1">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">Average Score</span>
                  <h4 className="text-2xl font-black text-slate-100">{currentExam.avgScore} pts</h4>
                  <p className="text-[10px] text-slate-500">Mean Score</p>
                </div>

                <div className="bg-[#060913]/60 border border-slate-900/60 p-5 rounded-2xl space-y-1">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">Median Score</span>
                  <h4 className="text-2xl font-black text-slate-100">{currentExam.medianScore} pts</h4>
                  <p className="text-[10px] text-slate-500">50th Percentile</p>
                </div>
              </div>

              {/* Score Distribution Bell Curve */}
              <div className="bg-[#060913]/60 border border-slate-900/60 p-6 md:p-8 rounded-2xl shadow-xl space-y-5">
                <h4 className="font-headline font-bold text-base text-slate-200 flex items-center gap-2 border-b border-slate-900/60 pb-3">
                  <span className="material-symbols-outlined text-primary text-lg">bar_chart</span>
                  Score Distribution Across Mark Brackets
                </h4>

                <div className="space-y-3">
                  {currentExam.scoreDistribution.map((b, idx) => (
                    <div key={idx} className="space-y-1">
                      <div className="flex justify-between text-xs font-mono">
                        <span className="text-slate-300 font-bold">{b.range}</span>
                        <span className="text-slate-400">{b.count} Students ({Math.round((b.count / currentExam.totalSubmissions) * 100)}%)</span>
                      </div>
                      <div className="h-3 bg-slate-950 rounded-full overflow-hidden border border-slate-800/60">
                        <div
                          className={`h-full ${b.color} rounded-full transition-all duration-700`}
                          style={{ width: `${(b.count / currentExam.totalSubmissions) * 100}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Attendees List Table */}
              <div className="bg-[#060913]/60 border border-slate-900/60 rounded-2xl overflow-hidden shadow-xl">
                <div
                  onClick={() => setShowExamAttendees(prev => !prev)}
                  className="p-6 border-b border-slate-900/60 flex justify-between items-center flex-wrap gap-4 cursor-pointer hover:bg-slate-900/20 transition-colors"
                >
                  <div>
                    <h3 className="font-headline font-bold text-lg text-slate-100 flex items-center gap-2">
                      <span className="material-symbols-outlined text-primary">format_list_numbered</span>
                      Submitted Attendees Rank List ({examAttendees.length})
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Click any attendee to immediately inspect their question-by-question matrix and timing analysis.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setShowExamAttendees(prev => !prev); }}
                    className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 text-xs font-bold flex items-center gap-1 cursor-pointer transition-all"
                  >
                    <span>{showExamAttendees ? 'Collapse' : 'Expand'}</span>
                    <span className={`material-symbols-outlined text-base transition-transform duration-150 ${showExamAttendees ? 'rotate-180' : ''}`}>
                      expand_more
                    </span>
                  </button>
                </div>

                {showExamAttendees && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-900/80 bg-slate-950/40 text-[10px] font-mono uppercase tracking-wider text-slate-400">
                          <th className="p-4">Rank</th>
                          <th className="p-4">Roll No</th>
                          <th className="p-4">Student Name</th>
                          <th className="p-4">Score</th>
                          <th className="p-4">Accuracy</th>
                          <th className="p-4">Time Taken</th>
                          <th className="p-4">Percentile</th>
                          <th className="p-4">Proctor</th>
                          <th className="p-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-900/60 text-xs text-slate-300">
                        {examAttendees.map((a) => (
                          <tr
                            key={a.id}
                            onClick={() => {
                              setSelectedExamStudentId(a.id);
                              setExamViewMode('individual');
                            }}
                            className="hover:bg-slate-900/40 transition-colors cursor-pointer group"
                          >
                            <td className="p-4 font-headline font-black text-cyan-400">#{a.rank}</td>
                            <td className="p-4 font-mono font-bold text-slate-400">{a.rollNo}</td>
                            <td className="p-4 font-bold text-slate-100 group-hover:text-primary transition-colors">
                              {a.name}
                            </td>
                            <td className="p-4 font-mono font-bold text-slate-200">
                              {a.score} <span className="text-slate-500 font-normal">/ {currentExam.maxScore}</span>
                            </td>
                            <td className="p-4 font-mono font-bold text-emerald-400">{a.accuracy}%</td>
                            <td className="p-4 font-mono text-slate-400">{a.timeTaken}</td>
                            <td className="p-4 font-mono text-cyan-300 font-bold">{a.percentile}</td>
                            <td className="p-4">
                              <span className="px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-800/40 text-emerald-400 text-[10px] font-bold uppercase">
                                {a.proctorStatus}
                              </span>
                            </td>
                            <td className="p-4 text-right">
                              <button className="px-3 py-1 bg-primary/20 hover:bg-primary text-cyan-300 hover:text-white rounded-lg text-xs font-bold transition-colors cursor-pointer border border-primary/30">
                                View Analysis
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Subject-Wise Ranked Analysis Table */}
              {renderSubjectWiseBreakdownTable()}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
