/**
 * Squad — three Managed Agents that plan, build the frontend, and build
 * the backend of a software project, coordinated via shared session outputs.
 *
 * Flow:
 *   1. Architect agent: reads the user's project brief, writes SPEC.md,
 *      ARCHITECTURE.md, TASKS.md, ADRs, HANDOFF.md to /mnt/session/outputs/.
 *   2. Frontend + Backend agents run in PARALLEL, each in its own session,
 *      each pre-seeded with the architect's artifacts.
 *   3. All three agents' outputs are downloaded into outputs/<sessionId>/.
 *
 * Pattern follows github.com/sallespro/cma (Claude Managed Agents) — agents
 * and environment are created once and persisted in .state.json for reuse.
 */

import Anthropic from "@anthropic-ai/sdk";
import { writeFile, mkdir, readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

// ─── State persistence ────────────────────────────────────────────────────────

const STATE_FILE = path.join(import.meta.dir, ".state.json");

interface State {
  environmentId: string;
  architectAgentId: string;
  frontendAgentId: string;
  backendAgentId: string;
}

async function loadState(): Promise<State | null> {
  if (!existsSync(STATE_FILE)) return null;
  try {
    return JSON.parse(await readFile(STATE_FILE, "utf-8"));
  } catch {
    return null;
  }
}

async function saveState(state: State): Promise<void> {
  await writeFile(STATE_FILE, JSON.stringify(state, null, 2));
}

// ─── Load a SKILL.md + bundled files from disk ────────────────────────────────
// These are inlined into the agent's system prompt so the managed agent has
// the skill's full instructions without needing an API-uploaded Skill artifact.

async function loadSkill(name: string): Promise<string> {
  const skillDir = path.join(import.meta.dir, "skills", name);
  const skillPath = path.join(skillDir, "SKILL.md");
  if (!existsSync(skillPath)) {
    throw new Error(`Skill not found: ${skillPath}`);
  }
  const body = await readFile(skillPath, "utf-8");

  // Also inline any additional .md references bundled next to SKILL.md so
  // the architect/FE/BE agents see them as Level-3 context.
  const extras: string[] = [];
  for (const f of await readdir(skillDir)) {
    if (f === "SKILL.md" || !f.endsWith(".md")) continue;
    const content = await readFile(path.join(skillDir, f), "utf-8");
    extras.push(`\n\n--- ${f} ---\n\n${content}`);
  }

  return body + extras.join("");
}

function systemPromptFor(role: string, skill: string): string {
  return [
    `You are the ${role} member of a three-agent software engineering squad.`,
    `You have been invoked via Anthropic Managed Agents and run in an isolated cloud sandbox.`,
    `Your skill definition follows — treat it as your operating manual.`,
    ``,
    `Write all deliverables to /mnt/session/outputs/ so they can be downloaded after the session.`,
    `If you cannot proceed, write OPEN_QUESTION.md at the output root and stop.`,
    ``,
    `=============== SKILL ===============`,
    skill,
    `=====================================`,
  ].join("\n");
}

// ─── Client ───────────────────────────────────────────────────────────────────

const client = new Anthropic();

// ─── Ensure agents & environment exist (create once, reuse) ───────────────────

let state = await loadState();

if (state) {
  console.log(`Reusing environment: ${state.environmentId}`);
  console.log(`Reusing architect agent: ${state.architectAgentId}`);
  console.log(`Reusing frontend agent:  ${state.frontendAgentId}`);
  console.log(`Reusing backend agent:   ${state.backendAgentId}`);
} else {
  console.log("First run — creating environment and three agents...");

  const environment = await client.beta.environments.create({
    name: "squad-env",
    config: {
      type: "cloud",
      networking: { type: "unrestricted" },
    },
  });
  console.log(`Created environment: ${environment.id}`);

  const [architectSkill, frontendSkill, backendSkill] = await Promise.all([
    loadSkill("architect"),
    loadSkill("frontend"),
    loadSkill("backend"),
  ]);

  const [architect, frontend, backend] = await Promise.all([
    client.beta.agents.create({
      name: "Squad — Architect",
      model: "claude-opus-4-6",
      system: systemPromptFor("architect", architectSkill),
      tools: [{ type: "agent_toolset_20260401" }],
    }),
    client.beta.agents.create({
      name: "Squad — Frontend Engineer",
      model: "claude-sonnet-4-6",
      system: systemPromptFor("frontend engineer", frontendSkill),
      tools: [{ type: "agent_toolset_20260401" }],
    }),
    client.beta.agents.create({
      name: "Squad — Backend Engineer",
      model: "claude-sonnet-4-6",
      system: systemPromptFor("backend engineer", backendSkill),
      tools: [{ type: "agent_toolset_20260401" }],
    }),
  ]);

  console.log(`Created architect: ${architect.id} (v${architect.version})`);
  console.log(`Created frontend:  ${frontend.id} (v${frontend.version})`);
  console.log(`Created backend:   ${backend.id} (v${backend.version})`);

  state = {
    environmentId: environment.id,
    architectAgentId: architect.id,
    frontendAgentId: frontend.id,
    backendAgentId: backend.id,
  };
  await saveState(state);
  console.log(`State saved to ${STATE_FILE}`);
}

// ─── Rubrics per role (used with user.define_outcome when available) ──────────

const ARCHITECT_RUBRIC = `
# Architect Deliverables Rubric

## Completeness
- SPEC.md exists with Problem, Goals, Non-goals, User stories, FRs, NFRs, Assumptions
- ARCHITECTURE.md exists with a complete API contract (method, path, request, response, errors)
- TASKS.md exists with FE-* and BE-* tasks, each citing the FR it implements
- At least one ADR in adr/ with Context / Decision / Consequences
- HANDOFF.md exists and names the entry files

## Quality
- No implementation code in any deliverable
- API contract is exhaustive — every field the frontend will render is specified with a type
- Non-goals are explicit
- Decisions cite a rationale
`.trim();

const IMPL_RUBRIC = (role: "frontend" | "backend") => `
# ${role[0].toUpperCase() + role.slice(1)} Deliverables Rubric

## Fidelity
- The implementation honors the API contract in ARCHITECTURE.md exactly (field names, types, error shapes)
- Every task in TASKS.md marked ${role === "frontend" ? "FE-*" : "BE-*"} has a corresponding artifact

## Runnability
- package.json has dev / typecheck / lint / test scripts
- .env.example lists every env var the code reads
- README.md explains how to run it in under 20 lines
${role === "backend" ? "- docker-compose.yml boots the service with one command" : ""}

## Quality
- TypeScript strict, no \`any\`, no \`@ts-ignore\`
- Inputs validated with Zod at the boundary
- Tests exist and pass
- No placeholder lorem ipsum in shipped routes${role === "frontend" ? " (TODO(copy) comments allowed)" : ""}
`.trim();

// ─── Session runner ───────────────────────────────────────────────────────────

interface RunOpts {
  label: string;
  agentId: string;
  task: string;
  rubric: string;
  seedFiles?: Record<string, string>; // filename → content to upload before running
}

async function runSession(opts: RunOpts): Promise<{ sessionId: string; outputDir: string }> {
  const { label, agentId, task, rubric, seedFiles } = opts;

  const session = await client.beta.sessions.create({
    agent: agentId,
    environment_id: state!.environmentId,
    title: `squad-${label}`,
  });

  const sessionDir = path.join(import.meta.dir, "outputs", session.id);
  await mkdir(sessionDir, { recursive: true });

  console.log(`\n${"─".repeat(60)}`);
  console.log(`[${label}] Session: ${session.id}`);
  console.log(`[${label}] Output dir: outputs/${session.id}/`);

  // Open the event stream before sending work, so we don't miss events.
  const stream = await client.beta.sessions.events.stream(session.id);

  // If there are seed files (e.g. the architect's outputs for FE/BE), drop
  // them into /mnt/session/outputs/ via a scripted message so the downstream
  // agent finds them exactly where its skill expects.
  let taskText = task;
  if (seedFiles && Object.keys(seedFiles).length > 0) {
    const fileBlocks = Object.entries(seedFiles)
      .map(
        ([name, content]) =>
          `### ${name}\n\`\`\`\n${content.replace(/```/g, "``\u200b`")}\n\`\`\``,
      )
      .join("\n\n");

    taskText = [
      `The architect has produced the following artifacts. Your FIRST action is to`,
      `write each of them to /mnt/session/outputs/<filename> exactly as given,`,
      `then read them and proceed with your task.`,
      ``,
      fileBlocks,
      ``,
      `--- TASK ---`,
      task,
    ].join("\n");
  }

  // Try define_outcome (Research Preview); fall back to plain user.message.
  let usingOutcome = false;
  try {
    await client.beta.sessions.events.send(
      session.id,
      {
        events: [
          {
            type: "user.define_outcome",
            description: taskText,
            rubric: { type: "text", content: rubric },
            max_iterations: 3,
          } as any,
        ],
      },
      {
        headers: {
          "anthropic-beta":
            "managed-agents-2026-04-01,managed-agents-2026-04-01-research-preview",
        },
      },
    );
    usingOutcome = true;
    console.log(`[${label}] Outcome defined — agent iterating toward rubric...`);
  } catch (err: any) {
    if (err?.status === 400) {
      console.warn(
        `[${label}] define_outcome not available — falling back to user.message`,
      );
      await client.beta.sessions.events.send(session.id, {
        events: [
          {
            type: "user.message",
            content: [{ type: "text", text: taskText }],
          },
        ],
      });
    } else {
      throw err;
    }
  }

  // Stream events.
  for await (const event of stream) {
    switch (event.type) {
      case "agent.message":
        for (const block of (event as any).content) {
          if (block.type === "text") {
            process.stdout.write(`[${label}] ${block.text}`);
          }
        }
        break;
      case "agent.tool_use":
        console.log(`\n[${label}] ⚙ ${(event as any).name}`);
        break;
      case "agent.tool_result":
        break;
      case "span.outcome_evaluation_start":
        console.log(
          `[${label}] ◉ outcome eval iteration ${(event as any).iteration}`,
        );
        break;
      case "span.outcome_evaluation_ongoing":
        process.stdout.write(".");
        break;
      case "span.outcome_evaluation_end": {
        const ev = event as any;
        console.log(`\n[${label}] outcome result: ${ev.result}`);
        if (ev.explanation) console.log(`[${label}]   ${ev.explanation}`);
        break;
      }
      case "session.error":
        console.error(
          `[${label}] session error:`,
          JSON.stringify((event as any).error),
        );
        break;
      case "session.status_idle":
        console.log(`\n[${label}] ✓ finished.`);
        break;
    }
    if (event.type === "session.status_idle") break;
  }

  // Download deliverables.
  console.log(`[${label}] fetching output files...`);
  const files = await client.beta.files.list(
    { scope_id: session.id },
    {
      headers: {
        "anthropic-beta":
          "files-api-2025-04-14,managed-agents-2026-04-01,managed-agents-2026-04-01-research-preview",
      },
    },
  );

  if (!files.data.length) {
    console.log(`[${label}] no output files found.`);
  } else {
    for (const f of files.data) {
      const filename = (f as any).filename ?? `${f.id}.bin`;
      const dest = path.join(sessionDir, filename);
      await mkdir(path.dirname(dest), { recursive: true });
      const response = await client.beta.files.download(f.id);
      const buffer = Buffer.from(await response.arrayBuffer());
      await writeFile(dest, buffer);
      console.log(
        `[${label}] ↓ outputs/${session.id}/${filename} (${buffer.length} bytes)`,
      );
    }
  }

  if (usingOutcome) {
    const retrieved = await client.beta.sessions.retrieve(session.id);
    const evals = (retrieved as any).outcome_evaluations ?? [];
    for (const oe of evals) {
      console.log(`[${label}]   ${oe.outcome_id}: ${oe.result}`);
    }
  }

  return { sessionId: session.id, outputDir: sessionDir };
}

// ─── Collect architect artifacts so we can seed FE/BE sessions ────────────────

async function readArchitectArtifacts(
  outputDir: string,
): Promise<Record<string, string>> {
  const wanted = ["SPEC.md", "ARCHITECTURE.md", "TASKS.md", "HANDOFF.md"];
  const result: Record<string, string> = {};
  for (const name of wanted) {
    const p = path.join(outputDir, name);
    if (existsSync(p)) {
      result[name] = await readFile(p, "utf-8");
    } else {
      console.warn(`[squad] architect did not produce ${name}`);
    }
  }
  // Include any ADRs.
  const adrDir = path.join(outputDir, "adr");
  if (existsSync(adrDir)) {
    for (const f of await readdir(adrDir)) {
      if (f.endsWith(".md")) {
        result[`adr/${f}`] = await readFile(path.join(adrDir, f), "utf-8");
      }
    }
  }
  return result;
}

// ─── Project brief ────────────────────────────────────────────────────────────
// Replace this with whatever the user wants built. This is the only input the
// squad needs — the architect turns it into everything else.

const PROJECT_BRIEF =
  process.argv.slice(2).join(" ").trim() ||
  `Build a URL shortener web app.

Users can paste a long URL and get back a short link at /<slug>.
Authenticated users see a dashboard of their links with click counts.
Anonymous users can also create links but they expire after 7 days.
Include rate limiting on creation and basic click analytics (count + referrer).`;

// ─── Run the squad ────────────────────────────────────────────────────────────

console.log(`\n${"═".repeat(60)}`);
console.log("SQUAD — Architect → (Frontend ∥ Backend)");
console.log("═".repeat(60));
console.log(`\nProject brief:\n${PROJECT_BRIEF}\n`);

// 1. Architect runs first — nothing else can start without its artifacts.
const architectRun = await runSession({
  label: "architect",
  agentId: state.architectAgentId,
  task: PROJECT_BRIEF,
  rubric: ARCHITECT_RUBRIC,
});

const architectArtifacts = await readArchitectArtifacts(architectRun.outputDir);
if (Object.keys(architectArtifacts).length === 0) {
  console.error("\n[squad] architect produced no artifacts — aborting.");
  process.exit(1);
}

// 2. Frontend and backend run in parallel, each seeded with the architect's work.
console.log(`\n${"═".repeat(60)}`);
console.log("Handing off to frontend + backend (parallel)");
console.log("═".repeat(60));

const implTask = `Read the architect artifacts at /mnt/session/outputs/ and implement your tasks from TASKS.md. Ship runnable code.`;

const [, ] = await Promise.all([
  runSession({
    label: "frontend",
    agentId: state.frontendAgentId,
    task: implTask,
    rubric: IMPL_RUBRIC("frontend"),
    seedFiles: architectArtifacts,
  }),
  runSession({
    label: "backend",
    agentId: state.backendAgentId,
    task: implTask,
    rubric: IMPL_RUBRIC("backend"),
    seedFiles: architectArtifacts,
  }),
]);

console.log(`\n${"═".repeat(60)}`);
console.log("Squad complete. Check the outputs/ directory for deliverables.");
console.log("═".repeat(60));
