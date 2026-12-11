/* ==========================================================================
   NEON TV SECURITY GUARD MODULE
   XSS Sanitization, URL Allowlisting, File Magic-Byte Verification,
   Password Policy & Anti-Brute-Force Rate Limiting
   ========================================================================== */

(function (globalScope) {
    'use strict';

    const DEFAULT_COVER_FALLBACK = 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=400&q=80';

    const HTML_ESCAPE_MAP = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
        '`': '&#96;',
        '/': '&#x2F;'
    };

    const COMMON_WEAK_PASSWORDS = new Set([
        'password', 'password123', '12345678', '123456789', '1234567890',
        'qwerty123', 'admin123', 'admin1234', 'letmein123', 'welcome123',
        'banda123', 'oyente123', 'cybermtv', 'abc12345'
    ]);

    const FILE_LIMITS = {
        cover: {
            maxBytes: 5 * 1024 * 1024, // 5 MB
            label: 'imagen de portada (máx. 5 MB)',
            allowedExts: new Set(['jpg', 'jpeg', 'png', 'webp']),
            allowedMimes: new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']),
            allowedSignatures: new Set(['jpeg', 'png', 'webp'])
        },
        audio: {
            maxBytes: 25 * 1024 * 1024, // 25 MB
            label: 'archivo de audio (máx. 25 MB)',
            allowedExts: new Set(['mp3', 'wav', 'ogg', 'm4a', 'aac', 'webm']),
            allowedMimes: new Set([
                'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/wave', 'audio/x-wav',
                'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/x-m4a', 'audio/aac'
            ]),
            allowedSignatures: new Set(['mp3', 'wav', 'ogg', 'webm', 'mp4', 'aac'])
        },
        video: {
            maxBytes: 50 * 1024 * 1024, // 50 MB (límite estándar Storage)
            label: 'videoclip (máx. 50 MB)',
            allowedExts: new Set(['mp4', 'webm']),
            allowedMimes: new Set(['video/mp4', 'video/webm']),
            allowedSignatures: new Set(['mp4', 'webm'])
        }
    };

    function escapeHtml(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[&<>"'`/]/g, char => HTML_ESCAPE_MAP[char]);
    }

    // ----------------------------------------------------------------------
    // DETECCIÓN DE INTENTOS DE ATAQUE ESCRITOS EN FORMULARIOS
    // La app no arma SQL ni HTML con texto, así que esto no "protege": sirve
    // para registrar y señalar a quien intenta atacar.
    // ----------------------------------------------------------------------
    const ATTACK_PATTERNS = [
        {
            type: 'sql_injection',
            label: 'Inyección SQL',
            regex: /(['"`])\s*(or|and)\s+(['"`]?\w*['"`]?\s*(=|like|<|>)|\d+\s*=\s*\d+|true\b)|\bunion\b[\s\S]{0,20}\bselect\b|;\s*(drop|delete|truncate|alter|insert|update|create|exec)\b|\b(pg_sleep|sleep|benchmark|waitfor\s+delay)\s*\(|\binformation_schema\b|\bpg_catalog\b|\bxp_cmdshell\b|['"`]\s*(--|#|\/\*)|\bselect\b[\s\S]{1,80}\bfrom\b[\s\S]{1,40}\b(users|profiles|auth|pg_\w+)\b/i
        },
        {
            type: 'xss',
            label: 'XSS (inyección de código)',
            regex: /<\s*\/?\s*(script|iframe|object|embed|svg|img|body|style|link|meta|base)\b|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|\bon(error|load|click|mouse\w+|focus|blur|animation\w*)\s*=|document\s*\.\s*(cookie|domain)|\beval\s*\(|\balert\s*\(/i
        },
        {
            type: 'path_traversal',
            label: 'Path traversal',
            regex: /\.\.[\/\\]|%2e%2e(%2f|%5c|\/|\\)|\/etc\/(passwd|shadow)|\bwin\.ini\b|\bboot\.ini\b/i
        }
    ];

    function detectAttackPattern(value) {
        if (value === null || value === undefined) return null;
        const text = String(value).slice(0, 2000);
        if (text.length < 4) return null;
        for (const pattern of ATTACK_PATTERNS) {
            if (pattern.regex.test(text)) return { type: pattern.type, label: pattern.label };
        }
        return null;
    }

    function getAttackLabel(type) {
        return ATTACK_PATTERNS.find(p => p.type === type)?.label || null;
    }

    function sanitizeText(value, maxLength = 200, options = {}) {
        if (value === null || value === undefined) return '';
        const { allowNewlines = false } = options;
        let text = String(value);
        // Eliminar caracteres de control peligrosos y caracteres de dirección bidi
        if (allowNewlines) {
            text = text.replace(/[\u0000-\u0009\u000B-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '');
        } else {
            text = text.replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, ' ');
        }
        text = text.trim();
        if (!allowNewlines) {
            text = text.replace(/\s{2,}/g, ' ');
        }
        if (maxLength > 0 && text.length > maxLength) {
            text = text.slice(0, maxLength).trim();
        }
        return text;
    }

    function sanitizeSlug(value, maxLength = 40) {
        if (!value || typeof value !== 'string') return '';
        const clean = value
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim()
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, maxLength);
        return /^[a-z0-9-]{2,40}$/.test(clean) ? clean : '';
    }

    function sanitizeInstagramHandle(handle) {
        if (!handle || typeof handle !== 'string') return '';
        const clean = handle.trim().replace(/^@+/, '').replace(/[^a-zA-Z0-9._]/g, '').slice(0, 30);
        return clean ? `@${clean}` : '';
    }

    function validateSafeUrl(rawUrl, options = {}) {
        const { allowHttp = true, allowBlob = false } = options;
        if (!rawUrl || typeof rawUrl !== 'string') return null;
        const trimmed = rawUrl.trim();
        if (!trimmed || trimmed.length > 2048) return null;

        if (allowBlob && trimmed.startsWith('blob:')) {
            return trimmed;
        }

        try {
            const parsed = new URL(trimmed);
            const protocol = parsed.protocol.toLowerCase();
            if (protocol === 'https:') return parsed.href;
            if (allowHttp && protocol === 'http:') return parsed.href;
            return null;
        } catch {
            return null;
        }
    }

    function validateImageSrc(rawSrc, fallback = DEFAULT_COVER_FALLBACK) {
        if (!rawSrc || typeof rawSrc !== 'string') return fallback;
        const trimmed = rawSrc.trim();
        if (!trimmed || trimmed.length > 200000) return fallback;

        if (trimmed.startsWith('blob:')) return trimmed;

        // Permitir exclusivamente imágenes raster en base64 (bloquear SVG por riesgo XSS)
        if (/^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
            return trimmed;
        }

        const safeHttp = validateSafeUrl(trimmed, { allowHttp: true });
        return safeHttp || fallback;
    }

    function parseYouTubeVideoId(rawUrl) {
        if (!rawUrl || typeof rawUrl !== 'string') return null;
        let parsed;
        try {
            parsed = new URL(rawUrl.trim());
        } catch {
            return null;
        }

        const host = parsed.hostname.toLowerCase();
        const allowedHosts = new Set([
            'youtube.com',
            'www.youtube.com',
            'm.youtube.com',
            'youtu.be',
            'www.youtube-nocookie.com'
        ]);
        if (!allowedHosts.has(host)) return null;

        let candidate = '';
        if (host === 'youtu.be') {
            candidate = parsed.pathname.replace(/^\/+/, '').split('/')[0];
        } else if (parsed.pathname === '/watch') {
            candidate = parsed.searchParams.get('v') || '';
        } else if (parsed.pathname.startsWith('/embed/')) {
            candidate = parsed.pathname.split('/')[2] || '';
        } else if (parsed.pathname.startsWith('/shorts/')) {
            candidate = parsed.pathname.split('/')[2] || '';
        }

        return /^[a-zA-Z0-9_-]{11}$/.test(candidate) ? candidate : null;
    }

    /**
     * Clave única de un videoclip para detectar duplicados:
     * - YouTube: "yt:<ID>" (iguala watch?v=, youtu.be, shorts, embed, &list=, etc.)
     * - Enlace directo: "url:<host><ruta>" sin parámetros ni mayúsculas en el host.
     * Debe coincidir con public.song_video_key() en supabase-setup.sql.
     */
    function getVideoIdentityKey(rawUrl) {
        if (!rawUrl || typeof rawUrl !== 'string') return null;
        const ytId = parseYouTubeVideoId(rawUrl);
        if (ytId) return `yt:${ytId}`;
        try {
            const parsed = new URL(rawUrl.trim());
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
            return `url:${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/+$/, '')}`;
        } catch {
            return null;
        }
    }

    function getSafeYouTubeEmbedUrl(videoId, options = {}) {
        const { muted = true, autoplay = true } = options;
        if (!/^[a-zA-Z0-9_-]{11}$/.test(String(videoId || ''))) return null;
        const ap = autoplay ? '1' : '0';
        const mt = muted ? '1' : '0';
        return `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=${ap}&mute=${mt}&rel=0&modestbranding=1&enablejsapi=1`;
    }

    function validatePasswordStrength(password) {
        const value = typeof password === 'string' ? password : '';
        const issues = [];

        if (value.length < 8) issues.push('Mínimo 8 caracteres');
        if (value.length > 128) issues.push('Máximo 128 caracteres');
        if (!/[a-z]/.test(value)) issues.push('Al menos 1 letra minúscula');
        if (!/[A-Z]/.test(value)) issues.push('Al menos 1 letra mayúscula');
        if (!/[0-9]/.test(value)) issues.push('Al menos 1 número');
        if (COMMON_WEAK_PASSWORDS.has(value.toLowerCase())) {
            issues.push('Contraseña demasiado común');
        }

        let score = 0;
        if (value.length >= 8) score += 1;
        if (value.length >= 12) score += 1;
        if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score += 1;
        if (/[0-9]/.test(value)) score += 1;
        if (/[^a-zA-Z0-9]/.test(value)) score += 1;

        if (COMMON_WEAK_PASSWORDS.has(value.toLowerCase())) {
            score = Math.min(score, 1);
        }

        const labels = ['Muy débil', 'Débil', 'Aceptable', 'Segura', 'Muy segura', 'Blindada'];
        return {
            valid: issues.length === 0,
            score,
            label: labels[Math.min(score, labels.length - 1)],
            issues
        };
    }

    function detectFileSignature(bytes) {
        if (!bytes || bytes.length < 4) return 'unknown';

        // PNG: 89 50 4E 47 0D 0A 1A 0A
        if (bytes.length >= 8 &&
            bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
            bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) {
            return 'png';
        }

        // JPEG: FF D8 FF
        if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
            return 'jpeg';
        }

        // RIFF containers: WEBP or WAVE
        if (bytes.length >= 12 &&
            bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
            if (bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
                return 'webp';
            }
            if (bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45) {
                return 'wav';
            }
        }

        // OGG: OggS
        if (bytes[0] === 0x4F && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
            return 'ogg';
        }

        // WebM / Matroska EBML: 1A 45 DF A3
        if (bytes[0] === 0x1A && bytes[1] === 0x45 && bytes[2] === 0xDF && bytes[3] === 0xA3) {
            return 'webm';
        }

        // MP4 / M4A ISO Base Media: "ftyp" at offset 4..7
        if (bytes.length >= 8 &&
            bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
            return 'mp4';
        }

        // MP3 with ID3 tag: 49 44 33
        if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
            return 'mp3';
        }

        // AAC ADTS frame sync (must check before generic MPEG sync)
        if (bytes[0] === 0xFF && (bytes[1] & 0xF6) === 0xF0) {
            return 'aac';
        }

        // Raw MP3 frame sync
        if (bytes[0] === 0xFF && (bytes[1] & 0xE0) === 0xE0) {
            return 'mp3';
        }

        return 'unknown';
    }

    async function readHeaderBytes(file, length = 16) {
        if (!file || typeof file.slice !== 'function') return new Uint8Array(0);
        const slice = file.slice(0, length);
        if (typeof slice.arrayBuffer === 'function') {
            const buffer = await slice.arrayBuffer();
            return new Uint8Array(buffer);
        }
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(new Uint8Array(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsArrayBuffer(slice);
        });
    }

    async function validateUploadFile(file, category) {
        const policy = FILE_LIMITS[category];
        if (!policy) {
            return { valid: false, reason: 'Categoría de archivo no reconocida.' };
        }
        if (!file || typeof file.name !== 'string') {
            return { valid: false, reason: 'Archivo inválido.' };
        }
        if (!file.size || file.size <= 0) {
            return { valid: false, reason: 'El archivo está vacío.' };
        }
        if (file.size > policy.maxBytes) {
            const mb = (policy.maxBytes / (1024 * 1024)).toFixed(0);
            return { valid: false, reason: `El archivo excede el máximo permitido (${mb} MB).` };
        }

        const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
        if (!policy.allowedExts.has(ext)) {
            return { valid: false, reason: `Extensión ".${ext || '?'}" bloqueada por seguridad para ${policy.label}.` };
        }

        const mime = (file.type || '').toLowerCase();
        if (mime && !policy.allowedMimes.has(mime)) {
            return { valid: false, reason: `Tipo MIME "${mime}" no permitido para ${policy.label}.` };
        }

        const headerBytes = await readHeaderBytes(file, 16);
        const signature = detectFileSignature(headerBytes);
        if (!policy.allowedSignatures.has(signature)) {
            return {
                valid: false,
                reason: `La firma binaria del archivo (${signature}) no coincide con un archivo real de tipo ${category}.`
            };
        }

        return {
            valid: true,
            ext,
            signature,
            mime: mime || `${category}/${signature}`
        };
    }

    class LoginBruteForceGuard {
        constructor(storageKey = 'cybermtv_auth_guard') {
            this.storageKey = storageKey;
            this.maxAttempts = 5;
            this.windowMs = 10 * 60 * 1000;
            this.baseLockMs = 60 * 1000;
            this.memoryState = null;
        }

        readState() {
            try {
                if (typeof window !== 'undefined' && window.localStorage) {
                    const raw = window.localStorage.getItem(this.storageKey);
                    if (raw) return JSON.parse(raw);
                }
            } catch {
                // fallback a memoria
            }
            return this.memoryState || { failures: 0, firstFailureAt: 0, lockedUntil: 0, lockCount: 0 };
        }

        writeState(state) {
            this.memoryState = state;
            try {
                if (typeof window !== 'undefined' && window.localStorage) {
                    window.localStorage.setItem(this.storageKey, JSON.stringify(state));
                }
            } catch {
                // ignore storage errors
            }
        }

        canAttempt(now = Date.now()) {
            const state = this.readState();
            if (state.lockedUntil && now < state.lockedUntil) {
                return {
                    allowed: false,
                    remainingSeconds: Math.ceil((state.lockedUntil - now) / 1000)
                };
            }
            return { allowed: true, remainingSeconds: 0 };
        }

        recordFailure(now = Date.now()) {
            const state = this.readState();
            if (!state.firstFailureAt || now - state.firstFailureAt > this.windowMs) {
                state.failures = 0;
                state.firstFailureAt = now;
            }
            state.failures += 1;

            let triggeredLockout = false;
            if (state.failures >= this.maxAttempts) {
                state.lockCount = (state.lockCount || 0) + 1;
                const lockDuration = Math.min(this.baseLockMs * Math.pow(2, state.lockCount - 1), 300 * 1000);
                state.lockedUntil = now + lockDuration;
                state.failures = 0;
                triggeredLockout = true;
            }

            this.writeState(state);
            return {
                triggeredLockout,
                attemptsRemaining: triggeredLockout ? 0 : Math.max(0, this.maxAttempts - state.failures),
                lockedUntil: state.lockedUntil || 0
            };
        }

        reset() {
            this.writeState({ failures: 0, firstFailureAt: 0, lockedUntil: 0, lockCount: 0 });
        }
    }

    function createActionCooldown(cooldownMs = 2500) {
        const timestamps = new Map();
        return function canRun(actionKey) {
            const now = Date.now();
            const last = timestamps.get(actionKey) || 0;
            if (now - last < cooldownMs) {
                return false;
            }
            timestamps.set(actionKey, now);
            return true;
        };
    }

    const SecurityGuard = {
        DEFAULT_COVER_FALLBACK,
        FILE_LIMITS,
        escapeHtml,
        sanitizeText,
        sanitizeSlug,
        sanitizeInstagramHandle,
        validateSafeUrl,
        validateImageSrc,
        parseYouTubeVideoId,
        getVideoIdentityKey,
        getSafeYouTubeEmbedUrl,
        validatePasswordStrength,
        detectFileSignature,
        validateUploadFile,
        detectAttackPattern,
        getAttackLabel,
        LoginBruteForceGuard,
        loginGuard: new LoginBruteForceGuard(),
        canSubmitAction: createActionCooldown(2500)
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = SecurityGuard;
    }
    if (globalScope) {
        globalScope.SecurityGuard = SecurityGuard;
    }
})(typeof window !== 'undefined' ? window : globalThis);
