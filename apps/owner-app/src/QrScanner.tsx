import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import type { UiLang } from '@poscraft-lite/core';
import { t } from './i18n';

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}

/**
 * 휴대폰 카메라로 QR 찍기 — 관리자 웹의 사장님앱 등록 QR 을 바로 읽는다.
 * 브라우저 엔진의 기본 QR 인식(BarcodeDetector)을 먼저 쓰고, 없으면 jsQR(Apache-2.0)로 화면을 해독한다.
 * (Google ML Kit 은 오픈소스가 아니라 쓰지 않는다)
 */
export function QrScanner({ lang, onResult, onClose }: { lang: UiLang; onResult: (text: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const Detector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
    const detector = Detector ? new Detector({ formats: ['qr_code'] }) : null;

    const tick = async () => {
      if (stopped) return;
      const video = videoRef.current;
      if (video && video.readyState >= 2 && ctx) {
        let found: string | null = null;
        if (detector) {
          try {
            found = (await detector.detect(video))[0]?.rawValue ?? null;
          } catch {
            found = null;
          }
        }
        if (!found) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          found = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
        }
        if (found) {
          stopped = true;
          onResult(found);
          return;
        }
      }
      timer = setTimeout(() => void tick(), 250);
    };

    void navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then((s) => {
        if (stopped) {
          s.getTracks().forEach((tr) => tr.stop());
          return;
        }
        stream = s;
        const video = videoRef.current;
        if (video) {
          video.srcObject = s;
          void video.play();
        }
        void tick();
      })
      .catch(() => setError(t('qr.cameraDenied', lang)));
    if (!navigator.mediaDevices) setError(t('qr.cameraDenied', lang));

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [lang, onResult]);

  return (
    <div className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-center p-5">
      <div className="w-full max-w-sm space-y-3">
        <div className="text-sm font-extrabold text-white text-center">{t('qr.title', lang)}</div>
        <div className="relative aspect-square w-full rounded-3xl overflow-hidden bg-slate-900 border border-slate-700">
          <video ref={videoRef} playsInline muted className="absolute inset-0 h-full w-full object-cover" />
          <div className="absolute inset-[18%] rounded-2xl border-4 border-emerald-400/80" />
        </div>
        {error ? (
          <p className="text-xs font-bold text-rose-300 text-center">{error}</p>
        ) : (
          <p className="text-xs text-slate-300 text-center leading-relaxed">{t('qr.hint', lang)}</p>
        )}
        <button type="button" onClick={onClose} className="w-full py-3 rounded-2xl bg-slate-800 text-white font-extrabold text-sm">
          {t('qr.close', lang)}
        </button>
      </div>
    </div>
  );
}
