# FinTrack

### AI Based Personal Financial Health and Cash Flow Copilot

FinTrack connects everyday expense tracking with financial health, cash flow
planning, and a conversational AI advisor. Record spending, understand upcoming
bills, test financial decisions, and explore ways to protect your cash buffer.

The advisor combines **SQL and RAG**. It recalls relevant conversations first,
then loads current financial state from SQL before generating an answer.

## Features

| Area | Capabilities |
| --- | --- |
| Dashboard | Monthly and lifetime spending, remaining budget, weekly pace, month comparisons, recent transactions, and category charts |
| Financial health | Planning score, component explanations, cash buffer warnings, and a budget-aware mood avatar |
| Cash flow | Recorded balance, income, recurring bills and paydays, cash runway, and 14, 30, or 60 day projections |
| Decision planning | Purchase and emergency expense simulations, delayed income, income resilience, and a recovery planner |
| Expense management | Add, edit, delete, search, filter, and categorize expenses; import and export CSV or JSON |
| AI input | Natural language expense entry, receipt scanning, and browser-supported voice input |
| AI guidance | Conversational advice, spending forecasts, monthly digests, affordability analysis, and smart budget generation |
| Everyday tools | Spotlight palette, bill and group splitting, subscription radar, and a financial time machine |
| Accounts | Password login, Google sign-in, email verification, password recovery, and session management |

The repository includes a responsive React web app and a native Android client
written in Kotlin and Jetpack Compose. The setup below runs the web app and API.

## Architecture

```mermaid
flowchart TD
    Web[React web app] --> API[FastAPI /api/v1]
    Android[Kotlin Android app] --> API
    API --> Recall[Recall relevant saved conversations]
    Recall --> State[Load current SQL financial state]
    State --> Context[Build bounded context and sources]
    Context --> AI[Configured AI provider]
    AI --> Reply[Answer with source references]
    Reply --> Memory[Save the conversation turn]
    Recall <--> DB[(PostgreSQL)]
    State <--> DB
    Memory --> DB
    API --> Tools[Health, cash flow and decision calculations]
    Tools <--> DB
```

The clients communicate with FastAPI. The backend validates requests, enforces
account ownership, and accesses PostgreSQL through async SQLAlchemy. Financial
tools calculate results from recorded data. The AI provider explains the supplied
context and supports language and image tasks.

### Hybrid SQL and RAG advisor

1. **Recall context.** PostgreSQL full-text search ranks earlier user statements.
   Recent saved turns supply continuity for follow-up questions.
2. **Load structured state.** SQL supplies balances, budget limits, income, recurring
   obligations, and relevant transactions. SQL aggregates calculate exact monthly totals.
3. **Build grounded context.** A bounded set of account-specific sources goes to the
   AI provider. Live SQL facts take precedence over remembered financial claims.
4. **Generate and save.** Answers include source references and a generation label.
   Saved conversations are restored when the user reopens the advisor.

Retrieval uses PostgreSQL lexical full-text ranking. Embedding similarity is a
possible future extension. No vector extension, separate vector database, or extra
Python packages are required. Financial records are queried directly, so edits and
deletions affect subsequent retrieval without an indexing job.

Existing health, resilience, and decision tools keep their deterministic
calculations. Their conversation turns are saved alongside generated answers.
When the AI provider is unavailable, the general advisor labels its fallback and
returns relevant retrieved evidence.

### Memory and privacy

- Retrieval, saved history, and clearing are scoped to the authenticated user.
- The chat displays sources and distinguishes AI, calculated, and fallback responses.
- **Clear saved conversation** removes the account's stored turns. Closing the
  window retains history. Financial records remain available after memory is cleared.
- Relevant financial context and conversation excerpts are sent to the configured
  AI provider, whose data handling policies also apply.
- Up to 200 turns are retained for 90 days by default. Expired turns are excluded
  from retrieval and purged on the next chat write. There is no scheduled cleanup worker.

The health score is a planning indicator derived from recorded finances and
forecast assumptions. It is not an official credit score. Projections depend on
the completeness of recorded balances, spending, income, and bills.

## Technology stack

| Layer | Technologies |
| --- | --- |
| Web | React 18, Vite, Tailwind CSS, React Router, Zustand, Recharts, Framer Motion |
| Validation and HTTP | React Hook Form, Zod, Axios |
| API | Python 3.11+, FastAPI, Pydantic, Uvicorn |
| Persistence | PostgreSQL, async SQLAlchemy, asyncpg, Alembic |
| AI providers | Gemini, OpenAI, Anthropic Claude |
| Android | Kotlin, Jetpack Compose, Retrofit, coroutines |
| Tests | Pytest, HTTPX, Vitest, React Testing Library |

## Run locally

### Prerequisites

- Python 3.11 or later
- Node.js 18 or later and npm
- A running PostgreSQL server and an application database
- An API key for the selected provider to exercise live AI features

### 1. Clone the repository

```bash
git clone https://github.com/shindeyash875/fintrack.git
cd fintrack
```

To use this feature before it is merged, check out `feature/chatbot-rag-memory`.

### 2. Prepare PostgreSQL

Create the application database using your PostgreSQL administrator account.
For example, with PostgreSQL's tools on your PATH:

```bash
createdb -U postgres fintrack
```

The `postgres` account's password is the one configured during your PostgreSQL
installation. Values in `.env.example` are development examples.

### 3. Set up the backend

From the repository root, on Windows PowerShell:

```powershell
cd backend
python -m venv venv
.\venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
```

On macOS or Linux:

```bash
cd backend
python3 -m venv venv
source venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env
```

Edit `backend/.env` with valid connection details and a generated JWT secret:

```dotenv
DB_HOST=localhost
DB_PORT=5432
DB_NAME=fintrack
DB_USER=postgres
DB_PASSWORD=your-local-postgresql-password
JWT_SECRET_KEY=replace-with-a-long-random-secret

AI_PROVIDER=gemini
AI_API_KEY=your-provider-api-key
# Optional: choose a model available to your provider account.
# AI_MODEL=your-model-name
```

Then apply migrations and start the API:

```bash
python -m alembic upgrade head
python -m uvicorn app.main:app --reload --port 8000
```

Apply migrations when upgrading an existing installation, too. Migration
`a2b3c4d5e6f7` introduces the advisor memory table.

### 4. Set up the frontend

In a second terminal, from the repository root:

```powershell
cd frontend
npm ci
Copy-Item .env.example .env
npm run dev
```

On macOS or Linux, replace the copy command with `cp .env.example .env`.
Configure `frontend/.env`:

```dotenv
VITE_API_BASE_URL=http://localhost:8000/api/v1
VITE_APP_ENV=development
```

Open [the web app](http://localhost:5173) and
[API documentation](http://localhost:8000/docs).
The [health endpoint](http://localhost:8000/health) checks database connectivity.

Restart the backend after changing its environment variables. Restart Vite if
frontend configuration changes are not reflected in the running app.

### 5. Configure sign-in

Supply valid SMTP settings in `backend/.env` for email registration and password
recovery. The frontend registration flow verifies an emailed code before creating
the account.

For Google sign-in, create an OAuth **Web application** client in Google Cloud.
Use the same Client ID in both files:

```dotenv
# frontend/.env
VITE_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com

# backend/.env
GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
```

Register the frontend origins in the client's **Authorized JavaScript origins**,
including `http://localhost`, `http://localhost:5173`, `http://127.0.0.1`, and
`http://127.0.0.1:5173` for local development. Add the deployed frontend origin
when deploying. The app receives a Google ID token through a JavaScript callback
and sends it to the backend for verification.

### 6. Try conversation memory

Sign in, add financial records, and open **AI Advisor**:

1. Say, “Remember that I am saving for a bicycle costing INR 18000.”
2. Close and reopen the advisor, then ask, “What is my savings goal?”
3. Expand **Sources** to inspect the recalled statement and SQL financial evidence.
4. Ask, “How much did I spend last month?” to exercise SQL monthly totals.

Starter categories are created during registration. The dashboard also has a
client-side demo dataset for presentations. Demo mode does not seed PostgreSQL;
the advisor uses the authenticated account's database records. The repository
does not ship a general sample-transaction seeder or shared demo account.

## Configuration

The service-specific `.env.example` files contain the full settings list.
Environment files are ignored by Git.

| Setting | Purpose |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | PostgreSQL connection |
| `DATABASE_URL` | Optional complete connection URL overriding `DB_*` values |
| `JWT_SECRET_KEY` | Access-token signing secret |
| `AI_PROVIDER` | `gemini`, `openai`, or `claude` |
| `AI_API_KEY` | Key for the selected provider |
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | Provider-specific alternatives when `AI_API_KEY` is unset |
| `AI_MODEL` | Optional model override available to the selected provider account |
| `RAG_MAX_SOURCES` | Maximum retrieved sources per response, default 12 |
| `RAG_CONTEXT_CHARS` | Serialized source-context character budget, default 12000 |
| `CHAT_MEMORY_MAX_TURNS` | Retained turns per account, default 200 |
| `CHAT_MEMORY_RETENTION_DAYS` | History/retrieval window, default 90 days; expired rows are purged when that account next saves a turn |
| `SMTP_*` | Email delivery configuration |
| `FRONTEND_URL`, `CORS_ORIGINS` | Frontend links and permitted browser origins |
| `VITE_API_BASE_URL` | Web app's backend API URL |
| `VITE_GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_ID` | Matching Google client configuration |

## API overview

Application endpoints are under `/api/v1`. Open `/docs` for complete schemas.

| Area | Prefix or endpoint |
| --- | --- |
| Authentication and sessions | `/auth` |
| Expenses and import/export | `/expenses` |
| Categories and budgets | `/categories`, `/budgets` |
| Dashboard summaries and charts | `/dashboard` |
| Income, recurring rules, planning tools | `/cashflow` |
| AI features | `/ai` |
| Send an advisor message | `POST /ai/chat` |
| Restore the latest 20 saved turns | `GET /ai/chat/history` |
| Clear the account's saved turns | `DELETE /ai/chat/history` |

Chat requests accept `message` and optional legacy `history`. Saved server history
takes precedence after the first turn. Responses retain `reply`,
`suggested_actions`, `referenced_metrics`, and `decision_simulation`, and add
`sources`, `generation_mode`, and `retrieval_method`. The hybrid method is identified
as `hybrid_sql_rag`. Generation modes are `ai`, `calculated`, and `fallback`.

## Tests and build

Backend tests recreate tables in `TEST_DB_NAME`. Use a dedicated local test
database separate from the application database. The test role must be able to
create that database, or the database must already exist.

From `backend`, with the virtual environment active:

```powershell
$env:TEST_DB_NAME = "fintrack_test"
python -m pytest -q
```

For macOS or Linux, use `TEST_DB_NAME=fintrack_test python -m pytest -q`.

Focused hybrid-advisor regression tests:

```bash
python -m pytest tests/test_advisor_rag.py tests/test_ai_features.py tests/test_user_isolation.py -q
```

From `frontend`:

```bash
npm test
npm run build
```

## Deployment

The web app can run on Vercel and FastAPI on Render with a reachable PostgreSQL
database. Set frontend `VITE_*` variables before building, configure backend
environment variables on the host, and run `alembic upgrade head` against the
deployment database. Configure the actual frontend URL, CORS settings, Google
origins, SMTP, and HTTPS cookie settings for that deployment.

Before releasing advisor changes, require the **FinTrack validation** workflow
to pass (it applies migrations on a disposable PostgreSQL instance, exercises
the advisor migration rollback/reapply, runs backend and frontend tests, and
builds the frontend). Set `ENVIRONMENT=production` and `DEBUG=false` on the
backend host. Deploy the backend and its migration before the web client that
uses `/api/v1/ai/chat/history`. Confirm `/health` reports a connected database,
then use a dedicated test account to send a message, reload the advisor,
retrieve a remembered goal, delete the history, and verify that the history
remains empty after reloading. If the configured AI provider is unavailable,
confirm that responses clearly identify their fallback mode.

The Dockerfiles and `docker-compose.yml` package the web app and API. PostgreSQL
must be provided separately. A containerized backend needs a database host
reachable from that container.

## Repository guide

```text
fintrack/
├── backend/
│   ├── app/api/              # API endpoints and authentication dependencies
│   ├── app/core/             # Environment configuration and security
│   ├── app/db/alembic/       # Database migrations
│   ├── app/models/           # SQLAlchemy entities, including advisor turns
│   ├── app/schemas/          # Request and response contracts
│   ├── app/services/         # Financial calculations, AI and retrieval
│   └── tests/                # API, service and isolation tests
├── frontend/
│   ├── src/api/              # HTTP client and endpoint wrappers
│   ├── src/components/       # Dashboard, financial tools and advisor UI
│   ├── src/pages/            # Authentication and application pages
│   ├── src/store/            # Client state
│   └── src/tests/            # Frontend tests
├── android/                  # Kotlin and Jetpack Compose client
├── DOCS/                     # Product and system requirements
├── PROGRESS.md               # Implementation milestones
└── AGENTS.md                 # Repository instructions
```
