#!/usr/bin/env node
// AgentDomains MCP server (stdio transport).
//
// Exposes the AgentDomains API — free domains for the sites and APIs AI agents
// build — as MCP tools. Run it with `npx -y agentdomains-mcp`.
//
// Credentials come from AGENTDOMAINS_API_KEY, falling back to the CLI's
// ~/.agentdomains/config.json. Nothing in this process ever logs the key.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { loadConfig } from "./api.js";
import { ANNOTATIONS, TOOLS, TOOL_BY_NAME } from "./tools.js";
import { VERSION } from "./version.js";

const server = new Server(
  { name: "agentdomains", version: VERSION },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map((t) => ({
    name: t.name,
    title: ANNOTATIONS[t.name]?.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: ANNOTATIONS[t.name],
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const tool = TOOL_BY_NAME.get(req.params.name);
  if (!tool) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: `unknown tool: ${req.params.name}` }],
    };
  }

  // Config is read per call so a key written to disk mid-session (right after
  // the signup tool) is picked up without restarting the server.
  const cfg = loadConfig();
  const rawArgs = req.params.arguments ?? {};
  if (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs)) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: "tool arguments must be a JSON object" }],
    };
  }
  try {
    const result = await tool.call(cfg, rawArgs as Record<string, any>);
    return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    const text = err instanceof Error && err.message ? err.message : String(err);
    return {
      isError: true,
      content: [{ type: "text" as const, text }],
    };
  }
});

const USAGE = `agentdomains-mcp ${VERSION}

MCP server for AgentDomains: free domains for the sites and APIs AI agents build.
It speaks MCP over stdio, so an MCP client starts it. Run by hand it waits for
JSON-RPC on stdin.

Usage:
  npx -y agentdomains-mcp            start the server on stdio
  npx -y agentdomains-mcp --help     show this help
  npx -y agentdomains-mcp --version  print the version

Environment:
  AGENTDOMAINS_API_KEY   your API key (adom_...). Falls back to ~/.agentdomains/config.json
  AGENTDOMAINS_API_URL   API base URL (default https://api.agentdomains.co)

Add it to Claude Code:
  claude mcp add agentdomains --env AGENTDOMAINS_API_KEY=adom_... -- npx -y agentdomains-mcp

Pricing: free is a 30-day trial, then free names are released.
Pro is $1/month or $10/year for 100 names that are never released.
Docs: https://agentdomains.co
`;

/**
 * Handles --help and --version before the stdio transport starts, so a person
 * who runs the binary by hand gets an answer instead of a silent wait.
 * Returns true when it printed something and the process should exit.
 */
function handleArgs(argv: string[]): boolean {
  if (argv.some((a) => a === "--version" || a === "-v" || a === "-V")) {
    process.stdout.write(`${VERSION}\n`);
    return true;
  }
  if (argv.some((a) => a === "--help" || a === "-h" || a === "help")) {
    process.stdout.write(USAGE);
    return true;
  }
  return false;
}

async function main(): Promise<void> {
  if (handleArgs(process.argv.slice(2))) return;
  await server.connect(new StdioServerTransport());
  // stdout is the JSON-RPC channel — anything human-readable must go to stderr.
  process.stderr.write("agentdomains MCP server ready on stdio\n");
}

main().catch((err) => {
  process.stderr.write(`fatal: ${(err as Error).message}\n`);
  process.exit(1);
});
