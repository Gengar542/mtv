/* ==========================================================================
   BAND REGISTRATION & VALIDATED MULTIMEDIA UPLOADER MODULE
   ========================================================================== */

class BandRegistrationModule {
    constructor(dbManager, mtvPlayer) {
        this.db = dbManager;
        this.player = mtvPlayer;

        this.audioFile = null;
        this.videoFile = null;
        this.coverFile = null;
        this.coverPreviewUrl = null;
        this.ownedBands = [];

        this.initFormEvents();
    }

    async populateStationDropdowns() {
        const stations = await this.db.getAll('stations');
        const select = document.getElementById('target-station');
        const filterSelect = document.getElementById('filter-station-select');
        if (!select) return;

        const prevTarget = select.value;
        const prevFilter = filterSelect?.value || 'all';

        select.innerHTML = '';
        if (filterSelect) {
            filterSelect.innerHTML = '<option value="all">Todas las Estaciones</option>';
        }

        stations.forEach(st => {
            const opt = document.createElement('option');
            opt.value = st.id;
            opt.textContent = `${st.name} (${st.genre})`;
            select.appendChild(opt);

            if (filterSelect) {
                const fOpt = document.createElement('option');
                fOpt.value = st.id;
                fOpt.textContent = st.name;
                filterSelect.appendChild(fOpt);
            }
        });

        if (prevTarget && Array.from(select.options).some(o => o.value === prevTarget)) {
            select.value = prevTarget;
        }
        if (filterSelect && Array.from(filterSelect.options).some(o => o.value === prevFilter)) {
            filterSelect.value = prevFilter;
        }
    }

    async populateExistingBandsDropdown() {
        const bandSelect = document.getElementById('existing-band-select');
        if (!bandSelect) return;

        const userId = authEngine.getUserId();
        const isAdmin = authEngine.isAdmin();
        const allBands = await this.db.getAll('bands', { includeModerated: true });

        this.ownedBands = isAdmin
            ? allBands
            : allBands.filter(b => b.ownerId && b.ownerId === userId);

        bandSelect.innerHTML = '<option value="__new__">+ Registrar una banda nueva</option>';
        this.ownedBands.forEach(b => {
            const opt = document.createElement('option');
            opt.value = b.id;
            opt.textContent = `${b.name} (${b.genre})`;
            bandSelect.appendChild(opt);
        });

        this.toggleNewBandFields(bandSelect.value);
    }

    toggleNewBandFields(selectedValue) {
        const wrapper = document.getElementById('new-band-fields-wrapper');
        const nameInput = document.getElementById('band-name');
        const genreInput = document.getElementById('band-genre');
        const stationSelect = document.getElementById('target-station');
        const isNew = !selectedValue || selectedValue === '__new__';

        if (wrapper) wrapper.style.display = isNew ? 'flex' : 'none';
        if (nameInput) nameInput.required = isNew;
        if (genreInput) genreInput.required = isNew;

        if (!isNew) {
            const existing = this.ownedBands.find(b => b.id === selectedValue);
            if (existing && stationSelect && existing.stationId) {
                stationSelect.value = existing.stationId;
            }
        }
        this.updatePreview();
    }

    updatePreview() {
        const bandSelect = document.getElementById('existing-band-select');
        const selectedBandId = bandSelect?.value || '__new__';
        const existingBand = selectedBandId !== '__new__'
            ? this.ownedBands.find(b => b.id === selectedBandId)
            : null;

        const nameInput = document.getElementById('band-name');
        const genreInput = document.getElementById('band-genre');
        const stationSelect = document.getElementById('target-station');
        const songInput = document.getElementById('song-title');
        const albumInput = document.getElementById('song-album');

        const selectedStationText = stationSelect?.options[stationSelect.selectedIndex]?.text || 'ESTACIÓN';
        const bandDisplay = existingBand ? existingBand.name : (nameInput?.value || 'NOMBRE DE TU BANDA');
        const genreDisplay = existingBand ? existingBand.genre : (genreInput?.value || 'Género');

        const prevBand = document.getElementById('prev-band');
        const prevSong = document.getElementById('prev-song');
        const prevStation = document.getElementById('prev-station');
        const prevAlbum = document.getElementById('prev-album');
        const prevGenre = document.getElementById('prev-genre');

        if (prevBand) prevBand.textContent = bandDisplay.toUpperCase();
        if (prevSong) prevSong.textContent = (songInput?.value || 'TÍTULO DE TU CANCIÓN').toUpperCase();
        if (prevStation) prevStation.textContent = selectedStationText.split('(')[0].trim().toUpperCase();
        if (prevAlbum) {
            prevAlbum.innerHTML = `<i class="fa-solid fa-compact-disc"></i> Álbum: ${SecurityGuard.escapeHtml(albumInput?.value || 'Single')}`;
        }
        if (prevGenre) {
            prevGenre.innerHTML = `<i class="fa-solid fa-music"></i> ${SecurityGuard.escapeHtml(genreDisplay)}`;
        }
    }

    initFormEvents() {
        const form = document.getElementById('band-register-form');
        if (!form) return;

        const bandSelect = document.getElementById('existing-band-select');
        bandSelect?.addEventListener('change', (e) => this.toggleNewBandFields(e.target.value));

        ['band-name', 'band-genre', 'target-station', 'song-title', 'song-album'].forEach(id => {
            document.getElementById(id)?.addEventListener('input', () => this.updatePreview());
        });

        // Audio File Handling con validación binaria
        const songFileInput = document.getElementById('song-file');
        songFileInput?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            const label = document.getElementById('audio-file-name');
            if (!file) {
                this.audioFile = null;
                if (label) label.textContent = 'Seleccionar archivo de audio (opcional si subes videoclip)';
                return;
            }

            const check = await SecurityGuard.validateUploadFile(file, 'audio');
            if (!check.valid) {
                e.target.value = '';
                this.audioFile = null;
                if (label) label.textContent = 'Seleccionar archivo de audio (opcional si subes videoclip)';
                window.app?.showToast(check.reason, 'error');
                return;
            }

            this.audioFile = file;
            const mb = (file.size / (1024 * 1024)).toFixed(2);
            if (label) label.textContent = `Audio verificado (${check.signature.toUpperCase()}, ${mb} MB): ${file.name}`;
        });

        // Cover Image Handling con validación binaria + vista previa
        const coverFileInput = document.getElementById('cover-file');
        coverFileInput?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            const label = document.getElementById('cover-file-name');
            const thumb = document.getElementById('cover-preview-thumb');

            if (this.coverPreviewUrl) {
                URL.revokeObjectURL(this.coverPreviewUrl);
                this.coverPreviewUrl = null;
            }

            if (!file) {
                this.coverFile = null;
                if (label) label.textContent = 'Subir imagen JPG, PNG o WebP (máx. 5 MB)';
                if (thumb) thumb.style.display = 'none';
                return;
            }

            const check = await SecurityGuard.validateUploadFile(file, 'cover');
            if (!check.valid) {
                e.target.value = '';
                this.coverFile = null;
                if (label) label.textContent = 'Subir imagen JPG, PNG o WebP (máx. 5 MB)';
                if (thumb) thumb.style.display = 'none';
                window.app?.showToast(check.reason, 'error');
                return;
            }

            this.coverFile = file;
            this.coverPreviewUrl = URL.createObjectURL(file);
            if (thumb) {
                thumb.src = this.coverPreviewUrl;
                thumb.style.display = 'block';
            }
            if (label) label.textContent = `Portada verificada (${check.signature.toUpperCase()}): ${file.name}`;
        });

        // Video File Handling con validación binaria
        const videoFileInput = document.getElementById('video-file');
        videoFileInput?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            const label = document.getElementById('video-file-name');
            if (!file) {
                this.videoFile = null;
                if (label) label.textContent = 'Subir archivo MP4 o WebM (máx. 50 MB, opcional)';
                return;
            }

            const check = await SecurityGuard.validateUploadFile(file, 'video');
            if (!check.valid) {
                e.target.value = '';
                this.videoFile = null;
                if (label) label.textContent = 'Subir archivo MP4 o WebM (máx. 50 MB, opcional)';
                window.app?.showToast(check.reason, 'error');
                return;
            }

            this.videoFile = file;
            const mb = (file.size / (1024 * 1024)).toFixed(2);
            if (label) label.textContent = `Videoclip verificado (${check.signature.toUpperCase()}, ${mb} MB): ${file.name}`;
        });

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            await this.handleFormSubmit();
        });
    }

    async handleFormSubmit() {
        if (!authEngine.canPublishBand()) {
            window.app?.showToast('Debes iniciar sesión con una cuenta tipo Banda o Admin.', 'error');
            return;
        }

        if (!SecurityGuard.canSubmitAction('band-upload')) {
            window.app?.showToast('Espera unos segundos antes de enviar otro lanzamiento.', 'warning');
            return;
        }

        const submitBtn = document.getElementById('btn-submit-band');
        const originalBtnHtml = '<i class="fa-solid fa-paper-plane"></i> PUBLICAR BANDA Y LANZAR VIDEOCLIP';
        submitBtn.disabled = true;

        try {
            const selectedBandId = document.getElementById('existing-band-select')?.value || '__new__';
            const isNewBand = selectedBandId === '__new__';

            const stationId = document.getElementById('target-station').value;
            const songTitle = SecurityGuard.sanitizeText(document.getElementById('song-title').value, 120);
            const songAlbum = SecurityGuard.sanitizeText(document.getElementById('song-album').value, 100) || 'Single';
            const audioUrlFallbackRaw = document.getElementById('audio-url-fallback')?.value.trim() || '';
            const videoUrlFallbackRaw = document.getElementById('video-url-fallback')?.value.trim() || '';

            if (!songTitle) {
                throw new Error('Debes ingresar el título de la canción.');
            }

            const ytVideoIdPreview = (!this.videoFile && videoUrlFallbackRaw)
                ? SecurityGuard.parseYouTubeVideoId(videoUrlFallbackRaw)
                : null;

            // Un videoclip (archivo MP4/WebM, enlace MP4 o YouTube) puede publicarse solo: suena con su propio audio
            const hasAudioSource = Boolean(this.audioFile || audioUrlFallbackRaw);
            const hasVideoSource = Boolean(this.videoFile || videoUrlFallbackRaw);
            if (!hasAudioSource && !hasVideoSource) {
                throw new Error('Debes subir un audio o un videoclip (archivo MP4/WebM, enlace MP4 HTTPS o YouTube).');
            }

            let safeAudioFallback = null;
            if (!this.audioFile && audioUrlFallbackRaw) {
                safeAudioFallback = SecurityGuard.validateSafeUrl(audioUrlFallbackRaw, { allowHttp: true });
                if (!safeAudioFallback) {
                    throw new Error('El enlace de audio ingresado no es una URL segura válida.');
                }
            }

            let safeVideoFallback = null;
            if (!this.videoFile && videoUrlFallbackRaw) {
                if (ytVideoIdPreview) {
                    safeVideoFallback = `https://www.youtube.com/watch?v=${ytVideoIdPreview}`;
                } else {
                    safeVideoFallback = SecurityGuard.validateSafeUrl(videoUrlFallbackRaw, { allowHttp: true });
                    if (!safeVideoFallback) {
                        throw new Error('El enlace del videoclip debe ser una URL válida de MP4/WebM o YouTube.');
                    }
                }
            }

            // 0. Rechazar videoclips ya publicados antes de subir nada a Storage
            if (safeVideoFallback) {
                submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Verificando que el videoclip no esté repetido...';
                const dup = await this.db.findDuplicateVideo(safeVideoFallback);
                if (dup) throw new Error(StationDB.describeDuplicate(dup));
            }

            // 1. Subir portada a Supabase Storage si existe (o miniatura oficial de YouTube)
            let coverUrl = ytVideoIdPreview
                ? `https://i.ytimg.com/vi/${ytVideoIdPreview}/hqdefault.jpg`
                : SecurityGuard.DEFAULT_COVER_FALLBACK;
            if (this.coverFile) {
                submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Subiendo portada a Storage seguro...';
                const uploadedCover = await this.db.uploadMedia(this.coverFile, 'cover');
                coverUrl = uploadedCover.publicUrl;
            } else if (!isNewBand) {
                const existing = this.ownedBands.find(b => b.id === selectedBandId);
                if (existing?.cover) coverUrl = existing.cover;
            }

            // 2. Subir audio a Supabase Storage si es archivo
            let audioUrl = safeAudioFallback;
            if (this.audioFile) {
                submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Subiendo pista de audio a Storage...';
                const uploadedAudio = await this.db.uploadMedia(this.audioFile, 'audio');
                audioUrl = uploadedAudio.publicUrl;
            }

            // 3. Subir videoclip a Supabase Storage si es archivo
            let videoUrl = safeVideoFallback;
            if (this.videoFile) {
                submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Subiendo videoclip a Storage...';
                const uploadedVideo = await this.db.uploadMedia(this.videoFile, 'video');
                videoUrl = uploadedVideo.publicUrl;
            }

            // 4. Crear o reutilizar banda
            let targetBand;
            if (isNewBand) {
                submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Registrando ficha de banda...';
                const bandName = SecurityGuard.sanitizeText(document.getElementById('band-name').value, 100);
                const bandGenre = SecurityGuard.sanitizeText(document.getElementById('band-genre').value, 80);
                const bandBio = SecurityGuard.sanitizeText(document.getElementById('band-bio').value, 600, { allowNewlines: true });
                const bandInstagram = SecurityGuard.sanitizeInstagramHandle(document.getElementById('band-instagram').value);

                if (!bandName || !bandGenre) {
                    throw new Error('Nombre y género de la banda son obligatorios.');
                }

                targetBand = await this.db.createBand({
                    id: `band-${Date.now()}`,
                    name: bandName,
                    genre: bandGenre,
                    stationId,
                    bio: bandBio,
                    cover: coverUrl,
                    instagram: bandInstagram
                });
            } else {
                targetBand = this.ownedBands.find(b => b.id === selectedBandId);
                if (!targetBand) throw new Error('La banda seleccionada no existe o no te pertenece.');
            }

            // 5. Publicar canción + videoclip
            submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Publicando tema en Neon TV...';
            const createdSong = await this.db.createSong({
                bandId: targetBand.id,
                bandName: targetBand.name,
                title: songTitle,
                album: songAlbum,
                stationId,
                audioUrl,
                videoUrl,
                cover: coverUrl,
                year: new Date().getFullYear()
            });

            window.app?.showToast(`¡"${createdSong.title}" de ${targetBand.name} ya está al aire en Neon TV!`, 'success');

            document.getElementById('band-register-form').reset();
            this.audioFile = null;
            this.videoFile = null;
            this.coverFile = null;
            if (this.coverPreviewUrl) {
                URL.revokeObjectURL(this.coverPreviewUrl);
                this.coverPreviewUrl = null;
            }

            const thumb = document.getElementById('cover-preview-thumb');
            if (thumb) thumb.style.display = 'none';
            document.getElementById('audio-file-name').textContent = 'Seleccionar archivo de audio (opcional si subes videoclip)';
            document.getElementById('cover-file-name').textContent = 'Subir imagen JPG, PNG o WebP (máx. 5 MB)';
            document.getElementById('video-file-name').textContent = 'Subir archivo MP4 o WebM (máx. 50 MB, opcional)';

            await this.populateExistingBandsDropdown();
            await window.app?.refreshAllDataViews();
            window.app?.switchView('mtv-view');
            await this.player.loadStation(stationId, createdSong.id, true);
        } catch (err) {
            console.error('Error al registrar banda/tema:', err);
            window.app?.showToast(err.message || 'No se pudo publicar el lanzamiento.', 'error');
        } finally {
            submitBtn.disabled = false;
            submitBtn.innerHTML = originalBtnHtml;
        }
    }
}
