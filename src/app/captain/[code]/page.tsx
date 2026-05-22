"use client";

import { useEffect, useMemo, useState } from "react";
import { io, Socket } from "socket.io-client";
import { useParams, useSearchParams } from "next/navigation";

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

function mmss(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function avatarUrl(player: { name: string; photoUrl?: string | null }) {
  if (player.photoUrl) return player.photoUrl;
  const seed = encodeURIComponent(player.name || "Player");
  return `https://api.dicebear.com/8.x/initials/svg?seed=${seed}`;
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

function fmtRating(v: number) {
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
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

export default function CaptainPickPage() {
  const params = useParams() as { code?: string };
  const code = params?.code ?? "DEFAULT";

  const search = useSearchParams();
  const team = (search?.get("team") ?? "").toUpperCase() as "A" | "B";
  const key = search?.get("key") ?? "";

  const validAuth = (team === "A" || team === "B") && key.length >= 10;

  const [state, setState] = useState<DraftState | null>(null);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [selected, setSelected] = useState<Player | null>(null);

  useEffect(() => {
    fetch("/api/socket").catch(() => {});

    const s = io({
      path: "/api/socketio",
      query: { code },
    });

    setSocket(s);

    s.on("connect", () => setConnected(true));
    s.on("disconnect", () => setConnected(false));

    s.on("draft:state", (next: DraftState) => {
      setState(next);
    });

    return () => {
      s.disconnect();
      setSocket(null);
      setConnected(false);
    };
  }, [code]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);

  const remaining = useMemo(() => {
    if (!state) return 0;
    if (!state.deadlineTs) return state.pickClockSeconds ?? 300;
    const diff = Math.ceil((state.deadlineTs - now) / 1000);
    return Math.max(0, diff);
  }, [state, now]);

  const picks = state?.picks ?? [];
  const pickedSet = useMemo(() => new Set(picks.map((p) => p.playerId)), [picks]);

  const playerById = useMemo(() => {
    const map = new Map<string, Player>();
    (state?.players ?? []).forEach((p) => map.set(p.id, p));
    return map;
  }, [state]);

  const rankers = state?.rankers ?? ["Ranker 1", "Ranker 2"];
  const powerRankData = useMemo(
    () => buildPowerRankData(state?.players ?? [], rankers),
    [state?.players, rankers]
  );

  const available = useMemo(() => {
    if (!state) return [];
    const filtered = state.players.filter((p) => {
      if (pickedSet.has(p.id)) return false;
      if (p.id === state.teamACaptainId || p.id === state.teamBCaptainId) return false;
      return true;
    });

    filtered.sort((a, b) => {
      const powerA = powerRankData.get(a.id)?.powerRank ?? Number.MAX_SAFE_INTEGER;
      const powerB = powerRankData.get(b.id)?.powerRank ?? Number.MAX_SAFE_INTEGER;
      if (powerA !== powerB) return powerA - powerB;
      return a.name.localeCompare(b.name);
    });

    return filtered;
  }, [state, pickedSet, powerRankData]);

  const onClockTeamName = state?.onTheClock === "A" ? state?.teamAName : state?.teamBName;

  const myTeamName = team === "A" ? state?.teamAName : team === "B" ? state?.teamBName : undefined;

  const captainPageName = useMemo(() => {
    if (!state) return "Captain";
    const captainId = team === "A" ? state.teamACaptainId : team === "B" ? state.teamBCaptainId : undefined;
    const captain = captainId ? state.players.find((p) => p.id === captainId)?.name : undefined;
    return captain ?? myTeamName ?? "Captain";
  }, [state, team, myTeamName]);

  const myTurn = !!state && validAuth && state.onTheClock === team;
  const canPick =
    connected &&
    validAuth &&
    state?.status === "LIVE" &&
    myTurn &&
    !!selected &&
    !pickedSet.has(selected.id);

  const lockPick = () => {
    if (!socket || !selected) return;

    socket.emit("captain:pick", {
      playerId: selected.id,
      team,
      key,
    });

    setSelected(null);
  };

  useEffect(() => {
    document.title = `${captainPageName}'s draft page`;
  }, [captainPageName]);

  const recentPicks = useMemo(() => {
    return picks.slice(-8).reverse();
  }, [picks]);

  const lastPick = useMemo(() => {
    const p = picks[picks.length - 1];
    if (!p) return null;
    const player = playerById.get(p.playerId);
    const playerName = player?.name ?? p.playerId;
    return {
      pickNumber: p.pickNumber,
      playerName,
      avatar: avatarUrl({ name: playerName, photoUrl: player?.photoUrl ?? null }),
    };
  }, [picks, playerById]);

  return (
    <main className="relative min-h-screen overflow-x-hidden bg-slate-950 pb-16 text-slate-100">
      <div className="pointer-events-none absolute inset-0 -z-10">
        <div
          className="absolute inset-0"
          style={{
            backgroundImage:
              "radial-gradient(circle at 15% 0%, rgba(15,107,61,0.17) 0%, transparent 40%), radial-gradient(circle at 82% 0%, rgba(240,200,76,0.22) 0%, transparent 36%), linear-gradient(180deg, #fcfdf8 0%, #f6f9ed 54%, #eef5e4 100%)",
          }}
        />
        <div
          className="absolute inset-0 opacity-20"
          style={{
            backgroundImage:
              "linear-gradient(rgba(15,107,61,0.09) 1px, transparent 1px), linear-gradient(90deg, rgba(15,107,61,0.09) 1px, transparent 1px)",
            backgroundSize: "52px 52px",
          }}
        />
      </div>

      <div className="sticky top-0 z-30 border-b border-white/10 bg-slate-950/88 backdrop-blur-xl">
        <div className="mx-auto max-w-6xl px-4 py-4">
          <div className="grid items-center gap-3 lg:grid-cols-[1fr_auto_1fr]">
            <div className="rounded-2xl border border-white/15 bg-white/5 px-4 py-3">
              <div className="grid grid-cols-2 items-start gap-3">
                <div>
                  <div className="text-[10px] uppercase tracking-[0.18em] text-slate-400">Status</div>
                  <div className={`mt-1 text-2xl font-black leading-none tracking-tight lg:text-3xl ${statusTone(state?.status)}`}>
                    {displayStatus(state?.status)}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] uppercase tracking-[0.18em] text-slate-400">Team</div>
                  <div className="mt-1 text-2xl font-black leading-none tracking-tight text-slate-100 lg:text-3xl">
                    {validAuth ? (myTeamName ?? "Loading...") : "Unknown link"}
                  </div>
                </div>
              </div>
            </div>

            <div
              className="justify-self-center rounded-[28px] border px-2 py-2 shadow-[0_14px_34px_rgba(15,107,61,0.18)]"
              style={{
                borderColor: "rgba(15,107,61,0.28)",
                backgroundImage: "linear-gradient(180deg, #fffef5 0%, #f5f9eb 62%, #edf4e3 100%)",
              }}
            >
              <div className="rounded-2xl border px-8 py-3" style={{ borderColor: "rgba(215,190,115,0.75)" }}>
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
                  CAPTAIN PORTAL
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/5 px-4 py-3">
              <div className="grid grid-cols-[auto_1fr] items-center gap-3">
                <div className="pr-1 lg:text-right">
                  <div className="text-[10px] uppercase tracking-[0.2em] text-slate-400">Clock</div>
                  <div className="mt-1 text-2xl font-black tabular-nums lg:text-3xl">{state ? mmss(remaining) : "--:--"}</div>
                </div>
                <div className="min-w-0 rounded-xl border border-white/10 bg-white/5 px-2.5 py-2">
                  <div className="text-[9px] uppercase tracking-[0.16em] text-slate-400">Last Pick</div>
                  <div className="mt-1 flex items-center gap-2">
                    {lastPick ? (
                      <img
                        src={lastPick.avatar}
                        alt={lastPick.playerName}
                        className="h-8 w-8 rounded-lg border border-white/10 bg-white/10 object-cover lg:h-9 lg:w-9"
                      />
                    ) : (
                      <div className="h-8 w-8 rounded-lg border border-white/10 bg-white/5 lg:h-9 lg:w-9" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-slate-100">
                        {lastPick ? lastPick.playerName : "No pick yet"}
                      </div>
                      {lastPick && (
                        <div className="text-[10px] text-slate-400">Pick #{lastPick.pickNumber}</div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-4 py-6">
        {!validAuth && (
          <div className="mb-4 rounded-2xl border border-yellow-400/30 bg-yellow-500/10 p-4 text-yellow-200">
            This captain link is missing or invalid. Use the captain links from the Admin page.
          </div>
        )}

        {validAuth && state?.status === "LIVE" && myTurn && (
          <div className="mb-4 rounded-2xl border border-emerald-300/35 bg-emerald-500/12 p-4 text-center text-2xl font-black tracking-tight text-emerald-200">
            YOU ARE ON THE CLOCK
          </div>
        )}

        {validAuth && state?.status === "LIVE" && !myTurn && (
          <div className="mb-4 rounded-2xl border border-white/10 bg-white/5 p-4 text-slate-200">
            Not your turn. Waiting for <span className="font-semibold">{onClockTeamName ?? "the other team"}</span>.
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
          <aside className="order-2 space-y-4 lg:order-1 lg:sticky lg:top-[132px] lg:self-start">
            <section className="hidden rounded-3xl border border-emerald-300/25 bg-gradient-to-b from-emerald-500/15 to-white/5 p-4 shadow-[0_18px_34px_rgba(16,185,129,0.18)] lg:block">
              <div className="text-[10px] uppercase tracking-[0.18em] text-emerald-200/90">Selection</div>
              <div className="mt-2 flex items-center gap-3">
                {selected ? (
                  <img
                    src={avatarUrl(selected)}
                    alt={selected.name}
                    className="h-16 w-16 rounded-2xl border border-white/10 bg-white/10 object-cover"
                  />
                ) : (
                  <div className="h-16 w-16 rounded-2xl border border-white/10 bg-white/5" />
                )}
                <div className="text-lg font-bold text-slate-100">{selected ? selected.name : "No player selected"}</div>
              </div>

              <button
                type="button"
                disabled={!canPick}
                onClick={lockPick}
                className={`mt-4 w-full rounded-2xl px-6 py-4 text-xl font-black transition ${
                  canPick
                    ? "bg-emerald-500 text-black hover:bg-emerald-400 active:scale-[0.99]"
                    : "cursor-not-allowed bg-white/10 text-slate-400"
                }`}
              >
                LOCK PICK
              </button>

              <div className="mt-2 text-xs text-slate-300">
                Locked to this captain link and only valid during your team&apos;s turn.
              </div>
            </section>

            <section className="rounded-2xl border border-white/10 bg-white/5 p-4">
              <div className="text-[10px] uppercase tracking-[0.18em] text-slate-400">Draft Context</div>
              <div className="mt-2 text-sm text-slate-300">Pick #{state?.currentPickNumber ?? "-"}</div>
              <div className="text-sm text-slate-300">Your Team: {myTeamName ?? "-"}</div>
            </section>

            <section className="rounded-2xl border border-white/10 bg-white/5 p-4">
              <div className="text-[10px] uppercase tracking-[0.18em] text-slate-400">Recent Picks</div>
              <div className="mt-2 space-y-2">
                {recentPicks.length ? (
                  recentPicks.map((p) => {
                    const pl = playerById.get(p.playerId);
                    return (
                      <div key={`${p.pickNumber}-${p.playerId}`} className="rounded-xl border border-white/10 bg-white/5 px-2 py-2 text-xs">
                        <span className="text-slate-400">#{p.pickNumber}</span> <span className="font-semibold">{pl?.name ?? p.playerId}</span>
                      </div>
                    );
                  })
                ) : (
                  <div className="text-xs text-slate-500">No picks yet.</div>
                )}
              </div>
            </section>
          </aside>

          <section className="order-1 rounded-3xl border border-white/15 bg-slate-900/75 p-4 shadow-[0_20px_40px_rgba(2,6,23,0.45)] lg:order-2">
            <div className="flex items-center justify-between">
              <div className="text-lg font-black tracking-tight">Available Players</div>
              <div className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-slate-300">
                {available.length} remaining
              </div>
            </div>

            <div className="mt-3 rounded-2xl border border-emerald-300/20 bg-emerald-500/10 p-3 lg:hidden">
              <div className="flex items-center gap-3">
                {selected ? (
                  <img
                    src={avatarUrl(selected)}
                    alt={selected.name}
                    className="h-11 w-11 rounded-xl border border-white/10 bg-white/10 object-cover"
                  />
                ) : (
                  <div className="h-11 w-11 rounded-xl border border-white/10 bg-white/5" />
                )}
                <div className="min-w-0">
                  <div className="text-[10px] uppercase tracking-[0.16em] text-emerald-200/90">Current Selection</div>
                  <div className="truncate text-sm font-semibold text-slate-100">
                    {selected ? selected.name : "No player selected"}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={!canPick}
                onClick={lockPick}
                className={`mt-3 w-full rounded-2xl px-4 py-3 text-base font-black transition ${
                  canPick
                    ? "bg-emerald-500 text-black hover:bg-emerald-400 active:scale-[0.99]"
                    : "cursor-not-allowed bg-white/10 text-slate-400"
                }`}
              >
                LOCK PICK
              </button>
            </div>

            <div className="mt-4 grid gap-2">
              {available.map((p) => {
                const isSel = selected?.id === p.id;
                const ratings = derivedRatings(p, powerRankData);
                const power = powerRankData.get(p.id);
                const avgPowerRank = power ? power.avgRank.toFixed(1) : "—";
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelected(p)}
                    className={`w-full rounded-2xl border px-3 py-3 text-left transition ${
                      isSel
                        ? "border-emerald-300/60 bg-emerald-500/15"
                        : "border-white/10 bg-white/5 hover:bg-white/10"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <img
                          src={avatarUrl(p)}
                          alt={p.name}
                          className="h-12 w-12 rounded-xl border border-white/10 bg-white/10 object-cover"
                        />
                        <div className="truncate text-base font-bold tracking-tight">{p.name}</div>
                      </div>
                      <div className="text-[11px] uppercase tracking-[0.14em] text-slate-400">Tap to select</div>
                    </div>
                    <div className="mt-2 text-xs text-slate-300">
                      Average Power Ranking: {avgPowerRank} · ⛳ {fmtRating(ratings.golf)}/5 · 🍺 {fmtRating(ratings.drinking)}/5 · 💊 {fmtRating(ratings.drugUse)}/5
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      </div>

    </main>
  );
}
