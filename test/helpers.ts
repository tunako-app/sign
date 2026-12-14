import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { OpenFgaClient } from '@openfga/sdk';
import type { AppId } from '@tunako/contracts';
import {
  buildEvent,
  Db,
  type EventType,
  Fga,
  Nats,
  subjectForType,
  TUNAKO_CONFIG,
  type TunakoConfig,
  TunakoModule,
  type Tuple,
} from '@tunako/nest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import pg from 'pg';
import { SignCards } from '../src/cards';
import { Clock } from '../src/clock';
import { INBOUND_DURABLE } from '../src/consumers';
import { Jobs } from '../src/jobs';
import { SignModule } from '../src/sign.module';

// Real PostgreSQL, NATS JetStream and OpenFGA (the platform stack) and the real sealer (pyHanko, `npm run dev:sealer`,
// port 5150). A test owns what it creates: a database, a stream, an OpenFGA store, all thrown away at the end. Drive,
// Docs, Mail, Tasks, ID and the SMS gateway are small fakes in this file that answer the contracts' shapes.
const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5132/postgres';
const FGA_URL = process.env.TEST_OPENFGA_URL ?? 'http://127.0.0.1:5180';
const PLATFORM = [
  process.env.PLATFORM_DIR,
  join(__dirname, '../../platform'),
  join(__dirname, '../platform'),
].find((d): d is string => !!d && existsSync(join(d, 'stack/openfga/model.json')));
if (!PLATFORM)
  throw new Error('the platform checkout (stack/openfga/model.json) was not found: set PLATFORM_DIR');
const MODEL = JSON.parse(readFileSync(join(PLATFORM, 'stack/openfga/model.json'), 'utf8'), (_k, v) =>
  v === null ? undefined : v,
);

export const CONTRACT_PDF = readFileSync(join(__dirname, 'fixtures/contract.pdf'));

export const ALL_APPS: AppId[] = [
  'id',
  'home',
  'people',
  'drive',
  'mail',
  'chat',
  'notes',
  'tasks',
  'expenses',
  'crm',
  'sign',
  'vault',
  'devices',
  'docs',
];

export const waitFor = async (cond: () => Promise<boolean> | boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('waitFor timed out');
};

export interface Reply<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

const SVC = 'svc-token';

/** The parts of a multipart body, cut on the boundary at the byte level (a part may hold a binary file). */
function multipart(raw: Buffer): Array<{ name: string; filename?: string; data: Buffer }> {
  const boundary = Buffer.from(raw.subarray(0, raw.indexOf('\r\n')));
  const parts: Array<{ name: string; filename?: string; data: Buffer }> = [];
  let at = raw.indexOf(boundary);
  while (at >= 0) {
    const next = raw.indexOf(boundary, at + boundary.length);
    if (next < 0) break;
    const part = raw.subarray(at + boundary.length + 2, next - 2);
    const split = part.indexOf('\r\n\r\n');
    const head = part.subarray(0, split).toString('utf8');
    parts.push({
      name: /name="([^"]*)"/.exec(head)?.[1] ?? '',
      filename: /filename="([^"]*)"/.exec(head)?.[1],
      data: part.subarray(split + 4),
    });
    at = next;
  }
  return parts;
}

/** A tiny HTTP server that records every call, for the fakes below. */
class Fake {
  readonly server: Server;
  url = '';
  calls: Array<{ method: string; path: string; headers: IncomingMessage['headers']; body: any }> = [];
  down = false;

  constructor(
    handler: (
      req: IncomingMessage,
      raw: Buffer,
      send: (code: number, body?: unknown, type?: string) => void,
      self: any,
    ) => void,
  ) {
    this.server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      if (this.down) return void req.socket.destroy();
      // The browser harness (test/live.shot.ts) calls these fakes straight from a page: open CORS, answers preflights.
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-allow-headers', 'authorization, content-type, x-sign-session');
      if (req.method === 'OPTIONS') return void res.writeHead(204).end();
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const raw = Buffer.concat(chunks);
      let body: any = raw.toString('latin1');
      try {
        body = JSON.parse(raw.toString());
      } catch {
        // multipart or empty: keep the text
      }
      this.calls.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body });
      const send = (code: number, payload?: unknown, type = 'application/json') => {
        res.statusCode = code;
        if (payload === undefined) return void res.end();
        if (Buffer.isBuffer(payload)) {
          res.setHeader('content-type', type);
          return void res.end(payload);
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(payload));
      };
      handler(req, raw, send, this);
    });
  }

  async listen(): Promise<void> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  close = () => new Promise<void>((r) => this.server.close(() => r()));
  to = (re: RegExp) => this.calls.filter((c) => re.test(`${c.method} ${c.path}`));
}

interface DFile {
  id: string;
  name: string;
  mimeType: string;
  folderId: string;
  version: number;
  ownerId: string;
  bytes: Buffer;
}
interface DLock {
  id: string;
  fileId: string;
  version: number;
  holderUrn: string;
  reason: string;
  readOnly: boolean;
}

/** A Drive with files, locks, copies and uploads. `readers` are users who may view but not edit a file. */
export class FakeDrive extends Fake {
  files = new Map<string, DFile>();
  locks: DLock[] = [];
  readers = new Set<string>();
  /** What the sender shared: a colleague who signs reads the frozen PDF with their own token. */
  shares: Array<{ fileId: string; userId: string; role: string; by: string }> = [];
  n = 0;

  constructor(private readonly org: string) {
    super((req, raw, send, self: FakeDrive) => {
      const u = new URL(req.url ?? '/', 'http://x');
      const actAs = req.headers['x-tunako-act-as'] as string | undefined;
      const m = (re: RegExp) => re.exec(u.pathname);
      let x: RegExpExecArray | null;
      const urn = (f: DFile) => `urn:tunako:${org}:drive:file:${f.id}`;
      const view = (f: DFile) => ({
        id: f.id,
        urn: urn(f),
        name: f.name,
        mimeType: f.mimeType,
        size: f.bytes.length,
        folderId: f.folderId,
        version: f.version,
        ownerId: f.ownerId,
      });
      const add = (f: Omit<DFile, 'id' | 'version'>) => self.add(f);
      if (u.pathname === '/api/spaces')
        return send(200, [
          {
            id: `space-${actAs ?? 'me'}`,
            urn: `urn:tunako:${org}:drive:folder:space-${actAs ?? 'me'}`,
            spaceKind: 'personal',
          },
        ]);
      if ((x = m(/^\/api\/files\/([^/]+)$/)) && req.method === 'GET') {
        const f = self.files.get(x[1]);
        return f ? send(200, view(f)) : send(404);
      }
      if ((x = m(/^\/api\/files\/([^/]+)(?:\/versions\/\d+)?\/download$/))) {
        const f = self.files.get(x[1]);
        return f ? send(200, f.bytes, f.mimeType) : send(404);
      }
      if ((x = m(/^\/api\/files\/([^/]+)\/shares$/)) && req.method === 'POST') {
        const b = JSON.parse(raw.toString());
        self.shares.push({ fileId: x[1], userId: b.userId, role: b.role, by: actAs ?? 'caller' });
        return send(204);
      }
      if ((x = m(/^\/api\/files\/([^/]+)\/locks$/)) && req.method === 'POST') {
        const f = self.files.get(x[1]);
        if (!f) return send(404);
        const b = JSON.parse(raw.toString());
        const user = actAs ?? 'caller';
        if (self.readers.has(`${user}:${f.id}`)) return send(403);
        const found = self.locks.find(
          (l) =>
            l.fileId === f.id &&
            l.holderUrn === b.holderUrn &&
            l.version === b.version &&
            l.reason === b.reason,
        );
        if (found) return send(200, { ...found, sha256: 'abc' });
        const lock = { id: `lk${self.locks.length + 1}`, fileId: f.id, ...b };
        self.locks.push(lock);
        return send(201, { ...lock, sha256: 'abc123' });
      }
      if ((x = m(/^\/api\/files\/([^/]+)\/locks\/([^/]+)$/)) && req.method === 'DELETE') {
        self.locks = self.locks.filter((l) => l.id !== x?.[2]);
        return send(204);
      }
      if ((x = m(/^\/api\/files\/([^/]+)\/copy$/)) && req.method === 'POST') {
        const f = self.files.get(x[1]);
        if (!f) return send(404);
        const b = JSON.parse(raw.toString());
        return send(
          201,
          view(add({ ...f, name: b.name ?? f.name, folderId: b.folderId, ownerId: actAs ?? 'caller' })),
        );
      }
      if (u.pathname === '/api/files/upload' && req.method === 'POST') {
        const form = multipart(raw);
        const file = form.find((p) => p.name === 'file');
        const text = (n: string) => form.find((p) => p.name === n)?.data.toString('utf8');
        const name = text('name') ?? file?.filename ?? 'file';
        const f = add({
          name,
          mimeType: name.endsWith('.json')
            ? 'application/json'
            : name.endsWith('.zip')
              ? 'application/zip'
              : 'application/pdf',
          folderId: text('folderId') ?? 'space',
          ownerId: actAs ?? 'caller',
          bytes: file?.data ?? Buffer.alloc(0),
        });
        return send(201, view(f));
      }
      return send(404);
    });
  }

  add(f: Omit<DFile, 'id' | 'version'>): DFile {
    const id = `f${++this.n}`;
    const file = { ...f, id, version: 1 };
    this.files.set(id, file);
    return file;
  }

  put(name: string, bytes: Buffer = CONTRACT_PDF, mimeType = 'application/pdf', ownerId = 'alice') {
    this.add({ name, mimeType, folderId: 'folder1', ownerId, bytes });
    return this.files.get(`f${this.n}`) as DFile;
  }

  urn = (f: DFile) => `urn:tunako:${this.org}:drive:file:${f.id}`;
  byName = (re: RegExp) => [...this.files.values()].find((f) => re.test(f.name));
}

/** A Mail that queues what it is given, with a personal calendar. Duplicated idempotency keys answer 409. */
export class FakeMail extends Fake {
  sent: Array<{
    from: string;
    to: Array<{ address: string }>;
    subject: string;
    text: string;
    attachments?: unknown[];
    idempotencyKey: string;
    source: any;
  }> = [];
  events: any[] = [];

  constructor() {
    super((req, raw, send, self: FakeMail) => {
      if (req.headers.authorization === undefined) return send(401);
      if (req.url === '/api/transactional') {
        if (req.headers.authorization !== `Bearer ${SVC}`) return send(403);
        const b = JSON.parse(raw.toString());
        if (self.sent.some((s) => s.idempotencyKey === b.idempotencyKey))
          return send(409, { id: 'dup', status: 'queued' });
        self.sent.push(b);
        return send(202, { id: `m${self.sent.length}`, status: 'queued' });
      }
      if (req.url === '/api/calendars')
        return send(200, [
          {
            id: 'cal1',
            kind: 'personal',
            urn: 'urn:tunako:acme:mail:calendar:cal1',
            name: 'Moi',
            role: 'owner',
          },
        ]);
      if (req.url === '/api/events' && req.method === 'POST') {
        self.events.push(JSON.parse(raw.toString()));
        return send(201, {
          id: `e${self.events.length}`,
          urn: `urn:tunako:acme:mail:event:e${self.events.length}`,
        });
      }
      return send(404);
    });
  }

  /** The six digit code in the last mail to an address. */
  codeFor(address: string): string {
    const m = [...this.sent].reverse().find((s) => s.to[0].address === address && /\d{6}/.test(s.text));
    return /\b(\d{6})\b/.exec(m?.text ?? '')?.[1] ?? '';
  }

  to_(address: string) {
    return this.sent.filter((s) => s.to.some((t) => t.address === address));
  }
}

export class FakeTasks extends Fake {
  tasks: any[] = [];
  constructor() {
    super((req, raw, send, self: FakeTasks) => {
      if (req.url === '/api/tasks' && req.method === 'POST') {
        self.tasks.push(JSON.parse(raw.toString()));
        return send(201, { id: `t${self.tasks.length}` });
      }
      return send(404);
    });
  }
}

/** Docs's export: makes a PDF in the fake Drive from the Office file. */
export class FakeDocs extends Fake {
  constructor(drive: FakeDrive, org: string) {
    super((req, raw, send) => {
      const m = /^\/api\/documents\/([^/]+)\/exports$/.exec(req.url ?? '');
      if (!m || req.method !== 'POST') return send(404);
      const b = JSON.parse(raw.toString());
      const f = drive.put(b.name ?? 'export.pdf', CONTRACT_PDF, 'application/pdf');
      return send(201, {
        fileUrn: drive.urn(f),
        name: f.name,
        folderUrn: `urn:tunako:${org}:drive:folder:folder1`,
        pages: 3,
      });
    });
  }
}

export class FakeSms extends Fake {
  messages: Array<{ to: string; from: string; text: string }> = [];
  constructor() {
    super((req, raw, send, self: FakeSms) => {
      if (req.headers.authorization !== 'Bearer sms-secret') return send(401);
      self.messages.push(JSON.parse(raw.toString()));
      return send(202, {});
    });
  }
  code = () => /\b(\d{6})\b/.exec(this.messages.at(-1)?.text ?? '')?.[1] ?? '';
}

export type TestSign = Awaited<ReturnType<typeof startSign>>;

export async function startSign(opts: { apps?: AppId[] } = {}) {
  const id = randomBytes(4).toString('hex');
  const dbName = `sign_test_${id}`;
  const storeName = `sign-test-${id}`;
  process.env.SIGN_JOBS = 'off';
  process.env.SIGN_SECRET_KEY ||= randomBytes(32).toString('base64');
  process.env.SIGN_SERVICE_TOKEN = SVC;
  delete process.env.SMTP_HOST;

  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();

  const fgaAdmin = new OpenFgaClient({ apiUrl: FGA_URL });
  const storeId = (await fgaAdmin.createStore({ name: storeName })).id;
  await new OpenFgaClient({ apiUrl: FGA_URL, storeId }).writeAuthorizationModel(MODEL);

  // Tunako ID stand-in: a JWKS endpoint and a key to sign tokens with.
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alias: 'RS256', alg: 'RS256', use: 'sig' };
  const directory: Array<{ id: string; name: string; email: string }> = [];
  const idServer: Server = createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', 'authorization, content-type');
    if (req.method === 'OPTIONS') return void res.writeHead(204).end();
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url?.startsWith('/api/users') ? directory : { keys: [jwk] }));
  });
  await new Promise<void>((r) => idServer.listen(0, '127.0.0.1', r));
  const idUrl = `http://127.0.0.1:${(idServer.address() as AddressInfo).port}`;

  const drive = new FakeDrive('acme');
  const mail = new FakeMail();
  const tasks = new FakeTasks();
  const docs = new FakeDocs(drive, 'acme');
  const sms = new FakeSms();
  for (const f of [drive, mail, tasks, docs, sms]) await f.listen();
  process.env.APP_URL_ID = idUrl;
  process.env.APP_URL_DRIVE = drive.url;
  process.env.APP_URL_MAIL = mail.url;
  process.env.APP_URL_TASKS = tasks.url;
  process.env.APP_URL_DOCS = docs.url;
  process.env.APP_URL_SIGN ||= 'http://sign.test';

  const module = await Test.createTestingModule({
    imports: [
      TunakoModule.forRoot({
        app: 'sign',
        migrationsDir: join(__dirname, '..', 'migrations'),
        cards: SignCards,
        config: {
          databaseUrl: ADMIN_URL.replace(/\/postgres$/, `/${dbName}`),
          natsStream: `TEST_${id}`,
          natsSubjectPrefix: `tunakotest${id}`,
          openfgaUrl: FGA_URL,
          openfgaStoreName: storeName,
          oidcJwksUrl: `${idUrl}/jwks`,
          oidcIssuer: idUrl,
          relay: false,
          enabledApps: opts.apps ?? ALL_APPS,
        },
      }),
      SignModule,
    ],
  }).compile();
  const app: INestApplication = module.createNestApplication();
  app.setGlobalPrefix('api', { exclude: ['config.json'] });
  await app.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

  const cfg = app.get<TunakoConfig>(TUNAKO_CONFIG);
  const db = app.get(Db);
  const nats = app.get(Nats);
  const fga = app.get(Fga);
  const clock = app.get(Clock);
  const jobs = app.get(Jobs);

  const token = (userId: string, claims: Record<string, unknown> = {}) =>
    new SignJWT({ name: userId, org: cfg.org, email: `${userId}@acme.test`, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(cfg.oidcIssuer)
      .setAudience(cfg.oidcResource)
      .setSubject(userId)
      .setExpirationTime('10m')
      .sign(privateKey);

  /** Calls as a user. `roles` are the app roles of the token. */
  async function call(
    user: string | null,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply> {
    const h: Record<string, string> = { ...headers };
    if (user) h.Authorization = `Bearer ${await token(user, { app_roles: roles.get(user) ?? [] })}`;
    let payload: string | undefined;
    if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${url}${path}`, { method, headers: h, body: payload });
    const text = res.headers.get('content-type')?.includes('json') ? await res.text() : '';
    const isJson = (res.headers.get('content-type') ?? '').includes('json');
    return { status: res.status, body: isJson && text ? JSON.parse(text) : text, headers: res.headers };
  }
  const roles = new Map<string, string[]>();

  /** The public page's calls: no bearer. `raw` returns the bytes. */
  async function pub(
    tokenValue: string,
    method: string,
    sub: string,
    body?: unknown,
    session?: string,
    extra: Record<string, string> = {},
  ): Promise<Reply> {
    const h: Record<string, string> = { ...(session ? { 'X-Sign-Session': session } : {}), ...extra };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const res = await fetch(`${url}/api/public/sign/${tokenValue}${sub}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = res.headers.get('content-type') ?? '';
    if (type.includes('pdf'))
      return { status: res.status, body: Buffer.from(await res.arrayBuffer()), headers: res.headers };
    const text = await res.text();
    return {
      status: res.status,
      body: type.includes('json') && text ? JSON.parse(text) : text,
      headers: res.headers,
    };
  }

  const org = `organization:${cfg.org}`;
  const t = {
    app,
    directory,
    url,
    cfg,
    db,
    nats,
    fga,
    clock,
    jobs,
    token,
    call,
    pub,
    org,
    drive,
    mail,
    tasks,
    docs,
    sms,
    idUrl,
    get: (u: string | null, p: string) => call(u, 'GET', p),
    post: (u: string | null, p: string, b?: unknown) => call(u, 'POST', p, b ?? {}),
    patch: (u: string | null, p: string, b: unknown) => call(u, 'PATCH', p, b),
    put: (u: string | null, p: string, b: unknown) => call(u, 'PUT', p, b),
    del: (u: string | null, p: string) => call(u, 'DELETE', p),
    /** Gives the app roles `sign:sender` and so on to a user's tokens. */
    role: (u: string, ...r: string[]) =>
      roles.set(
        u,
        r.map((x) => `sign:${x}`),
      ),
    grant: (tuples: Tuple[]) => fga.write(tuples),
    async seedOrg(members: string[], r: { admin?: string[] } = {}) {
      const tuples: Tuple[] = members.map((u) => ({ user: `user:${u}`, relation: 'member', object: org }));
      for (const [role, users] of Object.entries(r))
        for (const u of users ?? []) tuples.push({ user: `user:${u}`, relation: role, object: org });
      await fga.write(tuples);
    },
    /** A person Sign knows (what `id.user.created` teaches it). */
    async person(userId: string, name: string, email = `${userId}@acme.test`) {
      await db.query(
        'INSERT INTO people (user_id, name, email) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO UPDATE SET name = $2, email = $3',
        [userId, name, email],
      );
    },
    async outbox(type?: string): Promise<Array<{ type: string; subject: string; data: any; actor: string }>> {
      const { rows } = await db.query<{ envelope: any }>('SELECT envelope FROM outbox ORDER BY seq');
      return rows
        .map((r) => ({
          type: r.envelope.type,
          subject: r.envelope.subject,
          data: r.envelope.data,
          actor: r.envelope.tunakoactor,
        }))
        .filter((e) => !type || e.type === type);
    },
    async publish(type: EventType, subject: string, data: unknown, actor = 'system') {
      const event = buildEvent({
        org: cfg.org,
        app: type.split('.')[2],
        type,
        subject,
        actor,
        data: data as never,
      });
      const { js } = await nats.ready();
      await js.publish(subjectForType(type, cfg.natsSubjectPrefix), JSON.stringify(event), {
        msgID: event.id,
      });
      return event;
    },
    async drained() {
      const { jsm } = await nats.ready();
      const last = (await jsm.streams.info(cfg.natsStream)).state.last_seq;
      await waitFor(async () => {
        const i = await jsm.consumers.info(cfg.natsStream, INBOUND_DURABLE);
        return i.num_pending === 0 && i.num_ack_pending === 0 && i.delivered.stream_seq >= last;
      });
    },
    /** The token of a link from the sender's view of the request. */
    linkToken: (link: string) => link.split('/s/')[1],
    /** An elevated token, as ID answers `POST /api/me/step-up/verify`. */
    stepUp: (userId: string, purpose: string) => token(userId, { step_up: purpose }),
    async stop() {
      await app.close();
      for (const f of [drive, mail, tasks, docs, sms]) await f.close();
      await new Promise((r) => idServer.close(r));
      await new OpenFgaClient({ apiUrl: FGA_URL, storeId }).deleteStore();
      const a = new pg.Client({ connectionString: ADMIN_URL });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await a.end();
    },
  };
  await t.seedOrg(['root', 'alice', 'bob', 'carol'], { admin: ['root'] });
  return t;
}

/** A small valid PNG (a diagonal stroke on a transparent background), as the page's canvas would send. */
export const TINY_PNG = (() => {
  const w = 120;
  const h = 40;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const x = Math.floor((y / h) * (w - 10)) + 5;
    for (let d = 0; d < 3; d++) raw.writeUInt32BE(0x14147bff, y * (w * 4 + 1) + 1 + (x + d) * 4);
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
})();

/** pyHanko's own validator, on a file: the judge of what Sign produces. `p12` is trusted when given. */
export function validate(bytes: Buffer, trust?: { p12: Buffer; passphrase: string }) {
  const dir = mkdtempSync(join(tmpdir(), 'sign-'));
  writeFileSync(join(dir, 'f.pdf'), bytes);
  if (trust) writeFileSync(join(dir, 'seal.p12'), trust.p12);
  const sealer = join(__dirname, '../sealer');
  const out = execFileSync(
    join(sealer, '.venv/bin/python'),
    ['-W', 'ignore', 'validate.py', join(dir, 'f.pdf'), ...(trust ? ['--trust', join(dir, 'seal.p12')] : [])],
    { cwd: sealer, env: { ...process.env, P12_PASSPHRASE: trust?.passphrase ?? '' } },
  );
  return JSON.parse(out.toString()) as Array<{
    field: string;
    intact: boolean;
    valid: boolean;
    trusted: boolean;
    coverage: string;
    modification_level: string;
    subfilter: string;
    signer: string;
  }>;
}
