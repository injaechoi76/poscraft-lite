import { useEffect, useState } from 'react';
import { CustomerDisplayPreview } from './CustomerDisplayPreview';
import { cdpBridge, type CustomerDisplayView } from './cdp-bridge';

/** 계산대 창: 고객 화면 창에 현재 내용을 보낸다 (그리는 것은 없다). 내용이 바뀔 때만 보낸다 */
export function CustomerDisplaySync({ view }: { view: CustomerDisplayView }) {
  const json = JSON.stringify(view);
  useEffect(() => {
    cdpBridge?.update(JSON.parse(json) as CustomerDisplayView);
  }, [json]);
  return null;
}

/**
 * 보조 모니터에 뜨는 고객 화면 창 (`?cdp=1`). 계산대 창이 보내 주는 내용을 그대로 그린다.
 * 이 창에는 로그인 세션이 없다 — 회원 조회·가입·해제는 계산대 창에 부탁하고, 결과는 계산대 창이 다시 보내 주는 내용으로 반영된다.
 */
export function CustomerDisplayScreen() {
  const [view, setView] = useState<CustomerDisplayView | null>(null);

  useEffect(() => {
    // 창 제목은 웹 페이지 제목을 따라간다 — 계산대 창과 구별되게 따로 붙인다
    document.title = 'POSCraft Lite — Customer Display';
    if (!cdpBridge) return;
    void cdpBridge.getView().then((v) => v && setView(v));
    return cdpBridge.onView(setView);
  }, []);

  if (!view || !cdpBridge) return <div className="fixed inset-0 bg-slate-950" />;
  const bridge = cdpBridge;

  return (
    <CustomerDisplayPreview
      variant="fullscreen"
      storeName={view.storeName}
      idleMessage={view.idleMessage}
      currencySymbol={view.currencySymbol}
      lang={view.lang}
      memberEnabled={view.memberEnabled}
      membershipPolicy={view.membershipPolicy}
      adsConfig={view.adsConfig}
      items={view.items}
      bill={{ total: view.total }}
      selectedMember={view.selectedMember}
      onSelectMember={(m) => {
        // 회원 선택은 계산대 창이 이미 반영해 보내 준다. 여기서는 "변경"(해제)만 부탁한다
        if (m === null) void bridge.memberAction({ type: 'CLEAR' });
      }}
      onClose={() => undefined}
      memberActions={{
        lookup: async (phone) => {
          const r = await bridge.memberAction({ type: 'LOOKUP', phone });
          if (!r.ok) throw new Error(r.message ?? '');
          return r.member ?? null;
        },
        register: async (phone, name) => {
          const r = await bridge.memberAction({ type: 'REGISTER', phone, name });
          if (!r.ok || !r.member) throw new Error(r.message ?? '');
          return r.member;
        },
      }}
    />
  );
}
