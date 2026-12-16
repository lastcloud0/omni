import { NextResponse } from "next/server";

export const runtime = "nodejs";

// 이미지(스크린샷)를 읽어 분석하는 멀티모달 엔드포인트. Gemini vision 사용.
// ★ 화면 리더 어댑터의 "웹=스크린샷" 경로. 나중에 확장(탭 DOM)으로 승격 시 이건 유지.
const MODELS = ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-2.5-flash-lite"];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function callGemini(model: string, apiKey: string, body: string) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body }
  );
  if (res.ok) {
    const data = await res.json();
    const reply =
      data.candidates?.[0]?.content?.parts
        ?.map((p: { text?: string }) => p.text || "")
        .join("")
        .trim() || "";
    return { ok: true as const, reply };
  }
  const retryable = res.status === 429 || res.status === 503 || res.status >= 500;
  return { ok: false as const, status: res.status, retryable, errText: await res.text() };
}

export async function POST(req: Request) {
  const { imageBase64, mimeType, prompt } = await req
    .json()
    .catch(() => ({ imageBase64: "", mimeType: "", prompt: "" }));

  if (!imageBase64 || typeof imageBase64 !== "string") {
    return NextResponse.json({ reply: "이미지를 인식하지 못했습니다." });
  }
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ reply: "AI 키가 설정되지 않았습니다." });
  }

  // data URL 접두사가 있으면 제거.
  const b64 = imageBase64.replace(/^data:[^;]+;base64,/, "");
  const mime = mimeType || "image/png";

  const body = JSON.stringify({
    system_instruction: {
      parts: [
        {
          text:
            "너는 사용자가 올린 증권 앱 화면 스크린샷을 읽고 분석하는 투자 비서다. " +
            "화면에서 보유 종목, 수량/평가금액, 수익률, 총 자산/손익을 최대한 정확히 읽어라. " +
            "읽은 값에만 근거해 요약하고, 화면에 없는 수치는 추정하지 말고 '화면에 없음'이라 하라. " +
            "매수·매도 추천은 하지 않는다. 한국어로 간결하게.",
        },
      ],
    },
    contents: [
      {
        role: "user",
        parts: [
          { text: prompt || "이 화면의 내 투자 상태를 브리핑해줘." },
          { inline_data: { mime_type: mime, data: b64 } },
        ],
      },
    ],
    generationConfig: { temperature: 0.4, maxOutputTokens: 1024 },
  });

  try {
    for (const model of MODELS) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await callGemini(model, apiKey, body);
        if (r.ok) return NextResponse.json({ reply: r.reply || "…" });
        console.error("vision error:", model, r.status, r.errText?.slice(0, 120));
        if (!r.retryable) break;
        await sleep(700);
      }
    }
  } catch (e) {
    console.error(e);
  }
  return NextResponse.json({ reply: "지금 분석이 어렵습니다. 잠시 후 다시 시도해 주세요." });
}
