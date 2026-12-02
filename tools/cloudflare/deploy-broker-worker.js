// POSCraft Lite — Cloudflare 공식 로그인(OAuth) 정거장 Worker (배포자 계정의 deploy.poscraft.biz 에 한 번 배포한다).
//
// 매장 메인 계산대(허브)가 PKCE 로 Cloudflare 동의 화면을 연다 → 매장주가 "본인" Cloudflare 계정으로 동의한다 →
// Cloudflare 가 이 주소(https://deploy.poscraft.biz/callback)로 1회용 코드를 돌려준다 → 이 Worker 는 그 코드를
// 같은 PC 의 매장 허브(http://localhost:<포트>/api/external-access/oauth/callback)로 넘기기만 한다.
// 토큰 교환은 매장 허브가 PKCE 비밀(code_verifier, 매장 PC 에만 있음)로 직접 한다 — 이 Worker 는 토큰을 보지도 저장하지도 않는다.
// 매장 트래픽(사장님앱 접속)은 지나가지 않는다 — 그것은 매장주 계정의 중계 Worker 가 맡는다.
//
// state 형식: "<난수>.<허브 포트>" (포트는 1024~65535). 돌려보내는 곳은 localhost 로만 — 다른 주소로 넘기는 열린 리디렉션을 막는다.

const HUB_CALLBACK_PATH = '/api/external-access/oauth/callback';

function page(status, title, body) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
      `<body style="font-family:system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 20px;line-height:1.6">` +
      `<h2>POSCraft Lite</h2><p>${body}</p></body>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } },
  );
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '') {
      return page(200, 'POSCraft Lite', 'Cloudflare sign-in relay for POSCraft Lite store hubs. Nothing is stored here.');
    }
    if (url.pathname !== '/callback') return page(404, 'Not found', 'Not found.');

    const state = url.searchParams.get('state') ?? '';
    const m = /^([A-Za-z0-9_-]{16,128})\.(\d{4,5})$/.exec(state);
    const port = m ? Number(m[2]) : 0;
    if (!m || port < 1024 || port > 65535) {
      return page(400, 'Invalid request', 'Invalid sign-in request. Start again from the POSCraft Lite admin page on the main counter PC.');
    }

    const target = new URL(`http://localhost:${port}${HUB_CALLBACK_PATH}`);
    for (const key of ['code', 'state', 'error', 'error_description']) {
      const v = url.searchParams.get(key);
      if (v !== null) target.searchParams.set(key, v);
    }
    // 매장 PC 의 브라우저가 같은 PC 의 허브로 돌아간다 (코드는 1회용 · PKCE 비밀 없이는 쓸 수 없다)
    return new Response(null, { status: 302, headers: { location: target.toString(), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  },
};
