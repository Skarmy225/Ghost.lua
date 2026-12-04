import { mkdir, readFile, writeFile, rename, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

export class EncryptedStore {
  constructor(dir, key, scope, backend=null) {
    this.backend=backend; this.dir = dir; this.path = join(dir, 'state.enc.json'); this.scope = scope;
    this.key = Buffer.from(key || '', 'base64');
    if (this.key.length !== 32) throw new Error('CONFIG_MASTER_KEY must be a base64 32-byte key');
    this.data = { settings: {}, tickets: {}, usage: {}, audit: [] };
  }
  async init() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    // A single writer is mandatory. Refuse a second instance; stale locks require operator review.
    this.lock = await open(join(this.dir, 'writer.lock'), 'wx', 0o600);
    await this.lock.writeFile(String(process.pid));
    try {
      const remote=this.backend?await this.backend.load():null;
      const record = remote || JSON.parse(await readFile(this.path, 'utf8'));
      if (record.version !== 1) throw new Error('Unsupported state version');
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(record.iv, 'base64'));
      decipher.setAAD(Buffer.from(this.scope)); decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
      this.data = JSON.parse(Buffer.concat([decipher.update(Buffer.from(record.data, 'base64')), decipher.final()]).toString('utf8'));
      if (!this.data.settings || !this.data.tickets || !this.data.usage || !Array.isArray(this.data.audit)) throw new Error('Invalid stored state');
    } catch (e) { if (e.code !== 'ENOENT') { await this.close(); throw new Error('Stored configuration cannot be decrypted; refusing to start'); } }
    await this.save();
  }
  async save() {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(this.scope));
    const data = Buffer.concat([cipher.update(JSON.stringify(this.data), 'utf8'), cipher.final()]);
    const record = { version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
    // Callers mutate synchronously; serialized snapshot writes avoid stale overwrites.
    const snapshot = JSON.stringify(record);
    const write = (this.queue || Promise.resolve()).then(async () => {
      if(this.backend)await this.backend.save(record);
      const temp = this.path + '.tmp'; await writeFile(temp, snapshot, { mode: 0o600 }); await rename(temp, this.path);
    });
    this.queue=write.catch(()=>{});
    await write;
  }
  async close() { await this.queue; if (this.lock) { await this.lock.close(); this.lock = null; await unlink(join(this.dir, 'writer.lock')); } }
}
