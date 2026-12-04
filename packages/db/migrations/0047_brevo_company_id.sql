-- Identifiant de l'entreprise créée dans le CRM de Brevo (objet « Entreprise », relié au contact) : évite les doublons d'un envoi à l'autre.
alter table companies add column if not exists brevo_company_id text;
