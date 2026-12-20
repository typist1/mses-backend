import { z } from 'zod';

export const PreflightSchema = z.object({
  is_resume: z.boolean(),
  confidence: z.enum(['high', 'medium', 'low']),
  rejection_reason: z.string().nullable(),
});

export const SanitizeJDSchema = z.object({
  is_valid_job_description: z.boolean(),
  rejection_reason: z.string().nullable(),
  job_title: z.string().nullable(),
  company: z.string().nullable(),
  cleaned_jd: z.string().nullable(),
});

export const ParseResumeSchema = z.object({
  contact: z.object({
    name: z.string().nullable(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    location: z.string().nullable(),
    linkedin: z.string().nullable(),
    github: z.string().nullable(),
    portfolio: z.string().nullable(),
    other_links: z.array(z.string()).default([]),
  }),
  summary: z.string().nullable(),
  education: z.array(z.object({
    institution: z.string(),
    degree: z.string().nullable(),
    field: z.string().nullable(),
    gpa: z.string().nullable(),
    start: z.string().nullable(),
    end: z.string().nullable(),
    highlights: z.array(z.string()).default([]),
  })).default([]),
  experience: z.array(z.object({
    company: z.string(),
    title: z.string(),
    location: z.string().nullable(),
    start: z.string().nullable(),
    end: z.string().nullable(),
    bullets: z.array(z.string()).default([]),
  })).default([]),
  projects: z.array(z.object({
    name: z.string(),
    description: z.string().nullable(),
    tech: z.array(z.string()).default([]),
    bullets: z.array(z.string()).default([]),
    url: z.string().nullable(),
  })).default([]),
  skills: z.object({
    technical: z.array(z.string()).default([]),
    tools: z.array(z.string()).default([]),
    languages: z.array(z.string()).default([]),
    soft: z.array(z.string()).default([]),
  }).default({ technical: [], tools: [], languages: [], soft: [] }),
  certifications: z.array(z.object({
    name: z.string(),
    issuer: z.string().nullable(),
    date: z.string().nullable(),
  })).default([]),
  honors_awards: z.array(z.object({
    title: z.string(),
    issuer: z.string().nullable(),
    date: z.string().nullable(),
  })).default([]),
  extra_sections: z.array(z.object({
    section_title: z.string(),
    entries: z.array(z.string()).default([]),
  })).default([]),
});

export const GapAnalysisSchema = z.object({
  overall_fit_score: z.number(),
  score_debug: z.object({
    weighted_sum: z.number(),
    max_possible: z.number(),
  }),
  skills: z.array(z.object({
    skill: z.string(),
    importance: z.union([z.literal(0), z.literal(1)]),
    fit_score: z.number().int().min(1).max(4),
    gap_keywords: z.string(),
    recommended_actions: z.string(),
    suggested_courses: z.array(z.object({
      course_code: z.string(),
      course_title: z.string(),
    })).default([]),
  })),
});

export const SuggestionsSchema = z.object({
  suggestions: z.array(z.object({
    section: z.enum(['summary', 'experience', 'projects', 'skills']),
    field: z.string(),
    bullet_index: z.number().nullable(),
    original: z.string(),
    rewritten: z.string(),
    reason: z.string(),
  })),
});

export function validateLLMOutput(schema, data, fnName) {
  const result = schema.safeParse(data);
  if (!result.success) {
    console.error(`Schema validation failed in ${fnName}:`, result.error.issues);
    const err = new Error(`LLM response failed schema validation in ${fnName}`);
    err.code = 'SCHEMA_VALIDATION_FAILED';
    throw err;
  }
  return result.data;
}
