@echo off
title DevHub
cd /d "%~dp0"
node scripts\start.mjs %*
pause
