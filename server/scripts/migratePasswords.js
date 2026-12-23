import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DB_FILE = path.join(__dirname, '../data/db.json');

const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
let count = 0;

db.users.forEach(u => {
  if (!u.passwordHash.startsWith('$2')) {
    const raw = u.passwordHash;
    u.passwordHash = bcrypt.hashSync(raw, 10);
    console.log(`Hashed password for ${u.email} (was: ${raw})`);
    count++;
  }
});

fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf-8');
console.log(`Bcrypt migration completed successfully. Updated ${count} accounts.`);
