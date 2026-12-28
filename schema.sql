-- Schéma MySQL / MariaDB de l'application. Exécuté par « npm run setup » ; sans effet si les tables existent.

-- Rôles d'administration et leurs permissions (la liste des permissions est dans src/permissions.js)
CREATE TABLE IF NOT EXISTS roles (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  description VARCHAR(300) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INT UNSIGNED NOT NULL,
  permission VARCHAR(60) NOT NULL,
  PRIMARY KEY (role_id, permission),
  CONSTRAINT fk_role_permissions_role FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  first_name VARCHAR(80) NOT NULL,
  last_name VARCHAR(80) NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  phone VARCHAR(30) NOT NULL DEFAULT '',
  confession VARCHAR(80) NOT NULL DEFAULT '',
  confession_other VARCHAR(120) NOT NULL DEFAULT '',
  country VARCHAR(80) NOT NULL DEFAULT '',
  province VARCHAR(80) NOT NULL DEFAULT '',
  city VARCHAR(80) NOT NULL DEFAULT '',
  commune VARCHAR(80) NOT NULL DEFAULT '',
  quarter VARCHAR(80) NOT NULL DEFAULT '',
  street VARCHAR(120) NOT NULL DEFAULT '',
  house_number VARCHAR(20) NOT NULL DEFAULT '',
  landmark VARCHAR(160) NOT NULL DEFAULT '',
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('user','admin','super') NOT NULL DEFAULT 'user',  -- élève, administrateur, super administrateur
  role_id INT UNSIGNED NULL,           -- permissions d'un « admin »
  active TINYINT(1) NOT NULL DEFAULT 1, -- 0 : compte banni
  suspended_until DATETIME NULL,       -- suspension temporaire
  status_reason VARCHAR(300) NOT NULL DEFAULT '',
  consent_at DATETIME NULL,
  last_login_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_users_created (created_at),
  CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES roles(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash CHAR(64) PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  viewing_id INT UNSIGNED NULL,        -- élève regardé avec « Voir en tant que »
  viewing_until DATETIME NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sessions_expires (expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_sessions_viewing FOREIGN KEY (viewing_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lessons (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  number SMALLINT UNSIGNED NULL UNIQUE,  -- vide dans la corbeille
  slug VARCHAR(190) NOT NULL UNIQUE,
  title VARCHAR(160) NOT NULL,
  key_verse TEXT NOT NULL,
  key_verse_ref VARCHAR(120) NOT NULL DEFAULT '',
  accent CHAR(7) NOT NULL DEFAULT '#1d4480',
  image VARCHAR(120) NULL,
  pdf VARCHAR(120) NULL,
  published TINYINT(1) NOT NULL DEFAULT 1,
  access ENUM('auto','open','locked') NOT NULL DEFAULT 'auto', -- à son tour, toujours ouverte, fermée à tous
  deleted_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS questions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  lesson_id INT UNSIGNED NOT NULL,
  position SMALLINT UNSIGNED NOT NULL,
  text VARCHAR(500) NOT NULL,
  answer TEXT NULL,  -- explication, montrée après l'envoi
  deleted_at DATETIME NULL,
  INDEX idx_questions_lesson (lesson_id, position),
  CONSTRAINT fk_questions_lesson FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Propositions d'une question ; une seule est correcte
CREATE TABLE IF NOT EXISTS choices (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  question_id INT UNSIGNED NOT NULL,
  position SMALLINT UNSIGNED NOT NULL,
  text VARCHAR(300) NOT NULL,
  correct TINYINT(1) NOT NULL DEFAULT 0,
  INDEX idx_choices_question (question_id, position),
  CONSTRAINT fk_choices_question FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS passages (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  question_id INT UNSIGNED NOT NULL,
  position SMALLINT UNSIGNED NOT NULL,
  ref VARCHAR(120) NOT NULL,
  text TEXT NOT NULL,
  INDEX idx_passages_question (question_id, position),
  CONSTRAINT fk_passages_question FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Travail d'un élève sur une leçon
CREATE TABLE IF NOT EXISTS submissions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  lesson_id INT UNSIGNED NOT NULL,
  status ENUM('en_cours','envoyee','corrigee') NOT NULL DEFAULT 'en_cours',
  notes TEXT NOT NULL,
  feedback TEXT NOT NULL,
  submitted_at DATETIME NULL,
  reviewed_at DATETIME NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_submission (user_id, lesson_id),
  INDEX idx_submissions_status (status, submitted_at),
  CONSTRAINT fk_submissions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_submissions_lesson FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS answers (
  submission_id INT UNSIGNED NOT NULL,
  question_id INT UNSIGNED NOT NULL,
  choice_id INT UNSIGNED NULL,  -- vide pour les réponses écrites d'avant le choix multiple
  text TEXT NOT NULL,           -- texte de la proposition au moment du choix
  PRIMARY KEY (submission_id, question_id),
  CONSTRAINT fk_answers_submission FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE,
  CONSTRAINT fk_answers_choice FOREIGN KEY (choice_id) REFERENCES choices(id) ON DELETE SET NULL,
  CONSTRAINT fk_answers_question FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS settings (
  name VARCHAR(60) PRIMARY KEY,
  value VARCHAR(500) NOT NULL DEFAULT ''
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Images et PDF envoyés depuis l'administration
CREATE TABLE IF NOT EXISTS media (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind ENUM('image','pdf') NOT NULL,
  file VARCHAR(120) NOT NULL UNIQUE,
  name VARCHAR(190) NOT NULL,
  size INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Pages : l'adresse et la version en ligne sont ici, chaque enregistrement ajoute une version
CREATE TABLE IF NOT EXISTS pages (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  slug VARCHAR(120) NOT NULL UNIQUE,
  fixed TINYINT(1) NOT NULL DEFAULT 0,  -- page dont le site a besoin : ni suppression ni changement d'adresse
  live_version_id INT UNSIGNED NULL,
  deleted_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS page_versions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  page_id INT UNSIGNED NOT NULL,
  number INT UNSIGNED NOT NULL,
  slug VARCHAR(120) NOT NULL,
  title VARCHAR(160) NOT NULL,
  body MEDIUMTEXT NOT NULL,
  seo_title VARCHAR(160) NOT NULL DEFAULT '',
  seo_description VARCHAR(300) NOT NULL DEFAULT '',
  noindex TINYINT(1) NOT NULL DEFAULT 0,
  note VARCHAR(200) NOT NULL DEFAULT '',
  author_id INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_page_version (page_id, number),
  CONSTRAINT fk_versions_page FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE,
  CONSTRAINT fk_versions_author FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Anciennes adresses, redirigées vers la page
CREATE TABLE IF NOT EXISTS page_redirects (
  slug VARCHAR(120) PRIMARY KEY,
  page_id INT UNSIGNED NOT NULL,
  CONSTRAINT fk_redirects_page FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS menu_items (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  menu ENUM('main','footer') NOT NULL,
  position SMALLINT UNSIGNED NOT NULL,
  label VARCHAR(60) NOT NULL,
  url VARCHAR(300) NOT NULL,
  audience ENUM('all','guests','members') NOT NULL DEFAULT 'all',
  visible TINYINT(1) NOT NULL DEFAULT 1,
  INDEX idx_menu (menu, position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS api_keys (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  hint CHAR(4) NOT NULL,                -- quatre derniers caractères, pour la reconnaître
  key_hash CHAR(64) NOT NULL UNIQUE,    -- la clé elle-même n'est jamais enregistrée
  old_hash CHAR(64) NULL UNIQUE,        -- ancienne clé encore acceptée après un renouvellement
  old_until DATETIME NULL,
  scopes VARCHAR(300) NOT NULL,
  last_used_at DATETIME NULL,
  revoked_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS webhooks (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  url VARCHAR(300) NOT NULL,
  secret_box VARCHAR(300) NOT NULL,     -- secret de signature, chiffré avec APP_SECRET
  events VARCHAR(300) NOT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  webhook_id INT UNSIGNED NOT NULL,
  event VARCHAR(60) NOT NULL,
  payload TEXT NOT NULL,
  status ENUM('attente','envoye','echec') NOT NULL DEFAULT 'attente',
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  result VARCHAR(200) NOT NULL DEFAULT '',
  next_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_deliveries_due (status, next_at),
  CONSTRAINT fk_deliveries_webhook FOREIGN KEY (webhook_id) REFERENCES webhooks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Journal : aucune ligne ne peut être modifiée ni effacée, et chaque empreinte dépend de la précédente.
-- Pas de clé étrangère : les traces restent quand le compte disparaît.
CREATE TABLE IF NOT EXISTS audit_log (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  actor_id INT UNSIGNED NULL,
  role VARCHAR(80) NOT NULL,
  action VARCHAR(60) NOT NULL,
  target_type VARCHAR(40) NOT NULL,
  target_id VARCHAR(60) NOT NULL DEFAULT '',
  before_diff MEDIUMTEXT NULL,
  after_diff MEDIUMTEXT NULL,
  ip VARCHAR(45) NOT NULL DEFAULT '',
  `timestamp` DATETIME NOT NULL,
  hash CHAR(64) NOT NULL,
  INDEX idx_audit_time (`timestamp`),
  INDEX idx_audit_actor (actor_id),
  INDEX idx_audit_target (target_type, target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Dernière empreinte ; sa ligne sert aussi de verrou pour écrire les traces une par une
CREATE TABLE IF NOT EXISTS audit_head (
  id TINYINT UNSIGNED PRIMARY KEY,
  last_id INT UNSIGNED NOT NULL DEFAULT 0,
  hash CHAR(64) NOT NULL DEFAULT ''
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT IGNORE INTO audit_head (id) VALUES (1);

CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Le journal ne peut pas être modifié';
CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Le journal ne peut pas être effacé';
