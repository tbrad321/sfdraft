import type { NextApiRequest, NextApiResponse } from "next";
import { Server as IOServer } from "socket.io";
import crypto from "crypto";
import { getDraftState, saveDraftState, appendEvent } from "@/lib/db";
import { isAdminAuthorizedFromCookieHeader } from "@/lib/admin-auth";

type Team = "A" | "B";
type Ratings = { drinking: number; drugUse: number };

type Player = {
  id: string;
  name: string;
  // Global admin-assigned ratings.
  ratings?: Ratings;
  // Legacy shape kept for migration compatibility.
  ratingsByRanker?: Record<string, { golf?: number; drinking?: number; drugUse?: number; vibes?: number }>;
  photoUrl?: string | null;
  rankings?: Record<string, number>;
};

type DraftPick = { pickNumber: number; team: Team; playerId: string; ts: number };

type DraftState = {
  status: "NOT_STARTED" | "LIVE" | "PAUSED" | "COMPLETE";
  teamAName: string;
  teamBName: string;
  teamACaptainId?: string;
  teamBCaptainId?: string;
  pickClockSeconds: number;
  currentPickNumber: number;
  onTheClock: Team;
  deadlineTs?: number;
  players: Player[];
  picks: DraftPick[];
  rankers: string[];
  captainKeys?: { A: string; B: string };
};

type SocketServerWithIO = {
  io?: IOServer;
};

type ResWithSocket = NextApiResponse & {
  socket: NextApiResponse["socket"] & { server: SocketServerWithIO };
};

const DEFAULT_RANKERS = ["Ranker 1", "Ranker 2"] as const;
const DEFAULT_RATINGS: Ratings = { drinking: 3, drugUse: 3 };

export const config = {
  api: {
    bodyParser: false,
  },
};

declare global {
  // eslint-disable-next-line no-var
  var __draftStates: Record<string, DraftState> | undefined;
}

function clamp1to5(n: any) {
  const v = Math.round(Number(n));
  if (Number.isNaN(v)) return 3;
  return Math.max(1, Math.min(5, v));
}

function ensureCaptainKeys(s: DraftState) {
  if (!s.captainKeys?.A || !s.captainKeys?.B) {
    s.captainKeys = {
      A: crypto.randomBytes(16).toString("hex"),
      B: crypto.randomBytes(16).toString("hex"),
    };
  }
}

function normalizeRankers(rankers: string[] | undefined) {
  const clean = (rankers ?? []).map((r) => String(r).trim()).filter(Boolean);
  if (!clean.length) return [...DEFAULT_RANKERS];

  // One-time migration from legacy defaults.
  if (
    clean.length === 2 &&
    clean[0].toLowerCase() === "french" &&
    clean[1].toLowerCase() === "tom"
  ) {
    return [...DEFAULT_RANKERS];
  }

  return clean;
}

function normalizeRatings(input: Partial<Ratings> | undefined): Ratings {
  const legacy = (input ?? {}) as Partial<Ratings> & {
    golf?: number;
    vibes?: number;
    driving?: number;
    irons?: number;
    putting?: number;
  };
  return {
    drinking: clamp1to5(legacy.drinking),
    drugUse: clamp1to5(legacy.drugUse ?? legacy.irons),
  };
}

function ensurePlayerRatings(s: DraftState) {
  const rankers = normalizeRankers(s.rankers);
  s.rankers = rankers;

  for (const p of s.players) {
    let next = p.ratings ? normalizeRatings(p.ratings) : undefined;

    // Legacy migration: previously ratings could be ranker-specific.
    if (!next && p.ratingsByRanker) {
      const entries = Object.values(p.ratingsByRanker);
      if (entries.length) {
        const totals = entries.reduce<{ drinking: number; drugUse: number }>(
          (acc, r) => {
            acc.drinking += clamp1to5(r.drinking ?? 3);
            acc.drugUse += clamp1to5(r.drugUse ?? 3);
            return acc;
          },
          { drinking: 0, drugUse: 0 }
        );
        next = {
          drinking: clamp1to5(totals.drinking / entries.length),
          drugUse: clamp1to5(totals.drugUse / entries.length),
        };
      }
    }

    p.ratings = next ?? { ...DEFAULT_RATINGS };
    // No longer used, but we keep key optional for backward compatibility in stored JSON.
    p.ratingsByRanker = undefined;
  }
}

function makeNewState(code: string): DraftState {
  // 32 players default; ids p1..p32
  const players: Player[] = Array.from({ length: 32 }).map((_, i) => {
    const n = i + 1;
    return {
      id: `p${n}`,
      name: `Player ${n}`,
      ratings: { ...DEFAULT_RATINGS },
      photoUrl: null,
      rankings: {},
    };
  });

  const s: DraftState = {
    status: "NOT_STARTED",
    teamAName: "Team A",
    teamBName: "Team B",
    pickClockSeconds: 300, // ✅ 5 minutes default
    currentPickNumber: 1,
    onTheClock: "A",
    deadlineTs: undefined,
    players,
    picks: [],
    rankers: [...DEFAULT_RANKERS],
    captainKeys: undefined,
  };

  ensureCaptainKeys(s);
  saveDraftState(code, s);
  return s;
}

function getState(code: string): DraftState {
  if (!global.__draftStates) global.__draftStates = {};

  const existing = global.__draftStates[code];
  if (existing) {
    existing.rankers = normalizeRankers(existing.rankers);
    ensurePlayerRatings(existing);
    return existing;
  }

  const fromDb = getDraftState(code);
  if (fromDb) {
    const loaded = fromDb as DraftState;

    // ✅ Never auto-resume LIVE after server restart
    if (loaded.status === "LIVE") {
      loaded.status = "PAUSED";
      loaded.deadlineTs = undefined;
    }

    // ensure new fields exist
    loaded.rankers = normalizeRankers(loaded.rankers);
    loaded.pickClockSeconds = loaded.pickClockSeconds ?? 300;
    loaded.players = loaded.players ?? [];
    loaded.picks = loaded.picks ?? [];
    ensurePlayerRatings(loaded);

    ensureCaptainKeys(loaded);

    global.__draftStates[code] = loaded;
    saveDraftState(code, loaded);
    return loaded;
  }

  const created = makeNewState(code);
  global.__draftStates[code] = created;
  return created;
}

function computeDraftableIds(s: DraftState) {
  const banned = new Set<string>();
  if (s.teamACaptainId) banned.add(s.teamACaptainId);
  if (s.teamBCaptainId) banned.add(s.teamBCaptainId);

  return s.players
    .filter((p) => !banned.has(p.id))
    .map((p) => p.id);
}

function normalizeTurnFromPicks(s: DraftState) {
  // If picks exist, derive next pickNumber + onTheClock from count
  const count = s.picks.length;
  s.currentPickNumber = count + 1;
  s.onTheClock = count % 2 === 0 ? "A" : "B";
}

function saveAndBroadcast(io: IOServer, code: string, eventType: string, payload: any) {
  const s = getState(code);
  saveDraftState(code, s);
  appendEvent(code, eventType, payload);
  io.to(code).emit("draft:state", s);
}

export default function handler(req: NextApiRequest, res: ResWithSocket) {
  if (res.socket.server.io) {
    res.end();
    return;
  }

  const io = new IOServer(res.socket.server as any, {
    path: "/api/socketio",
    addTrailingSlash: false,
    cors: { origin: "*", methods: ["GET", "POST"] },
  });

  res.socket.server.io = io;

  io.on("connection", (socket) => {
    const codeRaw = socket.handshake.query?.code;
    const code = (Array.isArray(codeRaw) ? codeRaw[0] : codeRaw) || "DEFAULT";

    socket.join(code);
    const isAdmin = isAdminAuthorizedFromCookieHeader(socket.handshake.headers.cookie);
    const requireAdmin = () => {
      if (isAdmin) return true;
      socket.emit("admin:unauthorized");
      return false;
    };

    const s = getState(code);
    // keep turn derived from picks (safe)
    normalizeTurnFromPicks(s);
    io.to(code).emit("draft:state", s);

    /* ---------------- Admin Controls ---------------- */

    socket.on("admin:start", () => {
      if (!requireAdmin()) return;
      const st = getState(code);
      normalizeTurnFromPicks(st);

      st.status = "LIVE";
      st.deadlineTs = Date.now() + st.pickClockSeconds * 1000;

      saveAndBroadcast(io, code, "admin:start", {});
    });

    socket.on("admin:pause", () => {
      if (!requireAdmin()) return;
      const st = getState(code);
      st.status = "PAUSED";
      st.deadlineTs = undefined;
      saveAndBroadcast(io, code, "admin:pause", {});
    });

    socket.on("admin:resume", () => {
      if (!requireAdmin()) return;
      const st = getState(code);
      normalizeTurnFromPicks(st);

      st.status = "LIVE";
      st.deadlineTs = Date.now() + st.pickClockSeconds * 1000;

      saveAndBroadcast(io, code, "admin:resume", {});
    });

    socket.on("admin:undoLastPick", () => {
      if (!requireAdmin()) return;
      const st = getState(code);
      if (!st.picks.length) return;

      const undonePick = st.picks.pop();
      normalizeTurnFromPicks(st);

      // If draft had completed on the prior pick, reopen the clock.
      if (st.status === "COMPLETE") {
        st.status = "LIVE";
      }

      if (st.status === "LIVE") {
        st.deadlineTs = Date.now() + st.pickClockSeconds * 1000;
      } else {
        st.deadlineTs = undefined;
      }

      saveAndBroadcast(io, code, "admin:undoLastPick", {
        pickNumber: undonePick?.pickNumber,
        team: undonePick?.team,
        playerId: undonePick?.playerId,
      });
    });

    socket.on("admin:resetDraft", () => {
      if (!requireAdmin()) return;
      const st = getState(code);

      st.status = "NOT_STARTED";
      st.picks = [];
      st.currentPickNumber = 1;
      st.onTheClock = "A";
      st.deadlineTs = undefined;

      // keep: players, names, captains, rankers, rankings, photos, keys
      ensureCaptainKeys(st);

      saveAndBroadcast(io, code, "admin:resetDraft", {});
    });

    socket.on("admin:setClockSeconds", (payload: { seconds: number }) => {
      if (!requireAdmin()) return;
      const st = getState(code);
      const seconds = Math.max(30, Math.min(600, Math.round(Number(payload?.seconds))));
      if (Number.isNaN(seconds)) return;

      st.pickClockSeconds = seconds;

      // If live, restart the countdown from now
      if (st.status === "LIVE") {
        st.deadlineTs = Date.now() + st.pickClockSeconds * 1000;
      }

      saveAndBroadcast(io, code, "admin:setClockSeconds", { seconds });
    });

    socket.on("admin:setTeams", (payload: { teamAName: string; teamBName: string }) => {
      if (!requireAdmin()) return;
      const st = getState(code);
      st.teamAName = String(payload?.teamAName ?? "Team A");
      st.teamBName = String(payload?.teamBName ?? "Team B");
      saveAndBroadcast(io, code, "admin:setTeams", payload);
    });

    socket.on(
      "admin:setCaptains",
      (payload: { teamACaptainId?: string; teamBCaptainId?: string }) => {
        if (!requireAdmin()) return;
        const st = getState(code);
        st.teamACaptainId = payload?.teamACaptainId || undefined;
        st.teamBCaptainId = payload?.teamBCaptainId || undefined;

        // If a captain is picked already, remove that pick (safety)
        const banned = new Set<string>();
        if (st.teamACaptainId) banned.add(st.teamACaptainId);
        if (st.teamBCaptainId) banned.add(st.teamBCaptainId);
        st.picks = st.picks.filter((p) => !banned.has(p.playerId));

        normalizeTurnFromPicks(st);
        saveAndBroadcast(io, code, "admin:setCaptains", payload);
      }
    );

    socket.on(
      "admin:updatePlayer",
      (payload: { playerId: string; name?: string; ratings?: Partial<Ratings>; photoUrl?: string | null }) => {
        if (!requireAdmin()) return;
        const st = getState(code);
        const p = st.players.find((x) => x.id === payload?.playerId);
        if (!p) return;

        if (typeof payload.name === "string" && payload.name.trim()) {
          p.name = payload.name.trim();
        }

        if (payload.ratings) {
          const existingRatings = normalizeRatings(p.ratings);
          p.ratings = normalizeRatings({
            ...existingRatings,
            ...payload.ratings,
          });
        }

        if (payload.photoUrl !== undefined) {
          const v = payload.photoUrl;
          p.photoUrl = v && String(v).trim() ? String(v).trim() : null;
        }

        saveAndBroadcast(io, code, "admin:updatePlayer", payload);
      }
    );

    socket.on("admin:setRankers", (payload: { rankers: string[] }) => {
      if (!requireAdmin()) return;
      const st = getState(code);
      const rankers = (payload?.rankers ?? [])
        .map((r) => String(r).trim())
        .filter(Boolean);

      st.rankers = rankers.length ? rankers : [...DEFAULT_RANKERS];
      ensurePlayerRatings(st);
      saveAndBroadcast(io, code, "admin:setRankers", { rankers: st.rankers });
    });

    socket.on(
      "admin:setRankingsBulk",
      (payload: { ranker: string; rankings: Record<string, number> }) => {
        if (!requireAdmin()) return;
        const st = getState(code);
        const ranker = String(payload?.ranker ?? "").trim();
        if (!ranker) return;

        // Ensure ranker exists
        if (!st.rankers.includes(ranker)) st.rankers.push(ranker);
        ensurePlayerRatings(st);

        const rankings = payload?.rankings ?? {};
        for (const p of st.players) {
          if (!p.rankings) p.rankings = {};
          const r = rankings[p.id];
          if (typeof r === "number" && Number.isFinite(r)) {
            p.rankings[ranker] = r;
          } else {
            // leave existing as-is (don’t wipe)
          }
        }

        saveAndBroadcast(io, code, "admin:setRankingsBulk", { ranker });
      }
    );

    /* ---------------- Captain Auth + Picks ---------------- */

    socket.on(
      "captain:pick",
      (payload: { playerId: string; team: Team; key: string }) => {
        const st = getState(code);
        ensureCaptainKeys(st);

        const team = payload?.team;
        const key = payload?.key;
        const playerId = payload?.playerId;

        if (!team || (team !== "A" && team !== "B")) return;
        if (!key || key !== st.captainKeys?.[team]) return;

        // must be live and correct turn
        if (st.status !== "LIVE") return;
        if (st.onTheClock !== team) return;

        // validate player
        const picked = new Set(st.picks.map((p) => p.playerId));
        if (picked.has(playerId)) return;

        // disallow captains being picked
        if (playerId === st.teamACaptainId || playerId === st.teamBCaptainId) return;

        // must exist
        if (!st.players.some((p) => p.id === playerId)) return;

        // apply pick
        st.picks.push({
          pickNumber: st.currentPickNumber,
          team,
          playerId,
          ts: Date.now(),
        });

        // next turn
        st.currentPickNumber += 1;
        st.onTheClock = team === "A" ? "B" : "A";
        st.deadlineTs = Date.now() + st.pickClockSeconds * 1000;

        // complete if everyone draftable is picked
        const draftable = new Set(computeDraftableIds(st));
        const pickedDraftableCount = st.picks.filter((p) => draftable.has(p.playerId)).length;
        if (pickedDraftableCount >= draftable.size && draftable.size > 0) {
          st.status = "COMPLETE";
          st.deadlineTs = undefined;
        }

        saveAndBroadcast(io, code, "captain:pick", { team, playerId });
      }
    );
  });

  res.end();
}
