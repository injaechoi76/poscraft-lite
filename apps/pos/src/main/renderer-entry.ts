import path from 'node:path';

/**
 * 설치 역할에 맞는 렌더러 index.html 경로를 고른다.
 * KDS 4종(KDS_PREP · KDS_SERVE · KDS_PICKUP · KDS_MONITOR)은 계산대 화면이 아니라 KDS 렌더러를 띄워야 한다.
 *
 * @param mainDir Electron 메인 번들 폴더 (apps/pos/dist/main)
 * @returns KDS 렌더러를 찾지 못하면 null — 주방 기기에 계산대 화면을 대신 띄우지 않는다.
 */
export function resolveRendererIndexHtml(
  role: string,
  mainDir: string,
  fileExists: (filePath: string) => boolean,
  /** 설치본의 resources 폴더 (설치 파일이 웹 화면을 resources/web/<앱> 에 넣는다). 개발 실행이면 없음 */
  resourcesDir?: string,
): string | null {
  if (!role.startsWith('KDS_')) {
    return path.join(mainDir, '../renderer/index.html');
  }
  const kdsCandidates = [
    // 설치본: 허브가 태블릿에 내주는 KDS 화면과 같은 파일을 쓴다
    ...(resourcesDir ? [path.join(resourcesDir, 'web', 'kds', 'index.html')] : []),
    // 설치본: 패키징 시 KDS 빌드를 POS 번들 옆에 함께 넣는 자리
    path.join(mainDir, '../kds-renderer/index.html'),
    // 모노레포 개발 PC: apps/kds 빌드 산출물
    path.join(mainDir, '../../../kds/dist/index.html'),
  ];
  return kdsCandidates.find(fileExists) ?? null;
}
