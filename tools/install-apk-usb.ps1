<#
.SYNOPSIS
  POSCraft Lite — USB(ADB)로 태블릿·휴대폰 여러 대에 APK(KDS · 테이블오더 · 사장님앱)를 한 번에 설치합니다.
.DESCRIPTION
  - 와이파이가 불안정하거나 기기가 많아 /install QR 설치가 번거로울 때 쓰는 보조 도구입니다.
  - 대상 기기를 -Serial 로 지정하거나 -AllDevices 를 붙여야 설치합니다. 둘 다 없으면 연결된 기기 목록만 보여 줍니다.
    (같은 PC 에 다른 용도의 기기가 연결돼 있을 수 있으므로, 실수로 모든 기기에 설치하지 않게 하려는 것입니다.)
  - adb 는 PATH → 이 스크립트와 같은 폴더 → Android SDK(platform-tools) 순서로 찾습니다. adb 서버는 끄지 않습니다.
  - APK 폴더(-ApkDir)를 주지 않으면 다음 순서로 찾습니다:
      1) 설치본: <설치 폴더>\resources\downloads (이 스크립트가 resources\tools 에 있을 때)
      2) 개발 PC: 저장소 TEMP\<날짜>-pack\apk 중 가장 최근 것 (tools\build-android.mjs 결과)
  - 이미 깔린 앱은 데이터(연결된 계산대·역할 설정)를 유지한 채 덮어씁니다(adb install -r).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install-apk-usb.ps1
  연결된 기기와 설치할 APK 목록만 보여 줍니다.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install-apk-usb.ps1 -AllDevices -Apps kds
  연결된 모든 기기에 KDS 앱을 설치합니다.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install-apk-usb.ps1 -Serial R58N123,192.168.1.21:5555 -Apps tableorder,owner
#>
param(
  [string[]]$Serial = @(),
  [switch]$AllDevices,
  [string[]]$Apps = @('kds', 'tableorder', 'owner'),
  [string]$ApkDir = '',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$apkFileOf = @{
  kds        = 'POSCraft-Lite-KDS.apk'
  tableorder = 'POSCraft-Lite-TableOrder.apk'
  owner      = 'POSCraft-Lite-Owner.apk'
}

# powershell -File 로 실행하면 "a,b" 가 배열이 아니라 문자열 하나로 들어온다 — 쉼표로 나눠 받는다
function Split-List([string[]]$values) {
  return @($values | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}
$Serial = Split-List $Serial
$Apps = Split-List $Apps
foreach ($a in $Apps) {
  if (-not $apkFileOf.ContainsKey($a)) { throw "알 수 없는 앱 이름입니다: $a (kds · tableorder · owner 중에서)" }
}

function Find-Adb {
  $cmd = Get-Command adb -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = @(
    (Join-Path $PSScriptRoot 'adb.exe'),
    (Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe')
  )
  if ($env:ANDROID_HOME) { $candidates += (Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe') }
  foreach ($c in $candidates) { if ($c -and (Test-Path $c)) { return $c } }
  return $null
}

function Find-ApkDir {
  if ($ApkDir) {
    if (-not (Test-Path $ApkDir)) { throw "APK 폴더가 없습니다: $ApkDir" }
    return (Resolve-Path $ApkDir).Path
  }
  $shipped = Join-Path (Split-Path -Parent $PSScriptRoot) 'downloads'
  if (Test-Path (Join-Path $shipped '*.apk')) { return $shipped }
  $repoTemp = Join-Path (Split-Path -Parent $PSScriptRoot) 'TEMP'
  if (Test-Path $repoTemp) {
    $latest = Get-ChildItem $repoTemp -Directory -Filter '*-pack' |
      Where-Object { Test-Path (Join-Path $_.FullName 'apk\*.apk') } |
      Sort-Object Name -Descending | Select-Object -First 1
    if ($latest) { return (Join-Path $latest.FullName 'apk') }
  }
  throw 'APK 폴더를 찾지 못했습니다. -ApkDir 로 APK 가 있는 폴더를 지정해 주세요.'
}

$adb = Find-Adb
if (-not $adb) {
  throw 'adb(Android Platform Tools)를 찾지 못했습니다. platform-tools 를 설치하거나 adb.exe 를 이 스크립트 옆에 두세요. 또는 태블릿 카메라로 메인 계산대의 /install QR 을 스캔해 설치할 수 있습니다.'
}

$dir = Find-ApkDir
$apks = @()
foreach ($a in $Apps) {
  $file = Join-Path $dir $apkFileOf[$a]
  if (Test-Path $file) { $apks += $file } else { Write-Warning "APK 가 없어 건너뜁니다: $file" }
}
if ($apks.Count -eq 0) { throw "설치할 APK 가 없습니다: $dir" }

# adb devices 출력: "<시리얼>\t<상태>" (device · unauthorized · offline …)
$devices = @()
foreach ($line in (& $adb devices)) {
  if ($line -match '^(\S+)\s+(\S+)$' -and $line -notmatch '^List of devices') {
    $devices += [pscustomobject]@{ Serial = $Matches[1]; State = $Matches[2] }
  }
}

Write-Host "[POSCraft Lite] adb: $adb"
Write-Host "[POSCraft Lite] APK 폴더: $dir"
foreach ($f in $apks) { Write-Host "  - $(Split-Path -Leaf $f)" }
Write-Host '[POSCraft Lite] 연결된 기기:'
if ($devices.Count -eq 0) { Write-Host '  (없음 — USB 디버깅을 켜고 케이블을 연결한 뒤 기기 화면의 허용을 눌러 주세요)' }
foreach ($d in $devices) { Write-Host "  - $($d.Serial)  [$($d.State)]" }

if ($Serial.Count -eq 0 -and -not $AllDevices) {
  Write-Host ''
  Write-Host '설치할 기기를 -Serial <시리얼,…> 로 지정하거나 -AllDevices 를 붙여 다시 실행해 주세요.' -ForegroundColor Yellow
  exit 0
}

if ($AllDevices) {
  $targets = @($devices | Where-Object { $_.State -eq 'device' } | ForEach-Object { $_.Serial })
  foreach ($d in ($devices | Where-Object { $_.State -ne 'device' })) {
    Write-Warning "$($d.Serial) 는 상태가 '$($d.State)' 라 건너뜁니다 (unauthorized 면 기기 화면에서 USB 디버깅 허용)."
  }
} else {
  $targets = @()
  foreach ($s in $Serial) {
    $found = $devices | Where-Object { $_.Serial -eq $s }
    if (-not $found) { Write-Warning "$s 는 연결된 기기 목록에 없어 건너뜁니다."; continue }
    if ($found.State -ne 'device') { Write-Warning "$s 는 상태가 '$($found.State)' 라 건너뜁니다."; continue }
    $targets += $s
  }
}
if ($targets.Count -eq 0) { throw '설치할 수 있는 기기가 없습니다.' }

$results = @()
foreach ($t in $targets) {
  foreach ($f in $apks) {
    $name = Split-Path -Leaf $f
    if ($DryRun) {
      Write-Host "[DryRun] $t <- $name"
      $results += [pscustomobject]@{ Device = $t; Apk = $name; Result = 'DryRun' }
      continue
    }
    Write-Host "[설치] $t <- $name" -ForegroundColor Cyan
    $out = (& $adb -s $t install -r $f 2>&1 | Out-String).Trim()
    if ($out -match '(?m)^Success') {
      $results += [pscustomobject]@{ Device = $t; Apk = $name; Result = '성공' }
    } else {
      $hint = ''
      if ($out -match 'INSTALL_FAILED_UPDATE_INCOMPATIBLE') { $hint = ' (서명이 다른 같은 앱이 있습니다 — 기기에서 기존 앱을 지운 뒤 다시 설치)' }
      elseif ($out -match 'INSTALL_FAILED_VERSION_DOWNGRADE') { $hint = ' (기기에 더 새 버전이 있습니다)' }
      elseif ($out -match 'INSTALL_FAILED_INSUFFICIENT_STORAGE') { $hint = ' (기기 저장 공간 부족)' }
      $last = ($out -split "`r?`n" | Select-Object -Last 1)
      $results += [pscustomobject]@{ Device = $t; Apk = $name; Result = "실패: $last$hint" }
    }
  }
}

Write-Host ''
$results | Format-Table -AutoSize | Out-String | Write-Host
$failed = @($results | Where-Object { $_.Result -like '실패*' })
if ($failed.Count -gt 0) {
  Write-Host "실패 $($failed.Count)건 — 위 표를 확인해 주세요." -ForegroundColor Red
  exit 1
}
Write-Host "[완료] 기기 $($targets.Count)대 · APK $($apks.Count)종" -ForegroundColor Green
