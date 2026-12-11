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
