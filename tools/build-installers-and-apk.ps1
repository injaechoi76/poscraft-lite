<#
.SYNOPSIS
  POSCraft Lite — 전체 웹/일렉트론 번들 빌드, 로컬 OTA용 APK 스테이징 및 USB(ADB) 일괄 설치 도우미 스크립트
.DESCRIPTION
  1) 모든 패키지(core, db, print, hub-server)와 앱(pos, admin, kds, table-order, owner-app) 프로덕션 빌드 수행
  2) 임시 산출물은 반드시 D:\project\POSCraft-Lite\TEMP\<YYYYMMDD>-release-stage 아래에만 생성 (CLAUDE.md 규칙 준수)
  3) KDS · 테이블오더 · 사장님앱(Owner App) 웹 번들 및 Capacitor 매니페스트 스테이징
  4) -InstallUsbApk 지정 시 tools\install-apk-usb.ps1 로 최근 TEMP\<날짜>-pack\apk 의 APK 를 설치
     (-UsbSerial <시리얼,…> 또는 -UsbAllDevices 로 대상 기기 지정 — 없으면 기기 목록만 보여 줌)
#>
param(
  [switch]$DryRun,
  [switch]$InstallUsbApk,
  [string[]]$UsbSerial = @(),
  [switch]$UsbAllDevices
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dateTag = Get-Date -Format 'yyyyMMdd'
$stageDir = Join-Path $root "TEMP\$dateTag-release-stage"

Write-Host "[POSCraft Lite] 릴리스 스테이지 경로: $stageDir" -ForegroundColor Cyan

if ($DryRun) {
  Write-Host "[DryRun] 실제 빌드 생략 — 설치 스크립트 3종 확인:" -ForegroundColor Yellow
  Get-ChildItem (Join-Path $root 'installer\*.iss') | ForEach-Object { Write-Host " - $($_.Name)" }
  exit 0
}

New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stageDir 'apk') | Out-Null

Push-Location $root
try {
  corepack pnpm run build
  if ($LASTEXITCODE -ne 0) { throw 'pnpm build 실패' }
} finally {
  Pop-Location
}

# Capacitor 모바일 앱 3종(KDS / 테이블오더 / 사장님앱) 번들 스테이징 확인
$mobileApps = @(
  @{ Name = 'kds';         OutName = 'POSCraft-Lite-KDS' },
  @{ Name = 'table-order'; OutName = 'POSCraft-Lite-TableOrder' },
  @{ Name = 'owner-app';   OutName = 'POSCraft-Owner' }
)
foreach ($m in $mobileApps) {
  $srcDist = Join-Path $root "apps\$($m.Name)\dist"
  $capCfg  = Join-Path $root "apps\$($m.Name)\capacitor.config.json"
  $dstDir  = Join-Path $stageDir "mobile\$($m.OutName)"
  if (Test-Path $srcDist) {
    New-Item -ItemType Directory -Force -Path $dstDir | Out-Null
    Copy-Item -Recurse -Force -Path (Join-Path $srcDist '*') -Destination $dstDir
    if (Test-Path $capCfg) {
      Copy-Item -Force -Path $capCfg -Destination (Join-Path $dstDir 'capacitor.config.json')
    }
    Write-Host "[모바일 번들 준비됨] $($m.OutName) -> $dstDir" -ForegroundColor Cyan
  }
}

if ($InstallUsbApk) {
  # APK 는 tools/build-android.mjs 가 TEMP\<날짜>-pack\apk 에 만든다 — 설치는 install-apk-usb.ps1 이 맡는다
  # (대상 기기를 -UsbSerial 로 지정하거나 -UsbAllDevices 를 붙여야 설치한다)
  $usbArgs = @{}
  if ($UsbSerial.Count -gt 0) { $usbArgs.Serial = $UsbSerial }
  if ($UsbAllDevices) { $usbArgs.AllDevices = $true }
  & (Join-Path $PSScriptRoot 'install-apk-usb.ps1') @usbArgs
  if ($LASTEXITCODE -ne 0) { throw 'USB APK 설치 실패' }
}

Write-Host "[완료] 모든 패키지 및 앱 번들이 준비되었습니다." -ForegroundColor Green
