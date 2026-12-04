import "server-only";
import { env } from "./env";

/** Un contact Brevo : par son e-mail ou, à défaut, par un identifiant interne (`extId`) que Brevo accepte à la place. */
export type BrevoContact = { email?: string; extId?: string; firstName?: string; lastName?: string; /** Champs personnalisés (NOM_DU_CHAMP → valeur), qui doivent exister chez Brevo. */ fields?: Record<string, string>; /** Ancien identifiant (ext_id) sous lequel la ligne est déjà dans Brevo, à renommer ou à relier à son e-mail. */ renameFrom?: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmail = (v: string) => EMAIL.test(v);

/** Prénom et nom d'un nom complet : le premier mot, puis le reste. */
export function splitName(full: string): { firstName?: string; lastName?: string } {
  const [first, ...rest] = full.trim().split(/\s+/);
  return rest.length ? { firstName: first, lastName: rest.join(" ") } : { lastName: first || undefined };
}

export type BrevoList = { id: number; name: string; contacts: number };

/** Listes de contacts du compte Brevo (lecture seule), les plus récentes d'abord. */
export async function listBrevoLists(): Promise<{ ok: true; lists: BrevoList[] } | { ok: false; error: string }> {
  const key = env.brevoApiKey();
  if (!key) return { ok: false, error: "BREVO_API_KEY n'est pas posée dans Vercel." };
  const lists: BrevoList[] = [];
  try {
    for (let offset = 0; offset < 500; offset += 50) {
      const res = await fetch(`https://api.brevo.com/v3/contacts/lists?limit=50&offset=${offset}&sort=desc`, {
        headers: { "api-key": key, accept: "application/json" },
        cache: "no-store",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        return { ok: false, error: `Brevo ${res.status} : ${body?.message ?? res.statusText}` };
      }
      const body = (await res.json()) as { lists?: Array<{ id: number; name: string; uniqueSubscribers?: number; totalSubscribers?: number }>; count?: number };
      for (const l of body.lists ?? []) lists.push({ id: l.id, name: l.name, contacts: l.uniqueSubscribers ?? l.totalSubscribers ?? 0 });
      if (lists.length >= (body.count ?? 0) || !(body.lists ?? []).length) break;
    }
    return { ok: true, lists };
  } catch (e) {
    return { ok: false, error: `Brevo injoignable : ${(e as Error).message}` };
  }
}

/**
 * Crée chez Brevo les champs personnalisés qui manquent (texte), pour que les contacts portent les mêmes colonnes que
 * Gyna. Les champs déjà présents ne sont pas touchés ; rien n'est jamais supprimé ni modifié.
 */
export async function ensureBrevoAttributes(names: string[]): Promise<{ ok: true; created: string[] } | { ok: false; error: string }> {
  const key = env.brevoApiKey();
  if (!key) return { ok: false, error: "BREVO_API_KEY n'est pas posée dans Vercel." };
  const headers = { "api-key": key, "content-type": "application/json", accept: "application/json" };
  try {
    const res = await fetch("https://api.brevo.com/v3/contacts/attributes", { headers, cache: "no-store" });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      return { ok: false, error: `Brevo ${res.status} : ${body?.message ?? res.statusText}` };
    }
    const have = new Set(((await res.json()) as { attributes?: Array<{ name: string }> }).attributes?.map((a) => a.name.toUpperCase()) ?? []);
    const created: string[] = [];
    for (const name of names.filter((n) => !have.has(n))) {
      const r = await fetch(`https://api.brevo.com/v3/contacts/attributes/normal/${encodeURIComponent(name)}`, { method: "POST", headers, body: JSON.stringify({ type: "text" }) });
      if (r.ok) created.push(name);
      else {
        const body = await r.json().catch(() => null);
        // Un champ créé entre-temps par quelqu'un d'autre n'est pas une erreur.
        if (!/already|exist/i.test(String(body?.message ?? ""))) return { ok: false, error: `Brevo ${r.status} en créant le champ ${name} : ${body?.message ?? r.statusText}` };
      }
    }
    return { ok: true, created };
  } catch (e) {
    return { ok: false, error: `Brevo injoignable : ${(e as Error).message}` };
  }
}

/** Un appel à l'API Brevo ; sur « trop de requêtes » (429), attend le délai indiqué puis réessaie. */
async function brevoCall(key: string, method: "GET" | "POST" | "PUT" | "PATCH", path: string, payload?: unknown): Promise<{ status: number; message: string | null; body?: any }> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`https://api.brevo.com/v3${path}`, {
      method,
      headers: { "api-key": key, "content-type": "application/json", accept: "application/json" },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
    if (res.status === 429 && attempt < 5) {
      const hinted = Number(res.headers.get("retry-after") ?? res.headers.get("x-sib-ratelimit-reset"));
      await new Promise((r) => setTimeout(r, Number.isFinite(hinted) && hinted > 0 ? Math.min(hinted, 10) * 1000 : 1200 * attempt));
      continue;
    }
    if (res.ok) return { status: res.status, message: null, body: await res.json().catch(() => null) };
    const body = await res.json().catch(() => null);
    return { status: res.status, message: body?.message ?? res.statusText };
  }
}

/**
 * Crée ou met à jour un contact dans une liste Brevo (`POST /v3/contacts`, updateEnabled : pas de doublon).
 * Part avec FIRSTNAME, LASTNAME et les champs personnalisés `fields` (les colonnes de Gyna, voir prospect-columns.ts).
 * Si la ligne est déjà partie sans e-mail (`renameFrom`, l'ancien identifiant), c'est ce contact-là qui est mis à jour :
 * il prend son nouvel identifiant lisible, ou son e-mail quand on l'a trouvé depuis, au lieu d'en créer un second.
 */
export async function upsertBrevoContact(listId: number, c: BrevoContact): Promise<{ ok: true } | { ok: false; error: string }> {
  const key = env.brevoApiKey();
  if (!key) return { ok: false, error: "BREVO_API_KEY n'est pas posée dans Vercel." };
  if (!c.email && !c.extId) return { ok: false, error: "Contact sans e-mail ni identifiant." };
  const attributes: Record<string, string> = { ...(c.fields ?? {}) };
  if (c.firstName) attributes.FIRSTNAME = c.firstName;
  if (c.lastName) attributes.LASTNAME = c.lastName;
  try {
    if (c.renameFrom && (c.email || c.extId !== c.renameFrom)) {
      const patch: Record<string, unknown> = { listIds: [listId], attributes: { ...attributes, ...(c.email ? { EMAIL: c.email } : {}) } };
      if (!c.email && c.extId) patch.ext_id = c.extId;
      const r = await brevoCall(key, "PUT", `/contacts/${encodeURIComponent(c.renameFrom)}?identifierType=ext_id`, patch);
      if (r.status >= 200 && r.status < 300) return { ok: true };
      // Introuvable, ou refusé (par exemple l'e-mail existe déjà ailleurs) : on retombe sur la création habituelle.
      if (r.status !== 404 && r.status !== 400) return { ok: false, error: `Brevo ${r.status} : ${r.message}` };
    }
    const r = await brevoCall(key, "POST", "/contacts", { ...(c.email ? { email: c.email } : { ext_id: c.extId }), listIds: [listId], updateEnabled: true, attributes });
    return r.message === null ? { ok: true } : { ok: false, error: `Brevo ${r.status} : ${r.message}` };
  } catch (e) {
    return { ok: false, error: `Brevo injoignable : ${(e as Error).message}` };
  }
}

/** Une entreprise pour le CRM de Brevo (objet « Entreprise », distinct du champ texte ENTREPRISE du contact). */
export type BrevoCompany = { name: string; website?: string; phone?: string };

/**
 * Crée l'entreprise dans le CRM de Brevo (ou la met à jour si on connaît déjà son identifiant), puis la relie au contact,
 * pour que la carte « Entreprises » de la fiche contact soit remplie. Le contact est retrouvé par son e-mail ou son
 * ext_id. Rend l'identifiant Brevo de l'entreprise, à garder pour ne pas la recréer au prochain envoi.
 */
/**
 * Le téléphone au format que Brevo accepte pour une entreprise : chiffres seuls précédés de l'indicatif (+33651893972).
 * Un numéro français écrit 06… devient +336… ; ce qui ne ressemble pas à un numéro n'est pas envoyé.
 */
export function brevoPhone(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  let d = raw.replace(/[^\d+]/g, "");
  if (d.startsWith("00")) d = "+" + d.slice(2);
  else if (/^0\d{9}$/.test(d)) d = "+33" + d.slice(1);
  return /^\+\d{8,15}$/.test(d) ? d : undefined;
}

export async function upsertAndLinkBrevoCompany(
  company: BrevoCompany,
  contact: { email?: string; extId?: string },
  knownId?: string | null,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const key = env.brevoApiKey();
  if (!key) return { ok: false, error: "BREVO_API_KEY n'est pas posée dans Vercel." };
  const domain = (company.website ?? "").replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0] || undefined;
  const attributes: Record<string, string> = {};
  if (domain) attributes.domain = domain;
  const phone = brevoPhone(company.phone);
  if (phone) attributes.phone_number = phone;
  // Un numéro que Brevo refuse ne doit pas empêcher de créer l'entreprise : on réessaie sans lui.
  const send = async (method: "PATCH" | "POST", path: string) => {
    let r = await brevoCall(key, method, path, { name: company.name, attributes });
    if (r.status === 400 && attributes.phone_number && /phone/i.test(r.message ?? "")) {
      delete attributes.phone_number;
      r = await brevoCall(key, method, path, { name: company.name, attributes });
    }
    return r;
  };
  try {
    let id = knownId ?? null;
    if (id) {
      const r = await send("PATCH", `/companies/${encodeURIComponent(id)}`);
      // Supprimée entre-temps chez Brevo : on la recrée.
      if (r.status === 404) id = null;
      else if (r.message !== null) return { ok: false, error: `Brevo ${r.status} : ${r.message}` };
    }
    if (!id) {
      const r = await send("POST", "/companies");
      if (r.message !== null || !r.body?.id) return { ok: false, error: `Brevo ${r.status} en créant l'entreprise : ${r.message ?? "pas d'identifiant rendu"}` };
      id = String(r.body.id);
    }
    const who = contact.email ? `/contacts/${encodeURIComponent(contact.email)}` : `/contacts/${encodeURIComponent(contact.extId ?? "")}?identifierType=ext_id`;
    const found = await brevoCall(key, "GET", who);
    const contactId = Number(found.body?.id);
    if (found.message !== null || !Number.isFinite(contactId)) return { ok: false, error: `Brevo ${found.status} : contact introuvable pour le relier (${found.message ?? "sans identifiant"})` };
    const link = await brevoCall(key, "PATCH", `/companies/link-unlink/${encodeURIComponent(id)}`, { linkContactIds: [contactId] });
    if (link.message !== null) return { ok: false, error: `Brevo ${link.status} en reliant l'entreprise au contact : ${link.message}` };
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: `Brevo injoignable : ${(e as Error).message}` };
  }
}
