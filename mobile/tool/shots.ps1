<#
.SYNOPSIS
  Day 37: the README's phone screenshots and GIF, taken from a real phone over adb.

.DESCRIPTION
  You drive the app; the script captures. A notification can't be drawn by a Flutter test (tests render the app
  alone, with a placeholder font), so these come from the phone itself, signed in to the demo account on
  production. What to book first, and why: docs/day-37.md, "Taking the screenshots".

  Steps, each waiting for Enter:
    1. the agenda          -> docs/images/app-agenda.png
    2. a booking's details -> docs/images/app-booking.png
    3. recording starts; a guest books on the laptop; the notification arrives; you pull the shade down
                           -> docs/images/app-notification.png
    4. you tap it, the booking opens, recording stops
                           -> docs/images/app-notification.gif

  While it runs, the status bar is in Android's demo mode (a fixed clock, full battery, no notification icons) and
  the phone is in light mode. Both are put back at the end, also after an error or Ctrl+C.
  Full-size originals stay in mobile\build\shots (not committed); -ConvertOnly re-makes the images from them, for
  example to trim the GIF.

.EXAMPLE
  cd "D:\MeetReady V2\meetready-day1\meetready"
  .\mobile\tool\shots.ps1

.EXAMPLE
  .\mobile\tool\shots.ps1 -ConvertOnly -GifStart 3 -GifLength 11
  Trim the GIF without recording again: from 3 s into the recording, 11 s long.

.EXAMPLE
  .\mobile\tool\shots.ps1 -Video C:\Users\sakif\Downloads\screen.mp4
  Use a recording made with the phone's own screen recorder instead of adb's.
#>
[CmdletBinding()]
param(
  [switch]$ConvertOnly,
  [string]$Video,
  [double]$GifStart = 0,
  [double]$GifLength = 14,
  [int]$GifWidth = 320,
  [int]$GifFps = 12,
  [int]$ShotWidth = 540
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$out = Join-Path $repo 'docs/images'
$raw = Join-Path $repo 'mobile/build/shots'
$phoneDir = '/sdcard/meetready-shots'
New-Item -ItemType Directory -Force -Path $raw | Out-Null

function Find-Tool([string]$name, [string[]]$candidates, [string]$hint) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($c in $candidates) { if ($c -and (Test-Path $c)) { return $c } }
  throw "$name not found. $hint"
}

$ffmpeg = Find-Tool 'ffmpeg' @() 'Install it with: winget install Gyan.FFmpeg (then open a new terminal).'

function Invoke-Native([string]$exe, [string[]]$arguments) {
  $output = & $exe @arguments
  if ($LASTEXITCODE -ne 0) { throw "Failed ($LASTEXITCODE): $(Split-Path -Leaf $exe) $($arguments -join ' ')" }
  return $output
}

function Format-Number([double]$n) { return $n.ToString([Globalization.CultureInfo]::InvariantCulture) }

function Convert-Images {
  foreach ($name in 'agenda', 'booking', 'notification') {
    $source = Join-Path $raw "$name.png"
    if (-not (Test-Path $source)) { Write-Warning "No $name.png in $raw (skipped)."; continue }
    Invoke-Native $ffmpeg @('-y', '-loglevel', 'error', '-i', $source,
      '-vf', "scale=$($ShotWidth):-1:flags=lanczos", (Join-Path $out "app-$name.png")) | Out-Null
  }
  $mp4 = Join-Path $raw 'notification.mp4'
  if (-not (Test-Path $mp4)) { Write-Warning "No notification.mp4 in $raw (no GIF)."; return }
  # One palette made for this clip (palettegen), then applied (paletteuse): far fewer bands than GIF's default
  # colours. stats_mode=diff and diff_mode=rectangle favour what moves, which keeps the file small.
  $filter = "fps=$GifFps,scale=$($GifWidth):-1:flags=lanczos,split[a][b];" +
    '[a]palettegen=max_colors=128:stats_mode=diff[p];' +
    '[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle'
  Invoke-Native $ffmpeg @('-y', '-loglevel', 'error', '-ss', (Format-Number $GifStart), '-t', (Format-Number $GifLength),
    '-i', $mp4, '-vf', $filter, '-loop', '0', (Join-Path $out 'app-notification.gif')) | Out-Null

  Write-Host ''
  Get-ChildItem (Join-Path $out 'app-*') | ForEach-Object {
    $size = '{0:N0} KB' -f ($_.Length / 1KB)
    Write-Host ("  {0,-24} {1,10}" -f $_.Name, $size)
    if ($_.Extension -eq '.gif' -and $_.Length -gt 4MB) {
      Write-Warning 'The GIF is over 4 MB: trim it (-GifStart, -GifLength) or narrow it (-GifWidth 280).'
    }
  }
}

if ($ConvertOnly) {
  Convert-Images
  return
}

$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$adb = Find-Tool 'adb' @((Join-Path $sdk 'platform-tools\adb.exe')) 'Install Android SDK platform-tools, or add them to PATH.'

function Adb([string[]]$arguments) { return Invoke-Native $adb $arguments }

$devices = @(Adb @('devices') | Where-Object { $_ -match "`tdevice$" })
if ($devices.Count -ne 1) {
  throw "Connect exactly one phone with USB debugging on (adb devices shows $($devices.Count))."
}

function Send-Demo([string[]]$extras) {
  Adb (@('shell', 'am', 'broadcast', '-a', 'com.android.systemui.demo') + $extras) | Out-Null
}

function Save-Shot([string]$name) {
  Adb @('shell', 'screencap', '-p', "$phoneDir/$name.png") | Out-Null
  Adb @('pull', "$phoneDir/$name.png", (Join-Path $raw "$name.png")) | Out-Null
  Write-Host "  saved $name.png"
}

function Wait-Enter([string]$what) {
  Write-Host ''
  Write-Host $what -ForegroundColor Cyan
  [void](Read-Host 'Press Enter')
}

$nightBefore = $null
$recording = $null
try {
  Adb @('shell', 'mkdir', '-p', $phoneDir) | Out-Null

  # Light mode, like the web screenshots. "Night mode: yes" -> put back to "yes" at the end.
  $line = (Adb @('shell', 'cmd', 'uimode', 'night')) -join ''
  if ($line -match 'Night mode:\s*(\w+)') { $nightBefore = $Matches[1] }
  Adb @('shell', 'cmd', 'uimode', 'night', 'no') | Out-Null

  # SystemUI demo mode: the same status bar in every shot, and none of the phone's own notification icons.
  # Part of Android (AOSP); a phone that ignores it just shows its real status bar.
  Adb @('shell', 'settings', 'put', 'global', 'sysui_demo_allowed', '1') | Out-Null
  Send-Demo @('-e', 'command', 'enter')
  Send-Demo @('-e', 'command', 'clock', '-e', 'hhmm', '1000')
  Send-Demo @('-e', 'command', 'battery', '-e', 'level', '100', '-e', 'plugged', 'false')
  Send-Demo @('-e', 'command', 'network', '-e', 'wifi', 'show', '-e', 'level', '4')
  Send-Demo @('-e', 'command', 'network', '-e', 'mobile', 'show', '-e', 'datatype', 'none', '-e', 'level', '4')
  Send-Demo @('-e', 'command', 'notifications', '-e', 'visible', 'false')

  Wait-Enter ("1/4  Open MeetReady on this week's agenda, with the demo bookings showing.`n" +
    "     (Before you start: clear the phone's other notifications, and on the laptop fill in the booking`n" +
    "     form for step 3 without pressing Book yet.)")
  Save-Shot 'agenda'

  Wait-Enter '2/4  Open the booking with the AI brief, scrolled so the brief and the Join button both show.'
  Save-Shot 'booking'

  if ($Video) {
    Copy-Item -Force $Video (Join-Path $raw 'notification.mp4')
    Wait-Enter '3/4  Book on the laptop. When the notification arrives, pull the notification shade down.'
    Save-Shot 'notification'
  } else {
    Wait-Enter ("3/4  Go to the home screen (an empty page looks best), with MeetReady closed.`n" +
      '     Recording starts when you press Enter.')
    # screenrecord runs until it's interrupted; SIGINT (below) makes it finish the MP4 properly.
    $recording = Start-Process -FilePath $adb -NoNewWindow -PassThru -ArgumentList @(
      'shell', 'screenrecord', '--bit-rate', '8000000', '--time-limit', '120', "$phoneDir/notification.mp4")
    Start-Sleep -Seconds 1
    Wait-Enter ("     Recording. Press Book on the laptop. When the notification arrives, pull the shade down`n" +
      '     (this Enter also takes the notification screenshot).')
    Save-Shot 'notification'
    Wait-Enter '4/4  Tap the notification. When the booking has opened, wait two seconds.'
    & $adb shell pkill -INT screenrecord | Out-Null
    if (-not $recording.WaitForExit(15000)) { $recording.Kill() }
    $recording = $null
    Start-Sleep -Seconds 1
    Adb @('pull', "$phoneDir/notification.mp4", (Join-Path $raw 'notification.mp4')) | Out-Null
    Write-Host '  saved notification.mp4'
  }
} finally {
  if ($recording -and -not $recording.HasExited) {
    & $adb shell pkill -INT screenrecord | Out-Null
    [void]$recording.WaitForExit(5000)
  }
  # Each step on its own: one failing must not leave the phone in demo mode.
  try { Send-Demo @('-e', 'command', 'exit') } catch { Write-Warning $_ }
  try { Adb @('shell', 'settings', 'put', 'global', 'sysui_demo_allowed', '0') | Out-Null } catch { Write-Warning $_ }
  if ($nightBefore) {
    try { Adb @('shell', 'cmd', 'uimode', 'night', $nightBefore) | Out-Null } catch { Write-Warning $_ }
  }
  try { Adb @('shell', 'rm', '-rf', $phoneDir) | Out-Null } catch { Write-Warning $_ }
}

Convert-Images
Write-Host ''
Write-Host 'Look at docs\images\app-*.png and app-notification.gif before committing. Names, times and the brief' -ForegroundColor Cyan
Write-Host 'are on production data: check nothing private is in them.' -ForegroundColor Cyan
