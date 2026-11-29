-- Run in the newly initialized acceptance cluster before pg_restore.
-- The application dump references these roles in row-level security policies.
-- This copy uses no production login credentials.
\set ON_ERROR_STOP on
create role app_api nologin;
create role anon nologin inherit nobypassrls;
create role authenticated nologin inherit nobypassrls;
create role service_role nologin inherit bypassrls;
