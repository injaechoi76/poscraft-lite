/**
 * 제작자 · 출처 · 라이선스 표시 (모든 화면이 이 한 곳의 값을 쓴다).
 * 저장소 루트 LICENSE 의 저작권 문구와 맞춘다: "Copyright (c) 2026 IJ Choi and POSCraft Lite Contributors" (MIT).
 * MIT 는 소스·바이너리를 다시 배포할 때 이 저작권·허가 문구를 함께 두라고 요구한다 — 화면 표시는 그 안내다.
 * 고유명사 · 라이선스 이름이라 번역하지 않는다.
 */
export const PRODUCT_CREDITS = {
  product: 'POSCraft Lite',
  author: 'IJ Choi',
  year: 2026,
  license: 'MIT License',
} as const;

/** 화면 아래에 두는 한 줄: "POSCraft Lite · © 2026 IJ Choi · MIT License" */
export const CREDIT_LINE = `${PRODUCT_CREDITS.product} · © ${PRODUCT_CREDITS.year} ${PRODUCT_CREDITS.author} · ${PRODUCT_CREDITS.license}`;
