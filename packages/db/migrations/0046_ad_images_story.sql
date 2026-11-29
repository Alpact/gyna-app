-- Format 9:16 pour les stories et les reels.
alter table ad_images drop constraint if exists ad_images_aspect_check;
alter table ad_images add constraint ad_images_aspect_check check (aspect in ('square', 'portrait', 'story', 'landscape'));
