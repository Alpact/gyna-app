import type { SupabaseClient } from "@supabase/supabase-js";
import { FIT, HEAT, PROSPECT_STATUS } from "@gyna/schemas";

/** Filtres de la page Prospects, repris tels quels par l'export CSV et l'envoi dans Brevo. */
export type ProspectFilters = {
  venture?: string; heat?: string; status?: string; fit?: string; q?: string; from?: string; to?: string;
  /** Personnes (profils LinkedIn) ou entreprises (établissements autour d'un lieu). */
  kind?: string;
  /** Étape du parcours, voir PERSON_STAGES et COMPANY_STAGES. */
  stage?: string;
  /** Mission qui a trouvé le prospect. */
  source?: string;
  /** Liste de prospects (classement propre à une demande). */
  list?: string;
};

/** Clés de filtre lues dans l'adresse ou le corps d'une requête. */
export const FILTER_KEYS = ["venture", "heat", "status", "fit", "q", "from", "to", "kind", "stage", "source", "list"] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parcours d'une personne, dans l'ordre du travail ; « Tous » laisse de côté les écartés. */
export const PERSON_STAGES = [
  { key: "", label: "Tous" },
  { key: "a_trier", label: "À trier" },
  { key: "tries", label: "Triés" },
  { key: "qualifies", label: "Qualifiés" },
  { key: "contactes", label: "Contactés" },
  { key: "repondu", label: "Ont répondu" },
  { key: "inscrits", label: "Pré-inscrits" },
  { key: "ecartes", label: "Écartés" },
] as const;

/** Étapes d'une entreprise : le potentiel se juge, puis on cherche l'e-mail et on contacte. */
export const COMPANY_STAGES = [
  { key: "", label: "Toutes" },
  { key: "a_juger", label: "À juger" },
  { key: "fort", label: "Potentiel fort" },
  { key: "possible", label: "Possible" },
  { key: "faible", label: "Faible" },
  { key: "ecartees", label: "Écartées" },
] as const;

export const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const PROSPECTS_PAGE_LIMIT = 300;
export const PROSPECTS_EXPORT_LIMIT = 5000;

/** Minuit à Paris du jour donné (AAAA-MM-JJ), pour filtrer sur des journées telles que les associés les vivent. */
export function parisMidnight(day: string): Date {
  const utc = new Date(`${day}T00:00:00Z`);
  const shift = new Date(utc.toLocaleString("en-US", { timeZone: "Europe/Paris" })).getTime() - new Date(utc.toLocaleString("en-US", { timeZone: "UTC" })).getTime();
  return new Date(utc.getTime() - shift);
}

/** Bornes de dates valides parmi les filtres (chaîne vide sinon). */
export function dayRange(sp: ProspectFilters) {
  return { from: sp.from && DAY.test(sp.from) ? sp.from : "", to: sp.to && DAY.test(sp.to) ? sp.to : "" };
}

// Les requêtes de Supabase ont des types génériques lourds : les étapes s'appliquent sur n'importe quel constructeur.
type Builder = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Condition de chaque étape d'une personne (colonnes de prospect_ventures). */
const PERSON_STAGE_FILTER: Record<string, (q: Builder) => Builder> = {
  a_trier: (q) => q.eq("status", "to_review").is("fit", null),
  tries: (q) => q.eq("status", "to_review").not("fit", "is", null),
  qualifies: (q) => q.eq("status", "qualified"),
  contactes: (q) => q.eq("status", "contacted"),
  repondu: (q) => q.eq("status", "replied"),
  inscrits: (q) => q.eq("status", "enrolled"),
  ecartes: (q) => q.eq("status", "discarded"),
};

/** Condition de chaque étape d'une entreprise (colonne linen_potential). */
const COMPANY_STAGE_FILTER: Record<string, (q: Builder) => Builder> = {
  a_juger: (q) => q.is("linen_potential", null),
  fort: (q) => q.eq("linen_potential", "fort"),
  possible: (q) => q.eq("linen_potential", "possible"),
  faible: (q) => q.eq("linen_potential", "faible"),
  ecartees: (q) => q.eq("linen_potential", "ecarte"),
};

/**
 * Nombre de lignes de chaque onglet d'étape, pour une venture (et une mission source, si elle est choisie).
 * « Tous » compte tout sauf les écartés, comme la liste par défaut.
 */
export async function countStages(db: SupabaseClient, kind: "personnes" | "entreprises", ventureId: string, source?: string, onlyIds?: string[] | null): Promise<Record<string, number>> {
  const table = kind === "personnes" ? "prospect_ventures" : "companies";
  const filters = kind === "personnes" ? PERSON_STAGE_FILTER : COMPANY_STAGE_FILTER;
  const base = () => {
    let q: Builder = db.from(table).select("id", { count: "exact", head: true }).eq("venture_id", ventureId);
    if (source && UUID.test(source)) q = q.eq("mission_id", source);
    if (onlyIds) q = q.in("id", onlyIds.length ? onlyIds : ["00000000-0000-0000-0000-000000000000"]);
    return q;
  };
  const all = kind === "personnes" ? base().neq("status", "discarded") : base().or("linen_potential.is.null,linen_potential.neq.ecarte");
  const keys = Object.keys(filters);
  const res = await Promise.all([all, ...keys.map((k) => filters[k]!(base()))]);
  const out: Record<string, number> = { "": res[0].count ?? 0 };
  keys.forEach((k, i) => { out[k] = res[i + 1].count ?? 0; });
  return out;
}

/**
 * Identifiants des membres d'une liste (prospect_ventures pour les personnes, companies pour les entreprises),
 * ou null si aucune liste n'est choisie.
 */
export async function listMemberIds(db: SupabaseClient, listId?: string, kind: "personnes" | "entreprises" = "personnes"): Promise<string[] | null> {
  if (!listId || !UUID.test(listId)) return null;
  const col = kind === "entreprises" ? "company_id" : "prospect_venture_id";
  const { data } = await db.from("prospect_list_members").select(col).eq("list_id", listId).not(col, "is", null).limit(5000);
  return ((data ?? []) as unknown as Array<Record<string, string>>).map((r) => r[col]!);
}

/** Requête des prospects avec les filtres de la page ; l'appelant choisit la limite. */
export function prospectsQuery(db: SupabaseClient, sp: ProspectFilters, limit: number, onlyIds?: string[] | null) {
  let q = db
    .from("prospect_ventures")
    .select("id, status, heat, heat_reason, fit, fit_reason, discarded_reason, brevo_synced_at, brevo_synced_list_id, brevo_ext_id, mission_id, created_at, updated_at, ventures!inner(slug, name), prospects!inner(id, full_name, headline, location, linkedin_url, email, photo_url, accounts(name, domain, logo_url))")
    .order("updated_at", { ascending: false })
    .limit(limit);
  if (sp.venture) q = q.eq("ventures.slug", sp.venture);
  if (sp.heat && (HEAT as readonly string[]).includes(sp.heat)) q = q.eq("heat", sp.heat);
  if (sp.fit === "none") q = q.is("fit", null);
  else if (sp.fit && (FIT as readonly string[]).includes(sp.fit)) q = q.eq("fit", sp.fit);
  if (sp.source && UUID.test(sp.source)) q = q.eq("mission_id", sp.source);
  // Une liste choisie : seulement ses membres (le classement de la liste est lu à part, il ne change pas la note du brief).
  if (onlyIds) q = q.in("id", onlyIds.length ? onlyIds : ["00000000-0000-0000-0000-000000000000"]);
  // L'étape du parcours remplace le filtre de statut quand elle est donnée.
  if (sp.stage && sp.stage in PERSON_STAGE_FILTER) q = PERSON_STAGE_FILTER[sp.stage]!(q);
  else if (sp.status === "all") {
    // Écartés compris, pour un export complet d'un tri.
  } else if (sp.status && (PROSPECT_STATUS as readonly string[]).includes(sp.status)) q = q.eq("status", sp.status);
  else q = q.neq("status", "discarded");
  if (sp.q) q = q.ilike("prospects.full_name", `%${sp.q.replace(/[%_]/g, "")}%`);
  const { from, to } = dayRange(sp);
  if (from) q = q.gte("created_at", parisMidnight(from).toISOString());
  if (to) q = q.lt("created_at", new Date(parisMidnight(to).getTime() + 86_400_000).toISOString());
  return q;
}

/**
 * Logo d'un site à partir de son nom de domaine, par le service d'icônes de Google (gratuit, sans clé ; il ne reçoit
 * que le domaine, public). null sans site exploitable : l'app affiche alors une initiale.
 */
export function siteLogoUrl(website?: string | null): string | null {
  const raw = website?.trim();
  if (!raw) return null;
  try {
    const host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./, "");
    if (!host.includes(".") || /^[\d.]+$/.test(host)) return null;
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`;
  } catch {
    return null;
  }
}

export const LINEN_LABEL: Record<string, string> = { fort: "Potentiel fort", possible: "Potentiel possible", faible: "Potentiel faible", ecarte: "Écartée" };
const linenOrder: Record<string, number> = { fort: 0, possible: 1, faible: 2, ecarte: 3 };

/**
 * Entreprises trouvées autour d'un lieu (ventures dont la cible est un établissement), avec les filtres de la page
 * qui ont un sens pour elles : venture, nom, dates, et statut (« écartée » = potentiel écarté). Adéquation et chaleur
 * ne s'appliquent qu'aux personnes : si l'un de ces filtres est posé, aucune entreprise n'est renvoyée.
 * La RLS décide de ce que chacun voit (les invités de suivi des campagnes n'y ont pas accès).
 */
export function companiesQuery(db: SupabaseClient, sp: ProspectFilters, limit: number, onlyIds?: string[] | null) {
  let q = db
    .from("companies")
    .select("id, name, category, address, city, postal_code, phone, website, rating, reviews_count, maps_url, linen_potential, linen_reason, email, email_source, brevo_synced_at, brevo_synced_list_id, brevo_ext_id, brevo_company_id, mission_id, created_at, ventures!inner(slug, name)")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (sp.venture) q = q.eq("ventures.slug", sp.venture);
  if (sp.source && UUID.test(sp.source)) q = q.eq("mission_id", sp.source);
  // Une liste choisie : seulement ses entreprises.
  if (onlyIds) q = q.in("id", onlyIds.length ? onlyIds : ["00000000-0000-0000-0000-000000000000"]);
  if (sp.stage && sp.stage in COMPANY_STAGE_FILTER) q = COMPANY_STAGE_FILTER[sp.stage]!(q);
  else if (sp.status === "all") {
    // Écartées comprises.
  } else if (sp.status === "discarded") q = q.eq("linen_potential", "ecarte");
  else q = q.or("linen_potential.is.null,linen_potential.neq.ecarte");
  if (sp.q) q = q.ilike("name", `%${sp.q.replace(/[%_,()]/g, "")}%`);
  const { from, to } = dayRange(sp);
  if (from) q = q.gte("created_at", parisMidnight(from).toISOString());
  if (to) q = q.lt("created_at", new Date(parisMidnight(to).getTime() + 86_400_000).toISOString());
  return q;
}

/** Les personnes sont exclues quand on regarde l'onglet Entreprises. */
export function includesPeople(sp: ProspectFilters): boolean {
  return sp.kind !== "entreprises";
}

/** Les filtres d'adéquation, de chaleur ou un statut propre aux personnes excluent les entreprises. */
export function includesCompanies(sp: ProspectFilters): boolean {
  if (sp.kind === "personnes") return false;
  if (sp.kind === "entreprises") return true;
  if (sp.fit || sp.heat) return false;
  return !sp.status || sp.status === "all" || sp.status === "discarded";
}

/** Le plus prometteur d'abord (fort, possible, faible, non jugé, écarté), puis la mieux notée. */
export function sortCompanies<T extends { linen_potential: string | null; rating: number | null }>(rows: T[]): T[] {
  const rank = (p: string | null) => (p ? linenOrder[p] ?? 3 : 2.5);
  return rows.slice().sort((a, b) => rank(a.linen_potential) - rank(b.linen_potential) || (b.rating ?? 0) - (a.rating ?? 0));
}

const heatOrder: Record<string, number> = { hot: 0, warm: 1, cold: 2 };
const fitOrder: Record<string, number> = { A: 0, B: 1, C: 2 };

/** Les mieux placés d'abord : adéquation (A, B, C, non trié), puis chaleur. */
export function sortProspects<T extends { fit: string | null; heat: string | null }>(rows: T[]): T[] {
  return rows.slice().sort((a, b) => (fitOrder[a.fit ?? ""] ?? 3) - (fitOrder[b.fit ?? ""] ?? 3) || (heatOrder[a.heat ?? ""] ?? 3) - (heatOrder[b.heat ?? ""] ?? 3));
}
