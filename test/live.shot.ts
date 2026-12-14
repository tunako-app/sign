// Not part of `npm test` (the name does not end in .spec.ts). It starts the app for real against the platform stack,
// with the small fakes of helpers.ts standing in for ID, Drive and Mail, seeds a story, and takes a screenshot of every
// main screen with Playwright: `npx vitest run --config <a config that includes this file> test/live.shot.ts`.
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startSign, TINY_PNG } from './helpers';

const OUT = process.env.SHOTS ?? '/tmp/claude-0/s/449624821771/scratchpad/phase3/shots';
const PORT = 5151;
const WEB = join(__dirname, '../web/dist');
const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
};

describe('screens', () => {
  it('takes the screenshots', async () => {
    process.env.APP_URL_SIGN = `http://127.0.0.1:${PORT}`;
    const t = await startSign();
    const { chromium } = createRequire('/tmp/claude-0/s/449624821771/scratchpad/canvas-sign/shot.cjs')(
      'playwright',
    );

    // The page and the API on one origin, as nginx or the Nest app does in production.
    const proxy = createServer(async (req, res) => {
      const u = req.url ?? '/';
      if (u.startsWith('/api') || u === '/config.json') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const r = await fetch(`${t.url}${u}`, {
          method: req.method,
          headers: Object.fromEntries(
            Object.entries(req.headers).filter(
              ([k]) => !['host', 'connection', 'content-length'].includes(k),
            ) as [string, string][],
          ),
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        });
        res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' });
        return void res.end(Buffer.from(await r.arrayBuffer()));
      }
      const file = join(WEB, u.split('?')[0]);
      const path = existsSync(file) && extname(file) ? file : join(WEB, 'index.html');
      res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
      res.end(readFileSync(path));
    });
    await new Promise<void>((r) => proxy.listen(PORT, '127.0.0.1', r));

    // ---- the story ----
    await t.grant([{ user: 'user:alice', relation: 'admin', object: t.org }]);
    t.role('alice', 'sender');
    t.role('bob', 'sender', 'signatory');
    t.directory.push(
      { id: 'bob', name: 'Camille Roux', email: 'camille.roux@delcourt-atelier.fr' },
      { id: 'carol', name: 'Sofia Lambert', email: 'sofia.lambert@delcourt-atelier.fr' },
    );
    await t.person('alice', 'Camille Roux', 'alice@acme.test');
    await t.person('bob', 'Karim Haddad', 'bob@acme.test');
    await t.person('carol', 'Sofia Lambert', 'carol@acme.test');
    const mk = async (name: string, body: Record<string, unknown>, send = true) => {
      const f = t.drive.put(name);
      const d = await t.post('alice', '/api/requests', {
        fileUrn: t.drive.urn(f),
        defaultSignaturePlacement: true,
        ...body,
      });
      expect(d.status).toBe(201);
      if (send) expect((await t.post('alice', `/api/requests/${d.body.id}/send`)).status).toBe(200);
      return d.body.id as string;
    };
    const signAs = async (id: string, who: string, email: string) => {
      const r = (await t.get('alice', `/api/requests/${id}`)).body;
      const link = r.signers.find((s: any) => s.name === who).link;
      const token = t.linkToken(link);
      await t.pub(token, 'POST', '/code', {});
      const s = (await t.pub(token, 'POST', '/verify', { code: t.mail.codeFor(email) })).body.session;
      await t.pub(
        token,
        'POST',
        '/sign',
        { mark: { mode: 'draw', image: TINY_PNG }, consent: { accepted: true, readThrough: true } },
        s,
      );
    };
    const quote = await mk('Devis Verdier Menuiseries v3.pdf', {
      title: 'Devis Verdier Menuiseries v3',
      originUrn: 'urn:tunako:acme:drive:file:origin1',
      originLabel: 'D-2026-0148, 18 420,00 € TTC',
      signers: [
        {
          name: 'Hélène Verdier',
          email: 'h.verdier@verdier-menuiseries.fr',
          phone: '+33612345678',
          role: 'signer',
          step: 1,
        },
        { userId: 'bob', role: 'signer', step: 2 },
        { userId: 'carol', role: 'copy', step: 1 },
      ],
    }).catch(async () => {
      await t.grant([{ user: 'user:alice', relation: 'owner', object: 'file:origin1' }]);
      return mk('Devis Verdier Menuiseries v3.pdf', {
        title: 'Devis Verdier Menuiseries v3',
        originUrn: 'urn:tunako:acme:drive:file:origin1',
        originLabel: 'D-2026-0148, 18 420,00 € TTC',
        signers: [
          { name: 'Hélène Verdier', email: 'h.verdier@verdier-menuiseries.fr', role: 'signer', step: 1 },
          { userId: 'bob', role: 'signer', step: 2 },
          { userId: 'carol', role: 'copy', step: 1 },
        ],
      });
    });
    await mk('Contrat de sous-traitance.pdf', {
      title: 'Contrat de sous-traitance, Atelier Morel',
      dueAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      signers: [
        { name: 'Julien Morel', email: 'j.morel@atelier-morel.fr', role: 'signer', step: 1 },
        { userId: 'carol', role: 'signer', step: 2 },
      ],
    });
    await t.db.query(
      "UPDATE requests SET sent_at = now() - interval '22 days' WHERE title LIKE 'Contrat de sous-traitance%'",
    );
    const charte = await mk('Charte de sécurité informatique.pdf', {
      title: 'Charte de sécurité informatique 2027',
      signers: ['Karim Haddad', 'Léa Fontaine', 'Élodie Fabre', 'Thomas Girard'].map((n, i) => ({
        name: n,
        email: `p${i}@acme-client.test`,
        role: 'signer',
        step: 1,
      })),
    });
    await signAs(charte, 'Karim Haddad', 'p0@acme-client.test');
    await signAs(charte, 'Léa Fontaine', 'p1@acme-client.test');
    const done = await mk('Avenant devis Atelier Morel.pdf', {
      title: 'Avenant devis Atelier Morel, charpente',
      signers: [
        { name: 'Julien Morel', email: 'j.morel2@atelier-morel.fr', role: 'signer', step: 1 },
        { userId: 'carol', role: 'copy', step: 1 },
      ],
    });
    await signAs(done, 'Julien Morel', 'j.morel2@atelier-morel.fr');
    const refused = await mk('Bon de commande.pdf', {
      title: 'Bon de commande Lemaire',
      signers: [{ name: 'Paul Lemaire', email: 'paul@lemaire.test', role: 'signer', step: 1 }],
    });
    const rl = (await t.get('alice', `/api/requests/${refused}`)).body.signers[0].link;
    await t.pub(t.linkToken(rl), 'POST', '/code', {});
    const rs = (
      await t.pub(t.linkToken(rl), 'POST', '/verify', { code: t.mail.codeFor('paul@lemaire.test') })
    ).body.session;
    await t.pub(
      t.linkToken(rl),
      'POST',
      '/refuse',
      { reason: 'Le délai doit être ramené à 4 semaines.' },
      rs,
    );
    const draft = await mk(
      'Contrat de travail CDI.pdf',
      {
        title: 'Contrat de travail CDI, Inès Garnier',
        signers: [
          { name: 'Inès Garnier', email: 'ines@garnier.test', role: 'signer', step: 1 },
          { userId: 'bob', role: 'signer', step: 2 },
        ],
      },
      false,
    );
    // Hélène signs the quote: it is bob's turn (internal signing screen)
    await signAs(quote, 'Hélène Verdier', 'h.verdier@verdier-menuiseries.fr');
    // a fresh external link for the public page screens
    const ext = await mk('Devis public.pdf', {
      title: 'Devis Verdier Menuiseries v3',
      signers: [
        { name: 'Hélène Verdier', email: 'helene@public.test', role: 'signer', step: 1 },
        { userId: 'bob', role: 'signer', step: 2 },
      ],
    });
    const extLink = (await t.get('alice', `/api/requests/${ext}`)).body.signers[0].link as string;
    const extToken = t.linkToken(extLink);
    t.mail.sent.length = 0;

    // ---- the browser ----
    const cfg = await (await fetch(`http://127.0.0.1:${PORT}/config.json`)).json();
    const login = async (browser: any, user: string, size: { width: number; height: number }) => {
      const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 1 });
      const token = await t.token(user, {
        app_roles: user === 'bob' ? ['sign:sender', 'sign:signatory'] : ['sign:sender'],
      });
      const profile = {
        sub: user,
        name: user === 'alice' ? 'Camille Roux' : user,
        org: cfg.org,
        email: `${user}@acme.test`,
      };
      await ctx.addInitScript(
        ([k, v]: [string, string]) => window.localStorage.setItem(k, v),
        [
          `oidc.user:${cfg.issuer}:${cfg.clientId}`,
          JSON.stringify({
            id_token: 'x',
            access_token: token,
            token_type: 'Bearer',
            scope: 'openid',
            profile,
            expires_at: Math.floor(Date.now() / 1000) + 3000,
          }),
        ],
      );
      return ctx;
    };
    const browser = await chromium.launch();
    const errors: string[] = [];
    const shot = async (
      ctx: any,
      path: string,
      name: string,
      after?: (p: any) => Promise<void>,
      full = true,
    ) => {
      const p = await ctx.newPage();
      p.on('pageerror', (e: Error) => errors.push(`${name}: ${e.message}`));
      p.on(
        'console',
        (m: any) =>
          m.type() === 'error' &&
          !/live|EventSource|hub|404|ERR_/.test(m.text()) &&
          errors.push(`${name}: ${m.text()}`),
      );
      await p.goto(`http://127.0.0.1:${PORT}${path}`, { waitUntil: 'networkidle' });
      await p.waitForTimeout(700);
      if (after) await after(p);
      await p.screenshot({ path: `${OUT}/sign-${name}.png`, fullPage: full });
      await p.close();
    };
    const desk = { width: 1440, height: 900 };
    const phone = { width: 390, height: 844 };
    const a = await login(browser, 'alice', desk);
    await shot(a, '/', 'suivi');
    await shot(a, '/?view=completed', 'terminees');
    await shot(a, `/requests/${quote}`, 'detail');
    await shot(a, `/requests/${done}`, 'signe-preuve');
    await shot(a, '/new', 'nouvelle-demande-1');
    await shot(a, `/new/${draft}?step=2`, 'nouvelle-demande-2');
    await shot(a, `/new/${draft}?step=3`, 'champs', async (p) => {
      const pal = p.getByRole('button', { name: /Texte libre/ });
      await pal.click();
      await p.waitForTimeout(400);
    });
    await shot(a, `/new/${draft}?step=4`, 'nouvelle-demande-4');
    await shot(a, '/admin', 'admin');
    const b = await login(browser, 'bob', desk);
    await shot(b, '/?view=to-sign', 'a-signer');
    await shot(b, `/requests/${quote}/sign`, 'page-interne');
    const pubCtx = await browser.newContext({ viewport: desk });
    await shot(pubCtx, `/s/${extToken}`, 'externe-code', undefined, false);
    // code then the document page, then the dialogs
    const p = await pubCtx.newPage();
    p.on('pageerror', (e: Error) => errors.push(`externe: ${e.message}`));
    await p.goto(`http://127.0.0.1:${PORT}/s/${extToken}`, { waitUntil: 'networkidle' });
    await p.waitForTimeout(600);
    await p.fill('#code', t.mail.codeFor('helene@public.test'));
    await p.getByRole('button', { name: 'Valider le code' }).click();
    await p.waitForTimeout(1500);
    await p.screenshot({ path: `${OUT}/sign-externe-document.png`, fullPage: true });
    await p.getByRole('checkbox').first().check();
    await p.getByRole('button', { name: /Signer/ }).click();
    await p.waitForTimeout(500);
    const pad = p.locator('canvas.sg-pad');
    const box = await pad.boundingBox();
    if (box) {
      await p.mouse.move(box.x + 60, box.y + 120);
      await p.mouse.down();
      for (let i = 0; i < 40; i++)
        await p.mouse.move(box.x + 60 + i * 12, box.y + 100 + Math.sin(i / 3) * 40);
      await p.mouse.up();
    }
    await p.screenshot({ path: `${OUT}/sign-externe-signature.png` });
    await p.getByRole('button', { name: /Appliquer/ }).click();
    await p.waitForTimeout(2500);
    await p.screenshot({ path: `${OUT}/sign-externe-merci.png` });
    await p.close();
    // the four mobile screens: the same pages at 390 px
    const am = await login(browser, 'alice', phone);
    await shot(am, '/', 'mobile-suivi');
    await shot(am, '/new', 'mobile-demande');
    const bm = await login(browser, 'bob', phone);
    await shot(bm, '/?view=to-sign', 'mobile-a-signer');
    await shot(bm, `/requests/${quote}/sign`, 'mobile-signer');
    await browser.close();
    proxy.close();
    await t.stop();
    console.log('page errors:', errors.length ? errors : 'none');
  }, 240_000);
});
