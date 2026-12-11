/* ==========================================================================
   MAIN APPLICATION SPA CONTROLLER (SECURE NEON TV BROADCAST v3)
   ========================================================================== */

class App {
    constructor() {
        this.db = dbManager;
        this.auth = authEngine;
        this.visualizer = null;
        this.player = null;
        this.bandModule = null;
        this.likedSongs = new Set();
        this.schemaHealth = null;
        this.searchDebounceTimer = null;
        this.activeConfirmResolver = null;
    }

    async init() {
        try {
            await this.db.init();
            await this.auth.init();

            // Registro de visita (no bloqueante; la IP la obtiene Supabase en el servidor)
            this.db.logSiteVisit();

            this.visualizer = new MTVVisualizer('visualizer-canvas', document.getElementById('audio-engine'));
            this.player = new MTVPlayer(this.db, this.visualizer);
            this.bandModule = new BandRegistrationModule(this.db, this.player);

            this.initNavigation();
            this.initMobileDrawer();
            this.initAuthUI();
            this.initModals();
            this.initGlobalSearch();
            this.initAttackDetection();
            this.initDirectoryFilters();
            this.initLikeButton();
            this.initLiveClock();
            this.initVisualizerSelector();
            this.initAdminSection();

            this.auth.onChange(async (user) => {
                await this.syncUserLikes(user);
                this.updateAuthSessionUI();
                await this.bandModule.populateExistingBandsDropdown();
                if (this.player.currentSong) {
                    this.syncLikeButtonUI(this.player.currentSong);
                }
                if (document.getElementById('my-studio-view')?.classList.contains('active')) {
                    this.renderMyStudio();
                }
                if (document.getElementById('admin-view')?.classList.contains('active')) {
                    this.renderAdminDashboard();
                }
            });

            await this.syncUserLikes(this.auth.currentUser);
            this.updateAuthSessionUI();

            await this.bandModule.populateStationDropdowns();
            await this.bandModule.populateExistingBandsDropdown();
            await this.refreshAllDataViews();

            // Diagnóstico no bloqueante del esquema v3 en Supabase
            this.refreshSchemaHealth();

            // Retomar la última estación escuchada (si sigue existiendo)
            const stations = await this.db.getAll('stations');
            if (stations.length > 0) {
                const savedId = this.player.getSavedStationId();
                const startStation = stations.find(s => s.id === savedId) || stations[0];
                await this.player.loadStation(startStation.id, null, false);
            }

            console.log('Neon TV Secure Broadcast Platform v3.0 Ready.');
        } catch (e) {
            console.error('Error al inicializar la plataforma:', e);
            this.showToast('Error al iniciar algunos módulos. Revisa la consola.', 'error');
        }
    }

    async refreshSchemaHealth() {
        if (typeof window.checkSupabaseSchemaHealth === 'function') {
            this.schemaHealth = await window.checkSupabaseSchemaHealth();
            this.renderSchemaHealthBanner();
        }
    }

    renderSchemaHealthBanner() {
        const alertEl = document.getElementById('admin-schema-alert');
        const authNotice = document.getElementById('auth-schema-notice');
        if (!this.schemaHealth) return;

        if (!this.schemaHealth.schemaV3Ready) {
            const missingText = this.schemaHealth.missingItems.join(', ');
            if (alertEl) {
                alertEl.style.display = 'flex';
                const detailEl = document.getElementById('admin-schema-alert-detail');
                if (detailEl) {
                    detailEl.textContent = `Faltan objetos de seguridad en Supabase (${missingText}). Ejecuta el archivo supabase-setup.sql en Supabase Dashboard > SQL Editor.`;
                }
            }
            if (authNotice) {
                authNotice.style.display = 'block';
                authNotice.textContent = 'Aviso: Ejecuta supabase-setup.sql en Supabase SQL Editor para activar perfiles protegidos, RLS y Storage.';
            }
        } else {
            if (alertEl) alertEl.style.display = 'none';
            if (authNotice) authNotice.style.display = 'none';
        }
    }

    async syncUserLikes(user) {
        if (user && user.id) {
            this.likedSongs = await this.db.getUserLikedSongIds(user.id);
        } else {
            this.likedSongs = new Set();
        }
    }

    async refreshAllDataViews() {
        await this.renderStations();
        await this.applyDirectoryFilters();
        if (this.auth.canPublishBand()) {
            await this.renderMyStudio();
        }
        if (this.auth.isAdmin()) {
            await this.renderAdminDashboard();
        }
    }

    showToast(message, type = 'info') {
        const container = document.getElementById('cyber-toast-container');
        if (!container) return;

        const toast = document.createElement('div');
        toast.className = `cyber-toast toast-${type}`;

        const icon = document.createElement('i');
        if (type === 'success') {
            icon.className = 'fa-solid fa-circle-check';
            icon.style.color = 'var(--cyber-green)';
        } else if (type === 'like') {
            icon.className = 'fa-solid fa-heart';
            icon.style.color = 'var(--cyber-magenta)';
        } else if (type === 'error') {
            icon.className = 'fa-solid fa-triangle-exclamation';
            icon.style.color = '#ff5555';
        } else if (type === 'warning') {
            icon.className = 'fa-solid fa-shield-halved';
            icon.style.color = 'var(--cyber-gold)';
        } else {
            icon.className = 'fa-solid fa-circle-info';
            icon.style.color = 'var(--cyber-cyan)';
        }

        const span = document.createElement('span');
        span.textContent = String(message || '');

        toast.appendChild(icon);
        toast.appendChild(span);
        container.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateX(50px)';
            setTimeout(() => toast.remove(), 300);
        }, 3800);
    }

    // ----------------------------------------------------------------------
    // MODALES PERSONALIZADOS (SIN alert / confirm / prompt)
    // ----------------------------------------------------------------------
    initModals() {
        const confirmModal = document.getElementById('cyber-confirm-modal');
        const btnCancel = document.getElementById('btn-confirm-cancel');
        const btnOk = document.getElementById('btn-confirm-ok');

        const resolveConfirm = (val) => {
            if (confirmModal) confirmModal.style.display = 'none';
            if (this.activeConfirmResolver) {
                const res = this.activeConfirmResolver;
                this.activeConfirmResolver = null;
                res(val);
            }
        };

        btnCancel?.addEventListener('click', () => resolveConfirm(false));
        btnOk?.addEventListener('click', () => resolveConfirm(true));
        confirmModal?.addEventListener('click', (e) => {
            if (e.target === confirmModal) resolveConfirm(false);
        });

        const editModal = document.getElementById('cyber-edit-modal');
        document.getElementById('btn-edit-cancel')?.addEventListener('click', () => {
            if (editModal) editModal.style.display = 'none';
        });
        editModal?.addEventListener('click', (e) => {
            if (e.target === editModal) editModal.style.display = 'none';
        });
    }

    showConfirmModal({ title = 'Confirmar Acción', message = '', confirmText = 'CONFIRMAR' }) {
        const modal = document.getElementById('cyber-confirm-modal');
        const titleEl = document.getElementById('confirm-modal-title');
        const msgEl = document.getElementById('confirm-modal-message');
        const okBtn = document.getElementById('btn-confirm-ok');

        if (!modal) return Promise.resolve(false);
        if (titleEl) titleEl.textContent = title;
        if (msgEl) msgEl.textContent = message;
        if (okBtn) okBtn.textContent = confirmText;

        modal.style.display = 'flex';
        return new Promise((resolve) => {
            this.activeConfirmResolver = resolve;
        });
    }

    showEditModal({ title, fields, onSave }) {
        const modal = document.getElementById('cyber-edit-modal');
        const titleEl = document.getElementById('edit-modal-title');
        const fieldsBox = document.getElementById('edit-modal-fields');
        const form = document.getElementById('edit-modal-form');
        if (!modal || !fieldsBox || !form) return;

        if (titleEl) titleEl.textContent = title;
        fieldsBox.innerHTML = '';

        fields.forEach(f => {
            const group = document.createElement('div');
            group.className = 'auth-form-field';

            const label = document.createElement('label');
            label.setAttribute('for', `edit-field-${f.name}`);
            label.textContent = f.label;

            const input = f.type === 'textarea' ? document.createElement('textarea') : document.createElement('input');
            input.id = `edit-field-${f.name}`;
            input.name = f.name;
            if (f.type !== 'textarea') input.type = f.type || 'text';
            else input.rows = 3;
            input.value = f.value || '';
            if (f.required) input.required = true;
            if (f.maxLength) input.maxLength = f.maxLength;

            group.appendChild(label);
            group.appendChild(input);
            fieldsBox.appendChild(group);
        });

        form.onsubmit = async (e) => {
            e.preventDefault();
            const values = {};
            fields.forEach(f => {
                const el = document.getElementById(`edit-field-${f.name}`);
                values[f.name] = el ? el.value : '';
            });
            try {
                await onSave(values);
                modal.style.display = 'none';
            } catch (err) {
                this.showToast(err.message || 'No se pudieron guardar los cambios.', 'error');
            }
        };

        modal.style.display = 'flex';
    }

    // ----------------------------------------------------------------------
    // SISTEMA DE ME GUSTA (PERSISTENTE EN SUPABASE)
    // ----------------------------------------------------------------------
    syncLikeButtonUI(song) {
        const likeBtn = document.getElementById('btn-like-song');
        const iconHeart = document.getElementById('icon-like-heart');
        const lblCount = document.getElementById('lbl-like-count');
        if (!likeBtn || !song) return;

        const isLiked = this.likedSongs.has(song.id);
        likeBtn.classList.toggle('liked', isLiked);
        if (iconHeart) iconHeart.className = isLiked ? 'fa-solid fa-heart' : 'fa-regular fa-heart';
        if (lblCount) lblCount.textContent = String(song.likesCount || 0);
    }

    initLikeButton() {
        const likeBtn = document.getElementById('btn-like-song');
        if (!likeBtn) return;

        likeBtn.addEventListener('click', async () => {
            const currentSong = this.player.currentSong;
            if (!currentSong) return;

            if (!this.auth.isLoggedIn()) {
                this.showToast('Inicia sesión para guardar tu Me Gusta en la nube.', 'warning');
                const authModal = document.getElementById('auth-modal');
                if (authModal) authModal.style.display = 'flex';
                return;
            }

            const currentlyLiked = this.likedSongs.has(currentSong.id);
            likeBtn.disabled = true;
            try {
                const result = await this.db.toggleSongLike(currentSong.id, currentlyLiked);
                if (result.liked) {
                    this.likedSongs.add(currentSong.id);
                    this.showToast(`¡"${currentSong.title}" añadida a tus favoritos!`, 'like');
                } else {
                    this.likedSongs.delete(currentSong.id);
                    this.showToast(`Has quitado "${currentSong.title}" de tus favoritos.`);
                }
                currentSong.likesCount = result.likesCount;
                this.syncLikeButtonUI(currentSong);
            } catch (err) {
                this.showToast(err.message || 'No se pudo actualizar tu Me Gusta.', 'error');
            } finally {
                likeBtn.disabled = false;
            }
        });
    }

    // ----------------------------------------------------------------------
    // BÚSQUEDA Y FILTROS DEL DIRECTORIO (ANTI-XSS)
    // ----------------------------------------------------------------------
    initAttackDetection() {
        this.reportedAttacks = new Set();
        // Revisa cada formulario al enviarse (login, registro, bandas, estaciones...)
        document.addEventListener('submit', (e) => {
            const form = e.target;
            if (!(form instanceof HTMLFormElement)) return;
            form.querySelectorAll('input, textarea').forEach(field => {
                if (['file', 'checkbox', 'radio', 'hidden', 'submit', 'button'].includes(field.type)) return;
                this.reportAttackAttempt(field.value, field.id || field.name || form.id || 'formulario', field.type === 'password');
            });
        }, true);
    }

    /**
     * Si el texto parece un intento de ataque, lo deja en la auditoría (con la IP,
     * que agrega Supabase). Una vez por tipo y campo en cada visita.
     * Nunca guarda el contenido de un campo de contraseña.
     */
    reportAttackAttempt(value, fieldName, isSecret = false) {
        const attack = SecurityGuard.detectAttackPattern(value);
        if (!attack) return null;

        const key = `${attack.type}:${fieldName}`;
        if (this.reportedAttacks?.has(key)) return attack;
        this.reportedAttacks?.add(key);

        const details = { attack: attack.type, field: String(fieldName).slice(0, 60) };
        if (!isSecret) details.sample = String(value).slice(0, 120);
        this.auth.logSecurityEvent('VALIDATION_BLOCKED', 'input', details.field, details);
        return attack;
    }

    initGlobalSearch() {
        const searchInput = document.getElementById('global-search-input');
        const clearBtn = document.getElementById('btn-clear-search');
        if (!searchInput) return;

        searchInput.addEventListener('input', (e) => {
            const rawVal = e.target.value;
            if (clearBtn) clearBtn.style.display = rawVal.trim() ? 'inline-flex' : 'none';
            if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
            this.searchDebounceTimer = setTimeout(() => {
                this.reportAttackAttempt(rawVal, 'global-search-input');
                const query = SecurityGuard.sanitizeText(rawVal, 80).toLowerCase();
                if (query) {
                    this.switchView('bands-view');
                }
                this.applyDirectoryFilters();
            }, 180);
        });

        clearBtn?.addEventListener('click', () => {
            searchInput.value = '';
            clearBtn.style.display = 'none';
            this.applyDirectoryFilters();
        });
    }

    initDirectoryFilters() {
        document.getElementById('filter-station-select')?.addEventListener('change', () => this.applyDirectoryFilters());
        document.getElementById('filter-video-only')?.addEventListener('change', () => this.applyDirectoryFilters());
    }

    async applyDirectoryFilters() {
        const stationFilter = document.getElementById('filter-station-select')?.value || 'all';
        const videoOnly = Boolean(document.getElementById('filter-video-only')?.checked);
        const searchQuery = SecurityGuard.sanitizeText(document.getElementById('global-search-input')?.value || '', 80).toLowerCase();
        await this.renderBands(stationFilter, searchQuery, videoOnly);
    }

    // ----------------------------------------------------------------------
    // AUTENTICACIÓN SUPABASE AUTH + PROTECCIÓN ANTI-FUERZA BRUTA
    // ----------------------------------------------------------------------
    initAuthUI() {
        const modal = document.getElementById('auth-modal');
        const openBtn = document.getElementById('btn-open-auth-modal');
        const closeBtn = document.getElementById('btn-close-auth');
        const logoutBtn = document.getElementById('btn-logout');

        const tabLogin = document.getElementById('tab-btn-login');
        const tabRegister = document.getElementById('tab-btn-register');
        const formLogin = document.getElementById('form-login');
        const formRegister = document.getElementById('form-register');

        openBtn?.addEventListener('click', () => {
            if (modal) modal.style.display = 'flex';
            this.updateLoginLockoutNotice();
        });
        closeBtn?.addEventListener('click', () => { if (modal) modal.style.display = 'none'; });
        modal?.addEventListener('click', (e) => {
            if (e.target === modal) modal.style.display = 'none';
        });

        logoutBtn?.addEventListener('click', async () => {
            await this.auth.logout();
            this.showToast('Has cerrado sesión de forma segura.');
        });

        tabLogin?.addEventListener('click', () => {
            tabLogin.classList.add('active');
            tabRegister?.classList.remove('active');
            formLogin?.classList.add('active');
            formRegister?.classList.remove('active');
        });

        tabRegister?.addEventListener('click', () => {
            tabRegister.classList.add('active');
            tabLogin?.classList.remove('active');
            formRegister?.classList.add('active');
            formLogin?.classList.remove('active');
        });

        // Toggle visibilidad de contraseñas
        this.bindPasswordToggle('btn-toggle-login-pass', 'login-password');
        this.bindPasswordToggle('btn-toggle-reg-pass', 'reg-password');

        // Medidor de fortaleza de contraseña en tiempo real
        const regPassInput = document.getElementById('reg-password');
        regPassInput?.addEventListener('input', (e) => {
            this.updatePasswordStrengthUI(e.target.value);
        });

        // Login submit
        formLogin?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const submitBtn = formLogin.querySelector('button[type="submit"]');
            if (submitBtn) submitBtn.disabled = true;

            try {
                const email = document.getElementById('login-email').value;
                const pass = document.getElementById('login-password').value;
                const res = await this.auth.login(email, pass);

                if (res.success) {
                    if (modal) modal.style.display = 'none';
                    formLogin.reset();
                    this.updateLoginLockoutNotice();
                    this.showToast(`Bienvenido/a, ${res.user.name} (${res.user.role.toUpperCase()})`, 'success');
                } else {
                    this.updateLoginLockoutNotice();
                    this.showToast(res.message || 'No se pudo iniciar sesión.', res.locked ? 'warning' : 'error');
                }
            } finally {
                if (submitBtn) submitBtn.disabled = false;
            }
        });

        // Register submit
        formRegister?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const submitBtn = formRegister.querySelector('button[type="submit"]');
            if (submitBtn) submitBtn.disabled = true;

            try {
                const name = document.getElementById('reg-name').value;
                const email = document.getElementById('reg-email').value;
                const pass = document.getElementById('reg-password').value;
                const role = document.getElementById('reg-role').value;

                const res = await this.auth.register(name, email, pass, role);
                if (res.success) {
                    formRegister.reset();
                    this.updatePasswordStrengthUI('');
                    if (res.requiresEmailVerification) {
                        this.showToast(res.message, 'warning');
                        tabLogin?.click();
                    } else {
                        if (modal) modal.style.display = 'none';
                        this.showToast(`¡Cuenta segura creada! Bienvenido/a ${res.user.name}.`, 'success');
                    }
                } else {
                    this.showToast(res.message || 'No se pudo crear la cuenta.', 'error');
                }
            } finally {
                if (submitBtn) submitBtn.disabled = false;
            }
        });
    }

    bindPasswordToggle(btnId, inputId) {
        const btn = document.getElementById(btnId);
        const input = document.getElementById(inputId);
        if (!btn || !input) return;
        btn.addEventListener('click', () => {
            const isHidden = input.type === 'password';
            input.type = isHidden ? 'text' : 'password';
            btn.innerHTML = isHidden ? '<i class="fa-solid fa-eye-slash"></i>' : '<i class="fa-solid fa-eye"></i>';
        });
    }

    updatePasswordStrengthUI(password) {
        const bar = document.getElementById('password-strength-bar');
        const label = document.getElementById('password-strength-label');
        const hints = document.getElementById('password-strength-hints');
        if (!bar || !label || !hints) return;

        if (!password) {
            bar.style.width = '0%';
            bar.style.backgroundColor = 'var(--text-muted)';
            label.textContent = 'Mínimo 8 caracteres, mayúscula, minúscula y número';
            hints.textContent = '';
            return;
        }

        const check = SecurityGuard.validatePasswordStrength(password);
        const pct = Math.min(100, Math.max(15, (check.score / 5) * 100));
        const colors = ['#ff4444', '#ff6644', '#ffb800', '#00F0FF', '#39FF14', '#39FF14'];
        const color = colors[Math.min(check.score, colors.length - 1)];

        bar.style.width = `${pct}%`;
        bar.style.backgroundColor = color;
        label.textContent = `Seguridad: ${check.label}`;
        label.style.color = color;
        hints.textContent = check.issues.length > 0 ? `Falta: ${check.issues.join(' • ')}` : 'Cumple la política de contraseña segura.';
    }

    updateLoginLockoutNotice() {
        const notice = document.getElementById('login-security-notice');
        if (!notice) return;
        const status = SecurityGuard.loginGuard.canAttempt();
        if (!status.allowed) {
            notice.style.display = 'block';
            notice.textContent = `Protección anti-fuerza bruta activa: reintenta en ${status.remainingSeconds} segundos.`;
        } else {
            notice.style.display = 'none';
            notice.textContent = '';
        }
    }

    updateAuthSessionUI() {
        const user = this.auth.currentUser;
        const loggedBadge = document.getElementById('user-logged-badge');
        const openAuthBtn = document.getElementById('btn-open-auth-modal');
        const headerEmail = document.getElementById('header-user-email');
        const headerRole = document.getElementById('header-role-badge');

        const navRegisterBtn = document.getElementById('nav-btn-register');
        const navMyStudioBtn = document.getElementById('nav-btn-my-studio');
        const headerQuickReg = document.getElementById('btn-quick-register');
        const adminNavBtn = document.getElementById('nav-btn-admin');

        if (user) {
            if (loggedBadge) loggedBadge.style.display = 'flex';
            if (openAuthBtn) openAuthBtn.style.display = 'none';
            if (headerEmail) headerEmail.textContent = user.email;
            if (headerRole) headerRole.textContent = user.role.toUpperCase();

            const canBand = user.role === 'banda' || user.role === 'admin';
            const isAdmin = user.role === 'admin';

            if (navRegisterBtn) navRegisterBtn.style.display = canBand ? 'flex' : 'none';
            if (navMyStudioBtn) navMyStudioBtn.style.display = canBand ? 'flex' : 'none';
            if (headerQuickReg) headerQuickReg.style.display = canBand ? 'inline-flex' : 'none';
            if (adminNavBtn) adminNavBtn.style.display = isAdmin ? 'flex' : 'none';

            // Si perdió permisos estando en una vista protegida, regresar al monitor
            const activeViewId = document.querySelector('.view-section.active')?.id;
            if (activeViewId === 'admin-view' && !isAdmin) this.switchView('mtv-view');
            if ((activeViewId === 'register-view' || activeViewId === 'my-studio-view') && !canBand) this.switchView('mtv-view');
        } else {
            if (loggedBadge) loggedBadge.style.display = 'none';
            if (openAuthBtn) openAuthBtn.style.display = 'inline-flex';
            if (navRegisterBtn) navRegisterBtn.style.display = 'none';
            if (navMyStudioBtn) navMyStudioBtn.style.display = 'none';
            if (headerQuickReg) headerQuickReg.style.display = 'none';
            if (adminNavBtn) adminNavBtn.style.display = 'none';

            const activeViewId = document.querySelector('.view-section.active')?.id;
            if (activeViewId === 'register-view' || activeViewId === 'my-studio-view' || activeViewId === 'admin-view') {
                this.switchView('mtv-view');
            }
        }
    }

    // ----------------------------------------------------------------------
    // NAVEGACIÓN & DRAWER MÓVIL
    // ----------------------------------------------------------------------
    initMobileDrawer() {
        const menuBtn = document.getElementById('btn-mobile-menu');
        const sidebar = document.getElementById('console-sidebar');
        const backdrop = document.getElementById('mobile-drawer-backdrop');

        const closeDrawer = () => {
            sidebar?.classList.remove('open');
            backdrop?.classList.remove('active');
        };

        menuBtn?.addEventListener('click', () => {
            const willOpen = !sidebar?.classList.contains('open');
            sidebar?.classList.toggle('open', willOpen);
            backdrop?.classList.toggle('active', willOpen);
        });

        backdrop?.addEventListener('click', closeDrawer);
        this.closeMobileDrawer = closeDrawer;
    }

    initNavigation() {
        const navBtns = document.querySelectorAll('.console-nav-btn[data-view]');
        navBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                const viewId = btn.getAttribute('data-view');
                this.switchView(viewId);
                this.closeMobileDrawer?.();
            });
        });

        document.getElementById('btn-quick-register')?.addEventListener('click', () => {
            this.switchView('register-view');
            this.closeMobileDrawer?.();
        });
    }

    switchView(viewId) {
        if (viewId === 'admin-view' && !this.auth.isAdmin()) {
            this.showToast('Acceso denegado: solo el Director Admin puede entrar aquí.', 'error');
            return;
        }
        if ((viewId === 'register-view' || viewId === 'my-studio-view') && !this.auth.canPublishBand()) {
            this.showToast('Inicia sesión como Banda o Admin para usar el estudio.', 'warning');
            return;
        }

        document.querySelectorAll('.view-section').forEach(sec => sec.classList.remove('active'));
        document.querySelectorAll('.console-nav-btn').forEach(btn => btn.classList.remove('active'));

        document.getElementById(viewId)?.classList.add('active');
        document.querySelector(`.console-nav-btn[data-view="${viewId}"]`)?.classList.add('active');

        if (viewId === 'register-view') {
            this.bandModule?.populateExistingBandsDropdown();
        } else if (viewId === 'my-studio-view') {
            this.renderMyStudio();
        } else if (viewId === 'admin-view') {
            this.renderAdminDashboard();
        } else if (viewId === 'mtv-view' && this.visualizer) {
            setTimeout(() => this.visualizer.initCanvasSize(), 80);
        }
    }

    // ----------------------------------------------------------------------
    // RENDERIZADO SEGURO DE ESTACIONES Y DIRECTORIO DE BANDAS
    // ----------------------------------------------------------------------
    async renderStations() {
        const stationsGrid = document.getElementById('stations-grid');
        const quickList = document.getElementById('quick-stations');
        if (!stationsGrid) return;

        const stations = await this.db.getAll('stations');
        const allSongs = await this.db.getAll('songs');

        stationsGrid.innerHTML = '';
        if (quickList) quickList.innerHTML = '';

        stations.forEach((st, idx) => {
            const stationSongs = allSongs.filter(s => s.stationId === st.id);
            const videoCount = stationSongs.filter(s => Boolean(s.videoUrl || s.videoBlob)).length;

            const card = document.createElement('div');
            card.className = 'station-card';

            const img = document.createElement('img');
            img.className = 'station-card-image';
            img.src = SecurityGuard.validateImageSrc(st.cover);
            img.alt = SecurityGuard.sanitizeText(st.name, 80);

            const title = document.createElement('h3');
            title.style.fontSize = '1.1rem';
            title.style.fontWeight = '800';
            title.textContent = st.name;

            const genreTag = document.createElement('span');
            genreTag.className = 'station-genre-tag';
            genreTag.textContent = st.genre;

            const desc = document.createElement('p');
            desc.style.color = 'var(--text-dim)';
            desc.style.fontSize = '0.85rem';
            desc.style.marginTop = '6px';
            desc.textContent = st.description || '';

            const meta = document.createElement('div');
            meta.className = 'station-card-meta';
            meta.innerHTML = `<i class="fa-solid fa-film"></i> ${stationSongs.length} temas • ${videoCount} videoclips`;

            card.append(img, title, genreTag, desc, meta);
            card.addEventListener('click', () => {
                this.switchView('mtv-view');
                this.player.loadStation(st.id, null, true);
            });
            stationsGrid.appendChild(card);

            if (quickList) {
                const chBtn = document.createElement('div');
                chBtn.className = 'channel-btn';
                chBtn.setAttribute('data-station-id', st.id);

                const nameSpan = document.createElement('span');
                nameSpan.innerHTML = `<i class="fa-solid fa-play" style="font-size:0.7rem; margin-right:6px;"></i> ${SecurityGuard.escapeHtml(st.name)}`;

                const chBadge = document.createElement('span');
                chBadge.className = 'ch-badge';
                chBadge.textContent = `CH-${String(idx + 1).padStart(2, '0')}`;

                chBtn.append(nameSpan, chBadge);
                chBtn.addEventListener('click', () => {
                    this.switchView('mtv-view');
                    this.player.loadStation(st.id, null, true);
                    this.closeMobileDrawer?.();
                });
                quickList.appendChild(chBtn);
            }
        });
    }

    async renderBands(stationFilter = 'all', searchQuery = '', videoOnly = false) {
        const bandsGrid = document.getElementById('bands-grid');
        if (!bandsGrid) return;

        let bands = await this.db.getAll('bands');
        const allSongs = await this.db.getAll('songs');

        if (stationFilter !== 'all') {
            bands = bands.filter(b => b.stationId === stationFilter);
        }

        if (searchQuery) {
            bands = bands.filter(b => {
                const bandMatch = (b.name || '').toLowerCase().includes(searchQuery) ||
                    (b.genre || '').toLowerCase().includes(searchQuery);
                const songMatch = allSongs.some(s =>
                    s.bandId === b.id &&
                    ((s.title || '').toLowerCase().includes(searchQuery) || (s.album || '').toLowerCase().includes(searchQuery))
                );
                return bandMatch || songMatch;
            });
        }

        if (videoOnly) {
            bands = bands.filter(b => allSongs.some(s => s.bandId === b.id && (s.videoUrl || s.videoBlob)));
        }

        bandsGrid.innerHTML = '';

        if (bands.length === 0) {
            const emptyBox = document.createElement('div');
            emptyBox.className = 'empty-directory-state';
            const icon = document.createElement('i');
            icon.className = 'fa-solid fa-compact-disc';
            const text = document.createElement('p');
            text.textContent = searchQuery
                ? `No se encontraron bandas o canciones para "${searchQuery}".`
                : 'No hay bandas que coincidan con los filtros seleccionados.';
            emptyBox.append(icon, text);
            bandsGrid.appendChild(emptyBox);
            return;
        }

        bands.forEach(band => {
            let bandSongs = allSongs.filter(s => s.bandId === band.id);
            if (videoOnly) {
                bandSongs = bandSongs.filter(s => Boolean(s.videoUrl || s.videoBlob));
            }

            const card = document.createElement('div');
            card.className = 'band-card';

            const header = document.createElement('div');
            header.className = 'band-card-header';

            const avatar = document.createElement('img');
            avatar.className = 'band-avatar';
            avatar.src = SecurityGuard.validateImageSrc(band.cover);
            avatar.alt = SecurityGuard.sanitizeText(band.name, 60);

            const titleWrap = document.createElement('div');
            const h3 = document.createElement('h3');
            h3.style.fontSize = '1.05rem';
            h3.style.fontWeight = '800';
            h3.textContent = band.name;

            const genreSpan = document.createElement('span');
            genreSpan.style.fontSize = '0.75rem';
            genreSpan.style.color = 'var(--cyber-cyan)';
            genreSpan.style.fontFamily = 'var(--font-mono)';
            genreSpan.textContent = band.genre;

            titleWrap.append(h3, genreSpan);
            header.append(avatar, titleWrap);

            const bioP = document.createElement('p');
            bioP.style.fontSize = '0.85rem';
            bioP.style.color = 'var(--text-dim)';
            bioP.style.marginBottom = '12px';
            bioP.style.lineHeight = '1.4';
            bioP.textContent = band.bio || 'Banda independiente en la red de videoclips Neon TV.';

            const tracksSection = document.createElement('div');
            tracksSection.style.marginTop = 'auto';

            const tracksHeading = document.createElement('strong');
            tracksHeading.className = 'tracks-heading';
            tracksHeading.textContent = 'VIDEOCLIPS & CANCIONES:';
            tracksSection.appendChild(tracksHeading);

            if (bandSongs.length === 0) {
                const noTracks = document.createElement('span');
                noTracks.style.fontSize = '0.75rem';
                noTracks.style.color = 'var(--text-muted)';
                noTracks.textContent = 'Sin temas publicados aún.';
                tracksSection.appendChild(noTracks);
            } else {
                bandSongs.forEach(s => {
                    const trackItem = document.createElement('div');
                    trackItem.className = 'band-track-item';

                    const left = document.createElement('span');
                    left.innerHTML = `<i class="fa-solid fa-circle-play" style="color:var(--cyber-cyan);"></i> ${SecurityGuard.escapeHtml(s.title)}`;

                    const right = document.createElement('div');
                    right.className = 'track-item-badges';

                    const stats = document.createElement('span');
                    stats.className = 'track-mini-stat';
                    stats.innerHTML = `<i class="fa-solid fa-heart"></i> ${Number(s.likesCount || 0)}`;
                    right.appendChild(stats);

                    if (s.videoUrl || s.videoBlob) {
                        const vidBadge = document.createElement('span');
                        vidBadge.className = 'badge-video-mini';
                        vidBadge.textContent = 'VIDEO';
                        right.appendChild(vidBadge);
                    }

                    trackItem.append(left, right);
                    trackItem.addEventListener('click', (e) => {
                        e.stopPropagation();
                        this.switchView('mtv-view');
                        this.player.loadStation(s.stationId, s.id, true);
                    });
                    tracksSection.appendChild(trackItem);
                });
            }

            card.append(header, bioP, tracksSection);
            bandsGrid.appendChild(card);
        });
    }

    // ----------------------------------------------------------------------
    // MI ESTUDIO (GESTIÓN PROPIA PARA BANDAS / ADMIN)
    // ----------------------------------------------------------------------
    async renderMyStudio() {
        const bandsBox = document.getElementById('my-bands-list');
        const songsBox = document.getElementById('my-songs-list');
        if (!bandsBox || !songsBox) return;

        const userId = this.auth.getUserId();
        if (!userId) return;

        const [allBands, allSongs, stations] = await Promise.all([
            this.db.getAll('bands', { includeModerated: true }),
            this.db.getAll('songs', { includeModerated: true }),
            this.db.getAll('stations')
        ]);

        const myBands = allBands.filter(b => b.ownerId === userId);
        const mySongs = allSongs.filter(s => s.ownerId === userId);

        bandsBox.innerHTML = '';
        if (myBands.length === 0) {
            bandsBox.innerHTML = '<p class="studio-empty-hint">Aún no has registrado bandas propias. Usa "Inscribir Banda" para publicar tu proyecto.</p>';
        } else {
            myBands.forEach(band => {
                const stName = stations.find(s => s.id === band.stationId)?.name || 'Sin estación';
                const row = document.createElement('div');
                row.className = 'my-studio-item';

                const left = document.createElement('div');
                left.className = 'my-studio-item-info';

                const img = document.createElement('img');
                img.src = SecurityGuard.validateImageSrc(band.cover);
                img.alt = band.name;

                const textCol = document.createElement('div');
                const h4 = document.createElement('h4');
                h4.textContent = band.name;
                const sub = document.createElement('span');
                sub.textContent = `${band.genre} • ${stName} • Estado: ${band.status.toUpperCase()}`;
                textCol.append(h4, sub);
                left.append(img, textCol);

                const actions = document.createElement('div');
                actions.className = 'my-studio-actions';

                const editBtn = document.createElement('button');
                editBtn.className = 'btn btn-sm btn-cyber-outline';
                editBtn.innerHTML = '<i class="fa-solid fa-pen"></i> Editar';
                editBtn.addEventListener('click', () => {
                    this.showEditModal({
                        title: `Editar Banda: ${band.name}`,
                        fields: [
                            { name: 'name', label: 'Nombre de Banda', value: band.name, required: true, maxLength: 100 },
                            { name: 'genre', label: 'Género', value: band.genre, required: true, maxLength: 80 },
                            { name: 'instagram', label: 'Instagram', value: band.instagram || '', maxLength: 35 },
                            { name: 'bio', label: 'Biografía', type: 'textarea', value: band.bio || '', maxLength: 600 }
                        ],
                        onSave: async (vals) => {
                            await this.db.updateBand(band.id, vals);
                            this.showToast('Banda actualizada.', 'success');
                            await this.refreshAllDataViews();
                        }
                    });
                });

                const delBtn = document.createElement('button');
                delBtn.className = 'btn btn-sm btn-danger';
                delBtn.innerHTML = '<i class="fa-solid fa-trash"></i>';
                delBtn.title = 'Eliminar banda y sus canciones';
                delBtn.addEventListener('click', async () => {
                    const ok = await this.showConfirmModal({
                        title: 'Eliminar Banda',
                        message: `¿Eliminar "${band.name}" y todas sus canciones/videoclips de Supabase? Esta acción no se puede deshacer.`,
                        confirmText: 'ELIMINAR BANDA'
                    });
                    if (ok) {
                        try {
                            await this.db.deleteBand(band.id);
                            this.showToast('Banda eliminada de la nube.', 'success');
                            await this.refreshAllDataViews();
                        } catch (err) {
                            this.showToast(err.message, 'error');
                        }
                    }
                });

                actions.append(editBtn, delBtn);
                row.append(left, actions);
                bandsBox.appendChild(row);
            });
        }

        songsBox.innerHTML = '';
        if (mySongs.length === 0) {
            songsBox.innerHTML = '<p class="studio-empty-hint">No tienes canciones publicadas todavía.</p>';
        } else {
            mySongs.forEach(song => {
                const row = document.createElement('div');
                row.className = 'my-studio-item';

                const left = document.createElement('div');
                left.className = 'my-studio-item-info';

                const img = document.createElement('img');
                img.src = SecurityGuard.validateImageSrc(song.cover);
                img.alt = song.title;

                const textCol = document.createElement('div');
                const h4 = document.createElement('h4');
                h4.textContent = song.title;
                const sub = document.createElement('span');
                sub.textContent = `${song.bandName} • ${song.album || 'Single'} • ❤ ${song.likesCount || 0} • ▶ ${song.playsCount || 0}`;
                textCol.append(h4, sub);
                left.append(img, textCol);

                const actions = document.createElement('div');
                actions.className = 'my-studio-actions';

                const playBtn = document.createElement('button');
                playBtn.className = 'btn btn-sm btn-cyber-primary';
                playBtn.innerHTML = '<i class="fa-solid fa-play"></i> Emitir';
                playBtn.addEventListener('click', () => {
                    this.switchView('mtv-view');
                    this.player.loadStation(song.stationId, song.id, true);
                });

                const editBtn = document.createElement('button');
                editBtn.className = 'btn btn-sm btn-cyber-outline';
                editBtn.innerHTML = '<i class="fa-solid fa-pen"></i>';
                editBtn.addEventListener('click', () => {
                    this.showEditModal({
                        title: `Editar Canción: ${song.title}`,
                        fields: [
                            { name: 'title', label: 'Título de Canción', value: song.title, required: true, maxLength: 120 },
                            { name: 'album', label: 'Álbum / EP', value: song.album || 'Single', maxLength: 100 }
                        ],
                        onSave: async (vals) => {
                            await this.db.updateSong(song.id, vals);
                            this.showToast('Canción actualizada.', 'success');
                            await this.refreshAllDataViews();
                        }
                    });
                });

                const delBtn = document.createElement('button');
                delBtn.className = 'btn btn-sm btn-danger';
                delBtn.innerHTML = '<i class="fa-solid fa-trash"></i>';
                delBtn.addEventListener('click', async () => {
                    const ok = await this.showConfirmModal({
                        title: 'Eliminar Canción',
                        message: `¿Eliminar "${song.title}" permanentemente de Supabase y Storage?`,
                        confirmText: 'ELIMINAR'
                    });
                    if (ok) {
                        try {
                            await this.db.deleteSong(song.id);
                            this.showToast('Canción eliminada.', 'success');
                            await this.refreshAllDataViews();
                        } catch (err) {
                            this.showToast(err.message, 'error');
                        }
                    }
                });

                actions.append(playBtn, editBtn, delBtn);
                row.append(left, actions);
                songsBox.appendChild(row);
            });
        }
    }

    // ----------------------------------------------------------------------
    // PANEL DIRECTOR ADMIN + CENTRO DE CIBERSEGURIDAD
    // ----------------------------------------------------------------------
    initAdminSection() {
        document.querySelectorAll('.admin-tab-btn[data-admin-tab]').forEach(btn => {
            btn.addEventListener('click', () => {
                const target = btn.getAttribute('data-admin-tab');
                document.querySelectorAll('.admin-tab-btn').forEach(b => b.classList.remove('active'));
                document.querySelectorAll('.admin-tab-panel').forEach(p => p.classList.remove('active'));
                btn.classList.add('active');
                document.getElementById(`admin-tab-${target}`)?.classList.add('active');

                if (target === 'users') this.renderAdminUsers();
                if (target === 'security') this.renderSecurityCenter();
                if (target === 'visits') this.renderSiteVisits();
            });
        });

        document.getElementById('btn-refresh-audit')?.addEventListener('click', () => this.renderSecurityCenter());
        document.getElementById('btn-refresh-visits')?.addEventListener('click', () => this.renderSiteVisits());

        const adminForm = document.getElementById('admin-add-station-form');
        adminForm?.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!this.auth.isAdmin()) return;

            try {
                const id = document.getElementById('new-station-id').value;
                const name = document.getElementById('new-station-name').value;
                const genre = document.getElementById('new-station-genre').value;
                const description = document.getElementById('new-station-desc').value;

                const created = await this.db.createStation({ id, name, genre, description });
                this.showToast(`Estación "${created.name}" creada en Supabase.`, 'success');
                adminForm.reset();
                await this.bandModule.populateStationDropdowns();
                await this.refreshAllDataViews();
            } catch (err) {
                this.showToast(err.message || 'No se pudo crear la estación.', 'error');
            }
        });
    }

    async renderAdminDashboard() {
        if (!this.auth.isAdmin()) return;
        await this.refreshSchemaHealth();

        const bandsTable = document.getElementById('admin-bands-table-body');
        const songsTable = document.getElementById('admin-songs-table-body');
        const stationsTable = document.getElementById('admin-stations-table-body');
        if (!bandsTable || !songsTable) return;

        const [bands, songs, stations] = await Promise.all([
            this.db.getAll('bands', { includeModerated: true }),
            this.db.getAll('songs', { includeModerated: true }),
            this.db.getAll('stations')
        ]);

        const totalPlays = songs.reduce((sum, s) => sum + (s.playsCount || 0), 0);
        const totalLikes = songs.reduce((sum, s) => sum + (s.likesCount || 0), 0);

        document.getElementById('admin-total-bands').textContent = String(bands.length);
        document.getElementById('admin-total-songs').textContent = String(songs.length);
        const playsEl = document.getElementById('admin-total-plays');
        const likesEl = document.getElementById('admin-total-likes');
        if (playsEl) playsEl.textContent = String(totalPlays);
        if (likesEl) likesEl.textContent = String(totalLikes);

        // Tabla de Bandas
        bandsTable.innerHTML = '';
        bands.forEach(band => {
            const stName = stations.find(s => s.id === band.stationId)?.name || 'Sin estación';
            const tr = document.createElement('tr');

            const tdImg = document.createElement('td');
            const img = document.createElement('img');
            img.src = SecurityGuard.validateImageSrc(band.cover);
            img.alt = band.name;
            tdImg.appendChild(img);

            const tdName = document.createElement('td');
            const strong = document.createElement('strong');
            strong.textContent = band.name;
            tdName.appendChild(strong);

            const tdGenre = document.createElement('td');
            tdGenre.style.color = 'var(--cyber-cyan)';
            tdGenre.textContent = band.genre;

            const tdStation = document.createElement('td');
            tdStation.textContent = stName;

            const tdStatus = document.createElement('td');
            const statusBadge = document.createElement('span');
            statusBadge.className = `status-pill status-${band.status || 'approved'}`;
            statusBadge.textContent = (band.status || 'approved').toUpperCase();
            tdStatus.appendChild(statusBadge);

            const tdActions = document.createElement('td');
            tdActions.className = 'admin-actions-cell';

            const toggleStatusBtn = document.createElement('button');
            const isApproved = band.status !== 'rejected';
            toggleStatusBtn.className = 'btn btn-sm btn-cyber-outline';
            toggleStatusBtn.textContent = isApproved ? 'Suspender' : 'Aprobar';
            toggleStatusBtn.addEventListener('click', async () => {
                try {
                    await this.db.updateBand(band.id, { status: isApproved ? 'rejected' : 'approved' });
                    this.showToast(`Estado de "${band.name}" actualizado.`, 'success');
                    await this.refreshAllDataViews();
                } catch (err) {
                    this.showToast(err.message, 'error');
                }
            });

            const delBtn = document.createElement('button');
            delBtn.className = 'btn btn-sm btn-danger';
            delBtn.innerHTML = '<i class="fa-solid fa-trash"></i>';
            delBtn.addEventListener('click', async () => {
                const ok = await this.showConfirmModal({
                    title: 'Eliminar Banda',
                    message: `¿Eliminar la banda "${band.name}" y todos sus videoclips?`,
                    confirmText: 'ELIMINAR'
                });
                if (ok) {
                    try {
                        await this.db.deleteBand(band.id);
                        this.showToast('Banda eliminada.', 'success');
                        await this.refreshAllDataViews();
                    } catch (err) {
                        this.showToast(err.message, 'error');
                    }
                }
            });

            tdActions.append(toggleStatusBtn, delBtn);
            tr.append(tdImg, tdName, tdGenre, tdStation, tdStatus, tdActions);
            bandsTable.appendChild(tr);
        });

        // Tabla de Canciones
        songsTable.innerHTML = '';
        songs.forEach(song => {
            const stName = stations.find(s => s.id === song.stationId)?.name || 'Sin estación';
            const hasVideo = Boolean(song.videoUrl || song.videoBlob);
            const tr = document.createElement('tr');

            const tdTitle = document.createElement('td');
            const strong = document.createElement('strong');
            strong.textContent = song.title;
            tdTitle.appendChild(strong);

            const tdBand = document.createElement('td');
            tdBand.textContent = song.bandName || 'Banda';

            const tdMetrics = document.createElement('td');
            tdMetrics.textContent = `❤ ${song.likesCount || 0} • ▶ ${song.playsCount || 0}`;

            const tdMedia = document.createElement('td');
            tdMedia.innerHTML = `
                <span class="media-tag-audio">AUDIO</span>
                ${hasVideo ? '<span class="media-tag-video">VIDEO</span>' : ''}
            `;

            const tdStation = document.createElement('td');
            tdStation.textContent = stName;

            const tdActions = document.createElement('td');
            tdActions.className = 'admin-actions-cell';

            const airBtn = document.createElement('button');
            airBtn.className = 'btn btn-sm btn-cyber-primary';
            airBtn.innerHTML = '<i class="fa-solid fa-tower-broadcast"></i> Al Aire';
            airBtn.addEventListener('click', () => {
                this.switchView('mtv-view');
                this.player.loadStation(song.stationId, song.id, true);
            });

            const toggleBtn = document.createElement('button');
            const isApproved = song.status !== 'rejected';
            toggleBtn.className = 'btn btn-sm btn-cyber-outline';
            toggleBtn.textContent = isApproved ? 'Ocultar' : 'Aprobar';
            toggleBtn.addEventListener('click', async () => {
                try {
                    await this.db.updateSong(song.id, { status: isApproved ? 'rejected' : 'approved' });
                    this.showToast(`Visibilidad de "${song.title}" actualizada.`, 'success');
                    await this.refreshAllDataViews();
                } catch (err) {
                    this.showToast(err.message, 'error');
                }
            });

            const delBtn = document.createElement('button');
            delBtn.className = 'btn btn-sm btn-danger';
            delBtn.innerHTML = '<i class="fa-solid fa-trash"></i>';
            delBtn.addEventListener('click', async () => {
                const ok = await this.showConfirmModal({
                    title: 'Eliminar Canción',
                    message: `¿Eliminar la canción "${song.title}" de Supabase?`,
                    confirmText: 'ELIMINAR'
                });
                if (ok) {
                    try {
                        await this.db.deleteSong(song.id);
                        this.showToast('Canción eliminada.', 'success');
                        await this.refreshAllDataViews();
                    } catch (err) {
                        this.showToast(err.message, 'error');
                    }
                }
            });

            tdActions.append(airBtn, toggleBtn, delBtn);
            tr.append(tdTitle, tdBand, tdMetrics, tdMedia, tdStation, tdActions);
            songsTable.appendChild(tr);
        });

        // Tabla de Estaciones
        if (stationsTable) {
            stationsTable.innerHTML = '';
            stations.forEach(st => {
                const tr = document.createElement('tr');
                const tdId = document.createElement('td');
                tdId.style.fontFamily = 'var(--font-mono)';
                tdId.textContent = st.id;

                const tdName = document.createElement('td');
                tdName.textContent = st.name;

                const tdGenre = document.createElement('td');
                tdGenre.textContent = st.genre;

                const tdAct = document.createElement('td');
                const delBtn = document.createElement('button');
                delBtn.className = 'btn btn-sm btn-danger';
                delBtn.innerHTML = '<i class="fa-solid fa-trash"></i> Eliminar';
                delBtn.addEventListener('click', async () => {
                    const ok = await this.showConfirmModal({
                        title: 'Eliminar Estación',
                        message: `¿Eliminar la estación "${st.name}"? También se eliminarán sus canciones asociadas en cascada.`,
                        confirmText: 'ELIMINAR ESTACIÓN'
                    });
                    if (ok) {
                        try {
                            await this.db.deleteStation(st.id);
                            this.showToast('Estación eliminada.', 'success');
                            await this.bandModule.populateStationDropdowns();
                            await this.refreshAllDataViews();
                        } catch (err) {
                            this.showToast(err.message, 'error');
                        }
                    }
                });
                tdAct.appendChild(delBtn);
                tr.append(tdId, tdName, tdGenre, tdAct);
                stationsTable.appendChild(tr);
            });
        }
    }

    async renderAdminUsers() {
        const tbody = document.getElementById('admin-profiles-table-body');
        if (!tbody || !this.auth.isAdmin()) return;

        tbody.innerHTML = '<tr><td colspan="5">Cargando perfiles desde Supabase...</td></tr>';
        try {
            const profiles = await this.db.getAllProfiles();
            tbody.innerHTML = '';

            if (profiles.length === 0) {
                tbody.innerHTML = '<tr><td colspan="5">No hay perfiles registrados todavía.</td></tr>';
                return;
            }

            profiles.forEach(prof => {
                const tr = document.createElement('tr');

                const tdName = document.createElement('td');
                tdName.textContent = prof.display_name;

                const tdEmail = document.createElement('td');
                tdEmail.style.fontFamily = 'var(--font-mono)';
                tdEmail.textContent = prof.email;

                const tdRole = document.createElement('td');
                const roleSelect = document.createElement('select');
                roleSelect.className = 'admin-mini-select';
                ['oyente', 'banda', 'admin'].forEach(r => {
                    const opt = document.createElement('option');
                    opt.value = r;
                    opt.textContent = r.toUpperCase();
                    if (prof.role === r) opt.selected = true;
                    roleSelect.appendChild(opt);
                });
                if (prof.id === this.auth.getUserId()) {
                    roleSelect.disabled = true;
                }
                roleSelect.addEventListener('change', async () => {
                    try {
                        await this.db.updateProfileAdmin(prof.id, { role: roleSelect.value });
                        this.showToast(`Rol actualizado a ${roleSelect.value.toUpperCase()}.`, 'success');
                    } catch (err) {
                        this.showToast(err.message, 'error');
                        roleSelect.value = prof.role;
                    }
                });
                tdRole.appendChild(roleSelect);

                const tdActive = document.createElement('td');
                const pill = document.createElement('span');
                pill.className = `status-pill ${prof.is_active ? 'status-approved' : 'status-rejected'}`;
                pill.textContent = prof.is_active ? 'ACTIVO' : 'BLOQUEADO';
                tdActive.appendChild(pill);

                const tdAction = document.createElement('td');
                if (prof.id !== this.auth.getUserId()) {
                    const toggleBtn = document.createElement('button');
                    toggleBtn.className = `btn btn-sm ${prof.is_active ? 'btn-danger' : 'btn-cyber-outline'}`;
                    toggleBtn.textContent = prof.is_active ? 'Desactivar' : 'Reactivar';
                    toggleBtn.addEventListener('click', async () => {
                        try {
                            await this.db.updateProfileAdmin(prof.id, { is_active: !prof.is_active });
                            this.showToast('Estado de cuenta actualizado.', 'success');
                            this.renderAdminUsers();
                        } catch (err) {
                            this.showToast(err.message, 'error');
                        }
                    });
                    tdAction.appendChild(toggleBtn);
                } else {
                    const selfTag = document.createElement('span');
                    selfTag.style.fontSize = '0.75rem';
                    selfTag.style.color = 'var(--cyber-cyan)';
                    selfTag.textContent = 'Sesión Actual';
                    tdAction.appendChild(selfTag);
                }

                tr.append(tdName, tdEmail, tdRole, tdActive, tdAction);
                tbody.appendChild(tr);
            });
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="5">${SecurityGuard.escapeHtml(err.message)}</td></tr>`;
        }
    }

    async renderSecurityCenter() {
        if (!this.auth.isAdmin()) return;
        await this.refreshSchemaHealth();

        const postureGrid = document.getElementById('security-posture-grid');
        if (postureGrid) {
            const isSecureProtocol = window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
            const checks = [
                {
                    title: 'Supabase Auth (JWT)',
                    ok: Boolean(supabaseClient && this.auth.isLoggedIn()),
                    detail: 'Sesiones firmadas JWT; sin contraseñas en frontend.'
                },
                {
                    title: 'Row-Level Security (RLS)',
                    ok: Boolean(this.schemaHealth?.tables?.profiles && this.schemaHealth?.tables?.bands),
                    detail: 'Políticas estrictas por rol y owner_id = auth.uid().'
                },
                {
                    title: 'Storage + Magic Bytes',
                    ok: Boolean(this.schemaHealth?.storageReady),
                    detail: 'Buckets privados por carpeta UID + validación binaria.'
                },
                {
                    title: 'Defensa Anti-XSS & URL',
                    ok: typeof SecurityGuard?.escapeHtml === 'function',
                    detail: 'Sanitización DOM y bloqueo de javascript:/SVG.'
                },
                {
                    title: 'Anti-Fuerza Bruta',
                    ok: Boolean(SecurityGuard?.loginGuard),
                    detail: 'Bloqueo progresivo tras 5 intentos fallidos.'
                },
                {
                    title: 'Transporte & CSP',
                    ok: isSecureProtocol,
                    detail: `Origen actual: ${window.location.origin}`
                }
            ];

            postureGrid.innerHTML = '';
            checks.forEach(c => {
                const card = document.createElement('div');
                card.className = `security-check-card ${c.ok ? 'sec-ok' : 'sec-warn'}`;

                const head = document.createElement('div');
                head.className = 'sec-check-head';
                head.innerHTML = `<i class="fa-solid ${c.ok ? 'fa-circle-check' : 'fa-triangle-exclamation'}"></i>`;
                const title = document.createElement('strong');
                title.textContent = c.title;
                head.appendChild(title);

                const desc = document.createElement('p');
                desc.textContent = c.detail;

                card.append(head, desc);
                postureGrid.appendChild(card);
            });
        }

        const auditBody = document.getElementById('admin-audit-table-body');
        if (!auditBody) return;

        auditBody.innerHTML = '<tr><td colspan="6">Consultando registros inmutables de auditoría...</td></tr>';
        try {
            const logs = await this.db.getAuditLogs(60);
            auditBody.innerHTML = '';
            if (logs.length === 0) {
                auditBody.innerHTML = '<tr><td colspan="6">Sin eventos registrados aún.</td></tr>';
                return;
            }

            logs.forEach(log => {
                const tr = document.createElement('tr');

                const tdTime = document.createElement('td');
                tdTime.style.fontFamily = 'var(--font-mono)';
                tdTime.textContent = new Date(log.created_at).toLocaleString('es-ES');

                const tdAction = document.createElement('td');
                const badge = document.createElement('span');
                const isAlert = ['LOGIN_FAILED', 'LOGIN_LOCKOUT', 'VALIDATION_BLOCKED'].includes(log.action);
                badge.className = `status-pill ${isAlert ? 'status-rejected' : 'status-approved'}`;
                badge.textContent = log.action;
                tdAction.appendChild(badge);

                const tdActor = document.createElement('td');
                tdActor.textContent = log.actor_email || 'Sistema / Anónimo';

                const tdIp = document.createElement('td');
                tdIp.style.fontFamily = 'var(--font-mono)';
                tdIp.textContent = log.ip_address || '-';
                if (log.user_agent) tdIp.title = log.user_agent;

                const tdTarget = document.createElement('td');
                tdTarget.style.fontFamily = 'var(--font-mono)';
                tdTarget.textContent = log.target_type ? `${log.target_type}${log.target_id ? `:${log.target_id}` : ''}` : '-';

                const tdDetails = document.createElement('td');
                tdDetails.style.fontFamily = 'var(--font-mono)';
                tdDetails.style.fontSize = '0.75rem';
                tdDetails.textContent = log.details ? JSON.stringify(log.details) : '{}';

                tr.append(tdTime, tdAction, tdActor, tdIp, tdTarget, tdDetails);
                auditBody.appendChild(tr);
            });
        } catch (err) {
            auditBody.innerHTML = `<tr><td colspan="6">${SecurityGuard.escapeHtml(err.message)}</td></tr>`;
        }
    }

    describeUserAgent(ua) {
        if (!ua) return '-';
        const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
            : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|python|node|bot|spider|crawl/i.test(ua) ? 'Bot / script' : 'Otro';
        const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS'
            : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
        return os ? `${browser} · ${os}` : browser;
    }

    /**
     * Junta auditoría y visitas por IP y decide si la IP está atacando (rojo)
     * o se comporta de forma sospechosa (amarillo).
     */
    buildThreatMap(logs, visits) {
        const map = new Map();
        const entry = (ip) => {
            if (!map.has(ip)) map.set(ip, { ip, level: 0, reasons: new Map(), failedLogins: 0, lastSeen: null, emails: new Set() });
            return map.get(ip);
        };
        const flag = (e, level, reason) => {
            e.level = Math.max(e.level, level);
            e.reasons.set(reason, (e.reasons.get(reason) || 0) + 1);
        };
        const touch = (e, at) => {
            if (at && (!e.lastSeen || at > e.lastSeen)) e.lastSeen = at;
        };

        (logs || []).forEach(log => {
            if (!log.ip_address) return;
            const d = log.details || {};
            let e;
            if (log.action === 'VALIDATION_BLOCKED' && d.attack) {
                e = entry(log.ip_address);
                flag(e, 2, SecurityGuard.getAttackLabel(d.attack) || 'Intento de ataque');
            } else if (log.action === 'VALIDATION_BLOCKED' && log.target_type === 'storage') {
                e = entry(log.ip_address);
                flag(e, 2, 'Archivo falsificado / malicioso');
            } else if (log.action === 'VALIDATION_BLOCKED') {
                e = entry(log.ip_address);
                flag(e, 1, 'Validación bloqueada');
            } else if (log.action === 'LOGIN_LOCKOUT') {
                e = entry(log.ip_address);
                flag(e, 2, 'Fuerza bruta (bloqueo de login)');
            } else if (log.action === 'LOGIN_FAILED') {
                e = entry(log.ip_address);
                e.failedLogins++;
            } else {
                return;
            }
            if (log.actor_email) e.emails.add(log.actor_email);
            touch(e, log.created_at);
        });

        map.forEach(e => {
            if (e.failedLogins >= 5) flag(e, 2, `Fuerza bruta (${e.failedLogins} logins fallidos)`);
            else if (e.failedLogins >= 2) flag(e, 1, `${e.failedLogins} logins fallidos`);
        });

        (visits || []).forEach(v => {
            if (!v.ip_address) return;
            if (this.describeUserAgent(v.user_agent) === 'Bot / script') {
                const e = entry(v.ip_address);
                if (!e.reasons.has('Acceso con script / bot')) flag(e, 1, 'Acceso con script / bot');
                touch(e, v.created_at);
            }
        });

        map.forEach((e, ip) => { if (e.level === 0) map.delete(ip); });
        return map;
    }

    renderThreatSummary(threats) {
        const box = document.getElementById('admin-threat-list');
        if (!box) return;
        box.innerHTML = '';

        const list = [...threats.values()].sort((a, b) => b.level - a.level || String(b.lastSeen).localeCompare(String(a.lastSeen)));
        if (list.length === 0) {
            const ok = document.createElement('p');
            ok.className = 'threat-empty';
            ok.textContent = 'Sin IPs sospechosas detectadas.';
            box.appendChild(ok);
            return;
        }

        list.forEach(t => {
            const card = document.createElement('div');
            card.className = `threat-card ${t.level >= 2 ? 'threat-high' : 'threat-medium'}`;

            const head = document.createElement('div');
            head.className = 'threat-card-head';
            const ip = document.createElement('span');
            ip.className = 'threat-ip';
            ip.textContent = t.ip;
            const tag = document.createElement('span');
            tag.className = 'threat-tag';
            tag.textContent = t.level >= 2 ? 'ATAQUE' : 'SOSPECHOSO';
            head.append(ip, tag);

            const reasons = document.createElement('p');
            reasons.className = 'threat-reasons';
            reasons.textContent = [...t.reasons.entries()]
                .map(([r, n]) => (n > 1 ? `${r} ×${n}` : r))
                .join(' · ');

            const meta = document.createElement('p');
            meta.className = 'threat-meta';
            const who = [...t.emails].slice(0, 2).join(', ');
            meta.textContent = `Último: ${t.lastSeen ? new Date(t.lastSeen).toLocaleString('es-ES') : '-'}${who ? ` · ${who}` : ''}`;

            card.append(head, reasons, meta);
            box.appendChild(card);
        });
    }

    async renderSiteVisits() {
        const body = document.getElementById('admin-visits-table-body');
        if (!body || !this.auth.isAdmin()) return;

        body.innerHTML = '<tr><td colspan="5">Consultando visitas...</td></tr>';
        try {
            const [visits, logs] = await Promise.all([
                this.db.getSiteVisits(300),
                this.db.getAuditLogs(500).catch(() => [])
            ]);
            const threats = this.buildThreatMap(logs, visits);
            this.renderThreatSummary(threats);
            body.innerHTML = '';
            if (visits.length === 0) {
                body.innerHTML = '<tr><td colspan="5">Sin visitas registradas aún.</td></tr>';
                return;
            }

            visits.forEach(v => {
                const tr = document.createElement('tr');

                const tdTime = document.createElement('td');
                tdTime.style.fontFamily = 'var(--font-mono)';
                tdTime.textContent = new Date(v.created_at).toLocaleString('es-ES');

                const tdIp = document.createElement('td');
                tdIp.style.fontFamily = 'var(--font-mono)';
                tdIp.textContent = v.ip_address || '-';
                const threat = v.ip_address ? threats.get(v.ip_address) : null;
                if (threat) {
                    tr.className = threat.level >= 2 ? 'threat-row-high' : 'threat-row-medium';
                    const pill = document.createElement('span');
                    pill.className = 'threat-pill';
                    pill.textContent = threat.level >= 2 ? 'ATAQUE' : 'SOSPECHOSO';
                    pill.title = [...threat.reasons.keys()].join(' · ');
                    tdIp.append(' ', pill);
                }

                const tdUser = document.createElement('td');
                tdUser.textContent = v.user_email || 'Anónimo';

                const tdUa = document.createElement('td');
                tdUa.textContent = this.describeUserAgent(v.user_agent);
                if (v.user_agent) tdUa.title = v.user_agent;

                const tdPath = document.createElement('td');
                tdPath.style.fontFamily = 'var(--font-mono)';
                tdPath.textContent = v.path || '/';

                tr.append(tdTime, tdIp, tdUser, tdUa, tdPath);
                body.appendChild(tr);
            });
        } catch (err) {
            body.innerHTML = `<tr><td colspan="5">${SecurityGuard.escapeHtml(err.message)}</td></tr>`;
        }
    }

    initLiveClock() {
        const clockEl = document.getElementById('live-clock');
        if (!clockEl) return;
        const update = () => {
            clockEl.textContent = new Date().toTimeString().split(' ')[0];
        };
        update();
        setInterval(update, 1000);
    }

    initVisualizerSelector() {
        const selector = document.getElementById('vis-mode-select');
        selector?.addEventListener('change', (e) => {
            if (this.visualizer) {
                this.visualizer.setMode(e.target.value);
            }
        });
    }
}

document.addEventListener('DOMContentLoaded', () => {
    window.app = new App();
    window.app.init();
});
