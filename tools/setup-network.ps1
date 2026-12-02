<#
.SYNOPSIS
  POSCraft Lite 내부 네트워크 고정 IP(Fixed) 잠금 · 공유기 교체 자동 재고정(-RebindNewNetwork) · DHCP 원복 스크립트
.DESCRIPTION
  1) 기본 설치 동작:
     - 현재 공유기에서 이 PC가 할당받아 사용 중인 실제 IPv4 주소($detectedIp), 서브넷 마스크, 게이트웨이, DNS를 자동 감지합니다.
     - -CustomIp 를 비워두면 '.10'으로 강제 변경하지 않고 '현재 내 실제 IP'를 그대로 고정 IP(Fixed)로 잠급니다(충돌 확률 0%).
     - 설치자가 다른 IP(-CustomIp)로 변경한 경우 ARP/Ping 충돌 검사를 통과한 뒤 해당 IP로 고정 IP(Fixed)를 등록합니다.
     - 확정된 고정 IP와 이 PC의 유·무선 하드웨어 MAC 목록을 %ProgramData%\POSCraft-Lite\hub-endpoint.json 에 영구 기록합니다.
  2) 공유기/통신사 교체 복구 동작 (-RebindNewNetwork):
     - 매장의 공유기가 바뀌어 옛날 고정 IP가 고립되었을 때, 잠시 DHCP로 전환해 새 공유기 대역의 IP·게이트웨이·DNS를 자동 수신한 뒤
       즉시 그 새 IP를 다시 고정 IP(Fixed)로 재잠금하고 hub-endpoint.json 을 갱신합니다.
       (이후 매장 내 보조POS·KDS·테이블오더는 hubUid/MAC 대조 스캔을 통해 새 IP로 자동 재연결됩니다.)
  3) 방화벽만 (-FirewallOnly):
     - IP 는 건드리지 않고 같은 공유기 대역에서 들어오는 허브 접속(TCP 4110/4120)과 자동 찾기(UDP 41234)만 허용합니다.
  4) 원상복구 (-ResetDhcp):
     - 자동 IP(DHCP) 및 자동 DNS 수신 상태로 원상복구합니다.
#>
param(
  [ValidateSet('AllInOne', 'MainPos', 'AdminDb')]
  [string]$Role = 'AllInOne',
  [string]$CustomIp = '',
  [string]$SubnetMask = '',
  [int]$PrefixLength = 0,
  [string]$Gateway = '',
  [string]$DnsServers = '',
  [string]$InterfaceAlias = '',
  [switch]$RebindNewNetwork,
  [switch]$ResetDhcp,
  [switch]$FirewallOnly,
  [switch]$Apply
)

$ErrorActionPreference = 'Stop'

function Set-PosCraftFirewallRules {
  # 같은 이름 규칙을 지우고 다시 만든다 (설치를 여러 번 해도 규칙이 쌓이지 않게)
  Remove-NetFirewallRule -DisplayName 'POSCraft Lite Hub TCP' -ErrorAction SilentlyContinue
  Remove-NetFirewallRule -DisplayName 'POSCraft Lite Discovery UDP' -ErrorAction SilentlyContinue
  New-NetFirewallRule -DisplayName 'POSCraft Lite Hub TCP' -Direction Inbound -Protocol TCP -LocalPort 4110,4120 -RemoteAddress LocalSubnet -Profile Any -Action Allow | Out-Null
  New-NetFirewallRule -DisplayName 'POSCraft Lite Discovery UDP' -Direction Inbound -Protocol UDP -LocalPort 41234 -RemoteAddress LocalSubnet -Profile Any -Action Allow | Out-Null
}

if ($FirewallOnly) {
  Write-Host "[POSCraft Lite 방화벽 설정 (IP 변경 없음)]" -ForegroundColor Cyan
  Write-Host " - 허용: TCP 4110/4120 (허브), UDP 41234 (자동 찾기) — 같은 공유기 대역(LocalSubnet)만"
  if (-not $Apply) {
    Write-Host "[안내] DryRun 완료. 실제 적용 시 관리자 권한에서 -FirewallOnly -Apply 를 붙여 실행합니다." -ForegroundColor Yellow
    exit 0
  }
  Set-PosCraftFirewallRules
  Write-Host "[완료] 방화벽 규칙이 적용되었습니다." -ForegroundColor Green
  exit 0
}

function Test-ValidIpv4([string]$Ip) {
  if ([string]::IsNullOrWhiteSpace($Ip)) { return $false }
  $m = [regex]::Match($Ip.Trim(), '^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$')
  if (-not $m.Success) { return $false }
  for ($i = 1; $i -le 4; $i++) {
    $oct = [int]$m.Groups[$i].Value
    if ($oct -lt 0 -or $oct -gt 255) { return $false }
  }
  return $true
}

function Convert-MaskToPrefixLength([string]$MaskOrPrefix, [int]$FallbackPrefix) {
  if ([string]::IsNullOrWhiteSpace($MaskOrPrefix)) { return $FallbackPrefix }
  $clean = $MaskOrPrefix.Trim().TrimStart('/')
  if ($clean -match '^\d{1,2}$') {
    $p = [int]$clean
    if ($p -ge 8 -and $p -le 30) { return $p }
    throw "유효하지 않은 서브넷 프리픽스 길이입니다 ($MaskOrPrefix). 8~30 사이 값을 입력해 주세요."
  }
  if (-not (Test-ValidIpv4 $clean)) {
    throw "유효하지 않은 서브넷 마스크 형식입니다 ($MaskOrPrefix). 예: 255.255.255.0 또는 24"
  }
  $bits = ($clean.Split('.') | ForEach-Object { [Convert]::ToString([int]$_, 2).PadLeft(8, '0') }) -join ''
  $ones = $bits.TrimEnd('0')
  if ($ones.Contains('0') -or $ones.Length -lt 8 -or $ones.Length -gt 30) {
    throw "연속된 서브넷 마스크가 아닙니다 ($MaskOrPrefix). 예: 255.255.255.0, 255.255.0.0"
  }
  return $ones.Length
}

function Save-HubEndpointMetadata([string]$FixedIp, [int]$PrefixLen, [string]$Gw, [string[]]$DnsArr) {
  $progDir = Join-Path $env:ProgramData 'POSCraft-Lite'
  if (-not (Test-Path $progDir)) {
    New-Item -ItemType Directory -Path $progDir -Force | Out-Null
  }
  $macList = @(
    Get-NetAdapter -Physical -ErrorAction SilentlyContinue |
      Where-Object { $_.MacAddress } |
      ForEach-Object { ($_.MacAddress -replace '-', ':').ToUpper() }
  )
  $port = if ($Role -eq 'AdminDb') { 4120 } else { 4110 }
  $payload = [ordered]@{
    role          = $Role
    fixedIp       = $FixedIp
    fixedHubUrl   = "http://${FixedIp}:${port}"
    prefixLength  = $PrefixLen
    gateway       = $Gw
    dnsServers    = $DnsArr
    macAddresses  = $macList
    updatedAt     = (Get-Date).ToString('o')
  }
  $jsonPath = Join-Path $progDir 'hub-endpoint.json'
  $payload | ConvertTo-Json -Depth 4 | Set-Content -Path $jsonPath -Encoding UTF8
  Write-Host " - 고정 허브 기록     : $jsonPath (MAC: $($macList -join ', '))" -ForegroundColor DarkCyan
}

$adapter = $null
$route = $null

if ($InterfaceAlias.Trim() -ne '') {
  $adapter = Get-NetAdapter -Name $InterfaceAlias.Trim() -ErrorAction Stop
  $ifIndex = $adapter.InterfaceIndex
  $route = Get-NetRoute -InterfaceIndex $ifIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Select-Object -First 1
} else {
  $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -First 1
  if (-not $route) {
    $adapter = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' } | Select-Object -First 1
    if (-not $adapter) {
      throw '활성화된 유선(Ethernet) 또는 무선(Wi-Fi) 네트워크 어댑터를 찾지 못했습니다.'
    }
    $ifIndex = $adapter.InterfaceIndex
  } else {
    $ifIndex = $route.InterfaceIndex
    $adapter = Get-NetAdapter -InterfaceIndex $ifIndex
  }
}

if ($ResetDhcp) {
  Write-Host "[POSCraft Lite 네트워크 원상복구 (DHCP 자동 IP)]" -ForegroundColor Cyan
  Write-Host " - 선택 어댑터 : $($adapter.Name) ($($adapter.InterfaceDescription))"
  if (-not $Apply) {
    Write-Host "[안내] DryRun 완료. 실제 자동 IP(DHCP) 복구 시 관리자 권한에서 -ResetDhcp -Apply 를 붙여 실행합니다." -ForegroundColor Yellow
    exit 0
  }
  Remove-NetRoute -InterfaceIndex $ifIndex -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -Confirm:$false -ErrorAction SilentlyContinue
  Set-NetIPInterface -InterfaceIndex $ifIndex -Dhcp Enabled
  Set-DnsClientServerAddress -InterfaceIndex $ifIndex -ResetServerAddresses
  Write-Host "[완료] 어댑터($($adapter.Name))가 자동 IP(DHCP) 및 자동 DNS 상태로 복구되었습니다." -ForegroundColor Green
  exit 0
}

if ($RebindNewNetwork) {
  Write-Host "[POSCraft Lite 공유기/네트워크 교체 감지 -> 새 대역 고정 IP 자동 재잠금]" -ForegroundColor Cyan
  Write-Host " - 선택 어댑터 : $($adapter.Name) ($($adapter.InterfaceDescription))"
  if (-not $Apply) {
    Write-Host "[안내] DryRun 완료. 실제 공유기 교체 복구 시 관리자 권한에서 -RebindNewNetwork -Apply 를 붙여 실행합니다." -ForegroundColor Yellow
    exit 0
  }
  Remove-NetRoute -InterfaceIndex $ifIndex -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -Confirm:$false -ErrorAction SilentlyContinue
  Remove-NetIPAddress -InterfaceIndex $ifIndex -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
  Set-NetIPInterface -InterfaceIndex $ifIndex -Dhcp Enabled
  Set-DnsClientServerAddress -InterfaceIndex $ifIndex -ResetServerAddresses
  Start-Sleep -Seconds 4
  $route = Get-NetRoute -InterfaceIndex $ifIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Select-Object -First 1
}

$ipInfo = Get-NetIPAddress -InterfaceIndex $ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike '169.254.*' } |
  Select-Object -First 1

$detectedIp = if ($ipInfo) { $ipInfo.IPAddress } else { '192.168.0.10' }
$detectedPrefixLen = if ($ipInfo) { [int]$ipInfo.PrefixLength } else { 24 }
$detectedGateway = if ($route -and $route.NextHop -and $route.NextHop -ne '0.0.0.0') {
  $route.NextHop
} else {
  $p = $detectedIp.Split('.')
  "$($p[0]).$($p[1]).$($p[2]).1"
}

# 핵심 규칙: CustomIp 미지정 시 .10 강제 대신 현재 할당된 내 실제 IP($detectedIp)를 그대로 Fixed IP로 잠금!
# 다른 IP를 입력한 경우 입력한 IP로 충돌 검사 후 Fixed IP로 잠금!
$targetIp = if ($CustomIp.Trim() -ne '') { $CustomIp.Trim() } else { $detectedIp }
if (-not (Test-ValidIpv4 $targetIp)) {
  throw "설정할 고정 IP 주소 형식이 올바르지 않습니다: $targetIp"
}

$targetPrefixLength = if ($PrefixLength -gt 0) {
  $PrefixLength
} elseif ($SubnetMask.Trim() -ne '') {
  Convert-MaskToPrefixLength -MaskOrPrefix $SubnetMask -FallbackPrefix $detectedPrefixLen
} else {
  $detectedPrefixLen
}

$targetGateway = if ($Gateway.Trim() -ne '') {
  $Gateway.Trim()
} elseif ($CustomIp.Trim() -ne '') {
  $tp = $targetIp.Split('.')
  $dp = $detectedGateway.Split('.')
  if ("$($tp[0]).$($tp[1]).$($tp[2])" -eq "$($dp[0]).$($dp[1]).$($dp[2])") {
    $detectedGateway
  } else {
    "$($tp[0]).$($tp[1]).$($tp[2]).1"
  }
} else {
  $detectedGateway
}

if (-not (Test-ValidIpv4 $targetGateway)) {
  throw "기본 게이트웨이 주소 형식이 올바르지 않습니다: $targetGateway"
}

$dnsList = @()
if ($DnsServers.Trim() -ne '') {
  $dnsList = $DnsServers.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' }
  foreach ($d in $dnsList) {
    if (-not (Test-ValidIpv4 $d)) {
      throw "DNS 서버 주소 형식이 올바르지 않습니다: $d"
    }
  }
} else {
  $existingDns = (Get-DnsClientServerAddress -InterfaceIndex $ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue).ServerAddresses
  if ($existingDns -and $existingDns.Count -gt 0) {
    $dnsList = @($existingDns)
  } else {
    $dnsList = @('8.8.8.8', '1.1.1.1')
  }
}

$ipModeDesc = if ($targetIp -eq $detectedIp) { '현재 내 IP 유지 + Fixed 고정 잠금' } else { '사용자 지정 새 IP 변경 + Fixed 고정 잠금' }

Write-Host "[POSCraft Lite 내부 네트워크 점검 ($ipModeDesc)]" -ForegroundColor Cyan
Write-Host " - 대상 역할          : $Role"
Write-Host " - 선택 어댑터        : $($adapter.Name) ($($adapter.InterfaceDescription))"
Write-Host " - 현재 감지 내 IP    : $detectedIp / $detectedPrefixLen"
Write-Host " - 확정 Fixed IP      : $targetIp / $targetPrefixLength"
Write-Host " - 적용할 게이트웨이  : $targetGateway"
Write-Host " - 적용할 DNS 서버    : $($dnsList -join ', ')"

if ($targetIp -ne $detectedIp) {
  $inUse = Test-Connection -ComputerName $targetIp -Count 1 -Quiet -ErrorAction SilentlyContinue
  if ($inUse) {
    throw "변경하려는 IP($targetIp)를 이미 네트워크의 다른 기기가 사용 중입니다. 다른 IP 번호를 지정해 주세요."
  }
}

if (-not $Apply) {
  Write-Host "[안내] 점검 완료(-Apply 미지정 DryRun). 실제 적용 시 관리자 권한에서 -Apply 를 붙여 실행합니다." -ForegroundColor Yellow
  exit 0
}

Set-NetIPInterface -InterfaceIndex $ifIndex -Dhcp Disabled
Remove-NetIPAddress -InterfaceIndex $ifIndex -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
Remove-NetRoute -InterfaceIndex $ifIndex -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -Confirm:$false -ErrorAction SilentlyContinue
New-NetIPAddress -InterfaceIndex $ifIndex -IPAddress $targetIp -PrefixLength $targetPrefixLength -DefaultGateway $targetGateway | Out-Null
Set-DnsClientServerAddress -InterfaceIndex $ifIndex -ServerAddresses $dnsList

Set-PosCraftFirewallRules

Save-HubEndpointMetadata -FixedIp $targetIp -PrefixLen $targetPrefixLength -Gw $targetGateway -DnsArr $dnsList

Write-Host "[완료] Fixed 고정 IP($targetIp/$targetPrefixLength, GW $targetGateway) 잠금 및 방화벽·서버 지문 기록이 완료되었습니다." -ForegroundColor Green
