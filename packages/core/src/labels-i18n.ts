// 코어 공용 라벨 번역표 본체 (payments.ts · store-policies.ts · countries.ts 의 한국어 라벨 원문 → en / id / zh / ja).
//
// 화면은 `coreLabel(원문, 언어)` (i18n-labels.ts) 로 찾는다. 이 파일은 이름이 `-i18n.ts` 로 끝나서 한글 문구 검사에서 빠진다.
// - 고정 라벨은 아래 표에 원문 그대로를 키로 적는다.
// - 이미 다섯 언어 값이 있는 상수(상품 배지 nameI18n · 회원 동의문 consentI18n)는 그 값을 그대로 가져다 쓴다.
// - 지역 데이터로 만들어지는 인도네시아 세금 프로필 이름·설명, 결제 모듈 감지 문구(템플릿)는 아래에서 언어별 틀로 만들어 넣는다.
// 원본 상수 파일들은 이 파일을 가져오지 않는다 (순환 가져오기 금지).
import { listCountryProfiles } from './countries.js';
import { ID_QRIS_PROVIDERS, IdPaymentConfigSchema, KR_VAN_PROVIDERS, KrVanConfigSchema } from './payments.js';
import { DEFAULT_MEMBERSHIP_POLICY, DEFAULT_PRODUCT_LABELS } from './store-policies.js';

export interface CoreLabelText {
  en: string;
  id: string;
  zh: string;
  ja: string;
}

const L = (en: string, id: string, zh: string, ja: string): CoreLabelText => ({ en, id, zh, ja });
/** 고유명사처럼 네 언어가 같은 표기 */
const S = (all: string): CoreLabelText => L(all, all, all, all);

// ============================================================================
// 1. payments.ts — VAN · 간편결제 · PG · 카드사 · 은행 · 외부 선결제 채널 · 인니 EDC/QRIS
// ============================================================================
const PAYMENT_LABELS: Record<string, CoreLabelText> = {
  // VAN 사 이름
  '한국정보통신 (KICC · 이지체크)': L('Korea Information & Communications (KICC · EasyCheck)', 'Korea Information & Communications (KICC · EasyCheck)', '韩国信息通信 (KICC · EasyCheck)', '韓国情報通信 (KICC · EasyCheck)'),
  'NICE정보통신 (나이스체크)': L('NICE Information & Telecommunication (NICE Check)', 'NICE Information & Telecommunication (NICE Check)', 'NICE信息通信 (NICE Check)', 'NICE情報通信 (NICE Check)'),
  '케이에스넷 (KSNET)': S('KSNET'),
  '스마트로 (Smartro)': S('Smartro'),
  'KIS정보통신': L('KIS Information & Communication', 'KIS Information & Communication', 'KIS信息通信', 'KIS情報通信'),
  '한국신용카드결제 (KOCES)': L('Korea Credit Card Payment (KOCES)', 'Korea Credit Card Payment (KOCES)', '韩国信用卡结算 (KOCES)', '韓国信用カード決済 (KOCES)'),
  '코밴 (KOVAN)': S('KOVAN'),
  '섹타나인 (구 SPC네트웍스)': L('SECTANINE (formerly SPC Networks)', 'SECTANINE (dahulu SPC Networks)', 'SECTANINE（原 SPC Networks）', 'SECTANINE（旧 SPCネットワークス）'),
  '파이서브코리아 (구 FDK)': L('Fiserv Korea (formerly FDK)', 'Fiserv Korea (dahulu FDK)', 'Fiserv Korea（原 FDK）', 'ファイサーブコリア（旧 FDK）'),
  'NHN KCP (오프라인 VAN)': L('NHN KCP (offline VAN)', 'NHN KCP (VAN offline)', 'NHN KCP（线下 VAN）', 'NHN KCP（オフラインVAN）'),
  '다우데이타 (키움페이 · 페이조아)': L('Daou Data (Kiwoom Pay · PayJoa)', 'Daou Data (Kiwoom Pay · PayJoa)', 'Daou Data（Kiwoom Pay · PayJoa）', 'ダウデータ（キウムペイ · ペイジョア）'),
  '제이티넷 (JTNet)': S('JTNet'),
  '토스페이먼츠 POS / 토스플레이스': L('Toss Payments POS / Toss Place', 'Toss Payments POS / Toss Place', 'Toss Payments POS / Toss Place', 'トスペイメンツ POS / トスプレイス'),
  '단말기 단독승인 (수기 기록 모드)': L('Standalone terminal approval (manual entry mode)', 'Persetujuan terminal mandiri (mode catat manual)', '终端独立授权（手动记录模式）', '端末単独承認（手入力記録モード）'),
  // VAN 에이전트 안내
  'KSCAT 에이전트 (27015)': L('KSCAT agent (27015)', 'Agen KSCAT (27015)', 'KSCAT 代理程序 (27015)', 'KSCAT エージェント (27015)'),
  'SmtAgent / SmartroVCat · 프리패스 CAT': S('SmtAgent / SmartroVCat · Freepass CAT'),
  'KocesICPos 로컬 에이전트': L('KocesICPos local agent', 'Agen lokal KocesICPos', 'KocesICPos 本地代理程序', 'KocesICPos ローカルエージェント'),
  'KOVAN VCat 에이전트': L('KOVAN VCat agent', 'Agen KOVAN VCat', 'KOVAN VCat 代理程序', 'KOVAN VCat エージェント'),
  'SPC IC VAN Agent / 해피포인트 연계': L('SPC IC VAN Agent / Happy Point integration', 'SPC IC VAN Agent / integrasi Happy Point', 'SPC IC VAN Agent / Happy Point 积分联动', 'SPC IC VAN Agent / ハッピーポイント連携'),
  'Finpay V-Cat 에이전트 · CAT': L('Finpay V-Cat agent · CAT', 'Agen Finpay V-Cat · CAT', 'Finpay V-Cat 代理程序 · CAT', 'Finpay V-Cat エージェント · CAT'),
  'KCPPOS / KCP_SECU 에이전트 · CAT': L('KCPPOS / KCP_SECU agent · CAT', 'Agen KCPPOS / KCP_SECU · CAT', 'KCPPOS / KCP_SECU 代理程序 · CAT', 'KCPPOS / KCP_SECU エージェント · CAT'),
  'KiwoomPOS 에이전트 · CAT': L('KiwoomPOS agent · CAT', 'Agen KiwoomPOS · CAT', 'KiwoomPOS 代理程序 · CAT', 'KiwoomPOS エージェント · CAT'),
  'tPayDaemon / JTPos 에이전트 · CAT': L('tPayDaemon / JTPos agent · CAT', 'Agen tPayDaemon / JTPos · CAT', 'tPayDaemon / JTPos 代理程序 · CAT', 'tPayDaemon / JTPos エージェント · CAT'),
  'TossPaymentsPOS 모듈 · Toss Front LAN/Serial 브릿지': L('TossPaymentsPOS module · Toss Front LAN/Serial bridge', 'Modul TossPaymentsPOS · bridge LAN/Serial Toss Front', 'TossPaymentsPOS 模块 · Toss Front LAN/串口桥接', 'TossPaymentsPOS モジュール · Toss Front LAN/シリアルブリッジ'),
  '무선단말기·비연동 CAT 승인 후 POS에 금액·승인번호만 기록': L(
    'After approval on a wireless or non-integrated CAT terminal, record only the amount and approval number in the POS',
    'Setelah disetujui di terminal nirkabel/CAT tanpa integrasi, catat hanya nominal dan nomor persetujuan di POS',
    '在无线终端或未联动的 CAT 上授权后，仅在 POS 中记录金额和授权号',
    '無線端末・非連動CATで承認後、POSには金額と承認番号のみ記録',
  ),
  // 간편결제 이름 · 설명
  '삼성페이 · 애플페이 · 컨택리스': L('Samsung Pay · Apple Pay · Contactless', 'Samsung Pay · Apple Pay · Nirkontak', 'Samsung Pay · Apple Pay · 非接触支付', 'Samsung Pay · Apple Pay · タッチ決済'),
  '일반 신용카드(EMV/MST) 단말 터치와 동일 전문': L('Same message format as a regular credit card (EMV/MST) tap', 'Format pesan sama dengan tap kartu kredit biasa (EMV/MST)', '与普通信用卡（EMV/MST）终端感应报文相同', '通常のクレジットカード（EMV/MST）タッチと同じ電文'),
  '카카오페이': L('KakaoPay', 'KakaoPay', 'KakaoPay', 'カカオペイ'),
  '바코드 스캔(CPM) 및 소호결제 QR': L('Barcode scan (CPM) and SOHO payment QR', 'Pindai barcode (CPM) dan QR pembayaran SOHO', '条码扫描（CPM）及小商户收款二维码', 'バーコードスキャン（CPM）および小規模事業者決済QR'),
  '네이버페이 현장결제': L('Naver Pay in-store', 'Naver Pay di toko', 'Naver Pay 线下支付', 'NAVER Pay 店頭決済'),
  '고객 앱 QR/바코드 스캔': L("Scan the customer's app QR/barcode", 'Pindai QR/barcode dari aplikasi pelanggan', '扫描顾客 App 的二维码/条码', '顧客アプリのQR/バーコードをスキャン'),
  '제로페이 · 지역사랑상품권': L('ZeroPay · Local gift vouchers', 'ZeroPay · Voucher daerah', 'ZeroPay · 地方消费券', 'ゼロペイ · 地域商品券'),
  '서울페이+·동백전·인천e음·경기지역화폐 등 지자체 상품권 통합': L(
    'Unified local-government vouchers: Seoul Pay+, Dongbaekjeon, Incheon e-Eum, Gyeonggi local currency, etc.',
    'Gabungan voucher pemda: Seoul Pay+, Dongbaekjeon, Incheon e-Eum, mata uang lokal Gyeonggi, dll.',
    '整合首尔Pay+、东柏钱、仁川e音、京畿地域货币等地方政府消费券',
    'ソウルペイ+・東柏銭・仁川eウム・京畿地域通貨など自治体商品券を統合',
  ),
  '토스페이': L('Toss Pay', 'Toss Pay', 'Toss Pay', 'トスペイ'),
  '고객 앱 바코드/QR 스캔': L("Scan the customer's app barcode/QR", 'Pindai barcode/QR dari aplikasi pelanggan', '扫描顾客 App 的条码/二维码', '顧客アプリのバーコード/QRをスキャン'),
  '페이코 (PAYCO · 식권 포함)': L('PAYCO (incl. meal vouchers)', 'PAYCO (termasuk voucher makan)', 'PAYCO（含餐券）', 'PAYCO（食券含む）'),
  '페이코 포인트·카드·기업식권 바코드': L('PAYCO points, cards and corporate meal voucher barcodes', 'Barcode poin, kartu, dan voucher makan perusahaan PAYCO', 'PAYCO 积分·银行卡·企业餐券条码', 'PAYCOポイント・カード・企業食券バーコード'),
  '국내 카드사 공통 앱카드': L("Korean card issuers' app card", 'Kartu aplikasi penerbit kartu Korea', '韩国发卡机构通用 App 卡', '国内カード会社共通アプリカード'),
  'KB Pay·신한 SOL페이·현대·삼성 앱카드 바코드': L('KB Pay, Shinhan SOL Pay, Hyundai and Samsung app card barcodes', 'Barcode kartu aplikasi KB Pay, Shinhan SOL Pay, Hyundai, Samsung', 'KB Pay · 新韩 SOL Pay · 现代 · 三星 App 卡条码', 'KB Pay・新韓SOLペイ・現代・サムスン アプリカードバーコード'),
  '알리페이+ (Alipay+ 글로벌)': L('Alipay+ (global)', 'Alipay+ (global)', 'Alipay+（全球）', 'Alipay+（グローバル）'),
  '중국 Alipay · 홍콩 · 동남아(GCash·Touch’n Go·TrueMoney) 통합': L(
    'Unified: China Alipay, Hong Kong, Southeast Asia (GCash, Touch’n Go, TrueMoney)',
    'Gabungan: Alipay Tiongkok, Hong Kong, Asia Tenggara (GCash, Touch’n Go, TrueMoney)',
    '整合中国支付宝 · 香港 · 东南亚（GCash · Touch’n Go · TrueMoney）',
    '中国Alipay・香港・東南アジア（GCash・Touch’n Go・TrueMoney）を統合',
  ),
  '위챗페이 (WeChat Pay)': L('WeChat Pay', 'WeChat Pay', '微信支付', 'WeChat Pay'),
  '중화권 관광객 QR 결제': L('QR payment for Chinese-speaking tourists', 'Pembayaran QR untuk wisatawan berbahasa Mandarin', '面向华语地区游客的二维码支付', '中華圏観光客向けQR決済'),
  '유니온페이 QR (은련)': L('UnionPay QR', 'UnionPay QR', '银联二维码', '銀聯QR (UnionPay)'),
  '은련 앱 QR/바코드 결제': L('UnionPay app QR/barcode payment', 'Pembayaran QR/barcode aplikasi UnionPay', '银联 App 二维码/条码支付', '銀聯アプリのQR/バーコード決済'),
  // PG 사 이름 · 안내 · 입력 항목
  '토스페이먼츠': L('Toss Payments', 'Toss Payments', 'Toss Payments', 'トスペイメンツ'),
  '토스페이먼츠 개발자센터 API 개별 연동키 (Client / Secret Key)': L('Toss Payments Developer Center API keys (Client / Secret Key)', 'Kunci API dari Toss Payments Developer Center (Client / Secret Key)', 'Toss Payments 开发者中心 API 密钥（Client / Secret Key）', 'トスペイメンツ開発者センターのAPI連携キー（Client / Secret Key）'),
  '상점 아이디 (MID)': L('Merchant ID (MID)', 'ID merchant (MID)', '商户 ID（MID）', '加盟店ID（MID）'),
  '클라이언트 키 (Client Key)': L('Client Key', 'Client Key', '客户端密钥（Client Key）', 'クライアントキー（Client Key）'),
  '시크릿 키 (Secret Key)': L('Secret Key', 'Secret Key', '密钥（Secret Key）', 'シークレットキー（Secret Key）'),
  '웹훅 보안키 (Webhook Secret)': L('Webhook Secret', 'Kunci keamanan webhook (Webhook Secret)', 'Webhook 安全密钥（Webhook Secret）', 'Webhookセキュリティキー（Webhook Secret）'),
  'NHN KCP 파트너 사이트 발급 5자리 사이트코드(Site CD) 및 사이트키': L('5-character Site CD and Site Key issued on the NHN KCP partner site', 'Site CD 5 karakter dan Site Key dari situs mitra NHN KCP', 'NHN KCP 合作伙伴网站签发的 5 位站点代码（Site CD）及站点密钥', 'NHN KCPパートナーサイト発行の5桁サイトコード（Site CD）とサイトキー'),
  '사이트 코드 (Site CD · 5자리)': L('Site code (Site CD · 5 characters)', 'Kode situs (Site CD · 5 karakter)', '站点代码（Site CD · 5 位）', 'サイトコード（Site CD · 5桁）'),
  '사이트 키 (Site Key)': L('Site Key', 'Kunci situs (Site Key)', '站点密钥（Site Key）', 'サイトキー（Site Key）'),
  '취소/매입 비밀번호 (선택)': L('Cancel/settlement password (optional)', 'Kata sandi pembatalan/penyelesaian (opsional)', '取消/请款密码（可选）', '取消・売上確定パスワード（任意）'),
  '취소용 인증 비밀번호': L('Password for cancellations', 'Kata sandi otorisasi pembatalan', '取消用验证密码', '取消用認証パスワード'),
  'KG이니시스': L('KG Inicis', 'KG Inicis', 'KG Inicis', 'KGイニシス'),
  'KG이니시스 상점관리자 10자리 MID 및 웹표준 사인키 / INIAPI 키': L('10-character MID from the KG Inicis merchant admin and web-standard sign key / INIAPI key', 'MID 10 karakter dari admin merchant KG Inicis dan sign key standar web / kunci INIAPI', 'KG Inicis 商户后台 10 位 MID 及网页标准签名密钥 / INIAPI 密钥', 'KGイニシス加盟店管理者の10桁MIDとWeb標準サインキー / INIAPIキー'),
  '상점 아이디 (MID · 10자리)': L('Merchant ID (MID · 10 characters)', 'ID merchant (MID · 10 karakter)', '商户 ID（MID · 10 位）', '加盟店ID（MID · 10桁）'),
  '웹표준 사인키 (SignKey)': L('Web-standard sign key (SignKey)', 'Sign key standar web (SignKey)', '网页标准签名密钥（SignKey）', 'Web標準サインキー（SignKey）'),
  'INIAPI 대칭키 (취소·조회용 Key)': L('INIAPI symmetric key (for cancel/inquiry)', 'Kunci simetris INIAPI (untuk batal/cek)', 'INIAPI 对称密钥（取消·查询用）', 'INIAPI対称キー（取消・照会用）'),
  '나이스페이먼츠': L('NICE Payments', 'NICE Payments', 'NICE Payments', 'ナイスペイメンツ'),
  '나이스페이먼츠 가맹점 관리자 MID 및 88자리 상점키(Merchant Key)': L('MID from the NICE Payments merchant admin and 88-character Merchant Key', 'MID dari admin merchant NICE Payments dan Merchant Key 88 karakter', 'NICE Payments 商户后台 MID 及 88 位商户密钥（Merchant Key）', 'ナイスペイメンツ加盟店管理者のMIDと88桁の加盟店キー（Merchant Key）'),
  '상점 암호화키 (Merchant Key)': L('Merchant encryption key (Merchant Key)', 'Kunci enkripsi merchant (Merchant Key)', '商户加密密钥（Merchant Key）', '加盟店暗号化キー（Merchant Key）'),
  '취소 비밀번호': L('Cancellation password', 'Kata sandi pembatalan', '取消密码', '取消パスワード'),
  '망취소·환불 비밀번호': L('Network-cancel/refund password', 'Kata sandi pembatalan jaringan/refund', '网络取消·退款密码', '網取消・返金パスワード'),
  '스마트로 PG': S('Smartro PG'),
  '스마트로 온라인 PG 가맹점 MID 및 상점키(Merchant Key)': L('Smartro online PG merchant MID and Merchant Key', 'MID merchant PG online Smartro dan Merchant Key', 'Smartro 在线 PG 商户 MID 及商户密钥（Merchant Key）', 'Smartro オンラインPG加盟店MIDと加盟店キー（Merchant Key）'),
  '스마트로 MID': S('Smartro MID'),
  '상점 연동키 (Merchant Key)': L('Merchant integration key (Merchant Key)', 'Kunci integrasi merchant (Merchant Key)', '商户对接密钥（Merchant Key）', '加盟店連携キー（Merchant Key）'),
  '스마트로 발급 상점키': L('Merchant key issued by Smartro', 'Kunci merchant dari Smartro', 'Smartro 签发的商户密钥', 'Smartro発行の加盟店キー'),
  '거래취소 비밀번호': L('Transaction cancellation password', 'Kata sandi pembatalan transaksi', '交易取消密码', '取引取消パスワード'),
  'KSNET 페이게이트 상점아이디(Store ID) 및 암호화 인증키': L('KSNET PayGate Store ID and encryption auth key', 'Store ID KSNET PayGate dan kunci autentikasi enkripsi', 'KSNET PayGate 商户 ID（Store ID）及加密认证密钥', 'KSNETペイゲートの加盟店ID（Store ID）と暗号化認証キー'),
  'KSNET 상점 아이디 (Store ID)': L('KSNET Store ID', 'ID toko KSNET (Store ID)', 'KSNET 商户 ID（Store ID）', 'KSNET 加盟店ID（Store ID）'),
  '연동 암호화키 (Auth Key)': L('Integration encryption key (Auth Key)', 'Kunci enkripsi integrasi (Auth Key)', '对接加密密钥（Auth Key）', '連携暗号化キー（Auth Key）'),
  'KSNET 발급 연동키': L('Integration key issued by KSNET', 'Kunci integrasi dari KSNET', 'KSNET 签发的对接密钥', 'KSNET発行の連携キー'),
  'KICC 이지페이': S('KICC EasyPay'),
  'KICC EasyPay 8.0 몰 아이디(Mall ID) 및 암호화 인증키': L('KICC EasyPay 8.0 Mall ID and encryption auth key', 'Mall ID KICC EasyPay 8.0 dan kunci autentikasi enkripsi', 'KICC EasyPay 8.0 商城 ID（Mall ID）及加密认证密钥', 'KICC EasyPay 8.0 モールID（Mall ID）と暗号化認証キー'),
  '이지페이 몰 아이디 (Mall ID · 8자리)': L('EasyPay Mall ID (8 characters)', 'Mall ID EasyPay (8 karakter)', 'EasyPay 商城 ID（Mall ID · 8 位）', 'EasyPay モールID（Mall ID · 8桁）'),
  '이지페이 비밀키 (Secret Key)': L('EasyPay Secret Key', 'Kunci rahasia EasyPay (Secret Key)', 'EasyPay 私钥（Secret Key）', 'EasyPay 秘密キー（Secret Key）'),
  'KIS정보통신 PG': L('KIS Information & Communication PG', 'KIS Information & Communication PG', 'KIS信息通信 PG', 'KIS情報通信 PG'),
  'KIS PG 온라인 상점 MID 및 API 인증키': L('KIS PG online merchant MID and API auth key', 'MID merchant online KIS PG dan kunci autentikasi API', 'KIS PG 在线商户 MID 及 API 认证密钥', 'KIS PG オンライン加盟店MIDとAPI認証キー'),
  'KIS 상점 아이디 (MID)': L('KIS Merchant ID (MID)', 'ID merchant KIS (MID)', 'KIS 商户 ID（MID）', 'KIS 加盟店ID（MID）'),
  'API 인증키 (Merchant Key)': L('API auth key (Merchant Key)', 'Kunci autentikasi API (Merchant Key)', 'API 认证密钥（Merchant Key）', 'API認証キー（Merchant Key）'),
  'KIS 발급 인증키': L('Auth key issued by KIS', 'Kunci autentikasi dari KIS', 'KIS 签发的认证密钥', 'KIS発行の認証キー'),
  '키움페이 (다우데이타)': L('Kiwoom Pay (Daou Data)', 'Kiwoom Pay (Daou Data)', 'Kiwoom Pay（Daou Data）', 'キウムペイ（ダウデータ）'),
  '키움페이 가맹점 CPID 및 암호화 통신키': L('Kiwoom Pay merchant CPID and encrypted communication key', 'CPID merchant Kiwoom Pay dan kunci komunikasi terenkripsi', 'Kiwoom Pay 商户 CPID 及加密通信密钥', 'キウムペイ加盟店CPIDと暗号化通信キー'),
  '키움페이 가맹점 코드 (CPID)': L('Kiwoom Pay merchant code (CPID)', 'Kode merchant Kiwoom Pay (CPID)', 'Kiwoom Pay 商户代码（CPID）', 'キウムペイ加盟店コード（CPID）'),
  '암호화 통신키 (Auth Key)': L('Encrypted communication key (Auth Key)', 'Kunci komunikasi terenkripsi (Auth Key)', '加密通信密钥（Auth Key）', '暗号化通信キー（Auth Key）'),
  '키움페이 암호화키': L('Kiwoom Pay encryption key', 'Kunci enkripsi Kiwoom Pay', 'Kiwoom Pay 加密密钥', 'キウムペイ暗号化キー'),
  '다날': L('Danal', 'Danal', 'Danal', 'ダナル'),
  '다날 상점 관리자 CPID 및 CPPWD / CryptoKey 설정': L('CPID and CPPWD / CryptoKey settings from the Danal merchant admin', 'Pengaturan CPID serta CPPWD / CryptoKey dari admin merchant Danal', 'Danal 商户后台 CPID 及 CPPWD / CryptoKey 设置', 'ダナル加盟店管理者のCPIDとCPPWD / CryptoKey設定'),
  '다날 가맹점 코드 (CPID)': L('Danal merchant code (CPID)', 'Kode merchant Danal (CPID)', 'Danal 商户代码（CPID）', 'ダナル加盟店コード（CPID）'),
  '암호화 키 (CPPWD / CryptoKey)': L('Encryption key (CPPWD / CryptoKey)', 'Kunci enkripsi (CPPWD / CryptoKey)', '加密密钥（CPPWD / CryptoKey）', '暗号化キー（CPPWD / CryptoKey）'),
  '다날 발급 암호화 키': L('Encryption key issued by Danal', 'Kunci enkripsi dari Danal', 'Danal 签发的加密密钥', 'ダナル発行の暗号化キー'),
  '헥토파이낸셜 (내통장결제)': L('Hecto Financial (direct bank account payment)', 'Hecto Financial (pembayaran rekening langsung)', 'Hecto Financial（账户直付）', 'ヘクトフィナンシャル（口座決済）'),
  '헥토파이낸셜(구 세틀뱅크) 가맹점 코드 및 라이선스 인증키': L('Hecto Financial (formerly Settlebank) merchant code and license auth key', 'Kode merchant Hecto Financial (dahulu Settlebank) dan kunci lisensi', 'Hecto Financial（原 Settlebank）商户代码及许可证认证密钥', 'ヘクトフィナンシャル（旧セトルバンク）加盟店コードとライセンス認証キー'),
  '가맹점 코드 (MID)': L('Merchant code (MID)', 'Kode merchant (MID)', '商户代码（MID）', '加盟店コード（MID）'),
  '라이선스 인증키 (License Key)': L('License Key', 'Kunci lisensi (License Key)', '许可证认证密钥（License Key）', 'ライセンス認証キー（License Key）'),
  '헥토파이낸셜 인증키': L('Hecto Financial auth key', 'Kunci autentikasi Hecto Financial', 'Hecto Financial 认证密钥', 'ヘクトフィナンシャル認証キー'),
  '암호화 키 (AES Key)': L('Encryption key (AES Key)', 'Kunci enkripsi (AES Key)', '加密密钥（AES Key）', '暗号化キー（AES Key）'),
  '헥토파이낸셜 AES 키': L('Hecto Financial AES key', 'Kunci AES Hecto Financial', 'Hecto Financial AES 密钥', 'ヘクトフィナンシャル AESキー'),
  '포트원 (PortOne V2 통합 중계)': L('PortOne (V2 unified gateway)', 'PortOne (gateway terpadu V2)', 'PortOne（V2 统一中转）', 'ポートワン（PortOne V2 統合中継）'),
  '포트원 V2 콘솔 Store ID · Channel Key · API Secret 기반 복수 PG 라우팅': L('Multi-PG routing based on the PortOne V2 console Store ID · Channel Key · API Secret', 'Routing multi-PG berbasis Store ID · Channel Key · API Secret dari konsol PortOne V2', '基于 PortOne V2 控制台 Store ID · Channel Key · API Secret 的多 PG 路由', 'PortOne V2 コンソールの Store ID · Channel Key · API Secret による複数PGルーティング'),
  '상점 ID (Store ID)': L('Store ID', 'ID toko (Store ID)', '商户 ID（Store ID）', 'ストアID（Store ID）'),
  '채널 키 (Channel Key)': L('Channel Key', 'Kunci kanal (Channel Key)', '渠道密钥（Channel Key）', 'チャネルキー（Channel Key）'),
  '웹훅 시크릿 (Webhook Secret)': L('Webhook Secret', 'Rahasia webhook (Webhook Secret)', 'Webhook 密钥（Webhook Secret）', 'Webhookシークレット（Webhook Secret）'),
  // 카드사
  '신한카드': L('Shinhan Card', 'Shinhan Card', '新韩卡', '新韓カード'),
  '삼성카드': L('Samsung Card', 'Samsung Card', '三星卡', 'サムスンカード'),
  '현대카드': L('Hyundai Card', 'Hyundai Card', '现代卡', '現代カード'),
  'KB국민카드': L('KB Kookmin Card', 'KB Kookmin Card', 'KB国民卡', 'KB国民カード'),
  '롯데카드': L('Lotte Card', 'Lotte Card', '乐天卡', 'ロッテカード'),
  '우리카드': L('Woori Card', 'Woori Card', '友利卡', 'ウリカード'),
  '하나카드': L('Hana Card', 'Hana Card', '韩亚卡', 'ハナカード'),
  'BC카드': L('BC Card', 'BC Card', 'BC卡', 'BCカード'),
  'NH농협카드': L('NH NongHyup Card', 'NH NongHyup Card', 'NH农协卡', 'NH農協カード'),
  'IBK기업은행카드': L('IBK Industrial Bank Card', 'IBK Industrial Bank Card', 'IBK企业银行卡', 'IBK企業銀行カード'),
  'Sh수협카드': L('Sh Suhyup Card', 'Sh Suhyup Card', 'Sh水协卡', 'Sh水協カード'),
  '한국씨티카드': L('Citi Card Korea', 'Citi Card Korea', '韩国花旗卡', '韓国シティカード'),
  '광주카드': L('Kwangju Bank Card', 'Kwangju Bank Card', '光州银行卡', '光州カード'),
  '전북카드': L('Jeonbuk Bank Card', 'Jeonbuk Bank Card', '全北银行卡', '全北カード'),
  '제주카드': L('Jeju Bank Card', 'Jeju Bank Card', '济州银行卡', '済州カード'),
  '우체국체크': L('Korea Post Check Card', 'Korea Post Check Card', '韩国邮政借记卡', '郵便局チェックカード'),
  '새마을금고체크': L('MG Saemaul Check Card', 'MG Saemaul Check Card', 'MG新村金库借记卡', 'セマウル金庫チェックカード'),
  '신협체크': L('Shinhyup (CU) Check Card', 'Shinhyup (CU) Check Card', '信协借记卡', '信協チェックカード'),
  '저축은행체크': L('Savings Bank Check Card', 'Savings Bank Check Card', '储蓄银行借记卡', '貯蓄銀行チェックカード'),
  '카카오뱅크카드': L('KakaoBank Card', 'KakaoBank Card', 'KakaoBank 卡', 'カカオバンクカード'),
  '케이뱅크카드': L('K bank Card', 'K bank Card', 'K bank 卡', 'Kバンクカード'),
  '토스뱅크카드': L('Toss Bank Card', 'Toss Bank Card', 'Toss Bank 卡', 'トスバンクカード'),
  'UnionPay(은련)': L('UnionPay', 'UnionPay', '银联 (UnionPay)', '銀聯 (UnionPay)'),
  // 은행 (금융결제원 코드)
  'KB국민은행': L('KB Kookmin Bank', 'KB Kookmin Bank', 'KB国民银行', 'KB国民銀行'),
  '신한은행': L('Shinhan Bank', 'Shinhan Bank', '新韩银行', '新韓銀行'),
  '우리은행': L('Woori Bank', 'Woori Bank', '友利银行', 'ウリ銀行'),
  '하나은행': L('Hana Bank', 'Hana Bank', '韩亚银行', 'ハナ銀行'),
  'NH농협은행': L('NH NongHyup Bank', 'NH NongHyup Bank', 'NH农协银行', 'NH農協銀行'),
  '지역농·축협': L('Local NongHyup / livestock co-ops', 'Koperasi pertanian/peternakan lokal', '地区农协·畜协', '地域農協・畜協'),
  'IBK기업은행': L('IBK Industrial Bank of Korea', 'IBK Industrial Bank of Korea', 'IBK企业银行', 'IBK企業銀行'),
  'KDB산업은행': L('KDB Korea Development Bank', 'KDB Korea Development Bank', 'KDB产业银行', 'KDB産業銀行'),
  'Sh수협은행': L('Sh Suhyup Bank', 'Sh Suhyup Bank', 'Sh水协银行', 'Sh水協銀行'),
  'SC제일은행': L('SC First Bank', 'SC First Bank', '渣打第一银行', 'SC第一銀行'),
  '한국씨티은행': L('Citibank Korea', 'Citibank Korea', '韩国花旗银行', '韓国シティ銀行'),
  '카카오뱅크': L('KakaoBank', 'KakaoBank', 'KakaoBank', 'カカオバンク'),
  '케이뱅크': L('K bank', 'K bank', 'K bank', 'Kバンク'),
  '토스뱅크': L('Toss Bank', 'Toss Bank', 'Toss Bank', 'トスバンク'),
  'iM뱅크(대구)': L('iM Bank (Daegu)', 'iM Bank (Daegu)', 'iM银行（大邱）', 'iMバンク（大邱）'),
  '부산은행': L('Busan Bank', 'Busan Bank', '釜山银行', '釜山銀行'),
  '경남은행': L('Kyongnam Bank', 'Kyongnam Bank', '庆南银行', '慶南銀行'),
  '광주은행': L('Kwangju Bank', 'Kwangju Bank', '光州银行', '光州銀行'),
  '전북은행': L('Jeonbuk Bank', 'Jeonbuk Bank', '全北银行', '全北銀行'),
  '제주은행': L('Jeju Bank', 'Jeju Bank', '济州银行', '済州銀行'),
  '새마을금고': L('MG Saemaul Geumgo', 'MG Saemaul Geumgo', 'MG新村金库', 'セマウル金庫'),
  '신협': L('Shinhyup (Credit Union)', 'Shinhyup (Credit Union)', '信协', '信協'),
  '저축은행': L('Savings bank', 'Bank tabungan', '储蓄银行', '貯蓄銀行'),
  '우체국': L('Korea Post', 'Pos Korea', '韩国邮政', '郵便局'),
  // 배달앱 · 예약앱 외부 선결제 채널
  '배달의민족 선결제': L('Baemin prepaid', 'Prabayar Baemin', 'Baemin（配达民族）预付', '配達の民族 前払い'),
  '쿠팡이츠 선결제': L('Coupang Eats prepaid', 'Prabayar Coupang Eats', 'Coupang Eats 预付', 'クーパンイーツ 前払い'),
  '요기요 선결제': L('Yogiyo prepaid', 'Prabayar Yogiyo', 'Yogiyo 预付', 'ヨギヨ 前払い'),
  '땡겨요 선결제': L('Ddangyo prepaid', 'Prabayar Ddangyo', 'Ddangyo 预付', 'テンギョヨ 前払い'),
  '네이버예약 선결제': L('Naver Booking prepaid', 'Prabayar Naver Booking', 'Naver 预约 预付', 'NAVER予約 前払い'),
  '캐치테이블 선결제': L('CatchTable prepaid', 'Prabayar CatchTable', 'CatchTable 预付', 'キャッチテーブル 前払い'),
  // 인도네시아 EDC · QRIS
  '기타 은행 EDC (Lainnya)': L('Other bank EDC', 'EDC bank lainnya', '其他银行 EDC', 'その他の銀行EDC'),
  'DOKU (SNAP BI 표준)': L('DOKU (SNAP BI standard)', 'DOKU (standar SNAP BI)', 'DOKU（SNAP BI 标准）', 'DOKU（SNAP BI 標準）'),
  'Faspay (SNAP BI 표준)': L('Faspay (SNAP BI standard)', 'Faspay (standar SNAP BI)', 'Faspay（SNAP BI 标准）', 'Faspay（SNAP BI 標準）'),
  'BCA (SNAP 직접 연동)': L('BCA (direct SNAP integration)', 'BCA (integrasi SNAP langsung)', 'BCA（SNAP 直连）', 'BCA（SNAP直接連携）'),
  'Bank Mandiri (SNAP 직접 연동)': L('Bank Mandiri (direct SNAP integration)', 'Bank Mandiri (integrasi SNAP langsung)', 'Bank Mandiri（SNAP 直连）', 'Bank Mandiri（SNAP直接連携）'),
  'BRI (SNAP 직접 연동)': L('BRI (direct SNAP integration)', 'BRI (integrasi SNAP langsung)', 'BRI（SNAP 直连）', 'BRI（SNAP直接連携）'),
  'BNI (SNAP 직접 연동)': L('BNI (direct SNAP integration)', 'BNI (integrasi SNAP langsung)', 'BNI（SNAP 直连）', 'BNI（SNAP直接連携）'),
  '정적 아크릴 QRIS / EDC 인쇄 QR (수기 확인)': L('Static acrylic QRIS / EDC-printed QR (manual confirmation)', 'QRIS akrilik statis / QR cetak EDC (konfirmasi manual)', '静态亚克力 QRIS / EDC 打印二维码（手动确认）', '静的アクリルQRIS / EDC印刷QR（手動確認）'),
  // 보안 가드 오류
  'PAN_DETECTED: 13~19자리 연속 숫자열(카드번호 의심)은 저장할 수 없습니다.': L(
    'PAN_DETECTED: a run of 13–19 consecutive digits (possible card number) cannot be stored.',
    'PAN_DETECTED: deretan 13–19 digit berturut-turut (dicurigai nomor kartu) tidak dapat disimpan.',
    'PAN_DETECTED：不能保存 13~19 位连续数字（疑似卡号）。',
    'PAN_DETECTED: 13〜19桁の連続数字（カード番号の疑い）は保存できません。',
  ),
};

// ============================================================================
// 2. store-policies.ts — POS 권한 · 타일 색 · 회원 등급 · 출력 치환 코드 설명 · 기본 양식 이름 · 테이블 결제 모듈 문구
// ============================================================================
const STORE_POLICY_LABELS: Record<string, CoreLabelText> = {
  // POS 기능 권한
  '할인 적용': L('Apply discount', 'Terapkan diskon', '应用折扣', '割引適用'),
  '결제 시 정액·정률 할인 적용': L('Apply fixed-amount or percentage discounts at payment', 'Terapkan diskon nominal atau persentase saat pembayaran', '结账时应用固定金额或百分比折扣', '会計時に定額・定率割引を適用'),
  '단가 변경': L('Change unit price', 'Ubah harga satuan', '修改单价', '単価変更'),
  '주문 라인 판매 단가 수동 변경': L('Manually change the selling price of an order line', 'Ubah harga jual baris pesanan secara manual', '手动修改订单行售价', '注文明細の販売単価を手動で変更'),
  '서비스(무상)': L('Complimentary (free)', 'Gratis (layanan)', '赠送（免费）', 'サービス（無償）'),
  '주문 상품 무상 서비스 증정 처리': L('Mark ordered items as complimentary', 'Jadikan item pesanan gratis', '将订单商品设为免费赠送', '注文商品を無償サービスとして提供'),
  '주방 전송 취소': L('Void sent-to-kitchen items', 'Batalkan item yang sudah ke dapur', '取消已送厨房的商品', '厨房送信取消'),
  '주방에 이미 전송된 주문 라인 취소': L('Cancel order lines already sent to the kitchen', 'Batalkan baris pesanan yang sudah dikirim ke dapur', '取消已发送到厨房的订单行', '厨房へ送信済みの注文明細を取消'),
  '매출현황 상세': L('Detailed sales summary', 'Ringkasan penjualan rinci', '销售明细', '売上状況詳細'),
  '계산대 내 상세 매출 리포트 열람': L('View detailed sales reports at the counter', 'Lihat laporan penjualan rinci di kasir', '在收银台查看详细销售报表', 'レジで詳細売上レポートを閲覧'),
  '마감 취소': L('Cancel closing', 'Batalkan tutup buku', '取消日结', '締め取消'),
  '마감 완료된 영업일 재개점': L('Reopen a business day that was already closed', 'Buka kembali hari usaha yang sudah ditutup', '重新开启已日结的营业日', '締め済みの営業日を再開'),
  '영수증 반품': L('Receipt refund', 'Refund struk', '小票退货', 'レシート返品'),
  '영수증 전액·부분 반품 처리': L('Process full or partial refunds by receipt', 'Proses refund penuh atau sebagian per struk', '按小票办理全额或部分退货', 'レシートの全額・一部返品を処理'),
  '프린터 설정': L('Printer setup', 'Pengaturan printer', '打印机设置', 'プリンター設定'),
  '출력 센터 프린터 등록 및 변경': L('Register and change printers in the print center', 'Daftarkan dan ubah printer di pusat cetak', '在打印中心添加和修改打印机', '出力センターでプリンターを登録・変更'),
  '시재 입출금': L('Cash in/out', 'Kas masuk/keluar', '现金存取', '現金入出金'),
  '금전통 시재 입금·출금 기록': L('Record cash deposits and withdrawals in the cash drawer', 'Catat setoran dan penarikan kas di laci uang', '记录钱箱现金存入与取出', '現金ドロワーの入金・出金を記録'),
  // 상품 타일 색
  '기본(회색)': L('Default (gray)', 'Default (abu-abu)', '默认（灰色）', '基本（グレー）'),
  '떡볶이/매운(빨강)': L('Tteokbokki/Spicy (red)', 'Tteokbokki/Pedas (merah)', '炒年糕/辣味（红）', 'トッポギ・辛い（赤）'),
  '치킨/세트(호박)': L('Chicken/Sets (amber)', 'Ayam/Paket (kuning tua)', '炸鸡/套餐（琥珀）', 'チキン・セット（アンバー）'),
  '김밥/밥(초록)': L('Gimbap/Rice (green)', 'Gimbap/Nasi (hijau)', '紫菜包饭/米饭（绿）', 'キンパ・ご飯（緑）'),
  '분식/디저트(하늘)': L('Snacks/Desserts (sky blue)', 'Jajanan/Dessert (biru langit)', '小吃/甜点（天蓝）', '軽食・デザート（空色）'),
  '커피/음료(남색)': L('Coffee/Drinks (indigo)', 'Kopi/Minuman (nila)', '咖啡/饮料（靛蓝）', 'コーヒー・ドリンク（藍色）'),
  '주류/에이드(보라)': L('Alcohol/Ades (violet)', 'Minuman beralkohol/Ade (ungu)', '酒类/气泡饮（紫）', 'お酒・エイド（紫）'),
  '추가/사이드(스톤)': L('Extras/Sides (stone)', 'Tambahan/Pendamping (batu)', '加料/配菜（石灰）', '追加・サイド（ストーン）'),
  // 회원 등급 기본값
  '일반 회원': L('Regular member', 'Member biasa', '普通会员', '一般会員'),
  '실버 단골': L('Silver regular', 'Pelanggan Silver', '白银常客', 'シルバー常連'),
  'VIP 골드': L('VIP Gold', 'VIP Gold', 'VIP 黄金', 'VIPゴールド'),
  // 출력물 치환 코드 설명 (코드 `{매장명}` 자체는 양식 안에 그대로 적는 식별자라 번역하지 않는다)
  '매장 상호명': L('Store name', 'Nama toko', '店铺名称', '店舗名'),
  '사업자등록번호 / NPWPD': L('Business registration no. / NPWPD', 'Nomor registrasi usaha / NPWPD', '营业登记号码 / NPWPD', '事業者登録番号 / NPWPD'),
  '매장 전화번호': L('Store phone number', 'Nomor telepon toko', '店铺电话', '店舗電話番号'),
  '매장 주소': L('Store address', 'Alamat toko', '店铺地址', '店舗住所'),
  '영수증 일련번호': L('Receipt serial number', 'Nomor urut struk', '小票流水号', 'レシート通し番号'),
  '발행 시각': L('Issued at', 'Waktu terbit', '开具时间', '発行日時'),
  '담당 사원명': L('Staff name', 'Nama staf', '负责员工姓名', '担当スタッフ名'),
  '테이블 번호 (있을 때만 출력)': L('Table number (printed only when present)', 'Nomor meja (dicetak hanya jika ada)', '桌号（有时才打印）', 'テーブル番号（ある場合のみ出力）'),
  '호출번호 (있을 때만 출력)': L('Call number (printed only when present)', 'Nomor panggilan (dicetak hanya jika ada)', '取餐号（有时才打印）', '呼出番号（ある場合のみ出力）'),
  '단일 실선 구분자 (----)': L('Single-line divider (----)', 'Garis pemisah tunggal (----)', '单实线分隔符（----）', '一重線区切り（----）'),
  '이중선 구분자 (====)': L('Double-line divider (====)', 'Garis pemisah ganda (====)', '双线分隔符（====）', '二重線区切り（====）'),
  '주문 품목 · 수량 · 금액 블록': L('Order items · qty · amount block', 'Blok item · jumlah · nominal', '订单商品·数量·金额区块', '注文品目・数量・金額ブロック'),
  '국가별 소계 · 할인 · 세금 · 총액 블록': L('Subtotal · discount · tax · total block (per country)', 'Blok subtotal · diskon · pajak · total (per negara)', '按国家的小计·折扣·税·总额区块', '国別 小計・割引・税・合計ブロック'),
  '결제 수단 · 승인번호 · 거스름돈 블록': L('Payment method · approval no. · change block', 'Blok metode bayar · nomor persetujuan · kembalian', '支付方式·授权号·找零区块', '支払方法・承認番号・お釣りブロック'),
  '회원 포인트 적립·보유 안내 블록': L('Member points earned / balance block', 'Blok poin member diperoleh / saldo', '会员积分获得·余额区块', '会員ポイント付与・残高ブロック'),
  '하단 감사 인사말': L('Closing thank-you message', 'Ucapan terima kasih di bagian bawah', '底部致谢语', '下部のお礼メッセージ'),
  // 기본 출력 양식 이름
  '표준 고객 영수증 (80mm)': L('Standard customer receipt (80mm)', 'Struk pelanggan standar (80mm)', '标准顾客小票（80mm）', '標準お客様レシート（80mm）'),
  '표준 주방 주문서 (80mm)': L('Standard kitchen ticket (80mm)', 'Tiket dapur standar (80mm)', '标准厨房单（80mm）', '標準キッチン伝票（80mm）'),
  '중간 계산서 (고객 확인용)': L('Interim bill (for customer review)', 'Tagihan sementara (untuk dicek pelanggan)', '中间账单（供顾客确认）', '中間会計書（お客様確認用）'),
  '일일 영업 마감 정산서': L('Daily closing report', 'Laporan tutup harian', '每日营业日结单', '日次営業締め精算書'),
  // 테이블오더 결제 모듈 판정 문구 (고정)
  '테이블 VAN 리더기 연동됨': L('Table VAN reader connected', 'Pembaca VAN meja terhubung', '已连接桌台 VAN 读卡器', 'テーブルVANリーダー連携済み'),
  '온라인 선불 PG 연동됨': L('Online prepaid PG connected', 'PG prabayar online terhubung', '已对接在线预付 PG', 'オンライン前払いPG連携済み'),
  '인도네시아 전용 (QRIS)': L('Indonesia only (QRIS)', 'Khusus Indonesia (QRIS)', '仅限印度尼西亚（QRIS）', 'インドネシア専用（QRIS）'),
  '대한민국 매장에서는 QR · 간편결제 옵션을 사용합니다.': L('Stores in South Korea use the QR / easy-pay options.', 'Toko di Korea Selatan memakai opsi QR / pembayaran mudah.', '韩国门店请使用二维码·简易支付选项。', '韓国の店舗ではQR・簡単決済オプションを使用します。'),
  '온라인 PG 동적 QR 연동됨': L('Online PG dynamic QR connected', 'QR dinamis PG online terhubung', '已对接在线 PG 动态二维码', 'オンラインPG動的QR連携済み'),
  '테이블 결제 연동은 준비 중입니다. 지금은 계산대에서 결제해 주세요.': L(
    'Table payment integration is coming soon. Please pay at the counter for now.',
    'Integrasi pembayaran di meja sedang disiapkan. Untuk saat ini silakan bayar di kasir.',
    '桌边支付对接正在准备中。目前请到收银台结账。',
    'テーブル決済の連携は準備中です。今はレジでお支払いください。',
  ),
  '온라인 PG 결제 준비 중': L('Online PG payment coming soon', 'Pembayaran PG online segera hadir', '在线 PG 支付准备中', 'オンラインPG決済は準備中'),
  '테이블 카드 결제 준비 중': L('Table card payment coming soon', 'Pembayaran kartu di meja segera hadir', '桌边刷卡支付准备中', 'テーブルカード決済は準備中'),
  '동적 QRIS 연동 준비 중': L('Dynamic QRIS integration coming soon', 'Integrasi QRIS dinamis segera hadir', '动态 QRIS 对接准备中', '動的QRIS連携は準備中'),
  '전자지갑 QR 연동 준비 중': L('E-wallet QR integration coming soon', 'Integrasi QR e-wallet segera hadir', '电子钱包二维码对接准备中', '電子ウォレットQR連携は準備中'),
  '은행 EDC 연동 준비 중': L('Bank EDC integration coming soon', 'Integrasi EDC bank segera hadir', '银行 EDC 对接准备中', '銀行EDC連携は準備中'),
  '결제 모듈 미설정': L('Payment module not set up', 'Modul pembayaran belum diatur', '未设置支付模块', '決済モジュール未設定'),
  '[장비·결제 설정 › PG 설정]에서 온라인 PG(동적 QR)를 켜야 사용할 수 있습니다.': L(
    'Turn on online PG (dynamic QR) in [Devices & Payments › PG settings] to use this.',
    'Aktifkan PG online (QR dinamis) di [Perangkat & Pembayaran › Pengaturan PG] untuk memakai ini.',
    '需在［设备·支付设置 › PG 设置］中开启在线 PG（动态二维码）后才能使用。',
    '［機器・決済設定 › PG設定］でオンラインPG（動的QR）をオンにすると使用できます。',
  ),
  '단말 모듈 미연동(수기)': L('Terminal module not connected (manual)', 'Modul terminal belum terhubung (manual)', '终端模块未对接（手动）', '端末モジュール未連携（手入力）'),
  '단말기 단독승인(수기) 모드입니다. VAN 에이전트/리더기 또는 선불 PG 모듈 설정 시 활성화됩니다.': L(
    'Standalone terminal approval (manual) mode. Enabled once a VAN agent/reader or prepaid PG module is set up.',
    'Mode persetujuan terminal mandiri (manual). Aktif setelah agen/pembaca VAN atau modul PG prabayar diatur.',
    '当前为终端独立授权（手动）模式。设置 VAN 代理/读卡器或预付 PG 模块后即可启用。',
    '端末単独承認（手入力）モードです。VANエージェント/リーダーまたは前払いPGモジュールを設定すると有効になります。',
  ),
  '정적 아크릴(수기) 모드': L('Static acrylic (manual) mode', 'Mode akrilik statis (manual)', '静态亚克力（手动）模式', '静的アクリル（手動）モード'),
  '[장비·결제 설정 › QRIS 설정]에서 Midtrans·Xendit·SNAP 등 동적 QRIS 모듈 선택 시 활성화됩니다.': L(
    'Enabled when you select a dynamic QRIS module (Midtrans, Xendit, SNAP, etc.) in [Devices & Payments › QRIS settings].',
    'Aktif bila Anda memilih modul QRIS dinamis (Midtrans, Xendit, SNAP, dll.) di [Perangkat & Pembayaran › Pengaturan QRIS].',
    '在［设备·支付设置 › QRIS 设置］中选择 Midtrans·Xendit·SNAP 等动态 QRIS 模块后启用。',
    '［機器・決済設定 › QRIS設定］でMidtrans・Xendit・SNAPなどの動的QRISモジュールを選ぶと有効になります。',
  ),
  '온라인 PG 미연동': L('Online PG not connected', 'PG online belum terhubung', '未对接在线 PG', 'オンラインPG未連携'),
  '동적 QRIS / 온라인 PG 공급사 연동 시 활성화됩니다.': L('Enabled once a dynamic QRIS / online PG provider is connected.', 'Aktif setelah penyedia QRIS dinamis / PG online terhubung.', '对接动态 QRIS / 在线 PG 服务商后启用。', '動的QRIS / オンラインPG事業者と連携すると有効になります。'),
  '독립 EDC(수기) 모드': L('Standalone EDC (manual) mode', 'Mode EDC mandiri (manual)', '独立 EDC（手动）模式', '単独EDC（手動）モード'),
  '[장비·결제 설정 › 은행 EDC]에서 ECR LAN 또는 ECR 시리얼 연동 모듈 설정 시 활성화됩니다.': L(
    'Enabled when an ECR LAN or ECR serial module is set up in [Devices & Payments › Bank EDC].',
    'Aktif bila modul ECR LAN atau ECR serial diatur di [Perangkat & Pembayaran › EDC Bank].',
    '在［设备·支付设置 › 银行 EDC］中设置 ECR LAN 或 ECR 串口模块后启用。',
    '［機器・決済設定 › 銀行EDC］でECR LANまたはECRシリアル連携モジュールを設定すると有効になります。',
  ),
};

/** 이미 다섯 언어 값이 있는 상수에서 가져오는 라벨 (상품 배지 이름 · 회원 개인정보 동의 기본 문구) */
function fromMultiLangConstants(): Record<string, CoreLabelText> {
  const out: Record<string, CoreLabelText> = {};
  for (const l of DEFAULT_PRODUCT_LABELS) {
    out[l.name] = L(l.nameI18n.en, l.nameI18n.id, l.nameI18n.zh, l.nameI18n.ja);
  }
  const c = DEFAULT_MEMBERSHIP_POLICY.consentI18n;
  out[DEFAULT_MEMBERSHIP_POLICY.consentDefaultText] = L(c.en, c.id, c.zh, c.ja);
  return out;
}

/** 테이블 결제 모듈 감지 문구 — 공급사 · 연결 방식 값이 끼워지는 템플릿이라 알려진 값 조합마다 만든다 */
function tablePaymentModuleLabels(): Record<string, CoreLabelText> {
  const out: Record<string, CoreLabelText> = {};
  const krConnections = KrVanConfigSchema.shape.connectionType.removeDefault().options.filter((c) => c !== 'MANUAL');
  for (const v of KR_VAN_PROVIDERS) {
    if (v.code === 'KR_MANUAL') continue;
    for (const c of krConnections) {
      out[`${v.code} (${c}) 모듈 감지됨`] = L(`${v.code} (${c}) module detected`, `Modul ${v.code} (${c}) terdeteksi`, `已检测到 ${v.code} (${c}) 模块`, `${v.code} (${c}) モジュール検出`);
    }
  }
  for (const q of ID_QRIS_PROVIDERS) {
    if (q.code === 'QRIS_MANUAL') continue;
    out[`${q.code} 동적 QRIS 연동됨`] = L(`${q.code} dynamic QRIS connected`, `QRIS dinamis ${q.code} terhubung`, `已对接 ${q.code} 动态 QRIS`, `${q.code} 動的QRIS連携済み`);
    out[`${q.code} 전자지갑 QR 연동됨`] = L(`${q.code} e-wallet QR connected`, `QR e-wallet ${q.code} terhubung`, `已对接 ${q.code} 电子钱包二维码`, `${q.code} 電子ウォレットQR連携済み`);
  }
  for (const m of IdPaymentConfigSchema.shape.edcMode.removeDefault().options) {
    if (m === 'MANUAL') continue;
    out[`은행 EDC (${m}) 연동됨`] = L(`Bank EDC (${m}) connected`, `EDC bank (${m}) terhubung`, `已对接银行 EDC（${m}）`, `銀行EDC（${m}）連携済み`);
  }
  return out;
}

// ============================================================================
// 3. countries.ts — 인니 지역 이름 · 면세 기준 메모 · 세금 프로필 이름/설명 · 세금 식별번호 명칭
// ============================================================================
/** 인니 지역 면세 기준 메모 — 월/연 매출 기준 금액 · 이하/미만 · 덧붙임 */
function exempt(per: 'month' | 'year', amount: string, cmp: 'le' | 'lt', extra?: string | CoreLabelText): CoreLabelText {
  const x: CoreLabelText | null = extra === undefined ? null : typeof extra === 'string' ? S(extra) : extra;
  const amountId = amount.replace(/,/g, '.');
  const tail = (s: string | undefined, open = ' (', close = ')') => (s ? `${open}${s}${close}` : '');
  const en = `Exempt if ${per === 'month' ? 'monthly' : 'annual'} sales are ${cmp === 'le' ? 'at most' : 'below'} ${amount}${tail(x?.en)}`;
  const id = `Bebas pajak jika omzet ${per === 'month' ? 'bulanan' : 'tahunan'} ${cmp === 'le' ? 'maksimal' : 'di bawah'} ${amountId}${tail(x?.id)}`;
  const zh = `${per === 'month' ? '月' : '年'}营业额${cmp === 'le' ? ` ${amount} 及以下` : `低于 ${amount} `}免税${tail(x?.zh, '（', '）')}`;
  const ja = `${per === 'month' ? '月' : '年'}売上 ${amount} ${cmp === 'le' ? '以下' : '未満'}は免税${tail(x?.ja, '（', '）')}`;
  return L(en, id, zh, ja);
}

const ID_REGION_NAME_LABELS: Record<string, CoreLabelText> = {
  '지역 공통 (Indonesia Common)': L('Common (all regions)', 'Umum (semua daerah)', '通用（全部地区）', '共通（全地域）'),
};

const ID_EXEMPT_NOTE_LABELS: Record<string, CoreLabelText> = {
  '관할 시·군 Perda 면세 기준 확인': L('Check the local city/regency Perda exemption threshold', 'Periksa ambang bebas pajak Perda kota/kabupaten setempat', '请确认所属市·县 Perda 免税标准', '管轄の市・県の Perda 免税基準を確認'),
  '월 Rp42,000,000 이하 면세 (Perda 1/2024)': exempt('month', 'Rp42,000,000', 'le', 'Perda 1/2024'),
  '월 Rp12,000,000 이하 면세 (Perda 10/2023)': exempt('month', 'Rp12,000,000', 'le', 'Perda 10/2023'),
  '월 Rp15,000,000 이하 면세 (Perda 7/2023)': exempt('month', 'Rp15,000,000', 'le', 'Perda 7/2023'),
  '월 Rp10,000,000 이하 면세 (Perda 1/2024)': exempt('month', 'Rp10,000,000', 'le', 'Perda 1/2024'),
  '월 Rp10,000,000 미만 면세 (Perda 7/2023)': exempt('month', 'Rp10,000,000', 'lt', 'Perda 7/2023'),
  '월 Rp3,000,000 이하 면세 (Perda 5/2023)': exempt('month', 'Rp3,000,000', 'le', 'Perda 5/2023'),
  '월 Rp5,000,000 이하 면세 (Perda 7/2023)': exempt('month', 'Rp5,000,000', 'le', 'Perda 7/2023'),
  '월 Rp10,000,000 이하 면세 (징수 시 납부 의무)': exempt('month', 'Rp10,000,000', 'le', L('tax must be remitted if collected', 'wajib disetor bila dipungut', '如已代收须缴纳', '徴収した場合は納付義務あり')),
  '월 Rp20,000,000 이하 면세': exempt('month', 'Rp20,000,000', 'le'),
  '월 Rp15,000,000 미만 면세 (등록 납세자 과세)': exempt('month', 'Rp15,000,000', 'lt', L('registered taxpayers are taxed', 'wajib pajak terdaftar tetap dikenakan', '已登记纳税人须征税', '登録納税者は課税')),
  '월 Rp10,000,000 이하 면세': exempt('month', 'Rp10,000,000', 'le'),
  '월 Rp10,000,000 이하 면세 (전자 연동 식당 7%)': exempt('month', 'Rp10,000,000', 'le', L('7% for e-integrated restaurants', '7% untuk restoran terintegrasi elektronik', '电子对接餐厅 7%', '電子連携飲食店は7%')),
  '연 Rp120,000,000 이하 면세': exempt('year', 'Rp120,000,000', 'le'),
  '월 Rp15,000,000 이하 면세': exempt('month', 'Rp15,000,000', 'le'),
  '월 Rp5,000,000 이하 면세': exempt('month', 'Rp5,000,000', 'le'),
  '월 Rp7,500,000 이하 면세': exempt('month', 'Rp7,500,000', 'le'),
  '월 Rp9,000,000 이하 면세': exempt('month', 'Rp9,000,000', 'le'),
};

const COUNTRY_LABELS: Record<string, CoreLabelText> = {
  ...ID_REGION_NAME_LABELS,
  ...ID_EXEMPT_NOTE_LABELS,
  'Indonesia · Kota Depok (전자 연동 7%) · SC 0%': L('Indonesia · Kota Depok (e-integrated 7%) · SC 0%', 'Indonesia · Kota Depok (terintegrasi elektronik 7%) · SC 0%', 'Indonesia · Kota Depok（电子对接 7%） · SC 0%', 'Indonesia · Kota Depok（電子連携 7%） · SC 0%'),
  'Kota Depok 시 세무 전자 연동 식당 전용 PBJT 7% 프로필.': L(
    'PBJT 7% profile for restaurants electronically integrated with the Kota Depok tax office.',
    'Profil PBJT 7% khusus restoran yang terintegrasi elektronik dengan pajak Kota Depok.',
    'Kota Depok 市税务电子对接餐厅专用 PBJT 7% 配置。',
    'Kota Depok 市の税務電子連携飲食店専用 PBJT 7% プロファイル。',
  ),
  'Indonesia · 지방세(PBJT) 면세 매장 · 세금 없음': L('Indonesia · PBJT-exempt store · No tax', 'Indonesia · Toko bebas PBJT · Tanpa pajak', 'Indonesia · 地方税（PBJT）免税门店 · 无税', 'Indonesia · 地方税（PBJT）免税店舗 · 税なし'),
  '관할 지역 월/연 매출 면세 기준 이하로 PBJT를 부과하지 않는 소규모 매장.': L(
    'Small store below the local monthly/annual sales exemption threshold, so no PBJT is charged.',
    'Toko kecil di bawah ambang bebas pajak omzet bulanan/tahunan daerah, sehingga tidak dikenakan PBJT.',
    '月/年营业额低于当地免税标准、不征收 PBJT 的小型门店。',
    '管轄地域の月/年売上免税基準以下のため PBJT を課さない小規模店舗。',
  ),
  '한국 · 부가가치세 10% 포함(내세 · 과세/면세 복합 지원)': L(
    'Korea · VAT 10% included (tax-inclusive · mixed taxable/exempt)',
    'Korea · Termasuk PPN 10% (harga termasuk pajak · campuran kena pajak/bebas)',
    '韩国 · 含增值税 10%（价内税 · 支持应税/免税混合）',
    '韓国 · 付加価値税10%込み（内税 · 課税/免税混合対応）',
  ),
  '한국 일반과세 매장 표준 — 판매가에 부가세 10% 포함(내세), 상품별 과세/면세/영세 자동 분리.': L(
    'Standard for Korean general-taxpayer stores — prices include 10% VAT (tax-inclusive); taxable/exempt/zero-rated items are split automatically per product.',
    'Standar toko wajib pajak umum Korea — harga jual sudah termasuk PPN 10%; kena pajak/bebas/tarif nol dipisah otomatis per produk.',
    '韩国一般纳税人门店标准 — 售价含 10% 增值税（价内税），按商品自动区分应税/免税/零税率。',
    '韓国一般課税店舗の標準 — 販売価格に付加価値税10%を含む（内税）。商品ごとに課税/免税/ゼロ税率を自動で区分。',
  ),
  '한국 · 부가세 면세/간이 영수증 전용 (세액 표기 없음)': L(
    'Korea · VAT-exempt / simplified receipt (no tax amount shown)',
    'Korea · Bebas PPN / struk sederhana (tanpa rincian pajak)',
    '韩国 · 增值税免税/简易小票专用（不显示税额）',
    '韓国 · 付加価値税免税/簡易レシート専用（税額表示なし）',
  ),
  '면세사업자 또는 세액 미분리 간이 영수증 매장용.': L(
    'For VAT-exempt businesses or stores issuing simplified receipts without a separate tax amount.',
    'Untuk usaha bebas PPN atau toko dengan struk sederhana tanpa pemisahan pajak.',
    '适用于免税经营者或不单列税额的简易小票门店。',
    '免税事業者、または税額を分けない簡易レシートの店舗向け。',
  ),
  '사업자등록번호': L('Business registration number', 'Nomor registrasi usaha', '营业登记号码', '事業者登録番号'),
};

/**
 * 인니 지역별 세금 프로필(countries.ts `buildIndonesiaTaxPresets`)의 이름 · 설명은 지역 데이터로 만들어지는 문장이라,
 * 실제 만들어진 값을 같은 틀로 읽어 언어별 틀로 다시 만든다. 틀이 바뀌면 core-labels 테스트가 한국어가 남는 것을 잡는다.
 */
const ID_PRESET_NAME_RE = /^Indonesia · (.+) · PBJT 10% · SC (\d+)%$/;
const ID_PRESET_DESC_RE = /^(.+) 식당·카페 외세 프로필 \((.+)\)\. 서비스차지 (\d+)%, 최저단위 Rp100\((\w+)\)\.$/;
const HANGUL = /[가-힣ㄱ-ㆎ]/;

function generatedTaxPresetLabels(): Record<string, CoreLabelText> {
  const out: Record<string, CoreLabelText> = {};
  const regionName = (ko: string): CoreLabelText => ID_REGION_NAME_LABELS[ko] ?? S(ko);
  for (const profile of listCountryProfiles()) {
    for (const p of profile.taxPresets) {
      const nm = ID_PRESET_NAME_RE.exec(p.name);
      if (nm && HANGUL.test(p.name)) {
        const r = regionName(nm[1]!);
        const sc = nm[2]!;
        out[p.name] = L(`Indonesia · ${r.en} · PBJT 10% · SC ${sc}%`, `Indonesia · ${r.id} · PBJT 10% · SC ${sc}%`, `Indonesia · ${r.zh} · PBJT 10% · SC ${sc}%`, `Indonesia · ${r.ja} · PBJT 10% · SC ${sc}%`);
      }
      const ds = ID_PRESET_DESC_RE.exec(p.description);
      const note = ds ? ID_EXEMPT_NOTE_LABELS[ds[2]!] : undefined;
      if (ds && note) {
        const r = regionName(ds[1]!);
        const sc = ds[3]!;
        const mode = ds[4]!;
        out[p.description] = L(
          `${r.en} restaurant & café tax-exclusive profile (${note.en}). Service charge ${sc}%, minimum unit Rp100 (${mode}).`,
          `Profil pajak eksklusif restoran & kafe ${r.id} (${note.id}). Biaya layanan ${sc}%, satuan terkecil Rp100 (${mode}).`,
          `${r.zh} 餐厅·咖啡馆价外税配置（${note.zh}）。服务费 ${sc}%，最小单位 Rp100（${mode}）。`,
          `${r.ja} 飲食店・カフェ外税プロファイル（${note.ja}）。サービス料 ${sc}%、最小単位 Rp100（${mode}）。`,
        );
      }
    }
  }
  return out;
}

/** 원문(한국어) → en / id / zh / ja. `CORE_LABEL_I18N` (i18n-labels.ts) 이 이 표를 그대로 내보낸다. */
export const CORE_LABEL_TABLE: Readonly<Record<string, CoreLabelText>> = Object.freeze({
  ...PAYMENT_LABELS,
  ...STORE_POLICY_LABELS,
  ...fromMultiLangConstants(),
  ...tablePaymentModuleLabels(),
  ...COUNTRY_LABELS,
  ...generatedTaxPresetLabels(),
});
