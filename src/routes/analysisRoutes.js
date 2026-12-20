import express from 'express';
import { supabase } from '../../supabase.js';
import authMiddleware from '../middleware/authMiddleware.js';
import { getSupabaseUserId } from '../services/userUtils.js';
import {
  preflightResume,
  sanitizeJD,
  parseResume,
  gapAnalysis,
  generateSuggestions,
  PROMPT_VERSION,
  RESUME_CHAR_LIMIT,
} from '../services/llmService.js';
import {
  buildScoreBreakdown,
  computeOverallFitScore,
  checkRateLimit,
} from '../services/analysisUtils.js';

const router = express.Router();


function isNonEnglish(text) {
  const nonAscii = (text.match(/[^\x00-\x7F]/g) || []).length;
  return nonAscii / text.length > 0.3;
}

// POST /analyze
router.post('/', authMiddleware, async (req, res) => {
  const { resumeText, jdText, resumeId } = req.body;

  if (!resumeText || !jdText) {
    return res.status(400).json({ error: 'resumeText and jdText are required' });
  }

  let userId;
  try {
    userId = await getSupabaseUserId(req.user.uid);
  } catch {
    return res.status(401).json({ error: 'User not found' });
  }

  // Rate limit
  let rateCheck;
  try {
    rateCheck = await checkRateLimit(userId);
  } catch {
    return res.status(500).json({ error: 'Failed to check rate limit' });
  }
  if (!rateCheck.allowed) {
    return res.status(429).json({
      error: `Analysis limit reached. You've used ${rateCheck.used}/${rateCheck.limit} analyses today. Try again tomorrow.`,
    });
  }

  // JD length guard
  const JD_CHAR_LIMIT = 20000;
  if (jdText.length > JD_CHAR_LIMIT) {
    return res.status(400).json({ error: `Job description is too long (${jdText.length.toLocaleString()} characters). Please trim it to under ${JD_CHAR_LIMIT.toLocaleString()} characters and try again.` });
  }

  // Short resume guard
  if (resumeText.trim().length < 200) {
    return res.status(400).json({
      error: "We couldn't extract enough text from your file. Make sure it's not a scanned image or password-protected.",
    });
  }

  // Non-English guard
  if (isNonEnglish(resumeText)) {
    return res.status(400).json({ error: 'English-only resumes are supported at this time.' });
  }

  // Resume length guard
  if (resumeText.length > RESUME_CHAR_LIMIT) {
    return res.status(400).json({ error: `Resume text is too long (${resumeText.length.toLocaleString()} characters). Please ensure your resume is under ${RESUME_CHAR_LIMIT.toLocaleString()} characters.` });
  }

  const flags = { sparse_jd: false };

  // Check for cached parse early (only when resumeId provided — uploaded file)
  let cachedParsedResume = null;
  if (resumeId) {
    const { data: resumeRow } = await supabase
      .from('resumes')
      .select('parsed_resume')
      .eq('id', resumeId)
      .eq('user_id', userId)
      .single();

    if (!resumeRow) {
      return res.status(400).json({ error: 'Invalid resumeId' });
    }

    cachedParsedResume = resumeRow.parsed_resume || null;
    // Editor schema format (skills is array) means cache was corrupted by old save logic; force re-parse
    if (Array.isArray(cachedParsedResume?.skills)) cachedParsedResume = null;
  }

  // Pre-flight + JD sanitize — skip preflight if resume already validated (cached parse exists)
  let jdResult;
  try {
    if (cachedParsedResume) {
      jdResult = await sanitizeJD(jdText);
    } else {
      let preflight;
      [preflight, jdResult] = await Promise.all([
        preflightResume(resumeText),
        sanitizeJD(jdText),
      ]);
      if (!preflight.is_resume) {
        console.log('Preflight rejection:', preflight.rejection_reason);
        return res.status(400).json({ error: 'The uploaded document does not appear to be a resume or CV. Please upload your actual resume.' });
      }
    }
  } catch (e) {
    console.error('Validation error:', e.message, e.code);
    if (e.code === 'JSON_PARSE_FAILED' || e.code === 'SCHEMA_VALIDATION_FAILED') return res.status(500).json({ error: 'Validation failed. Please try again.' });
    return res.status(500).json({ error: 'Failed to validate inputs' });
  }
  if (!jdResult.is_valid_job_description) {
    console.log('JD rejection:', jdResult.rejection_reason);
    return res.status(400).json({ error: 'The provided text does not appear to be a valid job posting. Please paste an actual job description.' });
  }

  const cleanedJd = jdResult.cleaned_jd || jdText;
  if (cleanedJd.length < 300) flags.sparse_jd = true;

  // Phase 1: parse resume (use cached parse if available)
  let parsedResume;
  if (cachedParsedResume) {
    parsedResume = cachedParsedResume;
    (parsedResume.projects ?? []).forEach(proj => {
      if ((!proj.bullets || proj.bullets.length === 0) && proj.description) {
        proj.bullets = [proj.description];
        proj.description = null;
      }
    });
  } else if (resumeId) {
    try {
      parsedResume = await parseResume(resumeText);
    } catch (e) {
      if (e.code === 'JSON_PARSE_FAILED' || e.code === 'SCHEMA_VALIDATION_FAILED') return res.status(500).json({ error: 'Resume parsing failed. Please try again.' });
      return res.status(500).json({ error: 'Failed to parse resume' });
    }
    await supabase.from('resumes').update({ parsed_resume: parsedResume }).eq('id', resumeId);
  } else {
    try {
      parsedResume = await parseResume(resumeText);
    } catch (e) {
      if (e.code === 'JSON_PARSE_FAILED' || e.code === 'SCHEMA_VALIDATION_FAILED') return res.status(500).json({ error: 'Resume parsing failed. Please try again.' });
      return res.status(500).json({ error: 'Failed to parse resume' });
    }
  }

  // Phase 2: gap analysis
  let gapResult;
  try {
    gapResult = await gapAnalysis(parsedResume, cleanedJd);
  } catch (e) {
    if (e.code === 'JSON_PARSE_FAILED' || e.code === 'SCHEMA_VALIDATION_FAILED') return res.status(500).json({ error: 'Gap analysis failed. Please try again.' });
    return res.status(500).json({ error: 'Failed to run gap analysis' });
  }
  if ((gapResult.skills || []).length < 5) flags.sparse_jd = true;

  // Phase 3: generate suggestions
  let suggestionsResult;
  try {
    suggestionsResult = await generateSuggestions(parsedResume, gapResult, jdResult.job_title, cleanedJd);
  } catch (e) {
    if (e.code === 'JSON_PARSE_FAILED' || e.code === 'SCHEMA_VALIDATION_FAILED') return res.status(500).json({ error: 'Resume optimization failed. Please try again.' });
    return res.status(500).json({ error: 'Failed to generate suggestions' });
  }

  const changeLog = suggestionsResult.suggestions || [];

  const scoreBreakdown = buildScoreBreakdown(gapResult.skills || []);
  const overallFitScore = computeOverallFitScore(gapResult.skills || []);

  // Persist
  const { data: inserted, error: dbError } = await supabase
    .from('analyses')
    .insert({
      user_id: userId,
      resume_id: resumeId || null,
      job_title: jdResult.job_title,
      company: jdResult.company,
      overall_fit_score: overallFitScore,
      gap_analysis: gapResult,
      change_log: changeLog,
      flags,
      prompt_version: PROMPT_VERSION,
    })
    .select()
    .single();

  if (dbError) {
    console.error('Error saving analysis:', dbError.message);
    return res.status(500).json({ error: 'Failed to save analysis' });
  }

  return res.status(200).json({
    id: inserted.id,
    overall_fit_score: overallFitScore,
    score_breakdown: scoreBreakdown,
    job_title: jdResult.job_title,
    company: jdResult.company,
    parsed_resume: parsedResume,
    gap_analysis: gapResult,
    change_log: changeLog,
    flags,
    prompt_version: PROMPT_VERSION,
    created_at: inserted.created_at,
  });
});

// GET /analyze — list analyses for current user
router.get('/', authMiddleware, async (req, res) => {
  let userId;
  try {
    userId = await getSupabaseUserId(req.user.uid);
  } catch {
    return res.status(401).json({ error: 'User not found' });
  }

  let query = supabase
    .from('analyses')
    .select('id, job_title, company, overall_fit_score, created_at, resume_id')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });

  if (req.query.resumeId) {
    query = query.eq('resume_id', req.query.resumeId);
  }

  const { data, error } = await query;
  if (error) return res.status(500).json({ error: 'Failed to fetch analyses' });

  return res.json({ analyses: data });
});

// GET /analyze/:id — fetch single analysis
router.get('/:id', authMiddleware, async (req, res) => {
  let userId;
  try {
    userId = await getSupabaseUserId(req.user.uid);
  } catch {
    return res.status(401).json({ error: 'User not found' });
  }

  const { data, error } = await supabase
    .from('analyses')
    .select('*')
    .eq('id', req.params.id)
    .eq('user_id', userId)
    .single();

  if (error || !data) return res.status(404).json({ error: 'Analysis not found' });

  let parsed_resume = null;
  if (data.resume_id) {
    const { data: resumeRow } = await supabase
      .from('resumes')
      .select('parsed_resume')
      .eq('id', data.resume_id)
      .eq('user_id', userId)
      .single();
    parsed_resume = resumeRow?.parsed_resume ?? null;
    if (parsed_resume) {
      (parsed_resume.projects ?? []).forEach(proj => {
        if ((!proj.bullets || proj.bullets.length === 0) && proj.description) {
          proj.bullets = [proj.description];
          proj.description = null;
        }
      });
    }
  }

  const score_breakdown = buildScoreBreakdown(data.gap_analysis?.skills || []);
  return res.json({ ...data, parsed_resume, score_breakdown });
});

// PATCH /analyze/:id — update saved_resume_id after user saves optimized resume
router.patch('/:id', authMiddleware, async (req, res) => {
  let userId;
  try {
    userId = await getSupabaseUserId(req.user.uid);
  } catch {
    return res.status(401).json({ error: 'User not found' });
  }

  const { saved_resume_id } = req.body;
  if (!saved_resume_id) return res.status(400).json({ error: 'saved_resume_id required' });

  const { data: existing, error: fetchError } = await supabase
    .from('analyses')
    .select('id')
    .eq('id', req.params.id)
    .eq('user_id', userId)
    .single();

  if (fetchError || !existing) return res.status(404).json({ error: 'Analysis not found' });

  const { error: updateError } = await supabase
    .from('analyses')
    .update({ saved_resume_id })
    .eq('id', req.params.id)
    .eq('user_id', userId);

  if (updateError) {
    console.error('Error updating saved_resume_id:', updateError);
    return res.status(500).json({ error: 'Failed to update analysis' });
  }

  return res.json({ message: 'Analysis updated' });
});

export default router;
