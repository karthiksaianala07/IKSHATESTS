import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import axios from 'axios';
import { API_URL } from '../config/api';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.mjs?url';
import LatexRenderer from '../components/LatexRenderView';
import { supabase } from '../config/supabase';
import { NCERT_CHAPTERS, NCERT_SUBTOPICS, getSubtopics } from '../config/ncertChapters';
import SmartMathInput from '../components/MathTextEditor';
import { normalizeOptionLetter } from '../utils/answerEvaluation';
import { normalizePastedMath } from '../utils/mathPasteNormalizer';
import { classifyQuestionLocally } from '../utils/questionClassifier';
import ImageUploadDropZone from '../components/ImageUploadDropZone';
import CollapsibleSolutionEditor from '../components/CollapsibleSolutionEditor';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;


export default function AddTestPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const resumeTestId = searchParams.get('testId');
  const isContinuingTest = Boolean(resumeTestId);
  const { user } = useAuth();

  const [resumedTestInfo, setResumedTestInfo] = useState(null);

  const manualTextRef = useRef(null);
  const manualSubTextRef = useRef(null);
  const manualSolutionRef = useRef(null);
  const manualOptionRefs = useRef([]);
  const reviewTextRefs = useRef(new Map());
  const reviewSubTextRefs = useRef(new Map());
  const reviewSolutionRefs = useRef(new Map());

  const [activeManualField, setActiveManualField] = useState('text');
  const [activeManualOptionIndex, setActiveManualOptionIndex] = useState(0);

  // Form state
  const [newTest, setNewTest] = useState({ title: '', category: 'jee-full', duration_minutes: 180, scheduled_at: '' });
  const [examType, setExamType] = useState('jee');
  const [sectionType, setSectionType] = useState('full');
  const [testSubject, setTestSubject] = useState('Physics');
  const [testStatus, setTestStatus] = useState('draft'); // 'draft' (staged for proofreading) | 'published'
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');

  // Source toggle
  const [sourceMode, setSourceMode] = useState('database'); // 'database' | 'pdf' | 'manual'

  // Manual input state
  const [manualQuestion, setManualQuestion] = useState({
    subject: 'Physics',
    chapter: 'Physical World',
    subtopic: '',
    level: 'Medium',
    exam_pattern: 'JEE Main',
    question_pattern: 'MCQ',
    type: 'MCQ',
    text: '',
    correct_answer: '',
    options: [
      { text: '', image_url: '' },
      { text: '', image_url: '' },
      { text: '', image_url: '' },
      { text: '', image_url: '' }
    ],
    image_url: '',
    sub_text: '',
    explanation: ''
  });

  // Auto-Classification state (Layer 1 client-side primary = 0 tokens; Layer 2 Gemini AI = on-demand only)
  const [autoClassifyEnabled, setAutoClassifyEnabled] = useState(true);
  const [classifySource, setClassifySource] = useState(null); // 'local' | 'ai' | null
  const [isAiClassifying, setIsAiClassifying] = useState(false);
  const [manualOverrides, setManualOverrides] = useState({ chapter: false, subtopic: false, level: false });

  // Layer 1: Automatic instant client-side classification on question text/subject/exam_pattern change
  useEffect(() => {
    if (!autoClassifyEnabled) return;
    const rawText = `${manualQuestion.text || ''} ${manualQuestion.sub_text || ''}`.trim();
    if (rawText.length < 12) return;

    const timer = setTimeout(() => {
      const result = classifyQuestionLocally({
        subject: manualQuestion.subject,
        examPattern: manualQuestion.exam_pattern || 'JEE Main',
        questionPattern: manualQuestion.question_pattern || manualQuestion.type || 'MCQ',
        text: manualQuestion.text,
        subText: manualQuestion.sub_text,
        options: manualQuestion.options
      });

      setManualQuestion(prev => {
        const nextChapter = manualOverrides.chapter ? prev.chapter : (result.chapter || prev.chapter);
        const validSubs = getSubtopics(prev.subject, nextChapter);
        let nextSubtopic = prev.subtopic;
        if (!manualOverrides.subtopic) {
          if (manualOverrides.chapter) {
            nextSubtopic = validSubs.includes(prev.subtopic) ? prev.subtopic : (validSubs[0] || '');
          } else {
            nextSubtopic = result.subtopic || '';
          }
        }
        const nextLevel = manualOverrides.level ? prev.level : (result.level || prev.level);

        return {
          ...prev,
          chapter: nextChapter,
          subtopic: nextSubtopic,
          level: nextLevel
        };
      });
      setClassifySource('local');
    }, 350);

    return () => clearTimeout(timer);
  }, [
    autoClassifyEnabled,
    manualQuestion.text,
    manualQuestion.sub_text,
    manualQuestion.subject,
    manualQuestion.exam_pattern,
    manualQuestion.question_pattern,
    manualQuestion.options,
    manualOverrides.chapter,
    manualOverrides.subtopic,
    manualOverrides.level
  ]);

  const handleForceLocalClassify = () => {
    const result = classifyQuestionLocally({
      subject: manualQuestion.subject,
      examPattern: manualQuestion.exam_pattern || 'JEE Main',
      questionPattern: manualQuestion.question_pattern || manualQuestion.type || 'MCQ',
      text: manualQuestion.text,
      subText: manualQuestion.sub_text,
      options: manualQuestion.options
    });
    setManualOverrides({ chapter: false, subtopic: false, level: false });
    setManualQuestion(prev => ({
      ...prev,
      chapter: result.chapter || prev.chapter,
      subtopic: result.subtopic || '',
      level: result.level || prev.level
    }));
    setClassifySource('local');
  };

  const handleAiClassify = async () => {
    if (!manualQuestion.text?.trim() && !manualQuestion.image_url) {
      alert('Please enter question text or attach a question image first.');
      return;
    }
    setIsAiClassifying(true);
    try {
      const allowedChapters = NCERT_CHAPTERS[manualQuestion.subject] || [];
      const allowedSubtopicsMap = NCERT_SUBTOPICS[manualQuestion.subject] || {};
      const res = await axios.post(`${API_URL}/api/admin/classify-question`, {
        subject: manualQuestion.subject,
        examPattern: manualQuestion.exam_pattern || 'JEE Main',
        questionPattern: manualQuestion.question_pattern || manualQuestion.type || 'MCQ',
        text: manualQuestion.text,
        subText: manualQuestion.sub_text,
        options: manualQuestion.options,
        imageUrl: manualQuestion.image_url,
        allowedChapters,
        allowedSubtopicsMap
      });
      if (res.data?.success) {
        setManualOverrides({ chapter: false, subtopic: false, level: false });
        setManualQuestion(prev => ({
          ...prev,
          chapter: res.data.chapter || prev.chapter,
          subtopic: res.data.subtopic ?? prev.subtopic,
          level: res.data.level || prev.level
        }));
        setClassifySource('ai');
      }
    } catch (err) {
      console.warn('[AI_CLASSIFY_WARN]', err.message);
      handleForceLocalClassify();
    } finally {
      setIsAiClassifying(false);
    }
  };
  const [manualUploading, setManualUploading] = useState(false);
  const [manualOptUploading, setManualOptUploading] = useState(null);

  // Question picker state (Database)
  const [availableQuestions, setAvailableQuestions] = useState([]);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [selectedQuestions, setSelectedQuestions] = useState([]);
  const [reviewMode, setReviewMode] = useState(false);
  const [questionSearch, setQuestionSearch] = useState('');
  const [selectedSubjectFilter, setSelectedSubjectFilter] = useState('All');
  const [selectedChapterFilter, setSelectedChapterFilter] = useState('All');
  const [selectedSubtopicFilter, setSelectedSubtopicFilter] = useState('All');
  const [selectedLevelFilter, setSelectedLevelFilter] = useState('All');
  const [selectedExamPatternFilter, setSelectedExamPatternFilter] = useState('All');
  const [selectedQuestionPatternFilter, setSelectedQuestionPatternFilter] = useState('All');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalQuestionsCount, setTotalQuestionsCount] = useState(0);

  // PDF Extraction state
  const [pdfFile, setPdfFile] = useState(null);
  const [extracting, setExtracting] = useState(false);
  const [extractedQuestions, setExtractedQuestions] = useState([]);
  const [extractImgUploading, setExtractImgUploading] = useState(null);
  const [extractOptUploading, setExtractOptUploading] = useState(null);
  const [activeExtractedOption, setActiveExtractedOption] = useState({ qIdx: 0, oIdx: 0 });
  const extractedOptionRefs = useRef(new Map());
  const fileInputRef = useRef(null);

  useEffect(() => {
    if (sourceMode === 'database') fetchQuestions();
  }, [page, questionSearch, selectedSubjectFilter, selectedChapterFilter, selectedSubtopicFilter, selectedLevelFilter, selectedExamPatternFilter, selectedQuestionPatternFilter, sourceMode]);

  const fetchQuestions = async () => {
    setLoadingQuestions(true);
    try {
      const subtopicQuery = selectedSubtopicFilter !== 'All' ? `&subtopic=${encodeURIComponent(selectedSubtopicFilter)}` : '';
      const levelQuery = selectedLevelFilter !== 'All' ? `&level=${encodeURIComponent(selectedLevelFilter)}` : '';
      const examPatternQuery = selectedExamPatternFilter !== 'All' ? `&exam_pattern=${encodeURIComponent(selectedExamPatternFilter)}` : '';
      const questionPatternQuery = selectedQuestionPatternFilter !== 'All' ? `&question_pattern=${encodeURIComponent(selectedQuestionPatternFilter)}` : '';
      const res = await axios.get(
        `${API_URL}/api/admin/questions?paginate=true&page=${page}&limit=10&search=${encodeURIComponent(questionSearch)}&subject=${encodeURIComponent(selectedSubjectFilter)}&chapter=${encodeURIComponent(selectedChapterFilter)}${subtopicQuery}${levelQuery}${examPatternQuery}${questionPatternQuery}`
      );
      if (res.data) {
        setAvailableQuestions(res.data.questions || []);
        setTotalPages(res.data.totalPages || 1);
        setTotalQuestionsCount(res.data.total || 0);
      }
    } catch (err) {
      console.error('Failed to load questions', err);
    } finally {
      setLoadingQuestions(false);
    }
  };

  const handleToggleQuestion = (q) => {
    const exists = selectedQuestions.some(s => s.id === q.id);
    setSelectedQuestions(exists
      ? selectedQuestions.filter(s => s.id !== q.id)
      : [...selectedQuestions, q]
    );
  };

  const handleSelectAllFiltered = () => {
    const pageIds = availableQuestions.map(q => q.id);
    const selectedIds = selectedQuestions.map(q => q.id);
    const allSelected = pageIds.every(id => selectedIds.includes(id));
    if (allSelected) {
      setSelectedQuestions(selectedQuestions.filter(q => !pageIds.includes(q.id)));
    } else {
      const next = [...selectedQuestions];
      availableQuestions.forEach(q => {
        if (!next.some(s => s.id === q.id)) next.push(q);
      });
      setSelectedQuestions(next);
    }
  };

  const handleSearchChange = (val) => { setQuestionSearch(val); setPage(1); };
  const handleSubjectChange = (val) => { setSelectedSubjectFilter(val); setSelectedChapterFilter('All'); setSelectedSubtopicFilter('All'); setPage(1); };

  const handlePdfUpload = (e) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      const ext = file.name.split('.').pop().toLowerCase();
      
      if (ext === 'pmd' || ext === 'p65' || ext === 'pm6') {
        alert("Adobe PageMaker (.pmd) files are a proprietary, legacy format and cannot be parsed directly. Please print/export your PageMaker document to PDF and upload the PDF instead.");
        e.target.value = null;
        return;
      }
      
      if (ext === 'doc') {
        alert("Legacy Word (.doc) files are not directly supported. Please open the file in Microsoft Word, save it as a modern Word Document (.docx) or PDF, and upload that file.");
        e.target.value = null;
        return;
      }
      
      if (ext !== 'pdf' && ext !== 'docx') {
        alert("Unsupported file format. Please upload a PDF (.pdf) or Word Document (.docx).");
        e.target.value = null;
        return;
      }
      
      setPdfFile(file);
    }
  };

  const handleExtractDocument = async () => {
    if (!pdfFile) return;
    setExtracting(true);
    setError(null);
    try {
      const ext = pdfFile.name.split('.').pop().toLowerCase();
      if (ext === 'pdf') {
        const arrayBuffer = await pdfFile.arrayBuffer();
        const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
        const pdf = await loadingTask.promise;
        
        const images = [];
        const pageCanvases = [];
        const numPages = pdf.numPages;
        
        for (let i = 1; i <= numPages; i++) {
          const page = await pdf.getPage(i);
          const scale = 1.5; // Use 1.5 scale for higher quality cropping
          const viewport = page.getViewport({ scale });
          
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d');
          canvas.height = viewport.height;
          canvas.width = viewport.width;
          
          const renderContext = {
            canvasContext: context,
            viewport: viewport
          };
          await page.render(renderContext).promise;
          
          pageCanvases.push(canvas);
          const base64Image = canvas.toDataURL('image/jpeg', 0.75);
          const cleanBase64 = base64Image.split(',')[1];
          images.push(cleanBase64);
        }
        
        const res = await axios.post(`${API_URL}/api/admin/extract-pdf`, { images }, {
          headers: { 'Content-Type': 'application/json' }
        });
        
        if (res.data && res.data.questions) {
          const rawQuestions = res.data.questions;
          const cleaned = [];
          
          for (let qIdx = 0; qIdx < rawQuestions.length; qIdx++) {
            const q = rawQuestions[qIdx];
            let finalImageUrl = q.image_url || null;
            
            // Check for diagram bounding box in any standard key/format
            let rawBox = q.diagram_bbox || q.bbox || q.diagramBbox || q.diagram_box || q.image_bbox;
            if (rawBox) {
              let ymin, xmin, ymax, xmax;
              if (Array.isArray(rawBox) && rawBox.length === 4) {
                [ymin, xmin, ymax, xmax] = rawBox.map(Number);
              } else if (typeof rawBox === 'object') {
                ymin = Number(rawBox.ymin ?? rawBox.top ?? rawBox.y1 ?? rawBox.y);
                xmin = Number(rawBox.xmin ?? rawBox.left ?? rawBox.x1 ?? rawBox.x);
                ymax = Number(rawBox.ymax ?? rawBox.bottom ?? rawBox.y2 ?? (rawBox.y + (rawBox.height || 0)));
                xmax = Number(rawBox.xmax ?? rawBox.right ?? rawBox.x2 ?? (rawBox.x + (rawBox.width || 0)));
              }

              if (!isNaN(ymin) && !isNaN(xmin) && !isNaN(ymax) && !isNaN(xmax) && ymax > ymin && xmax > xmin) {
                // If coordinates were returned on a 0-1 float scale, normalize to 1000
                const isZeroToOne = ymax <= 1.05 && xmax <= 1.05;
                const factor = isZeroToOne ? 1.0 : 1000.0;

                const pageIdx = (q.page_index !== undefined && pageCanvases[q.page_index]) ? q.page_index : 0;
                const srcCanvas = pageCanvases[pageIdx];
                if (srcCanvas) {
                  try {
                    const x = Math.max(0, (xmin / factor) * srcCanvas.width);
                    const y = Math.max(0, (ymin / factor) * srcCanvas.height);
                    const w = Math.min(srcCanvas.width - x, ((xmax - xmin) / factor) * srcCanvas.width);
                    const h = Math.min(srcCanvas.height - y, ((ymax - ymin) / factor) * srcCanvas.height);

                    if (w > 10 && h > 10) {
                      const cropCanvas = document.createElement('canvas');
                      const cropCtx = cropCanvas.getContext('2d');
                      
                      cropCanvas.width = Math.round(w);
                      cropCanvas.height = Math.round(h);
                      
                      cropCtx.drawImage(srcCanvas, x, y, w, h, 0, 0, cropCanvas.width, cropCanvas.height);
                      
                      // Immediately generate data URL as guaranteed fallback
                      const dataUrl = cropCanvas.toDataURL('image/png');
                      finalImageUrl = dataUrl;

                      // Upload via backend server with service role
                      try {
                        const uploadRes = await axios.post(`${API_URL}/api/admin/upload-image`, {
                          base64Data: dataUrl,
                          filename: `extracted_${Date.now()}_q${qIdx}.png`
                        });
                        if (uploadRes.data?.publicUrl) {
                          finalImageUrl = uploadRes.data.publicUrl;
                          console.log(`[AddTestPage] Successfully uploaded diagram for Q${qIdx + 1}:`, finalImageUrl);
                        }
                      } catch (upErr) {
                        console.warn(`[AddTestPage] Backend upload failed for Q${qIdx + 1}, using dataUrl fallback:`, upErr.message);
                      }
                    }
                  } catch (cropErr) {
                    console.error(`[AddTestPage] Failed to crop diagram for question ${qIdx + 1}:`, cropErr);
                  }
                }
              }
            }
            
            let cleanedOptions = q.options;
            if (cleanedOptions && Array.isArray(cleanedOptions)) {
              cleanedOptions = cleanedOptions.map(opt => {
                if (typeof opt === 'string') {
                  return opt.replace(/^(?:\(?[1-4a-dA-D]\)\s*|(?:\(?[1-4a-dA-D]\)?\.\s+))/, '');
                }
                return opt;
              });
            }
            
            const rawType = q.question_pattern || q.type || 'MCQ';
            const isMCQ = (rawType.toUpperCase() !== 'INTEGER' && rawType.toUpperCase() !== 'NUMERICAL');
            cleaned.push({
              ...q,
              level: ['Easy', 'Medium', 'Hard'].includes(q.level) ? q.level : 'Medium',
              exam_pattern: ['JEE Main', 'JEE Advanced', 'NEET'].includes(q.exam_pattern) ? q.exam_pattern : 'JEE Main',
              question_pattern: isMCQ ? 'MCQ' : 'NUMERICAL',
              type: isMCQ ? 'MCQ' : 'NUMERICAL',
              text: normalizePastedMath(q.text || '', '', { mode: 'rich' }),
              sub_text: q.sub_text ? normalizePastedMath(q.sub_text, '', { mode: 'rich' }) : null,
              explanation: q.explanation ? normalizePastedMath(q.explanation, '', { mode: 'rich' }) : null,
              correct_answer: isMCQ ? normalizeOptionLetter(q.correct_answer) : q.correct_answer,
              options: cleanedOptions.map(opt => normalizePastedMath(opt || '', '', { mode: 'rich' })),
              image_url: finalImageUrl
            });
          }
          
          setExtractedQuestions(cleaned);
        }
      } else if (ext === 'docx') {
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (e) => resolve(e.target.result.split(',')[1]);
          reader.onerror = (err) => reject(err);
          reader.readAsDataURL(pdfFile);
        });
        
        const res = await axios.post(`${API_URL}/api/admin/extract-docx`, { docx: base64 }, {
          headers: { 'Content-Type': 'application/json' }
        });
        
        if (res.data && res.data.questions) {
          const rawQuestions = res.data.questions;
          const cleaned = rawQuestions.map(q => {
            let cleanedOptions = q.options;
            if (cleanedOptions && Array.isArray(cleanedOptions)) {
              cleanedOptions = cleanedOptions.map(opt => {
                if (typeof opt === 'string') {
                  return opt.replace(/^(?:\(?[1-4a-dA-D]\)\s*|(?:\(?[1-4a-dA-D]\)?\.\s+))/, '');
                }
                return opt;
              });
            }
            const rawType = q.question_pattern || q.type || 'MCQ';
            const isMCQ = (rawType.toUpperCase() !== 'INTEGER' && rawType.toUpperCase() !== 'NUMERICAL');
            return {
              ...q,
              level: ['Easy', 'Medium', 'Hard'].includes(q.level) ? q.level : 'Medium',
              exam_pattern: ['JEE Main', 'JEE Advanced', 'NEET'].includes(q.exam_pattern) ? q.exam_pattern : 'JEE Main',
              question_pattern: isMCQ ? 'MCQ' : 'NUMERICAL',
              type: isMCQ ? 'MCQ' : 'NUMERICAL',
              text: normalizePastedMath(q.text || '', '', { mode: 'rich' }),
              sub_text: q.sub_text ? normalizePastedMath(q.sub_text, '', { mode: 'rich' }) : null,
              explanation: q.explanation ? normalizePastedMath(q.explanation, '', { mode: 'rich' }) : null,
              correct_answer: isMCQ ? normalizeOptionLetter(q.correct_answer) : q.correct_answer,
              options: cleanedOptions.map(opt => normalizePastedMath(opt || '', '', { mode: 'rich' }))
            };
          });
          setExtractedQuestions(cleaned);
        }
      }
    } catch (err) {
      console.error('Document extraction failed:', err);
      setError(err.response?.data?.error || err.message || 'Failed to extract document');
    } finally {
      setExtracting(false);
    }
  };

  const removeExtractedQuestion = (index) => {
    const next = [...extractedQuestions];
    next.splice(index, 1);
    setExtractedQuestions(next);
  };

  const updateExtractedQuestion = (index, field, value) => {
    const next = [...extractedQuestions];
    let val = value;
    if (field === 'correct_answer' && next[index]?.type !== 'NUMERICAL' && next[index]?.type !== 'INTEGER') {
      val = normalizeOptionLetter(value);
    }
    next[index] = { ...next[index], [field]: val };
    setExtractedQuestions(next);
  };

  const updateExtractedOption = (qIndex, oIndex, value) => {
    const next = [...extractedQuestions];
    next[qIndex].options[oIndex] = value;
    setExtractedQuestions(next);
  };

  const handleManualImageUpload = async (e, type = 'main', optIndex = null) => {
    const file = e.target.files[0];
    if (!file) return;

    if (type === 'main') setManualUploading(true);
    else setManualOptUploading(optIndex);

    try {
      let publicUrl = null;

      // 1. Try uploading via backend server using service role (bypasses RLS)
      try {
        const formData = new FormData();
        formData.append('file', file);
        const res = await axios.post(`${API_URL}/api/admin/upload-image`, formData, {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
        if (res.data?.publicUrl) {
          publicUrl = res.data.publicUrl;
        }
      } catch (backendErr) {
        console.warn("Backend image upload route failed, attempting direct Supabase fallback:", backendErr.message);
      }

      // 2. Fallback to client-side Supabase storage if backend is unavailable
      if (!publicUrl) {
        const fileExt = file.name.split('.').pop();
        const fileName = `${Date.now()}_${Math.random().toString(36).substring(2, 9)}.${fileExt}`;
        const filePath = `questions/${fileName}`;

        let { error: uploadError } = await supabase.storage
          .from('question-assets')
          .upload(filePath, file);

        if (uploadError) throw uploadError;

        const { data } = supabase.storage
          .from('question-assets')
          .getPublicUrl(filePath);

        publicUrl = data?.publicUrl;
      }

      if (!publicUrl) {
        throw new Error("Unable to obtain public URL for uploaded image.");
      }

      if (type === 'main') {
        setManualQuestion(prev => ({ ...prev, image_url: publicUrl }));
      } else {
        const newOpts = [...manualQuestion.options];
        newOpts[optIndex] = { ...newOpts[optIndex], image_url: publicUrl };
        setManualQuestion(prev => ({ ...prev, options: newOpts }));
      }
    } catch (error) {
      alert('Error uploading image: ' + error.message);
    } finally {
      setManualUploading(false);
      setManualOptUploading(null);
    }
  };

  const handleExtractedImageUpload = async (e, qIndex, type = 'main', optIndex = null) => {
    const file = e.target.files[0];
    if (!file) return;

    if (type === 'main') setExtractImgUploading(qIndex);
    else setExtractOptUploading(`${qIndex}-${optIndex}`);

    try {
      let publicUrl = null;
      try {
        const formData = new FormData();
        formData.append('file', file);
        const res = await axios.post(`${API_URL}/api/admin/upload-image`, formData, {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
        if (res.data?.publicUrl) publicUrl = res.data.publicUrl;
      } catch (err) {
        console.warn("Backend upload failed, attempting direct Supabase fallback:", err.message);
      }

      if (!publicUrl) {
        const fileExt = file.name.split('.').pop();
        const fileName = `${Date.now()}_${Math.random().toString(36).substring(2, 9)}.${fileExt}`;
        const filePath = `questions/${fileName}`;
        const { error: upErr } = await supabase.storage.from('question-assets').upload(filePath, file);
        if (upErr) throw upErr;
        const { data } = supabase.storage.from('question-assets').getPublicUrl(filePath);
        publicUrl = data?.publicUrl;
      }

      if (!publicUrl) throw new Error("Could not obtain URL for uploaded image.");

      const next = [...extractedQuestions];
      if (type === 'main') {
        next[qIndex] = { ...next[qIndex], image_url: publicUrl };
      } else {
        const currentOpts = [...(next[qIndex].options || ['', '', '', ''])];
        const currentOpt = currentOpts[optIndex];
        if (typeof currentOpt === 'object' && currentOpt !== null) {
          currentOpts[optIndex] = { ...currentOpt, image_url: publicUrl };
        } else {
          currentOpts[optIndex] = { text: String(currentOpt || ''), image_url: publicUrl };
        }
        next[qIndex] = { ...next[qIndex], options: currentOpts };
      }
      setExtractedQuestions(next);
    } catch (err) {
      alert("Error uploading image: " + err.message);
    } finally {
      setExtractImgUploading(null);
      setExtractOptUploading(null);
    }
  };

  const handleAddManualQuestion = (e) => {
    e.preventDefault();
    if (!manualQuestion.text.trim()) {
      alert("Question text is required.");
      return;
    }
    
    // JS-side validation of correct answer
    if (manualQuestion.correct_answer === undefined || manualQuestion.correct_answer === null || manualQuestion.correct_answer.toString().trim() === '') {
      alert("Correct answer is required.");
      return;
    }

    if (manualQuestion.type === 'MCQ') {
      // Validate that all MCQ options have either text or image
      const missingOption = manualQuestion.options.some((opt) => !opt.text.trim() && !opt.image_url);
      if (missingOption) {
        alert("All 4 MCQ options must have either text or an image.");
        return;
      }
    }
    
    const rawType = manualQuestion.question_pattern || manualQuestion.type || 'MCQ';
    const isMCQ = rawType === 'MCQ';
    const newQ = {
      subject: manualQuestion.subject,
      chapter: manualQuestion.chapter || null,
      subtopic: manualQuestion.subtopic || null,
      level: manualQuestion.level || 'Medium',
      exam_pattern: manualQuestion.exam_pattern || 'JEE Main',
      question_pattern: isMCQ ? 'MCQ' : 'NUMERICAL',
      type: isMCQ ? 'MCQ' : 'NUMERICAL',
      text: normalizePastedMath(manualQuestion.text || '', '', { mode: 'rich' }),
      correct_answer: isMCQ ? normalizeOptionLetter(manualQuestion.correct_answer) : manualQuestion.correct_answer,
      image_url: manualQuestion.image_url || null,
      sub_text: manualQuestion.sub_text ? normalizePastedMath(manualQuestion.sub_text, '', { mode: 'rich' }) : null,
      explanation: manualQuestion.explanation ? normalizePastedMath(manualQuestion.explanation, '', { mode: 'rich' }) : null,
      options: isMCQ
        ? manualQuestion.options.map(opt => {
            const optText = normalizePastedMath(opt.text || '', '', { mode: 'rich' });
            if (opt.image_url) {
              return { text: optText, image_url: opt.image_url };
            }
            return optText;
          })
        : []
    };
    
    setExtractedQuestions(prev => [...prev, newQ]);
    
    // Reset form while keeping current subject & type selection
    setManualQuestion({
      subject: manualQuestion.subject,
      chapter: manualQuestion.chapter,
      subtopic: manualQuestion.subtopic || '',
      level: manualQuestion.level || 'Medium',
      exam_pattern: manualQuestion.exam_pattern || 'JEE Main',
      question_pattern: manualQuestion.question_pattern || manualQuestion.type || 'MCQ',
      type: manualQuestion.question_pattern || manualQuestion.type || 'MCQ',
      text: '',
      correct_answer: '',
      options: [
        { text: '', image_url: '' },
        { text: '', image_url: '' },
        { text: '', image_url: '' },
        { text: '', image_url: '' }
      ],
      image_url: '',
      sub_text: '',
      explanation: ''
    });
    setManualOverrides({ chapter: false, subtopic: false, level: false });
    setClassifySource(null);
  };

  const isSubjectWiseTest = sectionType === 'chapter';
  const subjectOptionsForExam = examType === 'neet'
    ? ['Physics', 'Chemistry', 'Biology']
    : ['Physics', 'Chemistry', 'Mathematics'];

  useEffect(() => {
    if (sectionType !== 'chapter') return;
    if (!subjectOptionsForExam.includes(testSubject)) {
      setTestSubject(subjectOptionsForExam[0]);
      return;
    }
    if (selectedSubjectFilter !== testSubject) {
      setSelectedSubjectFilter(testSubject);
      setSelectedChapterFilter('All');
      setSelectedSubtopicFilter('All');
      setPage(1);
    }
    if (manualQuestion.subject !== testSubject) {
      const defChapter = NCERT_CHAPTERS[testSubject] ? NCERT_CHAPTERS[testSubject][0] : '';
      setManualQuestion(prev => ({
        ...prev,
        subject: testSubject,
        chapter: defChapter,
        subtopic: ''
      }));
    }
  }, [sectionType, examType, testSubject]);

  useEffect(() => {
    if (!resumeTestId) return;
    let active = true;
    (async () => {
      try {
        const res = await axios.get(`${API_URL}/api/admin/tests/${resumeTestId}/full`);
        const t = res.data?.test || res.data;
        const qs = res.data?.questions || t?.questions || [];
        if (active && t) {
          const cleanCat = (t.category || '').replace('__draft', '').replace('__closed', '');
          const lowerCat = cleanCat.toLowerCase();
          const detectedExam = lowerCat.includes('neet') ? 'neet' : 'jee';
          const detectedSection = lowerCat.includes('chapter') ? 'chapter' : (lowerCat.includes('pyq') ? 'pyq' : 'full');

          setExamType(detectedExam);
          setSectionType(detectedSection);
          if (t.subject) setTestSubject(t.subject);

          setResumedTestInfo({
            id: t.id || resumeTestId,
            title: t.title || 'Staged Test',
            category: cleanCat,
            subject: t.subject || null,
            existingCount: qs.length
          });
          setNewTest(prev => ({
            ...prev,
            title: t.title || prev.title,
            category: cleanCat || prev.category,
            duration_minutes: t.duration_minutes || prev.duration_minutes
          }));
        }
      } catch (err) {
        console.warn('[RESUME_TEST_LOAD_WARN]', err.message);
      }
    })();
    return () => { active = false; };
  }, [resumeTestId]);

  const handleSubmit = async (e, forceStatus = null) => {
    if (e && e.preventDefault) e.preventDefault();
    setAdding(true);
    setError(null);
    const chosenStatus = forceStatus || testStatus || 'draft';
    try {
      const formattedNewQuestions = extractedQuestions.map(q => {
        const rawQType = q.question_pattern || q.type || 'MCQ';
        const isMCQ = (rawQType.toUpperCase() !== 'INTEGER' && rawQType.toUpperCase() !== 'NUMERICAL');
        return {
          ...q,
          exam_pattern: q.exam_pattern || 'JEE Main',
          question_pattern: isMCQ ? 'MCQ' : 'NUMERICAL',
          type: isMCQ ? 'MCQ' : 'NUMERICAL',
          correct_answer: isMCQ ? normalizeOptionLetter(q.correct_answer) : q.correct_answer
        };
      });

      // Enforce single-subject rule for Subject-wise Tests
      if (isSubjectWiseTest && testSubject) {
        const expected = testSubject.trim().toLowerCase();
        const badSelected = selectedQuestions.find(q => (q.subject || '').trim().toLowerCase() !== expected);
        if (badSelected) {
          setError(`Subject-wise test is locked to "${testSubject}". Remove the "${badSelected.subject || 'Unspecified'}" question from your selection.`);
          setAdding(false);
          return;
        }
        const badNew = formattedNewQuestions.find(q => (q.subject || '').trim().toLowerCase() !== expected);
        if (badNew) {
          setError(`Subject-wise test is locked to "${testSubject}". Found an extracted/manual question for "${badNew.subject || 'Unspecified'}".`);
          setAdding(false);
          return;
        }
      }

      if (isContinuingTest) {
        await axios.post(`${API_URL}/api/admin/tests/${resumeTestId}/questions`, {
          questionIds: selectedQuestions.map(q => q.id),
          newQuestions: formattedNewQuestions
        });
        setSuccess(true);
        setSuccessMessage('Questions added to test! Returning to Proofreading Console…');
        setTimeout(() => {
          navigate(`/admin/test-paper/${resumeTestId}`);
        }, 900);
        return;
      }

      // Convert the local datetime string to ISO 8601 with timezone offset
      const scheduledAtISO = newTest.scheduled_at
        ? new Date(newTest.scheduled_at).toISOString()
        : null;
      const res = await axios.post(`${API_URL}/api/admin/tests`, {
        ...newTest,
        subject: isSubjectWiseTest ? testSubject : null,
        status: chosenStatus,
        scheduled_at: scheduledAtISO,
        created_by: user?.id,
        questionIds: selectedQuestions.map(q => q.id),
        newQuestions: formattedNewQuestions
      });

      const createdTest = res.data?.result;
      const createdTestId = createdTest?.id;
      setSuccess(true);

      if (chosenStatus === 'draft') {
        setSuccessMessage('Test staged successfully as a Draft! Opening Proofreading Console…');
        setTimeout(() => {
          if (createdTestId) {
            navigate(`/admin/test-paper/${createdTestId}`);
          } else {
            navigate('/admin');
          }
        }, 1200);
      } else {
        setSuccessMessage('Test published directly and is now live for students! Redirecting…');
        setTimeout(() => navigate('/admin'), 1500);
      }
    } catch (err) {
      console.error('Create test error:', err);
      setError(err.response?.data?.error || err.message || 'Failed to create test');
    } finally {
      setAdding(false);
    }
  };

  const selectedQuestionIds = selectedQuestions.map(q => q.id);
  const displayedQuestions = reviewMode
    ? selectedQuestions.filter(q => {
        const matchSub = selectedSubjectFilter === 'All' || q.subject?.toLowerCase() === selectedSubjectFilter.toLowerCase();
        const matchCh = selectedChapterFilter === 'All' || q.chapter?.toLowerCase() === selectedChapterFilter.toLowerCase();
        const matchSubtopic = selectedSubtopicFilter === 'All' || q.subtopic?.toLowerCase() === selectedSubtopicFilter.toLowerCase();
        const matchLevel = selectedLevelFilter === 'All' || (q.level || 'Medium').toLowerCase() === selectedLevelFilter.toLowerCase();
        const matchExamPattern = selectedExamPatternFilter === 'All' || (q.exam_pattern || 'JEE Main').toLowerCase() === selectedExamPatternFilter.toLowerCase();
        const matchQuestionPattern = selectedQuestionPatternFilter === 'All' || (q.question_pattern || q.type || 'MCQ').toLowerCase() === selectedQuestionPatternFilter.toLowerCase();
        const matchSearch = q.text?.toLowerCase().includes(questionSearch.toLowerCase()) || q.subject?.toLowerCase().includes(questionSearch.toLowerCase());
        return matchSub && matchCh && matchSubtopic && matchLevel && matchExamPattern && matchQuestionPattern && matchSearch;
      })
    : availableQuestions;

  const totalSelectedCount = selectedQuestions.length + extractedQuestions.length;

  return (
    <div className="min-h-screen bg-transparent animate-in fade-in duration-300">
      <div className="sticky top-16 z-40 bg-[#001f54]/95 backdrop-blur-xl border-b border-[#034078]/40 px-6 md:px-12 py-4 flex items-center gap-4 shadow-2xl">
        <button
          onClick={() => navigate('/admin')}
          className="p-2.5 rounded-xl bg-[#034078]/50 hover:bg-[#034078] text-[#fefcfb] border border-[#034078]/50 transition-all active:scale-95 cursor-pointer flex items-center justify-center"
        >
          <span className="material-symbols-outlined text-sm">arrow_back_ios_new</span>
        </button>
        <div className="flex-1">
          <h1 className="text-2xl font-black text-white font-headline">Add New Test</h1>
          <p className="text-xs text-[#fefcfb]/70 font-medium">Fill in the details, pick questions, and stage for proofreading before publishing.</p>
        </div>
        {totalSelectedCount > 0 && (
          <span className="px-3 py-1.5 bg-[#1282a2]/20 text-[#1282a2] text-xs font-black rounded-full border border-[#1282a2]/30">
            {totalSelectedCount} question{totalSelectedCount !== 1 ? 's' : ''} staged
          </span>
        )}
      </div>

      <div className="max-w-5xl mx-auto px-4 md:px-8 py-10">
        {success && (
          <div className="mb-6 p-5 bg-emerald-950/40 border border-emerald-500/40 text-emerald-300 rounded-2xl font-bold text-sm flex items-center gap-3 animate-in zoom-in-95">
            <span className="material-symbols-outlined text-emerald-400">check_circle</span>
            {successMessage || 'Test saved successfully!'}
          </div>
        )}

        {error && (
          <div className="mb-6 p-5 bg-red-950/40 border border-red-500/40 text-red-300 rounded-2xl font-bold text-sm flex items-center gap-3 animate-in zoom-in-95">
            <span className="material-symbols-outlined text-red-400">error</span>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-8">

          {isContinuingTest ? (
            <section className="bg-cyan-950/30 border border-[#1282a2]/50 rounded-2xl p-6 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-2.5 py-0.5 rounded bg-[#1282a2]/20 border border-[#1282a2]/40 text-cyan-300 text-[10px] font-mono font-bold uppercase tracking-wider">
                    Continuing Test Preparation
                  </span>
                  {resumedTestInfo && (
                    <span className="px-2.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 text-[10px] font-mono">
                      Currently {resumedTestInfo.existingCount} Qs in paper
                    </span>
                  )}
                </div>
                <h2 className="text-lg font-black text-white font-headline">
                  {resumedTestInfo?.title || newTest.title || 'Staged Test'}
                </h2>
                <p className="text-xs text-slate-400">
                  Add more questions from Question Bank, PDF Extraction, or Manual Entry below, then append them directly to this paper.
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate(`/admin/test-paper/${resumeTestId}`)}
                className="px-4 py-2.5 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <span className="material-symbols-outlined text-sm">arrow_back</span>
                <span>Back to Proofreader</span>
              </button>
            </section>
          ) : (
          /* ── Card 1: Test Identity ── */
          <section className="bg-[#060913]/70 border border-[#034078]/40 rounded-2xl p-6 md:p-8 shadow-xl space-y-6">
            <h2 className="text-lg font-black text-white font-headline flex items-center gap-2">
              <span className="material-symbols-outlined text-[#1282a2]">edit_note</span>
              Test Identity
            </h2>

            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase text-[#fefcfb]/70">Test Title</label>
              <input
                type="text"
                className="w-full p-3 rounded-xl border border-[#034078]/60 bg-[#001f54]/50 text-white placeholder-[#fefcfb]/30 text-sm font-medium focus:outline-none focus:border-[#1282a2] transition-colors"
                placeholder="e.g. JEE Full Mock Paper — April 2026"
                value={newTest.title}
                onChange={e => setNewTest({ ...newTest, title: e.target.value })}
                required
              />
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold uppercase text-[#fefcfb]/70 flex items-center gap-1.5">
                <span className="material-symbols-outlined text-sm">school</span>
                Exam Type
              </label>
              <div className="grid grid-cols-2 gap-4">
                {[
                  { id: 'jee',  label: 'JEE',  sub: 'IIT JEE Mains & Advanced', color: 'border-red-500/70 bg-red-950/40 text-red-300 shadow-md shadow-red-950/40',    dot: 'bg-red-500' },
                  { id: 'neet', label: 'NEET', sub: 'NEET UG Medical Entrance',  color: 'border-[#1282a2] bg-[#1282a2]/20 text-[#1282a2] shadow-md shadow-[#1282a2]/20', dot: 'bg-[#1282a2]' },
                ].map(exam => (
                  <button
                    key={exam.id}
                    type="button"
                    onClick={() => {
                      setExamType(exam.id);
                      setNewTest(prev => ({ ...prev, category: `${exam.id}-${sectionType}` }));
                    }}
                    className={`flex items-center gap-4 p-4 rounded-xl border-2 transition-all cursor-pointer text-left ${
                      examType === exam.id ? `${exam.color}` : 'border-[#034078]/40 bg-[#001f54]/40 hover:border-[#1282a2]/40 text-[#fefcfb]/70'
                    }`}
                  >
                    <div className={`w-4 h-4 rounded-full flex-shrink-0 ${examType === exam.id ? exam.dot : 'bg-[#034078]'}`} />
                    <div className="flex-1">
                      <span className="font-black text-base block">{exam.label}</span>
                      <span className="text-[11px] font-medium opacity-70">{exam.sub}</span>
                    </div>
                    {examType === exam.id && <span className="material-symbols-outlined text-lg">check_circle</span>}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-2">
                <label className="text-xs font-bold uppercase text-[#fefcfb]/70 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-sm">layers</span>
                  Section
                </label>
                <div className="flex flex-col gap-2">
                  {[
                    { id: 'full',    label: 'Full-Length Mocks',    icon: 'assignment' },
                    { id: 'pyq',     label: 'Previous Year Papers', icon: 'history_edu' },
                    { id: 'chapter', label: 'Subject-wise Tests',   icon: examType === 'neet' ? 'biotech' : 'category' },
                  ].map(sec => (
                    <button
                      key={sec.id}
                      type="button"
                      onClick={() => {
                        setSectionType(sec.id);
                        setNewTest(prev => ({ ...prev, category: `${examType}-${sec.id}` }));
                      }}
                      className={`flex items-center gap-3 px-4 py-3.5 rounded-xl border-2 transition-all cursor-pointer text-left ${
                        sectionType === sec.id
                          ? 'border-[#1282a2] bg-[#1282a2]/15 text-[#1282a2] shadow-sm'
                          : 'border-[#034078]/40 bg-[#001f54]/40 hover:border-[#1282a2]/40 text-[#fefcfb]/70'
                      }`}
                    >
                      <span className={`material-symbols-outlined text-xl ${sectionType === sec.id ? 'text-[#1282a2]' : 'text-[#fefcfb]/60'}`}>{sec.icon}</span>
                      <span className="font-bold text-sm">{sec.label}</span>
                      {sectionType === sec.id && <span className="material-symbols-outlined text-sm ml-auto text-[#1282a2]">check_circle</span>}
                    </button>
                  ))}
                </div>

                {sectionType === 'chapter' && (
                  <div className="pt-2 space-y-2 animate-in fade-in duration-200">
                    <label className="text-xs font-bold uppercase text-[#fefcfb]/70 flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-sm text-[#1282a2]">menu_book</span>
                      Select Subject
                      <span className="ml-1 px-2 py-0.5 bg-[#1282a2]/20 text-[#81c3d7] border border-[#1282a2]/40 text-[9px] font-black rounded uppercase tracking-wide">
                        Required
                      </span>
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      {subjectOptionsForExam.map(subj => (
                        <button
                          key={subj}
                          type="button"
                          onClick={() => setTestSubject(subj)}
                          className={`px-3 py-2.5 rounded-xl border-2 text-xs font-bold transition-all cursor-pointer ${
                            testSubject === subj
                              ? 'border-[#1282a2] bg-[#1282a2]/20 text-white shadow-sm'
                              : 'border-[#034078]/40 bg-[#001f54]/40 text-[#fefcfb]/70 hover:border-[#1282a2]/40'
                          }`}
                        >
                          {subj}
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-cyan-300/80 font-medium">
                      Only <strong>{testSubject}</strong> questions will be allowed in this test.
                    </p>
                  </div>
                )}
              </div>

              <div className="space-y-4">
                <div className="space-y-2">
                  <label className="text-xs font-bold uppercase text-[#fefcfb]/70 flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-sm">schedule</span>
                    Duration (Minutes)
                  </label>
                  <input
                    type="number"
                    className="w-full p-3 rounded-xl border border-[#034078]/60 bg-[#001f54]/50 text-white placeholder-[#fefcfb]/30 text-sm font-medium focus:outline-none focus:border-[#1282a2] transition-colors"
                    value={newTest.duration_minutes}
                    onChange={e => setNewTest({ ...newTest, duration_minutes: e.target.value })}
                    required
                    min="1"
                  />
                  <p className="text-xs text-[#fefcfb]/50 font-medium">Hint: JEE = 180 mins · NEET = 180 mins</p>
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-bold uppercase text-[#fefcfb]/70 flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-sm">event</span>
                    Schedule Date &amp; Time
                    <span className="ml-1 px-2 py-0.5 bg-amber-950/60 text-amber-300 border border-amber-800/40 text-[9px] font-black rounded uppercase tracking-wide">Optional</span>
                  </label>
                  <input
                    type="datetime-local"
                    className="w-full p-3 rounded-xl border border-[#034078]/60 bg-[#001f54]/50 text-white placeholder-[#fefcfb]/30 text-sm font-medium focus:outline-none focus:border-[#1282a2] transition-colors [color-scheme:dark]"
                    value={newTest.scheduled_at}
                    onChange={e => setNewTest({ ...newTest, scheduled_at: e.target.value })}
                  />
                  <p className="text-xs text-[#fefcfb]/50 font-medium">
                    If set, students cannot start this exam until this exact date &amp; time.
                    Leave blank to make the exam immediately available.
                  </p>
                </div>

                <div className="p-4 bg-[#001f54]/60 border border-[#034078]/40 rounded-xl">
                  <p className="text-[10px] text-[#1282a2] font-black uppercase tracking-widest mb-3">Live Preview</p>
                  <div className="flex items-center gap-2 flex-wrap mb-2">
                    <span className={`px-2.5 py-1 rounded-full text-[11px] font-black border uppercase ${
                      examType === 'jee' ? 'bg-red-950/60 text-red-300 border-red-800/60' : 'bg-[#034078]/60 text-[#1282a2] border-[#1282a2]/40'
                    }`}>{examType.toUpperCase()}</span>
                    <span className="material-symbols-outlined text-sm text-[#fefcfb]/50">arrow_forward</span>
                    <span className="px-2.5 py-1 rounded-full text-[11px] font-black border bg-[#001f54] text-[#fefcfb]/80 border-[#034078]/60 uppercase">
                      {sectionType === 'full' ? 'Full Mock' : sectionType === 'pyq' ? 'PYQ' : `Subject-wise · ${testSubject}`}
                    </span>
                  </div>
                  <p className="text-xs font-bold text-white truncate">{newTest.title || <span className="text-[#fefcfb]/40 italic font-normal">Test title will appear here</span>}</p>
                  <p className="text-[10px] text-[#fefcfb]/60 mt-1">{newTest.duration_minutes} mins · {totalSelectedCount} questions staged</p>
                </div>
              </div>
            </div>
          </section>
          )}

          {/* ── Card 2: Question Sources ── */}
          <section className="bg-[#060913]/70 border border-[#034078]/40 rounded-2xl p-6 md:p-8 shadow-xl space-y-6">
            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4 border-b border-[#034078]/30 pb-4">
              <h2 className="text-lg font-black text-white font-headline flex items-center gap-2">
                <span className="material-symbols-outlined text-[#1282a2]">library_books</span>
                Question Source
              </h2>
              <div className="flex bg-[#001f54]/60 p-1.5 rounded-xl border border-[#034078]/40 flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setSourceMode('database')}
                  className={`px-4 py-2 text-sm font-bold rounded-lg transition-all cursor-pointer ${sourceMode === 'database' ? 'bg-[#1282a2] text-[#0a1128] shadow-md' : 'text-[#fefcfb]/70 hover:text-white hover:bg-[#034078]/40'}`}
                >
                  From Database
                </button>
                <button
                  type="button"
                  onClick={() => setSourceMode('pdf')}
                  className={`px-4 py-2 text-sm font-bold rounded-lg transition-all flex items-center gap-2 cursor-pointer ${sourceMode === 'pdf' ? 'bg-[#1282a2] text-[#0a1128] shadow-md' : 'text-[#fefcfb]/70 hover:text-white hover:bg-[#034078]/40'}`}
                >
                  <span className="material-symbols-outlined text-[18px]">auto_awesome</span>
                  AI Document Scan
                </button>
                <button
                  type="button"
                  onClick={() => setSourceMode('manual')}
                  className={`px-4 py-2 text-sm font-bold rounded-lg transition-all flex items-center gap-2 cursor-pointer ${sourceMode === 'manual' ? 'bg-[#1282a2] text-[#0a1128] shadow-md' : 'text-[#fefcfb]/70 hover:text-white hover:bg-[#034078]/40'}`}
                >
                  <span className="material-symbols-outlined text-[18px]">edit_square</span>
                  Add Manually
                </button>
              </div>
            </div>

            {/* ── Content Routing ── */}
            {sourceMode === 'database' && (
              <div className="space-y-5 animate-in fade-in duration-300">
                <div className="flex justify-between items-center flex-wrap gap-3">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setReviewMode(!reviewMode)}
                      className={`px-4 py-2 text-xs font-bold rounded-full transition-all border flex items-center gap-1.5 cursor-pointer ${
                        reviewMode
                          ? 'bg-[#1282a2]/20 border-[#1282a2] text-[#1282a2]'
                          : 'bg-[#001f54]/50 border-[#034078]/60 text-[#fefcfb]/80 hover:border-[#1282a2]/50'
                      }`}
                    >
                      <span className="material-symbols-outlined text-sm" style={{ fontVariationSettings: "'FILL' 1" }}>
                        {reviewMode ? 'visibility' : 'visibility_off'}
                      </span>
                      {reviewMode ? 'Reviewing Selected' : 'Review Selected Only'}
                    </button>
                    {!reviewMode && (
                      <button
                        type="button"
                        onClick={handleSelectAllFiltered}
                        className="text-xs font-bold text-[#1282a2] hover:underline cursor-pointer"
                      >
                        Select / Clear Page
                      </button>
                    )}
                  </div>
                </div>

                <div className="bg-[#001f54]/40 p-4 rounded-2xl border border-[#034078]/40 shadow-sm space-y-3.5">
                  {/* Search Bar */}
                  <div className="relative w-full">
                    <span className="material-symbols-outlined absolute left-3.5 top-1/2 -translate-y-1/2 text-[#fefcfb]/40 text-lg">search</span>
                    <input
                      type="text"
                      placeholder="Search question text..."
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-[#034078]/60 bg-[#001f54]/70 text-white placeholder-[#fefcfb]/30 text-xs font-medium focus:outline-none focus:border-[#1282a2] transition-colors"
                      value={questionSearch}
                      onChange={e => handleSearchChange(e.target.value)}
                    />
                  </div>

                  {/* Filter Controls Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 w-full">
                    {/* Subject Dropdown */}
                    <div className="flex flex-col gap-1 min-w-0">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-[#fefcfb]/60 truncate flex items-center gap-1">
                        <span>Subject</span>
                        {isSubjectWiseTest && <span className="text-cyan-400">(Locked)</span>}
                      </label>
                      <select
                        value={isSubjectWiseTest ? testSubject : selectedSubjectFilter}
                        disabled={isSubjectWiseTest}
                        onChange={e => handleSubjectChange(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-[#034078]/60 bg-[#001f54] text-white text-xs font-bold focus:outline-none focus:border-[#1282a2] transition-colors cursor-pointer truncate disabled:opacity-70 disabled:cursor-not-allowed"
                      >
                        <option value="All">All Subjects</option>
                        <option value="Physics">Physics</option>
                        <option value="Chemistry">Chemistry</option>
                        <option value="Mathematics">Mathematics</option>
                        <option value="Biology">Biology</option>
                      </select>
                    </div>

                    {/* Chapter Dropdown */}
                    <div className="flex flex-col gap-1 min-w-0">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-[#fefcfb]/60 truncate">Chapter</label>
                      <select
                        value={selectedChapterFilter}
                        onChange={e => {
                          setSelectedChapterFilter(e.target.value);
                          setSelectedSubtopicFilter('All');
                          setPage(1);
                        }}
                        disabled={selectedSubjectFilter === 'All'}
                        className="w-full px-3 py-2 rounded-xl border border-[#034078]/60 bg-[#001f54] text-white text-xs font-bold focus:outline-none focus:border-[#1282a2] transition-colors disabled:opacity-40 disabled:bg-[#001f54]/30 cursor-pointer truncate"
                      >
                        <option value="All">All Chapters</option>
                        {selectedSubjectFilter !== 'All' && (NCERT_CHAPTERS[selectedSubjectFilter] || []).map(ch => (
                          <option key={ch} value={ch}>{ch}</option>
                        ))}
                      </select>
                    </div>

                    {/* Sub-topic Dropdown */}
                    <div className="flex flex-col gap-1 min-w-0">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-[#fefcfb]/60 truncate">Sub-topic</label>
                      <select
                        value={selectedSubtopicFilter}
                        onChange={e => {
                          setSelectedSubtopicFilter(e.target.value);
                          setPage(1);
                        }}
                        disabled={selectedSubjectFilter === 'All'}
                        className="w-full px-3 py-2 rounded-xl border border-[#034078]/60 bg-[#001f54] text-white text-xs font-bold focus:outline-none focus:border-[#1282a2] transition-colors disabled:opacity-40 disabled:bg-[#001f54]/30 cursor-pointer truncate"
                      >
                        <option value="All">All Sub-topics</option>
                        {selectedSubjectFilter !== 'All' && getSubtopics(selectedSubjectFilter, selectedChapterFilter !== 'All' ? selectedChapterFilter : null).map(st => (
                          <option key={st} value={st}>{st}</option>
                        ))}
                      </select>
                    </div>

                    {/* Level Dropdown */}
                    <div className="flex flex-col gap-1 min-w-0">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-[#fefcfb]/60 truncate">Level</label>
                      <select
                        value={selectedLevelFilter}
                        onChange={e => {
                          setSelectedLevelFilter(e.target.value);
                          setPage(1);
                        }}
                        className="w-full px-3 py-2 rounded-xl border border-[#034078]/60 bg-[#001f54] text-white text-xs font-bold focus:outline-none focus:border-[#1282a2] transition-colors cursor-pointer truncate"
                      >
                        <option value="All">All Levels</option>
                        <option value="Easy">Easy</option>
                        <option value="Medium">Medium</option>
                        <option value="Hard">Hard</option>
                      </select>
                    </div>

                    {/* Exam Pattern Dropdown */}
                    <div className="flex flex-col gap-1 min-w-0">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-[#fefcfb]/60 truncate">Exam Pattern</label>
                      <select
                        value={selectedExamPatternFilter}
                        onChange={e => {
                          setSelectedExamPatternFilter(e.target.value);
                          setPage(1);
                        }}
                        className="w-full px-3 py-2 rounded-xl border border-[#034078]/60 bg-[#001f54] text-white text-xs font-bold focus:outline-none focus:border-[#1282a2] transition-colors cursor-pointer truncate"
                      >
                        <option value="All">All Exam Patterns</option>
                        <option value="JEE Main">JEE Main</option>
                        <option value="JEE Advanced">JEE Advanced</option>
                        <option value="NEET">NEET</option>
                      </select>
                    </div>

                    {/* Question Pattern Dropdown */}
                    <div className="flex flex-col gap-1 min-w-0">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-[#fefcfb]/60 truncate">Pattern</label>
                      <select
                        value={selectedQuestionPatternFilter}
                        onChange={e => {
                          setSelectedQuestionPatternFilter(e.target.value);
                          setPage(1);
                        }}
                        className="w-full px-3 py-2 rounded-xl border border-[#034078]/60 bg-[#001f54] text-white text-xs font-bold focus:outline-none focus:border-[#1282a2] transition-colors cursor-pointer truncate"
                      >
                        <option value="All">All Patterns</option>
                        <option value="MCQ">MCQ</option>
                        <option value="NUMERICAL">NUMERICAL</option>
                      </select>
                    </div>
                  </div>
                </div>

                {!reviewMode && (
                  <div className="flex justify-between items-center bg-[#001f54]/40 px-4 py-2.5 rounded-xl border border-[#034078]/30 text-xs">
                    <button
                      type="button"
                      disabled={page === 1}
                      onClick={() => setPage(p => Math.max(1, p - 1))}
                      className="px-3 py-1.5 bg-[#001f54] hover:bg-[#034078] text-white border border-[#034078]/60 rounded-lg font-bold disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
                    >
                      ← Prev
                    </button>
                    <span className="text-[#fefcfb]/70 font-medium">
                      Page <strong className="text-white">{page}</strong> of <strong className="text-white">{totalPages}</strong>
                      <span className="text-[#fefcfb]/50 ml-2">({totalQuestionsCount} total)</span>
                    </span>
                    <button
                      type="button"
                      disabled={page === totalPages}
                      onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                      className="px-3 py-1.5 bg-[#001f54] hover:bg-[#034078] text-white border border-[#034078]/60 rounded-lg font-bold disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
                    >
                      Next →
                    </button>
                  </div>
                )}

                <div className="border border-[#034078]/40 rounded-xl bg-[#001f54]/30 overflow-hidden shadow-inner">
                  <div className="divide-y divide-[#034078]/30 max-h-[400px] overflow-y-auto">
                    {loadingQuestions && !reviewMode ? (
                      <div className="p-16 text-center text-xs text-[#fefcfb]/60 font-bold flex flex-col items-center gap-3">
                        <div className="w-7 h-7 border-2 border-t-[#1282a2] border-[#034078] rounded-full animate-spin" />
                        Fetching question registry…
                      </div>
                    ) : displayedQuestions.length > 0 ? (
                      displayedQuestions.map(q => {
                        const isSelected = selectedQuestionIds.includes(q.id);
                        const subjectColors = {
                          Physics: 'bg-blue-950/60 text-blue-300 border-blue-800/50',
                          Chemistry: 'bg-amber-950/60 text-amber-300 border-amber-800/50',
                          Mathematics: 'bg-red-950/60 text-red-300 border-red-800/50',
                          Biology: 'bg-emerald-950/60 text-emerald-300 border-emerald-800/50',
                        };
                        return (
                          <div
                            key={q.id}
                            onClick={() => handleToggleQuestion(q)}
                            className={`p-4 flex items-start gap-4 cursor-pointer transition-colors hover:bg-[#034078]/30 ${isSelected ? 'bg-[#1282a2]/15 border-l-2 border-l-[#1282a2]' : ''}`}
                          >
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => {}}
                              className="mt-1 rounded border-[#034078] bg-[#001f54] text-[#1282a2] focus:ring-[#1282a2] h-4 w-4 flex-shrink-0 cursor-pointer"
                            />
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                                <span className={`px-2 py-0.5 rounded text-[9px] uppercase font-black border ${subjectColors[q.subject] || 'bg-[#001f54] text-slate-300 border-[#034078]'}`}>
                                  {q.subject}
                                </span>
                                {q.chapter && (
                                  <span className="px-2 py-0.5 rounded text-[9px] font-black border bg-[#001f54]/60 text-slate-300 border-[#034078]/60">
                                    {q.chapter}
                                  </span>
                                )}
                                {q.subtopic && (
                                  <span className="px-2 py-0.5 rounded text-[9px] font-black border bg-[#1282a2]/20 text-[#1282a2] border-[#1282a2]/40">
                                    {q.subtopic}
                                  </span>
                                )}
                                {q.level && (
                                  <span className={`px-2 py-0.5 rounded text-[9px] font-black border ${
                                    q.level === 'Easy'
                                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                      : q.level === 'Hard'
                                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                                      : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                  }`}>
                                    {q.level}
                                  </span>
                                )}
                                {q.exam_pattern && (
                                  <span className="px-2 py-0.5 rounded text-[9px] font-black border bg-indigo-950/60 text-indigo-300 border-indigo-800/50">
                                    {q.exam_pattern}
                                  </span>
                                )}
                                <span className="px-2 py-0.5 bg-[#001f54] rounded text-[9px] uppercase font-black border border-[#034078]/50 text-[#fefcfb]/70">
                                  {q.question_pattern || q.type}
                                </span>
                                {q.explanation && (
                                  <span className="px-2 py-0.5 bg-emerald-950/60 rounded text-[9px] font-black border border-emerald-800/50 text-emerald-300 flex items-center gap-1">
                                    <span className="material-symbols-outlined text-[10px]">lightbulb</span>
                                    Solution
                                  </span>
                                )}
                              </div>
                              <div className="text-sm text-white font-medium line-clamp-2 leading-relaxed">
                                <LatexRenderer text={q.text} />
                              </div>
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      <div className="p-12 text-center text-sm text-[#fefcfb]/60 font-bold">
                        {reviewMode ? '✅ No selected questions match these filters.' : '🔍 No questions found.'}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {sourceMode === 'pdf' && (
              <div className="space-y-6 animate-in fade-in duration-300">
                <div className="bg-[#001f54]/30 border border-dashed border-[#1282a2]/40 rounded-xl p-8 text-center flex flex-col items-center gap-4">
                  <div className="w-16 h-16 bg-[#1282a2]/15 text-[#1282a2] border border-[#1282a2]/30 rounded-full flex items-center justify-center">
                    <span className="material-symbols-outlined text-3xl">upload_file</span>
                  </div>
                  <div>
                    <h3 className="font-bold text-white mb-1">Upload Test Document</h3>
                    <p className="text-xs text-[#fefcfb]/70 max-w-md">Gemini AI will scan the PDF or Word (.docx) document and instantly extract formatted questions, options, and answers.</p>
                  </div>
                  <input
                    type="file"
                    accept=".pdf,.docx,.doc,.pmd"
                    ref={fileInputRef}
                    onChange={handlePdfUpload}
                    className="hidden"
                  />
                  <div className="flex gap-3 mt-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-5 py-2.5 bg-[#001f54] hover:bg-[#034078] text-white border border-[#034078]/60 rounded-lg font-bold text-sm hover:border-[#1282a2] transition-colors cursor-pointer"
                    >
                      {pdfFile ? pdfFile.name : 'Choose File'}
                    </button>
                    {pdfFile && (
                      <button
                        type="button"
                        onClick={handleExtractDocument}
                        disabled={extracting}
                        className="px-5 py-2.5 bg-[#1282a2] hover:bg-[#159cc2] text-[#0a1128] rounded-lg font-bold text-sm flex items-center gap-2 transition-all disabled:opacity-50 cursor-pointer shadow-lg shadow-[#1282a2]/20"
                      >
                        {extracting ? (
                          <><div className="w-4 h-4 border-2 border-[#0a1128]/30 border-t-[#0a1128] rounded-full animate-spin"/> Processing...</>
                        ) : (
                          <><span className="material-symbols-outlined text-[18px]">auto_awesome</span> Extract Now</>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {sourceMode === 'manual' && (
              <div className="space-y-6 animate-in fade-in duration-300">
                <div className="bg-[#001f54]/30 p-6 rounded-xl border border-[#034078]/40 space-y-4 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3 className="text-md font-bold text-white flex items-center gap-2">
                      <span className="material-symbols-outlined text-[#1282a2]">edit_square</span>
                      Define Question
                    </h3>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setAutoClassifyEnabled(prev => !prev)}
                        className={`px-3 py-1.5 rounded-lg text-[11px] font-mono font-bold border transition-all cursor-pointer inline-flex items-center gap-1.5 ${
                          autoClassifyEnabled
                            ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-300'
                            : 'bg-slate-900 border-slate-700 text-slate-400'
                        }`}
                        title="Automatically detect Chapter, Sub-topic & Level locally as you type (0 AI tokens)"
                      >
                        <span className="material-symbols-outlined text-sm">bolt</span>
                        <span>Auto-Detect: {autoClassifyEnabled ? 'ON' : 'OFF'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleForceLocalClassify}
                        className="px-3 py-1.5 rounded-lg text-[11px] font-mono font-bold bg-[#001f54] hover:bg-[#034078] text-cyan-200 border border-[#1282a2]/50 cursor-pointer inline-flex items-center gap-1"
                        title="Re-run instant local syllabus detection (0 AI tokens)"
                      >
                        <span className="material-symbols-outlined text-sm">refresh</span>
                        <span>Re-Detect</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleAiClassify}
                        disabled={isAiClassifying}
                        className="px-3 py-1.5 rounded-lg text-[11px] font-mono font-bold bg-[#1282a2]/20 hover:bg-[#1282a2]/35 text-cyan-300 border border-[#1282a2]/60 cursor-pointer inline-flex items-center gap-1 disabled:opacity-50"
                        title="On-demand Gemini AI verification (useful for image-only or tricky questions)"
                      >
                        <span className={`material-symbols-outlined text-sm ${isAiClassifying ? 'animate-spin' : ''}`}>
                          {isAiClassifying ? 'progress_activity' : 'auto_awesome'}
                        </span>
                        <span>{isAiClassifying ? 'Analyzing...' : 'AI Detect'}</span>
                      </button>
                    </div>
                  </div>
                  
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4">
                    <div className="space-y-1">
                      <label className="text-xs font-bold uppercase text-[#fefcfb]/70 flex items-center gap-1">
                        <span>Subject</span>
                        {isSubjectWiseTest && <span className="text-[10px] text-cyan-400">(Locked)</span>}
                      </label>
                      <select 
                        className="w-full p-2.5 rounded-lg border border-[#034078]/60 bg-[#001f54] text-white text-sm font-bold focus:border-[#1282a2] focus:outline-none cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
                        value={isSubjectWiseTest ? testSubject : manualQuestion.subject}
                        disabled={isSubjectWiseTest}
                        onChange={e => {
                          const sub = e.target.value;
                          const defChapter = NCERT_CHAPTERS[sub] ? NCERT_CHAPTERS[sub][0] : '';
                          setManualOverrides({ chapter: false, subtopic: false, level: false });
                          setManualQuestion({
                            ...manualQuestion,
                            subject: sub,
                            chapter: defChapter,
                            subtopic: ''
                          });
                        }}
                      >
                        <option value="Physics">Physics</option>
                        <option value="Chemistry">Chemistry</option>
                        <option value="Mathematics">Mathematics</option>
                        <option value="Biology">Biology</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <label className="text-xs font-bold uppercase text-[#fefcfb]/70">Chapter</label>
                        {classifySource && !manualOverrides.chapter && (
                          <span className="px-1.5 py-0.5 rounded bg-cyan-950/70 border border-cyan-700/40 text-cyan-300 text-[9px] font-mono uppercase">
                            {classifySource === 'ai' ? 'AI' : 'Auto'}
                          </span>
                        )}
                      </div>
                      <select 
                        className="w-full p-2.5 rounded-lg border border-[#034078]/60 bg-[#001f54] text-white text-sm font-bold focus:border-[#1282a2] focus:outline-none cursor-pointer truncate"
                        value={manualQuestion.chapter}
                        onChange={e => {
                          setManualOverrides(prev => ({ ...prev, chapter: true, subtopic: false }));
                          setManualQuestion({...manualQuestion, chapter: e.target.value, subtopic: ''});
                        }}
                      >
                        {(NCERT_CHAPTERS[manualQuestion.subject] || []).map(ch => (
                          <option key={ch} value={ch}>{ch}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <label className="text-xs font-bold uppercase text-[#fefcfb]/70">Sub-topic</label>
                        {classifySource && !manualOverrides.subtopic && (
                          <span className="px-1.5 py-0.5 rounded bg-cyan-950/70 border border-cyan-700/40 text-cyan-300 text-[9px] font-mono uppercase">
                            {classifySource === 'ai' ? 'AI' : 'Auto'}
                          </span>
                        )}
                      </div>
                      <select 
                        className="w-full p-2.5 rounded-lg border border-[#034078]/60 bg-[#001f54] text-white text-sm font-bold focus:border-[#1282a2] focus:outline-none cursor-pointer truncate"
                        value={manualQuestion.subtopic || ''}
                        onChange={e => {
                          setManualOverrides(prev => ({ ...prev, subtopic: true }));
                          setManualQuestion({...manualQuestion, subtopic: e.target.value});
                        }}
                      >
                        <option value="">General / Comprehensive</option>
                        {getSubtopics(manualQuestion.subject, manualQuestion.chapter).map(st => (
                          <option key={st} value={st}>{st}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <label className="text-xs font-bold uppercase text-[#fefcfb]/70">Level</label>
                        {classifySource && !manualOverrides.level && (
                          <span className="px-1.5 py-0.5 rounded bg-cyan-950/70 border border-cyan-700/40 text-cyan-300 text-[9px] font-mono uppercase">
                            {classifySource === 'ai' ? 'AI' : 'Auto'}
                          </span>
                        )}
                      </div>
                      <select 
                        className="w-full p-2.5 rounded-lg border border-[#034078]/60 bg-[#001f54] text-white text-sm font-bold focus:border-[#1282a2] focus:outline-none cursor-pointer"
                        value={manualQuestion.level || 'Medium'}
                        onChange={e => {
                          setManualOverrides(prev => ({ ...prev, level: true }));
                          setManualQuestion({...manualQuestion, level: e.target.value});
                        }}
                      >
                        <option value="Easy">Easy</option>
                        <option value="Medium">Medium</option>
                        <option value="Hard">Hard</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-bold uppercase text-[#fefcfb]/70">Exam Pattern</label>
                      <select 
                        className="w-full p-2.5 rounded-lg border border-[#034078]/60 bg-[#001f54] text-white text-sm font-bold focus:border-[#1282a2] focus:outline-none cursor-pointer"
                        value={manualQuestion.exam_pattern || 'JEE Main'}
                        onChange={e => setManualQuestion({...manualQuestion, exam_pattern: e.target.value})}
                      >
                        <option value="JEE Main">JEE Main</option>
                        <option value="JEE Advanced">JEE Advanced</option>
                        <option value="NEET">NEET</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-bold uppercase text-[#fefcfb]/70">Question Pattern</label>
                      <select 
                        className="w-full p-2.5 rounded-lg border border-[#034078]/60 bg-[#001f54] text-white text-sm font-bold focus:border-[#1282a2] focus:outline-none cursor-pointer"
                        value={manualQuestion.question_pattern || manualQuestion.type}
                        onChange={e => {
                          const val = e.target.value;
                          setManualQuestion({
                            ...manualQuestion, 
                            question_pattern: val,
                            type: val,
                            correct_answer: ''
                          });
                        }}
                      >
                        <option value="MCQ">MCQ (Multiple Choice)</option>
                        <option value="NUMERICAL">NUMERICAL (Integer/Decimal)</option>
                      </select>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <SmartMathInput
                      mode="rich"
                      label="Question Text (Smart Ribbon & Math Toolbar)"
                      placeholder="e.g. Find the value of the integral below..."
                      value={manualQuestion.text}
                      onChange={(val) => setManualQuestion({ ...manualQuestion, text: val })}
                      minHeight="90px"
                    />
                    {manualQuestion.text && (
                      <div className="mt-2 p-3 bg-[#001f54]/60 rounded-lg border border-[#034078]/40">
                        <p className="text-[10px] uppercase font-bold text-[#1282a2] mb-1">Live Math Preview:</p>
                        <div className="text-sm text-white leading-relaxed">
                          <LatexRenderer text={manualQuestion.text} />
                        </div>
                      </div>
                    )}
                  </div>

                  <ImageUploadDropZone
                    label="Main Image Asset (Optional)"
                    imageUrl={manualQuestion.image_url}
                    onImageChange={(url) => setManualQuestion(prev => ({ ...prev, image_url: url || '' }))}
                  />

                  <div className="space-y-2">
                    <SmartMathInput
                      mode="rich"
                      label="Text Below Image (Optional, Smart Math Ribbon)"
                      placeholder="e.g. Find the value of current in the circuit shown above."
                      value={manualQuestion.sub_text || ''}
                      onChange={(val) => setManualQuestion({ ...manualQuestion, sub_text: val })}
                      minHeight="70px"
                    />
                    {manualQuestion.sub_text && (
                      <div className="mt-2 p-3 bg-[#001f54]/60 rounded-lg border border-[#034078]/40">
                        <p className="text-[10px] uppercase font-bold text-[#1282a2] mb-1">Live Math Preview:</p>
                        <div className="text-sm text-white leading-relaxed">
                          <LatexRenderer text={manualQuestion.sub_text} />
                        </div>
                      </div>
                    )}
                  </div>

                  {manualQuestion.type === 'MCQ' && (
                    <div className="space-y-3">
                      <label className="text-xs font-bold uppercase text-[#fefcfb]/70 flex items-center justify-between">
                        <span>MCQ Options (Docked Math Ribbon on Focus)</span>
                        <span className="text-[10px] text-[#1282a2] font-normal">Click an option to type or insert math templates</span>
                      </label>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {manualQuestion.options.map((opt, i) => (
                          <div key={i} className="flex gap-2 items-center">
                            <span className="w-5 text-xs font-bold text-[#1282a2] text-center">
                              {String.fromCharCode(65 + i)}.
                            </span>
                            <div className="flex-1">
                              <SmartMathInput
                                mode="option"
                                placeholder={`Option ${String.fromCharCode(65 + i)} value...`}
                                value={opt.text}
                                onChange={(val) => {
                                  const newOpts = [...manualQuestion.options];
                                  newOpts[i] = { ...newOpts[i], text: val };
                                  setManualQuestion({ ...manualQuestion, options: newOpts });
                                }}
                                minHeight="42px"
                              />
                            </div>
                            <ImageUploadDropZone
                              variant="option"
                              imageUrl={opt.image_url}
                              onImageChange={(url) => {
                                const newOpts = [...manualQuestion.options];
                                newOpts[i] = { ...newOpts[i], image_url: url || '' };
                                setManualQuestion(prev => ({ ...prev, options: newOpts }));
                              }}
                            />
                          </div>
                        ))}
                      </div>

                      {/* Live Preview for Options */}
                      {manualQuestion.options.some(o => o.text) && (
                        <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 p-2 bg-[#001f54]/60 rounded-lg border border-[#034078]/40">
                          {manualQuestion.options.map((opt, oIndex) => (
                            <div key={oIndex} className="text-xs text-white flex items-start gap-1">
                              <span className="font-bold text-[#1282a2] mr-1">{String.fromCharCode(65 + oIndex)}.</span>
                              <LatexRenderer text={opt.text} />
                              {opt.image_url && <span className="text-[10px] text-[#1282a2] ml-1">(Image attached)</span>}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="space-y-1">
                    <label className="text-xs font-bold uppercase text-[#fefcfb]/70">Correct Answer</label>
                    {manualQuestion.type === 'MCQ' ? (
                      <select 
                        className="w-full p-2.5 rounded-lg border border-[#034078]/60 bg-[#001f54] text-white text-sm font-bold focus:border-[#1282a2] focus:outline-none cursor-pointer"
                        value={manualQuestion.correct_answer}
                        onChange={e => setManualQuestion({...manualQuestion, correct_answer: e.target.value})}
                      >
                        <option value="">Select Correct Option</option>
                        <option value="A">Option A</option>
                        <option value="B">Option B</option>
                        <option value="C">Option C</option>
                        <option value="D">Option D</option>
                      </select>
                    ) : (
                      <input 
                        type="text"
                        placeholder="e.g. 18.5"
                        className="w-full p-2.5 rounded-lg border border-[#034078]/60 bg-[#001f54]/70 text-white placeholder-[#fefcfb]/30 text-sm font-medium focus:border-[#1282a2] focus:outline-none"
                        value={manualQuestion.correct_answer}
                        onChange={e => setManualQuestion({...manualQuestion, correct_answer: e.target.value})}
                      />
                    )}
                  </div>

                  {/* Solution / Explanation Field (Collapsible: Text, Image, or Both) */}
                  <CollapsibleSolutionEditor
                    value={manualQuestion.explanation || ''}
                    onChange={(val) => setManualQuestion({ ...manualQuestion, explanation: val })}
                    placeholder="e.g. Detailed formula breakdown..."
                    minHeight="80px"
                  />

                  <button 
                    type="button" 
                    onClick={handleAddManualQuestion}
                    disabled={manualUploading || !manualQuestion.text.trim() || (manualQuestion.type === 'MCQ' && !manualQuestion.correct_answer)}
                    className="w-full py-3 bg-[#1282a2] hover:bg-[#159cc2] text-[#0a1128] font-black rounded-xl shadow-lg transition-all disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer uppercase tracking-wider text-xs"
                  >
                    <span className="material-symbols-outlined">library_add</span>
                    Stage Question to Test
                  </button>
                </div>
              </div>
            )}

            {/* ── Staged/Extracted Questions Review list ── */}
            {(sourceMode === 'pdf' || sourceMode === 'manual') && extractedQuestions.length > 0 && (
              <div className="space-y-4 pt-6 border-t border-[#034078]/30">
                <h3 className="text-md font-bold text-white flex items-center gap-2">
                  <span className="material-symbols-outlined text-emerald-400">check_circle</span>
                  Staged Questions ({extractedQuestions.length})
                </h3>
                <p className="text-xs text-[#fefcfb]/70">Review the questions below. You can make manual corrections before publishing. These will be added directly to the database.</p>
                
                <div className="space-y-4 max-h-[500px] overflow-y-auto pr-2">
                  {extractedQuestions.map((eq, i) => (
                    <div key={i} className="bg-[#001f54]/40 border border-[#034078]/50 rounded-xl p-5 shadow-lg relative group transition-all hover:border-[#1282a2]/60">
                      {/* Question Number & Metadata Banner */}
                      <div className="flex items-center justify-between pb-3 mb-4 border-b border-[#034078]/50">
                        <div className="flex items-center gap-3">
                          <span className="flex items-center justify-center w-8 h-8 rounded-lg bg-[#1282a2]/20 border border-[#1282a2]/50 text-[#1282a2] font-black text-sm shadow-inner">
                            #{i + 1}
                          </span>
                          <div>
                            <div className="flex items-center gap-2">
                              <h4 className="text-sm font-bold text-white tracking-wide">
                                Question {i + 1}
                              </h4>
                              {eq.question_number && (
                                <span className="text-[11px] font-semibold text-[#1282a2] bg-[#001f54] border border-[#034078]/60 px-2 py-0.5 rounded-full">
                                  Doc Q#{eq.question_number}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 sm:gap-3">
                          {eq.exam_pattern && (
                            <span className="text-[10px] uppercase font-bold tracking-wider px-2.5 py-1 rounded-md bg-indigo-950/60 border border-indigo-800/50 text-indigo-300 font-mono">
                              {eq.exam_pattern}
                            </span>
                          )}
                          <span className="text-[10px] uppercase font-bold tracking-wider px-2.5 py-1 rounded-md bg-[#001f54] border border-[#034078]/60 text-cyan-300 font-mono">
                            {eq.question_pattern || eq.type || 'MCQ'}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeExtractedQuestion(i)}
                            className="p-1.5 text-red-400 hover:text-red-300 hover:bg-red-500/10 rounded-lg transition-colors cursor-pointer flex items-center gap-1 text-xs"
                            title="Discard Question"
                          >
                            <span className="material-symbols-outlined text-base">delete</span>
                            <span className="hidden sm:inline">Delete</span>
                          </button>
                        </div>
                      </div>
                      
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-4 mb-4">
                        <div>
                          <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Subject</label>
                          <select 
                            value={eq.subject || 'Physics'}
                            onChange={(e) => {
                              const sub = e.target.value;
                              const defChapter = NCERT_CHAPTERS[sub] ? NCERT_CHAPTERS[sub][0] : '';
                              const next = [...extractedQuestions];
                              next[i] = {
                                ...next[i],
                                subject: sub,
                                chapter: defChapter,
                                subtopic: ''
                              };
                              setExtractedQuestions(next);
                            }}
                            className="w-full p-2 text-xs border border-[#034078]/60 bg-[#001f54] text-white rounded-md cursor-pointer"
                          >
                            <option value="Physics">Physics</option>
                            <option value="Chemistry">Chemistry</option>
                            <option value="Mathematics">Mathematics</option>
                            <option value="Biology">Biology</option>
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Chapter</label>
                          <select 
                            value={eq.chapter || ''}
                            onChange={(e) => {
                              updateExtractedQuestion(i, 'chapter', e.target.value);
                              updateExtractedQuestion(i, 'subtopic', '');
                            }}
                            className="w-full p-2 text-xs border border-[#034078]/60 bg-[#001f54] text-white rounded-md font-bold cursor-pointer truncate"
                          >
                            <option value="">Select Chapter</option>
                            {eq.chapter && !(NCERT_CHAPTERS[eq.subject || 'Physics'] || []).includes(eq.chapter) && (
                              <option value={eq.chapter}>{eq.chapter} (AI Extracted)</option>
                            )}
                            {(NCERT_CHAPTERS[eq.subject || 'Physics'] || []).map(ch => (
                              <option key={ch} value={ch}>{ch}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Sub-topic</label>
                          <select 
                            value={eq.subtopic || ''}
                            onChange={(e) => updateExtractedQuestion(i, 'subtopic', e.target.value)}
                            className="w-full p-2 text-xs border border-[#034078]/60 bg-[#001f54] text-white rounded-md font-bold cursor-pointer truncate"
                          >
                            <option value="">Select Sub-topic</option>
                            {eq.subtopic && !getSubtopics(eq.subject || 'Physics', eq.chapter).includes(eq.subtopic) && (
                              <option value={eq.subtopic}>{eq.subtopic} (AI Extracted)</option>
                            )}
                            {getSubtopics(eq.subject || 'Physics', eq.chapter).map(st => (
                              <option key={st} value={st}>{st}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Level</label>
                          <select 
                            value={eq.level || 'Medium'}
                            onChange={(e) => updateExtractedQuestion(i, 'level', e.target.value)}
                            className="w-full p-2 text-xs border border-[#034078]/60 bg-[#001f54] text-white rounded-md font-bold cursor-pointer"
                          >
                            <option value="Easy">Easy</option>
                            <option value="Medium">Medium</option>
                            <option value="Hard">Hard</option>
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Exam Pattern</label>
                          <select 
                            value={eq.exam_pattern || 'JEE Main'}
                            onChange={(e) => updateExtractedQuestion(i, 'exam_pattern', e.target.value)}
                            className="w-full p-2 text-xs border border-[#034078]/60 bg-[#001f54] text-white rounded-md font-bold cursor-pointer"
                          >
                            <option value="JEE Main">JEE Main</option>
                            <option value="JEE Advanced">JEE Advanced</option>
                            <option value="NEET">NEET</option>
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Pattern</label>
                          <select 
                            value={eq.question_pattern || eq.type || 'MCQ'}
                            onChange={(e) => {
                              const val = e.target.value;
                              updateExtractedQuestion(i, 'question_pattern', val);
                              updateExtractedQuestion(i, 'type', val);
                            }}
                            className="w-full p-2 text-xs border border-[#034078]/60 bg-[#001f54] text-white rounded-md font-bold cursor-pointer"
                          >
                            <option value="MCQ">MCQ</option>
                            <option value="NUMERICAL">NUMERICAL</option>
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Correct Answer</label>
                          {(eq.question_pattern || eq.type) === 'NUMERICAL' || (eq.question_pattern || eq.type) === 'INTEGER' ? (
                            <input 
                              type="text"
                              value={eq.correct_answer || ''}
                              onChange={(e) => updateExtractedQuestion(i, 'correct_answer', e.target.value)}
                              placeholder="e.g. 18.5"
                              className="w-full p-2 text-xs border border-[#034078]/60 bg-[#001f54]/70 text-white rounded-md"
                            />
                          ) : (
                            <select
                              value={normalizeOptionLetter(eq.correct_answer) || ''}
                              onChange={(e) => updateExtractedQuestion(i, 'correct_answer', e.target.value)}
                              className="w-full p-2 text-xs border border-[#034078]/60 bg-[#001f54] text-white font-bold rounded-md cursor-pointer"
                            >
                              <option value="">Select (A, B, C, D)</option>
                              <option value="A">Option A</option>
                              <option value="B">Option B</option>
                              <option value="C">Option C</option>
                              <option value="D">Option D</option>
                            </select>
                          )}
                        </div>
                      </div>
                      
                      <div className="mb-4 space-y-2">
                        <SmartMathInput
                          mode="rich"
                          label={`Question ${i + 1} Content (Smart Math Ribbon)`}
                          placeholder="Type or edit question..."
                          value={eq.text || ''}
                          onChange={(val) => updateExtractedQuestion(i, 'text', val)}
                          minHeight="80px"
                        />
                        {eq.text && (
                          <div className="mt-2 p-3 bg-[#001f54]/60 rounded-lg border border-[#034078]/40">
                            <p className="text-[10px] uppercase font-bold text-[#1282a2] mb-1">Live Math Preview:</p>
                            <div className="text-sm text-white leading-relaxed">
                              <LatexRenderer text={eq.text} />
                            </div>
                          </div>
                        )}
                        <div className="mt-2">
                          <ImageUploadDropZone
                            label={`Question ${i + 1} Diagram / Image Asset (Optional)`}
                            imageUrl={eq.image_url}
                            onImageChange={(url) => updateExtractedQuestion(i, 'image_url', url)}
                          />
                        </div>
                      </div>

                      <div className="mb-4 space-y-2">
                        <SmartMathInput
                          mode="rich"
                          label="Text Below Image (Optional, Smart Math Ribbon)"
                          placeholder="Optional text to display below the image"
                          value={eq.sub_text || ''}
                          onChange={(val) => updateExtractedQuestion(i, 'sub_text', val)}
                          minHeight="60px"
                        />
                        {eq.sub_text && (
                          <div className="mt-2 p-3 bg-[#001f54]/60 rounded-lg border border-[#034078]/40">
                            <p className="text-[10px] uppercase font-bold text-[#1282a2] mb-1">Live Math Preview:</p>
                            <div className="text-sm text-white leading-relaxed font-semibold">
                              <LatexRenderer text={eq.sub_text} />
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="mb-4">
                        <div className="flex items-center justify-between mb-2">
                          <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 block">Options</label>
                          <span className="text-[10px] text-slate-400">Click option to edit math or attach option image</span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {(eq.options || ['', '', '', '']).map((opt, oIndex) => {
                            const isOptObj = typeof opt === 'object' && opt !== null;
                            const optText = isOptObj ? opt.text : opt;
                            const optImg = isOptObj ? opt.image_url : null;
                            const isActiveOpt = activeExtractedOption.qIdx === i && activeExtractedOption.oIdx === oIndex;

                            return (
                              <div key={oIndex} className={`flex flex-col gap-2 border p-2.5 rounded-lg transition-all ${isActiveOpt ? 'border-[#1282a2] bg-[#001f54]/70 shadow-sm' : 'border-[#034078]/40 bg-[#001f54]/30'}`}>
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-bold text-[#1282a2] w-4">{String.fromCharCode(65 + oIndex)}.</span>
                                  <div className="flex-1">
                                    <SmartMathInput
                                      mode="option"
                                      placeholder={`Option ${String.fromCharCode(65 + oIndex)} value...`}
                                      value={optText}
                                      onChange={(val) => {
                                        const next = [...extractedQuestions];
                                        if (isOptObj) {
                                          next[i].options[oIndex] = { ...next[i].options[oIndex], text: val };
                                        } else {
                                          next[i].options[oIndex] = val;
                                        }
                                        setExtractedQuestions(next);
                                      }}
                                      minHeight="40px"
                                    />
                                  </div>
                                  {/* Option Image Upload / Drop / Paste Button */}
                                  <ImageUploadDropZone
                                    variant="option"
                                    imageUrl={optImg}
                                    onImageChange={(url) => {
                                      const next = [...extractedQuestions];
                                      if (isOptObj) {
                                        next[i].options[oIndex] = { ...next[i].options[oIndex], image_url: url || null };
                                      } else {
                                        next[i].options[oIndex] = { text: optText, image_url: url || null };
                                      }
                                      setExtractedQuestions(next);
                                    }}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        {eq.options && eq.options.some(opt => opt) && (
                          <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 p-2 bg-[#001f54]/60 rounded-lg border border-[#034078]/40">
                            {(eq.options || ['', '', '', '']).map((opt, oIndex) => {
                              const isOptObj = typeof opt === 'object' && opt !== null;
                              const optText = isOptObj ? opt.text : opt;
                              const optImg = isOptObj ? opt.image_url : null;
                              return (
                                <div key={oIndex} className="text-xs text-white flex flex-col gap-1">
                                  <div className="flex items-start gap-1">
                                    <span className="font-bold text-[#1282a2] mr-1">{String.fromCharCode(65 + oIndex)}.</span>
                                    <LatexRenderer text={optText} />
                                  </div>
                                  {optImg && <span className="text-[10px] text-[#1282a2] ml-6">(Image attached)</span>}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Solution / Explanation for Staged Question (Collapsible: Text, Image, or Both) */}
                      <div className="mb-4">
                        <CollapsibleSolutionEditor
                          value={eq.explanation || ''}
                          onChange={(val) => updateExtractedQuestion(i, 'explanation', val)}
                          placeholder="e.g. Detailed step-by-step solution or formula breakdown"
                          minHeight="70px"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {sectionType === 'chapter' && (
                  <div className="pt-2 space-y-2 animate-in fade-in duration-200">
                    <label className="text-xs font-bold uppercase text-[#fefcfb]/70 flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-sm text-[#1282a2]">menu_book</span>
                      Select Subject
                      <span className="ml-1 px-2 py-0.5 bg-[#1282a2]/20 text-[#81c3d7] border border-[#1282a2]/40 text-[9px] font-black rounded uppercase tracking-wide">
                        Required
                      </span>
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      {subjectOptionsForExam.map(subj => (
                        <button
                          key={subj}
                          type="button"
                          onClick={() => setTestSubject(subj)}
                          className={`px-3 py-2.5 rounded-xl border-2 text-xs font-bold transition-all cursor-pointer ${
                            testSubject === subj
                              ? 'border-[#1282a2] bg-[#1282a2]/20 text-white shadow-sm'
                              : 'border-[#034078]/40 bg-[#001f54]/40 text-[#fefcfb]/70 hover:border-[#1282a2]/40'
                          }`}
                        >
                          {subj}
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-cyan-300/80 font-medium">
                      Only <strong>{testSubject}</strong> questions will be allowed in this test.
                    </p>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* ── Staging & Proofreading Notice ── */}
          {!isContinuingTest && (
          <div className="bg-[#001f54]/80 border border-[#1282a2]/40 rounded-2xl p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-xl">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 flex-shrink-0 mt-0.5 sm:mt-0">
                <span className="material-symbols-outlined text-xl">rate_review</span>
              </div>
              <div>
                <h4 className="text-sm font-black text-white font-headline flex items-center gap-2">
                  <span>Teacher Proofreading & Staging Workflow</span>
                  <span className="px-2 py-0.5 rounded text-[10px] uppercase font-bold tracking-wider bg-amber-500/20 text-amber-300 border border-amber-500/40">
                    Recommended
                  </span>
                </h4>
                <p className="text-xs text-[#fefcfb]/70 mt-0.5 leading-relaxed">
                  Stage this test as a <strong>Private Draft</strong> hidden from students. You will immediately be taken to the Proofreading Console to verify formulas, diagrams, answer keys, and solutions before publishing.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 bg-[#060913]/80 p-1.5 rounded-xl border border-[#034078]/60 self-stretch sm:self-auto justify-center flex-shrink-0">
              <button
                type="button"
                onClick={() => setTestStatus('draft')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                  testStatus === 'draft'
                    ? 'bg-amber-500/25 text-amber-300 border border-amber-500/50 shadow-sm'
                    : 'text-[#fefcfb]/60 hover:text-white border border-transparent'
                }`}
              >
                <span className="material-symbols-outlined text-sm">edit_note</span>
                Stage Draft
              </button>
              <button
                type="button"
                onClick={() => setTestStatus('published')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                  testStatus === 'published'
                    ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-500/50 shadow-sm'
                    : 'text-[#fefcfb]/60 hover:text-white border border-transparent'
                }`}
              >
                <span className="material-symbols-outlined text-sm">rocket_launch</span>
                Publish Live
              </button>
            </div>
          </div>
          )}

          {/* ── Submit bar ── */}
          <div className="flex flex-col sm:flex-row gap-4 pb-8">
            <button
              type="button"
              onClick={() => navigate(isContinuingTest ? `/admin/test-paper/${resumeTestId}` : '/admin')}
              className="px-6 py-4 rounded-xl border-2 border-[#034078]/60 bg-[#001f54]/40 text-[#fefcfb]/80 font-bold hover:border-[#1282a2]/50 hover:bg-[#034078]/40 hover:text-white transition-all active:scale-95 cursor-pointer text-center"
            >
              {isContinuingTest ? 'Back to Proofreader' : 'Cancel'}
            </button>
            {isContinuingTest ? (
              <button
                type="button"
                onClick={(e) => handleSubmit(e)}
                disabled={adding || success || totalSelectedCount === 0}
                className="flex-1 py-4 bg-gradient-to-r from-[#1282a2] to-cyan-500 hover:brightness-110 text-slate-950 font-black rounded-xl shadow-lg active:scale-[0.98] transition-all disabled:opacity-50 flex items-center justify-center gap-3 text-sm uppercase tracking-wider cursor-pointer border-none"
              >
                <span className="material-symbols-outlined">{adding ? 'hourglass_top' : 'playlist_add_check'}</span>
                {adding ? 'Adding Questions…' : `Append ${totalSelectedCount} Question(s) & Return to Proofreader`}
              </button>
            ) : testStatus === 'draft' ? (
              <button
                type="button"
                onClick={(e) => handleSubmit(e, 'draft')}
                disabled={adding || success || totalSelectedCount === 0}
                className="flex-1 py-4 bg-gradient-to-r from-amber-500 via-amber-600 to-amber-500 hover:brightness-110 text-slate-950 font-black rounded-xl shadow-lg shadow-amber-950/40 active:scale-[0.98] transition-all disabled:opacity-50 flex items-center justify-center gap-3 text-sm uppercase tracking-wider cursor-pointer border-none"
              >
                <span className="material-symbols-outlined">{adding ? 'hourglass_top' : 'rate_review'}</span>
                {adding ? 'Staging Test…' : `Stage for Review & Open Proofreader (${totalSelectedCount} Qs)`}
              </button>
            ) : (
              <button
                type="button"
                onClick={(e) => handleSubmit(e, 'published')}
                disabled={adding || success || totalSelectedCount === 0}
                className="flex-1 py-4 bg-[#1282a2] hover:bg-[#159cc2] text-[#0a1128] font-black rounded-xl shadow-lg active:scale-[0.98] transition-all disabled:opacity-50 flex items-center justify-center gap-3 text-sm uppercase tracking-wider cursor-pointer border-none"
              >
                <span className="material-symbols-outlined">{adding ? 'hourglass_top' : 'publish'}</span>
                {adding ? 'Publishing…' : `Publish Test Directly Live (${totalSelectedCount} Qs)`}
              </button>
            )}
          </div>

        </form>
      </div>
    </div>
  );
}
