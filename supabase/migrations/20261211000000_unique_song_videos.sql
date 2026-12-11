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
