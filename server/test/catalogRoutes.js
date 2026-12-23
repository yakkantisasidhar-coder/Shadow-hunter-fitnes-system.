import fs from 'fs';
import path from 'path';

const dir = 'server/src/routes';
const files = fs.readdirSync(dir);
const results = {};

files.forEach(f => {
  if (!f.endsWith('.ts')) return;
  const content = fs.readFileSync(path.join(dir, f), 'utf-8');
  const lines = content.split('\n');
  const list = [];
  lines.forEach(l => {
    const m = l.match(/(?:router|[a-zA-Z]+Router)\.(get|post|put|delete|patch)\s*\(\s*['"]([^'"]+)['"]/);
    if (m) {
      list.push(`${m[1].toUpperCase()} ${m[2]}`);
    }
  });
  results[f] = list;
});

console.log(JSON.stringify(results, null, 2));
