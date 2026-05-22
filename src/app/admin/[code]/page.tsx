"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";
import { useParams } from "next/navigation";

type Player = {
  id: string;
  name: string;
  ratings?: { drinking: number; drugUse: number };
  photoUrl?: string | null;
  rankings?: Record<string, number>;
};

const RATING_FIELDS = [
  { key: "drinking", label: "DRINKING" },
  { key: "drugUse", label: "DRUG USE" },
] as const;

type DraftState = {
  status: "NOT_STARTED" | "LIVE" | "PAUSED" | "COMPLETE";
  teamAName: string;
  teamBName: string;
  captainKeys?: { A?: string; B?: string };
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

function clamp1to5(n: number) {
  const v = Math.round(Number(n));
  if (Number.isNaN(v)) return 3;
  return Math.max(1, Math.min(5, v));
}

function normalizeNameForMatch(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function levenshteinDistance(a: string, b: string) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const prev: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr: number[] = Array.from({ length: b.length + 1 }, () => 0);

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      );
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }

  return prev[b.length];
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

function parseRankingsText(text: string, players: Player[]) {
  const byName = new Map<string, Player>();
  const byNormName = new Map<string, Player>();
  for (const p of players) {
    byName.set(p.name.trim().toLowerCase(), p);
    byNormName.set(normalizeNameForMatch(p.name), p);
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const rankings: Record<string, number> = {};
  let implicitRank = 1;

  for (const line of lines) {
    let rank: number | null = null;
    let namePart = line;

    const m1 = line.match(/^(\d+)\s*[\.\)]\s*(.+)$/);
    if (m1) {
      rank = Number(m1[1]);
      namePart = m1[2].trim();
    } else {
      const m2 = line.match(/^(.+?)[,\-–]\s*(\d+)$/);
      if (m2) {
        namePart = m2[1].trim();
        rank = Number(m2[2]);
      }
    }

    if (!rank || Number.isNaN(rank)) rank = implicitRank;

    const key = namePart.trim().toLowerCase();
    const normKey = normalizeNameForMatch(namePart);

    let player = byName.get(key) ?? byNormName.get(normKey);

    if (!player && normKey) {
      let best: { player: Player; score: number } | null = null;
      let secondBestScore = -1;

      for (const p of players) {
        const candidate = normalizeNameForMatch(p.name);
        if (!candidate) continue;

        const dist = levenshteinDistance(normKey, candidate);
        const longest = Math.max(normKey.length, candidate.length);
        const similarity = 1 - dist / Math.max(1, longest);
        const containsBoost =
          candidate.includes(normKey) || normKey.includes(candidate) ? 0.08 : 0;
        const score = similarity + containsBoost;

        if (!best || score > best.score) {
          secondBestScore = best?.score ?? -1;
          best = { player: p, score };
        } else if (score > secondBestScore) {
          secondBestScore = score;
        }
      }

      // Guardrails:
      // - reasonably high confidence
      // - clear winner over next candidate
      if (best && best.score >= 0.82 && best.score - secondBestScore >= 0.04) {
        player = best.player;
      }
    }

    if (player) {
      rankings[player.id] = rank;
      implicitRank = Math.max(implicitRank, rank + 1);
    } else {
      implicitRank += 1;
    }
  }

  return rankings;
}

function rankingsTextForRanker(players: Player[], ranker: string) {
  if (!ranker) return "";

  const rows = players
    .map((p) => ({ name: p.name, rank: p.rankings?.[ranker] }))
    .filter((x) => typeof x.rank === "number" && Number.isFinite(x.rank as number))
    .sort((a, b) => {
      const ra = a.rank as number;
      const rb = b.rank as number;
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name);
    });

  return rows.map((x) => `${x.rank}. ${x.name}`).join("\n");
}

function avatarUrl(player: { name: string; photoUrl?: string | null }) {
  if (player.photoUrl) return player.photoUrl;
  const seed = encodeURIComponent(player.name || "Player");
  return `https://api.dicebear.com/8.x/initials/svg?seed=${seed}`;
}

export default function AdminPage() {
  const params = useParams() as { code?: string };
  const code = params?.code ?? "DEFAULT";

  const socketRef = useRef<Socket | null>(null);

  const [state, setState] = useState<DraftState | null>(null);

  // Team edits
  const [teamAName, setTeamAName] = useState("");
  const [teamBName, setTeamBName] = useState("");
  const [clockSeconds, setClockSeconds] = useState(300);

  // Timer button feedback
  const [timerJustSaved, setTimerJustSaved] = useState(false);
  const timerSavedTimeoutRef = useRef<number | null>(null);
  const [copiedCaptainLink, setCopiedCaptainLink] = useState<"A" | "B" | null>(null);
  const copiedCaptainLinkTimeoutRef = useRef<number | null>(null);

  // Captains
  const [capA, setCapA] = useState<string>("");
  const [capB, setCapB] = useState<string>("");

  // Rankers + bulk paste
  const [rankersText, setRankersText] = useState("Ranker 1\nRanker 2");
  const [bulkRanker, setBulkRanker] = useState("Ranker 1");
  const [bulkText, setBulkText] = useState("");
  const [uploadingPhotoId, setUploadingPhotoId] = useState<string | null>(null);
  const [photoUploadError, setPhotoUploadError] = useState<string>("");

  useEffect(() => {
    document.title = "Admin screen";
  }, []);

  useEffect(() => {
    fetch("/api/socket").catch(() => {});
    const s = io({ path: "/api/socketio", query: { code } });
    socketRef.current = s;

    s.on("draft:state", (next: DraftState) => setState(next));

    return () => {
      s.disconnect();
      socketRef.current = null;
    };
  }, [code]);

  // cleanup feedback timer on unmount
  useEffect(() => {
    return () => {
      if (timerSavedTimeoutRef.current) window.clearTimeout(timerSavedTimeoutRef.current);
      if (copiedCaptainLinkTimeoutRef.current) window.clearTimeout(copiedCaptainLinkTimeoutRef.current);
    };
  }, []);

  // hydrate form fields when state arrives
  useEffect(() => {
    if (!state) return;
    setTeamAName(state.teamAName ?? "Team A");
    setTeamBName(state.teamBName ?? "Team B");
    setCapA(state.teamACaptainId ?? "");
    setCapB(state.teamBCaptainId ?? "");
    setRankersText((state.rankers?.length ? state.rankers : ["Ranker 1", "Ranker 2"]).join("\n"));
    setBulkRanker(state.rankers?.[0] ?? "Ranker 1");
    setClockSeconds(state.pickClockSeconds ?? 300);
  }, [state]);

  useEffect(() => {
    if (!state) return;
    setBulkText(rankingsTextForRanker(state.players, bulkRanker));
  }, [state, bulkRanker]);

  const emit = (event: string, payload?: unknown) => {
    console.log("EMIT", event, payload);
    socketRef.current?.emit(event, payload);
  };

  const picks = state?.picks ?? [];
  const pickedSet = useMemo(() => new Set(picks.map((p) => p.playerId)), [picks]);
  const playerById = useMemo(() => {
    const map = new Map<string, Player>();
    (state?.players ?? []).forEach((p) => map.set(p.id, p));
    return map;
  }, [state?.players]);
  const lastPick = picks[picks.length - 1];
  const lastPickName = lastPick ? playerById.get(lastPick.playerId)?.name ?? lastPick.playerId : "";
  const canUndoLastPick = picks.length > 0;
  const powerRankData = useMemo(
    () => buildPowerRankData(state?.players ?? [], state?.rankers ?? ["Ranker 1", "Ranker 2"]),
    [state?.players, state?.rankers]
  );

  // Captain auth keys (generated by server)
  const captainAKey = state?.captainKeys?.A ?? "";
  const captainBKey = state?.captainKeys?.B ?? "";
  const captainALink = `/captain/${code}?team=A&key=${encodeURIComponent(captainAKey)}`;
  const captainBLink = `/captain/${code}?team=B&key=${encodeURIComponent(captainBKey)}`;
  const captainPlayers = state?.players ?? [];
  const captainAName =
    captainPlayers.find((p) => p.id === capA)?.name ||
    captainPlayers.find((p) => p.id === state?.teamACaptainId)?.name ||
    "Team A";
  const captainBName =
    captainPlayers.find((p) => p.id === capB)?.name ||
    captainPlayers.find((p) => p.id === state?.teamBCaptainId)?.name ||
    "Team B";

  const copyCaptainLink = async (team: "A" | "B") => {
    const link = team === "A" ? captainALink : captainBLink;
    const fullLink = `${window.location.origin}${link}`;
    try {
      await navigator.clipboard.writeText(fullLink);
      setCopiedCaptainLink(team);
      if (copiedCaptainLinkTimeoutRef.current) window.clearTimeout(copiedCaptainLinkTimeoutRef.current);
      copiedCaptainLinkTimeoutRef.current = window.setTimeout(() => {
        setCopiedCaptainLink(null);
        copiedCaptainLinkTimeoutRef.current = null;
      }, 1500);
    } catch {
      // no-op if clipboard is unavailable
    }
  };

  const uploadPlayerPhoto = async (playerId: string, file: File) => {
    setPhotoUploadError("");
    setUploadingPhotoId(playerId);
    try {
      const form = new FormData();
      form.append("code", code);
      form.append("playerId", playerId);
      form.append("file", file);

      const res = await fetch("/api/upload-player-photo", {
        method: "POST",
        body: form,
      });

      const data = (await res.json()) as { photoUrl?: string; error?: string };
      if (!res.ok || !data.photoUrl) {
        throw new Error(data.error || "Upload failed");
      }

      emit("admin:updatePlayer", {
        playerId,
        photoUrl: data.photoUrl,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Upload failed";
      setPhotoUploadError(msg);
    } finally {
      setUploadingPhotoId(null);
    }
  };

  const playerOptions = useMemo(() => {
    return (state?.players ?? []).slice().sort((a, b) => a.name.localeCompare(b.name));
  }, [state]);

  const btn =
    "rounded-2xl px-5 py-3 font-bold cursor-pointer select-none hover:brightness-110 active:scale-[0.99] transition";
  const smallBtn =
    "rounded-xl px-4 py-2 bg-white/10 hover:bg-white/20 active:scale-[0.99] transition cursor-pointer border border-white/10";

  if (!state) {
    return (
      <main className="min-h-screen bg-slate-950 text-slate-100 p-8">
        <div className="max-w-5xl mx-auto">
          <div className="text-2xl font-extrabold">Admin — {code}</div>
          <div className="mt-4 text-slate-300">Connecting…</div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 p-6 pb-24">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <div className="text-3xl font-extrabold">Admin</div>
            <div className="text-sm text-slate-300">
              Draft code: <span className="font-mono">{code}</span>
            </div>
            <div className="text-sm text-slate-400 mt-1">
              Status: <span className="font-semibold text-slate-200">{state.status}</span>
            </div>
          </div>

          <div className="flex gap-3 flex-wrap">
            <button
              type="button"
              onClick={() => emit("admin:start")}
              className={`${btn} bg-emerald-600 text-black`}
            >
              START
            </button>
            <button
              type="button"
              onClick={() => emit("admin:pause")}
              className={`${btn} bg-white/10`}
            >
              PAUSE
            </button>
            <button
              type="button"
              onClick={() => emit("admin:resume")}
              className={`${btn} bg-white/10`}
            >
              RESUME
            </button>
          </div>
        </div>

        {/* Draft Controls */}
        <section className="rounded-2xl border border-white/10 bg-white/5 p-5 space-y-4">
          <div className="text-lg font-bold">Draft Controls</div>

          <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-3">
  {/* Row 1: label + spacer */}
  <div className="text-sm text-slate-300">Pick clock (seconds)</div>
  <div className="hidden md:block text-sm text-slate-300 opacity-0 select-none">Pick clock (seconds)</div>

  {/* Row 2: input + button */}
  <input
    type="number"
    min={30}
    max={600}
    className="h-12 w-full rounded-xl bg-black/30 border border-white/10 px-3"
    value={clockSeconds}
    onChange={(e) => setClockSeconds(Number(e.target.value))}
  />

  <button
    type="button"
    className={`h-12 w-full md:w-auto rounded-xl px-5 font-semibold border transition active:scale-[0.99] ${
      timerJustSaved
        ? "bg-emerald-500/20 border-emerald-400/30 text-emerald-200"
        : "bg-white/10 hover:bg-white/20 border-white/10"
    }`}
    onClick={() => {
      emit("admin:setClockSeconds", { seconds: clockSeconds });

      setTimerJustSaved(true);
      if (timerSavedTimeoutRef.current) window.clearTimeout(timerSavedTimeoutRef.current);
      timerSavedTimeoutRef.current = window.setTimeout(() => {
        setTimerJustSaved(false);
        timerSavedTimeoutRef.current = null;
      }, 1500);
    }}
  >
    {timerJustSaved ? "Saved ✓" : "Save Timer"}
  </button>

  {/* Row 3: helper + feedback */}
  <div className="text-xs text-slate-400">300 = 5:00</div>
  <div className="text-xs text-slate-400 md:text-right h-4">
    {timerJustSaved ? "Timer updated." : ""}
  </div>
</div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className={`rounded-xl px-4 py-3 border active:scale-[0.99] ${
                canUndoLastPick
                  ? "bg-amber-500/15 hover:bg-amber-500/25 border-amber-400/30"
                  : "bg-white/5 border-white/10 text-slate-500 cursor-not-allowed"
              }`}
              disabled={!canUndoLastPick}
              onClick={() => {
                if (!lastPick) return;
                const namePart = lastPickName ? ` (${lastPickName})` : "";
                if (confirm(`Undo pick #${lastPick.pickNumber}${namePart}?`)) {
                  emit("admin:undoLastPick");
                }
              }}
            >
              Undo Last Pick
            </button>
            <button
              type="button"
              className="rounded-xl px-4 py-3 bg-red-500/15 hover:bg-red-500/25 border border-red-400/30 active:scale-[0.99]"
              onClick={() => {
                if (confirm("Restart draft? This will clear ALL picks and reset the clock.")) {
                  emit("admin:resetDraft");
                }
              }}
            >
              Restart Draft (Clear Picks)
            </button>
          </div>
          <div className="text-xs text-slate-400">
            {lastPick ? `Last pick: #${lastPick.pickNumber} ${lastPickName}` : "No picks to undo yet."}
          </div>
        </section>

        {/* Teams */}
        <section className="rounded-2xl border border-white/10 bg-white/5 p-5 space-y-4">
          <div className="text-lg font-bold">Teams</div>

          <div className="grid md:grid-cols-2 gap-4">
            <div>
              <div className="text-sm text-slate-300 mb-1">Team A Name</div>
              <input
                className="w-full rounded-xl bg-black/30 border border-white/10 px-3 py-3"
                value={teamAName}
                onChange={(e) => setTeamAName(e.target.value)}
                placeholder="Team A"
              />
            </div>
            <div>
              <div className="text-sm text-slate-300 mb-1">Team B Name</div>
              <input
                className="w-full rounded-xl bg-black/30 border border-white/10 px-3 py-3"
                value={teamBName}
                onChange={(e) => setTeamBName(e.target.value)}
                placeholder="Team B"
              />
            </div>
          </div>

          <button
            type="button"
            className={smallBtn}
            onClick={() => emit("admin:setTeams", { teamAName, teamBName })}
          >
            Save Team Names
          </button>

          <div className="grid md:grid-cols-2 gap-4 pt-2">
            <div>
              <div className="text-sm text-slate-300 mb-1">Captain (Team A)</div>
              <select
                className="w-full rounded-xl bg-black/30 border border-white/10 px-3 py-3"
                value={capA}
                onChange={(e) => setCapA(e.target.value)}
              >
                <option value="">— none —</option>
                {playerOptions.map((p) => (
                  <option
                    key={p.id}
                    value={p.id}
                    disabled={p.id === capB || pickedSet.has(p.id)}
                  >
                    {p.name} {pickedSet.has(p.id) ? "(picked)" : ""}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="text-sm text-slate-300 mb-1">Captain (Team B)</div>
              <select
                className="w-full rounded-xl bg-black/30 border border-white/10 px-3 py-3"
                value={capB}
                onChange={(e) => setCapB(e.target.value)}
              >
                <option value="">— none —</option>
                {playerOptions.map((p) => (
                  <option
                    key={p.id}
                    value={p.id}
                    disabled={p.id === capA || pickedSet.has(p.id)}
                  >
                    {p.name} {pickedSet.has(p.id) ? "(picked)" : ""}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <button
            type="button"
            className={smallBtn}
            onClick={() =>
              emit("admin:setCaptains", {
                teamACaptainId: capA || undefined,
                teamBCaptainId: capB || undefined,
              })
            }
          >
            Save Captains
          </button>

          <div className="text-xs text-slate-400">
            Captains are excluded from “available players” automatically (once set).
          </div>
        </section>

        {/* Players */}
        <section className="rounded-2xl border border-white/10 bg-white/5 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="text-lg font-bold">Players</div>
            <div className="flex items-center gap-2">
              <div className="text-sm text-slate-400">{state.players.length} total</div>
              <div className="text-xs text-slate-500">Golf is auto-derived from power rankings</div>
            </div>
          </div>

          <div className="grid gap-3">
            {state.players.map((p) => {
              const isPicked = pickedSet.has(p.id);
              const isCaptain = p.id === state.teamACaptainId || p.id === state.teamBCaptainId;
              const playerRatings = ratingsForPlayer(p);
              const power = powerRankData.get(p.id);

              return (
                <div
                  key={p.id}
                  className={`rounded-2xl border p-4 ${
                    isPicked
                      ? "border-emerald-400/30 bg-emerald-500/5"
                      : "border-white/10 bg-white/5"
                  }`}
                >
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-3">
                      <img
                        src={avatarUrl(p)}
                        alt={p.name}
                        className="h-14 w-14 rounded-2xl border border-white/10 bg-white/10 object-cover"
                      />
                      <div className="h-10 w-10 rounded-xl bg-white/10 border border-white/10 flex items-center justify-center text-sm font-bold">
                        {p.id.toUpperCase()}
                      </div>
                      <div>
                        <div className="text-sm text-slate-400">
                          {isCaptain ? "Captain" : isPicked ? "Picked" : "Available"}
                        </div>
                        <input
                          className="mt-1 rounded-xl bg-black/30 border border-white/10 px-3 py-2 w-[260px] max-w-full"
                          defaultValue={p.name}
                          onBlur={(e) =>
                            emit("admin:updatePlayer", {
                              playerId: p.id,
                              name: e.target.value,
                            })
                          }
                        />
                      </div>
                    </div>

                    <div className="text-xs text-slate-400">
                      Drinking / Drug Use: 1–5 • edits save on blur
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div>
                      <div className="text-xs text-slate-400 mb-1">AVERAGE POWER RANKING</div>
                      <div className="w-full rounded-xl bg-black/20 border border-white/10 px-3 py-2 text-sm font-semibold text-slate-100">
                        #{power?.powerRank ?? "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400 mb-1">GOLF (AUTO)</div>
                      <div className="w-full rounded-xl bg-black/20 border border-white/10 px-3 py-2 text-sm font-semibold text-slate-100">
                        {power ? `${power.golf}/5` : "—"}
                      </div>
                    </div>
                    {RATING_FIELDS.map(({ key: k, label }) => (
                      <div key={`${p.id}-${k}-${playerRatings[k]}`}>
                        <div className="text-xs text-slate-400 mb-1">{label}</div>
                        <input
                          type="number"
                          min={1}
                          max={5}
                          defaultValue={playerRatings[k]}
                          className="w-full rounded-xl bg-black/30 border border-white/10 px-3 py-2"
                          onBlur={(e) => {
                            const next = clamp1to5(Number(e.target.value));
                            emit("admin:updatePlayer", {
                              playerId: p.id,
                              ratings: { [k]: next },
                            });
                          }}
                        />
                      </div>
                    ))}
                  </div>

                  <div className="mt-3 flex items-center gap-3 flex-wrap">
                    <label className={smallBtn}>
                      {uploadingPhotoId === p.id ? "Uploading..." : "Upload Photo"}
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        disabled={uploadingPhotoId === p.id}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          void uploadPlayerPhoto(p.id, file);
                          e.currentTarget.value = "";
                        }}
                      />
                    </label>
                    <div className="text-xs text-slate-400">
                      {p.photoUrl ? "Photo saved" : "No photo uploaded"}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {photoUploadError && (
            <div className="text-xs text-red-300">{photoUploadError}</div>
          )}
        </section>

        {/* Rankers */}
        <section className="rounded-2xl border border-white/10 bg-white/5 p-5 space-y-4">
          <div className="text-lg font-bold">Power Rankings</div>

          <div className="text-sm text-slate-300">
            Rankers (one per line, shown exactly as entered)
          </div>

          <textarea
            className="w-full min-h-[96px] rounded-2xl bg-black/30 border border-white/10 px-3 py-3 font-mono text-sm"
            value={rankersText}
            onChange={(e) => setRankersText(e.target.value)}
            placeholder={"Ranker 1\nRanker 2\nRanker 3"}
          />

          <button
            type="button"
            className={smallBtn}
            onClick={() =>
              emit("admin:setRankers", {
                rankers: rankersText
                  .split(/\r?\n/)
                  .map((l) => l.trim())
                  .filter(Boolean),
              })
            }
          >
            Save Rankers
          </button>

          <div className="border-t border-white/10 pt-4 space-y-2">
            <div className="text-sm text-slate-300">
              Paste rankings for a ranker (one name per line, top = #1)
            </div>

            <div className="flex gap-2 flex-wrap items-center">
              <div className="text-sm text-slate-400">Ranker:</div>
              <select
                className="rounded-xl bg-black/30 border border-white/10 px-3 py-2"
                value={bulkRanker}
                onChange={(e) => setBulkRanker(e.target.value)}
              >
                {(state.rankers ?? ["Ranker 1", "Ranker 2"]).map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>

            <textarea
              className="w-full min-h-[180px] rounded-2xl bg-black/30 border border-white/10 px-3 py-3 font-mono text-sm"
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={"1. Player 12\n2. Player 7\n3. Player 1\n...\n(or just names, one per line)"}
            />

            <button
              type="button"
              className={smallBtn}
              onClick={() => {
                const rankings = parseRankingsText(bulkText, state.players);
                emit("admin:setRankingsBulk", { ranker: bulkRanker, rankings });
              }}
            >
              Apply Rankings
            </button>

            <div className="text-xs text-slate-400">
              Exact matches are preferred, but minor typos are fuzzy-matched automatically.
            </div>
          </div>
        </section>

        {/* Links */}
        <section className="rounded-2xl border border-white/10 bg-white/5 p-5 space-y-2">
          <div className="text-lg font-bold">Quick Links</div>
          <div className="text-sm text-slate-300 space-y-2">
            <div>
              Draft: <span className="font-mono break-all">/draft/{code}</span>
            </div>
            <div>
              Captain A: <span className="font-mono break-all">{captainALink}</span>
            </div>
            <button
              type="button"
              className={smallBtn}
              onClick={() => copyCaptainLink("A")}
            >
              {copiedCaptainLink === "A" ? "Copied ✓" : `${captainAName}'s captain link`}
            </button>
            <div>
              Captain B: <span className="font-mono break-all">{captainBLink}</span>
            </div>
            <button
              type="button"
              className={smallBtn}
              onClick={() => copyCaptainLink("B")}
            >
              {copiedCaptainLink === "B" ? "Copied ✓" : `${captainBName}'s captain link`}
            </button>
            <div>
              Admin: <span className="font-mono break-all">/admin/{code}</span>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
