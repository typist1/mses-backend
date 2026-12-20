# MSES Resume Analyzer — Backend

Express 5 API for the MSES Resume Analyzer. Handles file uploads, resume parsing, LLM-powered gap analysis, and suggestion generation.

## Stack

- **Runtime:** Node.js (ES Modules)
- **Framework:** Express 5
- **Auth:** Firebase Admin SDK — verifies JWTs, maps Firebase UIDs to Supabase users
- **Database + Storage:** Supabase (Postgres + `Resumes` storage bucket)
- **LLM:** claude-haiku-4-5-20251001 via Anthropic SDK
- **Schema validation:** Zod

## Architecture

```
src/
├── assets/
│   └── MSESCourses.js          # Minified MSES course list injected into LLM prompts
├── config/
│   ├── firebase.js             # Firebase Admin SDK init
│   └── database.js             # Postgres connection pool
├── controllers/
│   ├── authController.js       # signup, login, logout, getMe, handleToken (Google OAuth sync)
│   └── pdfController.js        # PDF/DOCX text extraction + DOCX→PDF conversion
├── middleware/
│   └── authMiddleware.js       # Verifies Firebase JWT → sets req.user.uid
├── providers/
│   └── supabaseProvider.js     # Raw Supabase queries for users table
├── repositories/
│   └── userRepository.js       # Wraps supabaseProvider (used by authController)
├── routes/
│   ├── authRoutes.js           # /auth/*
│   ├── analysisRoutes.js       # POST /analyze — full LLM pipeline
│   ├── resumeRoutes.js         # /resumes/* — CRUD, upload, parse, version management
│   └── pdfRoutes.js            # /file/* — text extraction, PDF conversion
├── schemas/
│   └── llmSchemas.js           # Zod schemas for all LLM outputs + validateLLMOutput()
├── services/
│   ├── llmService.js           # All LLM calls: preflightResume, sanitizeJD, parseResume, gapAnalysis, generateSuggestions
│   ├── analysisUtils.js        # buildScoreBreakdown, computeOverallFitScore, checkRateLimit
│   └── userUtils.js            # getSupabaseUserId(firebase_uid)
└── server.js                   # Express app, CORS, route mounting, /health
```

## LLM Pipeline (POST /analyze)

1. **Input guards** — min/max length, non-English rejection, JD length limit
2. **`preflightResume`** — LLM validates it's a real resume, rejects prompt injection
3. **`sanitizeJD`** — LLM strips page noise, validates it's a real job posting
4. **`parseResume`** — LLM extracts structured JSON (cached in `resumes.parsed_resume`)
5. **`gapAnalysis`** — scores skills 1–4 vs JD, recommends MSES courses
6. **`generateSuggestions`** — rewrites bullets/summary, suggests skill additions
7. **Zod validation** — every LLM output is validated against a strict schema before use

## Auth Flow

```
Client sends Firebase JWT (Bearer token)
  → authMiddleware verifies with Firebase Admin SDK
  → req.user.uid set
  → getSupabaseUserId(uid) maps to Supabase users.id
  → all DB queries use Supabase user ID
```

## Key DB Tables

| Table | Purpose |
|-------|---------|
| `users` | Maps `firebase_uid` → Supabase `id` |
| `resumes` | File metadata, `file_path` (storage), cached `parsed_resume` |
| `analyses` | Full analysis results: `gap_analysis`, `change_log`, `overall_fit_score`, `flags` |

## Running Locally

```bash
npm install
cp .env.example .env
# Fill in env vars (see below)
npm start       # nodemon, port 5050
```

## Environment Variables

```
CLAUDE_API_KEY                  # Anthropic API key
SUPABASE_URL
SUPABASE_SERVICE_ROLE_KEY
DATABASE_URL                    # Supabase Postgres connection string
FIREBASE_SERVICE_ACCOUNT_JSON   # Firebase Admin SDK service account (JSON string)
PORT=5050
NODE_ENV=development
FRONTEND_URL                    # Production frontend URL (CORS)
FRONTEND_URL_DEV                # Dev frontend URL (CORS)
```

## API Endpoints

### Auth (`/auth`)
| Method | Path | Description |
|--------|------|-------------|
| POST | `/auth/signup` | Create user (email/password) |
| POST | `/auth/login` | Login, sets session cookie |
| POST | `/auth/logout` | Clears session cookie |
| GET | `/auth/profile` | Get current user profile |
| POST | `/auth/token` | Sync Google OAuth user to DB |

### Resumes (`/resumes`)
| Method | Path | Description |
|--------|------|-------------|
| GET | `/resumes` | List user's resumes |
| POST | `/resumes` | Upload new resume (PDF/DOCX) |
| DELETE | `/resumes/:id` | Delete resume |
| GET | `/resumes/:id/download` | Download resume file |
| PUT | `/resumes/:id/active` | Set resume as active |
| PATCH | `/resumes/:id` | Update metadata / parsed cache |
| PUT | `/resumes/:id/file` | Replace stored file |
| POST | `/resumes/:id/parse` | Parse resume → structured JSON |

### Analysis (`/analyze`)
| Method | Path | Description |
|--------|------|-------------|
| POST | `/analyze` | Run full gap analysis pipeline |
| GET | `/analyze` | List user's analyses |
| GET | `/analyze/:id` | Get single analysis |

### File (`/file`)
| Method | Path | Description |
|--------|------|-------------|
| POST | `/file/extractText` | Extract text from PDF/DOCX |
| POST | `/file/convert-to-pdf` | Convert DOCX → PDF |
