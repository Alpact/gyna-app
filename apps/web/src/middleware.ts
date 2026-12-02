import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";

const PUBLIC_PATHS = ["/login", "/login-bg.webp", "/api/bridge/", "/api/telegram", "/api/hooks/"];

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC_PATHS.some((p) => pathname.startsWith(p))) return NextResponse.next();

  let response = NextResponse.next({ request });
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list: Array<{ name: string; value: string; options?: any }>) => {
        for (const c of list) request.cookies.set(c.name, c.value);
        response = NextResponse.next({ request });
        for (const c of list) response.cookies.set(c.name, c.value, c.options);
      },
    },
  });

  // L'authentification ne doit jamais retenir une page plus de quelques secondes : sans limite, une session périmée qui
  // se renouvelle mal bloquait toute l'app sur « MIDDLEWARE_INVOCATION_TIMEOUT » (25 s). Au-delà, on repart d'une
  // connexion propre : cookies de session effacés, retour à la page de connexion.
  const checked = await Promise.race([
    supabase.auth.getUser().then((r) => ({ ok: true as const, data: r.data })).catch(() => ({ ok: false as const, data: null })),
    new Promise<{ ok: false; data: null }>((resolve) => setTimeout(() => resolve({ ok: false, data: null }), 8000)),
  ]);
  if (!checked.ok) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Session expirée, reconnectez-vous" }, { status: 401 });
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    const out = NextResponse.redirect(url);
    for (const c of request.cookies.getAll()) if (c.name.startsWith("sb-")) out.cookies.delete(c.name);
    return out;
  }
  const data = checked.data;
  if (!data.user) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Non connecté" }, { status: 401 });
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  // Invité « suivi des campagnes » : les pages Campagnes et Pubs (lecture seule), aucune API. La base le limite aussi (RLS).
  const { data: member } = await supabase.from("members").select("role").eq("user_id", data.user.id).limit(1).maybeSingle();
  if (member?.role === "campaign_viewer" && !["/campagnes", "/pubs"].some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Accès limité au suivi des campagnes" }, { status: 403 });
    const url = request.nextUrl.clone();
    url.pathname = "/campagnes";
    url.search = "";
    return NextResponse.redirect(url);
  }
  // Prospection seulement : le chat, les prospects, les validations (messages de prospection) et ses paramètres.
  if (member?.role === "prospector" && !PROSPECTOR_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Accès limité à la prospection" }, { status: 403 });
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return response;
}

const PROSPECTOR_PATHS = [
  "/", "/c", "/nouvelle", "/prospects", "/validations", "/settings",
  "/api/conversations", "/api/files", "/api/approvals", "/api/missions", "/api/prospects", "/api/brevo", "/api/usage",
];

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|webp)$).*)"],
};
