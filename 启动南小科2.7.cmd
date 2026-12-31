@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || (
  echo Failed to enter repository folder.
  pause
  exit /b 1
)
set "NX_ROOT=%CD%"
set "NX_PORT=18127"
if not "%~1"=="" set "NX_PORT=%~1"
title SUSTech Xiaoke 2.7 - Local Web Studio

if not exist "dist\index.html" (
  echo [INFO] dist\index.html not found. Building frontend first...
  if not exist "node_modules" (
    echo [INFO] Installing npm dependencies...
    call npm.cmd install
    if errorlevel 1 (
      echo [ERROR] npm install failed. Please make sure Node.js is installed.
      pause
      popd
      exit /b 1
    )
  )
  call npm.cmd run build
  if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    popd
    exit /b 1
  )
)

"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; try { Add-Type -LiteralPath ([IO.Path]::Combine($env:NX_ROOT, 'studio', 'NxObs27.cs')) -ReferencedAssemblies System.dll,System.Core.dll,System.Web.Extensions.dll; [NxObs27]::RunOnPort(([IO.Path]::Combine($env:NX_ROOT, 'dist')), $env:NX_CHECK_HEADLESS -ne '1', [int]$env:NX_PORT); exit 0 } catch { [Console]::Error.WriteLine($_.Exception.GetBaseException().Message); exit 1 }"
if errorlevel 1 (
  echo.
  echo Failed to start. Make sure port %NX_PORT% is not already in use.
  pause
  popd
  exit /b 1
)
popd
exit /b 0
