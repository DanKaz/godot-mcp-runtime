#!/usr/bin/env node
/**
 * Godot MCP Server
 *
 * This MCP server provides tools for interacting with the Godot game engine.
 * It enables AI assistants to launch the Godot editor, run Godot projects,
 * capture debug output, manipulate scenes and nodes, and more.
 */

// Lower-level `Server` is deliberate; see CONTRIBUTING.md "MCP SDK: Server vs McpServer".
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createServer, type Server as HttpServer } from 'node:http';
import { randomUUID } from 'node:crypto';

import type { GodotServerConfig } from './utils/godot-runner.js';
import { GodotRunner } from './utils/godot-runner.js';
import { getErrorMessage } from './utils/error-response.js';

import { dispatchToolCall } from './dispatch.js';
import type { Elicitor, McpContext } from './utils/mcp-context.js';
import { runtimeToolDefinitions } from './tools/runtime-tools.js';
import { autoloadToolDefinitions } from './tools/autoload-tools.js';
import { projectToolDefinitions } from './tools/project-tools.js';
import { sceneToolDefinitions } from './tools/scene-tools.js';
import { nodeToolDefinitions } from './tools/node-tools.js';
import { scriptToolDefinitions } from './tools/script-tools.js';
import { validateToolDefinitions } from './tools/validate-tools.js';

export const allToolDefinitions = [
  ...runtimeToolDefinitions,
  ...autoloadToolDefinitions,
  ...projectToolDefinitions,
  ...sceneToolDefinitions,
  ...nodeToolDefinitions,
  ...scriptToolDefinitions,
  ...validateToolDefinitions,
];

export const serverInstructions = `Godot MCP Server — AI-driven Godot 4.x project manipulation.

Tool categories:
- Project management: launch_editor, run_project, attach_project, detach_project, stop_project, get_debug_output, list_projects, get_project_info
- Scene editing (headless): create_scene, add_node, load_sprite, save_scene, export_mesh_library, batch_scene_operations
- Node editing (headless): delete_nodes, set_node_properties, get_node_properties, attach_script, get_scene_tree, duplicate_node, get_node_signals, connect_signal, disconnect_signal
- Runtime (requires run_project or attach_project): take_screenshot, simulate_input, get_ui_elements, run_script
- Script files (no Godot process): create_script, update_script, edit_script, rename_script, read_script, get_script_info, delete_scripts
- Project config (no Godot process): list_autoloads, add_autoload, remove_autoload, update_autoload, get_project_files, search_project, get_scene_dependencies, get_project_settings
- Validation: validate

Key behaviors:
- All mutation operations (add_node, set_node_properties, delete_nodes, etc.) save the scene automatically. Only use save_scene for save-as (newPath) or re-canonicalization.
- Headless Godot initializes ALL registered autoloads. If any autoload is broken, headless operations will fail. Use list_autoloads / remove_autoload to diagnose.
- run_project verifies bridge readiness before returning success. If it reports degraded status, retry runtime tools after a moment or check get_debug_output.
- attach_project is the fallback path for a manually launched Godot process. It injects the bridge and marks the project active, but it does not spawn Godot or capture stdout/stderr.
- click_element in simulate_input resolves by node path or node name (BFS search), NOT by visible text. Use get_ui_elements to discover valid element identifiers.
- run_script expects GDScript with "extends RefCounted" and "func execute(scene_tree: SceneTree) -> Variant".
- run_project spawns Godot without -d so runtime errors do not pause execution; the \`breakpoint\` keyword in user code is a no-op (no debugger is attached). SCRIPT ERROR output and GDScript backtraces still appear in stderr.`;

/**
 * Build the request-scoped context backed by a live MCP `Server`. Lives here
 * (not in `utils/mcp-context.ts`) so the SDK coupling stays in the bin entry.
 */
function createContextFromServer(server: Server): McpContext {
  const elicitor: Elicitor = async (request) => {
    // The SDK's elicitInput param type is a strict zod-inferred shape; we
    // build the request with an `object`-shaped requestedSchema that matches
    // the protocol at runtime, so cast to satisfy the narrower TS check.
    const result = await server.elicitInput({
      message: request.message,
      requestedSchema: request.requestedSchema,
    } as unknown as Parameters<typeof server.elicitInput>[0]);
    return result.content
      ? { action: result.action, content: result.content as Record<string, unknown> }
      : { action: result.action };
  };
  const strictMode = process.env.GODOT_MCP_STRICT === 'true';
  // Strict mode mandates explicit confirmation, so it overrides the
  // disable-elicitation opt-out: when both are set, strict wins and disableElicitation
  // resolves to false (the startup log surfaces the override).
  const disableElicitation = process.env.GODOT_MCP_DISABLE_ELICITATION === 'true' && !strictMode;
  return {
    elicitor,
    strictMode,
    disableElicitation,
    sessionState: { runProjectConfirmed: new Set<string>() },
  };
}

class GodotMcpServer {
  private server: Server;
  private runner: GodotRunner;
  private ctx: McpContext;
  private httpServer: HttpServer | undefined;

  constructor(config?: GodotServerConfig) {
    this.runner = new GodotRunner(config);

    this.server = new Server(
      {
        name: 'godot-mcp',
        version: '3.2.1',
      },
      {
        capabilities: {
          tools: {},
        },
        instructions: serverInstructions,
      },
    );

    this.ctx = createContextFromServer(this.server);
    if (this.ctx.strictMode) {
      console.error('[SERVER] Strict mode enabled (GODOT_MCP_STRICT=true)');
    }
    if (process.env.GODOT_MCP_DISABLE_ELICITATION === 'true' && this.ctx.strictMode) {
      console.error(
        '[SERVER] GODOT_MCP_DISABLE_ELICITATION ignored: strict mode requires explicit confirmation',
      );
    } else if (this.ctx.disableElicitation) {
      console.error(
        '[SERVER] Elicitation disabled (GODOT_MCP_DISABLE_ELICITATION=true); confirmation prompts auto-accepted',
      );
    }

    this.setupToolHandlers();

    this.server.onerror = (error) => console.error('[MCP Error]', error);

    process.on('SIGINT', async () => {
      await this.cleanup();
      process.exit(0);
    });

    process.on('SIGTERM', async () => {
      await this.cleanup();
      process.exit(0);
    });
  }

  private async cleanup() {
    console.error('[SERVER] Cleaning up resources');
    await this.runner.stopProject();
    await this.server.close();
    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer!.close(() => resolve()));
    }
  }

  private setupToolHandlers() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: allToolDefinitions,
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const toolName = request.params.name;
      const args = request.params.arguments || {};

      console.error(`[SERVER] Handling tool request: ${toolName}`);

      return await dispatchToolCall(this.runner, toolName, args, this.ctx);
    });
  }

  async run() {
    try {
      await this.runner.detectGodotPath();

      const godotPath = this.runner.getGodotPath();
      if (godotPath) {
        console.error(`[SERVER] Using Godot at: ${godotPath}`);
      }
      // detectGodotPath() already emits a specific logError on failure (bad
      // GODOT_PATH, no binary found, etc.). Don't duplicate with a generic
      // warning here — the runner's message names the actual cause.

      const transportMode = (process.env.GODOT_MCP_TRANSPORT || 'stdio').toLowerCase();

      if (transportMode === 'http') {
        await this.runHttp();
      } else {
        const transport = new StdioServerTransport();
        await this.server.connect(transport);
        console.error('Godot MCP server running on stdio');
      }
    } catch (error: unknown) {
      console.error('[SERVER] Failed to start:', getErrorMessage(error));
      process.exit(1);
    }
  }

  /**
   * Runs the server over Streamable HTTP instead of stdio. One transport
   * instance is shared across all requests — this server is designed for a
   * single connected client at a time (mirrors the single-process-per-Godot-
   * project model that GodotRunner already assumes), so per-session transport
   * pooling would add complexity with no real benefit here.
   */
  private async runHttp() {
    const host = process.env.GODOT_MCP_HTTP_HOST || '127.0.0.1';
    const port = Number(process.env.GODOT_MCP_HTTP_PORT || '8420');
    const token = process.env.GODOT_MCP_HTTP_TOKEN;

    if (!token) {
      console.error(
        '[SERVER] WARNING: GODOT_MCP_HTTP_TOKEN is not set. The HTTP endpoint will accept ' +
          'unauthenticated requests from anything that can reach it on the network.',
      );
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
    });
    // StreamableHTTPServerTransport's onclose/onerror/onmessage setters accept
    // `| undefined` (matching the base Transport class), but the `Transport`
    // interface declares them as plain optional properties. Under
    // exactOptionalPropertyTypes that's a real mismatch upstream in the SDK's
    // own types, not something we can satisfy structurally — same rationale
    // as the elicitInput cast above.
    await this.server.connect(transport as unknown as Parameters<typeof this.server.connect>[0]);

    const httpServer = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');

      if (url.pathname === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
        return;
      }

      if (url.pathname !== '/mcp') {
        res.writeHead(404).end('Not Found');
        return;
      }

      if (token) {
        const header = req.headers.authorization;
        if (header !== `Bearer ${token}`) {
          res
            .writeHead(401, { 'Content-Type': 'application/json' })
            .end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
      }

      transport.handleRequest(req, res).catch((error: unknown) => {
        console.error('[SERVER] Error handling HTTP request:', getErrorMessage(error));
        if (!res.headersSent) {
          res.writeHead(500).end('Internal Server Error');
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, host, resolve);
    });

    this.httpServer = httpServer;
    console.error(`Godot MCP server running on http://${host}:${port}/mcp`);
  }
}

// Create and run the server
const server = new GodotMcpServer();
server.run().catch((error: unknown) => {
  console.error('Failed to run server:', getErrorMessage(error));
  process.exit(1);
});
