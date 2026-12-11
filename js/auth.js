/* ==========================================================================
   SUPABASE AUTHENTICATION ENGINE (JWT + PROFILES + ANTI-BRUTE-FORCE)
   ========================================================================== */

class AuthEngine {
    constructor() {
        this.session = null;
        this.profile = null;
        this.currentUser = null;
        this.authListeners = new Set();
        this.initialized = false;

        // Limpiar cualquier sesión insegura heredada de versiones anteriores
        try {
            localStorage.removeItem('mtv_user_session');
        } catch {
            // ignore
        }
    }

    onChange(callback) {
        if (typeof callback === 'function') {
            this.authListeners.add(callback);
        }
        return () => this.authListeners.delete(callback);
    }

    notifyListeners() {
        this.authListeners.forEach(cb => {
            try {
                cb(this.currentUser);
            } catch (err) {
                console.warn('Auth listener error:', err);
            }
        });
    }

    async init() {
        if (this.initialized) return this.currentUser;
        this.initialized = true;

        if (!supabaseClient) {
            this.currentUser = null;
            return null;
        }

        try {
            const { data, error } = await supabaseClient.auth.getSession();
            if (!error && data?.session) {
                await this.applySession(data.session);
            }

            supabaseClient.auth.onAuthStateChange(async (_event, newSession) => {
                await this.applySession(newSession);
                this.notifyListeners();
            });
        } catch (err) {
            console.warn('No se pudo restaurar la sesión Supabase Auth:', err);
        }

        return this.currentUser;
    }

    async applySession(session) {
        this.session = session || null;

        if (!session || !session.user) {
            this.profile = null;
            this.currentUser = null;
            return;
        }

        const authUser = session.user;
        const profile = await this.fetchVerifiedProfile(authUser);

        if (profile && profile.is_active === false) {
            await supabaseClient.auth.signOut();
            this.session = null;
            this.profile = null;
            this.currentUser = null;
            return;
        }

        this.profile = profile;
        const metadataRole = authUser.user_metadata?.role === 'banda' ? 'banda' : 'oyente';
        const verifiedRole = profile?.role || metadataRole;

        this.currentUser = {
            id: authUser.id,
            email: authUser.email,
            name: profile?.display_name || authUser.user_metadata?.display_name || authUser.email.split('@')[0],
            role: verifiedRole,
            isActive: profile ? profile.is_active !== false : true
        };
    }

    async fetchVerifiedProfile(authUser) {
        if (!supabaseClient || !authUser) return null;
        try {
            const { data, error } = await supabaseClient
                .from('profiles')
                .select('id, email, display_name, role, is_active')
                .eq('id', authUser.id)
                .maybeSingle();

            if (!error && data) {
                return data;
            }
        } catch (err) {
            console.warn('No se pudo cargar public.profiles:', err);
        }
        return null;
    }

    async logSecurityEvent(action, targetType = 'auth', targetId = null, details = {}) {
        if (!supabaseClient) return;
        try {
            await supabaseClient.rpc('log_security_event', {
                p_action: action,
                p_target_type: targetType,
                p_target_id: targetId,
                p_details: details
            });
        } catch {
            // Silencioso si el esquema v3 aún no se ejecuta en Supabase
        }
    }

    async login(email, password) {
        if (!supabaseClient) {
            return { success: false, message: 'Cliente Supabase no inicializado.' };
        }

        const guardStatus = SecurityGuard.loginGuard.canAttempt();
        if (!guardStatus.allowed) {
            return {
                success: false,
                locked: true,
                remainingSeconds: guardStatus.remainingSeconds,
                message: `Demasiados intentos fallidos. Espera ${guardStatus.remainingSeconds}s antes de reintentar.`
            };
        }

        const cleanEmail = SecurityGuard.sanitizeText(email, 120).toLowerCase();
        if (!cleanEmail || !cleanEmail.includes('@') || !password) {
            return { success: false, message: 'Ingresa un correo electrónico y contraseña válidos.' };
        }

        try {
            const { data, error } = await supabaseClient.auth.signInWithPassword({
                email: cleanEmail,
                password
            });

            if (error || !data?.user) {
                const failureInfo = SecurityGuard.loginGuard.recordFailure();
                if (failureInfo.triggeredLockout) {
                    await this.logSecurityEvent('LOGIN_LOCKOUT', 'auth', null, { email: cleanEmail });
                    return {
                        success: false,
                        locked: true,
                        message: 'Cuenta bloqueada temporalmente por seguridad tras 5 intentos fallidos.'
                    };
                }

                await this.logSecurityEvent('LOGIN_FAILED', 'auth', null, { email: cleanEmail });
                const baseMsg = error?.message?.includes('Email not confirmed')
                    ? 'Debes confirmar tu correo electrónico antes de iniciar sesión.'
                    : 'Correo o contraseña incorrectos.';
                return {
                    success: false,
                    message: `${baseMsg} (Intentos restantes: ${failureInfo.attemptsRemaining})`
                };
            }

            SecurityGuard.loginGuard.reset();
            await this.applySession(data.session);

            if (!this.currentUser) {
                return {
                    success: false,
                    message: 'Tu cuenta está desactivada por el administrador.'
                };
            }

            await this.logSecurityEvent('LOGIN_SUCCESS', 'profile', this.currentUser.id, { role: this.currentUser.role });
            this.notifyListeners();
            return { success: true, user: this.currentUser };
        } catch (err) {
            console.error('Error en login:', err);
            return { success: false, message: 'Error de conexión al autenticar.' };
        }
    }

    async register(name, email, password, role) {
        if (!supabaseClient) {
            return { success: false, message: 'Cliente Supabase no inicializado.' };
        }

        const cleanName = SecurityGuard.sanitizeText(name, 80);
        const cleanEmail = SecurityGuard.sanitizeText(email, 120).toLowerCase();
        // Seguridad: jamás aceptar 'admin' desde el formulario público
        const safeRole = role === 'banda' ? 'banda' : 'oyente';

        if (cleanName.length < 2) {
            return { success: false, message: 'El nombre debe tener al menos 2 caracteres.' };
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
            return { success: false, message: 'Ingresa un correo electrónico válido.' };
        }

        const passCheck = SecurityGuard.validatePasswordStrength(password);
        if (!passCheck.valid) {
            return {
                success: false,
                message: `Contraseña insegura: ${passCheck.issues.join(', ')}.`
            };
        }

        try {
            const { data, error } = await supabaseClient.auth.signUp({
                email: cleanEmail,
                password,
                options: {
                    data: {
                        display_name: cleanName,
                        role: safeRole
                    }
                }
            });

            if (error) {
                return { success: false, message: this.translateAuthError(error.message) };
            }

            // Si Supabase requiere confirmación de email, data.session será null
            if (!data.session) {
                return {
                    success: true,
                    requiresEmailVerification: true,
                    message: 'Cuenta creada. Revisa tu bandeja de entrada para confirmar tu correo electrónico.'
                };
            }

            await this.applySession(data.session);
            this.notifyListeners();
            return { success: true, user: this.currentUser, requiresEmailVerification: false };
        } catch (err) {
            console.error('Error en registro:', err);
            return { success: false, message: 'No se pudo completar el registro.' };
        }
    }

    translateAuthError(msg = '') {
        const lower = msg.toLowerCase();
        if (lower.includes('already registered') || lower.includes('user already')) {
            return 'Este correo ya está registrado.';
        }
        if (lower.includes('rate limit')) {
            return 'Has enviado demasiadas solicitudes. Espera unos minutos.';
        }
        if (lower.includes('password')) {
            return 'La contraseña no cumple con los requisitos de seguridad.';
        }
        return 'No se pudo completar la operación de autenticación.';
    }

    async logout() {
        await this.logSecurityEvent('LOGOUT', 'profile', this.currentUser?.id || null, {});
        if (supabaseClient) {
            try {
                await supabaseClient.auth.signOut();
            } catch (err) {
                console.warn('Error al cerrar sesión:', err);
            }
        }
        this.session = null;
        this.profile = null;
        this.currentUser = null;
        this.notifyListeners();
    }

    isLoggedIn() {
        return this.currentUser !== null;
    }

    getUserId() {
        return this.currentUser?.id || null;
    }

    getRole() {
        return this.currentUser?.role || 'oyente';
    }

    isAdmin() {
        return this.getRole() === 'admin';
    }

    canPublishBand() {
        const role = this.getRole();
        return this.isLoggedIn() && (role === 'banda' || role === 'admin');
    }
}

const authEngine = new AuthEngine();
