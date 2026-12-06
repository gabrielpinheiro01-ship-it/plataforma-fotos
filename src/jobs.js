// Fila de tarefas persistente em SQLite. Sobrevive a reinício: o que estava "rodando" volta para a fila.
export class JobQueue {
  constructor(dbq, { workers = 2, maxAttempts = 3, log = console } = {}) {
    this.dbq = dbq; this.workers = workers; this.maxAttempts = maxAttempts; this.log = log;
    this.handlers = new Map(); this.running = 0; this.stopped = true; this.idleWaiters = [];
  }
  register(type, fn) { this.handlers.set(type, fn); }
  add(type, payload) {
    const r = this.dbq.run('INSERT INTO jobs(type,payload) VALUES(?,?)', type, JSON.stringify(payload));
    this.kick();
    return Number(r.lastInsertRowid);
  }
  start() {
    this.dbq.run("UPDATE jobs SET status='fila' WHERE status='rodando'");
    this.stopped = false; this.kick();
  }
  stop() { this.stopped = true; }
  kick() {
    if (this.stopped) return;
    while (this.running < this.workers) {
      const job = this.dbq.get("SELECT * FROM jobs WHERE status='fila' ORDER BY id LIMIT 1");
      if (!job) break;
      this.dbq.run("UPDATE jobs SET status='rodando', attempts=attempts+1, updated_at=datetime('now') WHERE id=?", job.id);
      this.running++;
      this.exec(job).finally(() => { this.running--; this.kick(); this.checkIdle(); });
    }
    this.checkIdle();
  }
  async exec(job) {
    const fn = this.handlers.get(job.type);
    try {
      if (!fn) throw new Error(`tipo de tarefa desconhecido: ${job.type}`);
      await fn(JSON.parse(job.payload), job);
      this.dbq.run("UPDATE jobs SET status='feita', error=NULL, updated_at=datetime('now') WHERE id=?", job.id);
    } catch (e) {
      const final = job.attempts + 1 >= this.maxAttempts || e.permanent;
      this.log.error?.(`[tarefa ${job.id} ${job.type}]`, e.message);
      this.dbq.run("UPDATE jobs SET status=?, error=?, updated_at=datetime('now') WHERE id=?", final ? 'erro' : 'fila', String(e.message || e), job.id);
    }
  }
  pending() { return this.dbq.get("SELECT COUNT(*) n FROM jobs WHERE status IN ('fila','rodando')").n; }
  checkIdle() {
    if (this.running === 0 && this.pending() === 0) { const w = this.idleWaiters; this.idleWaiters = []; w.forEach((r) => r()); }
  }
  // Para testes: espera a fila esvaziar.
  idle() { return new Promise((res) => { this.idleWaiters.push(res); this.checkIdle(); }); }
}

export function permanent(msg) { const e = new Error(msg); e.permanent = true; return e; }
