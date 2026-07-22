import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import {
  handleCreateScript,
  handleUpdateScript,
  handleEditScript,
  handleRenameScript,
  handleReadScript,
  handleGetScriptInfo,
  handleDeleteScripts,
} from '../../../src/tools/script-tools.js';
import { hasError, expectErrorMatching, unwrap } from '../../helpers/assertions.js';
import { useTmpDirs } from '../../helpers/tmp.js';

const tmp = useTmpDirs();

// ---------------------------------------------------------------------------
// handleCreateScript
// ---------------------------------------------------------------------------

describe('handleCreateScript', () => {
  it('rejects missing projectPath', async () => {
    const result = await handleCreateScript({ scriptPath: 'player.gd', source: 'extends Node\n' });
    expectErrorMatching(result, /projectPath/i);
  });

  it('rejects projectPath containing ..', async () => {
    const result = await handleCreateScript({
      projectPath: '../evil',
      scriptPath: 'player.gd',
      source: 'extends Node\n',
    });
    expectErrorMatching(result, /invalid project path/i);
  });

  it('rejects scriptPath containing ..', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleCreateScript({
      projectPath,
      scriptPath: '../escape.gd',
      source: 'extends Node\n',
    });
    expectErrorMatching(result, /invalid scriptpath/i);
  });

  it('rejects scriptPath not ending in .gd', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleCreateScript({
      projectPath,
      scriptPath: 'notes.txt',
      source: 'extends Node\n',
    });
    expectErrorMatching(result, /invalid scriptpath/i);
  });

  it('rejects missing source', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleCreateScript({ projectPath, scriptPath: 'player.gd' });
    expectErrorMatching(result, /source/i);
  });

  it('rejects a scriptPath that already exists', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    const result = await handleCreateScript({
      projectPath,
      scriptPath: 'player.gd',
      source: 'extends Node2D\n',
    });
    expectErrorMatching(result, /already exists/i);
  });

  it('creates the file, including missing parent directories', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleCreateScript({
      projectPath,
      scriptPath: 'Scripts/enemies/goblin.gd',
      source: 'extends CharacterBody2D\n',
    });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    expect(env.structuredContent).toEqual({
      success: true,
      scriptPath: 'Scripts/enemies/goblin.gd',
    });

    const fullPath = join(projectPath, 'Scripts/enemies/goblin.gd');
    expect(existsSync(fullPath)).toBe(true);
    expect(readFileSync(fullPath, 'utf8')).toBe('extends CharacterBody2D\n');
  });

  it('accepts an empty source string', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleCreateScript({ projectPath, scriptPath: 'blank.gd', source: '' });
    expect(hasError(result)).toBe(false);
    expect(readFileSync(join(projectPath, 'blank.gd'), 'utf8')).toBe('');
  });
});

// ---------------------------------------------------------------------------
// handleUpdateScript
// ---------------------------------------------------------------------------

describe('handleUpdateScript', () => {
  it('rejects missing projectPath', async () => {
    const result = await handleUpdateScript({ scriptPath: 'player.gd', source: 'extends Node\n' });
    expectErrorMatching(result, /projectPath/i);
  });

  it('rejects a scriptPath that does not exist', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleUpdateScript({
      projectPath,
      scriptPath: 'ghost.gd',
      source: 'extends Node\n',
    });
    expectErrorMatching(result, /does not exist/i);
  });

  it('rejects scriptPath containing ..', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleUpdateScript({
      projectPath,
      scriptPath: '../escape.gd',
      source: 'extends Node\n',
    });
    expectErrorMatching(result, /invalid scriptpath/i);
  });

  it('rejects missing source', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    const result = await handleUpdateScript({ projectPath, scriptPath: 'player.gd' });
    expectErrorMatching(result, /source/i);
  });

  it('overwrites the full file content and reports bytesWritten', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    const newSource = 'extends CharacterBody2D\nfunc _ready(): pass\n';
    const result = await handleUpdateScript({
      projectPath,
      scriptPath: 'player.gd',
      source: newSource,
    });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    expect(env.structuredContent).toEqual({
      success: true,
      scriptPath: 'player.gd',
      bytesWritten: Buffer.byteLength(newSource, 'utf8'),
    });
    expect(readFileSync(join(projectPath, 'player.gd'), 'utf8')).toBe(newSource);
  });
});

// ---------------------------------------------------------------------------
// handleEditScript
// ---------------------------------------------------------------------------

describe('handleEditScript', () => {
  it('rejects missing projectPath', async () => {
    const result = await handleEditScript({
      scriptPath: 'player.gd',
      edits: [{ oldString: 'a', newString: 'b' }],
    });
    expectErrorMatching(result, /projectPath/i);
  });

  it('rejects a scriptPath that does not exist', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleEditScript({
      projectPath,
      scriptPath: 'ghost.gd',
      edits: [{ oldString: 'a', newString: 'b' }],
    });
    expectErrorMatching(result, /does not exist/i);
  });

  it('rejects missing edits', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    const result = await handleEditScript({ projectPath, scriptPath: 'player.gd' });
    expectErrorMatching(result, /edits/i);
  });

  it('rejects an edit whose oldString equals newString', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    const result = await handleEditScript({
      projectPath,
      scriptPath: 'player.gd',
      edits: [{ oldString: 'extends Node', newString: 'extends Node' }],
    });
    expectErrorMatching(result, /identical/i);
  });

  it('rejects an oldString that is not found and writes nothing', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    const result = await handleEditScript({
      projectPath,
      scriptPath: 'player.gd',
      edits: [{ oldString: 'extends Area2D', newString: 'extends Node2D' }],
    });
    expectErrorMatching(result, /not found/i);
    expect(readFileSync(join(projectPath, 'player.gd'), 'utf8')).toBe('extends Node\n');
  });

  it('rejects an ambiguous oldString without replaceAll and writes nothing', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'var x = 1\nvar y = 1\n', 'utf8');
    const result = await handleEditScript({
      projectPath,
      scriptPath: 'player.gd',
      edits: [{ oldString: '= 1', newString: '= 2' }],
    });
    expectErrorMatching(result, /ambiguous/i);
    expect(readFileSync(join(projectPath, 'player.gd'), 'utf8')).toBe('var x = 1\nvar y = 1\n');
  });

  it('applies a single unique edit', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\nfunc _ready(): pass\n', 'utf8');
    const result = await handleEditScript({
      projectPath,
      scriptPath: 'player.gd',
      edits: [{ oldString: 'extends Node', newString: 'extends CharacterBody2D' }],
    });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    expect(env.structuredContent).toMatchObject({
      success: true,
      scriptPath: 'player.gd',
      occurrences: [1],
    });
    expect(readFileSync(join(projectPath, 'player.gd'), 'utf8')).toBe(
      'extends CharacterBody2D\nfunc _ready(): pass\n',
    );
  });

  it('replaces every occurrence when replaceAll is set', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'var x = 1\nvar y = 1\n', 'utf8');
    const result = await handleEditScript({
      projectPath,
      scriptPath: 'player.gd',
      edits: [{ oldString: '= 1', newString: '= 2', replaceAll: true }],
    });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    expect(env.structuredContent).toMatchObject({ occurrences: [2] });
    expect(readFileSync(join(projectPath, 'player.gd'), 'utf8')).toBe('var x = 2\nvar y = 2\n');
  });

  it('applies multiple edits in order, each against the previous result', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    const result = await handleEditScript({
      projectPath,
      scriptPath: 'player.gd',
      edits: [
        { oldString: 'extends Node', newString: 'extends Node2D' },
        { oldString: 'extends Node2D', newString: 'extends CharacterBody2D' },
      ],
    });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    expect(env.structuredContent).toMatchObject({ occurrences: [1, 1] });
    expect(readFileSync(join(projectPath, 'player.gd'), 'utf8')).toBe('extends CharacterBody2D\n');
  });

  it('writes nothing when a later edit in the sequence fails', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    const result = await handleEditScript({
      projectPath,
      scriptPath: 'player.gd',
      edits: [
        { oldString: 'extends Node', newString: 'extends Node2D' },
        { oldString: 'extends Area2D', newString: 'extends CharacterBody2D' },
      ],
    });
    expectErrorMatching(result, /not found/i);
    expect(readFileSync(join(projectPath, 'player.gd'), 'utf8')).toBe('extends Node\n');
  });
});

// ---------------------------------------------------------------------------
// handleRenameScript
// ---------------------------------------------------------------------------

describe('handleRenameScript', () => {
  it('rejects missing projectPath', async () => {
    const result = await handleRenameScript({ fromPath: 'a.gd', toPath: 'b.gd' });
    expectErrorMatching(result, /projectPath/i);
  });

  it('rejects a fromPath that does not exist', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleRenameScript({ projectPath, fromPath: 'ghost.gd', toPath: 'b.gd' });
    expectErrorMatching(result, /does not exist/i);
  });

  it('rejects a toPath that already exists', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'a.gd'), 'extends Node\n', 'utf8');
    writeFileSync(join(projectPath, 'b.gd'), 'extends Node\n', 'utf8');
    const result = await handleRenameScript({ projectPath, fromPath: 'a.gd', toPath: 'b.gd' });
    expectErrorMatching(result, /already exists/i);
  });

  it('rejects identical fromPath and toPath', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'a.gd'), 'extends Node\n', 'utf8');
    const result = await handleRenameScript({ projectPath, fromPath: 'a.gd', toPath: 'a.gd' });
    expectErrorMatching(result, /same/i);
  });

  it('rejects a fromPath or toPath not ending in .gd', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'a.gd'), 'extends Node\n', 'utf8');
    const result = await handleRenameScript({ projectPath, fromPath: 'a.gd', toPath: 'b.txt' });
    expectErrorMatching(result, /invalid toPath/i);
  });

  it('moves the file, creating missing parent directories', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    const result = await handleRenameScript({
      projectPath,
      fromPath: 'player.gd',
      toPath: 'Scripts/entities/player.gd',
    });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    expect(env.structuredContent).toMatchObject({
      success: true,
      fromPath: 'player.gd',
      toPath: 'Scripts/entities/player.gd',
    });
    expect(existsSync(join(projectPath, 'player.gd'))).toBe(false);
    expect(existsSync(join(projectPath, 'Scripts/entities/player.gd'))).toBe(true);
  });

  it('rewrites res:// references in .tscn and .gd files', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    writeFileSync(
      join(projectPath, 'main.tscn'),
      '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://player.gd" id="1"]\n',
      'utf8',
    );
    writeFileSync(
      join(projectPath, 'spawner.gd'),
      'const PlayerScript = preload("res://player.gd")\n',
      'utf8',
    );

    const result = await handleRenameScript({
      projectPath,
      fromPath: 'player.gd',
      toPath: 'Scripts/player.gd',
    });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    const payload = env.structuredContent as {
      updatedFiles: Array<{ file: string; occurrences: number }>;
    };
    expect(payload.updatedFiles).toEqual(
      expect.arrayContaining([
        { file: 'main.tscn', occurrences: 1 },
        { file: 'spawner.gd', occurrences: 1 },
      ]),
    );
    expect(readFileSync(join(projectPath, 'main.tscn'), 'utf8')).toContain(
      'res://Scripts/player.gd',
    );
    expect(readFileSync(join(projectPath, 'spawner.gd'), 'utf8')).toContain(
      'res://Scripts/player.gd',
    );
  });

  it('moves the .uid sidecar file if present', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    writeFileSync(join(projectPath, 'player.gd.uid'), 'uid://abc123\n', 'utf8');

    const result = await handleRenameScript({
      projectPath,
      fromPath: 'player.gd',
      toPath: 'hero.gd',
    });
    expect(hasError(result)).toBe(false);
    expect(existsSync(join(projectPath, 'player.gd.uid'))).toBe(false);
    expect(existsSync(join(projectPath, 'hero.gd.uid'))).toBe(true);
    expect(readFileSync(join(projectPath, 'hero.gd.uid'), 'utf8')).toBe('uid://abc123\n');
  });

  it('warns when the script declares class_name', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'class_name Player\nextends Node\n', 'utf8');

    const result = await handleRenameScript({
      projectPath,
      fromPath: 'player.gd',
      toPath: 'hero.gd',
    });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    const payload = env.structuredContent as { warnings?: string[] };
    expect(payload.warnings?.[0]).toMatch(/class_name Player/);
  });
});

// ---------------------------------------------------------------------------
// handleGetScriptInfo
// ---------------------------------------------------------------------------

describe('handleGetScriptInfo', () => {
  it('rejects missing projectPath', async () => {
    const result = await handleGetScriptInfo({ scriptPath: 'player.gd' });
    expectErrorMatching(result, /projectPath/i);
  });

  it('rejects a scriptPath that does not exist', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleGetScriptInfo({ projectPath, scriptPath: 'ghost.gd' });
    expectErrorMatching(result, /does not exist/i);
  });

  it('parses extends, class_name, signals, exports, and functions', async () => {
    const projectPath = tmp.makeProject();
    const source = [
      'class_name Player',
      'extends CharacterBody2D',
      '',
      'signal died',
      'signal damaged(amount: int, source: Node)',
      '',
      '@export var speed: float = 200.0',
      '@export_range(0, 100) var health = 100',
      '',
      'func _ready():',
      '\tpass',
      '',
      'static func spawn(pos: Vector2) -> Player:',
      '\tpass',
      '',
    ].join('\n');
    writeFileSync(join(projectPath, 'player.gd'), source, 'utf8');

    const result = await handleGetScriptInfo({ projectPath, scriptPath: 'player.gd' });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    expect(env.structuredContent).toEqual({
      scriptPath: 'player.gd',
      extends: 'CharacterBody2D',
      className: 'Player',
      signals: [
        { name: 'died', params: '' },
        { name: 'damaged', params: 'amount: int, source: Node' },
      ],
      exports: [
        { name: 'speed', variant: 'export', type: 'float', default: '200.0' },
        { name: 'health', variant: 'export_range', default: '100' },
      ],
      functions: [
        { name: '_ready', params: '', isStatic: false },
        { name: 'spawn', params: 'pos: Vector2', isStatic: true },
      ],
    });
  });

  it('returns nulls and empty arrays for a script with no declarations', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'blank.gd'), '', 'utf8');
    const result = await handleGetScriptInfo({ projectPath, scriptPath: 'blank.gd' });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    expect(env.structuredContent).toEqual({
      scriptPath: 'blank.gd',
      extends: null,
      className: null,
      signals: [],
      exports: [],
      functions: [],
    });
  });
});

// ---------------------------------------------------------------------------
// handleReadScript
// ---------------------------------------------------------------------------

describe('handleReadScript', () => {
  it('rejects missing projectPath', async () => {
    const result = await handleReadScript({ scriptPath: 'player.gd' });
    expectErrorMatching(result, /projectPath/i);
  });

  it('rejects a scriptPath that does not exist', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleReadScript({ projectPath, scriptPath: 'ghost.gd' });
    expectErrorMatching(result, /does not exist/i);
  });

  it('rejects scriptPath not ending in .gd', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'notes.txt'), 'hello', 'utf8');
    const result = await handleReadScript({ projectPath, scriptPath: 'notes.txt' });
    expectErrorMatching(result, /invalid scriptpath/i);
  });

  it('returns the raw source of an existing script', async () => {
    const projectPath = tmp.makeProject();
    const source = 'extends Node\nfunc _ready(): pass\n';
    writeFileSync(join(projectPath, 'player.gd'), source, 'utf8');
    const result = await handleReadScript({ projectPath, scriptPath: 'player.gd' });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    expect(env.structuredContent).toEqual({ scriptPath: 'player.gd', source });
  });
});

// ---------------------------------------------------------------------------
// handleDeleteScripts
// ---------------------------------------------------------------------------

describe('handleDeleteScripts', () => {
  it('rejects missing projectPath', async () => {
    const result = await handleDeleteScripts({ scriptPaths: ['player.gd'] });
    expectErrorMatching(result, /projectPath/i);
  });

  it('rejects missing scriptPaths', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleDeleteScripts({ projectPath });
    expectErrorMatching(result, /scriptPaths/i);
  });

  it('rejects an empty scriptPaths array', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleDeleteScripts({ projectPath, scriptPaths: [] });
    expectErrorMatching(result, /scriptPaths/i);
  });

  it('reports a per-item error for a path traversal entry without failing the call', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    const result = await handleDeleteScripts({
      projectPath,
      scriptPaths: ['../escape.gd', 'player.gd'],
    });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    const parsed = JSON.parse(env.content[0].text as string) as {
      results: Array<{ scriptPath: string; success: boolean; error?: string }>;
    };
    expect(parsed.results[0]).toMatchObject({ scriptPath: '../escape.gd', success: false });
    expect(parsed.results[1]).toMatchObject({ scriptPath: 'player.gd', success: true });
    expect(existsSync(join(projectPath, 'player.gd'))).toBe(false);
  });

  it('reports a per-item error for a nonexistent file', async () => {
    const projectPath = tmp.makeProject();
    const result = await handleDeleteScripts({ projectPath, scriptPaths: ['ghost.gd'] });
    const env = unwrap(result);
    const parsed = JSON.parse(env.content[0].text as string) as {
      results: Array<{ scriptPath: string; success: boolean; error?: string }>;
    };
    expect(parsed.results[0]).toMatchObject({ scriptPath: 'ghost.gd', success: false });
    expect(parsed.results[0].error).toMatch(/does not exist/i);
  });

  it('deletes the file and warns when a scene still references it', async () => {
    const projectPath = tmp.makeProject();
    writeFileSync(join(projectPath, 'player.gd'), 'extends Node\n', 'utf8');
    writeFileSync(
      join(projectPath, 'main.tscn'),
      '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://player.gd" id="1"]\n',
      'utf8',
    );

    const result = await handleDeleteScripts({ projectPath, scriptPaths: ['player.gd'] });
    expect(hasError(result)).toBe(false);
    const env = unwrap(result);
    const parsed = JSON.parse(env.content[0].text as string) as {
      results: Array<{ scriptPath: string; success: boolean; warnings?: string[] }>;
    };
    expect(parsed.results[0].success).toBe(true);
    expect(parsed.results[0].warnings?.[0]).toMatch(/main\.tscn/);
    expect(existsSync(join(projectPath, 'player.gd'))).toBe(false);
  });

  it('deletes multiple files in one call with no cross-item warnings when unreferenced', async () => {
    const projectPath = tmp.makeProject();
    mkdirSync(join(projectPath, 'Scripts'), { recursive: true });
    writeFileSync(join(projectPath, 'Scripts/a.gd'), 'extends Node\n', 'utf8');
    writeFileSync(join(projectPath, 'Scripts/b.gd'), 'extends Node\n', 'utf8');

    const result = await handleDeleteScripts({
      projectPath,
      scriptPaths: ['Scripts/a.gd', 'Scripts/b.gd'],
    });
    const env = unwrap(result);
    const parsed = JSON.parse(env.content[0].text as string) as {
      results: Array<{ scriptPath: string; success: boolean; warnings?: string[] }>;
    };
    expect(parsed.results).toHaveLength(2);
    expect(parsed.results.every((r) => r.success && !r.warnings)).toBe(true);
    expect(existsSync(join(projectPath, 'Scripts/a.gd'))).toBe(false);
    expect(existsSync(join(projectPath, 'Scripts/b.gd'))).toBe(false);
  });
});
