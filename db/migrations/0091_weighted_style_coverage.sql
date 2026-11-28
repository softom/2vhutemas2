alter table app.parameter_set_research_tasks
  alter column n_epoch type double precision, alter column n_epoch set default 2,
  alter column n_style type double precision, alter column n_style set default 2,
  alter column m_method_sources type double precision, alter column m_method_sources set default 2.5,
  alter column m_trait_sources type double precision, alter column m_trait_sources set default 3;
update app.parameter_set_research_tasks t set n_style=2,m_method_sources=2.5,m_trait_sources=3 from app.parameter_sets s where s.id=t.set_id and s.code='style_solutions';
