const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.resolve(__dirname);

const ALLOWED_MIME_TYPES = {
    '.html': 'text/html; charset=UTF-8',
    '.css': 'text/css; charset=UTF-8',
    '.js': 'application/javascript; charset=UTF-8',
    '.json': 'application/json; charset=UTF-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm'
};

// Archivos y carpetas internos que nunca deben servirse por HTTP
const BLOCKED_BASENAMES = new Set([
    'server.js',
    'package.json',
    'package-lock.json',
    'supabase-setup.sql',
    '.gitignore',
    '.env'
]);

const BLOCKED_TOP_DIRS = new Set([
    '.git',
    'node_modules',
    'tests',
    'supabase'
]);

const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 240;

/**
 * Construye las cabeceras de ciberseguridad HTTP para cada respuesta.
 */
function getSecurityHeaders(contentType) {
    const cspDirectives = [
        "default-src 'self'",
        "script-src 'self' https://cdn.jsdelivr.net",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com",
        "font-src 'self' https://fonts.gstatic.com https://cdnjs.cloudflare.com",
        "img-src 'self' https: data: blob:",
        "media-src 'self' https: blob:",
        "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
        "frame-src https://www.youtube-nocookie.com https://www.youtube.com",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'"
    ];

    return {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'X-XSS-Protection': '0',
        'Content-Security-Policy': cspDirectives.join('; ')
    };
}

/**
 * Resuelve y valida una ruta URL evitando Path Traversal y acceso a archivos internos.
 */
function resolveSafePath(rawUrl, rootDir = PUBLIC_DIR) {
    if (!rawUrl || typeof rawUrl !== 'string') {
        return { errorStatus: 400, errorMessage: 'Bad Request' };
    }

    const urlWithoutQuery = rawUrl.split('?')[0].split('#')[0];
    let decodedPath;
    try {
        decodedPath = decodeURIComponent(urlWithoutQuery);
    } catch {
        return { errorStatus: 400, errorMessage: 'Malformed URL encoding' };
    }

    // Rechazar null bytes o backslashes tipo Windows
    if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
        return { errorStatus: 400, errorMessage: 'Invalid path characters' };
    }

    const normalizedPosix = path.posix.normalize(decodedPath);
    if (normalizedPosix.includes('..')) {
        return { errorStatus: 403, errorMessage: 'Forbidden' };
    }

    const relativeTarget = normalizedPosix === '/' ? 'index.html' : normalizedPosix.replace(/^\/+/, '');
    const segments = relativeTarget.split('/').filter(Boolean);

    if (segments.length === 0) {
        return { errorStatus: 403, errorMessage: 'Forbidden' };
    }

    // Bloquear dotfiles (.git, .env, etc.) y directorios internos
    if (segments.some(seg => seg.startsWith('.'))) {
        return { errorStatus: 403, errorMessage: 'Forbidden' };
    }

    if (BLOCKED_TOP_DIRS.has(segments[0].toLowerCase())) {
        return { errorStatus: 403, errorMessage: 'Forbidden' };
    }

    const basename = segments[segments.length - 1].toLowerCase();
    if (BLOCKED_BASENAMES.has(basename)) {
        return { errorStatus: 403, errorMessage: 'Forbidden' };
    }

    const extname = path.extname(basename).toLowerCase();
    if (!ALLOWED_MIME_TYPES[extname]) {
        return { errorStatus: 403, errorMessage: 'File type not permitted' };
    }

    const resolvedRoot = path.resolve(rootDir);
    const resolvedPath = path.resolve(resolvedRoot, relativeTarget);

    if (resolvedPath !== resolvedRoot && !resolvedPath.startsWith(resolvedRoot + path.sep)) {
        return { errorStatus: 403, errorMessage: 'Forbidden' };
    }

    return {
        filePath: resolvedPath,
        contentType: ALLOWED_MIME_TYPES[extname]
    };
}

/**
 * Crea un limitador de peticiones por IP con ventana deslizante.
 */
function createRateLimiter(maxRequests = RATE_LIMIT_MAX_REQUESTS, windowMs = RATE_LIMIT_WINDOW_MS) {
    const store = new Map();

    return function isAllowed(ip) {
        const key = ip || 'unknown';
        const now = Date.now();
        let entry = store.get(key);

        if (!entry || now > entry.resetAt) {
            entry = { count: 1, resetAt: now + windowMs };
            store.set(key, entry);
            // Limpieza periódica simple para evitar fuga de memoria
            if (store.size > 5000) {
                for (const [k, v] of store.entries()) {
                    if (now > v.resetAt) store.delete(k);
                }
            }
            return { allowed: true, retryAfterSec: 0 };
        }

        entry.count += 1;
        if (entry.count > maxRequests) {
            const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
            return { allowed: false, retryAfterSec };
        }

        return { allowed: true, retryAfterSec: 0 };
    };
}

function sendPlainError(res, statusCode, message, extraHeaders = {}) {
    res.writeHead(statusCode, {
        ...getSecurityHeaders('text/plain; charset=UTF-8'),
        ...extraHeaders
    });
    res.end(message, 'utf-8');
}

function createAppServer(rootDir = PUBLIC_DIR) {
    const checkRateLimit = createRateLimiter();

    return http.createServer((req, res) => {
        const clientIp = req.socket?.remoteAddress || 'unknown';
        const rate = checkRateLimit(clientIp);
        if (!rate.allowed) {
            sendPlainError(res, 429, 'Too Many Requests', { 'Retry-After': String(rate.retryAfterSec) });
            return;
        }

        if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendPlainError(res, 405, 'Method Not Allowed', { 'Allow': 'GET, HEAD' });
            return;
        }

        const resolved = resolveSafePath(req.url, rootDir);
        if (resolved.errorStatus) {
            sendPlainError(res, resolved.errorStatus, resolved.errorMessage);
            return;
        }

        fs.readFile(resolved.filePath, (err, content) => {
            if (err) {
                if (err.code === 'ENOENT' || err.code === 'EISDIR') {
                    sendPlainError(res, 404, '404 Not Found');
                } else {
                    sendPlainError(res, 500, 'Internal Server Error');
                }
                return;
            }

            res.writeHead(200, getSecurityHeaders(resolved.contentType));
            if (req.method === 'HEAD') {
                res.end();
            } else {
                res.end(content);
            }
        });
    });
}

if (require.main === module) {
    const server = createAppServer(PUBLIC_DIR);
    server.listen(PORT, HOST, () => {
        console.log(`Cyber-MTV Secure Server running at http://${HOST}:${PORT}/`);
    });
}

module.exports = {
    createAppServer,
    resolveSafePath,
    getSecurityHeaders,
    createRateLimiter
};
