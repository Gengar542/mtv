/* ==========================================================================
   SUPABASE CLOUD CLIENT INTEGRATION & SCHEMA DIAGNOSTICS
   ========================================================================== */

const SUPABASE_URL = "https://oeivazrgsigawccjchkj.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_sLHL_Xv83OXpXci-24HIOA_eml8xAFr";

let supabaseClient = null;

if (window.supabase && SUPABASE_ANON_KEY) {
    try {
        supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
            auth: {
                persistSession: true,
                autoRefreshToken: true,
                detectSessionInUrl: true,
                storageKey: 'cybermtv_supabase_auth'
            }
        });
        console.log("⚡ Supabase PostgreSQL + Auth + Storage conectado.");
    } catch (e) {
        console.warn("No se pudo iniciar Supabase SDK:", e);
    }
}

function isMissingTableError(error) {
    if (!error) return false;
    const code = String(error.code || '');
    const msg = String(error.message || '').toLowerCase();
    return code === '42P01' || code === 'PGRST205' || msg.includes('does not exist') || msg.includes('could not find the table');
}

async function checkSupabaseSchemaHealth() {
    if (!supabaseClient) {
        return {
            connected: false,
            schemaV3Ready: false,
            tables: { stations: false, bands: false, songs: false, profiles: false, song_likes: false, security_audit_logs: false },
            storageReady: false,
            missingItems: ['Cliente Supabase SDK']
        };
    }

    const tablesToCheck = ['stations', 'bands', 'songs', 'profiles', 'song_likes', 'security_audit_logs'];
    const tables = {};
    const missingItems = [];

    await Promise.all(tablesToCheck.map(async (tableName) => {
        try {
            const { error } = await supabaseClient.from(tableName).select('created_at').limit(1);
            const exists = !isMissingTableError(error);
            tables[tableName] = exists;
            if (!exists) missingItems.push(`tabla public.${tableName}`);
        } catch {
            tables[tableName] = false;
            missingItems.push(`tabla public.${tableName}`);
        }
    }));

    let storageReady = false;
    try {
        const { error: coverErr } = await supabaseClient.storage.from('mtv-covers').list('', { limit: 1 });
        const { error: audioErr } = await supabaseClient.storage.from('mtv-audio').list('', { limit: 1 });
        const { error: videoErr } = await supabaseClient.storage.from('mtv-videos').list('', { limit: 1 });
        storageReady = !coverErr && !audioErr && !videoErr;
        if (!storageReady) missingItems.push('buckets Storage (mtv-covers, mtv-audio, mtv-videos)');
    } catch {
        storageReady = false;
        missingItems.push('buckets Storage');
    }

    const schemaV3Ready = Boolean(
        tables.stations &&
        tables.bands &&
        tables.songs &&
        tables.profiles &&
        tables.song_likes &&
        tables.security_audit_logs &&
        storageReady
    );

    return {
        connected: true,
        schemaV3Ready,
        tables,
        storageReady,
        missingItems
    };
}

window.checkSupabaseSchemaHealth = checkSupabaseSchemaHealth;
