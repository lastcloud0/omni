"use client";

import { useEffect, useRef, useState } from "react";
import { speak, stopSpeaking } from "@/lib/speak";

/**
 * STOCKS 모드 (Free) — 증권 앱 화면 스크린샷을 올리면 AI가 읽어 브리핑.
 * 안전 설계: 사용자가 능동 제공한 이미지를 그 순간만 분석, 서버 저장 안 함(휘발).
 * 로그인·거래는 다루지 않음. 토스 등 특정 앱과 무관한 범용 "증권 화면 리더".
 */
export default function StocksPage() {
  const [imgUrl, setImgUrl] = useState<string>("");
  const [b64, setB64] = useState<string>("");
  const [mime, setMime] = useState<string>("image/png");
  const [reply, setReply] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const onPick = (file?: File | null) => {
    if (!file || !file.type.startsWith("image/")) return;
    setMime(file.type);
    setReply("");
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      setImgUrl(dataUrl);
      setB64(dataUrl);
    };
    reader.readAsDataURL(file);
  };

  // 클립보드 붙여넣기(Ctrl+V) — 캡처 후 바로 붙여넣기.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of items) {
        if (it.type.startsWith("image/")) {
          onPick(it.getAsFile());
          e.preventDefault();
          break;
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  // 드래그 앤 드롭.
  const [dragOver, setDragOver] = useState(false);
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    onPick(e.dataTransfer.files?.[0]);
  };

  const brief = async (prompt: string) => {
    if (!b64) return;
    setBusy(true);
    setReply("");
    try {
      const res = await fetch("/api/vision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageBase64: b64, mimeType: mime, prompt }),
      });
      const data = await res.json();
      setReply(data.reply || "응답을 받지 못했습니다.");
    } catch {
      setReply("분석 요청에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  };

  const toggleSpeak = () => {
    if (speaking) {
      stopSpeaking();
      setSpeaking(false);
      return;
    }
    if (!reply) return;
    setSpeaking(true);
    speak(reply).then(() => setSpeaking(false));
  };

  const reset = () => {
    stopSpeaking();
    setImgUrl("");
    setB64("");
    setReply("");
    setSpeaking(false);
  };

  return (
    <main className="relative min-h-screen w-screen bg-[#02040a] px-4 py-8 text-slate-100">
      {/* 상단 로고 → 메인 */}
      <a href="/" aria-label="OMNI 메인" className="absolute left-1/2 top-6 -translate-x-1/2 opacity-90">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.svg" alt="OMNI" className="h-5" draggable={false} />
      </a>

      <div className="mx-auto mt-16 flex w-full max-w-md flex-col gap-4">
        <div className="text-center">
          <div className="text-[11px] tracking-[0.3em] text-sky-300/80">STOCKS</div>
          <h1 className="text-[17px] font-medium text-sky-50">증권 화면 브리핑</h1>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-400">
            증권 앱의 내 투자 화면을 캡처해서 올리면 AI가 읽어 브리핑합니다.
            이미지는 <span className="text-sky-200">저장되지 않고</span> 분석에만 쓰입니다.
          </p>
        </div>

        {/* 업로드 영역 — 클릭 / 붙여넣기(Ctrl+V) / 드래그앤드롭 */}
        {!imgUrl ? (
          <button
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            className={`glass flex h-44 flex-col items-center justify-center gap-2 rounded-2xl border-dashed text-slate-300 transition ${
              dragOver ? "border-sky-400/70 bg-sky-400/10 text-sky-200" : "hover:text-sky-200"
            }`}
          >
            <span className="text-3xl">📷</span>
            <span className="text-[13px]">스크린샷 올리기</span>
            <span className="text-[11px] text-slate-500">탭 · 붙여넣기(Ctrl+V) · 드래그</span>
          </button>
        ) : (
          <div className="glass overflow-hidden rounded-2xl p-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={imgUrl} alt="업로드한 화면" className="max-h-[42vh] w-full rounded-xl object-contain" />
          </div>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => onPick(e.target.files?.[0])}
        />

        {/* 액션 */}
        {imgUrl && (
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => brief("이 화면의 내 투자 상태를 브리핑해줘. 보유 종목, 수익률, 총 손익을 요약.")}
              disabled={busy}
              className="glass-btn h-10 flex-1 rounded-xl text-[13px] font-medium disabled:opacity-50"
            >
              {busy ? "분석 중…" : "📊 브리핑 받기"}
            </button>
            <button
              onClick={() => fileRef.current?.click()}
              className="h-10 rounded-xl border border-white/15 px-3 text-[13px] text-slate-300 transition hover:border-sky-400/50"
            >
              다시 선택
            </button>
            <button
              onClick={reset}
              className="h-10 rounded-xl border border-white/15 px-3 text-[13px] text-slate-300 transition hover:border-rose-400/50 hover:text-rose-200"
            >
              초기화
            </button>
          </div>
        )}

        {/* 결과 */}
        {(busy || reply) && (
          <div className="glass rounded-2xl p-4">
            {busy && !reply ? (
              <div className="text-[13px] text-sky-300/80">화면을 읽고 분석하는 중…</div>
            ) : (
              <>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] tracking-wider text-sky-300/80">OMNI 브리핑</span>
                  <button
                    onClick={toggleSpeak}
                    className="rounded-md border border-sky-400/30 px-2 py-1 text-[11px] text-sky-200 transition hover:border-sky-400/70 hover:bg-sky-400/10"
                  >
                    {speaking ? "⏹ 정지" : "🔊 음성으로"}
                  </button>
                </div>
                <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-slate-100">{reply}</p>
                <p className="mt-3 text-[10px] text-slate-500">
                  * 투자 참고용 요약이며 매매 추천이 아닙니다. 수치는 화면 인식 기반이라 오차가 있을 수 있습니다.
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
