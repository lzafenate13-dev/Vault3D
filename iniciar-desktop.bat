@echo off
title Vault3D Desktop
cd /d "%~dp0"
echo Iniciando Vault3D Desktop...
call npm start
if %errorlevel% neq 0 (
  echo.
  echo Ocorreu um erro ao executar o aplicativo.
  pause
)
