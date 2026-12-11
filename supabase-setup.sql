-- ==========================================================================
-- NEON TV BROADCAST PLATFORM v3.0 — SUPABASE SECURITY & SCHEMA UPGRADE
-- ==========================================================================
-- INSTRUCCIONES DE INSTALACIÓN (Supabase Dashboard > SQL Editor > New Query):
-- 1. Pega y ejecuta este script completo (es idempotente: sirve tanto para
--    proyectos nuevos como para actualizar el esquema anterior).
-- 2. En la página web, crea tu cuenta usando "CREAR CUENTA".
-- 3. Para convertir tu cuenta en Director Administrador (única vía segura),
--    ejecuta en el SQL Editor (cambiando el correo por el tuyo):
--      UPDATE public.profiles SET role = 'admin' WHERE email = 'tu-admin@dominio.com';
-- ==========================================================================

-- --------------------------------------------------------------------------
-- 1. BLOQUEO DE TABLA LEGACY INSEGURA (public.users con SHA-256)
-- --------------------------------------------------------------------------
DO $$
BEGIN
    IF to_regclass('public.users') IS NOT NULL THEN
        ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS "Permiso usuarios" ON public.users;
        REVOKE ALL ON TABLE public.users FROM anon, authenticated;
    END IF;
END $$;

-- --------------------------------------------------------------------------
-- 2. PERFILES DE USUARIO VINCULADOS A SUPABASE AUTH (auth.users)
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'oyente' CHECK (role IN ('oyente', 'banda', 'admin')),
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Funciones auxiliares de autorización (SECURITY DEFINER sin recursión RLS)
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE id = auth.uid()
          AND role = 'admin'
          AND is_active = true
    );
$$;

CREATE OR REPLACE FUNCTION public.is_band_or_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE id = auth.uid()
          AND role IN ('banda', 'admin')
          AND is_active = true
    );
$$;

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE id = auth.uid()
          AND is_active = true
    );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated;

REVOKE ALL ON FUNCTION public.is_band_or_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_band_or_admin() TO anon, authenticated;

REVOKE ALL ON FUNCTION public.is_active_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_user() TO anon, authenticated;

-- Políticas RLS estrictas sobre profiles
DROP POLICY IF EXISTS "Ver perfil propio o admin" ON public.profiles;
CREATE POLICY "Ver perfil propio o admin"
    ON public.profiles FOR SELECT
    TO authenticated
    USING (auth.uid() = id OR public.is_admin());

DROP POLICY IF EXISTS "Actualizar perfil propio o admin" ON public.profiles;
CREATE POLICY "Actualizar perfil propio o admin"
    ON public.profiles FOR UPDATE
    TO authenticated
    USING (auth.uid() = id OR public.is_admin())
    WITH CHECK (auth.uid() = id OR public.is_admin());

-- --------------------------------------------------------------------------
-- 3. TABLAS PRINCIPALES (ESTACIONES, BANDAS, CANCIONES) + COLUMNAS PROPIETARIO
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    genre TEXT NOT NULL,
    description TEXT,
    cover TEXT,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE public.stations ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.bands (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    genre TEXT NOT NULL,
    station_id TEXT REFERENCES public.stations(id) ON DELETE SET NULL,
    bio TEXT,
    cover TEXT,
    instagram TEXT,
    owner_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE public.bands ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.bands ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'approved';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'bands_status_check'
    ) THEN
        ALTER TABLE public.bands
            ADD CONSTRAINT bands_status_check CHECK (status IN ('pending', 'approved', 'rejected'));
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.songs (
    id TEXT PRIMARY KEY,
    band_id TEXT REFERENCES public.bands(id) ON DELETE CASCADE,
    band_name TEXT,
    title TEXT NOT NULL,
    album TEXT,
    station_id TEXT REFERENCES public.stations(id) ON DELETE CASCADE,
    audio_url TEXT,
    video_url TEXT,
    cover TEXT,
    year INT DEFAULT 2026,
    owner_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    likes_count INT NOT NULL DEFAULT 0,
    plays_count INT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE public.songs ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.songs ADD COLUMN IF NOT EXISTS likes_count INT NOT NULL DEFAULT 0;
ALTER TABLE public.songs ADD COLUMN IF NOT EXISTS plays_count INT NOT NULL DEFAULT 0;
ALTER TABLE public.songs ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE public.songs ALTER COLUMN audio_url DROP NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'songs_status_check'
    ) THEN
        ALTER TABLE public.songs
            ADD CONSTRAINT songs_status_check CHECK (status IN ('pending', 'approved', 'rejected'));
    END IF;
END $$;

-- --------------------------------------------------------------------------
-- 4. TABLA DE ME GUSTA (LIKES REALES POR USUARIO)
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.song_likes (
    song_id TEXT NOT NULL REFERENCES public.songs(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    PRIMARY KEY (song_id, user_id)
);

ALTER TABLE public.song_likes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Lectura publica de likes" ON public.song_likes;
CREATE POLICY "Lectura publica de likes"
    ON public.song_likes FOR SELECT
    USING (true);

DROP POLICY IF EXISTS "Usuario da like autenticado" ON public.song_likes;
CREATE POLICY "Usuario da like autenticado"
    ON public.song_likes FOR INSERT
    TO authenticated
    WITH CHECK (auth.uid() = user_id AND public.is_active_user());

DROP POLICY IF EXISTS "Usuario quita su like" ON public.song_likes;
CREATE POLICY "Usuario quita su like"
    ON public.song_likes FOR DELETE
    TO authenticated
    USING (auth.uid() = user_id);

-- Trigger atómico para mantener likes_count sincronizado
CREATE OR REPLACE FUNCTION public.sync_song_likes_count()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        UPDATE public.songs
        SET likes_count = (SELECT COUNT(*)::INT FROM public.song_likes WHERE song_id = NEW.song_id)
        WHERE id = NEW.song_id;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        UPDATE public.songs
        SET likes_count = (SELECT COUNT(*)::INT FROM public.song_likes WHERE song_id = OLD.song_id)
        WHERE id = OLD.song_id;
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_song_likes_count ON public.song_likes;
CREATE TRIGGER trg_sync_song_likes_count
    AFTER INSERT OR DELETE ON public.song_likes
    FOR EACH ROW EXECUTE FUNCTION public.sync_song_likes_count();

-- RPC segura para incrementar reproducciones
CREATE OR REPLACE FUNCTION public.increment_song_play(p_song_id TEXT)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    new_count INT;
BEGIN
    UPDATE public.songs
    SET plays_count = COALESCE(plays_count, 0) + 1
    WHERE id = p_song_id AND status = 'approved'
    RETURNING plays_count INTO new_count;

    RETURN COALESCE(new_count, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.increment_song_play(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.increment_song_play(TEXT) TO anon, authenticated;

-- --------------------------------------------------------------------------
-- 5. TABLA DE AUDITORÍA DE CIBERSEGURIDAD (INMUTABLE PARA USUARIOS)
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.security_audit_logs (
    id BIGSERIAL PRIMARY KEY,
    actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    actor_email TEXT,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    details JSONB DEFAULT '{}'::jsonb NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Solo admin lee logs de auditoria" ON public.security_audit_logs;
CREATE POLICY "Solo admin lee logs de auditoria"
    ON public.security_audit_logs FOR SELECT
    TO authenticated
    USING (public.is_admin());

-- No se crean políticas de INSERT/UPDATE/DELETE directas: solo triggers y RPC validada
CREATE OR REPLACE FUNCTION public.log_security_event(
    p_action TEXT,
    p_target_type TEXT DEFAULT NULL,
    p_target_id TEXT DEFAULT NULL,
    p_details JSONB DEFAULT '{}'::jsonb
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_email TEXT := NULL;
    v_safe_details JSONB := COALESCE(p_details, '{}'::jsonb);
BEGIN
    -- Lista blanca estricta de acciones reportables desde el cliente
    IF p_action NOT IN ('LOGIN_FAILED', 'LOGIN_LOCKOUT', 'LOGIN_SUCCESS', 'LOGOUT', 'VALIDATION_BLOCKED') THEN
        RAISE EXCEPTION 'Accion de auditoria no permitida';
    END IF;

    IF p_action IN ('LOGIN_SUCCESS', 'LOGOUT') AND v_uid IS NULL THEN
        RETURN;
    END IF;

    IF length(v_safe_details::TEXT) > 1200 THEN
        v_safe_details := jsonb_build_object('truncated', true);
    END IF;

    IF v_uid IS NOT NULL THEN
        SELECT email INTO v_email FROM public.profiles WHERE id = v_uid;
    ELSE
        v_email := left(COALESCE(v_safe_details->>'email', 'anonimo'), 120);
    END IF;

    INSERT INTO public.security_audit_logs (actor_id, actor_email, action, target_type, target_id, details)
    VALUES (v_uid, v_email, left(p_action, 60), left(p_target_type, 40), left(p_target_id, 80), v_safe_details);
END;
$$;

REVOKE ALL ON FUNCTION public.log_security_event(TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.log_security_event(TEXT, TEXT, TEXT, JSONB) TO anon, authenticated;

-- --------------------------------------------------------------------------
-- 6. TRIGGERS DE INTEGRIDAD, ANTI-ESCALADA Y AUDITORÍA AUTOMÁTICA
-- --------------------------------------------------------------------------

-- Función auxiliar para bloquear URLs peligrosas (javascript:, data:text/html, svg, etc.)
CREATE OR REPLACE FUNCTION public.assert_safe_url(p_url TEXT, p_field_name TEXT)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    v_trimmed TEXT;
BEGIN
    IF p_url IS NULL OR btrim(p_url) = '' THEN
        RETURN;
    END IF;
    v_trimmed := lower(btrim(p_url));
    IF v_trimmed ~ '^(javascript|vbscript|file):' THEN
        RAISE EXCEPTION 'Protocolo de URL prohibido en %', p_field_name;
    END IF;
    IF v_trimmed LIKE 'data:%' AND v_trimmed !~ '^data:image/(jpeg|jpg|png|webp|gif);base64,' THEN
        RAISE EXCEPTION 'URI data: no permitido en %', p_field_name;
    END IF;
    IF length(p_url) > 2048 THEN
        RAISE EXCEPTION 'URL demasiado larga en %', p_field_name;
    END IF;
END;
$$;

-- Trigger al registrar nuevo usuario en auth.users -> crea perfil seguro (nunca admin)
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_raw_role TEXT;
    v_safe_role TEXT;
    v_display_name TEXT;
BEGIN
    v_raw_role := lower(COALESCE(NEW.raw_user_meta_data->>'role', 'oyente'));
    IF v_raw_role = 'banda' THEN
        v_safe_role := 'banda';
    ELSE
        -- Seguridad: jamás aceptar 'admin' desde metadata del cliente
        v_safe_role := 'oyente';
    END IF;

    v_display_name := btrim(COALESCE(
        NEW.raw_user_meta_data->>'display_name',
        NEW.raw_user_meta_data->>'name',
        split_part(COALESCE(NEW.email, 'usuario'), '@', 1)
    ));
    v_display_name := left(regexp_replace(v_display_name, '[[:cntrl:]]', '', 'g'), 80);
    IF char_length(v_display_name) < 2 THEN
        v_display_name := 'Usuario Neon';
    END IF;

    INSERT INTO public.profiles (id, email, display_name, role)
    VALUES (NEW.id, COALESCE(NEW.email, ''), v_display_name, v_safe_role)
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.security_audit_logs (actor_id, actor_email, action, target_type, target_id, details)
    VALUES (NEW.id, NEW.email, 'USER_SIGNUP', 'profile', NEW.id::TEXT, jsonb_build_object('role', v_safe_role));

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Backfill seguro por si ya existían usuarios en auth.users
INSERT INTO public.profiles (id, email, display_name, role)
SELECT
    id,
    COALESCE(email, ''),
    left(COALESCE(raw_user_meta_data->>'display_name', split_part(COALESCE(email, 'usuario'), '@', 1)), 80),
    CASE WHEN raw_user_meta_data->>'role' = 'banda' THEN 'banda' ELSE 'oyente' END
FROM auth.users
ON CONFLICT (id) DO NOTHING;

-- Evitar que un usuario se ascienda a admin o cambie su estado is_active
CREATE OR REPLACE FUNCTION public.protect_profile_role_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_caller UUID := auth.uid();
BEGIN
    -- Permitir cambios directos desde SQL Editor (v_caller IS NULL) o por un Admin real
    IF v_caller IS NOT NULL AND NOT public.is_admin() THEN
        IF NEW.role IS DISTINCT FROM OLD.role OR NEW.is_active IS DISTINCT FROM OLD.is_active THEN
            RAISE EXCEPTION 'Acceso denegado: no puedes modificar tu rol ni estado de cuenta';
        END IF;
    END IF;

    NEW.display_name := left(btrim(regexp_replace(COALESCE(NEW.display_name, OLD.display_name), '[[:cntrl:]]', '', 'g')), 80);
    NEW.updated_at := timezone('utc', now());

    IF NEW.role IS DISTINCT FROM OLD.role THEN
        INSERT INTO public.security_audit_logs (actor_id, actor_email, action, target_type, target_id, details)
        VALUES (
            v_caller,
            (SELECT email FROM public.profiles WHERE id = v_caller),
            'ROLE_CHANGED',
            'profile',
            NEW.id::TEXT,
            jsonb_build_object('old_role', OLD.role, 'new_role', NEW.role, 'target_email', NEW.email)
        );
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_role_change ON public.profiles;
CREATE TRIGGER trg_protect_profile_role_change
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.protect_profile_role_change();

-- Validación e integridad de Estaciones
CREATE OR REPLACE FUNCTION public.validate_station_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.id := lower(btrim(NEW.id));
    IF NEW.id !~ '^[a-z0-9-]{2,40}$' THEN
        RAISE EXCEPTION 'ID de estación inválido (solo minúsculas, números y guiones, 2-40 caracteres)';
    END IF;
    NEW.name := left(btrim(regexp_replace(NEW.name, '[[:cntrl:]]', '', 'g')), 80);
    NEW.genre := left(btrim(regexp_replace(NEW.genre, '[[:cntrl:]]', '', 'g')), 80);
    NEW.description := left(btrim(regexp_replace(COALESCE(NEW.description, ''), '[[:cntrl:]]', '', 'g')), 400);
    PERFORM public.assert_safe_url(NEW.cover, 'stations.cover');
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_station_mutation ON public.stations;
CREATE TRIGGER trg_validate_station_mutation
    BEFORE INSERT OR UPDATE ON public.stations
    FOR EACH ROW EXECUTE FUNCTION public.validate_station_mutation();

-- Validación e integridad de Bandas
CREATE OR REPLACE FUNCTION public.validate_band_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    NEW.name := left(btrim(regexp_replace(NEW.name, '[[:cntrl:]]', '', 'g')), 100);
    NEW.genre := left(btrim(regexp_replace(NEW.genre, '[[:cntrl:]]', '', 'g')), 80);
    NEW.bio := left(btrim(regexp_replace(COALESCE(NEW.bio, ''), '[[:cntrl:]]', '', 'g')), 600);
    NEW.instagram := left(regexp_replace(COALESCE(NEW.instagram, ''), '[^a-zA-Z0-9._@]', '', 'g'), 35);

    IF char_length(NEW.name) < 1 OR char_length(NEW.genre) < 1 THEN
        RAISE EXCEPTION 'Nombre y género de banda obligatorios';
    END IF;

    PERFORM public.assert_safe_url(NEW.cover, 'bands.cover');

    IF TG_OP = 'INSERT' THEN
        IF v_uid IS NOT NULL AND NOT public.is_admin() THEN
            NEW.owner_id := v_uid;
            NEW.status := 'approved';
        END IF;
    ELSIF TG_OP = 'UPDATE' THEN
        IF v_uid IS NOT NULL AND NOT public.is_admin() THEN
            NEW.owner_id := OLD.owner_id;
            NEW.status := OLD.status;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_band_mutation ON public.bands;
CREATE TRIGGER trg_validate_band_mutation
    BEFORE INSERT OR UPDATE ON public.bands
    FOR EACH ROW EXECUTE FUNCTION public.validate_band_mutation();

-- Validación e integridad de Canciones
CREATE OR REPLACE FUNCTION public.validate_song_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_band_owner UUID;
BEGIN
    NEW.title := left(btrim(regexp_replace(NEW.title, '[[:cntrl:]]', '', 'g')), 120);
    NEW.band_name := left(btrim(regexp_replace(COALESCE(NEW.band_name, ''), '[[:cntrl:]]', '', 'g')), 100);
    NEW.album := left(btrim(regexp_replace(COALESCE(NEW.album, 'Single'), '[[:cntrl:]]', '', 'g')), 100);

    IF char_length(NEW.title) < 1 THEN
        RAISE EXCEPTION 'El título de la canción es obligatorio';
    END IF;

    IF NEW.year IS NULL OR NEW.year < 1950 OR NEW.year > 2100 THEN
        NEW.year := 2026;
    END IF;

    NEW.audio_url := NULLIF(btrim(COALESCE(NEW.audio_url, '')), '');
    NEW.video_url := NULLIF(btrim(COALESCE(NEW.video_url, '')), '');
    IF NEW.audio_url IS NULL AND NEW.video_url IS NULL THEN
        RAISE EXCEPTION 'Debes proporcionar una URL de audio o de video';
    END IF;

    PERFORM public.assert_safe_url(NEW.audio_url, 'songs.audio_url');
    PERFORM public.assert_safe_url(NEW.video_url, 'songs.video_url');
    PERFORM public.assert_safe_url(NEW.cover, 'songs.cover');

    -- Verificar propiedad de la banda referenciada cuando inserta un usuario no-admin
    IF v_uid IS NOT NULL AND NOT public.is_admin() THEN
        SELECT owner_id INTO v_band_owner FROM public.bands WHERE id = NEW.band_id;
        IF v_band_owner IS NULL OR v_band_owner <> v_uid THEN
            RAISE EXCEPTION 'No autorizado para publicar canciones en una banda ajena';
        END IF;

        IF TG_OP = 'INSERT' THEN
            NEW.owner_id := v_uid;
            NEW.likes_count := 0;
            NEW.plays_count := 0;
            NEW.status := 'approved';
        ELSE
            NEW.owner_id := OLD.owner_id;
            NEW.likes_count := OLD.likes_count;
            NEW.plays_count := OLD.plays_count;
            NEW.status := OLD.status;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_song_mutation ON public.songs;
CREATE TRIGGER trg_validate_song_mutation
    BEFORE INSERT OR UPDATE ON public.songs
    FOR EACH ROW EXECUTE FUNCTION public.validate_song_mutation();

-- Trigger unificado de auditoría en PostgreSQL
CREATE OR REPLACE FUNCTION public.audit_table_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_email TEXT := NULL;
    v_action TEXT;
    v_target_id TEXT;
    v_details JSONB := '{}'::jsonb;
BEGIN
    IF v_uid IS NOT NULL THEN
        SELECT email INTO v_email FROM public.profiles WHERE id = v_uid;
    END IF;

    IF TG_TABLE_NAME = 'bands' THEN
        IF TG_OP = 'INSERT' THEN
            v_action := 'BAND_CREATED';
            v_target_id := NEW.id;
            v_details := jsonb_build_object('name', NEW.name, 'station_id', NEW.station_id);
        ELSIF TG_OP = 'DELETE' THEN
            v_action := 'BAND_DELETED';
            v_target_id := OLD.id;
            v_details := jsonb_build_object('name', OLD.name);
        ELSIF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
            v_action := 'BAND_MODERATED';
            v_target_id := NEW.id;
            v_details := jsonb_build_object('name', NEW.name, 'old_status', OLD.status, 'new_status', NEW.status);
        ELSE
            RETURN COALESCE(NEW, OLD);
        END IF;
    ELSIF TG_TABLE_NAME = 'songs' THEN
        IF TG_OP = 'INSERT' THEN
            v_action := 'SONG_UPLOADED';
            v_target_id := NEW.id;
            v_details := jsonb_build_object('title', NEW.title, 'band', NEW.band_name);
        ELSIF TG_OP = 'DELETE' THEN
            v_action := 'SONG_DELETED';
            v_target_id := OLD.id;
            v_details := jsonb_build_object('title', OLD.title);
        ELSIF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
            v_action := 'SONG_MODERATED';
            v_target_id := NEW.id;
            v_details := jsonb_build_object('title', NEW.title, 'old_status', OLD.status, 'new_status', NEW.status);
        ELSE
            RETURN COALESCE(NEW, OLD);
        END IF;
    ELSIF TG_TABLE_NAME = 'stations' THEN
        IF TG_OP = 'INSERT' THEN
            v_action := 'STATION_CREATED';
            v_target_id := NEW.id;
            v_details := jsonb_build_object('name', NEW.name);
        ELSIF TG_OP = 'DELETE' THEN
            v_action := 'STATION_DELETED';
            v_target_id := OLD.id;
            v_details := jsonb_build_object('name', OLD.name);
        ELSE
            RETURN COALESCE(NEW, OLD);
        END IF;
    END IF;

    -- Evitar ruido durante la carga semilla inicial sin usuario autenticado
    IF v_uid IS NOT NULL THEN
        INSERT INTO public.security_audit_logs (actor_id, actor_email, action, target_type, target_id, details)
        VALUES (v_uid, v_email, v_action, TG_TABLE_NAME, v_target_id, v_details);
    END IF;

    RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_bands ON public.bands;
CREATE TRIGGER trg_audit_bands
    AFTER INSERT OR UPDATE OR DELETE ON public.bands
    FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

DROP TRIGGER IF EXISTS trg_audit_songs ON public.songs;
CREATE TRIGGER trg_audit_songs
    AFTER INSERT OR UPDATE OR DELETE ON public.songs
    FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

DROP TRIGGER IF EXISTS trg_audit_stations ON public.stations;
CREATE TRIGGER trg_audit_stations
    AFTER INSERT OR DELETE ON public.stations
    FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

-- --------------------------------------------------------------------------
-- 7. POLÍTICAS RLS ESTRICTAS (REEMPLAZANDO LAS POLÍTICAS ABIERTAS ANTERIORES)
-- --------------------------------------------------------------------------
ALTER TABLE public.stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.songs ENABLE ROW LEVEL SECURITY;

-- Eliminar cualquier política insegura heredada
DROP POLICY IF EXISTS "Permiso estaciones" ON public.stations;
DROP POLICY IF EXISTS "Lectura pública de estaciones" ON public.stations;
DROP POLICY IF EXISTS "Escritura pública de estaciones" ON public.stations;

DROP POLICY IF EXISTS "Permiso bandas" ON public.bands;
DROP POLICY IF EXISTS "Lectura pública de bandas" ON public.bands;
DROP POLICY IF EXISTS "Escritura pública de bandas" ON public.bands;

DROP POLICY IF EXISTS "Permiso canciones" ON public.songs;
DROP POLICY IF EXISTS "Lectura pública de canciones" ON public.songs;
DROP POLICY IF EXISTS "Escritura pública de canciones" ON public.songs;

-- STATIONS: Lectura pública, escritura exclusiva de Admin
DROP POLICY IF EXISTS "Lectura publica estaciones" ON public.stations;
CREATE POLICY "Lectura publica estaciones"
    ON public.stations FOR SELECT
    USING (true);

DROP POLICY IF EXISTS "Admin inserta estaciones" ON public.stations;
CREATE POLICY "Admin inserta estaciones"
    ON public.stations FOR INSERT
    TO authenticated
    WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Admin actualiza estaciones" ON public.stations;
CREATE POLICY "Admin actualiza estaciones"
    ON public.stations FOR UPDATE
    TO authenticated
    USING (public.is_admin())
    WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Admin elimina estaciones" ON public.stations;
CREATE POLICY "Admin elimina estaciones"
    ON public.stations FOR DELETE
    TO authenticated
    USING (public.is_admin());

-- BANDS: Lectura aprobadas/propias/admin; escritura solo Banda/Admin propietario
DROP POLICY IF EXISTS "Lectura bandas aprobadas o propias" ON public.bands;
CREATE POLICY "Lectura bandas aprobadas o propias"
    ON public.bands FOR SELECT
    USING (status = 'approved' OR owner_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "Bandas o admin crean banda" ON public.bands;
CREATE POLICY "Bandas o admin crean banda"
    ON public.bands FOR INSERT
    TO authenticated
    WITH CHECK (public.is_band_or_admin() AND owner_id = auth.uid());

DROP POLICY IF EXISTS "Propietario o admin editan banda" ON public.bands;
CREATE POLICY "Propietario o admin editan banda"
    ON public.bands FOR UPDATE
    TO authenticated
    USING ((owner_id = auth.uid() AND public.is_active_user()) OR public.is_admin())
    WITH CHECK (owner_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "Propietario o admin eliminan banda" ON public.bands;
CREATE POLICY "Propietario o admin eliminan banda"
    ON public.bands FOR DELETE
    TO authenticated
    USING ((owner_id = auth.uid() AND public.is_active_user()) OR public.is_admin());

-- SONGS: Lectura aprobadas/propias/admin; escritura solo Banda/Admin propietario
DROP POLICY IF EXISTS "Lectura canciones aprobadas o propias" ON public.songs;
CREATE POLICY "Lectura canciones aprobadas o propias"
    ON public.songs FOR SELECT
    USING (status = 'approved' OR owner_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "Bandas o admin suben cancion" ON public.songs;
CREATE POLICY "Bandas o admin suben cancion"
    ON public.songs FOR INSERT
    TO authenticated
    WITH CHECK (public.is_band_or_admin() AND owner_id = auth.uid());

DROP POLICY IF EXISTS "Propietario o admin editan cancion" ON public.songs;
CREATE POLICY "Propietario o admin editan cancion"
    ON public.songs FOR UPDATE
    TO authenticated
    USING ((owner_id = auth.uid() AND public.is_active_user()) OR public.is_admin())
    WITH CHECK (owner_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "Propietario o admin eliminan cancion" ON public.songs;
CREATE POLICY "Propietario o admin eliminan cancion"
    ON public.songs FOR DELETE
    TO authenticated
    USING ((owner_id = auth.uid() AND public.is_active_user()) OR public.is_admin());

-- --------------------------------------------------------------------------
-- 8. SUPABASE STORAGE BUCKETS Y POLÍTICAS RLS (PORTADAS, AUDIO, VIDEOCLIPS)
-- --------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
    ('mtv-covers', 'mtv-covers', true, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp']),
    ('mtv-audio', 'mtv-audio', true, 26214400, ARRAY['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/wave', 'audio/x-wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/aac']),
    ('mtv-videos', 'mtv-videos', true, 52428800, ARRAY['video/mp4', 'video/webm'])
ON CONFLICT (id) DO UPDATE SET
    public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Lectura publica media MTV" ON storage.objects;
CREATE POLICY "Lectura publica media MTV"
    ON storage.objects FOR SELECT
    USING (bucket_id IN ('mtv-covers', 'mtv-audio', 'mtv-videos'));

DROP POLICY IF EXISTS "Bandas suben media en su carpeta" ON storage.objects;
CREATE POLICY "Bandas suben media en su carpeta"
    ON storage.objects FOR INSERT
    TO authenticated
    WITH CHECK (
        bucket_id IN ('mtv-covers', 'mtv-audio', 'mtv-videos')
        AND public.is_band_or_admin()
        AND (storage.foldername(name))[1] = auth.uid()::TEXT
    );

DROP POLICY IF EXISTS "Propietario o admin eliminan media" ON storage.objects;
CREATE POLICY "Propietario o admin eliminan media"
    ON storage.objects FOR DELETE
    TO authenticated
    USING (
        bucket_id IN ('mtv-covers', 'mtv-audio', 'mtv-videos')
        AND (
            (storage.foldername(name))[1] = auth.uid()::TEXT
            OR public.is_admin()
        )
    );

-- --------------------------------------------------------------------------
-- 9. ÍNDICES DE RENDIMIENTO Y DATOS SEMILLA INICIALES
-- --------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_bands_station_id ON public.bands(station_id);
CREATE INDEX IF NOT EXISTS idx_bands_owner_id ON public.bands(owner_id);
CREATE INDEX IF NOT EXISTS idx_songs_station_id ON public.songs(station_id);
CREATE INDEX IF NOT EXISTS idx_songs_band_id ON public.songs(band_id);
CREATE INDEX IF NOT EXISTS idx_songs_owner_id ON public.songs(owner_id);
CREATE INDEX IF NOT EXISTS idx_audit_created_at ON public.security_audit_logs(created_at DESC);

INSERT INTO public.stations (id, name, genre, description, cover) VALUES
('rock-indie', 'Neon Rock Independiente', 'Indie Rock / Post-Punk', 'Videoclips en vivo, riffs distorsionados y rock garajero independiente.', 'https://images.unsplash.com/photo-1498038432885-c6f3f1b912ee?w=600&q=80'),
('synthwave-cyber', 'Synthwave & Cyberpunk TV', 'Synthwave / Retro Electro', 'Videoclips con estética ochentera, luces de neón y carreras de autos futuristas.', 'https://images.unsplash.com/photo-1508700115892-45ecd05ae2ad?w=600&q=80'),
('pop-latino-indie', 'Pop Alternativo & Funk', 'Indie Pop / Funk', 'Videoclips llenos de color, ritmos bañados por el sol y grooves bailables.', 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=600&q=80')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.bands (id, name, genre, station_id, bio, cover, instagram, status) VALUES
('band-1', 'Los Transistores Neón', 'Indie Rock / Post-Punk', 'rock-indie', 'Banda independiente con videoclips cargados de estética analógica y conciertos en directo.', 'https://images.unsplash.com/photo-1465847899084-d164df4dedc6?w=400&q=80', '@lostransistoresneon', 'approved'),
('band-2', 'CyberDrive 1984', 'Synthwave / Retro Electro', 'synthwave-cyber', 'Dúo electrónico pionero en la realización de videoclips generados con estética Cyberpunk 3D.', 'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=400&q=80', '@cyberdrive84', 'approved'),
('band-3', 'Luna & El Sabor Solar', 'Indie Pop / Funk', 'pop-latino-indie', 'Grupo groove famoso por sus videoclips llenos de baile y actuaciones en clubes nocturnos.', 'https://images.unsplash.com/photo-1516450360452-9312f5e86fc7?w=400&q=80', '@lunayasaborsolar', 'approved'),
('band-4', 'Kessoku Band (結束バンド)', 'J-Rock / Indie Rock', 'rock-indie', 'Banda de rock nacida en Shimokitazawa, Tokio, interpretando en directo para THE FIRST TAKE.', 'https://i.ytimg.com/vi/B3akM3m_tz0/hqdefault.jpg', '', 'approved')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.songs (id, band_id, band_name, title, album, station_id, audio_url, video_url, cover, year, status) VALUES
('song-1', 'band-1', 'Los Transistores Neón', 'Fuego en el Amplificador', 'Distorsión Nocturna EP', 'rock-indie', 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3', 'https://assets.mixkit.co/videos/preview/mixkit-hands-playing-an-electric-guitar-41582-large.mp4', 'https://images.unsplash.com/photo-1465847899084-d164df4dedc6?w=400&q=80', 2026, 'approved'),
('song-2', 'band-2', 'CyberDrive 1984', 'Carretera Nocturna a 120 BPM', 'Neon Horizon', 'synthwave-cyber', 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-2.mp3', 'https://assets.mixkit.co/videos/preview/mixkit-dj-mixing-music-at-a-nightclub-42410-large.mp4', 'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=400&q=80', 2026, 'approved'),
('song-3', 'band-3', 'Luna & El Sabor Solar', 'Viernes Bajo las Estrellas', 'Atardecer Funk', 'pop-latino-indie', 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-3.mp3', 'https://assets.mixkit.co/videos/preview/mixkit-concert-crowd-raising-their-hands-41584-large.mp4', 'https://images.unsplash.com/photo-1516450360452-9312f5e86fc7?w=400&q=80', 2026, 'approved'),
('song-4', 'band-4', 'Kessoku Band (結束バンド)', 'Guitar, Loneliness and Blue Planet (THE FIRST TAKE)', 'THE FIRST TAKE', 'rock-indie', NULL, 'https://www.youtube.com/watch?v=B3akM3m_tz0', 'https://i.ytimg.com/vi/B3akM3m_tz0/hqdefault.jpg', 2024, 'approved')
ON CONFLICT (id) DO NOTHING;

-- --------------------------------------------------------------------------
-- 10. PROMOCIÓN SEGURA DE ADMINISTRADOR DESIGNADO POR UID (SI EXISTE EN AUTH)
-- --------------------------------------------------------------------------
INSERT INTO public.profiles (id, email, display_name, role, is_active)
SELECT
    id,
    COALESCE(email, ''),
    COALESCE(raw_user_meta_data->>'display_name', split_part(COALESCE(email, 'admin'), '@', 1)),
    'admin',
    true
FROM auth.users
WHERE id = '632eb19f-f9ff-4353-a0ac-c3f92f016e4d'
ON CONFLICT (id) DO UPDATE
SET role = 'admin', is_active = true;

-- --------------------------------------------------------------------------
-- 11. VIDEOCLIPS ÚNICOS: UN MISMO VIDEO NO PUEDE REPETIRSE EN NINGUNA ESTACIÓN
-- --------------------------------------------------------------------------
-- Clave de identidad del videoclip (debe coincidir con SecurityGuard.getVideoIdentityKey):
--   YouTube  -> 'yt:<ID de 11 caracteres>' (iguala watch?v=, youtu.be, shorts, embed, &list=...)
--   Directo  -> 'url:<host><ruta>' sin parámetros ni barra final
CREATE OR REPLACE FUNCTION public.song_video_key(p_url TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
    v_url  TEXT := btrim(COALESCE(p_url, ''));
    v_host TEXT;
    v_path TEXT;
    v_id   TEXT;
BEGIN
    IF v_url = '' THEN
        RETURN NULL;
    END IF;

    v_host := lower(substring(v_url FROM '^[A-Za-z]+://([^/?#:]+)'));
    IF v_host IS NULL THEN
        RETURN NULL;
    END IF;
    v_path := COALESCE(substring(v_url FROM '^[A-Za-z]+://[^/?#]+(/[^?#]*)'), '');

    IF v_host IN ('youtube.com', 'www.youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com') THEN
        IF v_path = '/watch' THEN
            v_id := substring(v_url FROM '[?&]v=([A-Za-z0-9_-]{11})(?:[&#]|$)');
        ELSIF v_path ~ '^/(embed|shorts)/' THEN
            v_id := substring(v_path FROM '^/(?:embed|shorts)/([A-Za-z0-9_-]{11})(?:/|$)');
        END IF;
    ELSIF v_host = 'youtu.be' THEN
        v_id := substring(v_path FROM '^/([A-Za-z0-9_-]{11})(?:/|$)');
    END IF;

    IF v_id IS NOT NULL THEN
        RETURN 'yt:' || v_id;
    END IF;
    RETURN 'url:' || v_host || regexp_replace(v_path, '/+$', '');
END;
$$;

-- Mensaje claro cuando se intenta repetir un videoclip (ve todas las filas, incluso ocultas)
CREATE OR REPLACE FUNCTION public.prevent_duplicate_song_video()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_key     TEXT;
    v_title   TEXT;
    v_station TEXT;
BEGIN
    v_key := public.song_video_key(NEW.video_url);
    IF v_key IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT s.title, COALESCE(st.name, s.station_id)
    INTO v_title, v_station
    FROM public.songs s
    LEFT JOIN public.stations st ON st.id = s.station_id
    WHERE public.song_video_key(s.video_url) = v_key
      AND s.id <> NEW.id
    LIMIT 1;

    IF FOUND THEN
        RAISE EXCEPTION 'Este videoclip ya está publicado: "%" en la estación "%". No se puede repetir en ninguna estación.', v_title, v_station
            USING ERRCODE = 'unique_violation';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_songs_unique_video ON public.songs;
CREATE TRIGGER trg_songs_unique_video
    BEFORE INSERT OR UPDATE OF video_url ON public.songs
    FOR EACH ROW EXECUTE FUNCTION public.prevent_duplicate_song_video();

-- Respaldo a prueba de envíos simultáneos (y acelera la búsqueda)
CREATE UNIQUE INDEX IF NOT EXISTS songs_unique_video_key_idx
    ON public.songs (public.song_video_key(video_url))
    WHERE video_url IS NOT NULL;

-- Consulta previa desde la app (antes de subir archivos): solo usuarios autenticados
CREATE OR REPLACE FUNCTION public.find_song_by_video_key(p_video_url TEXT)
RETURNS TABLE (title TEXT, band_name TEXT, station_name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT s.title, s.band_name, COALESCE(st.name, s.station_id)
    FROM public.songs s
    LEFT JOIN public.stations st ON st.id = s.station_id
    WHERE public.song_video_key(p_video_url) IS NOT NULL
      AND public.song_video_key(s.video_url) = public.song_video_key(p_video_url)
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.find_song_by_video_key(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.find_song_by_video_key(TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.find_song_by_video_key(TEXT) TO authenticated;

-- --------------------------------------------------------------------------
-- 12. ENDURECIMIENTO DE SEGURIDAD: CORREO INMUTABLE Y LÍMITES ANTI-ABUSO
-- --------------------------------------------------------------------------

-- 12.1 El correo del perfil siempre es el real de la cuenta (auth.users)
--      Evita suplantar correos en el panel/auditoría y que un
--      "UPDATE ... WHERE email = '...'" promueva a la persona equivocada.
CREATE OR REPLACE FUNCTION public.protect_profile_role_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_caller UUID := auth.uid();
BEGIN
    -- Permitir cambios de rol/estado desde SQL Editor (v_caller IS NULL) o por un Admin real
    IF v_caller IS NOT NULL AND NOT public.is_admin() THEN
        IF NEW.role IS DISTINCT FROM OLD.role OR NEW.is_active IS DISTINCT FROM OLD.is_active THEN
            RAISE EXCEPTION 'Acceso denegado: no puedes modificar tu rol ni estado de cuenta';
        END IF;
    END IF;

    -- Campos que nadie puede alterar desde la API
    NEW.id := OLD.id;
    NEW.created_at := OLD.created_at;
    NEW.email := COALESCE((SELECT u.email FROM auth.users u WHERE u.id = OLD.id), OLD.email);

    NEW.display_name := left(btrim(regexp_replace(COALESCE(NEW.display_name, OLD.display_name), '[[:cntrl:]]', '', 'g')), 80);
    NEW.updated_at := timezone('utc', now());

    IF NEW.role IS DISTINCT FROM OLD.role THEN
        INSERT INTO public.security_audit_logs (actor_id, actor_email, action, target_type, target_id, details)
        VALUES (
            v_caller,
            (SELECT email FROM public.profiles WHERE id = v_caller),
            'ROLE_CHANGED',
            'profile',
            NEW.id::TEXT,
            jsonb_build_object('old_role', OLD.role, 'new_role', NEW.role, 'target_email', NEW.email)
        );
    END IF;

    RETURN NEW;
END;
$$;

-- Si el usuario cambia su correo en Supabase Auth, el perfil se actualiza solo
CREATE OR REPLACE FUNCTION public.sync_profile_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE public.profiles
    SET email = COALESCE(NEW.email, '')
    WHERE id = NEW.id
      AND email IS DISTINCT FROM COALESCE(NEW.email, '');
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_email_changed ON auth.users;
CREATE TRIGGER on_auth_user_email_changed
    AFTER UPDATE OF email ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.sync_profile_email();

-- Corregir cualquier correo ya alterado
UPDATE public.profiles p
SET email = COALESCE(u.email, '')
FROM auth.users u
WHERE u.id = p.id
  AND p.email IS DISTINCT FROM COALESCE(u.email, '');

-- 12.2 Limitador de frecuencia por usuario (o por IP si es anónimo)
CREATE TABLE IF NOT EXISTS public.rate_limit_hits (
    id BIGSERIAL PRIMARY KEY,
    bucket TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_lookup
    ON public.rate_limit_hits (bucket, fingerprint, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_created
    ON public.rate_limit_hits (created_at);

ALTER TABLE public.rate_limit_hits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rate_limit_hits FROM anon, authenticated;

-- Identifica a quien llama: su ID si inició sesión; si no, un hash de su IP
CREATE OR REPLACE FUNCTION public.request_fingerprint()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_headers JSON;
    v_ip TEXT;
BEGIN
    IF v_uid IS NOT NULL THEN
        RETURN 'u:' || v_uid::TEXT;
    END IF;

    BEGIN
        v_headers := NULLIF(current_setting('request.headers', true), '')::JSON;
    EXCEPTION WHEN OTHERS THEN
        v_headers := NULL;
    END;

    v_ip := COALESCE(
        NULLIF(v_headers->>'cf-connecting-ip', ''),
        NULLIF(v_headers->>'x-real-ip', ''),
        NULLIF(btrim(split_part(COALESCE(v_headers->>'x-forwarded-for', ''), ',', 1)), '')
    );

    IF v_ip IS NULL THEN
        RETURN 'ip:desconocida';
    END IF;
    RETURN 'ip:' || md5(v_ip);
END;
$$;

-- Devuelve true y registra el intento si está dentro del límite; false si lo excede
CREATE OR REPLACE FUNCTION public.rate_limit_allow(p_bucket TEXT, p_max INT, p_window INTERVAL)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_fp TEXT := public.request_fingerprint();
    v_hits INT;
BEGIN
    -- Limpieza ocasional de registros viejos
    IF random() < 0.01 THEN
        DELETE FROM public.rate_limit_hits WHERE created_at < now() - INTERVAL '1 day';
    END IF;

    SELECT COUNT(*) INTO v_hits
    FROM public.rate_limit_hits
    WHERE bucket = p_bucket
      AND fingerprint = v_fp
      AND created_at > now() - p_window;

    IF v_hits >= p_max THEN
        RETURN false;
    END IF;

    INSERT INTO public.rate_limit_hits (bucket, fingerprint) VALUES (left(p_bucket, 120), v_fp);
    RETURN true;
END;
$$;

-- Solo de uso interno (no invocables desde la API)
REVOKE ALL ON FUNCTION public.request_fingerprint() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rate_limit_allow(TEXT, INT, INTERVAL) FROM PUBLIC, anon, authenticated;

-- 12.3 Reproducciones: 1 por canción cada 5 min y máx. 60 por hora por oyente
CREATE OR REPLACE FUNCTION public.increment_song_play(p_song_id TEXT)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_current INT;
    new_count INT;
BEGIN
    SELECT plays_count INTO v_current
    FROM public.songs
    WHERE id = p_song_id AND status = 'approved';

    IF NOT FOUND THEN
        RETURN 0;
    END IF;

    IF NOT public.rate_limit_allow('play:any', 60, INTERVAL '1 hour')
       OR NOT public.rate_limit_allow('play:' || left(p_song_id, 80), 1, INTERVAL '5 minutes') THEN
        RETURN COALESCE(v_current, 0);
    END IF;

    UPDATE public.songs
    SET plays_count = COALESCE(plays_count, 0) + 1
    WHERE id = p_song_id AND status = 'approved'
    RETURNING plays_count INTO new_count;

    RETURN COALESCE(new_count, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.increment_song_play(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.increment_song_play(TEXT) TO anon, authenticated;

-- 12.4 Auditoría: límite anti-inundación y correo anónimo marcado como no verificado
CREATE OR REPLACE FUNCTION public.log_security_event(
    p_action TEXT,
    p_target_type TEXT DEFAULT NULL,
    p_target_id TEXT DEFAULT NULL,
    p_details JSONB DEFAULT '{}'::jsonb
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_email TEXT := NULL;
    v_safe_details JSONB := COALESCE(p_details, '{}'::jsonb);
BEGIN
    -- Lista blanca estricta de acciones reportables desde el cliente
    IF p_action NOT IN ('LOGIN_FAILED', 'LOGIN_LOCKOUT', 'LOGIN_SUCCESS', 'LOGOUT', 'VALIDATION_BLOCKED') THEN
        RAISE EXCEPTION 'Accion de auditoria no permitida';
    END IF;

    IF p_action IN ('LOGIN_SUCCESS', 'LOGOUT') AND v_uid IS NULL THEN
        RETURN;
    END IF;

    IF length(v_safe_details::TEXT) > 1200 THEN
        v_safe_details := jsonb_build_object('truncated', true);
    END IF;

    IF v_uid IS NOT NULL THEN
        IF NOT public.rate_limit_allow('audit:user', 60, INTERVAL '10 minutes') THEN
            RETURN;
        END IF;
        SELECT email INTO v_email FROM public.profiles WHERE id = v_uid;
    ELSE
        IF NOT public.rate_limit_allow('audit:anon', 20, INTERVAL '10 minutes') THEN
            RETURN;
        END IF;
        -- El correo lo escribe quien llama: se guarda, pero marcado como no verificado
        v_email := 'no verificado: ' || left(COALESCE(NULLIF(btrim(v_safe_details->>'email'), ''), 'anónimo'), 100);
    END IF;

    INSERT INTO public.security_audit_logs (actor_id, actor_email, action, target_type, target_id, details)
    VALUES (v_uid, v_email, left(p_action, 60), left(p_target_type, 40), left(p_target_id, 80), v_safe_details);
END;
$$;

REVOKE ALL ON FUNCTION public.log_security_event(TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.log_security_event(TEXT, TEXT, TEXT, JSONB) TO anon, authenticated;

-- 12.5 Storage: los archivos se siguen viendo por su enlace público, pero ya no
--      se puede listar el contenido de los buckets (revelaba IDs de usuarios).
--      Cada dueño (y el admin) conserva lectura sobre su carpeta, necesaria para borrar.
DROP POLICY IF EXISTS "Lectura publica media MTV" ON storage.objects;
DROP POLICY IF EXISTS "Propietario o admin leen media" ON storage.objects;
CREATE POLICY "Propietario o admin leen media"
    ON storage.objects FOR SELECT
    TO authenticated
    USING (
        bucket_id IN ('mtv-covers', 'mtv-audio', 'mtv-videos')
        AND (
            (storage.foldername(name))[1] = auth.uid()::TEXT
            OR public.is_admin()
        )
    );

-- --------------------------------------------------------------------------
-- 13. REGISTRO DE IPs: EVENTOS DE SEGURIDAD Y VISITAS (RETENCIÓN 90 DÍAS)
-- --------------------------------------------------------------------------
-- La IP es un dato personal: solo el admin puede verla y se elimina a los 90 días.

-- 13.1 IP y navegador de quien hace la petición (cabeceras que entrega Supabase)
CREATE OR REPLACE FUNCTION public.request_header(p_name TEXT)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_headers JSON;
BEGIN
    BEGIN
        v_headers := NULLIF(current_setting('request.headers', true), '')::JSON;
    EXCEPTION WHEN OTHERS THEN
        RETURN NULL;
    END;
    RETURN NULLIF(btrim(v_headers->>lower(p_name)), '');
END;
$$;

CREATE OR REPLACE FUNCTION public.request_client_ip()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT left(COALESCE(
        public.request_header('cf-connecting-ip'),
        public.request_header('x-real-ip'),
        NULLIF(btrim(split_part(COALESCE(public.request_header('x-forwarded-for'), ''), ',', 1)), '')
    ), 64);
$$;

CREATE OR REPLACE FUNCTION public.request_user_agent()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT left(regexp_replace(COALESCE(public.request_header('user-agent'), ''), '[[:cntrl:]]', '', 'g'), 300);
$$;

REVOKE ALL ON FUNCTION public.request_header(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.request_client_ip() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.request_user_agent() FROM PUBLIC, anon, authenticated;

-- 13.2 Cada evento de auditoría guarda automáticamente IP y navegador
ALTER TABLE public.security_audit_logs ADD COLUMN IF NOT EXISTS ip_address TEXT;
ALTER TABLE public.security_audit_logs ADD COLUMN IF NOT EXISTS user_agent TEXT;

CREATE OR REPLACE FUNCTION public.stamp_audit_request_info()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    NEW.ip_address := COALESCE(NEW.ip_address, public.request_client_ip());
    NEW.user_agent := COALESCE(NEW.user_agent, NULLIF(public.request_user_agent(), ''));
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_stamp_audit_request_info ON public.security_audit_logs;
CREATE TRIGGER trg_stamp_audit_request_info
    BEFORE INSERT ON public.security_audit_logs
    FOR EACH ROW EXECUTE FUNCTION public.stamp_audit_request_info();


-- 13.3 Registro de visitas (una por IP o usuario cada 30 minutos)
CREATE TABLE IF NOT EXISTS public.site_visits (
    id BIGSERIAL PRIMARY KEY,
    ip_address TEXT,
    user_agent TEXT,
    path TEXT,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    user_email TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_site_visits_created ON public.site_visits (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_site_visits_ip ON public.site_visits (ip_address);

ALTER TABLE public.site_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.site_visits FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.site_visits FROM authenticated;

DROP POLICY IF EXISTS "Solo admin ve visitas" ON public.site_visits;
CREATE POLICY "Solo admin ve visitas"
    ON public.site_visits FOR SELECT
    TO authenticated
    USING (public.is_admin());

-- 13.4 Retención: visitas e IPs de auditoría se eliminan a los 90 días
--      (los eventos de auditoría se conservan, solo se borra su IP y navegador)
CREATE OR REPLACE FUNCTION public.purge_expired_ip_data()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    DELETE FROM public.site_visits
    WHERE created_at < now() - INTERVAL '90 days';

    UPDATE public.security_audit_logs
    SET ip_address = NULL, user_agent = NULL
    WHERE created_at < now() - INTERVAL '90 days'
      AND (ip_address IS NOT NULL OR user_agent IS NOT NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.purge_expired_ip_data() FROM PUBLIC, anon, authenticated;

-- 13.5 La app llama a esta función al abrirse
CREATE OR REPLACE FUNCTION public.log_site_visit(p_path TEXT DEFAULT '/')
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_email TEXT := NULL;
BEGIN
    -- Limpieza ocasional de datos vencidos
    IF random() < 0.02 THEN
        BEGIN
            PERFORM public.purge_expired_ip_data();
        EXCEPTION WHEN OTHERS THEN
            NULL; -- una limpieza fallida nunca debe impedir registrar la visita
        END;
    END IF;

    -- Una visita por IP/usuario cada 30 minutos (evita inundar la tabla)
    IF NOT public.rate_limit_allow('visit', 1, INTERVAL '30 minutes') THEN
        RETURN;
    END IF;

    IF v_uid IS NOT NULL THEN
        SELECT email INTO v_email FROM public.profiles WHERE id = v_uid;
    END IF;

    INSERT INTO public.site_visits (ip_address, user_agent, path, user_id, user_email)
    VALUES (
        public.request_client_ip(),
        NULLIF(public.request_user_agent(), ''),
        left(regexp_replace(COALESCE(NULLIF(btrim(p_path), ''), '/'), '[[:cntrl:]]', '', 'g'), 200),
        v_uid,
        v_email
    );
END;
$$;

REVOKE ALL ON FUNCTION public.log_site_visit(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.log_site_visit(TEXT) TO anon, authenticated;
