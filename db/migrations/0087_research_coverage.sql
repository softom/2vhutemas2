alter table app.parameter_set_research_tasks
  add column n_epoch integer not null default 2 check (n_epoch > 0),
  add column n_style integer not null default 3 check (n_style > 0),
  add column m_method_sources integer not null default 3 check (m_method_sources > 0),
  add column m_method_concepts integer not null default 2 check (m_method_concepts > 0),
  add column m_trait_sources integer not null default 4 check (m_trait_sources > 0),
  add column m_trait_concepts integer not null default 3 check (m_trait_concepts > 0);
