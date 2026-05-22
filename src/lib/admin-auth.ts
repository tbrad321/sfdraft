import crypto from "crypto";

export const ADMIN_SESSION_COOKIE = "admin_session";
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days

function sessionSecret() {
  return process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASSWORD || "";
}

function sign(value: string) {
  return crypto.createHmac("sha256", sessionSecret()).update(value).digest("hex");
}

function safeEqual(a: string, b: string) {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function isAdminPasswordConfigured() {
  return !!process.env.ADMIN_PASSWORD;
}

export function verifyAdminPassword(password: string) {
  const expected = process.env.ADMIN_PASSWORD || "";
  if (!expected || !password) return false;
  return safeEqual(password, expected);
}

export function createAdminSessionToken(now = Date.now()) {
  const exp = Math.floor(now / 1000) + SESSION_MAX_AGE_SEC;
  const payload = `admin:${exp}`;
  const sig = sign(payload);
  return `${exp}.${sig}`;
}

export function verifyAdminSessionToken(token?: string | null, now = Date.now()) {
  if (!token || !sessionSecret()) return false;
  const [expRaw, sig] = token.split(".");
  if (!expRaw || !sig) return false;

  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Math.floor(now / 1000)) return false;

  const expectedSig = sign(`admin:${exp}`);
  return safeEqual(sig, expectedSig);
}

export function adminSessionCookieOptions() {
  return {
    name: ADMIN_SESSION_COOKIE,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_MAX_AGE_SEC,
  };
}

export function parseCookieFromHeader(cookieHeader: string | undefined, name: string) {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";").map((p) => p.trim());
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key !== name) continue;
    return decodeURIComponent(part.slice(eq + 1));
  }
  return null;
}

export function isAdminAuthorizedFromCookieHeader(cookieHeader: string | undefined) {
  const token = parseCookieFromHeader(cookieHeader, ADMIN_SESSION_COOKIE);
  return verifyAdminSessionToken(token);
}
