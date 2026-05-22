import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ADMIN_SESSION_COOKIE, verifyAdminSessionToken } from "@/lib/admin-auth";

export const metadata: Metadata = {
  title: "Admin screen",
};

export default async function AdminCodeLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ code: string }>;
}) {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_SESSION_COOKIE)?.value;
  const ok = verifyAdminSessionToken(token);
  if (!ok) {
    const { code } = await params;
    const redirectTo = `/admin/${code || "DEFAULT"}`;
    redirect(`/admin-login?redirectTo=${encodeURIComponent(redirectTo)}`);
  }

  return children;
}
