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
- Runtime (requires run_project or attach_project): take_screenshot, simulate_input, get_ui_elements, run_script, step_physics_frames, get_runtime_value
- Script files (no Godot process): create_script, update_script, edit_script, rename_script, read_script, get_script_info, delete_scripts
- Project config (no Godot process): list_autoloads, add_autoload, remove_autoload, update_autoload, get_project_files, search_project, get_scene_dependencies, get_project_settings
- Class reflection (headless): get_class_doc
- Validation: validate

Key behaviors:
- All mutation operations (add_node, set_node_properties, delete_nodes, etc.) save the scene automatically. Only use save_scene for save-as (newPath) or re-canonicalization.
- Headless Godot initializes ALL registered autoloads. If any autoload is broken, headless operations will fail. Use list_autoloads / remove_autoload to diagnose.
- run_project verifies bridge readiness before returning success. If it reports degraded status, retry runtime tools after a moment or check get_debug_output.
- attach_project is the fallback path for a manually launched Godot process. It injects the bridge and marks the project active, but it does not spawn Godot or capture stdout/stderr.
- click_element in simulate_input resolves by node path or node name (BFS search), NOT by visible text. Use get_ui_elements to discover valid element identifiers.
- run_script expects GDScript with "extends RefCounted" and "func execute(scene_tree: SceneTree) -> Variant".
- get_node_properties' includeGlobal/includeMeshBounds and get_runtime_value cover most one-off state checks (global transform, mesh AABB, a single live property/method call) without needing a full run_script.
- get_class_doc reflects a class's methods/properties/signals via ClassDB before you rely on them, instead of discovering the surface area empirically through run_script trial and error.
- run_project spawns Godot without -d so runtime errors do not pause execution; the \`breakpoint\` keyword in user code is a no-op (no debugger is attached). SCRIPT ERROR output and GDScript backtraces still appear in stderr.`;

/**
 * Build an elicitor bound to a specific live MCP `Server`. Lives here (not in
 * `utils/mcp-context.ts`) so the SDK coupling stays in the bin entry.
 */
function createElicitor(server: Server): Elicitor {
  return async (request) => {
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
}

class GodotMcpServer {
  private runner: GodotRunner;
  private strictMode: boolean;
  private disableElicitation: boolean;
  private sessionState: McpContext['sessionState'];
  private httpServer: HttpServer | undefined;
  /** Only set in stdio mode, where there's exactly one long-lived Server. */
  private stdioServer: Server | undefined;

  constructor(config?: GodotServerConfig) {
    this.runner = new GodotRunner(config);

    this.strictMode = process.env.GODOT_MCP_STRICT === 'true';
    // Strict mode mandates explicit confirmation, so it overrides the
    // disable-elicitation opt-out: when both are set, strict wins and disableElicitation
    // resolves to false (the startup log surfaces the override).
    this.disableElicitation = process.env.GODOT_MCP_DISABLE_ELICITATION === 'true' && !this.strictMode;
    this.sessionState = { runProjectConfirmed: new Set<string>() };

    if (this.strictMode) {
      console.error('[SERVER] Strict mode enabled (GODOT_MCP_STRICT=true)');
    }
    if (process.env.GODOT_MCP_DISABLE_ELICITATION === 'true' && this.strictMode) {
      console.error(
        '[SERVER] GODOT_MCP_DISABLE_ELICITATION ignored: strict mode requires explicit confirmation',
      );
    } else if (this.disableElicitation) {
      console.error(
        '[SERVER] Elicitation disabled (GODOT_MCP_DISABLE_ELICITATION=true); confirmation prompts auto-accepted',
      );
    }

    process.on('SIGINT', async () => {
      await this.cleanup();
      process.exit(0);
    });

    process.on('SIGTERM', async () => {
      await this.cleanup();
      process.exit(0);
    });
  }

  /**
   * Build a fresh MCP `Server` with tool handlers wired up. The server is
   * cheap to construct — the only state it closes over is `this.runner` and
   * `this.sessionState`, both of which are shared/persistent across calls.
   * Stdio mode calls this once; HTTP mode calls it once per request (see
   * `runHttp`).
   */
  private createServer(): Server {
    const server = new Server(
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

    const ctx: McpContext = {
      elicitor: createElicitor(server),
      strictMode: this.strictMode,
      disableElicitation: this.disableElicitation,
      sessionState: this.sessionState,
    };

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: allToolDefinitions,
    }));

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const toolName = request.params.name;
      const args = request.params.arguments || {};

      console.error(`[SERVER] Handling tool request: ${toolName}`);

      return await dispatchToolCall(this.runner, toolName, args, ctx);
    });

    server.onerror = (error) => console.error('[MCP Error]', error);

    return server;
  }

  private async cleanup() {
    console.error('[SERVER] Cleaning up resources');
    await this.runner.stopProject();
    if (this.stdioServer) {
      await this.stdioServer.close();
    }
    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer!.close(() => resolve()));
    }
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
        this.stdioServer = this.createServer();
        const transport = new StdioServerTransport();
        await this.stdioServer.connect(transport);
        console.error('Godot MCP server running on stdio');
      }
    } catch (error: unknown) {
      console.error('[SERVER] Failed to start:', getErrorMessage(error));
      process.exit(1);
    }
  }

  /**
   * Runs the server over Streamable HTTP instead of stdio. Unlike stdio,
   * this process stays up across many independent client connections over
   * its lifetime (a new Claude Code session, a reconnect after a network
   * blip, etc.), and each one performs its own MCP `initialize` handshake.
   * A `Server`/`StreamableHTTPServerTransport` pair only tolerates one
   * `initialize` for its whole lifetime — a previous version of this method
   * shared a single pair for the entire process, so the second client ever
   * to connect (or the first client reconnecting) failed with "Server
   * already initialized".
   *
   * The fix is the SDK's documented stateless pattern: build a brand new
   * `Server` + transport per HTTP request (`sessionIdGenerator: undefined`),
   * torn down when the response closes. This is safe here because the only
   * state that needs to survive between requests — the running Godot
   * process in `this.runner` and the run_project confirmation set in
   * `this.sessionState` — already lives on this class, not on the MCP
   * `Server` object itself.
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

      const server = this.createServer();
      // No sessionIdGenerator: stateless mode (see runHttp's doc comment).
      // Passing `sessionIdGenerator: undefined` explicitly — as the SDK's own
      // usage example shows — trips exactOptionalPropertyTypes, since the
      // option is typed `?: () => string` without `| undefined`. Omitting the
      // key entirely reads as `undefined` at runtime just the same (the SDK
      // does a plain property read) and satisfies the type checker.
      const transport = new StreamableHTTPServerTransport({});

      res.on('close', () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });

      // StreamableHTTPServerTransport's onclose/onerror/onmessage setters accept
      // `| undefined` (matching the base Transport class), but the `Transport`
      // interface declares them as plain optional properties. Under
      // exactOptionalPropertyTypes that's a real mismatch upstream in the SDK's
      // own types, not something we can satisfy structurally — same rationale
      // as the elicitInput cast above.
      server
        .connect(transport as unknown as Parameters<typeof server.connect>[0])
        .then(() => transport.handleRequest(req, res))
        .catch((error: unknown) => {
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
