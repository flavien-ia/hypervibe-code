# Hypervibe - Setup CLIs (Windows)
# Generates a bat file and launches it in an interactive CMD window.
# Sequential: install + login per CLI, skips already installed/connected.
# Tracks per-CLI status and displays a dynamic report at the end so that
# if the user cancels a login or the install fails, the script tells them
# exactly what's still missing instead of falsely claiming success.
#
# CMD rules:
# - "call" before every .cmd wrapper (npm, and the tools it installs)
# - NEVER combine "call" with && or || on the same line (CMD parses it wrong)
# - Use "if not errorlevel 1 goto" on a SEPARATE line for conditionals
# - the forge's command line comes from its module (forge.mjs tool): its commands run
#   through "call", harmless before an .exe
#
# The database goes through its facade (scripts/db/db.mjs) with the key from the vault: no command
# line of its provider is installed here.
# The shared clock's command line comes from its module (scripts/clock/clock.mjs tool, lot 8, step
# 8f). One that declares no sign-in is checked installed, never signed in: its key stays in the
# vault and reaches it each time it runs, and /start-hypervibe-code checks the key itself (the zone's facade).
#
# Why `npm install -g` and not `pnpm add -g` (despite the pnpm-only rule): this script runs during
# /start-hypervibe-code, BEFORE `pnpm setup` may have run. At that point `pnpm` may not be on the PATH, or may
# install into a folder outside it. `npm` ships with Node, so it is always there. Once /start-hypervibe-code is
# done, the other skills do use `pnpm add -g`.
#
# What the window says is in English, like the macOS script and like this harness: /start-hypervibe-code quotes its
# last line to the person (R7, revue finale 7.21: it used to speak French here).

# -DryRun: the batch file is written and its path said, nothing is launched (the recette reads it).
param([switch]$DryRun)

$bat = @'
@echo off
title Hypervibe - Setup CLIs
SET PATH=C:\Program Files\nodejs;__FORGE_PATH__%USERPROFILE%\AppData\Roaming\npm;%PATH%

REM Status flags for each CLI (KO = not ready, OK = installed + connected)
set "STATUS_FORGE=KO"
set "STATUS_HOST=KO"
set "STATUS_CLOCK=KO"

echo.
echo ============================================
echo  Hypervibe - CLI installation
echo ============================================

__FORGE_SECTION__

__HOST_SECTION__

REM  (No email sender's tool: sending goes through its facade, with the key from the vault.)

__CLOCK_SECTION__

REM -----------------------------------------------
REM  Final report
REM -----------------------------------------------
echo.
echo ============================================
echo  Final report
echo ============================================
if "%STATUS_FORGE%"=="OK" (echo   [OK] __FORGE_LABEL__) else (echo   [MISSING] __FORGE_LABEL__ - installation or sign-in incomplete)
if "%STATUS_HOST%"=="OK" (echo   [OK] __HOST_LABEL__) else (echo   [MISSING] __HOST_LABEL__ - installation or sign-in incomplete)
if "%STATUS_CLOCK%"=="OK" (echo   [OK] __CLOCK_LABEL__) else (echo   [MISSING] __CLOCK_LABEL__ - installation incomplete)
echo ============================================

if not "%STATUS_FORGE%"=="OK" goto incomplete
if not "%STATUS_HOST%"=="OK" goto incomplete
if not "%STATUS_CLOCK%"=="OK" goto incomplete

echo.
echo Everything is installed and connected!
echo Go back to Claude to continue.
goto end

:incomplete
echo.
echo Some tools are not ready yet.
echo Go back to Claude - it will tell you what is left to do
echo and offer to rerun this script to finish.

:end
echo.
pause
'@

# The forge's command line, as its module declares it (scripts/forge/forge.mjs tool, lot 7, 7b):
# its name, how it installs on Windows, the folder it lands in, how it signs in and what to choose
# there. Read with this machine's node (installed by /start-hypervibe-code before this script runs).
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = "C:\Program Files\nodejs\node.exe" }
$forge = $null
$forgeCode = 1
try {
  $forgeJson = (& $node "$PSScriptRoot\forge\forge.mjs" tool --os win32 2>$null) -join "`n"
  $forgeCode = $LASTEXITCODE
  if ($forgeCode -eq 0 -and $forgeJson) { $forge = $forgeJson | ConvertFrom-Json }
} catch { $forge = $null }
if ($forge -and $forge.installCommand) {
  $forgeLabel = $forge.label
  $forgePath = if ($forge.installDir) { "$($forge.installDir);" } else { "" }
  # Where the forge's command line keeps its sign-in, when its module names a folder of the harness
  # for it (lot 8, step 6f): the same folder for Claude and for this window. The declared form
  # (%USERPROFILE%\...) is written, which the command interpreter expands itself: this file is
  # written in ASCII, where an expanded path with an accented user name would be damaged.
  $forgeHome = if ($forge.homeVariable -and $forge.homeDeclared) { "set `"$($forge.homeVariable)=$($forge.homeDeclared)`"" } else { "REM (no folder of the harness for this command line's sign-in)" }
  $forgeSection = @"
REM -----------------------------------------------
REM  [1/3] $($forge.label) (the forge's command line, from its module)
REM -----------------------------------------------
echo.
echo === [1/3] $($forge.label) ===
$forgeHome
where $($forge.name) >nul 2>&1
if not errorlevel 1 goto forge_check_auth
echo Installing...
call $($forge.installCommand)

:forge_check_auth
call $($forge.login) >nul 2>&1
if not errorlevel 1 goto forge_ok
echo.
echo Sign-in - choose: $($forge.choices)
call $($forge.signInCommand)
call $($forge.login) >nul 2>&1
if errorlevel 1 goto forge_end

:forge_ok
set "STATUS_FORGE=OK"
echo [OK] $($forge.label) ready.

:forge_end
"@
} elseif ($forgeCode -eq 6) {
  # A forge that names no command line (code 6, step F3): nothing is installed for it. It is ready
  # once its address and the person's key are filed and its instance answers to that key, which its
  # facade says (forge.mjs status, "signedIn": true); never counted ready because nothing was to do.
  # The facade's path under the user's folder is written %USERPROFILE%\..., which the command
  # interpreter expands itself (this file is ASCII: an accented user name would be damaged).
  $forgeJs = "$PSScriptRoot\forge\forge.mjs"
  if ($env:USERPROFILE -and $forgeJs.StartsWith($env:USERPROFILE, [StringComparison]::OrdinalIgnoreCase)) { $forgeJs = "%USERPROFILE%" + $forgeJs.Substring($env:USERPROFILE.Length) }
  $forgeLabel = "The forge"
  $forgePath = ""
  $forgeSection = @"
echo.
echo === [1/3] The forge ===
echo [INFO] The forge needs no command line on this machine: nothing is installed for it.
node "$forgeJs" status 2>nul | findstr /r /c:"signedIn.:true" >nul
if errorlevel 1 goto forge_not_ready
set "STATUS_FORGE=OK"
echo [OK] The forge ready: its address and your key are filed, and it answers.
goto forge_end

:forge_not_ready
echo [INFO] The address of the forge and your key are not filed yet, or it does not answer: Claude files them with you.

:forge_end
"@
} else {
  $forgeLabel = "The command line of the forge"
  $forgePath = ""
  $page = if ($forge -and $forge.installPage) { $forge.installPage } else { "the sheet of the project's forge" }
  $forgeSection = @"
echo.
echo === [1/3] The command line of the forge ===
echo [INFO] To install by hand: $page
"@
}
# The site host's command line, as its module declares it (scripts/host/host.mjs tool, lot 8, 7a):
# its name, how it installs on Windows, how it signs in. A host that names none (code 6) needs
# nothing installed here; one that could not be read is said.
$hostTool = $null
$hostCode = 1
try {
  $hostJson = (& $node "$PSScriptRoot\host\host.mjs" tool --os win32 2>$null) -join "`n"
  $hostCode = $LASTEXITCODE
  if ($hostCode -eq 0 -and $hostJson) { $hostTool = $hostJson | ConvertFrom-Json }
} catch { $hostTool = $null }
if ($hostTool -and $hostTool.installCommand) {
  $hostLabel = $hostTool.label
  $hostAsk = if ($hostTool.choices) { "echo Sign-in - choose: $($hostTool.choices)" } else { "echo Sign-in..." }
  if ($hostTool.login) {
    $hostAuth = @"
:host_check_auth
call $($hostTool.login) >nul 2>&1
if not errorlevel 1 goto host_ok
echo.
$hostAsk
call $($hostTool.signInCommand)
call $($hostTool.login) >nul 2>&1
if errorlevel 1 goto host_end
"@
  } else {
    $hostAuth = ":host_check_auth"
  }
  $hostSection = @"
REM -----------------------------------------------
REM  [2/3] $($hostTool.label) (the command line of the host of the site, from its module)
REM -----------------------------------------------
echo.
echo === [2/3] $($hostTool.label) ===
where $($hostTool.name) >nul 2>&1
if not errorlevel 1 goto host_check_auth
echo Installing...
call $($hostTool.installCommand)

$hostAuth

:host_ok
set "STATUS_HOST=OK"
echo [OK] $($hostTool.label) ready.

:host_end
"@
} elseif ($hostCode -eq 6) {
  $hostLabel = "The host of the site"
  $hostSection = @"
echo.
echo === [2/3] The host of the site ===
echo [INFO] The host of the site needs no command line on this machine.
set "STATUS_HOST=OK"
"@
} else {
  $hostLabel = "The command line of the host of the site"
  $hostSection = @"
echo.
echo === [2/3] The command line of the host of the site ===
echo [INFO] The command line of the host could not be read: see the sheet of the project's host.
"@
}
# The shared clock's command line, as its module declares it (scripts/clock/clock.mjs tool, lot 8,
# step 8f): its name, how it installs on Windows, whether it signs in. A clock that names none
# (code 6) needs nothing installed here, nor one whose command line is the forge's (installed
# above); one that could not be read is said.
$clockTool = $null
$clockCode = 1
try {
  $clockJson = (& $node "$PSScriptRoot\clock\clock.mjs" tool --os win32 --machine 2>$null) -join "`n"
  $clockCode = $LASTEXITCODE
  if ($clockCode -eq 0 -and $clockJson) { $clockTool = $clockJson | ConvertFrom-Json }
} catch { $clockTool = $null }
if ($clockTool -and $forge -and $clockTool.name -eq $forge.name) {
  $clockLabel = $clockTool.label
  $clockSection = @"
echo.
echo === [3/3] The shared clock ===
echo [INFO] It is the command line of the forge, installed above.
set "STATUS_CLOCK=%STATUS_FORGE%"
"@
} elseif ($clockTool -and $clockTool.installCommand) {
  $clockLabel = $clockTool.label
  if ($clockTool.login) {
    $clockAuth = @"
call $($clockTool.login) >nul 2>&1
if not errorlevel 1 goto clock_ok
echo.
echo Sign-in...
call $($clockTool.signInCommand)
call $($clockTool.login) >nul 2>&1
if errorlevel 1 goto clock_end
"@
  } else {
    $clockAuth = "REM (no sign-in: its key comes from the vault each time it runs)"
  }
  $clockSection = @"
REM -----------------------------------------------
REM  [3/3] $($clockTool.label) (the command line of the shared clock, from its module)
REM -----------------------------------------------
echo.
echo === [3/3] $($clockTool.label) ===
where $($clockTool.name) >nul 2>&1
if not errorlevel 1 goto clock_check
echo Installing...
call $($clockTool.installCommand)

:clock_check
call $($clockTool.check) >nul 2>&1
if errorlevel 1 goto clock_missing
$clockAuth

:clock_ok
set "STATUS_CLOCK=OK"
echo [OK] $($clockTool.label) installed.
goto clock_end

:clock_missing
echo.
echo [INFO] $($clockTool.label) does not answer yet after its installation.

:clock_end
"@
} elseif ($clockCode -eq 6) {
  $clockLabel = "The shared clock"
  $clockSection = @"
echo.
echo === [3/3] The shared clock ===
echo [INFO] The shared clock needs no command line on this machine.
set "STATUS_CLOCK=OK"
"@
} else {
  $clockLabel = "The command line of the shared clock"
  $clockSection = @"
echo.
echo === [3/3] The command line of the shared clock ===
echo [INFO] The command line of the clock could not be read: see the sheet of the clock.
"@
}
$bat = $bat.Replace('__FORGE_SECTION__', $forgeSection).Replace('__FORGE_PATH__', $forgePath).Replace('__FORGE_LABEL__', $forgeLabel).Replace('__HOST_SECTION__', $hostSection).Replace('__HOST_LABEL__', $hostLabel).Replace('__CLOCK_SECTION__', $clockSection).Replace('__CLOCK_LABEL__', $clockLabel)

$tmpBat = "$env:TEMP\hypervibe-setup-clis.bat"
$bat | Out-File -FilePath $tmpBat -Encoding ascii
if ($DryRun) { Write-Output $tmpBat; exit 0 }
Start-Process cmd.exe -ArgumentList "/k `"$tmpBat`""
