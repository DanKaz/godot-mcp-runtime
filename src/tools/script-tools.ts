import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { dirname, join } from 'path';
import type { HandlerResult, OperationParams, ToolDefinition, ToolResponse } from '../mcp.types.js';
import { normalizeParameters } from '../utils/parameter-conversion.js';
import { validateSubPath } from '../utils/path-validation.js';
import { createErrorResponse, getErrorMessage } from '../utils/error-response.js';
import { createStructuredResponse } from '../utils/structured-response.js';
import {
  parseProjectArgs,
  requireArray,
  requireString,
  requireStringArray,
} from '../utils/arg-parsing.js';
import type { Result } from '../utils/result.js';
import { ok, err } from '../utils/result.js';

// --- Tool definitions ---

export const scriptToolDefinitions = [
  {
    name: 'create_script',
    description:
      'Create a new GDScript file with the given source. Creates any missing parent directories. Errors if a file already exists at scriptPath — use update_script to overwrite one. Does not attach the script to a node; use attach_script afterward, and validate to catch syntax errors early. Returns: { success, scriptPath }. Errors if scriptPath is outside the project, does not end in ".gd", or already exists.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to the Godot project directory' },
        scriptPath: {
          type: 'string',
          description:
            'Path for the new .gd file, relative to the project (e.g. "Scripts/enemy.gd")',
        },
        source: { type: 'string', description: 'GDScript source code for the new file' },
      },
      required: ['projectPath', 'scriptPath', 'source'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        scriptPath: { type: 'string' },
      },
    },
  },
  {
    name: 'update_script',
    description:
      'Overwrite the full contents of an existing GDScript file — always a complete replace, never a partial patch. Prefer edit_script for small, targeted changes to a large file. Errors if scriptPath does not exist — use create_script for new files. A project already running via run_project will not see the change until it is restarted. Returns: { success, scriptPath, bytesWritten }. Errors if scriptPath is outside the project or missing.',
    annotations: { idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to the Godot project directory' },
        scriptPath: {
          type: 'string',
          description: 'Path to the existing .gd file, relative to the project',
        },
        source: {
          type: 'string',
          description: 'New GDScript source code — replaces the entire file content',
        },
      },
      required: ['projectPath', 'scriptPath', 'source'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        scriptPath: { type: 'string' },
        bytesWritten: { type: 'number' },
      },
    },
  },
  {
    name: 'edit_script',
    description:
      "Apply one or more exact find-and-replace edits to an existing GDScript file, matched by surrounding text rather than line numbers — avoids line-drift from earlier edits and stays correct through GDScript's significant indentation. Edits apply in order, each against the result of the previous one, and are all-or-nothing: if any oldString is not found, or matches more than once without replaceAll:true, nothing is written. Use read_script first to copy exact current text. Returns: { success, scriptPath, bytesWritten, occurrences[] } (replacements made per edit). Errors name the failing edit's index and reason.",
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to the Godot project directory' },
        scriptPath: {
          type: 'string',
          description: 'Path to the existing .gd file, relative to the project',
        },
        edits: {
          type: 'array',
          description: 'Ordered edits; each applies against the result of the previous edit',
          items: {
            type: 'object',
            properties: {
              oldString: {
                type: 'string',
                description:
                  'Exact text to find, with enough surrounding context to be unique in the file (unless replaceAll is set)',
              },
              newString: { type: 'string', description: 'Replacement text' },
              replaceAll: {
                type: 'boolean',
                description:
                  'Replace every occurrence instead of requiring exactly one match (default: false)',
              },
            },
            required: ['oldString', 'newString'],
          },
        },
      },
      required: ['projectPath', 'scriptPath', 'edits'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        scriptPath: { type: 'string' },
        bytesWritten: { type: 'number' },
        occurrences: { type: 'array', items: { type: 'number' } },
      },
    },
  },
  {
    name: 'rename_script',
    description:
      "Rename or move a GDScript file, rewriting every res:// reference to it across the project's .tscn and .gd files (ext_resource paths, preload/load calls) so nothing breaks silently. Errors if fromPath doesn't exist or toPath already exists — no overwrite. Moves the Godot 4.4+ .uid sidecar file if present. Returns: { success, fromPath, toPath, updatedFiles: [{file, occurrences}], warnings? }. Warns (doesn't rewrite) when the script declares class_name, since global-class references aren't res://-based.",
    annotations: { destructiveHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to the Godot project directory' },
        fromPath: {
          type: 'string',
          description: 'Existing .gd file path, relative to the project',
        },
        toPath: {
          type: 'string',
          description:
            'New .gd file path, relative to the project. Missing parent directories are created.',
        },
      },
      required: ['projectPath', 'fromPath', 'toPath'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        fromPath: { type: 'string' },
        toPath: { type: 'string' },
        updatedFiles: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              file: { type: 'string' },
              occurrences: { type: 'number' },
            },
          },
        },
        warnings: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'delete_scripts',
    description:
      "Delete one or more GDScript files from disk. Always-array: pass a single-element scriptPaths array for one-off deletes. Before removing each file, scans the project's .tscn scenes for references to it — deletion still proceeds, but matching scenes are listed in that entry's warnings so a dangling script reference is never silent. Returns: results[] with one entry per scriptPath (success, error, or warnings). Per-entry error if scriptPath does not exist; other entries still process.",
    annotations: { destructiveHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to the Godot project directory' },
        scriptPaths: {
          type: 'array',
          items: { type: 'string' },
          description: '.gd file paths relative to the project to delete',
        },
      },
      required: ['projectPath', 'scriptPaths'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        results: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              scriptPath: { type: 'string' },
              success: { type: 'boolean' },
              error: { type: 'string' },
              warnings: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
    },
  },
  {
    name: 'read_script',
    description:
      'Read the raw source of a GDScript file. Use before update_script/edit_script to inspect current content, or in place of search_project when the whole file is needed rather than matching lines. Returns: { scriptPath, source }. Errors if scriptPath is outside the project, does not end in ".gd", or does not exist.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to the Godot project directory' },
        scriptPath: {
          type: 'string',
          description: 'Path to the .gd file, relative to the project',
        },
      },
      required: ['projectPath', 'scriptPath'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        scriptPath: { type: 'string' },
        source: { type: 'string' },
      },
    },
  },
  {
    name: 'get_script_info',
    description:
      'Parse a GDScript file into its structural declarations — extends, class_name, signals, @export vars, and function signatures — without opening Godot. Use before attach_script/connect_signal/set_node_properties to get exact signal and method names instead of eyeballing raw source. Best-effort regex parsing of standard single-line declarations; unusual formatting (e.g. a signature split across lines) may be missed. Returns: { scriptPath, extends, className, signals[], exports[], functions[] }. Errors if scriptPath is outside the project, does not end in ".gd", or does not exist.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to the Godot project directory' },
        scriptPath: {
          type: 'string',
          description: 'Path to the .gd file, relative to the project',
        },
      },
      required: ['projectPath', 'scriptPath'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        scriptPath: { type: 'string' },
        extends: { type: ['string', 'null'] },
        className: { type: ['string', 'null'] },
        signals: {
          type: 'array',
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, params: { type: 'string' } },
          },
        },
        exports: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              type: { type: 'string' },
              default: { type: 'string' },
              variant: { type: 'string' },
            },
          },
        },
        functions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              params: { type: 'string' },
              isStatic: { type: 'boolean' },
            },
          },
        },
      },
    },
  },
] as const satisfies readonly ToolDefinition[];

// --- Helpers ---

/**
 * Shape-validate `scriptPath` (relative, inside the project, ends in `.gd`) and
 * optionally assert existence in either direction. Shared by the single-target
 * handlers; `delete_scripts` and `rename_script` validate their path args
 * inline since those have per-item or dual-path semantics that don't fit this
 * single-field shape.
 */
function parseScriptArgs(
  projectPath: string,
  args: OperationParams,
  opts?: { mustExist?: boolean; mustNotExist?: boolean },
): Result<{ scriptPath: string; fullPath: string }, ToolResponse> {
  const raw = requireString(args, 'scriptPath');
  if (!raw.ok) return raw;
  if (!validateSubPath(projectPath, raw.value) || !raw.value.toLowerCase().endsWith('.gd')) {
    return err(
      createErrorResponse('Invalid scriptPath', [
        'Provide a relative path ending in ".gd" that stays inside the project directory',
      ]),
    );
  }
  const fullPath = join(projectPath, raw.value);
  const exists = existsSync(fullPath);
  if (opts?.mustExist && !exists) {
    return err(
      createErrorResponse(`Script file does not exist: ${raw.value}`, [
        'Use create_script to create a new file',
      ]),
    );
  }
  if (opts?.mustNotExist && exists) {
    return err(
      createErrorResponse(`Script file already exists: ${raw.value}`, [
        'Use update_script to overwrite an existing file',
      ]),
    );
  }
  return ok({ scriptPath: raw.value, fullPath });
}

/**
 * `source` may legitimately be an empty string (a trivial/blank script), so
 * this intentionally does not reuse `requireString`, which rejects `''`.
 */
function requireSource(args: OperationParams): Result<string, ToolResponse> {
  const value = args.source;
  if (typeof value !== 'string') {
    return err(
      createErrorResponse('source is required and must be a string', [
        'Provide the GDScript source as a string (may be empty)',
      ]),
    );
  }
  return ok(value);
}

/**
 * Walk a project directory, invoking `visit` for every file whose name ends
 * with one of `extensions`. Skips hidden (dot-prefixed) entries. Shared by
 * the reference-scan helpers below.
 */
function walkProjectFiles(
  projectPath: string,
  extensions: string[],
  visit: (fullPath: string, relPath: string) => void,
): void {
  const walk = (currentPath: string, relBase: string) => {
    let entries;
    try {
      entries = readdirSync(currentPath, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const childRelPath = relBase ? `${relBase}/${entry.name}` : entry.name;
      const fullPath = join(currentPath, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, childRelPath);
      } else if (
        entry.isFile() &&
        extensions.some((ext) => entry.name.toLowerCase().endsWith(ext))
      ) {
        visit(fullPath, childRelPath);
      }
    }
  };
  walk(projectPath, '');
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === '') return 0;
  let count = 0;
  let idx = haystack.indexOf(needle);
  while (idx !== -1) {
    count++;
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return count;
}

/**
 * Plain substring scan over the project's .tscn files for `res://<scriptPath>`.
 * Powers the non-fatal warning on delete_scripts.
 */
function findReferencingScenes(projectPath: string, scriptPath: string): string[] {
  const needle = `res://${scriptPath}`;
  const found: string[] = [];
  walkProjectFiles(projectPath, ['.tscn'], (fullPath, relPath) => {
    let content: string;
    try {
      content = readFileSync(fullPath, 'utf8');
    } catch {
      return;
    }
    if (content.includes(needle)) found.push(relPath);
  });
  return found;
}

interface RewrittenFile {
  file: string;
  occurrences: number;
}

/**
 * Rewrite every `res://<fromScriptPath>` occurrence to `res://<toScriptPath>`
 * across the project's .tscn and .gd files, in place. Used by rename_script
 * before the file itself is moved, so a self-referencing script (e.g. a
 * preload of its own path) is rewritten while still at its original location.
 */
function rewriteScriptReferences(
  projectPath: string,
  fromScriptPath: string,
  toScriptPath: string,
): RewrittenFile[] {
  const needle = `res://${fromScriptPath}`;
  const replacement = `res://${toScriptPath}`;
  const rewritten: RewrittenFile[] = [];

  walkProjectFiles(projectPath, ['.tscn', '.gd'], (fullPath, relPath) => {
    let content: string;
    try {
      content = readFileSync(fullPath, 'utf8');
    } catch {
      return;
    }
    const occurrences = countOccurrences(content, needle);
    if (occurrences === 0) return;
    writeFileSync(fullPath, content.split(needle).join(replacement), 'utf8');
    rewritten.push({ file: relPath, occurrences });
  });

  return rewritten;
}

// --- GDScript structural parsing (shared by get_script_info and rename_script) ---

const EXTENDS_RE = /^\s*extends\s+("(?:[^"\\]|\\.)*"|[\w.]+)/;
const CLASS_NAME_RE = /^\s*class_name\s+(\w+)/;
const SIGNAL_RE = /^\s*signal\s+(\w+)\s*(?:\(([^)]*)\))?/;
const FUNC_RE = /^\s*(static\s+)?func\s+(\w+)\s*\(([^)]*)\)/;
// Group 3 captures the leading ":" plus type text (up to "="), group 4 the
// leading "=" plus default text (to end of line) — stripped and trimmed in
// the caller. Splitting on "=" first avoids ambiguity between the type
// annotation and the default value when both are present.
const EXPORT_RE = /^\s*@export(_\w+)?(?:\([^)]*\))?\s+var\s+(\w+)\s*(:[^=]+)?(=.+)?$/;

interface ScriptSignalInfo {
  name: string;
  params: string;
}
interface ScriptExportInfo {
  name: string;
  type?: string;
  default?: string;
  variant: string;
}
interface ScriptFunctionInfo {
  name: string;
  params: string;
  isStatic: boolean;
}
interface GdScriptInfo {
  extendsClause: string | null;
  className: string | null;
  signals: ScriptSignalInfo[];
  exports: ScriptExportInfo[];
  functions: ScriptFunctionInfo[];
}

/**
 * Best-effort line-oriented regex parse of a GDScript file's declarations.
 * Not a real GDScript parser — matches the standard single-line forms; a
 * signature or annotation split across lines may be missed. Good enough to
 * save an agent from eyeballing raw source for exact signal/method names.
 */
function parseGdScriptInfo(source: string): GdScriptInfo {
  const info: GdScriptInfo = {
    extendsClause: null,
    className: null,
    signals: [],
    exports: [],
    functions: [],
  };

  for (const line of source.split('\n')) {
    if (info.extendsClause === null) {
      const m = line.match(EXTENDS_RE);
      if (m?.[1]) info.extendsClause = m[1];
    }
    if (info.className === null) {
      const m = line.match(CLASS_NAME_RE);
      if (m?.[1]) info.className = m[1];
    }

    const signalMatch = line.match(SIGNAL_RE);
    if (signalMatch?.[1]) {
      info.signals.push({ name: signalMatch[1], params: (signalMatch[2] ?? '').trim() });
      continue;
    }

    const exportMatch = line.match(EXPORT_RE);
    if (exportMatch?.[2]) {
      const entry: ScriptExportInfo = {
        name: exportMatch[2],
        variant: `export${exportMatch[1] ?? ''}`,
      };
      if (exportMatch[3]) entry.type = exportMatch[3].replace(/^:\s*/, '').trim();
      if (exportMatch[4]) entry.default = exportMatch[4].replace(/^=\s*/, '').trim();
      info.exports.push(entry);
      continue;
    }

    const funcMatch = line.match(FUNC_RE);
    if (funcMatch?.[2]) {
      info.functions.push({
        name: funcMatch[2],
        params: (funcMatch[3] ?? '').trim(),
        isStatic: Boolean(funcMatch[1]),
      });
    }
  }

  return info;
}

// --- Handlers ---

export async function handleCreateScript(args: OperationParams): Promise<HandlerResult> {
  args = normalizeParameters(args);
  const parsed = parseProjectArgs(args);
  if (!parsed.ok) return parsed;

  const scriptArgs = parseScriptArgs(parsed.value.projectPath, args, { mustNotExist: true });
  if (!scriptArgs.ok) return scriptArgs;

  const source = requireSource(args);
  if (!source.ok) return source;

  try {
    mkdirSync(dirname(scriptArgs.value.fullPath), { recursive: true });
    writeFileSync(scriptArgs.value.fullPath, source.value, 'utf8');
    return createStructuredResponse({ success: true, scriptPath: scriptArgs.value.scriptPath });
  } catch (error: unknown) {
    return err(
      createErrorResponse(`Failed to create script: ${getErrorMessage(error)}`, [
        'Check filesystem permissions on the project directory',
      ]),
    );
  }
}

export async function handleUpdateScript(args: OperationParams): Promise<HandlerResult> {
  args = normalizeParameters(args);
  const parsed = parseProjectArgs(args);
  if (!parsed.ok) return parsed;

  const scriptArgs = parseScriptArgs(parsed.value.projectPath, args, { mustExist: true });
  if (!scriptArgs.ok) return scriptArgs;

  const source = requireSource(args);
  if (!source.ok) return source;

  try {
    writeFileSync(scriptArgs.value.fullPath, source.value, 'utf8');
    return createStructuredResponse({
      success: true,
      scriptPath: scriptArgs.value.scriptPath,
      bytesWritten: Buffer.byteLength(source.value, 'utf8'),
    });
  } catch (error: unknown) {
    return err(
      createErrorResponse(`Failed to update script: ${getErrorMessage(error)}`, [
        'Check filesystem permissions on the project directory',
      ]),
    );
  }
}

interface ScriptEditInput {
  oldString: string;
  newString: string;
  replaceAll: boolean;
}

function parseScriptEdits(args: OperationParams): Result<ScriptEditInput[], ToolResponse> {
  const raw = requireArray(args, 'edits');
  if (!raw.ok) return raw;

  const edits: ScriptEditInput[] = [];
  for (let i = 0; i < raw.value.length; i++) {
    const item = raw.value[i];
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      return err(
        createErrorResponse(`edits[${i}] must be an object`, [
          'Provide { oldString, newString, replaceAll? } for each edit',
        ]),
      );
    }
    const { oldString, newString, replaceAll } = item as Record<string, unknown>;
    if (typeof oldString !== 'string' || oldString === '') {
      return err(
        createErrorResponse(`edits[${i}].oldString is required and must be a non-empty string`, [
          'Provide the exact text to find',
        ]),
      );
    }
    if (typeof newString !== 'string') {
      return err(
        createErrorResponse(`edits[${i}].newString is required and must be a string`, [
          'Provide the replacement text (may be empty)',
        ]),
      );
    }
    if (replaceAll !== undefined && typeof replaceAll !== 'boolean') {
      return err(createErrorResponse(`edits[${i}].replaceAll must be a boolean when provided`, []));
    }
    if (oldString === newString) {
      return err(
        createErrorResponse(`edits[${i}]: oldString and newString are identical — no-op edit`, [
          'Remove this edit or change newString',
        ]),
      );
    }
    edits.push({ oldString, newString, replaceAll: replaceAll === true });
  }
  return ok(edits);
}

export async function handleEditScript(args: OperationParams): Promise<HandlerResult> {
  args = normalizeParameters(args);
  const parsed = parseProjectArgs(args);
  if (!parsed.ok) return parsed;

  const scriptArgs = parseScriptArgs(parsed.value.projectPath, args, { mustExist: true });
  if (!scriptArgs.ok) return scriptArgs;

  const edits = parseScriptEdits(args);
  if (!edits.ok) return edits;

  let content: string;
  try {
    content = readFileSync(scriptArgs.value.fullPath, 'utf8');
  } catch (error: unknown) {
    return err(
      createErrorResponse(`Failed to read script: ${getErrorMessage(error)}`, [
        'Check filesystem permissions on the project directory',
      ]),
    );
  }

  const occurrences: number[] = [];
  for (let i = 0; i < edits.value.length; i++) {
    const edit = edits.value[i]!;
    const count = countOccurrences(content, edit.oldString);
    if (count === 0) {
      return err(
        createErrorResponse(`edits[${i}]: oldString not found in ${scriptArgs.value.scriptPath}`, [
          'Use read_script to copy the exact current text',
          'No changes were written — this call is all-or-nothing',
        ]),
      );
    }
    if (count > 1 && !edit.replaceAll) {
      return err(
        createErrorResponse(
          `edits[${i}]: oldString matches ${count} locations in ${scriptArgs.value.scriptPath} — ambiguous`,
          [
            'Include more surrounding context to make oldString unique, or set replaceAll:true',
            'No changes were written — this call is all-or-nothing',
          ],
        ),
      );
    }
    content = content.split(edit.oldString).join(edit.newString);
    occurrences.push(count);
  }

  try {
    writeFileSync(scriptArgs.value.fullPath, content, 'utf8');
    return createStructuredResponse({
      success: true,
      scriptPath: scriptArgs.value.scriptPath,
      bytesWritten: Buffer.byteLength(content, 'utf8'),
      occurrences,
    });
  } catch (error: unknown) {
    return err(
      createErrorResponse(`Failed to write script: ${getErrorMessage(error)}`, [
        'Check filesystem permissions on the project directory',
      ]),
    );
  }
}

export async function handleRenameScript(args: OperationParams): Promise<HandlerResult> {
  args = normalizeParameters(args);
  const parsed = parseProjectArgs(args);
  if (!parsed.ok) return parsed;
  const { projectPath } = parsed.value;

  const fromRaw = requireString(args, 'fromPath');
  if (!fromRaw.ok) return fromRaw;
  if (
    !validateSubPath(projectPath, fromRaw.value) ||
    !fromRaw.value.toLowerCase().endsWith('.gd')
  ) {
    return err(
      createErrorResponse('Invalid fromPath', [
        'Provide a relative path ending in ".gd" that stays inside the project directory',
      ]),
    );
  }
  const fromFullPath = join(projectPath, fromRaw.value);
  if (!existsSync(fromFullPath)) {
    return err(
      createErrorResponse(`Script file does not exist: ${fromRaw.value}`, [
        'Ensure fromPath is correct',
      ]),
    );
  }

  const toRaw = requireString(args, 'toPath');
  if (!toRaw.ok) return toRaw;
  if (!validateSubPath(projectPath, toRaw.value) || !toRaw.value.toLowerCase().endsWith('.gd')) {
    return err(
      createErrorResponse('Invalid toPath', [
        'Provide a relative path ending in ".gd" that stays inside the project directory',
      ]),
    );
  }
  if (fromRaw.value === toRaw.value) {
    return err(
      createErrorResponse('fromPath and toPath are the same', [
        'Provide a different destination path',
      ]),
    );
  }
  const toFullPath = join(projectPath, toRaw.value);
  if (existsSync(toFullPath)) {
    return err(
      createErrorResponse(`A file already exists at toPath: ${toRaw.value}`, [
        'Choose a different destination, or delete_scripts the existing file first',
      ]),
    );
  }

  try {
    const originalSource = readFileSync(fromFullPath, 'utf8');
    const className = parseGdScriptInfo(originalSource).className;

    const updatedFiles = rewriteScriptReferences(projectPath, fromRaw.value, toRaw.value);

    mkdirSync(dirname(toFullPath), { recursive: true });
    renameSync(fromFullPath, toFullPath);

    // Best-effort: carry the Godot 4.4+ UID sidecar along so the declared
    // uid:// identity survives the rename. Godot regenerates it if absent,
    // so a failure here doesn't fail the rename itself.
    const fromUidPath = `${fromFullPath}.uid`;
    const toUidPath = `${toFullPath}.uid`;
    if (existsSync(fromUidPath) && !existsSync(toUidPath)) {
      try {
        renameSync(fromUidPath, toUidPath);
      } catch {
        // non-fatal
      }
    }

    const payload: Record<string, unknown> = {
      success: true,
      fromPath: fromRaw.value,
      toPath: toRaw.value,
      updatedFiles,
    };
    if (className) {
      payload.warnings = [
        `Script declares class_name ${className} — global-class references (e.g. ${className}.new()) are not tracked by this rename, only res:// path references were rewritten. Re-open the project in the editor, or run any headless operation, to let Godot's class cache resync.`,
      ];
    }
    return createStructuredResponse(payload);
  } catch (error: unknown) {
    return err(
      createErrorResponse(`Failed to rename script: ${getErrorMessage(error)}`, [
        'Check filesystem permissions on the project directory',
        'Some references may already have been rewritten before the failure — use search_project to check for a stale res:// path',
      ]),
    );
  }
}

export async function handleReadScript(args: OperationParams): Promise<HandlerResult> {
  args = normalizeParameters(args);
  const parsed = parseProjectArgs(args);
  if (!parsed.ok) return parsed;

  const scriptArgs = parseScriptArgs(parsed.value.projectPath, args, { mustExist: true });
  if (!scriptArgs.ok) return scriptArgs;

  try {
    const source = readFileSync(scriptArgs.value.fullPath, 'utf8');
    return createStructuredResponse({ scriptPath: scriptArgs.value.scriptPath, source });
  } catch (error: unknown) {
    return err(
      createErrorResponse(`Failed to read script: ${getErrorMessage(error)}`, [
        'Check filesystem permissions on the project directory',
      ]),
    );
  }
}

export async function handleGetScriptInfo(args: OperationParams): Promise<HandlerResult> {
  args = normalizeParameters(args);
  const parsed = parseProjectArgs(args);
  if (!parsed.ok) return parsed;

  const scriptArgs = parseScriptArgs(parsed.value.projectPath, args, { mustExist: true });
  if (!scriptArgs.ok) return scriptArgs;

  try {
    const source = readFileSync(scriptArgs.value.fullPath, 'utf8');
    const info = parseGdScriptInfo(source);
    return createStructuredResponse({
      scriptPath: scriptArgs.value.scriptPath,
      extends: info.extendsClause,
      className: info.className,
      signals: info.signals,
      exports: info.exports,
      functions: info.functions,
    });
  } catch (error: unknown) {
    return err(
      createErrorResponse(`Failed to parse script: ${getErrorMessage(error)}`, [
        'Check filesystem permissions on the project directory',
      ]),
    );
  }
}

interface DeleteScriptResult {
  scriptPath: string;
  success: boolean;
  error?: string;
  warnings?: string[];
}

export async function handleDeleteScripts(args: OperationParams): Promise<HandlerResult> {
  args = normalizeParameters(args);
  const parsed = parseProjectArgs(args);
  if (!parsed.ok) return parsed;
  const { projectPath } = parsed.value;

  const rawPaths = requireStringArray(args, 'scriptPaths');
  if (!rawPaths.ok) return rawPaths;

  const results: DeleteScriptResult[] = [];

  for (const scriptPath of rawPaths.value) {
    if (!validateSubPath(projectPath, scriptPath) || !scriptPath.toLowerCase().endsWith('.gd')) {
      results.push({
        scriptPath,
        success: false,
        error: 'Invalid scriptPath: must be a relative ".gd" path inside the project directory',
      });
      continue;
    }

    const fullPath = join(projectPath, scriptPath);
    if (!existsSync(fullPath)) {
      results.push({ scriptPath, success: false, error: 'Script file does not exist' });
      continue;
    }

    const referencingScenes = findReferencingScenes(projectPath, scriptPath);
    try {
      unlinkSync(fullPath);
      const entry: DeleteScriptResult = { scriptPath, success: true };
      if (referencingScenes.length > 0) {
        entry.warnings = referencingScenes.map(
          (scene) => `Scene still references this script: ${scene}`,
        );
      }
      results.push(entry);
    } catch (error: unknown) {
      results.push({ scriptPath, success: false, error: getErrorMessage(error) });
    }
  }

  return createStructuredResponse({ results });
}
