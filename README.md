# Squad — a three-agent software engineering squad on Claude Managed Agents

A tiny orchestrator that spins up **three specialized Managed Agents** — an
**Architect**, a **Frontend Engineer**, and a **Backend Engineer** — and makes
them build a software project together.

The architect writes the spec and the API contract. The frontend and backend
agents then implement their halves **in parallel**, both reading the same
contract so their work stays in sync.

Built on top of Anthropic's [Claude Managed Agents] platform, following the
lifecycle pattern from [sallespro/cma].

[Claude Managed Agents]: https://platform.claude.com/docs/en/managed-agents/overview
[sallespro/cma]: https://github.com/sallespro/cma

## How it works

```
         ┌──────────────────────────────────┐
         │  Architect agent  (opus-4-6)     │
         │  reads project brief             │
         │  writes SPEC, ARCHITECTURE,      │
         │  TASKS, ADRs, HANDOFF            │
         └──────────────┬───────────────────┘
                        │  artifacts
          ┌─────────────┴─────────────┐
          │                           │
          ▼                           ▼
┌──────────────────────┐   ┌──────────────────────┐
│  Frontend agent      │   │  Backend agent       │
│  (sonnet-4-6)        │   │  (sonnet-4-6)        │
│  builds UI against   │   │  builds API against  │
│  the API contract    │   │  the API contract    │
└──────────────────────┘   └──────────────────────┘
            └────────── runs in parallel ─────────┘
```

Each agent is backed by a **Skill** (`skills/<role>/SKILL.md`) that defines its
operating manual: workflow, default stack, hard rules, and output layout.
The Skills follow Anthropic's authoring guide — pushy triggering descriptions,
progressive disclosure, theory-of-mind rationale, and small bodies under 500
lines — and borrow Vercel's no-nonsense agent principles (narrow scope,
deterministic-first, validate at every boundary).

## Project layout

```
squad/
├── index.ts              # Managed Agents runner (create → session → stream → download)
├── cleanup.ts            # Archive agents, delete env/sessions, reset .state.json
├── skills/
│   ├── architect/SKILL.md
│   ├── frontend/SKILL.md
│   └── backend/SKILL.md
├── outputs/<sessionId>/  # Per-session deliverables downloaded from the sandbox
├── .state.json           # Persisted agent + environment IDs (auto-created)
├── .env                  # ANTHROPIC_API_KEY
├── package.json
├── tsconfig.json
└── README.md
```

## The three skills

### `architect`
Turns a fuzzy brief into `SPEC.md`, `ARCHITECTURE.md` (with an exhaustive API
contract), `TASKS.md` split into `FE-*` / `BE-*`, per-decision ADRs, and a
`HANDOFF.md`. **Does not write implementation code.** Model: `claude-opus-4-6`.

### `frontend`
Reads the architect's artifacts and ships a runnable frontend under
`/mnt/session/outputs/frontend/`. Default stack: Next.js + TypeScript strict +
Tailwind + shadcn/ui + TanStack Query + React Hook Form + Zod. Parses every
response at the boundary so it catches contract drift instead of silently
rendering garbage. Model: `claude-sonnet-4-6`.

### `backend`
Reads the same artifacts and ships a runnable backend under
`/mnt/session/outputs/backend/`. Default stack: Bun/Node + Hono + Drizzle ORM +
Postgres + Zod. Validates every input, keeps handlers thin, tests each endpoint
against its Zod response schema so the contract is enforced on both sides.
Model: `claude-sonnet-4-6`.

All three are created once via `client.beta.agents.create({...})` and cached in
`.state.json` alongside a shared cloud environment — same lifecycle pattern as
`cma`.

## Setup

Requires Bun (or Node 18+) and an Anthropic API key with Managed Agents access
(enabled for all accounts since April 2026).

```bash
bun install
cp .env.example .env
# edit .env and paste your ANTHROPIC_API_KEY
```

## Run

Use the default brief (a URL shortener):

```bash
bun run index.ts
```

Or pass your own brief on the command line:

```bash
bun run index.ts "Build a team retrospective app with columns, voting, and export to Markdown."
```

What happens:

1. First run creates the environment and three agents; subsequent runs reuse
   the IDs in `.state.json`.
2. Architect session runs to completion; its artifacts are downloaded to
   `outputs/<architectSessionId>/`.
3. Frontend + backend sessions start **in parallel**, each pre-seeded with the
   architect's artifacts (written into their sandbox at `/mnt/session/outputs/`
   before the task begins).
4. When each session hits `session.status_idle`, its deliverables are pulled
   into `outputs/<sessionId>/`.

## Outcome evaluation (optional)

When the research-preview `managed-agents-2026-04-01-research-preview` beta
header is available, the runner uses `user.define_outcome` with a per-role
rubric so the managed-agents grader iterates the agent up to 3 times until the
rubric is satisfied. If that header isn't enabled on your account, the runner
transparently falls back to a plain `user.message`.

## Cleanup

```bash
bun run cleanup.ts
```

Archives all agents, deletes environments and sessions, and removes
`.state.json` so the next run starts fresh.

## Customizing

- **Swap the default stacks**: edit the relevant `SKILL.md`. The "Default stack"
  section is the only place a downstream engineer agent looks — change it once
  and the squad adapts.
- **Add a new role** (e.g. `qa`, `devops`, `data`): drop a new
  `skills/<role>/SKILL.md` following the same template, create the agent in
  `index.ts`, and add a new parallel `runSession()` call seeded with whatever
  upstream artifacts it needs.
- **Tighten rubrics**: each role has its own rubric in `index.ts`. Add more
  criteria and crank `max_iterations` up for stricter iteration.

## Why this design

- **One source of truth** — `ARCHITECTURE.md` is the only place the contract
  lives. Both implementation agents derive Zod schemas from it, which makes
  silent drift detectable at typecheck time.
- **Parallel where possible, serial where required** — architect blocks, the
  other two don't. This maps to the Managed Agents primitives (`Promise.all`
  over independent sessions).
- **Skills carry the expertise, not the orchestrator** — the runner is ~300
  lines and does not contain any engineering opinions. All taste, stack
  choices, and workflow rules live in the three `SKILL.md` files so they can
  evolve independently.

## References

- Managed Agents docs: https://platform.claude.com/docs/en/managed-agents/overview
- Agent Skills docs: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview
- Anthropic open-source skills: https://github.com/anthropics/skills
- `cma` reference implementation: https://github.com/sallespro/cma
- Vercel's no-nonsense agent guide: https://vercel.com/blog/the-no-nonsense-approach-to-ai-agent-development
