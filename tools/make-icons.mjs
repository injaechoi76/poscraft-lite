// POSCraft Lite — 앱 아이콘 만들기: assets/icons/src/*.svg (원본 5종) → 안드로이드 mipmap · Windows .ico · 웹 파비콘
//
// 실행:  node tools/make-icons.mjs
//        (계산대 앱에 들어 있는 Electron 으로 SVG 를 그린다 — 따로 설치할 것 없음. 먼저 corepack pnpm install)
// 원본:  assets/icons/src/<앱>.svg — 바탕 <rect id="bg"> · 그림 <g id="glyph"> (Tabler Icons outline, MIT) · 점 <circle id="dot">
// 결과:  (만든 파일은 모두 저장소에 넣는다 — 앱 빌드 · 설치 파일 · APK 빌드는 이 스크립트를 부르지 않는다)
//        - 안드로이드(KDS · 테이블오더 · 사장님앱): res/mipmap-*/ic_launcher{,_round,_foreground,_monochrome}.png,
//          res/mipmap-anydpi-v26/ic_launcher{,_round}.xml (적응형 + 안드로이드 13 테마 아이콘), res/values/ic_launcher_background.xml
//        - Windows(계산대): assets/icons/pos.ico (16 · 24 · 32 · 48 · 64 · 256) — 설치 파일 · exe · 창 아이콘. apps/pos/public/icon.ico 에도 둔다
//        - 웹: apps/<앱>/public/favicon.svg · favicon.png(32px)
// 작은 크기(32px 이하: 파비콘 · ico 16~32)는 그림을 키우고 선을 굵게 한 배치(SMALL)로 그린다.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Electron 이 쓰는 임시 프로필 (끝나면 지운다)
const profileDir = path.join(
  ROOT,
  'TEMP',
  `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-make-icons-electron`,
);

// Node 로 실행하면 계산대 앱의 Electron 으로 이 파일을 다시 실행한다
if (!process.versions.electron) {
  const electronBin = createRequire(path.join(ROOT, 'apps/pos/package.json'))('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(electronBin, [fileURLToPath(import.meta.url)], { stdio: 'inherit', env });
  fs.rmSync(profileDir, { recursive: true, force: true });
  process.exit(r.status ?? 1);
}

const APPS = [
  { key: 'pos', web: 'apps/pos/public', ico: true },
  { key: 'admin', web: 'apps/admin/public' },
  { key: 'kds', web: 'apps/kds/public', android: 'apps/kds/android' },
  { key: 'table-order', web: 'apps/table-order/public', android: 'apps/table-order/android' },
  { key: 'owner-app', web: 'apps/owner-app/public', android: 'apps/owner-app/android' },
];
// 안드로이드 밀도별 크기: 예전 아이콘 48dp · 적응형 층 108dp
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const ICO_SIZES = [16, 24, 32, 48, 64, 256];
const SMALL_MAX = 32;
// 작은 크기 배치 (원본 512 칸 기준): 그림 크게 · 선 굵게 · 모서리 덜 둥글게
const SMALL = { rx: 96, glyph: 'translate(82 82) scale(14.5)', stroke: 2.5, dot: { cx: 428, cy: 428, r: 38 } };
// 적응형 아이콘 앞층: 108dp 중 지름 66dp 원(안전 영역) 안에 그림 + 점이 모두 들어가게 줄인다 (아래에서 픽셀로 확인)
const FOREGROUND_SCALE = 0.6;
const SAFE_RADIUS = 33 / 108;

const readMaster = (key) => {
  const svg = fs.readFileSync(path.join(ROOT, 'assets/icons/src', `${key}.svg`), 'utf8');
  const pick = (re, what) => {
    const m = re.exec(svg);
    if (!m) throw new Error(`${key}.svg: ${what} 를 찾지 못했습니다`);
    return m;
  };
  const bg = pick(/<rect id="bg"[^>]*\/>/, '<rect id="bg">')[0];
  const glyph = pick(/<g id="glyph"[^>]*>[\s\S]*?<\/g>/, '<g id="glyph">')[0];
  const dot = pick(/<circle id="dot"[^>]*\/>/, '<circle id="dot">')[0];
  const color = (tag, attr) => new RegExp(`${attr}="(#[0-9A-Fa-f]{6})"`).exec(tag)?.[1] ?? '';
  return {
    svg,
    bg,
    glyph,
    dot,
    bgColor: color(bg, 'fill'),
    fgColor: color(glyph, 'stroke'),
    dotColor: color(dot, 'fill'),
  };
};

const wrap = (body, size) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"${size ? ` width="${size}" height="${size}"` : ''}>${body}</svg>`;
const scaled = (k, body) => `<g transform="translate(256 256) scale(${k}) translate(-256 -256)">${body}</g>`;
const setAttr = (tag, attr, value) => tag.replace(new RegExp(`${attr}="[^"]*"`), `${attr}="${value}"`);
const variants = (m) => {
  const layers = m.glyph + m.dot;
  const mono = setAttr(m.glyph, 'stroke', '#FFFFFF') + setAttr(m.dot, 'fill', '#FFFFFF');
  let smallGlyph = setAttr(setAttr(m.glyph, 'transform', SMALL.glyph), 'stroke-width', SMALL.stroke);
  let smallDot = m.dot;
  for (const [a, v] of Object.entries(SMALL.dot)) smallDot = setAttr(smallDot, a, v);
  return {
    full: m.bg + layers,
    small: setAttr(m.bg, 'rx', SMALL.rx) + smallGlyph + smallDot,
    // 안드로이드 7 이하(적응형 아이콘 없음): 둥근 사각 · 원
    legacy: scaled(0.917, m.bg + layers),
    round: `<circle cx="256" cy="256" r="236" fill="${m.bgColor}"/>` + scaled(0.86, layers),
    foreground: scaled(FOREGROUND_SCALE, layers),
    monochrome: scaled(FOREGROUND_SCALE, mono),
  };
};

// ---- Electron: 숨긴 창의 canvas 로 SVG 를 그린다 ----
// (Electron 의 ESM 시작 파일에서 최상위 await 를 쓰면 ready 가 오지 않아 멈춘다 — then 으로 잇는다)
let win;
import('electron').then(({ app, BrowserWindow }) => {
  app.setPath('userData', profileDir);
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
    await win.loadURL('data:text/html,<!doctype html><html><body></body></html>');
    const ok = await makeAll();
    win.destroy();
    app.exit(ok ? 0 : 1);
  });
});

/** SVG → { png: Buffer, rgba?: Buffer, maxRadius?: number (불투명 픽셀이 가운데서 떨어진 최대 거리 / 크기) } */
const render = async (body, size, { rgba = false, radius = false } = {}) => {
  const svg = wrap(body, size);
  const out = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(${JSON.stringify(svg)});
    await img.decode();
    const c = document.createElement('canvas');
    c.width = c.height = ${size};
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, ${size}, ${size});
    const res = { png: c.toDataURL('image/png').split(',')[1] };
    if (${rgba} || ${radius}) {
      const d = ctx.getImageData(0, 0, ${size}, ${size}).data;
      if (${rgba}) { let s = ''; for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode.apply(null, d.subarray(i, i + 0x8000)); res.rgba = btoa(s); }
      if (${radius}) {
        let max = 0; const h = ${size} / 2;
        for (let y = 0; y < ${size}; y++) for (let x = 0; x < ${size}; x++) if (d[(y * ${size} + x) * 4 + 3] > 0) max = Math.max(max, Math.hypot(x + 0.5 - h, y + 0.5 - h));
        res.maxRadius = max / ${size};
      }
    }
    return res;
  })()`);
  return {
    png: Buffer.from(out.png, 'base64'),
    rgba: out.rgba ? Buffer.from(out.rgba, 'base64') : undefined,
    maxRadius: out.maxRadius,
  };
};

// .ico: 256px 는 PNG, 나머지는 32비트 BMP(알파 포함) — 설치 프로그램 · 탐색기 모두 읽는다
const makeIco = (entries) => {
  const images = entries.map(({ size, png, rgba }) => {
    if (size >= 256) return png;
    const maskRow = Math.ceil(size / 32) * 4;
    const header = Buffer.alloc(40);
    header.writeUInt32LE(40, 0);
    header.writeInt32LE(size, 4);
    header.writeInt32LE(size * 2, 8);
    header.writeUInt16LE(1, 12);
    header.writeUInt16LE(32, 14);
    header.writeUInt32LE(size * size * 4 + maskRow * size, 20);
    const pixels = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const s = (y * size + x) * 4;
        const t = ((size - 1 - y) * size + x) * 4; // 아래 줄부터
        pixels[t] = rgba[s + 2];
        pixels[t + 1] = rgba[s + 1];
        pixels[t + 2] = rgba[s];
        pixels[t + 3] = rgba[s + 3];
      }
    }
    return Buffer.concat([header, pixels, Buffer.alloc(maskRow * size)]);
  });
  const dir = Buffer.alloc(6 + 16 * entries.length);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(entries.length, 4);
  let offset = dir.length;
  entries.forEach(({ size }, i) => {
    const e = 6 + 16 * i;
    dir.writeUInt8(size >= 256 ? 0 : size, e);
    dir.writeUInt8(size >= 256 ? 0 : size, e + 1);
    dir.writeUInt16LE(1, e + 4);
    dir.writeUInt16LE(32, e + 6);
    dir.writeUInt32LE(images[i].length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += images[i].length;
  });
  return Buffer.concat([dir, ...images]);
};

const write = (rel, data) => {
  const file = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  console.log(`  ${rel}`);
};

const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
    <monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>
</adaptive-icon>
`;

async function makeAll() {
  try {
    for (const a of APPS) {
      const m = readMaster(a.key);
      const v = variants(m);
      console.log(`[${a.key}] 바탕 ${m.bgColor} · 그림 ${m.fgColor} · 점 ${m.dotColor}`);

      // 웹 파비콘
      write(`${a.web}/favicon.svg`, `${wrap(v.small)}\n`);
      write(`${a.web}/favicon.png`, (await render(v.small, 32)).png);

      // Windows .ico
      if (a.ico) {
        const entries = [];
        for (const size of ICO_SIZES)
          entries.push({ size, ...(await render(size <= SMALL_MAX ? v.small : v.full, size, { rgba: size < 256 })) });
        const ico = makeIco(entries);
        write('assets/icons/pos.ico', ico);
        write(`${a.web}/icon.ico`, ico);
      }

      // 안드로이드
      if (a.android) {
        const res = `${a.android}/app/src/main/res`;
        for (const [d, k] of Object.entries(DENSITIES)) {
          write(`${res}/mipmap-${d}/ic_launcher.png`, (await render(v.legacy, 48 * k)).png);
          write(`${res}/mipmap-${d}/ic_launcher_round.png`, (await render(v.round, 48 * k)).png);
          const fg = await render(v.foreground, 108 * k, { radius: true });
          if (fg.maxRadius > SAFE_RADIUS)
            throw new Error(
              `${a.key}: 앞층 그림이 안전 영역(66dp) 밖으로 나갑니다 (${(fg.maxRadius * 108).toFixed(1)}dp > 33dp)`,
            );
          write(`${res}/mipmap-${d}/ic_launcher_foreground.png`, fg.png);
          write(`${res}/mipmap-${d}/ic_launcher_monochrome.png`, (await render(v.monochrome, 108 * k)).png);
        }
        write(`${res}/mipmap-anydpi-v26/ic_launcher.xml`, adaptiveXml);
        write(`${res}/mipmap-anydpi-v26/ic_launcher_round.xml`, adaptiveXml);
        write(
          `${res}/values/ic_launcher_background.xml`,
          `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${m.bgColor}</color>\n</resources>\n`,
        );
      }
    }
  } catch (e) {
    console.error(e);
    return false;
  }
  return true;
}
