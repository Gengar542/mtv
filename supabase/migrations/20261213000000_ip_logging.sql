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
