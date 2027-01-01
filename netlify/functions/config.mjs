import { getStore } from '@netlify/blobs';

const STORE_NAME = 'maintenance-config';
const CONFIG_KEY = 'app-config';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Pin',
  'Cache-Control': 'no-store, no-cache, must-revalidate'
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8'
    }
  });
}

function getEnvPin() {
  try {
    if (globalThis.Netlify?.env?.get) {
      return globalThis.Netlify.env.get('ADMIN_PIN') || '';
    }
  } catch {}
  return process.env?.ADMIN_PIN || '';
}

function sanitizeForPublic(cfg) {
  if (!cfg || typeof cfg !== 'object') return cfg;
  const copy = { ...cfg };
  delete copy.adminPin;
  return copy;
}

function isValidConfig(cfg) {
  return (
    cfg &&
    typeof cfg === 'object' &&
    Array.isArray(cfg.categories) &&
    cfg.categories.length > 0 &&
    typeof cfg.reportTemplate === 'string'
  );
}

export default async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  let store;
  try {
    store = getStore(STORE_NAME);
  } catch (err) {
    return json(
      {
        ok: false,
        error: 'Netlify Blobs belum aktif atau fungsi tidak dijalankan di runtime Netlify.',
        detail: String(err?.message || err)
      },
      500
    );
  }

  if (req.method === 'GET') {
    try {
      const saved = await store.get(CONFIG_KEY, { type: 'json' });
      if (!saved) {
        return json({ ok: true, empty: true, config: null }, 200);
      }
      return json({ ok: true, empty: false, config: sanitizeForPublic(saved) }, 200);
    } catch (err) {
      return json(
        {
          ok: false,
          error: 'Gagal membaca konfigurasi dari Netlify Blobs.',
          detail: String(err?.message || err)
        },
        500
      );
    }
  }

  if (req.method === 'PUT' || req.method === 'POST') {
    let body;
    try {
      body = await req.json();
    } catch {
      return json({ ok: false, error: 'Body JSON tidak valid.' }, 400);
    }

    let existing = null;
    try {
      existing = await store.get(CONFIG_KEY, { type: 'json' });
    } catch {
      existing = null;
    }

    const envPin = getEnvPin();
    const activePin = envPin || (existing?.adminPin ? String(existing.adminPin) : '1234');
    const providedPin = String(req.headers.get('x-admin-pin') || body?.pin || '').trim();

    if (body?.action === 'verify') {
      if (providedPin !== activePin) {
        return json({ ok: false, error: 'PIN Admin salah.' }, 401);
      }
      return json({ ok: true, verified: true, pinManagedByEnv: Boolean(envPin) }, 200);
    }

    if (providedPin !== activePin) {
      return json({ ok: false, error: 'PIN Admin salah. Perubahan ditolak.' }, 401);
    }

    const incoming = body?.config || body;
    if (!isValidConfig(incoming)) {
      return json({ ok: false, error: 'Struktur konfigurasi tidak lengkap.' }, 400);
    }

    const nextVersion = Number(existing?.version || 0) + 1;
    const isChangingPin = body?.newPin !== undefined && body?.newPin !== null && String(body.newPin).trim() !== '';
    let nextPin = envPin || (existing?.adminPin ? String(existing.adminPin) : '1234');

    if (isChangingPin) {
      if (envPin) {
        return json(
          {
            ok: false,
            error: 'PIN dikunci oleh Environment Variable ADMIN_PIN di dashboard Netlify sehingga tidak dapat diubah dari aplikasi.'
          },
          400
        );
      }
      const reqOldPin = typeof body?.oldPin === 'string' ? body.oldPin.trim() : '';
      const reqNewPin = String(body.newPin).trim();
      if (!reqOldPin) {
        return json({ ok: false, error: 'PIN lama wajib diisi untuk mengubah PIN.' }, 400);
      }
      if (reqOldPin !== activePin) {
        return json({ ok: false, error: 'PIN lama salah. Perubahan PIN ditolak.' }, 401);
      }
      if (reqNewPin.length < 4) {
        return json({ ok: false, error: 'PIN baru minimal 4 karakter.' }, 400);
      }
      if (reqNewPin === activePin) {
        return json({ ok: false, error: 'PIN baru harus berbeda dari PIN lama.' }, 400);
      }
      nextPin = reqNewPin;
    }

    const toSave = {
      ...sanitizeForPublic(incoming),
      adminPin: nextPin,
      version: nextVersion,
      updatedAt: new Date().toISOString(),
      syncEndpoint: incoming.syncEndpoint || '/.netlify/functions/config'
    };

    try {
      await store.setJSON(CONFIG_KEY, toSave);
      return json(
        {
          ok: true,
          message: isChangingPin
            ? 'PIN Admin berhasil diubah dan disimpan di server Netlify.'
            : 'Konfigurasi berhasil disimpan permanen di Netlify Blobs.',
          pinManagedByEnv: Boolean(envPin),
          config: sanitizeForPublic(toSave)
        },
        200
      );
    } catch (err) {
      return json(
        {
          ok: false,
          error: 'Gagal menyimpan ke Netlify Blobs.',
          detail: String(err?.message || err)
        },
        500
      );
    }
  }

  return json({ ok: false, error: 'Method tidak didukung.' }, 405);
};
