#!/usr/bin/env -S godot --headless --script
extends SceneTree

# Debug mode flag
var debug_mode = false

func _init():
	var args = OS.get_cmdline_args()

	# Check for debug flag
	debug_mode = "--debug-godot" in args

	# SceneTree.quit(n) only schedules a quit for end-of-frame in Godot 4.
	# Every quit(1) must be followed by `return` to halt the failing path,
	# otherwise control falls through into success-print + scene save.
	# Find the script argument and determine the positions of operation and params
	var script_index = args.find("--script")
	if script_index == -1:
		log_error("Could not find --script argument")
		quit(1)
		return

	var operation_index = script_index + 2
	var params_index = script_index + 3

	if args.size() <= params_index:
		log_error("Usage: godot --headless --script godot_operations.gd <operation> <json_params>")
		log_error("Not enough command-line arguments provided.")
		quit(1)
		return

	log_debug("All arguments: " + str(args))

	var operation = args[operation_index]
	var params_json = args[params_index]

	log_info("Operation: " + operation)
	log_debug("Params JSON: " + params_json)

	var json = JSON.new()
	var error = json.parse(params_json)
	var params = null

	if error == OK:
		params = json.get_data()
	else:
		log_error("Failed to parse JSON parameters: " + params_json)
		log_error("JSON Error: " + json.get_error_message() + " at line " + str(json.get_error_line()))
		quit(1)
		return

	if not params:
		log_error("Failed to parse JSON parameters: " + params_json)
		quit(1)
		return

	log_info("Executing operation: " + operation)

	match operation:
		# Original operations
		"create_scene":
			create_scene(params)
		"add_node":
			add_node(params)
		"instance_scene":
			instance_scene(params)
		"load_sprite":
			load_sprite(params)
		"export_mesh_library":
			export_mesh_library(params)
		"save_scene":
			save_scene(params)
		# Node operations (always-array)
		"delete_nodes":
			delete_nodes(params)
		"set_node_properties":
			set_node_properties(params)
		"get_node_properties":
			get_node_properties(params)
		"get_scene_tree":
			get_scene_tree(params)
		"attach_script":
			attach_script(params)
		"duplicate_node":
			duplicate_node(params)
		"get_node_signals":
			get_node_signals(params)
		"connect_signal":
			connect_signal(params)
		"disconnect_signal":
			disconnect_signal(params)
		"validate_resource":
			validate_resource(params)
		"get_class_doc":
			get_class_doc(params)
		# Batch operations
		"validate_batch":
			validate_batch(params)
		"batch_scene_operations":
			batch_scene_operations(params)
		_:
			log_error("Unknown operation: " + operation)
			quit(1)
			return

	quit()
	return

# Logging functions
func log_debug(message):
	if debug_mode:
		print("[DEBUG] " + message)

func log_info(message):
	printerr("[INFO] " + message)

func log_error(message):
	printerr("[ERROR] " + message)

# Get a script by name or path
func get_script_by_name(name_of_class):
	if debug_mode:
		printerr("Attempting to get script for class: " + name_of_class)

	if ResourceLoader.exists(name_of_class, "Script"):
		if debug_mode:
			printerr("Resource exists, loading directly: " + name_of_class)
		var script = load(name_of_class) as Script
		if script:
			if debug_mode:
				printerr("Successfully loaded script from path")
			return script
		else:
			printerr("Failed to load script from path: " + name_of_class)
	elif debug_mode:
		printerr("Resource not found, checking global class registry")

	var global_classes = ProjectSettings.get_global_class_list()
	if debug_mode:
		printerr("Searching through " + str(global_classes.size()) + " global classes")

	for global_class in global_classes:
		var found_name_of_class = global_class["class"]
		var found_path = global_class["path"]

		if found_name_of_class == name_of_class:
			if debug_mode:
				printerr("Found matching class in registry: " + found_name_of_class + " at path: " + found_path)
			var script = load(found_path) as Script
			if script:
				if debug_mode:
					printerr("Successfully loaded script from registry")
				return script
			else:
				printerr("Failed to load script from registry path: " + found_path)
				break

	printerr("Could not find script for class: " + name_of_class)
	return null

# Instantiate a class by name
func instantiate_class(name_of_class):
	if name_of_class.is_empty():
		printerr("Cannot instantiate class: name is empty")
		return null

	var result = null
	if debug_mode:
		printerr("Attempting to instantiate class: " + name_of_class)

	if ClassDB.class_exists(name_of_class):
		if debug_mode:
			printerr("Class exists in ClassDB, using ClassDB.instantiate()")
		if ClassDB.can_instantiate(name_of_class):
			result = ClassDB.instantiate(name_of_class)
			if result == null:
				printerr("ClassDB.instantiate() returned null for class: " + name_of_class)
		else:
			printerr("Class exists but cannot be instantiated: " + name_of_class)
	else:
		if debug_mode:
			printerr("Class not found in ClassDB, trying to get script")
		var script = get_script_by_name(name_of_class)
		if script is GDScript:
			if debug_mode:
				printerr("Found GDScript, creating instance")
			result = script.new()
		else:
			printerr("Failed to get script for class: " + name_of_class)
			return null

	if result == null:
		printerr("Failed to instantiate class: " + name_of_class)
	elif debug_mode:
		printerr("Successfully instantiated class: " + name_of_class + " of type: " + result.get_class())

	return result

# Helper to normalize scene path
func normalize_scene_path(scene_path: String) -> String:
	if not scene_path.begins_with("res://"):
		return "res://" + scene_path
	return scene_path

# Helper to load and instantiate a scene
func load_scene_instance(scene_path: String):
	var full_path = normalize_scene_path(scene_path)
	log_debug("Loading scene from: " + full_path)

	if not FileAccess.file_exists(full_path):
		log_error("Scene file does not exist: " + full_path)
		return null

	var scene = load(full_path)
	if not scene:
		log_error("Failed to load scene: " + full_path)
		return null

	var instance = scene.instantiate()
	if not instance:
		log_error("Failed to instantiate scene: " + full_path)
		return null

	return instance

# Helper to find a node by path. Accepts "root", ".", "" (all → scene_root),
# the actual scene root's name (e.g. "Main"), or a path with either as the first
# segment (e.g. "root/Button" or "Main/Button"). Bare paths ("Button") resolve
# normally via get_node_or_null.
func find_node_by_path(scene_root: Node, node_path: String) -> Node:
	if node_path == "" or node_path == "." or node_path == "root":
		return scene_root
	if node_path == String(scene_root.name):
		return scene_root

	var path = node_path
	var first_slash = path.find("/")
	if first_slash != -1:
		var first_segment = path.substr(0, first_slash)
		if first_segment == "root" or first_segment == String(scene_root.name):
			path = path.substr(first_slash + 1)

	if path.is_empty():
		return scene_root

	return scene_root.get_node_or_null(path)

# Helper to save a scene
func save_scene_to_path(scene_root: Node, save_path: String) -> bool:
	var full_path = normalize_scene_path(save_path)

	var packed_scene = PackedScene.new()
	var result = packed_scene.pack(scene_root)

	if result != OK:
		log_error("Failed to pack scene: " + str(result))
		return false

	var save_error = ResourceSaver.save(packed_scene, full_path)
	if save_error != OK:
		log_error("Failed to save scene: " + str(save_error))
		return false

	return true

# Ensure the parent directory of a res:// path exists, creating it recursively
# if needed. Returns true on success or when the directory already exists.
func _ensure_res_dir(full_res_path: String) -> bool:
	var dir_path = full_res_path.get_base_dir()
	if dir_path == "res://" or dir_path.is_empty():
		return true
	var dir = DirAccess.open("res://")
	if not dir:
		return false
	var relative_dir = dir_path.substr(6) if dir_path.begins_with("res://") else dir_path
	if relative_dir.is_empty() or dir.dir_exists(relative_dir):
		return true
	return dir.make_dir_recursive(relative_dir) == OK

# Create a new scene with a specified root node type
func create_scene(params):
	printerr("Creating scene: " + params.scene_path)

	var full_scene_path = normalize_scene_path(params.scene_path)
	log_debug("Scene path: " + full_scene_path)

	var root_node_type = "Node2D"
	if params.has("root_node_type"):
		root_node_type = params.root_node_type
	log_debug("Root node type: " + root_node_type)

	var scene_root = instantiate_class(root_node_type)
	if not scene_root:
		log_error("Failed to instantiate node of type: " + root_node_type)
		quit(1)
		return

	scene_root.name = "root"
	scene_root.owner = scene_root

	if not _ensure_res_dir(full_scene_path):
		log_error("Failed to create directory for scene: " + full_scene_path)
		quit(1)
		return

	if save_scene_to_path(scene_root, full_scene_path):
		print(JSON.stringify({"success": true, "scenePath": params.scene_path}))
	else:
		log_error("Failed to create scene: " + params.scene_path)
		quit(1)
		return

# Add a node to an existing scene
# Apply an add_node mutation without saving. Shared by standalone add_node
# and batch_scene_operations so both paths validate identically.
# Returns {"ok": bool, "error": String}; error is empty on success.
func _apply_add_node(scene_root: Node, op: Dictionary) -> Dictionary:
	var parent_path = "root"
	if op.has("parent_node_path"):
		parent_path = op.parent_node_path
	var parent = find_node_by_path(scene_root, parent_path)
	if not parent:
		return {"ok": false, "error": "Parent node not found: " + parent_path}
	if not op.has("node_type") or op.node_type == "":
		return {"ok": false, "error": "node_type is required for add_node"}
	if not op.has("node_name") or op.node_name == "":
		return {"ok": false, "error": "node_name is required for add_node"}
	var new_node = instantiate_class(op.node_type)
	if not new_node:
		return {"ok": false, "error": "Failed to instantiate node of type: " + op.node_type}
	new_node.name = op.node_name
	# Parent before applying properties (not after, as before) so a NodePath
	# property value can resolve siblings/ancestors outside new_node's own
	# (empty, at this point) subtree — see _coerce_property_value.
	parent.add_child(new_node)
	new_node.owner = scene_root
	if op.has("properties"):
		for property in op.properties:
			var real_property = _resolve_property_name(property)
			new_node.set(real_property, _coerce_property_value(op.properties[property], new_node, real_property))
	return {"ok": true, "error": ""}

# Apply an instance_scene mutation without saving. Shared by standalone instance_scene
# and batch_scene_operations so both paths validate identically.
# Returns {"ok": bool, "error": String}; error is empty on success.
func _apply_instance_scene(scene_root: Node, op: Dictionary) -> Dictionary:
	var parent_path = "root"
	if op.has("parent_node_path"):
		parent_path = op.parent_node_path
	var parent = find_node_by_path(scene_root, parent_path)
	if not parent:
		return {"ok": false, "error": "Parent node not found: " + parent_path}
	if not op.has("child_scene_path") or op.child_scene_path == "":
		return {"ok": false, "error": "child_scene_path is required for instance_scene"}
	if not op.has("node_name") or op.node_name == "":
		return {"ok": false, "error": "node_name is required for instance_scene"}
	var child_full_path = normalize_scene_path(op.child_scene_path)
	if not FileAccess.file_exists(child_full_path):
		return {"ok": false, "error": "Scene file does not exist: " + child_full_path}
	var packed = load(child_full_path)
	if not packed or not (packed is PackedScene):
		return {"ok": false, "error": "Failed to load scene as PackedScene: " + child_full_path}
	var instance = packed.instantiate()
	if not instance:
		return {"ok": false, "error": "Failed to instantiate scene: " + child_full_path}
	instance.name = op.node_name
	# Parent before applying properties (matches _apply_add_node) so a NodePath property
	# value can resolve siblings/ancestors outside the instance's own (already-built) subtree.
	parent.add_child(instance)
	# Only the instance root gets an owner assignment here — its internal children keep
	# whatever ownership instantiate() already gave them. That's precisely what makes
	# save_scene_to_path()/pack() serialize this as instance=ExtResource(...) instead of
	# flattening the sub-scene's contents (see the duplicate_node fix above for what goes
	# wrong when something reassigns owner on a nested instance's internals).
	instance.owner = scene_root
	if op.has("properties"):
		for property in op.properties:
			var real_property = _resolve_property_name(property)
			instance.set(real_property, _coerce_property_value(op.properties[property], instance, real_property))
	return {"ok": true, "error": ""}

# Instance an existing scene as a new child node in another scene
func instance_scene(params):
	printerr("Instancing scene into: " + params.scene_path)

	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		quit(1)
		return

	var result = _apply_instance_scene(scene_root, params)
	if not result.ok:
		log_error(result.error)
		quit(1)
		return

	if save_scene_to_path(scene_root, params.scene_path):
		print("Scene '" + params.child_scene_path + "' instanced as '" + params.node_name + "' successfully")
	else:
		log_error("Failed to save scene after instancing scene")
		quit(1)
		return

# Apply a load_sprite mutation without saving. Shared by standalone load_sprite
# and batch_scene_operations.
func _apply_load_sprite(scene_root: Node, op: Dictionary) -> Dictionary:
	if not op.has("node_path") or op.node_path == "":
		return {"ok": false, "error": "node_path is required for load_sprite"}
	if not op.has("texture_path") or op.texture_path == "":
		return {"ok": false, "error": "texture_path is required for load_sprite"}
	var sprite_node = find_node_by_path(scene_root, op.node_path)
	if not sprite_node:
		return {"ok": false, "error": "Node not found: " + op.node_path}
	if not (sprite_node is Sprite2D or sprite_node is Sprite3D or sprite_node is TextureRect):
		return {"ok": false, "error": "Node is not a sprite-compatible type: " + sprite_node.get_class()}
	var full_texture_path = normalize_scene_path(op.texture_path)
	var texture = load(full_texture_path)
	if not texture:
		return {"ok": false, "error": "Failed to load texture: " + full_texture_path}
	if not (texture is Texture2D):
		return {"ok": false, "error": "Loaded resource is not a Texture2D: " + full_texture_path}
	# A texture without a resource_path is a runtime-only object — PackedScene.pack()
	# cannot serialize it, so the assignment would silently vanish on save.
	if texture.resource_path == "":
		return {"ok": false, "error": "Texture has no resource_path — likely not imported. Open project in Godot editor once, or run 'godot --headless --editor --quit' to import assets."}
	sprite_node.texture = texture
	return {"ok": true, "error": ""}

func add_node(params):
	printerr("Adding node to scene: " + params.scene_path)

	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		quit(1)
		return

	var result = _apply_add_node(scene_root, params)
	if not result.ok:
		log_error(result.error)
		quit(1)
		return

	if save_scene_to_path(scene_root, params.scene_path):
		print("Node '" + params.node_name + "' of type '" + params.node_type + "' added successfully")
	else:
		log_error("Failed to save scene after adding node")
		quit(1)
		return

# Load a sprite into a Sprite2D node
func load_sprite(params):
	printerr("Loading sprite into scene: " + params.scene_path)

	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		quit(1)
		return

	var result = _apply_load_sprite(scene_root, params)
	if not result.ok:
		log_error(result.error)
		quit(1)
		return

	if save_scene_to_path(scene_root, params.scene_path):
		print("Sprite loaded successfully with texture: " + params.texture_path)
	else:
		log_error("Failed to save scene after loading sprite")
		quit(1)
		return

# Export a scene as a MeshLibrary resource
func export_mesh_library(params):
	printerr("Exporting MeshLibrary from scene: " + params.scene_path)

	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		quit(1)
		return

	var mesh_library = MeshLibrary.new()

	var mesh_item_names = params.mesh_item_names if params.has("mesh_item_names") else []
	var use_specific_items = mesh_item_names.size() > 0

	var item_id = 0

	for child in scene_root.get_children():
		if use_specific_items and not (child.name in mesh_item_names):
			continue

		var mesh_instance = null
		if child is MeshInstance3D:
			mesh_instance = child
		else:
			for descendant in child.get_children():
				if descendant is MeshInstance3D:
					mesh_instance = descendant
					break

		if mesh_instance and mesh_instance.mesh:
			mesh_library.create_item(item_id)
			mesh_library.set_item_name(item_id, child.name)
			mesh_library.set_item_mesh(item_id, mesh_instance.mesh)

			for collision_child in child.get_children():
				if collision_child is CollisionShape3D and collision_child.shape:
					mesh_library.set_item_shapes(item_id, [collision_child.shape])
					break

			mesh_library.set_item_preview(item_id, mesh_instance.mesh)

			item_id += 1

	if item_id > 0:
		var full_output_path = normalize_scene_path(params.output_path)

		if not _ensure_res_dir(full_output_path):
			log_error("Failed to create directory for MeshLibrary: " + full_output_path)
			quit(1)
			return

		var error = ResourceSaver.save(mesh_library, full_output_path)
		if error == OK:
			print("MeshLibrary exported successfully with " + str(item_id) + " items to: " + params.output_path)
		else:
			log_error("Failed to save MeshLibrary: " + str(error))
			quit(1)
			return
	else:
		log_error("No valid meshes found in the scene")
		quit(1)
		return

# Save changes to a scene file
func save_scene(params):
	printerr("Saving scene: " + params.scene_path)

	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		quit(1)
		return

	var save_path = params.new_path if params.has("new_path") else params.scene_path

	if save_scene_to_path(scene_root, save_path):
		print("Scene saved successfully to: " + save_path)
	else:
		log_error("Failed to save scene")
		quit(1)
		return

# ============================================
# NODE OPERATIONS
# ============================================

# Delete one or more nodes from a scene (saves once)
func delete_nodes(params):
	printerr("Deleting nodes from scene: " + params.scene_path)

	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		quit(1)
		return

	var node_paths: Array = params.node_paths
	var results: Array = []
	var any_deleted := false

	for node_path in node_paths:
		var entry = {"nodePath": node_path}
		var node = find_node_by_path(scene_root, node_path)
		if not node:
			entry["error"] = "Node not found: " + node_path
		elif node == scene_root:
			entry["error"] = "Cannot delete the root node"
		else:
			var parent = node.get_parent()
			parent.remove_child(node)
			node.queue_free()
			entry["success"] = true
			any_deleted = true
		results.append(entry)

	if any_deleted:
		if not save_scene_to_path(scene_root, params.scene_path):
			print(JSON.stringify({"error": "Failed to save scene after deleting nodes", "results": results}))
			return

	print(JSON.stringify({"results": results}))

# Update one or more node properties in a single headless process (saves once)
func set_node_properties(params: Dictionary) -> void:
	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		print(JSON.stringify({"error": "Failed to load scene: " + params.scene_path, "results": []}))
		return

	var abort_on_error = params.get("abort_on_error", false)
	var results: Array = []
	var any_set := false

	for update in params.updates:
		var result = {"nodePath": update.node_path, "property": update.property}
		var node = find_node_by_path(scene_root, update.node_path)
		if node == null:
			result["error"] = "Node not found: " + update.node_path
		elif not (update.property in node):
			result["error"] = "Property '%s' does not exist on node of type '%s'" % [update.property, node.get_class()]
		else:
			node.set(update.property, _coerce_property_value(update.value, node, update.property))
			result["success"] = true
			any_set = true
		results.append(result)
		if abort_on_error and result.has("error"):
			break

	if any_set:
		if not save_scene_to_path(scene_root, params.scene_path):
			print(JSON.stringify({"error": "Failed to save scene after updates", "results": results}))
			return

	print(JSON.stringify({"results": results}))

# Get properties from one or more nodes in a single headless process (loads scene once)
func get_node_properties(params: Dictionary) -> void:
	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		print(JSON.stringify({"error": "Failed to load scene: " + params.scene_path, "results": []}))
		return

	var results: Array = []
	# Class-name → default-instance cache. Reused across all nodes in this call
	# so we don't instantiate a fresh default per node when changed_only is true.
	var defaults_cache: Dictionary = {}

	for node_spec in params.nodes:
		var node_path = node_spec.get("node_path", "")
		var changed_only = node_spec.get("changed_only", false)
		var include_global = node_spec.get("include_global", false)
		var include_mesh_bounds = node_spec.get("include_mesh_bounds", false)
		var node = find_node_by_path(scene_root, node_path)
		if node == null:
			results.append({"nodePath": node_path, "error": "Node not found"})
		else:
			var props = _collect_node_properties(node, changed_only, defaults_cache)
			var entry = {"nodePath": node_path, "nodeType": node.get_class(), "properties": props}
			if include_global:
				var global_info = _collect_global_transform(node)
				if global_info != null:
					entry["global"] = global_info
			if include_mesh_bounds:
				var bounds_info = _collect_mesh_bounds(node, include_global)
				if bounds_info != null:
					entry["meshBounds"] = bounds_info
			results.append(entry)

	# Free cached default instances; they were created via instantiate_class.
	for klass in defaults_cache:
		var inst = defaults_cache[klass]
		if inst:
			inst.free()

	print(JSON.stringify({"results": results}))

# Reports a Node3D/Node2D's global transform, computed via _compute_global_transform_*
# below rather than the built-in global_transform/global_position family (see
# that function's comment for why). Returns null for non-spatial node types
# (Node, Control, etc.), which have no global transform to report.
#
# This exists because local per-node scale/rotation (what the rest of
# get_node_properties already returns) doesn't tell you the *effective*
# transform after compounding through the parent chain — the actual thing
# that determines how something renders. A child scaled 1x under a parent
# scaled 3x renders at 3x; reading only the child's own properties looks
# identical to that same child under an unscaled parent.
func _collect_global_transform(node: Node):
	if node is Node3D:
		var gt := _compute_global_transform_3d(node)
		var euler := gt.basis.get_euler()
		var scale := gt.basis.get_scale()
		return {
			"position": {"x": gt.origin.x, "y": gt.origin.y, "z": gt.origin.z},
			"rotation": {"x": euler.x, "y": euler.y, "z": euler.z},
			"scale": {"x": scale.x, "y": scale.y, "z": scale.z},
		}
	elif node is Node2D:
		var gt2 := _compute_global_transform_2d(node)
		return {
			"position": {"x": gt2.origin.x, "y": gt2.origin.y},
			"rotation": gt2.get_rotation(),
			"scale": {"x": gt2.get_scale().x, "y": gt2.get_scale().y},
		}
	return null

# Node3D.global_transform (and Node2D's global_position/global_rotation/global_scale)
# only compute correctly once a node has actually entered a live SceneTree — the
# lazy cache behind them is never populated for a scene that's merely
# instantiate()'d, which is exactly what load_scene_instance() does for every
# headless op. Confirmed empirically: a query against a real scene returned
# global == identity for a node with a very much non-identity local transform.
# Node.get_parent() and Node3D/Node2D's own local `transform` ARE valid with no
# tree membership at all, so compose the chain by hand instead of trusting the
# built-in global_transform/global_position family here.
func _compute_global_transform_3d(node: Node3D) -> Transform3D:
	var xform: Transform3D = node.transform
	var current: Node = node.get_parent()
	while current != null:
		if current is Node3D:
			xform = (current as Node3D).transform * xform
		current = current.get_parent()
	return xform

func _compute_global_transform_2d(node: Node2D) -> Transform2D:
	var xform: Transform2D = node.transform
	var current: Node = node.get_parent()
	while current != null:
		if current is Node2D:
			xform = (current as Node2D).transform * xform
		current = current.get_parent()
	return xform

# Returns a MeshInstance3D's mesh AABB in local (unscaled geometry) space and,
# when include_global is set, that same AABB carried through the node's global
# transform. Local answers "how big is the actual mesh data"; global answers
# "how big does it actually render, in world units" — together they're what's
# needed to tell an intentionally-small mesh apart from a scale-hierarchy bug,
# without spinning up run_project + run_script just to call mesh.get_aabb().
# Returns null for non-mesh nodes or a mesh-less MeshInstance3D.
func _collect_mesh_bounds(node: Node, include_global: bool):
	if not (node is MeshInstance3D):
		return null
	var mesh_instance: MeshInstance3D = node
	if mesh_instance.mesh == null:
		return null
	var local_aabb: AABB = mesh_instance.mesh.get_aabb()
	var result = {
		"localAabb": {
			"position": {"x": local_aabb.position.x, "y": local_aabb.position.y, "z": local_aabb.position.z},
			"size": {"x": local_aabb.size.x, "y": local_aabb.size.y, "z": local_aabb.size.z},
		}
	}
	if include_global:
		var global_aabb: AABB = _compute_global_transform_3d(mesh_instance) * local_aabb
		result["globalAabb"] = {
			"position": {"x": global_aabb.position.x, "y": global_aabb.position.y, "z": global_aabb.position.z},
			"size": {"x": global_aabb.size.x, "y": global_aabb.size.y, "z": global_aabb.size.z},
		}
	return result

# Get full hierarchical tree structure of a scene
func get_scene_tree(params):
	printerr("Getting scene tree for: " + params.scene_path)

	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		quit(1)
		return

	var tree_root = scene_root
	if params.has("parent_path") and params.parent_path:
		tree_root = find_node_by_path(scene_root, params.parent_path)
		if not tree_root:
			log_error("Parent node not found: " + str(params.parent_path))
			quit(1)
			return

	var max_depth = -1
	if params.has("max_depth"):
		max_depth = int(params.max_depth)

	var tree = build_tree_recursive(tree_root, "", 0, max_depth)
	print(JSON.stringify(tree))

func build_tree_recursive(node: Node, path: String, depth: int = 0, max_depth: int = -1) -> Dictionary:
	var node_path = path + "/" + node.name if not path.is_empty() else node.name

	var children = []
	if max_depth < 0 or depth < max_depth:
		for child in node.get_children():
			children.append(build_tree_recursive(child, node_path, depth + 1, max_depth))

	var script_path = ""
	var script = node.get_script()
	if script and script.resource_path:
		script_path = script.resource_path

	return {
		"name": node.name,
		"type": node.get_class(),
		"path": node_path,
		"script": script_path,
		"children": children
	}

# Attach or change a script on a node
func attach_script(params):
	printerr("Attaching script to node in scene: " + params.scene_path)

	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		quit(1)
		return

	var node = find_node_by_path(scene_root, params.node_path)
	if not node:
		log_error("Node not found: " + params.node_path)
		quit(1)
		return

	var full_script_path = normalize_scene_path(params.script_path)

	if not FileAccess.file_exists(full_script_path):
		log_error("Script file does not exist: " + full_script_path)
		quit(1)
		return

	var script = load(full_script_path)
	if not script:
		log_error("Failed to load script: " + full_script_path)
		quit(1)
		return

	node.set_script(script)

	if save_scene_to_path(scene_root, params.scene_path):
		print(JSON.stringify({
			"success": true,
			"nodePath": params.node_path,
			"scriptPath": params.script_path
		}))
	else:
		log_error("Failed to save scene after attaching script")
		quit(1)
		return

# ============================================
# SIGNAL AND DUPLICATE OPERATIONS
# ============================================

# Duplicate a node and its children within a scene
func duplicate_node(params):
	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		quit(1)
		return

	var node = find_node_by_path(scene_root, params.node_path)
	if not node:
		log_error("Node not found: " + params.node_path)
		quit(1)
		return
	if node == scene_root:
		log_error("Cannot duplicate the root node")
		quit(1)
		return

	# Default flags (GROUPS|SIGNALS|SCRIPTS = 7) omit DUPLICATE_USE_INSTANTIATION, so a node
	# that's itself the root of an instanced sub-scene gets its whole internal structure
	# flattened into raw copied nodes instead of staying a clean instance=ExtResource(...)
	# reference. Explicitly OR it in so nested tank/prop instances survive duplication intact.
	var duplicate = node.duplicate(
		Node.DUPLICATE_GROUPS | Node.DUPLICATE_SIGNALS | Node.DUPLICATE_SCRIPTS | Node.DUPLICATE_USE_INSTANTIATION
	)
	if params.has("new_name"):
		duplicate.name = params.new_name
	else:
		duplicate.name = node.name + "2"

	var parent = node.get_parent()
	if params.has("target_parent_path"):
		parent = find_node_by_path(scene_root, params.target_parent_path)
		if not parent:
			log_error("Target parent not found: " + params.target_parent_path)
			quit(1)
			return

	parent.add_child(duplicate)
	duplicate.owner = scene_root
	# Parallel BFS over the original and duplicated subtrees (same shape/order, since
	# duplicate() clones structure 1:1): only reown a duplicate descendant whose ORIGINAL
	# counterpart was itself owned by scene_root. A descendant owned by something else is
	# internal to a nested instance that DUPLICATE_USE_INSTANTIATION already preserved above —
	# forcibly reowning it (and recursing into it) is exactly what used to make pack() see two
	# conflicting definitions for the same nested path ("name clashes... from a more nested
	# instance"). Stop recursing at that boundary; its internals are the instance's business.
	var original_queue: Array = node.get_children()
	var duplicate_queue: Array = duplicate.get_children()
	while not duplicate_queue.is_empty():
		var orig_child = original_queue.pop_front()
		var dup_child = duplicate_queue.pop_front()
		if orig_child.owner == scene_root:
			dup_child.owner = scene_root
			original_queue.append_array(orig_child.get_children())
			duplicate_queue.append_array(dup_child.get_children())

	# Compute the new node's scene-relative path: parent path + "/" + duplicate.name.
	# The scene tree isn't attached in headless mode so get_path() is unreliable;
	# derive parent path from the input node_path (or target_parent_path).
	var parent_relative_path: String
	if params.has("target_parent_path"):
		parent_relative_path = params.target_parent_path
	else:
		var last_slash = params.node_path.rfind("/")
		parent_relative_path = params.node_path.substr(0, last_slash) if last_slash > 0 else ""
	var new_path: String
	if parent_relative_path == "":
		new_path = String(duplicate.name)
	else:
		new_path = parent_relative_path + "/" + String(duplicate.name)

	if save_scene_to_path(scene_root, params.scene_path):
		print(JSON.stringify({
			"success": true,
			"originalPath": params.node_path,
			"newPath": new_path
		}))
	else:
		log_error("Failed to save scene after duplicating node")
		quit(1)
		return

# List signals defined on a node and their current connections
func get_node_signals(params):
	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		quit(1)
		return

	var node = find_node_by_path(scene_root, params.node_path)
	if not node:
		log_error("Node not found: " + params.node_path)
		quit(1)
		return

	var signals = []
	for sig in node.get_signal_list():
		var sig_name = sig["name"]
		var connections = []
		for conn in node.get_signal_connection_list(sig_name):
			connections.append({
				"signal": sig_name,
				"target": str(conn["callable"].get_object().get_path()) if conn["callable"].get_object() else "unknown",
				"method": conn["callable"].get_method()
			})
		signals.append({
			"name": sig_name,
			"connections": connections
		})

	print(JSON.stringify({
		"nodePath": params.node_path,
		"nodeType": node.get_class(),
		"signals": signals
	}))

# Connect a signal from one node to a method on another node
func connect_signal(params):
	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		quit(1)
		return

	var source = find_node_by_path(scene_root, params.node_path)
	if not source:
		log_error("Source node not found: " + params.node_path)
		quit(1)
		return

	var target = find_node_by_path(scene_root, params.target_node_path)
	if not target:
		log_error("Target node not found: " + params.target_node_path)
		quit(1)
		return

	if not source.has_signal(params.signal):
		log_error("Signal does not exist: " + params.signal + " on " + source.get_class())
		quit(1)
		return

	if not target.has_method(params.method):
		log_error("Method does not exist: " + params.method + " on " + target.get_class())
		quit(1)
		return

	# CONNECT_PERSIST is required for the connection to be serialized into the
	# packed scene; without it the connection is runtime-only and disappears on save.
	var err = source.connect(params.signal, Callable(target, params.method), CONNECT_PERSIST)
	if err != OK:
		log_error("Failed to connect signal: " + str(err))
		quit(1)
		return

	if save_scene_to_path(scene_root, params.scene_path):
		print("Signal '" + params.signal + "' connected from '" + params.node_path + "' to '" + params.target_node_path + "." + params.method + "'")
	else:
		log_error("Failed to save scene after connecting signal")
		quit(1)
		return

# Disconnect a signal connection between two nodes
func disconnect_signal(params):
	var scene_root = load_scene_instance(params.scene_path)
	if not scene_root:
		quit(1)
		return

	var source = find_node_by_path(scene_root, params.node_path)
	if not source:
		log_error("Source node not found: " + params.node_path)
		quit(1)
		return

	var target = find_node_by_path(scene_root, params.target_node_path)
	if not target:
		log_error("Target node not found: " + params.target_node_path)
		quit(1)
		return

	if not source.is_connected(params.signal, Callable(target, params.method)):
		log_error("Signal connection does not exist")
		quit(1)
		return

	source.disconnect(params.signal, Callable(target, params.method))

	if save_scene_to_path(scene_root, params.scene_path):
		print("Signal '" + params.signal + "' disconnected from '" + params.target_node_path + "." + params.method + "'")
	else:
		log_error("Failed to save scene after disconnecting signal")
		quit(1)
		return

# ============================================
# VALIDATE OPERATION
# ============================================

# Validate a GDScript or scene file by loading it headlessly
func validate_resource(params):
	if not (params.has("script_path") or params.has("scene_path")):
		log_error("validate_resource requires script_path or scene_path")
		quit(1)
		return
	var result = _validate_single(params)
	print(JSON.stringify({"valid": result.valid, "errors": result.errors}))

# ============================================
# CLASS REFLECTION
# ============================================

# Reflect a Godot engine (or project global) class via ClassDB: its parent
# class, methods, properties, signals, and integer constants. Exists to answer
# questions like "does VehicleWheel3D have an is_in_contact() method" directly,
# instead of the only prior option — spinning up run_project and burning a
# couple of run_script round trips of empirical trial-and-error against a live
# instance just to discover an engine class's surface area. Doc *comments*
# (the prose in the editor's Help panel) come from a separate XML doc-data
# source not available outside the editor process, so this returns signatures
# only — still enough to confirm whether a member exists and its shape.
#
# include_inherited defaults to false (this class's own members only) to keep
# responses focused — Node3D's fully inherited surface down through Object is
# hundreds of members. Pass true to see the full flattened list instead; the
# returned `inherits` field names the immediate parent to walk manually either way.
func get_class_doc(params: Dictionary) -> void:
	var class_name_param: String = params.get("class_name", "")
	if class_name_param == "":
		print(JSON.stringify({"error": "class_name is required"}))
		return
	if not ClassDB.class_exists(class_name_param):
		print(JSON.stringify({"error": "Unknown class: " + class_name_param}))
		return

	var include_inherited: bool = params.get("include_inherited", false)
	var no_inheritance := not include_inherited

	var methods: Array = []
	for m in ClassDB.class_get_method_list(class_name_param, no_inheritance):
		var arg_names: Array = []
		for a in m.get("args", []):
			arg_names.append(a.get("name", ""))
		methods.append({
			"name": m.get("name", ""),
			"args": arg_names,
			"returnType": _type_name_from_prop(m.get("return", {})),
		})

	var properties: Array = []
	for p in ClassDB.class_get_property_list(class_name_param, no_inheritance):
		properties.append({
			"name": p.get("name", ""),
			"type": _type_name_from_prop(p),
		})

	var signals: Array = []
	for s in ClassDB.class_get_signal_list(class_name_param, no_inheritance):
		var sig_arg_names: Array = []
		for a in s.get("args", []):
			sig_arg_names.append(a.get("name", ""))
		signals.append({"name": s.get("name", ""), "args": sig_arg_names})

	var constants: Dictionary = {}
	for c in ClassDB.class_get_integer_constant_list(class_name_param, no_inheritance):
		constants[c] = ClassDB.class_get_integer_constant(class_name_param, c)

	print(JSON.stringify({
		"className": class_name_param,
		"inherits": ClassDB.get_parent_class(class_name_param),
		"isInstantiable": ClassDB.can_instantiate(class_name_param),
		"methods": methods,
		"properties": properties,
		"signals": signals,
		"constants": constants,
	}))

# Best-effort Variant type name for a ClassDB property/return-value dict.
func _type_name_from_prop(prop: Dictionary) -> String:
	if prop.has("class_name") and prop.class_name != "":
		return prop.class_name
	if prop.has("type"):
		return type_string(prop.type)
	return "Variant"

# ============================================
# BATCH OPERATIONS
# ============================================

# Helper: coerce a JSON-parsed value to a GDScript type (Vector2, Vector3, Color,
# NodePath/Node-reference). NodePath (and other non-Vector/Color Object-ish types)
# has no natural JSON shape, so it uses an explicit discriminator:
# {"__type": "NodePath", "value": "..."}. This is the one case set_node_properties'
# own docs used to say "use run_script" for — run_script only mutates a live
# instance, though, so it could never actually persist a NodePath/Node-reference
# export (e.g. `@export var target: Node3D`) back into the .tscn file.
#
# `node` and `prop_name` are optional context needed ONLY for the NodePath case:
# a property declared as a Node-reference type (Node3D, etc., i.e. what
# `@export var target: Node3D` compiles to) silently rejects a raw NodePath
# value — Object.set() no-ops when the value's type doesn't match the
# property's declared type, so the assignment never reaches the saved scene at
# all (confirmed empirically: no `target =` line, no `node_paths=` header entry).
# Godot's own scene packer only emits that node_paths header + NodePath literal
# when the property actually HOLDS a live Node found within the same scene
# graph at pack time, so resolve the path to a real node via
# node.get_node_or_null() (ordinary relative Node resolution, which works
# without live SceneTree membership, unlike global_transform — see
# _compute_global_transform_3d) and assign that instead. A property declared
# as NodePath itself (e.g. `@export var target_path: NodePath`, resolved
# manually via get_node() in code) gets the literal path, unchanged.
# Some tool-facing schemas expose a synthetic property name as a caller
# convenience — e.g. "position3d" disambiguates a Vector3 position from
# Node2D's Vector2 "position" at the API level — that isn't a real Godot
# property. set() on an unknown property name silently no-ops instead of
# erroring, so callers of add_node/instance_scene with a "position3d" key
# would see it vanish with no error. Translate before applying.
func _resolve_property_name(prop_name: String) -> String:
	if prop_name == "position3d":
		return "position"
	return prop_name

func _coerce_property_value(value, node: Node = null, prop_name: String = ""):
	if typeof(value) == TYPE_DICTIONARY:
		if value.has("__type") and value.__type == "NodePath" and value.has("value"):
			var path := NodePath(value.value)
			if node != null and prop_name != "":
				for prop in node.get_property_list():
					if prop.name == prop_name and prop.type == TYPE_OBJECT:
						return node.get_node_or_null(path)
			return path
		if value.has("x") and value.has("y"):
			if value.has("z"):
				return Vector3(value.x, value.y, value.z)
			else:
				return Vector2(value.x, value.y)
		elif value.has("r") and value.has("g") and value.has("b"):
			var a = value.a if value.has("a") else 1.0
			return Color(value.r, value.g, value.b, a)
	return value

# Helper: collect node properties into a serializable Dictionary. When
# changed_only is true, compares each property against a default instance of
# the node's class. The defaults_cache dict is keyed by class name so the
# caller can reuse default instances across many nodes (caller is responsible
# for freeing the cache when done).
func _collect_node_properties(node: Node, changed_only: bool, defaults_cache: Dictionary) -> Dictionary:
	var default_node = null
	if changed_only:
		var klass = node.get_class()
		if defaults_cache.has(klass):
			default_node = defaults_cache[klass]
		else:
			default_node = instantiate_class(klass)
			defaults_cache[klass] = default_node

	var properties = {}
	var property_list = node.get_property_list()

	for prop in property_list:
		var prop_name = prop["name"]
		var prop_usage = prop["usage"]

		if prop_usage & PROPERTY_USAGE_STORAGE or prop_usage & PROPERTY_USAGE_EDITOR:
			var value = node.get(prop_name)

			if default_node and default_node.get(prop_name) == value:
				continue

			if value is Vector2:
				properties[prop_name] = {"x": value.x, "y": value.y}
			elif value is Vector3:
				properties[prop_name] = {"x": value.x, "y": value.y, "z": value.z}
			elif value is Color:
				properties[prop_name] = {"r": value.r, "g": value.g, "b": value.b, "a": value.a}
			elif value is Transform2D:
				properties[prop_name] = str(value)
			elif value is Transform3D:
				properties[prop_name] = str(value)
			elif value is Object:
				if value:
					properties[prop_name] = value.get_class()
				else:
					properties[prop_name] = null
			elif typeof(value) in [TYPE_NIL, TYPE_BOOL, TYPE_INT, TYPE_FLOAT, TYPE_STRING, TYPE_ARRAY, TYPE_DICTIONARY]:
				properties[prop_name] = value
			else:
				properties[prop_name] = str(value)

	return properties

# Helper: validate a single target dict (script_path or scene_path)
func _validate_single(target: Dictionary) -> Dictionary:
	if target.has("script_path") and target.script_path != "":
		var path = normalize_scene_path(target.script_path)
		if not FileAccess.file_exists(path):
			return {"valid": false, "errors": [{"message": "File not found: " + path}], "target": target.script_path}
		var resource = load(path)
		# Actual parse errors go to stderr and are parsed by TypeScript
		return {"valid": resource != null, "errors": [], "target": target.script_path}
	elif target.has("scene_path") and target.scene_path != "":
		var path = normalize_scene_path(target.scene_path)
		if not FileAccess.file_exists(path):
			return {"valid": false, "errors": [{"message": "File not found: " + path}], "target": target.scene_path}
		var scene = load(path)
		return {"valid": scene != null, "errors": [], "target": target.scene_path}
	else:
		return {"valid": false, "errors": [{"message": "No valid target: provide script_path or scene_path"}], "target": ""}

# Validate multiple scripts/scenes in a single headless process
func validate_batch(params: Dictionary) -> void:
	var results: Array = []
	for target in params.targets:
		results.append(_validate_single(target))
	print(JSON.stringify({"results": results}))

# Execute multiple scene operations in a single headless process
# Scenes are loaded once and cached in memory; mutations accumulate until a save op
func batch_scene_operations(params: Dictionary) -> void:
	var abort_on_error = params.get("abort_on_error", false)
	var results: Array = []
	var scene_cache: Dictionary = {}

	for op in params.operations:
		var op_name = op.get("operation", "")
		var scene_path = op.get("scene_path", "")
		var result = {"operation": op_name, "scenePath": scene_path}

		if scene_path != "" and scene_path not in scene_cache:
			var scene_root = load_scene_instance(scene_path)
			if scene_root:
				scene_cache[scene_path] = scene_root
			else:
				result["error"] = "Failed to load scene: " + scene_path
				results.append(result)
				if abort_on_error:
					break
				continue

		var scene_root = scene_cache.get(scene_path, null) if scene_path != "" else null

		match op_name:
			"add_node":
				if scene_root == null:
					result["error"] = "scene_path required for add_node"
				else:
					var apply_result = _apply_add_node(scene_root, op)
					if not apply_result.ok:
						result["error"] = apply_result.error
					else:
						result["success"] = true
			"instance_scene":
				if scene_root == null:
					result["error"] = "scene_path required for instance_scene"
				else:
					var apply_result = _apply_instance_scene(scene_root, op)
					if not apply_result.ok:
						result["error"] = apply_result.error
					else:
						result["success"] = true
			"load_sprite":
				if scene_root == null:
					result["error"] = "scene_path required for load_sprite"
				else:
					var apply_result = _apply_load_sprite(scene_root, op)
					if not apply_result.ok:
						result["error"] = apply_result.error
					else:
						result["success"] = true
			"save":
				if scene_root == null:
					result["error"] = "scene_path required for save"
				else:
					var new_path = op.get("new_path", scene_path)
					if save_scene_to_path(scene_root, new_path):
						result["success"] = true
						# Only evict on normal save; save-as leaves the mutated scene in
						# cache so subsequent ops on scene_path still see accumulated mutations.
						if new_path == scene_path:
							scene_cache.erase(scene_path)
					else:
						result["error"] = "Failed to save scene: " + scene_path
			_:
				result["error"] = "Unknown batch operation: " + op_name

		results.append(result)
		if abort_on_error and result.has("error"):
			break

	# Auto-save any scenes that were mutated but not explicitly saved
	for scene_path in scene_cache:
		save_scene_to_path(scene_cache[scene_path], scene_path)

	print(JSON.stringify({"results": results}))
