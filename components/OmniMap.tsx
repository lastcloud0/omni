"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import maplibregl, { type Map as MLMap, type Marker } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  omniMapStyle,
  poiKindKo,
  POI_CATEGORIES,
  POI_RANK_FILTER_DOT,
  POI_RANK_FILTER_LABEL,
  poiCategoryFilter,
} from "@/lib/mapStyle";
import { searchPlaces, zoomForKind, type GeoResult } from "@/lib/geocode";
import { interpret, type MapResult } from "@/lib/mapAI";
import { useSpeechRecognition } from "@/hooks/useSpeechRecognition";
import { HandTracker } from "@/components/HandTracker";
import { createGestureReader } from "@/lib/handGesture";
import type { HandFrame } from "@/hooks/useHandTracking";
import { GradientOrb } from "@/components/GradientOrb";
import { useAudioLevel } from "@/hooks/useAudioLevel";
import { useDraggable } from "@/hooks/useDraggable";
import {
  fetchRoute,
  formatRoute,
  speakableSummary,
  type RouteMode,
  type RouteResult,
} from "@/lib/route";
import { speak, stopSpeaking } from "@/lib/speak";

/** 처음 보이는 지구본 시점 (한반도가 정면). */
const HOME = { center: [127.5, 36.5] as [number, number], zoom: 1.6, pitch: 0, bearing: 0 };
/** 3D 건물이 보이기 시작하는 줌 — 이 위로 올라가면 자동으로 기울인다. */
const BUILDING_ZOOM = 15;
const TILT = 60;

// ── 핸드 컨트롤 → 지도 카메라 변환 ─────────────────────────────
// 제스처 판정(데드존·히스테리시스·강도)은 VISION과 100% 동일한 공용 모듈을 쓴다.
// 여기 두 상수는 "단위 변환"일 뿐 — VISION은 카메라 거리, MAP은 bearing(도)/zoom(레벨).
const HAND_BEARING_DEG = 180 / Math.PI; // 회전: rad/프레임 → 도/프레임 (동일 각속도)
const HAND_ZOOM_GAIN = 0.06; // 줌: openness rate(-1..1) → 지도 줌레벨/프레임 (느리게)
const MAP_ZOOM_MIN = 2;
const MAP_ZOOM_MAX = 19;

interface Pin extends GeoResult {}

/** 경로 표시 상태. */
interface RouteState {
  mode: RouteMode;
  label: string; // "11.5km · 14분"
  loading: boolean;
  error?: string;
  result?: RouteResult; // 도로·회전 상세 (정보 박스용)
  destName?: string;
}

/** 클릭한 POI 정보 카드. */
interface PoiCard {
  name: string;
  kind: string;
  lon: number;
  lat: number;
  /** 화면상 클릭 지점(px) — 카드를 그 근처에 띄운다. */
  x: number;
  y: number;
}

export function OmniMap() {
  const holder = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const markersRef = useRef<Marker[]>([]);
  const autoTilted = useRef(false); // 자동 기울임을 한 번만 하기 위한 플래그

  const [ready, setReady] = useState(false);
  const [zoom, setZoom] = useState(HOME.zoom);
  const [pitch, setPitch] = useState(0);
  const [pins, setPins] = useState<Pin[]>([]);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GeoResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [openList, setOpenList] = useState(false);
  const [card, setCard] = useState<PoiCard | null>(null);
  const [route, setRoute] = useState<RouteState | null>(null);
  const [category, setCategory] = useState<string | null>(null); // 활성 업종 필터
  const [micOn, setMicOn] = useState(false); // 음성 명령 수신
  const [voiceHint, setVoiceHint] = useState(""); // 최근 인식/처리 안내
  const [camOn, setCamOn] = useState(false); // 핸드 컨트롤(웹캠)
  const [handFrame, setHandFrame] = useState<HandFrame | null>(null);
  const gesture = useRef(createGestureReader());
  const [menuOpen, setMenuOpen] = useState(false); // 코어 탭 → 반원 설정 아크
  const [chatOpen, setChatOpen] = useState(false); // 코어→채팅 아이콘 → 입력창
  const [routeExpanded, setRouteExpanded] = useState(false); // 경로 회전안내 펼침
  // 경로 정보박스 위치 — 드래그로 이동 가능.
  const routeDrag = useDraggable({ initial: { x: 12, y: 72, w: 280, h: 150 } });

  // 코어 음성반응 — 마이크 켜졌을 때 오디오 레벨로 맥동.
  const { level: audioLevel } = useAudioLevel(micOn);
  const audioLvl = useRef(0);
  audioLvl.current = audioLevel;
  const [sound, setSound] = useState(false); // OMNI 음성 요약 on/off
  const soundRef = useRef(false);
  soundRef.current = sound;
  const routeAbort = useRef<AbortController | null>(null);
  const dashAnim = useRef<number | null>(null); // 흐르는 대시 애니메이션 프레임
  const flyRef = useRef<{ cancel: boolean }>({ cancel: true }); // 경로 카메라 무빙 취소 플래그

  // 사운드 토글 복원/저장.
  useEffect(() => {
    setSound(localStorage.getItem("omni.map.sound") === "1");
  }, []);
  const toggleSound = () => {
    setSound((s) => {
      const next = !s;
      localStorage.setItem("omni.map.sound", next ? "1" : "0");
      if (!next) stopSpeaking();
      return next;
    });
  };

  // ── 지도 생성 ────────────────────────────────────────────────
  useEffect(() => {
    if (!holder.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: holder.current,
      style: omniMapStyle(),
      ...HOME,
      maxPitch: 75,
      attributionControl: { compact: true },
      // 한글 라벨은 서버 글리프 대신 로컬 폰트로 그린다 (Pretendard).
      localIdeographFontFamily: "'Pretendard Variable', Pretendard, sans-serif",
    });
    mapRef.current = map;
    if (process.env.NODE_ENV !== "production") {
      (window as unknown as { __omniMap?: MLMap }).__omniMap = map;
    }

    // 스타일/타일 오류는 조용히 삼키지 말고 콘솔에 남긴다.
    map.on("error", (e) => console.error("[OmniMap]", e?.error?.message || e));

    map.on("style.load", () => {
      // 지구본 투영은 스타일 로드 뒤에 켜야 한다 (먼저 부르면 에러).
      map.setProjection({ type: "globe" });

      // ── 경로 레이어 (건물 위 오버레이) — 팔란티어풍 네온 글로우 ──
      map.addSource("omni-route", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      // 1) 바깥 글로우 (굵고 흐릿)
      map.addLayer({
        id: "route-glow",
        type: "line",
        source: "omni-route",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#38bdf8",
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 6, 18, 22],
          "line-opacity": 0.25,
          "line-blur": 8,
        },
      });
      // 2) 코어 라인
      map.addLayer({
        id: "route-core",
        type: "line",
        source: "omni-route",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#bae6fd",
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.5, 18, 5],
          "line-opacity": 0.9,
        },
      });
      // 3) 흐르는 대시 (방향성) — dasharray를 프레임마다 밀어 흐르게 한다
      map.addLayer({
        id: "route-flow",
        type: "line",
        source: "omni-route",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#e0f2fe",
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.5, 18, 5],
          "line-opacity": 0.9,
          "line-dasharray": [0, 4, 3],
        },
      });
      // 출발/도착 끝점 — 별도 소스, circle로 펄스
      map.addSource("omni-route-ends", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "route-ends",
        type: "circle",
        source: "omni-route-ends",
        paint: {
          "circle-radius": 6,
          "circle-color": ["match", ["get", "role"], "from", "#34d399", "#f472b6"],
          "circle-stroke-width": 2,
          "circle-stroke-color": "#02040a",
          "circle-opacity": 0.95,
        },
      });

      // 대시 오프셋 애니메이션 (흐르는 느낌). 성능 부담 적은 단순 루프.
      const dashSeq = [
        [0, 4, 3], [0.5, 4, 2.5], [1, 4, 2], [1.5, 4, 1.5], [2, 4, 1],
        [2.5, 4, 0.5], [3, 4, 0], [0, 0.5, 3, 3.5], [0, 1, 3, 3], [0, 1.5, 3, 2.5],
        [0, 2, 3, 2], [0, 2.5, 3, 1.5], [0, 3, 3, 1], [0, 3.5, 3, 0.5],
      ];
      let step = 0;
      let last = 0;
      const animate = (t: number) => {
        if (t - last > 55) {
          step = (step + 1) % dashSeq.length;
          if (map.getLayer("route-flow")) {
            map.setPaintProperty("route-flow", "line-dasharray", dashSeq[step]);
          }
          last = t;
        }
        dashAnim.current = requestAnimationFrame(animate);
      };
      dashAnim.current = requestAnimationFrame(animate);

      setReady(true);
    });

    map.on("move", () => {
      setZoom(map.getZoom());
      setPitch(map.getPitch());
      // 카드가 열려 있으면 POI 좌표를 다시 화면좌표로 투영해 붙어다니게 한다.
      setCard((c) => {
        if (!c) return c;
        const pt = map.project([c.lon, c.lat]);
        return { ...c, x: pt.x, y: pt.y };
      });
    });

    // 건물 레벨까지 줌인하면 한 번만 자동으로 기울여 3D를 보여준다.
    map.on("zoomend", () => {
      if (autoTilted.current) return;
      if (map.getZoom() >= BUILDING_ZOOM && map.getPitch() < 10) {
        autoTilted.current = true;
        map.easeTo({ pitch: TILT, duration: 900 });
      }
    });

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");

    // ── POI 상호작용: 점 위에서 커서 변경 + 클릭 시 정보카드 ──────
    const POI_LAYERS = ["poi-dot", "poi-label"];
    const onEnter = () => (map.getCanvas().style.cursor = "pointer");
    const onLeave = () => (map.getCanvas().style.cursor = "");
    const onPoiClick = (e: maplibregl.MapLayerMouseEvent) => {
      const f = e.features?.[0];
      if (!f) return;
      const p = f.properties || {};
      const name = (p["name:ko"] as string) || (p.name as string) || "이름 없음";
      // 점(Point)의 좌표를 카드 위치의 근거로 쓴다.
      const geo = f.geometry;
      const [lon, lat] =
        geo.type === "Point" ? (geo.coordinates as [number, number]) : [e.lngLat.lng, e.lngLat.lat];
      // 새 POI를 열면 이전 경로는 초기화 (혼동 방지).
      routeAbort.current?.abort();
      setRoute(null);
      const empty = { type: "FeatureCollection" as const, features: [] };
      (map.getSource("omni-route") as maplibregl.GeoJSONSource | undefined)?.setData(empty);
      (map.getSource("omni-route-ends") as maplibregl.GeoJSONSource | undefined)?.setData(empty);
      setCard({
        name,
        kind: poiKindKo(p.class as string, p.subclass as string),
        lon,
        lat,
        x: e.point.x,
        y: e.point.y,
      });
    };
    for (const id of POI_LAYERS) {
      map.on("mouseenter", id, onEnter);
      map.on("mouseleave", id, onLeave);
      map.on("click", id, onPoiClick);
    }
    // 빈 곳(POI 아님) 클릭 시 카드 닫기 + 아크 메뉴 닫기.
    map.on("click", (e) => {
      const hits = map.queryRenderedFeatures(e.point, { layers: POI_LAYERS });
      if (!hits.length) setCard(null);
      setMenuOpen(false); // 배경 클릭 → 아크 닫힘
    });

    // 사용자가 지도를 직접 조작하면 경로 카메라 무빙 멈춤 + 아크 닫힘.
    const cancelFly = () => {
      flyRef.current.cancel = true;
      setMenuOpen(false); // 드래그/휠 → 아크 닫힘
    };
    map.on("dragstart", cancelFly);
    map.on("wheel", cancelFly);

    return () => {
      if (dashAnim.current) cancelAnimationFrame(dashAnim.current);
      routeAbort.current?.abort();
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // ── 검색 (디바운스 + 이전 요청 취소) ─────────────────────────
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }
    const ac = new AbortController();
    setSearching(true);
    const t = setTimeout(async () => {
      const r = await searchPlaces(q, ac.signal);
      if (ac.signal.aborted) return;
      setResults(r);
      setOpenList(true);
      setSearching(false);
    }, 280);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [query]);

  /** 네온 핀 DOM — 마커 본체. */
  const makePinEl = (label: string) => {
    const el = document.createElement("div");
    el.className = "omni-pin";
    el.innerHTML =
      `<span class="omni-pin-dot"></span><span class="omni-pin-stem"></span>` +
      `<span class="omni-pin-label"></span>`;
    // 라벨은 textContent로 넣어 사용자 입력이 HTML로 해석되지 않게 한다.
    const labelEl = el.querySelector(".omni-pin-label");
    if (labelEl) labelEl.textContent = label;
    return el;
  };

  const addPin = useCallback((r: GeoResult) => {
    const map = mapRef.current;
    if (!map) return;
    const marker = new maplibregl.Marker({ element: makePinEl(r.name), anchor: "bottom" })
      .setLngLat([r.lon, r.lat])
      .addTo(map);
    markersRef.current.push(marker);
    setPins((p) => [...p, r]);
  }, []);

  const goTo = useCallback(
    (r: GeoResult) => {
      const map = mapRef.current;
      if (!map) return;
      const z = zoomForKind(r.kind);
      // 건물 레벨로 가는 경우엔 기울여서 3D가 보이게 착지한다.
      const targetPitch = z >= BUILDING_ZOOM ? TILT : 0;
      if (targetPitch > 0) autoTilted.current = true;
      map.flyTo({ center: [r.lon, r.lat], zoom: z, pitch: targetPitch, duration: 2600, essential: true });
      addPin(r);
      setOpenList(false);
      setResults([]);
      setQuery(r.name);
    },
    [addPin]
  );

  const clearPins = () => {
    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];
    setPins([]);
  };

  // ── 경로: 소스에 그리고 카메라로 훑기 ────────────────────────
  const setRouteData = (coords: [number, number][], from: [number, number], to: [number, number]) => {
    const map = mapRef.current;
    if (!map) return;
    (map.getSource("omni-route") as maplibregl.GeoJSONSource | undefined)?.setData({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: coords },
    });
    (map.getSource("omni-route-ends") as maplibregl.GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: [
        { type: "Feature", properties: { role: "from" }, geometry: { type: "Point", coordinates: from } },
        { type: "Feature", properties: { role: "to" }, geometry: { type: "Point", coordinates: to } },
      ],
    });
  };

  const clearRoute = () => {
    const map = mapRef.current;
    routeAbort.current?.abort();
    flyRef.current.cancel = true;
    setRoute(null);
    const empty = { type: "FeatureCollection" as const, features: [] };
    (map?.getSource("omni-route") as maplibregl.GeoJSONSource | undefined)?.setData(empty);
    (map?.getSource("omni-route-ends") as maplibregl.GeoJSONSource | undefined)?.setData(empty);
  };

  /** 현재 위치(GPS)를 구한다. 실패하면 null → 호출부에서 안내. */
  const getMyLocation = (): Promise<[number, number] | null> =>
    new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve([pos.coords.longitude, pos.coords.latitude]),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 8000 }
      );
    });

  /** 현위치로 이동 + 마커 표시. */
  const myLocMarker = useRef<Marker | null>(null);
  const [locConsentOpen, setLocConsentOpen] = useState(false);
  const LOC_CONSENT_KEY = "omni.map.locConsent.v1";

  /** 실제 위치 획득 + 지도 이동 (동의 후 실행). */
  const runLocate = async () => {
    setVoiceHint("현위치 확인 중…");
    const loc = await getMyLocation();
    if (!loc) {
      setVoiceHint("위치 권한이 필요합니다");
      return;
    }
    const map = mapRef.current;
    if (!map) return;
    myLocMarker.current?.remove();
    const el = document.createElement("div");
    el.className = "omni-here"; // 파란 펄스 점 (globals.css)
    myLocMarker.current = new maplibregl.Marker({ element: el })
      .setLngLat(loc)
      .addTo(map);
    autoTilted.current = true;
    map.flyTo({ center: loc, zoom: 16, pitch: TILT, duration: 2000, essential: true });
    setVoiceHint("현위치");
  };

  /** 현위치 버튼 진입점: 최초 1회 동의 모달, 이후엔 바로 실행. */
  const goToMyLocation = () => {
    let consented = false;
    try {
      consented = localStorage.getItem(LOC_CONSENT_KEY) === "1";
    } catch {
      /* ignore */
    }
    if (consented) runLocate();
    else setLocConsentOpen(true);
  };

  const acceptLocConsent = () => {
    try {
      localStorage.setItem(LOC_CONSENT_KEY, "1");
    } catch {
      /* ignore */
    }
    setLocConsentOpen(false);
    runLocate();
  };

  /** 경로 전체를 3D로 담은 뒤, 경로를 따라 카메라가 훑는다 (팔란티어풍). */
  const flyAlongRoute = (coords: [number, number][]) => {
    const map = mapRef.current;
    if (!map || coords.length < 2) return;
    flyRef.current.cancel = true; // 이전 무빙 취소
    const token = { cancel: false };
    flyRef.current = token;

    // 경로를 균등 샘플링.
    const N = Math.min(9, coords.length);
    const stride = (coords.length - 1) / (N - 1);
    const pts = Array.from({ length: N }, (_, i) => coords[Math.round(i * stride)]);
    const bearingTo = (a: [number, number], b: [number, number]) =>
      (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI; // 0=북, 시계방향

    let i = 0;
    const stepMs = 1500;
    const next = () => {
      if (token.cancel || !mapRef.current || i >= pts.length) return;
      const c = pts[i];
      const bear = i < pts.length - 1 ? bearingTo(pts[i], pts[i + 1]) : map.getBearing();
      map.easeTo({
        center: c,
        bearing: bear,
        zoom: i === 0 ? 15.6 : 16.3,
        pitch: TILT,
        duration: stepMs,
        essential: true,
      });
      i++;
      window.setTimeout(next, stepMs);
    };
    // 전체 조망(fitBounds) 뒤에 훑기 시작.
    window.setTimeout(() => {
      if (!token.cancel) next();
    }, 2600);
  };

  /**
   * 경로 코어 — from → to 를 그리고 조망 + (선택)카메라 무빙 + 음성안내.
   */
  const drawRoute = async (
    from: [number, number],
    to: [number, number],
    mode: RouteMode,
    fromName: string | undefined,
    toName: string | undefined,
    follow: boolean
  ) => {
    const map = mapRef.current;
    if (!map) return;
    routeAbort.current?.abort();
    flyRef.current.cancel = true;
    stopSpeaking();
    setRouteExpanded(false); // 새 경로는 접힌 상태로 시작
    const ac = new AbortController();
    routeAbort.current = ac;
    setRoute({ mode, label: "", loading: true, destName: toName });

    const r = await fetchRoute(from, to, mode, ac.signal);
    if (ac.signal.aborted) return;
    if (!r) {
      setRoute({ mode, label: "", loading: false, error: "경로를 찾지 못했습니다", destName: toName });
      return;
    }
    setRouteData(r.coordinates, from, to);
    setRoute({ mode, label: formatRoute(r), loading: false, result: r, destName: toName });

    // 경로 전체를 3D로 담는다.
    const b = new maplibregl.LngLatBounds(from, from);
    r.coordinates.forEach((c) => b.extend(c));
    autoTilted.current = true;
    map.fitBounds(b, { padding: 90, pitch: TILT, duration: 2400, maxZoom: 16 });

    if (follow) flyAlongRoute(r.coordinates);
    if (soundRef.current) speak(speakableSummary(r, mode, toName));
  };

  /** POI 카드의 목적지까지 경로. 출발지=GPS(없으면 안내). 카메라 조망만. */
  const drawRouteTo = async (to: [number, number], mode: RouteMode, destName?: string) => {
    routeAbort.current?.abort();
    const ac = new AbortController();
    routeAbort.current = ac;
    setRoute({ mode, label: "", loading: true, destName });
    const from = await getMyLocation();
    if (ac.signal.aborted) return;
    if (!from) {
      setRoute({ mode, label: "", loading: false, error: "위치 권한이 필요합니다", destName });
      return;
    }
    drawRoute(from, to, mode, "내 위치", destName, false);
  };

  /** 이름 하나를 지오코딩해 좌표로. 실패하면 null. */
  const geocodeOne = async (
    name: string,
    signal?: AbortSignal
  ): Promise<{ lon: number; lat: number; name: string } | null> => {
    const r = await searchPlaces(name, signal);
    return r[0] ? { lon: r[0].lon, lat: r[0].lat, name: r[0].name } : null;
  };

  // ── 핸드 컨트롤: 비틀기=회전(bearing), 핀치=줌 ────────────────
  // 판정은 VISION과 같은 리더를 쓰고, 여기서는 지도 단위로만 환산한다.
  const onHandFrame = useCallback((f: HandFrame) => {
    setHandFrame(f);
    const map = mapRef.current;
    if (!map) return;
    const g = gesture.current.read(f);
    if (!g.detected) return;

    if (g.spin) {
      map.setBearing(map.getBearing() + g.spin * HAND_BEARING_DEG);
    }
    if (g.zoomRate !== 0) {
      // zoomRate 음수=오므림=줌인 → 지도 줌 레벨 증가. 감도 느리게.
      const next = map.getZoom() - g.zoomRate * HAND_ZOOM_GAIN;
      map.setZoom(Math.max(MAP_ZOOM_MIN, Math.min(MAP_ZOOM_MAX, next)));
    }
    // 핸드 줌은 매 프레임 setZoom이라 zoomend 자동기울임을 끊어버린다.
    // → 건물 레벨에서 pitch를 직접 눕혀준다(부드럽게). 줌아웃하면 다시 눕힘 유지.
    const z = map.getZoom();
    if (z >= BUILDING_ZOOM) {
      const p = map.getPitch();
      if (p < TILT - 1) {
        map.setPitch(Math.min(TILT, p + 2));
        autoTilted.current = true;
      }
    }
  }, []);

  // ── 업종 필터 ────────────────────────────────────────────────
  const applyCategory = useCallback((key: string | null) => {
    const map = mapRef.current;
    setCategory(key);
    if (!map || !map.getLayer("poi-dot")) return;
    if (!key) {
      map.setFilter("poi-dot", POI_RANK_FILTER_DOT);
      map.setFilter("poi-label", POI_RANK_FILTER_LABEL);
      return;
    }
    const cat = POI_CATEGORIES.find((c) => c.key === key);
    if (!cat) return;
    const f = poiCategoryFilter(cat.tokens);
    map.setFilter("poi-dot", f);
    map.setFilter("poi-label", f);
    // 필터를 걸면 POI가 보이도록 최소 줌 보장.
    if (map.getZoom() < 15) map.easeTo({ zoom: 15.5, duration: 800 });
  }, []);

  // ── 음성 명령: 검색어를 지오코딩해 검색/경로 실행 ────────────
  const voiceSearch = useCallback(
    async (q: string) => {
      const r = await searchPlaces(q);
      if (r[0]) {
        goTo(r[0]);
        setVoiceHint(`“${r[0].name}” 이동`);
      } else setVoiceHint(`“${q}” 검색 결과 없음`);
    },
    [goTo]
  );

  const voiceRoute = useCallback(
    async (q: string, mode: RouteMode) => {
      const r = await searchPlaces(q);
      if (!r[0]) return setVoiceHint(`“${q}” 검색 결과 없음`);
      setVoiceHint(`“${r[0].name}” ${mode === "walking" ? "도보" : "자동차"} 경로`);
      drawRouteTo([r[0].lon, r[0].lat], mode, r[0].name);
    },
    // drawRouteTo는 매 렌더 재생성되지만 최신 클로저를 쓰므로 의존성 불필요
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  /** A→B 경로: 두 지점 지오코딩 후 경로 + 카메라 무빙. */
  const voiceRouteAB = useCallback(
    async (fromName: string, toName: string, mode: RouteMode) => {
      const ac = new AbortController();
      routeAbort.current = ac;
      setVoiceHint(`“${fromName}” → “${toName}” 경로 탐색 중…`);
      setRoute({ mode, label: "", loading: true, destName: toName });
      const [a, b] = await Promise.all([
        geocodeOne(fromName, ac.signal),
        geocodeOne(toName, ac.signal),
      ]);
      if (ac.signal.aborted) return;
      if (!a || !b) {
        const miss = !a ? fromName : toName;
        setRoute({ mode, label: "", loading: false, error: `“${miss}” 위치를 찾지 못했습니다`, destName: toName });
        setVoiceHint(`“${miss}” 검색 결과 없음`);
        return;
      }
      setVoiceHint(`${a.name} → ${b.name}`);
      drawRoute([a.lon, a.lat], [b.lon, b.lat], mode, a.name, b.name, true);
    },
    // 핸들러 최신 클로저 사용
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  /** 해석 결과(규칙/AI 공통) → 실제 실행. */
  const dispatchResult = useCallback(
    (r: MapResult, sourceText: string) => {
      switch (r.type) {
        case "routeAB":
          voiceRouteAB(r.from, r.to, r.mode);
          break;
        case "route":
          voiceRoute(r.query, r.mode);
          break;
        case "search":
          voiceSearch(r.query);
          break;
        case "filter":
          applyCategory(r.category);
          setVoiceHint(`${r.category}만 표시`);
          break;
        case "clearRoute":
          clearRoute();
          setVoiceHint("경로 해제");
          break;
        case "clearFilter":
          applyCategory(null);
          setVoiceHint("필터 해제");
          break;
        case "home":
          goHome();
          setVoiceHint("지구본");
          break;
        case "tilt":
          toggleTilt();
          break;
        case "answer":
          setVoiceHint(r.reply || "…");
          if (soundRef.current && r.reply) speak(r.reply);
          break;
        default:
          setVoiceHint(`“${sourceText}” 이해하지 못했습니다`);
      }
    },
    // 핸들러들은 최신 클로저 사용
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [voiceRoute, voiceRouteAB, voiceSearch, applyCategory]
  );

  /** 발화/입력 하나를 해석(규칙→AI)해서 실행. 음성·검색창 공용. */
  const runCommand = useCallback(
    async (text: string) => {
      const t = text.trim();
      if (!t) return;
      setVoiceHint("해석 중…");
      const r = await interpret(t);
      dispatchResult(r, t);
    },
    [dispatchResult]
  );

  const { supported: micSupported, interim: micInterim, start: micStart, stop: micStop } =
    useSpeechRecognition({ lang: "ko-KR", onFinal: runCommand });

  // 마이크 토글에 따라 인식 시작/정지.
  useEffect(() => {
    if (micOn) micStart();
    else micStop();
  }, [micOn, micStart, micStop]);

  // 메인 화면 음성 명령으로 넘어온 진입 파라미터 실행 (한 번만).
  //   ?q=…            → 검색+이동
  //   ?to=…&mode=…    → GPS→목적지 경로
  //   ?from=…&to=…    → A→B 경로 + 카메라 무빙
  const didUrlIntent = useRef(false);
  useEffect(() => {
    if (!ready || didUrlIntent.current) return;
    didUrlIntent.current = true;
    const p = new URLSearchParams(window.location.search);
    const q = p.get("q");
    const from = p.get("from");
    const to = p.get("to");
    const mode: RouteMode = p.get("mode") === "walking" ? "walking" : "driving";
    if (from && to) voiceRouteAB(from, to, mode);
    else if (to) voiceRoute(to, mode);
    else if (q) voiceSearch(q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  // 명령 결과 자막은 잠시 뒤 사라진다 ("해석 중…"은 결과가 덮어씀).
  useEffect(() => {
    if (!voiceHint || voiceHint === "해석 중…") return;
    const t = window.setTimeout(() => setVoiceHint(""), 6000);
    return () => window.clearTimeout(t);
  }, [voiceHint]);

  const goHome = () => {
    autoTilted.current = false;
    flyRef.current.cancel = true;
    mapRef.current?.flyTo({ ...HOME, duration: 2600, essential: true });
  };

  const toggleTilt = () => {
    const map = mapRef.current;
    if (!map) return;
    const next = map.getPitch() > 10 ? 0 : TILT;
    autoTilted.current = next > 0;
    map.easeTo({ pitch: next, duration: 700 });
  };

  // 상단 입력창 = 대화 창구. 엔터 시 규칙→AI로 해석해 실행.
  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setOpenList(false);
    setResults([]);
    runCommand(q);
    // 명령(경로·필터 등)이면 입력창 비움. 단순 검색은 goTo가 장소명으로 채운다.
    setQuery("");
  };

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#02040a]">
      {/* 인라인 스타일 필수: maplibre-gl.css의 .maplibregl-map{position:relative}가
          Tailwind .absolute를 덮어써서(같은 특이도, 나중 로드) 높이가 0이 된다. */}
      <div ref={holder} style={{ position: "absolute", inset: 0 }} />

      {/* 현위치 동의 모달 — 최초 1회. 브라우저 권한창 전에 목적·비저장 고지. */}
      {locConsentOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 px-5 backdrop-blur-sm">
          <div className="glass w-[min(92vw,360px)] rounded-2xl p-5">
            <div className="mb-2 text-[15px] font-medium text-sky-50">현위치 사용 안내</div>
            <p className="mb-4 text-[13px] leading-relaxed text-slate-300">
              현위치를 지도에 표시하기 위해 기기의 위치 정보를 사용합니다.
              위치는 <span className="text-sky-200">저장·전송되지 않으며</span> 이 화면에
              표시하는 용도로만 쓰입니다. 다음 단계에서 브라우저가 위치 권한을 물어봅니다.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setLocConsentOpen(false)}
                className="rounded-lg border border-white/15 px-3 py-1.5 text-[13px] text-slate-300 transition hover:border-sky-400/50 hover:text-sky-100"
              >
                취소
              </button>
              <button
                onClick={acceptLocConsent}
                className="glass-btn rounded-lg px-4 py-1.5 text-[13px] font-medium"
              >
                허용
              </button>
            </div>
          </div>
        </div>
      )}

      {/* POI 클릭 정보카드 — 홀로그램 글래스. 클릭 지점 위에 뜬다. */}
      {card && (
        <div
          className="glass pointer-events-auto absolute z-40 w-[200px] -translate-x-1/2 rounded-xl px-3.5 py-3"
          style={{
            left: Math.max(104, Math.min(card.x, (typeof window !== "undefined" ? window.innerWidth : 1280) - 104)),
            top: Math.max(12, card.y - 16),
            transform: "translate(-50%, -100%)",
          }}
        >
          <button
            onClick={() => setCard(null)}
            aria-label="닫기"
            className="absolute right-2 top-1.5 text-slate-400 transition hover:text-sky-300"
          >
            ✕
          </button>
          <div className="mb-1 text-[10px] tracking-wider text-sky-300/80">{card.kind}</div>
          <div className="mb-2 pr-4 text-[15px] font-medium leading-snug text-sky-50">
            {card.name}
          </div>
          <div className="font-mono text-[10px] text-slate-400">
            {card.lat.toFixed(5)}, {card.lon.toFixed(5)}
          </div>

          {/* 인앱 길찾기 — 자동차/도보 */}
          <div className="mt-2.5 flex items-center gap-1.5">
            <span className="text-[10px] tracking-wider text-slate-400">길찾기</span>
            <button
              onClick={() => drawRouteTo([card.lon, card.lat], "driving", card.name)}
              className={`rounded-md border px-2 py-1 text-[11px] transition ${
                route?.mode === "driving" && !route?.error
                  ? "border-sky-400/70 bg-sky-400/15 text-sky-100"
                  : "border-sky-400/30 text-sky-200 hover:border-sky-400/70 hover:bg-sky-400/10"
              }`}
            >
              🚗 자동차
            </button>
            <button
              onClick={() => drawRouteTo([card.lon, card.lat], "walking", card.name)}
              className={`rounded-md border px-2 py-1 text-[11px] transition ${
                route?.mode === "walking" && !route?.error
                  ? "border-sky-400/70 bg-sky-400/15 text-sky-100"
                  : "border-white/15 text-slate-300 hover:border-sky-400/50 hover:text-sky-100"
              }`}
            >
              🚶 도보
            </button>
          </div>

          {/* 경로 상태 */}
          {route && (
            <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
              {route.loading ? (
                <span className="text-sky-300/80">경로 탐색 중…</span>
              ) : route.error ? (
                <span className="text-rose-300/90">{route.error}</span>
              ) : (
                <span className="font-mono text-emerald-300">{route.label}</span>
              )}
              {!route.loading && (
                <button
                  onClick={clearRoute}
                  className="text-slate-400 transition hover:text-sky-300"
                >
                  경로 지우기
                </button>
              )}
            </div>
          )}

          {/* 외부 상세(리뷰 등)는 카카오맵으로 */}
          <a
            href={`https://map.kakao.com/link/map/${encodeURIComponent(card.name)},${card.lat},${card.lon}`}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-block text-[10px] text-slate-500 underline-offset-2 transition hover:text-sky-300 hover:underline"
          >
            카카오맵에서 상세·리뷰 보기 ↗
          </a>
        </div>
      )}

      {/* 경로 정보 박스 — 드래그로 위치 이동 가능. 모바일 컴팩트(접힘) */}
      {route?.result && !route.loading && !route.error && (
        <div
          className="glass absolute z-40 w-[min(72vw,270px)] rounded-2xl p-3 sm:w-[300px] sm:p-3.5"
          style={{ left: routeDrag.box.x, top: routeDrag.box.y, touchAction: "none" }}
        >
          <div className="mb-2 flex items-start justify-between gap-2">
            {/* 드래그 핸들 겸 헤더 */}
            <div {...routeDrag.dragProps} className="flex min-w-0 items-center gap-2 select-none">
              <span className="text-slate-500" aria-label="이동">
                <svg width="9" height="15" viewBox="0 0 10 16" fill="currentColor">
                  <circle cx="2.5" cy="3" r="1.2" /><circle cx="7.5" cy="3" r="1.2" />
                  <circle cx="2.5" cy="8" r="1.2" /><circle cx="7.5" cy="8" r="1.2" />
                  <circle cx="2.5" cy="13" r="1.2" /><circle cx="7.5" cy="13" r="1.2" />
                </svg>
              </span>
              <div className="min-w-0">
                <div className="text-[10px] tracking-wider text-sky-300/80">
                  {route.mode === "walking" ? "🚶 도보" : "🚗 자동차"}
                </div>
                <div className="truncate text-[14px] font-medium text-sky-50">
                  {route.destName || "목적지"}까지
                </div>
              </div>
            </div>
            <button
              onClick={clearRoute}
              aria-label="경로 닫기"
              className="shrink-0 text-slate-400 transition hover:text-sky-300"
            >
              ✕
            </button>
          </div>

          <div className="mb-2 flex items-center gap-2">
            <span className="font-mono text-[15px] text-emerald-300">{route.label}</span>
            <span className="text-[10px] text-slate-500">· {route.result.steps.length}구간</span>
          </div>

          {/* 음성요약 + 상세 토글 */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={toggleSound}
              className={`rounded-md border px-2 py-1 text-[11px] transition ${
                sound
                  ? "border-sky-400/70 bg-sky-400/15 text-sky-100"
                  : "border-white/15 text-slate-300 hover:border-sky-400/50"
              }`}
            >
              {sound ? "🔊" : "🔇"} 음성 {sound ? "ON" : "OFF"}
            </button>
            <button
              onClick={() => route.result && speak(speakableSummary(route.result, route.mode, route.destName))}
              className="rounded-md border border-sky-400/30 px-2 py-1 text-[11px] text-sky-200 transition hover:border-sky-400/70 hover:bg-sky-400/10"
            >
              ▶ 듣기
            </button>
            <button
              onClick={() => setRouteExpanded((v) => !v)}
              className="rounded-md border border-white/15 px-2 py-1 text-[11px] text-slate-300 transition hover:border-sky-400/50"
            >
              {routeExpanded ? "접기 ▴" : "상세 ▾"}
            </button>
          </div>

          {/* 상세 — 펼칠 때만 (모바일 화면 가림 방지) */}
          {routeExpanded && (
            <>
              {route.result.mainRoads.length > 0 && (
                <div className="mb-2 mt-2.5 flex flex-wrap gap-1.5">
                  {route.result.mainRoads.slice(0, 6).map((rd, i) => (
                    <span
                      key={i}
                      className="rounded-full border border-sky-400/20 bg-sky-400/5 px-2 py-0.5 text-[10px] text-sky-200"
                    >
                      {rd}
                    </span>
                  ))}
                </div>
              )}
              <div className="max-h-[32vh] space-y-1 overflow-y-auto pr-1">
                {route.result.steps
                  .filter((s) => s.road || s.maneuver === "도착" || s.maneuver === "출발")
                  .map((s, i) => (
                    <div key={i} className="flex items-baseline gap-2 text-[11px]">
                      <span className="w-9 shrink-0 text-sky-300/70">{s.maneuver}</span>
                      <span className="flex-1 truncate text-slate-200">{s.road || "—"}</span>
                      {s.distance >= 1 && (
                        <span className="shrink-0 font-mono text-[10px] text-slate-500">
                          {s.distance >= 1000
                            ? `${(s.distance / 1000).toFixed(1)}km`
                            : `${Math.round(s.distance)}m`}
                        </span>
                      )}
                    </div>
                  ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* 로딩 중 오버레이 — 타일 받아오는 사이 검은 화면만 보이지 않게 */}
      {!ready && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
          <span className="text-[11px] tracking-[0.4em] text-sky-300/70">
            LOADING MAP…
          </span>
        </div>
      )}

      {/* 상단 중앙: 로고 → 메인으로 */}
      <a
        href="/"
        aria-label="OMNI 메인"
        className="absolute left-1/2 top-6 z-40 -translate-x-1/2 opacity-90 transition hover:opacity-100"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.svg" alt="OMNI" className="h-5" draggable={false} />
      </a>

      {/* 검색/명령 입력 — 코어의 채팅 아이콘으로 토글. 열면 유지, ✕로 닫기 */}
      {chatOpen && (
        <div className="absolute left-1/2 top-16 z-40 w-[min(92vw,520px)] -translate-x-1/2">
          <form onSubmit={onSubmit} className="glass flex items-center gap-2 rounded-2xl px-3 py-2">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="shrink-0 text-sky-300/80">
              <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
              <path d="m20 20-3.2-3.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => results.length && setOpenList(true)}
              placeholder="검색하거나 명령하세요 — 예: 강남역에서 코엑스 경로, 근처 병원"
              className="h-8 min-w-0 flex-1 bg-transparent text-[14px] text-sky-50 placeholder:text-slate-400/70 outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setResults([]);
                setOpenList(false);
                setChatOpen(false);
              }}
              aria-label="닫기"
              className="shrink-0 text-slate-400 transition hover:text-sky-300"
            >
              ✕
            </button>
          </form>

          {/* 검색 결과 */}
          {openList && (searching || results.length > 0) && (
            <ul className="glass mt-2 max-h-[46vh] overflow-y-auto rounded-2xl py-1">
              {searching && results.length === 0 && (
                <li className="px-4 py-3 text-[13px] text-slate-400">검색 중…</li>
              )}
              {results.map((r) => (
                <li key={r.id}>
                  <button
                    onClick={() => goTo(r)}
                    className="flex w-full flex-col items-start gap-0.5 px-4 py-2.5 text-left transition hover:bg-sky-400/10"
                  >
                    <span className="text-[14px] text-sky-50">{r.name}</span>
                    {r.detail && (
                      <span className="text-[11px] text-slate-400">{r.detail}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {openList && !searching && query.trim().length >= 2 && results.length === 0 && (
            <div className="glass mt-2 rounded-2xl px-4 py-3 text-[13px] text-slate-400">
              결과가 없습니다.
            </div>
          )}
        </div>
      )}

      {/* OMNI 자막 — 코어 위쪽으로 올려 코어와 겹치지 않게 */}
      {((micOn && micInterim) || voiceHint) && (
        <div className="pointer-events-none absolute bottom-52 left-1/2 z-40 max-w-[86vw] -translate-x-1/2 rounded-full bg-black/60 px-4 py-1.5 text-center text-[13px] backdrop-blur-sm">
          {micOn && micInterim ? (
            <span className="text-sky-200/90">“{micInterim}”</span>
          ) : (
            <span className="text-emerald-300/90">{voiceHint}</span>
          )}
        </div>
      )}

      {/* 하단 중앙: OMNI 코어 + 탭 시 반원 설정 아크.
          0크기 앵커(정확히 화면 하단중앙)를 기준으로 코어·아크를 절대배치 → 중앙 고정. */}
      {(() => {
        // 설정 아이템 — 코어 위쪽 반원에 등간격.
        const items: {
          key: string; emoji: string; label: string; active: boolean;
          disabled?: boolean; onClick?: () => void; href?: string;
        }[] = [
          {
            key: "chat", emoji: "💬", label: "입력", active: chatOpen,
            onClick: () => {
              setChatOpen((v) => !v);
              setMenuOpen(false);
            },
          },
          { key: "locate", emoji: "🎯", label: "현위치", active: false, onClick: goToMyLocation },
          { key: "tilt", emoji: pitch > 10 ? "◨" : "▭", label: "기울이기", active: pitch > 10, onClick: toggleTilt },
          { key: "home", emoji: "🌐", label: "지구본", active: false, onClick: goHome },
          {
            key: "pins", emoji: "📍", label: "핀 지우기", active: false,
            disabled: pins.length === 0, onClick: clearPins,
          },
          { key: "sound", emoji: sound ? "🔊" : "🔇", label: "음성요약", active: sound, onClick: toggleSound },
          ...(micSupported
            ? [{ key: "mic", emoji: "🎙", label: micOn ? "듣는중" : "명령", active: micOn, onClick: () => setMicOn((v) => !v) }]
            : []),
          { key: "hand", emoji: "✋", label: "핸드", active: camOn, onClick: () => setCamOn((v) => !v) },
        ];
        // 아이템 수에 따라 반경을 키워 간격 확보(겹침 방지). 라벨 폭까지 고려.
        const R = 118 + items.length * 8; // 8개면 ~182
        const start = -174,
          end = -6; // 위쪽 반원 거의 꽉 채움
        return (
          // 전체폭 flex로 코어 박스를 확실히 가로 중앙에 둔다 (메인 페이지와 동일 패턴).
          <div className="pointer-events-none absolute inset-x-0 bottom-20 z-40 flex justify-center">
            <div className="relative h-[76px] w-[76px]">
              {/* 반원 아크 아이템 — 코어 박스 중심 기준 */}
              {items.map((it, i) => {
                const deg = items.length > 1 ? start + (i * (end - start)) / (items.length - 1) : -90;
                const dx = Math.round(R * Math.cos((deg * Math.PI) / 180));
                const dy = Math.round(R * Math.sin((deg * Math.PI) / 180));
                const disabled = "disabled" in it && it.disabled;
                const wrap = {
                  title: it.label,
                  className: "absolute left-1/2 top-1/2 flex flex-col items-center gap-1 transition-all duration-300",
                  style: {
                    transform: menuOpen
                      ? `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1)`
                      : "translate(-50%, -50%) scale(0.3)",
                    opacity: menuOpen ? 1 : 0,
                    pointerEvents: (menuOpen ? "auto" : "none") as "auto" | "none",
                    transitionDelay: `${(menuOpen ? i : items.length - i) * 30}ms`,
                  } as React.CSSProperties,
                };
                const inner = (
                  <>
                    <span
                      className={`grid h-12 w-12 place-items-center rounded-full border text-[18px] ${
                        it.active
                          ? "border-sky-400/70 bg-sky-400/25 text-sky-100"
                          : "border-white/15 bg-black/40 text-slate-200"
                      } ${disabled ? "opacity-30" : ""}`}
                      style={{ backdropFilter: "blur(8px)" }}
                    >
                      {it.emoji}
                    </span>
                    <span className="whitespace-nowrap text-[9px] tracking-wide text-slate-300">
                      {it.label}
                    </span>
                  </>
                );
                return it.href ? (
                  <a key={it.key} href={it.href} {...wrap}>
                    {inner}
                  </a>
                ) : (
                  <button
                    key={it.key}
                    onClick={() => {
                      if (!disabled) it.onClick?.();
                      setMenuOpen(false); // 작동 후 아크 닫힘
                    }}
                    {...wrap}
                  >
                    {inner}
                  </button>
                );
              })}

              {/* 코어 — 탭하면 아크 토글 */}
              <button
                onClick={() => setMenuOpen((v) => !v)}
                aria-label="OMNI 코어"
                className="pointer-events-auto relative h-[76px] w-[76px] rounded-full"
                style={{ filter: "drop-shadow(0 0 18px rgba(56,189,248,0.4))" }}
              >
                <GradientOrb
                  audioRef={audioLvl}
                  className="pointer-events-none"
                  config={{ hue: 0, rotationSpeed: micOn ? 0.6 : 0.3 }}
                />
              </button>
            </div>
          </div>
        );
      })()}

      {/* 손 포인터 오버레이 (VISION과 동일 룩) */}
      {camOn && handFrame?.detected && handFrame.pointer && (
        <div
          className="pointer-events-none absolute z-40 h-16 w-16 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 transition-colors"
          style={{
            left: `${(1 - handFrame.pointer.x) * 100}%`,
            top: `${handFrame.pointer.y * 100}%`,
            borderColor: handFrame.pinch < 0.06 ? "#34d399" : "rgba(56,189,248,0.7)",
            boxShadow: `0 0 24px ${
              handFrame.pinch < 0.06 ? "#34d399" : "rgba(56,189,248,0.5)"
            }`,
          }}
        />
      )}

      {/* 웹캠 손 인식 (드래그 이동·리사이즈 가능한 프리뷰) */}
      <HandTracker active={camOn} onFrame={onHandFrame} showPreview={camOn} />
    </div>
  );
}
