import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import fs from "fs/promises";
import path from "path";
import { ADMIN_SESSION_COOKIE, verifyAdminSessionToken } from "@/lib/admin-auth";

export const runtime = "nodejs";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const UPLOADS_ROOT_DIR = process.env.PUBLIC_UPLOADS_DIR
  ? path.resolve(process.env.PUBLIC_UPLOADS_DIR)
  : path.join(process.cwd(), "public", "uploads");

function extFor(file: File) {
  const byType: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/svg+xml": ".svg",
  };

  if (byType[file.type]) return byType[file.type];

  const fromName = path.extname(file.name || "").toLowerCase();
  if (fromName) return fromName;
  return ".jpg";
}

export async function POST(req: Request) {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(ADMIN_SESSION_COOKIE)?.value;
    if (!verifyAdminSessionToken(token)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const form = await req.formData();
    const code = String(form.get("code") ?? "").trim();
    const playerId = String(form.get("playerId") ?? "").trim();
    const file = form.get("file");

    if (!code || !playerId) {
      return NextResponse.json({ error: "Missing code or playerId" }, { status: 400 });
    }
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Missing file" }, { status: 400 });
    }
    if (!file.type.startsWith("image/")) {
      return NextResponse.json({ error: "File must be an image" }, { status: 400 });
    }
    if (file.size > MAX_FILE_BYTES) {
      return NextResponse.json({ error: "File exceeds 5MB limit" }, { status: 400 });
    }

    const safeCode = code.replace(/[^a-zA-Z0-9_-]/g, "");
    const safePlayerId = playerId.replace(/[^a-zA-Z0-9_-]/g, "");
    const ext = extFor(file);
    const filename = `${safeCode}-${safePlayerId}-${Date.now()}${ext}`;

    const relDir = "players";
    const absDir = path.join(UPLOADS_ROOT_DIR, relDir);
    await fs.mkdir(absDir, { recursive: true });

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);
    const absFile = path.join(absDir, filename);
    await fs.writeFile(absFile, buffer);

    // Assumes PUBLIC_UPLOADS_DIR points to the app's public /uploads directory.
    const photoUrl = `/uploads/${relDir}/${filename}`;
    return NextResponse.json({ photoUrl });
  } catch {
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }
}
