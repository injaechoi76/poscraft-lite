import { useEffect, useMemo, useRef, useState } from 'react';
import {
  coreLabel,
  evaluateTablePaymentModules,
  isTableNumberLabel,
  parseTableOrderConfig,
  resolveFloorGridLayout,
  tableDisplayName,
  type FloorFixture,
  type FloorFixtureKind,
  type TableOrderLandscapeLayout,
  type TableOrderOrientationMode,
  type TableOrderPortraitLayout,
  type UiLang,
} from '@poscraft-lite/core';
import { adminApi, type AdminBootstrapPayload, type DiningTableDto } from './api';
import { t } from './i18n';
import { runExclusive, type InFlightLock } from './in-flight';
import { tableSetSignature } from './table-layout-sync';

type TableShapeKind = 'RECT' | 'ROUND' | 'WIDE' | 'TALL';

interface EditableTableSlot {
  tableId: string;
  zoneName: string;
  tableNo: number;
  label: string;
  seats: number;
  shape: TableShapeKind;
  gridX: number;
  gridY: number;
}

const FIXTURE_PALETTE: { kind: FloorFixtureKind; icon: string; labelKey: Parameters<typeof t>[0]; style: string }[] = [
  { kind: 'ENTRANCE', icon: '🚪', labelKey: 'tbl.fxEntrance', style: 'bg-amber-100 border-amber-400 text-amber-900' },
  { kind: 'COUNTER', icon: '🖥️', labelKey: 'tbl.fxCounter', style: 'bg-indigo-100 border-indigo-400 text-indigo-900' },
  { kind: 'KITCHEN', icon: '🍳', labelKey: 'tbl.fxKitchen', style: 'bg-rose-100 border-rose-400 text-rose-900' },
  { kind: 'PILLAR', icon: '🧱', labelKey: 'tbl.fxPillar', style: 'bg-slate-200 border-slate-400 text-slate-700' },
  { kind: 'WINDOW', icon: '🪟', labelKey: 'tbl.fxWindow', style: 'bg-sky-100 border-sky-400 text-sky-900' },
  { kind: 'RESTROOM', icon: '🚻', labelKey: 'tbl.fxRestroom', style: 'bg-purple-100 border-purple-400 text-purple-900' },
];

function LandscapeLayoutThumb({ code, active }: { code: TableOrderLandscapeLayout; active: boolean }) {
  const stroke = active ? '#2563eb' : '#cbd5e1';
  if (code === 'L1') {
    // 분류 띠 (L1): 좌측 어두운 세로 띠 + 4x2 상품 카드 + 하단 장바구니 바
    return (
      <svg viewBox="0 0 120 76" className="w-28 h-18 rounded-lg border bg-slate-50" style={{ borderColor: stroke }}>
        <rect x="0" y="0" width="24" height="76" rx="4" fill="#1e293b" />
        <circle cx="8" cy="9" r="2.5" fill="#f59e0b" />
        <rect x="5" y="18" width="14" height="3" rx="1.5" fill="#94a3b8" />
        <rect x="5" y="25" width="14" height="3" rx="1.5" fill="#e2e8f0" />
        <rect x="5" y="32" width="14" height="3" rx="1.5" fill="#64748b" />
        <rect x="5" y="39" width="14" height="3" rx="1.5" fill="#64748b" />
        <rect x="5" y="65" width="14" height="5" rx="2" fill="#d97706" />
        {[0, 1, 2, 3].map((col) =>
          [0, 1].map((row) => (
            <g key={`${col}-${row}`}>
              <rect x={29 + col * 22} y={8 + row * 28} width="19" height="23" rx="3" fill="#cbd5e1" />
              <rect x={31 + col * 22} y={24 + row * 28} width="12" height="2.5" rx="1" fill="#64748b" />
            </g>
          )),
        )}
        <rect x="29" y="66" width="86" height="6" rx="3" fill="#2563eb" />
      </svg>
    );
  }
  if (code === 'L2') {
    // 장바구니 늘 보이기 (L2): 상단 헤더 + 좌측 분류 + 중앙 3x2 카드 + 우측 고정 장바구니
    return (
      <svg viewBox="0 0 120 76" className="w-28 h-18 rounded-lg border bg-white" style={{ borderColor: stroke }}>
        <rect x="0" y="0" width="120" height="10" fill="#1e293b" />
        <circle cx="104" cy="5" r="2" fill="#f59e0b" />
        <rect x="4" y="15" width="16" height="3" rx="1" fill="#2563eb" />
        <rect x="4" y="22" width="14" height="2.5" rx="1" fill="#cbd5e1" />
        <rect x="4" y="28" width="14" height="2.5" rx="1" fill="#cbd5e1" />
        <rect x="4" y="34" width="14" height="2.5" rx="1" fill="#cbd5e1" />
        {[0, 1, 2].map((col) =>
          [0, 1].map((row) => (
            <g key={`${col}-${row}`}>
              <rect x={24 + col * 21} y={14 + row * 28} width="18" height="24" rx="2.5" fill="#cbd5e1" />
              <rect x={26 + col * 21} y={32 + row * 28} width="11" height="2.5" rx="1" fill="#64748b" />
            </g>
          )),
        )}
        <line x1="89" y1="10" x2="89" y2="76" stroke="#e2e8f0" strokeWidth="1" />
        <rect x="93" y="15" width="22" height="3" rx="1" fill="#94a3b8" />
        <rect x="93" y="22" width="18" height="3" rx="1" fill="#cbd5e1" />
        <rect x="92" y="65" width="24" height="7" rx="2.5" fill="#2563eb" />
      </svg>
    );
  }
  // 큰 사진 (L3): 상단 어두운 분류 탭 + 3x2 와이드 대형 사진 카드 + 하단 장바구니 바
  return (
    <svg viewBox="0 0 120 76" className="w-28 h-18 rounded-lg border bg-slate-50" style={{ borderColor: stroke }}>
      <rect x="0" y="0" width="120" height="12" fill="#1e293b" />
      <rect x="6" y="4" width="14" height="4" rx="2" fill="#f8fafc" />
      <rect x="24" y="4" width="14" height="4" rx="2" fill="#64748b" />
      <rect x="42" y="4" width="14" height="4" rx="2" fill="#64748b" />
      {[0, 1, 2].map((col) =>
        [0, 1].map((row) => (
          <g key={`${col}-${row}`}>
            <rect x={6 + col * 37} y={16 + row * 24} width="33" height="20" rx="3" fill="#94a3b8" />
            <rect x={9 + col * 37} y={30 + row * 24} width="18" height="3" rx="1" fill="#1e293b" />
          </g>
        )),
      )}
      <rect x="6" y="66" width="108" height="6" rx="3" fill="#2563eb" />
    </svg>
  );
}

function PortraitLayoutThumb({ code, active }: { code: TableOrderPortraitLayout; active: boolean }) {
  const stroke = active ? '#2563eb' : '#cbd5e1';
  if (code === 'P1') {
    // 아래 한 줄 (P1): 상단 배너 + 분류 칩 + 3열 카드 + 하단 한 줄 장바구니 바
    return (
      <svg viewBox="0 0 68 96" className="w-16 h-23 rounded-lg border bg-white" style={{ borderColor: stroke }}>
        <rect x="0" y="0" width="68" height="9" fill="#1e293b" />
        <rect x="5" y="12" width="58" height="10" rx="2.5" fill="#78350f" />
        <rect x="5" y="25" width="14" height="4" rx="2" fill="#1e293b" />
        <rect x="21" y="25" width="14" height="4" rx="2" fill="#e2e8f0" />
        <rect x="37" y="25" width="14" height="4" rx="2" fill="#e2e8f0" />
        {[0, 1, 2].map((col) =>
          [0, 1].map((row) => (
            <g key={`${col}-${row}`}>
              <rect x={5 + col * 20} y={33 + row * 24} width="18" height="20" rx="2.5" fill="#cbd5e1" />
              <rect x={7 + col * 20} y={48 + row * 24} width="11" height="2.5" rx="1" fill="#64748b" />
            </g>
          )),
        )}
        <rect x="5" y="84" width="58" height="7" rx="3" fill="#2563eb" />
      </svg>
    );
  }
  // 큰 사진 (P2): 상단 분류 칩 + 2열 대형 사진 카드 + 하단 장바구니 바
  return (
    <svg viewBox="0 0 68 96" className="w-16 h-23 rounded-lg border bg-slate-50" style={{ borderColor: stroke }}>
      <rect x="0" y="0" width="68" height="9" fill="#1e293b" />
      <rect x="5" y="12" width="15" height="4.5" rx="2" fill="#1e293b" />
      <rect x="22" y="12" width="15" height="4.5" rx="2" fill="#e2e8f0" />
      <rect x="39" y="12" width="15" height="4.5" rx="2" fill="#e2e8f0" />
      {[0, 1].map((col) =>
        [0, 1, 2].map((row) => (
          <g key={`${col}-${row}`}>
            <rect x={5 + col * 30} y={20 + row * 20} width="28" height="17" rx="3" fill="#94a3b8" />
            <rect x={7 + col * 30} y={32 + row * 20} width="16" height="3" rx="1" fill="#1e293b" />
          </g>
        )),
      )}
      <rect x="5" y="84" width="58" height="7" rx="3" fill="#2563eb" />
    </svg>
  );
}

export function TablesSection({
  boot,
  lang,
  onChanged,
  onToast,
}: {
  boot: AdminBootstrapPayload;
  lang: UiLang;
  onChanged: () => void;
  onToast: (m: string) => void;
}) {
  const parsedCfg = useMemo(() => parseTableOrderConfig(boot.settings.tableOrderConfigJson), [boot.settings.tableOrderConfigJson]);
  const payCaps = useMemo(
    () => evaluateTablePaymentModules(boot.settings.country, boot.settings.paymentConfigJson),
    [boot.settings.country, boot.settings.paymentConfigJson],
  );

  const zones = useMemo(() => {
    const set = new Set<string>(boot.tables.map((t) => t.zoneName));
    if (set.size === 0) set.add(t('tbl.defaultZone', lang));
    return [...set];
  }, [boot.tables, lang]);

  const [activeZone, setActiveZone] = useState<string>(() => zones[0] ?? t('tbl.defaultZone', lang));
  const [newZoneInput, setNewZoneInput] = useState('');
  const [gridCols, setGridCols] = useState<number>(parsedCfg.gridCols);
  const [gridRows, setGridRows] = useState<number>(parsedCfg.gridRows);
  const [fixtures, setFixtures] = useState<FloorFixture[]>(parsedCfg.floorFixtures);
  const [activeTool, setActiveTool] = useState<'SELECT_OR_ADD' | FloorFixtureKind>('SELECT_OR_ADD');

  const toSlotList = (tables: DiningTableDto[], cols: number, rows: number, curFixtures: FloorFixture[]): EditableTableSlot[] => {
    const zNames = [...new Set(tables.map((t) => t.zoneName))];
    const resolvedAll: EditableTableSlot[] = [];
    for (const zn of zNames) {
      const zTables = tables.filter((t) => t.zoneName === zn);
      const zFx = curFixtures.filter((f) => f.zoneName === zn);
      const resolved = resolveFloorGridLayout(zTables, zFx, cols, rows);
      for (const tb of resolved.placedTables) {
        const shape: TableShapeKind =
          tb.shape === 'ROUND' || tb.shape === 'WIDE' || tb.shape === 'TALL' ? tb.shape : 'RECT';
        resolvedAll.push({
          tableId: tb.tableId,
          zoneName: tb.zoneName,
          tableNo: tb.tableNo,
          label: tb.label,
          seats: tb.seats,
          shape,
          gridX: tb.gridX,
          gridY: tb.gridY,
        });
      }
    }
    return resolvedAll;
  };

  const [slots, setSlots] = useState<EditableTableSlot[]>(() =>
    toSlotList(boot.tables, parsedCfg.gridCols, parsedCfg.gridRows, parsedCfg.floorFixtures),
  );
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [dragItem, setDragItem] = useState<{ type: 'TABLE' | 'FIXTURE'; id: string } | null>(null);
  const [layoutDirty, setLayoutDirty] = useState(false);

  // 테이블오더 가로/세로 레이아웃 · 결제 허용 · 공지 상태
  const [acceptingOrders, setAcceptingOrders] = useState(parsedCfg.acceptingOrders);
  const [orientationMode, setOrientationMode] = useState<TableOrderOrientationMode>(parsedCfg.orientationMode);
  const [layoutLandscape, setLayoutLandscape] = useState<TableOrderLandscapeLayout>(parsedCfg.layoutLandscape);
  const [layoutPortrait, setLayoutPortrait] = useState<TableOrderPortraitLayout>(parsedCfg.layoutPortrait);
  const [allowPayQris, setAllowPayQris] = useState(parsedCfg.allowTablePayQris);
  const [allowPayQr, setAllowPayQr] = useState(parsedCfg.allowTablePayQr);
  const [allowPayCard, setAllowPayCard] = useState(parsedCfg.allowTablePayCard);
  const [allowPayCounter, setAllowPayCounter] = useState(parsedCfg.allowPayAtCounter);
  const [noticeYn, setNoticeYn] = useState(parsedCfg.beforeOrderNoticeYn);
  const [noticeTitle, setNoticeTitle] = useState(parsedCfg.beforeOrderNoticeTitle);
  const [noticeBody, setNoticeBody] = useState(parsedCfg.beforeOrderNoticeBody);
  const [urgentText, setUrgentText] = useState(parsedCfg.urgentBannerText);
  const [bulkCount, setBulkCount] = useState('4');

  // 배치를 마지막으로 채운 테이블 목록의 표시 · 다른 곳에서 테이블이 바뀌었는지 · [새 구역] 처리 중 잠금
  const appliedTablesSig = useRef(tableSetSignature(boot.tables));
  const [tablesChangedElsewhere, setTablesChangedElsewhere] = useState(false);
  const zoneLock = useRef<InFlightLock>({ running: false });
  const [addingZone, setAddingZone] = useState(false);

  const reloadLayoutFromBoot = () => {
    setSlots(toSlotList(boot.tables, gridCols, gridRows, fixtures));
    appliedTablesSig.current = tableSetSignature(boot.tables);
    setLayoutDirty(false);
    setTablesChangedElsewhere(false);
    if (!zones.includes(activeZone) && zones[0]) {
      setActiveZone(zones[0]);
    }
  };

  useEffect(() => {
    // 관리자 웹은 허브 방송이 오면 종류와 상관없이 다시 읽는다 — 저장하지 않은 배치가 있으면 덮지 않는다(원본 POS 4446526e).
    // 다른 곳에서 테이블이 실제로 바뀐 때(추가 · 삭제 · 번호 · 구역)만 알림을 띄운다
    if (layoutDirty) {
      if (tableSetSignature(boot.tables) !== appliedTablesSig.current) setTablesChangedElsewhere(true);
      return;
    }
    reloadLayoutFromBoot();
  }, [boot.tables]);

  const zoneTables = slots.filter((t) => t.zoneName === activeZone);
  const zoneFixtures = fixtures.filter((f) => f.zoneName === activeZone);
  const effectiveGridRows = Math.max(
    gridRows,
    zoneTables.reduce((m, t) => Math.max(m, t.gridY + 1), 0),
    zoneFixtures.reduce((m, f) => Math.max(m, f.gridY + 1), 0),
  );
  const selectedSlot = slots.find((t) => t.tableId === selectedTableId) ?? null;
  // 테이블 이름은 번호만 (2026-12-01): 새 테이블은 지금 쓰는 순번 · 번호 중 가장 큰 것의 다음 번호를 받는다
  const nextTableNo = () =>
    slots.reduce((m, s) => Math.max(m, s.tableNo, isTableNumberLabel(s.label) ? Number(s.label) : 0), 0) + 1;

  const moveTableToCell = (tableId: string, targetX: number, targetY: number) => {
    setSlots((prev) => {
      const moving = prev.find((t) => t.tableId === tableId);
      if (!moving) return prev;
      const occupant = prev.find(
        (t) => t.zoneName === moving.zoneName && t.gridX === targetX && t.gridY === targetY && t.tableId !== tableId,
      );
      return prev.map((t) => {
        if (t.tableId === tableId) return { ...t, gridX: targetX, gridY: targetY };
        // 이미 다른 테이블이 있는 칸에 놓으면 두 테이블의 위치를 자연스럽게 맞교환(Swap)!
        if (occupant && t.tableId === occupant.tableId) {
          return { ...t, gridX: moving.gridX, gridY: moving.gridY };
        }
        return t;
      });
    });
    // 구조물이 있던 칸이면 구조물 제거
    setFixtures((prev) => prev.filter((f) => !(f.zoneName === activeZone && f.gridX === targetX && f.gridY === targetY)));
    setLayoutDirty(true);
  };

  const moveFixtureToCell = (fixtureId: string, targetX: number, targetY: number) => {
    const occupiedByTable = zoneTables.some((t) => t.gridX === targetX && t.gridY === targetY);
    if (occupiedByTable) return;
    setFixtures((prev) =>
      prev.map((f) => (f.id === fixtureId ? { ...f, gridX: targetX, gridY: targetY } : f)),
    );
    setLayoutDirty(true);
  };

  const handleEmptyCellClick = async (gx: number, gy: number) => {
    if (activeTool !== 'SELECT_OR_ADD') {
      const meta = FIXTURE_PALETTE.find((p) => p.kind === activeTool)!;
      const newFx: FloorFixture = {
        id: `FX-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        zoneName: activeZone,
        kind: activeTool,
        label: t(meta.labelKey, lang),
        gridX: gx,
        gridY: gy,
      };
      setFixtures((prev) => [
        ...prev.filter((f) => !(f.zoneName === activeZone && f.gridX === gx && f.gridY === gy)),
        newFx,
      ]);
      setLayoutDirty(true);
      return;
    }

    // 이미 선택된 테이블이 있으면 클릭한 빈 격자 칸으로 즉시 이동 (마우스 드래그 없이 클릭만으로도 배치 가능!)
    if (selectedTableId) {
      moveTableToCell(selectedTableId, gx, gy);
      return;
    }

    // 선택된 테이블이 없을 때 빈 칸 클릭 시 미저장 드래그 배치가 있으면 먼저 보존 후 새 테이블 생성
    if (layoutDirty) {
      if (!(await handleSaveFloorLayout())) return;
    }
    const nextNo = nextTableNo();
    await adminApi.upsertTable({
      zoneName: activeZone,
      tableNo: nextNo,
      label: String(nextNo),
      seats: 4,
      shape: 'RECT',
      posX: gx,
      posY: gy,
    });
    onChanged();
    onToast(t('tbl.toastAdded', lang, { zone: activeZone, col: gx + 1, row: gy + 1, name: tableDisplayName(String(nextNo), lang) }));
  };

  const applyAutoAlignPreset = (preset: 'AISLE_CENTER' | 'PERIMETER_U' | 'COMPACT_GRID') => {
    const sorted = [...zoneTables].sort((a, b) => a.tableNo - b.tableNo);
    const coords: [number, number][] = [];

    if (preset === 'AISLE_CENTER') {
      // 중앙 열(예: 6열일 때 2,3열 중 2번 열)을 빈 복도로 비워두고 좌·우 대칭 정렬
      const aisleCol = Math.floor(gridCols / 2) - (gridCols % 2 === 0 ? 1 : 0);
      for (let r = 1; r < gridRows; r++) {
        for (let c = 0; c < gridCols; c++) {
          if (c === aisleCol) continue;
          coords.push([c, r]);
        }
      }
    } else if (preset === 'PERIMETER_U') {
      // 창가·벽면 ㄷ자 배치 (가운데 홀 전체를 빈 공간으로 확보)
      for (let r = 1; r < gridRows; r++) coords.push([0, r]);
      for (let c = 1; c < gridCols - 1; c++) coords.push([c, gridRows - 1]);
      for (let r = gridRows - 2; r >= 1; r--) coords.push([gridCols - 1, r]);
      for (let r = 1; r < gridRows - 1; r++) {
        for (let c = 1; c < gridCols - 1; c++) coords.push([c, r]);
      }
    } else {
      for (let r = 0; r < gridRows; r++) {
        for (let c = 0; c < gridCols; c++) coords.push([c, r]);
      }
    }

    const mapped = new Map<string, [number, number]>();
    sorted.forEach((tb, idx) => {
      const target = coords[idx] ?? [idx % gridCols, Math.min(gridRows - 1, Math.floor(idx / gridCols))];
      mapped.set(tb.tableId, target);
    });

    setSlots((prev) =>
      prev.map((t) => {
        const hit = mapped.get(t.tableId);
        return hit ? { ...t, gridX: hit[0], gridY: hit[1] } : t;
      }),
    );
    setLayoutDirty(true);
    onToast(t('tbl.toastAutoAlign', lang));
  };

  const buildNextConfigObject = () => ({
    acceptingOrders,
    orientationMode,
    layoutLandscape,
    layoutPortrait,
    allowTablePayQris: payCaps.qris.ready ? allowPayQris : false,
    allowTablePayQr: payCaps.qr.ready ? allowPayQr : false,
    allowTablePayCard: payCaps.card.ready ? allowPayCard : false,
    allowPayAtCounter: allowPayCounter,
    gridCols,
    gridRows,
    floorFixtures: fixtures,
    beforeOrderNoticeYn: noticeYn,
    beforeOrderNoticeTitle: noticeTitle,
    beforeOrderNoticeBody: noticeBody,
    urgentBannerText: urgentText,
  });

  const handleSaveFloorLayout = async (): Promise<boolean> => {
    // 테이블 이름은 번호만(1~9999) · 테이블마다 다른 번호 — 어긴 테이블을 골라 보여 주고 저장하지 않는다
    const notNumber = slots.find((s) => !isTableNumberLabel(s.label));
    const wrong = notNumber ?? slots.find((s, i) => slots.findIndex((o) => o.label === s.label) !== i);
    if (wrong) {
      setActiveZone(wrong.zoneName);
      setSelectedTableId(wrong.tableId);
      onToast(notNumber ? t('tbl.errTableNo', lang) : t('tbl.errTableNoDup', lang, { no: wrong.label }));
      return false;
    }
    await Promise.all([
      adminApi.saveTablesLayout(
        slots.map((s) => ({
          tableId: s.tableId,
          posX: s.gridX,
          posY: s.gridY,
          shape: s.shape,
          seats: s.seats,
          label: s.label,
          zoneName: s.zoneName,
        })),
      ),
      adminApi.patchSettings({
        tableOrderConfigJson: JSON.stringify(buildNextConfigObject()),
      }),
    ]);
    setLayoutDirty(false);
    onChanged();
    onToast(t('tbl.toastLayoutSaved', lang));
    return true;
  };

  // 새 구역: 저장하지 않은 배치를 먼저 저장한다 (다시 읽으면 끌어 옮긴 자리가 사라지지 않게)
  const handleAddZone = async () => {
    const zn = newZoneInput.trim();
    if (!zn) return;
    if (layoutDirty && !(await handleSaveFloorLayout())) return;
    const nextNo = nextTableNo();
    await adminApi.upsertTable({
      zoneName: zn,
      tableNo: nextNo,
      label: String(nextNo),
      seats: 4,
      posX: 0,
      posY: 1,
    });
    setNewZoneInput('');
    setActiveZone(zn);
    onChanged();
  };

  const handleSaveTableOrderSettings = async () => {
    await adminApi.patchSettings({
      tableOrderConfigJson: JSON.stringify(buildNextConfigObject()),
    });
    onChanged();
    onToast(t('tbl.toastTOSaved', lang));
  };

  return (
    <div className="space-y-6">
      {/* =====================================================================
          1. 바둑판 격자 스냅(Snap-to-Grid) 홀 테이블 배치 에디터
         ===================================================================== */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-extrabold">
              {t('tbl.editorTitle', lang)}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {t('tbl.editorDesc', lang)}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSaveFloorLayout()}
              className={`px-5 py-2.5 rounded-xl text-xs font-extrabold shadow transition ${
                layoutDirty
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white animate-pulse'
                  : 'bg-slate-900 hover:bg-slate-800 text-white'
              }`}
            >
              {t('tbl.saveLayout', lang)} {layoutDirty ? t('tbl.changed', lang) : ''}
            </button>
          </div>
        </div>

        {/* 저장하지 않은 배치가 있는 동안 다른 곳에서 테이블이 바뀌었다 — 배치는 덮지 않고 알리기만 한다 */}
        {tablesChangedElsewhere && (
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs font-bold text-amber-800">
            <span>{t('tbl.changedElsewhere', lang)}</span>
            <button
              type="button"
              onClick={reloadLayoutFromBoot}
              className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-extrabold"
            >
              {t('tbl.reloadLayout', lang)}
            </button>
          </div>
        )}

        {/* 구역 탭 + 격자 크기 + 원클릭 자동 줄맞춤 프리셋 */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            {zones.map((z) => (
              <button
                key={z}
                type="button"
                onClick={() => {
                  setActiveZone(z);
                  setSelectedTableId(null);
                }}
                className={`px-3.5 py-1.5 rounded-lg font-extrabold ${
                  activeZone === z ? 'bg-slate-900 text-white' : 'bg-white border border-slate-300 text-slate-700'
                }`}
              >
                {z} ({slots.filter((t) => t.zoneName === z).length})
              </button>
            ))}
            <div className="inline-flex items-center gap-1 ml-1">
              <input
                type="text"
                value={newZoneInput}
                onChange={(e) => setNewZoneInput(e.target.value)}
                placeholder={t('tbl.newZonePh', lang)}
                className="w-32 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
              />
              <button
                type="button"
                disabled={addingZone}
                onClick={() => void runExclusive(zoneLock.current, handleAddZone, onToast, setAddingZone)}
                className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white font-bold disabled:opacity-50"
              >
                {t('tbl.addZone', lang)}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-slate-600">{t('tbl.gridSize', lang)}</span>
            <select
              value={`${gridCols}x${gridRows}`}
              onChange={(e) => {
                const [c, r] = e.target.value.split('x').map(Number);
                const nextCols = c || 6;
                const nextRows = r || 5;
                setGridCols(nextCols);
                setGridRows(nextRows);
                // 격자 크기를 축소해도 기존 테이블들이 겹치거나 사라지지 않도록 빈 슬롯으로 즉시 재배치
                setSlots((prev) =>
                  toSlotList(
                    prev.map((s) => ({
                      tableId: s.tableId,
                      zoneName: s.zoneName,
                      tableNo: s.tableNo,
                      label: s.label,
                      seats: s.seats,
                      shape: s.shape,
                      posX: s.gridX,
                      posY: s.gridY,
                    })),
                    nextCols,
                    nextRows,
                    fixtures,
                  ),
                );
                setLayoutDirty(true);
              }}
              className="rounded-lg border border-slate-300 bg-white px-2 py-1 font-bold"
            >
              <option value="5x4">{t('tbl.grid5x4', lang)}</option>
              <option value="6x5">{t('tbl.grid6x5', lang)}</option>
              <option value="8x6">{t('tbl.grid8x6', lang)}</option>
              <option value="10x7">{t('tbl.grid10x7', lang)}</option>
            </select>

            <span className="text-slate-300">|</span>
            <span className="font-bold text-slate-600">{t('tbl.autoAlign', lang)}</span>
            <button
              type="button"
              onClick={() => applyAutoAlignPreset('AISLE_CENTER')}
              className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 font-bold"
            >
              {t('tbl.presetAisle', lang)}
            </button>
            <button
              type="button"
              onClick={() => applyAutoAlignPreset('PERIMETER_U')}
              className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 font-bold"
            >
              {t('tbl.presetU', lang)}
            </button>
            <button
              type="button"
              onClick={() => applyAutoAlignPreset('COMPACT_GRID')}
              className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 font-bold"
            >
              {t('tbl.presetGrid', lang)}
            </button>
          </div>
        </div>

        {/* 도구 팔레트: 테이블 선택/추가 vs 매장 구조물(카운터·출입구·기둥 등) 찍기 */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-bold text-slate-500 mr-1">{t('tbl.toolLabel', lang)}</span>
            <button
              type="button"
              onClick={() => setActiveTool('SELECT_OR_ADD')}
              className={`px-3 py-1.5 rounded-xl font-extrabold border ${
                activeTool === 'SELECT_OR_ADD'
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white text-slate-700 border-slate-300'
              }`}
            >
              {t('tbl.toolSelect', lang)}
            </button>
            {FIXTURE_PALETTE.map((fx) => (
              <button
                key={fx.kind}
                type="button"
                onClick={() => {
                  setActiveTool(fx.kind);
                  setSelectedTableId(null);
                }}
                className={`px-2.5 py-1.5 rounded-xl font-bold border ${
                  activeTool === fx.kind
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {fx.icon} {t(fx.labelKey, lang)}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-slate-500">{t('tbl.bulk', lang)}</span>
            <input
              type="number"
              min={1}
              max={24}
              value={bulkCount}
              onChange={(e) => setBulkCount(e.target.value)}
              className="w-14 rounded-lg border border-slate-300 px-2 py-1 text-center font-bold"
            />
            <button
              type="button"
              onClick={async () => {
                if (layoutDirty) {
                  if (!(await handleSaveFloorLayout())) return;
                }
                const startNo = nextTableNo();
                await adminApi.bulkCreateTables({
                  zoneName: activeZone,
                  startNo,
                  count: Number(bulkCount) || 4,
                  seats: 4,
                });
                onChanged();
                onToast(t('tbl.toastBulk', lang, { zone: activeZone, n: bulkCount }));
              }}
              className="px-3 py-1.5 rounded-xl bg-slate-800 text-white font-bold"
            >
              {t('tbl.bulkBtn', lang)}
            </button>
          </div>
        </div>

        {/* 2D 바둑판 슬롯 캔버스 본체 */}
        <div className="p-4 rounded-2xl bg-slate-100 border-2 border-slate-200 overflow-x-auto">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: `repeat(${gridCols}, minmax(112px, 1fr))`,
              gap: '10px',
            }}
          >
            {Array.from({ length: effectiveGridRows }).map((_, rowIdx) =>
              Array.from({ length: gridCols }).map((__, colIdx) => {
                const tableHere = zoneTables.find((t) => t.gridX === colIdx && t.gridY === rowIdx);
                const fixtureHere = zoneFixtures.find((f) => f.gridX === colIdx && f.gridY === rowIdx);
                const occupiedOrder = tableHere
                  ? boot.openTickets.some((tk) => tk.ticket.tableId === tableHere.tableId && tk.ticket.status === 'OPEN')
                  : false;
                const isSelected = tableHere && tableHere.tableId === selectedTableId;

                return (
                  <div
                    key={`cell-${colIdx}-${rowIdx}`}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (!dragItem) return;
                      if (dragItem.type === 'TABLE') moveTableToCell(dragItem.id, colIdx, rowIdx);
                      else moveFixtureToCell(dragItem.id, colIdx, rowIdx);
                      setDragItem(null);
                    }}
                    onClick={() => {
                      if (!tableHere && !fixtureHere) {
                        void handleEmptyCellClick(colIdx, rowIdx);
                      }
                    }}
                    className={`h-24 rounded-2xl transition flex items-center justify-center p-1.5 ${
                      tableHere || fixtureHere
                        ? ''
                        : selectedTableId && activeTool === 'SELECT_OR_ADD'
                          ? 'border-2 border-dashed border-indigo-300 bg-indigo-50/40 hover:bg-indigo-100/60 cursor-pointer'
                          : 'border border-dashed border-slate-300/90 bg-white/55 hover:bg-white cursor-pointer'
                    }`}
                  >
                    {tableHere ? (
                      <div
                        draggable
                        onDragStart={() => setDragItem({ type: 'TABLE', id: tableHere.tableId })}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedTableId((cur) => (cur === tableHere.tableId ? null : tableHere.tableId));
                        }}
                        className={`w-full h-full p-2.5 border-2 shadow-xs cursor-grab active:cursor-grabbing flex flex-col justify-between transition ${
                          tableHere.shape === 'ROUND' ? 'rounded-full px-4 text-center items-center' : 'rounded-2xl'
                        } ${
                          isSelected
                            ? 'bg-indigo-600 text-white border-indigo-700 ring-4 ring-indigo-300'
                            : occupiedOrder
                              ? 'bg-emerald-50 border-emerald-500 text-slate-900'
                              : tableHere.shape === 'WIDE'
                                ? 'bg-amber-50/70 border-amber-400 text-slate-900'
                                : 'bg-white border-slate-300 hover:border-slate-500 text-slate-900'
                        }`}
                      >
                        <div className="flex items-center justify-between w-full gap-1">
                          <span className="font-extrabold text-sm truncate">{tableDisplayName(tableHere.label, lang)}</span>
                          {occupiedOrder && (
                            <span className="px-1.5 py-0.5 rounded-full bg-emerald-600 text-white text-[9px] font-black">
                              {t('tbl.dining', lang)}
                            </span>
                          )}
                        </div>
                        <div className={`text-[11px] font-semibold ${isSelected ? 'text-indigo-100' : 'text-slate-500'}`}>
                          {t('tbl.seatShape', lang, { n: tableHere.seats, shape: tableHere.shape === 'ROUND' ? t('tbl.shapeRound', lang) : tableHere.shape === 'WIDE' ? t('tbl.shapeWide', lang) : t('tbl.shapeRect', lang) })}
                        </div>
                      </div>
                    ) : fixtureHere ? (
                      (() => {
                        const fxMeta = FIXTURE_PALETTE.find((p) => p.kind === fixtureHere.kind) ?? FIXTURE_PALETTE[0]!;
                        return (
                          <div
                            draggable
                            onDragStart={() => setDragItem({ type: 'FIXTURE', id: fixtureHere.id })}
                            onClick={(e) => {
                              e.stopPropagation();
                              setFixtures((prev) => prev.filter((f) => f.id !== fixtureHere.id));
                              setLayoutDirty(true);
                            }}
                            title={t('tbl.fixTitle', lang)}
                            className={`w-full h-full rounded-xl border-2 border-dashed p-2 flex flex-col items-center justify-center text-center cursor-grab ${fxMeta.style}`}
                          >
                            <span className="text-base">{fxMeta.icon}</span>
                            <span className="text-[11px] font-extrabold mt-0.5">{fixtureHere.label}</span>
                            <span className="text-[9px] opacity-65">{t('tbl.fixDel', lang)}</span>
                          </div>
                        );
                      })()
                    ) : (
                      <span className="text-[10px] text-slate-400 font-medium select-none">
                        {activeTool !== 'SELECT_OR_ADD'
                          ? t('tbl.emptyFix', lang)
                          : selectedTableId
                            ? t('tbl.emptyMove', lang)
                            : t('tbl.emptyAisle', lang)}
                      </span>
                    )}
                  </div>
                );
              }),
            )}
          </div>
        </div>

        {/* 선택된 테이블 빠른 속성 편집 바 */}
        {selectedSlot && (
          <div className="p-4 rounded-xl bg-indigo-50 border border-indigo-200 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white font-extrabold">
                {t('tbl.selected', lang, { name: tableDisplayName(selectedSlot.label, lang), col: selectedSlot.gridX + 1, row: selectedSlot.gridY + 1 })}
              </span>
              <label className="inline-flex items-center gap-1.5 font-bold">
                {t('tbl.fNumber', lang)}
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={selectedSlot.label}
                  onChange={(e) => {
                    // 번호만: 숫자 말고는 지우고 맨 앞 0 은 뗀다 (1~9999)
                    const no = e.target.value.replace(/\D/g, '').replace(/^0+/, '').slice(0, 4);
                    setSlots((prev) =>
                      prev.map((t) => (t.tableId === selectedSlot.tableId ? { ...t, label: no } : t)),
                    );
                    setLayoutDirty(true);
                  }}
                  className="w-24 rounded-lg border border-slate-300 bg-white px-2 py-1"
                />
              </label>
              <label className="inline-flex items-center gap-1.5 font-bold">
                {t('tbl.fSeats', lang)}
                <select
                  value={selectedSlot.seats}
                  onChange={(e) => {
                    setSlots((prev) =>
                      prev.map((t) =>
                        t.tableId === selectedSlot.tableId ? { ...t, seats: Number(e.target.value) || 4 } : t,
                      ),
                    );
                    setLayoutDirty(true);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1"
                >
                  {[2, 4, 6, 8, 10, 12].map((n) => (
                    <option key={n} value={n}>
                      {t('tbl.nSeats', lang, { n })}
                    </option>
                  ))}
                </select>
              </label>
              <label className="inline-flex items-center gap-1.5 font-bold">
                {t('tbl.fShape', lang)}
                <select
                  value={selectedSlot.shape}
                  onChange={(e) => {
                    setSlots((prev) =>
                      prev.map((t) =>
                        t.tableId === selectedSlot.tableId ? { ...t, shape: e.target.value as TableShapeKind } : t,
                      ),
                    );
                    setLayoutDirty(true);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1"
                >
                  <option value="RECT">{t('tbl.optRect', lang)}</option>
                  <option value="ROUND">{t('tbl.optRound', lang)}</option>
                  <option value="WIDE">{t('tbl.optWide', lang)}</option>
                  <option value="TALL">{t('tbl.optTall', lang)}</option>
                </select>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  const occupied = boot.openTickets.some(
                    (tk) => tk.ticket.tableId === selectedSlot.tableId && tk.ticket.status === 'OPEN',
                  );
                  if (occupied) {
                    onToast(t('tbl.toastCantDelete', lang));
                    return;
                  }
                  try {
                    // 저장하지 않은 배치를 먼저 저장한다 (지운 뒤 다시 읽으면 끌어 옮긴 자리가 사라지지 않게)
                    if (layoutDirty && !(await handleSaveFloorLayout())) return;
                    await adminApi.deleteTable(selectedSlot.tableId);
                    setSelectedTableId(null);
                    onChanged();
                    onToast(t('tbl.toastDeleted', lang, { name: tableDisplayName(selectedSlot.label, lang) }));
                  } catch (e) {
                    onToast((e as Error).message);
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-bold"
              >
                {t('tbl.delTable', lang)}
              </button>
              <button
                type="button"
                onClick={() => setSelectedTableId(null)}
                className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 font-bold"
              >
                {t('tbl.deselect', lang)}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* =====================================================================
          2. 테이블오더 가로(L1~L3) · 세로(P1~P2) 메뉴 화면 배치 (원본 POS 동일 미니어처 카드)
         ===================================================================== */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base font-extrabold">{t('tbl.s2Title', lang)}</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {t('tbl.s2Desc', lang)}
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="font-bold text-slate-600">{t('tbl.orientBase', lang)}</span>
            {(
              [
                ['AUTO', t('tbl.orAuto', lang)],
                ['LANDSCAPE', t('tbl.orLandscape', lang)],
                ['PORTRAIT', t('tbl.orPortrait', lang)],
              ] as const
            ).map(([m, labelText]) => (
              <button
                key={m}
                type="button"
                onClick={() => setOrientationMode(m)}
                className={`px-3 py-1.5 rounded-xl font-extrabold border ${
                  orientationMode === m
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-slate-50 text-slate-700 border-slate-200'
                }`}
              >
                {labelText}
              </button>
            ))}
          </div>
        </div>

        {/* 가로 배치 (TO_LAYOUT_LANDSCAPE): L1 / L2 / L3 */}
        <div className="flex flex-wrap items-center justify-between gap-6 py-2 border-b border-slate-100">
          <div className="space-y-1 max-w-md">
            <div className="text-sm font-extrabold text-slate-900">{t('tbl.menuLandscape', lang)}</div>
            <div className="text-[11px] font-mono text-slate-400">TO_LAYOUT_LANDSCAPE</div>
            <div className="text-xs text-slate-500">
              {t('tbl.menuLandscapeDesc', lang)}
            </div>
          </div>

          <div className="flex flex-wrap gap-3">
            {(
              [
                { code: 'L1', title: t('tbl.l1', lang) },
                { code: 'L2', title: t('tbl.l2', lang) },
                { code: 'L3', title: t('tbl.l3', lang) },
              ] as const
            ).map((opt) => {
              const active = layoutLandscape === opt.code;
              return (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => setLayoutLandscape(opt.code)}
                  className={`p-3 rounded-2xl border-2 flex flex-col items-center gap-2 transition ${
                    active
                      ? 'border-blue-600 bg-blue-50/40 text-blue-700 shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                  }`}
                >
                  <LandscapeLayoutThumb code={opt.code} active={active} />
                  <span className="text-xs font-extrabold">
                    {active ? '✓ ' : ''}
                    {opt.title}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 세로 배치 (TO_LAYOUT_PORTRAIT): P1 / P2 */}
        <div className="flex flex-wrap items-center justify-between gap-6 py-2">
          <div className="space-y-1 max-w-md">
            <div className="text-sm font-extrabold text-slate-900">{t('tbl.menuPortrait', lang)}</div>
            <div className="text-[11px] font-mono text-slate-400">TO_LAYOUT_PORTRAIT</div>
            <div className="text-xs text-slate-500">{t('tbl.menuPortraitDesc', lang)}</div>
          </div>

          <div className="flex flex-wrap gap-3">
            {(
              [
                { code: 'P1', title: t('tbl.p1', lang) },
                { code: 'P2', title: t('tbl.p2', lang) },
              ] as const
            ).map((opt) => {
              const active = layoutPortrait === opt.code;
              return (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => setLayoutPortrait(opt.code)}
                  className={`px-4 py-3 rounded-2xl border-2 flex flex-col items-center gap-2 transition ${
                    active
                      ? 'border-blue-600 bg-blue-50/40 text-blue-700 shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                  }`}
                >
                  <PortraitLayoutThumb code={opt.code} active={active} />
                  <span className="text-xs font-extrabold">
                    {active ? '✓ ' : ''}
                    {opt.title}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* =====================================================================
          3. 테이블 직접 결제 허용 옵션 (결제 모듈 연동 감지형) & 주문 공지 설정
         ===================================================================== */}
      <div className="grid grid-cols-12 gap-6">
        <div className="col-span-7 bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
          <div>
            <h3 className="text-base font-extrabold">
              {t('tbl.s3Title', lang)}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {t('tbl.s3Desc', lang)}
            </p>
          </div>

          <div className="space-y-2.5 text-xs">
            {payCaps.qris.supportedInCountry && (
              <label
                className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                  payCaps.qris.ready ? 'bg-slate-50 border-slate-200 cursor-pointer' : 'bg-slate-100/70 border-slate-200 opacity-75'
                }`}
              >
                <div>
                  <div className="font-extrabold text-slate-900 flex items-center gap-2">
                    <span>{t('tbl.qrisAllow', lang)}</span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                        payCaps.qris.ready ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {payCaps.qris.ready ? `✓ ${coreLabel(payCaps.qris.moduleLabel, lang)}` : `🔒 ${coreLabel(payCaps.qris.moduleLabel, lang)}`}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {payCaps.qris.ready
                      ? t('tbl.qrisReady', lang)
                      : coreLabel(payCaps.qris.reasonIfLocked, lang)}
                  </div>
                </div>
                <input
                  type="checkbox"
                  disabled={!payCaps.qris.ready}
                  checked={payCaps.qris.ready && allowPayQris}
                  onChange={(e) => setAllowPayQris(e.target.checked)}
                  className="h-5 w-5 accent-indigo-600 shrink-0"
                />
              </label>
            )}

            <label
              className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                payCaps.qr.ready ? 'bg-slate-50 border-slate-200 cursor-pointer' : 'bg-slate-100/70 border-slate-200 opacity-75'
              }`}
            >
              <div>
                <div className="font-extrabold text-slate-900 flex items-center gap-2">
                  <span>{t('tbl.qrAllow', lang)}</span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      payCaps.qr.ready ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'
                    }`}
                  >
                    {payCaps.qr.ready ? `✓ ${coreLabel(payCaps.qr.moduleLabel, lang)}` : `🔒 ${coreLabel(payCaps.qr.moduleLabel, lang)}`}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {payCaps.qr.ready
                    ? t('tbl.qrReady', lang)
                    : coreLabel(payCaps.qr.reasonIfLocked, lang)}
                </div>
              </div>
              <input
                type="checkbox"
                disabled={!payCaps.qr.ready}
                checked={payCaps.qr.ready && allowPayQr}
                onChange={(e) => setAllowPayQr(e.target.checked)}
                className="h-5 w-5 accent-indigo-600 shrink-0"
              />
            </label>

            <label
              className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                payCaps.card.ready ? 'bg-slate-50 border-slate-200 cursor-pointer' : 'bg-slate-100/70 border-slate-200 opacity-75'
              }`}
            >
              <div>
                <div className="font-extrabold text-slate-900 flex items-center gap-2">
                  <span>{t('tbl.cardAllow', lang)}</span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      payCaps.card.ready ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'
                    }`}
                  >
                    {payCaps.card.ready ? `✓ ${coreLabel(payCaps.card.moduleLabel, lang)}` : `🔒 ${coreLabel(payCaps.card.moduleLabel, lang)}`}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {payCaps.card.ready
                    ? t('tbl.cardReady', lang)
                    : coreLabel(payCaps.card.reasonIfLocked, lang)}
                </div>
              </div>
              <input
                type="checkbox"
                disabled={!payCaps.card.ready}
                checked={payCaps.card.ready && allowPayCard}
                onChange={(e) => setAllowPayCard(e.target.checked)}
                className="h-5 w-5 accent-indigo-600 shrink-0"
              />
            </label>

            <label className="p-3.5 rounded-xl border border-slate-200 bg-white flex items-center justify-between gap-3 cursor-pointer">
              <div>
                <div className="font-extrabold text-slate-900">{t('tbl.counterLater', lang)}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {t('tbl.counterLaterDesc', lang)}
                </div>
              </div>
              <input
                type="checkbox"
                checked={allowPayCounter}
                onChange={(e) => setAllowPayCounter(e.target.checked)}
                className="h-5 w-5 accent-emerald-600 shrink-0"
              />
            </label>
          </div>
        </div>

        {/* 우측: 운영 ON/OFF & 긴급 공지 & 주문 전 확인 팝업 */}
        <div className="col-span-5 bg-white rounded-2xl border border-slate-200 p-6 shadow-xs flex flex-col justify-between space-y-4 text-xs">
          <div className="space-y-3">
            <h3 className="text-base font-extrabold">{t('tbl.s4Title', lang)}</h3>

            <label className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 font-bold">
              <span>{t('tbl.accepting', lang)}</span>
              <input
                type="checkbox"
                checked={acceptingOrders}
                onChange={(e) => setAcceptingOrders(e.target.checked)}
                className="h-4 w-4 accent-emerald-600"
              />
            </label>

            <div>
              <label className="block font-semibold text-slate-600 mb-1">{t('tbl.urgent', lang)}</label>
              <input
                type="text"
                value={urgentText}
                onChange={(e) => setUrgentText(e.target.value)}
                placeholder={t('tbl.urgentPh', lang)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>

            <label className="inline-flex items-center gap-2 font-bold pt-1">
              <input type="checkbox" checked={noticeYn} onChange={(e) => setNoticeYn(e.target.checked)} />
              {t('tbl.noticeChk', lang)}
            </label>

            {noticeYn && (
              <div className="space-y-2">
                <input
                  type="text"
                  value={noticeTitle}
                  onChange={(e) => setNoticeTitle(e.target.value)}
                  placeholder={t('tbl.noticeTitlePh', lang)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold"
                />
                <textarea
                  rows={3}
                  value={noticeBody}
                  onChange={(e) => setNoticeBody(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                />
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleSaveTableOrderSettings()}
            className="w-full py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-extrabold shadow"
          >
            {t('tbl.saveAll', lang)}
          </button>
        </div>
      </div>
    </div>
  );
}
