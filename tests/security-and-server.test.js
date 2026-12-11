const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const SecurityGuard = require('../js/security.js');
const {
    createAppServer,
    resolveSafePath,
    getSecurityHeaders,
    createRateLimiter
} = require('../server.js');

function makeMockFile({ name, type, bytes }) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return {
        name,
        type,
        size: u8.byteLength,
        slice(start = 0, end = u8.byteLength) {
            const sub = u8.slice(start, end);
            return {
                async arrayBuffer() {
                    return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength);
                }
            };
        }
    };
}

function invokeServerHandler(server, method, url, remoteAddress = '127.0.0.1') {
    return new Promise((resolve) => {
        const req = new EventEmitter();
        req.method = method;
        req.url = url;
        req.socket = { remoteAddress };

        const chunks = [];
        const res = {
            statusCode: 200,
            headers: {},
            writeHead(code, headers = {}) {
                this.statusCode = code;
                for (const [k, v] of Object.entries(headers)) {
                    this.headers[k.toLowerCase()] = v;
                }
            },
            end(data) {
                if (data !== undefined && data !== null) {
                    chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
                }
                resolve({
                    statusCode: this.statusCode,
                    headers: this.headers,
                    body: Buffer.concat(chunks).toString('utf8')
                });
            }
        };

        server.emit('request', req, res);
    });
}

describe('SecurityGuard - Sanitización XSS y URLs', () => {
    it('escapa etiquetas HTML y payloads XSS comunes', () => {
        const payload = '<img src=x onerror="alert(`xss`)">';
        const escaped = SecurityGuard.escapeHtml(payload);
        assert.equal(escaped.includes('<'), false);
        assert.equal(escaped.includes('>'), false);
        assert.equal(escaped.includes('"'), false);
        assert.equal(escaped.includes('`'), false);
    });

    it('bloquea protocolos peligrosos y permite HTTPS válido', () => {
        assert.equal(SecurityGuard.validateSafeUrl('javascript:alert(1)'), null);
        assert.equal(SecurityGuard.validateSafeUrl('vbscript:msgbox(1)'), null);
        assert.equal(SecurityGuard.validateSafeUrl('data:text/html,<script>alert(1)</script>'), null);
        assert.equal(SecurityGuard.validateSafeUrl('file:///etc/passwd'), null);
        assert.equal(
            SecurityGuard.validateSafeUrl('https://example.com/clip.mp4'),
            'https://example.com/clip.mp4'
        );
    });

    it('bloquea data:image/svg+xml en imágenes y permite PNG base64', () => {
        const svgXss = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+';
        assert.equal(SecurityGuard.validateImageSrc(svgXss), SecurityGuard.DEFAULT_COVER_FALLBACK);

        const safePng = 'data:image/png;base64,iVBORw0KGgo=';
        assert.equal(SecurityGuard.validateImageSrc(safePng), safePng);
    });

    it('extrae IDs de YouTube de forma estricta y rechaza dominios falsos', () => {
        assert.equal(
            SecurityGuard.parseYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
            'dQw4w9WgXcQ'
        );
        assert.equal(
            SecurityGuard.parseYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=42'),
            'dQw4w9WgXcQ'
        );
        assert.equal(
            SecurityGuard.parseYouTubeVideoId('https://evil-youtube.com/watch?v=dQw4w9WgXcQ'),
            null
        );
        assert.equal(
            SecurityGuard.parseYouTubeVideoId('https://www.youtube.com/watch?v=B3akM3m_tz0&list=RDB3akM3m_tz0&start_radio=1'),
            'B3akM3m_tz0'
        );
        assert.equal(
            SecurityGuard.getSafeYouTubeEmbedUrl('dQw4w9WgXcQ'),
            'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&mute=1&rel=0&modestbranding=1&enablejsapi=1'
        );
        assert.equal(
            SecurityGuard.getSafeYouTubeEmbedUrl('B3akM3m_tz0', { muted: false, autoplay: true }),
            'https://www.youtube-nocookie.com/embed/B3akM3m_tz0?autoplay=1&mute=0&rel=0&modestbranding=1&enablejsapi=1'
        );
        assert.equal(SecurityGuard.getSafeYouTubeEmbedUrl('bad<script>'), null);
    });

    it('sanitiza handles de Instagram y slugs de estación', () => {
        assert.equal(SecurityGuard.sanitizeInstagramHandle('@banda_neon?next=evil'), '@banda_neonnextevil');
        assert.equal(SecurityGuard.sanitizeInstagramHandle(''), '');
        assert.equal(SecurityGuard.sanitizeSlug('  Metal Under 80s! '), 'metal-under-80s');
        assert.equal(SecurityGuard.sanitizeSlug('a'), '');
    });
});

describe('SecurityGuard - Detección de intentos de ataque', () => {
    it('reconoce inyección SQL, XSS y path traversal', () => {
        const casos = {
            sql_injection: ["x' OR '1'='1", "admin'--", '1; DROP TABLE songs', "' UNION SELECT email FROM profiles --", "'; SELECT pg_sleep(5); --"],
            xss: ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', 'javascript:alert(document.cookie)'],
            path_traversal: ['../../etc/passwd', '%2e%2e%2fwin.ini']
        };
        for (const [tipo, textos] of Object.entries(casos)) {
            for (const texto of textos) {
                assert.equal(SecurityGuard.detectAttackPattern(texto)?.type, tipo, texto);
            }
        }
    });

    it('no marca textos normales de bandas, canciones o búsquedas', () => {
        const normales = ['Los Transistores Neón', "Don't Stop Me Now", 'Rock & Roll ... en vivo', 'Synthwave <3 vibes',
            'Rock and roll or metal? Both = great', 'Select a band from the list', 'https://www.youtube.com/watch?v=0YHJoexs5TU', 'usuario@ejemplo.com'];
        for (const texto of normales) {
            assert.equal(SecurityGuard.detectAttackPattern(texto), null, texto);
        }
    });
});

describe('SecurityGuard - Detección de videoclips duplicados', () => {
    it('reconoce el mismo video de YouTube en cualquier formato de enlace', () => {
        const variants = [
            'https://www.youtube.com/watch?v=ba7YbGO2aq4',
            'https://www.youtube.com/watch?v=ba7YbGO2aq4&list=RDba7YbGO2aq4&start_radio=1',
            'https://www.youtube.com/watch?list=RDba7YbGO2aq4&v=ba7YbGO2aq4',
            'https://m.youtube.com/watch?v=ba7YbGO2aq4',
            'https://youtu.be/ba7YbGO2aq4?si=abc123',
            'https://www.youtube.com/shorts/ba7YbGO2aq4',
            'https://www.youtube-nocookie.com/embed/ba7YbGO2aq4?autoplay=1'
        ];
        for (const url of variants) {
            assert.equal(SecurityGuard.getVideoIdentityKey(url), 'yt:ba7YbGO2aq4', url);
        }
        assert.notEqual(
            SecurityGuard.getVideoIdentityKey('https://www.youtube.com/watch?v=0YHJoexs5TU'),
            SecurityGuard.getVideoIdentityKey('https://www.youtube.com/watch?v=ba7YbGO2aq4')
        );
    });

    it('normaliza enlaces directos a MP4 y rechaza valores inválidos', () => {
        assert.equal(
            SecurityGuard.getVideoIdentityKey('https://CDN.Example.com/clips/video.mp4?token=1'),
            SecurityGuard.getVideoIdentityKey('https://cdn.example.com/clips/video.mp4')
        );
        assert.notEqual(
            SecurityGuard.getVideoIdentityKey('https://cdn.example.com/clips/a.mp4'),
            SecurityGuard.getVideoIdentityKey('https://cdn.example.com/clips/b.mp4')
        );
        assert.equal(SecurityGuard.getVideoIdentityKey(''), null);
        assert.equal(SecurityGuard.getVideoIdentityKey('javascript:alert(1)'), null);
        assert.equal(SecurityGuard.getVideoIdentityKey(null), null);
    });
});

describe('SecurityGuard - Contraseñas, Anti-Fuerza Bruta y Magic Bytes', () => {
    it('rechaza contraseñas débiles y acepta contraseñas fuertes', () => {
        assert.equal(SecurityGuard.validatePasswordStrength('admin').valid, false);
        assert.equal(SecurityGuard.validatePasswordStrength('12345678').valid, false);
        assert.equal(SecurityGuard.validatePasswordStrength('banda123').valid, false);
        assert.equal(SecurityGuard.validatePasswordStrength('password123').valid, false);

        const strong = SecurityGuard.validatePasswordStrength('NeonTv2026!');
        assert.equal(strong.valid, true);
        assert.ok(strong.score >= 4);
    });

    it('detecta firmas binarias reales y bloquea archivos falsificados', async () => {
        const fakeJpg = makeMockFile({
            name: 'malicious.jpg',
            type: 'image/jpeg',
            bytes: Buffer.from('<script>alert(1)</script>')
        });
        const badRes = await SecurityGuard.validateUploadFile(fakeJpg, 'cover');
        assert.equal(badRes.valid, false);

        const svgFile = makeMockFile({
            name: 'logo.svg',
            type: 'image/svg+xml',
            bytes: Buffer.from('<svg></svg>')
        });
        const svgRes = await SecurityGuard.validateUploadFile(svgFile, 'cover');
        assert.equal(svgRes.valid, false);

        const realPng = makeMockFile({
            name: 'portada.png',
            type: 'image/png',
            bytes: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00]
        });
        const okPng = await SecurityGuard.validateUploadFile(realPng, 'cover');
        assert.equal(okPng.valid, true);
        assert.equal(okPng.signature, 'png');

        const realMp3 = makeMockFile({
            name: 'tema.mp3',
            type: 'audio/mpeg',
            bytes: [0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]
        });
        const okMp3 = await SecurityGuard.validateUploadFile(realMp3, 'audio');
        assert.equal(okMp3.valid, true);
        assert.equal(okMp3.signature, 'mp3');

        const realMp4 = makeMockFile({
            name: 'clip.mp4',
            type: 'video/mp4',
            bytes: [0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6D, 0x70, 0x34, 0x32]
        });
        const okMp4 = await SecurityGuard.validateUploadFile(realMp4, 'video');
        assert.equal(okMp4.valid, true);
        assert.equal(okMp4.signature, 'mp4');
    });

    it('bloquea tras 5 intentos fallidos y se reinicia tras éxito', () => {
        const guard = new SecurityGuard.LoginBruteForceGuard('test_guard_key');
        const t0 = 1000000;
        for (let i = 0; i < 4; i++) {
            const fail = guard.recordFailure(t0 + i * 100);
            assert.equal(fail.triggeredLockout, false);
        }
        const fifth = guard.recordFailure(t0 + 500);
        assert.equal(fifth.triggeredLockout, true);
        assert.equal(guard.canAttempt(t0 + 1000).allowed, false);

        guard.reset();
        assert.equal(guard.canAttempt(t0 + 1000).allowed, true);
    });
});

describe('Server.js - Seguridad HTTP, Path Traversal y Rate Limiting', () => {
    const projectRoot = path.resolve(__dirname, '..');

    it('bloquea Path Traversal, archivos ocultos y ficheros internos', () => {
        assert.equal(resolveSafePath('/../../etc/passwd', projectRoot).errorStatus, 403);
        assert.equal(resolveSafePath('/%2e%2e/server.js', projectRoot).errorStatus, 403);
        assert.equal(resolveSafePath('/.git/config', projectRoot).errorStatus, 403);
        assert.equal(resolveSafePath('/.env', projectRoot).errorStatus, 403);
        assert.equal(resolveSafePath('/server.js', projectRoot).errorStatus, 403);
        assert.equal(resolveSafePath('/supabase-setup.sql', projectRoot).errorStatus, 403);
        assert.equal(resolveSafePath('/package.json', projectRoot).errorStatus, 403);
        assert.equal(resolveSafePath('/tests/security-and-server.test.js', projectRoot).errorStatus, 403);
        assert.equal(resolveSafePath('/supabase/config.toml', projectRoot).errorStatus, 403);
        assert.equal(resolveSafePath('/supabase/migrations/20261112000000_cyber_mtv_v3_security.sql', projectRoot).errorStatus, 403);
        assert.equal(resolveSafePath('/.env.example', projectRoot).errorStatus, 403);
        assert.equal(resolveSafePath('/index.html\0.png', projectRoot).errorStatus, 400);

        const okIndex = resolveSafePath('/', projectRoot);
        assert.equal(okIndex.errorStatus, undefined);
        assert.ok(okIndex.filePath.endsWith('index.html'));

        const okJs = resolveSafePath('/js/security.js?v=2026_v3', projectRoot);
        assert.equal(okJs.errorStatus, undefined);
        assert.equal(okJs.contentType, 'application/javascript; charset=UTF-8');
    });

    it('incluye CSP estricta sin unsafe-inline en script-src', () => {
        const headers = getSecurityHeaders('text/html; charset=UTF-8');
        assert.equal(headers['X-Content-Type-Options'], 'nosniff');
        assert.equal(headers['X-Frame-Options'], 'DENY');
        assert.equal(headers['Access-Control-Allow-Origin'], undefined);
        assert.ok(headers['Content-Security-Policy'].includes("object-src 'none'"));
        assert.ok(headers['Content-Security-Policy'].includes("script-src 'self' https://cdn.jsdelivr.net;"));
    });

    it('limita exceso de peticiones por IP', () => {
        const check = createRateLimiter(3, 60000);
        assert.equal(check('10.0.0.1').allowed, true);
        assert.equal(check('10.0.0.1').allowed, true);
        assert.equal(check('10.0.0.1').allowed, true);
        const blocked = check('10.0.0.1');
        assert.equal(blocked.allowed, false);
        assert.ok(blocked.retryAfterSec >= 1);
    });

    it('atiende rutas válidas y bloquea rutas/métodos peligrosos en createAppServer', async () => {
        const server = createAppServer(projectRoot);

        const home = await invokeServerHandler(server, 'GET', '/');
        assert.equal(home.statusCode, 200);
        assert.equal(home.headers['x-frame-options'], 'DENY');
        assert.equal(home.headers['x-content-type-options'], 'nosniff');
        assert.ok(home.body.includes('CYBER'));

        const sqlLeak = await invokeServerHandler(server, 'GET', '/supabase-setup.sql');
        assert.equal(sqlLeak.statusCode, 403);

        const gitLeak = await invokeServerHandler(server, 'GET', '/.git/HEAD');
        assert.equal(gitLeak.statusCode, 403);

        const postMethod = await invokeServerHandler(server, 'POST', '/');
        assert.equal(postMethod.statusCode, 405);

        const missing = await invokeServerHandler(server, 'GET', '/js/does-not-exist.js');
        assert.equal(missing.statusCode, 404);
    });
});

describe('Integridad HTML/JS y Cumplimiento CSP', () => {
    const projectRoot = path.resolve(__dirname, '..');
    const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');

    it('index.html no contiene scripts inline ni atributos on*= inline ni credenciales demo', () => {
        const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/gi)];
        assert.equal(inlineScripts.length, 0);

        const inlineHandlers = [...html.matchAll(/\son[a-z]+\s*=/gi)];
        assert.equal(inlineHandlers.length, 0);

        assert.equal(html.includes('data-pass="admin"'), false);
        assert.equal(html.includes('admin@mtv.com'), false);
    });

    it('todos los getElementById estáticos de js/*.js existen en index.html', () => {
        const jsDir = path.join(projectRoot, 'js');
        const jsFiles = fs.readdirSync(jsDir).filter(f => f.endsWith('.js'));
        const missingIds = [];

        for (const file of jsFiles) {
            const content = fs.readFileSync(path.join(jsDir, file), 'utf8');
            const matches = content.matchAll(/document\.getElementById\(\s*['"]([a-zA-Z0-9_-]+)['"]\s*\)/g);
            for (const m of matches) {
                const id = m[1];
                if (!html.includes(`id="${id}"`) && !html.includes(`id='${id}'`)) {
                    missingIds.push(`${file}: #${id}`);
                }
            }
        }

        assert.deepEqual(missingIds, []);
    });

    it('todos los recursos locales enlazados en index.html existen y pasan resolveSafePath', () => {
        const assetMatches = [
            ...html.matchAll(/<script[^>]+src="([^"]+)"/gi),
            ...html.matchAll(/<link[^>]+href="([^"]+)"/gi)
        ];

        for (const m of assetMatches) {
            const ref = m[1];
            if (ref.startsWith('http://') || ref.startsWith('https://')) continue;
            const resolved = resolveSafePath('/' + ref.replace(/^\/+/, ''), projectRoot);
            assert.equal(resolved.errorStatus, undefined, `Asset bloqueado: ${ref}`);
            assert.equal(fs.existsSync(resolved.filePath), true, `Asset faltante: ${ref}`);
        }
    });

    it('supabaseClient.js apunta al proyecto oeivazrgsigawccjchkj sin exponer secretos privados', () => {
        const clientJs = fs.readFileSync(path.join(projectRoot, 'js/supabaseClient.js'), 'utf8');
        assert.ok(clientJs.includes('https://oeivazrgsigawccjchkj.supabase.co'));
        assert.ok(clientJs.includes('sb_publishable_sLHL_Xv83OXpXci-24HIOA_eml8xAFr'));
        assert.equal(clientJs.includes('service_role'), false);
        assert.equal(clientJs.includes('postgresql://'), false);

        const rootSql = fs.readFileSync(path.join(projectRoot, 'supabase-setup.sql'), 'utf8').replace(/\r\n/g, '\n'); // independiente de CRLF/LF del checkout
        // supabase-setup.sql = todas las migraciones en orden (para instalar de una vez en el SQL Editor)
        const migrationsDir = path.join(projectRoot, 'supabase/migrations');
        const migrationSql = fs.readdirSync(migrationsDir)
            .filter(f => f.endsWith('.sql'))
            .sort()
            .map(f => fs.readFileSync(path.join(migrationsDir, f), 'utf8').replace(/\r\n/g, '\n'))
            .join('\n');
        assert.equal(migrationSql, rootSql);
        assert.ok(rootSql.includes('CREATE UNIQUE INDEX IF NOT EXISTS songs_unique_video_key_idx'));

        // Endurecimiento: correo inmutable, límites anti-abuso y sin listado público de Storage
        assert.ok(rootSql.includes('NEW.email := COALESCE((SELECT u.email FROM auth.users u WHERE u.id = OLD.id), OLD.email)'));
        assert.ok(rootSql.includes("public.rate_limit_allow('play:any', 60, INTERVAL '1 hour')"));
        assert.ok(rootSql.includes("public.rate_limit_allow('audit:anon', 20, INTERVAL '10 minutes')"));
        assert.ok(rootSql.includes('REVOKE ALL ON FUNCTION public.rate_limit_allow(TEXT, INT, INTERVAL) FROM PUBLIC, anon, authenticated'));
        const lastPublicListing = rootSql.lastIndexOf('CREATE POLICY "Lectura publica media MTV"');
        const dropPublicListing = rootSql.lastIndexOf('DROP POLICY IF EXISTS "Lectura publica media MTV"');
        assert.ok(dropPublicListing > lastPublicListing, 'la política de listado público debe quedar eliminada al final');
        // Registro de IPs: solo admin las lee, visitas limitadas y retención de 90 días
        assert.ok(rootSql.includes('CREATE TRIGGER trg_stamp_audit_request_info'));
        assert.ok(rootSql.includes('REVOKE ALL ON public.site_visits FROM anon'));
        assert.ok(rootSql.includes('USING (public.is_admin())'));
        assert.ok(rootSql.includes("public.rate_limit_allow('visit', 1, INTERVAL '30 minutes')"));
        assert.ok(rootSql.includes("WHERE created_at < now() - INTERVAL '90 days'"));
        assert.ok(rootSql.includes('REVOKE ALL ON FUNCTION public.request_client_ip() FROM PUBLIC, anon, authenticated'));
        assert.ok(rootSql.includes('ALTER COLUMN audio_url DROP NOT NULL'));
        assert.ok(rootSql.includes("'band-4'"));
        assert.ok(rootSql.includes("'song-4'"));
        assert.ok(rootSql.includes('B3akM3m_tz0'));

        const dbJs = fs.readFileSync(path.join(projectRoot, 'js/db.js'), 'utf8');
        assert.ok(dbJs.includes('B3akM3m_tz0'));
        assert.ok(dbJs.includes("'song-4'"));
    });
});
