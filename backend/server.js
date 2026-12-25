require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const { GoogleGenAI } = require('@google/genai');
const OpenAI = require('openai');
const mammoth = require('mammoth');
const { supabaseAdmin } = require('./config/supabase');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const cp = require('child_process');

const upload = multer({ storage: multer.memoryStorage() });
let ai = null;
if (process.env.GEMINI_API_KEY) {
  ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
}

let openaiClient = null;
if (process.env.OPENAI_API_KEY) {
  openaiClient = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
}

const app = express();

// Dynamic CORS configuration allowing localhost, process.env.FRONTEND_URL, and cloud deployment domains
const allowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://localhost:3000',
  process.env.FRONTEND_URL
].filter(Boolean);

app.use(cors({
  origin: function (origin, callback) {
    // Allow requests with no origin (like mobile apps, curl, server-to-server)
    if (!origin) return callback(null, true);

    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    // Dynamically permit onrender.com, vercel.app, netlify.app subdomains
    if (
      origin.endsWith('.onrender.com') ||
      origin.endsWith('.vercel.app') ||
      origin.endsWith('.netlify.app')
    ) {
      return callback(null, true);
    }

    // Fallback for seamless deployment without CORS blocks
    return callback(null, true);
  },
  credentials: true
}));
app.use(express.json({ limit: '50mb' }));

// ============================================================================
// Site-Wide Audit Log & Exam Draft-Save Storage (Supabase + Local JSON Fallback)
// ============================================================================
const auditLogsFilePath = path.join(__dirname, 'audit_logs.json');
const testDraftsFilePath = path.join(__dirname, 'test_drafts.json');
let auditTableRetryAfter = 0;
let draftsTableAvailable = true;
const AUDIT_TABLE_RETRY_MS = 60 * 1000;

const ALLOWED_AUDIT_EVENTS = new Set([
  'LOGIN',
  'LOGOUT',
  'SESSION_RESUMED',
  'TEST_STARTED',
  'EXPORT_ANALYTICS_EXCEL',
  'VIEW_TEST_PAPER_PDF',
  'ADMIN_TAB_VIEW',
  'REORDER_QUESTIONS',
  'DRAFT_INSPECTED'
]);

function isAuditTableReady() {
  return Date.now() >= auditTableRetryAfter;
}

function readJsonFileSafe(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return parsed ?? fallback;
    }
  } catch (err) {
    console.error(`[JSON_READ_ERROR] ${path.basename(filePath)}:`, err.message);
  }
  return fallback;
}

function writeJsonFileSafe(filePath, data) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    console.error(`[JSON_WRITE_ERROR] ${path.basename(filePath)}:`, err.message);
  }
}

function sanitizeAuditDetails(obj) {
  if (!obj || typeof obj !== 'object') return {};
  const redactedKeys = new Set(['password', 'raw_password', 'encrypted_password', 'token', 'access_token', 'refresh_token', 'questions', 'newquestions']);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (redactedKeys.has(k.toLowerCase())) {
      out[k] = Array.isArray(v) ? `[${v.length} items]` : '[REDACTED]';
    } else if (Array.isArray(v) && v.length > 10) {
      out[k] = `[${v.length} items]`;
    } else if (typeof v === 'string' && v.length > 300) {
      out[k] = v.slice(0, 300) + '…';
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = `[object:${Object.keys(v).length}]`;
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function recordAuditLog({
  actorId = null,
  actorEmail = null,
  actorName = null,
  actorRole = null,
  action,
  method = null,
  reqPath = null,
  statusCode = null,
  entityType = null,
  entityId = null,
  details = {},
  ip = null
}) {
  const normalizedRole = actorRole
    ? String(actorRole).toLowerCase()
    : (actorEmail || actorId ? 'student' : 'system');

  const mergedDetails = actorName && !(details && details.actor_name)
    ? { ...(details || {}), actor_name: String(actorName) }
    : (details || {});

  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    created_at: new Date().toISOString(),
    actor_id: actorId ? String(actorId) : null,
    actor_email: actorEmail ? String(actorEmail).toLowerCase() : null,
    actor_name: actorName ? String(actorName) : null,
    actor_role: normalizedRole,
    action: action || 'ACTIVITY',
    method,
    path: reqPath,
    status_code: statusCode,
    entity_type: entityType,
    entity_id: entityId ? String(entityId) : null,
    details: mergedDetails,
    ip_address: ip || null
  };

  // Always write to rolling local audit log file as backup (max 5000 entries)
  const existing = readJsonFileSafe(auditLogsFilePath, []);
  const list = Array.isArray(existing) ? existing : [];
  list.unshift(entry);
  if (list.length > 5000) list.length = 5000;
  writeJsonFileSafe(auditLogsFilePath, list);

  if (isAuditTableReady()) {
    try {
      const insertPayload = {
        actor_id: entry.actor_id,
        actor_email: entry.actor_email,
        actor_name: entry.actor_name,
        actor_role: entry.actor_role,
        action: entry.action,
        method: entry.method,
        path: entry.path,
        status_code: entry.status_code,
        entity_type: entry.entity_type,
        entity_id: entry.entity_id,
        details: entry.details,
        ip_address: entry.ip_address
      };
      let { error } = await supabaseAdmin.from('audit_logs').insert(insertPayload);

      // Graceful compatibility if older audit_logs table doesn't have actor_name yet
      if (error && error.message && error.message.includes('actor_name')) {
        const { actor_name, ...legacyPayload } = insertPayload;
        const retry = await supabaseAdmin.from('audit_logs').insert(legacyPayload);
        error = retry.error;
      }

      if (error) {
        if (error.code === '42P01' || error.code === 'PGRST205' || (error.message && error.message.includes('audit_logs'))) {
          auditTableRetryAfter = Date.now() + AUDIT_TABLE_RETRY_MS;
          console.warn('[AUDIT_LOG_FALLBACK] Supabase audit_logs unavailable; retrying in 60s:', error.message);
        } else {
          console.error('[AUDIT_LOG_INSERT_ERROR]', error.message);
        }
      }
    } catch (e) {
      auditTableRetryAfter = Date.now() + AUDIT_TABLE_RETRY_MS;
    }
  }
}

async function saveTestDraft({ testId, userId = null, email = null, answers = {}, canonicalAnswers = {}, currentQ = 0, timeLeft = null, status = [], submitted = false }) {
  const actorKey = userId || (email ? email.toLowerCase() : 'anonymous');
  const draftKey = `${actorKey}::${testId}`;
  const nowIso = new Date().toISOString();
  const payload = {
    draft_key: draftKey,
    test_id: String(testId),
    user_id: userId ? String(userId) : null,
    email: email ? String(email).toLowerCase() : null,
    answers: answers || {},
    canonical_answers: canonicalAnswers || {},
    current_q: currentQ || 0,
    time_left: timeLeft,
    status: Array.isArray(status) ? status : [],
    submitted: Boolean(submitted),
    updated_at: nowIso
  };

  const draftsMap = readJsonFileSafe(testDraftsFilePath, {});
  draftsMap[draftKey] = payload;
  writeJsonFileSafe(testDraftsFilePath, draftsMap);

  if (draftsTableAvailable) {
    try {
      const { error } = await supabaseAdmin
        .from('test_drafts')
        .upsert(payload, { onConflict: 'draft_key' });
      if (error && (error.code === '42P01' || error.code === 'PGRST205' || (error.message && error.message.includes('test_drafts')))) {
        draftsTableAvailable = false;
      }
    } catch (e) { }
  }
  return payload;
}

async function getTestDraft({ testId, userId = null, email = null }) {
  const actorKey = userId || (email ? email.toLowerCase() : 'anonymous');
  const draftKey = `${actorKey}::${testId}`;

  if (draftsTableAvailable) {
    try {
      const { data, error } = await supabaseAdmin
        .from('test_drafts')
        .select('*')
        .eq('draft_key', draftKey)
        .maybeSingle();
      if (!error && data) return data;
      if (error && (error.code === '42P01' || error.code === 'PGRST205' || (error.message && error.message.includes('test_drafts')))) {
        draftsTableAvailable = false;
      }
    } catch (e) { }
  }

  const draftsMap = readJsonFileSafe(testDraftsFilePath, {});
  return draftsMap[draftKey] || null;
}

// Global Audit Middleware for all mutating /api requests (excluding high-frequency /draft saves & explicit /audit/event)
app.use('/api', (req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return next();
  }
  if (req.path.endsWith('/draft') || req.path === '/audit/event') {
    return next();
  }
  res.on('finish', () => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const headerEmail = req.headers['x-actor-email'] ? String(req.headers['x-actor-email']).trim() : null;
    const headerId = req.headers['x-actor-id'] ? String(req.headers['x-actor-id']).trim() : null;
    const headerRole = req.headers['x-actor-role'] ? String(req.headers['x-actor-role']).trim().toLowerCase() : null;
    const headerName = req.headers['x-actor-name'] ? String(req.headers['x-actor-name']).trim() : null;

    const actorEmail = headerEmail || body.email || body.adminEmail || null;
    const actorId = headerId || body.userId || body.adminId || null;
    const actorName = headerName || body.actorName || body.full_name || body.name || null;
    const isAdminRoute = req.originalUrl.startsWith('/api/admin');
    const resolvedRole = headerRole || (isAdminRoute ? 'admin' : (actorEmail || actorId ? 'student' : 'system'));
    const action = `${req.method} ${req.originalUrl.split('?')[0]}`;

    recordAuditLog({
      actorId,
      actorEmail,
      actorName,
      actorRole: resolvedRole,
      action,
      method: req.method,
      reqPath: req.originalUrl,
      statusCode: res.statusCode,
      entityType: isAdminRoute ? 'admin_action' : 'api_activity',
      entityId: req.params?.id || body.testId || null,
      details: sanitizeAuditDetails(body),
      ip: req.ip || req.headers['x-forwarded-for'] || null
    });
  });
  next();
});

// Helper to normalize MCQ correct answers to single characters 'A', 'B', 'C', 'D'
function normalizeOptionLetter(val) {
  if (val === undefined || val === null) return '';
  const s = String(val).trim();
  if (!s) return '';
  if (/^[a-dA-D]$/.test(s)) return s.toUpperCase();
  const match = s.match(/option\s*([a-dA-D1-4])/i);
  if (match) {
    const char = match[1].toUpperCase();
    if (/^[1-4]$/.test(char)) return String.fromCharCode(64 + parseInt(char, 10));
    return char;
  }
  if (/^[0-3]$/.test(s)) return String.fromCharCode(65 + parseInt(s, 10));
  if (/^[1-4]$/.test(s)) return String.fromCharCode(64 + parseInt(s, 10));
  return s;
}

// -----------------------
// LIVE SUPABASE ROUTES
// -----------------------

// 0. Health Check Root Endpoint for Cloud Deployments (Render / Vercel / Railway)
app.get('/', (req, res) => {
  res.status(200).json({ message: 'IKSHATESTS API is running smoothly!' });
});

app.get('/api/ping', (req, res) => {
  res.json({ status: "ok", message: "IkshaTests API Bridge is ACTIVE" });
});

// 1. Auth Legacy Check (Supabase Auth handles this now on the frontend, 
// but we keep this for backwards compatibility or custom logic if needed)
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  console.log(`[AUTH] Legacy login attempt for: ${email}`);
  res.status(410).json({ error: "Please use the Supabase Auth system." });
});

// 2a. Public test listing by category (for JEE/NEET library pages)
app.get('/api/tests', async (req, res) => {
  try {
    const { category } = req.query;
    let query = supabaseAdmin
      .from('tests')
      .select('*, questions(id)')
      .order('created_at', { ascending: false });
    if (category) {
      query = query.in('category', [category, `${category}__closed`]);
    }
    const { data, error } = await query;
    if (error) throw error;

    // Filter out draft / staged tests from students
    const publishedTests = (data || []).filter(t => {
      if (t.status === 'draft' || t.status === 'staged') return false;
      if (t.category && t.category.includes('__draft')) return false;
      return true;
    });

    const testsWithCount = publishedTests.map(t => {
      const isClosed = t.status === 'closed' || (t.category && t.category.includes('__closed'));
      return {
        ...t,
        category: t.category ? t.category.replace('__closed', '') : t.category,
        status: isClosed ? 'closed' : 'published',
        is_closed: isClosed,
        question_count: t.questions ? t.questions.length : 0
      };
    });
    res.json(testsWithCount);
  } catch (err) {
    console.error("[LIST_TESTS_ERROR]", err.message);
    res.status(500).json({ error: "Failed to fetch tests." });
  }
});

// 2. Exam Fetch (LIVE)
app.get('/api/tests/:id', async (req, res) => {
  try {
    const { id } = req.params;

    // First, try to find the test metadata
    const { data: test, error: testError } = await supabaseAdmin
      .from('tests')
      .select('*')
      .or(`id.eq.${id},title.eq.${id}`) // Allow fetching by UUID or Title
      .single();

    if (testError || !test) {
      // Fallback for demo: if ID is "JEE-MOCK-1", we just return our seeded test
      const { data: fallbackTest } = await supabaseAdmin
        .from('tests')
        .select('*')
        .limit(1)
        .single();

      if (!fallbackTest) return res.status(404).json({ error: "No tests found in database." });

      const { data: questions } = await supabaseAdmin
        .from('questions')
        .select('*')
        .eq('test_id', fallbackTest.id)
        .order('created_at', { ascending: true });

      return res.json({ testId: fallbackTest.id, title: fallbackTest.title, scheduled_at: fallbackTest.scheduled_at || null, questions });
    }

    // Block students if test is currently staged in draft mode or closed
    if (test.status === 'draft' || (test.category && test.category.includes('__draft'))) {
      return res.status(403).json({ error: "This exam paper is currently staged in draft mode for teacher proofreading and has not been published yet." });
    }
    if (test.status === 'closed' || (test.category && test.category.includes('__closed'))) {
      return res.status(403).json({ error: "This exam has been closed by the administrator and is no longer accepting attempts." });
    }

    // Fetch questions for this specific test
    const { data: questions, error: qError } = await supabaseAdmin
      .from('questions')
      .select('*')
      .eq('test_id', test.id)
      .order('created_at', { ascending: true });

    if (qError) throw qError;

    res.json({ testId: test.id, title: test.title, scheduled_at: test.scheduled_at || null, questions });
  } catch (err) {
    console.error("[FETCH_ERROR]", err.message);
    res.status(500).json({ error: "Failed to fetch test questions." });
  }
});

// 3. Admin Analytics (LIVE)
app.get('/api/admin/stats', async (req, res) => {
  try {
    // Real-time counts from the database
    const { count: studentCount } = await supabaseAdmin.from('profiles').select('*', { count: 'exact', head: true }).eq('role', 'student');
    const { count: testCount } = await supabaseAdmin.from('submissions').select('*', { count: 'exact', head: true });

    // Calculate average score
    const { data: subData } = await supabaseAdmin.from('submissions').select('score');
    const avgScore = subData.length > 0
      ? Math.round(subData.reduce((acc, curr) => acc + curr.score, 0) / subData.length)
      : 0;

    res.json({
      activeStudents: studentCount || 0,
      testsSubmitted: testCount || 0,
      avgScore: avgScore
    });
  } catch (err) {
    console.error("[STATS_ERROR]", err.message);
    res.json({ activeStudents: 0, testsSubmitted: 0, avgScore: 0 }); // Fallback
  }
});

// In-memory logs for Exambot proctoring violations
const exambotViolations = [
  { id: 1, email: "rahul.sharma@gmail.com", testTitle: "JEE Ultimate Mock #1", violation: "Tab switch detected", timestamp: new Date(Date.now() - 3600000 * 2).toISOString(), severity: "HIGH" },
  { id: 2, email: "priya.patel@gmail.com", testTitle: "NEET Prep Booster #3", violation: "Multiple monitors detected", timestamp: new Date(Date.now() - 3600000).toISOString(), severity: "CRITICAL" },
  { id: 3, email: "amit.verma@outlook.com", testTitle: "JEE Ultimate Mock #1", violation: "SEB integrity verification bypass", timestamp: new Date(Date.now() - 600000).toISOString(), severity: "MEDIUM" }
];

// 5. Generate and download Safe Exam Browser (.seb) config file
app.get('/api/seb/config', (req, res) => {
  const testId = req.query.testId || '';
  const referer = req.headers.referer || 'http://localhost:5173/';
  let origin = 'http://localhost:5173/';
  try {
    const parsedUrl = new URL(referer);
    origin = parsedUrl.origin;
  } catch (e) {
    console.error("[SEB_CONFIG] Failed to parse referer:", referer, e.message);
  }
  if (!origin.endsWith('/')) {
    origin += '/';
  }
  const targetUrl = testId ? `${origin}test/${testId}` : origin;

  // Generate a standard unencrypted plist XML for SEB
  // Note: All keys inside the <dict> block MUST be sorted alphabetically for SEB to parse them correctly.
  const sebConfigXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>allowPreferencesWindow</key>
	<false/>
	<key>allowQuit</key>
	<true/>
	<key>allowSwitchToApplications</key>
	<false/>
	<key>allowVirtualMachine</key>
	<false/>
	<key>browserWindowWebView</key>
	<integer>3</integer>
	<key>originatorVersion</key>
	<string>SEB_Win_3.3.2</string>
	<key>prohibitScreenshot</key>
	<true/>
	<key>quitURL</key>
	<string>${origin}</string>
	<key>sendBrowserExamKey</key>
	<true/>
	<key>startURL</key>
	<string>${targetUrl}</string>
</dict>
</plist>`;

  res.setHeader('Content-Disposition', 'attachment; filename="ikshatests.seb"');
  res.setHeader('Content-Type', 'application/x-safeexambrowser-config');
  res.send(sebConfigXml);
});

// 6. Submit Exam Results and Log Violations
app.post('/api/submissions', async (req, res) => {
  try {
    const { testId, userId, email, score, correctCount, wrongCount, skippedCount, answers, proctoring } = req.body;

    console.log(`[SUBMISSION] Received test submission for ${email || 'Anonymous'}, Score: ${score}`);

    let profileId = userId;
    if (!profileId) {
      // Find matching profile
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .eq('email', email || 'karthiksaianala@gmail.com')
        .limit(1)
        .single();
      if (profile) {
        profileId = profile.id;
      } else {
        const { data: anyProfile } = await supabaseAdmin
          .from('profiles')
          .select('id')
          .limit(1)
          .single();
        profileId = anyProfile ? anyProfile.id : null;
      }
    }

    let submissionResult = null;
    if (profileId) {
      const { data, error } = await supabaseAdmin
        .from('submissions')
        .insert({
          user_id: profileId,
          test_id: testId,
          score: score,
          correct_count: correctCount,
          wrong_count: wrongCount,
          skipped_count: skippedCount,
          answers: {
            responses: answers,
            proctoring: proctoring || {}
          }
        })
        .select()
        .single();

      if (error) {
        console.error("[SUBMISSION_DB_ERROR]", error.message);
      } else {
        submissionResult = data;
      }
    }

    // Log violations to Exambot
    if (proctoring && proctoring.violations && proctoring.violations.length > 0) {
      const { data: test } = await supabaseAdmin
        .from('tests')
        .select('title')
        .eq('id', testId)
        .single();

      const testTitle = test ? test.title : "Mock Exam";

      proctoring.violations.forEach(v => {
        exambotViolations.unshift({
          id: exambotViolations.length + 1,
          email: email || "student@ikshatests.com",
          testTitle: testTitle,
          violation: v.reason || "Proctoring Alert",
          timestamp: v.timestamp || new Date().toISOString(),
          severity: v.severity || "HIGH"
        });
      });
    }

    // Preserve / mark any saved draft as submitted so answers remain recoverable in test_drafts
    if (testId && (profileId || email)) {
      const existingDraft = await getTestDraft({ testId, userId: profileId, email });
      if (existingDraft) {
        await saveTestDraft({
          ...existingDraft,
          testId,
          userId: profileId || existingDraft.user_id,
          email: email || existingDraft.email,
          submitted: true
        });
      }
    }

    res.json({ success: true, submission: submissionResult });
  } catch (err) {
    console.error("[SUBMISSION_POST_ERROR]", err.message);
    res.status(500).json({ error: "Failed to process test submission." });
  }
});

// 6.1 Save live exam draft (debounced from TestConsole so student answers are never lost)
app.post('/api/tests/:id/draft', async (req, res) => {
  try {
    const { id } = req.params;
    const { userId, email, answers, canonicalAnswers, currentQ, timeLeft, status } = req.body || {};
    if (!userId && !email) {
      return res.status(400).json({ error: 'userId or email is required to save exam draft' });
    }
    const saved = await saveTestDraft({
      testId: id,
      userId,
      email,
      answers,
      canonicalAnswers,
      currentQ,
      timeLeft,
      status,
      submitted: false
    });
    res.json({ success: true, updated_at: saved.updated_at });
  } catch (err) {
    console.error('[SAVE_DRAFT_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to save exam draft' });
  }
});

// 6.2 Fetch latest exam draft for recovery on refresh / crash
app.get('/api/tests/:id/draft', async (req, res) => {
  try {
    const { id } = req.params;
    const { userId, email } = req.query;
    if (!userId && !email) {
      return res.json({ draft: null });
    }
    const draft = await getTestDraft({ testId: id, userId, email });
    if (!draft || draft.submitted) {
      return res.json({ draft: null });
    }
    res.json({ draft });
  } catch (err) {
    console.error('[GET_DRAFT_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to fetch exam draft' });
  }
});

// 6.2b Explicit lifecycle audit event endpoint (LOGIN, LOGOUT, PDF view, Excel export, etc.)
app.post('/api/audit/event', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const eventAction = String(body.action || '').trim().toUpperCase();
    if (!ALLOWED_AUDIT_EVENTS.has(eventAction)) {
      return res.status(400).json({ error: `Unsupported audit event: ${eventAction || 'empty'}` });
    }

    const actorId = req.headers['x-actor-id'] || body.actorId || null;
    const actorEmail = req.headers['x-actor-email'] || body.actorEmail || null;
    const actorName = req.headers['x-actor-name'] || body.actorName || null;
    const rawRole = req.headers['x-actor-role'] || body.actorRole || (actorEmail || actorId ? 'student' : 'system');
    const actorRole = String(rawRole).trim().toLowerCase();

    await recordAuditLog({
      actorId,
      actorEmail,
      actorName,
      actorRole,
      action: eventAction,
      method: 'EVENT',
      reqPath: body.path || req.originalUrl,
      statusCode: 200,
      entityType: body.entityType || (actorRole === 'admin' ? 'admin_event' : 'user_event'),
      entityId: body.entityId || null,
      details: sanitizeAuditDetails(body.details || {}),
      ip: req.ip || req.headers['x-forwarded-for'] || null
    });

    res.json({ success: true });
  } catch (err) {
    console.error('[AUDIT_EVENT_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to record audit event' });
  }
});

// 6.3 Admin endpoints to inspect persistent site-wide audit logs & saved exam drafts
app.get('/api/admin/audit-logs', async (req, res) => {
  try {
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));
    const offset = Math.max(0, parseInt(req.query.offset || '0', 10) || 0);
    const { action, email, role, from, to } = req.query;
    const normalizedRole = role ? String(role).trim().toLowerCase() : '';
    const emailQuery = email ? String(email).trim().toLowerCase() : '';
    const actionQuery = action ? String(action).trim().toLowerCase() : '';
    const fromIso = from ? new Date(String(from)).toISOString() : null;
    const toDate = to ? new Date(String(to)) : null;
    if (toDate && !Number.isNaN(toDate.getTime()) && String(to).length <= 10) {
      toDate.setUTCHours(23, 59, 59, 999);
    }
    const toIso = toDate && !Number.isNaN(toDate.getTime()) ? toDate.toISOString() : null;

    if (isAuditTableReady()) {
      try {
        let query = supabaseAdmin
          .from('audit_logs')
          .select('*', { count: 'exact' })
          .order('created_at', { ascending: false })
          .range(offset, offset + limit - 1);

        if (actionQuery) query = query.or(`action.ilike.%${actionQuery}%,path.ilike.%${actionQuery}%`);
        if (emailQuery) query = query.ilike('actor_email', `%${emailQuery}%`);
        if (normalizedRole && normalizedRole !== 'all') {
          if (normalizedRole === 'student') {
            query = query.in('actor_role', ['student', 'user']);
          } else {
            query = query.eq('actor_role', normalizedRole);
          }
        }
        if (fromIso) query = query.gte('created_at', fromIso);
        if (toIso) query = query.lte('created_at', toIso);

        const { data, error, count } = await query;
        if (!error && Array.isArray(data)) {
          const total = typeof count === 'number' ? count : data.length;
          return res.json({
            source: 'supabase',
            persistent: true,
            warning: null,
            total,
            hasMore: offset + data.length < total,
            logs: data
          });
        }
        if (error && (error.code === '42P01' || error.code === 'PGRST205' || (error.message && error.message.includes('audit_logs')))) {
          auditTableRetryAfter = Date.now() + AUDIT_TABLE_RETRY_MS;
        }
      } catch (e) {
        auditTableRetryAfter = Date.now() + AUDIT_TABLE_RETRY_MS;
      }
    }

    let logs = readJsonFileSafe(auditLogsFilePath, []);
    if (!Array.isArray(logs)) logs = [];
    if (actionQuery) {
      logs = logs.filter(l =>
        (l.action || '').toLowerCase().includes(actionQuery) ||
        (l.path || '').toLowerCase().includes(actionQuery)
      );
    }
    if (emailQuery) {
      logs = logs.filter(l =>
        (l.actor_email || '').toLowerCase().includes(emailQuery) ||
        (l.actor_name || '').toLowerCase().includes(emailQuery)
      );
    }
    if (normalizedRole && normalizedRole !== 'all') {
      logs = logs.filter(l => {
        const r = (l.actor_role || 'user').toLowerCase();
        if (normalizedRole === 'student') return r === 'student' || r === 'user';
        return r === normalizedRole;
      });
    }
    if (fromIso) {
      const fromMs = Date.parse(fromIso);
      logs = logs.filter(l => l.created_at && Date.parse(l.created_at) >= fromMs);
    }
    if (toIso) {
      const toMs = Date.parse(toIso);
      logs = logs.filter(l => l.created_at && Date.parse(l.created_at) <= toMs);
    }

    const total = logs.length;
    const pageLogs = logs.slice(offset, offset + limit);
    res.json({
      source: 'local_file',
      persistent: false,
      warning: 'Supabase public.audit_logs table is not available. Logs are temporarily saved to local disk and may be cleared on server restarts.',
      total,
      hasMore: offset + pageLogs.length < total,
      logs: pageLogs
    });
  } catch (err) {
    console.error('[GET_AUDIT_LOGS_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
});

app.get('/api/admin/test-drafts', async (req, res) => {
  try {
    const { testId, email } = req.query;

    if (draftsTableAvailable) {
      try {
        let query = supabaseAdmin
          .from('test_drafts')
          .select('*')
          .order('updated_at', { ascending: false })
          .limit(200);
        if (testId) query = query.eq('test_id', String(testId));
        if (email) query = query.ilike('email', `%${email}%`);
        const { data, error } = await query;
        if (!error && Array.isArray(data)) {
          return res.json({ source: 'supabase', drafts: data });
        }
        if (error && (error.code === '42P01' || error.code === 'PGRST205')) {
          draftsTableAvailable = false;
        }
      } catch (e) { }
    }

    const draftsMap = readJsonFileSafe(testDraftsFilePath, {});
    let drafts = Object.values(draftsMap);
    if (testId) drafts = drafts.filter(d => String(d.test_id) === String(testId));
    if (email) drafts = drafts.filter(d => (d.email || '').toLowerCase().includes(String(email).toLowerCase()));
    drafts.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
    res.json({ source: 'local_file', drafts: drafts.slice(0, 200) });
  } catch (err) {
    console.error('[GET_TEST_DRAFTS_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to fetch saved test drafts' });
  }
});

// 7. Get live proctoring violations for Admin Feed
app.get('/api/admin/violations', (req, res) => {
  res.json(exambotViolations);
});

// 7.5 Get all questions (Admin only, bypasses RLS, supports pagination)
app.get('/api/admin/questions', async (req, res) => {
  try {
    const { paginate, page, limit, search, subject, chapter, subtopic, level, exam_pattern, question_pattern, type } = req.query;
    const patternFilter = question_pattern || type;

    if (paginate === 'true') {
      const pageNum = parseInt(page) || 1;
      const limitNum = parseInt(limit) || 10;

      let query = supabaseAdmin
        .from('questions')
        .select('*', { count: 'exact' });

      if (subject && subject !== 'All') {
        query = query.eq('subject', subject);
      }

      if (chapter && chapter !== 'All') {
        query = query.eq('chapter', chapter);
      }

      if (subtopic && subtopic !== 'All') {
        query = query.eq('subtopic', subtopic);
      }

      if (level && level !== 'All') {
        query = query.eq('level', level);
      }

      if (exam_pattern && exam_pattern !== 'All') {
        query = query.eq('exam_pattern', exam_pattern);
      }

      if (patternFilter && patternFilter !== 'All') {
        query = query.eq('question_pattern', patternFilter);
      }

      if (search) {
        query = query.ilike('text', `%${search}%`);
      }

      const from = (pageNum - 1) * limitNum;
      const to = from + limitNum - 1;

      const { data, error, count } = await query
        .order('created_at', { ascending: false })
        .range(from, to);

      if (error) throw error;

      const normalized = (data || []).map(q => ({
        ...q,
        exam_pattern: q.exam_pattern || 'JEE Main',
        question_pattern: q.question_pattern || q.type || 'MCQ',
        type: q.question_pattern || q.type || 'MCQ'
      }));

      return res.json({
        questions: normalized,
        total: count || 0,
        page: pageNum,
        totalPages: Math.ceil((count || 0) / limitNum)
      });
    }

    // Default unpaginated query (for backwards compatibility)
    let query = supabaseAdmin
      .from('questions')
      .select('*');
    if (subject && subject !== 'All') {
      query = query.eq('subject', subject);
    }
    if (chapter && chapter !== 'All') {
      query = query.eq('chapter', chapter);
    }
    if (subtopic && subtopic !== 'All') {
      query = query.eq('subtopic', subtopic);
    }
    if (level && level !== 'All') {
      query = query.eq('level', level);
    }
    if (exam_pattern && exam_pattern !== 'All') {
      query = query.eq('exam_pattern', exam_pattern);
    }
    if (patternFilter && patternFilter !== 'All') {
      query = query.eq('type', patternFilter);
    }
    const { data, error } = await query.order('created_at', { ascending: false });
    if (error) throw error;
    const normalized = (data || []).map(q => ({
      ...q,
      exam_pattern: q.exam_pattern || 'JEE Main',
      question_pattern: q.question_pattern || q.type || 'MCQ',
      type: q.question_pattern || q.type || 'MCQ'
    }));
    res.json(normalized);
  } catch (err) {
    console.error("[GET_QUESTIONS_ERROR]", err.message);
    res.status(500).json({ error: "Failed to fetch question repository" });
  }
});

function sanitizeMathText(text) {
  if (!text || typeof text !== 'string') return text;
  let s = text;
  // Convert \[..\] to $$..$$ and \(..\) to $..$
  s = s.replace(/\\\[([\s\S]*?)\\\]/g, (m, c) => `\n$$${c.trim()}$$\n`);
  s = s.replace(/\\\(([\s\S]*?)\\\)/g, (m, c) => `$${c.trim()}$`);
  // Fix double-escaped backslashes before LaTeX keywords (e.g. \\frac -> \frac)
  s = s.replace(/\\\\([a-zA-Z]+)/g, '\\$1');
  return s;
}

// 7.6 Add single or bulk questions (Admin only, bypasses RLS)
app.post('/api/admin/questions', async (req, res) => {
  try {
    const payload = req.body;

    // Fetch default test if test_id is not provided
    const { data: test, error: testError } = await supabaseAdmin.from('tests').select('id').limit(1).single();
    if (testError || !test) {
      return res.status(400).json({ error: "Please ensure a test exists in the database first!" });
    }

    let result;
    if (Array.isArray(payload)) {
      const formatted = payload.map(q => {
        const rawType = q.question_pattern || q.type || 'MCQ';
        const isNum = (rawType.toUpperCase() === 'INTEGER' || rawType.toUpperCase() === 'NUMERICAL');
        const pat = isNum ? 'NUMERICAL' : 'MCQ';
        return {
          subject: q.subject,
          chapter: q.chapter || null,
          subtopic: q.subtopic || null,
          level: ['Easy', 'Medium', 'Hard'].includes(q.level) ? q.level : 'Medium',
          exam_pattern: ['JEE Main', 'JEE Advanced', 'NEET'].includes(q.exam_pattern) ? q.exam_pattern : 'JEE Main',
          question_pattern: pat,
          text: sanitizeMathText(q.text),
          options: Array.isArray(q.options) ? q.options.map(opt => {
            if (typeof opt === 'string') return sanitizeMathText(opt);
            if (typeof opt === 'object' && opt !== null) return { ...opt, text: sanitizeMathText(opt.text) };
            return opt;
          }) : [],
          correct_answer: isNum ? String(q.correct_answer || '') : normalizeOptionLetter(q.correct_answer),
          image_url: q.image_url || null,
          sub_text: sanitizeMathText(q.sub_text) || null,
          explanation: sanitizeMathText(q.explanation || q.solution) || null,
          test_id: test.id
        };
      });
      let { data, error } = await supabaseAdmin.from('questions').insert(formatted).select();
      if (error && (error.code === '42703' || error.message?.includes('question_pattern') || error.message?.includes('exam_pattern') || error.message?.includes('explanation') || error.message?.includes('subtopic') || error.message?.includes('level'))) {
        console.warn("[ADD_QUESTION_WARNING] New columns not found in database, falling back without unmigrated columns:", error.message);
        const fallback = formatted.map(({ explanation, subtopic, level, exam_pattern, question_pattern, ...rest }) => rest);
        const { data: fbData, error: fbError } = await supabaseAdmin.from('questions').insert(fallback).select();
        if (fbError) throw fbError;
        data = fbData;
        error = null;
      }
      if (error) throw error;
      result = data;
    } else {
      const rawType = payload.question_pattern || payload.type || 'MCQ';
      const isNum = (rawType.toUpperCase() === 'INTEGER' || rawType.toUpperCase() === 'NUMERICAL');
      const pat = isNum ? 'NUMERICAL' : 'MCQ';
      const singleQ = {
        subject: payload.subject,
        chapter: payload.chapter || null,
        subtopic: payload.subtopic || null,
        level: ['Easy', 'Medium', 'Hard'].includes(payload.level) ? payload.level : 'Medium',
        exam_pattern: ['JEE Main', 'JEE Advanced', 'NEET'].includes(payload.exam_pattern) ? payload.exam_pattern : 'JEE Main',
        question_pattern: pat,
        text: sanitizeMathText(payload.text),
        options: Array.isArray(payload.options) ? payload.options.map(opt => {
          if (typeof opt === 'string') return sanitizeMathText(opt);
          if (typeof opt === 'object' && opt !== null) return { ...opt, text: sanitizeMathText(opt.text) };
          return opt;
        }) : [],
        correct_answer: isNum ? String(payload.correct_answer || '') : normalizeOptionLetter(payload.correct_answer),
        image_url: payload.image_url || null,
        sub_text: sanitizeMathText(payload.sub_text) || null,
        explanation: sanitizeMathText(payload.explanation || payload.solution) || null,
        test_id: test.id
      };
      let { data, error } = await supabaseAdmin.from('questions').insert(singleQ).select().single();
      if (error && (error.code === '42703' || error.message?.includes('question_pattern') || error.message?.includes('exam_pattern') || error.message?.includes('explanation') || error.message?.includes('subtopic') || error.message?.includes('level'))) {
        console.warn("[ADD_QUESTION_WARNING] New columns not found in database, falling back without unmigrated columns:", error.message);
        const { explanation, subtopic, level, exam_pattern, question_pattern, ...fbSingle } = singleQ;
        const { data: fbData, error: fbError } = await supabaseAdmin.from('questions').insert(fbSingle).select().single();
        if (fbError) throw fbError;
        data = fbData;
        error = null;
      }
      if (error) throw error;
      result = data;
    }

    res.json({ success: true, result });
  } catch (err) {
    console.error("[ADD_QUESTION_ERROR]", err.message);
    res.status(500).json({ error: err.message || "Failed to save question to database" });
  }
});

// 7.6.1 Update question (Admin only, bypasses RLS)
app.put('/api/admin/questions/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { subject, chapter, subtopic, level, exam_pattern, question_pattern, type, text, sub_text, image_url, options, correct_answer, explanation } = req.body;

    const updates = {};
    if (subject !== undefined) updates.subject = subject;
    if (chapter !== undefined) updates.chapter = chapter || null;
    if (subtopic !== undefined) updates.subtopic = subtopic || null;
    if (level !== undefined) updates.level = ['Easy', 'Medium', 'Hard'].includes(level) ? level : 'Medium';
    if (exam_pattern !== undefined) updates.exam_pattern = ['JEE Main', 'JEE Advanced', 'NEET'].includes(exam_pattern) ? exam_pattern : 'JEE Main';
    const rawType = question_pattern || type;
    if (rawType !== undefined) {
      const isNum = (rawType.toUpperCase() === 'INTEGER' || rawType.toUpperCase() === 'NUMERICAL');
      updates.question_pattern = isNum ? 'NUMERICAL' : 'MCQ';
    }
    if (text !== undefined) updates.text = text;
    if (sub_text !== undefined) updates.sub_text = sub_text || null;
    if (image_url !== undefined) updates.image_url = image_url || null;
    if (options !== undefined) updates.options = options || [];
    const isNum = ((rawType || '').toUpperCase() === 'INTEGER' || (rawType || '').toUpperCase() === 'NUMERICAL');
    if (correct_answer !== undefined) {
      updates.correct_answer = isNum ? String(correct_answer) : normalizeOptionLetter(correct_answer);
    }
    if (explanation !== undefined) updates.explanation = explanation || null;

    let { data, error } = await supabaseAdmin
      .from('questions')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error && (error.code === '42703' || error.message?.includes('question_pattern') || error.message?.includes('exam_pattern') || error.message?.includes('explanation') || error.message?.includes('subtopic') || error.message?.includes('level'))) {
      const { explanation: _, subtopic: _st, level: _lvl, exam_pattern: _ep, question_pattern: _qp, ...updatesWithoutNewCols } = updates;
      const { data: fbData, error: fbErr } = await supabaseAdmin
        .from('questions')
        .update(updatesWithoutNewCols)
        .eq('id', id)
        .select()
        .single();
      if (fbErr) throw fbErr;
      data = fbData;
      error = null;
    }
    if (error) throw error;

    const normalized = {
      ...data,
      exam_pattern: data.exam_pattern || 'JEE Main',
      question_pattern: data.question_pattern || data.type || 'MCQ',
      type: data.question_pattern || data.type || 'MCQ'
    };

    res.json({ success: true, question: normalized });
  } catch (err) {
    console.error("[UPDATE_QUESTION_ERROR]", err.message);
    res.status(500).json({ error: err.message || "Failed to update question" });
  }
});

// 7.6.2 Delete question (Admin only, bypasses RLS)
app.delete('/api/admin/questions/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { error } = await supabaseAdmin
      .from('questions')
      .delete()
      .eq('id', id);

    if (error) throw error;
    res.json({ success: true, message: "Question successfully deleted" });
  } catch (err) {
    console.error("[DELETE_QUESTION_ERROR]", err.message);
    res.status(500).json({ error: err.message || "Failed to delete question from database" });
  }
});

// 7.7 Get all tests (Admin only, bypasses RLS)
app.get('/api/admin/tests', async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('tests')
      .select('*, questions(id)')
      .order('created_at', { ascending: false });
    if (error) throw error;

    // Map questions array to a count and normalize status
    const testsWithCount = (data || []).map(t => {
      const isDraft = t.status === 'draft' || t.status === 'staged' || (t.category && t.category.includes('__draft'));
      const isClosed = !isDraft && (t.status === 'closed' || (t.category && t.category.includes('__closed')));
      const cleanCategory = t.category ? t.category.replace('__draft', '').replace('__closed', '') : t.category;
      return {
        ...t,
        category: cleanCategory,
        status: isClosed ? 'closed' : (isDraft ? 'draft' : (t.status || 'published')),
        is_closed: isClosed,
        question_count: t.questions ? t.questions.length : 0
      };
    });

    res.json(testsWithCount);
  } catch (err) {
    console.error("[GET_ADMIN_TESTS_ERROR]", err.message);
    res.status(500).json({ error: "Failed to fetch tests" });
  }
});

// ==========================================
// 7.6A Multi-Tenant Institutions & Subdomain Endpoints
// ==========================================

// Helper: fallback default institution details when DB table is not yet migrated
const DEFAULT_INSTITUTIONS = [
  {
    id: 'sv-institution-id',
    code: 'SV',
    subdomain: 'saivikash',
    name: 'Sai Vikash Educational Institutions',
    logo_url: '/assets/sai-vikash-logo.png',
    brand_theme: {
      primary: '#1282a2',
      secondary: '#034078',
      accent: '#00b4d8'
    },
    status: 'active'
  },
  {
    id: 'ik-central-id',
    code: 'IK',
    subdomain: 'app',
    name: 'IkshaTests Central',
    logo_url: '/assets/Final_Logo.png',
    brand_theme: {
      primary: '#1282a2',
      secondary: '#034078',
      accent: '#00f0ff'
    },
    status: 'active'
  }
];

// Helper to resolve an institution from DB or fallback
async function getInstitutionByCodeOrSubdomain({ code, subdomain, institutionId }) {
  try {
    let query = supabaseAdmin.from('institutions').select('*');
    if (institutionId) {
      query = query.eq('id', institutionId);
    } else if (subdomain) {
      query = query.ilike('subdomain', subdomain);
    } else if (code) {
      query = query.ilike('code', code);
    } else {
      return null;
    }
    const { data, error } = await query.maybeSingle();
    if (!error && data) return data;
  } catch (err) {
    // If table doesn't exist yet, proceed to in-memory fallback
  }

  // Fallback check
  if (subdomain) {
    return DEFAULT_INSTITUTIONS.find(i => i.subdomain.toLowerCase() === subdomain.toLowerCase()) || null;
  }
  if (code) {
    return DEFAULT_INSTITUTIONS.find(i => i.code.toLowerCase() === code.toLowerCase()) || null;
  }
  if (institutionId) {
    return DEFAULT_INSTITUTIONS.find(i => i.id === institutionId) || null;
  }
  return null;
}

// 1. Fetch institution details by subdomain (e.g. GET /api/institutions/by-subdomain/saivikash)
app.get('/api/institutions/by-subdomain/:subdomain', async (req, res) => {
  try {
    const rawSubdomain = req.params.subdomain?.trim().toLowerCase();
    if (!rawSubdomain) {
      return res.status(400).json({ error: 'Subdomain is required' });
    }

    const inst = await getInstitutionByCodeOrSubdomain({ subdomain: rawSubdomain });
    if (!inst) {
      return res.status(404).json({ error: `No active institution found for subdomain "${rawSubdomain}"` });
    }

    res.json({
      success: true,
      institution: {
        id: inst.id,
        code: inst.code,
        subdomain: inst.subdomain,
        name: inst.name,
        logo_url: inst.logo_url,
        brand_theme: inst.brand_theme,
        contact_email: inst.contact_email
      }
    });
  } catch (err) {
    console.error('[INSTITUTION_SUBDOMAIN_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to retrieve institution data' });
  }
});

// 2. Fetch list of all active institutions
app.get('/api/institutions', async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('institutions')
      .select('id, code, subdomain, name, logo_url, brand_theme')
      .eq('status', 'active')
      .order('name', { ascending: true });

    if (!error && data && data.length > 0) {
      return res.json({ success: true, institutions: data });
    }
    return res.json({ success: true, institutions: DEFAULT_INSTITUTIONS });
  } catch (err) {
    return res.json({ success: true, institutions: DEFAULT_INSTITUTIONS });
  }
});

// ==========================================
// 7.6B User Identifier Resolution (Dual Login: User ID or Email + Multi-Tenant Subdomain)
// ==========================================
app.post('/api/auth/resolve-identifier', async (req, res) => {
  try {
    const rawId = req.body?.identifier;
    if (!rawId || typeof rawId !== 'string') {
      return res.status(400).json({ error: 'Please enter a valid User ID or Email address.' });
    }
    const identifier = rawId.trim();

    // Parse potential institute code prefix (e.g., 'SV-STU-1001', 'SV_1001', 'DPS-ADM-01')
    let parsedCode = null;
    const separatorMatch = identifier.match(/^([A-Za-z0-9]{2,6})[-_]/);
    if (separatorMatch) {
      parsedCode = separatorMatch[1].toUpperCase();
    }

    // 0. Check if matching user_id (e.g. 'DBA') or email exists for administrators
    try {
      let adminProfile = null;

      // 0a. Check admin_profiles table
      try {
        const { data, error } = await supabaseAdmin
          .from('admin_profiles')
          .select('id, email, full_name, designation, department, user_id, institution_id, is_super_admin, permissions')
          .or(`user_id.ilike.${identifier},email.ilike.${identifier}`)
          .maybeSingle();
        if (!error && data) adminProfile = data;
      } catch (colErr) {
        // Fallback if columns aren't added yet in admin_profiles
        try {
          const { data } = await supabaseAdmin
            .from('admin_profiles')
            .select('id, email, full_name, designation, department, user_id')
            .or(`user_id.ilike.${identifier},email.ilike.${identifier}`)
            .maybeSingle();
          if (data) adminProfile = data;
        } catch (innerColErr) {
          const { data } = await supabaseAdmin
            .from('admin_profiles')
            .select('id, email, full_name, designation, department')
            .ilike('email', identifier)
            .maybeSingle();
          if (data) adminProfile = data;
        }
      }

      // 0b. If not found in table, check auth.users user_metadata for admin user_id (e.g. DBA)
      if (!adminProfile) {
        const { data: authList } = await supabaseAdmin.auth.admin.listUsers();
        const matched = (authList?.users || []).find(u => {
          const uId = u.user_metadata?.user_id?.toLowerCase();
          const uEmail = u.email?.toLowerCase();
          const target = identifier.toLowerCase();
          const isAdmin = u.user_metadata?.role === 'admin' || uEmail === 'karthiksaianala@gmail.com';
          return isAdmin && (uId === target || uEmail === target);
        });

        if (matched) {
          adminProfile = {
            id: matched.id,
            email: matched.email,
            full_name: matched.user_metadata?.full_name || 'Platform Administrator',
            user_id: matched.user_metadata?.user_id || 'DBA',
            designation: 'Administrator / Faculty',
            is_super_admin: true
          };
        }
      }

      if (adminProfile && adminProfile.email) {
        const isSuperAdmin = adminProfile.is_super_admin ||
          adminProfile.email?.toLowerCase() === 'karthiksaianala@gmail.com' ||
          adminProfile.user_id?.toUpperCase() === 'DBA';

        // Resolve tenant details
        let tenant = null;
        if (adminProfile.institution_id) {
          tenant = await getInstitutionByCodeOrSubdomain({ institutionId: adminProfile.institution_id });
        } else if (parsedCode) {
          tenant = await getInstitutionByCodeOrSubdomain({ code: parsedCode });
        } else if (adminProfile.user_id?.toUpperCase().startsWith('SV')) {
          tenant = await getInstitutionByCodeOrSubdomain({ code: 'SV' });
        }

        return res.json({
          success: true,
          email: adminProfile.email,
          user_id: adminProfile.user_id || 'DBA',
          full_name: adminProfile.full_name,
          role: 'admin',
          designation: adminProfile.designation || 'Administrator / Faculty',
          is_super_admin: isSuperAdmin,
          permissions: adminProfile.permissions || null,
          subdomain: tenant?.subdomain || (isSuperAdmin ? null : null),
          institution: tenant ? {
            id: tenant.id,
            code: tenant.code,
            subdomain: tenant.subdomain,
            name: tenant.name,
            logo_url: tenant.logo_url,
            brand_theme: tenant.brand_theme
          } : null
        });
      }
    } catch (adminErr) {
      console.warn('[RESOLVE_ADMIN_WARN]', adminErr.message);
    }

    // 1. Check if matching user_id or email exists in student profiles
    let profile = null;
    try {
      const { data, error } = await supabaseAdmin
        .from('profiles')
        .select('id, email, user_id, full_name, role, institution_id')
        .or(`user_id.ilike.${identifier},email.ilike.${identifier}`)
        .maybeSingle();
      if (!error && data) {
        profile = data;
      }
    } catch (dbErr) {
      // Fallback if institution_id column not yet present
      try {
        const { data } = await supabaseAdmin
          .from('profiles')
          .select('id, email, user_id, full_name, role')
          .or(`user_id.ilike.${identifier},email.ilike.${identifier}`)
          .maybeSingle();
        if (data) profile = data;
      } catch (innerErr) {
        console.warn('[RESOLVE_IDENTIFIER_DB_WARN]', innerErr.message);
      }
    }

    if (profile && profile.email) {
      const isAdmin = profile.role === 'admin' || profile.email.toLowerCase() === 'karthiksaianala@gmail.com';

      // Resolve tenant for student
      let tenant = null;
      if (profile.institution_id) {
        tenant = await getInstitutionByCodeOrSubdomain({ institutionId: profile.institution_id });
      } else if (parsedCode) {
        tenant = await getInstitutionByCodeOrSubdomain({ code: parsedCode });
      } else if (profile.user_id?.toUpperCase().startsWith('SV')) {
        tenant = await getInstitutionByCodeOrSubdomain({ code: 'SV' });
      }

      return res.json({
        success: true,
        email: profile.email,
        user_id: profile.user_id || identifier,
        full_name: profile.full_name,
        role: isAdmin ? 'admin' : (profile.role || 'student'),
        subdomain: tenant?.subdomain || null,
        institution: tenant ? {
          id: tenant.id,
          code: tenant.code,
          subdomain: tenant.subdomain,
          name: tenant.name,
          logo_url: tenant.logo_url,
          brand_theme: tenant.brand_theme
        } : null
      });
    }

    // 2. If not found in profiles but identifier contains '@', allow direct email sign in
    if (identifier.includes('@')) {
      return res.json({
        success: true,
        email: identifier,
        user_id: null,
        subdomain: null,
        institution: null
      });
    }

    // 3. Not found
    return res.status(404).json({
      error: `No registered account found for User ID "${identifier}". Please verify your ID with your administrator.`
    });
  } catch (err) {
    console.error('[RESOLVE_IDENTIFIER_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to verify User ID. Please try again.' });
  }
});

// ==========================================
// 7.6C Student Account Management (Admin Provisioning)
// ==========================================

async function getAdminExclusionSets() {
  const adminIds = new Set();
  const adminEmails = new Set(['karthiksaianala@gmail.com', 'ikshatests@zohomail.in']);
  const adminUserIds = new Set(['dba', 'dba2']);

  try {
    const { data: adminRows } = await supabaseAdmin
      .from('admin_profiles')
      .select('id, email, user_id');
    (adminRows || []).forEach(a => {
      if (a.id) adminIds.add(String(a.id));
      if (a.email) adminEmails.add(String(a.email).trim().toLowerCase());
      if (a.user_id) adminUserIds.add(String(a.user_id).trim().toLowerCase());
    });
  } catch (e) { }

  return { adminIds, adminEmails, adminUserIds };
}

function isExcludedAdminProfile(p, { adminIds, adminEmails, adminUserIds }) {
  if (!p) return true;
  if (p.role && String(p.role).toLowerCase() !== 'student') return true;
  if (p.id && adminIds.has(String(p.id))) return true;
  if (p.email && adminEmails.has(String(p.email).trim().toLowerCase())) return true;
  const uid = p.user_id || p.roll_number;
  if (uid && adminUserIds.has(String(uid).trim().toLowerCase())) return true;
  return false;
}

// Get all enrolled students
app.get('/api/admin/students', async (req, res) => {
  try {
    const adminSets = await getAdminExclusionSets();

    // 1. Fetch student profiles
    let profiles = [];
    try {
      const { data, error } = await supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('role', 'student')
        .order('created_at', { ascending: false });
      if (!error && data) {
        profiles = data;
      } else {
        // Fallback to basic columns if extended columns aren't migrated
        const { data: fbData } = await supabaseAdmin
          .from('profiles')
          .select('id, email, full_name, role, created_at')
          .eq('role', 'student')
          .order('created_at', { ascending: false });
        profiles = fbData || [];
      }
    } catch (pErr) {
      console.error('[GET_STUDENTS_PROFILES_ERROR]', pErr.message);
    }

    // Exclude any admin profiles that may have stale rows in public.profiles
    profiles = profiles.filter(p => !isExcludedAdminProfile(p, adminSets));

    // 2. Count test submissions for each student
    const { data: subs } = await supabaseAdmin
      .from('submissions')
      .select('user_id');

    const subCounts = {};
    (subs || []).forEach(s => {
      subCounts[s.user_id] = (subCounts[s.user_id] || 0) + 1;
    });

    const students = profiles.map(p => ({
      id: p.id,
      user_id: p.user_id || p.roll_number || (p.email ? p.email.split('@')[0] : 'N/A'),
      roll_number: p.roll_number || p.user_id || 'N/A',
      email: p.email,
      full_name: p.full_name || 'Enrolled Student',
      class_cohort: p.class_cohort || 'Class 12',
      target_exam: p.target_exam || 'JEE',
      phone_number: p.phone_number || null,
      batch_name: p.batch_name || 'General',
      is_active: p.is_active !== false,
      created_at: p.created_at,
      tests_taken: subCounts[p.id] || 0
    }));

    res.json({ success: true, students });
  } catch (err) {
    console.error('[GET_STUDENTS_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to retrieve enrolled students.' });
  }
});

const DEFAULT_ADMIN_PERMISSIONS = {
  manage_exams: true,
  manage_questions: true,
  view_analytics: true,
  manage_students: false,
  manage_settings: false,
  manage_admins: false
};

function sanitizeAdminPermissions(perms = {}) {
  return {
    manage_exams: Boolean(perms.manage_exams),
    manage_questions: Boolean(perms.manage_questions),
    view_analytics: Boolean(perms.view_analytics),
    manage_students: Boolean(perms.manage_students),
    manage_settings: Boolean(perms.manage_settings),
    manage_admins: Boolean(perms.manage_admins)
  };
}

async function isPrivilegedAdminRequester(req) {
  const reqId = String(req.headers['x-admin-id'] || req.body?.requesterId || '').trim();
  const reqUserId = String(req.headers['x-admin-userid'] || req.body?.requesterUserId || '').trim().toUpperCase();
  const reqEmail = String(req.headers['x-admin-email'] || req.body?.requesterEmail || '').trim().toLowerCase();

  if (
    reqEmail === 'karthiksaianala@gmail.com' ||
    reqEmail === 'ikshatests@zohomail.in' ||
    reqUserId === 'DBA' ||
    reqUserId === 'DBA2'
  ) {
    return true;
  }

  if (reqId) {
    try {
      const { data: ap } = await supabaseAdmin
        .from('admin_profiles')
        .select('id, email, user_id, is_super_admin, permissions')
        .eq('id', reqId)
        .maybeSingle();
      if (ap) {
        if (
          ap.is_super_admin ||
          ap.email?.toLowerCase() === 'karthiksaianala@gmail.com' ||
          ap.email?.toLowerCase() === 'ikshatests@zohomail.in' ||
          ap.user_id?.toUpperCase() === 'DBA' ||
          ap.user_id?.toUpperCase() === 'DBA2' ||
          ap.permissions?.manage_admins === true
        ) {
          return true;
        }
      }
    } catch (e) { }
  }

  return false;
}

// Get administrator / faculty staff profiles (from dedicated admin_profiles)
app.get('/api/admin/staff', async (req, res) => {
  try {
    let staff = [];
    try {
      const { data, error } = await supabaseAdmin
        .from('admin_profiles')
        .select('*')
        .order('created_at', { ascending: false });
      if (!error && data && data.length > 0) {
        staff = data.map(s => ({
          ...s,
          permissions: s.permissions || DEFAULT_ADMIN_PERMISSIONS
        }));
      } else {
        // Fallback to profiles table where role = 'admin' or email matches
        const { data: legacyAdmins } = await supabaseAdmin
          .from('profiles')
          .select('id, email, full_name, created_at')
          .or(`role.eq.admin,email.eq.karthiksaianala@gmail.com`);
        staff = (legacyAdmins || []).map(a => ({
          ...a,
          designation: 'Administrator / Faculty',
          department: 'Academics',
          permissions: DEFAULT_ADMIN_PERMISSIONS
        }));
      }
    } catch (e) {
      console.warn('[GET_STAFF_WARN]', e.message);
    }
    res.json({ success: true, staff });
  } catch (err) {
    console.error('[GET_STAFF_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to retrieve staff profiles.' });
  }
});

// Create a new administrator / faculty profile (Superadmin & DBA only)
app.post('/api/admin/staff', async (req, res) => {
  try {
    const allowed = await isPrivilegedAdminRequester(req);
    if (!allowed) {
      return res.status(403).json({ error: 'Access denied. Only Superadmin or Database Administrator can create admin profiles.' });
    }

    const { fullName, userId, email, password, designation, department, phoneNumber, permissions } = req.body || {};
    if (!fullName || !userId || !password) {
      return res.status(400).json({ error: 'Full Name, Admin User ID, and Password are required.' });
    }
    if (String(password).trim().length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const cleanFullName = fullName.trim();
    const cleanUserId = userId.trim();
    const cleanEmail = email && email.trim()
      ? email.trim().toLowerCase()
      : `${cleanUserId.toLowerCase().replace(/[^a-z0-9]/g, '')}@ikshatests.com`;
    const cleanPassword = String(password).trim();
    const cleanDesignation = designation ? designation.trim() : 'Administrator / Faculty';
    const cleanDepartment = department ? department.trim() : 'Academics';
    const cleanPhone = phoneNumber ? phoneNumber.trim() : null;
    const cleanPerms = sanitizeAdminPermissions(permissions || DEFAULT_ADMIN_PERMISSIONS);

    // Check duplicates in admin_profiles
    const { data: existingAdmin } = await supabaseAdmin
      .from('admin_profiles')
      .select('id, user_id, email')
      .or(`user_id.ilike.${cleanUserId},email.eq.${cleanEmail}`)
      .maybeSingle();

    if (existingAdmin) {
      return res.status(409).json({
        error: `Admin User ID "${cleanUserId}" or Email "${cleanEmail}" is already registered.`
      });
    }

    // Create Supabase Auth user
    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email: cleanEmail,
      password: cleanPassword,
      email_confirm: true,
      user_metadata: {
        full_name: cleanFullName,
        role: 'admin',
        user_id: cleanUserId,
        designation: cleanDesignation,
        department: cleanDepartment
      }
    });

    if (authError) {
      return res.status(400).json({ error: authError.message || 'Failed to create admin auth account.' });
    }

    const newId = authData.user.id;
    const adminPayload = {
      id: newId,
      user_id: cleanUserId,
      email: cleanEmail,
      full_name: cleanFullName,
      designation: cleanDesignation,
      department: cleanDepartment,
      phone_number: cleanPhone,
      permissions: cleanPerms
    };

    const { data: inserted, error: insErr } = await supabaseAdmin
      .from('admin_profiles')
      .upsert(adminPayload)
      .select()
      .single();

    if (insErr) {
      console.warn('[CREATE_ADMIN_PROFILE_WARN]', insErr.message);
    }

    // Ensure no stale student row exists in public.profiles for this new admin
    await supabaseAdmin.from('profiles').delete().eq('id', newId).catch(() => { });

    res.json({
      success: true,
      staff: inserted || adminPayload,
      credentials: {
        fullName: cleanFullName,
        userId: cleanUserId,
        email: cleanEmail,
        password: cleanPassword,
        designation: cleanDesignation,
        department: cleanDepartment,
        permissions: cleanPerms
      }
    });
  } catch (err) {
    console.error('[CREATE_ADMIN_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to create admin profile.' });
  }
});

// Update an existing administrator profile & access controls (Superadmin & DBA only)
app.put('/api/admin/staff/:id', async (req, res) => {
  try {
    const allowed = await isPrivilegedAdminRequester(req);
    if (!allowed) {
      return res.status(403).json({ error: 'Access denied. Only Superadmin or Database Administrator can update admin profiles.' });
    }

    const { id } = req.params;
    const { fullName, userId, email, designation, department, phoneNumber, permissions } = req.body || {};
    if (!fullName || !userId) {
      return res.status(400).json({ error: 'Full Name and Admin User ID are required.' });
    }

    const cleanFullName = fullName.trim();
    const cleanUserId = userId.trim();
    const cleanEmail = email && email.trim()
      ? email.trim().toLowerCase()
      : `${cleanUserId.toLowerCase().replace(/[^a-z0-9]/g, '')}@ikshatests.com`;
    const cleanDesignation = designation ? designation.trim() : 'Administrator / Faculty';
    const cleanDepartment = department ? department.trim() : 'Academics';
    const cleanPhone = phoneNumber ? phoneNumber.trim() : null;
    const cleanPerms = sanitizeAdminPermissions(permissions || DEFAULT_ADMIN_PERMISSIONS);

    // Prevent conflicts with other admin_profiles
    const { data: conflict } = await supabaseAdmin
      .from('admin_profiles')
      .select('id, user_id, email')
      .neq('id', id)
      .or(`user_id.ilike.${cleanUserId},email.eq.${cleanEmail}`)
      .maybeSingle();

    if (conflict) {
      return res.status(409).json({
        error: `Admin User ID "${cleanUserId}" or Email "${cleanEmail}" is already assigned to another admin.`
      });
    }

    await supabaseAdmin.auth.admin.updateUserById(id, {
      email: cleanEmail,
      user_metadata: {
        full_name: cleanFullName,
        role: 'admin',
        user_id: cleanUserId,
        designation: cleanDesignation,
        department: cleanDepartment
      }
    }).catch(e => console.warn('[UPDATE_ADMIN_AUTH_WARN]', e.message));

    const updatePayload = {
      user_id: cleanUserId,
      email: cleanEmail,
      full_name: cleanFullName,
      designation: cleanDesignation,
      department: cleanDepartment,
      phone_number: cleanPhone,
      permissions: cleanPerms
    };

    const { data: updated, error: upErr } = await supabaseAdmin
      .from('admin_profiles')
      .update(updatePayload)
      .eq('id', id)
      .select()
      .single();

    if (upErr) throw upErr;

    res.json({ success: true, staff: updated || { id, ...updatePayload } });
  } catch (err) {
    console.error('[UPDATE_ADMIN_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to update admin profile.' });
  }
});

// Reset password for an administrator profile (Superadmin & DBA only)
app.post('/api/admin/staff/:id/reset-password', async (req, res) => {
  try {
    const allowed = await isPrivilegedAdminRequester(req);
    if (!allowed) {
      return res.status(403).json({ error: 'Access denied. Only Superadmin or Database Administrator can reset admin passwords.' });
    }

    const { id } = req.params;
    const rawPassword = req.body?.password || req.body?.newPassword || '';
    const password = typeof rawPassword === 'string' ? rawPassword.trim() : String(rawPassword || '').trim();
    if (!password || password.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters.' });
    }

    const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(id, { password });
    if (updateError) {
      return res.status(400).json({ error: updateError.message || 'Failed to reset admin password.' });
    }

    res.json({ success: true, message: 'Admin password updated successfully.' });
  } catch (err) {
    console.error('[RESET_ADMIN_PW_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to reset admin password.' });
  }
});

// Delete an administrator profile (Superadmin & DBA only)
app.delete('/api/admin/staff/:id', async (req, res) => {
  try {
    const allowed = await isPrivilegedAdminRequester(req);
    if (!allowed) {
      return res.status(403).json({ error: 'Access denied. Only Superadmin or Database Administrator can remove admin profiles.' });
    }

    const { id } = req.params;
    const reqId = String(req.headers['x-admin-id'] || '').trim();
    if (reqId && reqId === id) {
      return res.status(400).json({ error: 'You cannot delete your own active admin account.' });
    }

    const { data: target } = await supabaseAdmin
      .from('admin_profiles')
      .select('id, email, user_id, is_super_admin')
      .eq('id', id)
      .maybeSingle();

    if (target && (target.is_super_admin || target.email?.toLowerCase() === 'karthiksaianala@gmail.com' || target.user_id?.toUpperCase() === 'DBA')) {
      return res.status(403).json({ error: 'Primary Superadmin profile cannot be deleted.' });
    }

    await supabaseAdmin.auth.admin.deleteUser(id).catch(e => console.warn('[DELETE_ADMIN_AUTH_WARN]', e.message));
    await supabaseAdmin.from('admin_profiles').delete().eq('id', id);

    res.json({ success: true, message: 'Admin profile removed successfully.' });
  } catch (err) {
    console.error('[DELETE_ADMIN_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to delete admin profile.' });
  }
});

// Enroll a new student (Creates Auth credentials + Profile)
app.post('/api/admin/students', async (req, res) => {
  try {
    const { fullName, userId, email, password, classCohort, targetExam, phoneNumber, batchName } = req.body || {};

    if (!fullName || !fullName.trim()) {
      return res.status(400).json({ error: 'Student full name is required.' });
    }
    if (!userId || !userId.trim()) {
      return res.status(400).json({ error: 'Student User ID is required.' });
    }
    if (!password || password.trim().length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const cleanUserId = userId.trim();
    const cleanFullName = fullName.trim();
    const cleanPassword = password.trim();
    const cleanExam = targetExam || 'JEE';
    const cleanClass = classCohort || 'Class 12';
    const cleanPhone = phoneNumber ? phoneNumber.trim() : null;
    const cleanBatch = batchName ? batchName.trim() : 'General';

    // Auto-generate institutional email if custom email is not provided
    const cleanEmail = (email && email.trim())
      ? email.trim().toLowerCase()
      : `${cleanUserId.toLowerCase().replace(/[^a-z0-9]/g, '')}@ikshatests.com`;

    // Check if user_id or email already exists in profiles
    const { data: existingProfile } = await supabaseAdmin
      .from('profiles')
      .select('id, user_id, email')
      .or(`user_id.ilike.${cleanUserId},email.ilike.${cleanEmail}`)
      .maybeSingle();

    if (existingProfile) {
      const matchType = (existingProfile.user_id?.toLowerCase() === cleanUserId.toLowerCase()) ? 'User ID' : 'Email address';
      return res.status(409).json({ error: `A student with this ${matchType} (${cleanUserId}) already exists.` });
    }

    // 1. Create User in Supabase Auth via Admin Service Role (Auto-confirmed, instant login)
    const { data: authUser, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email: cleanEmail,
      password: cleanPassword,
      email_confirm: true,
      user_metadata: {
        full_name: cleanFullName,
        user_id: cleanUserId,
        role: 'student',
        roll_number: cleanUserId,
        class_cohort: cleanClass,
        target_exam: cleanExam,
        phone_number: cleanPhone
      }
    });

    if (authError) {
      console.error('[AUTH_ADMIN_CREATE_USER_ERROR]', authError.message);
      return res.status(400).json({ error: authError.message || 'Failed to create student authentication credentials.' });
    }

    const newId = authUser.user.id;

    // 2. Populate extended columns in public.profiles table
    const profilePayload = {
      id: newId,
      user_id: cleanUserId,
      email: cleanEmail,
      full_name: cleanFullName,
      role: 'student',
      roll_number: cleanUserId,
      class_cohort: cleanClass,
      target_exam: cleanExam,
      phone_number: cleanPhone,
      batch_name: cleanBatch,
      is_active: true
    };

    let profileResult = profilePayload;
    try {
      const { data: pData, error: pErr } = await supabaseAdmin
        .from('profiles')
        .upsert(profilePayload)
        .select()
        .single();
      if (!pErr && pData) {
        profileResult = pData;
      } else {
        // Fallback for missing columns
        const { user_id, roll_number, class_cohort, target_exam, phone_number, batch_name, is_active, ...basicPayload } = profilePayload;
        await supabaseAdmin.from('profiles').upsert(basicPayload);
      }
    } catch (saveErr) {
      console.warn('[PROFILE_EXTENDED_SAVE_WARN]', saveErr.message);
    }

    res.status(201).json({
      success: true,
      message: 'Student account enrolled successfully!',
      student: {
        ...profileResult,
        id: newId,
        user_id: cleanUserId,
        full_name: cleanFullName,
        email: cleanEmail,
        class_cohort: cleanClass,
        target_exam: cleanExam,
        phone_number: cleanPhone
      },
      credentials: {
        fullName: cleanFullName,
        userId: cleanUserId,
        email: cleanEmail,
        password: cleanPassword,
        classCohort: cleanClass,
        targetExam: cleanExam
      }
    });
  } catch (err) {
    console.error('[ENROLL_STUDENT_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Internal server error while enrolling student.' });
  }
});

// Admin resets a student password
app.post('/api/admin/students/:id/reset-password', async (req, res) => {
  try {
    const { id } = req.params;
    const { userId, email } = req.body || {};
    const rawPassword = req.body?.password || req.body?.newPassword || '';
    const password = typeof rawPassword === 'string' ? rawPassword.trim() : String(rawPassword || '').trim();

    if (!password || password.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters.' });
    }

    let targetAuthId = null;

    // 1. Check if id is a valid UUID
    const isUuid = id && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
    if (isUuid) {
      targetAuthId = id;
    }

    // 2. If not a direct UUID, look up profiles
    if (!targetAuthId) {
      const lookupIdentifier = id || userId || email;
      if (lookupIdentifier) {
        const { data: profile } = await supabaseAdmin
          .from('profiles')
          .select('id, email, user_id')
          .or(`id.eq.${lookupIdentifier},user_id.ilike.${lookupIdentifier},email.ilike.${lookupIdentifier}`)
          .maybeSingle();

        if (profile && profile.id) {
          targetAuthId = profile.id;
        }
      }
    }

    // 3. Fallback: Search in auth.users
    if (!targetAuthId) {
      const targetSearch = (email || id || userId || '').toLowerCase();
      const { data: authList } = await supabaseAdmin.auth.admin.listUsers();
      const foundUser = (authList?.users || []).find(u =>
        u.id === id ||
        u.email?.toLowerCase() === targetSearch ||
        u.user_metadata?.user_id?.toLowerCase() === targetSearch
      );
      if (foundUser) {
        targetAuthId = foundUser.id;
      }
    }

    if (!targetAuthId) {
      return res.status(404).json({ error: `Could not locate student account with ID/identifier "${id}".` });
    }

    const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(targetAuthId, {
      password: password
    });

    if (updateError) {
      console.error('[RESET_STUDENT_PASSWORD_ERROR]', updateError.message);
      return res.status(400).json({ error: updateError.message || 'Failed to update student password.' });
    }

    console.log(`[RESET_PASSWORD] Successfully updated password for student ${targetAuthId} (${id})`);

    res.json({
      success: true,
      message: 'Student password updated successfully! The student can now log in with the new password.'
    });
  } catch (err) {
    console.error('[RESET_PASSWORD_ENDPOINT_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to reset password.' });
  }
});

// Admin updates an existing student profile
app.put('/api/admin/students/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { fullName, userId, email, classCohort, targetExam, phoneNumber, batchName } = req.body || {};

    if (!fullName || !userId) {
      return res.status(400).json({ error: 'Student Full Name and User ID are required.' });
    }

    const cleanFullName = fullName.trim();
    const cleanUserId = userId.trim();
    const cleanClass = classCohort || 'Class 12';
    const cleanExam = targetExam || 'JEE';
    const cleanPhone = phoneNumber ? phoneNumber.trim() : null;
    const cleanBatch = batchName ? batchName.trim() : 'General';
    const cleanEmail = email && email.trim()
      ? email.trim().toLowerCase()
      : `${cleanUserId.toLowerCase().replace(/[^a-z0-9]/g, '')}@ikshatests.com`;

    let targetAuthId = null;
    const isUuid = id && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
    if (isUuid) {
      targetAuthId = id;
    } else {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .or(`id.eq.${id},user_id.ilike.${id},email.ilike.${id}`)
        .maybeSingle();
      if (profile && profile.id) targetAuthId = profile.id;
    }

    if (!targetAuthId) {
      return res.status(404).json({ error: `Could not locate student account "${id}".` });
    }

    // Ensure new user_id or email does not conflict with a DIFFERENT student
    const { data: conflict } = await supabaseAdmin
      .from('profiles')
      .select('id, user_id, email')
      .neq('id', targetAuthId)
      .or(`user_id.ilike.${cleanUserId},email.eq.${cleanEmail}`)
      .maybeSingle();

    if (conflict) {
      return res.status(409).json({ error: `User ID "${cleanUserId}" or Email "${cleanEmail}" is already assigned to another student.` });
    }

    // Update Supabase Auth metadata + email
    const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(targetAuthId, {
      email: cleanEmail,
      user_metadata: {
        full_name: cleanFullName,
        user_id: cleanUserId,
        class_cohort: cleanClass,
        target_exam: cleanExam
      }
    });
    if (authErr) {
      console.warn('[UPDATE_STUDENT_AUTH_WARN]', authErr.message);
    }

    // Update public.profiles
    const updatePayload = {
      user_id: cleanUserId,
      roll_number: cleanUserId,
      email: cleanEmail,
      full_name: cleanFullName,
      class_cohort: cleanClass,
      target_exam: cleanExam,
      phone_number: cleanPhone,
      batch_name: cleanBatch
    };

    const { data: updated, error: pErr } = await supabaseAdmin
      .from('profiles')
      .update(updatePayload)
      .eq('id', targetAuthId)
      .select()
      .single();

    if (pErr) {
      throw pErr;
    }

    res.json({
      success: true,
      message: 'Student profile updated successfully.',
      student: {
        id: targetAuthId,
        ...updatePayload,
        ...(updated || {})
      }
    });
  } catch (err) {
    console.error('[UPDATE_STUDENT_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to update student profile.' });
  }
});

// Admin deletes a student account
app.delete('/api/admin/students/:id', async (req, res) => {
  try {
    const { id } = req.params;

    let targetAuthId = id;
    const isUuid = id && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
    if (!isUuid) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .or(`id.eq.${id},user_id.ilike.${id},email.ilike.${id}`)
        .maybeSingle();
      if (profile && profile.id) targetAuthId = profile.id;
    }

    // Delete from auth (cascades to profiles and submissions via ON DELETE CASCADE)
    const { error: authDelError } = await supabaseAdmin.auth.admin.deleteUser(targetAuthId);
    if (authDelError) {
      console.warn('[AUTH_DELETE_WARN]', authDelError.message);
    }

    await supabaseAdmin.from('profiles').delete().or(`id.eq.${targetAuthId},user_id.ilike.${id}`);

    res.json({ success: true, message: 'Student account deleted successfully.' });
  } catch (err) {
    console.error('[DELETE_STUDENT_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to delete student account.' });
  }
});

// 7.7b Get comprehensive live student and exam analytics (Admin only, bypasses RLS)
function checkAnswerServer(studentAnswer, question) {
  if (studentAnswer === undefined || studentAnswer === null || String(studentAnswer).trim() === '') {
    return false;
  }
  const sa = String(studentAnswer).trim();
  const ca = String(question?.correct_answer ?? '').trim();
  if (!ca) return false;
  if (sa.toLowerCase() === ca.toLowerCase()) return true;

  const qType = (question?.question_pattern || question?.type || 'MCQ').toUpperCase();
  if (qType === 'NUMERICAL' || qType === 'INTEGER') {
    const sNum = parseFloat(sa);
    const cNum = parseFloat(ca);
    if (!Number.isNaN(sNum) && !Number.isNaN(cNum)) {
      return Math.abs(sNum - cNum) < 0.001;
    }
    return sa.toLowerCase() === ca.toLowerCase();
  }

  const normStudent = normalizeOptionLetter(sa);
  const normKey = normalizeOptionLetter(ca);
  return Boolean(normStudent && normKey && normStudent === normKey);
}

app.get('/api/admin/student-analytics', async (req, res) => {
  try {
    const adminSets = await getAdminExclusionSets();
    const { data: allProfiles, error: pErr } = await supabaseAdmin.from('profiles').select('*');
    if (pErr) throw pErr;
    const profiles = (allProfiles || []).filter(p => !isExcludedAdminProfile(p, adminSets));

    const { data: tests, error: tErr } = await supabaseAdmin.from('tests').select('*').order('created_at', { ascending: false });
    if (tErr) throw tErr;

    // Fetch questions per test with the exact same .eq('test_id', t.id).order('created_at', { ascending: true })
    // query used by GET /api/tests/:id (avoids unfiltered 1000-row limits & tie-break plan differences)
    const testQuestionsEntries = await Promise.all(
      (tests || []).map(async (t) => {
        const { data: qRows, error: qErr } = await supabaseAdmin
          .from('questions')
          .select('*')
          .eq('test_id', t.id)
          .order('created_at', { ascending: true });
        if (qErr) throw qErr;
        return [t.id, qRows || []];
      })
    );
    const questionsByTest = Object.fromEntries(testQuestionsEntries);

    const { data: submissions, error: sErr } = await supabaseAdmin.from('submissions').select('*').order('created_at', { ascending: true });
    if (sErr) throw sErr;

    const savedOrdersMap = getStoredQuestionOrders();
    const testMap = {};
    (tests || []).forEach(t => {
      const savedOrder = Array.isArray(t.question_order)
        ? t.question_order
        : (Array.isArray(savedOrdersMap[String(t.id)]) ? savedOrdersMap[String(t.id)] : null);
      testMap[t.id] = {
        ...t,
        questions: questionsByTest[t.id] || [],
        savedOrder
      };
    });

    const studentSubMap = {};
    (submissions || []).forEach(s => {
      if (!studentSubMap[s.user_id]) studentSubMap[s.user_id] = [];
      studentSubMap[s.user_id].push(s);
    });

    // Helper to evaluate a submission against sorted test questions accurately
    const evaluateSubmission = (sub, qList, savedOrder = null) => {
      const responses = sub.answers?.responses || {};
      const subjScoresMap = {};
      let computedCorrect = 0;
      let computedWrong = 0;
      let computedSkipped = 0;
      let computedScore = 0;

      const rawMatrix = qList.map((q, qIdx) => {
        const subj = q.subject || 'General';
        if (!subjScoresMap[subj]) {
          subjScoresMap[subj] = { score: 0, maxScore: 0, correct: 0, wrong: 0, skipped: 0 };
        }
        subjScoresMap[subj].maxScore += 4;

        const resp = responses[String(qIdx)] !== undefined ? responses[String(qIdx)] : responses[q.id];
        let status = 'skipped';
        if (resp !== undefined && resp !== null && String(resp).trim() !== '') {
          const isCorrect = checkAnswerServer(resp, q);
          if (isCorrect) {
            status = 'correct';
            subjScoresMap[subj].score += 4;
            subjScoresMap[subj].correct += 1;
            computedCorrect += 1;
            computedScore += 4;
          } else {
            status = 'wrong';
            subjScoresMap[subj].score -= 1;
            subjScoresMap[subj].wrong += 1;
            computedWrong += 1;
            computedScore -= 1;
          }
        } else {
          subjScoresMap[subj].skipped += 1;
          computedSkipped += 1;
        }

        const hasResp = resp !== undefined && resp !== null && String(resp).trim() !== '';
        return {
          id: q.id,
          qNum: qIdx + 1,
          status,
          studentTime: '—',
          topperTime: '—',
          subject: subj,
          topic: q.chapter || `${subj} Problem`,
          studentAnswer: hasResp ? String(resp).trim() : null,
          correctAnswer: q.correct_answer ?? null
        };
      });

      const orderedMatrix = applyQuestionOrder(rawMatrix, savedOrder).map((item, idx) => ({
        ...item,
        qNum: idx + 1
      }));
      const qMatrix = orderedMatrix;

      const finalScore = typeof sub.score === 'number' ? sub.score : computedScore;
      const finalCorrect = typeof sub.correct_count === 'number' ? sub.correct_count : computedCorrect;
      const finalWrong = typeof sub.wrong_count === 'number' ? sub.wrong_count : computedWrong;
      const finalSkipped = typeof sub.skipped_count === 'number' ? sub.skipped_count : computedSkipped;

      if (qList.length === 0) {
        subjScoresMap['General'] = {
          score: finalScore,
          maxScore: 100,
          correct: finalCorrect,
          wrong: finalWrong,
          skipped: finalSkipped
        };
      }

      return {
        subjScoresMap,
        qMatrix,
        finalScore,
        finalCorrect,
        finalWrong,
        finalSkipped
      };
    };

    // 1. Process Student Profiles
    const rawStudents = (profiles || []).map((p, idx) => {
      const subs = studentSubMap[p.id] || [];
      const rollMatch = p.email?.match(/^([0-9]+)/);
      const rollNo = p.roll_number || p.user_id || (rollMatch ? rollMatch[1] : ('IK-' + (1100 + idx)));
      const name = p.full_name || p.email?.split('@')[0] || 'Enrolled Student';

      let totalMarksScored = 0;
      let totalMaxMarks = 0;
      let totalCorrect = 0;
      let totalQuestionsAttempted = 0;
      const subjectAggMap = {};

      const testHistory = subs.map(sub => {
        const test = testMap[sub.test_id] || { title: 'Practice Test', questions: [] };
        const qList = test.questions || [];
        const evalRes = evaluateSubmission(sub, qList);

        const subjectScores = Object.keys(evalRes.subjScoresMap).map(s => {
          const item = evalRes.subjScoresMap[s];
          if (!subjectAggMap[s]) subjectAggMap[s] = { totalScore: 0, totalMax: 0, correct: 0, wrong: 0, skipped: 0 };
          subjectAggMap[s].totalScore += item.score;
          subjectAggMap[s].totalMax += item.maxScore;
          subjectAggMap[s].correct += item.correct;
          subjectAggMap[s].wrong += item.wrong;
          subjectAggMap[s].skipped += item.skipped;
          return {
            subject: s,
            score: item.score,
            maxScore: item.maxScore || 100,
            correct: item.correct,
            wrong: item.wrong,
            skipped: item.skipped
          };
        });

        totalMarksScored += evalRes.finalScore;
        const testMax = qList.length > 0 ? qList.length * 4 : 100;
        totalMaxMarks += testMax;
        totalCorrect += evalRes.finalCorrect;
        totalQuestionsAttempted += (evalRes.finalCorrect + evalRes.finalWrong);

        const accuracy = (evalRes.finalCorrect + evalRes.finalWrong) > 0
          ? Math.round((evalRes.finalCorrect / (evalRes.finalCorrect + evalRes.finalWrong)) * 100)
          : 0;
        const testCutoff = Math.max(0, Math.round(testMax * 0.35));

        return {
          id: sub.id,
          testId: sub.test_id,
          title: test.title,
          date: sub.created_at ? sub.created_at.slice(0, 10) : '',
          score: evalRes.finalScore,
          max: testMax,
          accuracy: accuracy + '%',
          cutoffCleared: evalRes.finalScore >= testCutoff,
          status: evalRes.finalScore >= testCutoff ? 'Cleared' : 'Needs Review',
          subjectScores
        };
      });

      const avgScore = subs.length > 0 ? Math.round(totalMarksScored / subs.length) : 0;
      const overallAcc = totalQuestionsAttempted > 0 ? Math.round((totalCorrect / totalQuestionsAttempted) * 100) : 0;

      // Compute subjects breakdown from actual attempted tests
      const subjects = Object.keys(subjectAggMap).map(s => {
        const agg = subjectAggMap[s];
        const acc = (agg.correct + agg.wrong) > 0 ? Math.round((agg.correct / (agg.correct + agg.wrong)) * 100) : 0;
        return {
          name: s,
          score: agg.totalScore,
          maxScore: agg.totalMax || 100,
          accuracy: acc,
          correct: agg.correct,
          wrong: agg.wrong,
          skipped: agg.skipped,
          avgTimePerQ: '—'
        };
      });

      const stream = p.target_exam || (subs.some(s => testMap[s.test_id]?.category?.toLowerCase().includes('neet')) ? 'NEET' : 'JEE');
      const classCohort = p.class_cohort || (stream === 'NEET' ? 'Class 11' : (p.email?.includes('12') || subs.some(s => testMap[s.test_id]?.category?.toLowerCase().includes('jee-full')) ? 'Class 12' : 'Class 11'));
      const batchName = p.batch_name || 'General';
      const clearedCount = testHistory.filter(t => t.cutoffCleared).length;

      return {
        id: p.id,
        rollNo,
        name,
        email: p.email,
        classCohort,
        batchName,
        stream,
        testsAttempted: subs.length,
        totalScore: totalMarksScored,
        avgScore,
        maxScore: subs.length > 0 ? Math.round(totalMaxMarks / subs.length) : (stream === 'NEET' ? 720 : 300),
        accuracy: overallAcc,
        pacingSec: 0,
        cutoffClearedRate: subs.length > 0 ? `${Math.round((clearedCount / subs.length) * 100)}%` : '0%',
        status: subs.length > 0 ? (avgScore >= 0 ? 'Active Performer' : 'Needs Support') : 'Enrolled',
        streak: subs.length > 0 ? `${subs.length} Attempt${subs.length === 1 ? '' : 's'}` : '0 Attempts',
        subjects,
        topicDiagnostics: {
          strong: subjects.filter(s => s.accuracy >= 50).map(s => ({ topic: `${s.name} Core Fundamentals`, subject: s.name, accuracy: `${s.accuracy}%`, speed: 'Optimal' })),
          careless: subjects.filter(s => s.accuracy > 0 && s.accuracy < 50).map(s => ({ topic: `${s.name} Question Accuracy`, subject: s.name, accuracy: `${s.accuracy}%`, impact: 'Needs Focus' })),
          weak: subjects.filter(s => s.accuracy === 0).map(s => ({ topic: `${s.name} Practice Drills`, subject: s.name, accuracy: '0%', status: 'Needs Practice' }))
        },
        testHistory
      };
    });

    // Rank students by avgScore
    rawStudents.sort((a, b) => b.avgScore - a.avgScore);
    const students = rawStudents.map((s, i) => ({ ...s, classRank: i + 1 }));

    // 2. Process Real Exams
    const exams = (tests || []).map(rawT => {
      const t = testMap[rawT.id] || rawT;
      const qList = t.questions || [];
      const testSubs = (submissions || []).filter(s => s.test_id === t.id);
      const totalSubs = testSubs.length;
      const cutoff = Math.max(0, Math.round((qList.length > 0 ? qList.length * 4 : 100) * 0.35));

      // Base subject structure from test questions
      const subjTemplateMap = {};
      qList.forEach(q => {
        const subj = q.subject || 'General';
        if (!subjTemplateMap[subj]) subjTemplateMap[subj] = { count: 0, max: 0, totalScore: 0, totalCorrect: 0, totalWrong: 0 };
        subjTemplateMap[subj].count += 1;
        subjTemplateMap[subj].max += 4;
      });
      if (qList.length === 0 && totalSubs > 0) {
        subjTemplateMap['General'] = { count: 0, max: 100, totalScore: 0, totalCorrect: 0, totalWrong: 0 };
      }

      // Evaluate all attendees first so exam-level topper, average, median & distribution match 100%
      const evaluatedSubs = testSubs.map(sub => ({
        sub,
        evalRes: evaluateSubmission(sub, qList, t.savedOrder)
      }));
      evaluatedSubs.sort((a, b) => b.evalRes.finalScore - a.evalRes.finalScore);

      const attendees = evaluatedSubs.map(({ sub, evalRes }, rIdx) => {
        const studentInfo = students.find(s => s.id === sub.user_id) || {
          id: sub.user_id,
          name: 'Student',
          rollNo: 'IK-0000',
          email: 'student@example.com'
        };

        // Accumulate real subject stats for exam-level subjectBreakdown
        Object.keys(subjTemplateMap).forEach(subjName => {
          const item = evalRes.subjScoresMap[subjName] || { score: 0, correct: 0, wrong: 0 };
          subjTemplateMap[subjName].totalScore += item.score;
          subjTemplateMap[subjName].totalCorrect += item.correct;
          subjTemplateMap[subjName].totalWrong += item.wrong;
        });

        const totalAttempted = evalRes.finalCorrect + evalRes.finalWrong;
        const acc = totalAttempted > 0 ? Math.round((evalRes.finalCorrect / totalAttempted) * 100) : 0;

        return {
          id: studentInfo.id,
          rollNo: studentInfo.rollNo,
          name: studentInfo.name,
          email: studentInfo.email,
          score: evalRes.finalScore,
          accuracy: acc,
          timeTaken: '—',
          rank: rIdx + 1,
          percentile: totalSubs > 0 ? `${Math.round(((totalSubs - rIdx) / totalSubs) * 100)} %ile` : '0 %ile',
          proctorStatus: sub.answers?.proctoring?.violations_count > 0 ? 'FLAGGED' : 'CLEARED',
          timeWastage: '—',
          subjects: Object.keys(subjTemplateMap).map(subjName => {
            const item = evalRes.subjScoresMap[subjName] || { score: 0, maxScore: subjTemplateMap[subjName].max, correct: 0, wrong: 0, skipped: 0 };
            return {
              name: subjName,
              score: item.score,
              max: item.maxScore || subjTemplateMap[subjName].max || 100,
              correct: item.correct,
              wrong: item.wrong,
              skipped: item.skipped
            };
          }),
          questionMatrix: evalRes.qMatrix
        };
      });

      const scores = attendees.map(a => a.score);
      const highestScore = scores.length > 0 ? Math.max(...scores) : 0;
      const avgScore = scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;
      const sortedScores = [...scores].sort((a, b) => a - b);
      const medianScore = sortedScores.length > 0 ? sortedScores[Math.floor(sortedScores.length / 2)] : 0;
      const cutoffClearedCount = scores.filter(sc => sc >= cutoff).length;
      const cutoffClearanceRate = totalSubs > 0 ? `${Math.round((cutoffClearedCount / totalSubs) * 100)}%` : '0%';

      const subjectBreakdown = Object.keys(subjTemplateMap).map(s => {
        const agg = subjTemplateMap[s];
        const attempted = agg.totalCorrect + agg.totalWrong;
        return {
          name: s,
          avgScore: totalSubs > 0 ? Math.round(agg.totalScore / totalSubs) : 0,
          max: agg.max,
          accuracy: attempted > 0 ? Number(((agg.totalCorrect / attempted) * 100).toFixed(1)) : 0
        };
      });

      // Attach full question content once per exam (deduplicated from per-attendee questionMatrix)
      const orderedQuestions = applyQuestionOrder(qList, t.savedOrder).map((q, idx) => ({
        id: q.id,
        qNum: idx + 1,
        subject: q.subject || 'General',
        topic: q.chapter || `${q.subject || 'General'} Problem`,
        question_pattern: q.question_pattern || 'MCQ',
        text: q.text || '',
        sub_text: q.sub_text || '',
        image_url: q.image_url || null,
        options: Array.isArray(q.options) ? q.options : [],
        correctAnswer: q.correct_answer ?? null,
        explanation: q.explanation || ''
      }));

      return {
        id: t.id,
        title: t.title,
        category: t.category,
        duration_minutes: t.duration_minutes || 180,
        maxScore: qList.length > 0 ? qList.length * 4 : 100,
        cutoff,
        date: t.created_at ? t.created_at.slice(0, 10) : '2026-08-01',
        totalSubmissions: totalSubs,
        highestScore,
        avgScore,
        medianScore,
        cutoffClearanceRate,
        scoreDistribution: [
          { range: '< 0 (Negative)', count: scores.filter(sc => sc < 0).length, color: 'bg-rose-500/40' },
          { range: '0 - 20', count: scores.filter(sc => sc >= 0 && sc <= 20).length, color: 'bg-amber-500/40' },
          { range: '21 - 50', count: scores.filter(sc => sc > 20 && sc <= 50).length, color: 'bg-primary/50' },
          { range: '51 - 100', count: scores.filter(sc => sc > 50).length, color: 'bg-emerald-500/60' }
        ],
        subjectBreakdown,
        questions: orderedQuestions,
        attendees
      };
    });

    res.json({
      success: true,
      students,
      exams
    });
  } catch (err) {
    console.error("[GET_STUDENT_ANALYTICS_ERROR]", err.message);
    res.status(500).json({ error: "Failed to generate student analytics from database." });
  }
});

// Helper to ensure 'question-assets' storage bucket exists in Supabase
async function ensureQuestionBucket() {
  try {
    const { data: buckets, error } = await supabaseAdmin.storage.listBuckets();
    if (!error && buckets) {
      const exists = buckets.some(b => b.name === 'question-assets');
      if (!exists) {
        await supabaseAdmin.storage.createBucket('question-assets', {
          public: true,
          fileSizeLimit: 10485760
        });
        console.log("[STORAGE] Created 'question-assets' public storage bucket.");
      }
    }
  } catch (e) {
    console.warn("[STORAGE] Bucket check/create warning:", e.message);
  }
}

// 7.7b On-demand AI classification of Chapter, Subtopic & Level for a single question
app.post('/api/admin/classify-question', async (req, res) => {
  try {
    const {
      subject = 'Physics',
      examPattern = 'JEE Main',
      questionPattern = 'MCQ',
      text = '',
      subText = '',
      options = [],
      imageUrl = '',
      allowedChapters = [],
      allowedSubtopicsMap = {}
    } = req.body || {};

    if (!ai) {
      return res.status(503).json({ error: 'Gemini API key is not configured on the server.' });
    }
    if (!text?.trim() && !imageUrl) {
      return res.status(400).json({ error: 'Question text or image is required for AI classification.' });
    }

    const optText = Array.isArray(options)
      ? options.map((o, i) => `(${String.fromCharCode(65 + i)}) ${typeof o === 'string' ? o : o?.text || ''}`).join('\n')
      : '';

    const chaptersListStr = Array.isArray(allowedChapters) && allowedChapters.length > 0
      ? allowedChapters.map(c => `- ${c}: [${(allowedSubtopicsMap[c] || []).join(' | ')}]`).join('\n')
      : 'Use standard NCERT Class 11/12 chapters and subtopics.';

    const prompt = `
You are an expert Indian JEE/NEET academic classifier.
Given a ${subject} question (${examPattern}, ${questionPattern}):
1. Select the single best matching "chapter" strictly from the allowed list below.
2. Select the single best matching "subtopic" strictly from that chapter's subtopics list (or "" if none fits).
3. Determine the difficulty "level" ("Easy", "Medium", or "Hard") calibrated for ${examPattern}.

Allowed Chapters and their Subtopics for ${subject}:
${chaptersListStr}

Question Text:
${text}
${subText ? `\nSub-text / Context:\n${subText}` : ''}
${optText ? `\nOptions:\n${optText}` : ''}

Return ONLY valid JSON:
{
  "chapter": "<exact chapter from allowed list>",
  "subtopic": "<exact subtopic from that chapter's list or empty string>",
  "level": "Easy" | "Medium" | "Hard"
}
`;

    const contents = [];
    if (imageUrl && /^https?:\/\//i.test(imageUrl)) {
      try {
        const imgResp = await fetch(imageUrl);
        if (imgResp.ok) {
          const buf = Buffer.from(await imgResp.arrayBuffer());
          const mimeType = imgResp.headers.get('content-type') || 'image/png';
          contents.push({ inlineData: { data: buf.toString('base64'), mimeType } });
        }
      } catch (imgErr) {
        console.warn('[CLASSIFY_Q_IMG_WARN]', imgErr.message);
      }
    }
    contents.push(prompt);

    const modelsToTry = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-flash-lite-latest'];
    let parsed = null;

    for (const modelName of modelsToTry) {
      try {
        const aiRes = await ai.models.generateContent({
          model: modelName,
          contents,
          config: { responseMimeType: 'application/json' }
        });
        if (aiRes?.text) {
          const cleanJson = aiRes.text.replace(/```json|```/gi, '').trim();
          parsed = JSON.parse(cleanJson);
          break;
        }
      } catch (err) {
        console.warn(`[CLASSIFY_Q] Model ${modelName} failed:`, err.message);
      }
    }

    if (!parsed) {
      return res.status(502).json({ error: 'AI classification failed across available models.' });
    }

    // Validate against allowed lists
    let chapter = parsed.chapter || '';
    if (Array.isArray(allowedChapters) && allowedChapters.length > 0 && !allowedChapters.includes(chapter)) {
      const match = allowedChapters.find(c => c.toLowerCase() === chapter.toLowerCase()) ||
        allowedChapters.find(c => c.toLowerCase().includes(chapter.toLowerCase()));
      chapter = match || allowedChapters[0];
    }

    const allowedSubs = allowedSubtopicsMap[chapter] || [];
    let subtopic = parsed.subtopic || '';
    if (allowedSubs.length > 0 && subtopic && !allowedSubs.includes(subtopic)) {
      const subMatch = allowedSubs.find(s => s.toLowerCase() === subtopic.toLowerCase()) ||
        allowedSubs.find(s => s.toLowerCase().includes(subtopic.toLowerCase()));
      subtopic = subMatch || allowedSubs[0] || '';
    }

    const level = ['Easy', 'Medium', 'Hard'].includes(parsed.level) ? parsed.level : 'Medium';

    res.json({ success: true, chapter, subtopic, level, source: 'ai' });
  } catch (err) {
    console.error('[CLASSIFY_Q_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to classify question.' });
  }
});

// 7.7 Extract questions from PDF Images (Admin only)
app.post('/api/admin/extract-pdf', async (req, res) => {
  try {
    const { images } = req.body;
    if (!images || !Array.isArray(images) || images.length === 0) {
      return res.status(400).json({ error: "No images provided" });
    }

    // Fast-path bypass using pre-extracted cache file to avoid rate limits (only during integration testing)
    const fs = require('fs');
    const path = require('path');
    const cachePath = path.join(__dirname, 'cached_questions.json');
    if (req.headers['x-use-cache'] === 'true' && fs.existsSync(cachePath)) {
      console.log("[EXTRACT_PDF] Serving questions from local cached_questions.json...");
      try {
        const cachedData = fs.readFileSync(cachePath, 'utf8');
        const parsedQuestions = JSON.parse(cachedData);
        return res.json({ success: true, questions: parsedQuestions });
      } catch (cacheErr) {
        console.error("[EXTRACT_PDF] Error reading cached questions:", cacheErr);
      }
    }

    if (!ai) {
      return res.status(500).json({ error: "Gemini API key is not configured on the server." });
    }

    const prompt = `
You are an expert STEM document parser. 
Attached is a high-resolution image snapshot of a page from a PDF test paper.

Return ONLY a valid JSON object matching this schema (do not include markdown formatting like \`\`\`json or backticks, return raw JSON string):
{
  "questions": [
    // A JSON array of question objects extracted from this page. If there are no questions, return an empty array [].
    // Each question object must strictly match this schema:
    {
      "question_number": "51", // The question number if explicitly written next to the question (e.g., "51.", "(51)"), else null
      "subject": "Physics", // Infer subject if possible (Physics, Chemistry, Mathematics, Biology), else "Physics"
      "chapter": "Inferred standard NCERT Class 11/12 Chapter name (e.g. 'Motion in a Plane', 'Electrochemistry', 'Integrals', 'Human Reproduction') matching the subject, or null if uncertain",
      "subtopic": "Inferred syllabus subtopic (e.g. 'Uniform Circular Motion & Centripetal Acceleration', 'Nernst Equation and Applications', 'Integration by Parts') if identifiable, or null",
      "level": "Inferred question difficulty: exactly 'Easy', 'Medium', or 'Hard' (default 'Medium')",
      "exam_pattern": "Inferred exam target: exactly 'JEE Main', 'JEE Advanced', or 'NEET' (default 'JEE Main')",
      "question_pattern": "MUST BE EXACTLY 'MCQ' or 'NUMERICAL'",
      "type": "mcq", // Alias for question_pattern (MUST BE EXACTLY 'mcq' or 'numerical')
      "text": "The main question text BEFORE the diagram or image, with LaTeX for math like $\\int x^2 dx$ or $\\frac{1}{2}$",
      "sub_text": "Any optional question text or follow-up question that appears AFTER the diagram or image, with LaTeX if applicable, or null if there is no text below the diagram",
      "options": ["Option A text", "Option B text", "Option C text", "Option D text"],
      "correct_answer": "", // Leave empty if not explicitly found in the text
      "explanation": "Step-by-step solution, mathematical proof, or rationale if present on page, else null",
      "diagram_bbox": [ymin, xmin, ymax, xmax] // CRITICAL: If this question has ANY associated visual diagram, graph, circuit, pulley, ray diagram, chemical reaction scheme, benzene/organic structure, chart, apparatus, or biological illustration on the page image, return its tight bounding box coordinates as integers normalized to a 0-1000 scale [ymin, xmin, ymax, xmax]. If no diagram exists for this question, return null.
    }
  ],
  "answer_key": {
    // If the page contains a table, grid, list, or sheet of correct answers/keys (e.g. "51)2  52)2" or a mapping of question numbers to their correct answers), extract it as a key-value map here. 
    // Example: { "51": "2", "52": "2", "71": "26", "75": "14" }
    // If no answer key or answer grid is present on the page, return an empty object {}.
  }
}

INSTRUCTIONS FOR DIAGRAM AND IMAGE DETECTION:
1. Examine each question carefully. If it refers to "figure", "graph", "diagram", "circuit", "chart", "table", "as shown below", or visually contains a diagram/illustration, identify the exact visual diagram area.
2. Provide the bounding box in "diagram_bbox" as [ymin, xmin, ymax, xmax] where 0 is the top/left edge of the page image, and 1000 is the bottom/right edge.
3. Keep the bounding box focused on the diagram/illustration and its immediate labels/axes without including the question text or options.
`;

    const allQuestions = [];
    const allAnswers = {};

    for (let idx = 0; idx < images.length; idx++) {
      const base64 = images[idx];
      const contentsArr = [
        { inlineData: { data: base64, mimeType: "image/jpeg" } },
        prompt
      ];

      const modelsToTry = [
        'gemini-3.8-flash',
        'gemini-3.5-flash',
        'gemini-flash-latest',
        'gemini-3.1-flash-lite',
        'gemini-flash-lite-latest',
        'gemini-2.5-flash'
      ];
      let responseText = null;
      let lastError = null;

      for (const modelName of modelsToTry) {
        let retries = 3;
        while (retries > 0) {
          try {
            console.log(`[EXTRACT_PDF] Page ${idx + 1}/${images.length} - Trying model: ${modelName} (Attempt ${4 - retries}/3)...`);
            const res = await ai.models.generateContent({
              model: modelName,
              contents: contentsArr,
              config: {
                responseMimeType: "application/json"
              }
            });
            if (res && res.text) {
              console.log(`[EXTRACT_PDF] Page ${idx + 1}/${images.length} - Success with model: ${modelName}`);
              responseText = res.text;
              break;
            }
          } catch (err) {
            console.warn(`[EXTRACT_PDF] Page ${idx + 1}/${images.length} - Model ${modelName} failed:`, err.message);
            lastError = err;

            if (err.message?.includes('PerDay') || (err.message?.includes('quota') && err.message?.includes('exceeded'))) {
              console.log(`[EXTRACT_PDF] Daily quota reached for ${modelName}. Switching immediately to next model...`);
              break;
            } else if (err.message?.includes('429') || err.message?.includes('503') || err.message?.includes('RESOURCE_EXHAUSTED')) {
              console.log(`[EXTRACT_PDF] Rate limit or service busy on ${modelName}. Waiting 3s before retry...`);
              await new Promise(resolve => setTimeout(resolve, 3000));
              retries--;
            } else {
              break;
            }
          }
        }
        if (responseText) break;
      }

      // Fallback to OpenAI gpt-4o-mini if Gemini failed and OpenAI is configured
      if (!responseText && openaiClient) {
        try {
          console.log(`[EXTRACT_PDF] Page ${idx + 1}/${images.length} - Trying OpenAI gpt-4o-mini fallback...`);
          const res = await openaiClient.chat.completions.create({
            model: "gpt-4o-mini",
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: prompt },
                  {
                    type: "image_url",
                    image_url: {
                      url: `data:image/jpeg;base64,${base64}`
                    }
                  }
                ]
              }
            ],
            response_format: { type: "json_object" },
            max_tokens: 4096
          });
          if (res && res.choices && res.choices[0] && res.choices[0].message) {
            console.log(`[EXTRACT_PDF] Page ${idx + 1}/${images.length} - Success with OpenAI gpt-4o-mini`);
            responseText = res.choices[0].message.content;
          }
        } catch (err) {
          console.warn(`[EXTRACT_PDF] Page ${idx + 1}/${images.length} - OpenAI fallback failed:`, err.message);
          lastError = err;
        }
      }

      if (!responseText) {
        throw new Error(`Failed to extract page ${idx + 1}. Last error: ${lastError?.message || 'Unknown error'}`);
      }

      let rawJson = responseText || '';
      rawJson = rawJson.replace(/```json/g, '').replace(/```/g, '').trim();

      // Sanitize rawJson: escape any unescaped backslashes that are part of LaTeX or math macros
      rawJson = rawJson.replace(/(?<!\\)\\(?!["\\]|u[0-9a-fA-F]{4})/g, '\\\\');

      try {
        let parsed = null;
        try {
          parsed = JSON.parse(rawJson);
        } catch (pe) {
          // Attempt regex match if direct JSON parse fails
          const matchArr = rawJson.match(/\[[\s\S]*\]/);
          const matchObj = rawJson.match(/\{[\s\S]*\}/);
          if (matchArr) {
            parsed = JSON.parse(matchArr[0]);
          } else if (matchObj) {
            parsed = JSON.parse(matchObj[0]);
          } else {
            throw pe;
          }
        }

        if (Array.isArray(parsed)) {
          const mapped = parsed.map(q => ({
            ...q,
            page_index: idx
          }));
          allQuestions.push(...mapped);
          console.log(`[EXTRACT_PDF] Page ${idx + 1} - Extracted ${mapped.length} questions (fallback array format).`);
        } else if (parsed && typeof parsed === 'object') {
          let questionsFound = false;
          let answerKeyFound = false;

          if (parsed.questions && Array.isArray(parsed.questions)) {
            const mapped = parsed.questions.map(q => ({
              ...q,
              page_index: idx
            }));
            allQuestions.push(...mapped);
            questionsFound = true;
            console.log(`[EXTRACT_PDF] Page ${idx + 1} - Extracted ${mapped.length} questions.`);
          }

          if (parsed.answer_key && typeof parsed.answer_key === 'object') {
            const ansCount = Object.keys(parsed.answer_key).length;
            if (ansCount > 0) {
              Object.assign(allAnswers, parsed.answer_key);
              answerKeyFound = true;
              console.log(`[EXTRACT_PDF] Page ${idx + 1} - Extracted ${ansCount} answer key entries.`);
            }
          }

          // Legacy FORMAT A support
          if (parsed.type === 'answer_key' && parsed.answers) {
            const ansCount = Object.keys(parsed.answers).length;
            if (ansCount > 0) {
              Object.assign(allAnswers, parsed.answers);
              answerKeyFound = true;
              console.log(`[EXTRACT_PDF] Page ${idx + 1} - Extracted ${ansCount} answer key entries (fallback legacy format).`);
            }
          }

          if (!questionsFound && !answerKeyFound) {
            console.warn(`[EXTRACT_PDF] Page ${idx + 1} returned empty/unknown JSON structure:`, rawJson);
          }
        } else {
          console.warn(`[EXTRACT_PDF] Page ${idx + 1} returned unknown JSON structure:`, rawJson);
        }
      } catch (parseError) {
        console.error(`[EXTRACT_PDF] Page ${idx + 1} JSON parse/extraction error:`, parseError, rawJson);
        throw new Error(`AI failed to format the output into valid JSON on page ${idx + 1}.`);
      }

      if (idx < images.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    }

    if (Object.keys(allAnswers).length > 0) {
      console.log(`[EXTRACT_PDF] Merging ${Object.keys(allAnswers).length} answers into ${allQuestions.length} questions...`);
      for (const q of allQuestions) {
        let qNum = q.question_number;
        if (!qNum && q.text) {
          // Fallback: search for numbers at start of text, e.g. "51." or "(51)" or "51)"
          const match = q.text.match(/^\s*(?:Q\s*)?\(?(\d+)\)?[\.\)]/i);
          if (match) {
            qNum = match[1];
          }
        }

        if (qNum && allAnswers[qNum]) {
          const ansVal = String(allAnswers[qNum]).trim();

          if (q.type?.toLowerCase() === 'mcq') {
            let mappedIndex = null;
            if (/^[1-4]$/.test(ansVal)) {
              mappedIndex = parseInt(ansVal, 10) - 1;
            } else if (/^[A-D]$/i.test(ansVal)) {
              mappedIndex = ansVal.toUpperCase().charCodeAt(0) - 65;
            }

            if (mappedIndex !== null && mappedIndex >= 0 && mappedIndex < 4) {
              const optionsMap = ["Option A", "Option B", "Option C", "Option D"];
              q.correct_answer = optionsMap[mappedIndex];
              console.log(`[EXTRACT_PDF] Question ${qNum} mapped to MCQ label ${optionsMap[mappedIndex]} (answer: ${ansVal})`);
            } else {
              q.correct_answer = ansVal;
              console.log(`[EXTRACT_PDF] Question ${qNum} mapped to correct_answer: ${ansVal}`);
            }
          } else {
            // Numerical/Integer
            q.correct_answer = ansVal;
            console.log(`[EXTRACT_PDF] Numerical Question ${qNum} mapped to literal: ${ansVal}`);
          }
        }
      }
    }

    const sanitizedQuestions = allQuestions.map(q => ({
      ...q,
      text: sanitizeMathText(q.text),
      sub_text: sanitizeMathText(q.sub_text),
      explanation: sanitizeMathText(q.explanation),
      options: Array.isArray(q.options) ? q.options.map(opt => {
        if (typeof opt === 'string') return sanitizeMathText(opt);
        if (typeof opt === 'object' && opt !== null) return { ...opt, text: sanitizeMathText(opt.text) };
        return opt;
      }) : []
    }));

    res.json({ success: true, questions: sanitizedQuestions });
  } catch (err) {
    console.error("[EXTRACT_PDF_ERROR]", err.message);
    res.status(500).json({ error: err.message || "Failed to extract PDF" });
  }
});

// 7.7.4 Upload Question Asset Image (Admin only)
app.post('/api/admin/upload-image', upload.single('file'), async (req, res) => {
  try {
    let buffer;
    let contentType = 'image/png';
    let safeName;

    if (req.file) {
      buffer = req.file.buffer;
      contentType = req.file.mimetype || 'image/png';
      const ext = req.file.originalname?.split('.').pop() || 'png';
      safeName = `question_${Date.now()}_${Math.floor(Math.random() * 10000)}.${ext}`;
    } else if (req.body?.base64Data) {
      const base64Data = req.body.base64Data;
      const mimeMatch = base64Data.match(/^data:([^;]+);base64,/);
      contentType = req.body.contentType || (mimeMatch ? mimeMatch[1] : 'image/png');
      const cleanBase64 = base64Data.replace(/^data:[^;]+;base64,/, '');
      buffer = Buffer.from(cleanBase64, 'base64');

      let ext = 'png';
      if (contentType.includes('jpeg') || contentType.includes('jpg')) ext = 'jpg';
      else if (contentType.includes('webp')) ext = 'webp';
      else if (contentType.includes('svg')) ext = 'svg';
      else if (contentType.includes('gif')) ext = 'gif';

      safeName = req.body.filename || `question_${Date.now()}_${Math.floor(Math.random() * 10000)}.${ext}`;
    } else {
      return res.status(400).json({ error: "No image file or base64Data provided" });
    }

    await ensureQuestionBucket();

    const filePath = `questions/${safeName}`;

    const { error: uploadError } = await supabaseAdmin.storage
      .from('question-assets')
      .upload(filePath, buffer, {
        contentType,
        upsert: true
      });

    if (uploadError) {
      console.warn("[UPLOAD_IMAGE] Storage upload warning:", uploadError.message);
      if (req.body?.base64Data) {
        return res.json({ success: true, publicUrl: req.body.base64Data });
      }
      return res.status(500).json({ error: uploadError.message });
    }

    const { data: { publicUrl } } = supabaseAdmin.storage
      .from('question-assets')
      .getPublicUrl(filePath);

    return res.json({ success: true, publicUrl });
  } catch (err) {
    console.error("[UPLOAD_IMAGE_ERROR]", err.message);
    if (req.body?.base64Data) {
      return res.json({ success: true, publicUrl: req.body.base64Data });
    }
    return res.status(500).json({ error: err.message || "Failed to upload image" });
  }
});

async function performFormulaOcr(base64Data, mimeType = 'image/png') {
  const prompt = `You are an expert mathematical and scientific OCR system.
Transcribe the exact mathematical equation, chemical formula, or scientific notation shown in this image into valid LaTeX.
Rules:
1. Return ONLY the LaTeX code wrapped in $...$ (or $$...$$ for display formulas).
2. Do not include markdown code blocks like \`\`\`latex or \`\`\`.
3. Do not include any conversational text or explanation.
4. If the formula has a horizontal fraction bar between numerator and denominator, format as \\frac{numerator}{denominator} (or \\left(\\frac{numerator}{denominator}\\right) if enclosed in parentheses). NEVER use matrices or vectors (\\begin{pmatrix}) for fractions!
5. Chemical reactions and formulas:
   - Use standard LaTeX notation, e.g., (NH_4)_2S(s), 2NH_3(g), H_2S(g), H_2O, etc.
   - For equilibrium arrows, use \\rightleftharpoons or \\leftrightarrow or \\to or \\rightleftarrows as depicted.
   - Retain phase labels like (s), (l), (g), (aq).
   - Retain constants, units, and powers like K_{p1} = 9 \\times 10^{-3}\\text{ atm}^3.
6. Greek letters: \\Delta for Δ, \\alpha, \\beta, etc. Subscripts use _{}, superscripts use ^{}.`;

  const contents = [
    { inlineData: { data: base64Data, mimeType } },
    prompt
  ];

  const modelsToTry = [
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash',
    'gemini-3.7-flash',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash'
  ];

  let latex = '';
  if (ai) {
    for (const model of modelsToTry) {
      try {
        const result = await Promise.race([
          ai.models.generateContent({ model, contents }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 12000))
        ]);
        if (result && result.text) {
          latex = result.text.trim();
          break;
        }
      } catch (mErr) {
        console.warn(`[OCR_FORMULA] Model ${model} skipped:`, mErr.message);
      }
    }
  }

  // Fast fallback to OpenAI gpt-4o-mini if Gemini failed or timed out
  if (!latex && openaiClient) {
    try {
      console.log(`[OCR_FORMULA] Fast OpenAI gpt-4o-mini vision fallback...`);
      const openAiRes = await Promise.race([
        openaiClient.chat.completions.create({
          model: "gpt-4o-mini",
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                {
                  type: "image_url",
                  image_url: {
                    url: `data:${mimeType};base64,${base64Data}`
                  }
                }
              ]
            }
          ],
          max_tokens: 300
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('OpenAI Timeout')), 12000))
      ]);
      if (openAiRes && openAiRes.choices && openAiRes.choices[0] && openAiRes.choices[0].message) {
        latex = openAiRes.choices[0].message.content.trim();
      }
    } catch (oErr) {
      console.warn(`[OCR_FORMULA] OpenAI fallback skipped:`, oErr.message);
    }
  }

  if (!latex) return '';

  latex = latex.replace(/```(?:latex|json|tex)?/g, '').replace(/```/g, '').trim();
  if (latex.startsWith('\\[') && latex.endsWith('\\]')) {
    latex = `$${latex.slice(2, -2).trim()}$`;
  } else if (latex.startsWith('$$') && latex.endsWith('$$') && latex.length >= 4) {
    latex = `$${latex.slice(2, -2).trim()}$`;
  } else if (!latex.startsWith('$')) {
    latex = `$${latex}$`;
  }

  return latex;
}

// 7.7.4B OCR a formula image into LaTeX
app.post('/api/admin/ocr-formula', async (req, res) => {
  try {
    const { image } = req.body;
    if (!image) {
      return res.status(400).json({ error: "No image provided" });
    }

    let mimeType = 'image/png';
    let base64Data = '';

    if (image.startsWith('data:')) {
      const match = image.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        mimeType = match[1];
        base64Data = match[2];
      }
    } else if (image.startsWith('http')) {
      try {
        const axiosLib = require('axios');
        const imgRes = await axiosLib.get(image, { responseType: 'arraybuffer' });
        base64Data = Buffer.from(imgRes.data).toString('base64');
        mimeType = imgRes.headers['content-type'] || 'image/png';
      } catch (dlErr) {
        console.warn("[OCR_FORMULA] Failed to download image from URL:", dlErr.message);
      }
    }

    if (!base64Data) {
      return res.status(400).json({ error: "Invalid image format" });
    }

    const latex = await performFormulaOcr(base64Data, mimeType);
    if (!latex) {
      return res.status(500).json({ error: "Could not transcribe formula from image" });
    }

    return res.json({ success: true, latex });
  } catch (err) {
    console.error("[OCR_FORMULA_ERROR]", err.message);
    res.status(500).json({ error: err.message || "Failed to OCR formula image" });
  }
});

// 7.7.4C Resolve Word MathType / WMF / OLE formulas embedded in clipboard HTML
app.post('/api/admin/resolve-word-math', async (req, res) => {
  try {
    const { htmlText, plainText } = req.body;
    if (!htmlText) {
      return res.json({ success: false, resolvedHtml: htmlText || '' });
    }

    let modifiedHtml = htmlText;

    // Match file:/// URLs pointing to images (e.g. clip_image001.wmz, .wmf, .png)
    const fileSrcRegex = /file:\/\/\/([a-zA-Z]:[\\\/][^"'>\r\n]+)/gi;
    const matches = Array.from(modifiedHtml.matchAll(fileSrcRegex));

    // Deduplicate matches by fullUrl so each image is OCRed once
    const uniqueMatches = [];
    const seenUrls = new Set();
    for (const match of matches) {
      if (!seenUrls.has(match[0])) {
        seenUrls.add(match[0]);
        uniqueMatches.push(match);
      }
    }

    // Process all unique formula images in PARALLEL
    const ocrResults = await Promise.all(
      uniqueMatches.map(async (match) => {
        const fullUrl = match[0];
        let rawPath = decodeURIComponent(match[1]).trim();
        let localPath = rawPath.replace(/\//g, '\\');

        if (!fs.existsSync(localPath)) {
          return null;
        }

        try {
          let pngB64 = '';
          const ext = path.extname(localPath).toLowerCase();
          if (ext === '.wmz' || ext === '.wmf') {
            let wmfBytes = fs.readFileSync(localPath);
            if (ext === '.wmz' || (wmfBytes[0] === 0x1f && wmfBytes[1] === 0x8b)) {
              wmfBytes = zlib.gunzipSync(wmfBytes);
            }
            const b64 = wmfBytes.toString('base64');
            const psScript = `
              Add-Type -AssemblyName System.Drawing
              $bytes = [Convert]::FromBase64String('${b64}')
              $ms = New-Object System.IO.MemoryStream(,$bytes)
              $mf = New-Object System.Drawing.Imaging.Metafile($ms)
              $rawW = [Math]::Max(1, [int]$mf.Width)
              $rawH = [Math]::Max(1, [int]$mf.Height)
              $w = [Math]::Min(1400, [Math]::Max(400, $rawW * 2))
              if ($rawW -gt 1400) { $w = 1400 }
              $h = [Math]::Max(1, [int]($rawH * ($w / $rawW)))
              if ($h -gt 600) {
                $h = 600
                $w = [Math]::Max(1, [int]($rawW * ($h / $rawH)))
              }
              $bmp = New-Object System.Drawing.Bitmap($w, $h)
              $g = [System.Drawing.Graphics]::FromImage($bmp)
              $g.Clear([System.Drawing.Color]::White)
              $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
              $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
              $g.DrawImage($mf, 0, 0, $w, $h)
              $out = New-Object System.IO.MemoryStream
              $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
              $g.Dispose()
              $bmp.Dispose()
              $mf.Dispose()
              [Convert]::ToBase64String($out.ToArray())
            `;
            pngB64 = cp.execSync('powershell -NoProfile -Command "' + psScript.replace(/\r?\n/g, '; ') + '"', {
              encoding: 'utf8',
              maxBuffer: 10 * 1024 * 1024
            }).trim();
          } else if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') {
            pngB64 = fs.readFileSync(localPath).toString('base64');
          }

          if (pngB64) {
            const formulaLatex = await performFormulaOcr(pngB64, 'image/png');
            if (formulaLatex) {
              const cleanLatex = formulaLatex.replace(/^\$+|\$+$/g, '').trim();
              return { fullUrl, cleanLatex };
            }
          }
        } catch (procErr) {
          console.warn('[RESOLVE_WORD_MATH] Failed to process image:', localPath, procErr.message);
        }
        return null;
      })
    );

    // Replace all resolved formulas with clean LaTeX in modifiedHtml
    const escapeReg = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const res of ocrResults) {
      if (!res || !res.cleanLatex) continue;
      const { fullUrl, cleanLatex } = res;
      const escapedUrl = escapeReg(fullUrl);

      // Matches the entire Word VML shape construct:
      // <!--[if gte vml 1]>...<v:shape>...src="fullUrl"...</v:shape>...<![endif]-->
      // and optional <![if !vml]>...<![endif]> fallback raster image
      // and optional <!--[if gte mso 9]>...<![endif]--> OLE object comment
      const fullWordShapeRegex = new RegExp(
        `(?:<!--\\[if\\s+gte\\s+vml[^\\]]*\\]>\\s*)?(?:<span[^>]*>\\s*)?<v:shape[^>]*>[\\s\\S]*?${escapedUrl}[\\s\\S]*?<\\/v:shape>(?:\\s*<\\/span>)?(?:\\s*<!\\[endif\\]-->)?(?:\\s*<!\\[if\\s+!vml[^\\]]*\\]>[\\s\\S]*?<!\\[endif\\]>)?(?:\\s*<!--\\[if\\s+gte\\s+mso[^\\]]*\\]>[\\s\\S]*?<!\\[endif\\]-->)?|<img[^>]*${escapedUrl}[^>]*>`,
        'gi'
      );

      if (fullWordShapeRegex.test(modifiedHtml)) {
        modifiedHtml = modifiedHtml.replace(fullWordShapeRegex, ` $${cleanLatex}$ `);
      } else {
        modifiedHtml = modifiedHtml.replace(fullUrl, ` $${cleanLatex}$ `);
      }
    }

    return res.json({ success: true, resolvedHtml: modifiedHtml });
  } catch (err) {
    console.error('[RESOLVE_WORD_MATH_ERROR]', err.message);
    return res.status(500).json({ error: err.message });
  }
});

// 7.7.5 Extract questions from Word Document (Admin only)
app.post('/api/admin/extract-docx', async (req, res) => {
  try {
    const { docx } = req.body;
    if (!docx) {
      return res.status(400).json({ error: "No Word document provided" });
    }

    if (!ai) {
      return res.status(500).json({ error: "Gemini API key is not configured on the server." });
    }

    await ensureQuestionBucket();

    const buffer = Buffer.from(docx, 'base64');

    // Custom image converter that uploads images directly to Supabase storage
    const options = {
      convertImage: mammoth.images.imgElement(async (image) => {
        try {
          const imageBuffer = await image.read();
          const ext = image.contentType.split('/').pop() || 'png';
          const fileName = `extracted_docx_${Date.now()}_${Math.floor(Math.random() * 1000)}.${ext}`;
          const filePath = `questions/${fileName}`;

          const { error: uploadError } = await supabaseAdmin.storage
            .from('question-assets')
            .upload(filePath, imageBuffer, {
              contentType: image.contentType,
              upsert: true
            });

          if (uploadError) {
            console.error("[EXTRACT_DOCX] Image upload to Supabase failed:", uploadError.message);
            return { src: "" };
          }

          const { data: { publicUrl } } = supabaseAdmin.storage
            .from('question-assets')
            .getPublicUrl(filePath);

          console.log(`[EXTRACT_DOCX] Successfully uploaded docx image: ${publicUrl}`);
          return { src: publicUrl };
        } catch (imgErr) {
          console.error("[EXTRACT_DOCX] Error converting image:", imgErr);
          return { src: "" };
        }
      })
    };

    console.log("[EXTRACT_DOCX] Extracting text and images from Word document...");
    const mammothResult = await mammoth.convertToHtml({ buffer }, options);
    const htmlContent = mammothResult.value;

    const prompt = `
You are an expert STEM document parser. 
Attached is the HTML content of a Word (.docx) test paper. It contains text, formatting, math equations, and image tags pointing to uploaded diagrams.

Your task is to parse this document and extract all the test questions, options, and answer key.
Return ONLY a valid JSON object matching this schema (do not include markdown formatting like \`\`\`json or backticks, return raw JSON string):
{
  "questions": [
    // A JSON array of question objects extracted from this document. If there are no questions, return an empty array [].
    // Each question object must strictly match this schema:
    {
      "question_number": "51", // The question number if explicitly written next to the question (e.g., "51.", "(51)"), else null
      "subject": "Physics", // Infer subject if possible (Physics, Chemistry, Mathematics, Biology), else "Physics"
      "chapter": "Inferred standard NCERT Class 11/12 Chapter name (e.g. 'Motion in a Plane', 'Electrochemistry', 'Integrals', 'Human Reproduction') matching the subject, or null if uncertain",
      "subtopic": "Inferred syllabus subtopic (e.g. 'Uniform Circular Motion & Centripetal Acceleration', 'Nernst Equation and Applications', 'Integration by Parts') if identifiable, or null",
      "level": "Inferred question difficulty: exactly 'Easy', 'Medium', or 'Hard' (default 'Medium')",
      "exam_pattern": "Inferred exam target: exactly 'JEE Main', 'JEE Advanced', or 'NEET' (default 'JEE Main')",
      "question_pattern": "MUST BE EXACTLY 'MCQ' or 'NUMERICAL'",
      "type": "mcq", // Alias for question_pattern (MUST BE EXACTLY 'mcq' or 'numerical')
      "text": "The main question text BEFORE the diagram or image, with LaTeX for math like $\\int x^2 dx$ or $\\frac{1}{2}$",
      "sub_text": "Any optional question text or follow-up question that appears AFTER the diagram or image, with LaTeX if applicable, or null if there is no text below the diagram",
      "options": ["Option A text", "Option B text", "Option C text", "Option D text"], // A list of 4 options if type is "mcq", else an empty array []
      "correct_answer": "", // Leave empty if not explicitly found in the text or answer key
      "image_url": "URL of the diagram or image associated with this question. If an <img> tag is located inside or directly adjacent to this question's text, extract its src URL."
    }
  ],
  "answer_key": {
    // If the document contains a table, grid, list, or sheet of correct answers/keys (e.g. "51)2  52)2" or a mapping of question numbers to their correct answers), extract it as a key-value map here. 
    // Example: { "51": "2", "52": "2", "71": "26", "75": "14" }
    // If no answer key or answer grid is present, return an empty object {}.
  }
}
`;

    const contentsArr = [
      { text: htmlContent },
      prompt
    ];

    const modelsToTry = [
      'gemini-3.8-flash',
      'gemini-3.5-flash',
      'gemini-flash-latest',
      'gemini-3.1-flash-lite',
      'gemini-flash-lite-latest',
      'gemini-2.5-flash'
    ];
    let responseText = null;
    let lastError = null;

    for (const modelName of modelsToTry) {
      let retries = 3;
      while (retries > 0) {
        try {
          console.log(`[EXTRACT_DOCX] Trying model: ${modelName} (Attempt ${4 - retries}/3)...`);
          const res = await ai.models.generateContent({
            model: modelName,
            contents: contentsArr,
            config: {
              responseMimeType: "application/json"
            }
          });
          if (res && res.text) {
            console.log(`[EXTRACT_DOCX] Success with model: ${modelName}`);
            responseText = res.text;
            break;
          }
        } catch (err) {
          console.warn(`[EXTRACT_DOCX] Model ${modelName} failed:`, err.message);
          lastError = err;

          if (err.message?.includes('PerDay') || (err.message?.includes('quota') && err.message?.includes('exceeded'))) {
            console.log(`[EXTRACT_DOCX] Daily quota reached for ${modelName}. Switching immediately to next model...`);
            break;
          } else if (err.message?.includes('429') || err.message?.includes('503') || err.message?.includes('RESOURCE_EXHAUSTED')) {
            console.log(`[EXTRACT_DOCX] Rate limit or service busy on ${modelName}. Waiting 3s before retry...`);
            await new Promise(resolve => setTimeout(resolve, 3000));
            retries--;
          } else {
            break;
          }
        }
      }
      if (responseText) break;
    }

    // Fallback to OpenAI gpt-4o-mini if Gemini failed and OpenAI is configured
    if (!responseText && openaiClient) {
      try {
        console.log(`[EXTRACT_DOCX] Trying OpenAI gpt-4o-mini fallback...`);
        const res = await openaiClient.chat.completions.create({
          model: "gpt-4o-mini",
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "text", text: htmlContent }
              ]
            }
          ],
          response_format: { type: "json_object" },
          max_tokens: 4096
        });
        if (res && res.choices && res.choices[0] && res.choices[0].message) {
          console.log(`[EXTRACT_DOCX] Success with OpenAI gpt-4o-mini`);
          responseText = res.choices[0].message.content;
        }
      } catch (err) {
        console.warn(`[EXTRACT_DOCX] OpenAI fallback failed:`, err.message);
        lastError = err;
      }
    }

    if (!responseText) {
      throw new Error(`Failed to extract document content. Last error: ${lastError?.message || 'Unknown error'}`);
    }

    let rawJson = responseText || '';
    rawJson = rawJson.replace(/```json/g, '').replace(/```/g, '').trim();
    rawJson = rawJson.replace(/(?<!\\)\\(?!["\\]|u[0-9a-fA-F]{4})/g, '\\\\'); // sanitize escapes

    let parsed = null;
    try {
      parsed = JSON.parse(rawJson);
    } catch (pe) {
      const matchArr = rawJson.match(/\[[\s\S]*\]/);
      const matchObj = rawJson.match(/\{[\s\S]*\}/);
      if (matchArr) {
        parsed = JSON.parse(matchArr[0]);
      } else if (matchObj) {
        parsed = JSON.parse(matchObj[0]);
      } else {
        throw pe;
      }
    }

    const allQuestions = [];
    const allAnswers = {};

    if (Array.isArray(parsed)) {
      allQuestions.push(...parsed);
    } else if (parsed && typeof parsed === 'object') {
      if (parsed.questions && Array.isArray(parsed.questions)) {
        allQuestions.push(...parsed.questions);
      }
      if (parsed.answer_key && typeof parsed.answer_key === 'object') {
        Object.assign(allAnswers, parsed.answer_key);
      }
    }

    // Merge answers into questions
    if (Object.keys(allAnswers).length > 0) {
      console.log(`[EXTRACT_DOCX] Merging ${Object.keys(allAnswers).length} answers into ${allQuestions.length} questions...`);
      for (const q of allQuestions) {
        let qNum = q.question_number;
        if (!qNum && q.text) {
          const match = q.text.match(/^\s*(?:Q\s*)?\(?(\d+)\)?[\.\)]/i);
          if (match) {
            qNum = match[1];
          }
        }

        if (qNum && allAnswers[qNum]) {
          const ansVal = String(allAnswers[qNum]).trim();
          if (q.type?.toLowerCase() === 'mcq') {
            let mappedIndex = null;
            if (/^[1-4]$/.test(ansVal)) {
              mappedIndex = parseInt(ansVal, 10) - 1;
            } else if (/^[A-D]$/i.test(ansVal)) {
              mappedIndex = ansVal.toUpperCase().charCodeAt(0) - 65;
            }
            if (mappedIndex !== null && mappedIndex >= 0 && mappedIndex < 4) {
              const optionsMap = ["Option A", "Option B", "Option C", "Option D"];
              q.correct_answer = optionsMap[mappedIndex];
            } else {
              q.correct_answer = ansVal;
            }
          } else {
            q.correct_answer = ansVal;
          }
        }
      }
    }

    const sanitizedQuestions = allQuestions.map(q => ({
      ...q,
      text: sanitizeMathText(q.text),
      sub_text: sanitizeMathText(q.sub_text),
      explanation: sanitizeMathText(q.explanation),
      options: Array.isArray(q.options) ? q.options.map(opt => {
        if (typeof opt === 'string') return sanitizeMathText(opt);
        if (typeof opt === 'object' && opt !== null) return { ...opt, text: sanitizeMathText(opt.text) };
        return opt;
      }) : []
    }));

    res.json({ success: true, questions: sanitizedQuestions });
  } catch (err) {
    console.error("[EXTRACT_DOCX_ERROR]", err.message);
    res.status(500).json({ error: err.message || "Failed to extract Word document" });
  }
});

// 7.8 Add test (Admin only, bypasses RLS)
const testSubjectsFilePath = path.join(__dirname, 'test_subjects.json');

function getStoredTestSubjects() {
  return readJsonFileSafe(testSubjectsFilePath, {});
}

function saveStoredTestSubjects(map) {
  writeJsonFileSafe(testSubjectsFilePath, map);
}

async function validateSubjectWiseQuestions(targetSubject, questionIds = [], newQuestions = []) {
  if (!targetSubject) return null;
  const expected = String(targetSubject).trim().toLowerCase();

  if (Array.isArray(newQuestions) && newQuestions.length > 0) {
    const badNew = newQuestions.find(q => String(q?.subject || '').trim().toLowerCase() !== expected);
    if (badNew) {
      return `Subject-wise test is locked to "${targetSubject}". Found a question with subject "${badNew.subject || 'Unspecified'}".`;
    }
  }

  if (Array.isArray(questionIds) && questionIds.length > 0) {
    const { data: qRows, error } = await supabaseAdmin
      .from('questions')
      .select('id, subject')
      .in('id', questionIds);
    if (error) throw error;
    const badExisting = (qRows || []).find(q => String(q.subject || '').trim().toLowerCase() !== expected);
    if (badExisting) {
      return `Subject-wise test is locked to "${targetSubject}". Selected Question Bank item belongs to "${badExisting.subject || 'Unspecified'}".`;
    }
  }
  return null;
}

app.post('/api/admin/tests', async (req, res) => {
  try {
    const { title, category, duration_minutes, scheduled_at, created_by, questionIds, newQuestions, status, subject } = req.body;
    if (!title || !category) {
      return res.status(400).json({ error: "Title and category are required." });
    }

    // Default to 'draft' so teachers can proofread before publishing
    const isDraft = status === 'draft' || status === 'staged' || status === undefined;
    const baseCat = category.replace('__draft', '');
    const effectiveCategory = isDraft ? `${baseCat}__draft` : baseCat;
    const isSubjectWise = baseCat.toLowerCase().includes('chapter');
    const resolvedSubject = isSubjectWise && subject ? String(subject).trim() : null;

    if (resolvedSubject) {
      const subjectErr = await validateSubjectWiseQuestions(resolvedSubject, questionIds, newQuestions);
      if (subjectErr) {
        return res.status(400).json({ error: subjectErr });
      }
    }

    let testPayload = {
      title,
      category: effectiveCategory,
      duration_minutes: duration_minutes ? parseInt(duration_minutes) : 180,
      scheduled_at: scheduled_at || null,
      created_by: created_by || null,
      status: isDraft ? 'draft' : 'published',
      ...(resolvedSubject ? { subject: resolvedSubject } : {})
    };

    let { data, error } = await supabaseAdmin
      .from('tests')
      .insert(testPayload)
      .select()
      .single();

    if (error && (error.code === '42703' || error.message?.includes('status') || error.message?.includes('subject'))) {
      console.warn("[ADD_TEST_WARNING] Optional column not found in 'tests' table. Retrying with fallback...");
      const { status: _, subject: __, ...minimalPayload } = testPayload;
      const { data: fbData, error: fbError } = await supabaseAdmin
        .from('tests')
        .insert(minimalPayload)
        .select()
        .single();
      if (fbError) throw fbError;
      data = fbData;
      error = null;
    }

    if (data && resolvedSubject) {
      const map = getStoredTestSubjects();
      map[String(data.id)] = resolvedSubject;
      saveStoredTestSubjects(map);
    }

    if (error) {
      if (error.message?.includes('tests_title_key') || error.code === '23505') {
        throw new Error("A test with this exact title already exists. Please choose a different title.");
      }
      throw error;
    }

    if (questionIds && Array.isArray(questionIds) && questionIds.length > 0) {
      const { error: qError } = await supabaseAdmin
        .from('questions')
        .update({ test_id: data.id })
        .in('id', questionIds);
      if (qError) {
        await supabaseAdmin.from('tests').delete().eq('id', data.id); // Rollback
        throw qError;
      }
    }

    if (newQuestions && Array.isArray(newQuestions) && newQuestions.length > 0) {
      const baseTime = Date.now();
      const questionsToInsert = newQuestions.map((q, idx) => {
        const rawType = q.question_pattern || q.type || 'MCQ';
        const isNum = (rawType.toUpperCase() === 'INTEGER' || rawType.toUpperCase() === 'NUMERICAL');
        const pat = isNum ? 'NUMERICAL' : 'MCQ';
        return {
          subject: q.subject || 'Physics',
          chapter: q.chapter || null,
          subtopic: q.subtopic || null,
          level: ['Easy', 'Medium', 'Hard'].includes(q.level) ? q.level : 'Medium',
          exam_pattern: ['JEE Main', 'JEE Advanced', 'NEET'].includes(q.exam_pattern) ? q.exam_pattern : 'JEE Main',
          question_pattern: pat,
          text: q.text || '',
          options: Array.isArray(q.options) ? q.options : [],
          correct_answer: isNum ? (q.correct_answer || null) : normalizeOptionLetter(q.correct_answer),
          image_url: q.image_url || null,
          sub_text: q.sub_text || null,
          explanation: q.explanation || q.solution || null,
          test_id: data.id,
          created_at: new Date(baseTime + idx * 1000).toISOString()
        };
      });

      let { error: newQError } = await supabaseAdmin
        .from('questions')
        .insert(questionsToInsert);

      // Graceful fallback if new columns are not yet migrated in Supabase
      if (newQError && (newQError.code === '42703' || newQError.message?.includes('question_pattern') || newQError.message?.includes('exam_pattern') || newQError.message?.includes('explanation') || newQError.message?.includes('subtopic') || newQError.message?.includes('level'))) {
        console.warn("[ADD_TEST_WARNING] New columns not found in 'questions' table. Retrying insert without unmigrated columns...");
        const fallbackQuestions = questionsToInsert.map(({ explanation, subtopic, level, exam_pattern, question_pattern, ...rest }) => rest);
        const { error: fallbackErr } = await supabaseAdmin
          .from('questions')
          .insert(fallbackQuestions);
        newQError = fallbackErr;
      }

      if (newQError) {
        await supabaseAdmin.from('tests').delete().eq('id', data.id); // Rollback
        throw newQError;
      }
    }

    // Attach normalized clean category & status to return response
    const cleanCat = (data.category || '').replace('__draft', '');
    const finalData = {
      ...data,
      category: cleanCat,
      subject: data.subject || resolvedSubject || null,
      status: isDraft ? 'draft' : 'published'
    };

    res.json({ success: true, result: finalData });
  } catch (err) {
    console.error("[ADD_TEST_ERROR]", err.message);
    res.status(err.message.includes('already exists') ? 409 : 500).json({ error: err.message || "Failed to add test to database" });
  }
});

// 7.9 Delete test (Admin only, bypasses RLS)
app.delete('/api/admin/tests/:id', async (req, res) => {
  try {
    const { id } = req.params;
    // Unlink all questions from this test first to avoid FK constraint issues
    await supabaseAdmin.from('questions').update({ test_id: null }).eq('test_id', id);
    const { error } = await supabaseAdmin.from('tests').delete().eq('id', id);
    if (error) throw error;
    res.json({ success: true });
  } catch (err) {
    console.error("[DELETE_TEST_ERROR]", err.message);
    res.status(500).json({ error: err.message || "Failed to delete test" });
  }
});

// 7.10 Update test category/section/status (Admin only)
app.patch('/api/admin/tests/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { category, title, duration_minutes, scheduled_at, status, subject } = req.body;

    // Fetch existing test to determine current category and draft state
    const { data: currentTest, error: curErr } = await supabaseAdmin
      .from('tests')
      .select('*')
      .eq('id', id)
      .single();
    if (curErr) throw curErr;

    const baseCategory = (category || currentTest.category || '').replace('__draft', '').replace('__closed', '');
    const isDraft = status !== undefined ? (status === 'draft' || status === 'staged') : (currentTest.status === 'draft' || currentTest.category?.includes('__draft'));
    const isClosed = !isDraft && (currentTest.status === 'closed' || currentTest.category?.includes('__closed'));
    let effectiveCategory = isDraft ? `${baseCategory}__draft` : baseCategory;
    if (isClosed) effectiveCategory = `${baseCategory}__closed`;

    const isSubjectWise = baseCategory.toLowerCase().includes('chapter');
    const resolvedSubject = isSubjectWise
      ? (subject !== undefined ? (subject ? String(subject).trim() : null) : (currentTest.subject || getStoredTestSubjects()[String(currentTest.id)] || null))
      : null;

    const updates = { category: effectiveCategory };
    if (title) updates.title = title;
    if (duration_minutes) updates.duration_minutes = parseInt(duration_minutes, 10) || duration_minutes;
    if (scheduled_at !== undefined) updates.scheduled_at = scheduled_at || null;
    if (status !== undefined) updates.status = isDraft ? 'draft' : 'published';
    if (subject !== undefined || !isSubjectWise) updates.subject = resolvedSubject;

    let { data, error } = await supabaseAdmin
      .from('tests')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error && (error.code === '42703' || error.message?.includes('status') || error.message?.includes('subject'))) {
      const { status: _, subject: __, ...minimalUpdates } = updates;
      const { data: fbData, error: fbErr } = await supabaseAdmin
        .from('tests')
        .update(minimalUpdates)
        .eq('id', id)
        .select()
        .single();
      if (fbErr) throw fbErr;
      data = fbData;
      error = null;
    }

    if (error) throw error;

    const subjMap = getStoredTestSubjects();
    if (resolvedSubject) subjMap[String(data.id)] = resolvedSubject;
    else delete subjMap[String(data.id)];
    saveStoredTestSubjects(subjMap);

    const cleanCat = (data.category || '').replace('__draft', '').replace('__closed', '');
    res.json({
      success: true,
      test: {
        ...data,
        category: cleanCat,
        subject: data.subject || resolvedSubject || null,
        status: isClosed ? 'closed' : (isDraft ? 'draft' : 'published')
      }
    });
  } catch (err) {
    console.error("[PATCH_TEST_ERROR]", err.message);
    res.status(500).json({ error: err.message || "Failed to update test" });
  }
});

// 7.10a Append additional questions (from Bank or New) to an existing staged/draft test
app.post('/api/admin/tests/:id/questions', async (req, res) => {
  try {
    const { id } = req.params;
    const { questionIds = [], newQuestions = [] } = req.body || {};

    const { data: existingTest, error: testErr } = await supabaseAdmin
      .from('tests')
      .select('*')
      .eq('id', id)
      .single();

    if (testErr || !existingTest) {
      return res.status(404).json({ error: 'Target test not found.' });
    }

    const isSubjectWise = (existingTest.category || '').toLowerCase().includes('chapter');
    const targetSubject = isSubjectWise
      ? (existingTest.subject || getStoredTestSubjects()[String(existingTest.id)] || null)
      : null;

    if (targetSubject) {
      const subjectErr = await validateSubjectWiseQuestions(targetSubject, questionIds, newQuestions);
      if (subjectErr) {
        return res.status(400).json({ error: subjectErr });
      }
    }

    let addedCount = 0;

    // 1. Link existing Question Bank items
    if (Array.isArray(questionIds) && questionIds.length > 0) {
      const { error: linkErr } = await supabaseAdmin
        .from('questions')
        .update({ test_id: id })
        .in('id', questionIds);
      if (linkErr) throw linkErr;
      addedCount += questionIds.length;
    }

    // 2. Insert newly created/extracted questions
    if (Array.isArray(newQuestions) && newQuestions.length > 0) {
      const baseTime = Date.now();
      const questionsToInsert = newQuestions.map((q, idx) => {
        const rawType = q.question_pattern || q.type || 'MCQ';
        const isNum = (rawType.toUpperCase() === 'INTEGER' || rawType.toUpperCase() === 'NUMERICAL');
        const pat = isNum ? 'NUMERICAL' : 'MCQ';
        return {
          test_id: id,
          subject: q.subject || 'Physics',
          chapter: q.chapter || null,
          subtopic: q.subtopic || null,
          level: ['Easy', 'Medium', 'Hard'].includes(q.level) ? q.level : 'Medium',
          exam_pattern: ['JEE Main', 'JEE Advanced', 'NEET'].includes(q.exam_pattern) ? q.exam_pattern : 'JEE Main',
          question_pattern: pat,
          text: sanitizeMathText(q.text),
          options: Array.isArray(q.options) ? q.options.map(opt => {
            if (typeof opt === 'string') return sanitizeMathText(opt);
            if (typeof opt === 'object' && opt !== null) return { ...opt, text: sanitizeMathText(opt.text) };
            return opt;
          }) : [],
          correct_answer: isNum ? String(q.correct_answer || '') : normalizeOptionLetter(q.correct_answer),
          image_url: q.image_url || null,
          sub_text: sanitizeMathText(q.sub_text) || null,
          explanation: sanitizeMathText(q.explanation || q.solution) || null,
          created_at: new Date(baseTime + idx * 1000).toISOString()
        };
      });

      let { error: insErr } = await supabaseAdmin.from('questions').insert(questionsToInsert);
      if (insErr && (insErr.code === '42703' || insErr.message?.includes('question_pattern') || insErr.message?.includes('exam_pattern') || insErr.message?.includes('explanation') || insErr.message?.includes('subtopic') || insErr.message?.includes('level'))) {
        const fallbackQs = questionsToInsert.map(({ explanation, subtopic, level, exam_pattern, question_pattern, ...rest }) => rest);
        const { error: fbErr } = await supabaseAdmin.from('questions').insert(fallbackQs);
        if (fbErr) throw fbErr;
      } else if (insErr) {
        throw insErr;
      }
      addedCount += questionsToInsert.length;
    }

    res.json({ success: true, testId: id, addedCount });
  } catch (err) {
    console.error('[APPEND_TEST_QUESTIONS_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to add questions to test.' });
  }
});

// 7.10b Publish test (Approve and make live for students)
app.post('/api/admin/tests/:id/publish', async (req, res) => {
  try {
    const { id } = req.params;
    const { data: currentTest, error: curErr } = await supabaseAdmin
      .from('tests')
      .select('*')
      .eq('id', id)
      .single();
    if (curErr) throw curErr;

    const cleanCategory = (currentTest.category || '').replace('__draft', '').replace('__closed', '');
    const updates = { category: cleanCategory, status: 'published' };

    let { data, error } = await supabaseAdmin
      .from('tests')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error && (error.code === '42703' || error.message?.includes('status'))) {
      const { status: _, ...fbUpdates } = updates;
      const { data: fbData, error: fbErr } = await supabaseAdmin
        .from('tests')
        .update(fbUpdates)
        .eq('id', id)
        .select()
        .single();
      if (fbErr) throw fbErr;
      data = fbData;
      error = null;
    }

    if (error) throw error;
    res.json({
      success: true,
      test: { ...data, category: cleanCategory, status: 'published' },
      message: "Test paper approved & published successfully! It is now live for students."
    });
  } catch (err) {
    console.error("[PUBLISH_TEST_ERROR]", err.message);
    res.status(500).json({ error: err.message || "Failed to publish test" });
  }
});

// 7.10b2 Reschedule & Republish an existing test (optionally resetting prior student attempts)
app.post('/api/admin/tests/:id/republish', async (req, res) => {
  try {
    const { id } = req.params;
    const { scheduled_at, duration_minutes, title, resetAttempts } = req.body || {};

    const { data: currentTest, error: curErr } = await supabaseAdmin
      .from('tests')
      .select('*')
      .eq('id', id)
      .single();
    if (curErr || !currentTest) {
      return res.status(404).json({ error: 'Test not found.' });
    }

    const cleanCategory = (currentTest.category || '').replace('__draft', '').replace('__closed', '');
    const updates = {
      category: cleanCategory,
      status: 'published',
      scheduled_at: scheduled_at !== undefined ? (scheduled_at || null) : currentTest.scheduled_at
    };
    if (duration_minutes) updates.duration_minutes = parseInt(duration_minutes, 10) || currentTest.duration_minutes;
    if (title && title.trim()) updates.title = title.trim();

    let { data, error } = await supabaseAdmin
      .from('tests')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error && (error.code === '42703' || error.message?.includes('status'))) {
      const { status: _, ...fbUpdates } = updates;
      const { data: fbData, error: fbErr } = await supabaseAdmin
        .from('tests')
        .update(fbUpdates)
        .eq('id', id)
        .select()
        .single();
      if (fbErr) throw fbErr;
      data = fbData;
      error = null;
    }

    if (error) throw error;

    if (resetAttempts === true) {
      const { error: delSubErr } = await supabaseAdmin
        .from('submissions')
        .delete()
        .eq('test_id', id);
      if (delSubErr) {
        console.warn('[REPUBLISH_RESET_SUBMISSIONS_WARN]', delSubErr.message);
      }
    }

    res.json({
      success: true,
      test: { ...data, category: cleanCategory, status: 'published' },
      message: resetAttempts
        ? 'Test rescheduled, republished, and prior student attempts cleared!'
        : 'Test rescheduled & republished successfully!'
    });
  } catch (err) {
    console.error('[REPUBLISH_TEST_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to reschedule and republish test.' });
  }
});

// 7.10b3 Close test (Stop students from attempting a published test while keeping it visible)
app.post('/api/admin/tests/:id/close', async (req, res) => {
  try {
    const { id } = req.params;
    const { data: currentTest, error: curErr } = await supabaseAdmin
      .from('tests')
      .select('*')
      .eq('id', id)
      .single();
    if (curErr || !currentTest) return res.status(404).json({ error: 'Test not found.' });

    const baseCategory = (currentTest.category || '').replace('__draft', '').replace('__closed', '');
    let { data, error } = await supabaseAdmin
      .from('tests')
      .update({ category: baseCategory, status: 'closed' })
      .eq('id', id)
      .select()
      .single();

    if (error && (error.code === '42703' || error.message?.includes('status'))) {
      const { data: fbData, error: fbErr } = await supabaseAdmin
        .from('tests')
        .update({ category: `${baseCategory}__closed` })
        .eq('id', id)
        .select()
        .single();
      if (fbErr) throw fbErr;
      data = fbData;
      error = null;
    }

    if (error) throw error;
    res.json({
      success: true,
      test: { ...data, category: baseCategory, status: 'closed', is_closed: true },
      message: 'Test closed! Students can no longer start new attempts.'
    });
  } catch (err) {
    console.error('[CLOSE_TEST_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to close test.' });
  }
});

// 7.10b4 Reopen a closed test so students can attempt it again
app.post('/api/admin/tests/:id/reopen', async (req, res) => {
  try {
    const { id } = req.params;
    const { data: currentTest, error: curErr } = await supabaseAdmin
      .from('tests')
      .select('*')
      .eq('id', id)
      .single();
    if (curErr || !currentTest) return res.status(404).json({ error: 'Test not found.' });

    const baseCategory = (currentTest.category || '').replace('__draft', '').replace('__closed', '');
    let { data, error } = await supabaseAdmin
      .from('tests')
      .update({ category: baseCategory, status: 'published' })
      .eq('id', id)
      .select()
      .single();

    if (error && (error.code === '42703' || error.message?.includes('status'))) {
      const { data: fbData, error: fbErr } = await supabaseAdmin
        .from('tests')
        .update({ category: baseCategory })
        .eq('id', id)
        .select()
        .single();
      if (fbErr) throw fbErr;
      data = fbData;
      error = null;
    }

    if (error) throw error;
    res.json({
      success: true,
      test: { ...data, category: baseCategory, status: 'published', is_closed: false },
      message: 'Test reopened! Students can now attempt this test.'
    });
  } catch (err) {
    console.error('[REOPEN_TEST_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to reopen test.' });
  }
});

// 7.10c Unpublish test (Revert to draft for further proofreading)
app.post('/api/admin/tests/:id/unpublish', async (req, res) => {
  try {
    const { id } = req.params;
    const { data: currentTest, error: curErr } = await supabaseAdmin
      .from('tests')
      .select('*')
      .eq('id', id)
      .single();
    if (curErr) throw curErr;

    const baseCategory = (currentTest.category || '').replace('__draft', '');
    const draftCategory = `${baseCategory}__draft`;
    const updates = { category: draftCategory, status: 'draft' };

    let { data, error } = await supabaseAdmin
      .from('tests')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error && (error.code === '42703' || error.message?.includes('status'))) {
      const { status: _, ...fbUpdates } = updates;
      const { data: fbData, error: fbErr } = await supabaseAdmin
        .from('tests')
        .update(fbUpdates)
        .eq('id', id)
        .select()
        .single();
      if (fbErr) throw fbErr;
      data = fbData;
      error = null;
    }

    if (error) throw error;
    res.json({
      success: true,
      test: { ...data, category: baseCategory, status: 'draft' },
      message: "Test paper reverted to draft. It is now hidden from students for proofreading."
    });
  } catch (err) {
    console.error("[UNPUBLISH_TEST_ERROR]", err.message);
    res.status(500).json({ error: err.message || "Failed to unpublish test" });
  }
});

// 7.10d Manually regrade all existing submissions for a test against current answer keys
app.post('/api/admin/tests/:id/regrade', async (req, res) => {
  try {
    const { id } = req.params;

    const { data: testRow, error: tErr } = await supabaseAdmin
      .from('tests')
      .select('id, title')
      .eq('id', id)
      .single();
    if (tErr) throw tErr;

    // Fetch questions in the exact same order used by GET /api/tests/:id and analytics
    const { data: qRows, error: qErr } = await supabaseAdmin
      .from('questions')
      .select('*')
      .eq('test_id', id)
      .order('created_at', { ascending: true });
    if (qErr) throw qErr;
    const qList = qRows || [];

    const { data: subRows, error: sErr } = await supabaseAdmin
      .from('submissions')
      .select('*')
      .eq('test_id', id);
    if (sErr) throw sErr;
    const submissions = subRows || [];

    if (submissions.length === 0) {
      return res.json({
        success: true,
        totalSubmissions: 0,
        updatedCount: 0,
        unchangedCount: 0,
        message: `No submissions found for "${testRow.title}".`
      });
    }

    let updatedCount = 0;
    let unchangedCount = 0;
    const changes = [];

    for (const sub of submissions) {
      const responses = sub.answers?.responses || {};
      let correctCount = 0;
      let wrongCount = 0;
      let skippedCount = 0;
      let score = 0;

      qList.forEach((q, qIdx) => {
        const resp = responses[String(qIdx)] !== undefined ? responses[String(qIdx)] : responses[q.id];
        if (resp !== undefined && resp !== null && String(resp).trim() !== '') {
          if (checkAnswerServer(resp, q)) {
            correctCount += 1;
            score += 4;
          } else {
            wrongCount += 1;
            score -= 1;
          }
        } else {
          skippedCount += 1;
        }
      });

      const changed =
        sub.score !== score ||
        sub.correct_count !== correctCount ||
        sub.wrong_count !== wrongCount ||
        sub.skipped_count !== skippedCount;

      if (changed) {
        const { error: updErr } = await supabaseAdmin
          .from('submissions')
          .update({
            score,
            correct_count: correctCount,
            wrong_count: wrongCount,
            skipped_count: skippedCount
          })
          .eq('id', sub.id);
        if (updErr) throw updErr;
        updatedCount += 1;
        changes.push({
          submissionId: sub.id,
          userId: sub.user_id,
          oldScore: sub.score,
          newScore: score
        });
      } else {
        unchangedCount += 1;
      }
    }

    await recordAuditLog({
      actorId: req.headers['x-actor-id'] || null,
      actorEmail: req.headers['x-actor-email'] || null,
      actorName: req.headers['x-actor-name'] || null,
      actorRole: req.headers['x-actor-role'] || 'admin',
      action: 'REGRADE_SUBMISSIONS',
      method: 'POST',
      reqPath: req.originalUrl,
      statusCode: 200,
      entityType: 'test',
      entityId: id,
      details: {
        testTitle: testRow.title,
        totalSubmissions: submissions.length,
        updatedCount,
        unchangedCount
      },
      ip: req.ip || req.headers['x-forwarded-for'] || null
    });

    res.json({
      success: true,
      totalSubmissions: submissions.length,
      updatedCount,
      unchangedCount,
      changes,
      message: updatedCount > 0
        ? `Regraded ${submissions.length} submission(s): ${updatedCount} updated, ${unchangedCount} unchanged.`
        : `Regraded ${submissions.length} submission(s): all scores already match the current answer key.`
    });
  } catch (err) {
    console.error("[REGRADE_TEST_ERROR]", err.message);
    res.status(500).json({ error: err.message || "Failed to regrade test submissions" });
  }
});

// 7.11 Migrate legacy JEE/NEET categories → jee-full/neet-full (one-time fix)
app.post('/api/admin/migrate-categories', async (req, res) => {
  try {
    const { data: jeeTests, error: e1 } = await supabaseAdmin
      .from('tests').update({ category: 'jee-full' }).eq('category', 'JEE').select();
    const { data: neetTests, error: e2 } = await supabaseAdmin
      .from('tests').update({ category: 'neet-full' }).eq('category', 'NEET').select();
    if (e1) throw e1;
    if (e2) throw e2;
    res.json({
      success: true,
      migrated: {
        jee: (jeeTests || []).length,
        neet: (neetTests || []).length
      }
    });
  } catch (err) {
    console.error("[MIGRATE_ERROR]", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 7.14 Exam Series CRUD and Management System
// ----------------------------------------------------
const seriesFilePath = path.join(__dirname, 'custom_series.json');
const questionOrdersFilePath = path.join(__dirname, 'test_question_orders.json');

function getStoredQuestionOrders() {
  try {
    if (fs.existsSync(questionOrdersFilePath)) {
      const data = fs.readFileSync(questionOrdersFilePath, 'utf8');
      const parsed = JSON.parse(data);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.error('[QUESTION_ORDER_STORAGE] Failed to read:', err.message);
  }
  return {};
}

function saveStoredQuestionOrders(map) {
  try {
    fs.writeFileSync(questionOrdersFilePath, JSON.stringify(map, null, 2), 'utf8');
  } catch (err) {
    console.error('[QUESTION_ORDER_STORAGE] Failed to write:', err.message);
  }
}

function applyQuestionOrder(questions, questionOrder) {
  if (!Array.isArray(questions) || !Array.isArray(questionOrder) || questionOrder.length === 0) {
    return questions || [];
  }
  const indexMap = new Map();
  questionOrder.forEach((qid, idx) => {
    if (qid !== undefined && qid !== null) indexMap.set(String(qid), idx);
  });
  return [...questions].sort((a, b) => {
    const idxA = indexMap.has(String(a.id)) ? indexMap.get(String(a.id)) : Number.MAX_SAFE_INTEGER;
    const idxB = indexMap.has(String(b.id)) ? indexMap.get(String(b.id)) : Number.MAX_SAFE_INTEGER;
    if (idxA !== idxB) return idxA - idxB;
    return 0;
  });
}

const DEFAULT_SERIES = [
  {
    id: 'series-jee',
    key: 'jee',
    title: 'IIT JEE Series',
    categoryType: 'Engineering',
    description: 'Premier mock exams for JEE Main and JEE Advanced engineering aspirants.',
    icon: 'architecture',
    color: '#882D2D',
    badgeColor: 'border-red-500/30 bg-red-950/40 text-red-400',
    isDefault: true,
    sections: [
      { id: 'full', label: 'Full-Length Mocks', icon: 'assignment' },
      { id: 'pyq', label: 'Previous Year Papers', icon: 'history_edu' },
      { id: 'chapter', label: 'Subject-wise Tests', icon: 'category' }
    ]
  },
  {
    id: 'series-neet',
    key: 'neet',
    title: 'NEET (UG) Series',
    categoryType: 'Medical',
    description: 'Comprehensive testing and diagnostic blueprints for medical aspirants.',
    icon: 'biotech',
    color: '#4EC6D7',
    badgeColor: 'border-cyan-500/30 bg-cyan-950/40 text-cyan-400',
    isDefault: true,
    sections: [
      { id: 'full', label: 'Full-Length Mocks', icon: 'assignment' },
      { id: 'pyq', label: 'Previous Year Papers', icon: 'history_edu' },
      { id: 'chapter', label: 'Subject-wise Tests', icon: 'biotech' }
    ]
  }
];

function getStoredSeries() {
  try {
    if (fs.existsSync(seriesFilePath)) {
      const data = fs.readFileSync(seriesFilePath, 'utf8');
      const parsed = JSON.parse(data);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (err) {
    console.error('[SERIES_STORAGE] Failed to read custom series:', err.message);
  }
  return DEFAULT_SERIES;
}

function saveStoredSeries(seriesList) {
  try {
    fs.writeFileSync(seriesFilePath, JSON.stringify(seriesList, null, 2), 'utf8');
  } catch (err) {
    console.error('[SERIES_STORAGE] Failed to write custom series:', err.message);
  }
}

// Get all exam series with aggregated metrics
app.get('/api/admin/series', async (req, res) => {
  try {
    const seriesList = getStoredSeries();

    // Fetch all tests with questions count to aggregate per series
    const { data: tests, error } = await supabaseAdmin
      .from('tests')
      .select('id, category, duration_minutes, scheduled_at, questions(id)');

    const allTests = tests || [];

    const enhancedSeries = seriesList.map(s => {
      const matchingTests = allTests.filter(t => {
        if (!t.category) return false;
        const cat = t.category.toLowerCase();
        return cat.startsWith(`${s.key.toLowerCase()}-`) || cat === s.key.toLowerCase();
      });

      const totalQuestions = matchingTests.reduce((acc, t) => acc + (t.questions ? t.questions.length : 0), 0);

      return {
        ...s,
        testCount: matchingTests.length,
        questionCount: totalQuestions
      };
    });

    res.json(enhancedSeries);
  } catch (err) {
    console.error('[GET_SERIES_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to fetch exam series' });
  }
});

// Create new Exam Series
app.post('/api/admin/series', async (req, res) => {
  try {
    const { title, key, categoryType, description, icon, color, sections } = req.body;
    if (!title || !key) {
      return res.status(400).json({ error: 'Series title and unique key are required.' });
    }

    const currentList = getStoredSeries();
    const cleanKey = key.toLowerCase().trim().replace(/[^a-z0-9_-]/g, '-');

    if (currentList.some(s => s.key === cleanKey)) {
      return res.status(409).json({ error: `An exam series with key "${cleanKey}" already exists.` });
    }

    const newSeries = {
      id: `series-${Date.now()}`,
      key: cleanKey,
      title: title.trim(),
      categoryType: categoryType || 'General',
      description: description || '',
      icon: icon || 'quiz',
      color: color || '#E7CF29',
      badgeColor: 'border-amber-500/30 bg-amber-950/40 text-amber-400',
      isDefault: false,
      sections: sections && Array.isArray(sections) && sections.length > 0 ? sections : [
        { id: 'full', label: 'Full-Length Mocks', icon: 'assignment' },
        { id: 'pyq', label: 'Previous Year Papers', icon: 'history_edu' },
        { id: 'chapter', label: 'Subject-wise Tests', icon: 'category' }
      ]
    };

    currentList.push(newSeries);
    saveStoredSeries(currentList);

    res.json({ success: true, series: newSeries });
  } catch (err) {
    console.error('[POST_SERIES_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to create exam series' });
  }
});

// Update Exam Series
app.patch('/api/admin/series/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { title, description, categoryType, icon, color, sections } = req.body;

    const currentList = getStoredSeries();
    const idx = currentList.findIndex(s => s.id === id || s.key === id);
    if (idx === -1) {
      return res.status(404).json({ error: 'Exam series not found' });
    }

    const existing = currentList[idx];
    const updated = {
      ...existing,
      title: title !== undefined ? title : existing.title,
      description: description !== undefined ? description : existing.description,
      categoryType: categoryType !== undefined ? categoryType : existing.categoryType,
      icon: icon !== undefined ? icon : existing.icon,
      color: color !== undefined ? color : existing.color,
      sections: sections !== undefined ? sections : existing.sections
    };

    currentList[idx] = updated;
    saveStoredSeries(currentList);

    res.json({ success: true, series: updated });
  } catch (err) {
    console.error('[PATCH_SERIES_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to update exam series' });
  }
});

// Delete Exam Series
app.delete('/api/admin/series/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const currentList = getStoredSeries();
    const target = currentList.find(s => s.id === id || s.key === id);
    if (!target) {
      return res.status(404).json({ error: 'Exam series not found' });
    }
    if (target.isDefault) {
      return res.status(400).json({ error: 'Default core series (IIT JEE / NEET UG) cannot be deleted.' });
    }

    const filtered = currentList.filter(s => s.id !== id && s.key !== id);
    saveStoredSeries(filtered);

    res.json({ success: true });
  } catch (err) {
    console.error('[DELETE_SERIES_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to delete exam series' });
  }
});

// 7.15 Fetch Full Test with all questions & solutions for Test Paper PDF & Quick Question View
app.get('/api/admin/tests/:id/full', async (req, res) => {
  try {
    const { id } = req.params;
    const { data: test, error: testError } = await supabaseAdmin
      .from('tests')
      .select('*')
      .or(`id.eq.${id},title.eq.${id}`)
      .single();

    if (testError || !test) {
      return res.status(404).json({ error: 'Test not found' });
    }

    const { data: questions, error: qError } = await supabaseAdmin
      .from('questions')
      .select('*')
      .eq('test_id', test.id)
      .order('created_at', { ascending: true });

    if (qError) throw qError;

    const isDraft = (test.status === 'draft') || (test.category && test.category.includes('__draft'));
    const isClosed = !isDraft && ((test.status === 'closed') || (test.category && test.category.includes('__closed')));
    const cleanCategory = (test.category || '').replace('__draft', '').replace('__closed', '');
    const isSubjectWise = cleanCategory.toLowerCase().includes('chapter');
    const resolvedSubject = isSubjectWise
      ? (test.subject || getStoredTestSubjects()[String(test.id)] || null)
      : null;
    const normalizedTest = {
      ...test,
      category: cleanCategory,
      subject: resolvedSubject,
      status: isClosed ? 'closed' : (isDraft ? 'draft' : (test.status || 'published')),
      is_closed: isClosed
    };

    const savedOrdersMap = getStoredQuestionOrders();
    const savedOrder = Array.isArray(test.question_order)
      ? test.question_order
      : (Array.isArray(savedOrdersMap[String(test.id)]) ? savedOrdersMap[String(test.id)] : null);
    const orderedQuestions = applyQuestionOrder(questions || [], savedOrder);

    res.json({
      test: normalizedTest,
      questions: orderedQuestions
    });
  } catch (err) {
    console.error('[GET_TEST_FULL_ERROR]', err.message);
    res.status(500).json({ error: 'Failed to fetch full test blueprint' });
  }
});

// 7.16 Persist custom question order for Staged Test Preview (does NOT affect Exam Console /api/tests/:id)
app.patch('/api/admin/tests/:id/question-order', async (req, res) => {
  try {
    const { id } = req.params;
    const { questionOrder } = req.body;
    if (!Array.isArray(questionOrder)) {
      return res.status(400).json({ error: 'questionOrder array is required' });
    }

    const cleanOrder = questionOrder.map(qid => String(qid));
    const { data: testRow, error: findErr } = await supabaseAdmin
      .from('tests')
      .select('id')
      .or(`id.eq.${id},title.eq.${id}`)
      .single();

    if (findErr || !testRow) {
      return res.status(404).json({ error: 'Test not found' });
    }

    const { error: updateErr } = await supabaseAdmin
      .from('tests')
      .update({ question_order: cleanOrder })
      .eq('id', testRow.id);

    if (updateErr) {
      if (updateErr.code === '42703' || (updateErr.message && updateErr.message.includes('question_order'))) {
        const map = getStoredQuestionOrders();
        map[String(testRow.id)] = cleanOrder;
        saveStoredQuestionOrders(map);
      } else {
        throw updateErr;
      }
    }

    res.json({ success: true, questionOrder: cleanOrder });
  } catch (err) {
    console.error('[PATCH_QUESTION_ORDER_ERROR]', err.message);
    res.status(500).json({ error: err.message || 'Failed to save question order' });
  }
});

// 7.12 Fetch User Submissions History
app.get('/api/submissions/user/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    let query = supabaseAdmin
      .from('submissions')
      .select('*, tests(title, category, duration_minutes)')
      .order('created_at', { ascending: false });

    if (userId && userId !== 'all') {
      query = query.eq('user_id', userId);
    }

    const { data, error } = await query;
    if (error) throw error;

    res.json(data || []);
  } catch (err) {
    console.error("[GET_USER_SUBMISSIONS_ERROR]", err.message);
    res.status(500).json({ error: "Failed to fetch user submissions" });
  }
});

// 7.13 Fetch Detailed Submission Analytics by Submission ID
app.get('/api/submissions/detail/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { data: submission, error: subError } = await supabaseAdmin
      .from('submissions')
      .select('*, tests(*, questions(*))')
      .eq('id', id)
      .single();

    if (subError || !submission) {
      return res.status(404).json({ error: "Submission not found" });
    }

    if (submission.tests) {
      // Ensure questions are strictly sorted by created_at ascending
      const { data: sortedQuestions } = await supabaseAdmin
        .from('questions')
        .select('*')
        .eq('test_id', submission.test_id || submission.tests.id)
        .order('created_at', { ascending: true });

      if (sortedQuestions && sortedQuestions.length > 0) {
        submission.tests.questions = sortedQuestions;
      } else if (Array.isArray(submission.tests.questions)) {
        submission.tests.questions.sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
      }
    }

    res.json(submission);
  } catch (err) {
    console.error("[GET_SUBMISSION_DETAIL_ERROR]", err.message);
    res.status(500).json({ error: "Failed to fetch submission details" });
  }
});

// 8. API 404 Handler
app.use('/api', (req, res) => {
  res.status(404).json({ error: `API Route not found: ${req.originalUrl}` });
});


// AUTO-MIGRATION: Ensure scheduled_at column exists on the tests table
async function runMigrations() {
  try {
    // Probe: try selecting the scheduled_at column - if it errors, column is missing
    const { error } = await supabaseAdmin
      .from('tests')
      .select('scheduled_at')
      .limit(1);

    if (error && (error.message?.includes('scheduled_at') || error.code === '42703')) {
      // Column is missing – run ALTER TABLE via Supabase SQL REST endpoint
      console.log('[MIGRATION] scheduled_at column missing. Running ALTER TABLE...');
      const supabaseUrl = process.env.SUPABASE_URL;
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      const sqlEndpoint = `${supabaseUrl}/rest/v1/rpc/exec_sql`;

      // Use the pg-level endpoint: POST to /rest/v1/rpc/exec_sql if function exists,
      // otherwise fall back to the direct SQL API
      const res = await fetch(`${supabaseUrl}/pg/query`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': serviceKey,
          'Authorization': `Bearer ${serviceKey}`
        },
        body: JSON.stringify({ query: 'ALTER TABLE tests ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMP WITH TIME ZONE DEFAULT NULL;' })
      });

      if (res.ok) {
        console.log('[MIGRATION] ✅ scheduled_at column added successfully.');
      } else {
        const text = await res.text();
        console.warn('[MIGRATION] pg/query not available, trying RPC...');
        // Fallback: try via the information_schema check + supabase admin insert trick
        // We'll log the manual step instead
        console.warn('[MIGRATION] ⚠️  Please run this SQL in your Supabase dashboard SQL Editor:');
        console.warn('  ALTER TABLE tests ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMP WITH TIME ZONE DEFAULT NULL;');
      }
    } else if (!error) {
      console.log('[MIGRATION] ✅ scheduled_at column already exists. No migration needed.');
    } else {
      console.warn('[MIGRATION] Could not probe column:', error.message);
    }

    // Check if dedicated admin_profiles table exists
    const { error: adminTableErr } = await supabaseAdmin.from('admin_profiles').select('id').limit(1);
    if (!adminTableErr) {
      console.log('[MIGRATION] ✅ Dedicated admin_profiles table is active.');
    } else {
      console.log('[MIGRATION] ℹ️  Dedicated admin_profiles table pending SQL creation. Run script from supabase_schema.sql');
    }
  } catch (err) {
    console.warn('[MIGRATION] Auto-migration check failed:', err.message);
  }
}

// START SERVER
const PORT = process.env.PORT || 5000;
app.listen(PORT, '0.0.0.0', async () => {
  console.log(`🚀 IkshaTests Backend API running on http://127.0.0.1:${PORT}`);
  await runMigrations();
});
