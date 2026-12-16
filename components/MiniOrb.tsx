"use client";

import { GradientOrb } from "@/components/GradientOrb";

interface Props {
  label: string;
  size?: number;
  /** 강조(활성) — 크기 강화. */
  active?: boolean;
  /** 코어와 색을 맞추는 hue(도). 코어 STATUS_HUE와 동일 값 주면 완전 통일. */
  hue?: number;
  /**
   * 셰이더 캔버스를 실제로 마운트할지. 메뉴가 열려 보일 때만 true로 주면
   * R3F가 정확한 크기를 측정하고 WebGL 컨텍스트도 그때만 쓴다.
   */
  mounted?: boolean;
}

/** 라벨 → public 아이콘 파일. */
const ICON_SRC: Record<string, string> = {
  VISION: "/icon-vision.svg",
  MAP: "/icon-map.svg",
  CHAT: "/icon-chat.svg",
  STOCKS: "/icon-stocks.svg",
};

/**
 * 위성 메뉴 버튼 본체 — **메인 코어와 동일한 GradientOrb 셰이더**를 미니 오브로 깔고,
 * 그 위에 아이콘 심볼(흰색)을 올린다. 각 아이콘이 코어의 미니 버전처럼 보인다.
 */
export function MiniOrb({ label, size = 60, active = false, hue = 0, mounted = true }: Props) {
  const key = label.toUpperCase();
  const src = ICON_SRC[key];
  if (!src) return null;
  return (
    <span
      className="relative block overflow-hidden rounded-full"
      style={{
        width: size,
        height: size,
        lineHeight: 0,
        transform: active ? "scale(1.06)" : undefined,
        transition: "transform 160ms ease",
        // 닫힘/대기 시 보이는 정적 다크 오브(코어 톤). 캔버스가 뜨면 그 위를 덮는다.
        background:
          "radial-gradient(circle at 38% 32%, #2b2352 0%, #141034 45%, #06040f 100%)",
        boxShadow: "0 0 14px rgba(99,102,241,0.45), inset 0 1px 6px rgba(180,200,255,0.15)",
      }}
    >
      {/* 메인 코어와 동일 셰이더 */}
      {mounted && (
        <span className="absolute inset-0">
          <GradientOrb
            className="pointer-events-none"
            config={{ hue, rotationSpeed: 0.3 }}
          />
        </span>
      )}
      {/* 아이콘 심볼 — 흰색 실루엣, 오브 위에 */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={label}
        draggable={false}
        className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
        style={{
          width: Math.round(size * 0.5),
          height: Math.round(size * 0.5),
          filter: "brightness(0) invert(1) drop-shadow(0 1px 2px rgba(0,0,0,0.5))",
          opacity: 0.95,
        }}
      />
    </span>
  );
}
