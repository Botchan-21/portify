#!/usr/bin/env node
// portify MCP server for Zed Assistant (stdio JSON-RPC, stdlib only).
// Exposes portify CLI commands as MCP tools so Zed Assistant can run them
// inside the editor without opening a terminal.

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "../commands/_shared.mjs";
import { loadToolRegistry, resolveToolCapability } from "../lib/tool-registry.mjs";
import { listEvidence, verifyEvidenceStore } from "../lib/evidence.mjs";

const SERVER_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORTIFY_ROOT = path.resolve(SERVER_ROOT, ".."); // repo root (mcp/ is inside portify)

const CLI = path.join(PORTIFY_ROOT, "bin", "portify.mjs");

// Zed spawns the server with cwd = worktree root; resolve caller-relative paths there.
function resolveProject(p) {
  return path.resolve(process.cwd(), p || ".");
}

function runCli(subcmd, args = []) {
  try {
    const out = execFileSync(process.execPath, [CLI, subcmd, ...args], {
      cwd: PORTIFY_ROOT,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, stdout: out, stderr: "" };
  } catch (e) {
    return {
      ok: false,
      stdout: e.stdout ? e.stdout.toString("utf8") : "",
      stderr: e.stderr ? e.stderr.toString("utf8") : String(e.message ?? e),
      exit: typeof e.status === "number" ? e.status : 1,
    };
  }
}

const TOOLS = [
  {
    name: "portify.doctor",
    description: "Run portify doctor feasibility scan on a port project.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project dir (default cwd)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "portify.verify",
    description: "Run portify verify on a port project.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project dir (default cwd)" },
        lane: { type: "string", description: "headless|adb|pc|parity (default headless)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "portify.re",
    description: "Run portify re (init|progress|check) on a port project.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project dir (default cwd)" },
        subcommand: { type: "string", enum: ["init", "progress", "check"], description: "init | progress | check (default init)" },
        sub: { type: "string", enum: ["init", "progress", "check"], description: "Alias of subcommand" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "portify.tools_list",
    description: "Read-only: list pinned external-tool descriptors and maturity. Does not run tools.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "portify.tools_resolve",
    description: "Read-only: resolve a capability to a pinned runnable tool descriptor. Does not run it.",
    inputSchema: { type: "object", properties: { capability: { type: "string" }, tool: { type: "string" } }, required: ["capability"], additionalProperties: false },
  },
  {
    name: "portify.evidence_list",
    description: "Read-only: list imported evidence bundles and computed trust.",
    inputSchema: { type: "object", properties: { project: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "portify.evidence_verify",
    description: "Read-only: verify evidence store integrity and optional subject freshness. Writes no receipt.",
    inputSchema: { type: "object", properties: { project: { type: "string" }, artifact: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "portify.selftest",
    description: "Run portify selftest sabotage suite.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

function handleRequest(req) {
  const { method, params, id } = req;
  const isNotification = id === undefined || id === null;

  if (method === "initialize") {
    return {
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "portify", version: VERSION },
      },
    };
  }

  if (method === "notifications/initialized" || method === "initialized") return null;

  if (method === "ping") return { id, result: {} };

  if (method === "tools/list") {
    return { id, result: { tools: TOOLS } };
  }

  if (method === "tools/call") {
    if (isNotification) return null;
    const { name, arguments: args = {} } = params;
    let result;

    switch (name) {
      case "portify.doctor":
        result = runCli("doctor", ["--project", resolveProject(args.project)]);
        break;
      case "portify.verify":
        result = runCli("verify", [
          "--project", resolveProject(args.project),
          "--lane", args.lane || "headless",
        ]);
        break;
      case "portify.re": {
        const sub = args.subcommand || args.sub || "init";
        if (!["init", "progress", "check"].includes(sub)) {
          return {
            id,
            result: {
              content: [{ type: "text", text: `invalid subcommand '${sub}' (expected init|progress|check)` }],
              isError: true,
            },
          };
        }
        result = runCli("re", [sub, "--project", resolveProject(args.project)]);
        break;
      }
      case "portify.selftest":
        result = runCli("selftest", []);
        break;
      case "portify.tools_list":
        result = { ok: true, stdout: JSON.stringify(loadToolRegistry(PORTIFY_ROOT), null, 2), stderr: "" };
        break;
      case "portify.tools_resolve":
        try {
          result = { ok: true, stdout: JSON.stringify(resolveToolCapability(loadToolRegistry(PORTIFY_ROOT), args.capability, { toolId: args.tool || null }), null, 2), stderr: "" };
        } catch (err) {
          result = { ok: false, stdout: "", stderr: err.message, exit: 1 };
        }
        break;
      case "portify.evidence_list":
        result = { ok: true, stdout: JSON.stringify(listEvidence(resolveProject(args.project)), null, 2), stderr: "" };
        break;
      case "portify.evidence_verify": {
        const verified = verifyEvidenceStore(resolveProject(args.project), {
          artifactPath: args.artifact ? path.resolve(process.cwd(), args.artifact) : null,
        });
        result = { ok: verified.ok, stdout: JSON.stringify(verified, null, 2), stderr: "", exit: verified.ok ? 0 : 1 };
        break;
      }
      case "portify.evidence_import":
      case "portify.tools_run":
        return {
          id,
          result: {
            content: [{ type: "text", text: `${name} is not available over MCP: the 3.9.0 MCP evidence/tool surface is read-only. Use the CLI (portify evidence import / portify tools run) so provenance is recorded explicitly.` }],
            isError: true,
          },
        };
      default:
        return {
          id,
          error: { code: -32601, message: `Unknown tool ${name}` },
        };
    }

    const text =
      (result.stdout ? result.stdout + "\n" : "") +
      (result.stderr ? result.stderr + "\n" : "") +
      (result.ok === false ? `exit code: ${result.exit ?? 1}\n` : "");

    return {
      id,
      result: {
        content: [{ type: "text", text: text || "(no output)" }],
        isError: !result.ok,
      },
    };
  }

  if (isNotification) return null;
  return { id, error: { code: -32601, message: `Unknown method ${method}` } };
}

// MCP stdio transport: one JSON-RPC message per line (no Content-Length framing).
function respond(obj) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\n");
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let req;
    try {
      req = JSON.parse(line);
    } catch (e) {
      respond({ id: null, error: { code: -32700, message: `Parse error: ${e.message}` } });
      continue;
    }
    const resp = handleRequest(req);
    if (resp) respond(resp);
  }
});

// Client closed stdin: shut down so Zed can restart the server cleanly.
process.stdin.on("end", () => process.exit(0));
