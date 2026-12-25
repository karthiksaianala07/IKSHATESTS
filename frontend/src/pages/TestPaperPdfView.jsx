import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { API_URL } from '../config/api';
import { supabase } from '../config/supabase';
import LatexRenderer from '../components/LatexRenderView';
import SmartMathInput from '../components/MathTextEditor';
import { NCERT_CHAPTERS, getSubtopics } from '../config/ncertChapters';
import finalLogo from '../assets/Final_Logo.png';
import { normalizeOptionLetter } from '../utils/answerEvaluation';

export default function TestPaperPdfView() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [test, setTest] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showSolutions, setShowSolutions] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [actionSuccess, setActionSuccess] = useState(null);
  const [actionError, setActionError] = useState(null);

  // Question Reorder State
  const [draggedQuestionId, setDraggedQuestionId] = useState(null);
  const [dragOverQuestionId, setDragOverQuestionId] = useState(null);
  const [reordering, setReordering] = useState(false);
  const [orderInputs, setOrderInputs] = useState({});

  // Paper Details Edit State
  const [showEditPaperModal, setShowEditPaperModal] = useState(false);
  const [paperEditData, setPaperEditData] = useState({
    title: '',
    duration_minutes: 180,
    examType: 'jee',
    sectionType: 'full',
    subject: 'Physics',
    scheduled_at: ''
  });
  const [savingPaper, setSavingPaper] = useState(false);

  // Question Edit Modal State
  const [editingQuestion, setEditingQuestion] = useState(null);
  const [editFormData, setEditFormData] = useState({
    subject: 'Physics',
    chapter: '',
    subtopic: '',
    level: 'Medium',
    exam_pattern: 'JEE Main',
    question_pattern: 'MCQ',
    type: 'MCQ',
    text: '',
    sub_text: '',
    image_url: '',
    options: [
      { text: '', image_url: null },
      { text: '', image_url: null },
      { text: '', image_url: null },
      { text: '', image_url: null }
    ],
    correct_answer: 'A',
    explanation: ''
  });
  const [savingQuestion, setSavingQuestion] = useState(false);
  const [regrading, setRegrading] = useState(false);
  const [answerKeyChanged, setAnswerKeyChanged] = useState(false);
  const [activeEditOptionIndex, setActiveEditOptionIndex] = useState(0);
  const [activeEditField, setActiveEditField] = useState('text'); // 'text' | 'sub_text' | 'explanation' | 'option'
  const [editImgUploading, setEditImgUploading] = useState(false);
  const [editOptUploading, setEditOptUploading] = useState(null);

  const editTextRef = useRef(null);
  const editSubTextRef = useRef(null);
  const editExplanationRef = useRef(null);
  const editOptionRefs = useRef([]);

  useEffect(() => {
    fetchTestDetails();
  }, [id]);

  const fetchTestDetails = async () => {
    setLoading(true);
    setError(null);

    // 1. First Attempt: Dedicated Admin Full Test Endpoint
    try {
      const res = await axios.get(`${API_URL}/api/admin/tests/${id}/full`);
      if (res.data && res.data.test) {
        setTest(res.data.test);
        setQuestions(res.data.questions || []);
        setLoading(false);
        return;
      }
    } catch (err) {
      console.warn('Endpoint /api/admin/tests/:id/full unavailable, trying standard endpoint or Supabase fallback...', err.message);
    }

    // 2. Second Attempt: Standard Test Fetch Endpoint
    try {
      const res = await axios.get(`${API_URL}/api/tests/${id}`);
      if (res.data && (res.data.questions || res.data.title)) {
        setTest({
          id: res.data.testId || id,
          title: res.data.title || 'Mock Examination Paper',
          category: res.data.category || 'MOCK EXAM',
          duration_minutes: res.data.duration_minutes || 180,
          scheduled_at: res.data.scheduled_at || null
        });
        setQuestions(res.data.questions || []);
        setLoading(false);
        return;
      }
    } catch (err) {
      console.warn('Endpoint /api/tests/:id failed, attempting direct Supabase query...', err.message);
    }

    // 3. Third Attempt: Direct Supabase Database Query (100% Resilient)
    try {
      let testRecord = null;

      const { data: t1 } = await supabase
        .from('tests')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (t1) {
        testRecord = t1;
      } else {
        const { data: t2 } = await supabase
          .from('tests')
          .select('*')
          .eq('title', id)
          .maybeSingle();
        testRecord = t2;
      }

      if (!testRecord) {
        throw new Error('Test blueprint not found in repository.');
      }

      const { data: qData, error: qErr } = await supabase
        .from('questions')
        .select('*')
        .eq('test_id', testRecord.id)
        .order('created_at', { ascending: true });

      if (qErr) throw qErr;

      setTest(testRecord);
      setQuestions(qData || []);
    } catch (err) {
      console.error('Fetch test details error:', err);
      setError(err.message || 'Failed to load test paper.');
    } finally {
      setLoading(false);
    }
  };

  const handlePublishTest = async () => {
    if (!test?.id) return;
    setPublishing(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await axios.post(`${API_URL}/api/admin/tests/${test.id}/publish`);
      setTest(prev => ({
        ...prev,
        status: 'published',
        category: (prev.category || '').replace('__draft', '')
      }));
      setActionSuccess('Question paper successfully approved and published! It is now live for students.');
      setTimeout(() => setActionSuccess(null), 6000);
    } catch (err) {
      console.error('Publish test error:', err);
      setActionError(err.response?.data?.error || err.message || 'Failed to publish test');
    } finally {
      setPublishing(false);
    }
  };

  const handleUnpublishTest = async () => {
    if (!test?.id) return;
    if (!window.confirm('Revert this test to a staged draft? It will be hidden from students.')) return;
    setPublishing(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await axios.post(`${API_URL}/api/admin/tests/${test.id}/unpublish`);
      setTest(prev => ({
        ...prev,
        status: 'draft',
        category: (prev.category || '').replace('__draft', '')
      }));
      setActionSuccess('Test reverted to Staged Draft. It is now hidden from students.');
      setTimeout(() => setActionSuccess(null), 6000);
    } catch (err) {
      console.error('Unpublish test error:', err);
      setActionError(err.response?.data?.error || err.message || 'Failed to revert test to draft');
    } finally {
      setPublishing(false);
    }
  };

  const [rescheduleModal, setRescheduleModal] = useState(null);
  const [isRepublishing, setIsRepublishing] = useState(false);
  const isClosed = test?.status === 'closed' || test?.is_closed;

  const handleToggleCloseTest = async () => {
    if (!test?.id) return;
    const action = isClosed ? 'reopen' : 'close';
    if (!isClosed && !window.confirm(`Stop students from attempting "${test.title}"? Existing scores are preserved.`)) return;
    setPublishing(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await axios.post(`${API_URL}/api/admin/tests/${test.id}/${action}`);
      setTest(prev => ({
        ...prev,
        ...(res.data?.test || {}),
        status: isClosed ? 'published' : 'closed',
        is_closed: !isClosed
      }));
      setActionSuccess(res.data?.message || (isClosed ? 'Test reopened!' : 'Test attempts closed!'));
      setTimeout(() => setActionSuccess(null), 6000);
    } catch (err) {
      setActionError(err.response?.data?.error || err.message || `Failed to ${action} test`);
    } finally {
      setPublishing(false);
    }
  };

  const toLocalDatetimeInput = (isoStr) => {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const handleOpenReschedule = () => {
    if (!test) return;
    setRescheduleModal({
      title: test.title || '',
      duration_minutes: test.duration_minutes || 180,
      scheduled_at: toLocalDatetimeInput(test.scheduled_at),
      resetAttempts: false
    });
  };

  const handleRepublishSubmit = async (e) => {
    e.preventDefault();
    if (!test?.id || !rescheduleModal) return;
    setIsRepublishing(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await axios.post(`${API_URL}/api/admin/tests/${test.id}/republish`, {
        title: rescheduleModal.title,
        duration_minutes: parseInt(rescheduleModal.duration_minutes, 10) || 180,
        scheduled_at: rescheduleModal.scheduled_at ? new Date(rescheduleModal.scheduled_at).toISOString() : null,
        resetAttempts: Boolean(rescheduleModal.resetAttempts)
      });
      if (res.data?.success) {
        setTest(prev => ({
          ...prev,
          ...(res.data.test || {}),
          status: 'published',
          category: (prev.category || '').replace('__draft', '')
        }));
        setRescheduleModal(null);
        setActionSuccess(res.data.message || 'Test rescheduled & republished successfully!');
        setTimeout(() => setActionSuccess(null), 6000);
      }
    } catch (err) {
      setActionError(err.response?.data?.error || err.message || 'Failed to reschedule and republish test');
    } finally {
      setIsRepublishing(false);
    }
  };

  // Sync browser tab title to the test name so both "Print / PDF" button and Ctrl+P default the PDF filename to the test name
  useEffect(() => {
    if (!test?.title) return;
    const prevTitle = document.title;
    const safeTitle = String(test.title)
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (safeTitle) {
      document.title = safeTitle;
    }
    return () => {
      document.title = prevTitle;
    };
  }, [test?.title]);

  const handlePrint = () => {
    const prevTitle = document.title;
    const safeTitle = String(test?.title || '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (safeTitle) {
      document.title = safeTitle;
    }
    const restore = () => {
      document.title = prevTitle;
      window.removeEventListener('afterprint', restore);
    };
    window.addEventListener('afterprint', restore);
    window.print();
  };

  // ── Paper Details Edit Handler ──
  const toLocalDateTimeInput = (isoVal) => {
    if (!isoVal) return '';
    const d = new Date(isoVal);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const parsePaperMetaFromTest = (t) => {
    const cleanCat = (t?.category || '').replace('__draft', '').replace('__closed', '').toLowerCase();
    const examType = cleanCat.includes('neet') ? 'neet' : 'jee';
    const sectionType = cleanCat.includes('chapter') ? 'chapter' : (cleanCat.includes('pyq') ? 'pyq' : 'full');
    return {
      title: t?.title || '',
      duration_minutes: t?.duration_minutes || 180,
      examType,
      sectionType,
      subject: t?.subject || 'Physics',
      scheduled_at: toLocalDateTimeInput(t?.scheduled_at)
    };
  };

  const handleOpenEditPaper = () => {
    setPaperEditData(parsePaperMetaFromTest(test));
    setShowEditPaperModal(true);
  };

  const handleSavePaperDetails = async (e) => {
    e.preventDefault();
    if (!paperEditData.title.trim()) {
      alert("Test paper title cannot be empty.");
      return;
    }
    setSavingPaper(true);
    setActionError(null);
    try {
      const nextCategory = `${paperEditData.examType}-${paperEditData.sectionType}`;
      const nextSubject = paperEditData.sectionType === 'chapter' ? paperEditData.subject : null;
      const scheduledAtISO = paperEditData.scheduled_at
        ? new Date(paperEditData.scheduled_at).toISOString()
        : null;

      const updates = {
        title: paperEditData.title.trim(),
        duration_minutes: parseInt(paperEditData.duration_minutes, 10) || 180,
        category: nextCategory,
        subject: nextSubject,
        scheduled_at: scheduledAtISO
      };

      const res = await axios.patch(`${API_URL}/api/admin/tests/${test.id}`, updates);
      if (res.data?.test) {
        setTest(prev => ({ ...prev, ...res.data.test }));
      } else {
        setTest(prev => ({ ...prev, ...updates }));
      }

      setShowEditPaperModal(false);
      setActionSuccess("Test paper specifications updated successfully!");
      setTimeout(() => setActionSuccess(null), 5000);
    } catch (err) {
      console.error("Save paper details error:", err);
      setActionError(err.response?.data?.error || err.message || "Failed to update test details");
    } finally {
      setSavingPaper(false);
    }
  };

  const handleClosePaperModal = () => {
    const initial = parsePaperMetaFromTest(test);
    const isDirty = (
      paperEditData.title !== initial.title ||
      parseInt(paperEditData.duration_minutes, 10) !== parseInt(initial.duration_minutes, 10) ||
      paperEditData.examType !== initial.examType ||
      paperEditData.sectionType !== initial.sectionType ||
      paperEditData.subject !== initial.subject ||
      paperEditData.scheduled_at !== initial.scheduled_at
    );
    if (isDirty) {
      if (!window.confirm("You have unsaved changes to the paper specifications. Discard and close?")) {
        return;
      }
    }
    setShowEditPaperModal(false);
  };

  const handleCloseQuestionModal = () => {
    if (editingQuestion) {
      const isDirty = (
        editFormData.text !== (editingQuestion.text || '') ||
        editFormData.sub_text !== (editingQuestion.sub_text || '') ||
        editFormData.image_url !== (editingQuestion.image_url || '') ||
        editFormData.correct_answer !== (editingQuestion.correct_answer || '') ||
        editFormData.explanation !== (editingQuestion.explanation || '') ||
        editFormData.subject !== (editingQuestion.subject || 'Physics') ||
        editFormData.chapter !== (editingQuestion.chapter || '') ||
        editFormData.subtopic !== (editingQuestion.subtopic || '') ||
        editFormData.level !== (editingQuestion.level || 'Medium') ||
        editFormData.exam_pattern !== (editingQuestion.exam_pattern || 'JEE Main') ||
        (editFormData.question_pattern || editFormData.type) !== (editingQuestion.question_pattern || editingQuestion.type || 'MCQ')
      );
      if (isDirty) {
        if (!window.confirm("You have unsaved changes in this question. Discard changes and close?")) {
          return;
        }
      }
    }
    setEditingQuestion(null);
  };

  const handleBackToAdmin = () => {
    if (editingQuestion || showEditPaperModal) {
      if (!window.confirm("You have an editor open with unsaved changes. Are you sure you want to return to Admin Portal?")) {
        return;
      }
    }
    navigate('/admin');
  };

  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (editingQuestion || showEditPaperModal) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [editingQuestion, showEditPaperModal]);

  // ── Upload Image Helper ──
  const handleUploadImageFile = async (file) => {
    const formData = new FormData();
    formData.append('file', file);
    try {
      const res = await axios.post(`${API_URL}/api/admin/upload-image`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      if (res.data?.publicUrl) return res.data.publicUrl;
    } catch (e) {
      console.warn("Backend image upload route unavailable, trying direct Supabase fallback:", e.message);
    }

    const fileExt = file.name.split('.').pop();
    const fileName = `${Date.now()}_${Math.random().toString(36).substring(2, 9)}.${fileExt}`;
    const filePath = `questions/${fileName}`;
    const { error: upErr } = await supabase.storage.from('question-assets').upload(filePath, file);
    if (upErr) throw upErr;
    const { data } = supabase.storage.from('question-assets').getPublicUrl(filePath);
    return data?.publicUrl;
  };

  const handleEditImageUpload = async (e, target = 'main', optIdx = null) => {
    const file = e.target.files[0];
    if (!file) return;

    if (target === 'main') setEditImgUploading(true);
    else setEditOptUploading(optIdx);

    try {
      const publicUrl = await handleUploadImageFile(file);
      if (!publicUrl) throw new Error("Could not retrieve image URL.");

      if (target === 'main') {
        setEditFormData(prev => ({ ...prev, image_url: publicUrl }));
      } else {
        setEditFormData(prev => {
          const nextOpts = [...prev.options];
          nextOpts[optIdx] = { ...nextOpts[optIdx], image_url: publicUrl };
          return { ...prev, options: nextOpts };
        });
      }
    } catch (err) {
      alert("Error uploading image: " + err.message);
    } finally {
      setEditImgUploading(false);
      setEditOptUploading(null);
    }
  };

  // ── Question Edit Modal Handlers ──
  const handleOpenEditQuestion = (q) => {
    const rawOpts = Array.isArray(q.options) && q.options.length > 0 ? q.options : ['', '', '', ''];
    const normalizedOptions = rawOpts.map(opt => {
      if (typeof opt === 'object' && opt !== null) {
        return { text: opt.text || '', image_url: opt.image_url || null };
      }
      return { text: String(opt || ''), image_url: null };
    });
    while (normalizedOptions.length < 4) {
      normalizedOptions.push({ text: '', image_url: null });
    }

    setEditingQuestion(q);
    setEditFormData({
      id: q.id,
      subject: q.subject || 'Physics',
      chapter: q.chapter || '',
      subtopic: q.subtopic || '',
      level: q.level || 'Medium',
      exam_pattern: q.exam_pattern || 'JEE Main',
      question_pattern: q.question_pattern || q.type || 'MCQ',
      type: q.question_pattern || q.type || 'MCQ',
      text: q.text || '',
      sub_text: q.sub_text || '',
      image_url: q.image_url || '',
      options: normalizedOptions,
      correct_answer: (q.question_pattern || q.type) === 'MCQ' ? (normalizeOptionLetter(q.correct_answer) || 'A') : (q.correct_answer || ''),
      explanation: q.explanation || ''
    });
    setActiveEditField('text');
  };

  const handleSaveQuestion = async (e) => {
    e.preventDefault();
    if (!editFormData.text.trim()) {
      alert("Question content is required.");
      return;
    }
    setSavingQuestion(true);
    setActionError(null);
    try {
      const qPat = editFormData.question_pattern || editFormData.type || 'MCQ';
      const formattedOptions = qPat === 'MCQ'
        ? editFormData.options.map(opt => ({ text: opt.text, image_url: opt.image_url || null }))
        : [];

      const payload = {
        subject: editFormData.subject,
        chapter: editFormData.chapter || null,
        subtopic: editFormData.subtopic || null,
        level: editFormData.level || 'Medium',
        exam_pattern: editFormData.exam_pattern || 'JEE Main',
        question_pattern: qPat,
        text: editFormData.text,
        sub_text: editFormData.sub_text || null,
        image_url: editFormData.image_url || null,
        options: formattedOptions,
        correct_answer: qPat === 'MCQ' ? normalizeOptionLetter(editFormData.correct_answer) : editFormData.correct_answer,
        explanation: editFormData.explanation || null
      };

      // 1. Try backend PUT endpoint
      let updatedQ = null;
      try {
        const res = await axios.put(`${API_URL}/api/admin/questions/${editingQuestion.id}`, payload);
        if (res.data?.question) {
          updatedQ = res.data.question;
        }
      } catch (apiErr) {
        console.warn("Backend PUT question failed, attempting direct Supabase query...", apiErr.message);
      }

      // 2. Direct Supabase query fallback
      if (!updatedQ) {
        const { data, error } = await supabase
          .from('questions')
          .update(payload)
          .eq('id', editingQuestion.id)
          .select()
          .single();
        if (error) throw error;
        updatedQ = data;
      }

      const prevAns = String(editingQuestion.correct_answer ?? '').trim();
      const nextAns = String(payload.correct_answer ?? '').trim();
      const prevPat = String(editingQuestion.question_pattern || editingQuestion.type || 'MCQ').toUpperCase();
      const nextPat = String(qPat || 'MCQ').toUpperCase();
      const keyChanged = prevAns !== nextAns || prevPat !== nextPat;

      setQuestions(prev => prev.map(q => q.id === editingQuestion.id ? { ...q, ...payload, ...updatedQ } : q));
      setEditingQuestion(null);
      if (keyChanged && !isDraft) {
        setAnswerKeyChanged(true);
        setActionSuccess("Question updated! Since the answer key changed, click \"Regrade Results\" when ready to update submitted scores.");
      } else {
        setActionSuccess("Question successfully updated! Proofreading view refreshed.");
      }
      setTimeout(() => setActionSuccess(null), 6000);
    } catch (err) {
      console.error("Failed to update question:", err);
      setActionError(err.response?.data?.error || err.message || "Failed to update question");
    } finally {
      setSavingQuestion(false);
    }
  };

  const handleDeleteQuestion = async (qId) => {
    if (!window.confirm("Are you sure you want to remove this question from the test paper?")) return;
    try {
      try {
        await axios.delete(`${API_URL}/api/admin/questions/${qId}`);
      } catch (apiErr) {
        await supabase.from('questions').delete().eq('id', qId);
      }
      setQuestions(prev => prev.filter(q => q.id !== qId));
      setActionSuccess("Question successfully removed from test paper.");
      setTimeout(() => setActionSuccess(null), 4000);
    } catch (err) {
      console.error("Delete question error:", err);
      setActionError(err.message || "Failed to delete question");
    }
  };

  // ── Question Reordering Helpers (Preview/Print only; Exam Console unaffected) ──
  const getSectionGroupedQuestions = (list) => {
    const map = {};
    (list || []).forEach(q => {
      const sub = q.subject || 'General Section';
      if (!map[sub]) map[sub] = [];
      map[sub].push(q);
    });
    const keys = Object.keys(map);
    return { map, keys, ordered: keys.flatMap(k => map[k]) };
  };

  const persistQuestionOrder = async (nextOrderedQuestions) => {
    if (!test?.id) return;
    const previousQuestions = questions;
    setQuestions(nextOrderedQuestions);
    setReordering(true);
    setActionError(null);
    try {
      await axios.patch(`${API_URL}/api/admin/tests/${test.id}/question-order`, {
        questionOrder: nextOrderedQuestions.map(q => q.id)
      });
      setActionSuccess('Question order updated (Exam Console display remains unaffected).');
      setTimeout(() => setActionSuccess(null), 3500);
    } catch (err) {
      console.error('Save question order error:', err);
      setQuestions(previousQuestions);
      setActionError(err.response?.data?.error || err.message || 'Failed to save question order');
    } finally {
      setReordering(false);
    }
  };

  const reorderWithinSubject = (sourceId, targetIndexInSubject) => {
    const { map, keys, ordered } = getSectionGroupedQuestions(questions);
    const sourceQ = ordered.find(item => String(item.id) === String(sourceId));
    if (!sourceQ) return;

    const subjectName = sourceQ.subject || 'General Section';
    const subjectList = [...(map[subjectName] || [])];
    const currentIdx = subjectList.findIndex(item => String(item.id) === String(sourceId));
    if (currentIdx === -1) return;

    const clampedTarget = Math.max(0, Math.min(subjectList.length - 1, targetIndexInSubject));
    if (currentIdx === clampedTarget) return;

    const [moved] = subjectList.splice(currentIdx, 1);
    subjectList.splice(clampedTarget, 0, moved);
    map[subjectName] = subjectList;

    const nextOrdered = keys.flatMap(k => map[k]);
    persistQuestionOrder(nextOrdered);
  };

  const handleQuestionNumberSubmit = (q, rawValue, sectionStart, sectionEnd) => {
    const parsed = parseInt(String(rawValue).trim(), 10);
    if (Number.isNaN(parsed)) return;
    const clampedGlobal = Math.max(sectionStart, Math.min(sectionEnd, parsed));
    reorderWithinSubject(q.id, clampedGlobal - sectionStart);
  };

  const handleDragStart = (e, q) => {
    setDraggedQuestionId(q.id);
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(q.id));
    }
  };

  const handleDragOver = (e, targetQ) => {
    if (!draggedQuestionId || String(draggedQuestionId) === String(targetQ.id)) return;
    const draggedQ = questions.find(item => String(item.id) === String(draggedQuestionId));
    if (!draggedQ) return;
    const draggedSub = draggedQ.subject || 'General Section';
    const targetSub = targetQ.subject || 'General Section';
    if (draggedSub !== targetSub) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    if (String(dragOverQuestionId) !== String(targetQ.id)) {
      setDragOverQuestionId(targetQ.id);
    }
  };

  const handleDrop = (e, targetQ) => {
    e.preventDefault();
    if (!draggedQuestionId || String(draggedQuestionId) === String(targetQ.id)) {
      setDraggedQuestionId(null);
      setDragOverQuestionId(null);
      return;
    }
    const { map } = getSectionGroupedQuestions(questions);
    const targetSub = targetQ.subject || 'General Section';
    const subjectList = map[targetSub] || [];
    const targetIdxInSub = subjectList.findIndex(item => String(item.id) === String(targetQ.id));
    if (targetIdxInSub !== -1) {
      reorderWithinSubject(draggedQuestionId, targetIdxInSub);
    }
    setDraggedQuestionId(null);
    setDragOverQuestionId(null);
  };

  const handleDragEnd = () => {
    setDraggedQuestionId(null);
    setDragOverQuestionId(null);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6 text-slate-700">
        <div className="w-12 h-12 border-4 border-slate-300 border-t-[#162839] rounded-full animate-spin mb-4" />
        <p className="text-sm font-bold uppercase tracking-wider text-slate-600">Generating Printable Test Paper...</p>
      </div>
    );
  }

  if (error || !test) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6 text-slate-800">
        <div className="bg-white border border-red-200 rounded-2xl p-8 max-w-md w-full shadow-lg text-center">
          <span className="material-symbols-outlined text-4xl text-red-500 mb-2">error</span>
          <h2 className="text-lg font-bold text-slate-900 mb-2">Unable to Load Test Paper</h2>
          <p className="text-sm text-slate-600 mb-6">{error || 'Test not found in repository.'}</p>
          <button
            onClick={() => navigate('/admin')}
            className="px-6 py-2.5 bg-[#162839] text-white rounded-xl font-bold text-xs uppercase tracking-wider hover:bg-slate-800 transition-all cursor-pointer"
          >
            Back to Admin Portal
          </button>
        </div>
      </div>
    );
  }

  // Group questions by subject if multiple subjects exist
  const { map: subjectsMap, keys: subjectKeys, ordered: orderedQuestions } = getSectionGroupedQuestions(questions);

  const isDraft = test?.status === 'draft' || (test?.category && test.category.includes('__draft'));

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 font-sans print:bg-white print:text-black">
      {/* ── Floating Action Bar (Hidden on Print) ── */}
      <div className="no-print sticky top-0 z-50 bg-[#060913]/95 backdrop-blur-md border-b border-slate-800 px-6 py-3.5 flex flex-wrap items-center justify-between gap-4 shadow-xl">
        <div className="flex items-center gap-3 flex-wrap">
          <button
            onClick={handleBackToAdmin}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-bold transition-colors cursor-pointer border border-slate-700"
          >
            <span className="material-symbols-outlined text-base">arrow_back</span>
            Admin Portal
          </button>
          <div className="h-4 w-[1px] bg-slate-700 hidden sm:block" />
          <span className="text-xs font-bold text-slate-300 truncate max-w-xs md:max-w-sm">
            {test.title}
          </span>
          {/* Status Badge */}
          {isDraft ? (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[11px] font-bold font-mono">
              <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse"></span>
              <span>STAGED DRAFT</span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[11px] font-bold font-mono">
              <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
              <span>PUBLISHED LIVE</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          {/* Edit Paper Details Button */}
          <button
            onClick={() => navigate(`/admin/add-test?testId=${test?.id || id}`)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1282a2]/20 hover:bg-[#1282a2]/35 text-cyan-200 border border-[#1282a2]/60 text-xs font-bold transition-all shadow-md active:scale-95 cursor-pointer"
            title="Continue adding more questions from Bank, PDF, or Manual entry"
          >
            <span className="material-symbols-outlined text-base">add_circle</span>
            <span>Add More Questions</span>
          </button>

          <button
            onClick={handleOpenEditPaper}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-[#1282a2]/40 hover:border-[#1282a2] text-xs font-bold transition-all shadow-md active:scale-95 cursor-pointer"
            title="Edit Test Paper specifications (Title, Duration, Category)"
          >
            <span className="material-symbols-outlined text-base">edit_document</span>
            <span>Edit Paper Info</span>
          </button>

          <label className="flex items-center gap-2 text-xs font-bold text-slate-300 cursor-pointer select-none px-3 py-1.5 rounded-lg bg-slate-800/50 border border-slate-700">
            <input
              type="checkbox"
              checked={showSolutions}
              onChange={e => setShowSolutions(e.target.checked)}
              className="rounded accent-[#1282a2]"
            />
            Solutions
          </label>

          <button
            onClick={handlePrint}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs uppercase tracking-wider transition-all shadow-md active:scale-95 cursor-pointer border border-slate-700"
          >
            <span className="material-symbols-outlined text-base">print</span>
            Print / PDF
          </button>

          {/* Staging & Publishing Actions */}
          {isDraft ? (
            <button
              onClick={handlePublishTest}
              disabled={publishing}
              className="flex items-center gap-2 px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white font-black text-xs uppercase tracking-wider transition-all shadow-lg shadow-emerald-950/40 active:scale-95 cursor-pointer border-none disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-base">{publishing ? 'hourglass_top' : 'check_circle'}</span>
              <span>{publishing ? 'Publishing…' : 'Approve & Publish to Students'}</span>
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                onClick={handleOpenReschedule}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/40 text-xs font-bold transition-all cursor-pointer"
                title="Reschedule date/time and republish this test"
              >
                <span className="material-symbols-outlined text-sm">event_repeat</span>
                <span>Reschedule / Republish</span>
              </button>
              <button
                onClick={handleToggleCloseTest}
                disabled={publishing}
                className={`p-2 rounded-xl border flex items-center justify-center transition-all cursor-pointer disabled:opacity-50 ${isClosed
                    ? 'bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border-emerald-500/40'
                    : 'bg-rose-600/15 hover:bg-rose-600 text-rose-300 hover:text-white border-rose-500/40'
                  }`}
                title={isClosed ? 'Reopen test so students can attempt it again' : 'Stop students from attempting this test'}
                aria-label={isClosed ? 'Reopen' : 'Stop Attempts'}
              >
                <span className="material-symbols-outlined text-base">{isClosed ? 'lock_open' : 'block'}</span>
              </button>
              <button
                onClick={handleUnpublishTest}
                disabled={publishing}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800/80 hover:bg-amber-950/40 border border-slate-700 hover:border-amber-500/50 text-slate-300 hover:text-amber-300 text-xs font-bold transition-all cursor-pointer disabled:opacity-50"
                title="Revert this test to a staged draft hidden from students"
              >
                <span className="material-symbols-outlined text-sm">{publishing ? 'hourglass_top' : 'unpublished'}</span>
                <span>{publishing ? 'Reverting…' : 'Revert to Draft'}</span>
              </button>
              <button
                onClick={async () => {
                  const targetTestId = test?.id || id;
                  if (!window.confirm(`Recalculate all submitted student scores for "${test?.title || 'this test'}" using the current answer key?`)) {
                    return;
                  }
                  setRegrading(true);
                  setActionError(null);
                  try {
                    const res = await axios.post(`${API_URL}/api/admin/tests/${targetTestId}/regrade`);
                    setAnswerKeyChanged(false);
                    setActionSuccess(res.data?.message || 'Submitted results regraded successfully!');
                    setTimeout(() => setActionSuccess(null), 7000);
                  } catch (err) {
                    setActionError(err.response?.data?.error || err.message || 'Failed to regrade submissions');
                  } finally {
                    setRegrading(false);
                  }
                }}
                disabled={regrading}
                className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-bold transition-all cursor-pointer disabled:opacity-50 ${answerKeyChanged
                    ? 'bg-amber-500/25 hover:bg-amber-500 text-amber-200 hover:text-slate-950 border-amber-400/70 animate-pulse'
                    : 'bg-cyan-600/20 hover:bg-cyan-600 text-cyan-300 hover:text-white border-cyan-500/40'
                  }`}
                title="Recalculate all already-submitted student scores using the current answer key"
              >
                <span className="material-symbols-outlined text-sm">{regrading ? 'hourglass_top' : 'grading'}</span>
                <span>{regrading ? 'Regrading…' : 'Regrade Results'}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Floating Action Feedback Alerts */}
      {actionSuccess && (
        <div className="no-print max-w-4xl mx-auto mt-4 px-4">
          <div className="p-4 bg-emerald-950/70 border border-emerald-500/60 text-emerald-300 rounded-xl font-bold text-xs flex items-center justify-between shadow-lg animate-in fade-in duration-200">
            <div className="flex items-center gap-2.5">
              <span className="material-symbols-outlined text-emerald-400 text-lg">check_circle</span>
              <span>{actionSuccess}</span>
            </div>
            <button onClick={() => setActionSuccess(null)} className="text-emerald-400/80 hover:text-emerald-200 cursor-pointer">
              <span className="material-symbols-outlined text-sm">close</span>
            </button>
          </div>
        </div>
      )}

      {actionError && (
        <div className="no-print max-w-4xl mx-auto mt-4 px-4">
          <div className="p-4 bg-red-950/70 border border-red-500/60 text-red-300 rounded-xl font-bold text-xs flex items-center justify-between shadow-lg animate-in fade-in duration-200">
            <div className="flex items-center gap-2.5">
              <span className="material-symbols-outlined text-red-400 text-lg">error</span>
              <span>{actionError}</span>
            </div>
            <button onClick={() => setActionError(null)} className="text-red-400/80 hover:text-red-200 cursor-pointer">
              <span className="material-symbols-outlined text-sm">close</span>
            </button>
          </div>
        </div>
      )}

      {/* ── Printable Paper Container ── */}
      <div className="max-w-[850px] mx-auto my-8 bg-white border border-slate-200 shadow-2xl p-8 sm:p-14 rounded-2xl print:m-0 print:p-0 print:border-none print:shadow-none print:max-w-full">

        {/* Admin Proofreading Notice Banner */}
        {isDraft && (
          <div className="no-print mb-8 p-4 bg-amber-50/90 border-2 border-amber-300 rounded-xl text-amber-950 flex items-start justify-between gap-3.5 shadow-sm">
            <div className="flex items-start gap-3.5">
              <span className="material-symbols-outlined text-amber-600 text-2xl flex-shrink-0 mt-0.5">rate_review</span>
              <div className="flex-1">
                <h4 className="font-bold text-sm text-amber-900 flex items-center gap-2">
                  <span>Teacher Proofreading & Live Editing Console</span>
                  <span className="px-2 py-0.5 rounded bg-amber-200/80 text-amber-800 text-[10px] font-black uppercase tracking-wider">
                    Draft Mode
                  </span>
                </h4>
                <p className="text-xs text-amber-800 mt-1 leading-relaxed">
                  This question paper is staged as a <strong>Private Draft</strong>. You can inspect formulas, diagrams, answer keys, and solutions. Click the <strong>"Edit"</strong> button on any question to change text, insert LaTeX symbols via the Math Keyboard, replace diagrams, or modify options.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => navigate(`/admin/add-test?testId=${test?.id || id}`)}
                className="px-3 py-1.5 rounded-lg bg-[#034078] hover:bg-[#1282a2] text-white font-bold text-xs border border-[#034078] transition-colors cursor-pointer inline-flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-sm">add_circle</span>
                <span>Add Questions</span>
              </button>
              <button
                onClick={handleOpenEditPaper}
                className="px-3 py-1.5 rounded-lg bg-amber-200 hover:bg-amber-300 text-amber-900 font-bold text-xs border border-amber-400 transition-colors cursor-pointer shrink-0"
              >
                Edit Paper Info
              </button>
            </div>
          </div>
        )}

        {/* ── Test Paper Header ── */}
        <header className="border-b-2 border-slate-900 pb-6 mb-8 text-center relative group">
          {/* Top Brand Header */}
          <div className="flex items-center justify-between border-b border-slate-200 pb-4 mb-4">
            <div className="flex items-center gap-3">
              <img
                src={finalLogo}
                alt="IKSHATESTS"
                className="w-10 h-10 aspect-square object-cover rounded-[4px] shadow-sm"
              />
              <div className="h-10 flex flex-col justify-between items-center text-center leading-none select-none py-[1px]">
                <span className="text-[17px] font-black tracking-wider uppercase text-[#0a1128] leading-none">
                  IKSHATESTS
                </span>
                <span className="text-[11.5px] font-semibold tracking-normal text-[#034078] leading-none">
                  Pariksha Shikshak
                </span>
              </div>
            </div>

            <div className="text-right">
              <span className="inline-block px-3 py-1 bg-slate-100 text-[#0a1128] border border-slate-300 rounded-md text-[11px] font-black tracking-widest uppercase">
                {test.category?.toUpperCase() || 'MOCK ASSESSMENT'}
              </span>
              <p className="text-[10px] text-slate-500 font-mono mt-1">Official Mock Examination Paper</p>
            </div>
          </div>

          {/* Test Main Title */}
          <div className="flex items-center justify-center gap-2 mb-3">
            <h1 className="text-2xl sm:text-3xl font-black text-[#0a1128] tracking-tight uppercase">
              {test.title}
            </h1>
            <button
              onClick={handleOpenEditPaper}
              className="no-print p-1.5 text-slate-400 hover:text-[#034078] hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
              title="Edit Title and Specifications"
            >
              <span className="material-symbols-outlined text-lg">edit</span>
            </button>
          </div>

          {/* Key Specifications Grid */}
          <div className="grid grid-cols-3 gap-3 max-w-xl mx-auto py-2.5 px-4 bg-slate-50 border border-slate-200 rounded-xl text-center text-xs font-bold text-slate-700">
            <div>
              <span className="text-[10px] uppercase text-slate-500 block font-semibold">Total Questions</span>
              <span className="text-sm font-black text-slate-900">{questions.length} Questions</span>
            </div>
            <div className="border-x border-slate-200">
              <span className="text-[10px] uppercase text-slate-500 block font-semibold">Time Allowed</span>
              <span className="text-sm font-black text-slate-900">{test.duration_minutes || 180} Minutes</span>
            </div>
            <div>
              <span className="text-[10px] uppercase text-slate-500 block font-semibold">Maximum Marks</span>
              <span className="text-sm font-black text-slate-900">{questions.length * 4} Marks</span>
            </div>
          </div>

          {/* Instructions Box */}
          <div className="mt-4 p-3 bg-amber-50/70 border border-amber-200/80 rounded-lg text-left text-[11px] text-slate-700 leading-relaxed">
            <strong className="text-amber-900 uppercase font-black tracking-wider block mb-0.5">Instructions for Candidates:</strong>
            <ul className="list-disc pl-4 space-y-0.5 text-slate-600">
              <li>This examination paper consists of Multiple Choice Questions (MCQs) and/or Numerical Answer questions.</li>
              <li>Each correct response awards <strong>+4 Marks</strong>. Each incorrect MCQ incurs a penalty of <strong>-1 Mark</strong>. Unattempted questions award 0 marks.</li>
              <li>Use the diagrams and scientific notations provided to solve corresponding equations.</li>
            </ul>
          </div>
        </header>

        {/* ── Test Questions Section ── */}
        <main className="space-y-8">
          {subjectKeys.map((subjectName, subIdx) => {
            const subjectQuestions = subjectsMap[subjectName];
            return (
              <section key={subIdx} className="space-y-6">
                {/* Subject Section Divider */}
                <div className="bg-[#001f54] text-white px-4 py-2 rounded-lg flex items-center justify-between shadow-sm">
                  <h2 className="text-sm font-black uppercase tracking-wider">
                    Section {subIdx + 1}: {subjectName}
                  </h2>
                  <span className="text-[11px] font-semibold text-slate-200">
                    {subjectQuestions.length} Questions
                  </span>
                </div>

                {/* Questions in this subject */}
                <div className="space-y-6">
                  {(() => {
                    const sectionStart = subjectQuestions.length > 0 ? orderedQuestions.indexOf(subjectQuestions[0]) + 1 : 1;
                    const sectionEnd = sectionStart + subjectQuestions.length - 1;
                    return subjectQuestions.map((q, qIndex) => {
                      const globalIndex = orderedQuestions.indexOf(q) + 1;
                      const rawType = q.question_pattern || q.type;
                      const isNumerical = rawType?.toUpperCase() === 'NUMERICAL' || rawType?.toUpperCase() === 'INTEGER';
                      const hasOptions = Array.isArray(q.options) && q.options.length > 0;
                      const isDragging = String(draggedQuestionId) === String(q.id);
                      const isDragOver = String(dragOverQuestionId) === String(q.id);

                      return (
                        <article
                          key={q.id || qIndex}
                          draggable={!reordering}
                          onDragStart={(e) => handleDragStart(e, q)}
                          onDragOver={(e) => handleDragOver(e, q)}
                          onDrop={(e) => handleDrop(e, q)}
                          onDragEnd={handleDragEnd}
                          className={`p-5 rounded-xl border bg-white break-inside-avoid print:border-slate-300 print:p-4 print:mb-4 shadow-sm relative group transition-all ${isDragOver
                              ? 'border-[#1282a2] ring-2 ring-[#1282a2]/50 bg-cyan-50/30'
                              : 'border-slate-200 hover:border-[#1282a2]/40'
                            } ${isDragging ? 'opacity-50' : ''}`}
                          style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
                        >
                          {/* Question Header & Proofreading Edit Actions */}
                          <div className="flex items-start justify-between gap-3 mb-2.5">
                            <div className="flex items-center gap-2">
                              <span
                                className="no-print material-symbols-outlined text-base text-slate-400 hover:text-[#1282a2] cursor-grab active:cursor-grabbing select-none"
                                title="Drag to reorder within this section"
                              >
                                drag_indicator
                              </span>
                              <span className="hidden print:flex w-7 h-7 rounded-lg bg-[#16425b] text-white items-center justify-center font-black text-xs shrink-0 shadow-sm">
                                {globalIndex}
                              </span>
                              <input
                                type="number"
                                min={sectionStart}
                                max={sectionEnd}
                                disabled={reordering}
                                value={orderInputs[q.id] !== undefined ? orderInputs[q.id] : globalIndex}
                                onChange={(e) => setOrderInputs(prev => ({ ...prev, [q.id]: e.target.value }))}
                                onBlur={() => {
                                  if (orderInputs[q.id] !== undefined) {
                                    handleQuestionNumberSubmit(q, orderInputs[q.id], sectionStart, sectionEnd);
                                    setOrderInputs(prev => {
                                      const next = { ...prev };
                                      delete next[q.id];
                                      return next;
                                    });
                                  }
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.currentTarget.blur();
                                  } else if (e.key === 'Escape') {
                                    setOrderInputs(prev => {
                                      const next = { ...prev };
                                      delete next[q.id];
                                      return next;
                                    });
                                    e.currentTarget.blur();
                                  }
                                }}
                                className="no-print w-12 h-7 rounded-lg bg-[#16425b] text-white text-center font-black text-xs border border-[#1282a2]/50 focus:outline-none focus:ring-2 focus:ring-[#1282a2] shadow-sm"
                                title={`Change Question No. (${sectionStart}–${sectionEnd}) and press Enter`}
                                aria-label={`Question number for question ${globalIndex}`}
                              />
                              <span className="text-xs font-black uppercase text-[#16425b] tracking-wider">
                                Question {globalIndex}
                              </span>
                            </div>

                            <div className="flex items-center gap-2">
                              <div className="flex items-center gap-2 text-[10px] font-mono">
                                {q.chapter && (
                                  <span className="px-2 py-0.5 bg-slate-100 text-slate-700 border border-slate-200 rounded font-bold">
                                    {q.chapter}
                                  </span>
                                )}
                                {q.subtopic && (
                                  <span className="px-2 py-0.5 bg-cyan-50 text-cyan-800 border border-cyan-200 rounded font-bold">
                                    {q.subtopic}
                                  </span>
                                )}
                                {q.level && (
                                  <span className={`px-2 py-0.5 rounded font-bold border ${q.level === 'Easy'
                                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                      : q.level === 'Hard'
                                        ? 'bg-rose-50 text-rose-800 border-rose-200'
                                        : 'bg-amber-50 text-amber-800 border-amber-200'
                                    }`}>
                                    {q.level}
                                  </span>
                                )}
                                {q.exam_pattern && (
                                  <span className="px-2 py-0.5 bg-indigo-50 text-indigo-800 border border-indigo-200 rounded font-bold">
                                    {q.exam_pattern}
                                  </span>
                                )}
                                <span className="px-2 py-0.5 bg-slate-100 text-slate-600 border border-slate-200 rounded font-semibold uppercase">
                                  {isNumerical ? 'Numerical Value' : 'Single Correct (MCQ)'}
                                </span>
                              </div>

                              {/* Proofreading Action Buttons (Hidden on Print) */}
                              <div className="no-print flex items-center gap-1.5 ml-2">
                                <button
                                  onClick={() => handleOpenEditQuestion(q)}
                                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#034078]/10 hover:bg-[#034078]/20 text-[#034078] border border-[#034078]/30 font-bold text-xs cursor-pointer transition-all hover:scale-105 active:scale-95 shadow-sm"
                                  title={`Edit Question ${globalIndex}`}
                                >
                                  <span className="material-symbols-outlined text-sm">edit</span>
                                  <span>Edit</span>
                                </button>
                                <button
                                  onClick={() => handleDeleteQuestion(q.id)}
                                  className="p-1 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                                  title={`Delete Question ${globalIndex}`}
                                >
                                  <span className="material-symbols-outlined text-sm">delete</span>
                                </button>
                              </div>
                            </div>
                          </div>

                          {/* Question Text */}
                          <div className="text-sm text-slate-900 leading-relaxed font-medium mb-3">
                            <LatexRenderer text={q.text} />
                          </div>

                          {/* Question Image / Diagram */}
                          {q.image_url && (
                            <div className="my-3.5 p-2 bg-slate-50 border border-slate-200 rounded-lg flex justify-center max-h-[260px] overflow-hidden">
                              <img
                                src={q.image_url}
                                alt={`Diagram for Question ${globalIndex}`}
                                className="max-h-[240px] w-auto object-contain"
                              />
                            </div>
                          )}

                          {/* Sub-Text if present */}
                          {q.sub_text && (
                            <div className="text-sm text-slate-800 leading-relaxed font-medium my-2.5">
                              <LatexRenderer text={q.sub_text} />
                            </div>
                          )}

                          {/* Multiple Choice Options */}
                          {hasOptions && !isNumerical && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-3 pt-2 border-t border-slate-100">
                              {q.options.map((opt, optIdx) => {
                                const optLabel = String.fromCharCode(65 + optIdx);
                                const optText = typeof opt === 'object' && opt !== null ? (opt.text || '') : String(opt || '');
                                const optImg = typeof opt === 'object' && opt !== null ? opt.image_url : null;

                                return (
                                  <div
                                    key={optIdx}
                                    className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 bg-slate-50/60 text-xs text-slate-800"
                                  >
                                    <span className="w-5 h-5 rounded-full bg-[#16425b]/10 text-[#16425b] font-black flex items-center justify-center text-[10px] shrink-0 mt-0.5">
                                      {optLabel}
                                    </span>
                                    <div className="flex-1 font-medium leading-relaxed">
                                      <LatexRenderer text={optText} />
                                      {optImg && (
                                        <img src={optImg} alt={`Option ${optLabel}`} className="max-h-16 object-contain mt-1 rounded border border-slate-200" />
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {/* Numerical Answer Box Indicator */}
                          {isNumerical && (
                            <div className="mt-3 pt-2 border-t border-slate-100 flex items-center gap-3">
                              <span className="text-xs font-bold text-slate-600">Answer:</span>
                              <div className="w-32 h-8 border-2 border-dashed border-slate-300 rounded-md bg-slate-50 flex items-center justify-center text-xs text-slate-400 font-mono">
                                [ Enter Value ]
                              </div>
                            </div>
                          )}
                        </article>
                      );
                    });
                  })()}
                </div>
              </section>
            );
          })}
        </main>

        {/* ── Answer Key Section ── */}
        <section className="mt-12 pt-8 border-t-2 border-slate-900 break-inside-avoid" style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}>
          <div className="bg-[#001f54] text-white px-4 py-2.5 rounded-lg flex items-center justify-between mb-4 shadow-sm">
            <h2 className="text-sm font-black uppercase tracking-wider flex items-center gap-2">
              <span className="material-symbols-outlined text-base text-[#1282a2]">key</span>
              Official Answer Key
            </h2>
            <span className="text-xs text-[#fefcfb] font-mono">Master Evaluation Matrix</span>
          </div>

          <div className="border border-slate-200 rounded-xl overflow-hidden shadow-sm">
            <div className="grid grid-cols-5 sm:grid-cols-10 gap-px bg-slate-200 text-center text-xs">
              {orderedQuestions.map((q, idx) => {
                const ans = q.correct_answer || '—';
                return (
                  <div key={idx} className="bg-white p-2 flex flex-col items-center justify-center">
                    <span className="text-[10px] text-slate-500 font-mono font-bold">Q{idx + 1}</span>
                    <span className="font-black text-[#001f54] text-xs mt-0.5">
                      {ans}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* ── Solutions & Explanations Section ── */}
        {showSolutions && (
          <section className="mt-12 pt-8 border-t-2 border-slate-900 space-y-6">
            <div className="bg-[#001f54] text-white px-4 py-2.5 rounded-lg flex items-center justify-between shadow-sm">
              <h2 className="text-sm font-black uppercase tracking-wider flex items-center gap-2">
                <span className="material-symbols-outlined text-base text-[#1282a2]">psychology</span>
                Detailed Solutions & Step-by-Step Explanations
              </h2>
              <span className="text-xs text-[#fefcfb] font-mono">{questions.length} Explanations</span>
            </div>

            <div className="space-y-4">
              {orderedQuestions.map((q, idx) => {
                const isNumerical = (q.question_pattern || q.type)?.toUpperCase() === 'NUMERICAL' || (q.question_pattern || q.type)?.toUpperCase() === 'INTEGER';
                return (
                  <article
                    key={idx}
                    className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 break-inside-avoid shadow-sm"
                    style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
                  >
                    <div className="flex items-center justify-between pb-2 border-b border-slate-200/80 mb-2.5">
                      <div className="flex items-center gap-2">
                        <span className="w-6 h-6 rounded-md bg-[#001f54] text-white flex items-center justify-center font-black text-xs">
                          {idx + 1}
                        </span>
                        <h4 className="text-xs font-black text-[#001f54] uppercase">
                          Question {idx + 1} Solution
                        </h4>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-bold text-slate-600">Correct Answer:</span>
                          <span className="px-2.5 py-0.5 bg-emerald-100 text-emerald-800 border border-emerald-300 rounded font-black text-xs font-mono">
                            {q.correct_answer || 'Not Specified'}
                          </span>
                        </div>
                        <button
                          onClick={() => handleOpenEditQuestion(q)}
                          className="no-print flex items-center gap-1 text-[11px] font-bold text-[#034078] hover:text-[#1282a2] hover:underline cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-xs">edit</span>
                          Edit
                        </button>
                      </div>
                    </div>

                    {/* Explanation text */}
                    <div className="text-xs text-slate-700 leading-relaxed font-medium">
                      {q.explanation ? (
                        <LatexRenderer text={q.explanation} />
                      ) : (
                        <p className="text-slate-500 italic">
                          {isNumerical
                            ? `Substitute the known values from the problem statement into the governing formula to compute the exact numerical answer: ${q.correct_answer}.`
                            : `Refer to fundamental NCERT principles for ${q.subject || 'this subject'}${q.chapter ? ` (${q.chapter})` : ''}. Option ${q.correct_answer} is the mathematically and theoretically verified correct choice.`}
                        </p>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {/* ── Running Branded Footer (Appears on screen and across all printed pages) ── */}
        <footer className="mt-14 pt-6 border-t border-slate-300 flex flex-col sm:flex-row items-center justify-between gap-4 text-center sm:text-left select-none">
          <div className="flex items-center gap-2.5">
            <img
              src={finalLogo}
              alt="IKSHATESTS"
              className="w-8 h-8 aspect-square object-cover rounded-[4px] shadow-sm"
            />
            <div className="h-8 flex flex-col justify-between items-center text-center leading-none select-none py-[0.5px]">
              <span className="text-[14px] font-black tracking-wider uppercase text-[#0a1128] leading-none">
                IKSHATESTS
              </span>
              <span className="text-[9.5px] font-medium tracking-normal text-[#034078] leading-none">
                Pariksha Shikshak
              </span>
            </div>
          </div>

          <div className="text-right text-[10px] text-slate-500 font-mono">
            <p className="font-semibold text-slate-600">Architecture for JEE & NEET Success</p>
            <p>© {new Date().getFullYear()} IKSHATESTS • All Rights Reserved</p>
          </div>
        </footer>
      </div>

      {/* ── MODAL 1: Edit Paper Specifications (Compact No-Scroll Blueprint Editor) ── */}
      {showEditPaperModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-[#060913] border border-[#034078] rounded-2xl w-full max-w-4xl shadow-2xl overflow-hidden flex flex-col">
            <div className="px-5 py-3 bg-[#001f54]/60 border-b border-[#034078] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[#1282a2] text-xl">edit_document</span>
                <h3 className="font-bold text-white text-sm sm:text-base">Edit Test Details</h3>
              </div>
              <button
                type="button"
                onClick={handleClosePaperModal}
                className="text-slate-400 hover:text-white p-1 rounded-lg transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>

            <form onSubmit={handleSavePaperDetails} className="p-5 space-y-4 text-white max-h-[92vh] overflow-y-auto md:overflow-visible">
              {/* Row 1: Title + Duration + Schedule Date & Time */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                <div className="md:col-span-6 space-y-1">
                  <label className="text-[11px] font-bold uppercase text-[#fefcfb]/70 block">
                    Test Title
                  </label>
                  <input
                    type="text"
                    value={paperEditData.title}
                    onChange={e => setPaperEditData({ ...paperEditData, title: e.target.value })}
                    placeholder="e.g. JEE Full Mock Paper — April 2026"
                    required
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#034078]/60 bg-[#001f54]/50 text-white placeholder-[#fefcfb]/30 text-sm font-medium focus:outline-none focus:border-[#1282a2] transition-colors"
                  />
                </div>

                <div className="md:col-span-2 space-y-1">
                  <label className="text-[11px] font-bold uppercase text-[#fefcfb]/70 flex items-center gap-1">
                    <span className="material-symbols-outlined text-xs">schedule</span>
                    Duration (m)
                  </label>
                  <input
                    type="number"
                    value={paperEditData.duration_minutes}
                    onChange={e => setPaperEditData({ ...paperEditData, duration_minutes: e.target.value })}
                    min="1"
                    max="600"
                    required
                    className="w-full px-3 py-2.5 rounded-xl border border-[#034078]/60 bg-[#001f54]/50 text-white text-sm font-medium focus:outline-none focus:border-[#1282a2]"
                  />
                </div>

                <div className="md:col-span-4 space-y-1">
                  <label className="text-[11px] font-bold uppercase text-[#fefcfb]/70 flex items-center gap-1">
                    <span className="material-symbols-outlined text-xs">event</span>
                    Schedule
                    <span className="ml-1 px-1.5 py-0.5 bg-amber-950/60 text-amber-300 border border-amber-800/40 text-[9px] font-black rounded uppercase">Optional</span>
                  </label>
                  <input
                    type="datetime-local"
                    value={paperEditData.scheduled_at}
                    onChange={e => setPaperEditData({ ...paperEditData, scheduled_at: e.target.value })}
                    className="w-full px-3 py-2.5 rounded-xl border border-[#034078]/60 bg-[#001f54]/50 text-white text-sm font-medium focus:outline-none focus:border-[#1282a2] [color-scheme:dark]"
                  />
                </div>
              </div>

              {/* Row 2: Two Balanced Columns (Left: Exam Type & Section, Right: Subject & Live Preview) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Left Column: Exam Type + Section */}
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-bold uppercase text-[#fefcfb]/70 flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-xs">school</span>
                      Exam Type
                    </label>
                    <div className="grid grid-cols-2 gap-2.5">
                      {[
                        { id: 'jee', label: 'JEE', sub: 'Mains & Adv.', color: 'border-red-500/70 bg-red-950/40 text-red-300 shadow-sm', dot: 'bg-red-500' },
                        { id: 'neet', label: 'NEET', sub: 'UG Medical', color: 'border-[#1282a2] bg-[#1282a2]/20 text-[#1282a2] shadow-sm', dot: 'bg-[#1282a2]' },
                      ].map(exam => (
                        <button
                          key={exam.id}
                          type="button"
                          onClick={() => {
                            const allowed = exam.id === 'neet' ? ['Physics', 'Chemistry', 'Biology'] : ['Physics', 'Chemistry', 'Mathematics'];
                            setPaperEditData(prev => ({
                              ...prev,
                              examType: exam.id,
                              subject: allowed.includes(prev.subject) ? prev.subject : allowed[0]
                            }));
                          }}
                          className={`flex items-center gap-2.5 p-2.5 rounded-xl border-2 transition-all cursor-pointer text-left ${paperEditData.examType === exam.id
                              ? exam.color
                              : 'border-[#034078]/40 bg-[#001f54]/40 hover:border-[#1282a2]/40 text-[#fefcfb]/70'
                            }`}
                        >
                          <div className={`w-3 h-3 rounded-full flex-shrink-0 ${paperEditData.examType === exam.id ? exam.dot : 'bg-[#034078]'}`} />
                          <div className="flex-1 min-w-0">
                            <span className="font-black text-sm block leading-tight">{exam.label}</span>
                            <span className="text-[10px] font-medium opacity-70 truncate block">{exam.sub}</span>
                          </div>
                          {paperEditData.examType === exam.id && <span className="material-symbols-outlined text-base">check_circle</span>}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] font-bold uppercase text-[#fefcfb]/70 flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-xs">layers</span>
                      Section
                    </label>
                    <div className="flex flex-col gap-1.5">
                      {[
                        { id: 'full', label: 'Full-Length Mocks', icon: 'assignment' },
                        { id: 'pyq', label: 'Previous Year Papers', icon: 'history_edu' },
                        { id: 'chapter', label: 'Subject-wise Tests', icon: paperEditData.examType === 'neet' ? 'biotech' : 'category' },
                      ].map(sec => (
                        <button
                          key={sec.id}
                          type="button"
                          onClick={() => setPaperEditData(prev => ({ ...prev, sectionType: sec.id }))}
                          className={`flex items-center gap-2.5 px-3 py-2 rounded-xl border-2 transition-all cursor-pointer text-left ${paperEditData.sectionType === sec.id
                              ? 'border-[#1282a2] bg-[#1282a2]/15 text-[#1282a2] shadow-sm'
                              : 'border-[#034078]/40 bg-[#001f54]/40 hover:border-[#1282a2]/40 text-[#fefcfb]/70'
                            }`}
                        >
                          <span className={`material-symbols-outlined text-lg ${paperEditData.sectionType === sec.id ? 'text-[#1282a2]' : 'text-[#fefcfb]/60'}`}>{sec.icon}</span>
                          <span className="font-bold text-xs">{sec.label}</span>
                          {paperEditData.sectionType === sec.id && <span className="material-symbols-outlined text-sm ml-auto text-[#1282a2]">check_circle</span>}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Right Column: Conditional Subject Selector + Live Preview */}
                <div className="flex flex-col justify-between gap-3">
                  {paperEditData.sectionType === 'chapter' ? (
                    <div className="p-3 bg-[#001f54]/40 border border-[#1282a2]/40 rounded-xl space-y-2">
                      <label className="text-[11px] font-bold uppercase text-[#fefcfb]/70 flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-xs text-[#1282a2]">menu_book</span>
                        Select Subject
                        <span className="ml-1 px-1.5 py-0.5 bg-[#1282a2]/20 text-[#81c3d7] border border-[#1282a2]/40 text-[9px] font-black rounded uppercase">
                          Required
                        </span>
                      </label>
                      <div className="grid grid-cols-3 gap-2">
                        {(paperEditData.examType === 'neet'
                          ? ['Physics', 'Chemistry', 'Biology']
                          : ['Physics', 'Chemistry', 'Mathematics']
                        ).map(subj => (
                          <button
                            key={subj}
                            type="button"
                            onClick={() => setPaperEditData(prev => ({ ...prev, subject: subj }))}
                            className={`px-2.5 py-2 rounded-xl border-2 text-xs font-bold transition-all cursor-pointer ${paperEditData.subject === subj
                                ? 'border-[#1282a2] bg-[#1282a2]/20 text-white shadow-sm'
                                : 'border-[#034078]/40 bg-[#001f54]/40 text-[#fefcfb]/70 hover:border-[#1282a2]/40'
                              }`}
                          >
                            {subj}
                          </button>
                        ))}
                      </div>
                      <p className="text-[11px] text-cyan-300/80 font-medium">
                        Only <strong>{paperEditData.subject}</strong> questions are allowed in this test.
                      </p>
                    </div>
                  ) : (
                    <div className="p-3 bg-[#001f54]/25 border border-[#034078]/30 rounded-xl text-[11px] text-[#fefcfb]/55 space-y-1">
                      <p className="font-bold text-[#fefcfb]/70">Blueprint Notes</p>
                      <p>• Standard duration: JEE = 180 mins · NEET = 180 mins.</p>
                      <p>• Leave Schedule blank to make this exam immediately available once published.</p>
                    </div>
                  )}

                  <div className="p-3.5 bg-[#001f54]/60 border border-[#034078]/40 rounded-xl">
                    <p className="text-[10px] text-[#1282a2] font-black uppercase tracking-widest mb-2">Live Preview</p>
                    <div className="flex items-center gap-2 flex-wrap mb-1.5">
                      <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-black border uppercase ${paperEditData.examType === 'jee' ? 'bg-red-950/60 text-red-300 border-red-800/60' : 'bg-[#034078]/60 text-[#1282a2] border-[#1282a2]/40'
                        }`}>{paperEditData.examType.toUpperCase()}</span>
                      <span className="material-symbols-outlined text-sm text-[#fefcfb]/50">arrow_forward</span>
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black border bg-[#001f54] text-[#fefcfb]/80 border-[#034078]/60 uppercase">
                        {paperEditData.sectionType === 'full'
                          ? 'Full Mock'
                          : paperEditData.sectionType === 'pyq'
                            ? 'PYQ'
                            : `Subject-wise · ${paperEditData.subject}`}
                      </span>
                    </div>
                    <p className="text-xs font-bold text-white truncate">
                      {paperEditData.title || <span className="text-[#fefcfb]/40 italic font-normal">Test title will appear here</span>}
                    </p>
                    <p className="text-[10px] text-[#fefcfb]/60 mt-1">
                      {paperEditData.duration_minutes} mins · {questions.length} questions staged
                      {paperEditData.scheduled_at ? ` · Scheduled: ${new Date(paperEditData.scheduled_at).toLocaleString()}` : ''}
                    </p>
                  </div>
                </div>
              </div>

              <div className="pt-3 border-t border-[#034078]/50 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={handleClosePaperModal}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs rounded-xl cursor-pointer transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPaper}
                  className="px-5 py-2 bg-gradient-to-r from-[#1282a2] to-[#034078] hover:brightness-110 text-white font-bold text-xs rounded-xl shadow-lg cursor-pointer transition-all disabled:opacity-50 flex items-center gap-2"
                >
                  {savingPaper ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <span>Save Details</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL 2: Full Question Editor Modal with MathKeypad & Image Upload ── */}
      {editingQuestion && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
          <div className="bg-[#0a1128] border border-[#034078] rounded-2xl w-full max-w-3xl max-h-[92vh] shadow-2xl flex flex-col overflow-hidden text-white">
            {/* Modal Header */}
            <div className="px-6 py-4 bg-[#001f54]/80 border-b border-[#034078] flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <span className="flex items-center justify-center w-8 h-8 rounded-lg bg-[#1282a2]/20 border border-[#1282a2]/50 text-cyan-300 font-black text-sm">
                  #{questions.indexOf(editingQuestion) + 1}
                </span>
                <div>
                  <h3 className="font-bold text-white text-base flex items-center gap-2">
                    <span>Edit Question Content & Formulas</span>
                  </h3>
                  <p className="text-[11px] text-slate-300">
                    Proofreading edits will immediately update the printable paper and student test.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseQuestionModal}
                className="text-slate-400 hover:text-white p-1.5 rounded-lg transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-xl">close</span>
              </button>
            </div>

            {/* Modal Body (Scrollable) */}
            <form onSubmit={handleSaveQuestion} className="p-6 space-y-5 overflow-y-auto flex-1">
              {/* Row 1: Subject, Chapter, Sub-topic, Level, Exam Pattern, Question Pattern, Correct Answer */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3 bg-[#001f54]/30 p-3.5 rounded-xl border border-[#034078]/60">
                <div>
                  <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Subject</label>
                  <select
                    value={((test?.category || '').toLowerCase().includes('chapter') && test?.subject) ? test.subject : editFormData.subject}
                    disabled={Boolean((test?.category || '').toLowerCase().includes('chapter') && test?.subject)}
                    onChange={e => {
                      const sub = e.target.value;
                      const defChapter = NCERT_CHAPTERS[sub] ? NCERT_CHAPTERS[sub][0] : '';
                      setEditFormData({
                        ...editFormData,
                        subject: sub,
                        chapter: defChapter,
                        subtopic: ''
                      });
                    }}
                    className="w-full p-2 text-xs border border-[#034078] bg-[#001f54] text-white rounded-lg cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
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
                    value={editFormData.chapter || ''}
                    onChange={e => setEditFormData({ ...editFormData, chapter: e.target.value, subtopic: '' })}
                    className="w-full p-2 text-xs border border-[#034078] bg-[#001f54] text-white rounded-lg cursor-pointer truncate"
                  >
                    <option value="">Select Chapter</option>
                    {(NCERT_CHAPTERS[editFormData.subject] || []).map(ch => (
                      <option key={ch} value={ch}>{ch}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Sub-topic</label>
                  <select
                    value={editFormData.subtopic || ''}
                    onChange={e => setEditFormData({ ...editFormData, subtopic: e.target.value })}
                    className="w-full p-2 text-xs border border-[#034078] bg-[#001f54] text-white rounded-lg cursor-pointer truncate"
                  >
                    <option value="">General / Comprehensive</option>
                    {editFormData.subtopic && !getSubtopics(editFormData.subject, editFormData.chapter).includes(editFormData.subtopic) && (
                      <option value={editFormData.subtopic}>{editFormData.subtopic} (Custom)</option>
                    )}
                    {getSubtopics(editFormData.subject, editFormData.chapter).map(st => (
                      <option key={st} value={st}>{st}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Level</label>
                  <select
                    value={editFormData.level || 'Medium'}
                    onChange={e => setEditFormData({ ...editFormData, level: e.target.value })}
                    className="w-full p-2 text-xs border border-[#034078] bg-[#001f54] text-white rounded-lg cursor-pointer font-bold"
                  >
                    <option value="Easy">Easy</option>
                    <option value="Medium">Medium</option>
                    <option value="Hard">Hard</option>
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Exam Pattern</label>
                  <select
                    value={editFormData.exam_pattern || 'JEE Main'}
                    onChange={e => setEditFormData({ ...editFormData, exam_pattern: e.target.value })}
                    className="w-full p-2 text-xs border border-[#034078] bg-[#001f54] text-white rounded-lg cursor-pointer font-bold"
                  >
                    <option value="JEE Main">JEE Main</option>
                    <option value="JEE Advanced">JEE Advanced</option>
                    <option value="NEET">NEET</option>
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Question Pattern</label>
                  <select
                    value={editFormData.question_pattern || editFormData.type}
                    onChange={e => {
                      const val = e.target.value;
                      setEditFormData({ ...editFormData, question_pattern: val, type: val });
                    }}
                    className="w-full p-2 text-xs border border-[#034078] bg-[#001f54] text-white rounded-lg cursor-pointer font-bold"
                  >
                    <option value="MCQ">Single Correct (MCQ)</option>
                    <option value="NUMERICAL">Numerical Value</option>
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase text-[#fefcfb]/70 mb-1 block">Correct Answer</label>
                  {(editFormData.question_pattern || editFormData.type) === 'MCQ' ? (
                    <select
                      value={normalizeOptionLetter(editFormData.correct_answer) || 'A'}
                      onChange={e => setEditFormData({ ...editFormData, correct_answer: e.target.value })}
                      className="w-full p-2 text-xs border border-[#034078] bg-[#001f54] text-white rounded-lg cursor-pointer font-bold text-emerald-400"
                    >
                      <option value="A">Option A</option>
                      <option value="B">Option B</option>
                      <option value="C">Option C</option>
                      <option value="D">Option D</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={editFormData.correct_answer}
                      onChange={e => setEditFormData({ ...editFormData, correct_answer: e.target.value })}
                      placeholder="e.g. 4.5 or 12"
                      className="w-full p-2 text-xs border border-[#034078] bg-[#001f54] text-white rounded-lg font-mono"
                    />
                  )}
                </div>
              </div>

              {/* Question Text */}
              <div className="space-y-2">
                <SmartMathInput
                  mode="rich"
                  label="Question Content (Smart Ribbon & Math Toolbar)"
                  placeholder="e.g. Calculate the electric field $\vec{E}$ at a distance $r$ from an infinite wire..."
                  value={editFormData.text}
                  onChange={val => setEditFormData({ ...editFormData, text: val })}
                  minHeight="85px"
                />

                {/* Live Math Preview */}
                {editFormData.text && (
                  <div className="p-3 bg-[#001f54]/40 rounded-xl border border-[#034078]/50">
                    <p className="text-[10px] uppercase font-bold text-[#1282a2] mb-1">Live Math Preview:</p>
                    <div className="text-sm text-white leading-relaxed">
                      <LatexRenderer text={editFormData.text} />
                    </div>
                  </div>
                )}
              </div>

              {/* Main Question Diagram / Image Asset */}
              <div className="space-y-2 bg-[#001f54]/30 p-4 rounded-xl border border-[#034078]/50">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold uppercase text-[#fefcfb]/80 flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[#1282a2] text-sm">image</span>
                    Main Diagram / Image Asset
                  </label>
                  {editFormData.image_url && (
                    <button
                      type="button"
                      onClick={() => setEditFormData({ ...editFormData, image_url: '' })}
                      className="text-xs text-red-400 hover:text-red-300 flex items-center gap-1 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-sm">delete</span>
                      Remove Image
                    </button>
                  )}
                </div>

                {editFormData.image_url ? (
                  <div className="flex flex-col sm:flex-row items-center gap-4 p-2 bg-[#001f54]/40 rounded-lg border border-[#034078]/40">
                    <img
                      src={editFormData.image_url}
                      alt="Attached question asset"
                      className="max-h-36 object-contain rounded border border-[#034078]"
                    />
                    <div className="flex-1 space-y-2">
                      <p className="text-[11px] text-slate-300">Image successfully attached. You can replace it anytime.</p>
                      <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#1282a2] bg-[#1282a2]/20 hover:bg-[#1282a2]/30 text-cyan-300 text-xs font-bold cursor-pointer transition-all">
                        <span className="material-symbols-outlined text-sm">
                          {editImgUploading ? 'sync' : 'upload_file'}
                        </span>
                        <span>{editImgUploading ? 'Uploading...' : 'Replace Diagram'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={e => handleEditImageUpload(e, 'main')}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>
                ) : (
                  <label className="flex flex-col items-center justify-center w-full h-24 border-2 border-dashed border-[#034078] hover:border-[#1282a2] rounded-xl cursor-pointer bg-[#001f54]/20 hover:bg-[#001f54]/40 transition-all group">
                    <span className="material-symbols-outlined text-2xl text-slate-400 group-hover:text-cyan-300 mb-1">
                      {editImgUploading ? 'sync' : 'add_photo_alternate'}
                    </span>
                    <span className="text-xs font-bold text-slate-300 group-hover:text-white">
                      {editImgUploading ? 'Uploading Diagram...' : 'Click to Upload Diagram / Asset'}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={e => handleEditImageUpload(e, 'main')}
                      className="hidden"
                    />
                  </label>
                )}
              </div>

              {/* Sub-text (Below Image) */}
              <div className="space-y-2">
                <SmartMathInput
                  mode="rich"
                  label="Text Below Image (Optional, Smart Math Ribbon)"
                  placeholder="Optional text to display below the diagram"
                  value={editFormData.sub_text}
                  onChange={val => setEditFormData({ ...editFormData, sub_text: val })}
                  minHeight="55px"
                />
              </div>

              {/* Options Section (If MCQ) */}
              {editFormData.type === 'MCQ' && (
                <div className="space-y-3 pt-3 border-t border-[#034078]/50">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold uppercase text-[#fefcfb]/80 block">
                      Multiple Choice Options (A, B, C, D)
                    </label>
                    <span className="text-[10px] text-slate-400">WYSIWYG Math Inputs</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {editFormData.options.map((opt, oIdx) => (
                      <div
                        key={oIdx}
                        className={`p-3 rounded-xl border transition-all min-w-0 overflow-hidden ${activeEditOptionIndex === oIdx
                            ? 'border-[#1282a2] bg-[#001f54]/70 shadow-md'
                            : 'border-[#034078]/60 bg-[#001f54]/30'
                          }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-6 h-6 rounded-md bg-[#1282a2]/20 border border-[#1282a2]/40 text-cyan-300 font-bold text-xs flex items-center justify-center shrink-0">
                            {String.fromCharCode(65 + oIdx)}
                          </span>
                          <div className="flex-1 min-w-0 overflow-hidden">
                            <SmartMathInput
                              mode="option"
                              placeholder={`Option ${String.fromCharCode(65 + oIdx)} value...`}
                              value={opt.text}
                              onChange={val => {
                                const nextOpts = [...editFormData.options];
                                nextOpts[oIdx] = { ...nextOpts[oIdx], text: val };
                                setEditFormData({ ...editFormData, options: nextOpts });
                              }}
                              minHeight="40px"
                            />
                          </div>
                          {/* Option Image Upload Button */}
                          <label
                            className={`w-8 h-8 flex items-center justify-center rounded-lg border border-dashed cursor-pointer transition-colors shrink-0 ${opt.image_url
                                ? 'bg-emerald-950/40 border-emerald-500/50 text-emerald-400'
                                : 'border-[#034078] hover:border-[#1282a2] bg-[#001f54] text-slate-400'
                              }`}
                            title={`Upload diagram for Option ${String.fromCharCode(65 + oIdx)}`}
                          >
                            <span className="material-symbols-outlined text-base">
                              {editOptUploading === oIdx ? 'sync' : opt.image_url ? 'check_circle' : 'add_photo_alternate'}
                            </span>
                            <input
                              type="file"
                              accept="image/*"
                              onChange={e => handleEditImageUpload(e, 'option', oIdx)}
                              className="hidden"
                            />
                          </label>
                        </div>

                        {/* Option Image Preview & Remove */}
                        {opt.image_url && (
                          <div className="flex items-center gap-2 pl-8 pt-1">
                            <img
                              src={opt.image_url}
                              alt={`Option ${String.fromCharCode(65 + oIdx)}`}
                              className="max-h-12 border border-[#034078] rounded object-contain"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const nextOpts = [...editFormData.options];
                                nextOpts[oIdx] = { ...nextOpts[oIdx], image_url: null };
                                setEditFormData({ ...editFormData, options: nextOpts });
                              }}
                              className="text-[10px] text-red-400 hover:underline cursor-pointer"
                            >
                              Remove Image
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Solution / Explanation */}
              <div className="space-y-2 pt-3 border-t border-[#034078]/50">
                <SmartMathInput
                  mode="rich"
                  label="Detailed Solution & Step-by-Step Explanation (Smart Math Ribbon)"
                  placeholder="Provide step-by-step mathematical reasoning for students..."
                  value={editFormData.explanation}
                  onChange={val => setEditFormData({ ...editFormData, explanation: val })}
                  minHeight="75px"
                />
                {editFormData.explanation && (
                  <div className="p-3 bg-[#001f54]/40 rounded-xl border border-[#034078]/50">
                    <p className="text-[10px] uppercase font-bold text-[#1282a2] mb-1">Solution Preview:</p>
                    <div className="text-xs text-slate-200 leading-relaxed">
                      <LatexRenderer text={editFormData.explanation} />
                    </div>
                  </div>
                )}
              </div>

              {/* Modal Footer Buttons */}
              <div className="pt-4 border-t border-[#034078] flex items-center justify-between shrink-0">
                <button
                  type="button"
                  onClick={() => handleDeleteQuestion(editingQuestion.id)}
                  className="px-3.5 py-2 text-red-400 hover:text-red-300 hover:bg-red-950/30 rounded-xl text-xs font-bold border border-red-900/50 cursor-pointer flex items-center gap-1.5 transition-colors"
                >
                  <span className="material-symbols-outlined text-sm">delete</span>
                  <span>Delete Question</span>
                </button>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleCloseQuestionModal}
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs rounded-xl cursor-pointer transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingQuestion}
                    className="px-6 py-2.5 bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white font-bold text-xs uppercase tracking-wider rounded-xl shadow-lg cursor-pointer transition-all disabled:opacity-50 flex items-center gap-2"
                  >
                    {savingQuestion ? (
                      <>
                        <div className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                        <span>Saving Changes...</span>
                      </>
                    ) : (
                      <>
                        <span className="material-symbols-outlined text-sm">save</span>
                        <span>Save Question Changes</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Reschedule & Republish Modal ── */}
      {rescheduleModal && (
        <div className="no-print fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#0b0f19] border border-slate-800 rounded-2xl w-full max-w-lg overflow-hidden shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="p-6 border-b border-slate-900 flex justify-between items-center">
              <div className="flex items-center gap-2.5">
                <span className="material-symbols-outlined text-emerald-400 text-2xl">event_repeat</span>
                <h3 className="font-headline font-bold text-lg text-slate-100">Reschedule &amp; Republish Test</h3>
              </div>
              <button
                type="button"
                onClick={() => setRescheduleModal(null)}
                className="p-1 rounded-lg text-slate-500 hover:text-slate-300 border-none bg-transparent cursor-pointer"
              >
                <span className="material-symbols-outlined text-xl">close</span>
              </button>
            </div>
            <form onSubmit={handleRepublishSubmit} className="p-6 space-y-4">
              <div>
                <label className="text-[10px] font-mono font-bold uppercase text-slate-400 tracking-wider block mb-1.5">
                  Exam Title
                </label>
                <input
                  type="text"
                  required
                  value={rescheduleModal.title}
                  onChange={(e) => setRescheduleModal({ ...rescheduleModal, title: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-[10px] font-mono font-bold uppercase text-slate-400 tracking-wider">
                      New Schedule (Local Time)
                    </label>
                    {rescheduleModal.scheduled_at && (
                      <button
                        type="button"
                        onClick={() => setRescheduleModal({ ...rescheduleModal, scheduled_at: '' })}
                        className="text-[10px] text-cyan-400 hover:underline font-mono bg-transparent border-none p-0 cursor-pointer"
                      >
                        Make Immediate
                      </button>
                    )}
                  </div>
                  <input
                    type="datetime-local"
                    value={rescheduleModal.scheduled_at}
                    onChange={(e) => setRescheduleModal({ ...rescheduleModal, scheduled_at: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-100 font-mono focus:outline-none focus:border-emerald-500 [color-scheme:dark]"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-mono font-bold uppercase text-slate-400 tracking-wider block mb-1.5">
                    Duration (Minutes)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="600"
                    value={rescheduleModal.duration_minutes}
                    onChange={(e) => setRescheduleModal({ ...rescheduleModal, duration_minutes: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-100 font-mono focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
              <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-amber-950/20 border border-amber-700/40 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(rescheduleModal.resetAttempts)}
                  onChange={(e) => setRescheduleModal({ ...rescheduleModal, resetAttempts: e.target.checked })}
                  className="mt-0.5 accent-amber-400 cursor-pointer"
                />
                <div className="text-xs">
                  <div className="font-bold text-amber-200">Reset previous student attempts</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    Clears prior submissions for this test so students can retake it fresh. Leave unchecked to keep existing scores.
                  </div>
                </div>
              </label>
              <div className="pt-4 border-t border-slate-900 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setRescheduleModal(null)}
                  className="px-4 py-2.5 rounded-xl border border-slate-800 text-slate-400 text-xs font-bold uppercase cursor-pointer bg-transparent"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isRepublishing}
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black uppercase cursor-pointer border-none inline-flex items-center gap-2 disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-sm">{isRepublishing ? 'hourglass_top' : 'rocket_launch'}</span>
                  <span>{isRepublishing ? 'Republishing…' : 'Confirm & Republish'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Print-specific CSS styles ── */}
      <style>{`
        @media print {
          @page {
            size: A4 portrait;
            margin: 12mm 12mm 16mm 12mm;
          }
          body {
            background-color: white !important;
            color: black !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .no-print {
            display: none !important;
          }
          article, section {
            page-break-inside: avoid !important;
            break-inside: avoid !important;
          }
        }
      `}</style>
    </div>
  );
}
