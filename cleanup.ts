/**
 * Archive all squad agents, delete environments and sessions.
 * Run with: bun run cleanup.ts
 */

import Anthropic from "@anthropic-ai/sdk";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import path from "node:path";

const client = new Anthropic();

const [agents, envs, sessions] = await Promise.all([
  client.beta.agents.list(),
  client.beta.environments.list(),
  client.beta.sessions.list(),
]);

console.log(
  `Cleaning up ${agents.data.length} agents, ${envs.data.length} environments, ${sessions.data.length} sessions...`,
);

await Promise.allSettled([
  ...sessions.data.map((s) => client.beta.sessions.delete(s.id)),
  ...envs.data.map((e) => client.beta.environments.delete(e.id)),
  ...agents.data.map((a) => client.beta.agents.archive(a.id)),
]);

const stateFile = path.join(import.meta.dir, ".state.json");
if (existsSync(stateFile)) {
  await unlink(stateFile);
  console.log("Removed .state.json");
}

console.log("Cleaned up.");
