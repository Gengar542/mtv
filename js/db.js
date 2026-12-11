/* ==========================================================================
   PERSISTENCIA CLOUD SEGURA: SUPABASE POSTGRESQL + STORAGE + INDEXEDDB CACHE
   ========================================================================== */

const DB_NAME = 'SpotifyMTVDB';
const DB_VERSION = 3;

const STORAGE_BUCKETS = {
    cover: 'mtv-covers',
    audio: 'mtv-audio',
    video: 'mtv-videos'
};

class StationDB {
    constructor() {
        this.db = null;
        this.lastSupabaseError = null;
    }

    async init() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);

            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                if (!db.objectStoreNames.contains('stations')) {
                    db.createObjectStore('stations', { keyPath: 'id' });
                }
                if (!db.objectStoreNames.contains('bands')) {
                    const bandStore = db.createObjectStore('bands', { keyPath: 'id' });
                    bandStore.createIndex('stationId', 'stationId', { unique: false });
                }
                if (!db.objectStoreNames.contains('songs')) {
                    const songStore = db.createObjectStore('songs', { keyPath: 'id' });
                    songStore.createIndex('stationId', 'stationId', { unique: false });
                    songStore.createIndex('bandId', 'bandId', { unique: false });
                }
            };

            request.onsuccess = async (event) => {
                this.db = event.target.result;
                await this.seedLocalFallbackIfEmpty();
                resolve(this.db);
            };

            request.onerror = (event) => {
                console.error('IndexedDB error:', event.target.error);
                reject(event.target.error);
            };
        });
    }

    normalizeRecord(storeName, item) {
        if (!item) return null;
        const base = {
            ...item,
            stationId: item.station_id ?? item.stationId ?? null,
            bandId: item.band_id ?? item.bandId ?? null,
            bandName: item.band_name ?? item.bandName ?? '',
            audioUrl: item.audio_url ?? item.audioUrl ?? null,
            videoUrl: item.video_url ?? item.videoUrl ?? null,
            ownerId: item.owner_id ?? item.ownerId ?? null,
            likesCount: Number(item.likes_count ?? item.likesCount ?? 0),
            playsCount: Number(item.plays_count ?? item.playsCount ?? 0),
            status: item.status || 'approved',
            createdAt: item.created_at ?? item.createdAt ?? null
        };

        if (storeName === 'bands' || storeName === 'songs' || storeName === 'stations') {
            base.cover = SecurityGuard.validateImageSrc(base.cover, SecurityGuard.DEFAULT_COVER_FALLBACK);
        }
        return base;
    }

    async getAll(storeName, options = {}) {
        const { includeModerated = false } = options;

        if (typeof supabaseClient !== 'undefined' && supabaseClient) {
            try {
                const { data, error } = await supabaseClient
                    .from(storeName)
                    .select('*')
                    .order('created_at', { ascending: true })
                    .order('id', { ascending: true }); // desempate estable si comparten fecha

                if (!error && Array.isArray(data)) {
                    this.lastSupabaseError = null;
                    const normalized = data
                        .map(item => this.normalizeRecord(storeName, item))
                        .filter(item => includeModerated || item.status !== 'rejected');

                    // Sincronizar caché local sin bloqueos
                    this.replaceLocalCache(storeName, normalized).catch(() => {});
                    return normalized;
                }
                this.lastSupabaseError = error;
            } catch (err) {
                this.lastSupabaseError = err;
                console.warn(`Supabase fetch fallback a caché local (${storeName}):`, err);
            }
        }

        const localItems = await this.getAllLocal(storeName);
        return localItems
            .map(item => this.normalizeRecord(storeName, item))
            .filter(item => includeModerated || item.status !== 'rejected');
    }

    async getSongsByStation(stationId) {
        const allSongs = await this.getAll('songs');
        return allSongs.filter(s => s.stationId === stationId && s.status === 'approved');
    }

    /**
     * Sube un archivo multimedia validado por magic bytes a Supabase Storage.
     */
    async uploadMedia(file, category) {
        const bucket = STORAGE_BUCKETS[category];
        if (!bucket) throw new Error('Categoría de almacenamiento inválida.');
        if (!supabaseClient) throw new Error('Supabase no está disponible para subir archivos.');

        const userId = authEngine.getUserId();
        if (!userId) throw new Error('Debes iniciar sesión para subir archivos multimedia.');

        const validation = await SecurityGuard.validateUploadFile(file, category);
        if (!validation.valid) {
            await authEngine.logSecurityEvent('VALIDATION_BLOCKED', 'storage', category, {
                reason: validation.reason,
                fileName: SecurityGuard.sanitizeText(file?.name || '', 60)
            });
            throw new Error(validation.reason);
        }

        const uniqueId = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
        const storagePath = `${userId}/${Date.now()}-${uniqueId}.${validation.ext}`;

        const { error: uploadError } = await supabaseClient.storage
            .from(bucket)
            .upload(storagePath, file, {
                contentType: validation.mime,
                cacheControl: '3600',
                upsert: false
            });

        if (uploadError) {
            console.error(`Error subiendo a bucket ${bucket}:`, uploadError);
            throw new Error(`Error al subir ${category} a Supabase Storage: ${uploadError.message}`);
        }

        const { data: urlData } = supabaseClient.storage.from(bucket).getPublicUrl(storagePath);
        return {
            publicUrl: urlData.publicUrl,
            storagePath,
            bucket
        };
    }

    extractStorageObjectFromUrl(publicUrl) {
        if (!publicUrl || typeof publicUrl !== 'string') return null;
        try {
            const parsed = new URL(publicUrl);
            const marker = '/storage/v1/object/public/';
            const idx = parsed.pathname.indexOf(marker);
            if (idx === -1) return null;
            const remainder = parsed.pathname.slice(idx + marker.length);
            const slashIdx = remainder.indexOf('/');
            if (slashIdx === -1) return null;
            return {
                bucket: remainder.slice(0, slashIdx),
                path: decodeURIComponent(remainder.slice(slashIdx + 1))
            };
        } catch {
            return null;
        }
    }

    async cleanupStorageFiles(urls = []) {
        if (!supabaseClient) return;
        for (const url of urls) {
            const ref = this.extractStorageObjectFromUrl(url);
            if (ref && Object.values(STORAGE_BUCKETS).includes(ref.bucket)) {
                try {
                    await supabaseClient.storage.from(ref.bucket).remove([ref.path]);
                } catch {
                    // Best-effort cleanup
                }
            }
        }
    }

    async createBand(bandInput) {
        const userId = authEngine.getUserId();
        if (!userId || !authEngine.canPublishBand()) {
            throw new Error('Necesitas una cuenta con rol Banda o Admin para registrar bandas.');
        }

        const cleanBand = {
            id: SecurityGuard.sanitizeSlug(bandInput.id || `band-${Date.now()}`) || `band-${Date.now()}`,
            name: SecurityGuard.sanitizeText(bandInput.name, 100),
            genre: SecurityGuard.sanitizeText(bandInput.genre, 80),
            station_id: bandInput.stationId,
            bio: SecurityGuard.sanitizeText(bandInput.bio || '', 600, { allowNewlines: true }),
            cover: SecurityGuard.validateImageSrc(bandInput.cover, SecurityGuard.DEFAULT_COVER_FALLBACK),
            instagram: SecurityGuard.sanitizeInstagramHandle(bandInput.instagram || ''),
            owner_id: userId,
            status: 'approved'
        };

        if (!cleanBand.name || !cleanBand.genre) {
            throw new Error('Nombre y género de la banda son obligatorios.');
        }

        if (supabaseClient) {
            const { data, error } = await supabaseClient
                .from('bands')
                .insert([cleanBand])
                .select()
                .single();

            if (error) {
                throw new Error(`No se pudo guardar la banda en Supabase: ${error.message}`);
            }

            const normalized = this.normalizeRecord('bands', data);
            await this.putLocal('bands', normalized);
            return normalized;
        }

        const localNormalized = this.normalizeRecord('bands', cleanBand);
        await this.putLocal('bands', localNormalized);
        return localNormalized;
    }

    /**
     * Busca si un videoclip ya está publicado en cualquier estación.
     * Usa la función segura find_song_by_video_key (ve todas las canciones, incluso
     * ocultas o de otros usuarios); si aún no existe en Supabase, compara con las
     * canciones visibles para este usuario. Devuelve { title, bandName, stationName } o null.
     */
    async findDuplicateVideo(videoUrl) {
        const key = SecurityGuard.getVideoIdentityKey(videoUrl);
        if (!key) return null;

        if (supabaseClient) {
            const { data, error } = await supabaseClient.rpc('find_song_by_video_key', { p_video_url: videoUrl });
            if (!error) {
                const row = Array.isArray(data) ? data[0] : data;
                return row ? { title: row.title, bandName: row.band_name, stationName: row.station_name } : null;
            }
        }

        const [songs, stations] = await Promise.all([
            this.getAll('songs', { includeModerated: true }),
            this.getAll('stations')
        ]);
        const match = songs.find(s => s.videoUrl && SecurityGuard.getVideoIdentityKey(s.videoUrl) === key);
        if (!match) return null;
        return {
            title: match.title,
            bandName: match.bandName,
            stationName: stations.find(st => st.id === match.stationId)?.name || match.stationId
        };
    }

    static describeDuplicate(dup) {
        return `Este videoclip ya está publicado: "${dup.title}" de ${dup.bandName || 'otra banda'} en la estación "${dup.stationName}". No se puede repetir en ninguna estación.`;
    }

    async createSong(songInput) {
        const userId = authEngine.getUserId();
        if (!userId || !authEngine.canPublishBand()) {
            throw new Error('Necesitas una cuenta con rol Banda o Admin para publicar canciones.');
        }

        let safeAudioUrl = null;
        if (songInput.audioUrl) {
            safeAudioUrl = SecurityGuard.validateSafeUrl(songInput.audioUrl, { allowHttp: true });
            if (!safeAudioUrl) {
                throw new Error('El archivo o enlace de audio no es válido.');
            }
        }

        let safeVideoUrl = null;
        if (songInput.videoUrl) {
            safeVideoUrl = SecurityGuard.validateSafeUrl(songInput.videoUrl, { allowHttp: true });
            if (!safeVideoUrl) {
                throw new Error('La URL del videoclip no tiene un protocolo seguro válido (https://).');
            }
        }

        const youtubeVideoId = safeVideoUrl ? SecurityGuard.parseYouTubeVideoId(safeVideoUrl) : null;
        if (!safeAudioUrl && !safeVideoUrl) {
            throw new Error('Debes proporcionar un audio o un videoclip válido.');
        }

        // Un mismo videoclip no puede publicarse dos veces (ni en la misma ni en otra estación)
        if (safeVideoUrl) {
            const dup = await this.findDuplicateVideo(safeVideoUrl);
            if (dup) throw new Error(StationDB.describeDuplicate(dup));
        }

        const fallbackCover = youtubeVideoId
            ? `https://i.ytimg.com/vi/${youtubeVideoId}/hqdefault.jpg`
            : SecurityGuard.DEFAULT_COVER_FALLBACK;

        const cleanSong = {
            id: `song-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            band_id: songInput.bandId,
            band_name: SecurityGuard.sanitizeText(songInput.bandName, 100),
            title: SecurityGuard.sanitizeText(songInput.title, 120),
            album: SecurityGuard.sanitizeText(songInput.album || 'Single', 100) || 'Single',
            station_id: songInput.stationId,
            audio_url: safeAudioUrl,
            video_url: safeVideoUrl,
            cover: SecurityGuard.validateImageSrc(songInput.cover, fallbackCover),
            year: Number(songInput.year) || new Date().getFullYear(),
            owner_id: userId,
            status: 'approved'
        };

        if (!cleanSong.title) {
            throw new Error('El título de la canción es obligatorio.');
        }

        if (supabaseClient) {
            const { data, error } = await supabaseClient
                .from('songs')
                .insert([cleanSong])
                .select()
                .single();

            if (error) {
                throw new Error(`No se pudo publicar la canción en Supabase: ${error.message}`);
            }

            const normalized = this.normalizeRecord('songs', data);
            await this.putLocal('songs', normalized);
            return normalized;
        }

        const localNormalized = this.normalizeRecord('songs', cleanSong);
        await this.putLocal('songs', localNormalized);
        return localNormalized;
    }

    async createStation(stationInput) {
        if (!authEngine.isAdmin()) {
            throw new Error('Solo el Director Administrador puede crear estaciones.');
        }

        const cleanId = SecurityGuard.sanitizeSlug(stationInput.id);
        if (!cleanId) {
            throw new Error('El ID de estación debe tener 2-40 caracteres (minúsculas, números y guiones).');
        }

        const cleanStation = {
            id: cleanId,
            name: SecurityGuard.sanitizeText(stationInput.name, 80),
            genre: SecurityGuard.sanitizeText(stationInput.genre, 80),
            description: SecurityGuard.sanitizeText(stationInput.description || '', 400),
            cover: SecurityGuard.validateImageSrc(stationInput.cover, SecurityGuard.DEFAULT_COVER_FALLBACK),
            created_by: authEngine.getUserId()
        };

        if (!cleanStation.name || !cleanStation.genre) {
            throw new Error('Nombre y género de la estación son obligatorios.');
        }

        if (supabaseClient) {
            const { data, error } = await supabaseClient
                .from('stations')
                .insert([cleanStation])
                .select()
                .single();

            if (error) {
                throw new Error(`No se pudo crear la estación en Supabase: ${error.message}`);
            }
            const normalized = this.normalizeRecord('stations', data);
            await this.putLocal('stations', normalized);
            return normalized;
        }

        const localNormalized = this.normalizeRecord('stations', cleanStation);
        await this.putLocal('stations', localNormalized);
        return localNormalized;
    }

    async updateBand(bandId, updates) {
        const cleanUpdates = {};
        if (updates.name !== undefined) cleanUpdates.name = SecurityGuard.sanitizeText(updates.name, 100);
        if (updates.genre !== undefined) cleanUpdates.genre = SecurityGuard.sanitizeText(updates.genre, 80);
        if (updates.bio !== undefined) cleanUpdates.bio = SecurityGuard.sanitizeText(updates.bio, 600, { allowNewlines: true });
        if (updates.instagram !== undefined) cleanUpdates.instagram = SecurityGuard.sanitizeInstagramHandle(updates.instagram);
        if (updates.status !== undefined && authEngine.isAdmin()) cleanUpdates.status = updates.status;

        if (supabaseClient) {
            const { data, error } = await supabaseClient
                .from('bands')
                .update(cleanUpdates)
                .eq('id', bandId)
                .select()
                .single();

            if (error) throw new Error(`Error actualizando banda: ${error.message}`);
            const normalized = this.normalizeRecord('bands', data);
            await this.putLocal('bands', normalized);
            return normalized;
        }
        throw new Error('Supabase no conectado.');
    }

    async updateSong(songId, updates) {
        const cleanUpdates = {};
        if (updates.title !== undefined) cleanUpdates.title = SecurityGuard.sanitizeText(updates.title, 120);
        if (updates.album !== undefined) cleanUpdates.album = SecurityGuard.sanitizeText(updates.album, 100);
        if (updates.status !== undefined && authEngine.isAdmin()) cleanUpdates.status = updates.status;

        if (supabaseClient) {
            const { data, error } = await supabaseClient
                .from('songs')
                .update(cleanUpdates)
                .eq('id', songId)
                .select()
                .single();

            if (error) throw new Error(`Error actualizando canción: ${error.message}`);
            const normalized = this.normalizeRecord('songs', data);
            await this.putLocal('songs', normalized);
            return normalized;
        }
        throw new Error('Supabase no conectado.');
    }

    async deleteBand(bandId) {
        const allSongs = await this.getAll('songs', { includeModerated: true });
        const bandSongs = allSongs.filter(s => s.bandId === bandId);
        const allBands = await this.getAll('bands', { includeModerated: true });
        const band = allBands.find(b => b.id === bandId);

        if (supabaseClient) {
            const { error } = await supabaseClient.from('bands').delete().eq('id', bandId);
            if (error) {
                throw new Error(`No autorizado o error al eliminar banda: ${error.message}`);
            }

            const urlsToClean = [band?.cover];
            bandSongs.forEach(s => urlsToClean.push(s.cover, s.audioUrl, s.videoUrl));
            await this.cleanupStorageFiles(urlsToClean);
        }

        await this.deleteLocal('bands', bandId);
        for (const s of bandSongs) {
            await this.deleteLocal('songs', s.id);
        }
    }

    async deleteSong(songId) {
        const allSongs = await this.getAll('songs', { includeModerated: true });
        const song = allSongs.find(s => s.id === songId);

        if (supabaseClient) {
            const { error } = await supabaseClient.from('songs').delete().eq('id', songId);
            if (error) {
                throw new Error(`No autorizado o error al eliminar canción: ${error.message}`);
            }
            if (song) {
                await this.cleanupStorageFiles([song.audioUrl, song.videoUrl]);
            }
        }

        await this.deleteLocal('songs', songId);
    }

    async deleteStation(stationId) {
        if (!authEngine.isAdmin()) {
            throw new Error('Solo el Director Administrador puede eliminar estaciones.');
        }

        if (supabaseClient) {
            const { error } = await supabaseClient.from('stations').delete().eq('id', stationId);
            if (error) {
                throw new Error(`Error al eliminar estación: ${error.message}`);
            }
        }

        await this.deleteLocal('stations', stationId);
    }

    async getUserLikedSongIds(userId) {
        if (!supabaseClient || !userId) return new Set();
        try {
            const { data, error } = await supabaseClient
                .from('song_likes')
                .select('song_id')
                .eq('user_id', userId);

            if (!error && Array.isArray(data)) {
                return new Set(data.map(row => row.song_id));
            }
        } catch {
            // ignore if schema not upgraded yet
        }
        return new Set();
    }

    async toggleSongLike(songId, currentlyLiked) {
        const userId = authEngine.getUserId();
        if (!supabaseClient || !userId) {
            throw new Error('Inicia sesión para guardar tu Me Gusta.');
        }

        if (currentlyLiked) {
            const { error } = await supabaseClient
                .from('song_likes')
                .delete()
                .eq('song_id', songId)
                .eq('user_id', userId);
            if (error) throw new Error(error.message);
        } else {
            const { error } = await supabaseClient
                .from('song_likes')
                .insert([{ song_id: songId, user_id: userId }]);
            if (error) throw new Error(error.message);
        }

        const { data: songRow } = await supabaseClient
            .from('songs')
            .select('likes_count')
            .eq('id', songId)
            .maybeSingle();

        return {
            liked: !currentlyLiked,
            likesCount: Number(songRow?.likes_count ?? 0)
        };
    }

    async incrementSongPlay(songId) {
        if (!supabaseClient || !songId) return null;
        try {
            const { data, error } = await supabaseClient.rpc('increment_song_play', {
                p_song_id: songId
            });
            if (!error && typeof data === 'number') return data;
        } catch {
            // Silencioso si el RPC aún no existe
        }
        return null;
    }

    /**
     * Registra la visita actual (IP y navegador los toma Supabase en el servidor;
     * la app no los conoce ni los envía). Máx. una por IP/usuario cada 30 min.
     */
    async logSiteVisit() {
        if (!supabaseClient) return;
        try {
            await supabaseClient.rpc('log_site_visit', { p_path: window.location.pathname || '/' });
        } catch {
            // El registro de visitas nunca debe impedir usar la app
        }
    }

    async getSiteVisits(limit = 100) {
        if (!supabaseClient || !authEngine.isAdmin()) return [];
        const { data, error } = await supabaseClient
            .from('site_visits')
            .select('created_at,ip_address,user_agent,path,user_email')
            .order('created_at', { ascending: false })
            .limit(limit);

        if (error) throw new Error(error.message);
        return data || [];
    }

    async getAuditLogs(limit = 50) {
        if (!supabaseClient || !authEngine.isAdmin()) return [];
        const { data, error } = await supabaseClient
            .from('security_audit_logs')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(limit);

        if (error) throw new Error(error.message);
        return data || [];
    }

    async getAllProfiles() {
        if (!supabaseClient || !authEngine.isAdmin()) return [];
        const { data, error } = await supabaseClient
            .from('profiles')
            .select('id, email, display_name, role, is_active, created_at')
            .order('created_at', { ascending: false });

        if (error) throw new Error(error.message);
        return data || [];
    }

    async updateProfileAdmin(profileId, updates) {
        if (!supabaseClient || !authEngine.isAdmin()) {
            throw new Error('Solo el administrador puede gestionar perfiles.');
        }
        const { data, error } = await supabaseClient
            .from('profiles')
            .update(updates)
            .eq('id', profileId)
            .select()
            .single();

        if (error) throw new Error(error.message);
        return data;
    }

    // ----------------------------------------------------------------------
    // MÉTODOS DE CACHÉ LOCAL INDEXEDDB (FALLBACK OFFLINE)
    // ----------------------------------------------------------------------
    async seedLocalFallbackIfEmpty() {
        const defaultStations = [
            { id: 'rock-indie', name: 'Neon Rock Independiente', genre: 'Indie Rock / Post-Punk', description: 'Videoclips en vivo, riffs distorsionados y rock garajero independiente.', cover: 'https://images.unsplash.com/photo-1498038432885-c6f3f1b912ee?w=600&q=80' },
            { id: 'synthwave-cyber', name: 'Synthwave & Cyberpunk TV', genre: 'Synthwave / Retro Electro', description: 'Videoclips con estética ochentera, luces de neón y carreras de autos futuristas.', cover: 'https://images.unsplash.com/photo-1508700115892-45ecd05ae2ad?w=600&q=80' },
            { id: 'pop-latino-indie', name: 'Pop Alternativo & Funk', genre: 'Indie Pop / Funk', description: 'Videoclips llenos de color, ritmos bañados por el sol y grooves bailables.', cover: 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=600&q=80' }
        ];

        const defaultBands = [
            { id: 'band-1', name: 'Los Transistores Neón', genre: 'Indie Rock / Post-Punk', stationId: 'rock-indie', bio: 'Banda independiente con videoclips cargados de estética analógica.', cover: 'https://images.unsplash.com/photo-1465847899084-d164df4dedc6?w=400&q=80', instagram: '@lostransistoresneon', status: 'approved' },
            { id: 'band-2', name: 'CyberDrive 1984', genre: 'Synthwave / Retro Electro', stationId: 'synthwave-cyber', bio: 'Dúo electrónico pionero en videoclips Cyberpunk 3D.', cover: 'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=400&q=80', instagram: '@cyberdrive84', status: 'approved' },
            { id: 'band-3', name: 'Luna & El Sabor Solar', genre: 'Indie Pop / Funk', stationId: 'pop-latino-indie', bio: 'Grupo groove famoso por sus videoclips llenos de baile.', cover: 'https://images.unsplash.com/photo-1516450360452-9312f5e86fc7?w=400&q=80', instagram: '@lunayasaborsolar', status: 'approved' },
            { id: 'band-4', name: 'Kessoku Band (結束バンド)', genre: 'J-Rock / Indie Rock', stationId: 'rock-indie', bio: 'Banda de rock nacida en Shimokitazawa, Tokio, interpretando en directo para THE FIRST TAKE.', cover: 'https://i.ytimg.com/vi/B3akM3m_tz0/hqdefault.jpg', instagram: '', status: 'approved' }
        ];

        const defaultSongs = [
            { id: 'song-1', bandId: 'band-1', bandName: 'Los Transistores Neón', title: 'Fuego en el Amplificador', album: 'Distorsión Nocturna EP', stationId: 'rock-indie', audioUrl: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3', videoUrl: 'https://assets.mixkit.co/videos/preview/mixkit-hands-playing-an-electric-guitar-41582-large.mp4', cover: 'https://images.unsplash.com/photo-1465847899084-d164df4dedc6?w=400&q=80', year: 2026, status: 'approved' },
            { id: 'song-2', bandId: 'band-2', bandName: 'CyberDrive 1984', title: 'Carretera Nocturna a 120 BPM', album: 'Neon Horizon', stationId: 'synthwave-cyber', audioUrl: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-2.mp3', videoUrl: 'https://assets.mixkit.co/videos/preview/mixkit-dj-mixing-music-at-a-nightclub-42410-large.mp4', cover: 'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=400&q=80', year: 2026, status: 'approved' },
            { id: 'song-3', bandId: 'band-3', bandName: 'Luna & El Sabor Solar', title: 'Viernes Bajo las Estrellas', album: 'Atardecer Funk', stationId: 'pop-latino-indie', audioUrl: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-3.mp3', videoUrl: 'https://assets.mixkit.co/videos/preview/mixkit-concert-crowd-raising-their-hands-41584-large.mp4', cover: 'https://images.unsplash.com/photo-1516450360452-9312f5e86fc7?w=400&q=80', year: 2026, status: 'approved' },
            { id: 'song-4', bandId: 'band-4', bandName: 'Kessoku Band (結束バンド)', title: 'Guitar, Loneliness and Blue Planet (THE FIRST TAKE)', album: 'THE FIRST TAKE', stationId: 'rock-indie', audioUrl: null, videoUrl: 'https://www.youtube.com/watch?v=B3akM3m_tz0', cover: 'https://i.ytimg.com/vi/B3akM3m_tz0/hqdefault.jpg', year: 2024, status: 'approved' }
        ];

        const [localStations, localBands, localSongs] = await Promise.all([
            this.getAllLocal('stations'),
            this.getAllLocal('bands'),
            this.getAllLocal('songs')
        ]);

        if (localStations.length === 0) {
            for (const s of defaultStations) await this.putLocal('stations', s);
            for (const b of defaultBands) await this.putLocal('bands', b);
            for (const sg of defaultSongs) await this.putLocal('songs', sg);
            return;
        }

        // Asegurar que instalaciones locales previas también reciban nuevas pistas destacadas
        const bandIds = new Set(localBands.map(b => b.id));
        const songIds = new Set(localSongs.map(sg => sg.id));
        if (!bandIds.has('band-4')) {
            const kessokuBand = defaultBands.find(b => b.id === 'band-4');
            if (kessokuBand) await this.putLocal('bands', kessokuBand);
        }
        if (!songIds.has('song-4')) {
            const kessokuSong = defaultSongs.find(sg => sg.id === 'song-4');
            if (kessokuSong) await this.putLocal('songs', kessokuSong);
        }
    }

    async replaceLocalCache(storeName, items) {
        if (!this.db) return;
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, 'readwrite');
            const store = tx.objectStore(storeName);
            store.clear();
            items.forEach(item => store.put(item));
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    }

    async getAllLocal(storeName) {
        if (!this.db) return [];
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, 'readonly');
            const store = tx.objectStore(storeName);
            const req = store.getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        });
    }

    async putLocal(storeName, value) {
        if (!this.db) return;
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, 'readwrite');
            const store = tx.objectStore(storeName);
            const req = store.put(value);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    async deleteLocal(storeName, key) {
        if (!this.db) return;
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, 'readwrite');
            const store = tx.objectStore(storeName);
            const req = store.delete(key);
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
    }
}

const dbManager = new StationDB();
