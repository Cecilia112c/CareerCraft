CREATE TABLE IF NOT EXISTS artifact (
	id VARCHAR NOT NULL, 
	user_id INTEGER NOT NULL, 
	kind VARCHAR NOT NULL, 
	version INTEGER NOT NULL, 
	subject JSON, 
	produced_by JSON, 
	inputs JSON, 
	sources JSON, 
	status VARCHAR NOT NULL, 
	content_hash VARCHAR NOT NULL, 
	body JSON, 
	created_at DATETIME NOT NULL, schema_version TEXT NOT NULL DEFAULT '1', 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE TABLE IF NOT EXISTS document (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	filename VARCHAR NOT NULL, 
	path VARCHAR NOT NULL, 
	text TEXT, 
	created_at DATETIME NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE TABLE IF NOT EXISTS evidenceclaim (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	statement TEXT, 
	claim_type VARCHAR NOT NULL, 
	source_chunk_ids JSON, 
	status VARCHAR NOT NULL, 
	level VARCHAR NOT NULL, 
	origin VARCHAR NOT NULL, 
	confidence FLOAT NOT NULL, 
	confirmed_at DATETIME, project_id TEXT NOT NULL DEFAULT '', source_quote TEXT NOT NULL DEFAULT '', 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE TABLE IF NOT EXISTS insightsnapshot (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	kind VARCHAR NOT NULL, 
	"query" JSON, 
	data JSON, 
	created_at DATETIME NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE TABLE IF NOT EXISTS interview (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	job_id INTEGER, 
	title VARCHAR NOT NULL, 
	source_label VARCHAR NOT NULL, 
	resume_text TEXT, 
	gap_report JSON, 
	questions JSON, 
	turns JSON, 
	state JSON, 
	report JSON, 
	status VARCHAR NOT NULL, 
	created_at DATETIME NOT NULL, source_type TEXT NOT NULL DEFAULT '', source_id INTEGER, source_version INTEGER, round INTEGER NOT NULL DEFAULT 1, previous_interview_id INTEGER, mode TEXT NOT NULL DEFAULT 'blind', brief_artifact_id TEXT NOT NULL DEFAULT '', 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE TABLE IF NOT EXISTS job (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	source_url VARCHAR NOT NULL, 
	title VARCHAR NOT NULL, 
	company VARCHAR NOT NULL, 
	city VARCHAR NOT NULL, 
	salary VARCHAR NOT NULL, 
	published_text VARCHAR NOT NULL, 
	published_at DATE, 
	score INTEGER NOT NULL, 
	data JSON, 
	is_target BOOLEAN NOT NULL, 
	pushed_date DATE, 
	created_at DATETIME NOT NULL, site TEXT NOT NULL DEFAULT '', origin TEXT NOT NULL DEFAULT 'legacy', detail_level TEXT NOT NULL DEFAULT 'summary', status TEXT NOT NULL DEFAULT 'saved', status_history JSON NOT NULL DEFAULT '[]', notes TEXT NOT NULL DEFAULT '', updated_at DATETIME, brief_artifact_id TEXT NOT NULL DEFAULT '', raw_sha256 TEXT NOT NULL DEFAULT '', 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(chunk_id UNINDEXED, user_id UNINDEXED, text, tokenize='trigram');
CREATE TABLE IF NOT EXISTS knowledgechunk (
	id INTEGER NOT NULL, 
	source_id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	ord INTEGER NOT NULL, 
	text TEXT, 
	meta JSON, 
	PRIMARY KEY (id), 
	FOREIGN KEY(source_id) REFERENCES knowledgesource (id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE TABLE IF NOT EXISTS knowledgesource (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	kind VARCHAR NOT NULL, 
	title VARCHAR NOT NULL, 
	filename VARCHAR NOT NULL, 
	path VARCHAR NOT NULL, 
	size INTEGER NOT NULL, 
	sha256 VARCHAR NOT NULL, 
	status VARCHAR NOT NULL, 
	meta JSON, 
	created_at DATETIME NOT NULL, error TEXT NOT NULL DEFAULT '', linked_project_ids JSON NOT NULL DEFAULT '[]', 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE TABLE IF NOT EXISTS lead (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	url VARCHAR NOT NULL, 
	site VARCHAR NOT NULL, 
	title VARCHAR NOT NULL, 
	snippet VARCHAR NOT NULL, 
	salary VARCHAR NOT NULL, 
	city_guess VARCHAR NOT NULL, 
	date_text VARCHAR NOT NULL, 
	"query" VARCHAR NOT NULL, 
	score INTEGER NOT NULL, 
	status VARCHAR NOT NULL, 
	job_id INTEGER, 
	found_date DATE NOT NULL, 
	created_at DATETIME NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_lead_user_url UNIQUE (user_id, url), 
	FOREIGN KEY(user_id) REFERENCES user (id), 
	FOREIGN KEY(job_id) REFERENCES job (id)
);
CREATE TABLE IF NOT EXISTS materialrequest (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	target JSON, 
	gap_type VARCHAR NOT NULL, 
	question TEXT, 
	priority VARCHAR NOT NULL, 
	origin JSON, 
	status VARCHAR NOT NULL, 
	resolution JSON, 
	created_at DATETIME NOT NULL, 
	updated_at DATETIME NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE TABLE IF NOT EXISTS profile (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	data JSON, 
	updated_at DATETIME NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE TABLE IF NOT EXISTS pushsetting (
	user_id INTEGER NOT NULL, 
	enabled BOOLEAN NOT NULL, 
	titles JSON, 
	cities JSON, 
	push_time VARCHAR NOT NULL, 
	last_push_date DATE, salary_min INTEGER NOT NULL DEFAULT 0, salary_max INTEGER NOT NULL DEFAULT 0, top_n INTEGER NOT NULL DEFAULT 10, sources JSON NOT NULL DEFAULT '["boss","tencent","bytedance","alibaba","huawei","shixiseng"]', 
	PRIMARY KEY (user_id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE TABLE IF NOT EXISTS resume (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	job_id INTEGER, 
	title VARCHAR NOT NULL, 
	current_version INTEGER NOT NULL, 
	created_at DATETIME NOT NULL, 
	updated_at DATETIME NOT NULL, artifact_id TEXT NOT NULL DEFAULT '', 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE TABLE IF NOT EXISTS resumepatchfeedback (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	resume_id INTEGER NOT NULL, 
	patch_id VARCHAR NOT NULL, 
	reason VARCHAR NOT NULL, 
	created_at DATETIME NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id), 
	FOREIGN KEY(resume_id) REFERENCES resume (id)
);
CREATE TABLE IF NOT EXISTS resumeversion (
	id INTEGER NOT NULL, 
	resume_id INTEGER NOT NULL, 
	version INTEGER NOT NULL, 
	data JSON, 
	note VARCHAR NOT NULL, 
	created_at DATETIME NOT NULL, evidence_artifact_id TEXT NOT NULL DEFAULT '', 
	PRIMARY KEY (id), 
	FOREIGN KEY(resume_id) REFERENCES resume (id)
);
CREATE TABLE IF NOT EXISTS task (
	id VARCHAR NOT NULL, 
	user_id INTEGER NOT NULL, 
	kind VARCHAR NOT NULL, 
	status VARCHAR NOT NULL, 
	progress INTEGER NOT NULL, 
	stage VARCHAR NOT NULL, 
	result JSON, 
	error VARCHAR NOT NULL, 
	created_at DATETIME NOT NULL, 
	updated_at DATETIME NOT NULL, 
	PRIMARY KEY (id)
);
CREATE TABLE IF NOT EXISTS todo (
	id INTEGER NOT NULL, 
	user_id INTEGER NOT NULL, 
	job_id INTEGER, 
	title VARCHAR NOT NULL, 
	kind VARCHAR NOT NULL, 
	due_at DATETIME NOT NULL, 
	done BOOLEAN NOT NULL, 
	created_at DATETIME NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id), 
	FOREIGN KEY(job_id) REFERENCES job (id)
);
CREATE TABLE IF NOT EXISTS user (
	id INTEGER NOT NULL, 
	username VARCHAR NOT NULL, 
	password_hash VARCHAR NOT NULL, 
	created_at DATETIME NOT NULL, 
	PRIMARY KEY (id)
);
CREATE TABLE IF NOT EXISTS workflowrun (
	id VARCHAR NOT NULL, 
	user_id INTEGER NOT NULL, 
	kind VARCHAR NOT NULL, 
	subject JSON, 
	status VARCHAR NOT NULL, 
	started_at DATETIME NOT NULL, 
	finished_at DATETIME, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES user (id)
);
CREATE TABLE IF NOT EXISTS workflowstep (
	id VARCHAR NOT NULL, 
	run_id VARCHAR NOT NULL, 
	name VARCHAR NOT NULL, 
	node_type VARCHAR NOT NULL, 
	status VARCHAR NOT NULL, 
	input_summary VARCHAR NOT NULL, 
	output_summary VARCHAR NOT NULL, 
	input_refs JSON, 
	output_refs JSON, 
	agent_run_ids JSON, 
	error VARCHAR NOT NULL, 
	started_at DATETIME, 
	finished_at DATETIME, ordinal INTEGER NOT NULL DEFAULT 0, 
	PRIMARY KEY (id), 
	FOREIGN KEY(run_id) REFERENCES workflowrun (id)
);
CREATE INDEX IF NOT EXISTS ix_artifact_kind ON artifact (kind);
CREATE INDEX IF NOT EXISTS ix_artifact_user_id ON artifact (user_id);
CREATE INDEX IF NOT EXISTS ix_document_user_id ON document (user_id);
CREATE INDEX IF NOT EXISTS ix_evidenceclaim_user_id ON evidenceclaim (user_id);
CREATE INDEX IF NOT EXISTS ix_insightsnapshot_user_id ON insightsnapshot (user_id);
CREATE INDEX IF NOT EXISTS ix_interview_user_id ON interview (user_id);
CREATE INDEX IF NOT EXISTS ix_job_source_url ON job (source_url);
CREATE INDEX IF NOT EXISTS ix_job_user_id ON job (user_id);
CREATE INDEX IF NOT EXISTS ix_knowledgechunk_source_id ON knowledgechunk (source_id);
CREATE INDEX IF NOT EXISTS ix_knowledgechunk_user_id ON knowledgechunk (user_id);
CREATE INDEX IF NOT EXISTS ix_knowledgesource_user_id ON knowledgesource (user_id);
CREATE INDEX IF NOT EXISTS ix_lead_user_id ON lead (user_id);
CREATE INDEX IF NOT EXISTS ix_materialrequest_user_id ON materialrequest (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS ix_profile_user_id ON profile (user_id);
CREATE INDEX IF NOT EXISTS ix_resume_user_id ON resume (user_id);
CREATE INDEX IF NOT EXISTS ix_resumepatchfeedback_resume_id ON resumepatchfeedback (resume_id);
CREATE INDEX IF NOT EXISTS ix_resumepatchfeedback_user_id ON resumepatchfeedback (user_id);
CREATE INDEX IF NOT EXISTS ix_resumeversion_resume_id ON resumeversion (resume_id);
CREATE INDEX IF NOT EXISTS ix_task_user_id ON task (user_id);
CREATE INDEX IF NOT EXISTS ix_todo_user_id ON todo (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS ix_user_username ON user (username);
CREATE INDEX IF NOT EXISTS ix_workflowrun_user_id ON workflowrun (user_id);
CREATE INDEX IF NOT EXISTS ix_workflowstep_run_id ON workflowstep (run_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_resumeversion_resume_version ON resumeversion (resume_id, version);
CREATE TRIGGER IF NOT EXISTS knowledge_fts_insert AFTER INSERT ON knowledgechunk BEGIN INSERT INTO knowledge_fts(chunk_id,user_id,text) VALUES (new.id,new.user_id,new.text); END;
CREATE TRIGGER IF NOT EXISTS knowledge_fts_delete AFTER DELETE ON knowledgechunk BEGIN DELETE FROM knowledge_fts WHERE chunk_id=old.id; END;
CREATE TRIGGER IF NOT EXISTS knowledge_fts_update AFTER UPDATE ON knowledgechunk BEGIN DELETE FROM knowledge_fts WHERE chunk_id=old.id; INSERT INTO knowledge_fts(chunk_id,user_id,text) VALUES (new.id,new.user_id,new.text); END;