"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { io } from "socket.io-client";
import { useParams } from "next/navigation";
import Image from "next/image";

type Player = {
  id: string;
  name: string;
  ratings?: { drinking: number; drugUse: number };
  photoUrl?: string | null;
  rankings?: Record<string, number>;
};

type DraftState = {
  status: "NOT_STARTED" | "LIVE" | "PAUSED" | "COMPLETE";
  teamAName: string;
  teamBName: string;
  teamACaptainId?: string;
  teamBCaptainId?: string;
  pickClockSeconds: number;
  currentPickNumber: number;
  onTheClock: "A" | "B";
  deadlineTs?: number;
  players: Player[];
  picks: Array<{ pickNumber: number; team: "A" | "B"; playerId: string; ts: number }>;
  rankers: string[];
};

function formatMMSS(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function displayStatus(status?: DraftState["status"]) {
  if (!status) return "CONNECTING";
  if (status === "NOT_STARTED") return "PRE-DRAFT";
  return status;
}

function statusTone(status?: DraftState["status"]) {
  if (status === "LIVE") return "text-emerald-300";
  if (status === "PAUSED") return "text-amber-200";
  if (status === "COMPLETE") return "text-sky-200";
  return "text-slate-200";
}

function ratingDots(n: number) {
  const v = Math.max(0, Math.min(5, Math.round(n)));
  return (
    <span className="inline-flex items-center gap-0.5 align-middle">
      {Array.from({ length: 5 }).map((_, i) => (
        <span key={i} className={i < v ? "text-[#0f6b3d]" : "text-[#c6d1c3]"}>
          ●
        </span>
      ))}
    </span>
  );
}

function ratingDotsInline(n: number) {
  const v = Math.max(0, Math.min(5, Math.round(n)));
  return (
    <span className="inline-flex items-center gap-0.5 align-middle">
      {Array.from({ length: 5 }).map((_, i) => (
        <span key={i} className={i < v ? "text-emerald-200" : "text-slate-300/45"}>
          ●
        </span>
      ))}
    </span>
  );
}

function clamp1to5(n: number) {
  const v = Math.round(Number(n));
  if (Number.isNaN(v)) return 3;
  return Math.max(1, Math.min(5, v));
}

function defaultRatings() {
  return { drinking: 3, drugUse: 3 };
}

function ratingsForPlayer(player: Player) {
  const base = player.ratings ?? defaultRatings();
  return {
    drinking: clamp1to5(base.drinking),
    drugUse: clamp1to5(base.drugUse),
  };
}

function buildPowerRankData(players: Player[], rankers: string[]) {
  const cleanRankers = rankers.length ? rankers : ["Ranker 1", "Ranker 2"];
  const fallbackByRanker = new Map<string, number>();

  for (const r of cleanRankers) {
    let maxRank = players.length;
    for (const p of players) {
      const v = p.rankings?.[r];
      if (typeof v === "number" && Number.isFinite(v)) {
        maxRank = Math.max(maxRank, v);
      }
    }
    fallbackByRanker.set(r, maxRank + 1);
  }

  const avgRows = players.map((p) => {
    let sum = 0;
    for (const r of cleanRankers) {
      const v = p.rankings?.[r];
      const rank = typeof v === "number" && Number.isFinite(v) ? v : fallbackByRanker.get(r) ?? players.length + 1;
      sum += rank;
    }
    return { id: p.id, name: p.name, avgRank: sum / cleanRankers.length };
  });

  avgRows.sort((a, b) => {
    if (a.avgRank !== b.avgRank) return a.avgRank - b.avgRank;
    return a.name.localeCompare(b.name);
  });

  const out = new Map<string, { avgRank: number; powerRank: number; golf: number }>();
  const n = Math.max(1, avgRows.length);

  avgRows.forEach((row, idx) => {
    const golf = Math.max(1, Math.min(5, 5 - Math.floor((idx * 5) / n)));
    out.set(row.id, {
      avgRank: row.avgRank,
      powerRank: idx + 1,
      golf,
    });
  });

  return out;
}

function derivedRatings(player: Player, powerRankData: Map<string, { avgRank: number; powerRank: number; golf: number }>) {
  const base = ratingsForPlayer(player);
  const power = powerRankData.get(player.id);
  return {
    golf: power?.golf ?? 3,
    drinking: base.drinking,
    drugUse: base.drugUse,
  };
}

function avatarUrl(player: { name: string; photoUrl?: string | null }) {
  if (player.photoUrl) return player.photoUrl;
  const seed = encodeURIComponent(player.name || "Player");
  return `https://api.dicebear.com/8.x/initials/svg?seed=${seed}`;
}

function possessiveLabel(name: string) {
  if (!name) return "";
  return name.toLowerCase().endsWith("s") ? `${name}'` : `${name}'s`;
}

function ordinal(n: number) {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  const rem10 = n % 10;
  if (rem10 === 1) return `${n}st`;
  if (rem10 === 2) return `${n}nd`;
  if (rem10 === 3) return `${n}rd`;
  return `${n}th`;
}

function buildPickAnnouncement(pickNumber: number, teamName: string, playerName: string) {
  return `With the ${ordinal(pickNumber)} pick in the 2026 Salt Fork draft, ${teamName} selects ${playerName}.`;
}

function speakAnnouncement(text: string) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;

  const synth = window.speechSynthesis;
  synth.cancel();

  const utter = new SpeechSynthesisUtterance(text);
  const voices = synth.getVoices();
  const preferredVoice =
    voices.find((v) => /(daniel|alex|david|fred|samantha|victoria|google us english)/i.test(v.name)) ||
    voices.find((v) => v.lang?.toLowerCase().startsWith("en"));

  if (preferredVoice) {
    utter.voice = preferredVoice;
    utter.lang = preferredVoice.lang;
  } else {
    utter.lang = "en-US";
  }

  utter.rate = 0.92;
  utter.pitch = 0.9;
  utter.volume = 1;
  synth.speak(utter);
}

export default function DraftBoard() {
  const [state, setState] = useState<DraftState | null>(null);
  const [now, setNow] = useState(Date.now);
  const [tickerIndex, setTickerIndex] = useState(0);

  useEffect(() => {
    document.title = "Draft board";
  }, []);

  const params = useParams() as { code?: string };
  const code = params?.code ?? "DEFAULT";

  useEffect(() => {
    fetch("/api/socket").catch(() => {});

    const s = io({
      path: "/api/socketio",
      query: { code },
    });

    s.on("draft:state", (next: DraftState) => {
      setState(next);
    });

    return () => {
      s.disconnect();
    };
  }, [code]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);

  const picks = state?.picks ?? [];
  const pickedSet = useMemo(() => new Set(picks.map((p) => p.playerId)), [picks]);

  const playerById = useMemo(() => {
    const map = new Map<string, Player>();
    (state?.players ?? []).forEach((p) => map.set(p.id, p));
    return map;
  }, [state]);

  const teamAPicks = picks.filter((p) => p.team === "A");
  const teamBPicks = picks.filter((p) => p.team === "B");

  const captainA = state?.teamACaptainId ? playerById.get(state.teamACaptainId)?.name : undefined;
  const captainB = state?.teamBCaptainId ? playerById.get(state.teamBCaptainId)?.name : undefined;

  const remaining = useMemo(() => {
    if (!state?.deadlineTs) return state?.pickClockSeconds ?? 120;
    const diff = Math.ceil((state.deadlineTs - now) / 1000);
    return Math.max(0, diff);
  }, [state, now]);

  const onClockName = state?.onTheClock === "A" ? state?.teamAName : state?.teamBName;

  const rankers = state?.rankers ?? ["Ranker 1", "Ranker 2"];
  const powerRankData = useMemo(
    () => buildPowerRankData(state?.players ?? [], rankers),
    [state?.players, rankers]
  );

  const bestAvailableByRanker = useMemo(() => {
    if (!state) return new Map<string, Player[]>();

    const availablePlayers = state.players.filter((p) => {
      if (pickedSet.has(p.id)) return false;
      if (p.id === state.teamACaptainId || p.id === state.teamBCaptainId) return false;
      return true;
    });

    const map = new Map<string, Player[]>();

    for (const r of rankers) {
      const sorted = [...availablePlayers].sort((a, b) => {
        const ra = a.rankings?.[r] ?? 9999;
        const rb = b.rankings?.[r] ?? 9999;
        if (ra !== rb) return ra - rb;
        return a.name.localeCompare(b.name);
      });

      map.set(r, sorted);
    }

    return map;
  }, [state, pickedSet, rankers]);

  const activeRanker = rankers.length ? rankers[tickerIndex % rankers.length] : "Ranker 1";
  const bestAvailable = bestAvailableByRanker.get(activeRanker) ?? [];

  const [wireRankerIndex, setWireRankerIndex] = useState(0);
  const wireRanker = rankers.length ? rankers[wireRankerIndex % rankers.length] : "";
  const wireRankerAvailable = wireRanker ? bestAvailableByRanker.get(wireRanker) ?? [] : [];
  const wireItems = useMemo(
    () => wireRankerAvailable.map((p) => ({ id: p.id, label: p.name })),
    [wireRankerAvailable]
  );
  const wireViewportRef = useRef<HTMLDivElement | null>(null);
  const wireTrackRef = useRef<HTMLDivElement | null>(null);
  const [wireOffsetPx, setWireOffsetPx] = useState(0);
  const [wireTransitionMs, setWireTransitionMs] = useState(0);
  const [wireCycle, setWireCycle] = useState(0);
  const [wireTrackVisible, setWireTrackVisible] = useState(false);
  const wireLabelText = `${possessiveLabel(wireRanker || "Ranker")} Best Available`;
  const historyViewportRef = useRef<HTMLDivElement | null>(null);
  const historyTrackRef = useRef<HTMLDivElement | null>(null);
  const [historyOffsetPx, setHistoryOffsetPx] = useState(0);
  const [historyTransitionMs, setHistoryTransitionMs] = useState(0);
  const [historyTrackVisible, setHistoryTrackVisible] = useState(false);
  const [historyCycle, setHistoryCycle] = useState(0);

  useEffect(() => {
    if (rankers.length <= 1) return;
    const t = window.setInterval(() => setTickerIndex((i) => i + 1), 9000);
    return () => window.clearInterval(t);
  }, [rankers.length]);

  useEffect(() => {
    if (!rankers.length) return;
    if (wireRankerIndex < rankers.length) return;
    setWireRankerIndex(0);
  }, [rankers.length, wireRankerIndex]);

  useEffect(() => {
    if (!rankers.length) return;

    setWireTransitionMs(0);
    setWireOffsetPx(0);
    setWireTrackVisible(false);

    let raf: number | null = null;
    let rafStart: number | null = null;
    let startDelayTimer: number | null = null;
    let emptyTimer: number | null = null;
    let switchTimer: number | null = null;
    let fadeOutTimer: number | null = null;

    const preScrollHoldMs = 5000;
    const blankPauseMs = 40;
    const fadeOutMs = 160;
    const pxPerSecond = 115;
    const exitGapPx = 36;

    const moveToNext = () => {
      setWireTransitionMs(0);
      setWireOffsetPx(0);
      if (rankers.length > 1) {
        setWireRankerIndex((i) => (i + 1) % rankers.length);
      } else {
        setWireCycle((c) => c + 1);
      }
    };

    if (!wireItems.length) {
      emptyTimer = window.setTimeout(moveToNext, 500);
      return () => {
        if (emptyTimer) window.clearTimeout(emptyTimer);
      };
    }

    raf = window.requestAnimationFrame(() => {
      const trackW = wireTrackRef.current?.scrollWidth ?? 0;
      const travelPx = Math.max(0, trackW + exitGapPx);
      const scrollMs = Math.max(2600, (travelPx / pxPerSecond) * 1000);

      setWireTrackVisible(true);
      startDelayTimer = window.setTimeout(() => {
        rafStart = window.requestAnimationFrame(() => {
          setWireTransitionMs(scrollMs);
          setWireOffsetPx(-travelPx);

          switchTimer = window.setTimeout(() => {
            setWireTrackVisible(false);
            fadeOutTimer = window.setTimeout(() => {
              moveToNext();
            }, fadeOutMs + blankPauseMs);
          }, scrollMs);
        });
      }, preScrollHoldMs);
    });

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      if (startDelayTimer) window.clearTimeout(startDelayTimer);
      if (rafStart) window.cancelAnimationFrame(rafStart);
      if (emptyTimer) window.clearTimeout(emptyTimer);
      if (switchTimer) window.clearTimeout(switchTimer);
      if (fadeOutTimer) window.clearTimeout(fadeOutTimer);
    };
  }, [rankers.length, wireRankerIndex, wireItems.length, wireCycle]);

  const [overlayPlayerId, setOverlayPlayerId] = useState<string | null>(null);
  const [overlayPickNumber, setOverlayPickNumber] = useState<number | null>(null);
  const [suspensePick, setSuspensePick] = useState<{ pickNumber: number; teamName: string } | null>(null);
  const [hasEnteredDraft, setHasEnteredDraft] = useState(false);
  const lastPickKeyRef = useRef<string | null>(null);
  const suspenseAudioRef = useRef<HTMLAudioElement | null>(null);
  const suspenseAudioUnlockedRef = useRef(false);

  const enterDraftRoom = () => {
    const audio = suspenseAudioRef.current;
    if (!audio) {
      setHasEnteredDraft(true);
      return;
    }

    audio.muted = true;
    const maybePromise = audio.play();

    if (!maybePromise || typeof maybePromise.then !== "function") {
      audio.pause();
      audio.currentTime = 0;
      audio.muted = false;
      suspenseAudioUnlockedRef.current = true;
      setHasEnteredDraft(true);
      return;
    }

    maybePromise
      .then(() => {
        audio.pause();
        audio.currentTime = 0;
        audio.muted = false;
        suspenseAudioUnlockedRef.current = true;
      })
      .catch((err) => {
        audio.muted = false;
        console.warn("Draft entry audio unlock failed:", err);
      })
      .finally(() => {
        setHasEnteredDraft(true);
      });
  };

  const playPickIsInMusic = () => {
    const audio = suspenseAudioRef.current;
    if (!audio) return;
    if (!suspenseAudioUnlockedRef.current) {
      console.warn("Pick suspense music is not unlocked yet. Click once on the draft board page to allow sound.");
    }

    audio.pause();
    audio.currentTime = 0;
    audio.play().catch((err) => {
      console.warn("Pick suspense music failed to play:", err);
    });
  };

  const stopPickIsInMusic = () => {
    const audio = suspenseAudioRef.current;
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
  };

  useEffect(() => {
    const audio = suspenseAudioRef.current;
    if (!audio) return;

    // Warm browser/media cache early so playback can start immediately on pick.
    audio.load();
    fetch("/audio/pick-is-in.mp3", { cache: "force-cache" }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!state || state.picks.length === 0) return;

    const last = state.picks[state.picks.length - 1];
    const key = `${last.pickNumber}-${last.playerId}-${last.ts}`;

    if (!hasEnteredDraft) {
      // Ignore pick overlays while waiting room is active.
      lastPickKeyRef.current = key;
      return;
    }

    if (lastPickKeyRef.current === key) return;
    lastPickKeyRef.current = key;

    const selectingTeamName = last.team === "A" ? state.teamAName ?? "Team A" : state.teamBName ?? "Team B";
    const selectedPlayerName = playerById.get(last.playerId)?.name ?? last.playerId;

    const suspenseMs = 7000;
    const revealMs = 10000;

    setSuspensePick({ pickNumber: last.pickNumber, teamName: selectingTeamName });
    setOverlayPlayerId(null);
    setOverlayPickNumber(null);
    playPickIsInMusic();

    const revealTimer = window.setTimeout(() => {
      stopPickIsInMusic();
      setSuspensePick(null);
      setOverlayPlayerId(last.playerId);
      setOverlayPickNumber(last.pickNumber);
      speakAnnouncement(buildPickAnnouncement(last.pickNumber, selectingTeamName, selectedPlayerName));
    }, suspenseMs);

    const hideTimer = window.setTimeout(() => {
      setOverlayPlayerId(null);
      setOverlayPickNumber(null);
      setSuspensePick(null);
      stopPickIsInMusic();
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    }, suspenseMs + revealMs);

    return () => {
      window.clearTimeout(revealTimer);
      window.clearTimeout(hideTimer);
      stopPickIsInMusic();
    };
  }, [state, playerById, hasEnteredDraft]);

  const historyItems = useMemo(() => {
    return picks.map((p) => {
      const player = playerById.get(p.playerId);
      return {
        id: `${p.pickNumber}-${p.playerId}-${p.ts}`,
        pickNumber: p.pickNumber,
        teamName: p.team === "A" ? state?.teamAName ?? "Team A" : state?.teamBName ?? "Team B",
        playerName: player?.name ?? p.playerId,
        playerAvatar: avatarUrl({ name: player?.name ?? p.playerId, photoUrl: player?.photoUrl ?? null }),
      };
    });
  }, [picks, playerById, state?.teamAName, state?.teamBName]);

  const lastPick = useMemo(() => {
    if (!picks.length) return null;
    const p = picks[picks.length - 1];
    const player = playerById.get(p.playerId);
    return {
      pickNumber: p.pickNumber,
      teamName: p.team === "A" ? state?.teamAName ?? "Team A" : state?.teamBName ?? "Team B",
      playerName: player?.name ?? p.playerId,
      playerAvatar: avatarUrl({ name: player?.name ?? p.playerId, photoUrl: player?.photoUrl ?? null }),
    };
  }, [picks, playerById, state?.teamAName, state?.teamBName]);

  useEffect(() => {
    if (!historyItems.length) return;

    setHistoryTransitionMs(0);
    setHistoryOffsetPx(0);
    setHistoryTrackVisible(false);

    let raf: number | null = null;
    let rafStart: number | null = null;
    let startDelayTimer: number | null = null;
    let switchTimer: number | null = null;
    let fadeOutTimer: number | null = null;

    const preScrollHoldMs = 1200;
    const blankPauseMs = 70;
    const fadeOutMs = 180;
    const pxPerSecond = 57.5;
    const exitGapPx = 28;

    const restart = () => {
      setHistoryTransitionMs(0);
      setHistoryOffsetPx(0);
      setHistoryCycle((c) => c + 1);
    };

    raf = window.requestAnimationFrame(() => {
      const trackW = historyTrackRef.current?.scrollWidth ?? 0;
      const travelPx = Math.max(0, trackW + exitGapPx);
      if (!travelPx) return;
      const scrollMs = Math.max(10000, (travelPx / pxPerSecond) * 1000);

      setHistoryTrackVisible(true);
      startDelayTimer = window.setTimeout(() => {
        rafStart = window.requestAnimationFrame(() => {
          setHistoryTransitionMs(scrollMs);
          setHistoryOffsetPx(-travelPx);

          switchTimer = window.setTimeout(() => {
            setHistoryTrackVisible(false);
            fadeOutTimer = window.setTimeout(() => {
              restart();
            }, fadeOutMs + blankPauseMs);
          }, scrollMs);
        });
      }, preScrollHoldMs);
    });

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      if (startDelayTimer) window.clearTimeout(startDelayTimer);
      if (rafStart) window.cancelAnimationFrame(rafStart);
      if (switchTimer) window.clearTimeout(switchTimer);
      if (fadeOutTimer) window.clearTimeout(fadeOutTimer);
    };
  }, [historyItems.length, historyCycle]);

  return (
    <main className="relative min-h-screen overflow-x-hidden bg-slate-950 pb-36 text-slate-100">
      <audio
        ref={suspenseAudioRef}
        preload="auto"
        playsInline
        src="/audio/pick-is-in.mp3"
      />

      <div className="pointer-events-none absolute inset-0 -z-10">
        <div
          className="absolute inset-0"
          style={{
            backgroundImage:
              "radial-gradient(circle at 12% 0%, rgba(15,107,61,0.16) 0%, transparent 42%), radial-gradient(circle at 88% 0%, rgba(240,200,76,0.22) 0%, transparent 40%), linear-gradient(180deg, #fcfdf8 0%, #f5f9ec 48%, #eef5e4 100%)",
          }}
        />
        <div
          className="absolute inset-0 opacity-22"
          style={{
            backgroundImage:
              "linear-gradient(rgba(15,107,61,0.09) 1px, transparent 1px), linear-gradient(90deg, rgba(15,107,61,0.09) 1px, transparent 1px)",
            backgroundSize: "48px 48px",
          }}
        />
      </div>

      <div className="sticky top-0 z-30 border-b border-white/10 bg-slate-950/85 backdrop-blur-xl">
        <div className="mx-auto max-w-[1400px] px-4 py-4">
          <div className="grid items-center gap-3 lg:grid-cols-[1fr_auto_1fr]">
            <div className="rounded-2xl border border-white/15 bg-white/5 px-4 py-3">
              <div className="text-[10px] uppercase tracking-[0.2em] text-slate-400">Draft Status</div>
              <div className={`mt-1 text-2xl font-black tracking-tight ${statusTone(state?.status)}`}>
                {displayStatus(state?.status)}
              </div>
            </div>

            <div
              className="justify-self-center rounded-[28px] border px-2 py-2 shadow-[0_14px_34px_rgba(15,107,61,0.18)]"
              style={{
                borderColor: "rgba(15,107,61,0.28)",
                backgroundImage: "linear-gradient(180deg, #fffef5 0%, #f5f9eb 62%, #edf4e3 100%)",
              }}
            >
              <div
                className="rounded-2xl border px-8 py-3"
                style={{ borderColor: "rgba(215,190,115,0.75)" }}
              >
                <div className="text-center text-[10px] font-semibold tracking-[0.4em]" style={{ color: "#2f5d42" }}>
                  SALT FORK
                </div>
                <div
                  className="mt-1 text-center text-[42px] leading-none"
                  style={{ color: "#0f6b3d", fontFamily: "Georgia, 'Times New Roman', serif", letterSpacing: "0.05em", fontWeight: 700 }}
                >
                  2026
                </div>
                <div className="mt-1 text-center text-[11px] font-semibold tracking-[0.24em]" style={{ color: "#6d5618" }}>
                  DRAFT NIGHT
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/5 px-4 py-3 text-right">
              <div className="text-[10px] uppercase tracking-[0.2em] text-slate-400">Clock</div>
              <div className="mt-1 text-3xl font-black tabular-nums text-slate-100">
                {state ? formatMMSS(remaining) : "--:--"}
              </div>
            </div>
          </div>

          <div className="mt-3 grid gap-2 md:grid-cols-2">
            <div className="rounded-2xl border border-sky-300/20 bg-sky-500/10 px-4 py-2">
              <div className="text-[10px] uppercase tracking-[0.18em] text-sky-200/80">On The Clock</div>
              <div className="text-lg font-bold text-sky-100">{onClockName ?? "-"}</div>
            </div>
            <div className="rounded-2xl border border-emerald-300/20 bg-emerald-500/10 px-4 py-2">
              <div className="text-[10px] uppercase tracking-[0.18em] text-emerald-200/80">Current Pick</div>
              <div className="text-lg font-bold text-emerald-100">#{state?.currentPickNumber ?? "-"}</div>
            </div>
          </div>
        </div>
      </div>

      <div className="mx-auto grid max-w-[1400px] gap-4 px-4 py-6 xl:grid-cols-[1.08fr_1.15fr_1.08fr]">
        <TeamColumn
          title={state?.teamAName ?? "Team A"}
          captain={captainA}
          captainId={state?.teamACaptainId}
          picks={teamAPicks}
          playerById={playerById}
          accent="sky"
        />

        <section className="rounded-3xl border border-white/15 bg-slate-900/75 p-4 shadow-[0_20px_40px_rgba(2,6,23,0.45)]">
          <div className="flex items-end justify-between gap-3">
            <div>
              <div className="text-[10px] uppercase tracking-[0.2em] text-slate-400">Best Available</div>
              <div className="text-2xl font-black tracking-tight text-slate-100">{possessiveLabel(activeRanker)} Big Board</div>
            </div>
          </div>

          <div className="mt-4 space-y-2">
            {bestAvailable.map((p, idx) => {
              const activeRank = p.rankings?.[activeRanker];
              const isTopThree = idx < 3;
              const playerRatings = derivedRatings(p, powerRankData);

              return (
                <div
                  key={p.id}
                  className={`rounded-2xl border border-white/15 bg-gradient-to-r from-white/[0.09] to-white/[0.03] ${
                    isTopThree ? "px-4 py-4" : "px-3 py-3"
                  }`}
                >
                  <div className={`grid grid-cols-[1fr_auto] gap-3 ${isTopThree ? "items-start" : "items-center"}`}>
                    <div className="flex w-full min-w-0 items-center justify-start gap-3">
                      <Image
                        src={avatarUrl(p)}
                        alt={p.name}
                        width={64}
                        height={64}
                        unoptimized
                        className="h-16 w-16 rounded-xl border border-white/10 bg-white/10 object-cover"
                      />
                    </div>

                    <div
                      className={`rounded-2xl border border-emerald-300/30 bg-emerald-500/10 text-center ${
                        isTopThree ? "min-w-[90px] px-3 py-2" : "min-w-[70px] px-2 py-1.5"
                      }`}
                    >
                      <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-emerald-200/90">Rank</div>
                      <div className={isTopThree ? "text-4xl font-black leading-none text-emerald-300" : "text-2xl font-black leading-none text-emerald-300"}>
                        #{activeRank ?? "—"}
                      </div>
                    </div>
                  </div>

                  <div className={`${isTopThree ? "mt-3 text-xl" : "mt-2 text-base"} break-words font-extrabold leading-tight tracking-tight text-slate-100`}>
                    {p.name}
                  </div>

                  {isTopThree && (
                    <div className="mt-3 grid grid-cols-3 gap-2">
                      <div className="rounded-xl border border-white/10 bg-black/25 px-2 py-2">
                        <div className="whitespace-nowrap text-[12px] font-semibold tracking-[0.04em] text-slate-300">⛳ Golf</div>
                        <div className="mt-1 text-[18px] leading-none">{ratingDotsInline(playerRatings.golf)}</div>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-black/25 px-2 py-2">
                        <div className="whitespace-nowrap text-[12px] font-semibold tracking-[0.04em] text-slate-300">🍺 Drinking</div>
                        <div className="mt-1 text-[18px] leading-none">{ratingDotsInline(playerRatings.drinking)}</div>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-black/25 px-2 py-2">
                        <div className="whitespace-nowrap text-[12px] font-semibold tracking-[0.04em] text-slate-300">💊 Drug Use</div>
                        <div className="mt-1 text-[18px] leading-none">{ratingDotsInline(playerRatings.drugUse)}</div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {!bestAvailable.length && (
              <div className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-slate-400">
                No rankings yet. Use the Admin page to set them.
              </div>
            )}
          </div>
        </section>

        <TeamColumn
          title={state?.teamBName ?? "Team B"}
          captain={captainB}
          captainId={state?.teamBCaptainId}
          picks={teamBPicks}
          playerById={playerById}
          accent="amber"
        />
      </div>

      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-slate-950/95 backdrop-blur-xl">
        <div className="mx-auto max-w-[1400px] px-4 py-2.5">
          <div className="mt-1 grid gap-3 md:grid-cols-[240px_1fr]">
            <div className="rounded-xl border border-white/12 bg-white/5 px-3 py-2">
              <div className="text-[10px] uppercase tracking-[0.2em] text-amber-200/90">Last Pick</div>
              {lastPick ? (
                <div className="mt-1 flex items-center gap-2">
                  <Image
                    src={lastPick.playerAvatar}
                    alt={lastPick.playerName}
                    width={36}
                    height={36}
                    unoptimized
                    className="h-9 w-9 rounded-lg border border-white/10 bg-white/10 object-cover"
                  />
                  <div className="min-w-0">
                    <div className="truncate text-xs font-bold text-slate-100">{lastPick.playerName}</div>
                    <div className="text-[10px] uppercase tracking-[0.1em] text-slate-400">
                      Pick #{lastPick.pickNumber} • {lastPick.teamName}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="mt-1 text-xs text-slate-500">No picks yet.</div>
              )}
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-[0.24em] text-amber-200/90">Draft History</div>
              {historyItems.length ? (
                <div ref={historyViewportRef} className="mt-1 overflow-hidden">
                  <div
                    ref={historyTrackRef}
                    className="flex w-max items-stretch gap-2 will-change-transform"
                    style={{
                      transform: `translateX(${historyOffsetPx}px)`,
                      transition: historyTransitionMs ? `transform ${historyTransitionMs}ms linear` : "none",
                    }}
                  >
                    {historyItems.map((item) => (
                      <div
                        key={item.id}
                        className={`inline-flex min-w-[220px] items-center gap-2 rounded-xl border border-white/12 bg-white/5 px-2.5 py-1.5 transition-opacity duration-200 ${
                          historyTrackVisible ? "opacity-100" : "opacity-0"
                        }`}
                      >
                        <Image
                          src={item.playerAvatar}
                          alt={item.playerName}
                          width={34}
                          height={34}
                          unoptimized
                          className="h-[34px] w-[34px] rounded-lg border border-white/10 bg-white/10 object-cover"
                        />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-bold text-slate-100">{item.playerName}</div>
                          <div className="text-[10px] uppercase tracking-[0.12em] text-slate-400">
                            Pick #{item.pickNumber} • {item.teamName}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="mt-1 text-xs text-slate-500">Draft history will appear here once picks start coming in.</div>
              )}
            </div>
          </div>

          <div className="mt-2 border-t border-white/10 pt-1.5">
            <div className="flex items-center gap-2">
              <div className="h-6 shrink-0 pr-4 text-sm font-black tracking-wide text-sky-100">
                {wireLabelText || "Ranker Best Available"}
              </div>
              {wireItems.length ? (
                <div ref={wireViewportRef} className="flex-1 overflow-hidden">
                  <div
                    ref={wireTrackRef}
                    className="flex w-max items-center gap-2 will-change-transform"
                    style={{
                      transform: `translateX(${wireOffsetPx}px)`,
                      transition: wireTransitionMs ? `transform ${wireTransitionMs}ms linear` : "none",
                    }}
                  >
                    {wireItems.map((item) => (
                      <span
                        key={item.id}
                        className={`inline-flex whitespace-nowrap rounded-full border border-sky-300/20 bg-sky-500/10 px-3 py-1 text-xs text-sky-100 transition-opacity duration-200 ${
                          wireTrackVisible ? "opacity-100" : "opacity-0"
                        }`}
                      >
                        {item.label}
                      </span>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="text-xs text-slate-500">Best available wire will populate once rankings are loaded.</div>
              )}
            </div>
          </div>
        </div>
      </div>

      {suspensePick && (
        <PickSuspenseOverlay
          pickNumber={suspensePick.pickNumber}
          teamName={suspensePick.teamName}
        />
      )}

      {overlayPlayerId && (
        <PickOverlay
          player={playerById.get(overlayPlayerId) ?? null}
          pickNumber={overlayPickNumber}
          rankers={state?.rankers ?? []}
          powerRankData={powerRankData}
          onClockTeamName={onClockName}
        />
      )}

      {!hasEnteredDraft && (
        <EnterDraftOverlay onEnter={enterDraftRoom} />
      )}
    </main>
  );
}

function EnterDraftOverlay({ onEnter }: { onEnter: () => void }) {
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-[rgba(7,33,20,0.84)] p-4 backdrop-blur-[6px]">
      <div
        className="w-full max-w-3xl rounded-3xl border p-8 text-center shadow-[0_35px_120px_rgba(6,40,23,0.5)]"
        style={{
          borderColor: "rgba(215,190,115,0.82)",
          backgroundImage: "linear-gradient(180deg, #fffef7 0%, #f7faef 56%, #edf4e3 100%)",
        }}
      >
        <div className="text-4xl font-black tracking-tight text-[#0f6b3d] md:text-6xl">Salt Fork Draft 2026</div>

        <button
          type="button"
          onClick={onEnter}
          className="mt-7 inline-flex items-center rounded-full border border-[#d7be73]/90 bg-[#f0c84c]/24 px-8 py-3 text-sm font-black uppercase tracking-[0.22em] text-[#5e4a15] transition hover:bg-[#f0c84c]/35 active:scale-[0.99]"
        >
          Enter Draft
        </button>
      </div>
    </div>
  );
}

function PickSuspenseOverlay({
  pickNumber,
  teamName,
}: {
  pickNumber: number;
  teamName: string;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(7,48,28,0.74)] p-4 backdrop-blur-[4px]">
      <div
        className="w-full max-w-3xl rounded-3xl border p-7 text-center shadow-[0_30px_90px_rgba(6,40,23,0.45)]"
        style={{
          borderColor: "rgba(215,190,115,0.8)",
          backgroundImage: "linear-gradient(180deg, #fffef6 0%, #f7faef 56%, #edf4e3 100%)",
        }}
      >
        <div className="text-xs font-semibold uppercase tracking-[0.28em] text-[#2f5d42]">Salt Fork Draft Night</div>
        <div className="mt-3 text-4xl font-black tracking-tight text-[#0f6b3d] md:text-6xl">THE PICK IS IN</div>
        <div className="mt-4 inline-flex items-center rounded-full border border-[#d7be73]/80 bg-[#f0c84c]/25 px-4 py-1 text-sm font-semibold text-[#5e4a15]">
          Pick #{pickNumber}
        </div>
        <div className="mt-5 text-base font-semibold text-[#254736] md:text-lg">{teamName} has made their selection</div>
      </div>
    </div>
  );
}

function TeamColumn({
  title,
  captain,
  captainId,
  picks,
  playerById,
  accent,
}: {
  title: string;
  captain?: string;
  captainId?: string;
  picks: Array<{ pickNumber: number; team: "A" | "B"; playerId: string; ts: number }>;
  playerById: Map<string, Player>;
  accent: "sky" | "amber";
}) {
  const captainPlayer = captainId ? playerById.get(captainId) : undefined;

  const accentShell = accent === "sky"
    ? "border-sky-300/20 bg-sky-500/10"
    : "border-amber-300/20 bg-amber-500/10";

  const accentText = accent === "sky" ? "text-sky-100" : "text-amber-100";

  return (
    <section className="rounded-3xl border border-white/15 bg-slate-900/75 p-4 shadow-[0_20px_40px_rgba(2,6,23,0.45)]">
      <div className={`flex items-center justify-between rounded-2xl border px-3 py-2 ${accentShell}`}>
        <div className={`text-lg font-black tracking-tight ${accentText}`}>{title}</div>
        <div className="text-xs text-slate-200/90">{picks.length}/15 picks</div>
      </div>

      <div className="mt-3 text-[10px] uppercase tracking-[0.2em] text-slate-400">Captain</div>
      <div className="mt-1 flex items-center gap-3 rounded-2xl border border-white/10 bg-white/5 px-3 py-3">
        {captainPlayer ? (
          <Image
            src={avatarUrl(captainPlayer)}
            alt={captainPlayer.name}
            width={80}
            height={80}
            unoptimized
            className="h-20 w-20 rounded-2xl border border-white/10 bg-white/10 object-cover"
          />
        ) : (
          <div className="h-20 w-20 rounded-2xl border border-white/10 bg-white/5" />
        )}
        <div className="text-lg font-bold text-slate-100">{captain ?? "TBD"}</div>
      </div>

      <div className="mt-4 max-h-[56vh] space-y-2 overflow-y-auto pr-1">
        {picks.length ? (
          picks.map((p) => {
            const pl = playerById.get(p.playerId);
            return (
              <div
                key={`${p.pickNumber}-${p.playerId}`}
                className="flex items-center justify-between rounded-xl border border-white/10 bg-white/5 px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {pl ? (
                    <img
                      src={avatarUrl(pl)}
                      alt={pl.name}
                      className="h-8 w-8 rounded-lg border border-white/10 bg-white/10 object-cover"
                    />
                  ) : (
                    <div className="h-8 w-8 rounded-lg border border-white/10 bg-white/5" />
                  )}
                  <div className="truncate text-sm text-slate-100">{pl?.name ?? p.playerId}</div>
                </div>
                <div className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-xs text-slate-300">#{p.pickNumber}</div>
              </div>
            );
          })
        ) : (
          <div className="rounded-xl border border-white/10 bg-white/5 px-3 py-3 text-sm text-slate-500">
            No picks yet.
          </div>
        )}
      </div>
    </section>
  );
}

function PickOverlay({
  player,
  pickNumber,
  rankers,
  powerRankData,
  onClockTeamName,
}: {
  player: Player | null;
  pickNumber: number | null;
  rankers: string[];
  powerRankData: Map<string, { avgRank: number; powerRank: number; golf: number }>;
  onClockTeamName?: string;
}) {
  if (!player) return null;
  const playerRatings = derivedRatings(player, powerRankData);
  const rankingRows = rankers
    .map((r) => ({ r, v: player.rankings?.[r] }))
    .filter((x) => typeof x.v === "number" && Number.isFinite(x.v as number));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(10,54,32,0.56)] p-4 backdrop-blur-[3px]">
      <div
        className="w-full max-w-4xl rounded-3xl border p-6 md:p-7 shadow-[0_26px_90px_rgba(10,54,32,0.3)]"
        style={{
          borderColor: "rgba(15,107,61,0.34)",
          backgroundImage: "linear-gradient(180deg, #fffef5 0%, #f7faef 58%, #edf4e3 100%)",
        }}
      >
        <div className="flex items-center gap-5">
          <Image
            src={avatarUrl(player)}
            alt={player.name}
            width={120}
            height={120}
            unoptimized
            className="h-24 w-24 rounded-3xl border-[3px] bg-white object-cover shadow-[0_8px_24px_rgba(15,107,61,0.18)]"
            style={{ borderColor: "rgba(215,190,115,0.88)" }}
          />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="text-sm font-semibold uppercase tracking-[0.18em] text-[#0f6b3d]">Pick is in</div>
              {pickNumber !== null && (
                <div
                  className="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold"
                  style={{
                    borderColor: "rgba(15,107,61,0.32)",
                    backgroundColor: "rgba(15,107,61,0.08)",
                    color: "#0f6b3d",
                  }}
                >
                  Pick #{pickNumber}
                </div>
              )}
            </div>
            <div className="mt-1 text-4xl font-black tracking-tight text-[#173524]">{player.name}</div>
            <div
              className="mt-2 inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold"
              style={{
                borderColor: "rgba(215,190,115,0.82)",
                backgroundColor: "rgba(240,200,76,0.2)",
                color: "#5e4a15",
              }}
            >
              {(onClockTeamName ?? "Next team")} is now on the clock
            </div>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-3 text-sm md:grid-cols-3">
          <Rating label="⛳ Golf" value={playerRatings.golf} />
          <Rating label="🍺 Drinking" value={playerRatings.drinking} />
          <Rating label="💊 Drug Use" value={playerRatings.drugUse} />
        </div>

        <div
          className="mt-4 rounded-2xl border p-3"
          style={{ borderColor: "rgba(163,183,154,0.9)", backgroundColor: "rgba(255,255,255,0.7)" }}
        >
          <div className="mb-2 text-xs uppercase tracking-[0.14em] text-[#5f7f66]">Rankings</div>
          {rankingRows.length ? (
            rankingRows.map(({ r, v }) => (
              <div key={r} className="text-sm text-[#1f3d2a]">
                {r}: <span className="font-semibold text-[#0f6b3d]">#{v}</span>
              </div>
            ))
          ) : (
            <div className="text-sm text-[#6f8a78]">No rankings loaded.</div>
          )}
        </div>
      </div>
    </div>
  );
}

function Rating({ label, value }: { label: string; value: number }) {
  return (
    <div
      className="rounded-2xl border p-3"
      style={{ borderColor: "rgba(163,183,154,0.86)", backgroundColor: "rgba(255,255,255,0.74)" }}
    >
      <div className="text-[12px] text-[#5f7f66]">{label}</div>
      <div className="text-[18px] font-semibold leading-none text-[#163322]">{ratingDots(value)}</div>
    </div>
  );
}
