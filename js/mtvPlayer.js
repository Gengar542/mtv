/* ==========================================================================
   MTV BROADCAST ENGINE WITH MP4 + YOUTUBE + AUDIO VISUALIZER SYNC
   ========================================================================== */

class MTVPlayer {
    constructor(dbManager, visualizer) {
        this.db = dbManager;
        this.visualizer = visualizer;
        this.corsAudio = document.getElementById('audio-engine');
        this.noCorsAudio = document.getElementById('audio-engine-nocors');
        this.activeAudio = this.corsAudio;

        this.video = document.getElementById('video-engine');
        this.youtubeFrame = document.getElementById('youtube-engine');

        this.currentStation = null;
        this.currentStationSongs = [];
        this.currentSongIndex = -1;
        this.currentSong = null;
        this.currentBandInfo = null;
        this.isRadioContinuousMode = true;
        this.forceVisualizerMode = false;
        this.currentYouTubeId = null;
        this.hasSeparateAudio = false;
        this.isYouTubePlaying = false;
        this.videoIsMaster = false; // MP4/WebM sin audio aparte: suena con su propio audio

        this.activeObjectUrls = [];
        this.lowerThirdTimer = null;
        this.lastCountedPlaySongId = null;

        // Aleatorio, cola y estado de YouTube
        this.isShuffle = false;
        this.shuffleHistory = [];
        this.upcomingIndex = -1;
        this.lastYouTubeState = null;
        this.lastVolume = 0.8;

        this.prefs = MTVPlayer.loadPrefs();

        this.initEventListeners();
        this.initKeyboardShortcuts();
        this.initMediaSession();
        this.initYouTubeBridge();
        this.applySavedPrefs();
    }

    // ----------------------------------------------------------------------
    // PREFERENCIAS PERSISTENTES (volumen, última estación, modos)
    // ----------------------------------------------------------------------
    static get PREFS_KEY() {
        return 'cyberMtv.playerPrefs.v1';
    }

    static loadPrefs() {
        const defaults = { volume: 0.8, lastVolume: 0.8, stationId: null, shuffle: false, radioMode: true };
        try {
            const raw = window.localStorage?.getItem(MTVPlayer.PREFS_KEY);
            if (!raw) return defaults;
            const parsed = JSON.parse(raw);
            const clampVol = (v, fallback) => (typeof v === 'number' && isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback);
            return {
                volume: clampVol(parsed.volume, defaults.volume),
                lastVolume: clampVol(parsed.lastVolume, defaults.lastVolume) || defaults.lastVolume,
                stationId: typeof parsed.stationId === 'string' && /^[a-z0-9_-]{1,64}$/i.test(parsed.stationId) ? parsed.stationId : null,
                shuffle: parsed.shuffle === true,
                radioMode: parsed.radioMode !== false
            };
        } catch {
            return defaults;
        }
    }

    savePrefs(partial = {}) {
        this.prefs = { ...this.prefs, ...partial };
        try {
            window.localStorage?.setItem(MTVPlayer.PREFS_KEY, JSON.stringify(this.prefs));
        } catch {
            // almacenamiento no disponible (modo privado, cuota llena): ignorar
        }
    }

    applySavedPrefs() {
        this.lastVolume = this.prefs.lastVolume;
        this.setVolume(this.prefs.volume, { save: false });
        this.setShuffle(this.prefs.shuffle, { save: false, silent: true });
        this.setRadioMode(this.prefs.radioMode, { save: false, silent: true });
    }

    getSavedStationId() {
        return this.prefs.stationId;
    }

    // ----------------------------------------------------------------------
    // VOLUMEN / SILENCIO
    // ----------------------------------------------------------------------
    getVolume() {
        const val = parseFloat(document.getElementById('volume-slider')?.value ?? '0.8');
        return isNaN(val) ? 0.8 : val;
    }

    setVolume(value, { save = true } = {}) {
        const val = Math.max(0, Math.min(1, Number(value) || 0));
        const slider = document.getElementById('volume-slider');
        if (slider) slider.value = String(val);

        if (this.corsAudio) this.corsAudio.volume = val;
        if (this.noCorsAudio) this.noCorsAudio.volume = val;
        if (this.video) this.video.volume = val;
        if (!this.hasSeparateAudio && this.currentYouTubeId) {
            this.sendYouTubeCommand('setVolume', [Math.round(val * 100)]);
            this.sendYouTubeCommand(val === 0 ? 'mute' : 'unMute');
        }
        if (val > 0) this.lastVolume = val;

        const icon = document.getElementById('vol-icon');
        if (icon) {
            if (val === 0) icon.className = 'fa-solid fa-volume-xmark';
            else if (val < 0.5) icon.className = 'fa-solid fa-volume-low';
            else icon.className = 'fa-solid fa-volume-high';
        }
        const muteBtn = document.getElementById('btn-mute');
        if (muteBtn) {
            muteBtn.classList.toggle('muted', val === 0);
            muteBtn.setAttribute('aria-pressed', String(val === 0));
            muteBtn.title = val === 0 ? 'Activar sonido (M)' : 'Silenciar (M)';
        }

        if (save) this.savePrefs({ volume: val, lastVolume: this.lastVolume });
    }

    toggleMute() {
        if (this.getVolume() > 0) {
            this.setVolume(0);
        } else {
            this.setVolume(this.lastVolume > 0 ? this.lastVolume : 0.8);
        }
    }

    // ----------------------------------------------------------------------
    // MODOS: ALEATORIO / EMISIÓN CONTINUA
    // ----------------------------------------------------------------------
    setShuffle(enabled, { save = true, silent = false } = {}) {
        this.isShuffle = Boolean(enabled);
        this.shuffleHistory = [];
        const btn = document.getElementById('btn-shuffle');
        if (btn) {
            btn.classList.toggle('toggle-active', this.isShuffle);
            btn.setAttribute('aria-pressed', String(this.isShuffle));
        }
        this.upcomingIndex = this.computeUpcomingIndex();
        this.renderQueueList();
        if (save) this.savePrefs({ shuffle: this.isShuffle });
        if (!silent) window.app?.showToast(this.isShuffle ? 'Modo aleatorio activado.' : 'Modo aleatorio desactivado.');
    }

    setRadioMode(enabled, { save = true, silent = false } = {}) {
        this.isRadioContinuousMode = Boolean(enabled);
        const btn = document.getElementById('btn-radio-mode');
        if (btn) {
            btn.classList.toggle('toggle-active', this.isRadioContinuousMode);
            btn.setAttribute('aria-pressed', String(this.isRadioContinuousMode));
        }
        if (save) this.savePrefs({ radioMode: this.isRadioContinuousMode });
        if (!silent) window.app?.showToast(this.isRadioContinuousMode ? 'Emisión continua activada.' : 'Emisión continua pausada.');
    }

    computeUpcomingIndex() {
        const total = this.currentStationSongs.length;
        if (total === 0) return -1;
        if (total === 1) return 0;
        if (!this.isShuffle) return (this.currentSongIndex + 1) % total;
        let next = this.currentSongIndex;
        while (next === this.currentSongIndex) {
            next = Math.floor(Math.random() * total);
        }
        return next;
    }

    supportsCorsAudio(url) {
        if (!url || typeof url !== 'string') return false;
        if (url.startsWith('blob:')) return true;
        try {
            const parsed = new URL(url, window.location.origin);
            return parsed.origin === window.location.origin || parsed.hostname.endsWith('.supabase.co');
        } catch {
            return false;
        }
    }

    revokeObjectUrls() {
        while (this.activeObjectUrls.length > 0) {
            const u = this.activeObjectUrls.pop();
            try {
                URL.revokeObjectURL(u);
            } catch {
                // ignore
            }
        }
    }

    attachAudioEvents(audioEl) {
        if (!audioEl) return;

        audioEl.addEventListener('play', () => {
            if (audioEl !== this.activeAudio) return;
            this.updatePlayPauseIcon(true);

            // Cuando el videoclip lleva su propio sonido, él es el motor y se muestra en pantalla
            if (audioEl !== this.video) {
                this.visualizer.setLiveAnalyserActive(audioEl === this.corsAudio);
                this.visualizer.start();

                if (this.video && this.video.src && !this.forceVisualizerMode) {
                    this.video.play().catch(() => {});
                }
            }

            if (this.currentSong && this.lastCountedPlaySongId !== this.currentSong.id) {
                this.lastCountedPlaySongId = this.currentSong.id;
                this.db.incrementSongPlay(this.currentSong.id).then((newPlays) => {
                    if (typeof newPlays === 'number' && this.currentSong) {
                        this.currentSong.playsCount = newPlays;
                        const playsEl = document.getElementById('mtv-info-plays-count');
                        if (playsEl) playsEl.textContent = String(newPlays);
                    }
                });
            }
        });

        audioEl.addEventListener('pause', () => {
            if (audioEl !== this.activeAudio) return;
            this.updatePlayPauseIcon(false);
            if (this.video && this.video !== audioEl) this.video.pause();
        });

        audioEl.addEventListener('ended', () => {
            if (audioEl !== this.activeAudio) return;
            if (this.isRadioContinuousMode) {
                this.playNextTrack();
            } else {
                this.updatePlayPauseIcon(false);
            }
        });

        audioEl.addEventListener('timeupdate', () => {
            if (audioEl !== this.activeAudio) return;
            this.updateProgress();
            if (this.video && this.video !== audioEl && !this.video.paused && Math.abs(this.video.currentTime - audioEl.currentTime) > 0.6) {
                this.video.currentTime = audioEl.currentTime;
            }
        });

        audioEl.addEventListener('error', () => {
            if (audioEl !== this.activeAudio) return;
            if (window.app) {
                window.app.showToast(audioEl === this.video
                    ? 'Error reproduciendo el videoclip. Verifica la conexión o formato.'
                    : 'Error reproduciendo la pista de audio. Verifica la conexión o formato.', 'warning');
            }
        });
    }

    initEventListeners() {
        this.attachAudioEvents(this.corsAudio);
        this.attachAudioEvents(this.noCorsAudio);
        this.attachAudioEvents(this.video);

        document.getElementById('btn-play-pause')?.addEventListener('click', () => this.togglePlayPause());
        document.getElementById('btn-next-track')?.addEventListener('click', () => this.playNextTrack());
        document.getElementById('btn-prev-track')?.addEventListener('click', () => this.playPrevTrack());

        const volSlider = document.getElementById('volume-slider');
        volSlider?.addEventListener('input', (e) => {
            this.setVolume(parseFloat(e.target.value) || 0);
        });
        document.getElementById('btn-mute')?.addEventListener('click', () => this.toggleMute());
        document.getElementById('btn-shuffle')?.addEventListener('click', () => this.setShuffle(!this.isShuffle));

        // Modal de ayuda de atajos
        const shortcutsModal = document.getElementById('shortcuts-modal');
        document.getElementById('btn-shortcuts-help')?.addEventListener('click', () => this.toggleShortcutsHelp(true));
        document.getElementById('btn-close-shortcuts')?.addEventListener('click', () => this.toggleShortcutsHelp(false));
        shortcutsModal?.addEventListener('click', (e) => {
            if (e.target === shortcutsModal) this.toggleShortcutsHelp(false);
        });

        document.getElementById('progress-wrapper')?.addEventListener('click', (e) => {
            if (!this.activeAudio || !this.activeAudio.duration) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const clickX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
            const percentage = clickX / rect.width;
            const targetTime = percentage * this.activeAudio.duration;
            this.activeAudio.currentTime = targetTime;
            if (this.video && this.video.src) this.video.currentTime = targetTime;
        });

        document.getElementById('btn-radio-mode')?.addEventListener('click', () => {
            this.setRadioMode(!this.isRadioContinuousMode);
        });

        document.getElementById('btn-crt-toggle')?.addEventListener('click', () => {
            const overlay = document.getElementById('crt-overlay');
            const active = overlay?.classList.toggle('active');
            document.getElementById('btn-crt-toggle')?.classList.toggle('active', Boolean(active));
        });

        document.getElementById('btn-toggle-media-mode')?.addEventListener('click', () => {
            if (!this.hasSeparateAudio && this.currentYouTubeId) {
                window.app?.showToast('Esta canción reproduce su audio y video directamente desde YouTube.', 'info');
                return;
            }
            if (this.videoIsMaster) {
                window.app?.showToast('Este videoclip se emite con su propio sonido.', 'info');
                return;
            }
            this.forceVisualizerMode = !this.forceVisualizerMode;
            const lbl = document.getElementById('lbl-media-toggle');
            if (lbl) lbl.textContent = this.forceVisualizerMode ? 'Ver Videoclip' : 'Ver Visualizador';
            this.updateMediaViewport();
        });

        document.getElementById('btn-replay-banner')?.addEventListener('click', () => {
            if (this.currentSong && this.currentBandInfo) {
                this.triggerMTVLowerThird(this.currentSong, this.currentBandInfo);
            }
        });

        document.getElementById('btn-fullscreen')?.addEventListener('click', () => this.toggleFullscreen());
    }

    toggleFullscreen() {
        const container = document.getElementById('mtv-screen-container');
        if (!container) return;
        if (!document.fullscreenElement) {
            container.requestFullscreen().catch(err => console.warn(err));
        } else {
            document.exitFullscreen();
        }
    }

    toggleShortcutsHelp(show) {
        const modal = document.getElementById('shortcuts-modal');
        if (!modal) return;
        modal.style.display = show ? 'flex' : 'none';
        if (show) document.getElementById('btn-close-shortcuts')?.focus();
    }

    // ----------------------------------------------------------------------
    // ATAJOS DE TECLADO
    // ----------------------------------------------------------------------
    initKeyboardShortcuts() {
        document.addEventListener('keydown', (e) => {
            if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;

            const shortcutsModal = document.getElementById('shortcuts-modal');
            if (e.key === 'Escape' && shortcutsModal?.style.display === 'flex') {
                this.toggleShortcutsHelp(false);
                return;
            }

            // No interferir al escribir en formularios
            const target = e.target;
            const tag = target?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;

            // No actuar si hay algún modal abierto (login, confirmación, edición, ayuda)
            const modalOpen = Array.from(document.querySelectorAll('.auth-modal-overlay'))
                .some(m => m.style.display === 'flex');
            if (modalOpen) return;

            const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
            const onMonitor = document.getElementById('mtv-view')?.classList.contains('active');
            let handled = true;

            switch (key) {
                case ' ':
                    // Espacio sobre un botón/enlace debe activarlo de forma nativa
                    if (tag === 'BUTTON' || tag === 'A') return;
                    this.togglePlayPause();
                    break;
                case 'ArrowRight':
                    if (e.shiftKey) this.playNextTrack();
                    else this.seekBy(5);
                    break;
                case 'ArrowLeft':
                    if (e.shiftKey) this.playPrevTrack();
                    else this.seekBy(-5);
                    break;
                case 'ArrowUp':
                    if (!onMonitor) return;
                    this.setVolume(this.getVolume() + 0.05);
                    break;
                case 'ArrowDown':
                    if (!onMonitor) return;
                    this.setVolume(this.getVolume() - 0.05);
                    break;
                case 'n':
                    this.playNextTrack();
                    break;
                case 'p':
                    this.playPrevTrack();
                    break;
                case 'm':
                    this.toggleMute();
                    break;
                case 's':
                    this.setShuffle(!this.isShuffle);
                    break;
                case 'r':
                    this.setRadioMode(!this.isRadioContinuousMode);
                    break;
                case 'l':
                    document.getElementById('btn-like-song')?.click();
                    break;
                case 'f':
                    this.toggleFullscreen();
                    break;
                case '?':
                    this.toggleShortcutsHelp(true);
                    break;
                default:
                    handled = false;
            }

            if (handled) e.preventDefault();
        });
    }

    seekBy(seconds) {
        const audio = this.activeAudio;
        if (!audio || !audio.duration || !isFinite(audio.duration)) return;
        const target = Math.max(0, Math.min(audio.duration - 0.25, audio.currentTime + seconds));
        audio.currentTime = target;
        if (this.video && this.video.getAttribute('src')) this.video.currentTime = target;
        this.updateProgress();
    }

    isPlaying() {
        if (!this.hasSeparateAudio && this.currentYouTubeId) return this.isYouTubePlaying;
        return Boolean(this.activeAudio && this.activeAudio.getAttribute('src') && !this.activeAudio.paused);
    }

    // ----------------------------------------------------------------------
    // MEDIA SESSION: teclas multimedia, pantalla de bloqueo, auriculares
    // ----------------------------------------------------------------------
    initMediaSession() {
        if (!('mediaSession' in navigator)) return;
        const setHandler = (action, handler) => {
            try {
                navigator.mediaSession.setActionHandler(action, handler);
            } catch {
                // acción no soportada por este navegador
            }
        };
        setHandler('play', () => { if (!this.isPlaying()) this.togglePlayPause(); });
        setHandler('pause', () => { if (this.isPlaying()) this.togglePlayPause(); });
        setHandler('nexttrack', () => this.playNextTrack());
        setHandler('previoustrack', () => this.playPrevTrack());
        setHandler('seekbackward', (d) => this.seekBy(-(d?.seekOffset || 10)));
        setHandler('seekforward', (d) => this.seekBy(d?.seekOffset || 10));
        setHandler('seekto', (d) => {
            const audio = this.activeAudio;
            if (!audio || !audio.duration || typeof d?.seekTime !== 'number') return;
            audio.currentTime = Math.max(0, Math.min(audio.duration, d.seekTime));
            if (this.video && this.video.getAttribute('src')) this.video.currentTime = audio.currentTime;
        });
    }

    updateMediaSessionMetadata(song, bandInfo, coverSrc) {
        if (!('mediaSession' in navigator) || typeof window.MediaMetadata !== 'function') return;
        try {
            const artwork = coverSrc && /^https?:|^data:image\//.test(coverSrc)
                ? [{ src: coverSrc, sizes: '512x512' }]
                : [];
            navigator.mediaSession.metadata = new MediaMetadata({
                title: song.title || 'Cyber-MTV',
                artist: song.bandName || bandInfo?.name || 'Banda Independiente',
                album: `${song.album || 'Single'} • ${this.currentStation?.name || 'Cyber-MTV'}`,
                artwork
            });
        } catch {
            // ignorar metadatos no soportados
        }
    }

    updateMediaSessionPosition() {
        if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') return;
        const audio = this.activeAudio;
        if (!audio || !audio.duration || !isFinite(audio.duration)) return;
        try {
            navigator.mediaSession.setPositionState({
                duration: audio.duration,
                playbackRate: audio.playbackRate || 1,
                position: Math.min(audio.currentTime, audio.duration)
            });
        } catch {
            // ignorar
        }
    }

    // ----------------------------------------------------------------------
    // PUENTE YOUTUBE: detectar fin de videoclip para avanzar la emisión
    // ----------------------------------------------------------------------
    initYouTubeBridge() {
        if (!this.youtubeFrame) return;

        this.youtubeFrame.addEventListener('load', () => {
            const src = this.youtubeFrame.getAttribute('src') || '';
            if (!src.startsWith('https://www.youtube-nocookie.com/')) return;
            // El reproductor embebido puede tardar en estar listo: suscribirse varias veces
            [0, 600, 1800, 4000].forEach(delay => {
                setTimeout(() => {
                    if (this.youtubeFrame.getAttribute('src') !== src) return;
                    const win = this.youtubeFrame.contentWindow;
                    if (!win) return;
                    try {
                        win.postMessage(JSON.stringify({ event: 'listening', id: 'cyber-mtv', channel: 'widget' }), 'https://www.youtube-nocookie.com');
                        win.postMessage(JSON.stringify({ event: 'command', func: 'addEventListener', args: ['onStateChange'], id: 'cyber-mtv', channel: 'widget' }), 'https://www.youtube-nocookie.com');
                    } catch {
                        // ignorar
                    }
                }, delay);
            });
        });

        window.addEventListener('message', (e) => {
            if (!this.youtubeFrame || e.source !== this.youtubeFrame.contentWindow) return;
            if (e.origin !== 'https://www.youtube-nocookie.com' && e.origin !== 'https://www.youtube.com') return;

            let data = e.data;
            if (typeof data === 'string') {
                try {
                    data = JSON.parse(data);
                } catch {
                    return;
                }
            }
            if (!data || typeof data !== 'object') return;

            let state = null;
            if (data.event === 'onStateChange' && typeof data.info === 'number') {
                state = data.info;
            } else if (data.event === 'infoDelivery' && data.info && typeof data.info.playerState === 'number') {
                state = data.info.playerState;
            }
            if (state === null || state === this.lastYouTubeState) return;
            this.lastYouTubeState = state;

            // Con audio separado, el motor de audio manda; YouTube es solo imagen
            if (this.hasSeparateAudio) return;

            if (state === 1) {
                this.isYouTubePlaying = true;
                this.updatePlayPauseIcon(true);
            } else if (state === 2) {
                this.isYouTubePlaying = false;
                this.updatePlayPauseIcon(false);
            } else if (state === 0) {
                this.isYouTubePlaying = false;
                if (this.isRadioContinuousMode) {
                    this.playNextTrack();
                } else {
                    this.updatePlayPauseIcon(false);
                }
            }
        });
    }

    async loadStation(stationId, startSongId = null, autoPlay = true) {
        const stations = await this.db.getAll('stations');
        this.currentStation = stations.find(s => s.id === stationId);
        if (!this.currentStation) return;

        this.currentStationSongs = await this.db.getSongsByStation(stationId);
        if (this.currentStationSongs.length === 0) {
            if (window.app) {
                window.app.showToast(`La estación "${this.currentStation.name}" aún no tiene temas publicados.`, 'warning');
            }
            return;
        }

        const stationNameEl = document.getElementById('mtv-current-station-name');
        const badgeEl = document.getElementById('player-station-badge');
        if (stationNameEl) stationNameEl.textContent = this.currentStation.name.toUpperCase();
        if (badgeEl) badgeEl.textContent = `ESTACIÓN: ${this.currentStation.name.toUpperCase()}`;

        document.querySelectorAll('.channel-btn').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-station-id') === stationId);
        });

        if (startSongId) {
            const idx = this.currentStationSongs.findIndex(s => s.id === startSongId);
            this.currentSongIndex = idx >= 0 ? idx : 0;
        } else if (this.isShuffle && this.currentStationSongs.length > 1) {
            this.currentSongIndex = Math.floor(Math.random() * this.currentStationSongs.length);
        } else {
            this.currentSongIndex = 0;
        }

        this.shuffleHistory = [];
        this.savePrefs({ stationId });

        await this.playSong(this.currentStationSongs[this.currentSongIndex], autoPlay);
        this.renderQueueList();
    }

    async playSong(song, autoPlay = true) {
        if (!song) return;
        this.currentSong = song;
        this.lastCountedPlaySongId = null;
        this.lastYouTubeState = null;
        this.upcomingIndex = this.computeUpcomingIndex();

        // Pausar ambos motores y liberar blobs previos
        if (this.corsAudio) this.corsAudio.pause();
        if (this.noCorsAudio) this.noCorsAudio.pause();
        this.revokeObjectUrls();

        const bands = await this.db.getAll('bands');
        const bandInfo = bands.find(b => b.id === song.bandId) || {
            name: song.bandName || 'Banda Independiente',
            genre: 'Indie Rock',
            bio: 'Banda inscrita en la red de videoclips de Cyber-MTV.',
            instagram: ''
        };
        this.currentBandInfo = bandInfo;

        // Seleccionar motor de audio seguro respecto a CORS
        let audioSrc = null;
        if (song.audioBlob instanceof Blob) {
            audioSrc = URL.createObjectURL(song.audioBlob);
            this.activeObjectUrls.push(audioSrc);
        } else {
            audioSrc = SecurityGuard.validateSafeUrl(song.audioUrl, { allowHttp: true });
        }

        const useCorsEngine = this.supportsCorsAudio(audioSrc);
        this.hasSeparateAudio = Boolean(audioSrc);
        this.activeAudio = useCorsEngine ? this.corsAudio : this.noCorsAudio;
        this.activeAudio.volume = this.getVolume();

        if (audioSrc) {
            this.activeAudio.src = audioSrc;
            this.activeAudio.load();
        } else {
            this.activeAudio.removeAttribute('src');
        }

        // Configurar Video MP4/WebM o YouTube
        this.currentYouTubeId = null;
        this.isYouTubePlaying = false;
        if (this.youtubeFrame) {
            this.youtubeFrame.src = 'about:blank';
        }
        if (this.video) {
            this.video.pause();
            this.video.removeAttribute('src');
        }

        if (song.videoBlob instanceof Blob) {
            const vidObjUrl = URL.createObjectURL(song.videoBlob);
            this.activeObjectUrls.push(vidObjUrl);
            this.video.src = vidObjUrl;
            this.video.muted = true;
            this.video.loop = true;
        } else if (song.videoUrl) {
            const ytId = SecurityGuard.parseYouTubeVideoId(song.videoUrl);
            if (ytId) {
                this.currentYouTubeId = ytId;
                if (this.youtubeFrame && (!this.forceVisualizerMode || !this.hasSeparateAudio)) {
                    this.youtubeFrame.src = SecurityGuard.getSafeYouTubeEmbedUrl(ytId, {
                        muted: this.hasSeparateAudio,
                        autoplay: autoPlay
                    });
                }
            } else {
                const safeVideoUrl = SecurityGuard.validateSafeUrl(song.videoUrl, { allowHttp: true });
                if (safeVideoUrl) {
                    this.video.src = safeVideoUrl;
                    this.video.muted = true;
                    this.video.loop = true;
                }
            }
        }

        // Sin audio aparte, un MP4/WebM se emite con su propio sonido y hace de motor principal
        this.videoIsMaster = !audioSrc && Boolean(this.video?.getAttribute('src'));
        if (this.videoIsMaster) {
            this.activeAudio = this.video;
            this.video.muted = false;
            this.video.loop = false;
            this.video.volume = this.getVolume();
        }

        this.updateMediaViewport();
        this.updatePlayerUI(song, bandInfo);
        this.triggerMTVLowerThird(song, bandInfo);

        if (autoPlay && (audioSrc || this.videoIsMaster)) {
            this.activeAudio.play().catch(() => {
                // El navegador puede requerir clic del usuario para iniciar reproducción automática
                this.updatePlayPauseIcon(false);
            });
        } else if (!audioSrc && this.currentYouTubeId) {
            this.isYouTubePlaying = Boolean(autoPlay);
            this.updatePlayPauseIcon(Boolean(autoPlay));
            const fill = document.getElementById('progress-fill');
            const tCur = document.getElementById('time-current');
            const tTot = document.getElementById('time-total');
            if (fill) fill.style.width = '100%';
            if (tCur) tCur.textContent = 'LIVE';
            if (tTot) tTot.textContent = 'YOUTUBE';

            if (autoPlay && this.lastCountedPlaySongId !== song.id) {
                this.lastCountedPlaySongId = song.id;
                this.db.incrementSongPlay(song.id).then((newPlays) => {
                    if (typeof newPlays === 'number' && this.currentSong?.id === song.id) {
                        this.currentSong.playsCount = newPlays;
                        const playsEl = document.getElementById('mtv-info-plays-count');
                        if (playsEl) playsEl.textContent = String(newPlays);
                    }
                });
            }
        } else {
            this.updatePlayPauseIcon(false);
        }
    }

    updateMediaViewport() {
        const canvasEl = document.getElementById('visualizer-canvas');
        const videoModeBadge = document.getElementById('media-mode-badge');
        const hasNativeVideo = Boolean(this.video && this.video.getAttribute('src'));
        const hasYouTube = Boolean(this.currentYouTubeId);
        const showVideo = this.videoIsMaster
            || (!this.hasSeparateAudio && hasYouTube)
            || ((hasNativeVideo || hasYouTube) && !this.forceVisualizerMode);

        if (showVideo && hasYouTube && this.youtubeFrame) {
            this.video?.classList.remove('active');
            this.youtubeFrame.classList.add('active');
            if (this.youtubeFrame.src === 'about:blank' || !this.youtubeFrame.src.includes(this.currentYouTubeId)) {
                this.youtubeFrame.src = SecurityGuard.getSafeYouTubeEmbedUrl(this.currentYouTubeId, {
                    muted: this.hasSeparateAudio,
                    autoplay: true
                });
            }
            canvasEl?.classList.add('hidden');
            videoModeBadge?.classList.add('active');
            this.visualizer.stop();
        } else if (showVideo && hasNativeVideo) {
            this.youtubeFrame?.classList.remove('active');
            if (this.youtubeFrame) this.youtubeFrame.src = 'about:blank';
            this.video.classList.add('active');
            if (this.activeAudio && !this.activeAudio.paused) {
                this.video.play().catch(() => {});
            }
            canvasEl?.classList.add('hidden');
            videoModeBadge?.classList.add('active');
            this.visualizer.stop();
        } else {
            this.video?.classList.remove('active');
            this.video?.pause();
            this.youtubeFrame?.classList.remove('active');
            if (this.youtubeFrame) this.youtubeFrame.src = 'about:blank';
            canvasEl?.classList.remove('hidden');
            videoModeBadge?.classList.remove('active');
            this.visualizer.setLiveAnalyserActive(this.activeAudio === this.corsAudio);
            this.visualizer.start();
        }
    }

    updatePlayerUI(song, bandInfo) {
        document.getElementById('player-song-title').textContent = song.title;
        document.getElementById('player-band-name').textContent = song.bandName || bandInfo.name;

        const coverSrc = SecurityGuard.validateImageSrc(song.cover || bandInfo.cover);
        document.getElementById('player-thumb').src = coverSrc;
        document.getElementById('mtv-big-cover').src = coverSrc;
        this.updateMediaSessionMetadata(song, bandInfo, coverSrc);
        document.title = `${song.title} — ${song.bandName || bandInfo.name} | Cyber-MTV`;

        document.getElementById('mtv-info-song-title').textContent = song.title;
        document.getElementById('mtv-info-band-name').textContent = song.bandName || bandInfo.name;
        document.getElementById('mtv-info-band-bio').textContent = bandInfo.bio || 'Sin biografía disponible.';
        document.getElementById('mtv-info-station-badge').textContent = `ESTACIÓN: ${this.currentStation ? this.currentStation.name : 'INDIE'}`;

        const playsEl = document.getElementById('mtv-info-plays-count');
        if (playsEl) playsEl.textContent = String(song.playsCount || 0);

        const socials = document.getElementById('mtv-info-socials');
        if (socials) {
            socials.innerHTML = '';
            const safeHandle = SecurityGuard.sanitizeInstagramHandle(bandInfo.instagram);
            if (safeHandle) {
                const igLink = document.createElement('a');
                igLink.href = `https://instagram.com/${encodeURIComponent(safeHandle.replace(/^@/, ''))}`;
                igLink.target = '_blank';
                igLink.rel = 'noopener noreferrer';
                igLink.className = 'btn btn-cyber-outline btn-sm';
                igLink.innerHTML = `<i class="fa-brands fa-instagram"></i> ${SecurityGuard.escapeHtml(safeHandle)}`;
                socials.appendChild(igLink);
            }
            if (song.videoUrl || song.videoBlob) {
                const badge = document.createElement('span');
                badge.className = 'badge-new';
                badge.style.marginBottom = '0';
                badge.innerHTML = this.currentYouTubeId
                    ? '<i class="fa-brands fa-youtube"></i> VIDEOCLIP YOUTUBE'
                    : '<i class="fa-solid fa-clapperboard"></i> VIDEOCLIP OFICIAL';
                socials.appendChild(badge);
            }
        }

        if (window.app) {
            window.app.syncLikeButtonUI(song);
        }
    }

    triggerMTVLowerThird(song, bandInfo) {
        const lowerThird = document.getElementById('mtv-lower-third');
        if (!lowerThird) return;

        document.getElementById('lt-station').textContent = this.currentStation ? this.currentStation.name.toUpperCase() : 'MTV INDIE';
        document.getElementById('lt-song').textContent = song.title.toUpperCase();
        document.getElementById('lt-band').textContent = (song.bandName || bandInfo.name).toUpperCase();

        const ltAlbum = document.getElementById('lt-album');
        const ltDirector = document.getElementById('lt-director');
        const ltYear = document.getElementById('lt-year');
        if (ltAlbum) ltAlbum.innerHTML = `<i class="fa-solid fa-compact-disc"></i> Álbum: ${SecurityGuard.escapeHtml(song.album || 'Single')}`;
        if (ltDirector) ltDirector.innerHTML = `<i class="fa-solid fa-clapperboard"></i> Dir: Videoclip Oficial`;
        if (ltYear) ltYear.innerHTML = `<i class="fa-solid fa-calendar"></i> ${Number(song.year) || 2026}`;

        lowerThird.classList.add('visible');
        if (this.lowerThirdTimer) clearTimeout(this.lowerThirdTimer);

        this.lowerThirdTimer = setTimeout(() => {
            lowerThird.classList.remove('visible');
        }, 7000);
    }

    sendYouTubeCommand(func, args = []) {
        if (!this.youtubeFrame?.contentWindow) return;
        try {
            this.youtubeFrame.contentWindow.postMessage(
                JSON.stringify({ event: 'command', func, args }),
                'https://www.youtube-nocookie.com'
            );
        } catch {
            // ignore cross-origin frame message errors
        }
    }

    togglePlayPause() {
        if (!this.hasSeparateAudio && this.currentYouTubeId && this.youtubeFrame) {
            this.isYouTubePlaying = !this.isYouTubePlaying;
            const func = this.isYouTubePlaying ? 'playVideo' : 'pauseVideo';
            this.sendYouTubeCommand(func);
            this.updatePlayPauseIcon(this.isYouTubePlaying);
            return;
        }
        if (!this.activeAudio || !this.activeAudio.getAttribute('src')) {
            // Sin pista cargada: reanudar la estación actual, la última guardada o la primera disponible
            this.db.getAll('stations').then((stations) => {
                const ids = stations.map(s => s.id);
                const preferred = [this.currentStation?.id, this.prefs.stationId].find(id => id && ids.includes(id));
                const stationId = preferred || ids[0];
                if (stationId) this.loadStation(stationId, this.currentSong?.id || null, true);
            });
            return;
        }
        if (this.activeAudio.paused) {
            this.activeAudio.play().catch(() => {});
            if (this.video && this.video.getAttribute('src') && !this.forceVisualizerMode) {
                this.video.play().catch(() => {});
            }
        } else {
            this.activeAudio.pause();
            if (this.video) this.video.pause();
        }
    }

    playIndex(idx, { rememberHistory = true } = {}) {
        const total = this.currentStationSongs.length;
        if (total === 0 || idx < 0 || idx >= total) return;
        if (rememberHistory && this.currentSongIndex >= 0 && this.currentSongIndex !== idx) {
            this.shuffleHistory.push(this.currentSongIndex);
            if (this.shuffleHistory.length > 50) this.shuffleHistory.shift();
        }
        this.currentSongIndex = idx;
        this.playSong(this.currentStationSongs[idx], true);
        this.renderQueueList();
    }

    playNextTrack() {
        const total = this.currentStationSongs.length;
        if (total === 0) return;
        const next = this.upcomingIndex >= 0 && this.upcomingIndex < total
            ? this.upcomingIndex
            : (this.currentSongIndex + 1) % total;
        this.playIndex(next);
    }

    playPrevTrack() {
        const total = this.currentStationSongs.length;
        if (total === 0) return;

        // Como en cualquier reproductor: si la canción ya avanzó, "anterior" la reinicia
        if ((this.hasSeparateAudio || this.videoIsMaster) && this.activeAudio && this.activeAudio.currentTime > 3) {
            this.activeAudio.currentTime = 0;
            if (this.video && this.video !== this.activeAudio && this.video.getAttribute('src')) this.video.currentTime = 0;
            this.updateProgress();
            return;
        }

        if (this.isShuffle && this.shuffleHistory.length > 0) {
            this.playIndex(this.shuffleHistory.pop(), { rememberHistory: false });
            return;
        }
        this.playIndex((this.currentSongIndex - 1 + total) % total, { rememberHistory: false });
    }

    updatePlayPauseIcon(isPlaying) {
        const btn = document.getElementById('btn-play-pause');
        if (btn) {
            btn.innerHTML = isPlaying ? '<i class="fa-solid fa-pause"></i>' : '<i class="fa-solid fa-play"></i>';
        }
        if ('mediaSession' in navigator) {
            try {
                navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
            } catch {
                // ignorar
            }
        }
    }

    updateProgress() {
        if (!this.activeAudio || !this.activeAudio.duration) return;
        const current = this.activeAudio.currentTime;
        const duration = this.activeAudio.duration;
        const percent = Math.min(100, Math.max(0, (current / duration) * 100));

        const fill = document.getElementById('progress-fill');
        const tCur = document.getElementById('time-current');
        const tTot = document.getElementById('time-total');
        if (fill) fill.style.width = `${percent}%`;
        if (tCur) tCur.textContent = this.formatTime(current);
        if (tTot) tTot.textContent = this.formatTime(duration);
        this.updateMediaSessionPosition();
    }

    formatTime(seconds) {
        if (isNaN(seconds) || !isFinite(seconds)) return '0:00';
        const mins = Math.floor(seconds / 60);
        const secs = Math.floor(seconds % 60);
        return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
    }

    renderQueueList() {
        const queueContainer = document.getElementById('mtv-queue-list');
        if (!queueContainer) return;

        queueContainer.innerHTML = '';
        this.currentStationSongs.forEach((song, idx) => {
            const isPlaying = idx === this.currentSongIndex;
            const item = document.createElement('div');
            item.className = `queue-item ${isPlaying ? 'playing' : ''}`;

            const img = document.createElement('img');
            img.src = SecurityGuard.validateImageSrc(song.cover);
            img.alt = SecurityGuard.sanitizeText(song.title, 60);

            const info = document.createElement('div');
            info.className = 'queue-item-info';

            const titleSpan = document.createElement('span');
            titleSpan.className = 'queue-item-title';
            titleSpan.textContent = song.title;
            if (song.videoUrl || song.videoBlob) {
                const icon = document.createElement('i');
                icon.className = 'fa-solid fa-clapperboard';
                icon.style.color = 'var(--cyber-magenta)';
                icon.style.marginLeft = '6px';
                titleSpan.appendChild(icon);
            }

            const bandSpan = document.createElement('span');
            bandSpan.className = 'queue-item-band';
            bandSpan.textContent = song.bandName || 'Banda';

            info.appendChild(titleSpan);
            info.appendChild(bandSpan);
            item.appendChild(img);
            item.appendChild(info);

            if (isPlaying) {
                const nowTag = document.createElement('i');
                nowTag.className = 'fa-solid fa-volume-high queue-now-tag';
                nowTag.setAttribute('aria-label', 'Sonando ahora');
                item.appendChild(nowTag);
            } else if (idx === this.upcomingIndex && this.currentStationSongs.length > 1) {
                const nextTag = document.createElement('span');
                nextTag.className = 'queue-next-tag';
                nextTag.textContent = this.isShuffle ? 'SIGUIENTE ⤨' : 'SIGUIENTE';
                item.appendChild(nextTag);
            }

            item.setAttribute('role', 'button');
            item.tabIndex = 0;
            item.addEventListener('click', () => this.playIndex(idx));
            item.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    this.playIndex(idx);
                }
            });
            queueContainer.appendChild(item);
        });

        // Mantener visible la canción en emisión dentro de la lista
        const playingEl = queueContainer.querySelector('.queue-item.playing');
        if (playingEl && queueContainer.scrollHeight > queueContainer.clientHeight) {
            const contRect = queueContainer.getBoundingClientRect();
            const itemRect = playingEl.getBoundingClientRect();
            const offset = itemRect.top - contRect.top - (queueContainer.clientHeight - playingEl.clientHeight) / 2;
            queueContainer.scrollBy({ top: offset, behavior: 'smooth' });
        }
    }
}
