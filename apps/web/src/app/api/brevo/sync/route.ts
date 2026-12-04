import { NextResponse } from "next/server";
import { getSession } from "@/lib/supabase/server";
import { ensureBrevoAttributes, isEmail, splitName, upsertAndLinkBrevoCompany, upsertBrevoContact, type BrevoCompany, type BrevoContact } from "@/lib/brevo";
import { BREVO_ATTRIBUTE_NAMES, COMPANY_COLUMNS, PERSON_COLUMNS, companyValues, personValues, type Column, type ColumnValues } from "@/lib/prospect-columns";
import { companiesQuery, FILTER_KEYS, includesCompanies, includesPeople, listMemberIds, prospectsQuery, PROSPECTS_EXPORT_LIMIT, type ProspectFilters } from "@/lib/prospects-query";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Contacts envoyés par appel : Brevo limite le rythme, le navigateur enchaîne les appels (curseur) jusqu'à la fin. */
const MAX_PER_CALL = 60;
const PARALLEL = 3;

/** Les champs Brevo d'une ligne : les mêmes colonnes que l'export CSV, vides omises, longueur bornée par prudence. */
function brevoFields(v: ColumnValues, columns: Column[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of columns) {
    const value = (v[c.key] ?? "").trim();
    if (c.brevo && value) out[c.brevo] = value.length > 500 ? `${value.slice(0, 497)}…` : value;
  }
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Envoie dans une liste Brevo les prospects ou entreprises cochés sur la page Prospects (`ids`), ou à défaut ceux des
 * filtres, avec ou sans e-mail, sauf ceux déjà dans cette liste. Une venture doit être choisie.
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session || session.campaignViewer) return NextResponse.json({ error: "Non autorisé" }, { status: session ? 403 : 401 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const sp = Object.fromEntries(FILTER_KEYS.map((k) => [k, typeof body?.[k] === "string" && body[k] ? body[k] : undefined])) as ProspectFilters;
  if (!sp.venture) return NextResponse.json({ error: "Choisissez une venture : chacune a ses listes Brevo." }, { status: 400 });

  const db = session.supabase;
  const { data: venture } = await db.from("ventures").select("id, name, brevo_list_id").eq("slug", sp.venture).maybeSingle();
  if (!venture) return NextResponse.json({ error: "Venture introuvable." }, { status: 404 });
  // La liste se choisit à l'envoi ; à défaut, celle réglée sur la page de la venture.
  const chosen = String(body?.brevoListId ?? "").trim();
  const listId = /^\d+$/.test(chosen) ? Number(chosen) : venture.brevo_list_id ? Number(venture.brevo_list_id) : null;
  if (!listId) return NextResponse.json({ error: "Choisissez la liste Brevo où envoyer." }, { status: 400 });

  // Les lignes cochées (ids) si l'associé en a coché, sinon toutes celles des filtres.
  const ids = Array.isArray(body?.ids) ? (body.ids as unknown[]).filter((x): x is string => typeof x === "string" && UUID.test(x)).slice(0, 500) : [];
  let peopleRows: any[] = [];
  let placeRows: any[] = [];
  if (ids.length) {
    if (body?.kind === "entreprises") {
      const r = await db.from("companies").select("id, name, category, brevo_ext_id, brevo_company_id, address, city, postal_code, phone, website, rating, reviews_count, maps_url, linen_potential, linen_reason, email, email_source, created_at, brevo_synced_at, brevo_synced_list_id, ventures!inner(slug, name)").in("id", ids).eq("ventures.slug", sp.venture);
      if (r.error) return NextResponse.json({ error: r.error.message }, { status: 500 });
      placeRows = r.data ?? [];
    } else {
      const r = await db.from("prospect_ventures").select("id, brevo_ext_id, status, fit, fit_reason, heat, heat_reason, discarded_reason, created_at, brevo_synced_at, brevo_synced_list_id, ventures!inner(slug, name), prospects!inner(full_name, email, linkedin_url, headline, location)").in("id", ids).eq("ventures.slug", sp.venture);
      if (r.error) return NextResponse.json({ error: r.error.message }, { status: 500 });
      peopleRows = r.data ?? [];
    }
  } else {
    const wantCompanies = sp.kind === "entreprises";
    const onlyIds = await listMemberIds(db, sp.list, wantCompanies ? "entreprises" : "personnes");
    const people = includesPeople(sp) ? await prospectsQuery(db, sp, PROSPECTS_EXPORT_LIMIT, onlyIds) : { data: [], error: null };
    if (people.error) return NextResponse.json({ error: people.error.message }, { status: 500 });
    const places = (wantCompanies || !onlyIds) && includesCompanies(sp) ? await companiesQuery(db, sp, PROSPECTS_EXPORT_LIMIT, wantCompanies ? onlyIds : null) : null;
    if (places?.error) return NextResponse.json({ error: places.error.message }, { status: 500 });
    peopleRows = (people.data ?? []) as any[];
    placeRows = (places?.data ?? []) as any[];
  }

  // Sans e-mail, le contact part quand même : Brevo l'identifie alors par un identifiant interne.
  type Job = { table: "prospect_ventures" | "companies"; id: string; contact: BrevoContact; noEmail: boolean; company?: BrevoCompany; companyId?: string | null };
  // Identifiant lisible d'un contact sans e-mail : c'est ce que Brevo affiche dans sa colonne « Contact ».
  const readableId = (name: string, id: string) => `${name.replace(/\s+/g, " ").trim().slice(0, 60) || "Sans nom"} · ${id.slice(0, 8)}`;
  const jobs: Job[] = [];
  let already = 0;
  // Par défaut, les lignes déjà dans la liste sont mises à jour aussi : c'est ce qui leur apporte les nouvelles colonnes.
  const refresh = body?.refresh !== false;
  for (const r of peopleRows) {
    const email = String(r.prospects.email ?? "").trim();
    if (!refresh && r.brevo_synced_at && Number(r.brevo_synced_list_id) === listId) already++;
    else jobs.push({ table: "prospect_ventures", id: r.id, noEmail: !isEmail(email), contact: { ...(isEmail(email) ? { email } : { extId: readableId(r.prospects.full_name, r.id) }), ...(r.brevo_ext_id ? { renameFrom: r.brevo_ext_id } : {}), ...splitName(r.prospects.full_name), fields: brevoFields(personValues(r), PERSON_COLUMNS) } });
  }
  for (const c of placeRows) {
    const email = String(c.email ?? "").trim();
    if (!refresh && c.brevo_synced_at && Number(c.brevo_synced_list_id) === listId) already++;
    else jobs.push({ table: "companies", id: c.id, noEmail: !isEmail(email), contact: { ...(isEmail(email) ? { email } : { extId: readableId(c.name, c.id) }), ...(c.brevo_ext_id ? { renameFrom: c.brevo_ext_id } : {}), lastName: c.name, fields: brevoFields(companyValues(c), COMPANY_COLUMNS) }, company: { name: c.name, website: c.website ?? undefined, phone: c.phone ?? undefined }, companyId: c.brevo_company_id ?? null });
  }

  // Un ordre stable, pour reprendre après le dernier contact traité (curseur) ; au plus MAX_PER_CALL par appel.
  const keyOf = (j: Job) => `${j.table}:${j.id}`;
  jobs.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
  const after = typeof body?.cursor === "string" ? body.cursor : "";
  const pending = after ? jobs.filter((j) => keyOf(j) > after) : jobs;
  const batch = pending.slice(0, MAX_PER_CALL);
  let remaining = pending.length - batch.length;

  // Les colonnes de Gyna deviennent des champs chez Brevo (créés une fois, rien d'existant n'est touché).
  if (batch.length && !after) {
    const attrs = await ensureBrevoAttributes(BREVO_ATTRIBUTE_NAMES);
    if (!attrs.ok) return NextResponse.json({ error: attrs.error }, { status: 502 });
  }

  let sent = 0;
  let sentWithoutEmail = 0;
  let linked = 0;
  const companyErrors: string[] = [];
  const errors: string[] = [];
  const now = new Date().toISOString();
  for (let i = 0; i < batch.length; i += PARALLEL) {
    await Promise.all(
      batch.slice(i, i + PARALLEL).map(async (j) => {
        const res = await upsertBrevoContact(listId, j.contact);
        if (!res.ok) {
          errors.push(res.error);
          return;
        }
        sent++;
        if (j.noEmail) sentWithoutEmail++;
        const update: Record<string, unknown> = { brevo_synced_at: now, brevo_synced_list_id: listId, brevo_ext_id: j.contact.email ? null : j.contact.extId ?? null };
        // Une entreprise devient aussi un objet « Entreprise » du CRM de Brevo, relié au contact (carte « Entreprises »
        // de la fiche). Un échec ici n'annule pas l'envoi du contact : il est compté à part.
        if (j.company) {
          const co = await upsertAndLinkBrevoCompany(j.company, { email: j.contact.email, extId: j.contact.extId }, j.companyId);
          if (co.ok) {
            linked++;
            update.brevo_company_id = co.id;
          } else companyErrors.push(co.error);
        }
        await db.from(j.table).update(update).eq("id", j.id);
      }),
    );
    // Sans clé ou clé refusée, inutile d'insister sur les lots suivants.
    if (errors.length && sent === 0) {
      remaining = 0;
      break;
    }
  }

  const s = (n: number) => (n > 1 ? "s" : "");
  await db.from("actions").insert({
    org_id: session.orgId,
    agent: "associe",
    tool: "brevo_sync",
    input: { venture: sp.venture, list_id: listId, selection: ids.length || null },
    result_summary: `Brevo (${venture.name}, liste ${listId}) : ${sent} contact${s(sent)} envoyé${s(sent)} (dont ${sentWithoutEmail} sans e-mail), ${already} déjà dans cette liste${errors.length ? `, ${errors.length} refusé${s(errors.length)}` : ""}${linked ? `, ${linked} entreprise${s(linked)} reliée${s(linked)}` : ""}${companyErrors.length ? `, ${companyErrors.length} entreprise${s(companyErrors.length)} non reliée${s(companyErrors.length)} (${companyErrors[0]})` : ""}.`,
  });
  return NextResponse.json({ sent, sentWithoutEmail, already, failed: errors.length, error: errors[0] ?? null, linked, companyFailed: companyErrors.length, companyError: companyErrors[0] ?? null, remaining, cursor: batch.length ? keyOf(batch[batch.length - 1]!) : after });
}
