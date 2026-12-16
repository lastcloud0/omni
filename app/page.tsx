"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { useOmni, type CtaAction } from "@/hooks/useOmni";
import type { MapIntent } from "@/lib/mapIntent";
import { useAudioLevel } from "@/hooks/useAudioLevel";
import { GradientOrb } from "@/components/GradientOrb";

// 상태별 오브 색조(hue 회전)
const STATUS_HUE: Record<string, number> = {
  idle: 0, // 파랑
  listening: 25, // 밝은 청록
  thinking: 90, // 보라
  responding: 175, // 초록/청록
};

export default function Home() {
  const router = useRouter();
  const [chatOpen, setChatOpen] = useState(false); // CHAT 모드(하단 대화 UI)

  // 음성/텍스트 CTA → 모드 전환
  const handleCta = (action: CtaAction) => {
    if (action === "vision-on") router.push("/vision");
    else if (action === "vision-off") router.push("/");
    else if (action === "map-on") router.push("/map");
    else if (action === "map-off") router.push("/");
    else if (action === "chat-on") setChatOpen(true);
    else if (action === "chat-off") setChatOpen(false);
  };

  // 지도 명령 → /map으로 파라미터 실어 이동 (맵에서 검색·경로 자동 실행)
  const handleMapNav = (intent: MapIntent) => {
    const p = new URLSearchParams();
    if (intent.type === "routeAB") {
      p.set("from", intent.from);
      p.set("to", intent.to);
      p.set("mode", intent.mode);
    } else if (intent.type === "route") {
      p.set("to", intent.query);
      p.set("mode", intent.mode);
    } else if (intent.type === "search") {
      p.set("q", intent.query);
    } else if (intent.type === "filter") {
      p.set("q", intent.category);
    } else {
      router.push("/map");
      return;
    }
    router.push(`/map?${p.toString()}`);
  };

  const {
    status,
    awake,
    interacted,
    interim,
    messages,
    interrupt,
    toggleAwake,
    sendText,
  } = useOmni({ onCta: handleCta, onMapNav: handleMapNav });
  const speaking = status === "thinking" || status === "responding";
  const micActive = awake && (status === "listening" || status === "responding");
  const { level } = useAudioLevel(micActive);
  const levelRef = useRef(0);
  levelRef.current = level; // 셰이더 오브에 음성 레벨 전달(리렌더 없이)
  const [draft, setDraft] = useState("");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    sendText(draft);
    setDraft("");
  };

  const recent = messages.slice(-6);
  const lastMsg = messages[messages.length - 1];

  return (
    <main className="relative mx-auto flex min-h-screen w-full max-w-2xl flex-col items-center justify-between px-4 py-8 sm:px-5 sm:py-10">
      {/* 네임 — 상단 중앙 (흰색 워드마크 SVG) */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo.svg"
        alt="OMNI"
        className="absolute left-1/2 top-7 h-5 -translate-x-1/2 opacity-90 select-none"
        draggable={false}
      />

      {/* 중앙: 코어(음성 허브) — 탭하면 말하던 것 중단 */}
      <section className="flex flex-1 items-center justify-center">
        <div
          className="relative flex items-center justify-center rounded-full"
          style={{ width: 620, height: 620, maxWidth: "92vmin", maxHeight: "92vmin" }}
        >
          <button
            onClick={() => { if (speaking) interrupt(); }}
            aria-label="OMNI"
            className="relative h-[420px] w-[420px] max-w-[92vmin]"
            style={{ maxHeight: "92vmin" }}
          >
            <GradientOrb
              audioRef={levelRef}
              config={{ hue: STATUS_HUE[status] ?? 0, rotationSpeed: speaking ? 0.6 : 0.3 }}
            />
          </button>

          {/* 받아쓰기 / 응답 자막 — "옴니" 활성화 후에만 표시 */}
          {interacted && (
            <div
              className="pointer-events-none absolute left-1/2 top-1/2 w-[min(90vw,520px)] text-center"
              style={{ transform: "translate(-50%, 180px)" }}
            >
              {interim ? (
                <p className="text-base text-sky-200/90">“{interim}”</p>
              ) : lastMsg ? (
                <p
                  className={`text-sm leading-relaxed ${
                    lastMsg.role === "assistant" ? "text-slate-200" : "text-sky-300/70"
                  }`}
                >
                  {lastMsg.content}
                </p>
              ) : null}
            </div>
          )}
        </div>
      </section>

      {/* 하단 글래스 독 — 모드 전환 툴바 (항상 노출). 챗 열리면 숨김 */}
      {!chatOpen && (
        <nav className="glass fixed bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full px-2 py-1.5">
          {[
            { label: "VISION", icon: "/icon-vision.svg", href: "/vision" },
            { label: "MAP", icon: "/icon-map.svg", href: "/map" },
            { label: "STOCKS", icon: "/icon-stocks.svg", href: "/stocks" },
            { label: "CHAT", icon: "/icon-chat.svg", onClick: () => { setChatOpen(true); if (!awake) toggleAwake(); } },
          ].map((it) => {
            const inner = (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={it.icon}
                  alt=""
                  className="h-6 w-6"
                  style={{ filter: "brightness(0) invert(1)", opacity: 0.9 }}
                  draggable={false}
                />
                <span className="text-[10px] tracking-wide text-slate-300">{it.label}</span>
              </>
            );
            const cls =
              "flex w-[62px] flex-col items-center gap-1 rounded-2xl px-1 py-2 transition hover:bg-sky-400/10 active:scale-95";
            return it.href ? (
              <a key={it.label} href={it.href} className={cls}>{inner}</a>
            ) : (
              <button key={it.label} onClick={it.onClick} className={cls}>{inner}</button>
            );
          })}
        </nav>
      )}

      {/* CHAT 모드 — 딤 배경 + 하단 오버레이(코어 위치 영향 X) */}
      {chatOpen && (
        <>
        {/* 딤 처리 — 코어와 계층 구분, 클릭 시 닫힘 */}
        <div
          className="fixed inset-0 z-20 bg-black/55 backdrop-blur-[1px]"
          onClick={() => setChatOpen(false)}
        />
        <div className="absolute inset-x-0 bottom-0 z-30 flex flex-col gap-2 px-4 pb-7 sm:px-5">
          {/* 대화 로그 (최근 몇 개) */}
          <div className="flex flex-col gap-2.5">
            <AnimatePresence initial={false}>
              {recent.map((m) => (
                <motion.div
                  key={m.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[82%] rounded-2xl px-4 py-2.5 text-[14px] leading-relaxed ${
                      m.role === "user"
                        ? "bg-sky-500/15 text-sky-50"
                        : "bg-white/[0.05] text-slate-100"
                    }`}
                  >
                    {m.content}
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>
          </div>

          {/* 실시간 음성 자막 */}
          <div className="h-5 text-center text-sm text-sky-300/70">
            {interim && <span>“{interim}”</span>}
          </div>

          {/* 입력창 + SEND (마이크 없음) */}
          <form onSubmit={submit} className="flex w-full items-center gap-2">
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="무엇이든 물어보세요…"
              className="h-12 min-w-0 flex-1 rounded-2xl border border-sky-400/30 bg-white/[0.06] px-4 text-[15px] text-sky-50 placeholder:text-slate-400/80 outline-none transition focus:border-sky-400/80 focus:bg-white/[0.09] focus:ring-2 focus:ring-sky-500/20"
            />
            <button
              type="submit"
              className="glass-btn h-12 shrink-0 rounded-2xl px-5 text-[13px] font-medium sm:px-6 sm:text-[14px]"
            >
              SEND
            </button>
            <button
              type="button"
              onClick={() => setChatOpen(false)}
              aria-label="닫기"
              className="h-12 w-12 shrink-0 rounded-2xl border border-white/15 bg-white/[0.06] text-[15px] text-slate-300 transition hover:border-sky-400/50 hover:text-sky-100"
            >
              ✕
            </button>
          </form>
        </div>
        </>
      )}
    </main>
  );
}
