# Tools

The full MCP tool reference for Godot MCP Runtime. This file always reflects `main`; for older releases, browse the corresponding git tag.

## Project Management

| Tool               | Description                                                                                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `launch_editor`    | Open the Godot editor GUI for a project                                                                                                                                                 |
| `run_project`      | Run a project and inject the MCP bridge. Pass `background: true` to hide the window; pass `bridgePort` (integer 1–65535) to pin the bridge port — auto-selects a free port when omitted |
| `attach_project`   | Inject the MCP bridge for a project you'll launch yourself. Pass `bridgePort` (integer 1–65535) to pin a specific port — auto-selects a free port when omitted                          |
| `detach_project`   | Remove the injected bridge after manual-launch use, leaving the external process alone                                                                                                  |
| `stop_project`     | Stop the running project and remove the bridge (also detaches attached-mode state)                                                                                                      |
| `get_debug_output` | Read stdout/stderr from an MCP-spawned project (unavailable in attached mode)                                                                                                           |
| `list_projects`    | Find Godot projects in a directory                                                                                                                                                      |
| `get_project_info` | Get project metadata and Godot version                                                                                                                                                  |

## Runtime (requires `run_project` or `attach_project` first)

Both `run_project` and `attach_project` wait for the bridge before returning success, so runtime tools are usable immediately after the call returns. `attach_project` waits up to 15 s for the externally launched Godot process to come up. If you (the agent) are launching Godot yourself, kick the launch off in parallel with `attach_project` so the wait absorbs Godot's startup — don't sequentialize. If a human is launching Godot and they don't make it inside the window, retry `attach_project` (`bridge.inject` is idempotent). Both `run_project` and `attach_project` auto-select a free bridge port when `bridgePort` is omitted; pass `bridgePort` to pin a specific port.

| Tool                   | Description                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `take_screenshot`      | Capture a PNG; defaults to a 960x540 inline preview. Use `responseMode: "full"` for pixel-perfect, `"path_only"` for path metadata only  |
| `simulate_input`       | Send batched input: key, mouse_button, mouse_motion, click_element, action, wait. `action` dispatches a real `InputEventAction`           |
| `get_ui_elements`      | Get all visible Control nodes with positions, types, and text                                                                            |
| `run_script`           | Execute arbitrary GDScript at runtime with full SceneTree access                                                                         |
| `step_physics_frames`  | Advance the live physics clock by N frames (default 1, max 3600) before returning                                                        |
| `get_runtime_value`    | Read one property or call one method on a node in the *live* tree — the runtime counterpart to `get_node_properties`                    |

`take_screenshot` defaults to `responseMode: "preview"` — the full PNG is saved to `.mcp/screenshots/` and a 960x540-bounded preview is returned inline. Use `"full"` for pixel-level inspection or `"path_only"` to skip the inline image.

## Scene Editing (headless)

All mutation operations save automatically. Use `save_scene` only for save-as (`newPath`) or to re-canonicalize a `.tscn` file.

| Tool                     | Description                                                          |
| ------------------------ | -------------------------------------------------------------------- |
| `create_scene`           | Create a new scene file                                              |
| `add_node`               | Add a node to an existing scene (supports promoted spatial params)   |
| `load_sprite`            | Set a texture on a Sprite2D, Sprite3D, or TextureRect                |
| `save_scene`             | Re-pack and save the scene, or save-as with `newPath`                |
| `export_mesh_library`    | Export scenes as a MeshLibrary for GridMap                           |
| `batch_scene_operations` | Run multiple add_node/load_sprite/save ops in a single Godot process |

## Node Editing (headless)

All mutation operations save automatically. Property and delete tools take always-array input — pass a single-element array for one-off operations, or many for batched work in one Godot process.

| Tool                  | Description                                                               |
| --------------------- | ------------------------------------------------------------------------- |
| `get_scene_tree`      | Get the full scene tree hierarchy (use `maxDepth: 1` for shallow listing) |
| `get_node_properties` | Read properties from one or more nodes (always-array `nodes`). Per-node `includeGlobal` adds composed global position/rotation/scale; `includeMeshBounds` adds the mesh's local (and, combined with `includeGlobal`, world-space) AABB |
| `set_node_properties` | Set properties on one or more nodes (always-array `updates`). Accepts `{"__type": "NodePath", "value": "..."}` to set `NodePath`/Node-reference exports |
| `attach_script`       | Attach a GDScript to a node                                               |
| `duplicate_node`      | Duplicate a node within the scene                                         |
| `delete_nodes`        | Remove one or more nodes from the scene (always-array `nodePaths`)        |
| `get_node_signals`    | List all signals on a node with their connections                         |
| `connect_signal`      | Connect a signal to a method on another node                              |
| `disconnect_signal`   | Disconnect a signal connection                                            |

## Script Files (no Godot process required)

Plain filesystem operations on `.gd` files — no Godot process is spawned, so these are fast. Edits are not picked up by an already-running `run_project` process until it's restarted.

| Tool              | Description                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `create_script`   | Create a new .gd file with the given source; errors if one already exists                        |
| `update_script`   | Overwrite an existing .gd file's full contents; errors if it doesn't exist                       |
| `edit_script`     | Apply one or more find-and-replace edits matched by exact text, not line numbers; all-or-nothing |
| `rename_script`   | Rename/move a .gd file and rewrite every res:// reference to it across .tscn and .gd files       |
| `read_script`     | Read a .gd file's raw source                                                                     |
| `get_script_info` | Parse a .gd file's extends, class_name, signals, @export vars, and function signatures           |
| `delete_scripts`  | Delete one or more .gd files (always-array `scriptPaths`); warns if a scene still references one |

## Project Config (no Godot process required)

These tools edit `project.godot` directly or read the filesystem. Safe to use even when autoloads are broken.

| Tool                     | Description                                                          |
| ------------------------ | -------------------------------------------------------------------- |
| `list_autoloads`         | List all registered autoloads with paths and singleton status        |
| `add_autoload`           | Register a new autoload                                              |
| `remove_autoload`        | Unregister an autoload by name                                       |
| `update_autoload`        | Modify an existing autoload's path or singleton flag                 |
| `get_project_settings`   | Read settings from `project.godot`, optionally filtered by `section` |
| `get_project_files`      | Get the project file tree with types and extensions                  |
| `search_project`         | Search for a string across project source files                      |
| `get_scene_dependencies` | List all resources a scene depends on                                |

## Class Reflection (headless)

| Tool            | Description                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `get_class_doc` | Reflect a class's parent, methods, properties, signals, and constants via `ClassDB`. `includeInherited` (default `false`) toggles whether inherited members are included |

## Validation: `validate`

Validate before attaching or running. Catches syntax errors and missing resource references before they cause headless crashes or runtime failures. Supports `scriptPath`, `source` (inline GDScript), `scenePath`, or a `targets` array for batch validation.
