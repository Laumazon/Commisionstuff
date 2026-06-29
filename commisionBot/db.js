import Database from "better-sqlite3";

const db = new Database("orders.db");

db.exec(`
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discordId TEXT NOT NULL,
  discordUsername TEXT,
  robloxUsername TEXT,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  referencesText TEXT,
  budget TEXT,
  deadline TEXT,
  status TEXT DEFAULT 'pending',
  messageId TEXT,
  channelId TEXT,
  createdAt TEXT DEFAULT CURRENT_TIMESTAMP
);
`);

try {
  db.prepare("ALTER TABLE orders ADD COLUMN discordUsername TEXT").run();
} catch {}

export default db;