create table app.yandex_attempts (
 id uuid primary key default gen_random_uuid(), started_at timestamptz not null default clock_timestamp(),
 purpose text not null check(purpose in ('style','dossier','signal')), subject_uid text not null,
 fingerprint text not null, previous_id uuid references app.yandex_attempts(id),
 status text not null default 'sent' check(status in ('sent','ok','timeout','error')),
 duration_ms integer, result_count integer, tariff_kopecks integer not null check(tariff_kopecks>0),
 billed_kopecks numeric check(billed_kopecks>=0), documents jsonb
);
create index on app.yandex_attempts(started_at);
create index on app.yandex_attempts(purpose,subject_uid,fingerprint,started_at desc);
grant select,insert,update(status,duration_ms,result_count,documents) on app.yandex_attempts to app_api;
