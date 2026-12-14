; ============================================================================
; POSCraft Lite — 설치 파일 하나 (Inno Setup 6) · 설치 중 이 PC 의 역할을 고른다 (2026-12-01 사용자 결정)
;   1) 1-PC 통합 (계산대 + 관리자 + DB)      2) 2-PC 메인 계산대      3) 2-PC 관리자 + DB
;   4) 보조 계산대                            5) KDS-PC (주방 · 서빙 · 픽업 · 전체 모니터)
; - 다섯 역할 모두 같은 프로그램이고, 역할은 %APPDATA%\POSCraft-Lite\device-role.json 에 적힌다.
; - 이미 설치된 PC 에서 다시 실행하면 지금 역할을 기본으로 골라 둔다. 무인 설치(/VERYSILENT)로 다시 깔 때는
;   역할 · 국가 · 계산대 주소 설정을 건드리지 않고 프로그램만 바꾼다 (KDS-PC 가 통합 계산대로 바뀌는 사고 방지).
; - 1~3 (매장 서버 역할): 국가 · 시작 데이터 · 방화벽(필요하면 고정 IP). 4~5: 같은 공유기의 메인 계산대를 찾아 주소를 기억.
; ============================================================================

#ifndef AppSourceDir
  #define AppSourceDir "..\TEMP\win-unpacked"
#endif
#ifndef AppVersion
  #define AppVersion "0.1.11"
#endif

[Setup]
AppId={{8F9C1E2A-4110-4B8A-9D10-POSCRAFTLITE01}
AppName=POSCraft Lite
AppVersion={#AppVersion}
AppPublisher=IJ Choi · POSCraft Lite (MIT License)
AppCopyright=Copyright (c) 2026 IJ Choi and POSCraft Lite Contributors
DefaultDirName={autopf}\POSCraft-Lite
DefaultGroupName=POSCraft Lite
OutputDir=..\release
OutputBaseFilename=POSCraft-Lite-Setup-v{#AppVersion}
ArchitecturesAllowed=x64compatible
Compression=lzma2
SolidCompression=yes
PrivilegesRequired=admin
ArchitecturesInstallIn64BitMode=x64compatible
; 설치 파일 · 제거 목록 아이콘 (assets/icons/pos.ico — tools/make-icons.mjs). 바로가기는 exe 에 든 아이콘을 쓴다
SetupIconFile=..\assets\icons\pos.ico
UninstallDisplayIcon={app}\POSCraft-Lite.exe

[Files]
; 계산대 프로그램(Electron) 실행 폴더 전체 — 웹 화면 · 기본 사진 · 태블릿용 APK · 네트워크 스크립트는 resources 안에 있다
Source: "{#AppSourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
; 시작 메뉴 바로가기 이름은 매장 국가를 따른다(아래 ShortcutName). 다시 설치(무인 포함)할 때 모든 언어 이름을 먼저 지우고
; [Icons] 가 지금 국가 이름으로 다시 만든다 — 예전 한국어 고정 이름이나 국가를 바꾸기 전 이름이 남지 않게
Type: files; Name: "{group}\네트워크 공유기 교체 시 고정 IP 자동 재설정.lnk"
Type: files; Name: "{group}\Atur ulang IP tetap saat ganti router.lnk"
Type: files; Name: "{group}\Reset fixed IP after router change.lnk"
Type: files; Name: "{group}\매장 밖 관리자 PC 허용(VPN).lnk"
Type: files; Name: "{group}\Izinkan PC admin di luar toko (VPN).lnk"
Type: files; Name: "{group}\Allow admin PC outside the shop (VPN).lnk"
; 웹 화면 번들(index-<해시>.js/css)은 빌드마다 이름이 바뀌어, 다시 설치할 때마다 예전 파일이 쌓였다(v0.1.0~v0.1.7 238개).
; 설치 전에 각 앱의 assets 안 파일만 지운다 — 같은 설치가 새 번들 · index.html 을 다시 넣는다. assets 에는 번들만 있고
; 사진 · 광고(DB 옆 media) · downloads · tools · approval-sender.txt · app.asar 는 건드리지 않는다. Inno 와일드카드는 마지막 경로에만 되므로 앱마다 적는다
Type: files; Name: "{app}\resources\web\pos\assets\*"
Type: files; Name: "{app}\resources\web\admin\assets\*"
Type: files; Name: "{app}\resources\web\kds\assets\*"
Type: files; Name: "{app}\resources\web\table-order\assets\*"
Type: files; Name: "{app}\resources\web\owner\assets\*"

[Icons]
Name: "{autodesktop}\POSCraft Lite"; Filename: "{app}\POSCraft-Lite.exe"
; 관리자 권한 없이 켜지면 스크립트가 관리자 권한으로 다시 켜지고, -Pause 로 결과(실패면 오류)를 본 뒤 창을 닫는다
Name: "{group}\{code:ShortcutName|Rebind}"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\resources\tools\setup-network.ps1"" -RebindNewNetwork -Apply -Pause"; Check: IsStoreServerRole
; 매장 밖 관리자+DB PC 를 VPN(Tailscale 등, 100.64.0.0/10)으로 붙일 때 2-PC 메인 계산대 PC 에서 한 번 — 스크립트가 관리자 권한으로 다시 켜진다
; (1-PC 통합 PC 에는 관리자 PC 가 붙지 못하므로 넣지 않는다)
Name: "{group}\{code:ShortcutName|Vpn}"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\resources\tools\setup-network.ps1"" -AllowVpn -Apply -Pause"; Check: IsTwoPcMainRole

[Run]
Filename: "{app}\POSCraft-Lite.exe"; Description: "POSCraft Lite 실행"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; 프로그램을 지울 때 시작 메뉴 바로가기를 언어와 상관없이 모두 지운다
Type: files; Name: "{group}\네트워크 공유기 교체 시 고정 IP 자동 재설정.lnk"
Type: files; Name: "{group}\Atur ulang IP tetap saat ganti router.lnk"
Type: files; Name: "{group}\Reset fixed IP after router change.lnk"
Type: files; Name: "{group}\매장 밖 관리자 PC 허용(VPN).lnk"
Type: files; Name: "{group}\Izinkan PC admin di luar toko (VPN).lnk"
Type: files; Name: "{group}\Allow admin PC outside the shop (VPN).lnk"

[UninstallRun]
; 설치 때 연 방화벽 규칙 · 매장 밖 관리자 PC(VPN) 허용 규칙을 지운다 (보조 계산대 · KDS-PC 에는 규칙이 없어 아무 일도 없다)
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""Remove-NetFirewallRule -DisplayName 'POSCraft Lite Hub TCP','POSCraft Lite Discovery UDP','POSCraft Lite Hub TCP VPN' -ErrorAction SilentlyContinue"""; Flags: runhidden; RunOnceId: "RemovePosCraftFirewall"

[Code]
var
  RolePage: TInputOptionWizardPage;
  CountryPage: TInputOptionWizardPage;
  StartDataPage: TInputOptionWizardPage;
  NetConfigPage: TInputOptionWizardPage;
  NetDetailPage: TInputQueryWizardPage;
  KdsRolePage: TInputOptionWizardPage;
  HubTargetPage: TInputQueryWizardPage;
  DetectedCurrentIp: String;
  AutoHubUrl, AutoHubUid, AutoMacs, AutoMdns, AutoStoreName: String;
  HubSearched: Boolean;
  // 이 PC 에 이미 있는 설정 (없으면 빈 글자)
  ExistingRole, ExistingCountry: String;

// "키":"값" 꼴의 값을 꺼낸다 (설정 파일은 이 설치 파일이 쓴 단순한 JSON 이다)
function JsonStr(const Json, Key: String): String;
var
  P, Q: Integer;
  Needle: String;
begin
  Result := '';
  Needle := '"' + Key + '":"';
  P := Pos(Needle, Json);
  if P = 0 then Exit;
  P := P + Length(Needle);
  Q := P;
  while (Q <= Length(Json)) and (Json[Q] <> '"') do Q := Q + 1;
  Result := Copy(Json, P, Q - P);
end;

function ReadTextFile(const FileName: String): String;
var
  Raw: AnsiString;
begin
  Result := '';
  if FileExists(FileName) and LoadStringFromFile(FileName, Raw) then Result := String(Raw);
end;

function IsStoreServerRole(): Boolean;
begin
  Result := RolePage.Values[0] or RolePage.Values[1] or RolePage.Values[2];
end;

// 2-PC 메인 계산대 역할 — 매장 밖 관리자 PC(VPN) 허용 바로가기 (관리자+DB PC 가 붙는 곳은 이 역할뿐이다)
function IsTwoPcMainRole(): Boolean;
begin
  Result := RolePage.Values[1];
end;

function IsSubPosRole(): Boolean;
begin
  Result := RolePage.Values[3];
end;

function IsKdsRole(): Boolean;
begin
  Result := RolePage.Values[4];
end;

procedure DetectCurrentNetworkDefaults(var OutCurrentIp, OutMask, OutGateway, OutDns, OutAlias: String);
var
  DetectFile, PsCmd: String;
  Lines: TArrayOfString;
  ResultCode: Integer;
begin
  // 아래 값은 이 PC 의 주소를 읽지 못했을 때만 쓰는 기본값이다
  OutCurrentIp := '192.168.0.10';
  OutMask := '255.255.255.0';
  OutGateway := '192.168.0.1';
  OutDns := '8.8.8.8, 1.1.1.1';
  OutAlias := '';

  DetectFile := ExpandConstant('{tmp}\poscraft-net-detect.txt');
  PsCmd :=
    '$r = Get-NetRoute -DestinationPrefix "0.0.0.0/0" -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -First 1; ' +
    'if ($r) { ' +
    '  $idx = $r.InterfaceIndex; ' +
    '  $ad = Get-NetAdapter -InterfaceIndex $idx -ErrorAction SilentlyContinue; ' +
    '  $ip = Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike "169.254.*" } | Select-Object -First 1; ' +
    '  $dns = (Get-DnsClientServerAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue).ServerAddresses; ' +
    '  if ($ip) { ' +
    '    $plen = [int]$ip.PrefixLength; ' +
    '    $mInt = if ($plen -le 0) { 0 } else { ([uint32]::MaxValue -shl (32 - $plen)) }; ' +
    '    $mask = "$(($mInt -shr 24) -band 255).$(($mInt -shr 16) -band 255).$(($mInt -shr 8) -band 255).$($mInt -band 255)"; ' +
    '    $dnsTxt = if ($dns -and $dns.Count -gt 0) { $dns -join ", " } else { "8.8.8.8, 1.1.1.1" }; ' +
    '    @($ip.IPAddress, $mask, $r.NextHop, $dnsTxt, $ad.Name) | Set-Content -Path "' + DetectFile + '" -Encoding UTF8 ' +
    '  } ' +
    '}';

  if Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -Command "' + PsCmd + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
  begin
    if LoadStringsFromFile(DetectFile, Lines) and (GetArrayLength(Lines) >= 5) then
    begin
      if Trim(Lines[0]) <> '' then OutCurrentIp := Trim(Lines[0]);
      if Trim(Lines[1]) <> '' then OutMask := Trim(Lines[1]);
      if Trim(Lines[2]) <> '' then OutGateway := Trim(Lines[2]);
      if Trim(Lines[3]) <> '' then OutDns := Trim(Lines[3]);
      if Trim(Lines[4]) <> '' then OutAlias := Trim(Lines[4]);
    end;
  end;
end;

// 같은 공유기에서 메인 계산대를 찾는다 (UDP 41234 — 계산대 프로그램의 자동 찾기와 같은 신호)
procedure DiscoverMainHub();
var
  DetectFile, PsCmd: String;
  Lines: TArrayOfString;
  ResultCode: Integer;
begin
  AutoHubUrl := '';
  AutoHubUid := '';
  AutoMacs := '';
  AutoMdns := 'poscraft-main.local';
  AutoStoreName := '';

  DetectFile := ExpandConstant('{tmp}\poscraft-hub-discover.txt');
  DeleteFile(DetectFile);
  PsCmd :=
    '$udp = New-Object System.Net.Sockets.UdpClient; ' +
    '$udp.EnableBroadcast = $true; ' +
    '$udp.Client.ReceiveTimeout = 1200; ' +
    '$bytes = [Text.Encoding]::UTF8.GetBytes("POSCRAFT_LITE_DISCOVER_V1"); ' +
    'try { ' +
    '  $ep = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Broadcast, 41234); ' +
    '  [void]$udp.Send($bytes, $bytes.Length, $ep); ' +
    '  $rem = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0); ' +
    '  $rcv = $udp.Receive([ref]$rem); ' +
    '  $j = [Text.Encoding]::UTF8.GetString($rcv) | ConvertFrom-Json; ' +
    '  if ($j.mainPosUrl) { ' +
    '    @($j.mainPosUrl, $j.hubUid, ($j.macAddresses -join ","), $j.mdnsHostname, $j.storeName) | Set-Content -Path "' + DetectFile + '" -Encoding UTF8 ' +
    '  } ' +
    '} catch {} finally { $udp.Close() }';

  if Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -Command "' + PsCmd + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
  begin
    if LoadStringsFromFile(DetectFile, Lines) and (GetArrayLength(Lines) >= 5) then
    begin
      AutoHubUrl := Trim(Lines[0]);
      AutoHubUid := Trim(Lines[1]);
      AutoMacs := Trim(Lines[2]);
      if Trim(Lines[3]) <> '' then AutoMdns := Trim(Lines[3]);
      AutoStoreName := Trim(Lines[4]);
    end;
  end;
  HubSearched := True;
end;

procedure InitializeWizard;
var
  DefMask, DefGw, DefDns, DefAlias, RoleJson, HubJson, RoleNote: String;
begin
  DetectCurrentNetworkDefaults(DetectedCurrentIp, DefMask, DefGw, DefDns, DefAlias);
  HubSearched := False;
  AutoHubUrl := '';
  AutoMdns := 'poscraft-main.local';

  RoleJson := ReadTextFile(ExpandConstant('{userappdata}\POSCraft-Lite\device-role.json'));
  HubJson := ReadTextFile(ExpandConstant('{userappdata}\POSCraft-Lite\hub-connection.json'));
  ExistingRole := JsonStr(RoleJson, 'role');
  ExistingCountry := JsonStr(RoleJson, 'country');

  if ExistingRole <> '' then
    RoleNote := '이 PC 에는 이미 POSCraft Lite 가 설치되어 있어 지금 역할을 골라 두었습니다. 그대로 두면 프로그램만 새 버전으로 바뀌고 매장 자료는 그대로입니다.'
  else
    RoleNote := '매장에 PC 가 한 대면 첫 번째(1-PC 통합)를 고르면 됩니다. 태블릿(KDS · 테이블오더)과 사장님앱은 설치가 끝난 뒤 계산대의 설치 안내 화면에서 받습니다.';

  RolePage := CreateInputOptionPage(wpWelcome,
    '이 PC 의 역할 선택',
    '이 PC 를 매장에서 어떻게 쓸지 골라 주세요. (현재 내 IP ' + DetectedCurrentIp + ')',
    RoleNote,
    True, False);
  RolePage.Add('1-PC 통합: 이 PC 한 대에 [계산대 + 관리자 + DB] 모두 (권장)');
  RolePage.Add('2-PC 분리 (1/2): 이 PC 는 [메인 계산대]');
  RolePage.Add('2-PC 분리 (2/2): 이 PC 는 [관리자 화면 + DB]');
  RolePage.Add('보조 계산대: 메인 계산대에 붙는 두 번째 · 세 번째 계산대');
  RolePage.Add('KDS-PC: 주방 · 서빙 · 픽업 · 전체 모니터를 PC 모니터로');
  if ExistingRole = 'MAIN_POS_ONLY' then RolePage.Values[1] := True
  else if ExistingRole = 'ADMIN_DB_ONLY' then RolePage.Values[2] := True
  else if ExistingRole = 'SUB_POS' then RolePage.Values[3] := True
  else if Pos('KDS_', ExistingRole) = 1 then RolePage.Values[4] := True
  else RolePage.Values[0] := True;

  CountryPage := CreateInputOptionPage(RolePage.ID,
    '매장 운영 국가 선택',
    '세금·끝전 기준(한국 1원 절사 / 인니 100루피아 절사), 결제 수단 및 기본 5개 국어 순서가 설정됩니다.',
    '처음 설치(빈 DB)일 때만 쓰입니다. 이미 쓰던 매장 자료가 있으면 그 매장의 국가가 그대로 유지됩니다.',
    True, False);
  CountryPage.Add('대한민국 (KRW · 부가세 원단위 절사 기본 · VAN · PG · 간편결제 · 현금영수증)');
  CountryPage.Add('Indonesia (IDR · 최저단위 100 루피아 절사 기본 · QRIS · PG · 은행 EDC)');
  if ExistingCountry = 'ID' then CountryPage.Values[1] := True else CountryPage.Values[0] := True;

  // 시작 데이터: 처음 설치(빈 DB)일 때만 쓰인다. 이미 쓰던 DB 는 그대로 둔다
  StartDataPage := CreateInputOptionPage(CountryPage.ID,
    '시작 데이터',
    '처음 켤 때 매장에 넣어 둘 자료를 고릅니다.',
    '샘플 매장에는 K-떡 데모 메뉴(분류 13 · 상품 86 · 옵션 · 사진)와 광고·배너, 테이블 12개가 들어 있어 상품·옵션·광고를 어떻게 등록하는지 보고 따라 할 수 있습니다. 샘플은 나중에 관리자 웹의 [처음 설정]에서 직접 지울 수 있습니다(자동으로 지우지 않음). 빈 매장은 메뉴·테이블 없이 시작합니다. 이미 쓰던 매장 자료가 있으면 이 선택은 적용되지 않습니다.',
    True, False);
  StartDataPage.Add('샘플 매장으로 시작 (처음 써 보는 분께 권장 — 상품·옵션·광고 등록 예시 포함)');
  StartDataPage.Add('빈 매장으로 시작');
  StartDataPage.Values[0] := True;

  NetConfigPage := CreateInputOptionPage(StartDataPage.ID,
    '내부 네트워크 · 방화벽 설정',
    '같은 공유기의 태블릿·보조 계산대가 이 PC에 접속할 수 있도록 방화벽(TCP 4110/4120, UDP 41234 — 같은 공유기 대역만)을 엽니다.',
    '보조 계산대·KDS·테이블오더는 이 PC의 IP와 고유 지문(UID/MAC)을 기억하고, IP가 바뀌어도 자동으로 다시 찾아 연결합니다. 그래서 보통은 IP를 바꾸지 않아도 됩니다.',
    True, False);
  NetConfigPage.Add('IP는 지금 그대로 두고 방화벽만 열기 (권장 · 현재 내 IP ' + DetectedCurrentIp + ')');
  NetConfigPage.Add('이 PC의 IP를 고정(Fixed)으로 잠그고 방화벽 열기 (다음 화면에서 IP 지정)');
  NetConfigPage.Values[0] := True;

  NetDetailPage := CreateInputQueryPage(NetConfigPage.ID,
    '내 현재 IP 자동 확인 및 고정 IP(Fixed) 수정',
    '현재 이 PC의 실제 IP가 자동으로 입력되었습니다. 그대로 두거나 다른 IP로 변경하면 설치 스크립트에서 고정 IP(Fixed)로 처리합니다.',
    '192.168.* 외에 10.*, 172.* 등 모든 대역을 지원하며, 다른 IP로 수정할 경우 기존 기기와의 IP 충돌 여부를 자동으로 검사한 뒤 적용합니다.');
  NetDetailPage.Add('고정할 IP 주소 (현재 내 IP 자동 입력됨 · 변경 시 새 IP로 Fixed 처리):', False);
  NetDetailPage.Add('서브넷 마스크 또는 프리픽스 길이 (예: 255.255.255.0 / 255.255.0.0 / 24):', False);
  NetDetailPage.Add('기본 게이트웨이 주소:', False);
  NetDetailPage.Add('DNS 서버 주소 (콤마 구분):', False);
  NetDetailPage.Add('네트워크 어댑터 이름 (비워두면 기본 활성 랜카드/Wi-Fi 자동 선택):', False);
  NetDetailPage.Values[0] := DetectedCurrentIp;
  NetDetailPage.Values[1] := DefMask;
  NetDetailPage.Values[2] := DefGw;
  NetDetailPage.Values[3] := DefDns;
  NetDetailPage.Values[4] := DefAlias;

  KdsRolePage := CreateInputOptionPage(NetDetailPage.ID,
    'KDS 모니터 역할 선택 (4종)',
    '이 PC 모니터가 맡을 화면을 골라 주세요. (실행 후 위쪽 탭에서도 바꿀 수 있습니다)',
    '메인 계산대의 주소와 고유 지문(UID/MAC)을 기억해 평소에는 바로 연결되고, 공유기가 바뀌어도 스스로 다시 찾습니다.',
    True, False);
  KdsRolePage.Add('1. 주방 모니터 (PREP) — 조리 코너별 접수 · 조리중 · 완료 · 품절 전환');
  KdsRolePage.Add('2. 서빙 모니터 (SERVE) — 조리 완료된 홀 테이블 서빙 및 포장 호출번호 인계');
  KdsRolePage.Add('3. 픽업 모니터 (PICKUP) — 손님용 대형 전광판 (준비중 / 준비완료 2열 + 호출 음성)');
  KdsRolePage.Add('4. 전체 모니터 (MONITOR) — 관리자용 전 매장 주문 흐름 읽기 전용 현황판');
  if ExistingRole = 'KDS_SERVE' then KdsRolePage.Values[1] := True
  else if ExistingRole = 'KDS_PICKUP' then KdsRolePage.Values[2] := True
  else if ExistingRole = 'KDS_MONITOR' then KdsRolePage.Values[3] := True
  else KdsRolePage.Values[0] := True;

  HubTargetPage := CreateInputQueryPage(KdsRolePage.ID,
    '메인 계산대 주소 확인',
    '이 PC 가 연결할 메인 계산대 주소입니다. 설치 후 기억해 두고, 주소가 바뀌어도 스스로 다시 찾습니다.',
    '메인 계산대가 켜져 있으면 자동으로 찾아 채웁니다. 못 찾았으면 메인 계산대의 주소(예: http://10.109.38.225:4110)를 직접 적어 주세요. 비워 두면 프로그램이 켜질 때 스스로 찾습니다.');
  HubTargetPage.Add('메인 계산대 주소 (예: http://192.168.0.53:4110 / http://10.109.38.225:4110):', False);
  HubTargetPage.Add('메인 서버 고유 ID (자동 감지 · 공유기 교체 시 자동 추적용, 선택):', False);
  HubTargetPage.Add('메인 서버 MAC 주소 목록 (자동 감지 · 콤마 구분, 선택):', False);
  // 이미 기억해 둔 주소가 있으면 그대로 보여 준다
  HubTargetPage.Values[0] := JsonStr(HubJson, 'fixedHubUrl');
  HubTargetPage.Values[1] := JsonStr(HubJson, 'hubUid');
  HubTargetPage.Values[2] := JsonStr(HubJson, 'macCsv');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  // 매장 서버 역할(1~3)만: 국가 · 시작 데이터 · 네트워크
  if ((PageID = CountryPage.ID) or (PageID = NetConfigPage.ID)) and (not IsStoreServerRole()) then Result := True;
  // 2-PC 관리자+DB PC 는 메인 계산대와 연결할 때 메인 자료를 그대로 받으므로 시작 데이터를 고르지 않는다
  if (PageID = StartDataPage.ID) and ((not IsStoreServerRole()) or RolePage.Values[2]) then Result := True;
  if (PageID = NetDetailPage.ID) and ((not IsStoreServerRole()) or (not NetConfigPage.Values[1])) then Result := True;
  // KDS-PC 만: 모니터 역할 / 보조 계산대 · KDS-PC 만: 메인 계산대 주소
  if (PageID = KdsRolePage.ID) and (not IsKdsRole()) then Result := True;
  if (PageID = HubTargetPage.ID) and IsStoreServerRole() then Result := True;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;

  // 역할을 고른 직후: 같은 공유기의 메인 계산대를 한 번 찾아 본다 (무인 설치에서는 찾지 않는다)
  if (CurPageID = RolePage.ID) and (not WizardSilent()) then
  begin
    if not HubSearched then DiscoverMainHub();
    if IsStoreServerRole() then
    begin
      // 한 매장(한 공유기)에 메인 계산대는 하나여야 한다 — 이미 다른 PC 가 메인이면 알린다 (이 PC 자신 · 2-PC 관리자+DB 는 예외)
      if (AutoHubUrl <> '') and (not RolePage.Values[2]) and (Pos('//' + DetectedCurrentIp + ':', AutoHubUrl) = 0) then
      begin
        if MsgBox('같은 공유기에 이미 메인 계산대가 있습니다: ' + AutoStoreName + ' (' + AutoHubUrl + ')' + #13#10 + #13#10 +
          '한 매장에 메인 계산대(1-PC 통합 또는 2-PC 메인)는 하나여야 합니다. 둘이면 태블릿이 서로 다른 계산대에 붙을 수 있습니다.' + #13#10 +
          '이 PC 를 두 번째 계산대로 쓰려면 [보조 계산대]를, 관리자용으로 쓰려면 [2-PC 관리자 + DB]를 고르세요.' + #13#10 + #13#10 +
          '그래도 이 PC 를 메인 계산대로 설치할까요?', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDNO then
        begin
          Result := False;
          Exit;
        end;
      end;
    end
    else
    begin
      // 보조 계산대 · KDS-PC: 찾은 주소를 채운다 (이미 적혀 있으면 그대로 둔다)
      if (Trim(HubTargetPage.Values[0]) = '') and (AutoHubUrl <> '') then
      begin
        HubTargetPage.Values[0] := AutoHubUrl;
        HubTargetPage.Values[1] := AutoHubUid;
        HubTargetPage.Values[2] := AutoMacs;
      end;
    end;
  end;

  if (CurPageID = NetDetailPage.ID) and NetConfigPage.Values[1] then
  begin
    if Trim(NetDetailPage.Values[0]) = '' then
    begin
      MsgBox('고정할 IP 주소를 입력해 주세요.', mbError, MB_OK);
      Result := False;
      Exit;
    end;
    if Trim(NetDetailPage.Values[1]) = '' then
    begin
      MsgBox('서브넷 마스크(예: 255.255.255.0) 또는 프리픽스 길이(예: 24)를 입력해 주세요.', mbError, MB_OK);
      Result := False;
      Exit;
    end;
    if Trim(NetDetailPage.Values[2]) = '' then
    begin
      MsgBox('기본 게이트웨이 주소를 입력해 주세요.', mbError, MB_OK);
      Result := False;
      Exit;
    end;
  end;
end;

function SelectedRoleCode(): String;
begin
  if RolePage.Values[1] then Result := 'MAIN_POS_ONLY'
  else if RolePage.Values[2] then Result := 'ADMIN_DB_ONLY'
  else if RolePage.Values[3] then Result := 'SUB_POS'
  else if RolePage.Values[4] then
  begin
    if KdsRolePage.Values[1] then Result := 'KDS_SERVE'
    else if KdsRolePage.Values[2] then Result := 'KDS_PICKUP'
    else if KdsRolePage.Values[3] then Result := 'KDS_MONITOR'
    else Result := 'KDS_PREP';
  end
  else Result := 'ALL_IN_ONE';
end;

function SelectedPsNetRole(): String;
begin
  if RolePage.Values[1] then Result := 'MainPos'
  else if RolePage.Values[2] then Result := 'AdminDb'
  else Result := 'AllInOne';
end;

function SelectedCountryCode(): String;
begin
  if CountryPage.Values[1] then Result := 'ID'
  else Result := 'KR';
end;

// 시작 메뉴 바로가기 이름에 쓸 매장 국가 — 무인 재설치(설정 보존)는 이 PC 의 기존 국가, 그 밖에는 설치 화면에서 고른 국가
function ShortcutCountry(): String;
begin
  if WizardSilent() and (ExistingRole <> '') and (ExistingCountry <> '') then Result := ExistingCountry
  else Result := SelectedCountryCode();
end;

// 시작 메뉴 바로가기 이름 (매장 기본 언어 규칙과 같게: KR 한국어 · ID 인도네시아어 · 그 밖 영어)
// 이름을 바꾸면 위 [InstallDelete] · [UninstallDelete] 목록에도 넣는다
function ShortcutName(Param: String): String;
var
  C: String;
begin
  C := ShortcutCountry();
  if Param = 'Rebind' then
  begin
    if C = 'KR' then Result := '네트워크 공유기 교체 시 고정 IP 자동 재설정'
    else if C = 'ID' then Result := 'Atur ulang IP tetap saat ganti router'
    else Result := 'Reset fixed IP after router change';
  end
  else if Param = 'Vpn' then
  begin
    if C = 'KR' then Result := '매장 밖 관리자 PC 허용(VPN)'
    else if C = 'ID' then Result := 'Izinkan PC admin di luar toko (VPN)'
    else Result := 'Allow admin PC outside the shop (VPN)';
  end
  else Result := 'POSCraft Lite ' + Param;
end;

// Inno Setup 에는 BoolToStr 가 없다 — JSON 의 true/false 로 바꾼다
function BoolJson(B: Boolean): String;
begin
  if B then Result := 'true' else Result := 'false';
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  AppDataDir, ProgDir, JsonText, HubJson, PsArgs, AliasArg: String;
  KeepConfig: Boolean;
  ResultCode: Integer;
begin
  if CurStep = ssPostInstall then
  begin
    AppDataDir := ExpandConstant('{userappdata}\POSCraft-Lite');
    ProgDir := ExpandConstant('{commonappdata}\POSCraft-Lite');
    ForceDirectories(AppDataDir);
    // 무인 설치로 다시 까는 것(프로그램 업데이트)은 이 PC 의 역할 · 국가 · 계산대 주소 설정을 건드리지 않는다
    KeepConfig := WizardSilent() and (ExistingRole <> '');

    if IsStoreServerRole() then
    begin
      if not KeepConfig then
      begin
        JsonText :=
          '{"role":"' + SelectedRoleCode() +
          '","country":"' + SelectedCountryCode() +
          '","seedSample":' + BoolJson(not StartDataPage.Values[1]) +
          ',"staticIpEnabled":' + BoolJson(NetConfigPage.Values[1]) +
          ',"fixedIp":"' + Trim(NetDetailPage.Values[0]) +
          '","subnetMask":"' + Trim(NetDetailPage.Values[1]) +
          '","gateway":"' + Trim(NetDetailPage.Values[2]) +
          '","dnsServers":"' + Trim(NetDetailPage.Values[3]) + '"}';
        SaveStringToFile(AppDataDir + '\device-role.json', JsonText, False);
      end;

      // 방화벽은 항상 연다 — IP 를 그대로 두는 경우에도 태블릿이 접속할 수 있어야 한다
      Exec('powershell.exe',
        '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\resources\tools\setup-network.ps1') + '" -Role ' + SelectedPsNetRole() + ' -FirewallOnly -Apply',
        '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

      if NetConfigPage.Values[1] and (not KeepConfig) then
      begin
        AliasArg := '';
        if Trim(NetDetailPage.Values[4]) <> '' then
          AliasArg := ' -InterfaceAlias "' + Trim(NetDetailPage.Values[4]) + '"';

        PsArgs :=
          '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\resources\tools\setup-network.ps1') + '"' +
          ' -Role ' + SelectedPsNetRole() +
          ' -CustomIp "' + Trim(NetDetailPage.Values[0]) + '"' +
          ' -SubnetMask "' + Trim(NetDetailPage.Values[1]) + '"' +
          ' -Gateway "' + Trim(NetDetailPage.Values[2]) + '"' +
          ' -DnsServers "' + Trim(NetDetailPage.Values[3]) + '"' +
          AliasArg +
          ' -Apply';

        Exec('powershell.exe', PsArgs, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
      end;
    end
    else if not KeepConfig then
    begin
      // 보조 계산대 · KDS-PC: 역할과 메인 계산대 주소를 적어 둔다 (주소가 비어 있으면 프로그램이 켜질 때 스스로 찾는다)
      ForceDirectories(ProgDir);
      SaveStringToFile(AppDataDir + '\device-role.json', '{"role":"' + SelectedRoleCode() + '"}', False);
      HubJson :=
        '{"fixedHubUrl":"' + Trim(HubTargetPage.Values[0]) +
        '","hubUid":"' + Trim(HubTargetPage.Values[1]) +
        '","macCsv":"' + Trim(HubTargetPage.Values[2]) +
        '","mdnsHostname":"' + AutoMdns +
        '","storeName":"' + AutoStoreName + '"}';
      SaveStringToFile(AppDataDir + '\hub-connection.json', HubJson, False);
      SaveStringToFile(ProgDir + '\hub-connection.json', HubJson, False);
    end;
  end;
end;
