@echo off
set GODOT_MCP_TRANSPORT=http
set GODOT_MCP_HTTP_HOST=0.0.0.0
set GODOT_MCP_HTTP_PORT=8420
set GODOT_MCP_HTTP_TOKEN=b321fb78a6591e8d4116588cb1df93da8c06bf9714764f30af941f122e131a79
set GODOT_PATH=C:/Utils/Godot_v4.5-stable_win64.exe/Godot_v4.5-stable_win64.exe
set GODOT_MCP_DISABLE_ELICITATION=true
cd /d "C:\Users\danka\Projects\Tools\godot-mcp-runtime"
node dist\index.js >> "C:\Users\danka\Projects\Tools\godot-mcp-runtime\server.log" 2>&1
