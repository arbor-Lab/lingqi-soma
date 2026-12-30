@echo off
set COMPANIONBOT_CONTROL=D:\AI_Assistant\packaging\test-control
set COMPANIONBOT_ROOT=D:\AI_Assistant
set COMPANIONBOT_PORT=8124
"D:\AI_Assistant\packaging\dist\companionbot-backend.exe" > "D:\AI_Assistant\packaging\sidecar.out.log" 2> "D:\AI_Assistant\packaging\sidecar.err.log"
