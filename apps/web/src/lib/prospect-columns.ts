import { FIT_LABEL, HEAT_LABEL, STATUS_LABEL } from "@gyna/schemas";
import { LINEN_LABEL } from "./prospects-query";

/**
 * Les colonnes d'un prospect ou d'une entreprise : l'export CSV et Brevo reçoivent exactement les mêmes, dans le même
 * ordre, et la page Prospects montre les mêmes informations. Le nom du champ personnalisé chez Brevo est dans `brevo`
 * (vide : l'information part déjà autrement, avec l'adresse e-mail ou FIRSTNAME / LASTNAME).
 *
 * Une entreprise (cible établissement) et une personne n'ont pas les mêmes informations : chacune a donc ses colonnes,
 * une information par colonne (adresse, code postal et ville séparés, téléphone, type d'établissement…), pour pouvoir
 * filtrer et trier dans Brevo comme dans un tableur.
 */
export type Column = { key: string; label: string; brevo: string | null };

export const PERSON_COLUMNS: Column[] = [
  { key: "nom", label: "Nom", brevo: null },
  { key: "email", label: "E-mail", brevo: null },
  { key: "linkedin", label: "Lien LinkedIn", brevo: "LINKEDIN" },
  { key: "titre", label: "Titre", brevo: "TITRE" },
  { key: "lieu", label: "Lieu", brevo: "LIEU" },
  { key: "venture", label: "Venture", brevo: "VENTURE" },
  { key: "adequation", label: "Adéquation", brevo: "ADEQUATION" },
  { key: "raison_tri", label: "Raison du tri", brevo: "RAISON_DU_TRI" },
  { key: "chaleur", label: "Chaleur", brevo: "CHALEUR" },
  { key: "raison_chaleur", label: "Raison de la chaleur", brevo: "RAISON_DE_LA_CHALEUR" },
  { key: "statut", label: "Statut", brevo: "STATUT" },
  { key: "trouve_le", label: "Trouvé le", brevo: "TROUVE_LE" },
];

export const COMPANY_COLUMNS: Column[] = [
  { key: "entreprise", label: "Entreprise", brevo: "ENTREPRISE" },
  { key: "email", label: "E-mail", brevo: null },
  { key: "maps", label: "Google Maps", brevo: "GOOGLE_MAPS" },
  { key: "type", label: "Type d'établissement", brevo: "TYPE_ETABLISSEMENT" },
  { key: "telephone", label: "Téléphone", brevo: "TELEPHONE" },
  { key: "site", label: "Site web", brevo: "SITE_WEB" },
  { key: "adresse", label: "Adresse", brevo: "ADRESSE" },
  { key: "code_postal", label: "Code postal", brevo: "CODE_POSTAL" },
  { key: "ville", label: "Ville", brevo: "VILLE" },
  { key: "note", label: "Note Google", brevo: "NOTE_GOOGLE" },
  { key: "venture", label: "Venture", brevo: "VENTURE" },
  { key: "potentiel", label: "Potentiel", brevo: "POTENTIEL" },
  { key: "raison_potentiel", label: "Raison du potentiel", brevo: "RAISON_DU_POTENTIEL" },
  { key: "statut", label: "Statut", brevo: "STATUT" },
  { key: "source_email", label: "Source de l'e-mail", brevo: "SOURCE_EMAIL" },
  { key: "trouve_le", label: "Trouvé le", brevo: "TROUVE_LE" },
];

export type ColumnValues = Record<string, string>;

/** Champs personnalisés à créer chez Brevo, un par colonne qui n'a pas déjà son champ (sans doublon). */
export const BREVO_ATTRIBUTE_NAMES: string[] = [...new Set([...PERSON_COLUMNS, ...COMPANY_COLUMNS].flatMap((c) => (c.brevo ? [c.brevo] : [])))];

const day = (d: string) => new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris" }).format(new Date(d));
const text = (v: unknown) => (v == null ? "" : String(v).trim());

/** Valeurs d'une ligne de la page Prospects (personne), telles que dans l'export CSV et dans Brevo. */
export function personValues(r: any): ColumnValues {
  return {
    nom: text(r.prospects.full_name),
    email: text(r.prospects.email),
    linkedin: text(r.prospects.linkedin_url),
    titre: text(r.prospects.headline),
    lieu: text(r.prospects.location),
    venture: text(r.ventures.name),
    adequation: r.fit ? (FIT_LABEL as Record<string, string>)[r.fit] ?? r.fit : r.status === "discarded" ? "Écarté" : "Non trié",
    raison_tri: text(r.fit_reason ?? r.discarded_reason),
    chaleur: r.heat ? (HEAT_LABEL as Record<string, string>)[r.heat] ?? r.heat : "",
    raison_chaleur: text(r.heat_reason),
    statut: (STATUS_LABEL as Record<string, string>)[r.status] ?? text(r.status),
    trouve_le: day(r.created_at),
  };
}

/**
 * La rue seule : l'adresse de Google Maps se termine par « code postal ville, France », déjà donnés dans leurs propres
 * colonnes, qu'il serait absurde de répéter dans celle-ci.
 */
export function streetOf(address: unknown, postalCode: unknown, city: unknown): string {
  let a = text(address).replace(/,?\s*France\s*$/i, "");
  const cp = text(postalCode);
  const ville = text(city);
  const tail = [cp, ville].filter(Boolean).join(" ");
  if (tail && a.toLowerCase().endsWith(tail.toLowerCase())) a = a.slice(0, a.length - tail.length);
  return a.replace(/[,\s]+$/, "").trim();
}

/** Valeurs d'une entreprise, telles que dans l'export CSV, dans Brevo et sur la page Prospects. */
export function companyValues(c: any): ColumnValues {
  return {
    entreprise: text(c.name),
    email: text(c.email),
    maps: text(c.maps_url),
    type: text(c.category),
    telephone: text(c.phone),
    site: text(c.website),
    adresse: streetOf(c.address, c.postal_code, c.city),
    code_postal: text(c.postal_code),
    ville: text(c.city),
    note: c.rating != null ? `${String(c.rating).replace(".", ",")}/5${c.reviews_count ? ` (${c.reviews_count} avis)` : ""}` : "",
    venture: text(c.ventures.name),
    potentiel: c.linen_potential ? LINEN_LABEL[c.linen_potential] ?? c.linen_potential : "Non jugée",
    raison_potentiel: text(c.linen_reason),
    statut: c.linen_potential === "ecarte" ? "Écartée" : "Nouveau",
    source_email: text(c.email_source),
    trouve_le: day(c.created_at),
  };
}
