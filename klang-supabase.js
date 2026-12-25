// klang-supabase.js
// Pastikan <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
// sudah dimuat di index.html SEBELUM file ini.

window.KLANG_SB_CONFIG = {
  url: "https://cxluszvfijfqlrhiikhz.supabase.co",
  anonKey: "sb_publishable_iZgjgJ-8qV9kk7yKLpuG-g_u9atMSue"
};

window.klangSB = (() => {
  if (!window.supabase) { console.warn("Supabase belum dimuat"); return null; }

  const client = window.supabase.createClient(
    window.KLANG_SB_CONFIG.url,
    window.KLANG_SB_CONFIG.anonKey
  );

  // Jalur admin: https://domainkamu.com/?admin=1 atau #/admin
  const isAdminRoute = () =>
    new URLSearchParams(location.search).get("admin") === "1" ||
    location.hash === "#/admin";

  // Ambil role user yang sedang login
  async function getSessionRole() {
    const { data: { session } } = await client.auth.getSession();
    if (!session) return { user: null, isAdmin: false, role: "guest" };

    const { data: profile } = await client
      .from("profiles")
      .select("role, display_name")
      .eq("id", session.user.id)
      .single();

    const role = profile?.role || "user";
    return {
      user: session.user,
      displayName: profile?.display_name || session.user.email,
      role,
      isAdmin: role === "admin"
    };
  }

  // Login Email & Password
  async function signIn(email, password) {
    const { error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return await getSessionRole();
  }

  // Daftar akun Tamu baru (role 'user', tidak bisa jadi admin)
  async function signUpGuest(email, password, name) {
    const { data, error } = await client.auth.signUp({
      email,
      password,
      options: { data: { full_name: name || "" } }
    });
    if (error) throw error;
    return data;
  }

  async function signOut() {
    await client.auth.signOut();
  }

  // Ambil semua lagu
  async function fetchSongs() {
    const { data, error } = await client
      .from("songs")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return (data || []).map(row => ({
      id: row.id,
      t: row.title,
      a: row.artist,
      al: row.album || "",
      y: row.year || "",
      m: row.mood || "Semua",
      g: row.genre || "",
      ly: row.lyrics || "",
      cover: row.cover_url || "",
      db: 1
    }));
  }

  // Simpan / edit lagu (hanya lolos kalau RLS mengizinkan admin)
  async function upsertSong(song) {
    const { data: { user } } = await client.auth.getUser();
    const { data, error } = await client
      .from("songs")
      .upsert({
        id: song.id,
        title: song.t,
        artist: song.a,
        album: song.al || "",
        year: song.y || "",
        mood: song.m || "Semua",
        genre: song.g || "",
        lyrics: song.ly || "",
        cover_url: song.cover || "",
        created_by: user?.id || null,
        updated_at: new Date().toISOString()
      })
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  // Hapus lagu (hanya admin)
  async function deleteSong(id) {
    const { error } = await client.from("songs").delete().eq("id", id);
    if (error) throw error;
  }

  // Lagu baru muncul realtime
  function subscribeSongs(onChange) {
    return client
      .channel("klang-songs-live")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "songs" },
        () => fetchSongs().then(onChange).catch(() => {})
      )
      .subscribe();
  }

  // ===== Adaptor: supaya kode lama di index.html
  // (DB.doc("songs/ID").set(...), DB.collection("songs").onSnapshot(...))
  // bisa jalan di Supabase tanpa ditulis ulang.
  const MAP = {
    songs: {
      table: "songs",
      toRow: async (id, o) => {
        const { data: { user } } = await client.auth.getUser();
        return {
          id,
          title: o.t,
          artist: o.a,
          album: o.al || "",
          year: o.y || "",
          mood: o.m || "Semua",
          lyrics: o.ly || "",
          created_by: user?.id || null,
          updated_at: new Date().toISOString()
        };
      },
      toData: r => ({
        t: r.title,
        a: r.artist,
        al: r.album || "",
        y: r.year || "",
        m: r.mood || "Semua",
        ly: r.lyrics || "",
        ts: new Date(r.created_at || 0).getTime()
      })
    },
    covers: {
      table: "covers",
      toRow: async (id, o) => ({ id, d: o.d, ts: o.ts || Date.now() }),
      toData: r => ({ d: r.d, ts: r.ts })
    },
    meta: {
      table: "app_meta",
      toRow: async (id, o) => ({ id, data: o, updated_at: new Date().toISOString() }),
      toData: r => r.data || {}
    }
  };

  const legacyDB = {
    doc(path) {
      const [col, id] = path.split("/");
      const m = MAP[col];
      return {
        async set(o) {
          const { error } = await client.from(m.table).upsert(await m.toRow(id, o));
          if (error) throw error;
        },
        async delete() {
          const { error } = await client.from(m.table).delete().eq("id", id);
          if (error) throw error;
        }
      };
    },
    collection(col) {
      const m = MAP[col];
      return {
        onSnapshot(cb, errCb) {
          const load = async () => {
            try {
              const { data, error } = await client.from(m.table).select("*");
              if (error) throw error;
              cb({ docs: (data || []).map(r => ({ id: r.id, data: () => m.toData(r) })) });
            } catch (e) { if (errCb) errCb(e); }
          };
          load();
          const ch = client.channel("klang-" + col)
            .on("postgres_changes", { event: "*", schema: "public", table: m.table }, load)
            .subscribe();
          return () => client.removeChannel(ch);
        }
      };
    }
  };

  return {
    client,
    legacyDB,
    isAdminRoute,
    getSessionRole,
    signIn,
    signUpGuest,
    signOut,
    fetchSongs,
    upsertSong,
    deleteSong,
    subscribeSongs
  };
})();