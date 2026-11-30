import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
const template = await readFile('.env.example','utf8');
await writeFile('.env',template.replace('CONFIG_MASTER_KEY=',`CONFIG_MASTER_KEY=${randomBytes(32).toString('base64')}`),{flag:'wx',mode:0o600});
console.log('Created .env with a new private master key. Fill in Discord credentials privately. Existing .env files are never overwritten.');
